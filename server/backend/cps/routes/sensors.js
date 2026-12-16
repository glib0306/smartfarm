// CPS sensor management (SRS 5.2, CPS-001 .. CPS-010): sensor register with device identifiers and communication
// settings, metric limits (validation range and alarm limits), device status, reading history with quality, alarms,
// manual readings and the hardware simulator switch. Reading: permission `cps`; changes: `cps_sensors`.
// The device intake (POST /api/cps/ingest) is exported separately because devices authenticate with the device key.
var express = require('express');
var crypto = require('crypto');
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var settings = require('../../core/settings');
var registers = require('../../core/registers');
var intake = require('../lib/ingest');
var simulator = require('../lib/simulator');

var router = express.Router();
var KINDS = ['weather_station', 'micro_climate', 'soil', 'water_level', 'flow', 'greenhouse'];
var PROTOCOLS = ['http', 'modbus_tcp', 'rs485', 'lora', 'mqtt'];
var METRICS = ['temperature', 'humidity', 'rainfall', 'wind_speed', 'wind_dir', 'solar', 'pressure', 'soil_moisture', 'soil_temp', 'water_level', 'water_temp', 'flow', 'co2', 'light'];

function writeNeeds(key) {
  return function (req, res, next) { return req.method === 'GET' ? next() : auth.requireMenu(key)(req, res, next); };
}

var REGS = [
  { key: 'sensors', table: 'cps_sensors', label: 'Sensors', order: 'kind, sensor_no', refs: ['features'], uses: [['cps_readings', 'sensor_id', 'readings']],
    note: 'A sensor reports with its device identifier. Devices marked "hardware simulator" are produced by the simulator, not by physical equipment.',
    stamp: function () { return { created_at: intake.fmt(new Date()), comm_state: 'unknown' }; },
    validate: async function (v) {
      if (v.poll_s !== undefined && v.poll_s !== null && (v.poll_s < 10 || v.poll_s > 86400)) throw h.fail(400, 'Reporting interval must be 10 s .. 24 h');
      if (v.sensor_no !== undefined && !/^[A-Za-z0-9_.-]{2,20}$/.test(v.sensor_no || '')) throw h.fail(400, 'Device identifier: 2-20 letters, digits, - _ .');
    },
    columns: [
      { key: 'sensor_no', label: 'Device identifier', required: true }, { key: 'name', label: 'Name', required: true, wide: true },
      { key: 'kind', label: 'Kind', type: 'select', options: KINDS, required: true },
      { key: 'model', label: 'Model' }, { key: 'serial_no', label: 'Serial number', list: false },
      { key: 'protocol', label: 'Protocol', type: 'select', options: PROTOCOLS, def: 'http' },
      { key: 'address', label: 'Address / channel', hint: 'IP:port, bus address or gateway channel' },
      { key: 'poll_s', label: 'Interval (s)', type: 'int', def: 600, min: 10 },
      { key: 'field_id', label: 'Field', type: 'ref', ref: 'fields' }, { key: 'greenhouse_id', label: 'Greenhouse', type: 'ref', ref: 'greenhouses', list: false },
      { key: 'feature_code', label: 'Site', type: 'ref', ref: 'features', list: false }, { key: 'pump_id', label: 'Pump', type: 'ref', ref: 'pumps', list: false },
      { key: 'x', label: 'Map x', type: 'int', min: 0, max: 1658, list: false, hint: 'photo pixels' }, { key: 'y', label: 'Map y', type: 'int', min: 0, max: 949, list: false },
      { key: 'simulated', label: 'Hardware simulator', type: 'bool', def: 0 },
      { key: 'sim_profile', label: 'Simulator profile', type: 'select', options: ['normal', 'noisy', 'dropout'], def: 'normal', list: false },
      { key: 'status', label: 'Status', type: 'select', options: ['active', 'maintenance', 'retired'], def: 'active' },
      { key: 'comm_state', label: 'Communication', form: false },
      { key: 'installed_on', label: 'Installed', type: 'date', list: false }, { key: 'calibrated_on', label: 'Calibrated', type: 'date', list: false },
      { key: 'calibration_due', label: 'Calibration due', type: 'date' }, { key: 'notes', label: 'Notes', type: 'textarea', list: false }] },
  { key: 'metrics', table: 'cps_sensor_metrics', label: 'Metric limits', order: 'sensor_id, metric', refs: ['sensors'],
    note: 'Validation range: readings outside it are rejected. Alarm limits: readings beyond them raise an alarm. Max step: larger jumps are marked suspect.',
    validate: async function (v, old) {
      var lo = v.valid_min !== undefined ? v.valid_min : old && Number(old.valid_min);
      var hi = v.valid_max !== undefined ? v.valid_max : old && Number(old.valid_max);
      if (lo !== null && hi !== null && lo >= hi) throw h.fail(400, 'The validation range minimum must be below its maximum');
    },
    columns: [
      { key: 'sensor_id', label: 'Sensor', type: 'ref', ref: 'sensors', required: true }, { key: 'metric', label: 'Metric', type: 'select', options: METRICS, required: true },
      { key: 'unit', label: 'Unit', required: true }, { key: 'valid_min', label: 'Valid min', type: 'num', required: true }, { key: 'valid_max', label: 'Valid max', type: 'num', required: true },
      { key: 'max_step', label: 'Max step', type: 'num' }, { key: 'alarm_low', label: 'Alarm below', type: 'num' }, { key: 'alarm_high', label: 'Alarm above', type: 'num' },
      { key: 'severity', label: 'Severity', type: 'select', options: ['warning', 'serious', 'critical'], def: 'warning' }] },
  { key: 'greenhouses', table: 'cps_greenhouses', label: 'Greenhouses', order: 'code', uses: [['cps_sensors', 'greenhouse_id', 'sensors']],
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'name', label: 'Name', required: true, wide: true }, { key: 'use_for', label: 'Use' },
      { key: 'area_m2', label: 'Area m²', type: 'num' }, { key: 't_min', label: 'Temp. min C', type: 'num', def: 12 }, { key: 't_max', label: 'Temp. max C', type: 'num', def: 30 },
      { key: 'rh_min', label: 'RH min %', type: 'num', def: 50 }, { key: 'rh_max', label: 'RH max %', type: 'num', def: 85 }, { key: 'co2_max', label: 'CO2 max ppm', type: 'int', def: 1200 },
      { key: 'boundary', label: 'Outline (photo x,y;...)', type: 'textarea', list: false },
      { key: 'status', label: 'Status', type: 'select', options: ['active', 'inactive'], def: 'active' }] }
];
router.use('/s', writeNeeds('cps_sensors'), registers.router('cps', REGS));

