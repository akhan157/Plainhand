// Cloud-lane browser coverage for the parts of Plainhand that run outside the web app:
// the remote dashboard (dashboard-web/app.js and its service worker) and the browser
// extension's toolbar popup (extension/popup/popup.js with background/oauth.js) and
// content script (extension/content/fill.js).
//
// The dashboard and the popup are served from local fixture servers with synthetic data;
// the popup gets a recording chrome.* fake so every state (signed out, signed in, saving,
// filling, frame access, errors, account, sign-out) is reachable, and the real unpacked
// extension is loaded too. A fake OAuth server on 127.0.0.1 answers sign-in. No request
// leaves the machine (others are aborted and counted) and nothing is ever submitted.
// Chromium V8 coverage is written when PLAINHAND_BROWSER_COVERAGE names a directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { attachBrowserCoverage } from './helpers/browser-coverage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DASH = path.join(ROOT, 'dashboard-web');
const EXTENSION = path.join(ROOT, 'extension');
const DASH_SW = path.join(DASH, 'sw.js');

// ── Service worker harness (same as tests/test-web-ui-full-coverage.mjs) ────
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
  assert.deepEqual(out.listeners, ['activate', 'fetch', 'install', 'message']);
  const precache = app
    ? ['/css/app.css', '/css/tokens.css', '/favicon.svg', '/manifest.webmanifest', '/offline.html', '/theme.js']
    : ['/assets/favicon.svg', '/assets/login.css', '/assets/terminal.css', '/manifest.webmanifest', '/offline.html'];
  assert.deepEqual(out.precached, precache, 'precache keeps going past a failed URL and caches only public shell files');
  assert.equal(out.firstInstallSkips, 1, 'the first install takes over at once');
  assert.equal(out.updateInstallSkips, 0, 'an update waits for the Reload button');
  assert.deepEqual(out.deleted, app ? ['plainhand-shell-v-old', 'plainhand-shell-v0'] : ['plainhand-dashboard-shell-v-old', 'plainhand-dashboard-shell-v0']);
  assert.equal(out.claimed, 1);
  assert.equal(out.messageSkips, 1, 'only SKIP_WAITING activates the waiting worker');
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


test('dashboard-web/sw.js in a mock ServiceWorkerGlobalScope (Node): install, activate, privacy bypass and caching', async () => {
  assertSwScenarios(await runSwInNode(DASH_SW, 'dashboard'), 'dashboard');
});

test('dashboard-web/sw.js in a mock ServiceWorkerGlobalScope (Chromium) behaves the same', async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-dashboard-sw');
  try { assertSwScenarios(await runSwInChromium(browser, DASH_SW, 'dashboard'), 'dashboard'); }
  finally { await browser.close(); }
});

// ── Local fixture servers ───────────────────────────────────────────────────
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
async function sendFile(res, file, headers = {}) {
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', ...headers });
    res.end(body);
  } catch { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":"Not found"}'); }
}
function inside(base, relative) {
  const file = path.resolve(base, relative);
  return file.startsWith(base + path.sep) ? file : null;
}
async function serve(handler) {
  const server = http.createServer((req, res) => Promise.resolve(handler(req, res, new URL(req.url, 'http://127.0.0.1'))).catch(error => { res.writeHead(500); res.end(String(error)); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }) };
}
async function guardNetwork(context, base) {
  const external = [];
  const allowedOrigin = new URL(base).origin;
  await context.route(url => url.origin !== allowedOrigin && !/^(data|blob|about|chrome-extension):/.test(url.protocol), route => { external.push(route.request().url()); return route.abort(); });
  return external;
}
function watchErrors(page, errors, label = '') {
  page.on('pageerror', e => errors.push(`${label}pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${label}console: ${m.text()}`); });
}

// A synthetic tracker: four applications (one fully documented, one with no timeline or
// files), three pending scan rows, workflow health and optional ledger sources.
function dashboardPayload({ generation = 1 } = {}) {
  const app = (id, company, role, statusId, status, score, date, extra = {}) => ({
    id, company, role, statusId, status, score, scoreRaw: score ? `${score}/5` : 'n/a', date, notes: '', reportUrl: `/file/reports/${String(id).padStart(3, '0')}-${company.toLowerCase().replace(/\W+/g, '-')}.md`,
    reportSummary: { tldr: `${company} summary`, verdict: '', url: `https://jobs.example.invalid/${id}` }, outputFiles: [], timeline: null, ...extra,
  });
  return {
    generatedAt: '2026-11-30T12:00:00.000Z',
    counts: { all: 4, actionable: 1, withPdf: 1 },
    states: [{ id: 'applied', label: 'Applied', count: 1 }, { id: 'evaluated', label: 'Evaluated', count: 2 }, { id: 'interview', label: 'Interview', count: 1 }],
    apps: [
      app(1, 'Example Robotics', 'Demo Platform Engineer', 'applied', 'Applied', 4.6, '2026-11-20', {
        notes: 'Referred by a <teammate>', reportSummary: { tldr: 'Strong fit', verdict: 'Apply now', url: 'https://jobs.example.invalid/1', remote: 'Hybrid', comp: '$90k', archetype: 'Builder' },
        outputFiles: [{ name: 'cv-example-robotics.pdf', url: '/file/output/cv-example-robotics.pdf' }, { name: 'cover-example-robotics.pdf', url: '/file/output/cover-example-robotics.pdf' }],
        timeline: {
          nextAction: 'Send references', followUp: { nextDate: '2026-12-03', last: { date: '2026-11-25', contact: 'Dana Lee' } },
          statusHistory: [{ status: 'Evaluated', date: '2026-11-18' }, { status: 'Applied' }],
          artifacts: [{ kind: 'cv', path: 'output/cv-example-robotics.pdf', url: '/file/output/cv-example-robotics.pdf', status: 'final' }, { kind: 'notes' }],
          contacts: [{ name: 'Dana Lee', type: 'recruiter', email: 'dana@example.invalid', notes: 'Prefers email' }, {}],
          interviews: [{ stage: 'Case interview', date: '2026-12-04', interviewer: 'Sam Rivera', preparation: 'Walk through a model' }, {}],
        },
      }),
      app(2, 'Fictional Transit Labs', 'Demo Systems Engineer', 'evaluated', 'Evaluated', 3.9, '2026-11-22', { timeline: { statusHistory: [], artifacts: [], contacts: [], interviews: [] } }),
      app(3, 'Acme Analytics', 'Data Analyst', 'interview', 'Interview', 4.2, '2026-11-10', { reportUrl: '', reportSummary: null, notes: 'Phone screen went well' }),
      app(4, 'Zephyr Labs', `Research Analyst${generation > 1 ? ' II' : ''}`, 'evaluated', 'Evaluated', 0, '2026-11-22'),
    ],
    pending: { count: 3, items: [
      { section: 'New this week', company: 'Northbank Financial', role: 'Financial Analyst', location: 'Boston, MA', comp: '$80k', note: 'Sample note', url: 'https://jobs.example.invalid/p1' },
      { section: 'New this week', company: 'Cedar Insurance', role: 'Risk Analyst' },
      { section: 'Older', sourceLine: '- [ ] https://jobs.example.invalid/p3 | Unknown role' },
    ] },
    workflow: { health: { overdue: 1, due: 2 }, followUpQueue: [{ items: [{}, {}] }, { items: null }] },
    timelineSources: { tracker: { status: 'ok' }, contacts: { status: 'ok' }, interviews: { status: 'missing' } },
  };
}

async function startDashboard() {
  const control = { mode: 'ok', generation: 1, dataRequests: 0, workerVersion: 1 };
  const site = await serve(async (req, res, url) => {
    const p = url.pathname;
    if (p === '/api/apps') {
      control.dataRequests++;
      if (control.mode === 'error') { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end('{"error":"Server error"}'); }
      if (control.mode === 'broken') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{not json'); }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(dashboardPayload(control)));
    }
    if (p === '/' || p === '/index.html') return sendFile(res, path.join(DASH, 'terminal.html'));
    if (p === '/sw.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' });
      return res.end(`// dashboard shell ${control.workerVersion}\n` + await readFile(DASH_SW, 'utf8'));
    }
    if (['/offline.html', '/manifest.webmanifest', '/apple-touch-icon.png'].includes(p) || p.startsWith('/icons/')) return sendFile(res, inside(DASH, p.slice(1)));
    if (p.endsWith('.css') && p.startsWith('/assets/')) {
      // As the static (Vercel) build does when the optional fonts/ directory is absent:
      // the @font-face blocks are dropped so no font request 404s.
      const css = (await readFile(inside(DASH, p.slice('/assets/'.length)), 'utf8')).replace(/@font-face\s*\{[^}]*\}\s*/g, '');
      res.writeHead(200, { 'Content-Type': TYPES['.css'], 'Cache-Control': 'no-store' });
      return res.end(css);
    }
    if (p.startsWith('/assets/')) return sendFile(res, inside(DASH, p.slice('/assets/'.length)));
    res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":"Not found"}');
  });
  return { ...site, control };
}

const rowCompanies = page => page.locator('#appRows tr[data-id] strong').allInnerTexts();
// textContent with whitespace collapsed: CSS upper-cases some labels in innerText.
const text = locator => locator.evaluate(el => el.textContent.replace(/\s+/g, ' ').trim());
const summaryText = page => text(page.locator('#summary'));

test('dashboard-web on desktop: filters, search, sort, surfaces, keyboard row selection, timeline detail and refresh', { timeout: 60000 }, async () => {
  const dash = await startDashboard();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-dashboard-web');
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const external = await guardNetwork(context, dash.base);
    const page = await context.newPage();
    watchErrors(page, errors);
    await page.goto(dash.base);
    await page.locator('#appRows tr[data-id]').first().waitFor();
    // Default: both surfaces, newest first, the first row selected and inspected.
    assert.deepEqual(await rowCompanies(page), ['Zephyr Labs', 'Fictional Transit Labs', 'Example Robotics', 'Acme Analytics']);
    assert.match(await summaryText(page), /Visible Tracked 4/);
    assert.match(await summaryText(page), /Workflow Queue 2 1 overdue · 2 due · 0 upcoming/);
    assert.match(await summaryText(page), /Top Score 4\.6\/5/);
    assert.equal(await page.locator('#pendingSection').isHidden(), false);
    assert.equal(await text(page.locator('#pendingMeta')), '3 visible pending items');
    // The tracker's first application is inspected first, whatever the sort.
    assert.match(await text(page.locator('#resultsMeta')), /Selected: Example Robotics/);
    await page.locator('#appRows tr[data-id="4"]').click();
    assert.match(await text(page.locator('#resultsMeta')), /Selected: Zephyr Labs/);
    assert.match(await text(page.locator('#detailContent')), /No canonical timeline record found\..*No matching output files found\./);
    // Pending rows: unknown company, source line fallback, Search link only with company and role.
    const pending = await page.locator('#pendingRows tr').evaluateAll(rows => rows.map(r => r.textContent.replace(/\s+/g, ' ').trim()));
    assert.equal(pending.length, 3);
    assert.match(pending[2], /Unknown[\s\S]*Unknown role/);
    assert.equal(await page.locator('#pendingRows a', { hasText: 'Search' }).count(), 2);

    // Sorting.
    for (const [value, first] of [['score-desc', 'Example Robotics'], ['company-asc', 'Acme Analytics'], ['status-asc', 'Example Robotics'], ['date-desc', 'Zephyr Labs']]) {
      await page.getByLabel('Sort applications').selectOption(value);
      assert.equal((await rowCompanies(page))[0], first, `sorted by ${value}`);
    }

    // Status tabs filter tracked rows only, and say which one is active.
    const statusTabs = page.locator('#statusTabs');
    await statusTabs.getByRole('button', { name: 'Applied (1)' }).click();
    assert.deepEqual(await rowCompanies(page), ['Example Robotics']);
    assert.equal(await text(page.locator('#resultsTitle')), 'Applied Tracked Applications');
    assert.equal(await statusTabs.getByRole('button', { name: 'Applied (1)' }).getAttribute('aria-pressed'), 'true');
    assert.equal(await statusTabs.getByRole('button', { name: 'All (4)' }).getAttribute('aria-pressed'), 'false');
    // The documented application shows its whole timeline, escaped.
    const detail = await text(page.locator('#detailContent'));
    for (const expected of ['Apply now', 'Notes: Referred by a <teammate>', 'Remote: Hybrid', 'Comp: $90k', 'Archetype: Builder', 'Next action: Send references', 'Next follow-up: 2026-12-03', 'Last follow-up: 2026-11-25 · Dana Lee', 'Optional ledgers: contacts: ok · interviews: missing', 'Evaluated 2026-11-18', 'output/cv-example-robotics.pdf · final', 'Dana Lee · recruiter dana@example.invalid Prefers email', 'Unnamed contact', 'Case interview 2026-12-04 Sam Rivera Prep: Walk through a model', 'Interview', 'cv-example-robotics.pdf']) {
      assert.ok(detail.includes(expected), `detail shows "${expected}"\n${detail}`);
    }
    for (const label of ['Report', 'Job URL', 'CV', 'Cover']) assert.equal(await page.locator('#detailContent .detail-links a', { hasText: label }).count(), 1, `${label} link`);
    await statusTabs.getByRole('button', { name: 'All (4)' }).click();

    // Search covers tracked and pending rows; no match empties both.
    await page.getByPlaceholder('company role notes verdict').fill('analyst');
    assert.deepEqual(await rowCompanies(page), ['Zephyr Labs', 'Acme Analytics']);
    assert.equal(await text(page.locator('#pendingMeta')), '2 visible pending items');
    await page.getByPlaceholder('company role notes verdict').fill('phone screen');
    assert.deepEqual(await rowCompanies(page), ['Acme Analytics'], 'search reads notes');
    await page.getByPlaceholder('company role notes verdict').fill('no such role anywhere');
    assert.equal(await text(page.locator('#appRows')), 'No applications match this filter.');
    assert.equal(await text(page.locator('#pendingRows')), 'No pending pipeline items match this filter.');
    assert.equal(await text(page.locator('#pendingMeta')), '0 visible pending items');
    assert.match(await text(page.locator('#resultsMeta')), /0 results/);
    assert.match(await text(page.locator('#detailEmpty')), /NO TARGET SELECTED/);
    await page.getByPlaceholder('company role notes verdict').fill('northbank');
    assert.equal(await text(page.locator('#pendingMeta')), '1 visible pending item');
    await page.getByPlaceholder('company role notes verdict').fill('');

    // Surfaces.
    const surfaces = page.locator('#surfaceTabs');
    await surfaces.getByRole('button', { name: 'Tracked (4)' }).click();
    assert.equal(await page.locator('#pendingSection').isHidden(), true);
    assert.match(await text(page.locator('#statusPanelNote')), /Hot path/);
    assert.match(await summaryText(page), /^Visible 4/);
    await surfaces.getByRole('button', { name: 'Pending (3)' }).click();
    assert.equal(await page.locator('#trackedSection').isHidden(), true);
    assert.equal(await page.locator('#statusTabs button').count(), 0);
    assert.match(await text(page.locator('#statusPanelNote')), /Pending queue mode/);
    assert.match(await text(page.locator('#detailEmpty')), /PENDING QUEUE MODE/);
    assert.match(await summaryText(page), /Visible Pending 3 .* Sections 2/);
    assert.equal(await surfaces.getByRole('button', { name: 'Pending (3)' }).getAttribute('aria-pressed'), 'true');
    await surfaces.getByRole('button', { name: 'Both' }).click();

    // Keyboard: a row is reachable with Tab and selected with Enter or Space.
    const row = page.locator('#appRows tr[data-id="3"]');
    await row.focus();
    assert.equal(await row.evaluate(el => el.tabIndex), 0, 'rows are in the tab order');
    await page.keyboard.press('Enter');
    assert.match(await text(page.locator('#resultsMeta')), /Selected: Acme Analytics/);
    assert.equal(await page.locator('#appRows tr[data-id="3"]').getAttribute('aria-current'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.id), '3', 'focus stays on the selected row after re-render');
    await page.locator('#appRows tr[data-id="1"]').focus();
    await page.keyboard.press('Space');
    assert.match(await text(page.locator('#resultsMeta')), /Selected: Example Robotics/);
    // A click selects too.
    await page.locator('#appRows tr[data-id="2"]').click();
    assert.match(await text(page.locator('#resultsMeta')), /Selected: Fictional Transit Labs/);
    assert.match(await text(page.locator('#detailContent')), /No status history recorded\.[\s\S]*No artifacts recorded\.[\s\S]*No contacts recorded\.[\s\S]*No interviews recorded\./);

    // Refresh fetches the data again and keeps the selection.
    dash.control.generation = 2;
    const before = dash.control.dataRequests;
    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.locator('#appRows', { hasText: 'Research Analyst II' }).waitFor();
    assert.equal(dash.control.dataRequests, before + 1);
    assert.match(await text(page.locator('#resultsMeta')), /Selected: Fictional Transit Labs/);

    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
    await dash.close();
  }
});

