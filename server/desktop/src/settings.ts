// Settings and paths of the desktop apps.
// The four apps (SmartFarm ERP, MES, CPS, Server) share one settings file, %APPDATA%\SmartFarm IIMS\smartfarm.json, so the
// farm server and the database are set up once per computer (SMARTFARM_HOME overrides the folder, for tests). Each app
// keeps its own window position and browser data in its own folder (%APPDATA%\SmartFarm ERP, ...).
// The MySQL password is encrypted with the Windows user's key (DPAPI, CurrentUser) so that all four apps can read it.
import { app, safeStorage } from 'electron';
import { spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface Settings {
  format: 1;
  mode: Mode | null;
  server: { port: number; lan: boolean; backupDir: string; db: Omit<DbSettings, 'password'> & { password?: string; passwordEnc?: string; passwordDpapi?: string }; tokenSecret: string;
    /** serve the apps over HTTPS with the farm's certificate (certDir(); made by server/tools/make-cert.js) */
    https?: boolean };
  /** fingerprint: SHA-256 of the farm server's certificate, when its address is https:// (the apps trust exactly that certificate) */
  client: { url: string; fingerprint?: string };
  lastRunVersion: string | null;
  /** the database backup taken before this version first started (update safeguard) */
  preUpdateBackup: { backup_no: string; from: string; to: string; at: string } | null;
  confirmClose: boolean;
}
export interface WindowState { x?: number; y?: number; width: number; height: number; maximized: boolean }

export const ROOT = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..', '..'); // server/desktop/build -> project folder
/** the server and its runtimes: inside the installation, or the repository when run with `npm run desktop` */
export const paths = {
  server: app.isPackaged ? path.join(process.resourcesPath, 'server') : ROOT,
  node: app.isPackaged ? path.join(process.resourcesPath, 'runtime', 'node.exe') : (process.env.SMARTFARM_NODE || 'node'),
  python: app.isPackaged ? path.join(process.resourcesPath, 'python', 'python.exe') : (process.env.PYTHON || 'python'),
  static: path.join(__dirname, '..', 'static'),
  installFile: path.join(app.isPackaged ? process.resourcesPath : ROOT, 'install.json'),
  installDir: path.dirname(process.execPath)
};

/** the folder shared by the four apps: settings, logs, the farm server's leases */
export function home(): string { return process.env.SMARTFARM_HOME || path.join(app.getPath('appData'), 'SmartFarm IIMS'); }
/** this app's own folder (window, browser data) */
export function appHome(): string { return app.getPath('userData'); }
export function logDir(): string { return path.join(home(), 'logs'); }
/** leases of the open apps and the record of the running farm server (backend/core/leases.js) */
export function runDir(): string { return path.join(home(), 'run'); }
const file = (): string => path.join(home(), 'smartfarm.json');

/** what the installer put on this computer: 'server' (farm server + app), 'client' (app only) or 'any' (not installed) */
export function installType(): InstallType {
  const hasServer = fs.existsSync(path.join(paths.server, 'server', 'backend', 'index.js'));
  try {
    const t = JSON.parse(fs.readFileSync(paths.installFile, 'utf8')).type;
    if (t === 'client') return 'client';
    if (t === 'server' && hasServer) return 'server';
  } catch (e) { /* not installed by the installer (development) */ }
  return hasServer ? 'any' : 'client';
}

export function defaults(): Settings {
  return {
    format: 1,
    mode: null,
    server: { port: 4000, lan: true, backupDir: path.join(app.getPath('documents'), 'SmartFarm Backups'),
      db: { host: '127.0.0.1', port: 3306, user: 'root', database: 'smartfarm' }, tokenSecret: crypto.randomBytes(32).toString('hex') },
    client: { url: '' },
    lastRunVersion: null,
    preUpdateBackup: null,
    confirmClose: true
  };
}

// the file is read again when another app has changed it (the four apps share it)
let cache: Settings | null = null;
let cacheMtime = 0;
function mtime(): number { try { return fs.statSync(file()).mtimeMs; } catch (e) { return 0; } }
export function load(): Settings {
  const m = mtime();
  if (cache && m === cacheMtime) return cache;
  const d = defaults();
  try {
    const s = JSON.parse(fs.readFileSync(file(), 'utf8')) as Partial<Settings> & { window?: unknown };
    delete s.window; // kept per app since the four apps (windowState)
    cache = { ...d, ...s, server: { ...d.server, ...(s.server || {}), db: { ...d.server.db, ...((s.server && s.server.db) || {}) } },
      client: { ...d.client, ...(s.client || {}) } };
    if (!cache.server.tokenSecret) cache.server.tokenSecret = d.server.tokenSecret;
  } catch (e) {
    cache = d;
  }
  cacheMtime = m;
  return cache;
}

export function save(s: Settings): void {
  cache = s;
  fs.mkdirSync(home(), { recursive: true });
  const tmp = file() + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, file());
  cacheMtime = mtime();
}

// ------------------------------------------------------------------ this app's window
const windowFile = (): string => path.join(appHome(), 'window.json');
export function windowState(): WindowState {
  const d: WindowState = { width: 1440, height: 900, maximized: true };
  try { return { ...d, ...JSON.parse(fs.readFileSync(windowFile(), 'utf8')) }; } catch (e) { return d; }
}
export function saveWindowState(w: WindowState): void {
  try { fs.mkdirSync(appHome(), { recursive: true }); fs.writeFileSync(windowFile(), JSON.stringify(w)); } catch (e) { /* not important */ }
}

