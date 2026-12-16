// CPS environmental monitoring (SRS 5.3, CPS-011 .. CPS-019): meteorological station, micro-climate stations,
// temperature, humidity, rainfall, wind, soil probes, irrigation (reservoir, canals, pump flow) and greenhouses.
// Every value here is measured (accepted sensor readings); forecasts are labelled as forecasts.
var router = require('express').Router();
var db = require('../../core/db');
var h = require('../../core/http');
var est = require('../lib/estimate');

function r(v, n) { if (v === null || v === undefined) return null; var f = Math.pow(10, n === undefined ? 1 : n); return Math.round(Number(v) * f) / f; }

async function latestBy(kindWhere, params) {
  var rows = await db.query("SELECT s.id, s.sensor_no, s.name, s.kind, s.comm_state, s.simulated, s.field_id, s.greenhouse_id, s.x, s.y, r.metric, r.value, r.measured_at, m.unit " +
    "FROM cps_sensors s JOIN (SELECT r2.sensor_id, r2.metric, MAX(r2.id) AS id FROM cps_readings r2 WHERE r2.quality = 'ok' AND r2.measured_at > NOW() - INTERVAL 3 DAY " +
    'GROUP BY r2.sensor_id, r2.metric) x ON x.sensor_id = s.id JOIN cps_readings r ON r.id = x.id LEFT JOIN cps_sensor_metrics m ON m.sensor_id = s.id AND m.metric = r.metric ' +
    "WHERE s.status <> 'retired' AND " + kindWhere + ' ORDER BY s.sensor_no', params || []);
  var out = [];
  var by = {};
  rows.forEach(function (x) {
    var s = by[x.id];
    if (!s) {
      s = by[x.id] = { id: x.id, sensor_no: x.sensor_no, name: x.name, kind: x.kind, comm_state: x.comm_state, simulated: Number(x.simulated), field_id: x.field_id,
        greenhouse_id: x.greenhouse_id, x: x.x, y: x.y, at: x.measured_at, values: {}, units: {} };
      out.push(s);
    }
    s.values[x.metric] = r(x.value, 2);
    s.units[x.metric] = x.unit;
    if (x.measured_at > s.at) s.at = x.measured_at;
  });
  return out;
}

// hourly averages of accepted readings, one column per sensor (charts)
router.get('/env/series', h.wrap(async function (req, res) {
  var ids = String(req.query.sensor_ids || '').split(',').map(Number).filter(Boolean);
  if (!ids.length || !req.query.metric) throw h.fail(400, 'Choose sensors and a metric');
  var hours = Math.max(6, Math.min(24 * 31, Number(req.query.hours) || 72));
  var agg = req.query.metric === 'rainfall' ? 'SUM' : 'AVG';
  var rows = await db.query("SELECT s.sensor_no, DATE_FORMAT(r.measured_at, '%Y-%m-%d %H:00') AS t, " + agg + '(r.value) AS v FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id ' +
    "WHERE r.sensor_id IN (?) AND r.metric = ? AND r.quality = 'ok' AND r.measured_at > NOW() - INTERVAL " + hours + ' HOUR GROUP BY s.sensor_no, t ORDER BY t', [ids, req.query.metric]);
  var byT = {};
  var order = [];
  rows.forEach(function (x) {
    if (!byT[x.t]) { byT[x.t] = { t: x.t }; order.push(x.t); }
    byT[x.t][x.sensor_no] = r(x.v, 2);
  });
  var unit = await db.one('SELECT unit FROM cps_sensor_metrics WHERE sensor_id IN (?) AND metric = ? LIMIT 1', [ids, req.query.metric]);
  res.json({ metric: req.query.metric, unit: unit ? unit.unit : '', hours: hours, sensors: Array.from(new Set(rows.map(function (x) { return x.sensor_no; }))),
    rows: order.map(function (t) { return byT[t]; }) });
}));

