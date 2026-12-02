// Electron main process, status preload and the release/staging scripts.
//
// main.cjs and status-preload.cjs run for real against doubles installed with
// Module._load: an in-memory Electron (app, windows, dialogs, session, shell),
// a scripted child_process (Chromium check/install/verify and the local
// service), electron-updater and fetch. No GUI, browser or network is used.
// The scripts run as child processes against temporary folders.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { PassThrough } = require('node:stream');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const desktop = path.resolve(__dirname, '..');
const MAIN = path.join(desktop, 'src', 'main.cjs');
const PRELOAD = path.join(desktop, 'src', 'status-preload.cjs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'plainhand-desktop-main-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
const tempDir = name => fs.mkdtempSync(path.join(scratch, `${name}-${++counter}-`));
const until = async (condition, label, timeout = 3000) => {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

// ── Doubles ──────────────────────────────────────────────────────────────────

// The runtime's current state version, read from dependency-free state-defaults.mjs so
// it works in CI jobs that do not install root node_modules. Read in a child process so
// the desktop lane's coverage measures only desktop code.
const stateVersionRead = spawnSync(process.execPath, ['--input-type=module', '-e', 'console.log((await import(process.argv[1])).STATE_VERSION)', pathToFileURL(path.join(desktop, '..', 'plainhand', 'state-defaults.mjs')).href], { encoding: 'utf8', env: { ...process.env, NODE_V8_COVERAGE: '' } });
assert.equal(stateVersionRead.status, 0, stateVersionRead.stderr);
const STATE_VERSION = Number(stateVersionRead.stdout.trim());
assert.ok(Number.isInteger(STATE_VERSION) && STATE_VERSION >= 1, `Invalid STATE_VERSION: ${stateVersionRead.stdout}`);

let current = null; // the doubles for the scenario being loaded
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (current) {
    if (request === 'electron') return current.electron;
    if (request === 'electron-updater') return { autoUpdater: current.updater };
    if (request === 'node:child_process' && parent && /desktop[\\/]src[\\/](?:main|lifecycle)\.cjs$/.test(parent.filename)) return { spawn: current.spawn };
  }
  return originalLoad.call(this, request, parent, isMain);
};
test.after(() => { Module._load = originalLoad; });

class FakeContents extends EventEmitter {
  constructor(preferences) { super(); this.preferences = preferences; this.sent = []; this.isolated = true; }
  setWindowOpenHandler(handler) { this.openHandler = handler; }
  send(channel, text) { this.sent.push([channel, text]); }
  executeJavaScript() { return Promise.resolve(this.isolated); }
  getLastWebPreferences() { return this.preferences; }
}

function navigation(url) {
  return { url, prevented: false, preventDefault() { this.prevented = true; } };
}

function makeDoubles({ packaged = false, lock = true, plan = {}, dialogs = {}, stateVersion = STATE_VERSION, readyVersion = STATE_VERSION, isolated = true } = {}) {
  const record = { quits: 0, exits: [], external: [], messages: [], saveDialogs: 0, openDialogs: 0, menu: null, kills: [], taskkills: [], spawned: [], fetches: [] };
  const windows = [];
  const paths = { userData: tempDir('user-data') };
  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged: packaged,
    setPath(name, value) { paths[name] = value; },
    getPath(name) { return paths[name]; },
    requestSingleInstanceLock() { return lock; },
    whenReady() { return Promise.resolve(); },
    quit() {
      record.quits += 1;
      const event = { prevented: false, preventDefault() { this.prevented = true; } };
      app.emit('before-quit', event);
      if (!event.prevented) record.quitted = true;
    },
    exit(code) { record.exits.push(code); },
  });
  class BrowserWindow {
    constructor(options) {
      this.options = options;
      this.webContents = new FakeContents(options.webPreferences);
      this.webContents.isolated = isolated;
      this.destroyed = false; this.shown = 0; this.minimized = true; this.progress = []; this.reloads = 0;
      windows.push(this);
    }
    loadFile(file) { this.loaded = file; return Promise.resolve(); }
    loadURL(url) { this.loaded = url; return Promise.resolve(); }
    show() { this.shown += 1; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    isMinimized() { return this.minimized; }
    restore() { this.minimized = false; }
    focus() { this.focused = true; }
    setProgressBar(value) { this.progress.push(value); }
    reload() { this.reloads += 1; }
  }
  const queue = (name, fallback) => () => {
    const list = dialogs[name] || [];
    const next = list.length ? list.shift() : fallback;
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(typeof next === 'function' ? next() : next);
  };
  const messageBox = queue('showMessageBox', { response: 0 });
  const saveDialog = queue('showSaveDialog', { canceled: true });
  const openDialog = queue('showOpenDialog', { canceled: true });
  const defaultSession = new EventEmitter();
  Object.assign(defaultSession, {
    setPermissionRequestHandler(handler) { this.requestHandler = handler; },
    setPermissionCheckHandler(handler) { this.checkHandler = handler; },
  });
  const electron = {
    app,
    BrowserWindow,
    Menu: { buildFromTemplate: template => template, setApplicationMenu: menu => { record.menu = menu; } },
    dialog: {
      showMessageBox: (window, options) => { record.messages.push(options); return messageBox(); },
      showSaveDialog: () => { record.saveDialogs += 1; return saveDialog(); },
      showOpenDialog: () => { record.openDialogs += 1; return openDialog(); },
    },
    shell: { openExternal: url => { record.external.push(url); return Promise.resolve(); } },
    session: { defaultSession },
  };

  // Scripted processes: Chromium check / install / verify and the local service.
  const children = [];
  let pid = 4_100_000;
  const shift = (key, fallback) => (Array.isArray(plan[key]) ? (plan[key].length ? plan[key].shift() : fallback) : (plan[key] ?? fallback));
  function spawn(executable, args, options) {
    const child = new EventEmitter();
    Object.assign(child, { pid: ++pid, exitCode: null, signalCode: null, connected: true, stdout: new PassThrough(), stderr: new PassThrough(), args, options, sent: [] });
    const finish = (code, signal = null) => {
      if (child.exitCode !== null || child.signalCode) return;
      child.exitCode = code; child.signalCode = signal; child.connected = false;
      child.emit('exit', code, signal);
    };
    child.finish = finish;
    child.kill = signal => { record.kills.push([child.pid, signal || 'SIGTERM']); if (!child.stubborn) setImmediate(() => finish(null, signal || 'SIGTERM')); };
    child.send = message => { child.sent.push(message); if (message.type === 'stop') setImmediate(() => finish(0)); };
    children.push(child);
    record.spawned.push(args);
    const [entry, command] = args;
    if (executable === 'taskkill') {
      record.taskkills.push({ args, options });
      setImmediate(() => {
        if (plan.taskkill === 'error') return child.emit('error', new Error('taskkill ENOENT'));
        const installer = children.find(candidate => candidate.pid === Number(command));
        installer?.finish(null, 'SIGTERM');
        finish(0);
      });
      return child;
    }
    const isPlaywright = String(entry).includes('playwright');
    const install = isPlaywright ? shift('install', 0) : null;
    if (isPlaywright && install === 'hang') child.stubborn = Boolean(plan.stubborn);
    setImmediate(() => {
      if (command === 'chromium-check') { const code = shift('check', 0); return code === 'hold' ? undefined : finish(code); }
      if (command === 'chromium-verify') return finish(shift('verify', 0));
      if (isPlaywright) {
        if (install === 'hang') { child.stdout.write('Downloading Chromium 12%\n'); return; }
        child.stdout.write('Downloading Chromium 42% of 150 MiB\n');
        child.stderr.write('no percentage here\n');
        return setImmediate(() => finish(install));
      }
      const server = shift('server', 'ready');
      if (server === 'ready') child.emit('message', { type: 'ready', origin: 'http://127.0.0.1:43210', token: 'a'.repeat(64), ...(readyVersion === null ? {} : { stateVersion: readyVersion }) });
      else if (server === 'failure') child.emit('message', { type: 'failure' });
      else if (server === 'exit') finish(1);
    });
    return child;
  }

  const updater = new EventEmitter();
  updater.checks = 0;
  updater.checkForUpdates = () => { updater.checks += 1; return Promise.resolve(); };
  updater.downloadUpdate = () => Promise.resolve();
  updater.quitAndInstall = (...args) => { updater.installed = args; };

  const fetch = async (url, init = {}) => {
    const route = new URL(url).pathname.replace('/api/', '');
    record.fetches.push([route, init.headers?.['x-plainhand-token'], init.body ? JSON.parse(init.body) : undefined]);
    const answers = { export: { version: 1, jobs: [] }, 'import/preview': { jobs: 2, sources: 3 }, import: { backup: '/backups/import-1' }, state: { version: stateVersion } };
    return { ok: route in answers, json: async () => answers[route] || { error: 'no route' } };
  };
  return { electron, record, windows, children, spawn, updater, fetch, paths, app };
}

