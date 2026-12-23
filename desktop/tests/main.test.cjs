// main.cjs against an in-memory Electron: what the window may do, who gets the session
// token, and how it starts and stops. The smoke check covers the same file for real.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const path = require('node:path');
const MAIN = path.resolve(__dirname, '../src/main.cjs'), ORIGIN = 'http://127.0.0.1:43210', TOKEN = 'a'.repeat(64);
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

let current = null;
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (current && request === 'electron') return current.electron;
  if (current && request === 'electron-updater') return { autoUpdater: current.updater };
  if (current && request === './lifecycle.cjs') return { startServer: current.startServer };
  return load.call(this, request, parent, isMain);
};
test.after(() => { Module._load = load; });

async function boot(t, { lock = true, packaged = false, ready = Promise.resolve({ origin: ORIGIN, token: TOKEN }), env = {} } = {}) {
  const record = { opened: [], quits: 0, stopped: 0, menu: null, messages: [] }, windows = [], app = new EventEmitter();
  Object.assign(app, { isPackaged: packaged, setPath() {}, getPath: () => '/tmp/user', getVersion: () => '2.0.0', requestSingleInstanceLock: () => lock, whenReady: async () => {}, exit() {}, quit() { const event = { preventDefault() { this.held = true; } }; app.emit('before-quit', event); if (!event.held) record.quits++; } });
  class BrowserWindow {
    static next = 1;
    constructor(options) { this.options = options; this.sent = []; this.shown = 0; windows.push(this); this.webContents = Object.assign(new EventEmitter(), { id: BrowserWindow.next++, setWindowOpenHandler: fn => { this.open = fn; }, send: (_c, text) => this.sent.push(text) }); }
    async loadURL(url) { this.url = url; } async loadFile(file) { this.file = file; } show() { this.shown++; } focus() {} restore() {} isMinimized() { return false; } isDestroyed() { return Boolean(this.gone); } destroy() { this.gone = true; } setProgressBar() {}
  }
  const defaultSession = Object.assign(new EventEmitter(), { setPermissionRequestHandler(fn) { this.request = fn; }, setPermissionCheckHandler(fn) { this.check = fn; }, webRequest: { onBeforeSendHeaders(filter, fn) { defaultSession.filter = filter; defaultSession.headers = fn; } } });
  const updater = Object.assign(new EventEmitter(), { checks: 0, async checkForUpdates() { this.checks++; }, quitAndInstall() { this.installed = true; } }), signals = ['SIGINT', 'SIGTERM'].map(s => [s, process.listeners(s)]), before = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  current = { electron: { app, BrowserWindow, Menu: { buildFromTemplate: x => x, setApplicationMenu: m => { record.menu = m; } }, dialog: { showMessageBox: async (_w, o) => { record.messages.push(o); return { response: 0 }; } }, safeStorage: {}, session: { defaultSession }, shell: { openExternal: async url => { record.opened.push(url); } } }, updater, startServer: options => { record.service = options; return { ready, stop: async () => { record.stopped++; } }; } };
  Object.assign(process.env, env); if (packaged) process.resourcesPath = '/opt/resources';
  t.after(() => { current = null; delete process.resourcesPath; for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; for (const [s, old] of signals) for (const fn of process.listeners(s)) if (!old.includes(fn)) process.removeListener(s, fn); });
  delete require.cache[MAIN]; require(MAIN); await tick();
  const main = windows.find(w => w.options.width === 1360), item = label => record.menu.flatMap(m => m.submenu || []).find(i => i.label === label);
  return { app, record, windows, main, status: windows[0], defaultSession, updater, item };
}
test('a second copy leaves at once and starts nothing', async t => { const b = await boot(t, { lock: false }); assert.equal(b.record.quits, 1); assert.equal(b.windows.length, 0); assert.equal(b.record.service, undefined); });
test('the window is sandboxed, version 2 has its own folder, and only the clipboard is allowed', async t => {
  const b = await boot(t), prefs = b.main.options.webPreferences; assert.deepEqual([prefs.sandbox, prefs.contextIsolation, prefs.nodeIntegration, prefs.preload], [true, true, false, undefined]); assert.equal(b.main.url, ORIGIN); assert.equal(b.main.shown, 1); assert.ok(b.status.gone);
  assert.equal(b.record.service.env.PLAINHAND_WORKSPACE, path.join('/tmp/user', 'workspace-v2')); assert.equal(b.record.service.env.ELECTRON_RUN_AS_NODE, '1');
  const asked = p => { let r; b.defaultSession.request(null, p, x => { r = x; }); return r; }; assert.deepEqual(['camera', 'notifications', 'clipboard-read', 'clipboard-sanitized-write'].map(asked), [false, false, false, true]); assert.equal(b.defaultSession.check(null, 'geolocation'), false);
});
test('the session token goes to this window’s own requests and to nobody else', async t => {
  const b = await boot(t), sent = webContentsId => { let r; b.defaultSession.headers({ webContentsId, requestHeaders: { a: '1' } }, x => { r = x.requestHeaders; }); return r; };
  assert.deepEqual(b.defaultSession.filter, { urls: [`${ORIGIN}/*`] }); assert.deepEqual(sent(b.main.webContents.id), { a: '1', 'X-Plainhand-Session': TOKEN }); assert.deepEqual(sent(b.status.webContents.id), { a: '1' }); assert.deepEqual(sent(undefined), { a: '1' });
});
test('the window stays on its own address; known pages open in the browser and the rest nowhere', async t => {
  const b = await boot(t), go = (event, url) => { const e = { url, preventDefault() { this.stopped = true; } }; b.main.webContents.emit(event, e); return Boolean(e.stopped); };
  assert.equal(go('will-navigate', `${ORIGIN}/#/jobs`), false); for (const url of ['https://evil.example/', 'http://127.0.0.1:9/', 'file:///etc/passwd', 'https://chatgpt.com/x']) assert.equal(go('will-navigate', url), true, url);
  assert.equal(go('will-frame-navigate', 'about:srcdoc'), false); assert.equal(go('will-frame-navigate', 'https://evil.example/'), true); assert.equal(go('will-redirect', 'https://evil.example/'), true); assert.deepEqual(b.main.open({ url: 'https://evil.example/' }), { action: 'deny' }); await tick(); assert.deepEqual(b.record.opened, ['https://chatgpt.com/x']);
  for (const url of ['https://careers.example.com/1', 'http://careers.example.com/1', 'file:///etc/passwd', 'https://localhost/x']) b.record.service.onMessage({ type: 'open', url }); await tick(); assert.deepEqual(b.record.opened.slice(1), ['https://careers.example.com/1']);
});
test('a crash, a failed load or a stopped service says so and keeps the workspace', async t => {
  const b = await boot(t), last = () => b.windows.at(-1).sent.at(-1); b.main.webContents.emit('did-fail-load', {}, -3, '', '', true); await tick(); assert.equal(b.windows.length, 2);
  b.record.service.onExit(1); await tick(); assert.match(last(), /service stopped[\s\S]*workspace has been kept/); b.main.webContents.emit('render-process-gone'); await tick(); assert.match(last(), /stopped responding/);
});
test('a service that cannot start explains itself', async t => { const ready = Promise.reject(new Error('This workspace is from a newer Plainhand.')); ready.catch(() => {}); const b = await boot(t, { ready }); assert.equal(b.main, undefined); assert.match(b.status.sent.at(-1), /newer Plainhand/); });
test('quitting stops the service first, once', async t => { const b = await boot(t); b.app.quit(); b.app.quit(); await tick(); assert.equal(b.record.stopped, 1); assert.ok(b.record.quits >= 1); });
test('the menu opens settings; help goes to the project page', async t => { const b = await boot(t); await b.item('Settings').click(); assert.equal(b.main.url, `${ORIGIN}/#/settings`); await b.item('Get help').click(); assert.match(b.record.opened[0], /^https:\/\/github\.com\/akhan157\/Plainhand\/issues/); await b.item('Check for updates').click(); assert.match(b.record.messages[0].message, /installed/); });
test('an installed copy runs the packed engine and updates only through a clean stop', { skip: process.platform !== 'linux' }, async t => {
  const b = await boot(t, { packaged: true, env: { APPIMAGE: '/opt/Plainhand.AppImage' } }); assert.equal(b.record.service.entry, path.join('/opt/resources/runtime/desktop/server-child.mjs')); assert.equal(b.updater.checks, 1); assert.equal(b.updater.autoDownload, false);
  b.updater.emit('update-downloaded'); await tick(); assert.equal(b.record.stopped, 1); assert.equal(b.updater.installed, true);
});
