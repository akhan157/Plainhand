// Full browser coverage of the Plainhand web app (plainhand/web): the service worker in a
// mock ServiceWorkerGlobalScope (Node and Chromium) and for real in Chromium, plus real
// user flows through the sample workspace, interview prep, the conversation and agent,
// the inbox, skill plan, profile, job panel, campaigns, settings, PWA install/update and
// the hosted landing page.
//
// Real local server, scripted fixture agent, synthetic candidate and roles. No request
// leaves 127.0.0.1 (every other origin is aborted and counted), nothing is submitted.
// Chromium V8 coverage is written when PLAINHAND_BROWSER_COVERAGE names a directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { attachBrowserCoverage } from './helpers/browser-coverage.mjs';
import { createPlainhand } from '../plainhand-server.mjs';
import { digest } from '../plainhand/store.mjs';
import { candidate, fixtureAgent, fixtureProviders, scriptedAgent } from '../plainhand/test-fixtures.mjs';
import { PREP_INSTRUCTION, PRACTICE_INSTRUCTION } from '../plainhand/features/interview-prep.mjs';
import { PLAN_INSTRUCTION } from '../plainhand/features/skill-plan.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_SW = path.join(ROOT, 'plainhand/web/sw.js');

// ── Service worker harness ──────────────────────────────────────────────────
// installSwMocks and runSwScenarios are self-contained so they run unchanged inside a
// Node vm context and inside a Chromium page (page.evaluate serializes them). The mocks
// replace self, caches and fetch with recording fakes before the worker script runs.
function installSwMocks(origin) {
  const g = globalThis;
  const log = { skipWaiting: 0, claimed: 0, fetched: [], deleted: [], put: [] };
  const net = { offline: false, fail: [], status: {} };
  const listeners = {};
  const key = request => typeof request === 'string' ? new URL(request, origin).href : request.url;
  const pathOf = url => new URL(url).pathname;
  const fakeResponse = (url, status) => ({ url, status, ok: status >= 200 && status < 300, type: 'basic', body: 'body:' + pathOf(url), cloned: false, clone() { return { ...this, cloned: true }; } });
  const stores = new Map();
  const cacheFor = name => {
    if (!stores.has(name)) {
      const entries = new Map();
      stores.set(name, {
        entries,
        async add(url) { const r = await g.fetch(new URL(url, origin).href); if (!r.ok) throw new TypeError('Request failed'); entries.set(key(url), r); },
        async match(request) { return entries.get(key(request)); },
        async put(request, value) { log.put.push(pathOf(key(request))); entries.set(key(request), value); },
      });
    }
    return stores.get(name);
  };
  const fakeCaches = {
    async open(name) { return cacheFor(name); },
    async keys() { return [...stores.keys()]; },
    async delete(name) { log.deleted.push(name); return stores.delete(name); },
    async match(request) { for (const cache of stores.values()) { const hit = await cache.match(request); if (hit) return hit; } return undefined; },
  };
  const fakeFetch = async request => {
    const url = key(request);
    log.fetched.push(pathOf(url));
    if (net.offline || net.fail.includes(pathOf(url))) throw new TypeError('Failed to fetch');
    return fakeResponse(url, net.status[pathOf(url)] || 200);
  };
  const fakeSelf = {
    addEventListener(type, fn) { listeners[type] = fn; },
    registration: { active: null },
    skipWaiting() { log.skipWaiting++; return Promise.resolve(); },
    clients: { claim() { log.claimed++; return Promise.resolve(); } },
    location: { origin },
  };
  for (const [name, value] of [['self', fakeSelf], ['caches', fakeCaches], ['fetch', fakeFetch]]) {
    Object.defineProperty(g, name, { value, configurable: true, writable: true });
  }
  g.__sw = { log, net, listeners, cacheFor, self: fakeSelf };
}

async function runSwScenarios(kind) {
  const { log, net, listeners, cacheFor, self } = globalThis.__sw;
  const origin = self.location.origin;
  const app = kind === 'app';
  const prefix = app ? 'plainhand-shell-' : 'plainhand-dashboard-shell-';
  const current = prefix + 'v1';
  const out = { listeners: Object.keys(listeners).sort() };
  const lifecycle = async (type, data) => { let pending = null; listeners[type]({ data, waitUntil(p) { pending = p; } }); await pending; };
  const request = async (pathname, { method = 'GET', mode = 'cors' } = {}) => {
    let pending = null;
    const url = /^https?:/.test(pathname) ? pathname : origin + pathname;
    listeners.fetch({ request: { url, method, mode }, respondWith(p) { pending = p; } });
    if (!pending) return null;
    const r = await pending;
    return { status: r.status, type: r.type, cloned: !!r.cloned, body: typeof r.body === 'string' ? r.body : await r.text() };
  };
  const cachedPaths = () => [...cacheFor(current).entries.keys()].map(u => new URL(u).pathname).sort();

  // install: one precache URL fails; the rest are cached and the first install takes over.
  net.fail = ['/icons/icon-192.png'];
  await lifecycle('install');
  net.fail = [];
  out.precached = cachedPaths();
  out.firstInstallSkips = log.skipWaiting;
  // An update installs while a worker is active.
  self.registration.active = { state: 'activated' };
  await lifecycle('install');
  out.updateInstallSkips = log.skipWaiting - out.firstInstallSkips;

  // activate: older versions of this shell go, the current one and unrelated caches stay.
  cacheFor(prefix + 'v0'); cacheFor(prefix + 'v-old'); cacheFor('someone-elses-cache');
  await lifecycle('activate');
  out.deleted = [...log.deleted].sort();
  out.claimed = log.claimed;

  // message: only SKIP_WAITING activates a waiting worker.
  if (listeners.message) {
    const before = log.skipWaiting;
    listeners.message({ data: { type: 'SKIP_WAITING' } });
    listeners.message({ data: { type: 'SOMETHING_ELSE' } });
    listeners.message({ data: null });
    listeners.message({});
    out.messageSkips = log.skipWaiting - before;
  }

  // fetch: private and authenticated paths are never touched by the worker.
  const bypass = app
    ? ['/api/state', '/api/events?x=1', '/auth/callback', '/oauth/token', '/account/delete', '/signin', '/signin?next=%2F', '/mcp', '/mcp/sse', '/.well-known/oauth-authorization-server']
    : ['/dashboard-data.json', '/api/apps', '/auth/logout', '/login', '/login.html', '/reports/001-acme.md', '/output/cv-acme.pdf'];
  out.bypassed = {};
  for (const p of bypass) out.bypassed[p] = await request(p);
  out.bypassedNavigate = await request(bypass[0], { mode: 'navigate' });
  out.post = await request(app ? '/app.mjs' : '/assets/app.js', { method: 'POST' });
  out.crossOrigin = await request('https://cdn.example.invalid/app.mjs');
  out.unknown = await request(app ? '/data/notes.json' : '/terminal-extra.json');

  // Navigations: network first; offline falls back to the branded page, then plain text.
  const putsBefore = log.put.length;
  out.navigateOnline = await request('/', { mode: 'navigate' });
  out.navigateNotCached = log.put.length === putsBefore;
  net.offline = true;
  out.navigateOffline = await request('/jobs', { mode: 'navigate' });
  cacheFor(current).entries.delete(origin + '/offline.html');
  out.navigateOfflineNoFallback = await request('/jobs', { mode: 'navigate' });
  net.offline = false;

  if (app) {
    // Fonts and icons: cache first, refreshed in the background.
    out.immutableMiss = await request('/fonts/inter.woff2');
    out.immutableMissStored = log.put.includes('/fonts/inter.woff2');
    net.offline = true;
    out.immutableHitOffline = await request('/fonts/inter.woff2');
    out.immutableOfflineMiss = await request('/icons/unknown.png');
    net.offline = false;
    net.status['/fonts/missing.woff2'] = 404;
    out.immutableNotOk = await request('/fonts/missing.woff2');
    out.immutableNotOkStored = log.put.includes('/fonts/missing.woff2');
    out.immutableHitOnline = await request('/fonts/inter.woff2');
  }

  // App shell JS/CSS: network first with the cached copy for a dropped connection.
  const asset = app ? '/app.mjs' : '/assets/app.js';
  const nested = app ? '/ui/core.mjs' : '/icons/icon-512.png';
  out.staticOnline = await request(asset);
  out.staticStored = log.put.includes(asset);
  out.nestedOnline = await request(nested);
  net.status[app ? '/css/app.css' : '/assets/terminal.css'] = 500;
  out.staticServerError = await request(app ? '/css/app.css' : '/assets/terminal.css');
  out.staticServerErrorStored = log.put.filter(p => p === (app ? '/css/app.css' : '/assets/terminal.css')).length;
  net.offline = true;
  out.staticOffline = await request(asset);
  out.staticOfflineMiss = await request(app ? '/ui/never-fetched.mjs' : '/assets/never-fetched.js');
  net.offline = false;
  out.fetchedPrivate = log.fetched.filter(p => bypass.some(b => p === b.split('?')[0]));
  return out;
}

function assertSwScenarios(out, kind) {
  const app = kind === 'app';
  assert.deepEqual(out.listeners, app ? ['activate', 'fetch', 'install', 'message'] : ['activate', 'fetch', 'install']);
  const precache = app
    ? ['/css/app.css', '/css/tokens.css', '/favicon.svg', '/manifest.webmanifest', '/offline.html', '/theme.js']
    : ['/assets/favicon.svg', '/assets/login.css', '/assets/terminal.css', '/manifest.webmanifest', '/offline.html'];
  assert.deepEqual(out.precached, precache, 'precache keeps going past a failed URL and caches only public shell files');
  assert.equal(out.firstInstallSkips, 1, 'the first install takes over at once');
  assert.equal(out.updateInstallSkips, app ? 0 : 1, app ? 'an update waits for the Reload button' : 'the dashboard update takes over at once');
  assert.deepEqual(out.deleted, app ? ['plainhand-shell-v-old', 'plainhand-shell-v0'] : ['plainhand-dashboard-shell-v-old', 'plainhand-dashboard-shell-v0']);
  assert.equal(out.claimed, 1);
  if (app) assert.equal(out.messageSkips, 1, 'only SKIP_WAITING activates the waiting worker');
  for (const [p, result] of Object.entries(out.bypassed)) assert.equal(result, null, `${p} is never answered by the service worker`);
  assert.equal(out.bypassedNavigate, null);
  assert.deepEqual(out.fetchedPrivate, [], 'the worker never fetched a private path itself');
  assert.equal(out.post, null);
  assert.equal(out.crossOrigin, null);
  assert.equal(out.unknown, null);
  assert.equal(out.navigateOnline.status, 200);
  assert.equal(out.navigateOnline.body, 'body:/');
  assert.equal(out.navigateNotCached, true, 'navigations are never cached (they carry session state)');
  assert.equal(out.navigateOffline.body, 'body:/offline.html', 'offline navigation shows the branded page');
  assert.deepEqual({ status: out.navigateOfflineNoFallback.status, body: out.navigateOfflineNoFallback.body }, { status: 503, body: 'Offline. Reconnect and try again.' });
  if (app) {
    assert.equal(out.immutableMiss.status, 200);
    assert.equal(out.immutableMissStored, true);
    assert.equal(out.immutableHitOffline.body, 'body:/fonts/inter.woff2');
    assert.equal(out.immutableHitOffline.cloned, true, 'the cached copy is served offline');
    assert.equal(out.immutableOfflineMiss.type, 'error');
    assert.equal(out.immutableNotOk.status, 404);
    assert.equal(out.immutableNotOkStored, false, 'a failed font response is not cached');
    assert.equal(out.immutableHitOnline.cloned, true, 'cache first even online');
  }
  assert.equal(out.staticOnline.status, 200);
  assert.equal(out.staticOnline.cloned, false, 'network first');
  assert.equal(out.staticStored, true);
  assert.equal(out.nestedOnline.status, 200);
  assert.equal(out.staticServerError.status, 500);
  assert.equal(out.staticServerErrorStored, 0, 'a server error never replaces the cached copy');
  assert.equal(out.staticOffline.cloned, true, 'a dropped connection serves the cached copy');
  assert.equal(out.staticOfflineMiss.type, 'error');
}