// ------------------------------------------------------------------ the database password (DPAPI, the Windows user's key)
// Electron's safeStorage keys belong to one app's profile, so a password saved by SmartFarm ERP could not be read by
// SmartFarm MES. DPAPI CurrentUser (through Windows PowerShell, present from Windows 7 on) can be read by all four.
function dpapi(op: 'Protect' | 'Unprotect', base64: string): string | null {
  if (process.platform !== 'win32') return null;
  const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    '$b=[Security.Cryptography.ProtectedData]::' + op + "([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()),$null,'CurrentUser'); " +
    '[Console]::Out.Write([Convert]::ToBase64String($b))';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { input: base64, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const out = String(r.stdout || '').trim();
  return r.status === 0 && /^[A-Za-z0-9+/=]+$/.test(out) ? out : null;
}
const plain = new Map<string, string>();
export function setPassword(s: Settings, password: string): void {
  delete s.server.db.passwordEnc;
  delete s.server.db.password;
  delete s.server.db.passwordDpapi;
  if (!password) return;
  const enc = dpapi('Protect', Buffer.from(password, 'utf8').toString('base64'));
  if (enc) { s.server.db.passwordDpapi = enc; plain.set(enc, password); } else s.server.db.password = password;
}
export function getPassword(s: Settings): string {
  const db = s.server.db;
  if (db.passwordDpapi) {
    const known = plain.get(db.passwordDpapi);
    if (known !== undefined) return known;
    const b = dpapi('Unprotect', db.passwordDpapi);
    const p = b === null ? '' : Buffer.from(b, 'base64').toString('utf8');
    if (b !== null) plain.set(db.passwordDpapi, p);
    return p;
  }
  // saved by the single SmartFarm IIMS app before the four apps: readable only by the app whose profile holds the key
  if (db.passwordEnc) {
    try { return safeStorage.decryptString(Buffer.from(db.passwordEnc, 'base64')); } catch (e) { return ''; }
  }
  return db.password || '';
}
/** a stored password exists but cannot be read here (the setup asks for it again) */
export function passwordUnreadable(s: Settings): boolean {
  const db = s.server.db;
  return !!(db.passwordDpapi || db.passwordEnc) && getPassword(s) === '';
}
export function dbSettings(s: Settings, password?: string): DbSettings {
  return { host: s.server.db.host, port: s.server.db.port, user: s.server.db.user, database: s.server.db.database,
    password: password === undefined ? getPassword(s) : password };
}

export function serverUrl(s: Settings): string {
  return s.mode === 'client' ? s.client.url.replace(/\/+$/, '') : localUrl(s, s.server.port);
}
/** the farm server on this computer */
export function localUrl(s: Settings, port: number): string {
  return (s.server.https ? 'https' : 'http') + '://127.0.0.1:' + port;
}

// ------------------------------------------------------------------ HTTPS: the farm's certificate and its fingerprint
/** the certificate of the farm server on this computer (shared by the four apps): server.pfx with server.pfx.pass, server.cer */
export function certDir(): string { return path.join(home(), 'certs'); }
export function certFiles(): { pfx: string; cer: string } { return { pfx: path.join(certDir(), 'server.pfx'), cer: path.join(certDir(), 'server.cer') }; }
/** "AB:CD:..." (upper case, colons) from a fingerprint written with or without colons or spaces, or null */
export function normaliseFingerprint(input: string | undefined | null): string | null {
  const hex = String(input || '').replace(/^sha256\//i, '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  return hex.length === 64 ? (hex.match(/.{2}/g) as string[]).join(':') : null;
}
/** the SHA-256 fingerprint of a DER certificate, as "AB:CD:..." */
export function fingerprintOf(der: Buffer): string {
  return (crypto.createHash('sha256').update(der).digest('hex').toUpperCase().match(/.{2}/g) as string[]).join(':');
}
/** the certificate the apps accept: this computer's own (farm server with HTTPS) or the one entered for the LAN server */
export function pinnedFingerprint(s: Settings): string | null {
  if (s.mode === 'client') return normaliseFingerprint(s.client.fingerprint);
  if (s.mode === 'server' && s.server.https) {
    try { return fingerprintOf(fs.readFileSync(certFiles().cer)); } catch (e) { return null; }
  }
  return null;
}

/** normalises "192.168.1.10", "192.168.1.10:4000", "http://farm-server:4000/" or "https://farm-server:4000" to scheme://host:port */
export function normaliseUrl(input: string): string | null {
  let t = String(input || '').trim();
  if (!t) return null;
  if (!/^https?:\/\//i.test(t)) t = 'http://' + t;
  try {
    const u = new URL(t);
    if (!u.hostname) return null;
    return u.protocol + '//' + u.hostname + ':' + (u.port || (u.protocol === 'https:' ? '443' : '4000'));
  } catch (e) {
    return null;
  }
}

export function lanAddresses(): string[] {
  const out: string[] = [];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((k) => (ifs[k] || []).forEach((a) => { if ((a.family === 'IPv4' || (a.family as unknown) === 4) && !a.internal) out.push(a.address); }));
  return out;
}

/** -1 / 0 / 1 for dotted versions */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}
