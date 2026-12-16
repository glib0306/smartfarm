// The farm server on the farm server computer, shared by the four desktop apps (SmartFarm ERP, MES, CPS, Server).
// It runs on the bundled Node.js 12 runtime (resources/runtime/node.exe), not on Electron's own Node, so the server keeps
// the runtime the SRS names. The app that opens first starts it as a separate process; the others attach to it. Every
// open app holds a lease (run\<app>-<pid>.lease, touched every 5 s); the server stops by itself, gracefully, when no app
// holds one (backend/core/leases.js). An app stops it on purpose (restart, new settings, rollback) with run\stop.request.
// The server's output goes to logs\server.log in the shared folder; the apps add their own lines to it.
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import type { TLSSocket } from 'tls';
import * as path from 'path';
import { Settings, certDir, certFiles, dbSettings, logDir, paths, runDir } from './settings';

const LOG_MAX = 5 * 1024 * 1024;
const LEASE_FRESH_MS = 20000;

/** what the running server wrote into run\server.json */
export interface ServerRecord { pid: number; port: number; version: string; root: string; started_at: string; stopping: boolean }

let child: ChildProcess | null = null;
let childExit: number | null | undefined;
let expectedExit = false;
let onUnexpectedExit: ((code: number | null) => void) | null = null;
export function setExitHandler(fn: (code: number | null) => void): void { onUnexpectedExit = fn; }

const logFile = (): string => path.join(logDir(), 'server.log');
export function log(line: string): void {
  const stamped = new Date().toISOString().replace('T', ' ').slice(0, 19) + '  ' + line;
  try { fs.mkdirSync(logDir(), { recursive: true }); fs.appendFileSync(logFile(), stamped + '\n'); } catch (e) { /* the log is not essential */ }
}
/** the last n lines of logs\server.log */
export function logTail(n = 80): string[] {
  try {
    const fd = fs.openSync(logFile(), 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 64 * 1024);
    const b = Buffer.alloc(len);
    fs.readSync(fd, b, 0, len, size - len);
    fs.closeSync(fd);
    return b.toString('utf8').split(/\r?\n/).filter((l) => l.trim()).slice(-n);
  } catch (e) { return []; }
}

function alive(pid: number): boolean {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** the farm server started by a desktop app on this computer, if its process exists */
export function serverRecord(): ServerRecord | null {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(runDir(), 'server.json'), 'utf8')) as ServerRecord;
    return alive(r.pid) ? r : null;
  } catch (e) { return null; }
}
/** a farm server process (started by any of the apps) exists: running, starting or stopping */
export function running(): boolean { return !!serverRecord() || (!!child && child.exitCode === null); }
/** the server process this app started is still starting (it writes server.json once it listens) */
function childAlive(): boolean { return !!child && child.exitCode === null; }

// ------------------------------------------------------------------ leases
let leaseFile: string | null = null;
let leaseTimer: NodeJS.Timeout | null = null;
/** this app is open: keeps run\<app>-<pid>.lease fresh until dropLease() */
export function takeLease(app: string): void {
  if (leaseFile) return;
  fs.mkdirSync(runDir(), { recursive: true });
  leaseFile = path.join(runDir(), app + '-' + process.pid + '.lease');
  const touch = () => { if (leaseFile) { try { fs.writeFileSync(leaseFile, new Date().toISOString()); } catch (e) { /* next time */ } } };
  touch();
  leaseTimer = setInterval(touch, 5000);
}
export function dropLease(): void {
  if (leaseTimer) clearInterval(leaseTimer);
  leaseTimer = null;
  if (leaseFile) { try { fs.unlinkSync(leaseFile); } catch (e) { /* gone */ } }
  leaseFile = null;
}
/** the other SmartFarm apps open on this computer that hold the server: ['erp', 'mes', ...] */
export function otherApps(): string[] {
  const out: string[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(runDir()); } catch (e) { return out; }
  names.forEach((n) => {
    const m = /^([a-z]+)-(\d+)\.lease$/.exec(n);
    if (!m || Number(m[2]) === process.pid) return;
    try { if (Date.now() - fs.statSync(path.join(runDir(), n)).mtimeMs < LEASE_FRESH_MS && alive(Number(m[2]))) out.push(m[1]); } catch (e) { /* gone */ }
  });
  return out;
}

