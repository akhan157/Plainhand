const { app, BrowserWindow, Menu, dialog, safeStorage, session, shell } = require('electron');
const path = require('node:path');
const { HELP, externalAllowed, postingAllowed, localAllowed, runtimePath, nodeEnvironment } = require('./policy.cjs');
const { startServer } = require('./lifecycle.cjs');
const { createPrinter } = require('./print.cjs');
const { createKeychain } = require('./keychain.cjs');
const { configureUpdates } = require('./updates.cjs');

if (process.env.PLAINHAND_DESKTOP_TEST_DATA && !app.isPackaged) app.setPath('userData', path.resolve(process.env.PLAINHAND_DESKTOP_TEST_DATA));
const smoke = process.argv.includes('--desktop-smoke');
// Version 2 keeps its own folder. A version 1 workspace beside it is never opened or changed.
const WORKSPACE = 'workspace-v2';
const runtime = runtimePath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, projectRoot: path.resolve(__dirname, '../..') });
const childEntry = app.isPackaged ? path.join(runtime, 'desktop/server-child.mjs') : path.join(__dirname, 'server-child.mjs');
const preferences = { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false, allowRunningInsecureContent: false };
const printer = createPrinter({ BrowserWindow, session }), keychain = createKeychain({ safeStorage });
let main, status, service, connection, checkUpdates, shutdownPromise, allowQuit = false, quitting = false;

async function external(url) { if (externalAllowed(url)) await shell.openExternal(url); }
function restrict(win, origin) {
  const contents = win.webContents, local = url => Boolean(origin) && localAllowed(url, origin);
  contents.setWindowOpenHandler(({ url }) => { external(url).catch(() => {}); return { action: 'deny' }; });
  contents.on('will-navigate', event => { if (!local(event.url)) { event.preventDefault(); external(event.url).catch(() => {}); } });
  contents.on('will-redirect', event => { if (!local(event.url)) event.preventDefault(); });
  contents.on('will-frame-navigate', event => { if (!local(event.url) && event.url !== 'about:srcdoc') event.preventDefault(); });
  contents.on('will-attach-webview', event => event.preventDefault());
}
async function showStatus(text) {
  if (quitting) return;
  if (!status || status.isDestroyed()) {
    status = new BrowserWindow({ width: 560, height: 340, title: 'Plainhand', show: false, backgroundColor: '#f6f7f3', webPreferences: { ...preferences, preload: path.join(__dirname, 'status-preload.cjs') } });
    restrict(status);
    await status.loadFile(path.join(__dirname, 'status.html'));
  }
  if (quitting) return;
  status.webContents.send('desktop-status', text);
  if (!smoke) status.show();
}
async function failure(message) {
  if (quitting) return;
  main?.setProgressBar(-1);
  await showStatus(`${message}\n\nClose and reopen Plainhand to try again. Your workspace has been kept.`);
}
const menuAction = fn => () => Promise.resolve().then(fn).catch(error => dialog.showMessageBox(main || status, { type: 'error', message: 'Plainhand could not do that.', detail: error.message, buttons: ['OK'] }));
const go = hash => menuAction(() => connection && main?.loadURL(`${connection.origin}/#/${hash}`));
function setMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Plainhand', submenu: [
      { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: go('settings') },
      { label: 'Export or import a workspace', click: go('settings/data') },
      { type: 'separator' }, { role: 'quit' },
    ] },
    { role: 'editMenu' },
    { role: 'viewMenu', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
    { label: 'Help', submenu: [
      { label: 'Get help', click: menuAction(() => external(HELP)) },
      { label: 'Check for updates', click: menuAction(async () => {
        if (checkUpdates) await checkUpdates({ manual: true });
        else await dialog.showMessageBox(main || status, { message: 'Updates are available in installed Windows and Mac releases and Linux AppImages.', detail: 'Development and unpacked builds do not check for updates.' });
      }) },
    ] },
  ]));
}
function shutdown() {
  return shutdownPromise ||= (async () => { quitting = true; await service?.stop(); connection = null; printer.close(); })();
}
app.on('before-quit', event => {
  if (allowQuit) return;
  event.preventDefault();
  shutdown().finally(() => { allowQuit = true; app.quit(); });
});
app.on('window-all-closed', () => app.quit());
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.quit());

