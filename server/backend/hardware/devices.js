// Device management (SRS 6.4): the communication state of every registered device and its history (NFR-026).
//   - a CPS sensor takes the state the CPS watchdog computed from its readings
//   - an actuator or gateway behind an ACS controller follows that controller
//   - a hardware simulator device sends a heartbeat (except with sim_profile=offline in its configuration)
//   - a device with a real driver (conn_config driver=real, e.g. the Modbus TCP bench unit) is polled through it
// Every change of state, connection test and restart is written to iot_comm_log.
var db = require('../core/db');
var realtime = require('../realtime');
var drivers = require('./drivers');
var maintenance = require('../core/maintenance');

var state = { running: false, timer: null, last_run: null, polled: 0 };
var LOG_KEEP_DAYS = 90;

function fmt(d) {
  var p = function (n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

async function log(deviceId, event, detail, latency, userId) {
  await db.query('INSERT INTO iot_comm_log (device_id, at, event, detail, latency_ms, user_id) VALUES (?, NOW(), ?, ?, ?, ?)',
    [deviceId, event, detail ? String(detail).slice(0, 255) : null, latency === undefined ? null : latency, userId || null]);
}

function stateOf(ageS, pollS) {
  if (ageS === null || ageS === undefined) return 'unknown';
  if (ageS > Math.max(600, 3 * pollS)) return 'offline';
  if (ageS > 1.5 * pollS + 60) return 'late';
  return 'online';
}

function usesRealDriver(d) { return !d.simulated || drivers.conf(d.conn_config).driver === 'real'; }

async function watch() {
  if (maintenance.on) return;
  try {
    var rows = await db.query("SELECT d.*, s.comm_state AS s_state, s.last_seen_at AS s_seen, c.comm_state AS c_state, c.last_seen_at AS c_seen, " +
      'TIMESTAMPDIFF(SECOND, d.last_seen_at, NOW()) AS age_s FROM iot_devices d LEFT JOIN cps_sensors s ON s.id = d.sensor_id ' +
      "LEFT JOIN acs_controllers c ON c.id = d.controller_id WHERE d.status <> 'retired'");
    var now = fmt(new Date());
    for (var i = 0; i < rows.length; i++) {
      var d = rows[i];
      var next = d.comm_state;
      var seen = d.last_seen_at;
      var detail = null;
      if (d.sensor_id) { next = d.s_state || 'unknown'; seen = d.s_seen; }
      else if (d.controller_id) { next = d.c_state || 'unknown'; seen = d.c_seen; } // the controller itself, or an actuator behind it
      else if (usesRealDriver(d)) {
        var due = d.age_s === null || d.age_s >= d.poll_s || d.comm_state !== 'online';
        if (!due) continue;
        var r = await drivers.test(d, 2500);
        state.polled++;
        if (r.ok) { seen = now; next = 'online'; } else { next = stateOf(d.age_s, d.poll_s) === 'online' ? 'late' : 'offline'; detail = r.detail; }
      } else if (drivers.conf(d.conn_config).sim_profile === 'offline') {
        next = stateOf(d.age_s, d.poll_s);
        if (next === 'unknown') next = 'offline';
        detail = 'simulator profile: offline';
      } else { seen = now; next = 'online'; }
      if (seen !== d.last_seen_at || next !== d.comm_state) {
        await db.query('UPDATE iot_devices SET comm_state = ?, last_seen_at = ? WHERE id = ?', [next, seen, d.id]);
      }
      if (next !== d.comm_state) {
        await log(d.id, next, detail || ('state ' + d.comm_state + ' -> ' + next));
        realtime.publish('acs.devices', 'device-state', { device_id: d.id, device_no: d.device_no, comm_state: next, previous: d.comm_state });
      }
    }
    await db.query('DELETE FROM iot_comm_log WHERE at < NOW() - INTERVAL ' + LOG_KEEP_DAYS + ' DAY');
    state.last_run = now;
  } catch (e) {
    console.error('Device watchdog:', e.message);
  }
}

/** connection test (Test Connection); the result is logged */
async function test(id, userId) {
  var d = await db.one('SELECT * FROM iot_devices WHERE id = ?', [id]);
  if (!d) return null;
  var r;
  if (!usesRealDriver(d)) {
    var off = drivers.conf(d.conn_config).sim_profile === 'offline';
    if (d.sensor_id) {
      var s = await db.one('SELECT comm_state, last_seen_at FROM cps_sensors WHERE id = ?', [d.sensor_id]);
      off = !s || s.comm_state === 'offline' || s.comm_state === 'unknown';
    }
    if (d.controller_id) {
      var c = await db.one('SELECT comm_state FROM acs_controllers WHERE id = ?', [d.controller_id]);
      off = off || !c || c.comm_state === 'offline';
    }
    r = off ? { ok: false, detail: 'Simulated device does not answer' } : { ok: true, latency_ms: 20 + (d.id * 13) % 90, detail: 'Simulated device answered' };
    r.simulated = true;
  } else {
    r = await drivers.test(d, 3000);
  }
  await log(d.id, r.ok ? 'test_ok' : 'test_failed', r.detail, r.latency_ms, userId);
  if (r.ok) await db.query("UPDATE iot_devices SET last_seen_at = NOW(), comm_state = 'online' WHERE id = ?", [d.id]);
  return Object.assign({ device_no: d.device_no }, r);
}

/** one still image of a real camera: { type, width, height, bytes, data (base64) } (the server console shows it) */
async function snapshot(id) {
  var d = await db.one('SELECT * FROM iot_devices WHERE id = ?', [id]);
  if (!d) return null;
  if (d.interface !== 'camera') throw Object.assign(new Error(d.device_no + ' is not a camera'), { status: 409 });
  if (!usesRealDriver(d)) throw Object.assign(new Error('Simulated camera: there is no image to show'), { status: 409 });
  var s = await require('./camera').snapshot(d, 8000);
  return { type: s.type, width: s.width, height: s.height, bytes: s.bytes, data: s.image.toString('base64') };
}

/** restart: the simulator restarts its device; a real device needs its vendor driver */
async function restart(id, userId) {
  var d = await db.one('SELECT * FROM iot_devices WHERE id = ?', [id]);
  if (!d) return null;
  if (usesRealDriver(d)) return { ok: false, detail: 'Remote restart is not supported by the ' + d.interface + ' driver; restart the device on site' };
  await log(d.id, 'restart', 'Simulated device restarted', null, userId);
  await db.query("UPDATE iot_devices SET last_seen_at = NOW(), comm_state = 'online' WHERE id = ?", [d.id]);
  return { ok: true, detail: 'Simulated device restarted', simulated: true };
}

function start() {
  if (state.running) return;
  state.running = true;
  watch();
  state.timer = setInterval(watch, 60000);
}

module.exports = { start: start, watch: watch, test: test, restart: restart, snapshot: snapshot, log: log, state: state, stateOf: stateOf, usesRealDriver: usesRealDriver, fmt: fmt };
