// Farm-level data: home dashboard, variety layout, weather & sensors, equipment, irrigation.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var agro = require('../../core/formulas/agro');

var FIELD_SQL = 'SELECT f.*, c.name AS cultivar_name, c.color AS cultivar_color, d.name AS department_name FROM fields f ' +
  'JOIN cultivars c ON c.id = f.cultivar_id JOIN departments d ON d.id = f.department_id ORDER BY f.id';

function fieldsNum(rows) { return db.num(rows, ['area_ha', 'water_holding_capacity', 'organic_matter', 'ph']); }

router.get('/fields', h.wrap(async function (req, res) { res.json(fieldsNum(await db.query(FIELD_SQL))); }));
router.get('/cultivars', h.wrap(async function (req, res) { res.json(await db.query('SELECT * FROM cultivars ORDER BY crop DESC, id')); }));
router.get('/departments', h.wrap(async function (req, res) { res.json(await db.query('SELECT * FROM departments ORDER BY level, id')); }));

// ------------------------------------------------------------------ home dashboard (real-time monitoring)
router.get('/home', h.wrap(async function (req, res) {
  var people = await db.query('SELECT kind, COUNT(*) AS n FROM attendance WHERE att_date = CURDATE() GROUP BY kind');
  var eqStatus = await db.query('SELECT status, COUNT(*) AS n FROM equipment GROUP BY status');
  var eqType = await db.query('SELECT type, COUNT(*) AS n FROM equipment GROUP BY type ORDER BY n DESC');
  var workers = await db.query('SELECT field_id, kind, COUNT(*) AS n FROM attendance WHERE att_date = CURDATE() AND field_id IS NOT NULL GROUP BY field_id, kind');
  var fields = fieldsNum(await db.query(FIELD_SQL));
  fields.forEach(function (f) {
    f.workers = 0;
    f.visitors = 0;
    workers.forEach(function (w) { if (w.field_id === f.id) { if (w.kind === 'operator') f.workers += w.n; else f.visitors += w.n; } });
  });
  // simulated live telemetry: operating machines move slowly around their working position
  var t = Date.now() / 1000;
  var eq = await db.query('SELECT id, designation, equipment_no, type, status, x, y FROM equipment');
  eq.forEach(function (e) {
    if (e.status === 'operating') {
      e.x = Math.round(e.x + 12 * Math.sin(t / 15 + e.id));
      e.y = Math.round(e.y + 8 * Math.cos(t / 11 + e.id));
    }
  });
  res.json({ time: new Date().toISOString(), people: people, equipment_status: eqStatus, equipment_types: eqType, fields: fields, equipment: eq });
}));

// ------------------------------------------------------------------ variety layout (drag & drop, saved to DB)
// The field register belongs to ERP land management: the change goes through its library, which notes it in the land history.
var land = require('../../erp/lib/land');
function setCultivar(fieldId, cultivarId, user) { return land.setFieldCultivar(fieldId, cultivarId, user, 'MES variety layout'); }

router.put('/fields/:id/cultivar', auth.requireMenu('layout'), h.wrap(async function (req, res) {
  await setCultivar(req.params.id, req.body.cultivar_id, req.user);
  res.json({ ok: true, fields: fieldsNum(await db.query(FIELD_SQL)) });
}));

router.post('/layout/swap', auth.requireMenu('layout'), h.wrap(async function (req, res) {
  var a = await db.one('SELECT * FROM fields WHERE id = ?', [req.body.from_field]);
  var b = await db.one('SELECT * FROM fields WHERE id = ?', [req.body.to_field]);
  if (!a || !b) throw h.fail(404, 'Field not found');
  await setCultivar(a.id, b.cultivar_id, req.user);
  await setCultivar(b.id, a.cultivar_id, req.user);
  res.json({ ok: true, fields: fieldsNum(await db.query(FIELD_SQL)) });
}));