// meteorological + micro-meteorological (CPS-011 .. CPS-016)
router.get('/env/weather', h.wrap(async function (req, res) {
  var station = await latestBy("s.kind = 'weather_station'");
  var micro = await latestBy("s.kind = 'micro_climate'");
  var daily = db.num(await db.query('SELECT obs_date AS d, conditions, t_max, t_min, t_avg, humidity, rainfall FROM weather_daily WHERE obs_date > CURDATE() - INTERVAL 30 DAY ORDER BY obs_date'),
    ['t_max', 't_min', 't_avg', 'humidity', 'rainfall']);
  var forecast = db.num(await db.query('SELECT forecast_date AS d, conditions, t_max, t_min, t_avg, humidity FROM weather_forecast WHERE forecast_date > CURDATE() ORDER BY forecast_date LIMIT 10'),
    ['t_max', 't_min', 't_avg', 'humidity']);
  var env = await est.environment();
  var spread = db.num(await db.query("SELECT r.metric, MIN(r.value) AS min, MAX(r.value) AS max FROM cps_readings r JOIN (SELECT sensor_id, metric, MAX(id) AS id FROM cps_readings " +
    "WHERE quality = 'ok' AND measured_at > NOW() - INTERVAL 2 HOUR GROUP BY sensor_id, metric) x ON x.id = r.id JOIN cps_sensors s ON s.id = r.sensor_id " +
    "WHERE s.kind = 'micro_climate' GROUP BY r.metric"), ['min', 'max']);
  res.json({ station: station[0] || null, micro: micro, daily: daily, forecast: forecast, env: env, micro_spread: spread });
}));

// soil conditions per field (CPS-017)
router.get('/env/soil', h.wrap(async function (req, res) {
  var probes = await latestBy("s.kind = 'soil'");
  var fields = db.num(await db.query("SELECT f.id, f.soil_no, f.crop, f.area_ha, f.boundary, f.x, f.y, f.w, f.h, s.id AS sensor_id, s.sensor_no, s.comm_state, s.last_seen_at FROM fields f " +
    "LEFT JOIN cps_sensors s ON s.field_id = f.id AND s.kind = 'soil' AND s.status = 'active' WHERE f.status = 'active' ORDER BY f.id"), ['area_ha', 'x', 'y', 'w', 'h']);
  var trend = await db.query("SELECT s.field_id, AVG(IF(r.measured_at > NOW() - INTERVAL 24 HOUR, r.value, NULL)) AS now_avg, " +
    "AVG(IF(r.measured_at <= NOW() - INTERVAL 24 HOUR, r.value, NULL)) AS prev_avg FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id " +
    "WHERE s.kind = 'soil' AND r.metric = 'soil_moisture' AND r.quality = 'ok' AND r.measured_at > NOW() - INTERVAL 48 HOUR GROUP BY s.field_id");
  var limits = await db.query("SELECT s.field_id, m.metric, m.alarm_low, m.alarm_high FROM cps_sensor_metrics m JOIN cps_sensors s ON s.id = m.sensor_id WHERE s.kind = 'soil'");
  var byField = {};
  probes.forEach(function (p) { byField[p.field_id] = p; });
  fields.forEach(function (f) {
    var p = byField[f.id];
    f.values = p ? p.values : {};
    f.at = p ? p.at : null;
    var t = trend.filter(function (x) { return x.field_id === f.id; })[0];
    f.moisture_change_24h = t && t.now_avg !== null && t.prev_avg !== null ? r(t.now_avg - t.prev_avg, 2) : null;
    f.limits = {};
    limits.filter(function (x) { return x.field_id === f.id; }).forEach(function (x) { f.limits[x.metric] = { low: x.alarm_low === null ? null : Number(x.alarm_low), high: x.alarm_high === null ? null : Number(x.alarm_high) }; });
    var low = f.limits.soil_moisture && f.limits.soil_moisture.low;
    var wl = f.limits.water_level && f.limits.water_level.low;
    f.status = !p ? 'no data' : (low !== null && low !== undefined && f.values.soil_moisture < low) ? 'dry' : (wl !== null && wl !== undefined && f.values.water_level < wl) ? 'low water' : 'ok';
  });
  res.json({ fields: fields });
}));