// ------------------------------------------------------------------ device status (CPS-008, CPS-009)
router.get('/sensors/status', h.wrap(async function (req, res) {
  var sensors = db.num(await db.query('SELECT s.id, s.sensor_no, s.name, s.kind, s.protocol, s.address, s.poll_s, s.field_id, f.soil_no, s.greenhouse_id, g.code AS greenhouse_code, ' +
    's.x, s.y, s.simulated, s.sim_profile, s.status, s.comm_state, s.last_seen_at, TIMESTAMPDIFF(SECOND, s.last_seen_at, NOW()) AS age_s, s.calibration_due, ' +
    's.calibration_due < CURDATE() AS calibration_overdue, (SELECT COUNT(*) FROM cps_sensor_keys k WHERE k.sensor_id = s.id) AS has_key FROM cps_sensors s LEFT JOIN fields f ON f.id = s.field_id LEFT JOIN cps_greenhouses g ON g.id = s.greenhouse_id ' +
    'ORDER BY FIELD(s.kind, \'weather_station\', \'micro_climate\', \'greenhouse\', \'water_level\', \'flow\', \'soil\'), s.sensor_no'), ['poll_s', 'age_s', 'simulated', 'calibration_overdue', 'has_key']);
  var latest = await db.query("SELECT r.sensor_id, r.metric, r.value, r.measured_at, m.unit FROM cps_readings r JOIN (SELECT sensor_id, metric, MAX(id) AS id FROM cps_readings " +
    "WHERE quality = 'ok' AND measured_at > NOW() - INTERVAL 3 DAY GROUP BY sensor_id, metric) x ON x.id = r.id " +
    'LEFT JOIN cps_sensor_metrics m ON m.sensor_id = r.sensor_id AND m.metric = r.metric');
  var counts = await db.query('SELECT sensor_id, quality, COUNT(*) AS n FROM cps_readings WHERE received_at > NOW() - INTERVAL 24 HOUR GROUP BY sensor_id, quality');
  var alarms = await db.query("SELECT sensor_id, COUNT(*) AS n FROM cps_alarms WHERE status IN ('open', 'acknowledged') AND sensor_id IS NOT NULL GROUP BY sensor_id");
  var byId = {};
  sensors.forEach(function (s) { s.latest = {}; s.readings_24h = { ok: 0, suspect: 0, rejected: 0 }; s.alarms = 0; byId[s.id] = s; });
  latest.forEach(function (x) { if (byId[x.sensor_id]) byId[x.sensor_id].latest[x.metric] = { value: Number(x.value), unit: x.unit, at: x.measured_at }; });
  counts.forEach(function (x) { if (byId[x.sensor_id]) byId[x.sensor_id].readings_24h[x.quality] = Number(x.n); });
  alarms.forEach(function (x) { if (byId[x.sensor_id]) byId[x.sensor_id].alarms = Number(x.n); });
  var sum = { total: sensors.length, online: 0, late: 0, offline: 0, unknown: 0, simulated: 0, maintenance: 0, retired: 0 };
  sensors.forEach(function (s) {
    if (s.status === 'active') sum[s.comm_state] = (sum[s.comm_state] || 0) + 1; else sum[s.status]++;
    if (s.simulated) sum.simulated++;
  });
  res.json({ summary: sum, sensors: sensors });
}));

