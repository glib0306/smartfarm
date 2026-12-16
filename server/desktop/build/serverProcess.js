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
exports.runCli = exports.makeCert = exports.waitReady = exports.health = exports.waitStopped = exports.stop = exports.lastExitCode = exports.start = exports.serverEnv = exports.startLockHeld = exports.releaseStartLock = exports.takeStartLock = exports.otherApps = exports.dropLease = exports.takeLease = exports.running = exports.serverRecord = exports.logTail = exports.log = exports.setExitHandler = void 0;
// The farm server on the farm server computer, shared by the four desktop apps (SmartFarm ERP, MES, CPS, Server).
// It runs on the bundled Node.js 12 runtime (resources/runtime/node.exe), not on Electron's own Node, so the server keeps
// the runtime the SRS names. The app that opens first starts it as a separate process; the others attach to it. Every
// open app holds a lease (run\<app>-<pid>.lease, touched every 5 s); the server stops by itself, gracefully, when no app
// holds one (backend/core/leases.js). An app stops it on purpose (restart, new settings, rollback) with run\stop.request.
// The server's output goes to logs\server.log in the shared folder; the apps add their own lines to it.
const child_process_1 = require("child_process");
const fs = __importStar(require("fs"));
const http = __importStar(require("http"));
const https = __importStar(require("https"));
const path = __importStar(require("path"));
const settings_1 = require("./settings");
const LOG_MAX = 5 * 1024 * 1024;
const LEASE_FRESH_MS = 20000;
let child = null;
let childExit;
let expectedExit = false;
let onUnexpectedExit = null;
function setExitHandler(fn) { onUnexpectedExit = fn; }
exports.setExitHandler = setExitHandler;
const logFile = () => path.join((0, settings_1.logDir)(), 'server.log');
function log(line) {
    const stamped = new Date().toISOString().replace('T', ' ').slice(0, 19) + '  ' + line;
    try {
        fs.mkdirSync((0, settings_1.logDir)(), { recursive: true });
        fs.appendFileSync(logFile(), stamped + '\n');
    }
    catch (e) { /* the log is not essential */ }
}
exports.log = log;
/** the last n lines of logs\server.log */
function logTail(n = 80) {
    try {
        const fd = fs.openSync(logFile(), 'r');
        const size = fs.fstatSync(fd).size;
        const len = Math.min(size, 64 * 1024);
        const b = Buffer.alloc(len);
        fs.readSync(fd, b, 0, len, size - len);
        fs.closeSync(fd);
        return b.toString('utf8').split(/\r?\n/).filter((l) => l.trim()).slice(-n);
    }
    catch (e) {
        return [];
    }
}
exports.logTail = logTail;
function alive(pid) {
    if (!(pid > 0))
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (e) {
        return e.code === 'EPERM';
    }
}
/** the farm server started by a desktop app on this computer, if its process exists */
function serverRecord() {
    try {
        const r = JSON.parse(fs.readFileSync(path.join((0, settings_1.runDir)(), 'server.json'), 'utf8'));
        return alive(r.pid) ? r : null;
    }
    catch (e) {
        return null;
    }
}
exports.serverRecord = serverRecord;
/** a farm server process (started by any of the apps) exists: running, starting or stopping */
function running() { return !!serverRecord() || (!!child && child.exitCode === null); }
exports.running = running;
/** the server process this app started is still starting (it writes server.json once it listens) */
function childAlive() { return !!child && child.exitCode === null; }
// ------------------------------------------------------------------ leases
let leaseFile = null;
let leaseTimer = null;
/** this app is open: keeps run\<app>-<pid>.lease fresh until dropLease() */
function takeLease(app) {
    if (leaseFile)
        return;
    fs.mkdirSync((0, settings_1.runDir)(), { recursive: true });
    leaseFile = path.join((0, settings_1.runDir)(), app + '-' + process.pid + '.lease');
    const touch = () => { if (leaseFile) {
        try {
            fs.writeFileSync(leaseFile, new Date().toISOString());
        }
        catch (e) { /* next time */ }
    } };
    touch();
    leaseTimer = setInterval(touch, 5000);
}
exports.takeLease = takeLease;
function dropLease() {
    if (leaseTimer)
        clearInterval(leaseTimer);
    leaseTimer = null;
    if (leaseFile) {
        try {
            fs.unlinkSync(leaseFile);
        }
        catch (e) { /* gone */ }
    }
    leaseFile = null;
}
exports.dropLease = dropLease;
/** the other SmartFarm apps open on this computer that hold the server: ['erp', 'mes', ...] */
function otherApps() {
    const out = [];
    let names = [];
    try {
        names = fs.readdirSync((0, settings_1.runDir)());
    }
    catch (e) {
        return out;
    }
    names.forEach((n) => {
        const m = /^([a-z]+)-(\d+)\.lease$/.exec(n);
        if (!m || Number(m[2]) === process.pid)
            return;
        try {
            if (Date.now() - fs.statSync(path.join((0, settings_1.runDir)(), n)).mtimeMs < LEASE_FRESH_MS && alive(Number(m[2])))
                out.push(m[1]);
        }
        catch (e) { /* gone */ }
    });
    return out;
}
exports.otherApps = otherApps;
// ------------------------------------------------------------------ one app at a time starts the server
const lockFile = () => path.join((0, settings_1.runDir)(), 'start.lock');
/** true: this app may start the server (others wait); a lock left by a closed app (or older than an hour) is taken over */
function takeStartLock() {
    fs.mkdirSync((0, settings_1.runDir)(), { recursive: true });
    for (let i = 0; i < 2; i++) {
        try {
            const fd = fs.openSync(lockFile(), 'wx');
            fs.writeSync(fd, String(process.pid));
            fs.closeSync(fd);
            return true;
        }
        catch (e) {
            try {
                const pid = Number(fs.readFileSync(lockFile(), 'utf8'));
                if (pid === process.pid)
                    return true;
                if (alive(pid) && Date.now() - fs.statSync(lockFile()).mtimeMs < 60 * 60000)
                    return false;
                fs.unlinkSync(lockFile());
            }
            catch (e2) { /* gone meanwhile: try again */ }
        }
    }
    return false;
}
exports.takeStartLock = takeStartLock;
function releaseStartLock() {
    try {
        if (Number(fs.readFileSync(lockFile(), 'utf8')) === process.pid)
            fs.unlinkSync(lockFile());
    }
    catch (e) { /* none */ }
}
exports.releaseStartLock = releaseStartLock;
/** another app is starting the server */
function startLockHeld() {
    try {
        const pid = Number(fs.readFileSync(lockFile(), 'utf8'));
        return pid !== process.pid && alive(pid);
    }
    catch (e) {
        return false;
    }
}
exports.startLockHeld = startLockHeld;
/** environment of the server and of the command-line tools */
function serverEnv(s, password) {
    const db = (0, settings_1.dbSettings)(s, password);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    return {
        ...env,
        DB_HOST: db.host, DB_PORT: String(db.port), DB_USER: db.user, DB_PASSWORD: db.password, DB_NAME: db.database,
        APP_PORT: String(s.server.port), APP_HOST: s.server.lan ? '' : '127.0.0.1',
        PYTHON: settings_1.paths.python, BACKUP_DIR: s.server.backupDir, TOKEN_SECRET: s.server.tokenSecret, SMARTFARM_DESKTOP: '1',
        // HTTPS with the farm's certificate (made by makeCert); the server reads its passphrase from server.pfx.pass
        ...(s.server.https ? { HTTPS_PFX: (0, settings_1.certFiles)().pfx } : {})
    };
}
exports.serverEnv = serverEnv;
/** starts the farm server as a separate process: it outlives this app while other apps hold leases */
function start(s) {
    if (running())
        return;
    expectedExit = false;
    childExit = undefined;
    fs.mkdirSync((0, settings_1.logDir)(), { recursive: true });
    try {
        if (fs.statSync(logFile()).size > LOG_MAX)
            fs.renameSync(logFile(), path.join((0, settings_1.logDir)(), 'server.1.log'));
    }
    catch (e) { /* no log yet, or in use */ }
    log('starting the server: ' + settings_1.paths.node + ' server/backend/index.js (port ' + s.server.port + (s.server.lan ? ', farm LAN' : ', this computer only') + ')');
    const out = fs.openSync(logFile(), 'a');
    const c = (0, child_process_1.spawn)(settings_1.paths.node, [path.join(settings_1.paths.server, 'server', 'backend', 'index.js')], {
        cwd: settings_1.paths.server, env: { ...serverEnv(s), SMARTFARM_LEASE_DIR: (0, settings_1.runDir)() }, stdio: ['ignore', out, out], windowsHide: true, detached: true
    });
    fs.closeSync(out);
    c.unref();
    child = c;
    c.on('error', (e) => log('the server could not be started: ' + e.message));
    c.on('exit', (code) => {
        childExit = code;
        log('server stopped (exit code ' + code + ')');
        if (child === c)
            child = null;
        if (!expectedExit && onUnexpectedExit)
            onUnexpectedExit(code);
    });
}
exports.start = start;
/** the exit code of the server this app started, once it has ended */
function lastExitCode() { return childExit; }
exports.lastExitCode = lastExitCode;
/**
 * stops the farm server for every app (it finishes a running backup or restore first, which may take minutes):
 * the other open apps lose it too, and start it again
 */
