"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
Object.defineProperty(exports, "__esModule", { value: true });
// The SmartFarm IIMS desktop apps (SRS 2.3, 2.4, 14.1-14.4): SmartFarm ERP, SmartFarm MES, SmartFarm CPS and SmartFarm
// Server, each with its own installer, built from this one source (appKind.ts). Electron 22 (the last release for
// Windows 7 / 8.1).
//
// Two installation types (chosen in each installer, see server/installer/smartfarm.nsi):
//   farm server + app   the SmartFarm server (bundled Node.js 12 + Python 3.7) runs on this computer while any of the
//                       SmartFarm apps is open: the first app to open starts it, the others attach to it, and it stops
//                       when the last one closes (serverProcess.ts); the database is the farm's own MySQL 5.6+ / MariaDB
//   app only            the app connects to the farm server on the LAN
// The window shows the app's part of the web application served by the SmartFarm server (/erp/, /mes/, /cps/, the
// server console at /). Nothing outside that server is loaded: the app works offline and blocks every other address
// (NFR-001, 14.3). The settings are shared by the four apps (settings.ts).
//
// Update safeguards (14.4): the first time a new program version starts, a database backup is taken before its server
// runs; the previous program version can be put back (Help > Roll back) because the installer keeps it, and starting an
// older version after a newer one offers the backup that was taken before the update.
const electron_1 = require("electron");
const child_process_1 = require("child_process");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const appKind_1 = require("./appKind");
const S = __importStar(require("./settings"));
const P = __importStar(require("./serverProcess"));
const APP = (0, appKind_1.appInfo)();
const PRODUCT = APP.name;
// each app has its own profile (single instance, window, browser data); the shared settings are in S.home()
electron_1.app.setName(APP.name);
electron_1.app.setPath('userData', process.env.SMARTFARM_HOME ? path.join(process.env.SMARTFARM_HOME, 'apps', APP.kind) : path.join(electron_1.app.getPath('appData'), APP.name));
const VERSION = electron_1.app.getVersion();
const ICON = fs.existsSync(path.join(S.paths.static, 'icons', APP.kind + '.png')) ? path.join(S.paths.static, 'icons', APP.kind + '.png') : path.join(S.paths.static, 'icon.png');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let win = null;
let allowedOrigin = null;
let quitting = false;
let showingApp = false;
let answer = null;
let retryTimer = null;
let logTimer = null;
let restarts = [];
let monitorTimer = null;
let status = { phase: 'starting', title: 'Starting', message: '', actions: [], log: [] };
// ------------------------------------------------------------------ status page
function setStatus(st) {
    status = { ...st, log: st.log || (settings().mode === 'server' ? P.logTail(60) : []) };
    showingApp = false;
    if (!win)
        return;
    const page = path.join(S.paths.static, 'status.html');
    if (!win.webContents.getURL().startsWith('file:') || !win.webContents.getURL().endsWith('status.html'))
        win.loadFile(page);
    else
        win.webContents.send('status:update', status);
    buildMenu();
}
function question(st) {
    return new Promise((resolve) => {
        answer = resolve;
        setStatus({ ...st, phase: 'question' });
    });
}
function watchLog(on) {
    if (logTimer) {
        clearInterval(logTimer);
        logTimer = null;
    }
    if (on)
        logTimer = setInterval(() => { if (win && !showingApp)
            win.webContents.send('status:update', { ...status, log: P.logTail(60) }); }, 1000);
}
function settings() { return S.load(); }
// ------------------------------------------------------------------ start
async function run() {
    if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
    }
    const s = settings();
    const type = S.installType();
    if (!s.mode || (s.mode === 'server' && type === 'client'))
        return showSetup();
    if (s.mode === 'client')
        return runClient(s);
    return runServer(s);
}
async function runClient(s) {
    const url = S.serverUrl(s);
    setStatus({ phase: 'starting', title: 'Connecting to the farm server', message: url, actions: ['settings', 'quit'] });
    const h = await P.health(url, 4000, S.pinnedFingerprint(s));
    if (h.reachable && h.ok)
        return openApp(url);
    const why = !h.reachable ? 'The farm server does not answer at ' + url + ' (' + (h.error || 'no answer') + '). Is the SmartFarm app open on the server computer, and is this computer on the farm network?'
        : h.error ? h.error : h.db !== 'ok' ? 'The farm server is running but cannot reach its database (' + (h.db_error || h.db) + ').'
            : 'The farm server reports a problem.';
    setStatus({ phase: 'offline', title: 'Farm server not available', message: why, detail: 'Trying again every 10 seconds.', actions: ['retry', 'settings', 'quit'] });
    retryTimer = setTimeout(() => { if (!showingApp && status.phase === 'offline')
        runClient(settings()); }, 10000);
}
function dbProblem(c, s) {
    const at = s.server.db.host + ':' + s.server.db.port;
    if (!c.ok) {
        if (c.code === 'ECONNREFUSED')
            return 'MySQL is not running at ' + at + '. Start the MySQL service (or XAMPP) and try again.';
        if (c.code === 'ER_ACCESS_DENIED_ERROR')
            return 'MySQL at ' + at + ' refused the user "' + s.server.db.user + '" or its password.';
        if (c.code === 'ENOTFOUND' || c.code === 'EAI_AGAIN')
            return 'The database computer "' + s.server.db.host + '" was not found.';
        if (c.code === 'ETIMEDOUT')
            return 'MySQL at ' + at + ' does not answer.';
        return 'The database cannot be used: ' + (c.message || c.code || 'unknown error');
    }
    if (!c.exists)
        return 'The database "' + s.server.db.database + '" does not exist on ' + at + '. Create it in the settings.';
    if (!c.smartfarm)
        return 'The database "' + s.server.db.database + '" on ' + at + ' is not a SmartFarm database.';
    return '';
}
// The farm server on this computer: attach to the one another SmartFarm app has started, or start it.
async function runServer(s) {
    P.takeLease(APP.kind);
    // a SmartFarm server already answers on the port (started by another app, or by hand)
    const h = await P.health(S.localUrl(s, s.server.port), 1500, S.pinnedFingerprint(s));
    if (h.reachable && !h.error && !(P.serverRecord() && P.serverRecord().stopping))
        return attach(s, s.server.port);
    for (;;) {
        const rec = P.serverRecord();
        if (rec && rec.stopping) {
            setStatus({ phase: 'starting', title: 'Waiting for the farm server', message: 'The farm server is stopping. It starts again when it has stopped.', actions: ['quit'] });
            await P.waitStopped();
            continue;
        }
        if (rec)
            return attach(s, rec.port);
        if (P.startLockHeld()) {
            setStatus({ phase: 'starting', title: 'Starting the farm server', message: 'Another SmartFarm app on this computer is starting it ...', actions: ['quit'] });
            watchLog(true);
            await delay(1000);
            continue;
        }
        if (P.takeStartLock())
            break;
    }
    try {
        await startServer(s);
    }
    finally {
        P.releaseStartLock();
    }
}
/** opens the server another SmartFarm app has started; a different program version is pointed out */
async function attach(s, port) {
    const url = S.localUrl(s, port);
    const pin = S.pinnedFingerprint(s);
    setStatus({ phase: 'starting', title: 'Connecting to the farm server', message: 'The farm server is already running on this computer (port ' + port + ').', actions: [] });
    let h = await P.health(url, 3000, pin);
    for (let i = 0; i < 60 && !h.reachable && P.running(); i++) {
        await delay(1000);
        h = await P.health(url, 3000, pin);
    }
    watchLog(false);
    if (!h.reachable || h.error) {
        return setStatus({ phase: 'error', title: 'The farm server does not answer', message: 'Port ' + port + ': ' + (h.error || 'no answer') + '.', actions: ['retry', 'settings', 'logs', 'quit'] });
    }
    if (h.db !== 'ok')
        return setStatus({ phase: 'error', title: 'Database not available', message: dbProblem({ ok: false, code: h.db_error }, s), actions: ['retry', 'settings', 'logs', 'quit'] });
    const rec = P.serverRecord();
    if (h.version && h.version !== VERSION && rec) {
        const a = await question({ title: 'Different versions', message: 'The farm server running on this computer is version ' + h.version + ' (started by another SmartFarm app); ' + PRODUCT + ' is version ' + VERSION + '.',
            detail: 'Restarting it with version ' + VERSION + ' disconnects the other SmartFarm apps and the farm network for a moment. Install the same version of every SmartFarm app to avoid this.',
            actions: ['restart-server', 'continue', 'quit'], labels: { 'restart-server': 'Restart it with version ' + VERSION, continue: 'Use version ' + h.version } });
        if (a === 'quit')
            return requestQuit();
        if (a === 'restart-server') {
            await P.stop(PRODUCT + ' ' + VERSION + ' restarts it with its own version');
            return run();
        }
    }
    openApp(url);
}
/** this app starts the farm server (it holds the start lock: the other apps wait) */
async function startServer(s) {
    const env = P.serverEnv(s);
    setStatus({ phase: 'starting', title: 'Starting the farm server', message: 'Checking the database ...', actions: [] });
    watchLog(true);
    const check = await P.runCli('db-setup.js', ['check'], env);
    const problem = dbProblem(check, s);
    if (problem) {
        P.log('database check: ' + problem);
        watchLog(false);
        return setStatus({ phase: 'error', title: 'Database not available', message: problem, actions: ['retry', 'settings', 'logs', 'quit'] });
    }
    // an older version than the one used last: the newer one may have changed the database
    if (s.lastRunVersion && S.compareVersions(VERSION, s.lastRunVersion) < 0) {
        const b = s.preUpdateBackup && s.preUpdateBackup.to === s.lastRunVersion ? s.preUpdateBackup : null;
        const a = await question({ title: 'Older version', message: 'This is version ' + VERSION + ', but version ' + s.lastRunVersion + ' was used last. ' +
                (b ? 'Version ' + s.lastRunVersion + ' may have changed the database. Backup ' + b.backup_no + ' was taken on ' + b.at.slice(0, 16).replace('T', ' ') +
                    ' just before that update. Restoring it brings the database back to that moment: anything entered since then is lost.'
                    : 'No backup from before that update is known. The database stays as it is.'),
            actions: b ? ['restore', 'continue', 'quit'] : ['continue', 'quit'],
            labels: { restore: 'Restore ' + (b ? b.backup_no : '') + ' and start', continue: 'Start with the database as it is' } });
        if (a === 'quit')
            return requestQuit();
        if (a === 'restore' && b) {
            if (!(await restoreBackup(s, b.backup_no)))
                return;
            s.preUpdateBackup = null;
        }
        s.lastRunVersion = VERSION;
        S.save(s);
    }
    // the first start of a newer program version (an update): back the database up first
    if (s.lastRunVersion && S.compareVersions(VERSION, s.lastRunVersion) > 0) {
        for (;;) {
            setStatus({ phase: 'backup', title: 'Backing up the database', message: 'Version ' + VERSION + ' starts for the first time (version ' + s.lastRunVersion +
                    ' was used last). A backup of the database is taken first, so it can be put back if anything goes wrong.', actions: [] });
            const r = await P.runCli('backup-cli.js', ['backup', 'database', 'pre_update', 'before the first start of version ' + VERSION], env);
            if (r.ok) {
                s.preUpdateBackup = { backup_no: r.backup_no, from: s.lastRunVersion, to: VERSION, at: new Date().toISOString() };
                S.save(s);
                P.log('backup before the update: ' + r.backup_no + ' in ' + r.folder);
                break;
            }
            P.log('backup before the update failed: ' + (r.message || r.error));
            const a = await question({ title: 'Backup failed', message: 'The database could not be backed up before the update: ' + (r.message || r.error || 'unknown error'),
                detail: 'Without a backup the update cannot be undone.', actions: ['retry', 'skip-backup', 'settings', 'quit'],
                labels: { 'skip-backup': 'Start without a backup' } });
            if (a === 'skip-backup')
                break;
            if (a === 'settings')
                return showSetup();
            if (a === 'quit')
                return requestQuit();
        }
    }
    if (s.server.https) {
        // HTTPS: the farm's certificate is made on first use (Windows makes it; see server/tools/make-cert.js)
        const certError = await P.makeCert();
        if (certError)
            return setStatus({ phase: 'error', title: 'No certificate for HTTPS', message: 'The certificate for HTTPS could not be made: ' + certError, detail: 'Turn HTTPS off in the settings, or make the certificate on a computer with Windows 10 or later and copy it to ' + S.certDir() + '.', actions: ['retry', 'settings', 'logs', 'quit'] });
    }
    setStatus({ phase: 'starting', title: 'Starting the farm server', message: 'Port ' + s.server.port + (s.server.lan ? ' · open to the farm network' : ' · this computer only') + (s.server.https ? ' · HTTPS' : ''), actions: [] });
    P.start(s);
    const h = await P.waitReady(S.localUrl(s, s.server.port), S.pinnedFingerprint(s));
    watchLog(false);
    if (!h.reachable) {
        const tail = P.logTail(30).join('\n');
        const msg = /already in use/.test(tail) ? 'Port ' + s.server.port + ' is used by another program. Choose another port in the settings or close that program.'
            : 'The server did not start (' + (h.error || 'no answer') + ').';
        await P.stop('it did not start', 5000);
        return setStatus({ phase: 'error', title: 'The farm server did not start', message: msg, actions: ['retry', 'settings', 'logs', 'quit'] });
    }
    if (h.db !== 'ok') {
        await P.stop('its database is not available', 5000);
        return setStatus({ phase: 'error', title: 'Database not available', message: dbProblem({ ok: false, code: h.db_error }, s), actions: ['retry', 'settings', 'logs', 'quit'] });
    }
    s.lastRunVersion = VERSION;
    S.save(s);
    openApp(S.localUrl(s, s.server.port));
}
async function restoreBackup(s, backupNo) {
    setStatus({ phase: 'restoring', title: 'Restoring the database', message: 'Restoring ' + backupNo + ' ... A safety backup of the current database is taken first.', actions: [] });
    watchLog(true);
    const r = await P.runCli('backup-cli.js', ['restore', backupNo, 'database', 'restored by the desktop app (update rollback)'], P.serverEnv(s));
    watchLog(false);
    P.log('restore of ' + backupNo + ': ' + (r.ok ? 'done' : 'FAILED ' + r.message));
    if (r.ok)
        return true;
    await question({ title: 'Restore failed', message: 'The database could not be restored: ' + (r.message || r.error || 'unknown error'), actions: ['quit'] });
    requestQuit();
    return false;
}
// the farm server went away while the app was shown (it ended, or another app restarted it): start or find it again
function monitor() {
    if (monitorTimer)
        clearInterval(monitorTimer);
    monitorTimer = setInterval(() => {
        if (quitting || !showingApp || settings().mode !== 'server' || P.running())
            return;
        const code = P.lastExitCode();
        onServerExit(code === undefined ? null : code);
    }, 2000);
}
function onServerExit(code) {
    if (quitting)
        return;
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < 10 * 60000);
    if (restarts.length < 3 && code !== 2) {
        restarts.push(now);
        P.log('the server stopped unexpectedly: restarting it');
        run();
        return;
    }
    setStatus({ phase: 'error', title: 'The farm server stopped', message: 'The server process ended (code ' + code + ')' + (restarts.length >= 3 ? ' three times in ten minutes' : '') + '.',
        actions: ['retry', 'logs', 'settings', 'quit'] });
}
// ------------------------------------------------------------------ window
function openApp(url) {
    allowedOrigin = new URL(url).origin;
    showingApp = true;
    if (!win)
        return;
    win.loadURL(allowedOrigin + APP.start);
    win.setTitle(PRODUCT);
    buildMenu();
}
function showSetup() {
    showingApp = false;
    if (win)
        win.loadFile(path.join(S.paths.static, 'setup.html'));
    buildMenu();
}
function sameOrigin(url) {
    if (!allowedOrigin)
        return false;
    try {
        const u = new URL(url);
        const a = new URL(allowedOrigin);
        return u.hostname === a.hostname && u.port === a.port && /^(https?|wss?):$/.test(u.protocol);
    }
    catch (e) {
        return false;
    }
}
/** the SHA-256 fingerprint ("AB:CD:...") of a certificate Electron hands over (PEM text) */
function certFingerprint(cert) {
    const b64 = String(cert.data || '').replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');
    return b64 ? S.fingerprintOf(Buffer.from(b64, 'base64')) : null;
}
// HTTPS with the farm's own (self-signed) certificate: accepted only on the farm server's address and only with the
// fingerprint of the settings; every other certificate error is refused as usual.
electron_1.app.on('certificate-error', (event, _wc, url, error, cert, callback) => {
    const pin = S.pinnedFingerprint(settings());
    const ok = !!pin && sameOrigin(url) && certFingerprint(cert) === pin;
    if (ok) {
        event.preventDefault();
        callback(true);
        return;
    }
    P.log('certificate refused for ' + url + ' (' + error + ')');
    callback(false);
});
function createWindow() {
    const w = S.windowState();
    win = new electron_1.BrowserWindow({
        width: w.width, height: w.height, x: w.x, y: w.y, minWidth: 1024, minHeight: 640, show: false,
        title: PRODUCT, backgroundColor: APP.color, icon: ICON,
        webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
    });
    if (w.maximized && process.env.SMARTFARM_HIDDEN !== '1')
        win.maximize();
    // SMARTFARM_HIDDEN=1: the window stays hidden (automated tests drive it through the remote debugging port)
    if (process.env.SMARTFARM_HIDDEN !== '1')
        win.once('ready-to-show', () => win && win.show());
    const wc = win.webContents;
    wc.on('page-title-updated', (e) => { e.preventDefault(); });
    wc.on('will-navigate', (e, url) => { if (!url.startsWith('file:') && !sameOrigin(url)) {
        e.preventDefault();
        P.log('blocked navigation to ' + url);
    } });
    wc.setWindowOpenHandler(({ url }) => (sameOrigin(url)
        ? { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: ICON,
                webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } } }
        : { action: 'deny' }));
    wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
        if (!isMain || code === -3 || !showingApp)
            return;
        P.log('page failed to load: ' + desc + ' ' + url);
        if (settings().mode === 'client')
            runClient(settings());
        else if (P.running())
            setTimeout(() => { if (win && allowedOrigin)
                win.loadURL(allowedOrigin + APP.start); }, 2000);
    });
    wc.on('render-process-gone', (_e, d) => {
        if (quitting)
            return;
        setStatus({ phase: 'error', title: 'The window stopped', message: 'The page process ended (' + d.reason + ').', actions: ['retry', 'quit'] });
    });
    wc.on('context-menu', (_e, p) => {
        const items = [];
        if (p.isEditable)
            items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' });
        else if (p.selectionText)
            items.push({ role: 'copy' });
        if (items.length && win)
            electron_1.Menu.buildFromTemplate(items).popup({ window: win });
    });
    const remember = () => {
        if (!win)
            return;
        let st = S.windowState();
        st.maximized = win.isMaximized();
        if (!win.isMaximized() && !win.isMinimized()) {
            const b = win.getBounds();
            st = { ...st, x: b.x, y: b.y, width: b.width, height: b.height };
        }
        S.saveWindowState(st);
    };
    win.on('resize', remember);
    win.on('move', remember);
    win.on('close', (e) => {
        if (quitting)
            return;
        e.preventDefault();
        requestQuit();
    });
    win.on('closed', () => { win = null; });
}
// ------------------------------------------------------------------ quitting
// The farm server keeps running while another SmartFarm app is open on this computer; closing the last one stops it.
async function requestQuit() {
    if (quitting)
        return;
    const s = settings();
    const last = s.mode === 'server' && P.running() && P.otherApps().length === 0;
    if (last && s.confirmClose && win && showingApp) {
        const r = await electron_1.dialog.showMessageBox(win, {
            type: 'warning', title: PRODUCT, buttons: ['Close ' + PRODUCT, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
            message: 'Close ' + PRODUCT + ' and stop the farm server?',
            detail: 'This computer is the farm server and no other SmartFarm app is open on it. When ' + PRODUCT + ' closes, the server stops: desktop apps on the farm network lose their connection, sensor monitoring and the automatic control system (ACS) stop, and no scheduled backup runs until a SmartFarm app is opened again.',
            checkboxLabel: 'Do not ask again', checkboxChecked: false
        });
        if (r.response !== 0)
            return;
        if (r.checkboxChecked) {
            s.confirmClose = false;
            S.save(s);
        }
    }
    quitting = true;
    if (retryTimer)
        clearTimeout(retryTimer);
    if (monitorTimer)
        clearInterval(monitorTimer);
    P.dropLease();
    if (last) {
        // the server stops by itself once no app holds a lease; wait for it (unless another app has opened meanwhile)
        status = { phase: 'stopping', title: 'Stopping the farm server', message: 'A running backup or restore is finished first.', actions: [], log: P.logTail(40) };
        if (win)
            win.loadFile(path.join(S.paths.static, 'status.html'));
        watchLog(true);
        const until = Date.now() + 15 * 60000;
        while (Date.now() < until && P.running() && P.otherApps().length === 0)
            await delay(300);
    }
    electron_1.app.quit();
}
// ------------------------------------------------------------------ rollback to the previous program version (kept by the installer)
function previousVersion() {
    if (!electron_1.app.isPackaged)
        return null;
    const prev = S.paths.installDir + '.previous';
    try {
        if (!fs.existsSync(path.join(S.paths.installDir, 'Uninstall.exe')))
            return null;
        return JSON.parse(fs.readFileSync(path.join(prev, 'resources', 'app', 'package.json'), 'utf8')).version || null;
    }
    catch (e) {
        return null;
    }
}
async function rollback() {
    const prev = previousVersion();
    if (!prev)
        return;
    if (win) {
        const r = await electron_1.dialog.showMessageBox(win, { type: 'question', title: PRODUCT, buttons: ['Roll back', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
            message: 'Put version ' + prev + ' back in place of version ' + VERSION + '?',
            detail: PRODUCT + ' closes, version ' + prev + ' is restored and opened again. When it starts it offers the database backup taken before the update. The other SmartFarm apps are not changed.' });
        if (r.response !== 0)
            return;
    }
    quitting = true;
    P.dropLease();
    // a farm server running from this installation is stopped (the other apps start it again from their own)
    const rec = P.serverRecord();
    if (rec && path.resolve(rec.root).toLowerCase() === path.resolve(S.paths.server).toLowerCase())
        await P.stop('the rollback of ' + PRODUCT + ' replaces its program files');
    (0, child_process_1.spawn)(path.join(S.paths.installDir, 'Uninstall.exe'), ['/ROLLBACK'], { detached: true, stdio: 'ignore' }).unref();
    electron_1.app.quit();
}
// ------------------------------------------------------------------ menu
function buildMenu() {
    const s = settings();
    const server = s.mode === 'server' && APP.kind === 'server';
    const prev = previousVersion();
    const tpl = [
        { label: '&File', submenu: [
                { label: 'Print ...', accelerator: 'CmdOrCtrl+P', enabled: showingApp, click: () => win && win.webContents.print({ printBackground: true }) },
                { label: 'Save page as PDF ...', accelerator: 'CmdOrCtrl+Shift+S', enabled: showingApp, click: savePdf },
                { type: 'separator' },
                { label: 'Connection settings ...', click: showSetup },
                { type: 'separator' },
                { label: 'Exit', accelerator: 'Alt+F4', click: () => { requestQuit(); } }
            ] },
        { label: '&View', submenu: [
                { label: 'Reload', accelerator: 'F5', click: () => { if (showingApp && win)
                        win.webContents.reload();
                    else
                        run(); } },
                { label: 'Back', accelerator: 'Alt+Left', enabled: showingApp, click: () => win && win.webContents.canGoBack() && win.webContents.goBack() },
                { label: 'Forward', accelerator: 'Alt+Right', enabled: showingApp, click: () => win && win.webContents.canGoForward() && win.webContents.goForward() },
                { type: 'separator' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { type: 'separator' }, { role: 'togglefullscreen' }
            ] }
    ];
    if (server) {
        tpl.push({ label: '&Server', submenu: [
                { label: 'Server log', click: () => { setStatus({ phase: P.running() ? 'starting' : 'error', title: 'Farm server log', message: P.running() ? 'The server is running.' : 'The server is not running.', actions: ['retry', 'logs'], labels: { retry: P.running() ? 'Back to SmartFarm' : 'Start' } }); watchLog(true); } },
                { label: 'Restart the server', click: async () => { setStatus({ phase: 'stopping', title: 'Restarting the farm server', message: 'The other SmartFarm apps reconnect when it is back.', actions: [] }); watchLog(true); await P.stop('restart requested in ' + PRODUCT); run(); } },
                { type: 'separator' },
                { label: 'Open the backup folder', click: () => { fs.mkdirSync(s.server.backupDir, { recursive: true }); electron_1.shell.openPath(s.server.backupDir); } },
                { label: 'Open the log folder', click: () => electron_1.shell.openPath(S.logDir()) }
            ] });
    }
    tpl.push({ label: '&Help', submenu: [
            { label: 'About ' + PRODUCT, click: about },
            { label: prev ? 'Roll back to version ' + prev + ' ...' : 'Roll back to the previous version', enabled: !!prev, click: rollback },
            { type: 'separator' },
            { label: 'Developer tools', accelerator: 'CmdOrCtrl+Shift+I', click: () => win && win.webContents.toggleDevTools() }
        ] });
    electron_1.Menu.setApplicationMenu(electron_1.Menu.buildFromTemplate(tpl));
}
async function savePdf() {
    if (!win)
        return;
    const title = (win.webContents.getTitle() || 'SmartFarm').replace(/[\\/:*?"<>|]+/g, ' ').trim();
    const r = await electron_1.dialog.showSaveDialog(win, { title: 'Save as PDF', defaultPath: path.join(electron_1.app.getPath('documents'), title + ' ' + new Date().toISOString().slice(0, 10) + '.pdf'),
        filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath)
        return;
    const pdf = await win.webContents.printToPDF({ landscape: true, printBackground: true, pageSize: 'A4' });
    fs.writeFileSync(r.filePath, pdf);
    electron_1.shell.showItemInFolder(r.filePath);
}
function about() {
    const s = settings();
    const type = S.installType();
    const others = s.mode === 'server' ? P.otherApps() : [];
    const rec = P.serverRecord();
    const opts = { type: 'info', title: 'About ' + PRODUCT, message: PRODUCT + ' ' + VERSION, noLink: true,
        detail: [
            APP.about,
            'Part of SmartFarm IIMS, seed farm integrated information management (ERP + MES + CPS), offline.',
            '',
            'Installation: ' + (type === 'server' ? 'farm server + desktop app' : type === 'client' ? 'desktop app only' : 'development'),
            'Mode: ' + (s.mode === 'server' ? 'farm server on this computer, port ' + s.server.port + (s.server.lan ? ' (farm LAN: ' + S.lanAddresses().join(', ') + ')' : ' (this computer only)')
                : s.mode === 'client' ? 'connected to ' + s.client.url : 'not set up'),
            s.mode === 'server' ? 'Farm server: ' + (rec ? 'version ' + rec.version + ', running since ' + rec.started_at.slice(0, 16).replace('T', ' ') + ' UTC' : P.running() ? 'running' : 'not running') +
                '; other SmartFarm apps open here: ' + (others.length ? others.map((k) => k.toUpperCase()).join(', ') : 'none') : '',
            'Electron ' + process.versions.electron + ' · Chromium ' + process.versions.chrome + (s.mode === 'server' ? ' · server on Node.js 12 (bundled)' : ''),
            'Settings and logs: ' + S.home(),
            s.mode === 'server' ? 'Backups: ' + s.server.backupDir : ''
        ].join('\n') };
    if (win)
        electron_1.dialog.showMessageBox(win, opts);
    else
        electron_1.dialog.showMessageBox(opts);
}
// ------------------------------------------------------------------ IPC of the setup and status pages
function handle(channel, fn) {
    electron_1.ipcMain.handle(channel, (e, ...args) => {
        if (!e.senderFrame || !e.senderFrame.url.startsWith('file:'))
            throw new Error('not allowed');
        return fn(...args);
    });
}
function envFor(db) {
    const s = settings();
    return P.serverEnv({ ...s, server: { ...s.server, db: { host: db.host, port: db.port, user: db.user, database: db.database } } }, db.password);
}
function cleanDb(db) {
    return { host: String(db.host || '').trim(), port: Number(db.port) || 3306, user: String(db.user || '').trim(), password: String(db.password || ''),
        database: /^[A-Za-z0-9_]{1,64}$/.test(db.database) ? db.database : 'smartfarm' };
}
/** the fingerprint of this computer's farm certificate, once it is made */
function ownFingerprint() {
    try {
        return S.fingerprintOf(fs.readFileSync(S.certFiles().cer));
    }
    catch (e) {
        return null;
    }
}
function registerIpc() {
    handle('setup:info', () => {
        const s = settings();
        const pw = S.getPassword(s);
        return { app: PRODUCT, kind: APP.kind, version: VERSION, installType: S.installType(), mode: s.mode, firstRun: !s.mode,
            server: { port: s.server.port, lan: s.server.lan, backupDir: s.server.backupDir, db: { ...S.dbSettings(s), password: '' }, hasPassword: pw !== '',
                https: !!s.server.https, fingerprint: ownFingerprint() },
            client: { url: s.client.url, fingerprint: s.client.fingerprint || '' }, lanAddresses: S.lanAddresses(), packaged: electron_1.app.isPackaged };
    });
    // an empty password field keeps the stored password
    const withPw = (db) => { const d = cleanDb(db); if (!d.password)
        d.password = S.getPassword(settings()); return d; };
    handle('setup:test-db', (db) => P.runCli('db-setup.js', ['check'], envFor(withPw(db))));
    handle('setup:import-db', async (db, backupFirst) => {
        const d = withPw(db);
        let backupNo = null;
        if (backupFirst) {
            const b = await P.runCli('backup-cli.js', ['backup', 'database', 'manual', 'before the database was replaced in the desktop setup'], envFor(d));
            if (!b.ok)
                return { ok: false, step: 'backup', message: 'The existing database could not be backed up: ' + (b.message || b.error) };
            backupNo = b.backup_no;
        }
        const r = await P.runCli('db-setup.js', ['import'], envFor(d), (o) => { if (o.progress && win)
            win.webContents.send('setup:import-progress', o.progress, o.total); });
        P.log('database import: ' + (r.ok ? r.statements + ' statements in ' + r.seconds + ' s' : 'FAILED ' + r.message));
        return { ...r, backup_no: backupNo };
    });
    handle('setup:test-server', async (input, fingerprint) => {
        const url = S.normaliseUrl(input);
        if (!url)
            return { ok: false, reachable: false, error: 'Enter the address of the server computer, e.g. 192.168.1.10 or 192.168.1.10:4000', url: '' };
        return { ...(await P.health(url, 5000, S.normaliseFingerprint(fingerprint))), url };
    });
    handle('setup:save-server', async (v) => {
        const port = Number(v.port);
        if (!(port >= 1024 && port <= 65535))
            return { ok: false, error: 'Port: 1024 .. 65535' };
        if (!path.isAbsolute(String(v.backupDir || '')))
            return { ok: false, error: 'Backup folder: a full path, e.g. D:\\SmartFarm Backups' };
        try {
            fs.mkdirSync(v.backupDir, { recursive: true });
        }
        catch (e) {
            return { ok: false, error: 'The backup folder cannot be created: ' + e.message };
        }
        const d = withPw(v.db);
        const c = await P.runCli('db-setup.js', ['check'], envFor(d));
        const s = settings();
        const problem = dbProblem(c, { ...s, server: { ...s.server, db: d } });
        if (problem)
            return { ok: false, error: problem };
        // HTTPS: the certificate is made now, so the fingerprint can be shown and given to the LAN computers
        if (v.https) {
            const certError = await P.makeCert();
            if (certError)
                return { ok: false, error: 'The certificate for HTTPS could not be made: ' + certError };
        }
        if (P.running())
            await P.stop('the farm server settings were changed in ' + PRODUCT);
        s.mode = 'server';
        s.server = { ...s.server, port, lan: !!v.lan, backupDir: v.backupDir, db: { host: d.host, port: d.port, user: d.user, database: d.database }, https: !!v.https };
        S.setPassword(s, d.password);
        S.save(s);
        setImmediate(run);
        return { ok: true, fingerprint: v.https ? ownFingerprint() : null };
    });
    handle('setup:save-client', async (input, fingerprint) => {
        const url = S.normaliseUrl(input);
        if (!url)
            return { ok: false, error: 'Enter the address of the server computer' };
        const fp = S.normaliseFingerprint(fingerprint);
        if (/^https:/.test(url) && !fp)
            return { ok: false, error: 'For an https:// address enter the fingerprint of the certificate of the farm server (64 hexadecimal digits; it is shown in the settings of the SmartFarm app on the server computer)' };
        const h = await P.health(url, 5000, fp);
        if (!h.reachable)
            return { ok: false, error: 'No SmartFarm server answers at ' + url + ' (' + (h.error || 'no answer') + ')' };
        if (h.error)
            return { ok: false, error: h.error };
        if (P.running())
            await P.stop(PRODUCT + ' was set to connect to another farm server');
        P.dropLease();
        const s = settings();
        s.mode = 'client';
        s.client.url = url;
        s.client.fingerprint = /^https:/.test(url) && fp ? fp : undefined;
        S.save(s);
        setImmediate(run);
        return { ok: true };
    });
    handle('setup:choose-folder', async (current) => {
        const r = await electron_1.dialog.showOpenDialog(win, { title: 'Backup folder', defaultPath: current, properties: ['openDirectory', 'createDirectory'] });
        return r.canceled ? null : r.filePaths[0];
    });
    handle('setup:cancel', () => { if (settings().mode)
        run();
    else
        requestQuit(); });
    handle('status:get', () => ({ ...status, log: settings().mode === 'server' ? P.logTail(60) : status.log }));
    handle('status:action', (a) => {
        if (answer) {
            const f = answer;
            answer = null;
            f(a);
            return;
        }
        if (a === 'retry') {
            if (status.title === 'Farm server log' && P.running() && allowedOrigin)
                return openApp(allowedOrigin);
            return run();
        }
        if (a === 'settings')
            return showSetup();
        if (a === 'logs') {
            electron_1.shell.openPath(S.logDir());
            return;
        }
        if (a === 'rollback')
            return rollback();
        if (a === 'quit')
            return requestQuit();
    });
}
// ------------------------------------------------------------------ app
if (!electron_1.app.requestSingleInstanceLock()) {
    electron_1.app.quit();
}
else {
    electron_1.app.on('second-instance', () => { if (win) {
        if (win.isMinimized())
            win.restore();
        win.focus();
    } });
    electron_1.app.whenReady().then(() => {
        // offline: the window may only reach the SmartFarm server (and the app's own pages)
        electron_1.session.defaultSession.webRequest.onBeforeRequest((d, cb) => {
            const ok = /^(file|devtools|data|blob|chrome-extension|chrome):/.test(d.url) || sameOrigin(d.url);
            if (!ok)
                P.log('blocked request to ' + d.url.slice(0, 120));
            cb({ cancel: !ok });
        });
        electron_1.session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'clipboard-sanitized-write' || perm === 'fullscreen'));
        registerIpc();
        createWindow();
        buildMenu();
        monitor();
        run();
    });
    // every way out (window closed by the page, Alt+F4, Windows shutting down) goes through requestQuit: the last app
    // open waits for the farm server to stop gracefully
    electron_1.app.on('window-all-closed', () => { if (quitting)
        electron_1.app.quit();
    else
        requestQuit(); });
    electron_1.app.on('before-quit', (e) => { if (!quitting && P.running()) {
        e.preventDefault();
        requestQuit();
    } });
    electron_1.app.on('will-quit', () => P.dropLease());
}
