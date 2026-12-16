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
exports.compareVersions = exports.lanAddresses = exports.normaliseUrl = exports.pinnedFingerprint = exports.fingerprintOf = exports.normaliseFingerprint = exports.certFiles = exports.certDir = exports.localUrl = exports.serverUrl = exports.dbSettings = exports.passwordUnreadable = exports.getPassword = exports.setPassword = exports.saveWindowState = exports.windowState = exports.save = exports.load = exports.defaults = exports.installType = exports.runDir = exports.logDir = exports.appHome = exports.home = exports.paths = exports.ROOT = void 0;
// Settings and paths of the desktop apps.
// The four apps (SmartFarm ERP, MES, CPS, Server) share one settings file, %APPDATA%\SmartFarm IIMS\smartfarm.json, so the
// farm server and the database are set up once per computer (SMARTFARM_HOME overrides the folder, for tests). Each app
// keeps its own window position and browser data in its own folder (%APPDATA%\SmartFarm ERP, ...).
// The MySQL password is encrypted with the Windows user's key (DPAPI, CurrentUser) so that all four apps can read it.
const electron_1 = require("electron");
const child_process_1 = require("child_process");
const crypto = __importStar(require("crypto"));
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
exports.ROOT = electron_1.app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..', '..'); // server/desktop/build -> project folder
/** the server and its runtimes: inside the installation, or the repository when run with `npm run desktop` */
exports.paths = {
    server: electron_1.app.isPackaged ? path.join(process.resourcesPath, 'server') : exports.ROOT,
    node: electron_1.app.isPackaged ? path.join(process.resourcesPath, 'runtime', 'node.exe') : (process.env.SMARTFARM_NODE || 'node'),
    python: electron_1.app.isPackaged ? path.join(process.resourcesPath, 'python', 'python.exe') : (process.env.PYTHON || 'python'),
    static: path.join(__dirname, '..', 'static'),
    installFile: path.join(electron_1.app.isPackaged ? process.resourcesPath : exports.ROOT, 'install.json'),
    installDir: path.dirname(process.execPath)
};
/** the folder shared by the four apps: settings, logs, the farm server's leases */
function home() { return process.env.SMARTFARM_HOME || path.join(electron_1.app.getPath('appData'), 'SmartFarm IIMS'); }
exports.home = home;
/** this app's own folder (window, browser data) */
function appHome() { return electron_1.app.getPath('userData'); }
exports.appHome = appHome;
function logDir() { return path.join(home(), 'logs'); }
exports.logDir = logDir;
/** leases of the open apps and the record of the running farm server (backend/core/leases.js) */
function runDir() { return path.join(home(), 'run'); }
exports.runDir = runDir;
const file = () => path.join(home(), 'smartfarm.json');
/** what the installer put on this computer: 'server' (farm server + app), 'client' (app only) or 'any' (not installed) */
function installType() {
    const hasServer = fs.existsSync(path.join(exports.paths.server, 'server', 'backend', 'index.js'));
    try {
        const t = JSON.parse(fs.readFileSync(exports.paths.installFile, 'utf8')).type;
        if (t === 'client')
            return 'client';
        if (t === 'server' && hasServer)
            return 'server';
    }
    catch (e) { /* not installed by the installer (development) */ }
    return hasServer ? 'any' : 'client';
}
exports.installType = installType;
function defaults() {
    return {
        format: 1,
        mode: null,
        server: { port: 4000, lan: true, backupDir: path.join(electron_1.app.getPath('documents'), 'SmartFarm Backups'),
            db: { host: '127.0.0.1', port: 3306, user: 'root', database: 'smartfarm' }, tokenSecret: crypto.randomBytes(32).toString('hex') },
        client: { url: '' },
        lastRunVersion: null,
        preUpdateBackup: null,
        confirmClose: true
    };
}
exports.defaults = defaults;
// the file is read again when another app has changed it (the four apps share it)
let cache = null;
let cacheMtime = 0;
function mtime() { try {
    return fs.statSync(file()).mtimeMs;
}
catch (e) {
    return 0;
} }
function load() {
    const m = mtime();
    if (cache && m === cacheMtime)
        return cache;
    const d = defaults();
    try {
        const s = JSON.parse(fs.readFileSync(file(), 'utf8'));
        delete s.window; // kept per app since the four apps (windowState)
        cache = { ...d, ...s, server: { ...d.server, ...(s.server || {}), db: { ...d.server.db, ...((s.server && s.server.db) || {}) } },
            client: { ...d.client, ...(s.client || {}) } };
        if (!cache.server.tokenSecret)
            cache.server.tokenSecret = d.server.tokenSecret;
    }
    catch (e) {
        cache = d;
    }
    cacheMtime = m;
    return cache;
}
exports.load = load;
function save(s) {
    cache = s;
    fs.mkdirSync(home(), { recursive: true });
    const tmp = file() + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
    fs.renameSync(tmp, file());
    cacheMtime = mtime();
}
exports.save = save;
// ------------------------------------------------------------------ this app's window
const windowFile = () => path.join(appHome(), 'window.json');
function windowState() {
    const d = { width: 1440, height: 900, maximized: true };
    try {
        return { ...d, ...JSON.parse(fs.readFileSync(windowFile(), 'utf8')) };
    }
    catch (e) {
        return d;
    }
}
exports.windowState = windowState;
function saveWindowState(w) {
    try {
        fs.mkdirSync(appHome(), { recursive: true });
        fs.writeFileSync(windowFile(), JSON.stringify(w));
    }
    catch (e) { /* not important */ }
}
exports.saveWindowState = saveWindowState;
// ------------------------------------------------------------------ the database password (DPAPI, the Windows user's key)
// Electron's safeStorage keys belong to one app's profile, so a password saved by SmartFarm ERP could not be read by
// SmartFarm MES. DPAPI CurrentUser (through Windows PowerShell, present from Windows 7 on) can be read by all four.
function dpapi(op, base64) {
    if (process.platform !== 'win32')
        return null;
    const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
        '$b=[Security.Cryptography.ProtectedData]::' + op + "([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()),$null,'CurrentUser'); " +
        '[Console]::Out.Write([Convert]::ToBase64String($b))';
    const r = (0, child_process_1.spawnSync)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { input: base64, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const out = String(r.stdout || '').trim();
    return r.status === 0 && /^[A-Za-z0-9+/=]+$/.test(out) ? out : null;
}
const plain = new Map();
function setPassword(s, password) {
    delete s.server.db.passwordEnc;
    delete s.server.db.password;
    delete s.server.db.passwordDpapi;
    if (!password)
        return;
    const enc = dpapi('Protect', Buffer.from(password, 'utf8').toString('base64'));
    if (enc) {
        s.server.db.passwordDpapi = enc;
        plain.set(enc, password);
    }
    else
        s.server.db.password = password;
}
exports.setPassword = setPassword;
function getPassword(s) {
    const db = s.server.db;
    if (db.passwordDpapi) {
        const known = plain.get(db.passwordDpapi);
        if (known !== undefined)
            return known;
        const b = dpapi('Unprotect', db.passwordDpapi);
        const p = b === null ? '' : Buffer.from(b, 'base64').toString('utf8');
        if (b !== null)
            plain.set(db.passwordDpapi, p);
        return p;
    }
    // saved by the single SmartFarm IIMS app before the four apps: readable only by the app whose profile holds the key
    if (db.passwordEnc) {
        try {
            return electron_1.safeStorage.decryptString(Buffer.from(db.passwordEnc, 'base64'));
        }
        catch (e) {
            return '';
        }
    }
    return db.password || '';
}
exports.getPassword = getPassword;
/** a stored password exists but cannot be read here (the setup asks for it again) */
function passwordUnreadable(s) {
    const db = s.server.db;
    return !!(db.passwordDpapi || db.passwordEnc) && getPassword(s) === '';
}
exports.passwordUnreadable = passwordUnreadable;
function dbSettings(s, password) {
    return { host: s.server.db.host, port: s.server.db.port, user: s.server.db.user, database: s.server.db.database,
        password: password === undefined ? getPassword(s) : password };
}
exports.dbSettings = dbSettings;
function serverUrl(s) {
    return s.mode === 'client' ? s.client.url.replace(/\/+$/, '') : localUrl(s, s.server.port);
}
exports.serverUrl = serverUrl;
/** the farm server on this computer */
function localUrl(s, port) {
    return (s.server.https ? 'https' : 'http') + '://127.0.0.1:' + port;
}
exports.localUrl = localUrl;
// ------------------------------------------------------------------ HTTPS: the farm's certificate and its fingerprint
/** the certificate of the farm server on this computer (shared by the four apps): server.pfx with server.pfx.pass, server.cer */
function certDir() { return path.join(home(), 'certs'); }
exports.certDir = certDir;
function certFiles() { return { pfx: path.join(certDir(), 'server.pfx'), cer: path.join(certDir(), 'server.cer') }; }
exports.certFiles = certFiles;
/** "AB:CD:..." (upper case, colons) from a fingerprint written with or without colons or spaces, or null */
function normaliseFingerprint(input) {
    const hex = String(input || '').replace(/^sha256\//i, '').replace(/[^0-9a-f]/gi, '').toUpperCase();
    return hex.length === 64 ? hex.match(/.{2}/g).join(':') : null;
}
exports.normaliseFingerprint = normaliseFingerprint;
/** the SHA-256 fingerprint of a DER certificate, as "AB:CD:..." */
function fingerprintOf(der) {
    return crypto.createHash('sha256').update(der).digest('hex').toUpperCase().match(/.{2}/g).join(':');
}
exports.fingerprintOf = fingerprintOf;
/** the certificate the apps accept: this computer's own (farm server with HTTPS) or the one entered for the LAN server */
function pinnedFingerprint(s) {
    if (s.mode === 'client')
        return normaliseFingerprint(s.client.fingerprint);
    if (s.mode === 'server' && s.server.https) {
        try {
            return fingerprintOf(fs.readFileSync(certFiles().cer));
        }
        catch (e) {
            return null;
        }
    }
    return null;
}
exports.pinnedFingerprint = pinnedFingerprint;
/** normalises "192.168.1.10", "192.168.1.10:4000", "http://farm-server:4000/" or "https://farm-server:4000" to scheme://host:port */
function normaliseUrl(input) {
    let t = String(input || '').trim();
    if (!t)
        return null;
    if (!/^https?:\/\//i.test(t))
        t = 'http://' + t;
    try {
        const u = new URL(t);
        if (!u.hostname)
            return null;
        return u.protocol + '//' + u.hostname + ':' + (u.port || (u.protocol === 'https:' ? '443' : '4000'));
    }
    catch (e) {
        return null;
    }
}
exports.normaliseUrl = normaliseUrl;
function lanAddresses() {
    const out = [];
    const ifs = os.networkInterfaces();
    Object.keys(ifs).forEach((k) => (ifs[k] || []).forEach((a) => { if ((a.family === 'IPv4' || a.family === 4) && !a.internal)
        out.push(a.address); }));
    return out;
}
exports.lanAddresses = lanAddresses;
/** -1 / 0 / 1 for dotted versions */
function compareVersions(a, b) {
    const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
    const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d)
            return d > 0 ? 1 : -1;
    }
    return 0;
}
exports.compareVersions = compareVersions;
