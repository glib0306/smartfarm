// WebSocket devices (roadmap R3): devices and gateways that stream their measurements as JSON messages over a WebSocket.
// The hub keeps one connection to each such device and passes every message through the CPS intake (quality checks,
// alarms), as if the device had posted it. It runs in the hardware service process next to the MQTT hub.
// A device takes part when it is real (or driver=real), active, has a CPS sensor and its connection settings name the
// WebSocket URL, one per line (iot_devices.conn_config):
//   path=/stream                on the device's address (host[:port], port 80), or
//   url=ws://10.20.2.30:8080/live   the full URL (ws or wss)
//   fingerprint=AB:CD:...       wss with the device's own certificate: trusted by its SHA-256 fingerprint
//   header.<Name>=<value>       extra headers of the opening request, e.g. header.Authorization=Bearer abc
//   subscribe=<text>            sent once after the connection opens (devices that wait for a subscription)
//   json.<metric>=<path>[*scale][+offset], time=<path>   as for HTTP devices (hardware/httpDevice.js); without json.*
//                               lines a message has one of the MQTT formats
// At most one message a second per device is stored; faster ones are counted as skipped. A lost connection is logged,
// the device marked late, and the hub connects again after 1 s, doubling up to 60 s.
var WebSocket = require('ws');
var db = require('../core/db');
var maintenance = require('../core/maintenance');

var REFRESH_MS = 30000;
var state = { running: false, devices: 0, open: 0, messages: 0, readings: 0, skipped: 0, rejected: 0, last_error: null, last_message_at: null };
var conns = {};      // device id -> { device, url, key, ws, open, delay, timer, lastStored, lastMessageAt, closed }
var refreshTimer = null;
var fixed = null;     // the device rows given to start() (tests), instead of the active devices of the register

function conf(device) { return require('./drivers').conf(device.conn_config); }

/** the WebSocket URL of a device, or null when it does not stream to the server this way */
function urlOf(device) {
  var c = conf(device);
  if (c.url) return /^wss?:\/\//i.test(c.url) ? c.url : null;
  if (!c.path) return null;
  var hp = require('./drivers').hostPort(device.address, 80);
  if (!hp) return null;
  return 'ws://' + hp.host + ':' + hp.port + (c.path.charAt(0) === '/' ? '' : '/') + c.path;
}