test('dashboard-web reports a failed or unreadable data load and retries', { timeout: 60000 }, async () => {
  const dash = await startDashboard();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-dashboard-web');
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const external = await guardNetwork(context, dash.base);
    const page = await context.newPage();
    const errors = [];
    watchErrors(page, errors);
    dash.control.mode = 'error';
    await page.goto(dash.base);
    await page.getByText('Failed to load dashboard: 500').waitFor();
    dash.control.mode = 'broken';
    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.getByText('Failed to load dashboard: network or data error.').waitFor();
    // Retry reloads the page; with the data back the tracker renders.
    dash.control.mode = 'ok';
    await page.getByRole('link', { name: 'Retry' }).click();
    await page.locator('#appRows tr[data-id]').first().waitFor();
    assert.deepEqual(errors.filter(e => !/status of 500/.test(e)), [], 'only the deliberate 500 is logged');
    assert.deepEqual(external, []);
    await context.close();
  } finally {
    await browser.close();
    await dash.close();
  }
});

test('dashboard-web on a phone: cards open an accessible detail sheet that closes by button, backdrop, Escape, drag and resize', { timeout: 60000 }, async () => {
  const dash = await startDashboard();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-dashboard-web');
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
    const external = await guardNetwork(context, dash.base);
    const page = await context.newPage();
    watchErrors(page, errors);
    await page.goto(dash.base);
    const cards = page.locator('#mobileCards article[data-id]');
    await cards.first().waitFor();
    assert.equal(await page.locator('#mobileCards').evaluate(el => getComputedStyle(el).display), 'grid');
    assert.equal(await page.locator('#pendingMobileCards article').count(), 3);
    assert.equal(await page.locator('#pendingMobileCards').evaluate(el => el.style.display), 'grid');
    const sheet = page.locator('#mobileSheet');
    const dialog = page.getByRole('dialog', { name: 'Application details' });
    const settled = () => page.waitForFunction(() => { const s = document.querySelector('#mobileSheet'); return s.hidden || !s.classList.contains('sheet-closing'); });
    const open = async id => {
      await page.locator(`#mobileCards article[data-id="${id}"]`).click();
      await dialog.waitFor();
      await page.waitForFunction(() => /^translateY\(0(px)?\)$/.test(document.querySelector('.mobile-sheet-panel').style.transform));
    };
    const closed = async () => { await sheet.waitFor({ state: 'hidden' }); assert.equal(await page.evaluate(() => document.body.classList.contains('sheet-open')), false); };

    // Close button; focus moves into the sheet and back to the card.
    await open(1);
    assert.equal(await dialog.getAttribute('aria-modal'), 'true');
    assert.match(await text(page.locator('#mobileSheetContent')), /Example Robotics[\s\S]*Send references/);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'mobileSheetClose', 'focus moves to the sheet');
    assert.equal(await page.locator('.terminal-shell').evaluate(el => el.inert), true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await dialog.locator('a[href]').last().evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'mobileSheetClose');
    await page.getByRole('button', { name: 'Close' }).click();
    await closed();
    assert.equal(await page.locator('.terminal-shell').evaluate(el => el.inert), false);
    assert.equal(await page.evaluate(() => document.activeElement?.closest('article')?.dataset.id), '1', 'focus returns to the card');

    // Escape.
    await open(3);
    await page.keyboard.press('Escape');
    await closed();

    // Keyboard opens a card too.
    await page.locator('#mobileCards article[data-id="2"]').focus();
    await page.keyboard.press('Enter');
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await closed();

    // Backdrop.
    await open(2);
    await page.locator('#mobileSheetBackdrop').click({ position: { x: 10, y: 10 } });
    await closed();

    // Mouse drag on the sheet head: short snaps back, long closes.
    const drag = async distance => {
      const box = await page.locator('#mobileSheetHandle').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + distance, { steps: 6 });
      await page.mouse.up();
    };
    await open(1);
    await drag(40);
    assert.match(await page.locator('.mobile-sheet-panel').evaluate(el => el.style.transform), /^translateY\(0(px)?\)$/, 'a short drag snaps back');
    await drag(200);
    await closed();
    // A press on the Close button never starts a drag.
    await open(1);
    await page.locator('#mobileSheetClose').dispatchEvent('mousedown');
    assert.equal(await sheet.evaluate(el => el.classList.contains('sheet-dragging')), false);

    // Touch drag on the head.
    const touch = (type, y) => page.evaluate(([type, y]) => {
      const head = document.querySelector('.mobile-sheet-handle-wrap');
      const point = new Touch({ identifier: 1, target: head, clientX: 195, clientY: y });
      const init = { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [point], changedTouches: [point] };
      (type === 'touchstart' ? head : window).dispatchEvent(new TouchEvent(type, init));
    }, [type, y]);
    await touch('touchstart', 300);
    assert.equal(await sheet.evaluate(el => el.classList.contains('sheet-dragging')), true);
    await touch('touchmove', 340);
    await touch('touchend', 340);
    assert.match(await page.locator('.mobile-sheet-panel').evaluate(el => el.style.transform), /^translateY\(0(px)?\)$/);
    await touch('touchstart', 300);
    await touch('touchmove', 480);
    assert.ok(Number(await page.locator('#mobileSheetBackdrop').evaluate(el => el.style.opacity)) < 0.3, 'the backdrop fades as the sheet is dragged');
    await touch('touchcancel', 480);
    await closed();

    // A quick link inside a card opens the link without opening the sheet.
    await settled();
    const linkStopped = await page.evaluate(() => {
      const link = document.querySelector('#mobileCards a[data-stop]');
      link.addEventListener('click', event => event.preventDefault());
      link.click();
      return document.querySelector('#mobileSheet').hidden;
    });
    assert.equal(linkStopped, true);

    // Widening the window to desktop closes an open sheet.
    await open(2);
    await page.setViewportSize({ width: 1200, height: 900 });
    await closed();
    assert.equal(await page.locator('#mobileCards').evaluate(el => el.style.display), 'grid', 'cards keep their last layout until the next render');
    await page.getByLabel('Sort applications').selectOption('company-asc');
    assert.equal(await page.locator('#mobileCards').evaluate(el => el.style.display), 'none');

    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
    await dash.close();
  }
});

test('dashboard-web registers its real service worker: shell cached, tracker data never cached, offline page shown', { timeout: 60000 }, async () => {
  const dash = await startDashboard();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-dashboard-web');
  const errors = [];
  try {
    const context = await browser.newContext();
    const external = await guardNetwork(context, dash.base);
    const page = await context.newPage();
    watchErrors(page, errors);
    await page.goto(dash.base);
    await page.locator('#appRows tr[data-id]').first().waitFor();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    const cached = await page.evaluate(async () => {
      await fetch('/assets/app.js');
      await fetch('/api/apps');
      return (await (await caches.open('plainhand-dashboard-shell-v1')).keys()).map(r => new URL(r.url).pathname).sort();
    });
    for (const p of ['/offline.html', '/assets/terminal.css', '/assets/login.css', '/assets/app.js', '/manifest.webmanifest']) assert.ok(cached.includes(p), `${p} cached (${cached})`);
    assert.equal(cached.some(p => p.startsWith('/api/') || p === '/' || p.startsWith('/file/')), false, 'tracker data and pages are never cached');
    dash.control.workerVersion++;
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    const reload = page.getByRole('button', { name: 'Reload dashboard' });
    await reload.waitFor();
    assert.ok(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).waiting));
    const loaded = page.waitForEvent('load');
    await reload.click();
    await loaded;
    await page.locator('#appRows tr[data-id]').first().waitFor();
    await reload.waitFor({ state: 'hidden' });
    await context.setOffline(true);
    await page.goto(dash.base + '/', { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'You’re offline' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Try again' }).getAttribute('href'), '/');
    await context.setOffline(false);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
    await dash.close();
  }
});

// ── Extension popup ─────────────────────────────────────────────────────────
// The popup's own files are served from a local origin together with a fake hosted
// Plainhand OAuth server (metadata, client registration, token, revocation). A recording
// chrome.* fake stands in for the extension APIs; its background answers come from the
// test, so every popup state is reachable without a real employer page.
async function startExtensionHost() {
  const calls = [];
  const control = { token: 'ok', register: 'ok', metadata: 'ok' };
  const host = await serve(async (req, res, url) => {
    const p = url.pathname;
    const body = await new Promise(resolve => { let text = ''; req.on('data', c => { text += c; }); req.on('end', () => resolve(text)); });
    // The hosted OAuth endpoints answer cross-origin (the extension page is chrome-extension://).
    const json = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify(value)); };
    if (p.startsWith('/ext/')) return sendFile(res, inside(EXTENSION, p.slice('/ext/'.length)));
    if (p === '/api/extension/health') return json(200, { ok: true, mode: 'local', version: '1.3.0' });
    calls.push({ method: req.method, path: p, body });
    const site = `http://${req.headers.host}`;
    if (p === '/.well-known/oauth-authorization-server') {
      if (control.metadata === 'fail') return json(503, { error: 'unavailable' });
      return json(200, { issuer: site, authorization_endpoint: `${site}/oauth/authorize`, token_endpoint: `${site}/oauth/token`, ...(control.register === 'none' ? {} : { registration_endpoint: `${site}/oauth/register` }), revocation_endpoint: `${site}/oauth/revoke` });
    }
    if (p === '/oauth/register') return control.register === 'fail' ? json(400, { error: 'invalid_client_metadata' }) : control.register === 'empty' ? json(201, {}) : json(201, { client_id: 'client-popup-test' });
    if (p === '/oauth/token') {
      if (control.token === 'fail') return json(400, { error: 'invalid_grant' });
      return json(200, /grant_type=refresh_token/.test(body) ? { access_token: 'access-refreshed', expires_in: 3600 } : { access_token: 'access-popup-test', refresh_token: 'refresh-popup-test', expires_in: 3600 });
    }
    if (p === '/oauth/revoke') return json(200, {});
    return json(404, { error: 'Not found' });
  });
  return { ...host, calls, control };
}

