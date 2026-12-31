// The bridge of the small voice panel: what to show, and what was pressed.

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('voicePanel', {
  state: () => ipcRenderer.invoke('sircode:voice-panel-state'),
  onState: (listener) => ipcRenderer.on('sircode:voice-panel', (_event, state) => listener(state)),
  do: (deed) => ipcRenderer.invoke('sircode:voice-panel-do', deed),
})
