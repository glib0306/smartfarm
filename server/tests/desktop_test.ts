// Phase 7 desktop app test: node server/tests/ts-run.js server/tests/desktop_test.ts
// Starts the Electron app hidden (SMARTFARM_HIDDEN=1) with its own settings folder and drives it through the remote
// debugging port. Needs MySQL / MariaDB on 127.0.0.1:3306 (root, no password) with the scratch database
// smartfarm_dtest (created here from server/database/smartfarm.sql when missing) and a SmartFarm server for client mode
// (DESKTOP_CLIENT_SERVER, default 127.0.0.1:4000). SMARTFARM_EXE=<path to SmartFarm.exe> runs the same checks on an installed build.
// SMARTFARM_APP picks the app (erp, mes, cps, server; the development build is all four).
// Covers SRS 14.1-14.4 and AC-002: first-run setup and its checks, LAN client mode, farm-server mode (the app starts and
// stops the server), the farm server shared by several apps (it runs while any app is open, also after the app that
// started it has closed, and stops after the last one, or when the last one crashes), the offline guard (only the SmartFarm server is reachable), the update safeguards (backup before
// the first start of a new version, restore of that backup when an older version starts after a newer one) and a database that is not reachable.
import * as cp from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const WebSocket = require('ws');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mysql = require('mysql');

const ROOT = path.join(__dirname, '..', '..'); // the project folder (server/tests -> root)
const EXE = process.env.SMARTFARM_EXE || path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const APP_ARGS = process.env.SMARTFARM_EXE ? [] : [path.join(ROOT, 'server', 'desktop')];
const DEBUG_PORT = 9340;
// the port of the server the app starts in server mode (another program on this computer may hold 4100)
const SERVER_PORT = Number(process.env.DESKTOP_TEST_PORT) || 4100;
// the SmartFarm server the client-mode checks connect to (host:port); run_isolated.js passes its own test server
const CLIENT = process.env.DESKTOP_CLIENT_SERVER || '127.0.0.1:4000';
const DB = 'smartfarm_dtest';
const HOME = path.join(os.tmpdir(), 'smartfarm-desktop-test');

let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  const extra = info !== undefined && !ok ? ' ' + (typeof info === 'string' ? info : JSON.stringify(info).slice(0, 400)) : '';
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + extra);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function get(url: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    http.get(url, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => { let j: any = s; try { j = JSON.parse(s); } catch (e) { /* text */ } resolve({ status: res.statusCode || 0, body: j }); });
    }).on('error', (e) => resolve({ status: 0, body: e.message }));
  });
}
function sql(q: string, params: unknown[] = []): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = mysql.createConnection({ host: '127.0.0.1', port: 3306, user: 'root', password: '', multipleStatements: true });
    c.query(q, params, (e: Error, r: any) => { c.end(); if (e) reject(e); else resolve(r); });
  });
}

