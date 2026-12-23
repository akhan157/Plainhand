import { app, BrowserWindow, ipcMain, shell, dialog, safeStorage, clipboard } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { store } from './core/store.mjs'
import { printPages } from './core/page.mjs'
import { service } from './core/service.mjs'
import { extensionAPI, listen } from './core/extension.mjs'
import { connections, vault } from './ai/connections.mjs'
import { configureCLI, connectCLI } from './ai/managed.mjs'
const here = import.meta.dirname
const preferences = { sandbox: true, contextIsolation: true, nodeIntegration: false }
export async function print(html) {
  const win = new BrowserWindow({ show: false, webPreferences: preferences })
  try {
    return await printPages(win.webContents, html)
  } finally {
    win.destroy()
  }
}
export async function launch(dir, { show = true, port = 3210 } = {}) {
  const db = store(dir),
    secrets = vault(dir, safeStorage),
    ai = connections(secrets)
  configureCLI(dir)
  const win = new BrowserWindow({
    width: 1460,
    height: 960,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    backgroundColor: '#f7f8f5',
    autoHideMenuBar: true,
    webPreferences: { ...preferences, preload: join(here, 'preload.cjs') },
  })
  const ui = pathToFileURL(join(here, 'ui', 'index.html')).href
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
  const api = extensionAPI({
    db,
    ask: async (origin, code) => {
      win.show()
      const r = await dialog.showMessageBox(win, {
        title: 'Pair browser',
        message: 'Does the popup show ' + code + '?',
        detail:
          origin +
          ' will be able to capture questions and request approved applications. Only allow a browser you just connected.',
        buttons: ['Cancel', 'Pair browser'],
        cancelId: 0,
        defaultId: 0,
      })
      return r.response === 1
    },
    notify: () => {
      if (!win.isDestroyed()) win.webContents.send('changed')
    },
  })
  let server
  try {
    server = await listen(api, port)
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e
    server = await listen(api, 0)
  }
  const host = {
    port: server.address().port,
    connectCLI,
    copy: (text) => clipboard.writeText(text),
    open: (url) => {
      if (new URL(url).protocol !== 'https:') throw Error('HTTPS only.')
      return shell.openExternal(url)
    },
    extension: () =>
      shell.openPath(
        app.isPackaged ? join(process.resourcesPath, 'extension') : join(here, '../../extension'),
      ),
    choose: async () =>
      (await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0],
    download: (dest, files, j) => {
      const folder = mkdtempSync(join(dest, 'Plainhand-'))
      const write = (name, bytes) => writeFileSync(join(folder, name), bytes, { flag: 'wx', mode: 0o600 })
      write('Resume.pdf', files.resume)
      write('Cover letter.pdf', files.cover)
      write(
        'Answers.txt',
        j.packet.answers
          .filter((a) => a.reviewed && a.text)
          .map((a) => a.label + '\n' + a.text)
          .join('\n\n'),
      )
      shell.showItemInFolder(join(folder, 'Resume.pdf'))
      return true
    },
    async update() {
      if (!app.isPackaged) return 'Updates are available in installed builds.'
      const { autoUpdater } = (await import('electron-updater')).default
      autoUpdater.autoDownload = false
      const result = await autoUpdater.checkForUpdates()
      if (!result?.isUpdateAvailable) return 'Up to date.'
      if (
        (
          await dialog.showMessageBox(win, {
            message: 'Download ' + result.updateInfo.version + ' for installation on exit?',
            buttons: ['Later', 'Download'],
          })
        ).response === 1
      ) {
        await autoUpdater.downloadUpdate()
        return 'The update will install on exit.'
      }
    },
  }
  const invoke = service({ db, print, ai, secrets, host })
  ipcMain.handle('plainhand', (event, name, data) => {
    if (
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== ui
    )
      throw Error('Untrusted window.')
    return invoke(name, data)
  })
  win.on('closed', () => {
    server.close()
    server.closeAllConnections()
    ai.chat.close()
    ipcMain.removeHandler('plainhand')
  })
  await win.loadURL(ui)
  if (show) win.show()
  return { win, db, invoke, port: host.port }
}