router.get('/sensors/:id', h.wrap(async function (req, res) {
  var s = await db.one('SELECT s.*, f.soil_no, g.code AS greenhouse_code, TIMESTAMPDIFF(SECOND, s.last_seen_at, NOW()) AS age_s, ' +
    '(SELECT COUNT(*) FROM cps_sensor_keys k WHERE k.sensor_id = s.id) AS has_key FROM cps_sensors s ' +
    'LEFT JOIN fields f ON f.id = s.field_id LEFT JOIN cps_greenhouses g ON g.id = s.greenhouse_id WHERE s.id = ?', [req.params.id]);
  if (!s) throw h.fail(404, 'Sensor not found');
  s.metrics = db.num(await db.query('SELECT * FROM cps_sensor_metrics WHERE sensor_id = ? ORDER BY id', [s.id]), ['valid_min', 'valid_max', 'max_step', 'alarm_low', 'alarm_high']);
  var stats = db.num(await db.query("SELECT metric, COUNT(*) AS n, SUM(quality = 'ok') AS ok, SUM(quality = 'suspect') AS suspect, SUM(quality = 'rejected') AS rejected, " +
    "AVG(IF(quality = 'ok', value, NULL)) AS avg, MIN(IF(quality = 'ok', value, NULL)) AS min, MAX(IF(quality = 'ok', value, NULL)) AS max " +
    'FROM cps_readings WHERE sensor_id = ? AND measured_at > NOW() - INTERVAL 24 HOUR GROUP BY metric', [s.id]), ['n', 'ok', 'suspect', 'rejected', 'avg', 'min', 'max']);
  var last = await db.query("SELECT r.metric, r.value, r.measured_at FROM cps_readings r JOIN (SELECT metric, MAX(id) AS id FROM cps_readings WHERE sensor_id = ? AND quality = 'ok' " +
    'GROUP BY metric) x ON x.id = r.id', [s.id]);
  s.metrics.forEach(function (m) {
    m.stats_24h = stats.filter(function (x) { return x.metric === m.metric; })[0] || null;
    var l = last.filter(function (x) { return x.metric === m.metric; })[0];
    m.latest = l ? { value: Number(l.value), at: l.measured_at } : null;
  });
  s.alarms = await db.query('SELECT id, category, metric, severity, message, raised_at, last_at, occurrences, status FROM cps_alarms WHERE sensor_id = ? ORDER BY id DESC LIMIT 20', [s.id]);
  s.rejected = await db.query("SELECT metric, raw_value, measured_at, received_at, quality, reason FROM cps_readings WHERE sensor_id = ? AND quality <> 'ok' ORDER BY id DESC LIMIT 20", [s.id]);
  res.json(s);
}));

