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
  compare: (repo, a, b) => ipcRenderer.invoke('repo:compare', repo, a, b),
  fetch: (repo) => ipcRenderer.invoke('repo:fetch', repo),
  onFocus: (cb) => ipcRenderer.on('window-focus', () => cb()),
  assistant: {
    prompt: (repo, text) => ipcRenderer.invoke('assistant:prompt', repo, text),
    respond: (repo, requestId, answer) => ipcRenderer.invoke('assistant:respond', repo, requestId, answer),
    stop: (repo) => ipcRenderer.invoke('assistant:stop', repo),
    reset: (repo) => ipcRenderer.invoke('assistant:reset', repo),
    setAutoApprove: (repo, on) => ipcRenderer.invoke('assistant:autoApprove', repo, on),
    authStatus: () => ipcRenderer.invoke('assistant:authStatus'),
    login: (mode) => ipcRenderer.invoke('assistant:login', mode),
    loginCode: (code) => ipcRenderer.invoke('assistant:loginCode', code),
    loginCancel: () => ipcRenderer.invoke('assistant:loginCancel'),
    logout: () => ipcRenderer.invoke('assistant:logout'),
    explain: (repo, tool, input) => ipcRenderer.invoke('assistant:explain', repo, tool, input),
    onEvent: (cb) => ipcRenderer.on('assistant:event', (_e, ev) => cb(ev)),
  },
});
