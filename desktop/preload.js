/** The only things the page can ask the desktop app to do. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wolfrasDesktop', {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  voiceModels: () => ipcRenderer.invoke('voice-models'),
  setVoiceModel: (name) => ipcRenderer.invoke('voice-model', name),
  confirm: (message) => ipcRenderer.sendSync('confirm', message),
  alert: (message) => ipcRenderer.sendSync('alert', message),
  keepAwake: (on) => ipcRenderer.invoke('keep-awake', on),
  openIn: (app, folder) => ipcRenderer.invoke('open-in', app, folder),
  terminal: {
    shells: () => ipcRenderer.invoke('term-shells'),
    open: (id, folder, cols, rows) => ipcRenderer.invoke('term-open', id, folder, cols, rows),
    write: (key, data) => ipcRenderer.send('term-write', key, data),
    resize: (key, cols, rows) => ipcRenderer.send('term-resize', key, cols, rows),
    kill: (key) => ipcRenderer.send('term-kill', key),
    onData: (listener) => ipcRenderer.on('term-data', (_event, key, data) => listener(key, data)),
    onExit: (listener) => ipcRenderer.on('term-exit', (_event, key, code) => listener(key, code)),
  },
});