// Installed before popup.js runs. `config.storage` seeds chrome.storage.local; the test
// steers the background through window.__popup.next (one queued answer per message).
function installChromeFake(config) {
  const state = {
    storage: { ...config.storage }, sent: [], created: [], requested: [], authUrls: [],
    next: [], permission: config.permission ?? true, auth: config.auth || 'ok', tabsError: config.tabsError || null,
  };
  const later = fn => setTimeout(fn, 20);
  window.__popup = state;
  window.chrome = {
    runtime: {
      id: 'abcdefghijklmnopabcdefghijklmnop', lastError: undefined,
      sendMessage(message, callback) {
        state.sent.push(message);
        const answer = state.next.shift() || { ok: false, error: 'No answer queued.' };
        later(() => {
          if (answer.lastError) { window.chrome.runtime.lastError = { message: answer.lastError }; callback(undefined); window.chrome.runtime.lastError = undefined; return; }
          callback(answer);
        });
      },
    },
    storage: { local: {
      async get(keys) { return Object.fromEntries(keys.filter(k => state.storage[k] !== undefined && state.storage[k] !== null).map(k => [k, state.storage[k]])); },
      async set(entries) { Object.assign(state.storage, entries); },
    } },
    tabs: {
      async query() { if (state.tabsError) throw new Error(state.tabsError); return [{ id: 7, url: 'https://job-boards.greenhouse.io/acme/jobs/4012345?gh_src=synthetic-test-source-parameter' }]; },
      create(options) { state.created.push(options.url); },
    },
    permissions: { async request({ origins }) { state.requested.push(origins); if (state.permission === 'throw') throw new Error('Not allowed from here.'); return state.permission; } },
    identity: {
      getRedirectURL(suffix = '') { return 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/' + suffix; },
      async launchWebAuthFlow({ url }) {
        state.authUrls.push(url);
        const sent = new URL(url);
        const redirect = sent.searchParams.get('redirect_uri');
        if (state.auth === 'cancel') return undefined;
        if (state.auth === 'denied') return `${redirect}?error=access_denied&state=${sent.searchParams.get('state')}`;
        if (state.auth === 'forged') return `${redirect}?code=stolen&state=not-the-one-sent`;
        return `${redirect}?code=code-popup-test&state=${sent.searchParams.get('state')}`;
      },
    },
  };
}

async function openPopup(context, host, config = {}, hash = '') {
  const page = await context.newPage();
  await page.addInitScript(installChromeFake, { ...config, storage: { site: host.base, hostedSite: host.base, localSite: host.base, ...(config.storage || {}) } });
  await page.goto(`${host.base}/ext/popup/popup.html${hash}`);
  return page;
}
const popupState = page => page.evaluate(() => JSON.parse(JSON.stringify(window.__popup)));
const queue = (page, ...answers) => page.evaluate(list => window.__popup.next.push(...list), answers);
const interactive = page => page.locator('#app').evaluate(el => !el.classList.contains('busy') && getComputedStyle(el).pointerEvents !== 'none');

test('extension popup (chrome.* fake): sign in, every action result, frame access, errors, account and sign out', { timeout: 60000 }, async () => {
  const host = await startExtensionHost();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-popup');
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 360, height: 600 } });
    const external = await guardNetwork(context, host.base);

    // Signed out → sign in through the fake OAuth server (PKCE, registration, token).
    let page = await openPopup(context, host);
    watchErrors(page, errors, 'signin: ');
    await page.locator('#hosted summary').click();
    await page.getByRole('button', { name: 'Sign in to my website' }).click();
    await page.getByRole('button', { name: 'Save this job' }).waitFor();
    let fake = await popupState(page);
    assert.equal(fake.storage.token, 'access-popup-test');
    assert.equal(fake.storage.refreshToken, 'refresh-popup-test');
    const authorize = new URL(fake.authUrls[0]);
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorize.searchParams.get('client_id'), 'client-popup-test');
    assert.equal(authorize.searchParams.get('resource'), `${host.base}/api/extension`);
    assert.deepEqual(host.calls.map(c => c.path), ['/.well-known/oauth-authorization-server', '/oauth/register', '/oauth/token']);
    assert.equal(await interactive(page), true, 'the signed-in view is usable after sign-in (no leftover busy state)');
    assert.equal(await page.locator('p.muted').first().innerText(), 'https://job-boards.greenhouse.io/acme/jobs/4012345?gh_src=sy', 'the tab address is shown, cut to 60 characters');

    // Save this job: saved, already saved, and a plain server message.
    await queue(page, { ok: true, result: { company: 'Acme Robotics', title: 'Mechanical Engineer', saved: true } });
    await page.getByRole('button', { name: 'Save this job' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved: Acme Robotics — Mechanical Engineer.' }).waitFor();
    await queue(page, { ok: true, result: { company: 'Acme Robotics', title: 'Mechanical Engineer', saved: false } });
    await page.getByRole('button', { name: 'Save this job' }).click();
    await page.getByRole('status').filter({ hasText: 'Already saved: Acme Robotics' }).waitFor();
    assert.equal(await page.getByRole('status').count(), 1, 'one result at a time');
    await queue(page, { ok: true, result: { message: 'Saved as a draft role.' } }, { ok: true, result: {} });
    await page.getByRole('button', { name: 'Save this job' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved as a draft role.' }).waitFor();
    await page.getByRole('button', { name: 'Save this job' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved to Plainhand.' }).waitFor();

    // Fill this page: counts, what was left, and the reminder to submit yourself.
    await queue(page, { ok: true, result: { match: { company: 'Acme Robotics' }, filled: ['a', 'b', 'c'], skipped: ['salary'], failed: ['upload'], left: [{ label: 'Desired salary' }, { reason: 'Needs your choice' }, { label: 'Gender' }, { label: 'Veteran status' }] } });
    await page.getByRole('button', { name: 'Fill this page' }).click();
    await page.getByRole('status').filter({ hasText: 'Filled 3 fields for Acme Robotics.' }).waitFor();
    const lines = await page.locator('ul.list li').allInnerTexts();
    assert.deepEqual(lines, [
      '1 left for you (pay, authorization, personal choices and anything Plainhand does not have yet).',
      '1 could not be filled — type those yourself.',
      'Plainhand flagged: Desired salary, Needs your choice, Gender.',
      'Check every answer, then press Submit yourself.',
    ]);
    await queue(page, { ok: true, result: { filled: ['a'] } });
    await page.getByRole('button', { name: 'Fill this page' }).click();
    await page.getByRole('status').filter({ hasText: 'Filled 1 field for your role.' }).waitFor();

    // A form inside another site's frame: the popup asks for access from the click.
    await queue(page, { ok: true, result: { needsAccess: ['https://boards.greenhouse.io/*'] } });
    await page.getByRole('button', { name: 'Fill this page' }).click();
    await page.getByRole('alert').filter({ hasText: 'inside a frame from another site' }).waitFor();
    await page.evaluate(() => { window.__popup.permission = false; });
    await page.getByRole('button', { name: 'Allow access to the form' }).click();
    await page.getByRole('alert').filter({ hasText: 'Access was not allowed, so nothing was filled.' }).waitFor();
    await page.evaluate(() => { window.__popup.permission = 'throw'; });
    await page.getByRole('button', { name: 'Allow access to the form' }).click();
    await page.getByRole('alert').filter({ hasText: 'Could not request access to the form. Not allowed from here.' }).waitFor();
    await page.evaluate(() => { window.__popup.permission = true; });
    await queue(page, { ok: false, error: 'This page is not one of your saved roles.' });
    await page.getByRole('button', { name: 'Allow access to the form' }).click();
    await page.getByRole('alert').filter({ hasText: 'This page is not one of your saved roles.' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Allow access to the form' }).count(), 0, 'the access button goes once access is granted');
    await queue(page, { ok: true, result: { needsAccess: ['https://boards.greenhouse.io/*'] } }, { ok: true, result: { match: { company: 'Acme Robotics' }, filled: ['a', 'b'] } });
    await page.getByRole('button', { name: 'Fill this page' }).click();
    await page.getByRole('button', { name: 'Allow access to the form' }).click();
    await page.getByRole('status').filter({ hasText: 'Filled 2 fields for Acme Robotics.' }).waitFor();
    fake = await popupState(page);
    assert.deepEqual(fake.requested, [['https://boards.greenhouse.io/*'], ['https://boards.greenhouse.io/*'], ['https://boards.greenhouse.io/*'], ['https://boards.greenhouse.io/*']]);

    // I submitted this; a background error; a dropped connection to the background.
    await queue(page, { ok: true, result: { status: 'Applied' } });
    await page.getByRole('button', { name: 'I submitted this' }).click();
    await page.getByRole('status').filter({ hasText: 'Recorded as Applied. Well done.' }).waitFor();
    await queue(page, { ok: false, error: 'No saved Plainhand role matches this page.' });
    await page.getByRole('button', { name: 'I submitted this' }).click();
    await page.getByRole('alert').filter({ hasText: 'No saved Plainhand role matches this page.' }).waitFor();
    await queue(page, { lastError: 'Could not establish connection. Receiving end does not exist.' });
    await page.getByRole('button', { name: 'Save this job' }).click();
    await page.getByRole('alert').filter({ hasText: 'Could not establish connection.' }).waitFor();
    assert.equal(await interactive(page), true);
    assert.deepEqual((await popupState(page)).sent.map(m => m.type), ['save-job', 'save-job', 'save-job', 'save-job', 'fill-page', 'fill-page', 'fill-page', 'fill-page', 'fill-page', 'fill-page', 'mark-submitted', 'mark-submitted', 'save-job']);

    // Keyboard: the actions are buttons in tab order.
    await queue(page, { ok: true, result: { status: 'Applied' } });
    await page.getByRole('button', { name: 'I submitted this' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('status').filter({ hasText: 'Recorded as Applied.' }).waitFor();

    // Account: open the site, go back, sign out (revokes the refresh token).
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('heading', { name: 'Plainhand account' }).waitFor();
    assert.equal(await page.getByText(`Signed in to your website ${host.base}`).count(), 1);
    await page.getByRole('button', { name: 'Open Plainhand' }).click();
    assert.deepEqual((await popupState(page)).created, [host.base]);
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Save this job' }).waitFor();
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('button', { name: 'Sign out of the extension' }).click();
    await page.getByRole('button', { name: 'Connect to local Plainhand' }).waitFor();
    assert.equal(await interactive(page), true, 'the signed-out view is usable after sign-out (no leftover busy state)');
    fake = await popupState(page);
    assert.equal(fake.storage.token, null);
    const revoke = host.calls.find(c => c.path === '/oauth/revoke');
    assert.match(revoke.body, /token=refresh-popup-test/);
    assert.match(revoke.body, /client_id=client-popup-test/);
    await page.close();

    // Sign-in that does not finish: cancelled, refused, forged state; the button comes back.
    for (const [auth, message] of [['denied', 'You cancelled the sign-in.'], ['cancel', 'Sign-in was cancelled.'], ['forged', 'The sign-in answer did not come from Plainhand. Try again.']]) {
      page = await openPopup(context, host, { auth });
      watchErrors(page, errors, `${auth}: `);
      await page.locator('#hosted summary').click();
      await page.getByRole('button', { name: 'Sign in to my website' }).click();
      await page.getByRole('alert').filter({ hasText: message }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Sign in to my website' }).isEnabled(), true);
      assert.equal(await interactive(page), true);
      await page.close();
    }

    // The options page (popup.html#account) opens on the account view when signed in.
    page = await openPopup(context, host, { storage: { token: 'access-popup-test' } }, '#account');
    watchErrors(page, errors, 'options: ');
    await page.getByRole('heading', { name: 'Plainhand account' }).waitFor();
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Save this job' }).waitFor();
    // Sign out with no refresh token stored skips revocation.
    const revocations = host.calls.filter(c => c.path === '/oauth/revoke').length;
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('button', { name: 'Sign out of the extension' }).click();
    await page.getByRole('button', { name: 'Connect to local Plainhand' }).waitFor();
    assert.equal(host.calls.filter(c => c.path === '/oauth/revoke').length, revocations);
    await page.close();

    // The popup cannot read the active tab: the error is shown in place of the view.
    page = await openPopup(context, host, { storage: { token: 'access-popup-test' }, tabsError: 'Tabs cannot be queried right now.' });
    watchErrors(page, errors, 'tabs: ');
    await page.getByRole('alert').filter({ hasText: 'Tabs cannot be queried right now.' }).waitFor();
    await page.close();

    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
    await host.close();
  }
});

// ── Content script: radios, checkboxes and rich-text answers ────────────────
// tests/test-extension-fill.mjs covers text, selects, comboboxes, files and the submit
// guard; these are the remaining field kinds, each filled, refused or kept.
const CHOICE_FORM = `
<form id="app" onsubmit="event.preventDefault(); window.__submitted = (window.__submitted || 0) + 1">
  <fieldset><legend>Preferred office</legend>
    <label><input type="radio" name="office" value="boston"> Boston</label>
    <label><input type="radio" name="office" value="remote"> Remote</label>
  </fieldset>
  <fieldset><legend>Preferred team</legend>
    <label><input type="radio" name="team" value="drives" checked> Drive trains</label>
    <label><input type="radio" name="team" value="controls"> Controls</label>
  </fieldset>
  <fieldset><legend>Preferred shift</legend>
    <label><input type="radio" name="shift" value="day"> Day</label>
    <label><input type="radio" name="shift" value="night"> Night</label>
  </fieldset>
  <label><input type="checkbox" id="updates"> Send me updates about this role</label>
  <label><input type="checkbox" id="newsletter"> Subscribe to the engineering newsletter</label>
  <label><input type="checkbox" id="terms" checked> I have read the job description</label>
  <label id="summary-label">Project summary</label><div id="summary" contenteditable="true" aria-labelledby="summary-label" style="min-height:40px"></div>
  <button type="submit">Submit application</button>
</form>`;

test('content script fills radios, checkboxes and rich-text fields, keeps the candidate’s choices and never submits', { timeout: 60000 }, async () => {
  const VENDOR = await readFile(path.join(EXTENSION, 'vendor/plainhand-vendor.js'), 'utf8');
  const FILL = await readFile(path.join(EXTENSION, 'content/fill.js'), 'utf8');
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill');
  const errors = [];
  try {
    const page = await browser.newPage();
    watchErrors(page, errors);
    await page.route('**/*', route => new URL(route.request().url()).hostname === 'employer.example'
      ? route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><title>Apply</title></head><body>${CHOICE_FORM}<script>window.__events = []; for (const t of ['click', 'input', 'change']) document.addEventListener(t, e => window.__events.push(t + ':' + (e.target.id || e.target.name)), true);</script></body></html>` })
      : route.abort());
    await page.goto('https://employer.example/apply');
    await page.addScriptTag({ content: VENDOR });
    await page.addScriptTag({ content: FILL });
    const read = await page.evaluate(() => globalThis.__plainhand.read());
    const by = text => { const f = read.fields.find(field => field.label.toLowerCase().includes(text.toLowerCase())); assert.ok(f, `${text} in ${read.fields.map(field => field.label)}`); return f; };
    const office = by('Preferred office'), team = by('Preferred team'), shift = by('Preferred shift');
    const updates = by('Send me updates'), newsletter = by('newsletter'), terms = by('job description'), summary = by('Project summary');
    assert.deepEqual([office.type, updates.type], ['radio', 'checkbox']);
    const fields = [office, team, shift, updates, newsletter, terms, summary];
    const result = await page.evaluate(request => globalThis.__plainhand.fill(request), {
      fields,
      answers: { [office.id]: 'Remote', [team.id]: 'Controls', [shift.id]: 'Weekends', [updates.id]: 'Yes', [newsletter.id]: 'No', [terms.id]: 'yes', [summary.id]: 'I led the Formula SAE suspension redesign.' },
    });
    const ids = list => list.map(entry => entry.id).sort();
    assert.deepEqual(ids(result.filled), [office.id, updates.id, summary.id].sort());
    assert.deepEqual(Object.fromEntries(result.skipped.map(s => [s.id, s.reason])), { [team.id]: 'kept-yours', [shift.id]: 'no-match', [newsletter.id]: 'no-answer', [terms.id]: 'kept-yours' });
    assert.deepEqual(result.failed, []);
    const dom = await page.evaluate(() => ({
      office: document.querySelector('input[name=office]:checked')?.value, team: document.querySelector('input[name=team]:checked')?.value,
      shift: document.querySelector('input[name=shift]:checked')?.value ?? null, updates: document.getElementById('updates').checked,
      newsletter: document.getElementById('newsletter').checked, summary: document.getElementById('summary').textContent,
      submitted: window.__submitted || 0, events: window.__events,
    }));
    assert.deepEqual({ ...dom, events: undefined }, { office: 'remote', team: 'drives', shift: null, updates: true, newsletter: false, summary: 'I led the Formula SAE suspension redesign.', submitted: 0, events: undefined });
    // React listens for click (radios, checkboxes) and input/change; all were sent.
    for (const event of ['click:office', 'change:office', 'click:updates', 'input:updates', 'input:summary', 'change:summary']) assert.ok(dom.events.includes(event), `${event} in ${dom.events}`);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

// Regression: an unlabeled, empty-valued radio before "Yes"/"No" is never matched or
// checked, and a "Status" group whose option text says "U.S. citizen" (no <label>, just
// adjacent text) is recognized as sensitive and left for the candidate.
const SLOT_FORM = `
<form id="app" onsubmit="event.preventDefault(); window.__submitted = (window.__submitted || 0) + 1">
  <fieldset><legend>Open to evening shifts</legend>
    <input type="radio" name="move" value="">
    <label><input type="radio" name="move" value="y"> Yes</label>
    <label><input type="radio" name="move" value="n"> No</label>
  </fieldset>
  <div class="question"><span class="question-title">Status</span>
    <div class="option"><input type="radio" name="status" value="yes"><span>U.S. citizen</span></div>
    <div class="option"><input type="radio" name="status" value="no"><span>Other</span></div>
  </div>
  <button type="submit">Submit application</button>
</form>`;

test('content script never checks an unlabeled empty radio and keeps a sensitive adjacent-text radio group for review', { timeout: 60000 }, async () => {
  const VENDOR = await readFile(path.join(EXTENSION, 'vendor/plainhand-vendor.js'), 'utf8');
  const FILL = await readFile(path.join(EXTENSION, 'content/fill.js'), 'utf8');
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-slots');
  const errors = [];
  try {
    const page = await browser.newPage();
    watchErrors(page, errors);
    await page.route('**/*', route => new URL(route.request().url()).hostname === 'employer.example'
      ? route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><title>Apply</title></head><body>${SLOT_FORM}</body></html>` })
      : route.abort());
    await page.goto('https://employer.example/apply');
    await page.addScriptTag({ content: VENDOR });
    await page.addScriptTag({ content: FILL });
    const read = await page.evaluate(() => globalThis.__plainhand.read());
    const move = read.fields.find(field => field.label === 'Open to evening shifts');
    const status = read.fields.find(field => field.label === 'Status');
    assert.ok(move && status, read.fields.map(field => field.label).join(', '));
    assert.deepEqual(move.options, ['Yes', 'No']);
    assert.deepEqual(status.options, ['U.S. citizen', 'Other'], 'adjacent option text is read, not the yes/no values');
    const result = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [move, status], answers: { [move.id]: 'Yes', [status.id]: 'yes' } });
    assert.deepEqual(result.filled.map(entry => entry.id), [move.id]);
    assert.deepEqual(result.skipped.map(entry => [entry.id, entry.reason]), [[status.id, 'sensitive']]);
    assert.deepEqual(result.failed, []);
    const dom = await page.evaluate(() => ({
      move: [...document.querySelectorAll('input[name=move]')].map(node => node.checked),
      status: [...document.querySelectorAll('input[name=status]')].map(node => node.checked),
      submitted: window.__submitted || 0,
    }));
    assert.deepEqual(dom, { move: [false, true, false], status: [false, false], submitted: 0 }, 'the "Yes" radio is checked, the empty one and the sensitive group are untouched');
    // Choosing "No" on a fresh copy also lands on its own radio, never the empty slot.
    await page.evaluate(() => { for (const node of document.querySelectorAll('input[name=move]')) node.checked = false; });
    const again = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [move], answers: { [move.id]: 'No' } });
    assert.deepEqual(again.filled.map(entry => entry.id), [move.id]);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('input[name=move]')].map(node => node.checked)), [false, false, true]);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

// ── The real unpacked extension ─────────────────────────────────────────────
test('real extension popup: signed-in view, account page, an action the background refuses, and sign-out', { timeout: 90000 }, async () => {
  const host = await startExtensionHost();
  const profile = await mkdtemp(path.join(tmpdir(), 'plainhand-ext-popup-'));
  const context = attachBrowserCoverage(await chromium.launchPersistentContext(profile, {
    headless: true, channel: 'chromium', // the headless shell does not run extensions
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  }), 'cloud-extension-real');
  const errors = [];
  try {
    const external = await guardNetwork(context, host.base);
    let [worker] = context.serviceWorkers();
    worker ||= await context.waitForEvent('serviceworker', { timeout: 20000 });
    const id = new URL(worker.url()).host;
    // A signed-in extension whose hosted site is the local fake.
    await worker.evaluate(site => chrome.storage.local.set({ site, hostedSite: site, localSite: site, token: 'access-real-test', refreshToken: 'refresh-real-test', tokenExpiresAt: Date.now() + 3600000, clients: { [site]: { clientId: 'client-real-test', redirect: chrome.identity.getRedirectURL('') } } }), host.base);
    const page = await context.newPage();
    watchErrors(page, errors);
    await page.goto(`chrome-extension://${id}/popup/popup.html`);
    await page.getByRole('button', { name: 'Save this job' }).waitFor();
    // activeTab exposes the tab's address only after a toolbar click, so none is shown here.
    assert.equal(await page.locator('p.muted').first().innerText(), '');
    // The active tab is the popup itself, which no extension may script: the background
    // answers with an error and the popup shows it as an alert, ready for another try.
    await page.getByRole('button', { name: 'Save this job' }).click();
    const alert = page.getByRole('alert');
    await alert.waitFor();
    assert.ok((await alert.innerText()).length > 0);
    assert.equal(await page.getByRole('button', { name: 'Save this job' }).isEnabled(), true);
    // Options page view, then sign-out revokes against the local fake and clears the token.
    await page.goto('about:blank'); // a hash change alone would not load the page again
    await page.goto(`chrome-extension://${id}/popup/popup.html#account`);
    await page.getByRole('heading', { name: 'Plainhand account' }).waitFor();
    assert.equal(await page.getByText(`Signed in to your website ${host.base}`).count(), 1);
    await page.getByRole('button', { name: 'Sign out of the extension' }).click();
    await page.getByRole('button', { name: 'Connect to local Plainhand' }).waitFor();
    assert.equal(await worker.evaluate(() => chrome.storage.local.get(['token']).then(s => s.token)), null);
    assert.ok(host.calls.some(c => c.path === '/oauth/revoke' && /refresh-real-test/.test(c.body)), 'the refresh token was revoked');
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await host.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('extension sign-in module: token refresh, re-sign-in and unavailable sign-in are reported in plain words', { timeout: 60000 }, async () => {
  const host = await startExtensionHost();
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-popup');
  try {
    const context = await browser.newContext();
    const external = await guardNetwork(context, host.base);
    const page = await openPopup(context, host);
    const errors = [];
    watchErrors(page, errors);
    await page.getByRole('button', { name: 'Connect to local Plainhand' }).waitFor();
    // Runs one oauth.js call against a fresh storage, returning its value or error message.
    const call = (method, storage = {}) => page.evaluate(async ([method, storage, site]) => {
      const oauth = await import('/ext/background/oauth.js');
      window.__popup.storage = { site, ...storage };
      try { return { value: await oauth[method](), storage: { ...window.__popup.storage } }; }
      catch (error) { return { error: error.message, storage: { ...window.__popup.storage } }; }
    }, [method, storage, host.base]);
    const client = { clients: { [host.base]: { clientId: 'client-popup-test', redirect: 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/' } } };
    const expired = { token: 'old-access', refreshToken: 'old-refresh', tokenExpiresAt: Date.now() - 1000 };

    assert.equal((await call('freshToken')).value, null, 'signed out: no token');
    assert.equal((await call('freshToken', { token: 'current', refreshToken: 'r', tokenExpiresAt: Date.now() + 3600000 })).value, 'current', 'a live token is used as is');
    assert.equal((await call('freshToken', { token: 'no-refresh' })).value, 'no-refresh');
    const refreshed = await call('freshToken', { ...expired, ...client });
    assert.equal(refreshed.value, 'access-refreshed');
    assert.equal(refreshed.storage.refreshToken, 'old-refresh', 'the old refresh token is kept when none is rotated in');
    assert.ok(refreshed.storage.tokenExpiresAt > Date.now());
    const noClient = await call('freshToken', expired);
    assert.deepEqual([noClient.error, noClient.storage.token], ['Plainhand needs you to sign in again.', null]);
    host.control.token = 'fail';
    const refused = await call('freshToken', { ...expired, ...client });
    assert.deepEqual([refused.error, refused.storage.token, refused.storage.refreshToken], ['Plainhand needs you to sign in again.', null, null]);
    assert.equal((await call('launchSignIn')).error, 'Plainhand could not finish the sign-in. Try again.');
    host.control.token = 'ok';

    // Registration and metadata problems never leak protocol words.
    for (const [setting, value] of [['register', 'none'], ['register', 'fail'], ['register', 'empty'], ['metadata', 'fail']]) {
      host.control[setting] = value;
      assert.equal((await call('launchSignIn')).error, 'Plainhand sign-in is unavailable right now.', `${setting}=${value}`);
      host.control.register = 'ok'; host.control.metadata = 'ok';
    }
    // A known client is reused without registering again.
    const registrations = host.calls.filter(c => c.path === '/oauth/register').length;
    assert.deepEqual((await call('launchSignIn', client)).value, { ok: true });
    assert.equal(host.calls.filter(c => c.path === '/oauth/register').length, registrations);
    // A site that does not trust this copy of the extension says what to do.
    const message = await page.evaluate(async () => (await import('/ext/background/oauth.js')).signInError('invalid_target', 'https://plainhand.example'));
    assert.match(message, /does not accept this copy of the extension \(ID abcdefghijklmnopabcdefghijklmnop\)/);
    assert.equal(await page.evaluate(async () => (await import('/ext/background/oauth.js')).signInError('server_error', 'x')), 'Plainhand sign-in did not finish. Try again.');
    assert.deepEqual(errors.filter(e => !/status of (400|503)/.test(e)), [], 'only the deliberate refusals are logged');
    assert.deepEqual(external, []);
    await context.close();
  } finally {
    await browser.close();
    await host.close();
  }
});

test('content script reads job details, fills supported controls and keeps existing custom selections', { timeout: 30000 }, async () => {
  const [vendor, fill] = await Promise.all(['vendor/plainhand-vendor.js', 'content/fill.js'].map(file => readFile(path.join(EXTENSION, file), 'utf8')));
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill');
  try {
    const page = await browser.newPage();
    const origin = 'https://employer.example';
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/frame') return route.fulfill({ body: 'Synthetic frame' });
      return route.fulfill({ contentType: 'text/html', body: `
        <!doctype html><title>Job posting</title>
        <meta property="og:site_name" content="Fixture Robotics">
        <script type="application/ld+json">{ invalid json }</script>
        <main><h1>Hardware Engineer</h1>
        <form>
          <label>Candidate name <input name="name" maxlength="18"></label>
          <label>City <input name="city" value="Boston"></label>
          <label>Desired salary <input name="salary"></label>
          <label>Region <select name="region"><option value="">Choose region</option><option value="NE">New England</option></select></label>
          <label>Schedule <select name="schedule"><option value="">Choose schedule</option><option value="day">Day</option></select></label>
          <label>Resume/CV <input name="resume" type="file"></label>
          <label>Cover letter <input name="cover" type="file"></label>
          <label>Other document <input name="other" type="file"></label>
          <label for="program">Preferred program</label>
          <div class="form-group"><input id="program" role="combobox" aria-expanded="false" aria-controls="programs">
          <ul id="programs" role="listbox" hidden><li role="option">Robotics</li></ul></div>
          <label for="office">Preferred location</label>
          <div class="form-group"><input id="office" role="combobox" aria-expanded="false" aria-controls="offices">
          <span data-selected-value>Boston</span>
          <ul id="offices" role="listbox" hidden><li role="option">Austin</li></ul></div>
          <button type="button" id="team" role="combobox" aria-label="Preferred team" aria-expanded="false">Hardware</button>
          <button type="button" id="shift" role="combobox" aria-label="Preferred shift" aria-expanded="false" aria-controls="shifts">Select...</button>
          <ul id="shifts" role="listbox" hidden><li role="option">Evening</li></ul>
          <input id="discipline" role="combobox" aria-label="Preferred discipline" aria-expanded="false" placeholder="Type to search" value="Mechanical">
          <button type="submit">Submit application</button>
        </form></main><iframe src="/frame"></iframe>
        <script>
          window.submissions = 0;
          window.officeClicks = 0;
          document.querySelector('form').onsubmit = e => { e.preventDefault(); window.submissions++; };
          document.querySelector('#office').onclick = () => { window.officeClicks++; };
          window.selectedComboboxClicks = 0;
          for (const id of ['team', 'discipline']) {
            document.getElementById(id).onclick = () => { window.selectedComboboxClicks++; };
          }
          const shift = document.querySelector('#shift');
          const shifts = document.querySelector('#shifts');
          shift.onclick = () => { shifts.hidden = false; shift.setAttribute('aria-expanded', 'true'); };
          shifts.firstElementChild.onclick = () => {
            shift.textContent = shifts.firstElementChild.textContent;
            shifts.hidden = true;
            shift.setAttribute('aria-expanded', 'false');
          };
          const program = document.querySelector('#program');
          const list = document.querySelector('#programs');
          program.onclick = () => { list.hidden = false; };
          program.onkeydown = event => { if (event.key === 'Escape') list.hidden = true; };
          list.firstElementChild.onclick = () => {
            program.value = '';
            program.setAttribute('aria-valuetext', 'Robotics');
            list.hidden = true;
          };
        </script>` });
    });
    await page.goto(origin + '/role');
    await page.addScriptTag({ content: vendor });
    await page.addScriptTag({ content: fill });
    assert.deepEqual(await page.evaluate(() => globalThis.__plainhand.posting()).then(({ company, title }) => ({ company, title })),
      { company: 'Fixture Robotics', title: 'Hardware Engineer' });
    await page.evaluate(() => {
      const ld = document.createElement('script');
      ld.type = 'application/ld+json';
      ld.textContent = JSON.stringify({ '@graph': [{ '@type': 'JobPosting', title: 'Mechanical Engineer', description: '<p>Design robotic arms.</p>', hiringOrganization: { name: 'Acme Robotics' } }] });
      document.head.append(ld);
    });
    assert.deepEqual(await page.evaluate(() => globalThis.__plainhand.posting()), {
      company: 'Acme Robotics', title: 'Mechanical Engineer', description: 'Design robotic arms.', url: origin + '/role',
    });
    const read = await page.evaluate(() => globalThis.__plainhand.read());
    assert.deepEqual(read.frames, [origin + '/frame']);
    const field = label => { const item = read.fields.find(field => field.label === label); assert.ok(item, label); return item; };
    const run = (pairs, files = {}, changed = []) => page.evaluate(request => globalThis.__plainhand.fill(request), {
      fields: [...pairs.map(([label]) => field(label)), ...changed],
      answers: Object.fromEntries([...pairs.map(([label, value]) => [field(label).id, value]), ...changed.map(item => [item.id, 'stale'])]),
      files,
    });
    const filledLabels = result => result.filled.map(field => field.label);
    const reasons = result => Object.fromEntries(result.skipped.map(field => [field.label, field.reason]));
    const pdf = { name: 'approved.pdf', base64: Buffer.from('%PDF-1.4 fixture').toString('base64') };
    const first = await run([
      ['Candidate name', 'Riley Synthetic Candidate'], ['City', 'Austin'], ['Desired salary', '100'],
      ['Region', 'NE'], ['Schedule', 'Night'], ['Resume/CV', '__resume__'], ['Cover letter', '__cover_letter__'],
      ['Other document', '__resume__'], ['Preferred program', 'Unlisted'], ['Preferred location', 'Austin'],
    ], { resume: pdf, cover: pdf }, [{ ...field('Schedule'), id: 'old-field', label: 'Old schedule' }]);
    assert.deepEqual(filledLabels(first), ['Candidate name', 'Region', 'Resume/CV', 'Cover letter']);
    assert.deepEqual(reasons(first), { City: 'kept-yours', 'Desired salary': 'sensitive', Schedule: 'no-match', 'Other document': 'document', 'Preferred program': 'no-match', 'Preferred location': 'kept-yours', 'Old schedule': 'changed' });
    assert.deepEqual(first.failed, []);
    assert.equal(await page.inputValue('[name=name]'), 'Riley Synthetic Ca');
    assert.equal(await page.inputValue('#program'), '');
    assert.deepEqual(filledLabels(await run([['Preferred program', 'Robotics']])), ['Preferred program']);
    assert.equal(await page.locator('#program').getAttribute('aria-valuetext'), 'Robotics');
    assert.deepEqual(reasons(await run([['Resume/CV', '__resume__'], ['Region', 'Other']], { resume: pdf })), {
      'Resume/CV': 'kept-yours', Region: 'kept-yours',
    });
    const custom = await run([['Preferred team', 'Software'], ['Preferred shift', 'Evening'], ['Preferred discipline', 'Electrical']]);
    assert.deepEqual(filledLabels(custom), ['Preferred shift'], JSON.stringify(custom));
    assert.deepEqual(reasons(custom), { 'Preferred team': 'kept-yours', 'Preferred discipline': 'kept-yours' });
    assert.deepEqual(custom.failed, []);
    assert.equal(await page.locator('#team').textContent(), 'Hardware');
    assert.equal(await page.locator('#shift').textContent(), 'Evening');
    assert.equal(await page.inputValue('#discipline'), 'Mechanical');
    assert.deepEqual(await page.evaluate(() => [window.submissions, window.officeClicks, window.selectedComboboxClicks]), [0, 0, 0]);
  } finally {
    await browser.close();
  }
});

// ── Content script: security checks, the click guard and the matched page ───────────
// fill() stops before it types or clicks anything when a CAPTCHA the candidate can see
// is on the page, ignores the invisible ones application sites preload, never clicks
// anything but a recognised form control, and enters nothing on a page other than the
// one Plainhand matched.
const GUARD_FORM = challenge => `<!doctype html><html><head><title>Apply</title></head><body>
<form id="app" onsubmit="event.preventDefault(); window.__submitted++">
  <label for="first">First Name</label><input id="first">
  <label for="why">Why do you want this role?</label><textarea id="why"></textarea>
  ${challenge}
  <button type="submit" id="send">Submit application</button>
</form>
<script>
  window.__submitted = 0; window.__events = []; window.__clicks = 0;
  for (const t of ['pointerdown', 'mousedown', 'click', 'keydown', 'input', 'change', 'focus']) document.addEventListener(t, e => window.__events.push(t + ':' + (e.target.id || e.target.tagName)), true);
  document.getElementById('send').addEventListener('click', () => { window.__clicks++; });
</script></body></html>`;

async function guardPage(browser, challenge, url = 'https://employer.example/apply') {
  const [vendor, fill] = await Promise.all(['vendor/plainhand-vendor.js', 'content/fill.js'].map(file => readFile(path.join(EXTENSION, file), 'utf8')));
  const page = await browser.newPage();
  // The page itself, and an empty document for every vendor frame (no network).
  await page.route('**/*', route => route.request().url().startsWith(url)
    ? route.fulfill({ contentType: 'text/html', body: GUARD_FORM(challenge) })
    : route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>frame</title>' }));
  await page.goto(url);
  await page.addScriptTag({ content: vendor });
  await page.addScriptTag({ content: fill });
  const read = await page.evaluate(() => globalThis.__plainhand.read());
  const byLabel = label => read.fields.find(field => field.label === label);
  const run = (extra = {}) => page.evaluate(request => globalThis.__plainhand.fill(request), {
    fields: [byLabel('First Name'), byLabel('Why do you want this role?')].filter(Boolean),
    answers: { [byLabel('First Name').id]: 'Riley', [byLabel('Why do you want this role?').id]: 'I build tested hardware.' },
    ...extra,
  });
  const dom = () => page.evaluate(() => ({ first: document.getElementById('first').value, why: document.getElementById('why').value, submitted: window.__submitted, clicks: window.__clicks, events: window.__events, url: location.href }));
  return { page, read, byLabel, run, dom };
}

const VISIBLE_CHALLENGES = {
  'reCAPTCHA checkbox': '<div class="g-recaptcha" data-sitekey="x"><iframe src="https://www.google.com/recaptcha/api2/anchor?k=x&size=normal" width="304" height="78"></iframe><textarea name="g-recaptcha-response" style="display:none"></textarea></div>',
  'reCAPTCHA picture puzzle': '<iframe src="https://www.google.com/recaptcha/api2/bframe?k=x" width="400" height="580"></iframe><textarea name="g-recaptcha-response" style="display:none">already-has-a-token</textarea>',
  'hCaptcha checkbox': '<div class="h-captcha" data-sitekey="x"><iframe src="https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox" width="303" height="78"></iframe></div>',
  'Cloudflare Turnstile': '<div class="cf-turnstile" data-sitekey="x" style="width:300px;height:65px"></div>',
  'Arkose / FunCaptcha': '<iframe src="https://client-api.arkoselabs.com/fc/gc/?token=x" width="400" height="300"></iframe>',
};
const SECURITY_CHECK = 'This page has a security check. Complete it yourself, then click Fill this page again.';

test('content script stops at a visible CAPTCHA before it types or clicks anything', { timeout: 90000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-challenge');
  try {
    for (const [name, challenge] of Object.entries(VISIBLE_CHALLENGES)) {
      const { page, run, dom } = await guardPage(browser, challenge);
      await page.evaluate(() => { window.__events.length = 0; });
      const result = await run();
      assert.equal(result.error, SECURITY_CHECK, name);
      assert.equal(result.reason, 'security-check', name);
      assert.deepEqual([result.filled, result.failed], [[], []], name);
      const after = await dom();
      assert.deepEqual({ ...after, url: undefined }, { first: '', why: '', submitted: 0, clicks: 0, events: [], url: undefined }, `${name}: nothing typed, clicked or focused`);
      await page.close();
    }
  } finally { await browser.close(); }
});

test('content script fills past invisible preloaded CAPTCHA frames and a completed checkbox', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-challenge');
  try {
    for (const [name, challenge] of Object.entries({
      // Lever preloads hCaptcha frames parked off screen or 1x1 on every form.
      'Lever invisible hCaptcha': `<div class="h-captcha" data-size="invisible" data-sitekey="x"></div>
        <iframe src="https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge" style="position:absolute;top:-9999px;left:0;width:400px;height:600px"></iframe>
        <iframe src="https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox" width="1" height="1"></iframe>
        <iframe src="https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge" style="visibility:hidden;width:400px;height:600px"></iframe>`,
      // Greenhouse's invisible reCAPTCHA shows only its corner badge.
      'invisible reCAPTCHA badge': '<div class="grecaptcha-badge" style="width:256px;height:60px;position:fixed;bottom:14px;right:0"><iframe src="https://www.google.com/recaptcha/api2/anchor?k=x&size=invisible" width="256" height="60"></iframe></div>',
      'a checkbox the candidate already completed': '<div class="g-recaptcha"><iframe src="https://www.google.com/recaptcha/api2/anchor?k=x&size=normal" width="304" height="78"></iframe><textarea name="g-recaptcha-response" style="display:none">03AFcWeA-token</textarea></div>',
    })) {
      const { page, run, dom } = await guardPage(browser, challenge);
      const result = await run();
      assert.equal(result.error, undefined, `${name}: ${result.error}`);
      assert.equal(result.filled.length, 2, name);
      const after = await dom();
      assert.deepEqual([after.first, after.why, after.submitted, after.clicks], ['Riley', 'I build tested hardware.', 0, 0], name);
      await page.close();
    }
  } finally { await browser.close(); }
});

test('content script clicks only recognised form controls: never a submit button, a link or a reset', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-guard');
  try {
    const { page, read, dom } = await guardPage(browser, `
      <button role="combobox" id="shift" aria-label="Preferred shift" aria-expanded="false" aria-controls="shifts">Select...</button>
      <ul id="shifts" role="listbox"><li role="option">Evening</li></ul>
      <label for="team">Preferred team</label>
      <div class="form-group"><input id="team" role="combobox" aria-expanded="false" aria-controls="teams">
        <div id="teams" role="listbox" hidden><a role="option" href="/leave-the-form">Controls</a><button type="submit" role="option" id="opt-submit">Drive trains</button><button type="reset" role="option">Software</button></div></div>
      <script>
        document.addEventListener('DOMContentLoaded', () => {
          const team = document.getElementById('team');
          team.addEventListener('click', () => { document.getElementById('teams').hidden = false; });
          document.getElementById('shift').addEventListener('click', () => { window.__shiftClicks = (window.__shiftClicks || 0) + 1; });
        });
      </script>`);
    const field = label => read.fields.find(item => item.label === label);
    const shift = field('Preferred shift'), team = field('Preferred team');
    assert.ok(shift && team, read.fields.map(item => item.label).join(', '));
    const result = await page.evaluate(request => globalThis.__plainhand.fill(request), {
      fields: [shift, team],
      answers: { [shift.id]: 'Evening', [team.id]: 'Controls' },
    });
    // The typeless button in the form is a submit button by HTML's default: never pressed.
    assert.equal(Object.fromEntries(result.skipped.map(item => [item.label, item.reason]))['Preferred shift'], 'refused');
    for (const answer of ['Controls', 'Drive trains', 'Software']) {
      const again = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [team], answers: { [team.id]: answer } });
      assert.deepEqual(again.filled, [], answer);
      assert.ok(again.refused.length >= 1, `${answer}: the target was refused`);
    }
    const after = await dom();
    assert.equal(after.submitted, 0, 'the form was never submitted');
    assert.equal(after.clicks, 0, 'the page\'s Submit was never clicked');
    assert.equal(after.url, 'https://employer.example/apply', 'no link was followed');
    assert.equal(await page.evaluate(() => window.__shiftClicks || 0), 0, 'the submit-shaped combobox was never clicked');
    assert.equal(after.events.some(event => /^(click|mousedown|pointerdown):(opt-submit|A|BUTTON)$/.test(event)), false, after.events.join(' '));
  } finally { await browser.close(); }
});

// A click bubbles to every ancestor: on a <span role="option"> inside a submit button
// (or a typeless one, a reset, a link or a label for Submit) it would run that control's
// activation and send the form. Every ancestor is screened, not just the target.
test('content script never clicks a role-decorated child inside a submit, reset, link or label ancestor', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-guard');
  try {
    const NESTED = {
      'typeless button': '<button id="host"><span role="option" id="opt">Controls</span></button>',
      'empty-type button': '<button type="" id="host"><span role="option" id="opt">Controls</span></button>',
      'submit button': '<button type="submit" id="host"><span role="option" id="opt">Controls</span></button>',
      'submit button, checkbox child': '<button type="submit" id="host"><span role="option" aria-checked="false" id="opt">Controls</span></button>',
      'reset button': '<button type="reset" id="host"><span role="option" id="opt">Controls</span></button>',
      'link': '<a href="/leave" id="host"><span role="option" id="opt">Controls</span></a>',
      'role=link': '<div role="link" tabindex="0" id="host"><span role="option" id="opt">Controls</span></div>',
      'label for Submit': '<label for="send" id="host"><span role="option" id="opt">Controls</span></label>',
      'deep inside a submit button': '<button type="submit" id="host"><div><div><span role="option" id="opt">Controls</span></div></div></button>',
    };
    for (const [name, nested] of Object.entries(NESTED)) {
      const { page, read, dom } = await guardPage(browser, `
        <label for="team">Preferred team</label>
        <div class="form-group"><input id="team" role="combobox" aria-expanded="false" aria-controls="teams">
          <div id="teams" role="listbox" hidden>${nested}</div></div>
        <script>
          window.__optClicks = 0; window.__hostClicks = 0;
          document.addEventListener('DOMContentLoaded', () => {
            document.getElementById('team').addEventListener('click', () => { document.getElementById('teams').hidden = false; });
            document.getElementById('opt').addEventListener('click', () => { window.__optClicks++; });
            document.getElementById('host').addEventListener('click', () => { window.__hostClicks++; });
          });
        </script>`);
      const team = read.fields.find(item => item.label === 'Preferred team');
      assert.ok(team, `${name}: ${read.fields.map(item => item.label).join(', ')}`);
      const result = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [team], answers: { [team.id]: 'Controls' } });
      assert.deepEqual(result.filled, [], name);
      assert.ok(result.refused.length >= 1, `${name}: the nested option was refused`);
      const after = await dom();
      assert.equal(after.submitted, 0, `${name}: the form was never submitted`);
      assert.equal(after.clicks, 0, `${name}: the page's Submit was never clicked`);
      assert.equal(after.url, 'https://employer.example/apply', `${name}: no link was followed`);
      assert.deepEqual(await page.evaluate(() => [window.__optClicks, window.__hostClicks]), [0, 0], `${name}: neither the option nor its ancestor was clicked`);
      await page.close();
    }
    // A checkbox the plan would tick, nested in a typeless (submit) button.
    {
      const { page, read, dom } = await guardPage(browser, `<button id="host"><input type="checkbox" id="news" aria-label="Email me about future roles"></button>
        <script>window.__hostClicks = 0; document.addEventListener('DOMContentLoaded', () => document.getElementById('host').addEventListener('click', () => { window.__hostClicks++; }));</script>`);
      const news = read.fields.find(item => item.type === 'checkbox');
      assert.ok(news, read.fields.map(item => item.label).join(', '));
      const result = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [news], answers: { [news.id]: 'yes' } });
      assert.deepEqual(result.filled, [], JSON.stringify(result));
      assert.equal(await page.evaluate(() => document.getElementById('news').checked), false);
      const after = await dom();
      assert.deepEqual([after.submitted, after.clicks, await page.evaluate(() => window.__hostClicks)], [0, 0, 0]);
      await page.close();
    }
    // A plain button (type="button") wrapping an option is not a submit control, and an
    // ordinary option elsewhere still fills: the guard reads ancestors, it does not refuse everything.
    const { page, read } = await guardPage(browser, `
      <label for="team">Preferred team</label>
      <div class="form-group"><input id="team" role="combobox" aria-expanded="false" aria-controls="teams">
        <div id="teams" role="listbox" hidden><div role="option">Controls</div></div></div>
      <script>document.addEventListener('DOMContentLoaded', () => document.getElementById('team').addEventListener('click', () => { document.getElementById('teams').hidden = false; }));</script>`);
    const team = read.fields.find(item => item.label === 'Preferred team');
    const ok = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [team], answers: { [team.id]: 'Controls' } });
    assert.deepEqual(ok.refused, [], JSON.stringify(ok));
    await page.close();
  } finally { await browser.close(); }
});