async function stop(why, timeoutMs = 15 * 60 * 1000) {
    expectedExit = true;
    const rec = serverRecord();
    if (!rec && !childAlive())
        return;
    if (rec) {
        log('stopping the server: ' + why);
        try {
            fs.writeFileSync(path.join((0, settings_1.runDir)(), 'stop.request'), why);
        }
        catch (e) { /* the timeout below ends it */ }
    }
    const until = Date.now() + (rec ? timeoutMs : 0);
    while (Date.now() < until && serverRecord())
        await new Promise((r) => setTimeout(r, 300));
    const left = serverRecord();
    if (left) {
        log('the server did not stop in time: ending it');
        try {
            process.kill(left.pid);
        }
        catch (e) { /* gone */ }
    }
    if (childAlive() && child) {
        try {
            child.kill();
        }
        catch (e) { /* gone */ }
    }
    try {
        fs.unlinkSync(path.join((0, settings_1.runDir)(), 'stop.request'));
    }
    catch (e) { /* taken by the server */ }
}
exports.stop = stop;
/** waits until the server stops (another app asked it to, or the last lease went) */
async function waitStopped(maxMs = 15 * 60 * 1000) {
    const until = Date.now() + maxMs;
    while (Date.now() < until) {
        const r = serverRecord();
        if (!r)
            return true;
        await new Promise((res) => setTimeout(res, 300));
    }
    return !serverRecord();
}
exports.waitStopped = waitStopped;
/**
 * GET <url>/api/health. Over https:// the server must present the certificate with the fingerprint pin (the farm's own
 * certificate is self-signed, so it is trusted by its fingerprint, not by a certificate authority).
 */
