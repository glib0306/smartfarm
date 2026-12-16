// MQTT on the farm LAN (roadmap R3): the server's one connection to a broker, and optionally the built-in broker.
//   Settings (server console, Hardware > MQTT; sys_settings):
//     hw.mqtt_url          broker the server connects to, mqtt://host:1883 (empty: MQTT off)
//     hw.mqtt_user / hw.mqtt_password   its credentials (the password is never sent back to a screen)
//     hw.mqtt_broker       1 = run the built-in broker in the server process, 0 = off (use an external one, e.g. Mosquitto)
//     hw.mqtt_broker_port  its port (1883); devices then sign in with hw.mqtt_user / hw.mqtt_password
//     hw.mqtt_broker_tls   1 = the built-in broker speaks MQTT over TLS only, with the farm certificate of HTTPS (HTTPS_PFX);
//                          devices trust it by the fingerprint the console shows (port 8883 is usual)
//     hw.mqtt_fingerprint  SHA-256 fingerprint of the broker certificate the server trusts at an mqtts:// address; empty:
//                          the usual certificate check, or the built-in broker's own certificate when the address is this computer
//   Devices with interface "mqtt" in the device register publish their readings to their topic (conn_config topic=...,
//   default smartfarm/<device ID>/readings) as JSON: {"temperature": 21.5, "humidity": 60} or
//   [{"metric": "temperature", "value": 21.5, "measured_at": "2026-12-15 10:00:00"}]. The readings go to the device's CPS
//   sensor through the normal intake (quality checks, alarms), as if the device had posted them to /api/cps/ingest.
//   An ACS controller on MQTT gets commands on cmd_topic (default smartfarm/<device ID>/cmd/<point tag>) and confirms the
//   value it has set on state_topic (default smartfarm/<device ID>/state/<point tag>); that answer is the feedback.
var db = require('../core/db');
var settings = require('../core/settings');
var mqtt = require('./mqtt');

/** the farm certificate of HTTPS (HTTPS_PFX with its passphrase), or null */
function farmCertificate() {
  var config = require('../core/config');
  if (!config.tls) return null;
  var fs = require('fs');
  var pass = config.tls.passphrase;
  if (pass === null && fs.existsSync(config.tls.pfx + '.pass')) pass = fs.readFileSync(config.tls.pfx + '.pass', 'utf8').trim();
  return { pfx: fs.readFileSync(config.tls.pfx), passphrase: pass || undefined };
}

var state = {
  url: null, connected: false, last_error: null, broker: null, subscriptions: [], messages: 0, readings: 0, rejected: 0,
  last_message_at: null, last_reject: null, started: false
};
var client = null;
var broker = null;
var byTopic = {};      // topic -> device row
var waiters = [];      // { topic, resolve, timer }
var refreshTimer = null;
var seen = {};          // device id -> { topic, messages, last_at, sample } of unregistered devices
var MAX_SEEN = 200;
var WILDCARD = 'smartfarm/+/readings';

function conf(text) {
  var out = {};
  String(text || '').split(/\r?\n/).forEach(function (l) { var i = l.indexOf('='); if (i > 0) out[l.slice(0, i).trim()] = l.slice(i + 1).trim(); });
  return out;
}
function readingsTopic(d) { return conf(d.conn_config).topic || 'smartfarm/' + d.device_no + '/readings'; }
function cmdTopic(d, tag) { return (conf(d.conn_config).cmd_topic || 'smartfarm/' + d.device_no + '/cmd') + '/' + tag; }
function stateTopic(d, tag) { return (conf(d.conn_config).state_topic || 'smartfarm/' + d.device_no + '/state') + '/' + tag; }

/** JSON payload -> [{ metric, value, measured_at }] */
function parseReadings(buf) {
  var j = JSON.parse(buf.toString('utf8'));
  if (Array.isArray(j)) return j;
  if (j && typeof j === 'object') {
    var at = j.measured_at || j.ts || null;
    return Object.keys(j).filter(function (k) { return ['measured_at', 'ts'].indexOf(k) < 0; }).map(function (k) { return { metric: k, value: j[k], measured_at: at }; });
  }
  throw new Error('the payload is neither an object nor a list');
}