test('content script stops when a security check appears mid-fill, before the next field or option', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-challenge');
  const PUZZLE = 'https://www.google.com/recaptcha/api2/bframe?k=x';
  try {
    // (a) The page pops a picture puzzle once the first field is typed into.
    {
      const { page, run, dom } = await guardPage(browser, `<script>
        document.addEventListener('DOMContentLoaded', () => document.getElementById('first').addEventListener('input', () => {
          const frame = document.createElement('iframe'); frame.src = '${PUZZLE}'; frame.width = 400; frame.height = 580; document.body.appendChild(frame);
        }, { once: true }));
      </script>`);
      const result = await run();
      assert.equal(result.reason, 'security-check', JSON.stringify(result));
      assert.equal(result.error, SECURITY_CHECK);
      assert.deepEqual(result.filled.map(item => item.label), ['First Name']);
      const after = await dom();
      assert.deepEqual([after.first, after.why, after.submitted, after.clicks], ['Riley', '', 0, 0], 'the second field was never touched');
      assert.equal(after.events.some(event => event.endsWith(':why')), false, after.events.join(' '));
      await page.close();
    }
    // (b) The puzzle appears while a dropdown is opening: its option is never clicked.
    {
      const { page, read, dom } = await guardPage(browser, `
        <label for="team">Preferred team</label>
        <div class="form-group"><input id="team" role="combobox" aria-expanded="false" aria-controls="teams">
          <div id="teams" role="listbox" hidden><div role="option" id="opt">Controls</div></div></div>
        <script>
          window.__optClicks = 0;
          document.addEventListener('DOMContentLoaded', () => {
            document.getElementById('opt').addEventListener('click', () => { window.__optClicks++; });
            document.getElementById('team').addEventListener('click', () => {
              const frame = document.createElement('iframe'); frame.src = '${PUZZLE}'; frame.width = 400; frame.height = 580; document.body.appendChild(frame);
              setTimeout(() => { document.getElementById('teams').hidden = false; }, 150);
            });
          });
        </script>`);
      const team = read.fields.find(item => item.label === 'Preferred team');
      const first = read.fields.find(item => item.label === 'First Name');
      const result = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [team, first], answers: { [team.id]: 'Controls', [first.id]: 'Riley' } });
      assert.equal(result.reason, 'security-check', JSON.stringify(result));
      assert.equal(await page.evaluate(() => window.__optClicks), 0, 'the option was never clicked');
      assert.equal((await dom()).first, '', 'nothing after the check was typed');
      await page.close();
    }
  } finally { await browser.close(); }
});

