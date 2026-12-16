// Preload of the main window. Only the desktop app's own pages (file://: setup and status) get the `smartfarm`
// bridge; pages of the SmartFarm server (http://) get nothing and run like in a browser (context isolation, sandbox).
import { contextBridge, ipcRenderer } from 'electron';

if (location.protocol === 'file:') {
  const bridge: SmartfarmBridge = {
    setupInfo: () => ipcRenderer.invoke('setup:info'),
    testDatabase: (db) => ipcRenderer.invoke('setup:test-db', db),
    importDatabase: (db, backupFirst) => ipcRenderer.invoke('setup:import-db', db, backupFirst),
    onImportProgress: (cb) => { ipcRenderer.on('setup:import-progress', (_e, done: number, total: number) => cb(done, total)); },
    testServer: (url, fingerprint) => ipcRenderer.invoke('setup:test-server', url, fingerprint),
    saveServer: (s) => ipcRenderer.invoke('setup:save-server', s),
    saveClient: (url, fingerprint) => ipcRenderer.invoke('setup:save-client', url, fingerprint),
    chooseFolder: (current) => ipcRenderer.invoke('setup:choose-folder', current),
    cancelSetup: () => ipcRenderer.invoke('setup:cancel'),
    status: () => ipcRenderer.invoke('status:get'),
    onStatus: (cb) => { ipcRenderer.on('status:update', (_e, s: AppStatus) => cb(s)); },
    action: (a) => ipcRenderer.invoke('status:action', a)
  };
  contextBridge.exposeInMainWorld('smartfarm', bridge);
}