async function onMessage(topic, payload) {
  if (require('../core/maintenance').on) return; // a database restore is running: nothing is written
  state.messages++;
  state.last_message_at = new Date().toISOString();
  for (var i = waiters.length - 1; i >= 0; i--) {
    if (waiters[i].topic === topic) { var w = waiters.splice(i, 1)[0]; clearTimeout(w.timer); w.resolve(payload.toString('utf8')); }
  }
  var d = byTopic[topic];
  if (!d) {
    // a device that is not registered (or has no sensor yet): remembered for discovery
    var m = /^smartfarm\/([^/]+)\/readings$/.exec(topic);
    if (m) {
      var s0 = seen[m[1]] || (seen[m[1]] = { device_id: m[1], topic: topic, messages: 0 });
      s0.messages++;
      s0.last_at = new Date().toISOString();
      s0.sample = payload.toString('utf8').slice(0, 120);
      var ids = Object.keys(seen);
      if (ids.length > MAX_SEEN) delete seen[ids.sort(function (a, b) { return seen[a].last_at < seen[b].last_at ? -1 : 1; })[0]];
    }
    return;
  }
  var devices = require('./devices');
  try {
    if (!d.sensor_id) throw new Error('device ' + d.device_no + ' has no CPS sensor to take its readings');
    var list = parseReadings(payload);
    var ingest = require('../cps/lib/ingest');
    var s = await db.one('SELECT * FROM cps_sensors WHERE id = ?', [d.sensor_id]);
    if (!s) throw new Error('the CPS sensor of device ' + d.device_no + ' no longer exists');
    var r = await ingest.ingest(s, list, { source: 'device' });
    state.readings += list.length;
    await db.query("UPDATE iot_devices SET last_seen_at = NOW(), comm_state = 'online' WHERE id = ?", [d.id]);
    return r;
  } catch (e) {
    state.rejected++;
    state.last_reject = { topic: topic, device_no: d.device_no, error: e.message, at: new Date().toISOString() };
    try { await devices.log(d.id, 'rejected', ('MQTT ' + topic + ': ' + e.message).slice(0, 255)); } catch (le) { /* logging only */ }
  }
}

/**
 * Maps the readings topic of every MQTT device in the register to its device. One subscription to smartfarm/+/readings
 * covers the default topics (and lets discovery see devices not registered yet); a device with a topic of its own outside
 * that pattern gets a subscription of its own. No topic is covered twice, so no message is taken in twice.
 */
async function refresh() {
  if (!client) return;
  var rows = await db.query("SELECT * FROM iot_devices WHERE interface = 'mqtt' AND status <> 'retired' AND sensor_id IS NOT NULL");
  var next = {};
  rows.forEach(function (d) { next[readingsTopic(d)] = d; });
  byTopic = next;
  var want = [WILDCARD].concat(Object.keys(next).filter(function (t) { return !mqtt.matches(WILDCARD, t); }));
  var had = state.subscriptions;
  for (var i = 0; i < had.length; i++) if (want.indexOf(had[i]) < 0) await client.unsubscribe(had[i]).catch(function () { /* gone anyway */ });
  for (var j = 0; j < want.length; j++) if (had.indexOf(want[j]) < 0) await client.subscribe(want[j], 1).catch(function (e) { state.last_error = e.message; });
  state.subscriptions = want;
  state.devices = Object.keys(next).length;
}

/** devices seen on smartfarm/<id>/readings that are not registered as MQTT devices with a sensor (for discovery) */
function seenDevices() {
  return Object.keys(seen).filter(function (id) { return !byTopic['smartfarm/' + id + '/readings']; }).map(function (id) { return seen[id]; });
}