// Runs a worker script in a fresh vm context named by its file URL, so Node's coverage
// counts it like any other source.
async function runSwInNode(file, kind) {
  const context = vm.createContext({ URL, Response, Promise, TypeError, Error, Map, Set, console });
  const origin = 'http://127.0.0.1:4100';
  vm.runInContext(`(${installSwMocks})(${JSON.stringify(origin)})`, context);
  new vm.Script(await readFile(file, 'utf8'), { filename: pathToFileURL(file).href }).runInContext(context);
  // A JSON round trip leaves plain objects of this realm for deepStrictEqual.
  return JSON.parse(JSON.stringify(await vm.runInContext(`(${runSwScenarios})(${JSON.stringify(kind)})`, context)));
}

// The same scenarios in Chromium: the worker source is injected byte for byte, so V8
// coverage maps it back to the repo file.
async function runSwInChromium(browser, file, kind) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.setContent('<!doctype html><title>Service worker scope</title>');
    await page.evaluate(installSwMocks, 'http://127.0.0.1:4100');
    await page.addScriptTag({ content: await readFile(file, 'utf8') });
    const out = await page.evaluate(runSwScenarios, kind);
    assert.deepEqual(errors, []);
    return out;
  } finally { await page.close(); }
}

test('plainhand/web/sw.js in a mock ServiceWorkerGlobalScope (Node): install, activate, messages, privacy bypass and caching', async () => {
  assertSwScenarios(await runSwInNode(APP_SW, 'app'), 'app');
});

test('plainhand/web/sw.js in a mock ServiceWorkerGlobalScope (Chromium) behaves the same', async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-sw');
  try { assertSwScenarios(await runSwInChromium(browser, APP_SW, 'app'), 'app'); }
  finally { await browser.close(); }
});

// ── Shared local server ─────────────────────────────────────────────────────
// Every page in these tests may talk to its fixture origin only. Other network requests are aborted
// and recorded, so a stray real-network call fails the test instead of leaving the machine.
async function guardNetwork(context, base) {
  const external = [];
  const allowedOrigin = new URL(base).origin;
  await context.route(url => url.origin !== allowedOrigin && !/^(data|blob|about):/.test(url.protocol), route => { external.push(route.request().url()); return route.abort(); });
  return external;
}
function watchErrors(page, errors, label = '') {
  page.on('pageerror', e => errors.push(`${label}pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${label}console: ${m.text()}`); });
}
async function startLocal(options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-web-full-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, ...options });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { app, root, base, async close() { await app.close(); await rm(root, { recursive: true, force: true }); } };
}

test('the real service worker in Chromium: caches only public shell files, serves them offline, and an update waits for Reload', { timeout: 90000 }, async () => {
  const local = await startLocal();
  const source = await readFile(APP_SW, 'utf8');
  // A second worker version is served on demand, the way a deploy changes sw.js.
  let bump = '';
  const [handler] = local.app.server.listeners('request');
  local.app.server.removeAllListeners('request');
  local.app.server.on('request', (req, res) => {
    if (bump && req.url.split('?')[0] === '/sw.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
      return res.end(source + bump);
    }
    return handler(req, res);
  });
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-sw-real');
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const external = await guardNetwork(context, local.base);
    const page = await context.newPage();
    watchErrors(page, errors);
    await page.goto(local.base);
    await page.getByRole('heading', { name: 'Your next chapter starts here.' }).waitFor();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    const shell = await page.evaluate(async () => {
      await fetch('/theme.js');
      await fetch('/ui/core.mjs');
      await fetch('/api/state').catch(() => null);
      const keys = await (await caches.open('plainhand-shell-v1')).keys();
      return { names: await caches.keys(), paths: keys.map(r => new URL(r.url).pathname).sort() };
    });
    assert.deepEqual(shell.names, ['plainhand-shell-v1']);
    for (const p of ['/offline.html', '/css/app.css', '/css/tokens.css', '/theme.js', '/ui/core.mjs', '/icons/icon-192.png']) assert.ok(shell.paths.includes(p), `${p} is cached (${shell.paths})`);
    assert.deepEqual(shell.paths.filter(p => /^\/(api|auth|oauth|account|mcp|signin|\.well-known)\b/.test(p) || p === '/'), [], 'no private path or page HTML is cached');

    await context.setOffline(true);
    const offline = await page.evaluate(async () => ({
      css: (await fetch('/css/app.css')).status,
      icon: (await fetch('/icons/icon-192.png')).status,
      api: await fetch('/api/state').then(() => 'answered', () => 'failed'),
      missing: await fetch('/ui/not-cached.mjs').then(r => r.status, () => 'failed'),
    }));
    assert.deepEqual(offline, { css: 200, icon: 200, api: 'failed', missing: 'failed' }, 'offline: shell from cache, private API never answered');
    await context.setOffline(false);

    const otherTab = await context.newPage();
    await otherTab.goto(local.base);
    await otherTab.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    await otherTab.evaluate(() => { window.testUnsavedWork = 'open in another tab'; });

    // A new worker version installs and waits; the banner offers Reload, survives a page
    // reload, and Reload activates the new worker and reloads once.
    bump = '\n// version 2\n';
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(reg => reg.update()));
    const banner = page.getByRole('status').filter({ hasText: 'A new version of Plainhand is ready.' });
    await banner.waitFor();
    await page.reload();
    await banner.waitFor();
    const reloaded = page.waitForEvent('load');
    await banner.getByRole('button', { name: 'Reload' }).click();
    await reloaded;
    await page.getByRole('heading', { name: 'Your next chapter starts here.' }).waitFor();
    await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then(reg => !reg.waiting && !!reg.active));
    assert.equal(await banner.count(), 0, 'the banner is gone once the new version runs');
    await otherTab.getByRole('button', { name: 'Reload', exact: true }).waitFor();
    assert.equal(await otherTab.evaluate(() => window.testUnsavedWork), 'open in another tab');
    await otherTab.close();
    assert.deepEqual(external, []);
    // The test itself asked for /api/state without a session (403) and fetched while
    // offline; Chromium logs those requests. Anything else is a real error.
    const deliberate = /^console: Failed to load resource: (the server responded with a status of 403|net::ERR_INTERNET_DISCONNECTED|net::ERR_FAILED)/;
    assert.deepEqual(errors.filter(e => !deliberate.test(e)), []);
    assert.equal(errors.length, 3, `only the three deliberate failed requests were logged: ${errors}`);
    await context.close();
  } finally {
    await browser.close();
    await local.close();
  }
});

// ── Landing page ────────────────────────────────────────────────────────────
// plainhand/web served as the hosted site serves it to a signed-out visitor.
const WEB = path.join(ROOT, 'plainhand/web');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
async function startLandingSite() {
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const file = path.resolve(WEB, pathname === '/' ? 'landing.html' : pathname.slice(1));
    try {
      if (!file.startsWith(WEB + path.sep)) throw new Error('outside');
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }) };
}
const live = page => page.evaluate(() => [...document.querySelectorAll('.sr[aria-live="polite"]')].map(n => n.textContent).join(' '));
const said = (page, pattern) => page.waitForFunction(source => [...document.querySelectorAll('.sr[aria-live="polite"]')].some(n => new RegExp(source).test(n.textContent)), pattern.source);

