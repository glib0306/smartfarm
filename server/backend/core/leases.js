// The farm server shared by the four desktop apps (SmartFarm ERP, MES, CPS, Server) on the farm server computer.
// The app that opens first starts the server as a separate process; the others attach to it. Each open app keeps a lease
// file in SMARTFARM_LEASE_DIR (<app>-<pid>.lease, touched every few seconds). The server stops by itself, gracefully,
// once no app holds a live lease: closing the last app stops it. Files in that folder:
//   <app>-<pid>.lease   one per open app: live while its mtime is recent and its process exists
//   server.json         written by the server: pid, port, version, the folder it runs from; stopping: true while it stops
//   stop.request        written by an app to stop the server (restart, settings changed, rollback)
// Without SMARTFARM_LEASE_DIR (npm start, the tests, a server started by hand) nothing here runs.
var fs = require('fs');
var path = require('path');

var FRESH_MS = 20000;
var CHECK_MS = 2000;

function alive(pid) {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** the live leases in dir: [{ file, app, pid }] */
function live(dir, now) {
  var out = [];
  var names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  names.forEach(function (n) {
    var m = /^([a-z]+)-(\d+)\.lease$/.exec(n);
    if (!m) return;
    var f = path.join(dir, n);
    var st;
    try { st = fs.statSync(f); } catch (e) { return; }
    var pid = Number(m[2]);
    if (now - st.mtimeMs < FRESH_MS && alive(pid)) out.push({ file: n, app: m[1], pid: pid });
    else if (now - st.mtimeMs > 10 * 60000 || !alive(pid)) { try { fs.unlinkSync(f); } catch (e) { /* in use */ } }
  });
  return out;
}

/**
 * watch(info, stop): writes server.json and calls stop(reason) when no app holds a live lease or one asks for a stop.
 * info: { port, version }. Returns the function that marks the server as stopping (called from the shutdown).
 */
function watch(info, stop) {
  var dir = process.env.SMARTFARM_LEASE_DIR;
  if (!dir) return function () {};
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* exists */ }
  var file = path.join(dir, 'server.json');
  var rec = { pid: process.pid, port: info.port, version: info.version, root: path.resolve(__dirname, '..', '..', '..'),
    started_at: new Date().toISOString(), stopping: false };
  var write = function () { try { fs.writeFileSync(file, JSON.stringify(rec, null, 2)); } catch (e) { console.error('server.json: ' + e.message); } };
  write();
  var empty = 0;
  var timer = setInterval(function () {
    var req = path.join(dir, 'stop.request');
    if (fs.existsSync(req)) {
      var why = '';
      try { why = fs.readFileSync(req, 'utf8').trim(); fs.unlinkSync(req); } catch (e) { /* taken */ }
      return stop(why || 'requested by a SmartFarm app');
    }
    var leases = live(dir, Date.now());
    // two checks in a row without a lease: an app that is just being replaced (restart) has time to take its new lease
    empty = leases.length ? 0 : empty + 1;
    if (empty >= 2) stop('no SmartFarm app is open on this computer');
  }, CHECK_MS);
  timer.unref();
  // the shutdown: the record says "stopping" until the process ends, then goes away
  process.on('exit', function () {
    try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.unlinkSync(file); } catch (e) { /* gone */ }
  });
  return function () { clearInterval(timer); rec.stopping = true; write(); };
}

module.exports = { watch: watch, live: live, alive: alive, FRESH_MS: FRESH_MS };