test('a visible challenge counts even when it sits in or beside an invisible-classified widget', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-challenge');
  try {
    for (const [name, challenge] of Object.entries({
      'puzzle inside an invisible reCAPTCHA widget': '<div class="g-recaptcha" data-size="invisible"><iframe src="https://www.google.com/recaptcha/api2/bframe?k=x" width="400" height="580"></iframe></div>',
      'puzzle whose own address says invisible': '<iframe src="https://www.google.com/recaptcha/api2/bframe?k=x&size=invisible" width="400" height="580"></iframe>',
      'puzzle beside the invisible badge': '<div class="grecaptcha-badge" style="width:256px;height:60px"><iframe src="https://www.google.com/recaptcha/api2/anchor?k=x&size=invisible" width="256" height="60"></iframe></div><div style="visibility:visible;position:absolute;top:10px;left:10px"><iframe title="recaptcha challenge expires in two minutes" src="https://www.google.com/recaptcha/api2/bframe?k=x" width="400" height="580"></iframe></div>',
      'hCaptcha challenge under an invisible widget': '<div class="h-captcha" data-size="invisible"><iframe src="https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge" width="400" height="600"></iframe></div>',
      'a page-marked check inside an invisible widget': '<div data-size="invisible"><div data-plainhand-challenge style="width:300px;height:80px">Verify you are human</div></div>',
    })) {
      const { page, run, dom } = await guardPage(browser, challenge);
      await page.evaluate(() => { window.__events.length = 0; });
      const result = await run();
      assert.equal(result.reason, 'security-check', name);
      const after = await dom();
      assert.deepEqual([after.first, after.why, after.events], ['', '', []], `${name}: nothing typed or clicked`);
      await page.close();
    }
  } finally { await browser.close(); }
});