// ask a device for a reading now: the simulator answers for simulated devices; physical devices push on their own interval
router.post('/sensors/:id/poll', auth.requireMenu('cps_sensors'), h.wrap(async function (req, res) {
  var s = await db.one('SELECT * FROM cps_sensors WHERE id = ?', [req.params.id]);
  if (!s) throw h.fail(404, 'Sensor not found');
  if (!s.simulated) throw h.fail(409, s.sensor_no + ' is a physical device: it pushes its readings to /api/cps/ingest every ' + s.poll_s + ' s; there is no poll channel', { warning: true });
  if (s.status !== 'active') throw h.fail(409, s.sensor_no + ' is ' + s.status, { warning: true });
  if (s.sim_profile === 'dropout') throw h.fail(504, s.sensor_no + ' does not answer (simulator profile "dropout")', { warning: true });
  res.json(await simulator.pollOne(s.id));
}));

// ------------------------------------------------------------------ readings history (CPS-007)
router.get('/readings', h.wrap(async function (req, res) {
  var sid = Number(req.query.sensor_id);
  if (!sid) throw h.fail(400, 'Choose a sensor');
  var hours = Math.max(1, Math.min(24 * 31, Number(req.query.hours) || 48));
  var where = ['sensor_id = ?', 'measured_at > NOW() - INTERVAL ' + hours + ' HOUR'];
  var params = [sid];
  if (req.query.metric) { where.push('metric = ?'); params.push(req.query.metric); }
  if (req.query.quality) { where.push('quality = ?'); params.push(req.query.quality); }
  var rows = db.num(await db.query('SELECT id, metric, value, raw_value, measured_at, received_at, quality, reason, source FROM cps_readings WHERE ' + where.join(' AND ') +
    ' ORDER BY measured_at DESC, id DESC LIMIT 5000', params), ['value']);
  res.json({ hours: hours, rows: rows });
}));

router.post('/readings/manual', auth.requireMenu('cps_sensors'), h.wrap(async function (req, res) {
  var b = req.body || {};
  var s = await db.one('SELECT * FROM cps_sensors WHERE id = ?', [b.sensor_id]);
  if (!s) throw h.fail(404, 'Sensor not found');
  res.json(await intake.ingest(s, [{ metric: b.metric, value: b.value, measured_at: b.measured_at }], { source: 'manual' }));
}));

// ------------------------------------------------------------------ alarms (CPS-010)
router.get('/alarms', h.wrap(async function (req, res) {
  var where = [];
  var params = [];
  if (req.query.status === 'active' || !req.query.status) where.push("a.status IN ('open', 'acknowledged')");
  else if (req.query.status !== 'all') { where.push('a.status = ?'); params.push(req.query.status); }
  if (req.query.category) { where.push('a.category = ?'); params.push(req.query.category); }
  if (req.query.sensor_id) { where.push('a.sensor_id = ?'); params.push(req.query.sensor_id); }
  var rows = db.num(await db.query('SELECT a.*, s.sensor_no, s.name AS sensor_name, s.simulated, f.soil_no, g.code AS greenhouse_code, u.full_name AS ack_name FROM cps_alarms a ' +
    'LEFT JOIN cps_sensors s ON s.id = a.sensor_id LEFT JOIN fields f ON f.id = a.field_id LEFT JOIN cps_greenhouses g ON g.id = a.greenhouse_id LEFT JOIN users u ON u.id = a.ack_by ' +
    (where.length ? 'WHERE ' + where.join(' AND ') : '') + " ORDER BY FIELD(a.status, 'open', 'acknowledged', 'cleared'), FIELD(a.severity, 'critical', 'serious', 'warning'), a.last_at DESC LIMIT 500",
  params), ['value', 'limit_value', 'occurrences', 'simulated']);
  res.json(rows);
}));