/** opens a connection: resolves the WebSocket once open (and its certificate checked), rejects on failure */
function open(device, timeoutMs) {
  var u = urlOf(device);
  if (!u) return Promise.reject(new Error('no WebSocket URL: set path=/... (on the device\'s address) or url=ws(s)://... in the connection settings'));
  var c = conf(device);
  var headers = {};
  Object.keys(c).forEach(function (k) { if (/^header\.[A-Za-z0-9-]{1,40}$/.test(k)) headers[k.slice(7)] = c[k]; });
  if (c.fingerprint && !/^wss:/i.test(u)) return Promise.reject(new Error('fingerprint= needs a wss:// address'));
  return new Promise(function (resolve, reject) {
    // with a fingerprint the certificate is checked in the TLS handshake, before the opening request and its headers go out
    var ws = new WebSocket(u, { headers: headers, handshakeTimeout: timeoutMs || 5000, maxPayload: 256 * 1024,
      agent: c.fingerprint ? require('./httpDevice').pinnedAgent(c.fingerprint) : undefined });
    var done = false;
    // messages that arrive before the caller listens (a device may send at once) are kept for it: take(ws, fn)
    ws.early = [];
    ws.on('message', function (m) { if (ws.early) ws.early.push(m); });
    ws.on('open', function () {
      if (c.subscribe) ws.send(c.subscribe);
      done = true;
      resolve(ws);
    });
    ws.on('error', function (e) {
      if (done) return;
      done = true;
      reject(new Error(e.code === 'ECONNREFUSED' ? u.replace(/^wss?:\/\//, '').split('/')[0] + ' refused the connection' : e.message));
    });
    ws.on('unexpected-response', function (req, res) {
      if (done) return;
      done = true;
      req.abort();
      reject(new Error('HTTP ' + res.statusCode + ' instead of a WebSocket from ' + u));
    });
  });
}

/** hands the messages of a connection to fn: the ones kept since it opened, then each new one */
function take(ws, fn) {
  var kept = ws.early || [];
  ws.early = null;
  kept.forEach(fn);
  ws.on('message', fn);
}

/** one message -> readings through the CPS intake; returns the number stored, 0 when skipped */
async function onMessage(cn, data) {
  if (maintenance.on) { state.skipped++; return 0; } // a database restore is running: nothing is written
  state.messages++;
  // the connection works: the next loss is logged again and retried after 1 s
  cn.delay = 1000;
  cn.lastError = null;
  cn.lastMessageAt = Date.now();
  state.last_message_at = new Date().toISOString();
  if (cn.lastStored && Date.now() - cn.lastStored < 1000) { state.skipped++; return 0; }
  cn.lastStored = Date.now();
  var devices = require('./devices');
  try {
    var j = JSON.parse(String(data));
    var list = require('./httpDevice').readingsFrom(cn.device, j);
    var s = await db.one('SELECT * FROM cps_sensors WHERE id = ?', [cn.device.sensor_id]);
    if (!s) throw new Error('the CPS sensor of this device no longer exists');
    await require('../cps/lib/ingest').ingest(s, list, { source: 'device' });
    state.readings += list.length;
    await db.query("UPDATE iot_devices SET last_seen_at = NOW(), comm_state = 'online' WHERE id = ?", [cn.device.id]);
    return list.length;
  } catch (e) {
    state.rejected++;
    state.last_error = cn.device.device_no + ': ' + e.message;
    await devices.log(cn.device.id, 'rejected', String(e.message).slice(0, 255)).catch(function () { /* logged next time */ });
    return 0;
  }
}

function connect(cn) {
  if (cn.closed) return;
  open(cn.device, 5000).then(function (ws) {
    if (cn.closed) { ws.terminate(); return; }
    cn.ws = ws;
    cn.open = true;
    // delay and lastError stay until a message arrives: a device that accepts and drops the connection at once is not
    // retried every second, nor logged each time
    take(ws, function (m) { onMessage(cn, m).catch(function (e) { state.last_error = e.message; }); });
    ws.on('close', function () { cn.open = false; cn.ws = null; lost(cn, 'the device closed the connection'); });
    ws.on('error', function (e) { cn.lastError = e.message; });
  }, function (e) { lost(cn, e.message); });
}

/** a failed or lost connection: logged once per failure, the device marked late, another try later */
function lost(cn, why) {
  if (cn.closed) return;
  state.last_error = cn.device.device_no + ': ' + why;
  if (cn.lastError !== why) {
    cn.lastError = why;
    require('./devices').log(cn.device.id, 'read_failed', String(why).slice(0, 255)).catch(function () { /* next time */ });
    db.query("UPDATE iot_devices SET comm_state = 'late' WHERE id = ? AND comm_state = 'online'", [cn.device.id]).catch(function () { /* next time */ });
  }
  cn.timer = setTimeout(function () { connect(cn); }, cn.delay);
  if (cn.timer.unref) cn.timer.unref();
  cn.delay = Math.min(60000, cn.delay * 2);
}

function close(cn) {
  cn.closed = true;
  if (cn.timer) clearTimeout(cn.timer);
  if (cn.ws) cn.ws.terminate();
}

/** the devices to stream from: connections opened, changed or closed */
async function refresh() {
  if (maintenance.on) return;
  var devices = require('./devices');
  var rows = fixed || await db.query("SELECT * FROM iot_devices WHERE interface = 'websocket' AND status = 'active' AND sensor_id IS NOT NULL " +
    "AND (conn_config LIKE '%path=%' OR conn_config LIKE '%url=%')");
  rows = rows.filter(function (d) { return devices.usesRealDriver(d) && urlOf(d); });
  var want = {};
  rows.forEach(function (d) {
    var key = urlOf(d) + '\n' + d.conn_config + '\n' + d.sensor_id;
    want[d.id] = true;
    var cn = conns[d.id];
    if (cn && cn.key === key) { cn.device = d; return; }
    if (cn) close(cn);
    cn = conns[d.id] = { device: d, url: urlOf(d), key: key, ws: null, open: false, delay: 1000, timer: null, lastStored: 0, lastMessageAt: null, lastError: null, closed: false };
    connect(cn);
  });
  Object.keys(conns).forEach(function (id) { if (!want[id]) { close(conns[id]); delete conns[id]; } });
  state.devices = rows.length;
}

/** starts the hub; rows: these devices only (a test with devices the running server must not see), else the register */
function start(rows) {
  if (state.running) return Promise.resolve(status());
  state.running = true;
  fixed = rows || null;
  refreshTimer = setInterval(function () { refresh().catch(function (e) { state.last_error = e.message; }); }, REFRESH_MS);
  if (refreshTimer.unref) refreshTimer.unref();
  return refresh().catch(function (e) { state.last_error = e.message; }).then(status);
}

function stop() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  Object.keys(conns).forEach(function (id) { close(conns[id]); });
  conns = {};
  fixed = null;
  state.running = false;
  state.devices = 0;
}

function status() {
  var list = Object.keys(conns).map(function (id) {
    var cn = conns[id];
    return { device_no: cn.device.device_no, url: cn.url, open: cn.open, last_message_at: cn.lastMessageAt ? new Date(cn.lastMessageAt).toISOString() : null,
      last_error: cn.open ? null : cn.lastError };
  });
  return Object.assign({}, state, { open: list.filter(function (x) { return x.open; }).length, connections: list });
}

/** connection test: the hub's connection when it has one, else a connection of its own that waits for one message */
async function test(device, timeoutMs) {
  var cn = conns[device.id];
  if (cn && cn.open) {
    var age = cn.lastMessageAt ? Math.round((Date.now() - cn.lastMessageAt) / 1000) : null;
    return { ok: age !== null, detail: 'Connected to ' + cn.url + (age === null ? '; no message received yet' : '; last message ' + age + ' s ago') };
  }
  var t0 = Date.now();
  var ws;
  try { ws = await open(device, timeoutMs); } catch (e) { return { ok: false, detail: e.message }; }
  var msg = await new Promise(function (resolve) {
    var t = setTimeout(function () { resolve(null); }, timeoutMs || 5000);
    take(ws, function (m) { clearTimeout(t); resolve(String(m)); });
  });
  ws.terminate();
  if (msg === null) return { ok: false, detail: 'Connected to ' + urlOf(device) + ', but no message within ' + Math.round((timeoutMs || 5000) / 1000) + ' s' };
  try {
    var list = require('./httpDevice').readingsFrom(device, JSON.parse(msg));
    return { ok: true, latency_ms: Date.now() - t0, detail: 'WebSocket ' + urlOf(device) + ': ' + list.length + ' readings (' +
      list.slice(0, 4).map(function (x) { return x.metric + ' ' + x.value; }).join(', ') + (list.length > 4 ? ', ...' : '') + ')' };
  } catch (e) { return { ok: false, detail: 'Connected to ' + urlOf(device) + ', but the message cannot be read: ' + e.message }; }
}

module.exports = { start: start, stop: stop, refresh: refresh, status: status, test: test, urlOf: urlOf };