// Loads main.cjs once with fresh doubles. Restores process state afterwards.
async function loadMain(options = {}, { argv = [], env = {}, resourcesPath, platform } = {}) {
  const doubles = makeDoubles(options);
  current = doubles;
  const signals = { SIGINT: process.listeners('SIGINT'), SIGTERM: process.listeners('SIGTERM') };
  const previous = { argv: process.argv, fetch: globalThis.fetch, kill: process.kill, resourcesPath: process.resourcesPath, env: {} };
  for (const [key, value] of Object.entries({ PLAINHAND_DESKTOP_TEST_DATA: doubles.paths.userData, ...env })) {
    previous.env[key] = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  if (platform) Object.defineProperty(process, 'platform', { ...platformDescriptor, value: platform });
  process.argv = [...process.argv, ...argv];
  globalThis.fetch = doubles.fetch;
  // Signal process groups through the fake children, never the real system.
  process.kill = (target, signal) => {
    doubles.record.kills.push([target, signal]);
    const child = doubles.children.find(item => item.pid === Math.abs(target));
    // A stubborn child stands in for a process that is not a group leader.
    if (!child || (target < 0 && child.stubborn)) { const error = new Error('kill ESRCH'); error.code = 'ESRCH'; throw error; }
    if (!child.stubborn) setImmediate(() => child.finish(null, signal));
    return true;
  };
  if (resourcesPath) process.resourcesPath = resourcesPath;
  for (const file of [MAIN, path.join(desktop, 'src', 'lifecycle.cjs')]) delete require.cache[file];
  require(MAIN);
  doubles.restore = () => {
    process.argv = previous.argv;
    if (platform) Object.defineProperty(process, 'platform', platformDescriptor);
    globalThis.fetch = previous.fetch;
    process.kill = previous.kill;
    process.resourcesPath = previous.resourcesPath;
    for (const [key, value] of Object.entries(previous.env)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    for (const signal of Object.keys(signals)) for (const listener of process.listeners(signal)) if (!signals[signal].includes(listener)) process.removeListener(signal, listener);
    current = null;
  };
  return doubles;
}

function menuItem(menu, label) {
  for (const top of menu) for (const item of top.submenu || []) if (item.label === label) return item;
  throw new Error(`menu item not found: ${label}`);
}
const mainWindow = doubles => doubles.windows.find(win => win.options.width === 1280);
const statusWindow = doubles => doubles.windows.find(win => win.options.width === 760);
const statusTexts = doubles => doubles.windows.filter(win => win.options.width === 760).flatMap(win => win.webContents.sent.map(([, text]) => text));
async function started(doubles) {
  await until(() => mainWindow(doubles)?.shown, 'the main window');
  return mainWindow(doubles);
}

// ── main.cjs ────────────────────────────────────────────────────────────────

test('a second instance quits immediately and never starts a service', async () => {
  const doubles = await loadMain({ lock: false });
  try {
    assert.equal(doubles.record.quits, 1);
    assert.equal(doubles.record.quitted, true, 'the second instance quits without waiting for a shutdown');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(doubles.windows, []);
    assert.deepEqual(doubles.record.spawned, []);
  } finally { doubles.restore(); }
});

test('startup locks down the session, runs the Chromium checks and opens the sandboxed app window', async () => {
  const doubles = await loadMain();
  try {
    const win = await started(doubles);
    const { defaultSession } = doubles.electron.session;
    let granted = null;
    defaultSession.requestHandler({}, 'camera', value => { granted = value; });
    assert.equal(granted, false, 'every permission request is denied');
    assert.equal(defaultSession.checkHandler(), false);
    const item = { setSaveDialogOptions(options) { this.options = options; } };
    defaultSession.emit('will-download', {}, item);
    assert.deepEqual(item.options, { title: 'Save Plainhand file' });

    assert.ok(fs.existsSync(path.join(doubles.paths.userData, 'workspace')), 'the workspace folder is created under userData');
    assert.deepEqual(doubles.record.spawned.map(args => args[1] || 'server'), ['chromium-check', 'chromium-verify', 'server']);
    const serverSpawn = doubles.children.at(-1);
    assert.equal(serverSpawn.options.env.PLAINHAND_WORKSPACE, path.join(doubles.paths.userData, 'workspace'));
    assert.equal(serverSpawn.options.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(serverSpawn.options.env.PLAYWRIGHT_BROWSERS_PATH, path.join(doubles.paths.userData, 'browsers'));
    assert.deepEqual(serverSpawn.options.stdio, ['ignore', 'pipe', 'pipe', 'ipc']);
    assert.equal(path.basename(serverSpawn.args[0]), 'server-child.mjs');

    assert.deepEqual(win.options.webPreferences, { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false, allowRunningInsecureContent: false });
    assert.equal(win.loaded, 'http://127.0.0.1:43210');
    const status = statusWindow(doubles);
    assert.equal(status.options.webPreferences.preload, PRELOAD);
    assert.equal(status.options.webPreferences.sandbox, true);
    assert.equal(status.loaded, path.join(desktop, 'src', 'status.html'));
    assert.equal(status.destroyed, true, 'the status window closes once the app is up');
    assert.deepEqual(statusTexts(doubles), ['Starting your local workspace…', 'Checking Chromium and PDF support…']);
    assert.equal(doubles.updater.checks, 0, 'development builds never check for updates');
    assert.ok(doubles.record.menu.some(top => top.label === 'Workspace') && doubles.record.menu.some(top => top.role === 'editMenu'));
  } finally { doubles.restore(); }
});

test('the app window can only navigate within its local origin; everything else is denied or opened externally', async () => {
  const doubles = await loadMain();
  try {
    const win = await started(doubles);
    const contents = win.webContents;
    for (const [event, url, prevented] of [
      ['will-navigate', 'http://127.0.0.1:43210/#jobs', false],
      ['will-navigate', 'http://127.0.0.1:43211/', true],
      ['will-navigate', 'http://localhost:43210/', true],
      ['will-navigate', 'http://user:pw@127.0.0.1:43210/', true],
      ['will-navigate', 'https://github.com/akhan157/Plainhand/issues', true],
      ['will-navigate', 'file:///fixture/non-workspace.txt', true],
      ['will-redirect', 'http://127.0.0.1:43210/next', false],
      ['will-redirect', 'https://evil.test/', true],
      ['will-frame-navigate', 'http://127.0.0.1:43210/frame', false],
      ['will-frame-navigate', 'https://chatgpt.com/', true],
      ['will-attach-webview', 'http://127.0.0.1:43210/', true],
    ]) {
      const nav = navigation(url);
      contents.emit(event, nav);
      assert.equal(nav.prevented, prevented, `${event} ${url}`);
    }
    // Only allow-listed https destinations open in the system browser.
    await until(() => doubles.record.external.length === 1, 'the external link');
    assert.deepEqual(doubles.record.external, ['https://github.com/akhan157/Plainhand/issues']);

    assert.deepEqual(contents.openHandler({ url: 'https://auth.openai.com/oauth/authorize' }), { action: 'deny' });
    assert.deepEqual(contents.openHandler({ url: 'https://evil.test/' }), { action: 'deny' });
    assert.deepEqual(contents.openHandler({ url: 'javascript:alert(1)' }), { action: 'deny' });
    await until(() => doubles.record.external.length === 2, 'the popup link');
    assert.equal(doubles.record.external[1], 'https://auth.openai.com/oauth/authorize');

    // The status window has no origin at all: every navigation is blocked.
    const status = statusWindow(doubles).webContents;
    for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
      const nav = navigation('http://127.0.0.1:43210/');
      status.emit(event, nav);
      assert.equal(nav.prevented, true, `status ${event}`);
    }

    // The service may ask to open a sign-in page; only allow-listed ones open.
    const service = doubles.children.at(-1);
    service.emit('message', { type: 'open-signin', url: 'https://claude.ai/login' });
    service.emit('message', { type: 'open-signin', url: 'https://claude.ai.evil.test/login' });
    service.emit('message', { type: 'other' });
    await until(() => doubles.record.external.some(url => url === 'https://claude.ai/login'), 'the sign-in page');
    assert.ok(!doubles.record.external.some(url => url.includes('evil')));
  } finally { doubles.restore(); }
});

test('a second launch focuses the running window', async () => {
  const doubles = await loadMain();
  try {
    const win = await started(doubles);
    win.shown = 0;
    doubles.app.emit('second-instance');
    assert.equal(win.minimized, false, 'restored');
    assert.equal(win.focused, true);
    assert.equal(win.shown, 1);
  } finally { doubles.restore(); }
});

test('renderer crashes, failed loads and a stopped service show a recovery message', async () => {
  const doubles = await loadMain();
  try {
    const win = await started(doubles);
    win.webContents.emit('did-fail-load', {}, -3, 'aborted', 'http://127.0.0.1:43210/', true);
    win.webContents.emit('did-fail-load', {}, -105, 'name not resolved', 'http://127.0.0.1:43210/x', false);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(doubles.windows.length, 2, 'aborted and sub-frame failures are ignored');

    win.webContents.emit('did-fail-load', {}, -102, 'refused', 'http://127.0.0.1:43210/', true);
    await until(() => statusTexts(doubles).some(text => text.startsWith('The Plainhand window could not load.')), 'the load failure');
    assert.ok(win.progress.includes(-1), 'the taskbar progress is cleared');
    win.webContents.emit('render-process-gone');
    await until(() => statusTexts(doubles).some(text => text.startsWith('The Plainhand window stopped responding.')), 'the crash message');
    doubles.children.at(-1).finish(1);
    await until(() => statusTexts(doubles).some(text => text.startsWith('The local Plainhand service stopped.')), 'the service message');
    assert.match(statusTexts(doubles).at(-1), /Your workspace has been kept\.$/);
    // The second status message reuses the open status window.
    assert.equal(doubles.windows.filter(item => item.options.width === 760).length, 2);
  } finally { doubles.restore(); }
});

test('Workspace menu: export, import, online upload and help, with errors reported in a dialog', async () => {
  const exportPath = path.join(tempDir('export'), 'workspace.json');
  const importPath = path.join(tempDir('import'), 'workspace.json');
  fs.writeFileSync(importPath, JSON.stringify({ version: 1, jobs: [] }));
  const doubles = await loadMain({
    dialogs: {
      showSaveDialog: [{ canceled: false, filePath: exportPath }, { canceled: true }, new Error('disk is read-only'), { canceled: false, filePath: exportPath }],
      showOpenDialog: [{ canceled: false, filePaths: [importPath] }, { canceled: true }, { canceled: false, filePaths: [importPath] }],
      // export error, import-from-online intro, replace (accept), imported note,
      // replace (decline), not-configured note, upload (decline), upload (export)
      showMessageBox: [0, 0, 1, 0, 0, 0, 0, 1].map(response => ({ response })),
    },
  });
  try {
    const win = await started(doubles);
    const menu = doubles.record.menu;

    await menuItem(menu, 'Export workspace…').click();
    assert.deepEqual(JSON.parse(fs.readFileSync(exportPath, 'utf8')), { version: 1, jobs: [] });
    if (process.platform !== 'win32') assert.equal(fs.statSync(exportPath).mode & 0o777, 0o600, 'exports are private to the user');
    assert.deepEqual(doubles.record.fetches[0].slice(0, 2), ['export', 'a'.repeat(64)]);
    await menuItem(menu, 'Export workspace…').click(); // cancelled
    assert.equal(doubles.record.fetches.length, 1);
    await menuItem(menu, 'Export workspace…').click(); // the dialog throws
    assert.equal(doubles.record.messages.at(-1).message, 'Plainhand could not complete that action.');
    assert.equal(doubles.record.messages.at(-1).detail, 'disk is read-only');

    await menuItem(menu, 'Import from Plainhand online…').click();
    assert.match(doubles.record.messages.find(box => box.message === 'Download your online workspace export first.').detail, /No sign-in tokens are shared/);
    const confirm = doubles.record.messages.find(box => box.message === 'Replace this workspace with the selected export?');
    assert.match(confirm.detail, /^2 jobs and 3 sources\./);
    assert.deepEqual(confirm.buttons, ['Cancel', 'Import and replace']);
    assert.equal(win.reloads, 1, 'the window reloads after an import');
    assert.equal(doubles.record.messages.at(-1).detail, 'Backup: /backups/import-1');
    assert.deepEqual(doubles.record.fetches.slice(-2).map(([route, , body]) => [route, body?.confirm]), [['import/preview', undefined], ['import', true]]);

    await menuItem(menu, 'Import workspace…').click(); // file dialog cancelled
    await menuItem(menu, 'Import workspace…').click(); // replacement declined
    assert.equal(win.reloads, 1);
    assert.equal(doubles.record.fetches.at(-1)[0], 'import/preview', 'a declined import never replaces the workspace');

    await menuItem(menu, 'Open Plainhand online').click();
    assert.equal(doubles.record.messages.at(-1).message, 'Plainhand online is not configured in this build yet.');
    await menuItem(menu, 'Upload to Plainhand online…').click(); // declined at the first prompt
    await menuItem(menu, 'Upload to Plainhand online…').click(); // export, then the not-configured note
    assert.equal(doubles.record.messages.at(-1).message, 'Export saved. Plainhand online is not configured in this build yet.');

    await menuItem(menu, 'Get help').click();
    assert.equal(doubles.record.external.at(-1), 'https://github.com/akhan157/Plainhand/issues/new/choose');
    await menuItem(menu, 'Check for updates').click();
    assert.match(doubles.record.messages.at(-1).message, /Updates are available in installed Windows releases and Linux AppImages/);
  } finally { doubles.restore(); }
});

test('menu actions before the service is connected do nothing', async () => {
  const doubles = await loadMain({ plan: { check: ['hold'] } });
  try {
    await until(() => doubles.record.menu, 'the menu');
    await menuItem(doubles.record.menu, 'Export workspace…').click();
    await menuItem(doubles.record.menu, 'Import workspace…').click();
    assert.equal(doubles.record.saveDialogs + doubles.record.openDialogs, 0);
    // Quitting stops the still-running check, which also clears its timeout.
    doubles.app.quit();
    await until(() => doubles.record.quitted, 'the quit');
  } finally { doubles.restore(); }
});

test('first run installs Chromium with progress-only status text', async () => {
  const doubles = await loadMain({ plan: { check: [1, 0], install: 0 } });
  try {
    await started(doubles);
    assert.deepEqual(doubles.record.spawned.map(args => args[1] || 'server'), ['chromium-check', 'install', 'chromium-check', 'chromium-verify', 'server']);
    const texts = statusTexts(doubles);
    assert.ok(texts.includes('Setting up Chromium for PDFs and form assistance. This first download may take a few minutes…'));
    assert.ok(texts.some(text => text.startsWith('Setting up Chromium for PDFs and form assistance… 42% of this download.')));
    assert.ok(!texts.some(text => text.includes('MiB') || text.includes('no percentage')), 'raw installer output never reaches the window');
  } finally { doubles.restore(); }
});

test('a failed Chromium install or verification stops startup with a clear message', async () => {
  for (const [plan, message] of [
    [{ check: [1, 1], install: 0 }, 'Plainhand could not start. Chromium could not be installed.'],
    [{ check: [1], install: 7 }, 'Plainhand could not start. Chromium could not be installed.'],
    [{ verify: 1 }, 'Plainhand could not start. Chromium was downloaded but could not start or create a PDF.'],
    [{ server: 'failure' }, 'Plainhand could not start. The local service could not start.'],
  ]) {
    const doubles = await loadMain({ plan });
    try {
      await until(() => statusTexts(doubles).some(text => text.startsWith(message)), message);
      assert.equal(mainWindow(doubles), undefined, 'no app window without a working runtime');
    } finally { doubles.restore(); }
  }
});

test('quitting asks the service to stop, then quits for real', async () => {
  const doubles = await loadMain();
  try {
    await started(doubles);
    const service = doubles.children.at(-1);
    doubles.app.quit();
    assert.equal(doubles.record.quitted, undefined, 'the first quit is held for the shutdown');
    await until(() => doubles.record.quitted, 'the final quit');
    assert.deepEqual(service.sent, [{ type: 'stop' }]);
    assert.equal(service.exitCode, 0);
    // The service exiting during shutdown is not reported as a failure.
    assert.ok(!statusTexts(doubles).some(text => text.startsWith('The local Plainhand service stopped.')));
    doubles.app.emit('window-all-closed');
    assert.ok(doubles.record.quits >= 3);
  } finally { doubles.restore(); }
});

test('SIGINT and SIGTERM quit the app through the same shutdown', async () => {
  const doubles = await loadMain();
  try {
    await started(doubles);
    const before = doubles.record.quits;
    const listener = process.listeners('SIGTERM').at(-1);
    listener();
    assert.equal(doubles.record.quits, before + 1);
    await until(() => doubles.record.quitted, 'the quit');
  } finally { doubles.restore(); }
});

test('quitting during the initial Chromium check never starts another process', async () => {
  const doubles = await loadMain({ plan: { check: 'hold' } }, { platform: 'linux' });
  try {
    await until(() => doubles.children.length === 1, 'the Chromium check');
    const [check] = doubles.children;
    doubles.app.quit();
    await until(() => doubles.record.quitted, 'the quit');
    assert.deepEqual(doubles.record.kills, [[-check.pid, 'SIGTERM']]);
    assert.deepEqual(doubles.record.spawned.map(([, command]) => command), ['chromium-check']);
    assert.ok(!statusTexts(doubles).some(text => text.startsWith('Setting up Chromium')));
  } finally { doubles.restore(); }
});

test('quitting during the Chromium download stops the installer process group', async () => {
  const doubles = await loadMain({ plan: { check: [1], install: 'hang' } }, { platform: 'linux' });
  try {
    await until(() => doubles.children.some(child => String(child.args[0]).includes('playwright')), 'the installer');
    const installer = doubles.children.find(child => String(child.args[0]).includes('playwright'));
    doubles.app.quit();
    await until(() => doubles.record.quitted, 'the quit');
    assert.deepEqual(doubles.record.kills[0], [-installer.pid, 'SIGTERM'], 'the whole group gets SIGTERM');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(mainWindow(doubles), undefined, 'startup stops after a quit');
    assert.ok(!statusTexts(doubles).some(text => text.startsWith('Plainhand could not start')), 'no failure message while quitting');
  } finally { doubles.restore(); }
});

test('an installer that ignores SIGTERM is killed after the grace period', async () => {
  const doubles = await loadMain({ plan: { check: [1], install: 'hang', stubborn: true } }, { platform: 'linux' });
  try {
    await until(() => doubles.children.some(child => String(child.args[0]).includes('playwright')), 'the installer');
    const installer = doubles.children.find(child => String(child.args[0]).includes('playwright'));
    doubles.app.quit();
    await until(() => doubles.record.kills.some(([target, signal]) => target === installer.pid && signal === 'SIGKILL'), 'the SIGKILL', 5000);
    // The group signal fails (not a group leader), so the child itself is signalled.
    assert.deepEqual(doubles.record.kills.filter(([target]) => Math.abs(target) === installer.pid), [[-installer.pid, 'SIGTERM'], [installer.pid, 'SIGTERM'], [-installer.pid, 'SIGKILL'], [installer.pid, 'SIGKILL']]);
    installer.finish(null, 'SIGKILL');
    await until(() => doubles.record.quitted, 'the quit');
  } finally { doubles.restore(); }
});

test('Windows shutdown terminates Chromium with taskkill and bounds the wait if it cannot start', async () => {
  for (const taskkill of ['success', 'error']) {
    const doubles = await loadMain({ plan: { check: [1], install: 'hang', stubborn: taskkill === 'error', taskkill } }, { platform: 'win32' });
    try {
      const findInstaller = () => doubles.children.find(child => String(child.args[0]).includes('playwright'));
      await until(findInstaller, 'the installer');
      const installer = findInstaller();
      doubles.app.quit();
      await until(() => doubles.record.quitted, `shutdown after taskkill ${taskkill}`, 5500);
      const invocation = {
        args: ['/pid', String(installer.pid), '/t', '/f'],
        options: { windowsHide: true, stdio: 'ignore' },
      };
      if (taskkill === 'success') {
        assert.deepEqual(doubles.record.taskkills, [invocation]);
        assert.equal(installer.signalCode, 'SIGTERM');
        assert.deepEqual(doubles.record.kills, []);
      } else {
        assert.deepEqual(doubles.record.taskkills, [invocation, invocation]);
        assert.deepEqual(doubles.record.kills, [[installer.pid, 'SIGTERM'], [installer.pid, 'SIGKILL']]);
        assert.equal(installer.signalCode, null, 'an installer that never emits exit does not hold shutdown open');
      }
    } finally { doubles.restore(); }
  }
});

test('desktop smoke mode checks readiness and renderer isolation, then quits', async () => {
  const logs = [], errors = [];
  const original = { log: console.log, error: console.error };
  console.log = (...args) => logs.push(args.join(' '));
  console.error = (...args) => errors.push(args.join(' '));
  try {
    const ok = await loadMain({}, { argv: ['--desktop-smoke'] });
    try {
      await until(() => logs.includes('DESKTOP_SMOKE_READY'), 'the smoke marker');
      assert.equal(ok.updater.checks, 0, 'smoke runs never check for updates');
      await until(() => ok.record.quitted, 'the smoke quit', 2000);
    } finally { ok.restore(); }

    assert.equal(STATE_VERSION, 2, 'a fresh workspace is written at the current state version');
    const unready = [
      [{ stateVersion: STATE_VERSION + 1 }, 'Smoke readiness failed'],
      [{ stateVersion: 0 }, 'Smoke readiness failed'],
      [{ stateVersion: 1.5 }, 'Smoke readiness failed'],
      [{ stateVersion: '2' }, 'Smoke readiness failed'],
      [{ stateVersion: 1 }, 'Smoke readiness failed'],
      [{ readyVersion: null }, 'Smoke readiness failed'], // a service that does not report its version
      [{ readyVersion: 0, stateVersion: 0 }, 'Smoke readiness failed'],
      [{ readyVersion: 1.5, stateVersion: 1.5 }, 'Smoke readiness failed'],
    ];
    for (const [options, reason] of [...unready, [{ isolated: false }, 'Renderer isolation failed'], [{ plan: { verify: 1 } }, 'Chromium was downloaded but could not start']]) {
      const failing = await loadMain(options, { argv: ['--desktop-smoke'] });
      try {
        await until(() => failing.record.exits.length, `the smoke failure: ${reason}`);
        assert.deepEqual(failing.record.exits, [1]);
        assert.ok(errors.some(line => line.startsWith('DESKTOP_SMOKE_FAILED') && line.includes(reason)), reason);
      } finally { failing.restore(); }
    }
  } finally { Object.assign(console, original); }
});

test('installed Linux AppImages check for updates and restart only through a clean shutdown', async () => {
  const resources = tempDir('resources');
  const doubles = await loadMain({ packaged: true }, { env: { APPIMAGE: '/opt/Plainhand.AppImage', PLAINHAND_DESKTOP_TEST_DATA: '/should/not/be/used' }, resourcesPath: resources });
  try {
    await started(doubles);
    if (process.platform !== 'linux') return; // updates are configured for Linux AppImages and Windows only
    assert.notEqual(doubles.paths.userData, '/should/not/be/used', 'the test data override is ignored in packaged builds');
    assert.equal(doubles.children.at(-1).args[0], path.join(resources, 'runtime', 'desktop', 'server-child.mjs'), 'packaged builds run the staged runtime');
    assert.equal(doubles.updater.checks, 1, 'an update check runs at startup');
    assert.equal(doubles.updater.autoDownload, false);
    await menuItem(doubles.record.menu, 'Check for updates').click();
    assert.equal(doubles.updater.checks, 2);

    // Accept the downloaded update: the service stops before the installer runs.
    doubles.electron.dialog.showMessageBox = () => Promise.resolve({ response: 0 });
    doubles.updater.emit('update-downloaded');
    await until(() => doubles.updater.installed, 'the installer');
    assert.deepEqual(doubles.updater.installed, [false, true]);
    assert.deepEqual(doubles.children.at(-1).sent, [{ type: 'stop' }]);
  } finally { doubles.restore(); }
});

// ── status-preload.cjs ─────────────────────────────────────────────────────

test('the status preload only mirrors one-way status text into the page', () => {
  const accessed = new Set();
  const ipcRenderer = new EventEmitter();
  const electron = new Proxy({ ipcRenderer }, { get(target, key) { accessed.add(key); return target[key]; } });
  const element = { textContent: '' };
  const previousDocument = globalThis.document;
  globalThis.document = { getElementById: id => (id === 'status' ? element : null) };
  current = { electron };
  try {
    delete require.cache[PRELOAD];
    const exported = require(PRELOAD);
    assert.deepEqual(Object.keys(exported), [], 'nothing is exported to the page');
    assert.deepEqual([...accessed], ['ipcRenderer'], 'no contextBridge, shell or other Electron API is touched');
    assert.deepEqual(ipcRenderer.eventNames(), ['desktop-status']);
    ipcRenderer.emit('desktop-status', {}, 'Setting up Chromium… 42%');
    assert.equal(element.textContent, 'Setting up Chromium… 42%');
    ipcRenderer.emit('desktop-status', {}, { toString: () => '<b>not html</b>' });
    assert.equal(element.textContent, '<b>not html</b>', 'text is assigned as text, never as HTML');
  } finally {
    current = null;
    globalThis.document = previousDocument;
  }
});

// ── Release and staging scripts ─────────────────────────────────────────────

const runScript = (file, args = [], options = {}) => spawnSync(process.execPath, [path.join(desktop, 'scripts', file), ...args], { encoding: 'utf8', ...options, env: { ...process.env, ...options.env } });
const { version } = require('../package.json');

test('check-version requires a release tag that matches desktop/package.json exactly', () => {
  assert.equal(runScript('check-version.cjs', [], { env: { DESKTOP_RELEASE_TAG: `v${version}` } }).status, 0);
  for (const tag of ['', `${version}`, `v${version}-beta`, 'v0.0.1', `v${version} `, 'latest']) {
    const result = runScript('check-version.cjs', [], { env: { DESKTOP_RELEASE_TAG: tag } });
    assert.notEqual(result.status, 0, JSON.stringify(tag));
    assert.match(result.stderr, /Release tag must match desktop\/package\.json exactly/, JSON.stringify(tag));
  }
});

test('signed-metadata hashes the signed installer and writes latest.yml', () => {
  const folder = tempDir('signed');
  const installer = Buffer.from('MZ synthetic signed installer bytes');
  fs.writeFileSync(path.join(folder, `Plainhand-${version}-win-x64.exe`), installer);
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'ignored');
  const result = runScript('signed-metadata.cjs', [folder]);
  assert.equal(result.status, 0, result.stderr);
  const latest = JSON.parse(fs.readFileSync(path.join(folder, 'latest.yml'), 'utf8'));
  const sha512 = createHash('sha512').update(installer).digest('base64');
  assert.equal(latest.version, version);
  assert.deepEqual(latest.files, [{ url: `Plainhand-${version}-win-x64.exe`, sha512, size: installer.length }]);
  assert.equal(latest.path, `Plainhand-${version}-win-x64.exe`);
  assert.equal(latest.sha512, sha512);
  assert.ok(!Number.isNaN(Date.parse(latest.releaseDate)));

  fs.writeFileSync(path.join(folder, 'second.exe'), 'another');
  const two = runScript('signed-metadata.cjs', [folder]);
  assert.notEqual(two.status, 0);
  assert.match(two.stderr, /Expected exactly one signed Windows installer/);
  const none = runScript('signed-metadata.cjs', [tempDir('unsigned')]);
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /Expected exactly one signed Windows installer/);
});

