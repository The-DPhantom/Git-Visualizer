'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setLastRepo: (repo) => ipcRenderer.invoke('settings:setLastRepo', repo),
  addRepo: () => ipcRenderer.invoke('repos:add'),
  scanRepos: () => ipcRenderer.invoke('repos:scan'),
  removeRepo: (repo) => ipcRenderer.invoke('repos:remove', repo),
  openFolder: (repo) => ipcRenderer.invoke('repo:open-folder', repo),
  graph: (repo, opts) => ipcRenderer.invoke('repo:graph', repo, opts),
  commit: (repo, hash) => ipcRenderer.invoke('repo:commit', repo, hash),
  fetch: (repo) => ipcRenderer.invoke('repo:fetch', repo),
  onFocus: (cb) => ipcRenderer.on('window-focus', () => cb()),
});
