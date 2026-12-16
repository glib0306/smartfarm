// HTTPS on the farm LAN (server/tools/make-cert.js + HTTPS_PFX): node server/tests/ts-run.js server/tests/https_test.ts
// Makes a certificate in a temporary folder, starts a second server with HTTPS on port 4150 (jobs off, the same database) and
// checks: health over HTTPS with the certificate trusted and the host name verified, a client that does not trust it refused,
// plain HTTP not answered, a secure WebSocket with a login token, the fingerprint served, and a wrong passphrase stopping the
// start. Skipped where Windows cannot make the certificate (it needs Windows 10 / Server 2016 or later).
// The client side pins the certificate (its SHA-256 fingerprint and the host name, checked here) instead of passing it as a
// trusted CA: a Node 12 client that trusts a self-signed certificate directly runs out of memory in its own certificate code.
// Browsers and the Electron apps (Chromium) are not affected; they accept the certificate once it is installed as trusted.
import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import * as tls from 'tls';

/* eslint-disable @typescript-eslint/no-var-requires */
const WebSocket: new (url: string, opts: { rejectUnauthorized: boolean }) => { on(ev: string, fn: (...a: any[]) => void): void; close(): void } = require('ws');
/* eslint-enable @typescript-eslint/no-var-requires */

const ROOT = path.join(__dirname, '..', '..');
const PORT = 4150;
let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK   ' : 'FAIL ') + label + (ok || info === undefined ? '' : ' ' + JSON.stringify(info).slice(0, 300)));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** pin: accept the server only when it presents this certificate (fingerprint) for this host name; without pin: normal verification */
function get(url: string, pin?: string): Promise<{ status: number; body: any; error?: string; fingerprint?: string; identity?: string }> {
  return new Promise((resolve) => {
    const isHttps = url.indexOf('https:') === 0;
    // agent: false - a full handshake each time: on a resumed TLS session Node 12 does not show the peer certificate to pin
    const opts: https.RequestOptions = isHttps ? { rejectUnauthorized: !pin, timeout: 5000, agent: false } : { timeout: 5000 };
    const req = (isHttps ? https : http).get(url, opts, (res) => {
      let s = '';
      const sock = res.socket as tls.TLSSocket;
      const cert = isHttps && sock.getPeerCertificate ? sock.getPeerCertificate() : null;
      const fp = cert ? cert.fingerprint256 : undefined;
      const idErr = cert ? tls.checkServerIdentity(new URL(url).hostname, cert) : undefined;
      if (pin && (fp !== pin || idErr)) { res.resume(); resolve({ status: 0, body: null, error: 'pinned certificate mismatch', fingerprint: fp }); return; }
      res.on('data', (d) => { s += d; });
      res.on('end', () => { let j: any = null; try { j = JSON.parse(s); } catch (e) { j = s; } resolve({ status: res.statusCode || 0, body: j, fingerprint: fp, identity: idErr ? idErr.message : 'ok' }); });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (e: NodeJS.ErrnoException) => resolve({ status: 0, body: null, error: e.code || e.message }));
  });
}
function post(url: string, body: unknown, pin: string): Promise<any> {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = https.request(url, { method: 'POST', rejectUnauthorized: false, agent: false, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      const got = (res.socket as tls.TLSSocket).getPeerCertificate().fingerprint256;
      if (got !== pin) { res.resume(); resolve({ error: 'fingerprint ' + got }); return; }
      let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { resolve({ error: 'status ' + res.statusCode + ': ' + s.slice(0, 100) }); } });
    });
    req.on('error', (err: Error) => resolve({ error: err.message }));
    req.write(data); req.end();
  });
}
function startServer(env: Record<string, string>): cp.ChildProcess {
  return cp.spawn(process.execPath, ['server/backend/index.js'], { cwd: ROOT, env: { ...process.env, APP_PORT: String(PORT), APP_HOST: '127.0.0.1',
    HW_JOBS: '0', CPS_JOBS: '0', BACKUP_JOBS: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
}
function exitOf(p: cp.ChildProcess, ms: number): Promise<number | null> {
  return new Promise((resolve) => { const t = setTimeout(() => resolve(null), ms); p.on('exit', (code) => { clearTimeout(t); resolve(code); }); });
}

(async () => {
  if (process.platform !== 'win32') { console.log('SKIP HTTPS test: make-cert.js needs Windows'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-https-'));
  const made = cp.spawnSync(process.execPath, ['server/tools/make-cert.js', '--out', dir], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  if (made.status !== 0) {
    console.log('SKIP HTTPS test: this Windows cannot make the certificate (' + String(made.stderr).trim().slice(0, 160) + ')');
    fs.rmdirSync(dir, { recursive: true });
    return;
  }
  const info = JSON.parse(made.stdout);
  check('certificate made: pfx, passphrase file and cer', fs.existsSync(path.join(dir, 'server.pfx')) && fs.existsSync(path.join(dir, 'server.pfx.pass')) &&
    fs.existsSync(path.join(dir, 'server.cer')) && info.names.indexOf('localhost') >= 0 && info.addresses.indexOf('127.0.0.1') >= 0, info);
  const der = fs.readFileSync(path.join(dir, 'server.cer'));
  const pin = crypto.createHash('sha256').update(der).digest('hex').toUpperCase().match(/.{2}/g)!.join(':');

  const srv = startServer({ HTTPS_PFX: path.join(dir, 'server.pfx') });
  let log = '';
  srv.stdout!.on('data', (d) => { log += d; });
  srv.stderr!.on('data', (d) => { log += d; });
  try {
    let h = await get('https://localhost:' + PORT + '/api/health', pin);
    for (let i = 0; i < 60 && h.status !== 200; i++) { await sleep(500); h = await get('https://localhost:' + PORT + '/api/health', pin); }
    check('health over HTTPS: the certificate made is served and valid for the host name', h.status === 200 && h.body.ok === true && h.identity === 'ok', { h, log: log.slice(-300) });
    check('the start message names https', /listening on https:\/\//.test(log), log.slice(-200));
    check('the fingerprint printed by make-cert.js is the one served', h.fingerprint === pin && info.sha256_fingerprint === pin, { served: h.fingerprint, pin });
    const untrusted = await get('https://localhost:' + PORT + '/api/health');
    check('a client that does not trust the certificate is refused', untrusted.status === 0 && /SELF_SIGNED|UNABLE_TO_VERIFY|CERT/.test(untrusted.error || ''), untrusted.error);
    const plain = await get('http://localhost:' + PORT + '/api/health');
    check('plain HTTP is not answered on the HTTPS port', plain.status !== 200, plain);
    const login = await post('https://localhost:' + PORT + '/api/auth/login', { username: 'admin', password: '1234' }, pin);
    check('sign-in over HTTPS', !!(login && login.token), login);
    const wsOk = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket('wss://localhost:' + PORT + '/ws?token=' + encodeURIComponent(login ? login.token : '') + '&app=server', { rejectUnauthorized: false });
      const t = setTimeout(() => { resolve(false); try { ws.close(); } catch (e) { /* closed */ } }, 8000);
      let pinned = false;
      ws.on('upgrade', (res: http.IncomingMessage) => { pinned = (res.socket as tls.TLSSocket).getPeerCertificate().fingerprint256 === pin; });
      // a connection without a valid token is closed at once (4401): it must still be open a moment later
      let closed = false;
      ws.on('close', () => { closed = true; });
      ws.on('open', () => { setTimeout(() => { clearTimeout(t); const ok = pinned && !closed; try { ws.close(); } catch (e) { /* closed */ } resolve(ok); }, 1000); });
      ws.on('error', () => { clearTimeout(t); resolve(false); });
    });
    check('secure WebSocket (wss) with the login token', wsOk);
  } finally {
    srv.kill();
    await exitOf(srv, 10000);
  }

  // a certificate that cannot be opened stops the start (exit code 4) instead of falling back to plain HTTP
  const bad = startServer({ HTTPS_PFX: path.join(dir, 'server.pfx'), HTTPS_PASSPHRASE: 'wrong-passphrase' });
  let badLog = '';
  bad.stderr!.on('data', (d) => { badLog += d; });
  const code = await exitOf(bad, 60000);
  if (code === null) bad.kill();
  check('wrong passphrase: the server does not start (exit code 4)', code === 4 && /cannot be used/.test(badLog), { code, log: badLog.slice(-200) });

  fs.rmdirSync(dir, { recursive: true });
  console.log(fails ? fails + ' CHECK(S) FAILED' : 'ALL HTTPS CHECKS PASSED');
  process.exitCode = fails ? 1 : 0;
})().catch((e: Error) => { console.log('FAIL ' + e.message); process.exitCode = 1; });