// ------------------------------------------------------------------ one app at a time starts the server
const lockFile = (): string => path.join(runDir(), 'start.lock');
/** true: this app may start the server (others wait); a lock left by a closed app (or older than an hour) is taken over */
export function takeStartLock(): boolean {
  fs.mkdirSync(runDir(), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      const fd = fs.openSync(lockFile(), 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      try {
        const pid = Number(fs.readFileSync(lockFile(), 'utf8'));
        if (pid === process.pid) return true;
        if (alive(pid) && Date.now() - fs.statSync(lockFile()).mtimeMs < 60 * 60000) return false;
        fs.unlinkSync(lockFile());
      } catch (e2) { /* gone meanwhile: try again */ }
    }
  }
  return false;
}
export function releaseStartLock(): void {
  try { if (Number(fs.readFileSync(lockFile(), 'utf8')) === process.pid) fs.unlinkSync(lockFile()); } catch (e) { /* none */ }
}
/** another app is starting the server */
export function startLockHeld(): boolean {
  try { const pid = Number(fs.readFileSync(lockFile(), 'utf8')); return pid !== process.pid && alive(pid); } catch (e) { return false; }
}

/** environment of the server and of the command-line tools */
export function serverEnv(s: Settings, password?: string): NodeJS.ProcessEnv {
  const db = dbSettings(s, password);
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return {
    ...env,
    DB_HOST: db.host, DB_PORT: String(db.port), DB_USER: db.user, DB_PASSWORD: db.password, DB_NAME: db.database,
    APP_PORT: String(s.server.port), APP_HOST: s.server.lan ? '' : '127.0.0.1',
    PYTHON: paths.python, BACKUP_DIR: s.server.backupDir, TOKEN_SECRET: s.server.tokenSecret, SMARTFARM_DESKTOP: '1',
    // HTTPS with the farm's certificate (made by makeCert); the server reads its passphrase from server.pfx.pass
    ...(s.server.https ? { HTTPS_PFX: certFiles().pfx } : {})
  };
}

/** starts the farm server as a separate process: it outlives this app while other apps hold leases */
export function start(s: Settings): void {
  if (running()) return;
  expectedExit = false;
  childExit = undefined;
  fs.mkdirSync(logDir(), { recursive: true });
  try { if (fs.statSync(logFile()).size > LOG_MAX) fs.renameSync(logFile(), path.join(logDir(), 'server.1.log')); } catch (e) { /* no log yet, or in use */ }
  log('starting the server: ' + paths.node + ' server/backend/index.js (port ' + s.server.port + (s.server.lan ? ', farm LAN' : ', this computer only') + ')');
  const out = fs.openSync(logFile(), 'a');
  const c = spawn(paths.node, [path.join(paths.server, 'server', 'backend', 'index.js')], {
    cwd: paths.server, env: { ...serverEnv(s), SMARTFARM_LEASE_DIR: runDir() }, stdio: ['ignore', out, out], windowsHide: true, detached: true
  });
  fs.closeSync(out);
  c.unref();
  child = c;
  c.on('error', (e) => log('the server could not be started: ' + e.message));
  c.on('exit', (code) => {
    childExit = code;
    log('server stopped (exit code ' + code + ')');
    if (child === c) child = null;
    if (!expectedExit && onUnexpectedExit) onUnexpectedExit(code);
  });
}

/** the exit code of the server this app started, once it has ended */
export function lastExitCode(): number | null | undefined { return childExit; }

/**
 * stops the farm server for every app (it finishes a running backup or restore first, which may take minutes):
 * the other open apps lose it too, and start it again
 */
export async function stop(why: string, timeoutMs = 15 * 60 * 1000): Promise<void> {
  expectedExit = true;
  const rec = serverRecord();
  if (!rec && !childAlive()) return;
  if (rec) {
    log('stopping the server: ' + why);
    try { fs.writeFileSync(path.join(runDir(), 'stop.request'), why); } catch (e) { /* the timeout below ends it */ }
  }
  const until = Date.now() + (rec ? timeoutMs : 0);
  while (Date.now() < until && serverRecord()) await new Promise((r) => setTimeout(r, 300));
  const left = serverRecord();
  if (left) { log('the server did not stop in time: ending it'); try { process.kill(left.pid); } catch (e) { /* gone */ } }
  if (childAlive() && child) { try { child.kill(); } catch (e) { /* gone */ } }
  try { fs.unlinkSync(path.join(runDir(), 'stop.request')); } catch (e) { /* taken by the server */ }
}

/** waits until the server stops (another app asked it to, or the last lease went) */
export async function waitStopped(maxMs = 15 * 60 * 1000): Promise<boolean> {
  const until = Date.now() + maxMs;
  while (Date.now() < until) {
    const r = serverRecord();
    if (!r) return true;
    await new Promise((res) => setTimeout(res, 300));
  }
  return !serverRecord();
}

