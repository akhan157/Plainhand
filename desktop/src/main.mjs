import { app, dialog } from 'electron'
import { join } from 'node:path'
import { launch } from './app.mjs'
app.setName('Plainhand')
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('window-all-closed', () => app.quit())
  app
    .whenReady()
    .then(async () => {
      const { win, port } = await launch(join(app.getPath('userData'), 'v2'))
      console.info('Plainhand extension listener on 127.0.0.1:' + port)
      app.on('second-instance', () => {
        if (win.isMinimized()) win.restore()
        win.show()
      })
    })
    .catch((error) => {
      dialog.showErrorBox('Plainhand could not open', error.message)
      app.quit()
    })
}