router.post('/alarms/:id/:action(ack|clear)', auth.requireMenu('cps_sensors'), h.wrap(async function (req, res) {
  var a = await db.one('SELECT * FROM cps_alarms WHERE id = ?', [req.params.id]);
  if (!a) throw h.fail(404, 'Alarm not found');
  if (a.status === 'cleared') throw h.fail(409, 'The alarm is already cleared', { warning: true });
  var note = String((req.body && req.body.note) || '').slice(0, 255) || null;
  if (req.params.action === 'ack') {
    if (a.status === 'acknowledged') throw h.fail(409, 'The alarm is already acknowledged', { warning: true });
    await db.query("UPDATE cps_alarms SET status = 'acknowledged', ack_by = ?, ack_at = NOW(), note = COALESCE(?, note) WHERE id = ?", [req.user.id, note, a.id]);
  } else {
    await db.query("UPDATE cps_alarms SET status = 'cleared', cleared_at = NOW(), ack_by = COALESCE(ack_by, ?), ack_at = COALESCE(ack_at, NOW()), note = COALESCE(?, note) WHERE id = ?",
      [req.user.id, note || 'Cleared by ' + req.user.username, a.id]);
  }
  res.json(await db.one('SELECT * FROM cps_alarms WHERE id = ?', [a.id]));
}));

// ------------------------------------------------------------------ hardware simulator
router.get('/simulator', h.wrap(async function (req, res) {
  var st = simulator.state;
  res.json({ enabled: (await settings.get('cps.simulator', '1')) === '1', running: st.running, ticks: st.ticks, generated: st.generated, backfilled: st.backfilled,
    last_tick: st.last_tick, started_at: st.started_at, device_key_set: !!(await settings.get('cps.device_key', '')),
    devices: (await db.one('SELECT COUNT(*) AS n FROM cps_sensors WHERE simulated = 1')).n });
}));
router.post('/simulator', auth.requireMenu('cps_sensors'), h.wrap(async function (req, res) {
  var on = !!(req.body && req.body.enabled);
  await settings.set({ 'cps.simulator': on ? '1' : '0' });
  res.json({ enabled: on });
}));