test('landing page: every demo works by mouse and keyboard — documents, calibration, locks, steps, copy, fit, sites, sources, FAQ, theme', { timeout: 90000 }, async () => {
  const site = await startLandingSite();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-landing');
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site.base });
    const external = await guardNetwork(context, site.base);
    const page = await context.newPage();
    watchErrors(page, errors);
    await page.goto(site.base);
    await page.locator('#claim-c1').waitFor();

    // Theme: Light, Dark, System, remembered for the app.
    for (const choice of ['dark', 'light', 'system']) {
      await page.locator(`[data-theme-choice="${choice}"]`).click();
      assert.equal(await page.locator(`[data-theme-choice="${choice}"]`).getAttribute('aria-pressed'), 'true');
      assert.equal(await page.evaluate(() => localStorage.getItem('plainhand.theme')), choice);
    }
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? null), null, 'System follows the device');

    // Hero documents: click and roving keyboard focus.
    await page.locator('#tab-letter').click();
    assert.equal(await page.locator('#tab-letter').getAttribute('aria-selected'), 'true');
    await page.locator('#tab-letter').focus();
    for (const [key, id] of [['ArrowRight', 'tab-answers'], ['ArrowRight', 'tab-resume'], ['ArrowLeft', 'tab-answers'], ['Home', 'tab-resume'], ['End', 'tab-answers']]) {
      await page.keyboard.press(key);
      assert.equal(await page.evaluate(() => document.activeElement.id), id, key);
    }
    await page.keyboard.press('a'); // other keys are ignored
    await page.locator('#folder').hover();
    await page.mouse.move(400, 300); await page.mouse.move(420, 320);
    await page.locator('#doc-resume').dispatchEvent('click'); // a tucked sheet peeking out of the folder
    await page.waitForFunction(() => document.getElementById('doc-resume').dataset.state === 'front');

    // Calibration explorer.
    const use = page.locator('#cal-use'), keep = page.locator('#cal-keep');
    await page.locator('#claim-c1').click();
    await use.click();
    await said(page, /Suggestion used\. .*Tally:/);
    await page.waitForTimeout(450); // the rewrite animation swaps the words in
    assert.match(await page.locator('#learned-list').textContent(), /States ownership fully/);
    assert.equal(await keep.textContent(), 'Undo');
    await keep.click();
    await said(page, /Undone\. The line is undersold again/);
    await page.waitForTimeout(450);
    // Keyboard through the lines (vertical list).
    await page.locator('#claim-c1').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'claim-c4');
    await keep.click();
    await said(page, /Kept as written\. Still rated stretched/);
    assert.match(await page.locator('#cal-note').textContent(), /Kept as written/);
    await keep.click();
    await said(page, /Undone/);
    await use.click();
    await said(page, /Suggestion used/);
    await page.keyboard.press('End');
    await page.locator('#claim-c5').click();
    assert.equal(await keep.getAttribute('aria-disabled'), 'true');
    // aria-disabled, not disabled: it stays focusable and explains why when pressed.
    await keep.focus();
    await page.keyboard.press('Enter');
    assert.match(await page.locator('#cal-note').textContent(), /Keep mine is off for this line/);
    assert.equal(await use.textContent(), 'Remove line');
    await use.click();
    await said(page, /Line removed\. Unsupported lines are never used/);
    await page.locator('#claim-c2').click();
    assert.match(await page.locator('#cal-note').textContent(), /Balanced\. Nothing to decide/);
    for (const lock of ['titles', 'employers', 'dates', 'degrees']) {
      await page.locator(`[data-lock="${lock}"]`).click();
      assert.equal(await page.locator(`[data-lock="${lock}"]`).getAttribute('aria-pressed'), 'true');
      assert.match(await page.locator('#lock-note').textContent(), /^Locked\./);
    }
    await page.locator('#claim-c2').focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Home');
    await page.locator('#cal-reset').click();
    await said(page, /Demo reset/);
    assert.match(await page.locator('#learned-list').textContent(), /Nothing yet/);

    // How it works: steps by button, tab list and arrow keys; route switch.
    const count = page.locator('#step-count');
    await page.locator('#step-next').click();
    assert.equal(await count.textContent(), 'Step 2 of 6');
    await page.locator('#step-prev').click();
    assert.equal(await count.textContent(), 'Step 1 of 6');
    await page.locator('#step-tab-1').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    assert.equal(await count.textContent(), 'Step 6 of 6');
    assert.equal((await page.locator('#step-next').textContent()).trim(), 'Start over');
    await page.locator('#step-next').click();
    assert.equal(await count.textContent(), 'Step 1 of 6');
    await page.locator('.step-stage').evaluate(stage => {
      for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft']) stage.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    assert.equal(await count.textContent(), 'Step 2 of 6');
    assert.equal(await page.locator('#how').getAttribute('data-route'), 'local', 'local install is the default route');
    await page.locator('label:has(input[name="route"][value="web"])').click();
    await said(page, /steps for the website/);
    await page.locator('label:has(input[name="route"][value="local"])').click();
    await said(page, /steps for your own computer/);
    await page.locator('label:has(input[name="route"][value="web"])').click();
    await said(page, /steps for the website/);
    await page.locator('[data-route-link="local"]').first().click();
    assert.equal(await page.locator('#how').getAttribute('data-route'), 'local');
    assert.equal(await count.textContent(), 'Step 1 of 6');

    // Install command: OS tabs, copy, and the fallback when the browser blocks copying.
    await page.locator('#os-tab-win').click();
    assert.equal(await page.locator('#os-win').isHidden(), false);
    await page.locator('#os-tab-win').focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#os-unix').isHidden(), false);
    await page.locator('[data-copy="cmd-unix"]').click();
    await page.locator('#copy-status', { hasText: 'Copied. Paste it into your terminal' }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), (await page.locator('#cmd-unix').textContent()).trim());
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error('blocked'));
      document.execCommand = () => false;
    });
    await page.locator('[data-copy="cmd-unix"]').click();
    await page.locator('#copy-status', { hasText: 'Your browser blocked copying. The command is selected' }).waitFor();
    assert.equal(await page.evaluate(() => getSelection().toString().trim()), (await page.locator('#cmd-unix').textContent()).trim());
    await page.evaluate(() => { document.execCommand = () => true; });
    await page.locator('#os-tab-win').click();
    await page.locator('[data-copy="cmd-win"]').click();
    await page.locator('#copy-status', { hasText: 'Copied.' }).waitFor();

    // Fit explorer: every sample role.
    for (const role of ['fieldwork', 'tidewater', 'arcwell', 'lumen', 'northstar']) {
      await page.locator(`#fit-${role}`).click();
      assert.equal(await page.locator(`#fit-${role}`).getAttribute('aria-selected'), 'true');
      await page.waitForTimeout(80);
    }
    await said(page, /Northstar Robotics: fit/);
    await page.locator('#fit-northstar').focus();
    await page.keyboard.press('End');
    assert.match(await page.locator('#fit-big-num').textContent(), /New|\d/);
    await page.keyboard.press('ArrowUp');

    // Format and horizon toggles.
    for (const [attr, value] of [['data-view', 'ats'], ['data-view', 'layout'], ['data-hz', 'before'], ['data-hz', 'after']]) {
      await page.locator(`button[${attr}="${value}"]`).click();
      assert.equal(await page.locator(`button[${attr}="${value}"]`).getAttribute('aria-pressed'), 'true');
    }

    // Supported sites: search, highlight, filters, empty result, Escape clears.
    const q = page.locator('#site-q');
    await q.fill('work');
    assert.match(await page.locator('#sites-count').textContent(), /^Showing \d+ of \d+/);
    assert.ok(await page.locator('#sites-list mark').count() > 0, 'matches are highlighted');
    for (const filter of ['fill', 'signin', 'link', 'all']) {
      await page.locator(`[data-filter="${filter}"]`).click();
      assert.equal(await page.locator(`[data-filter="${filter}"]`).getAttribute('aria-pressed'), 'true');
    }
    await q.fill('no such portal anywhere');
    assert.match(await page.locator('#sites-empty').textContent(), /No site matches "no such portal anywhere"/);
    await q.press('Escape');
    assert.equal(await q.inputValue(), '');
    assert.match(await page.locator('#sites-count').textContent(), /^Showing all \d+/);

    // What the AI sees: tasks and source switches.
    for (const task of ['letter', 'form', 'fit']) await page.locator(`label:has(input[name="task"][value="${task}"])`).click();
    await page.locator('[data-src="story"]').click();
    assert.equal(await page.locator('[data-src="story"]').getAttribute('aria-checked'), 'false');
    assert.match(await page.locator('#ctl-count').textContent(), /switched off by you/);
    await said(page, /Your story off/);
    await page.locator('[data-src="story"]').click();
    await page.locator('[data-src="voice"]').click();

    // FAQ and the pointer spotlight.
    await page.locator('#faq-toggle').click();
    assert.equal(await page.locator('#faq-toggle').textContent(), 'Close all answers');
    await page.locator('#faq-toggle').click();
    assert.equal(await page.locator('#faq-toggle').textContent(), 'Open all answers');
    await page.locator('#cta-card').scrollIntoViewIfNeeded();
    const box = await page.locator('#cta-card').boundingBox();
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
    await page.waitForFunction(() => document.getElementById('cta-card').style.getPropertyValue('--x') !== '');
    // Scrolling marks the section in view in the header.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => document.querySelector('.nav a[aria-current="true"]'));
    assert.ok((await live(page)).length >= 0);
    await page.close();

    // Phone: the menu opens, closes with Escape (focus back on the button), a link, or a tap outside.
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
    const phoneExternal = await guardNetwork(phone, site.base);
    const mobile = await phone.newPage();
    watchErrors(mobile, errors, 'phone: ');
    await mobile.goto(site.base + '/?view=website');
    const menu = mobile.locator('.menu-btn');
    await menu.click();
    assert.equal(await menu.getAttribute('aria-expanded'), 'true');
    await mobile.waitForFunction(() => document.activeElement?.closest('.nav'));
    await mobile.keyboard.press('Escape');
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    assert.equal(await mobile.evaluate(() => document.activeElement?.classList.contains('menu-btn')), true);
    await menu.click();
    await mobile.locator('#site-menu .nav a').first().click();
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    await menu.click();
    await mobile.mouse.click(200, 700);
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    await menu.click();
    await mobile.setViewportSize({ width: 1280, height: 900 });
    await mobile.waitForFunction(() => document.querySelector('.menu-btn').getAttribute('aria-expanded') === 'false');
    await mobile.close();
    await phone.close();

    // Reduced motion: the same decisions without animation.
    const calm = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    const calmExternal = await guardNetwork(calm, site.base);
    const still = await calm.newPage();
    watchErrors(still, errors, 'reduced: ');
    await still.goto(site.base);
    await still.locator('#tab-answers').click();
    assert.equal(await still.locator('#doc-answers').getAttribute('data-state'), 'front', 'no animation: the sheet is in front at once');
    await still.locator('#claim-c1').click();
    await still.locator('#cal-use').click();
    assert.match(await still.locator('#cal-line').textContent(), /owned the design/i);
    await still.locator('#cal-keep').click();
    await still.locator('#fit-lumen').click();
    await still.locator('#fit-arcwell').click();
    await still.locator('#step-next').click();
    await still.locator('label:has(input[name="route"][value="local"])').click();
    await still.locator('[data-src="prefs"]').click();
    await still.locator('#site-q').fill('green');
    await still.close();
    await calm.close();

    assert.deepEqual([...external, ...phoneExternal, ...calmExternal], []);
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
    await site.close();
  }
});

// ── The web app on a seeded local workspace ─────────────────────────────────
// One synthetic candidate with three roles: Acme (evaluated, chosen, packet prepared,
// two interview rounds), Beta Labs (evaluated 3.6, below the bar) and Gamma Works (saved
// from a job board). A composite scripted agent answers interview prep, practice, the
// learning plan and the in-app assistant; everything else comes from the shared fixtures.
const RESUME_LINE = 'Designed and tested a lightweight chassis for a Formula SAE team.';
const cite = () => [{ sourceId: 'cv', quote: RESUME_LINE }];
const pad = n => String(n).padStart(2, '0');
const inDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const PACK = () => ({
  recap: [{ claim: 'You designed and tested a chassis', ref: 'resume:0', quote: RESUME_LINE }],
  questions: [
    { question: 'Walk me through a project you owned.', why: 'A technical round opens with your strongest project.', story: 'Formula SAE chassis', answer: 'I designed and tested a lightweight chassis for a Formula SAE team, and the testing shaped the final design.', evidence: cite() },
    { question: 'How do you test your work?', why: '', story: 'Formula SAE chassis', answer: 'I tested the chassis I designed.', evidence: cite() },
  ],
  bridges: [{ gap: 'Kubernetes experience is not documented.', answer: 'I have not worked in industry yet. I did design and test a chassis for a Formula SAE team.', evidence: cite() }],
  askThem: ['What does the first six months look like?'], lookUp: ['The team you would join and what it shipped recently.'],
});
const PRACTICE_REPLIES = [
  { verdict: 'strong', strengths: ['Clear structure.'], supported: [{ claim: 'I designed and tested a chassis', evidence: cite() }], unsupported: [], suggestions: ['Name one result you saw in testing.'] },
  { verdict: 'needs-work', strengths: [], supported: [], unsupported: [{ claim: 'I led a team of twelve', why: 'No source mentions leading a team.' }], suggestions: ['Say what you did yourself.'] },
];
function gate() { let open; const promise = new Promise(resolve => { open = resolve; }); return { promise, open }; }