/**
 * GET <url>/api/health. Over https:// the server must present the certificate with the fingerprint pin (the farm's own
 * certificate is self-signed, so it is trusted by its fingerprint, not by a certificate authority).
 */
export function health(url: string, timeoutMs = 4000, pin?: string | null): Promise<Health> {
  return new Promise((resolve) => {
    let u: URL;
    try { u = new URL('/api/health', url); } catch (e) { return resolve({ ok: false, reachable: false, error: 'bad address' }); }
    const secure = u.protocol === 'https:';
    const opts = { hostname: u.hostname, port: u.port, path: u.pathname, timeout: timeoutMs };
    const onRes = (res: http.IncomingMessage): void => {
      if (secure) {
        const fp = (res.socket as TLSSocket).getPeerCertificate().fingerprint256;
        if (!pin) { res.resume(); return resolve({ ok: false, reachable: true, error: 'the server uses HTTPS: enter the fingerprint of its certificate (' + fp + ')' }); }
        if (fp !== pin) { res.resume(); return resolve({ ok: false, reachable: true, error: 'the certificate of the server does not have the fingerprint entered (it has ' + fp + ')' }); }
      }
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => {
        try {
          const j = JSON.parse(b);
          if (j.system !== 'SmartFarm IIMS') return resolve({ ok: false, reachable: true, error: 'another program answers on this address' });
          resolve({ ...j, reachable: true });
        } catch (e) { resolve({ ok: false, reachable: true, error: 'not a SmartFarm server (HTTP ' + res.statusCode + ')' }); }
      });
    };
    // agent: false - a full handshake each time, so the certificate is always there to check
    const req = secure ? https.get({ ...opts, rejectUnauthorized: false, agent: false }, onRes) : http.get(opts, onRes);
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, reachable: false, error: 'no answer' }); });
    req.on('error', (e: NodeJS.ErrnoException) => resolve({ ok: false, reachable: false, error: e.code || e.message }));
  });
}

/** waits until the server at url answers /api/health (or the process this app started ends) */
export async function waitReady(url: string, pin: string | null, maxMs = 120000): Promise<Health> {
  const until = Date.now() + maxMs;
  let last: Health = { ok: false, reachable: false, error: 'not started' };
  while (Date.now() < until) {
    if (!running()) return { ...last, ok: false, reachable: false, error: 'the server process ended' };
    last = await health(url, 3000, pin);
    if (last.reachable) return last;
    await new Promise((r) => setTimeout(r, 500));
  }
  return last;
}

/** makes the farm's certificate (server/tools/make-cert.js with the bundled Node) unless it exists; resolves with an error text or '' */
export function makeCert(): Promise<string> {
  if (fs.existsSync(certFiles().pfx) && fs.existsSync(certFiles().cer)) return Promise.resolve('');
  return new Promise((resolve) => {
    const c = spawn(paths.node, [path.join(paths.server, 'server', 'tools', 'make-cert.js'), '--out', certDir()], { cwd: paths.server, windowsHide: true });
    let err = '';
    c.stderr.on('data', (d) => { err += d; });
    c.on('error', (e) => resolve(e.message));
    c.on('close', (code) => { log('certificate for HTTPS: ' + (code === 0 ? 'made in ' + certDir() : 'FAILED ' + err.trim())); resolve(code === 0 ? '' : (err.trim() || 'exit code ' + code)); });
  });
}

/** runs server/backend/cli/<script> with the bundled runtime; resolves with the last JSON line, calls onLine for each */
export function runCli(script: string, args: string[], env: NodeJS.ProcessEnv, onLine?: (o: any) => void): Promise<any> {
  return new Promise((resolve) => {
    const c = spawn(paths.node, [path.join(paths.server, 'server', 'backend', 'cli', script), ...args], { cwd: paths.server, env, windowsHide: true });
    let buf = '';
    let last: any = null;
    let err = '';
    c.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      lines.forEach((l) => {
        if (!l.trim()) return;
        try { last = JSON.parse(l); if (onLine) onLine(last); } catch (e) { log(script + ': ' + l); }
      });
    });
    c.stderr.on('data', (d: Buffer) => { err += d.toString('utf8'); });
    c.on('error', (e) => resolve({ ok: false, message: 'cannot run ' + script + ': ' + e.message }));
    c.on('close', () => {
      if (buf.trim()) { try { last = JSON.parse(buf); } catch (e) { /* partial */ } }
      if (err.trim()) log(script + ': ' + err.trim().split(/\r?\n/).slice(-5).join(' | '));
      resolve(last || { ok: false, message: (err.trim().split(/\r?\n/).pop() || script + ' gave no answer') });
    });
  });
}