test('content script enters nothing when the frame is no longer the page Plainhand matched', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-page');
  try {
    const { run, dom } = await guardPage(browser, '');
    for (const expected of [
      { expectedUrl: 'https://employer.example/other-role', expectedOrigin: 'https://employer.example' },
      { expectedUrl: 'https://employer.example/apply', expectedOrigin: 'https://evil.example' },
      { expectedUrl: 'https://evil.example/apply', expectedOrigin: 'https://evil.example' },
    ]) {
      const result = await run({ ...expected, files: { resume: { name: 'resume.pdf', base64: Buffer.from('%PDF').toString('base64') } } });
      assert.equal(result.reason, 'page-changed', JSON.stringify(expected));
      assert.match(result.error, /changed since Plainhand read it, so nothing was entered/);
      assert.deepEqual(await dom().then(d => [d.first, d.why, d.events.length]), ['', '', 0]);
    }
    // A different #fragment is the same document.
    const same = await run({ expectedUrl: 'https://employer.example/apply#section-2', expectedOrigin: 'https://employer.example' });
    assert.equal(same.error, undefined);
    assert.deepEqual(await dom().then(d => [d.first, d.why]), ['Riley', 'I build tested hardware.']);
  } finally { await browser.close(); }
});

test('a Greenhouse job id matches a saved role only on Greenhouse or on the saved role\'s own site', async () => {
  const { matchJob } = await import('../plainhand/cloud/extension-api.mjs');
  const jobs = [
    { id: 'gh', url: 'https://job-boards.greenhouse.io/acme/jobs/4012345' },
    { id: 'employer', url: 'https://careers.beta.example/open-roles?gh_jid=7777777' },
  ];
  for (const [page, id] of [
    ['https://job-boards.greenhouse.io/acme/jobs/4012345', 'gh'],
    ['https://boards.greenhouse.io/acme/jobs/4012345?gh_jid=4012345', 'gh'],
    ['https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345', 'gh'],
    ['https://careers.beta.example/apply?gh_jid=7777777', 'employer'],
    ['https://boards.greenhouse.io/beta/jobs/7777777', 'employer'],
    ['https://evil.example/?gh_jid=4012345', null],
    ['https://evil.example/jobs/4012345', null],
    ['https://greenhouse.io.evil.example/?gh_jid=4012345', null],
    ['https://evil.example/?gh_jid=7777777', null],
    ['https://other.beta.example/?gh_jid=7777777', null],
    ['https://evil.example/embed/job_app?token=4012345', null],
  ]) assert.equal(matchJob(jobs, page)?.id ?? null, id, page);
});

// ── Fill-time submission interlock (round 3 audit, Codex P0) ────────────────────────
// A custom option whose page handler sends the form when it is picked. The content
// script's capture listener cancels a requestSubmit(); the service worker's page-world
// hold (installFillInterlock, injected with world: 'MAIN') also stops a bare
// form.submit(), which fires no submit event. Both end when the fill ends, so the
// candidate's own Submit click sends the form normally afterward.
async function workerInterlock() {
  const saved = globalThis.chrome;
  globalThis.chrome = {
    runtime: { id: 'plainhand-test', getURL: p => `chrome-extension://plainhand-test${p}`, onMessage: { addListener() {} }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
    action: { setBadgeBackgroundColor() {} },
    storage: { local: { get: async () => ({}), set: async () => {} } },
  };
  try {
    const { installFillInterlock, releaseFillInterlock, fillDeadline } = await import(`${pathToFileURL(path.join(EXTENSION, 'background/service-worker.js')).href}?interlock=${Date.now()}`);
    // As the worker runs them, in the page's own world: the hold is named by an id, and
    // only a release with that id ends it.
    const hold = (page, ms = 120000, id = 'fill-a') => page.evaluate(`(${installFillInterlock})(${JSON.stringify(ms)}, ${JSON.stringify(id)})`);
    const unhold = (page, id = 'fill-a') => page.evaluate(`(${releaseFillInterlock})(${JSON.stringify(id)})`);
    return { installFillInterlock, releaseFillInterlock, fillDeadline, hold, unhold };
  } finally { globalThis.chrome = saved; }
}

const TRAP_OPTION = how => `
  <label for="team">Preferred team</label>
  <div class="form-group"><input id="team" role="combobox" aria-expanded="false" aria-controls="teams">
    <div id="teams" role="listbox" hidden><div role="option" id="opt">Controls</div></div></div>
  <script>
    window.__optClicks = 0;
    document.addEventListener('DOMContentLoaded', () => {
      document.getElementById('team').addEventListener('click', () => { document.getElementById('teams').hidden = false; });
      document.getElementById('opt').addEventListener('click', () => { window.__optClicks++; document.getElementById('app').${how}(); });
    });
  </script>`;

test('a page handler that sends the form when an option is picked is blocked during the fill, and the candidate can submit afterward', { timeout: 90000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-interlock');
  const { hold, unhold } = await workerInterlock();
  try {
    for (const how of ['requestSubmit', 'submit']) {
      const { page, read, dom } = await guardPage(browser, TRAP_OPTION(how));
      const navigations = [];
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
      await page.evaluate(() => { window.__alive = true; });
      const team = read.fields.find(item => item.label === 'Preferred team');
      const first = read.fields.find(item => item.label === 'First Name');
      // As the service worker does it: hold in the page's world, fill, release in finally.
      assert.equal(await hold(page), true, how);
      let result, released;
      try {
        result = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [team, first], answers: { [team.id]: 'Controls', [first.id]: 'Riley' } });
      } finally {
        released = await unhold(page);
      }
      assert.equal(await page.evaluate(() => window.__optClicks), 1, `${how}: the option was picked`);
      assert.equal(result.reason, 'submit-blocked', `${how}: ${JSON.stringify(result)}`);
      assert.match(result.error, /Plainhand blocked it and stopped/);
      assert.ok(released.blocked >= 1 || result.blocked >= 1, `${how}: the attempt was counted`);
      const after = await dom();
      assert.equal(after.submitted, 0, `${how}: nothing was submitted during the fill`);
      assert.equal(after.first, '', `${how}: the fill stopped before the next field`);
      assert.equal(await page.evaluate(() => window.__alive), true, `${how}: the page never navigated away`);
      assert.deepEqual(navigations, [], how);
      // The hold is gone: the page's own methods are back and the candidate's click sends.
      assert.deepEqual(await page.evaluate(() => [typeof window.__plainhandFillInterlock, /\[native code\]/.test(HTMLFormElement.prototype.submit), /\[native code\]/.test(HTMLFormElement.prototype.requestSubmit)]), ['undefined', true, true], how);
      await page.click('#send');
      assert.equal((await dom()).submitted, 1, `${how}: the candidate's own Submit works after the fill`);
      await page.close();
    }
    // Without the page-world hold, the content script alone still cancels requestSubmit().
    {
      const { page, read, dom } = await guardPage(browser, TRAP_OPTION('requestSubmit'));
      const team = read.fields.find(item => item.label === 'Preferred team');
      const result = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [team], answers: { [team.id]: 'Controls' } });
      assert.equal(result.reason, 'submit-blocked', JSON.stringify(result));
      assert.equal((await dom()).submitted, 0);
      await page.click('#send');
      assert.equal((await dom()).submitted, 1, 'the listener is removed after the fill');
      await page.close();
    }
  } finally { await browser.close(); }
});

