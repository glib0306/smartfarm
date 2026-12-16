// The server's way to the hardware (SAD 3.3, 10.1, roadmap R3). Routes, the CPS simulator and the server console use this
// module instead of the hardware modules themselves, so they work the same whether the hardware runs:
//   in its own process   (default; hardware/service.js, forked by start()): calls go over IPC, state comes from the
//                         snapshot the service sends every second and after each call;
//   in this process      (HW_PROCESS=0, or nothing started, e.g. HW_JOBS=0 and the tests): calls go to the modules here.
// A service that exits unexpectedly is started again after a pause (2 s, doubling up to 60 s); meanwhile calls are refused
// with 503 and the console shows the restart. Maintenance (a restore) and saved settings are passed on to the service.
var path = require('path');
var childProcess = require('child_process');
var realtime = require('../realtime');
var maintenance = require('../core/maintenance');
var settings = require('../core/settings');

var CALL_TIMEOUT_MS = 60000;
var mode = 'local';        // 'local' | 'process'
var child = null;
var ready = false;
var stopping = false;
var seq = 0;
var waiting = {};          // id -> { resolve, reject, timer }
var snap = null;           // last snapshot of the service
var info = { started_at: null, restarts: 0, last_exit: null, pid: null, backoff_ms: 2000 };

function local(name) { return require('./' + name); }
function plain(o) {
  var out = {};
  Object.keys(o || {}).forEach(function (k) { if (k !== 'timer' && typeof o[k] !== 'function') out[k] = o[k]; });
  return out;
}
function fail(status, msg) { var e = new Error(msg); e.status = status; return e; }

function call(fn, args) {
  if (!child || !ready) return Promise.reject(fail(503, 'The hardware service is ' + (stopping ? 'stopping' : 'restarting') + '; try again in a moment'));
  return new Promise(function (resolve, reject) {
    var id = ++seq;
    var timer = setTimeout(function () { delete waiting[id]; reject(fail(504, 'The hardware service did not answer (' + fn + ')')); }, CALL_TIMEOUT_MS);
    waiting[id] = { resolve: resolve, reject: reject, timer: timer };
    child.send({ t: 'call', id: id, fn: fn, args: args || [] });
  });
}

function answered(m) {
  var w = waiting[m.id];
  if (!w) return;
  delete waiting[m.id];
  clearTimeout(w.timer);
  if (m.ok) return w.resolve(m.value);
  var e;
  if (m.error.refusal) e = new (local('acs').Refusal)(m.error.message, m.error.refusal); // routes test `instanceof acs.Refusal`
  else e = new Error(m.error.message);
  if (m.error.status) e.status = m.error.status;
  if (m.error.code) e.code = m.error.code;
  w.reject(e);
}

function spawn() {
  info.started_at = new Date().toISOString();
  ready = false;
  child = childProcess.fork(path.join(__dirname, 'service.js'), [], { env: process.env, stdio: 'inherit' });
  info.pid = child.pid;
  child.on('message', function (m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'result') answered(m);
    else if (m.t === 'publish') realtime.publish(m.channel, m.event, m.data);
    else if (m.t === 'snapshot') snap = m;
    else if (m.t === 'ready') {
      ready = true;
      info.backoff_ms = 2000;
      if (maintenance.on) child.send({ t: 'maintenance', on: true, reason: maintenance.reason });
    }
  });
  child.on('exit', function (code, signal) {
    var was = child;
    child = null;
    ready = false;
    Object.keys(waiting).forEach(function (id) { clearTimeout(waiting[id].timer); waiting[id].reject(fail(503, 'The hardware service stopped')); delete waiting[id]; });
    info.last_exit = { at: new Date().toISOString(), code: code, signal: signal };
    if (stopping || !was) return;
    info.restarts++;
    var wait = info.backoff_ms;
    info.backoff_ms = Math.min(60000, info.backoff_ms * 2);
    console.error('Hardware service exited (' + (signal || 'code ' + code) + '); starting it again in ' + wait / 1000 + ' s');
    realtime.publish('system.alerts', 'hardware-service', { level: 'alarm', message: 'The hardware service stopped (' + (signal || 'code ' + code) + '); restarting in ' + wait / 1000 + ' s' });
    setTimeout(function () { if (!stopping) spawn(); }, wait).unref();
  });
}

