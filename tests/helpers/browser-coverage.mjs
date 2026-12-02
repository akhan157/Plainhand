// Chromium V8 coverage for Plainhand's browser code (plainhand/web, dashboard-web,
// extension). It does nothing unless PLAINHAND_BROWSER_COVERAGE names a directory;
// then each tracked page's script coverage is written there as one LCOV file per
// flush: <label>-<pid>-<seq>.lcov. benchmarks/benchmark-suite.mjs --coverage sets it
// and merges the files with the Node LCOV.
//
//   browser = attachBrowserCoverage(await chromium.launch(...), 'plainhand-ui');
//
// attachBrowserCoverage accepts a Browser, a BrowserContext or a Page and returns it
// unchanged. Pages are tracked as they are created, and coverage is collected before
// a page, context or browser closes. Collection never changes what the page does and
// never fails a test: non-Chromium targets, pages that closed on their own and CDP
// errors are ignored. Playwright Test specs call startBrowserCoverage(context) in
// beforeEach and flushBrowserCoverage(context) in afterEach.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// Directories whose scripts run in a browser. Vendored bundles are never measured.
export const BROWSER_SOURCE_DIRS = ['plainhand/web', 'dashboard-web', 'extension'];
const SCRIPT = /\.(m|c)?js$/;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const STATE = Symbol.for('plainhand.browserCoverage');
let sequence = 0;

const outputDir = () => process.env.PLAINHAND_BROWSER_COVERAGE || '';
const hash = text => createHash('sha256').update(text).digest('hex');

// ── V8 ranges → line counts ─────────────────────────────────────────────────

// V8 reports per-function ranges whose offsets index the script source (UTF-16 code
// units, the same as JS string indexes). Nested ranges refine their parent, so
// applying them outermost first leaves each character with its innermost count. A
// line counts as executed when any non-whitespace character on it ran, which matches
// Node's own test coverage (a line is uncovered only when it lies wholly inside an
// unexecuted range). Blank lines take the count at their start.
export function v8ToLineCounts(source, functions) {
  const counts = new Float64Array(source.length);
  const ranges = functions.flatMap(fn => fn.ranges || [])
    .filter(range => range.endOffset > range.startOffset)
    .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  for (const { startOffset, endOffset, count } of ranges) {
    counts.fill(count, Math.max(0, startOffset), Math.min(source.length, endOffset));
  }
  const lines = [];
  let start = 0;
  while (start <= source.length) {
    let end = source.indexOf('\n', start);
    if (end === -1) end = source.length;
    let hits = -1;
    for (let i = start; i < end; i++) {
      const code = source.charCodeAt(i);
      if (code !== 32 && code !== 9 && code !== 13 && counts[i] > hits) hits = counts[i];
    }
    if (hits < 0) hits = start < source.length ? counts[start] : 0;
    lines.push(hits);
    if (end === source.length) break;
    start = end + 1;
  }
  // A trailing newline does not start another line (wc -l and Node agree).
  if (source.endsWith('\n')) lines.pop();
  return lines;
}

export function lcovRecord(file, lineCounts) {
  const hit = lineCounts.filter(count => count > 0).length;
  return ['SF:' + file, ...lineCounts.map((count, i) => `DA:${i + 1},${count}`), `LF:${lineCounts.length}`, `LH:${hit}`, 'end_of_record'].join('\n') + '\n';
}

// ── URL and content → repo file ─────────────────────────────────────────────