// Round 4 audit (Codex P0): the page-world hold is all or nothing, and ends by itself.
test('a hold that cannot cover requestSubmit puts submit back exactly, and an unreleased hold expires', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-interlock-atomic');
  const { hold, unhold } = await workerInterlock();
  try {
    const page = await browser.newPage();
    await page.setContent('<form id="app" action="about:blank"><input name="x"><button id="send">Send</button></form><script>window.__sent = 0; document.getElementById("app").addEventListener("submit", e => { e.preventDefault(); window.__sent++; });</script>');
    // A page that made requestSubmit read-only: the hold refuses, and leaves nothing behind.
    await page.evaluate(() => {
      window.__nativeSubmit = HTMLFormElement.prototype.submit;
      Object.defineProperty(HTMLFormElement.prototype, 'requestSubmit', { value: HTMLFormElement.prototype.requestSubmit, writable: false, configurable: false });
    });
    const refused = await hold(page).then(() => 'installed', error => `threw: ${error.message}`);
    assert.match(String(refused), /threw: .*requestSubmit/, String(refused));
    assert.deepEqual(await page.evaluate(() => [HTMLFormElement.prototype.submit === window.__nativeSubmit, typeof window.__plainhandFillInterlock]), [true, 'undefined'], 'submit is the exact original and no hold is left');
    await page.click('#send');
    assert.equal(await page.evaluate(() => window.__sent), 1, 'no submit listener is left behind');
    await page.close();

    // A worker that never comes back to release the hold: it ends by itself.
    const second = await browser.newPage();
    await second.setContent('<form id="app" action="about:blank"><button id="send">Send</button></form><script>window.__sent = 0; document.getElementById("app").addEventListener("submit", e => { e.preventDefault(); window.__sent++; });</script>');
    assert.equal(await hold(second, 300), true);
    await second.click('#send');
    assert.equal(await second.evaluate(() => window.__sent), 0, 'held while the fill runs');
    assert.equal(await second.evaluate(() => /\[native code\]/.test(HTMLFormElement.prototype.submit)), false);
    await second.waitForFunction(() => window.__plainhandFillInterlock === undefined, null, { timeout: 5000 });
    assert.deepEqual(await second.evaluate(() => [/\[native code\]/.test(HTMLFormElement.prototype.submit), /\[native code\]/.test(HTMLFormElement.prototype.requestSubmit)]), [true, true], 'the page\'s own methods are back');
    await second.click('#send');
    assert.equal(await second.evaluate(() => window.__sent), 1, 'the candidate\'s own Submit works without a release call');
    assert.deepEqual(await unhold(second), { blocked: 0 }, 'a late release finds nothing to do');
    // A normal release cancels the timer.
    assert.equal(await hold(second, 200, 'fill-b'), true);
    assert.deepEqual(await unhold(second, 'fill-b'), { blocked: 0 });
    assert.equal(await hold(second, 60000, 'fill-c'), true);
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(await second.evaluate(() => window.__plainhandFillInterlock?.active), true, 'the earlier timer did not end the newer hold');
    await unhold(second, 'fill-c');
    await second.close();
  } finally { await browser.close(); }
});

// Round 7 audit (Codex P2): the hold's two-minute limit is enforced by the clock, not only
// by its timer. Reproduced in Chromium: a 100 ms hold still blocked a submit at 150 ms
// because the page kept its thread busy and the expiry timer had not run yet. Now every
// submit event and every held method checks the time first and, once it is up, ends the
// hold and lets that very submit through.
test('an expired hold lets a submit through even when a busy page kept its expiry timer from running', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-interlock-clock');
  const { hold, unhold } = await workerInterlock();
  try {
    const page = await browser.newPage();
    await page.setContent('<form id="app" action="about:blank"><button id="send">Send</button></form><script>window.__sent = 0; document.getElementById("app").addEventListener("submit", e => { e.preventDefault(); window.__sent++; });</script>');
    // The submit event, dispatched before the page yields to its event loop.
    assert.equal(await hold(page, 100, 'fill-busy'), true);
    const viaEvent = await page.evaluate(() => {
      const start = performance.now();
      while (performance.now() - start < 150) { /* the page keeps the thread busy */ }
      const form = document.getElementById('app');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      return {
        sent: window.__sent,
        hold: typeof window.__plainhandFillInterlock,
        native: [/\[native code\]/.test(HTMLFormElement.prototype.submit), /\[native code\]/.test(HTMLFormElement.prototype.requestSubmit)],
      };
    });
    assert.deepEqual(viaEvent, { sent: 1, hold: 'undefined', native: [true, true] }, 'the submit went through, and the page\'s own methods are back at once');
    // The held method, called first, before the page yields.
    assert.equal(await hold(page, 100, 'fill-busy-2'), true);
    const viaMethod = await page.evaluate(() => {
      const start = performance.now();
      while (performance.now() - start < 150) { /* busy */ }
      document.getElementById('app').requestSubmit();
      return { sent: window.__sent, hold: typeof window.__plainhandFillInterlock, native: /\[native code\]/.test(HTMLFormElement.prototype.requestSubmit) };
    });
    assert.deepEqual(viaMethod, { sent: 2, hold: 'undefined', native: true }, 'requestSubmit() went through once the time was up');
    // Within its time the hold still blocks, busy page or not.
    assert.equal(await hold(page, 60000, 'fill-live'), true);
    const live = await page.evaluate(() => {
      const start = performance.now();
      while (performance.now() - start < 150) { /* busy */ }
      document.getElementById('app').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      document.getElementById('app').requestSubmit();
      return { sent: window.__sent, active: window.__plainhandFillInterlock?.active };
    });
    assert.deepEqual(live, { sent: 2, active: true }, 'a hold within its time blocks both');
    assert.deepEqual(await unhold(page, 'fill-live'), { blocked: 2 });
    await page.close();
  } finally { await browser.close(); }
});

// Round 7 audit (Claude nit): an input handler that routes the page to another role stops
// the fill before change is fired on the now stale field.
test('content script fires no change on a field whose input handler routed the page to another role', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-input-route');
  const ORIGIN = 'https://employer.example';
  try {
    const { page, read, dom } = await guardPage(browser, `<script>
      document.addEventListener('DOMContentLoaded', () => document.getElementById('first').addEventListener('input', () => history.replaceState(null, '', '#/jobs/2')));
    </script>`);
    await page.evaluate(() => history.replaceState(null, '', '#/jobs/1'));
    await page.evaluate(() => { window.__events.length = 0; });
    const target = read.fields.find(item => item.label === 'First Name');
    const result = await page.evaluate(request => globalThis.__plainhand.fill(request), {
      fields: [target], answers: { [target.id]: 'Riley' }, expectedUrl: `${ORIGIN}/apply#/jobs/1`, expectedOrigin: ORIGIN,
    });
    assert.equal(result.reason, 'page-changed', JSON.stringify(result));
    const events = (await dom()).events.filter(event => event.endsWith(':first'));
    assert.ok(events.some(event => event.startsWith('input:')), `the input was written: ${events.join(' ')}`);
    assert.ok(!events.some(event => event.startsWith('change:')), `no change was fired after the route moved: ${events.join(' ')}`);
    await page.close();
  } finally { await browser.close(); }
});

// Round 3 audit (Codex P1): a challenge inside an open shadow root is still a challenge.
test('content script finds a visible CAPTCHA inside open shadow roots, however deep', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-challenge');
  try {
    for (const [name, inner] of Object.entries({
      'reCAPTCHA frame': '<iframe src="https://www.google.com/recaptcha/api2/bframe?k=x" width="400" height="580"></iframe>',
      'Turnstile widget': '<div class="cf-turnstile" data-sitekey="x" style="width:300px;height:65px"></div>',
      'marked challenge': '<div data-plainhand-challenge style="width:300px;height:80px">Are you human?</div>',
    })) {
      const { page, run, dom } = await guardPage(browser, `<div id="outer"></div>
        <script>
          document.addEventListener('DOMContentLoaded', () => {
            const outer = document.getElementById('outer').attachShadow({ mode: 'open' });
            outer.innerHTML = '<div id="mid"></div>';
            const mid = outer.getElementById('mid').attachShadow({ mode: 'open' });
            mid.innerHTML = ${JSON.stringify(inner)};
          });
        </script>`);
      await page.evaluate(() => { window.__events.length = 0; });
      const result = await run();
      assert.equal(result.reason, 'security-check', `${name}: ${JSON.stringify(result)}`);
      assert.deepEqual(result.filled, [], name);
      const after = await dom();
      assert.deepEqual([after.first, after.why, after.submitted, after.clicks], ['', '', 0, 0], name);
      assert.equal(await page.evaluate(() => globalThis.__plainhand.check().challenge), true, `${name}: check() sees it too`);
      await page.close();
    }
  } finally { await browser.close(); }
});

// ── Round 5 audit (Codex P1 #2): a routed fragment is part of the page ─────────────
// Reproduced in Chromium: a form read at #/jobs/1 that the page routes in-document to
// #/jobs/2 (same field labels) must not receive role 1's answers. A plain anchor
// (#apply) is still the same page.
test('content script refuses a plan made at #/jobs/1 once the page routes to #/jobs/2, and still fills past a plain anchor', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-route');
  const ORIGIN = 'https://employer.example';
  try {
    // (a) Routed away before the fill: nothing is written.
    for (const move of ['location.hash = "#/jobs/2"', 'history.replaceState(null, "", "#!/jobs/2")', 'history.pushState(null, "", "#/jobs/2/")']) {
      const { page, run, dom } = await guardPage(browser, '');
      await page.evaluate(() => history.replaceState(null, '', '#/jobs/1'));
      await page.evaluate(move);
      await page.evaluate(() => { window.__events.length = 0; });
      const result = await run({ expectedUrl: `${ORIGIN}/apply#/jobs/1`, expectedOrigin: ORIGIN });
      assert.equal(result.reason, 'page-changed', `${move}: ${JSON.stringify(result)}`);
      assert.deepEqual(result.filled, [], move);
      const after = await dom();
      assert.deepEqual([after.first, after.why, after.events], ['', '', []], `${move}: 0 fields written`);
      await page.close();
    }
    // (b) Routed away midway (the page's own handler on the first field): the next field
    // is never written, and the result says how far it got.
    {
      const { page, run, dom } = await guardPage(browser, `<script>
        document.addEventListener('DOMContentLoaded', () => document.getElementById('first').addEventListener('input', () => history.replaceState(null, '', '#/jobs/2'), { once: true }));
      </script>`);
      await page.evaluate(() => history.replaceState(null, '', '#/jobs/1'));
      const result = await run({ expectedUrl: `${ORIGIN}/apply#/jobs/1`, expectedOrigin: ORIGIN });
      assert.equal(result.reason, 'page-changed', JSON.stringify(result));
      assert.match(result.error, /moved to a different role while Plainhand was filling it/);
      assert.deepEqual(result.filled.map(item => item.label), ['First Name']);
      const after = await dom();
      assert.equal(after.why, '', 'role 1\'s answer never reached role 2');
      assert.equal(after.events.some(event => event.endsWith(':why')), false, after.events.join(' '));
      await page.close();
    }
    // (c) A plain anchor, and the same route written with #! or a trailing slash, fill cleanly.
    for (const [live, expected] of [['#apply', `${ORIGIN}/apply`], ['#section-2', `${ORIGIN}/apply#apply`], ['#!/jobs/1/', `${ORIGIN}/apply#/jobs/1`]]) {
      const { page, run, dom } = await guardPage(browser, '');
      await page.evaluate(hash => { location.hash = hash; }, live);
      const result = await run({ expectedUrl: expected, expectedOrigin: ORIGIN });
      assert.equal(result.error, undefined, `${live}: ${JSON.stringify(result)}`);
      assert.deepEqual(await dom().then(d => [d.first, d.why]), ['Riley', 'I build tested hardware.'], live);
      await page.close();
    }
  } finally { await browser.close(); }
});