/** Starts the hardware: in its own process unless HW_PROCESS=0 */
function start() {
  if (process.env.HW_PROCESS === '0') {
    mode = 'local';
    local('devices').start();
    local('acs').start();
    local('poller').start();
    local('mqttHub').start().catch(function (e) { console.error('MQTT:', e.message); });
    local('wsHub').start();
    return;
  }
  mode = 'process';
  spawn();
  maintenance.onChange(function () {
    // the reason is set just after the flag: pass both on together
    setImmediate(function () { if (child && ready) child.send({ t: 'maintenance', on: maintenance.on, reason: maintenance.reason }); });
  });
  settings.onSaved(function () { if (child && ready) child.send({ t: 'settings' }); });
}

/** Stops the service process (server shutdown); resolves when it has exited */
function stop() {
  stopping = true;
  if (!child) return Promise.resolve();
  var c = child;
  return new Promise(function (resolve) {
    c.once('exit', function () { resolve(); });
    try { c.send({ t: 'stop' }); } catch (e) { c.kill(); }
    setTimeout(function () { try { c.kill(); } catch (e) { /* gone */ } resolve(); }, 3000).unref();
  });
}

var remote = function () { return mode === 'process'; };

module.exports = {
  start: start,
  stop: stop,
  /** how the hardware runs, for the server console */
  status: function () {
    return { mode: mode, pid: mode === 'process' ? info.pid : process.pid, ready: mode === 'process' ? ready : true, started_at: info.started_at,
      restarts: info.restarts, last_exit: info.last_exit, snapshot_age_ms: snap ? Date.now() - snap.at : null };
  },
  acs: {
    command: function (o) { return remote() ? call('acs.command', [o]) : local('acs').command(o); },
    estop: function (c, u, r) { return remote() ? call('acs.estop', [c, u, r]) : local('acs').estop(c, u, r); },
    reset: function (c, u, r) { return remote() ? call('acs.reset', [c, u, r]) : local('acs').reset(c, u, r); },
    setMode: function (c, m, u, r) { return remote() ? call('acs.setMode', [c, m, u, r]) : local('acs').setMode(c, m, u, r); },
    setOverride: function (c, p, on, u) { return remote() ? call('acs.setOverride', [c, p, on, u]) : local('acs').setOverride(c, p, on, u); },
    setProfile: function (c, p, u) { return remote() ? call('acs.setProfile', [c, p, u]) : local('acs').setProfile(c, p, u); },
    load: function () { return remote() ? call('acs.load', []) : local('acs').load(); },
    /** control loop state (running, ticks, last tick ...) */
    state: function () { return remote() ? (snap ? snap.acs : { running: false }) : plain(local('acs').state); },
    /** effect of the greenhouse outputs on the simulated climate, or null */
    greenhouseEffect: function (id) { return remote() ? (snap && snap.greenhouse[id]) || null : local('acs').greenhouseEffect(id); },
    Refusal: local('acs').Refusal
  },
  devices: {
    test: function (id, u) { return remote() ? call('devices.test', [id, u]) : local('devices').test(id, u); },
    restart: function (id, u) { return remote() ? call('devices.restart', [id, u]) : local('devices').restart(id, u); },
    snapshot: function (id) { return remote() ? call('devices.snapshot', [id]) : local('devices').snapshot(id); },
    state: function () { return remote() ? (snap ? snap.devices : { running: false }) : plain(local('devices').state); }
  },
  mqtt: {
    restart: function () { return remote() ? call('mqtt.restart', []) : local('mqttHub').start(); },
    status: function () { return remote() ? call('mqtt.status', []) : Promise.resolve(local('mqttHub').status()); }
  },
  ws: {
    status: function () { return remote() ? call('ws.status', []) : Promise.resolve(local('wsHub').status()); },
    refresh: function () { return remote() ? call('ws.refresh', []) : local('wsHub').refresh().then(function () { return local('wsHub').status(); }); }
  },
  poller: { state: function () { return remote() ? (snap ? snap.poller : { running: false }) : plain(local('poller').state); } },
  discover: function (o) { return remote() ? call('discover', [o]) : local('discovery').discover(o); }
};