async function startWorkspace() {
  const control = { prepGate: null, prepFail: 0, practice: 0, planGate: null };
  const conversation = scriptedAgent([
    { match: /next step for Acme/i, reply: data => ({ say: 'I can set that as your next action.', actions: [{ name: 'record.setNextAction', input: { jobId: data.digest.jobs.find(j => j.company === 'Acme Robotics').id, text: 'Send a thank-you note to Priya', due: inDays(1) } }] }) },
    { match: /note for Beta/i, reply: data => ({ say: 'Here is the reminder I would add.', actions: [{ name: 'record.setNextAction', input: { jobId: data.digest.jobs.find(j => j.company === 'Beta Labs').id, text: 'Ask Beta Labs about the timeline', due: inDays(3) } }] }) },
    { match: /update the Beta reminder/i, reply: data => ({ say: 'I can update both reminders.', actions: [
      { name: 'record.setNextAction', input: { jobId: data.digest.jobs.find(j => j.company === 'Acme Robotics').id, text: 'Email Acme this week', due: inDays(2) } },
      { name: 'record.setNextAction', input: { jobId: data.digest.jobs.find(j => j.company === 'Beta Labs').id, text: 'Follow up with Beta Labs', due: inDays(3) } },
    ] }) },
    { match: /set the Acme reminder/i, reply: data => ({ say: 'I can set the Acme reminder.', actions: [{ name: 'record.setNextAction', input: { jobId: data.digest.jobs.find(j => j.company === 'Acme Robotics').id, text: 'Follow up with Acme', due: inDays(3) } }] }) },
    { match: /what is due/i, reply: { say: 'Only the thank-you note to Priya is due.', actions: [], stream: ['Only the thank-you ', 'note to Priya ', 'is due.'] } },
    { match: /open the acme packet/i, reply: data => ({ say: 'I opened the packet for you.', actions: [{ name: 'ui.openPanel', input: { type: 'packet', id: data.digest.jobs.find(j => j.company === 'Acme Robotics').id } }] }) },
    { match: /long essay/i, wait: signal => new Promise((resolve, reject) => { signal?.addEventListener('abort', () => reject(new Error('Canceled.'))); }), reply: { say: 'Never sent.', actions: [] } },
    { match: /break please/i, reply: () => { throw new Error('The provider stopped answering.'); } },
  ]);
  const agent = async (id, instruction, data, options = {}) => {
    if (instruction === PREP_INSTRUCTION) {
      if (control.prepGate) await control.prepGate.promise;
      if (control.prepFail > 0) { control.prepFail--; throw new Error('The agent did not finish the prep pack.'); }
      return structuredClone(PACK());
    }
    if (instruction === PRACTICE_INSTRUCTION) return structuredClone(PRACTICE_REPLIES[control.practice++ % PRACTICE_REPLIES.length]);
    if (instruction === PLAN_INSTRUCTION) {
      if (control.planGate) await control.planGate.promise;
      return { plan: data.gaps.map(g => ({ gapId: g.id, learn: 'Run a small cluster and deploy a service to it.', project: 'Deploy a two-service app to a local cluster.', estimate: '2 to 3 weekends', searchTerms: ['kubernetes deployment tutorial', 'minikube basics'], adjacent: [{ claim: 'You already test hardware carefully', evidence: cite() }] })) };
    }
    if (instruction.startsWith('Act as the conversational assistant')) {
      const reply = await conversation(id, instruction, data, options);
      if (reply && Array.isArray(reply.stream)) {
        for (const piece of reply.stream) { options.onText?.(piece); await new Promise(resolve => setTimeout(resolve, 150)); }
        return { say: reply.say, actions: reply.actions };
      }
      return reply;
    }
    const result = await fixtureAgent(id, instruction, data, options);
    if (instruction.includes('Evaluate this')) {
      result.gaps = ['Kubernetes experience is not documented.', 'No statistics coursework shown.'];
      if (data.job.company === 'Beta Labs') { result.score = 3.6; result.recommendation = 'Investigate'; result.questions = ['Have you used a CNC mill?']; }
    }
    return result;
  };
  const local = await startLocal({ workflowOptions: {
    agent,
    verifier: async () => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: 'This is an engineering role designing and testing hardware. '.repeat(10), checkedAt: new Date().toISOString(), reason: 'Fixture verification.' }),
    renderer: async (workspace, state, job) => { const pdf = `output/test-${job.id}.pdf`; await workspace.write(pdf, 'test-pdf'); return { pdf, pdfHash: digest(Buffer.from('test-pdf')), artifacts: [pdf] }; },
  } });
  const { app } = local;
  await app.workspace.saveProfile(candidate, (await app.workspace.load()).revision);
  await app.workspace.mutate(s => { s.provider = 'codex'; });
  const run = async (name, input) => (await app.registry.run(name, input)).result;
  const acme = (await run('jobs.add', { company: 'Acme Robotics', title: 'Graduate Engineer', url: 'https://jobs.lever.co/acme/42', location: 'Boston' })).id;
  const beta = (await run('jobs.add', { company: 'Beta Labs', title: 'Test Engineer', url: 'https://jobs.lever.co/beta/7', location: 'Remote' })).id;
  const gamma = (await run('jobs.add', { company: 'Gamma Works', title: 'Design Engineer', url: 'https://www.linkedin.com/jobs/view/123456', location: 'Austin' })).id;
  for (const jobId of [acme, beta]) await run('tasks.evaluate', { jobId });
  await app.workflow.queue;
  await run('jobs.select', { jobId: acme, selected: true });
  await run('tasks.prepare', { jobId: acme });
  await app.workflow.queue;
  await run('record.addContact', { jobId: acme, name: 'Dana Reyes', role: 'Recruiter', type: 'recruiter', email: 'dana@acme.example' });
  const screen = await run('record.addInterview', { jobId: acme, stage: 'Recruiter screen', date: inDays(-5), status: 'completed', interviewer: 'Dana Reyes' });
  const technical = await run('record.addInterview', { jobId: acme, stage: 'Technical interview', date: inDays(2), status: 'scheduled', interviewer: 'Priya Natarajan' });
  await run('record.addInterview', { jobId: acme, stage: 'Canceled onsite', date: inDays(9), status: 'canceled' });
  await run('record.addInterview', { jobId: beta, stage: 'Phone screen', date: inDays(4), status: 'scheduled' });
  await run('sources.add', { name: 'Acme Robotics', url: 'https://jobs.lever.co/acme' });
  await run('sources.add', { name: 'Beta Labs', url: 'https://job-boards.greenhouse.io/betalabs' });
  return { ...local, control, conversation, ids: { acme, beta, gamma }, rounds: { screen: screen.id, technical: technical.id }, job: async id => (await app.workspace.load()).jobs.find(j => j.id === id) };
}

let workspacePromise;
const workspace = () => (workspacePromise ||= startWorkspace());
test.after(async () => { if (workspacePromise) await (await workspacePromise).close(); });

