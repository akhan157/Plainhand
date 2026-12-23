const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('plainhand', {
  run: (name, data) => ipcRenderer.invoke('plainhand', name, data),
  onChange: (callback) => ipcRenderer.on('changed', () => callback()),
})