// ------------------------------------------------------------------ device keys (migration 008)
// A sensor's own key: 48 hex characters, shown once when issued, kept only as its SHA-256 in cps_sensor_keys.
function sha256(t) { return crypto.createHash('sha256').update(String(t), 'utf8').digest('hex'); }
function sameText(a, b) {
  var x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
router.post('/sensors/:id/key', auth.requireMenu('cps_sensors'), h.wrap(async function (req, res) {
  var s = await db.one('SELECT id, sensor_no, status FROM cps_sensors WHERE id = ?', [req.params.id]);
  if (!s) throw h.fail(404, 'Sensor not found');
  if (s.status === 'retired') throw h.fail(409, 'Sensor ' + s.sensor_no + ' is retired');
  var key = crypto.randomBytes(24).toString('hex');
  await db.query('REPLACE INTO cps_sensor_keys (sensor_id, key_hash, created_at, created_by) VALUES (?, ?, NOW(), ?)', [s.id, sha256(key), req.user.id]);
  res.json({ sensor_no: s.sensor_no, key: key,
    message: 'New device key for ' + s.sensor_no + '. It is shown only now: enter it in the device (X-Device-Key). An earlier key of this sensor no longer works.' });
}));
router.delete('/sensors/:id/key', auth.requireMenu('cps_sensors'), h.wrap(async function (req, res) {
  var r = await db.query('DELETE FROM cps_sensor_keys WHERE sensor_id = ?', [req.params.id]);
  if (!r.affectedRows) throw h.fail(404, 'The sensor has no key of its own');
  res.json({ ok: true, message: 'The device key was revoked.' });
}));

// ------------------------------------------------------------------ device intake: POST /api/cps/ingest
// Devices send X-Device-Key: their own key (it posts for that sensor only) or the shared key cps.device_key, which works while
// cps.shared_device_key = 1. A logged-in user with `cps_sensors` may post too.
//   { "sensor_no": "SM-07", "readings": [{ "metric": "soil_moisture", "value": 23.4, "measured_at": "2026-12-13 10:20:00" }] }
//   or { "records": [{ "sensor_no": ..., "readings": [...] }, ...] }
var device = express.Router();
device.post('/', function (req, res, next) {
  var key = req.headers['x-device-key'];
  if (!key) return auth.authRequired(req, res, function () { auth.requireMenu('cps_sensors')(req, res, next); });
  (async function () {
    var own = await db.one('SELECT s.sensor_no FROM cps_sensor_keys k JOIN cps_sensors s ON s.id = k.sensor_id WHERE k.key_hash = ?', [sha256(key)]);
    if (own) { req.deviceSensor = own.sensor_no; return next(); }
    var shared = await settings.get('cps.device_key', '');
    if (shared && sameText(key, shared)) {
      if ((await settings.get('cps.shared_device_key', '1')) !== '1') {
        return res.status(401).json({ error: 'The shared device key is switched off (cps.shared_device_key = 0): the device needs a key of its own' });
      }
      return next();
    }
    res.status(401).json({ error: 'Invalid device key' });
  })().catch(next);
}, h.wrap(async function (req, res) {
  var b = req.body || {};
  var recs = Array.isArray(b.records) ? b.records : [b];
  if (recs.length > 200) throw h.fail(413, 'At most 200 records per message');
  var source = req.user ? 'manual' : 'device';
  var keyFor = function (no) {
    // a sensor's own key posts for that sensor only
    if (req.deviceSensor && String(no || '') !== req.deviceSensor) {
      throw h.fail(403, 'This device key belongs to ' + req.deviceSensor + ', not to ' + (no || 'an unnamed sensor'));
    }
  };
  if (recs.length === 1) {
    keyFor(recs[0].sensor_no);
    var one = await intake.ingest(recs[0].sensor_no, recs[0].readings, { source: source });
    return res.json(Array.isArray(b.records) ? { results: [one] } : one);
  }
  // A gateway sends one record per sensor and reading. The records of a sensor are taken in one intake (one validation pass,
  // one insert, one alarm check), then the results are given back per record in the order of the message.
  var out = new Array(recs.length);
  var groups = {}, order = [];
  recs.forEach(function (r, i) {
    var no = String((r && r.sensor_no) || '');
    try { keyFor(no); } catch (e) { out[i] = { sensor_no: r && r.sensor_no, error: e.message }; return; }
    if (!r || !Array.isArray(r.readings) || !r.readings.length) { out[i] = { sensor_no: r && r.sensor_no, error: 'No readings in the message' }; return; }
    if (!groups[no]) { groups[no] = []; order.push(no); }
    groups[no].push(i);
  });
  for (var g = 0; g < order.length; g++) {
    var idx = groups[order[g]];
    var merged = [], origin = [];
    idx.forEach(function (i) { recs[i].readings.forEach(function (x) { merged.push(x); origin.push(i); }); });
    try {
      if (merged.length > 5000) throw h.fail(413, 'At most 5000 readings of one sensor per message');
      var r = await intake.ingest(order[g], merged, { source: source, verbose: true });
      idx.forEach(function (i) { out[i] = { sensor_no: r.sensor_no, accepted: 0, suspect: 0, rejected: 0, duplicates: 0, results: [] }; });
      r.results.forEach(function (x, k) {
        var o = out[origin[k]];
        o.results.push(x);
        o[x.quality === 'ok' ? 'accepted' : x.quality === 'duplicate' ? 'duplicates' : x.quality]++;
      });
      idx.forEach(function (i) { if (out[i].results.length > 50) out[i].results = out[i].results.slice(-50); });
    } catch (e) {
      idx.forEach(function (i) { out[i] = { sensor_no: recs[i].sensor_no, error: e.message }; });
    }
  }
  res.json({ results: out });
}));

module.exports = { router: router, device: device };