// A browser page on the seeded workspace: errors and external requests are recorded.
async function appPage(browser, base, { viewport = { width: 1440, height: 1000 }, label = 'web-ui-full-app', contextOptions = {} } = {}) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', ...contextOptions });
  const external = await guardNetwork(context, base);
  const page = await context.newPage();
  const errors = [];
  watchErrors(page, errors);
  return { context, page, errors, external };
}
// A nav link's name may end with a badge count ("Applications 1").
const nav = (page, name) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\d+.*)?$`) });
const toastSays = (page, text) => page.locator('.toast-region').filter({ hasText: text }).waitFor();
async function openRole(page, title, tab) {
  await nav(page, 'Jobs').click();
  await page.locator('.job-title', { hasText: title }).first().click();
  const panel = page.locator('aside.context');
  await panel.getByRole('heading', { name: title }).first().waitFor();
  if (tab) await panel.getByRole('tab', { name: tab, exact: true }).click();
  return panel;
}

test('sample workspace: enter it, browse every sample role and tab, writes are refused, and leave it for the live workspace', { timeout: 120000 }, async () => {
  const local = await startLocal();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-app');
  try {
    const { context, page, errors, external } = await appPage(browser, local.base);
    await page.goto(local.base);
    await page.getByRole('button', { name: 'Take a look around' }).click();
    await page.getByRole('heading', { name: 'Welcome back, Alex.' }).waitFor();
    const banner = page.getByRole('note').filter({ hasText: 'Example.' });
    await banner.waitFor();
    // Every sample role opens, with each tab.
    for (const title of ['Financial Analyst, Rotational Program', 'Data Analyst I', 'Business Analyst', 'Risk Analyst', 'Research Analyst']) {
      const panel = await openRole(page, title);
      for (const tab of ['Fit', 'Packet', 'Apply', 'Record']) {
        await panel.getByRole('tab', { name: tab, exact: true }).click();
        assert.equal(await panel.getByRole('tab', { name: tab, exact: true }).getAttribute('aria-selected'), 'true');
      }
      await page.getByRole('button', { name: 'Close panel' }).click();
    }
    // The interview round of the sample role shows prep waiting for a packet.
    let panel = await openRole(page, 'Data Analyst I', 'Record');
    await panel.getByText('Case interview').first().waitFor();
    await panel.getByText('Prepare the application first.', { exact: false }).waitFor();
    // A write is refused with the sample-workspace message.
    await panel.getByLabel('What happens next?').fill('Email Dana');
    await panel.getByRole('button', { name: 'Save next action' }).click();
    await toastSays(page, 'This is a sample workspace.');
    await page.getByRole('button', { name: 'Close panel' }).click();
    // Calibration choices in the sample packet.
    panel = await openRole(page, 'Financial Analyst, Rotational Program', 'Packet');
    await panel.getByText('Your sources say the team presented').first().waitFor();
    await page.getByRole('button', { name: 'Close panel' }).click();
    // The sample profile and insights render with no live actions.
    await nav(page, 'Profile & brain').click();
    await page.getByRole('heading', { name: 'Profile & brain', exact: true }).waitFor();
    await nav(page, 'Applications').click();
    await page.getByRole('heading', { name: 'Applications', exact: true }).first().waitFor();
    // Leave the sample: the live, empty workspace is back.
    await banner.getByRole('button', { name: 'Back to my own work' }).click();
    await page.getByRole('heading', { name: 'Your next chapter starts here.' }).waitFor();
    assert.equal(await banner.count(), 0);
    assert.equal((await local.app.workspace.load()).jobs.length, 0, 'nothing from the sample reached the workspace');
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
    await local.close();
  }
});

test('interview prep: build a pack (running, failed, ready, stale), practice answers with feedback, and rounds without a packet', { timeout: 120000 }, async () => {
  const ws = await workspace();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-app');
  try {
    let { context, page, errors, external } = await appPage(browser, ws.base);
    await page.goto(ws.base);
    let panel = await openRole(page, 'Graduate Engineer', 'Record');
    const prep = panel.locator('section[aria-labelledby="rec-prep"]');
    await prep.getByRole('heading', { name: 'Interview prep' }).waitFor();
    assert.equal(await prep.locator('.ip-card').count(), 2, 'a canceled round gets no prep');
    const technical = prep.locator('.ip-card').filter({ hasText: 'Technical interview' });
    // A failed build says so; the next build runs (and shows its progress) until it finishes.
    ws.control.prepFail = 1;
    await technical.getByRole('button', { name: 'Build the prep pack' }).click();
    await toastSays(page, 'Building your prep pack. Nothing is sent.');
    await technical.getByText('The last attempt did not finish').waitFor();
    ws.control.prepGate = gate();
    await technical.getByRole('button', { name: 'Build the prep pack' }).click();
    await technical.getByRole('status').filter({ hasText: 'Preparing' }).waitFor();
    ws.control.prepGate.open(); ws.control.prepGate = null;
    await ws.app.workflow.queue;
    await technical.getByText('Ready', { exact: true }).waitFor();
    for (const text of ['What they read · 1', 'Likely questions · 2', 'Honest answers for your gaps · 1', 'Questions to ask them · 1', 'Look these up yourself · 1', 'Walk me through a project you owned.']) await technical.getByText(text, { exact: false }).first().waitFor();
    // Practice: open, cancel, then check an answer to a listed question.
    await technical.getByRole('button', { name: 'Type an answer to check' }).click();
    const form = technical.getByRole('form', { name: 'Practice an answer' });
    await form.getByRole('button', { name: 'Cancel' }).click();
    await technical.getByRole('button', { name: 'Type an answer to check' }).click();
    await form.getByLabel('Question').selectOption({ label: 'How do you test your work?' });
    await form.getByLabel('Your answer').fill('I designed and tested a lightweight chassis for our Formula SAE team.');
    await form.getByRole('button', { name: 'Check it' }).click();
    await toastSays(page, 'Checking your answer against your evidence.');
    const feedback = technical.locator('.ip-fb');
    await feedback.first().waitFor();
    await technical.getByText('Strong', { exact: true }).first().waitFor();
    // The form stays open, cleared, for the next answer: a typed question that overclaims.
    assert.equal(await form.getByLabel('Your answer').inputValue(), '');
    await form.getByLabel('Question').selectOption('custom');
    await form.getByLabel('Their question').fill('Tell me about leading a team.');
    await form.getByLabel('Your answer').fill('I led a team of twelve on the chassis build.');
    await form.getByRole('button', { name: 'Check it' }).click();
    await technical.getByText('Your evidence does not support these').waitFor();
    await technical.getByText('Needs work', { exact: true }).waitFor();
    assert.equal(await feedback.count(), 2);
    // An empty answer is refused by the form itself.
    await form.getByLabel('Your answer').fill('');
    await form.getByRole('button', { name: 'Check it' }).click();
    assert.equal(await form.getByLabel('Your answer').evaluate(el => el.validity.valueMissing), true);
    await form.getByRole('button', { name: 'Cancel' }).click();
    // A packet prepared again after the pack was built puts the pack out of date (here the
    // pack's packet fingerprint is aged directly). A second tab shows the workspace as it now is.
    await ws.app.workspace.mutate(s => { s.jobs.find(j => j.id === ws.ids.acme).interviewPrep[ws.rounds.technical].packetHash = 'an-earlier-packet'; });
    await page.close();
    page = await context.newPage();
    watchErrors(page, errors);
    await page.goto(ws.base);
    panel = await openRole(page, 'Graduate Engineer', 'Record');
    await panel.getByText('Out of date', { exact: true }).waitFor();
    await panel.getByText('Your packet or the posting changed').waitFor();
    await panel.locator('.ip-card').filter({ hasText: 'Technical interview' }).getByRole('button', { name: 'Rebuild the pack' }).click();
    await panel.locator('.ip-card').filter({ hasText: 'Technical interview' }).getByText('Ready', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Close panel' }).click();
    // A role without a packet, and one without rounds.
    panel = await openRole(page, 'Test Engineer', 'Record');
    await panel.getByText('Prepare the application first.', { exact: false }).waitFor();
    // Below 4/5: choosing it needs a reason in the context form first.
    await panel.getByRole('tab', { name: 'Fit', exact: true }).click();
    await panel.getByText('Below 4/5').waitFor();
    await panel.getByText('Have you used a CNC mill?').waitFor();
    await panel.getByRole('button', { name: 'Choose this role' }).click();
    await panel.getByRole('alert').filter({ hasText: 'Enter a specific reason' }).waitFor();
    // The reason is its own field, apart from "Your answers or corrections": the cursor is taken there.
    await page.waitForFunction(() => document.activeElement?.getAttribute('name') === 'overrideReason');
    await panel.getByLabel('Why pursue this role despite the fit score?').fill('   ');
    await panel.getByRole('button', { name: 'Save and choose role' }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('name') === 'overrideReason');
    await panel.getByLabel('Your answers or corrections for this role').fill('I ran the CNC mill in the student machine shop.');
    await panel.getByLabel('Why pursue this role despite the fit score?').fill('The team builds the test rigs I want to work on.');
    // The first click must work without a separate context save or waiting for a refresh.
    await panel.getByRole('button', { name: 'Save and choose role' }).click();
    await toastSays(page, 'Role selected. You can now prepare its application.');
    await panel.getByRole('button', { name: 'Selected for application' }).click();
    await toastSays(page, 'Role removed from your selected applications.');
    assert.equal(await panel.getByLabel('Your answers or corrections for this role').inputValue(), 'I ran the CNC mill in the student machine shop.');
    assert.equal(await panel.getByLabel('Why pursue this role despite the fit score?').inputValue(), 'The team builds the test rigs I want to work on.');
    // The original top button should use the reason that is visible, too.
    await panel.getByLabel('Why pursue this role despite the fit score?').fill('I can work directly with the test lab.');
    await panel.getByRole('button', { name: 'Choose this role' }).click();
    await panel.getByRole('button', { name: 'Selected for application' }).click();
    await panel.getByRole('button', { name: 'Choose this role' }).waitFor();
    assert.equal(await panel.getByLabel('Why pursue this role despite the fit score?').inputValue(), 'I can work directly with the test lab.');
    // Saving only the reason for pursuing a role does not change fit, so it never asks for a re-run.
    await panel.getByLabel('Why pursue this role despite the fit score?').fill('The team builds the test rigs I want to work on, and I can start in June.');
    await panel.getByRole('button', { name: 'Save context' }).click();
    await toastSays(page, 'Your reason is saved. The fit evaluation is unchanged.');
    await page.getByRole('button', { name: 'Close panel' }).click();
    panel = await openRole(page, 'Design Engineer', 'Record');
    await panel.getByText('Add an interview round above to build a prep pack for it.').waitFor();
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('emails, skill gaps and campaigns: paste and act on emails, build a learning plan, and manage a campaign', { timeout: 120000 }, async () => {
  const ws = await workspace();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-app');
  try {
    const { context, page, errors, external } = await appPage(browser, ws.base);
    await page.goto(ws.base);

    // Emails about applications.
    await nav(page, 'Applications').click();
    const inbox = page.locator('section[aria-labelledby="inbox-title"]');
    await inbox.getByText('Nothing waiting.', { exact: false }).waitFor();
    await inbox.getByRole('button', { name: 'Paste an email' }).click();
    let form = inbox.getByRole('form', { name: 'Paste an email' });
    await form.getByRole('button', { name: 'Cancel' }).click();
    await inbox.getByRole('button', { name: 'Paste an email' }).click();
    const paste = async ({ from, subject, date = '', body }) => {
      await form.getByLabel('From').fill(from);
      if (date) await form.getByLabel('Date').fill(date);
      await form.getByLabel('Subject').fill(subject);
      await form.getByLabel('Email text').fill(body);
      await form.getByRole('button', { name: 'Read this email' }).click();
    };
    const invite = { from: 'Dana Reyes <dana@acme.example>', subject: 'Interview invitation: Graduate Engineer at Acme Robotics', date: inDays(0), body: `Hi, thanks for applying to Acme Robotics. We would like to invite you to an interview on ${inDays(12)}. Details: https://acme.example/schedule` };
    await paste(invite);
    await toastSays(page, 'Matched to an application.');
    const item = inbox.locator('.fu-card').filter({ hasText: invite.subject });
    await item.waitFor();
    await item.getByText('Links in this email (not opened by Plainhand)').click();
    await item.locator('code.ix-link', { hasText: 'https://acme.example/schedule' }).waitFor();
    await item.getByText('The email, as Plainhand read it').click();
    const proposals = item.locator('.ix-proposal');
    const beforeProposals = await proposals.count();
    assert.ok(beforeProposals >= 1, `the email proposes changes: ${await item.innerText()}`);
    const applyRefresh = page.waitForResponse('**/api/state');
    await proposals.first().getByRole('button', { name: 'Apply' }).click();
    await toastSays(page, 'Done. It is in your application record.');
    // Apply toasts before refresh() removes the applied proposal from the DOM.
    await applyRefresh;
    await page.waitForFunction(expected => document.querySelectorAll('section[aria-labelledby="inbox-title"] .ix-proposal').length < expected, beforeProposals);
    if (await item.isVisible() && await item.locator('.ix-proposal').count()) await item.locator('.ix-proposal').first().getByRole('button', { name: 'Dismiss' }).click();
    // The same email again is recognised.
    await inbox.getByRole('button', { name: 'Paste an email' }).click();
    form = inbox.getByRole('form', { name: 'Paste an email' });
    await paste(invite);
    await toastSays(page, 'You already added this email.');
    // An email no application matches: choose the application yourself, then dismiss it.
    await inbox.getByRole('button', { name: 'Paste an email' }).click();
    form = inbox.getByRole('form', { name: 'Paste an email' });
    await paste({ from: 'Recruiting <noreply@hiring.example>', subject: 'An update on your application', body: 'Thank you for your interest. We will be in touch about next steps soon.' });
    await toastSays(page, 'Could not match it to one application.');
    const unmatched = inbox.locator('.fu-card').filter({ hasText: 'An update on your application' });
    await unmatched.getByLabel('This email is about').selectOption({ label: 'Beta Labs — Test Engineer' });
    await unmatched.getByRole('button', { name: 'Use this application' }).click();
    // Assigned with nothing to propose, it stays visible with a note saying why, so an
    // email the rules missed never vanishes unread; the candidate dismisses it.
    await unmatched.getByText(/found no change to make from this email/).waitFor();
    await unmatched.getByRole('button', { name: 'Dismiss email' }).click();
    await toastSays(page, 'Email dismissed. Nothing was changed.');
    await unmatched.waitFor({ state: 'detached' });
    await inbox.getByRole('button', { name: 'Paste an email' }).click();
    form = inbox.getByRole('form', { name: 'Paste an email' });
    await paste({ from: 'Recruiting <noreply@hiring.example>', subject: 'Newsletter: hiring events', body: 'Join our virtual hiring events this month.' });
    await toastSays(page, 'Could not match it to one application.');
    const stray = inbox.locator('.fu-card').filter({ hasText: 'Newsletter: hiring events' });
    await stray.getByRole('button', { name: 'Dismiss email' }).click();
    await toastSays(page, 'Email dismissed. Nothing was changed.');
    await stray.waitFor({ state: 'detached' });
    // An empty paste is refused by the server and says why.
    await inbox.getByRole('button', { name: 'Paste an email' }).click();
    form = inbox.getByRole('form', { name: 'Paste an email' });
    await form.getByLabel('From').fill('x@example.invalid');
    await form.getByLabel('Subject').fill('   ');
    await form.getByLabel('Email text').fill('   ');
    await form.getByRole('button', { name: 'Read this email' }).click();
    await toastSays(page, 'Add the email subject and the body.');
    await form.getByRole('button', { name: 'Cancel' }).click();

    // Skill gaps and a learning plan.
    await nav(page, 'Insights').click();
    const gaps = page.locator('section[aria-labelledby="skill-gaps-title"]');
    await gaps.getByRole('row').filter({ hasText: 'Kubernetes experience is not documented.' }).waitFor();
    const statsBox = gaps.getByRole('checkbox', { name: 'Include in plan: No statistics coursework shown.' });
    await statsBox.uncheck();
    await statsBox.check();
    await gaps.getByText('2 roles').first().click();
    ws.control.planGate = gate();
    await gaps.getByRole('button', { name: /Build a learning plan/ }).click();
    await toastSays(page, 'Building your learning plan. Your profile is not changed.');
    await gaps.getByRole('status').filter({ hasText: 'Planning' }).waitFor();
    ws.control.planGate.open(); ws.control.planGate = null;
    await gaps.getByRole('heading', { name: /Learning plan/ }).waitFor();
    await gaps.getByText('Deploy a two-service app to a local cluster.').first().waitFor();
    await gaps.getByText('What you already have next to this · 1').first().click();
    await gaps.getByRole('button', { name: /Rebuild plan/ }).waitFor();
    await gaps.getByRole('button', { name: 'Open Profile' }).click();
    await page.getByRole('heading', { name: 'Profile & brain', exact: true }).waitFor();

    // Campaigns: create (manual, no liveness), edit, pause, resume, delete and undo.
    await nav(page, 'Campaigns').click();
    await page.getByRole('heading', { name: 'Campaigns', exact: true }).waitFor();
    await page.getByRole('button', { name: 'New campaign' }).first().click();
    let campaign = page.getByRole('form', { name: 'New campaign' });
    await campaign.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'New campaign' }).first().click();
    campaign = page.getByRole('form', { name: 'New campaign' });
    await campaign.getByLabel('Campaign name').fill('Boston mechanical roles');
    await campaign.getByLabel('Role keywords').fill('Mechanical Engineer, Test Engineer');
    await campaign.getByLabel('Locations').fill('Boston, Remote');
    await campaign.getByLabel('Leave out').fill('Senior');
    await campaign.getByLabel('Schedule').selectOption('manual');
    await campaign.getByLabel('Evaluate automatically per day').fill('0');
    await campaign.getByRole('checkbox', { name: /Beta Labs/ }).check();
    await campaign.getByRole('checkbox', { name: /Beta Labs/ }).uncheck();
    await campaign.getByRole('checkbox', { name: /Acme Robotics/ }).check();
    await campaign.locator('input[name="liveness"]').uncheck();
    await campaign.locator('input[name="desktop"]').check();
    await campaign.getByRole('button', { name: 'Create campaign' }).click();
    await toastSays(page, 'Campaign created. Run it when you are ready.');
    const card = page.locator('article, section').filter({ hasText: 'Boston mechanical roles' }).filter({ has: page.getByRole('button', { name: 'Edit' }) }).last();
    await card.getByText('Manual', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Edit' }).click();
    const edit = page.getByRole('form', { name: 'Edit Boston mechanical roles' });
    await edit.getByLabel('Campaign name').fill('Boston test roles');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await toastSays(page, 'Campaign saved.');
    const saved = page.locator('article, section').filter({ hasText: 'Boston test roles' }).filter({ has: page.getByRole('button', { name: 'Edit' }) }).last();
    await saved.getByRole('button', { name: 'Pause' }).click();
    await toastSays(page, 'Boston test roles paused.');
    await saved.getByRole('button', { name: 'Resume' }).click();
    await toastSays(page, 'Boston test roles resumed.');
    // Wait for refresh() to finish flipping the button back to Pause before opening delete confirmation.
    await saved.getByRole('button', { name: 'Pause' }).waitFor();
    await saved.getByRole('button', { name: 'Delete Boston test roles' }).click();
    await page.getByRole('group', { name: 'Confirm delete' }).getByRole('button', { name: 'Delete campaign' }).click();
    await page.getByRole('status').filter({ hasText: 'Deleted “Boston test roles”.' }).getByRole('button', { name: /Undo/ }).click();
    await page.locator('article, section').filter({ hasText: 'Boston test roles' }).first().waitFor();
    assert.deepEqual(external, []);
    // The empty paste above was refused by the server (400), which Chromium logs.
    assert.deepEqual(errors, ['console: Failed to load resource: the server responded with a status of 400 (Bad Request)']);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('assistant conversation: proposals edited, saved, undone and declined; streaming; panel requests; stop; failures; clearing', { timeout: 120000 }, async () => {
  const ws = await workspace();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-app');
  try {
    const { context, page, errors, external } = await appPage(browser, ws.base);
    await page.goto(ws.base);
    const composer = page.getByRole('textbox', { name: 'Message Plainhand' });
    const log = page.getByRole('log', { name: 'Conversation with Plainhand' });
    const say = async text => {
      await composer.fill(text);
      await page.locator('.composer button[type="submit"]:enabled').waitFor();
      await composer.press('Enter');
    };
    await composer.waitFor();
    let undoAttempts = 0;
    await page.route('**/api/agent/undo', route => {
      undoAttempts++;
      if (undoAttempts === 1) return route.fulfill({ status: 503, json: { error: 'Undo is temporarily unavailable.' } });
      if (undoAttempts === 4) {
        const { undoToken } = route.request().postDataJSON();
        ws.app.agent.undos.get(undoToken).expires = 0;
      }
      return route.fallback();
    });
    const requestStarted = gate();
    const finishRequest = gate();
    await page.route('**/api/agent/message', async route => {
      if (route.request().postDataJSON().text === 'What is the next step for Acme?') {
        requestStarted.open();
        await finishRequest.promise;
      }
      await route.fallback();
    });
    // Shift+Enter adds a line instead of sending; an empty message is never sent.
    await composer.press('Enter');
    await composer.fill('first line');
    await composer.press('Shift+Enter');
    assert.equal(await log.locator('.message').count(), 0);
    // A suggested question fills the composer.
    const ideas = page.getByRole('group', { name: 'Suggested questions' });
    await ideas.getByRole('button').first().click();
    assert.notEqual(await composer.inputValue(), '');

    // A proposal: edit it, save it, then undo it.
    await say('What is the next step for Acme?');
    try {
      await requestStarted.promise;
      await nav(page, 'Settings').click();
      await composer.waitFor({ state: 'detached' });
      await nav(page, 'Home').click();
      await composer.fill('Keep this new draft while the request is starting.');
    } finally {
      finishRequest.open();
    }
    const proposal = log.locator('.proposal').first();
    await proposal.getByText('Proposed change').waitFor();
    // Remount again to read the shared draft after the original send completes.
    await nav(page, 'Settings').click();
    await nav(page, 'Home').click();
    assert.equal(await composer.inputValue(), 'Keep this new draft while the request is starting.');
    await proposal.getByRole('button', { name: /^Edit: / }).click();
    const text = proposal.getByLabel('What happens next?');
    await text.fill('Send a thank-you note to Priya and Dana');
    await proposal.press('Escape');
    await proposal.getByRole('button', { name: /^Edit: / }).click();
    await proposal.getByLabel('What happens next?').fill('Send a thank-you note to Priya and Dana');
    await proposal.getByRole('button', { name: /^Save: / }).click();
    await proposal.getByText('Saved with your edits.').waitFor();
    await proposal.getByRole('button', { name: /^Undo: / }).waitFor();
    assert.equal((await ws.job(ws.ids.acme)).record.nextAction.text, 'Send a thank-you note to Priya and Dana');
    await proposal.getByRole('button', { name: /^Undo: / }).click();
    await toastSays(page, 'Undo is temporarily unavailable.');
    await proposal.getByRole('button', { name: /^Undo: / }).click();
    await toastSays(page, 'Undone. Those changes were reversed.');
    await proposal.getByText('Undone').first().waitFor();

    // A proposal declined.
    await say('Draft a note for Beta please');
    const second = log.locator('.proposal').nth(1);
    await second.getByRole('button', { name: /^Decline: / }).click();
    await second.getByText('Declined', { exact: false }).first().waitFor();

    // A conflicting workspace edit makes one rollback unsafe and consumes the group token.
    const acmeNextAction = (await ws.job(ws.ids.acme)).record?.nextAction;
    await say('Please update the Beta reminder');
    const partial = log.locator('.proposal').nth(2);
    const saveRefresh = page.waitForResponse('**/api/state');
    await partial.getByRole('button', { name: 'Save all 2 changes' }).click();
    await saveRefresh;
    const partialUndo = partial.getByRole('button', { name: /^Undo: / });
    await partialUndo.waitFor();
    assert.equal((await ws.job(ws.ids.acme)).record.nextAction.text, 'Email Acme this week');
    await ws.app.registry.run('record.setNextAction', { jobId: ws.ids.beta, text: 'Keep the newer reminder', due: inDays(4) });
    const workspaceRefresh = page.waitForResponse('**/api/state');
    await partialUndo.click();
    await toastSays(page, 'This application record changed since; undo is no longer safe.');
    await partialUndo.waitFor({ state: 'detached' });
    await partial.getByText('Partially undone', { exact: true }).waitFor();
    assert.ok((await workspaceRefresh).ok());
    assert.deepEqual((await ws.job(ws.ids.acme)).record?.nextAction, acmeNextAction);
    assert.equal((await ws.job(ws.ids.beta)).record.nextAction.text, 'Keep the newer reminder');

    // The server can expire a token while the browser still shows Undo.
    await say('Please set the Acme reminder');
    const expired = log.locator('.proposal').nth(3);
    await expired.getByRole('button', { name: /^Save: / }).click();
    const expiredUndo = expired.getByRole('button', { name: /^Undo: / });
    await expiredUndo.click();
    await toastSays(page, 'This change can no longer be undone.');
    await expiredUndo.waitFor({ state: 'detached' });
    await expired.getByText('Saved', { exact: true }).waitFor();
    assert.equal((await ws.job(ws.ids.acme)).record.nextAction.text, 'Follow up with Acme');

    // A streamed answer with no proposal.
    await say('So what is due this week?');
    const answer = log.locator('.message.from-assistant:not(.streaming)').getByText('Only the thank-you note to Priya is due.');
    await answer.waitFor();

    // The assistant opens a panel for the candidate, and the message links to it.
    const openPacketRequest = page.waitForResponse(response => response.url().endsWith('/api/agent/message')
      && response.request().postDataJSON().text === 'Please open the Acme packet');
    await say('Please open the Acme packet');
    assert.equal((await openPacketRequest).status(), 202);
    await log.getByText('I opened the packet for you.').waitFor();
    await page.locator('aside.context').getByRole('tab', { name: 'Packet', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Close panel' }).click();
    await log.locator('.message-links').getByRole('button').last().click();
    await page.locator('aside.context').getByRole('tab', { name: 'Packet', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Close panel' }).click();

    // Stop a long reply.
    await say('Write me a long essay');
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();

    // A reply that fails says so.
    await say('Just break please');
    await page.getByText(/This reply did not finish|The provider stopped answering/).first().waitFor();
    assert.equal(ws.conversation.remaining(), 0, 'every scripted reply was used');

    // Clear the conversation (Workspace page).
    await nav(page, 'Settings').click();
    await page.getByRole('button', { name: 'Clear conversation' }).click();
    const dialog = page.getByRole('dialog', { name: 'Clear the conversation?' });
    await dialog.getByRole('button', { name: 'Keep it' }).click();
    await page.getByRole('button', { name: 'Clear conversation' }).click();
    await dialog.getByRole('button', { name: /Clear/ }).last().click();
    await dialog.waitFor({ state: 'detached' });
    await nav(page, 'Home').click();
    await log.locator('.message').first().waitFor({ state: 'detached' });
    assert.equal(undoAttempts, 4);
    assert.deepEqual(external, []);
    assert.deepEqual(errors.map(error => error.match(/status of (\d+)/)?.[1]), ['503', '400', '400']);
    await context.close();
  } finally {
    await browser.close();
  }
});

// The browser's service worker container and display-mode query are replaced before the
// app loads, so install prompts, a waiting update and standalone mode are driven exactly.
function fakePwaPlatform() {
  const posted = [];
  const listeners = {};
  const worker = state => ({ state, listeners: {}, postMessage(message) { posted.push(message); }, addEventListener(type, fn) { this.listeners[type] = fn; } });
  const registration = { waiting: worker('installed'), installing: null, listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } };
  const container = new EventTarget();
  Object.assign(container, { controller: worker('activated'), register: async () => registration, ready: Promise.resolve(registration), getRegistration: async () => registration });
  Object.defineProperty(navigator, 'serviceWorker', { value: container, configurable: true });
  const standalone = Object.assign(new EventTarget(), { matches: false, media: '(display-mode: standalone)' });
  const realMatchMedia = window.matchMedia.bind(window);
  window.matchMedia = query => query === '(display-mode: standalone)' ? standalone : realMatchMedia(query);
  window.__pwa = {
    posted, standalone,
    update() { const next = worker('installing'); registration.installing = next; registration.listeners.updatefound(); next.state = 'installed'; next.listeners.statechange(); },
    emptyUpdate() { registration.installing = null; registration.listeners.updatefound(); },
    standaloneOn() { standalone.matches = true; standalone.dispatchEvent(Object.assign(new Event('change'), { matches: true })); },
    prompt(outcome) {
      const event = new Event('beforeinstallprompt', { cancelable: true });
      event.prompt = async () => { if (outcome === 'prompt-rejected') throw new Error('The install prompt is no longer available.'); };
      event.userChoice = outcome === 'broken'
        ? { then: (resolve, reject) => reject(new Error('The install prompt went away.')) }
        : Promise.resolve({ outcome });
      window.dispatchEvent(event);
    },
  };
}

test('installable app: install prompt accepted, dismissed or broken; installed event; standalone mode; a waiting update; iPhone guide', { timeout: 90000 }, async () => {
  const ws = await workspace();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-app');
  try {
    const { context, page, errors, external } = await appPage(browser, ws.base, { viewport: { width: 1280, height: 900 } });
    await page.addInitScript(fakePwaPlatform);
    await page.goto(ws.base);
    // A worker already waiting when the page opens: the banner offers Reload.
    const banner = page.getByRole('status').filter({ hasText: 'A new version of Plainhand is ready.' });
    await banner.waitFor();
    await banner.getByRole('button', { name: 'Reload' }).click();
    assert.deepEqual(await page.evaluate(() => window.__pwa.posted), [{ type: 'SKIP_WAITING' }], 'Reload asks the waiting worker to take over');
    await page.evaluate(() => { window.__pwa.emptyUpdate(); window.__pwa.update(); });
    await banner.waitFor();
    // Install prompt: accepted, dismissed, and a prompt whose answer never comes.
    const install = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Install app' });
    for (const outcome of ['dismissed', 'broken', 'prompt-rejected', 'accepted']) {
      await page.evaluate(o => window.__pwa.prompt(o), outcome);
      await install.click();
      await install.waitFor({ state: 'detached' });
    }
    await toastSays(page, 'Installing Plainhand on your device…');
    await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
    await toastSays(page, 'Plainhand was added to your home screen.');
    await nav(page, 'Settings').click();
    await page.getByText('Installed as app').waitFor();
    // Standalone (opened from the home screen): a refresh button replaces pull-to-refresh.
    await page.evaluate(() => window.__pwa.standaloneOn());
    await page.getByRole('button', { name: 'Refresh' }).click();
    await toastSays(page, 'Refreshed.');
    // The install card's choice is remembered.
    assert.equal(await page.evaluate(async () => { (await import('/ui/pwa.mjs')).dismissInstallPrompt(); return localStorage.getItem('plainhand.pwa.installDismissed'); }), '1');
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await context.close();

    // iPhone Safari: the nav offers the Add to Home Screen guide.
    const iphone = await appPage(browser, ws.base, { viewport: { width: 390, height: 844 }, contextOptions: { isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' } });
    await iphone.page.goto(ws.base);
    await iphone.page.getByRole('button', { name: 'More sections' }).click();
    await iphone.page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Add to Home Screen' }).click();
    const guide = iphone.page.getByRole('dialog', { name: 'Install Plainhand on iPhone' });
    await guide.waitFor();
    await guide.getByRole('button', { name: 'Done' }).click();
    await guide.waitFor({ state: 'detached' });
    assert.deepEqual(iphone.external, []);
    assert.deepEqual(iphone.errors, []);
    await iphone.context.close();
  } finally {
    await browser.close();
  }
});

test('application review edits stable fields, shows the presubmit check and falls back to the manual kit', { timeout: 45000 }, async t => {
  const ws = await startWorkspace();
  t.after(() => ws.close());
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-app');
  try {
    const { context, page, errors, external } = await appPage(browser, ws.base);
    const plan = {
      observation: { state: 'login', message: 'Sign in to the fixture employer.', liveUrl: 'https://employer.example/test' },
      navigation: ['fixture-step'], steps: ['fixture-step'],
      warning: 'Review the fixture answers.',
      questions: [{ question: 'Confirm your preferred location.' }],
      fields: [
        { key: 'name', label: 'Full name', type: 'text', required: true },
        { key: 'where', label: 'Location', type: 'select-one', options: [{ label: 'Boston', value: 'boston' }] },
        { key: 'document', label: 'Resume/CV', type: 'file' },
        { key: 'project', label: 'Project summary', type: 'textarea', sectionContext: { label: 'Experience', index: 0, count: 2 } },
      ],
      answers: { name: candidate.name, document: '__resume__' },
      check: {
        ready: false, summary: { filled: 1, flagged: 1, mismatched: 1, requiredFlagged: 1 },
        documentChecks: [{ key: 'document', label: 'Resume/CV', text: 'Confirm the preview.' }],
        items: [
          { key: 'name', label: 'Full name', status: 'filled', source: 'profile' },
          { key: 'where', label: 'Location', status: 'flagged', required: true },
          { key: 'project', label: 'Project summary', status: 'mismatch', text: 'Verify in browser.' },
        ],
      },
    };
    const calls = [];
    await page.route('**/api/browser/*', async route => {
      const request = route.request();
      const action = new URL(request.url()).pathname.split('/').at(-1);
      calls.push({ action, ...request.postDataJSON() });
      const misses = [{ key: 'where', label: 'Location', why: 'no-match' }];
      // What the server journals for a fill: the checkpoint the page reads back on refresh.
      if (action === 'fill') await ws.app.workspace.mutate(state => {
        const job = state.jobs.find(j => j.id === ws.ids.acme);
        job.browserCheckpoint = { at: new Date().toISOString(), packetHash: job.approvedHash, navigation: [], result: { filled: ['Full name'], skipped: ['Location'], failed: [], uploads: [], kept: [], misses }, check: { ready: false, summary: { filled: 12, flagged: 11, mismatched: 0, requiredFlagged: 8 }, items: [{ key: 'where', label: 'Location', status: 'flagged', required: true, reason: 'choice', text: 'Choose the option that applies to you.' }] } };
      });
      const results = { open: plan, fill: { filled: ['name', 'where'], offered: 1, misses }, attention: { message: 'The fixture window is ready.' },
        autofill: { ...plan, steps: [{ at: new Date().toISOString(), filled: ['Full name'], skipped: ['Location'] }], observation: { state: 'needs-answers', message: 'Plainhand filled what it could on this page.' } } };
      await route.fulfill(action in results ? { json: results[action] } : { status: 409, json: { error: 'The fixture browser is unavailable.' } });
    });
    await page.goto(ws.base);
    const panel = await openRole(page, 'Graduate Engineer', 'Apply');
    await panel.getByRole('button', { name: 'Review application packet' }).click();
    await panel.getByRole('checkbox', { name: /I have reviewed/ }).check();
    await panel.getByRole('button', { name: 'Approve this packet' }).click();
    await panel.getByRole('button', { name: 'Continue to the application form' }).click();
    await panel.getByRole('button', { name: 'Open & inspect application' }).click();
    await panel.getByText('Sign in to the fixture employer.').waitFor();
    await panel.getByRole('button', { name: 'Handle sign-in or verification' }).click();
    await toastSays(page, 'The fixture window is ready.');
    await panel.getByRole('heading', { name: 'What Plainhand will fill' }).waitFor();
    await panel.getByText('Confirm the preview.').waitFor();
    const name = panel.getByRole('textbox', { name: /^Full name/ });
    await name.fill('X'.repeat(119));
    await name.press('End');
    await name.pressSequentially(' Y');
    assert.equal(await name.inputValue(), 'X'.repeat(119) + ' Y');
    assert.equal(await name.evaluate(el => el === document.activeElement && el.tagName === 'INPUT'), true);
    await panel.getByLabel('Location', { exact: true }).selectOption('boston');
    await panel.getByLabel('Experience 1/2 — Project summary').fill('Tested the fixture chassis.');
    await panel.getByRole('button', { name: 'Fill these reviewed answers' }).click();
    await toastSays(page, '2 fields filled.');
    // The plan is history once the fill ran (audit 2026-12-06, F): the review form collapses
    // and the checkpoint says, in words, which planned answer did not go in and why.
    await panel.getByRole('heading', { name: 'Review the form answers' }).waitFor({ state: 'hidden' });
    await panel.getByText('1 planned answer did not go in', { exact: true }).waitFor();
    assert.match(await panel.locator('section[aria-labelledby="ap-checkpoint"]').innerText(), /Location[\s\S]*no option that matches this answer/);
    assert.match(await panel.locator('section[aria-labelledby="ap-checkpoint"] p.muted-text').first().innerText(), /^12 filled · 11 left for you/);
    await panel.getByText('The answers you reviewed before filling').click();
    await panel.getByRole('heading', { name: 'Review the form answers' }).waitFor();
    assert.deepEqual(calls.at(-1), { action: 'fill', id: ws.ids.acme, answers: { name: 'X'.repeat(119) + ' Y', document: '__resume__', where: 'boston', project: 'Tested the fixture chassis.' } });
    // "Autofill to final review" fills in the same request (live Stripe run, 2026-12-07):
    // its plan arrives already filled, so the review list starts collapsed too.
    await panel.getByText('The answers you reviewed before filling').click();
    await panel.getByRole('heading', { name: 'Review the form answers' }).waitFor({ state: 'hidden' });
    await panel.getByRole('button', { name: 'Autofill to final review' }).click();
    await panel.getByText('Plainhand filled what it could on this page.').waitFor();
    await panel.getByText('The answers you reviewed before filling').waitFor();
    await panel.getByRole('heading', { name: 'Review the form answers' }).waitFor({ state: 'hidden' });
    await panel.getByRole('button', { name: 'Resume inspection' }).click();
    await toastSays(page, 'The fixture browser is unavailable.');
    await panel.getByRole('heading', { name: 'Apply by hand' }).waitFor();
    await panel.getByRole('button', { name: 'I submitted this application' }).click();
    await page.getByRole('button', { name: 'Not yet' }).click();
    assert.equal((await ws.job(ws.ids.acme)).submittedAt || null, null);
    assert.deepEqual(calls.map(call => call.action), ['open', 'attention', 'fill', 'autofill', 'resume']);
    assert.deepEqual(external, []);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /status of 409/);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('profile imports and reviews a resume, configures format and writing voice, and manages workspace settings', { timeout: 45000 }, async () => {
  const local = await startLocal();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-app');
  try {
    const { context, page, errors, external } = await appPage(browser, local.base);
    await local.app.workspace.saveProfile(candidate, (await local.app.workspace.load()).revision);
    await local.app.workspace.mutate(state => { state.provider = 'codex'; });
    let signIn = { status: 'signed-out' };
    await page.route('**/api/providers', route => route.fulfill({ json: [
      { id: 'codex', name: 'Codex', installed: true, auth: 'signed-in' },
      { id: 'claude', name: 'Claude', install: 'npm install fixture-connector', installed: false, installable: false },
      { id: 'chatgpt', name: 'ChatGPT', signIn },
    ] }));
    const oauthCalls = [];
    await page.route('**/api/providers/chatgpt/*', route => {
      const operation = new URL(route.request().url()).pathname.split('/').at(-1);
      oauthCalls.push(operation);
      if (operation === 'signin') {
        return route.fulfill({ json: { url: 'https://accounts.example/sign-in', message: 'Finish fixture sign-in.' } });
      }
      signIn = operation === 'status'
        ? { status: 'signed-in', email: 'fixture@example.invalid' }
        : { status: 'signed-out', message: 'Fixture account signed out.' };
      return route.fulfill({ json: signIn });
    });
    await page.route('**/api/provider/test', route => {
      assert.deepEqual(route.request().postDataJSON(), { id: 'chatgpt' });
      return route.fulfill({ json: { ok: true } });
    });
    await page.route('**/api/format/preview', route => route.fulfill({ json: {
      image: 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%221%22%20height=%221%22/%3E',
    } }));
    await page.goto(local.base);
    await nav(page, 'Profile & brain').click();
    await page.getByRole('button', { name: /Your basics and resume/ }).click();
    const resume = page.getByLabel('Your resume', { exact: true });
    const replacement = candidate.resume + '\nBuilt a synthetic sensor fixture.';
    await page.locator('#resume-file').setInputFiles({ name: 'resume.md', mimeType: 'text/markdown', buffer: Buffer.from(replacement) });
    // The message names the contact field the file did not give (the fixture profile has no phone)
    // instead of claiming everything was filled.
    await toastSays(page, 'Resume imported. I could not find your phone number in the file. Please type it in above. Check everything, then save your profile.');
    assert.equal(await resume.inputValue(), replacement);
    assert.equal((await local.app.workspace.load()).profile.resume, candidate.resume);
    await page.getByRole('button', { name: 'Save my profile' }).click();
    await toastSays(page, 'Profile saved.');
    assert.match((await local.app.workspace.load()).profile.resume, /Built a synthetic sensor fixture/);

    await page.getByRole('button', { name: /Your resume format/ }).click();
    const format = page.getByRole('region', { name: 'Your resume format' });
    await format.getByLabel('Page', { exact: true }).selectOption('a4');
    await format.getByLabel('Side margins (in)').fill('0.8');
    await format.getByLabel('Section names, in order').fill('Education, Projects, Skills');
    await format.getByRole('button', { name: 'Preview', exact: true }).click();
    await format.getByRole('img', { name: 'Preview of a resume in this format' }).waitFor();
    await format.getByRole('button', { name: 'Save format' }).click();
    await toastSays(page, 'Format saved.');
    const saved = (await local.app.workspace.load()).resumeFormat;
    assert.deepEqual([saved.page, saved.margins.left, saved.margins.right], ['a4', 0.8, 0.8]);
    // Saving the format opens the next step (audit 2026-12); reopen this one to carry on.
    await page.getByRole('button', { name: /^3 Tell your story/ }).and(page.locator('[aria-expanded="true"]')).waitFor();
    await page.getByRole('button', { name: /Your resume format/ }).click();
    await format.getByRole('button', { name: 'Use the default', exact: true }).click();
    await format.getByRole('img').waitFor({ state: 'detached' });

    const story = page.getByRole('button', { name: /^3 Tell your story/ });
    if (await story.getAttribute('aria-expanded') === 'false') await story.click();
    await page.getByLabel('Title (optional)').fill('Fixture team note');
    await page.getByLabel('Your writing').fill('I finished the fixture checks this afternoon. I will compare the readings tomorrow and send the test notes to the team.');
    await page.getByRole('button', { name: 'Add writing sample' }).click();
    await page.getByText('Fixture team note', { exact: true }).waitFor();
    await page.getByRole('region', { name: 'How you write' }).getByRole('button', { name: 'Remove' }).click();
    await page.getByText('Fixture team note', { exact: true }).waitFor({ state: 'detached' });

    await page.getByRole('navigation', { name: 'Main navigation' }).locator('a[href="#connections"]').click();
    // One question first; only the chosen AI's steps are shown.
    await page.getByRole('radio', { name: /None of these yet/ }).check();
    await page.getByRole('heading', { name: 'Getting an AI for Plainhand' }).waitFor();
    await page.getByRole('radio', { name: /Claude Pro or Max/ }).check();
    assert.equal(await page.getByRole('region', { name: 'Sign in with ChatGPT' }).count(), 0, 'Only the chosen AI is shown.');
    const copy = page.getByRole('button', { name: 'Copy the Claude install command' });
    const clipboard = async available => page.evaluate(enabled => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: enabled ? { writeText: async text => { window.fixtureClipboard = text; } } : undefined });
    }, available);
    await clipboard(false);
    await copy.click();
    await toastSays(page, 'Copy failed. Select the command and copy it yourself.');
    await clipboard(true);
    await copy.click();
    await toastSays(page, 'Copied to clipboard.');
    assert.equal(await page.evaluate(() => window.fixtureClipboard), 'npm install fixture-connector');
    await page.evaluate(() => {
      window.fixtureSignInTab = { opener: window, location: {} };
      window.open = () => window.fixtureSignInTab;
    });
    await page.getByRole('radio', { name: /ChatGPT Plus or Pro/ }).check();
    // Codex is already signed in in this fixture, so it is shown first; direct sign-in is the other way.
    await page.getByText('Sign in with ChatGPT directly instead').click();
    const chatgpt = page.getByRole('region', { name: 'Sign in with ChatGPT' });
    await chatgpt.getByRole('button', { name: 'Continue with ChatGPT' }).click();
    await chatgpt.getByRole('link', { name: 'Open the sign-in page' }).waitFor();
    assert.deepEqual(await page.evaluate(() => [window.fixtureSignInTab.location.href, window.fixtureSignInTab.opener]), ['https://accounts.example/sign-in', null]);
    await chatgpt.getByText('Signed in as fixture@example.invalid.').waitFor();
    await chatgpt.getByRole('button', { name: 'Check and use' }).click();
    await toastSays(page, 'ChatGPT works.');
    await chatgpt.getByRole('button', { name: 'Sign out', exact: true }).click();
    await toastSays(page, 'Fixture account signed out.');
    assert.deepEqual(oauthCalls, ['signin', 'status', 'signout']);

    await nav(page, 'Settings').click();
    await page.getByLabel('Order of experience on each tailored resume').selectOption('match');
    await page.waitForFunction(async () => (await import('/ui/core.mjs')).store.state.roleOrder === 'match');
    const location = page.getByRole('switch', { name: /^Location/ });
    const locationRow = page.locator('li.share-row', { hasText: 'Location' });
    await location.uncheck();
    await toastSays(page, 'No longer shared.');
    await locationRow.getByText('Not shared', { exact: true }).waitFor();
    await location.check();
    await toastSays(page, 'Shared again with your AI.');
    await locationRow.getByText('Shared', { exact: true }).waitFor();
    assert.equal(await page.getByRole('radio', { name: /^Prepare strong matches/ }).isDisabled(), true);

    const upload = page.getByLabel('Import a workspace export');
    await upload.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{bad json') });
    await toastSays(page, 'it is not valid JSON');
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export workspace' }).click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), 'plainhand-workspace.json');
    await upload.setInputFiles(await download.path());
    const dialog = page.getByRole('dialog', { name: 'Import these files?' });
    await dialog.waitFor();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
    await local.close();
  }
});

test('phone: a failed low-fit decision keeps the reason and retries without another evaluation', { timeout: 30000 }, async () => {
  const ws = await startWorkspace();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'web-ui-full-app');
  try {
    const { page, errors, external } = await appPage(browser, ws.base, {
      viewport: { width: 375, height: 812 }, contextOptions: { hasTouch: true, isMobile: true },
    });
    const before = await ws.job(ws.ids.beta);
    await page.goto(ws.base + '/#jobs');
    await page.locator('.job-title', { hasText: 'Test Engineer' }).first().tap();
    const sheet = page.getByRole('dialog', { name: 'Test Engineer at Beta Labs' });
    const reason = sheet.getByLabel('Why pursue this role despite the fit score?');
    const save = sheet.getByRole('button', { name: 'Save and choose role' });
    const text = 'I want to design the test rigs used in this lab.';
    await reason.fill(text);
    await page.route('**/api/jobs/update', route => route.fulfill({ status: 503, json: { error: 'Please retry this save.' } }), { times: 1 });
    await save.tap();
    await sheet.getByRole('alert').filter({ hasText: 'Please retry this save.' }).waitFor();
    assert.equal(await reason.inputValue(), text);
    assert.ok(!(await ws.job(ws.ids.beta)).selected);
    assert.ok(await sheet.locator('.decision-box').evaluate(el => el.scrollWidth <= el.clientWidth));
    await save.tap();
    await sheet.getByRole('button', { name: 'Prepare application' }).waitFor();
    const saved = await ws.job(ws.ids.beta);
    assert.equal(saved.selected, true);
    assert.equal(saved.overrideReason, text);
    assert.deepEqual(saved.evaluation, before.evaluation);
    assert.deepEqual(external, []);
    // Chromium logs the intentionally rejected save once.
    assert.deepEqual(errors.filter(line => !/^console: Failed to load resource: the server responded with a status of 503/.test(line)), []);
  } finally {
    await browser.close();
    await ws.close();
  }
});