// ------------------------------------------------------------------ weather, sensors and soil
router.get('/weather', auth.requireMenu('weather'), h.wrap(async function (req, res) {
  var micro = db.num(await db.query('SELECT s.sensor_no, s.location, m.measured_at, m.temperature, m.humidity, m.wind_speed, m.rainfall, m.solar_radiation ' +
    'FROM micro_climate m JOIN weather_sensors s ON s.id = m.sensor_id JOIN (SELECT sensor_id, MAX(measured_at) AS mx FROM micro_climate ' +
    'WHERE measured_at <= NOW() GROUP BY sensor_id) l ON l.sensor_id = m.sensor_id AND l.mx = m.measured_at ORDER BY s.sensor_no'),
  ['temperature', 'humidity', 'wind_speed', 'rainfall', 'solar_radiation']);
  var today = await db.one('SELECT * FROM weather_daily WHERE obs_date <= CURDATE() ORDER BY obs_date DESC LIMIT 1');
  if (today) db.num([today], ['t_max', 't_min', 't_avg', 'humidity', 'rainfall']);
  var forecast = db.num(await db.query('SELECT * FROM weather_forecast WHERE forecast_date > CURDATE() ORDER BY forecast_date LIMIT 10'),
    ['t_max', 't_min', 't_avg', 'humidity']);
  var soil = db.num(await db.query('SELECT f.soil_no, f.crop, r.measured_at, r.water_level_cm, r.moisture_pct, r.soil_temp, r.water_temp ' +
    'FROM soil_readings r JOIN fields f ON f.id = r.field_id JOIN (SELECT field_id, MAX(measured_at) AS mx FROM soil_readings ' +
    'WHERE measured_at <= NOW() GROUP BY field_id) l ON l.field_id = r.field_id AND l.mx = r.measured_at ORDER BY f.id'),
  ['water_level_cm', 'moisture_pct', 'soil_temp', 'water_temp']);
  var hist = db.num(await db.query('SELECT obs_date, t_avg, rainfall FROM weather_daily WHERE obs_date > CURDATE() - INTERVAL 30 DAY ORDER BY obs_date'),
    ['t_avg', 'rainfall']);
  // analysis: alerts derived from ACS and soil sensor data
  var alerts = [];
  forecast.slice(0, 5).forEach(function (f) {
    if (f.t_min < 2) alerts.push({ level: 'warning', text: 'Frost risk on ' + f.forecast_date + ' (min ' + f.t_min + ' C)' });
  });
  soil.forEach(function (s) {
    if (s.crop === 'wheat' && s.moisture_pct < 25) alerts.push({ level: 'warning', text: s.soil_no + ': low soil moisture ' + s.moisture_pct + '% - irrigation advised' });
    if (s.crop === 'rice' && s.water_level_cm < 2.5) alerts.push({ level: 'info', text: s.soil_no + ': paddy water level ' + s.water_level_cm + ' cm' });
  });
  var rain30 = hist.reduce(function (a, b) { return a + b.rainfall; }, 0);
  var gdd30 = hist.reduce(function (a, b) { return a + agro.gdd(b.t_avg, b.t_avg, 10); }, 0); // E-F07, base 10 °C
  res.json({ micro: micro, today: today, forecast: forecast, soil: soil, alerts: alerts,
    analysis: { rain_30d: Math.round(rain30 * 10) / 10, gdd10_30d: Math.round(gdd30), history: hist } });
}));

// The sensor intake of the prototype is retired (15 December 2026, SAD section 6.3): it wrote readings into the MES tables
// without any of the CPS intake's validation (range, time stamp, jumps, duplicates, alarms) and was used by no screen. Devices
// post to POST /api/cps/ingest, which also fills the MES micro-climate and soil tables; the daily weather record is built from
// the weather station's readings (cps/lib/weatherDaily.js).
router.post('/sensors/ingest', function (req, res) {
  res.status(410).json({ error: 'Sensor readings are posted to /api/cps/ingest (validated, with alarms); this prototype intake is retired', moved_to: '/api/cps/ingest' });
});