/** (re)starts the broker and the connection from the settings */
async function startNow() {
  await stopNow();
  state.started = true;
  var url = (await settings.get('hw.mqtt_url', '')).trim();
  var user = await settings.get('hw.mqtt_user', '');
  var pass = await settings.get('hw.mqtt_password', '');
  if (String(await settings.get('hw.mqtt_broker', '0')) === '1') {
    var port = Number(await settings.get('hw.mqtt_broker_port', '1883')) || 1883;
    var secure = String(await settings.get('hw.mqtt_broker_tls', '0')) === '1';
    var cert = null;
    try { cert = secure ? farmCertificate() : null; } catch (e) { state.broker = { port: port, tls: true, error: 'the farm certificate cannot be read: ' + e.message }; }
    if (secure && !cert && !state.broker) state.broker = { port: port, tls: true, error: 'TLS needs the farm certificate: start the server with HTTPS_PFX (server/tools/make-cert.js)' };
    if (!state.broker) {
      try {
        broker = mqtt.createBroker({ port: port, tls: cert, auth: user ? function (u, p) { return u === user && p === pass; } : null });
        await broker.ready;
        state.broker = { port: port, tls: secure };
      } catch (e) {
        state.broker = { port: port, tls: secure, error: e.code === 'EADDRINUSE' ? 'port ' + port + ' is already in use' : e.message };
        broker = null;
      }
    }
  }
  if (!url) { state.url = null; return state; }
  state.url = url.replace(/\/\/[^@/]*@/, '//');
  var fingerprint = (await settings.get('hw.mqtt_fingerprint', '')).trim();
  var target = mqtt.parseUrl(url);
  // the built-in broker on this computer: its own certificate is the one to trust
  if (!fingerprint && target && target.tls && broker && /^(127\.0\.0\.1|localhost|::1)$/i.test(target.host)) fingerprint = broker.stats().tls_fingerprint || '';
  state.tls = target && target.tls ? (fingerprint ? 'fingerprint' : 'certificate check') : null;
  client = mqtt.connect(url, { username: user || undefined, password: pass || undefined, clientId: 'smartfarm-server-' + process.pid, fingerprint: fingerprint || undefined });
  client.on('connect', function () { state.connected = true; state.last_error = null; });
  client.on('close', function () { state.connected = false; });
  client.on('error', function (e) { state.last_error = e.message; });
  client.on('message', function (t, p) { onMessage(t, p).catch(function (e) { state.last_error = e.message; }); });
  await refresh();
  refreshTimer = setInterval(function () { refresh().catch(function (e) { state.last_error = e.message; }); }, 60000);
  if (refreshTimer.unref) refreshTimer.unref();
  return state;
}

async function stopNow() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  if (client) client.end();
  client = null;
  byTopic = {};
  seen = {};
  state.connected = false;
  state.subscriptions = [];
  if (broker) await broker.close();
  broker = null;
  state.broker = null;
}

/** writes an ACS output over MQTT and waits for the device's confirmation; returns the confirmed value */
async function writePoint(device, point, value, timeoutMs) {
  if (!client || !client.connected) throw new Error('MQTT: the server is not connected to a broker' + (state.last_error ? ' (' + state.last_error + ')' : ''));
  var st = stateTopic(device, point.tag);
  var answer = new Promise(function (resolve) {
    var w = { topic: st, resolve: resolve, timer: setTimeout(function () { waiters.splice(waiters.indexOf(w), 1); resolve(null); }, timeoutMs || 5000) };
    waiters.push(w);
  });
  await client.subscribe(st, 1);
  await client.publish(cmdTopic(device, point.tag), String(value), { qos: 1 });
  var got = await answer;
  client.unsubscribe(st).catch(function () { /* not needed any more */ });
  if (got === null) throw new Error(device.device_no + ' did not confirm ' + point.tag + ' on ' + st + ' (timeout)');
  var v = Number(got);
  if (!isFinite(v)) throw new Error(device.device_no + ' answered "' + got.slice(0, 40) + '" on ' + st);
  return v;
}

/** connection test of an MQTT device: the broker connection and when the device last sent */
async function test(device) {
  if (!client) return { ok: false, detail: 'MQTT is not set up on this server (server console, Hardware > MQTT)' };
  if (!client.connected) return { ok: false, detail: 'The server is not connected to the MQTT broker ' + state.url + (state.last_error ? ': ' + state.last_error : '') };
  var age = device.last_seen_at ? Math.round((Date.now() - new Date(String(device.last_seen_at).replace(' ', 'T')).getTime()) / 1000) : null;
  var topic = readingsTopic(device);
  if (age === null) return { ok: false, detail: 'Connected to ' + state.url + ', subscribed to ' + topic + '; nothing received from the device yet' };
  var ok = age <= Math.max(60, (device.poll_s || 60) * 2);
  return { ok: ok, detail: 'Connected to ' + state.url + '; last message on ' + topic + ' ' + age + ' s ago' + (ok ? '' : ' (late)') };
}

function status() {
  return Object.assign({}, state, { broker: state.broker ? Object.assign({}, state.broker, broker ? broker.stats() : {}) : null });
}

// start and stop one at a time: two saves in quick succession must not leave two brokers or two connections
var queue = Promise.resolve();
function serial(fn) { var run = queue.then(fn); queue = run.catch(function () { /* the next one runs anyway */ }); return run; }
function start() { return serial(startNow); }
function stop() { return serial(stopNow); }

module.exports = { start: start, stop: stop, refresh: refresh, seenDevices: seenDevices, writePoint: writePoint, test: test, status: status, parseReadings: parseReadings,
  readingsTopic: readingsTopic, cmdTopic: cmdTopic, stateTopic: stateTopic };