function attention() {
  if (!main || main.isDestroyed() || smoke) return;
  if (main.isMinimized()) main.restore();
  main.show(); main.focus();
}
async function start() {
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write');
  session.defaultSession.on('will-download', (_event, item) => item.setSaveDialogOptions({ title: 'Save file' }));
  setMenu();
  await showStatus('Opening your workspace');
  service = startServer({
    executable: process.execPath, entry: childEntry, cwd: runtime,
    env: { ...nodeEnvironment(process.env), PLAINHAND_RUNTIME: runtime, PLAINHAND_WORKSPACE: path.join(app.getPath('userData'), WORKSPACE), PLAINHAND_VERSION: app.getVersion(), ...(smoke ? { PLAINHAND_PORT: '0' } : {}) },
    handlers: {
      'pdf.render': async ({ html }) => (await printer.render(html)).toString('base64'),
      'secret.available': () => keychain.available(),
      'secret.encrypt': ({ text }) => keychain.encrypt(text),
      'secret.decrypt': ({ sealed }) => keychain.decrypt(sealed),
    },
    onMessage: message => {
      if (message?.type === 'open' && (externalAllowed(message.url) || postingAllowed(message.url))) shell.openExternal(message.url).catch(() => {});
      if (message?.type === 'open-extension-folder') {
        const folder = path.join(runtime, 'extension');
        if (require('node:fs').existsSync(path.join(folder, 'manifest.json'))) shell.openPath(folder).catch(() => {});
      }
      if (message?.type === 'attention') attention();
    },
    onExit: () => { connection = null; failure('Plainhand’s local service stopped.').catch(() => {}); },
  });
  connection = await service.ready;
  if (quitting) return;
  main = new BrowserWindow({ width: 1360, height: 900, minWidth: 900, minHeight: 620, title: 'Plainhand', show: false, backgroundColor: '#f6f7f3', webPreferences: preferences });
  restrict(main, connection.origin);
  // The session token is added here, for this window's own requests only. The page never
  // sees it, and no other program or website can ask the service for anything.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${connection.origin}/*`] }, (details, callback) => {
    const headers = { ...details.requestHeaders };
    if (main && !main.isDestroyed() && details.webContentsId === main.webContents.id) headers['X-Plainhand-Session'] = connection?.token || '';
    callback({ requestHeaders: headers });
  });
  main.webContents.on('render-process-gone', () => failure('The Plainhand window stopped responding.').catch(() => {}));
  main.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => { if (isMainFrame && code !== -3) failure('The Plainhand window could not load.').catch(() => {}); });
  await main.loadURL(connection.origin);
  if (quitting) return;
  // The smoke check runs on a headless display, where a shown window appears nowhere.
  if (smoke) main.showInactive(); else main.show();
  status?.destroy(); status = null;
  if (smoke) return runSmoke();
  const { autoUpdater } = require('electron-updater');
  checkUpdates = configureUpdates({ app, updater: autoUpdater, dialog, window: () => main, restart: async install => { await shutdown(); allowQuit = true; install(); } });
  checkUpdates?.();
}
async function runSmoke() {
  const run = code => main.webContents.executeJavaScript(code);
  if (!await run("typeof require === 'undefined' && typeof process === 'undefined'") || !main.webContents.getLastWebPreferences().sandbox) throw new Error('The window is not isolated.');
  const home = await run("fetch('/api/do',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'home'})}).then(r=>r.json())");
  if (!Array.isArray(home.result?.jobs) || home.result.jobs.length) throw new Error('A new workspace did not open empty.');
  const outside = await fetch(`${connection.origin}/api/do`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"home"}' });
  if (outside.status !== 403) throw new Error('The service answered a request from outside the window.');
  const pdf = await printer.render('<!doctype html><style>@page{size:8.5in 11in;margin:0.5in}</style><p>Plainhand PDF check</p>');
  if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('The PDF engine did not answer.');
  if (process.env.PLAINHAND_SMOKE_SCRIPT && !app.isPackaged) await require(path.resolve(process.env.PLAINHAND_SMOKE_SCRIPT))({ main, connection, log: text => console.log(text) });
  console.log('DESKTOP_SMOKE_READY');
  setTimeout(() => app.quit(), 200);
}

if (!app.requestSingleInstanceLock()) { allowQuit = true; app.quit(); }
else {
  app.on('second-instance', () => { const win = main && !main.isDestroyed() ? main : status; if (win?.isMinimized()) win.restore(); win?.show(); win?.focus(); });
  app.whenReady().then(() => quitting || start()).catch(error => {
    if (quitting) return;
    if (smoke) { console.error('DESKTOP_SMOKE_FAILED', error.stack || error.message); app.exit(1); }
    else failure(error.message).catch(() => app.quit());
  });
}
