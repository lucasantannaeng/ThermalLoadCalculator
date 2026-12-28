const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  saveCopyrightReport: (report) => ipcRenderer.invoke('save-copyright-report', report),
  onShowCopyrightReport: (callback) => {
    const handler = (...args) => callback(...args);
    ipcRenderer.on('show-copyright-report', handler);
    return () => {
      ipcRenderer.removeListener('show-copyright-report', handler);
    };
  },
  aiSecretsStatus: () => ipcRenderer.invoke('ai-secrets-status'),
  aiSecretsGet: (provider) => ipcRenderer.invoke('ai-secrets-get', provider),
  aiSecretsSet: (provider, apiKey) => ipcRenderer.invoke('ai-secrets-set', { provider, apiKey }),
  aiSecretsDelete: (provider) => ipcRenderer.invoke('ai-secrets-delete', provider)
});
