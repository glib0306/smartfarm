// Reads the measurements of real Modbus devices (TCP, or RTU through a serial gateway) into their CPS sensor (roadmap R3).
// A device takes part when it is not simulated (or has driver=real), has a CPS sensor, and its connection settings map
// metrics to registers, one line each:
//   point.<metric>=<holding|input|coil>:<address>[:<u16|s16|u32|s32|f32>][*<scale>][+<offset>]
//   e.g. point.temperature=input:0:s16*0.1     point.humidity=input:1*0.1     point.rainfall=holding:10:f32
// Every poll_s seconds the points are read and posted through the CPS intake (quality checks, alarms), like a device post.
// A read error marks the device late and is written to the communication log; the device watchdog does the rest.
// HTTP devices whose connection settings name a readings URL (path= or url=) are read the same way (hardware/httpDevice.js).
var db = require('../core/db');
var maintenance = require('../core/maintenance');

var TICK_MS = 2000;
var state = { running: false, devices: 0, polls: 0, readings: 0, errors: 0, last_error: null, timer: null };
var lastPoll = {};  // device id -> ms
var busy = {};

/** "input:0:s16*0.1+2" -> { table, address, type, scale, offset } or throws */
function parsePoint(spec) {
  var m = /^(holding|input|coil):(\d{1,5})(?::(u16|s16|u32|s32|f32))?(?:\*(-?[\d.]+(?:e-?\d+)?))?(?:\+(-?[\d.]+))?$/i.exec(String(spec).replace(/\s+/g, ''));
  if (!m || Number(m[2]) > 65535) throw new Error('point "' + spec + '": use holding|input|coil:<address>[:type][*scale][+offset]');
  return { table: m[1].toLowerCase(), address: Number(m[2]), type: (m[3] || 'u16').toLowerCase(), scale: m[4] === undefined ? 1 : Number(m[4]), offset: m[5] === undefined ? 0 : Number(m[5]) };
}
/** the point map of a device: [{ metric, ...point }] */
function pointsOf(confObj) {
  return Object.keys(confObj).filter(function (k) { return /^point\.[a-z_][a-z0-9_]{0,19}$/i.test(k); }).map(function (k) {
    return Object.assign({ metric: k.slice(6) }, parsePoint(confObj[k]));
  });
}

/** reads every point of a device: [{ metric, value }] */
async function readPoints(device) {
  if (device.interface === 'http') return (await require('./httpDevice').read(device, 5000)).list;
  var drivers = require('./drivers');
  var modbus = require('./modbus');
  var m = modbus.master(drivers.linkOf(device, 2500));
  var pts = pointsOf(drivers.conf(device.conn_config));
  var out = [];
  for (var i = 0; i < pts.length; i++) {
    var p = pts[i];
    var raw;
    if (p.table === 'coil') raw = (await m.readCoils(p.address, 1)).values[0];
    else {
      var r = p.table === 'input' ? await m.readInput(p.address, modbus.widthOf(p.type)) : await m.readHolding(p.address, modbus.widthOf(p.type));
      raw = modbus.decode(r.values, p.type);
    }
    out.push({ metric: p.metric, value: Math.round((raw * p.scale + p.offset) * 10000) / 10000 });
  }
  return out;
}

async function pollOne(d) {
  var devices = require('./devices');
  var ingest = require('../cps/lib/ingest');
  try {
    var list = await readPoints(d);
    var s = await db.one('SELECT * FROM cps_sensors WHERE id = ?', [d.sensor_id]);
    if (!s) throw new Error('the CPS sensor of this device no longer exists');
    await ingest.ingest(s, list, { source: 'device' });
    state.polls++;
    state.readings += list.length;
    await db.query("UPDATE iot_devices SET last_seen_at = NOW(), comm_state = 'online' WHERE id = ?", [d.id]);
  } catch (e) {
    state.errors++;
    state.last_error = d.device_no + ': ' + e.message;
    await devices.log(d.id, 'read_failed', String(e.message).slice(0, 255));
    if (d.comm_state === 'online') await db.query("UPDATE iot_devices SET comm_state = 'late' WHERE id = ?", [d.id]);
  }
}

/** one round; rows: these devices only (a test with devices the running server must not see), else the register */
async function tick(given) {
  if (maintenance.on) return;
  var rows = given || await db.query("SELECT * FROM iot_devices WHERE status = 'active' AND sensor_id IS NOT NULL AND (" +
    "(interface IN ('modbus_tcp', 'modbus_rtu') AND conn_config LIKE '%point.%') OR (interface = 'http' AND (conn_config LIKE '%path=%' OR conn_config LIKE '%url=%')))");
  var devices = require('./devices');
  rows = rows.filter(devices.usesRealDriver);
  state.devices = rows.length;
  var now = Date.now();
  await Promise.all(rows.filter(function (d) { return !busy[d.id] && now - (lastPoll[d.id] || 0) >= Math.max(5, d.poll_s || 60) * 1000; }).map(function (d) {
    busy[d.id] = true;
    lastPoll[d.id] = now;
    return pollOne(d).then(function () { delete busy[d.id]; }, function () { delete busy[d.id]; });
  }));
}

function start() {
  if (state.running) return;
  state.running = true;
  state.timer = setInterval(function () { tick().catch(function (e) { state.last_error = e.message; }); }, TICK_MS);
  if (state.timer.unref) state.timer.unref();
}
function stop() { if (state.timer) clearInterval(state.timer); state.timer = null; state.running = false; }

module.exports = { start: start, stop: stop, tick: tick, readPoints: readPoints, pointsOf: pointsOf, parsePoint: parsePoint, state: state,
  reset: function () { lastPoll = {}; } };