let contentIndex;
function browserSources(root = ROOT) {
  if (contentIndex?.root === root) return contentIndex;
  const byHash = new Map(), byPath = new Map();
  for (const dir of BROWSER_SOURCE_DIRS) {
    let names = [];
    try { names = readdirSync(path.join(root, dir), { recursive: true }); } catch { continue; }
    for (const name of names) {
      const relative = (dir + '/' + String(name)).split(path.sep).join('/');
      if (!SCRIPT.test(relative) || /(^|\/)(vendor|node_modules)\//.test(relative)) continue;
      let text;
      try { text = readFileSync(path.join(root, relative), 'utf8'); } catch { continue; }
      const digest = hash(text);
      byPath.set(relative, digest);
      if (!byHash.has(digest)) byHash.set(digest, relative);
    }
  }
  contentIndex = { root, byHash, byPath };
  return contentIndex;
}

// Repo files a fetched URL may have come from, most likely first.
export function urlCandidates(url) {
  let parsed, pathname;
  try {
    parsed = new URL(url);
    // A malformed percent-escape ("%E0%A4%A") names no repo file.
    pathname = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
  } catch { return []; }
  if (!pathname || pathname.split('/').includes('..')) return [];
  if (parsed.protocol === 'chrome-extension:') return pathname.startsWith('vendor/') ? [] : ['extension/' + pathname];
  if (!/^https?:$/.test(parsed.protocol) || !LOCAL_HOSTS.has(parsed.hostname)) return [];
  if (/(^|\/)vendor\//.test(pathname)) return [];
  // The dashboard serves its script as /assets/app.js; the Plainhand server serves
  // plainhand/web at the root. Both have an sw.js, so the content decides.
  const base = pathname.replace(/^assets\//, '');
  return [...new Set(['plainhand/web/' + pathname, 'dashboard-web/' + base, 'dashboard-web/' + pathname])];
}

// Whether a script with this URL may be matched to a repo file by content alone:
// inline scripts (no URL, about:blank/srcdoc documents) and scripts from local or
// extension origins. A script fetched from any other origin is third-party code
// that only happens to equal a repo file, and is never counted.
export function contentFallbackAllowed(url) {
  if (url === undefined || url === null || url === '') return true;
  let parsed;
  try { parsed = new URL(String(url)); } catch { return false; }
  if (parsed.protocol === 'about:' || parsed.protocol === 'chrome-extension:') return true;
  return /^https?:$/.test(parsed.protocol) && LOCAL_HOSTS.has(parsed.hostname);
}

// The repo file a V8 coverage entry measured, or null. The fetched source must equal
// the file byte for byte, otherwise line numbers would point at the wrong code. Inline
// scripts (addScriptTag content, injected content scripts) have no file URL and are
// matched by content alone.
export function resolveSource(entry, root = ROOT) {
  if (typeof entry?.source !== 'string' || !entry.source) return null;
  const { byHash, byPath } = browserSources(root);
  const digest = hash(entry.source);
  for (const candidate of urlCandidates(entry.url || '')) {
    if (byPath.get(candidate) === digest) return candidate;
  }
  return contentFallbackAllowed(entry.url) ? byHash.get(digest) || null : null;
}

// Collapses Playwright coverage entries into one LCOV document keyed by repo path.
export function entriesToLcov(entries, root = ROOT) {
  const files = new Map();
  for (const entry of entries || []) {
    // One bad entry (an unparseable URL, malformed ranges) never discards the
    // other entries of the same flush.
    let file, counts;
    try {
      file = resolveSource(entry, root);
      if (!file) continue;
      counts = v8ToLineCounts(entry.source, entry.functions || []);
    } catch { continue; }
    const previous = files.get(file);
    files.set(file, previous ? previous.map((count, i) => count + (counts[i] || 0)) : counts);
  }
  return [...files.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([file, counts]) => lcovRecord(file, counts)).join('');
}

function writeLcov(entries, label) {
  const dir = outputDir();
  if (!dir) return null;
  const lcov = entriesToLcov(entries);
  if (!lcov) return null;
  const safe = String(label || 'browser').replace(/[^\w.-]+/g, '-');
  const file = path.join(dir, `${safe}-${process.pid}-${++sequence}.lcov`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, lcov);
    return file;
  } catch {
    return null;
  }
}

// ── Playwright tracking ─────────────────────────────────────────────────────

function trackPage(page, label) {
  if (!page || page[STATE]) return page?.[STATE]?.started;
  const state = { started: null, flushing: null };
  Object.defineProperty(page, STATE, { value: state, configurable: true });
  const coverage = page.coverage;
  state.started = (async () => {
    if (!coverage?.startJSCoverage) return false;
    try { await coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: true }); return true; }
    catch { return false; }
  })();
  state.flush = () => state.flushing ??= (async () => {
    if (!await state.started) return null;
    try { return writeLcov(await coverage.stopJSCoverage(), label); }
    catch { return null; } // The page or its target already closed.
  })();
  const close = page.close;
  page.close = async function (...args) { await state.flush(); return close.apply(this, args); };
  return state.started;
}