// ------------------------------------------------------------------ equipment
router.get('/equipment', auth.requireMenu('equipment'), h.wrap(async function (req, res) {
  var eq = await db.query('SELECT e.*, d.name AS department_name FROM equipment e JOIN departments d ON d.id = e.department_id ORDER BY e.type, e.id');
  res.json({ equipment: eq, fields: fieldsNum(await db.query(FIELD_SQL)) });
}));

// ------------------------------------------------------------------ irrigation
router.get('/irrigation', auth.requireMenu('irrigation'), h.wrap(async function (req, res) {
  var pumps = db.num(await db.query('SELECT * FROM irrigation_pumps ORDER BY id'), ['flow_m3h', 'power_kw']);
  var canals = db.num(await db.query('SELECT * FROM irrigation_canals ORDER BY id'), ['capacity_m3h']);
  var soil = db.num(await db.query('SELECT r.field_id, r.water_level_cm, r.moisture_pct FROM soil_readings r JOIN (SELECT field_id, MAX(measured_at) AS mx ' +
    'FROM soil_readings WHERE measured_at <= NOW() GROUP BY field_id) l ON l.field_id = r.field_id AND l.mx = r.measured_at'), ['water_level_cm', 'moisture_pct']);
  var fields = fieldsNum(await db.query(FIELD_SQL));
  fields.forEach(function (f) {
    var s = soil.filter(function (x) { return x.field_id === f.id; })[0];
    f.water_level_cm = s ? s.water_level_cm : null;
    f.moisture_pct = s ? s.moisture_pct : null;
  });
  var running = pumps.filter(function (p) { return p.status === 'running'; });
  res.json({ pumps: pumps, canals: canals, fields: fields, can_control: auth.can(req.user, 'acs_control'),
    summary: { running: running.length, total_flow_m3h: running.reduce(function (a, p) { return a + p.flow_m3h; }, 0),
      power_kw: running.reduce(function (a, p) { return a + p.power_kw; }, 0) } });
}));

// Starting or stopping a pump is a command to its controller, so it goes through the ACS command pipeline like every other
// command: interlocks (reservoir level, P1 before a booster), E-stop and local override, feedback, and the command log
// (hardware/acs.js). The pump's status is then set by the ACS from the feedback; this route never writes it.
router.post('/irrigation/pumps/:id/toggle', auth.requireMenu('irrigation'), h.wrap(async function (req, res) {
  // a command to equipment needs the ACS control right as well as the irrigation screen (SRS 6.5)
  if (!auth.can(req.user, 'acs_control')) throw h.fail(403, 'Switching a pump is an ACS command: it needs the ACS control right (acs_control)');
  var p = await db.one('SELECT * FROM irrigation_pumps WHERE id = ?', [req.params.id]);
  if (!p) throw h.fail(404, 'Pump not found');
  if (p.status === 'fault') throw h.fail(409, 'Pump is in fault state and cannot be started', { warning: true });
  var point = await db.one("SELECT id, controller_id, tag FROM acs_points WHERE pump_id = ? AND io = 'DO' ORDER BY id LIMIT 1", [p.id]);
  if (!point) throw h.fail(409, p.name + ' has no controller output in the ACS: it cannot be switched from here', { warning: true });
  var hw = require('../../hardware/client');
  try {
    var row = await hw.acs.command({ controller_id: point.controller_id, point_id: point.id, action: p.status === 'running' ? 'off' : 'on',
      source: 'operator', user_id: req.user.id, reason: 'MES irrigation: ' + (p.status === 'running' ? 'stop ' : 'start ') + p.name });
    if (row.status === 'rejected') return res.status(409).json({ error: row.reject_reason, warning: true, refusal: row.refusal, command: row });
    if (row.status !== 'confirmed') return res.status(504).json({ error: row.cmd_no + ' ' + row.status + ': ' + (row.error || 'no feedback'), command: row });
    res.json({ ok: true, command: row.cmd_no, status: p.status === 'running' ? 'stopped' : 'running' });
  } catch (e) {
    if (e instanceof hw.acs.Refusal) return res.status(e.kind === 'not_found' ? 404 : 409).json({ error: e.message, warning: true, refusal: e.kind });
    throw e;
  }
}));

module.exports = router;