// irrigation: reservoir and canal levels, pump flow (CPS-018)
router.get('/env/irrigation', h.wrap(async function (req, res) {
  var gauges = await latestBy("s.kind IN ('water_level', 'flow')");
  var pumps = db.num(await db.query('SELECT p.*, s.id AS sensor_id, s.sensor_no FROM irrigation_pumps p LEFT JOIN cps_sensors s ON s.pump_id = p.id ORDER BY p.id'), ['flow_m3h', 'power_kw']);
  var volumes = db.num(await db.query("SELECT s.pump_id, AVG(r.value) * 24 AS m3_24h FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id WHERE s.kind = 'flow' AND r.metric = 'flow' " +
    "AND r.quality = 'ok' AND r.measured_at > NOW() - INTERVAL 24 HOUR GROUP BY s.pump_id"), ['m3_24h']);
  pumps.forEach(function (p) {
    var g = gauges.filter(function (x) { return x.id === p.sensor_id; })[0];
    p.measured_flow = g ? g.values.flow : null;
    p.measured_at = g ? g.at : null;
    var v = volumes.filter(function (x) { return x.pump_id === p.id; })[0];
    p.volume_24h = v ? Math.round(v.m3_24h) : null;
  });
  var canals = db.num(await db.query('SELECT id, name, canal_type, pump_id, points, capacity_m3h FROM irrigation_canals ORDER BY id'), ['capacity_m3h']);
  var paddy = db.num(await db.query("SELECT COUNT(*) AS n, AVG(r.value) AS avg, SUM(r.value < 1) AS low FROM cps_readings r JOIN (SELECT sensor_id, MAX(id) AS id FROM cps_readings " +
    "WHERE metric = 'water_level' AND quality = 'ok' AND measured_at > NOW() - INTERVAL 1 DAY GROUP BY sensor_id) x ON x.id = r.id JOIN cps_sensors s ON s.id = r.sensor_id WHERE s.kind = 'soil'"),
  ['n', 'avg', 'low'])[0];
  res.json({ gauges: gauges, pumps: pumps, canals: canals, paddy: { fields: paddy.n, avg_level_cm: r(paddy.avg, 1), below_1cm: paddy.low || 0 } });
}));

// greenhouse environment against the targets (CPS-019)
router.get('/env/greenhouses', h.wrap(async function (req, res) {
  var gh = db.num(await db.query('SELECT * FROM cps_greenhouses ORDER BY code'), ['area_m2', 't_min', 't_max', 'rh_min', 'rh_max', 'co2_max']);
  var latest = await latestBy("s.kind = 'greenhouse'");
  var day = db.num(await db.query("SELECT s.greenhouse_id, r.metric, MIN(r.value) AS min, MAX(r.value) AS max, AVG(r.value) AS avg, COUNT(*) AS n, " +
    'SUM(r.value BETWEEN COALESCE(m.alarm_low, -1e9) AND COALESCE(m.alarm_high, 1e9)) AS in_band FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id ' +
    "JOIN cps_sensor_metrics m ON m.sensor_id = s.id AND m.metric = r.metric WHERE s.kind = 'greenhouse' AND r.quality = 'ok' AND r.measured_at > NOW() - INTERVAL 24 HOUR " +
    'GROUP BY s.greenhouse_id, r.metric'), ['min', 'max', 'avg', 'n', 'in_band']);
  gh.forEach(function (g) {
    var l = latest.filter(function (x) { return x.greenhouse_id === g.id; })[0];
    g.sensor = l ? { id: l.id, sensor_no: l.sensor_no, comm_state: l.comm_state, simulated: l.simulated, at: l.at } : null;
    g.values = l ? l.values : {};
    g.day = {};
    day.filter(function (x) { return x.greenhouse_id === g.id; }).forEach(function (x) {
      g.day[x.metric] = { min: r(x.min), max: r(x.max), avg: r(x.avg), in_band_pct: x.n ? r(100 * x.in_band / x.n) : null };
    });
    var v = g.values;
    g.state = !l ? 'no data' : v.temperature > g.t_max ? 'too warm' : v.temperature < g.t_min ? 'too cold' : v.humidity > g.rh_max ? 'too humid' : v.co2 > g.co2_max ? 'CO2 high' : 'in range';
  });
  res.json(gh);
}));

module.exports = router;