function health(url, timeoutMs = 4000, pin) {
    return new Promise((resolve) => {
        let u;
        try {
            u = new URL('/api/health', url);
        }
        catch (e) {
            return resolve({ ok: false, reachable: false, error: 'bad address' });
        }
        const secure = u.protocol === 'https:';
        const opts = { hostname: u.hostname, port: u.port, path: u.pathname, timeout: timeoutMs };
        const onRes = (res) => {
            if (secure) {
                const fp = res.socket.getPeerCertificate().fingerprint256;
                if (!pin) {
                    res.resume();
                    return resolve({ ok: false, reachable: true, error: 'the server uses HTTPS: enter the fingerprint of its certificate (' + fp + ')' });
                }
                if (fp !== pin) {
                    res.resume();
                    return resolve({ ok: false, reachable: true, error: 'the certificate of the server does not have the fingerprint entered (it has ' + fp + ')' });
                }
            }
            let b = '';
            res.on('data', (d) => { b += d; });
            res.on('end', () => {
                try {
                    const j = JSON.parse(b);
                    if (j.system !== 'SmartFarm IIMS')
                        return resolve({ ok: false, reachable: true, error: 'another program answers on this address' });
                    resolve({ ...j, reachable: true });
                }
                catch (e) {
                    resolve({ ok: false, reachable: true, error: 'not a SmartFarm server (HTTP ' + res.statusCode + ')' });
                }
            });
        };
        // agent: false - a full handshake each time, so the certificate is always there to check
        const req = secure ? https.get({ ...opts, rejectUnauthorized: false, agent: false }, onRes) : http.get(opts, onRes);
        req.on('timeout', () => { req.destroy(); resolve({ ok: false, reachable: false, error: 'no answer' }); });
        req.on('error', (e) => resolve({ ok: false, reachable: false, error: e.code || e.message }));
    });
}
exports.health = health;
/** waits until the server at url answers /api/health (or the process this app started ends) */
async function waitReady(url, pin, maxMs = 120000) {
    const until = Date.now() + maxMs;
    let last = { ok: false, reachable: false, error: 'not started' };
    while (Date.now() < until) {
        if (!running())
            return { ...last, ok: false, reachable: false, error: 'the server process ended' };
        last = await health(url, 3000, pin);
        if (last.reachable)
            return last;
        await new Promise((r) => setTimeout(r, 500));
    }
    return last;
}
exports.waitReady = waitReady;
/** makes the farm's certificate (server/tools/make-cert.js with the bundled Node) unless it exists; resolves with an error text or '' */
function makeCert() {
    if (fs.existsSync((0, settings_1.certFiles)().pfx) && fs.existsSync((0, settings_1.certFiles)().cer))
        return Promise.resolve('');
    return new Promise((resolve) => {
        const c = (0, child_process_1.spawn)(settings_1.paths.node, [path.join(settings_1.paths.server, 'server', 'tools', 'make-cert.js'), '--out', (0, settings_1.certDir)()], { cwd: settings_1.paths.server, windowsHide: true });
        let err = '';
        c.stderr.on('data', (d) => { err += d; });
        c.on('error', (e) => resolve(e.message));
        c.on('close', (code) => { log('certificate for HTTPS: ' + (code === 0 ? 'made in ' + (0, settings_1.certDir)() : 'FAILED ' + err.trim())); resolve(code === 0 ? '' : (err.trim() || 'exit code ' + code)); });
    });
}
exports.makeCert = makeCert;
/** runs server/backend/cli/<script> with the bundled runtime; resolves with the last JSON line, calls onLine for each */
function runCli(script, args, env, onLine) {
    return new Promise((resolve) => {
        const c = (0, child_process_1.spawn)(settings_1.paths.node, [path.join(settings_1.paths.server, 'server', 'backend', 'cli', script), ...args], { cwd: settings_1.paths.server, env, windowsHide: true });
        let buf = '';
        let last = null;
        let err = '';
        c.stdout.on('data', (d) => {
            buf += d.toString('utf8');
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || '';
            lines.forEach((l) => {
                if (!l.trim())
                    return;
                try {
                    last = JSON.parse(l);
                    if (onLine)
                        onLine(last);
                }
                catch (e) {
                    log(script + ': ' + l);
                }
            });
        });
        c.stderr.on('data', (d) => { err += d.toString('utf8'); });
        c.on('error', (e) => resolve({ ok: false, message: 'cannot run ' + script + ': ' + e.message }));
        c.on('close', () => {
            if (buf.trim()) {
                try {
                    last = JSON.parse(buf);
                }
                catch (e) { /* partial */ }
            }
            if (err.trim())
                log(script + ': ' + err.trim().split(/\r?\n/).slice(-5).join(' | '));
            resolve(last || { ok: false, message: (err.trim().split(/\r?\n/).pop() || script + ' gave no answer') });
        });
    });
}
exports.runCli = runCli;
