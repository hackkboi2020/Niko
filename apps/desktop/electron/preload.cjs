'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nikoDesktop', {
  isDesktop: true,
  minimize: () => ipcRenderer.send('win:minimize'),
  close: () => ipcRenderer.send('win:close'),
  setAlwaysOnTop: (value) => ipcRenderer.invoke('win:set-always-on-top', value),
  getPrefs: () => ipcRenderer.invoke('prefs:get'),
  setPrefs: (patch) => ipcRenderer.invoke('prefs:set', patch),
  discover: () => ipcRenderer.invoke('niko:discover'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  info: () => ipcRenderer.invoke('app:info'),
});
