const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { printHtmlToPdf } = require('./pdf-renderer.cjs');
const { createKeychainBridge } = require('./keychain.cjs');
const { configureUpdates } = require('./updates.cjs');

let mainWindow = null;
let localServer = null;
let serverInfo = null;
let checkUpdates = null;

function isAllowedExternal(rawUrl) {
  try {
    const u = new URL(String(rawUrl));
    return u.protocol === 'https:';
  } catch { return false; }
}

function runtimeRoot() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'runtime')
    : path.resolve(__dirname, '../..');
}

async function startLocalStudio() {
  const root = runtimeRoot();
  const serverMod = await import(pathToFileURL(path.join(root, 'src/server.mjs')).href);
  const secretsMod = await import(pathToFileURL(path.join(root, 'src/core/secrets.mjs')).href);
  const dataDir = process.env.PLAINHAND_DATA_DIR || path.join(app.getPath('userData'), 'workspace');
  const keychain = createKeychainBridge();
  const secrets = new secretsMod.SecretStore({
    dataDir,
    encrypt: keychain?.encrypt || null,
    decrypt: keychain?.decrypt || null,
  });
  localServer = serverMod.createPlainhandServer({
    dataDir,
    secrets,
    printHtmlToPdf,
  });
  // Bind 3210 when free so the Chrome/Edge extension finds Plainhand on its default port, else ephemeral
  try {
    serverInfo = await localServer.listen(3210);
  } catch {
    serverInfo = await localServer.listen(0);
  }
  return serverInfo;
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'Plainhand',
      submenu: [
        { label: 'Export Workspace…', click: () => exportWorkspace() },
        { label: 'Import Workspace…', click: () => importWorkspace() },
        { type: 'separator' },
        { label: 'Check for Updates…', click: () => checkUpdates?.({ manual: true }) },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
  ]));
}

async function exportWorkspace() {
  if (!localServer || !mainWindow) return;
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Plainhand Workspace',
    defaultPath: 'plainhand-v2-workspace.json',
    filters: [{ name: 'Plainhand Workspace', extensions: ['json'] }],
  });
  if (res.canceled || !res.filePath) return;
  const bundle = await localServer.workspace.exportBundle();
  await fs.writeFile(res.filePath, JSON.stringify(bundle, null, 2) + '\n', 'utf8');
}

async function importWorkspace() {
  if (!localServer || !mainWindow) return;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Plainhand Workspace',
    properties: ['openFile'],
    filters: [{ name: 'Plainhand Workspace', extensions: ['json'] }],
  });
  if (res.canceled || !res.filePaths?.[0]) return;
  const raw = await fs.readFile(res.filePaths[0], 'utf8');
  await localServer.workspace.importBundle(JSON.parse(raw));
  mainWindow.reload();
}

async function createWindow() {
  const info = await startLocalStudio();
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 980,
    minHeight: 640,
    title: 'Plainhand Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternal(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(info.url)) {
      event.preventDefault();
      if (isAllowedExternal(url)) shell.openExternal(url).catch(() => {});
    }
  });

  await mainWindow.loadURL(info.url);
  buildMenu();
  if (app.isPackaged) {
    const { autoUpdater } = require('electron-updater');
    checkUpdates = configureUpdates({
      app,
      updater: autoUpdater,
      dialog,
      window: () => mainWindow,
      restart: async fn => {
        await localServer?.close().catch(() => {});
        fn();
      },
    });
  }
}

ipcMain.handle('plainhand:open-external', (_e, url) => (isAllowedExternal(url) ? shell.openExternal(url) : false));
ipcMain.handle('plainhand:export-workspace', () => exportWorkspace());
ipcMain.handle('plainhand:import-workspace', () => importWorkspace());
ipcMain.handle('plainhand:check-updates', () => checkUpdates?.({ manual: true }) || null);

app.whenReady().then(createWindow).catch(err => {
  dialog.showErrorBox('Plainhand could not start', err?.message || String(err));
  app.quit();
});

app.on('window-all-closed', async () => {
  await localServer?.close().catch(() => {});
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', async () => {
  await localServer?.close().catch(() => {});
});
