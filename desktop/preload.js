/** The only things the page can ask the desktop app to do. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wolfrasDesktop', {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  confirm: (message) => ipcRenderer.sendSync('confirm', message),
  alert: (message) => ipcRenderer.sendSync('alert', message),
  openIn: (app, folder) => ipcRenderer.invoke('open-in', app, folder),
});