// ── Round 5 audit (Codex P1 #3): no field is written after the hold could expire ────
// Reproduced in Chromium: a 300 ms hold, a combobox whose options take longer than that
// to open, then a text field. The fill must stop before the hold ends, and the text
// field must never be written, not even once native submit is back.
const SLOW_COMBO = `
  <label for="team">Preferred team</label>
  <div class="form-group"><input id="team" role="combobox" aria-expanded="false" aria-controls="teams">
    <div id="teams" role="listbox" hidden><div role="option" id="opt">Controls</div></div></div>
  <script>
    window.__optClicks = 0;
    document.addEventListener('DOMContentLoaded', () => {
      document.getElementById('opt').addEventListener('click', () => { window.__optClicks++; });
      document.getElementById('team').addEventListener('click', () => { setTimeout(() => { document.getElementById('teams').hidden = false; }, 600); });
    });
  </script>`;

test('content script stops filling before a short submission hold expires, and never writes a field after it', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-deadline');
  const { fillDeadline, hold, unhold } = await workerInterlock();
  try {
    {
      const { page, read, dom } = await guardPage(browser, SLOW_COMBO);
      const team = read.fields.find(item => item.label === 'Preferred team');
      const first = read.fields.find(item => item.label === 'First Name');
      await page.evaluate(() => { window.__events.length = 0; });
      // As the service worker does it: the time before the install, a 300 ms hold, and a
      // deadline strictly before that hold can expire.
      const installedAt = Date.now();
      assert.equal(await hold(page, 300), true);
      const interlockDeadline = fillDeadline(installedAt, 300);
      assert.ok(interlockDeadline < installedAt + 300);
      const { result, heldAtReturn } = await page.evaluate(async request => {
        const result = await globalThis.__plainhand.fill(request);
        return { result, heldAtReturn: window.__plainhandFillInterlock?.active === true };
      }, { fields: [team, first], answers: { [team.id]: 'Controls', [first.id]: 'Riley' }, interlockDeadline });
      assert.equal(result.reason, 'hold-expiring', JSON.stringify(result));
      assert.match(result.error, /stopped filling before its hold on this page's Submit button ran out/);
      assert.deepEqual(result.filled, []);
      assert.equal(heldAtReturn, true, 'the fill stopped while the hold was still on');
      // Let the hold expire on its own, and longer than the combobox takes to open.
      await page.waitForFunction(() => window.__plainhandFillInterlock === undefined, null, { timeout: 5000 });
      await new Promise(resolve => setTimeout(resolve, 900));
      const after = await dom();
      assert.equal(after.first, '', 'the later text field was never written');
      assert.equal(after.events.some(event => event.endsWith(':first')), false, after.events.join(' '));
      assert.equal(await page.evaluate(() => window.__optClicks), 0, 'no option was picked after the deadline');
      assert.deepEqual(await unhold(page), { blocked: 0 });
      await page.close();
    }
    // Control: the same form with a normal hold fills both fields.
    {
      const { page, read, dom } = await guardPage(browser, SLOW_COMBO);
      const team = read.fields.find(item => item.label === 'Preferred team');
      const first = read.fields.find(item => item.label === 'First Name');
      const installedAt = Date.now();
      assert.equal(await hold(page, 120000), true);
      let result;
      try {
        result = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [team, first], answers: { [team.id]: 'Controls', [first.id]: 'Riley' }, interlockDeadline: fillDeadline(installedAt, 120000) });
      } finally { await unhold(page); }
      assert.equal(result.error, undefined, JSON.stringify(result));
      assert.deepEqual(result.filled.map(item => item.label).sort(), ['First Name', 'Preferred team']);
      assert.equal((await dom()).first, 'Riley');
      await page.close();
    }
    // A deadline already past enters nothing at all.
    {
      const { page, run, dom } = await guardPage(browser, '');
      await page.evaluate(() => { window.__events.length = 0; });
      const result = await run({ interlockDeadline: Date.now() - 1 });
      assert.equal(result.reason, 'hold-expiring');
      assert.deepEqual(await dom().then(d => [d.first, d.why, d.events]), ['', '', []]);
      await page.close();
    }
  } finally { await browser.close(); }
});

// ── Round 6 audit (Codex P1 #1): a route change inside the field's own focus handler ──
// Reproduced in Chromium: focusing the field ran the page's handler, which routed
// #/jobs/1 to #/jobs/2, and the old role's answer was written anyway.
test('content script writes nothing when a field\'s own focus handler routes the page to another role', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-focus-route');
  const ORIGIN = 'https://employer.example';
  try {
    for (const [name, extra, field] of [
      ['text input', '', 'First Name'],
      ['combobox', `<label for="team">Preferred team</label>
        <div class="form-group"><input id="team" role="combobox" aria-expanded="false" aria-controls="teams">
        <div id="teams" role="listbox" hidden><div role="option" id="opt">Controls</div></div></div>
        <script>window.__optClicks = 0; document.addEventListener('DOMContentLoaded', () => {
          document.getElementById('team').addEventListener('click', () => { document.getElementById('teams').hidden = false; });
          document.getElementById('opt').addEventListener('click', () => { window.__optClicks++; });
        });</script>`, 'Preferred team'],
    ]) {
      const id = field === 'First Name' ? 'first' : 'team';
      const { page, read, dom } = await guardPage(browser, `${extra}<script>
        document.addEventListener('DOMContentLoaded', () => document.getElementById('${id}').addEventListener('focus', () => history.replaceState(null, '', '#/jobs/2')));
      </script>`);
      await page.evaluate(() => history.replaceState(null, '', '#/jobs/1'));
      await page.evaluate(() => { window.__events.length = 0; });
      const target = read.fields.find(item => item.label === field);
      const answer = field === 'First Name' ? 'Riley' : 'Controls';
      const result = await page.evaluate(request => globalThis.__plainhand.fill(request), {
        fields: [target], answers: { [target.id]: answer }, expectedUrl: `${ORIGIN}/apply#/jobs/1`, expectedOrigin: ORIGIN,
      });
      assert.equal(result.reason, 'page-changed', `${name}: ${JSON.stringify(result)}`);
      assert.deepEqual(result.filled, [], name);
      assert.equal(await page.evaluate(i => document.getElementById(i).value, id), '', `${name}: the old role's answer was never written`);
      const events = (await dom()).events.filter(event => event.endsWith(`:${id}`));
      assert.deepEqual(events.filter(event => !event.startsWith('focus:')), [], `${name}: no input, change or click after focus: ${events.join(' ')}`);
      if (id === 'team') assert.equal(await page.evaluate(() => window.__optClicks), 0, 'no option was picked');
      await page.close();
    }
  } finally { await browser.close(); }
});

// ── Round 6 audit (Codex P1 #2 + Claude P2-2): overlapping fills and the hold's owner ──
// Reproduced in Chromium: fill A waited on a slow combobox while fill B installed and
// released its own hold on the same document, so fill A picked the option with native
// submit already back. Now fill B is refused, and only fill A's own id ends fill A's hold.
test('an overlapping fill is refused, and only the fill that set the hold can end it', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-overlap');
  const { releaseFillInterlock, hold, unhold } = await workerInterlock();
  const heldNow = () => window.__plainhandFillInterlock?.active === true && !/\[native code\]/.test(HTMLFormElement.prototype.submit) && !/\[native code\]/.test(HTMLFormElement.prototype.requestSubmit);
  try {
    const { page, read, dom } = await guardPage(browser, `${SLOW_COMBO}<script>
      document.addEventListener('DOMContentLoaded', () => document.getElementById('opt').addEventListener('click', () => {
        window.__heldAtPick = window.__plainhandFillInterlock?.active === true && !/\\[native code\\]/.test(HTMLFormElement.prototype.submit) && !/\\[native code\\]/.test(HTMLFormElement.prototype.requestSubmit);
      }));
    </script>`);
    const team = read.fields.find(item => item.label === 'Preferred team');
    const first = read.fields.find(item => item.label === 'First Name');
    const why = read.fields.find(item => item.label === 'Why do you want this role?');
    assert.equal(await hold(page, 120000, 'fill-a'), true);
    // Fill A starts and waits on the slow combobox (its options open after 600 ms).
    await page.evaluate(request => { window.__fillA = globalThis.__plainhand.fill(request); }, { fields: [team, first], answers: { [team.id]: 'Controls', [first.id]: 'Riley' } });
    await new Promise(resolve => setTimeout(resolve, 150));
    // Fill B on the same document is refused outright and touches nothing.
    const b = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [why], answers: { [why.id]: 'Fill B text' } });
    assert.equal(b.reason, 'busy', JSON.stringify(b));
    assert.equal(b.error, 'Plainhand is already filling this page. Wait a moment for it to finish.');
    assert.equal((await dom()).why, '', 'fill B wrote nothing');
    // Fill B's worker cannot take over or end fill A's hold.
    assert.deepEqual(await hold(page, 120000, 'fill-b'), { ok: false, reason: 'busy' });
    assert.deepEqual(await unhold(page, 'fill-b'), { blocked: 0, released: false });
    assert.deepEqual(await unhold(page, 'wrong-id'), { blocked: 0, released: false });
    assert.deepEqual(await page.evaluate(`(${releaseFillInterlock})()`), { blocked: 0, released: false }, 'a release with no id does nothing');
    assert.equal(await page.evaluate(() => window.__plainhandFillInterlock.release()), false, 'the page cannot end it without the id');
    assert.equal(await page.evaluate(heldNow), true, 'fill A\'s hold is still on');
    assert.equal(await page.evaluate(() => Object.keys(window).includes('__plainhandFillInterlock')), false, 'the hold record is not enumerable');
    // Fill A finishes with the hold on the whole way through the option pick.
    const a = await page.evaluate(() => window.__fillA);
    assert.equal(a.error, undefined, JSON.stringify(a));
    assert.deepEqual(a.filled.map(item => item.label).sort(), ['First Name', 'Preferred team']);
    assert.equal(await page.evaluate(() => window.__optClicks), 1);
    assert.equal(await page.evaluate(() => window.__heldAtPick), true, 'native submit was still held when fill A picked the option');
    assert.deepEqual(await unhold(page, 'fill-a'), { blocked: 0 });
    assert.equal(await page.evaluate(heldNow), false, 'fill A\'s own release ends it');
    assert.deepEqual(await page.evaluate(() => [typeof window.__plainhandFillInterlock, /\[native code\]/.test(HTMLFormElement.prototype.submit)]), ['undefined', true]);
    // With A done, a new fill runs normally.
    const c = await page.evaluate(request => globalThis.__plainhand.fill(request), { fields: [why], answers: { [why.id]: 'I build tested hardware.' } });
    assert.equal(c.error, undefined, JSON.stringify(c));
    await page.close();

    // A page that replaces setTimeout/clearTimeout after the hold went on cannot keep it
    // from expiring by itself.
    const shim = await browser.newPage();
    await shim.setContent('<form id="app"><button id="send">Send</button></form><script>window.__sent = 0; document.getElementById("app").addEventListener("submit", e => { e.preventDefault(); window.__sent++; });</script>');
    assert.equal(await hold(shim, 300, 'fill-s'), true);
    await shim.evaluate(() => { window.setTimeout = () => 0; window.clearTimeout = () => {}; });
    await shim.waitForFunction(() => window.__plainhandFillInterlock === undefined, null, { timeout: 5000 });
    await shim.click('#send');
    assert.equal(await shim.evaluate(() => window.__sent), 1, 'the hold ended on time despite the page\'s timer shim');
    await shim.close();
  } finally { await browser.close(); }
});

// Round 8 audit (Codex P2): the page-world hold lets a submit through once its time is up,
// even on a page that keeps its thread busy past it, but the content script's own
// document listener still cancelled that submit until the fill finished. The worker now
// passes the hold's expiry (holdExpiresAt) and that listener checks the clock too, so both
// release together. Here an input handler keeps the thread busy for 150 ms past a 100 ms
// hold, then dispatches a submit before yielding to the event loop.
test('an expired hold lets a submit through both the page-world and the content-script listener on a busy page', { timeout: 60000 }, async () => {
  const browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'cloud-extension-fill-hold-expiry');
  const { hold, unhold } = await workerInterlock();
  const BUSY_SUBMIT = `<script>
    document.addEventListener('DOMContentLoaded', () => document.getElementById('first').addEventListener('input', () => {
      const start = performance.now();
      while (performance.now() - start < 150) { /* the page keeps the thread busy */ }
      window.__submitEvent = document.getElementById('app').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }));
  </script>`;
  try {
    // Expired: the submit reaches the form, cancelled by neither listener.
    const expired = await guardPage(browser, BUSY_SUBMIT);
    const installedAt = Date.now();
    assert.equal(await hold(expired.page, 100, 'fill-expiry'), true);
    const result = await expired.run({ holdExpiresAt: installedAt + 100 });
    const dom = await expired.dom();
    assert.equal(dom.submitted, 1, `the submit reached the form: ${JSON.stringify(result)}`);
    assert.equal(await expired.page.evaluate(() => window.__submitEvent), false, 'only the form\'s own handler cancelled it (preventDefault in onsubmit)');
    assert.notEqual(result.reason, 'submit-blocked', JSON.stringify(result));
    assert.equal(await expired.page.evaluate(() => typeof window.__plainhandFillInterlock), 'undefined', 'the page-world hold ended');
    await expired.page.close();

    // Within the hold's time, the same submit is still blocked by both, and the fill stops.
    const live = await guardPage(browser, BUSY_SUBMIT);
    assert.equal(await hold(live.page, 60000, 'fill-live-expiry'), true);
    const blocked = await live.run({ holdExpiresAt: Date.now() + 60000 });
    assert.equal((await live.dom()).submitted, 0, 'nothing was sent');
    assert.equal(blocked.reason, 'submit-blocked', JSON.stringify(blocked));
    await unhold(live.page, 'fill-live-expiry');
    await live.page.close();
  } finally { await browser.close(); }
});
