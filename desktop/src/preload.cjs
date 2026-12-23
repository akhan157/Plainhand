const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('plainhandDesktop', {
  isDesktop: true,
  openExternal: url => ipcRenderer.invoke('plainhand:open-external', url),
  exportWorkspace: () => ipcRenderer.invoke('plainhand:export-workspace'),
  importWorkspace: () => ipcRenderer.invoke('plainhand:import-workspace'),
  checkForUpdates: () => ipcRenderer.invoke('plainhand:check-updates'),
});