function stagingSource() {
  const source = tempDir('stage-source');
  const files = {
    'plainhand/web/index.html': '<html></html>',
    'plainhand/store.mjs': 'export {};',
    'plainhand/.env.local': 'SECRET=1',
    'lib/tool.mjs': 'export {};',
    'lib/node_modules/vendored.js': 'tracked by mistake',
    'providers/p.mjs': 'export {};',
    'dashboard/node/server.mjs': 'export {};',
    'dashboard/main.go': 'package main',
    'dashboard-web/app.js': '',
    'templates/states.yml': 'states: []',
    'modes/oferta.md': '# mode',
    'modes/_profile.md': 'personal profile',
    'plainhand-server.mjs': 'export {};',
    'plainhand-mcp.mjs': 'export {};',
    'LICENSE': 'MIT', 'VERSION': '1.0.0',
    'cv.md': 'personal', 'data/applications.md': 'personal', 'config/profile.yml': 'personal', 'README.md': 'docs',
    'untracked-in-lib.mjs': '',
  };
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(source, name)), { recursive: true });
    fs.writeFileSync(path.join(source, name), content);
  }
  const git = args => spawnSync('git', ['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: source, encoding: 'utf8' });
  git(['init', '--quiet']);
  git(['add', '--force', ...Object.keys(files).filter(name => name !== 'untracked-in-lib.mjs')]);
  git(['commit', '--quiet', '-m', 'synthetic']);
  fs.writeFileSync(path.join(source, 'lib', 'untracked.mjs'), 'not tracked');
  return { source, git };
}

function fakeNpm(exitCode) {
  const bin = tempDir('npm-bin');
  const file = path.join(bin, process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const log = path.join(bin, 'args.txt');
  const script = process.platform === 'win32'
    ? `@echo off\r\n> "${log}" echo npm %*\r\n>> "${log}" cd\r\nexit /b ${exitCode}\r\n`
    : `#!/bin/sh\necho "npm $*" > "${path.join(bin, 'args.txt')}"\npwd >> "${path.join(bin, 'args.txt')}"\nexit ${exitCode}\n`;
  fs.writeFileSync(file, script);
  fs.chmodSync(file, 0o755);
  return { bin, PATH: `${bin}${path.delimiter}${process.env.PATH}`, args: () => fs.readFileSync(log, 'utf8').replaceAll('\r\n', '\n').replace(/ +\n/g, '\n') };
}

test('stage-runtime copies tracked system source only and installs production dependencies', () => {
  const { source } = stagingSource();
  const target = path.join(tempDir('stage-target'), 'runtime');
  fs.mkdirSync(target);
  const npm = fakeNpm(0);
  const stage = () => runScript('stage-runtime.mjs', ['--source', source, '--target', target], { env: { PATH: npm.PATH } });
  const first = stage();
  assert.equal(first.status, 0, first.stderr);
  fs.writeFileSync(path.join(target, 'stale.txt'), 'from an older stage');
  const result = stage();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Staged system runtime at /);
  for (const name of ['plainhand/web/index.html', 'plainhand/store.mjs', 'lib/tool.mjs', 'providers/p.mjs', 'dashboard/node/server.mjs', 'dashboard-web/app.js', 'templates/states.yml', 'modes/oferta.md', 'plainhand-server.mjs', 'plainhand-mcp.mjs', 'LICENSE', 'VERSION', 'package.json', 'package-lock.json', 'desktop/server-child.mjs']) {
    assert.ok(fs.existsSync(path.join(target, name)), name);
  }
  for (const name of ['stale.txt', 'plainhand/.env.local', 'lib/node_modules/vendored.js', 'modes/_profile.md', 'cv.md', 'data', 'config', 'README.md', 'dashboard/main.go', 'lib/untracked.mjs']) {
    assert.ok(!fs.existsSync(path.join(target, name)), name);
  }
  assert.equal(fs.readFileSync(path.join(target, 'package.json'), 'utf8'), fs.readFileSync(path.join(desktop, 'runtime', 'package.json'), 'utf8'));
  assert.match(npm.args(), /^npm ci --omit=dev --ignore-scripts --no-audit --no-fund\n/);
  const staging = npm.args().split('\n')[1].trim();
  assert.equal(path.basename(staging), 'output');
  assert.equal(fs.realpathSync.native(path.dirname(path.dirname(staging))), fs.realpathSync.native(path.dirname(target)));
  assert.ok(!fs.existsSync(staging), 'the working directory was swapped into place');
});

test('stage-runtime refuses unsafe targets and preserves a previous runtime on input or install failure', t => {
  const { source, git } = stagingSource();
  const failingNpm = fakeNpm(1);
  const target = path.join(tempDir('stage-target'), 'runtime');
  const passingNpm = fakeNpm(0);
  const stage = (destination = target, npm = passingNpm) =>
    runScript('stage-runtime.mjs', ['--source', source, '--target', destination], { env: { PATH: npm.PATH } });
  const ready = stage();
  assert.equal(ready.status, 0, ready.stderr);
  const runtimeServer = path.join(target, 'plainhand-server.mjs');
  fs.writeFileSync(runtimeServer, 'previous runtime');
  const failed = stage(target, failingNpm);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Runtime dependency installation failed/);
  assert.equal(fs.readFileSync(runtimeServer, 'utf8'), 'previous runtime');
  const userDir = tempDir('personal');
  fs.writeFileSync(path.join(userDir, 'plainhand-server.mjs'), 'personal');
  const unrelated = stage(userDir);
  assert.notEqual(unrelated.status, 0);
  assert.match(unrelated.stderr, /Refusing to replace a directory without generated output/);
  assert.equal(fs.readFileSync(path.join(userDir, 'plainhand-server.mjs'), 'utf8'), 'personal');

  for (const unsafe of [source, path.dirname(source), path.parse(source).root, path.join(source, 'data')]) {
    const refused = runScript('stage-runtime.mjs', ['--source', source, '--target', unsafe]);
    assert.notEqual(refused.status, 0, unsafe);
    assert.match(refused.stderr, /Refusing to stage into .*: it overlaps the source checkout/, unsafe);
  }
  assert.ok(fs.existsSync(path.join(source, 'plainhand', 'store.mjs')), 'the checkout survives a refused target');

  const link = (source, destination, type) => {
    try {
      fs.symlinkSync(source, destination, type);
      return true;
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
      t.diagnostic(`Could not create symlink ${path.basename(destination)} on Windows`);
      return false;
    }
  };
  const alias = path.join(tempDir('alias'), 'checkout');
  if (link(source, alias, 'junction')) {
    const refused = stage(path.join(alias, 'lib', 'new-target'));
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /it overlaps the source checkout/);
    assert.ok(!fs.existsSync(path.join(source, 'lib', 'new-target')));
  }
  const tool = path.join(source, 'lib', 'tool.mjs');
  if (link(tool, path.join(source, 'lib', 'link.mjs'), 'file')) {
    assert.equal(git(['add', 'lib/link.mjs']).status, 0);
    const symlinked = stage();
    assert.notEqual(symlinked.status, 0);
    assert.match(symlinked.stderr, /Refusing non-file runtime source: lib\/link\.mjs/);
    fs.unlinkSync(path.join(source, 'lib', 'link.mjs'));
    assert.equal(git(['reset', '--quiet', 'HEAD', '--', 'lib/link.mjs']).status, 0);
  }
  fs.unlinkSync(tool);
  const missing = stage();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /ENOENT/);
  assert.equal(fs.readFileSync(runtimeServer, 'utf8'), 'previous runtime');
});
