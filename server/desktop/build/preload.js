"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Preload of the main window. Only the desktop app's own pages (file://: setup and status) get the `smartfarm`
// bridge; pages of the SmartFarm server (http://) get nothing and run like in a browser (context isolation, sandbox).
const electron_1 = require("electron");
if (location.protocol === 'file:') {
    const bridge = {
        setupInfo: () => electron_1.ipcRenderer.invoke('setup:info'),
        testDatabase: (db) => electron_1.ipcRenderer.invoke('setup:test-db', db),
        importDatabase: (db, backupFirst) => electron_1.ipcRenderer.invoke('setup:import-db', db, backupFirst),
        onImportProgress: (cb) => { electron_1.ipcRenderer.on('setup:import-progress', (_e, done, total) => cb(done, total)); },
        testServer: (url, fingerprint) => electron_1.ipcRenderer.invoke('setup:test-server', url, fingerprint),
        saveServer: (s) => electron_1.ipcRenderer.invoke('setup:save-server', s),
        saveClient: (url, fingerprint) => electron_1.ipcRenderer.invoke('setup:save-client', url, fingerprint),
        chooseFolder: (current) => electron_1.ipcRenderer.invoke('setup:choose-folder', current),
        cancelSetup: () => electron_1.ipcRenderer.invoke('setup:cancel'),
        status: () => electron_1.ipcRenderer.invoke('status:get'),
        onStatus: (cb) => { electron_1.ipcRenderer.on('status:update', (_e, s) => cb(s)); },
        action: (a) => electron_1.ipcRenderer.invoke('status:action', a)
    };
    electron_1.contextBridge.exposeInMainWorld('smartfarm', bridge);
}
