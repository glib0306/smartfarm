// Hardware service process (SAD 3.3, 10.1, roadmap R3): the device watchdog, the ACS control loop, the Modbus poller and
// the MQTT and WebSocket hubs run here, in a process of their own started by the server (hardware/client.js), so their timing does not
// share an event loop with reports and screens, and a fault in a driver cannot stop the API.
//
// Messages from the server:  { t: 'call', id, fn, args }      run one of CALLS, answer { t: 'result', id, ok, value | error }
//                            { t: 'maintenance', on, reason } a restore starts or ends: the loops skip their turn meanwhile
//                            { t: 'settings' }                settings were saved: forget the cached values
//                            { t: 'stop' }                    stop the loops and exit
// Messages to the server:    { t: 'ready' }, { t: 'publish', channel, event, data } (WebSocket), { t: 'snapshot', ... }
// It exits when the server goes away (the IPC channel closes).
var realtime = require('../realtime');
var maintenance = require('../core/maintenance');
var settings = require('../core/settings');
var db = require('../core/db');

function send(m) { if (process.connected) process.send(m); }

// WebSocket clients are connected to the server: what the hardware modules publish goes there
realtime.publish = function (channel, event, data) {
  send({ t: 'publish', channel: channel, event: event, data: data || {} });
  return { channel: channel, event: event, data: data || {} };
};

var devices = require('./devices');
var acs = require('./acs');
var poller = require('./poller');
var mqttHub = require('./mqttHub');
var wsHub = require('./wsHub');

function plain(o) {
  var out = {};
  Object.keys(o || {}).forEach(function (k) { if (k !== 'timer' && typeof o[k] !== 'function') out[k] = o[k]; });
  return out;
}

var CALLS = {
  'acs.command': function (o) { return acs.command(o); },
  'acs.estop': function (c, u, r) { return acs.estop(c, u, r); },
  'acs.reset': function (c, u, r) { return acs.reset(c, u, r); },
  'acs.setMode': function (c, m, u, r) { return acs.setMode(c, m, u, r); },
  'acs.setOverride': function (c, p, on, u) { return acs.setOverride(c, p, on, u); },
  'acs.setProfile': function (c, p, u) { return acs.setProfile(c, p, u); },
  'acs.load': function () { return acs.load().then(function () { return true; }); },
  'devices.test': function (id, u) { return devices.test(id, u); },
  'devices.restart': function (id, u) { return devices.restart(id, u); },
  'devices.snapshot': function (id) { return devices.snapshot(id); },
  'mqtt.restart': function () { return mqttHub.start(); },
  'mqtt.status': function () { return mqttHub.status(); },
  'ws.status': function () { return wsHub.status(); },
  'ws.refresh': function () { return wsHub.refresh().then(function () { return wsHub.status(); }); },
  'discover': function (o) { return require('./discovery').discover(o); },
  'ping': function () { return { pid: process.pid, uptime_s: Math.round(process.uptime()) }; }
};

function snapshot() {
  var gh = {};
  Object.keys(acs.cache.controllers).forEach(function (k) {
    var g = acs.cache.controllers[k].greenhouse_id;
    if (g) gh[g] = acs.greenhouseEffect(g);
  });
  var mqtt = null;
  try { mqtt = mqttHub.status(); } catch (e) { mqtt = null; }
  return { t: 'snapshot', at: Date.now(), pid: process.pid, acs: plain(acs.state), devices: plain(devices.state), poller: plain(poller.state), mqtt: mqtt, greenhouse: gh };
}

process.on('message', function (m) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'call') {
    var fn = CALLS[m.fn];
    Promise.resolve().then(function () {
      if (!fn) throw new Error('hardware service: unknown call ' + m.fn);
      return fn.apply(null, m.args || []);
    }).then(function (value) {
      send({ t: 'result', id: m.id, ok: true, value: value === undefined ? null : value });
      send(snapshot());
    }, function (e) {
      send({ t: 'result', id: m.id, ok: false, error: { message: e.message, refusal: e instanceof acs.Refusal ? e.kind : null, status: e.status || null, code: e.code || null } });
    });
  } else if (m.t === 'maintenance') {
    maintenance.reason = m.reason || null;
    maintenance.on = !!m.on;
  } else if (m.t === 'settings') {
    settings.clear();
  } else if (m.t === 'stop') {
    stop('requested by the server');
  }
});

var stopping = false;
function stop(why) {
  if (stopping) return;
  stopping = true;
  console.log('Hardware service stopping (' + why + ')');
  wsHub.stop();
  Promise.resolve(mqttHub.stop()).catch(function () {}).then(function () {
    db.pool.end(function () { process.exit(0); });
    setTimeout(function () { process.exit(0); }, 2000).unref();
  });
}
process.on('disconnect', function () { stop('the server has gone'); });
process.on('SIGTERM', function () { stop('SIGTERM'); });
process.on('SIGINT', function () { stop('SIGINT'); });

devices.start();
acs.start();
poller.start();
mqttHub.start().catch(function (e) { console.error('MQTT:', e.message); });
wsHub.start();
setInterval(function () { send(snapshot()); }, 1000);
console.log('Hardware service running (process ' + process.pid + ')');
send({ t: 'ready', pid: process.pid });
send(snapshot());