function trackContext(context, label) {
  if (!context || context[STATE]) return context?.[STATE]?.ready();
  const state = { pages: new Set() };
  Object.defineProperty(context, STATE, { value: state, configurable: true });
  const add = page => { state.pages.add(page); return trackPage(page, label); };
  state.ready = () => Promise.all([...state.pages].map(page => page[STATE]?.started));
  state.flush = () => Promise.all([...state.pages].map(page => page[STATE]?.flush()));
  for (const page of context.pages?.() || []) add(page);
  context.on?.('page', add);
  const newPage = context.newPage;
  context.newPage = async function (...args) { const page = await newPage.apply(this, args); await add(page); return page; };
  const close = context.close;
  context.close = async function (...args) { await state.flush(); return close.apply(this, args); };
  return state.ready();
}

function trackBrowser(browser, label) {
  if (browser[STATE]) return browser[STATE].ready();
  const state = { contexts: new Set() };
  Object.defineProperty(browser, STATE, { value: state, configurable: true });
  const add = context => { state.contexts.add(context); return trackContext(context, label); };
  state.ready = () => Promise.all([...state.contexts].map(context => context[STATE]?.ready()));
  state.flush = () => Promise.all([...state.contexts].map(context => context[STATE]?.flush()));
  for (const context of browser.contexts()) add(context);
  const newContext = browser.newContext;
  browser.newContext = async function (...args) { const context = await newContext.apply(this, args); add(context); return context; };
  // browser.newPage creates its own context; the wrapped newContext does not see it.
  const newPage = browser.newPage;
  browser.newPage = async function (...args) {
    const page = await newPage.apply(this, args);
    await add(page.context()); // also tracks the context's existing page
    return page;
  };
  const close = browser.close;
  browser.close = async function (...args) { await state.flush(); return close.apply(this, args); };
  return state.ready();
}

const isBrowser = target => typeof target?.newContext === 'function' && typeof target?.contexts === 'function';
const isContext = target => typeof target?.pages === 'function' && typeof target?.newPage === 'function' && !isBrowser(target);

function track(target, label) {
  if (!outputDir() || !target) return Promise.resolve();
  try {
    if (isBrowser(target)) return trackBrowser(target, label);
    if (isContext(target)) return trackContext(target, label);
    if (typeof target.context === 'function') {
      trackContext(target.context(), label);
      return Promise.resolve(trackPage(target, label));
    }
  } catch {}
  return Promise.resolve();
}

// Tracks a Browser, BrowserContext or Page and returns it unchanged. Pages created
// through the wrapped newPage/newContext start coverage before they are returned.
export function attachBrowserCoverage(target, label = 'browser') {
  track(target, label).catch(() => {});
  return target;
}

// The same, but waits until coverage has started on the pages that already exist
// (Playwright Test's page fixture is created before beforeEach runs).
export async function startBrowserCoverage(target, label = 'browser') {
  await track(target, label).catch(() => {});
  return target;
}

// Writes coverage for every tracked page under the target now. Safe to call twice.
export async function flushBrowserCoverage(target) {
  try { await target?.[STATE]?.flush?.(); } catch {}
}
