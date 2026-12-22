'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function on(channel, cb) {
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('nikoServer', {
  getState: () => ipcRenderer.invoke('gui:get-state'),
  start: () => ipcRenderer.invoke('gui:start'),
  stop: () => ipcRenderer.invoke('gui:stop'),
  restart: () => ipcRenderer.invoke('gui:restart'),
  saveSettings: (patch) => ipcRenderer.invoke('gui:save-settings', patch),
  pickFolder: () => ipcRenderer.invoke('gui:pick-folder'),
  autoDir: () => ipcRenderer.invoke('gui:auto-dir'),
  openFolder: (which) => ipcRenderer.invoke('gui:open-folder', which),
  openExternal: (url) => ipcRenderer.invoke('gui:open-external', url),
  copy: (text) => ipcRenderer.invoke('gui:copy', text),
  clearLogs: () => ipcRenderer.invoke('gui:clear-logs'),
  pullModel: () => ipcRenderer.invoke('gui:pull-model'),
  setupVoice: () => ipcRenderer.invoke('gui:setup-voice'),
  testCloud: (payload) => ipcRenderer.invoke('gui:test-cloud', payload),
  onStatus: (cb) => on('status', cb),
  onLog: (cb) => on('log', cb),
  onLogsCleared: (cb) => on('logs-cleared', cb),
});