// ------------------------------------------------------------------ app control
interface App { proc: cp.ChildProcess; exited: Promise<number | null> }
function writeSettings(s: Record<string, unknown>): void {
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(path.join(HOME, 'smartfarm.json'), JSON.stringify(s, null, 2));
}
function readSettings(): any { return JSON.parse(fs.readFileSync(path.join(HOME, 'smartfarm.json'), 'utf8')); }
function serverSettings(extra: Record<string, unknown> = {}, db: Record<string, unknown> = {}): Record<string, unknown> {
  return { format: 1, mode: 'server', confirmClose: false, lastRunVersion: '1.0.0', preUpdateBackup: null,
    server: { port: SERVER_PORT, lan: false, backupDir: path.join(HOME, 'backups'), tokenSecret: 'desktop-test',
      db: { host: '127.0.0.1', port: 3306, user: 'root', password: '', database: DB, ...db } },
    client: { url: '' }, window: { width: 1280, height: 800, maximized: false }, ...extra };
}
function launch(kind = 'server', debugPort = DEBUG_PORT): App {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_ENABLE_LOGGING: '1', SMARTFARM_HOME: HOME, SMARTFARM_HIDDEN: '1', CPS_JOBS: '0', BACKUP_JOBS: '0', SMARTFARM_APP: kind };
  delete env.ELECTRON_RUN_AS_NODE;
  // the app's console output goes to smartfarm-desktop-test.out in the temp folder (for failures)
  const out = fs.openSync(path.join(os.tmpdir(), 'smartfarm-desktop-test.out'), 'a');
  fs.writeSync(out, '\n---- launch ' + new Date().toISOString() + '\n');
  const proc = cp.spawn(EXE, [...APP_ARGS, '--remote-debugging-port=' + debugPort], { env, stdio: ['ignore', out, out] });
  fs.closeSync(out);
  const t0 = Date.now();
  const exited = new Promise<number | null>((r) => proc.on('exit', (code) => { console.log('     (app ran ' + Math.round((Date.now() - t0) / 1000) + ' s, exit code ' + code + ')'); r(code); }));
  return { proc, exited };
}
/** waits for the window's page whose URL matches, connects to it and returns an evaluator */
async function page(match: (url: string) => boolean, timeoutMs = 120000, debugPort = DEBUG_PORT): Promise<{ url: string; ev: (expr: string) => Promise<any>; close: () => void }> {
  const until = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < until) {
    const r = await get('http://127.0.0.1:' + debugPort + '/json');
    const p = Array.isArray(r.body) ? r.body.find((t: any) => t.type === 'page' && match(t.url)) : null;
    if (Array.isArray(r.body)) last = r.body.map((t: any) => t.url).join(' ');
    if (p) {
      const ws = new WebSocket(p.webSocketDebuggerUrl);
      await new Promise((ok) => ws.on('open', ok));
      let id = 0;
      const pending: Record<number, (v: any) => void> = {};
      ws.on('message', (m: string) => { const j = JSON.parse(m); if (j.id && pending[j.id]) { pending[j.id](j); delete pending[j.id]; } });
      // a page that closes (quit, navigation) answers nothing more: open calls resolve with null
      ws.on('close', () => { Object.keys(pending).forEach((k) => { pending[+k]({}); delete pending[+k]; }); });
      ws.on('error', () => { /* closed above */ });
      const ev = (expr: string) => new Promise<any>((ok) => {
        if (ws.readyState !== 1) return ok(null);
        const k = ++id;
        pending[k] = (j) => ok(j.result && j.result.result ? j.result.result.value : j);
        ws.send(JSON.stringify({ id: k, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
      });
      await sleep(600);
      return { url: p.url, ev, close: () => ws.close() };
    }
    await sleep(500);
  }
  throw new Error('no page matching in ' + timeoutMs + ' ms; pages: ' + last);
}
/** evaluates expr in the page until it is true (the React app renders after the page has loaded) */
async function until(ev: (e: string) => Promise<any>, expr: string, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if ((await ev(expr)) === true) return true; await sleep(300); }
  return false;
}
const isStatus = (u: string) => u.startsWith('file:') && u.endsWith('status.html');
async function statusTitle(match: RegExp, timeoutMs = 120000): Promise<{ title: string; ev: (e: string) => Promise<any>; close: () => void }> {
  const until = Date.now() + timeoutMs;
  const p = await page(isStatus, timeoutMs);
  let title = '';
  while (Date.now() < until) {
    title = await p.ev("document.getElementById('title').textContent");
    if (match.test(title)) break;
    await sleep(500);
  }
  return { title, ev: p.ev, close: p.close };
}
async function portOpen(port: number): Promise<boolean> { return (await get('http://127.0.0.1:' + port + '/api/health')).status > 0; }
/** true when the app ends by itself within ms; otherwise it is killed (so the next launch gets the debugging port) */
async function ended(a: App, ms = 60000): Promise<boolean> {
  const ok = await Promise.race([a.exited.then(() => true), sleep(ms).then(() => false)]);
  if (!ok) { cp.spawnSync('taskkill', ['/PID', String(a.proc.pid), '/T', '/F']); await a.exited; }
  return ok;
}

async function main(): Promise<void> {
  fs.rmdirSync(HOME, { recursive: true });
  try { fs.unlinkSync(path.join(os.tmpdir(), 'smartfarm-desktop-test.out')); } catch (e) { /* first run */ }
  check('Electron available', fs.existsSync(EXE), EXE);
  check('SmartFarm server on ' + CLIENT + ' (for client mode)', (await get('http://' + CLIENT + '/api/health')).body.ok === true);
  check('test port free', !(await portOpen(SERVER_PORT)));
  const dbs = await sql('SHOW DATABASES LIKE ?', [DB]);
  if (!dbs.length) {
    console.log('     creating ' + DB + ' ...');
    cp.execFileSync(process.execPath, [path.join(ROOT, 'server', 'backend', 'cli', 'db-setup.js'), 'import'], { env: { ...process.env, DB_NAME: DB } });
  }

  // ---------------------------------------------------------------- 1. first run: setup page, client mode
  let a = launch();
  let p = await page((u) => u.endsWith('setup.html'));
  check('first run opens the setup page', /setup\.html$/.test(p.url));
  const info = await p.ev('window.smartfarm.setupInfo()');
  check('setup info', info && info.app === 'SmartFarm Server' && info.kind === 'server' && info.firstRun === true && info.version && info.server.port === 4000 && /SmartFarm Backups$/.test(info.server.backupDir), info);
  const dbc = await p.ev("window.smartfarm.testDatabase({ host: '127.0.0.1', port: 3306, user: 'root', password: '', database: '" + DB + "' })");
  check('database check: SmartFarm database found', dbc && dbc.ok && dbc.exists && dbc.smartfarm && dbc.users > 0 && dbc.server.supported, dbc);
  const bad = await p.ev("window.smartfarm.testDatabase({ host: '127.0.0.1', port: 3999, user: 'root', password: '', database: 'smartfarm' })");
  check('database check: MySQL not running reported', bad && bad.ok === false && bad.code === 'ECONNREFUSED', bad);
  const none = await p.ev("window.smartfarm.testDatabase({ host: '127.0.0.1', port: 3306, user: 'root', password: '', database: 'smartfarm_nonexistent' })");
  check('database check: missing database reported', none && none.ok && none.exists === false && none.can_create === true, none);
  const srv = await p.ev("window.smartfarm.testServer('" + CLIENT + "')");
  check('server test', srv && srv.reachable && srv.ok && srv.url === 'http://' + CLIENT && srv.version, srv);
  const nosrv = await p.ev("window.smartfarm.testServer('127.0.0.1:4999')");
  check('server test: nobody there', nosrv && nosrv.reachable === false, nosrv);
  const badSave = await p.ev("window.smartfarm.saveServer({ port: 80, lan: false, backupDir: 'x', db: { host: '127.0.0.1', port: 3306, user: 'root', password: '', database: '" + DB + "' } })");
  check('server settings validated', badSave && badSave.ok === false && /Port/.test(badSave.error), badSave);
  const saved = await p.ev("window.smartfarm.saveClient('" + CLIENT + "')");
  check('client settings saved', saved && saved.ok, saved);
  p.close();
  p = await page((u) => u.startsWith('http://' + CLIENT));
  check('client mode shows the farm server', p.url === 'http://' + CLIENT + '/', p.url);
  check('login page rendered', await until(p.ev, "!!document.querySelector('input[type=password]')", 20000), await p.ev('location.href + " " + document.body.innerText.slice(0, 200)'));
  check('server pages get no desktop bridge', await p.ev("typeof window.smartfarm === 'undefined'"));
  const ext = await p.ev("fetch('http://example.com/').then(() => 'loaded', () => 'blocked')");
  check('offline guard: other addresses blocked', ext === 'blocked', ext);
  check('settings file: client mode', readSettings().mode === 'client' && readSettings().client.url === 'http://' + CLIENT);
  p.ev('window.close()');
  check('app closes', await ended(a, 40000));

  // ---------------------------------------------------------------- 2. farm server mode, first start of an update: backup first
  const before = (await sql('SELECT COUNT(*) AS n FROM ' + DB + ".sys_backups WHERE trigger_type = 'pre_update'"))[0].n;
  writeSettings(serverSettings({ lastRunVersion: '0.9.0' }));
  a = launch();
  p = await page((u) => u.startsWith('http://127.0.0.1:' + SERVER_PORT), 180000);
  check('server mode: the app started the server and shows it', p.url === 'http://127.0.0.1:' + SERVER_PORT + '/', p.url);
  const h = (await get('http://127.0.0.1:' + SERVER_PORT + '/api/health')).body;
  check('server healthy', h.ok && h.db === 'ok', h);
  check('server only on this computer (LAN off)', !(await get('http://' + (Object.values(os.networkInterfaces()).flat().find((x: any) => x && x.family === 'IPv4' && !x.internal) as any || { address: '127.0.0.2' }).address + ':' + SERVER_PORT + '/api/health')).status);
  const after = (await sql('SELECT backup_no FROM ' + DB + ".sys_backups WHERE trigger_type = 'pre_update' ORDER BY id DESC"));
  check('database backed up before the first start of the new version', after.length === before + 1, [before, after.length]);
  const st = readSettings();
  check('backup remembered for the update', st.preUpdateBackup && st.preUpdateBackup.backup_no === after[0].backup_no && st.preUpdateBackup.from === '0.9.0' && st.lastRunVersion === info.version, st.preUpdateBackup);
  check('backup in the configured folder', fs.readdirSync(path.join(HOME, 'backups')).some((f) => f.indexOf(after[0].backup_no) === 0));
  check('login page rendered', await until(p.ev, "!!document.querySelector('input[type=password]')", 20000), await p.ev('location.href + " " + document.body.innerText.slice(0, 200)'));
  p.ev('window.close()');
  check('app closes', await ended(a, 60000));
  check('closing the app stopped the server', !(await portOpen(SERVER_PORT)));
  const log = fs.readFileSync(path.join(HOME, 'logs', 'server.log'), 'utf8');
  check('server log written, graceful stop', /listening on/.test(log) && /Stopping the server/.test(log) && /exit code 0/.test(log));

  // ---------------------------------------------------------------- 3. same version again: no new backup
  writeSettings({ ...readSettings(), confirmClose: false });
  a = launch();
  p = await page((u) => u.startsWith('http://127.0.0.1:' + SERVER_PORT), 120000);
  check('same version: starts without another backup', (await sql('SELECT COUNT(*) AS n FROM ' + DB + ".sys_backups WHERE trigger_type = 'pre_update'"))[0].n === before + 1);
  p.ev('window.close()');
  await ended(a, 60000);

  // ---------------------------------------------------------------- 4. an older version after a newer one: restore the backup from before that update
  const restoresBefore = (await sql('SELECT COUNT(*) AS n FROM ' + DB + '.sys_restores'))[0].n;
  writeSettings(serverSettings({ lastRunVersion: '9.9.9', preUpdateBackup: { backup_no: after[0].backup_no, from: '1.0.0', to: '9.9.9', at: new Date().toISOString() } }));
  a = launch();
  let s = await statusTitle(/Older version/);
  check('older version: the backup from before the update is offered', s.title === 'Older version' && /restore/i.test(await s.ev("document.getElementById('actions').textContent")), s.title);
  await s.ev("window.smartfarm.action('restore')");
  s.close();
  p = await page((u) => u.startsWith('http://127.0.0.1:' + SERVER_PORT), 240000);
  check('…restores it and starts', !!p.url);
  check('restore recorded', (await sql('SELECT COUNT(*) AS n FROM ' + DB + '.sys_restores'))[0].n === restoresBefore + 1);
  check('version recorded, backup used up', readSettings().lastRunVersion === info.version && !readSettings().preUpdateBackup);
  p.ev('window.close()');
  check('app closes', await ended(a, 60000));

  // ---------------------------------------------------------------- 5. database not reachable
  writeSettings(serverSettings({}, { port: 3999 }));
  a = launch();
  s = await statusTitle(/Database not available/);
  check('database not reachable reported', s.title === 'Database not available' && /not running/.test(await s.ev("document.getElementById('message').textContent")), s.title);
  check('the server was not started', !(await portOpen(SERVER_PORT)));
  await s.ev("window.smartfarm.action('quit')");
  s.close();
  check('app closes', await ended(a, 40000));

  // ---------------------------------------------------------------- 6. two apps share one farm server
  writeSettings(serverSettings());
  const runDir = path.join(HOME, 'run');
  const pageOf = (port: number, kind: string) => page((u) => u.startsWith('http://127.0.0.1:' + SERVER_PORT + '/' + kind), 180000, port);
  const erp = launch('erp', 9341);
  const pe = await pageOf(9341, 'erp');
  check('ERP app: starts the farm server and opens /erp/', pe.url === 'http://127.0.0.1:' + SERVER_PORT + '/erp/', pe.url);
  const rec = JSON.parse(fs.readFileSync(path.join(runDir, 'server.json'), 'utf8'));
  check('server record: pid, port, version', rec.pid > 0 && rec.port === SERVER_PORT && rec.version === info.version && rec.stopping === false, rec);
  const mes = launch('mes', 9342);
  const pm = await pageOf(9342, 'mes');
  check('MES app: attaches to the same server and opens /mes/', pm.url === 'http://127.0.0.1:' + SERVER_PORT + '/mes/', pm.url);
  const rec2 = JSON.parse(fs.readFileSync(path.join(runDir, 'server.json'), 'utf8'));
  check('one server for both apps', rec2.pid === rec.pid, [rec.pid, rec2.pid]);
  const leases = fs.readdirSync(runDir).filter((f) => /\.lease$/.test(f));
  check('both apps hold a lease', leases.some((f) => /^erp-/.test(f)) && leases.some((f) => /^mes-/.test(f)), leases);
  check('each app has its own profile folder', fs.existsSync(path.join(HOME, 'apps', 'mes')) && fs.existsSync(path.join(HOME, 'apps', 'erp')));
  pe.ev('window.close()');
  check('ERP app closes without asking (MES is still open)', await ended(erp, 40000));
  await sleep(6000);
  check('the server keeps running for MES after ERP (which started it) has closed', (await get('http://127.0.0.1:' + SERVER_PORT + '/api/health')).body.ok === true);
  check('MES still shows it', await until(pm.ev, "!!document.querySelector('input[type=password]')", 10000));
  pm.ev('window.close()');
  check('MES app (the last one) closes', await ended(mes, 60000));
  check('closing the last app stopped the server', !(await portOpen(SERVER_PORT)) && !fs.existsSync(path.join(runDir, 'server.json')));

  // ---------------------------------------------------------------- 7. the last app crashes: the server stops by itself
  const cps = launch('cps', 9343);
  const pc = await pageOf(9343, 'cps');
  check('CPS app: starts the server and opens /cps/', pc.url === 'http://127.0.0.1:' + SERVER_PORT + '/cps/', pc.url);
  pc.close();
  // the app's process only (not /T: the server is its child process by Windows' record, but not part of it)
  cp.spawnSync('taskkill', ['/PID', String(cps.proc.pid), '/F']);
  await cps.exited;
  let gone = false;
  for (let i = 0; i < 40 && !gone; i++) { await sleep(1000); gone = !(await portOpen(SERVER_PORT)); }
  check('after the last app crashed, the server stopped by itself', gone);
  check('graceful stop logged', /no SmartFarm app is open/.test(fs.readFileSync(path.join(HOME, 'logs', 'server.log'), 'utf8')));

  // ---------------------------------------------------------------- 8. HTTPS: the app makes the farm's certificate and trusts exactly it
  const canCert = cp.spawnSync('powershell.exe', ['-NoProfile', '-Command', 'if (Get-Command New-SelfSignedCertificate -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }']).status === 0;
  if (!canCert) {
    console.log('SKIP HTTPS: this Windows cannot make certificates (Windows 10 / Server 2016 or later)');
  } else {
    const base = serverSettings() as { server: Record<string, unknown> };
    writeSettings({ ...base, server: { ...base.server, https: true } });
    const ah = launch('server', 9344);
    const ph = await page((u) => u.startsWith('https://127.0.0.1:' + SERVER_PORT), 180000, 9344);
    check('HTTPS: the app made the farm certificate', fs.existsSync(path.join(HOME, 'certs', 'server.pfx')) && fs.existsSync(path.join(HOME, 'certs', 'server.cer')));
    check('HTTPS: the farm server started over HTTPS and the window shows it', ph.url === 'https://127.0.0.1:' + SERVER_PORT + '/', ph.url);
    check('HTTPS: login page rendered, the certificate accepted by its fingerprint', await until(ph.ev, "!!document.querySelector('input[type=password]')", 30000),
      await ph.ev('location.href + " " + document.body.innerText.slice(0, 120)'));
    check('HTTPS: plain HTTP is not served', (await get('http://127.0.0.1:' + SERVER_PORT + '/api/health')).status !== 200);
    ph.ev('window.close()');
    check('HTTPS: app closes and the server stops', (await ended(ah, 60000)) && !(await portOpen(SERVER_PORT)));
  }

  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nAll desktop checks passed');
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
