// CPS data sources, model analysis, reports and settings (CPS interface mock-ups "Data Sources", "Model Analysis",
// "Reports", "Settings"). Data sources: what feeds the CPS (MES production data, weather, micro-climate, soil, growth
// surveys, sensors), with record counts and the latest record. Model analysis: every prediction the CPS made that now has
// an actual value, scored per model and crop (R², RMSE, MAE, MAPE, bias, coverage of the prediction interval).
// Mounted inside the CPS router (/api/cps, menu cps).
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var settings = require('../../core/settings');
var dates = require('../../core/dates');

function r(v, d) { if (v === null || v === undefined || !isFinite(v)) return null; var m = Math.pow(10, d === undefined ? 2 : d); return Math.round(Number(v) * m) / m; }
function ts(v) { if (!v) return null; return v instanceof Date ? dates.ymd(v) + ' ' + v.toTimeString().slice(0, 5) : String(v).slice(0, 16); }
function hoursSince(v) { if (!v) return null; var t = v instanceof Date ? v.getTime() : new Date(String(v).replace(' ', 'T')).getTime(); return (Date.now() - t) / 3600000; }

// ------------------------------------------------------------------ data sources
var SOURCES = [
  { key: 'mes_orders', group: 'MES', name: 'Production orders', table: 'mes_production_orders', at: 'order_date', fresh_h: 72 },
  { key: 'mes_daily', group: 'MES', name: 'Production daily reports', table: 'daily_reports', at: 'report_date', fresh_h: 72 },
  { key: 'mes_plans', group: 'MES', name: 'Production plans', table: 'production_plans', at: 'period_start', fresh_h: null },
  { key: 'harvests', group: 'MES', name: 'Harvest records', table: 'pm_harvests', at: 'harvest_date', fresh_h: null },
  { key: 'weather', group: 'Weather', name: 'Daily weather', table: 'weather_daily', at: 'obs_date', fresh_h: 48 },
  { key: 'micro', group: 'Weather', name: 'Micro-climate stations', table: 'micro_climate', at: 'measured_at', fresh_h: 24 },
  { key: 'soil', group: 'Field', name: 'Soil moisture and water level', table: 'soil_readings', at: 'measured_at', fresh_h: 24 },
  { key: 'soil_tests', group: 'Field', name: 'Soil laboratory tests', table: 'lm_soil_tests', at: 'sample_date', fresh_h: null },
  { key: 'growth', group: 'Field', name: 'Growth surveys', table: 'growth_surveys', at: 'survey_date', fresh_h: 24 * 14 },
  { key: 'yield', group: 'Field', name: 'Yield history', table: 'yield_history', at: null, fresh_h: null },
  { key: 'sensors', group: 'Sensors', name: 'Sensor readings (IoT)', table: 'cps_readings', at: 'measured_at', fresh_h: 1 },
  { key: 'predictions', group: 'CPS', name: 'Predictions', table: 'cps_predictions', at: 'made_at', fresh_h: null },
  { key: 'simulations', group: 'CPS', name: 'Saved simulations', table: 'cps_simulations', at: 'created_at', fresh_h: null }
];

// the data sources with their state (also read by the CPS screens summaries, routes/screens.js)
async function sourceList() {
  // one count per source and the sensor and quality summaries: independent reads, run at the same time
  var reads = await Promise.all([Promise.all(SOURCES.map(function (s) {
    return db.one('SELECT COUNT(*) AS n' + (s.at ? ', MAX(CASE WHEN ' + s.at + ' <= NOW() THEN ' + s.at + ' END) AS last, SUM(' + s.at + ' > NOW() - INTERVAL 1 DAY AND ' + s.at + ' <= NOW()) AS day' : '') + ' FROM ' + s.table);
  })),
    db.query("SELECT kind, COUNT(*) AS n, SUM(comm_state = 'online') AS online, SUM(simulated = 1) AS simulated, MAX(last_seen_at) AS last " +
      "FROM cps_sensors WHERE status <> 'retired' GROUP BY kind ORDER BY kind"),
    db.query('SELECT quality, COUNT(*) AS n FROM cps_readings WHERE measured_at > NOW() - INTERVAL 1 DAY GROUP BY quality')]);
  var out = [];
  SOURCES.forEach(function (s, i) {
    var row = reads[0][i];
    var age = s.at ? hoursSince(row.last) : null;
    var status = !Number(row.n) ? 'empty' : s.fresh_h === null || age === null ? 'ok' : age <= s.fresh_h ? 'ok' : age <= s.fresh_h * 3 ? 'late' : 'stale';
    out.push({ key: s.key, group: s.group, name: s.name, table: s.table, records: Number(row.n), last: ts(row.last), last_24h: s.at ? Number(row.day || 0) : null,
      age_h: r(age, 1), expected_h: s.fresh_h, status: status });
  });
  var sensors = reads[1];
  var quality = reads[2];
  return {
    sources: out,
    sensors: sensors.map(function (s) { return { kind: s.kind, sensors: Number(s.n), online: Number(s.online || 0), simulated: Number(s.simulated || 0), last: ts(s.last) }; }),
    reading_quality: quality.map(function (q) { return { quality: q.quality || 'unknown', readings: Number(q.n) }; }),
    simulator: (await settings.get('cps.simulator', '1')) === '1'
  };
}
router.get('/sources', h.wrap(async function (req, res) { res.json(await sourceList()); }));

// ------------------------------------------------------------------ model analysis
function score(pairs) {
  var n = pairs.length;
  if (!n) return null;
  var mean = pairs.reduce(function (a, p) { return a + p.a; }, 0) / n;
  var sse = 0, sst = 0, abs = 0, ape = 0, apeN = 0, bias = 0, inside = 0, withBand = 0;
  pairs.forEach(function (p) {
    var e = p.p - p.a;
    sse += e * e; sst += (p.a - mean) * (p.a - mean); abs += Math.abs(e); bias += e;
    if (p.a) { ape += Math.abs(e / p.a); apeN++; }
    if (p.low !== null && p.high !== null) { withBand++; if (p.a >= p.low && p.a <= p.high) inside++; }
  });
  return { n: n, r2: sst > 0 ? r(1 - sse / sst, 3) : null, rmse: r(Math.sqrt(sse / n), 3), mae: r(abs / n, 3), mape: apeN ? r(100 * ape / apeN, 1) : null,
    bias: r(bias / n, 3), coverage: withBand ? r(100 * inside / withBand, 0) : null, mean_actual: r(mean, 2) };
}

router.get('/models', h.wrap(async function (req, res) {
  var rows = await db.query('SELECT p.id, p.kind, p.model, p.crop, p.field_id, f.soil_no, p.made_at, p.target_date, p.value, p.low, p.high, p.unit, p.actual_value, p.actual_source ' +
    'FROM cps_predictions p LEFT JOIN fields f ON f.id = p.field_id WHERE p.actual_value IS NOT NULL ORDER BY p.kind, p.model, p.crop, p.made_at');
  var groups = {};
  rows.forEach(function (x) {
    var k = x.kind + '|' + (x.model || '-') + '|' + (x.crop || '-');
    (groups[k] = groups[k] || { kind: x.kind, model: x.model || '-', crop: x.crop || '-', unit: x.unit, pairs: [] }).pairs.push({
      p: Number(x.value), a: Number(x.actual_value), low: x.low === null ? null : Number(x.low), high: x.high === null ? null : Number(x.high) });
  });
  var models = Object.keys(groups).map(function (k) { var g = groups[k]; return Object.assign({ kind: g.kind, model: g.model, crop: g.crop, unit: g.unit }, score(g.pairs)); });
  var pending = await db.query('SELECT kind, COUNT(*) AS n FROM cps_predictions WHERE actual_value IS NULL GROUP BY kind ORDER BY kind');
  var kind = req.query.kind || (models[0] && models[0].kind) || 'yield';
  res.json({
    models: models,
    pending: pending.map(function (p) { return { kind: p.kind, predictions: Number(p.n) }; }),
    points: rows.filter(function (x) { return x.kind === kind; }).map(function (x) {
      return { id: x.id, crop: x.crop, field: x.soil_no, made_at: ts(x.made_at), predicted: r(x.value), actual: r(x.actual_value), low: r(x.low), high: r(x.high), source: x.actual_source };
    })
  });
}));

// ------------------------------------------------------------------ reports (CSV)
var REPORTS = {
  predictions: { title: 'Predictions', sql: 'SELECT p.run_no, p.kind, p.model, p.crop, f.soil_no AS field, p.made_at, p.target_date, p.value, p.low, p.high, p.unit, p.actual_value ' +
    'FROM cps_predictions p LEFT JOIN fields f ON f.id = p.field_id WHERE DATE(p.made_at) BETWEEN ? AND ? ORDER BY p.made_at DESC, p.id' },
  growth: { title: 'Growth surveys', sql: 'SELECT g.survey_date, f.soil_no AS field, f.crop, g.days_after_sowing, g.growth_stage, g.plant_height, g.tiller_number, g.leaf_number, g.spad, g.status ' +
    'FROM growth_surveys g JOIN fields f ON f.id = g.field_id WHERE g.survey_date BETWEEN ? AND ? ORDER BY g.survey_date DESC, f.id' },
  environment: { title: 'Daily weather', sql: 'SELECT obs_date, conditions, t_min, t_avg, t_max, humidity, rainfall, source FROM weather_daily WHERE obs_date BETWEEN ? AND ? ORDER BY obs_date' },
  sensors: { title: 'Sensor readings (daily averages)', sql: 'SELECT DATE(r.measured_at) AS day, s.sensor_no, s.kind, r.metric, ROUND(AVG(r.value), 2) AS avg_value, ' +
    'ROUND(MIN(r.value), 2) AS min_value, ROUND(MAX(r.value), 2) AS max_value, COUNT(*) AS readings FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id ' +
    'WHERE DATE(r.measured_at) BETWEEN ? AND ? GROUP BY DATE(r.measured_at), s.id, s.sensor_no, s.kind, r.metric ORDER BY day DESC, s.sensor_no, r.metric' },
  simulations: { title: 'Saved simulations', sql: 'SELECT sim_no, kind, title, summary, created_at FROM cps_simulations WHERE DATE(created_at) BETWEEN ? AND ? ORDER BY created_at DESC' }
};

function csv(rows) {
  if (!rows.length) return '﻿';
  var cols = Object.keys(rows[0]);
  function q(v) { if (v === null || v === undefined) return ''; var s = v instanceof Date ? ts(v) : String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  return '﻿' + cols.join(',') + '\r\n' + rows.map(function (x) { return cols.map(function (c) { return q(x[c]); }).join(','); }).join('\r\n') + '\r\n';
}

router.get('/reports', h.wrap(async function (req, res) {
  res.json(Object.keys(REPORTS).map(function (k) { return { key: k, title: REPORTS[k].title }; }));
}));

router.get('/reports/:kind', h.wrap(async function (req, res) {
  var rep = REPORTS[req.params.kind];
  if (!rep) throw h.fail(404, 'Unknown report');
  var to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : dates.today();
  var from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : dates.ymd(dates.addDays(dates.parse(to), -29));
  if (from > to) throw h.fail(400, 'The period starts after it ends');
  var rows = await db.query(rep.sql + ' LIMIT 20000', [from, to]);
  if (req.query.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="cps_' + req.params.kind + '_' + from + '_' + to + '.csv"');
    return res.send(csv(rows));
  }
  rows = rows.slice(0, 500).map(function (x) {
    var o = {};
    Object.keys(x).forEach(function (k) { var v = x[k]; o[k] = v instanceof Date ? ts(v) : typeof v === 'string' && /^-?\d+\.\d+$/.test(v) ? Number(v) : v; });
    return o;
  });
  res.json({ key: req.params.kind, title: rep.title, from: from, to: to, truncated: rows.length === 500,
    columns: rows.length ? Object.keys(rows[0]).map(function (k) { return { key: k, label: k.replace(/_/g, ' ') }; }) : [], rows: rows });
}));

// ------------------------------------------------------------------ settings
var CPS_SETTINGS = [
  { key: 'cps.simulator', label: 'Sensor simulator on (1) / off (0)', type: 'num', min: 0, max: 1 },
  { key: 'cps.offline_factor', label: 'Sensor offline after (× poll interval)', type: 'num', min: 2, max: 20 },
  { key: 'cps.shared_device_key', label: 'Shared device key accepted (1) / only the key of each device (0)', type: 'num', min: 0, max: 1 }
];

router.get('/settings', h.wrap(async function (req, res) {
  var all = await settings.all();
  res.json({ editable: auth.can(req.user, 'erp_am'), items: CPS_SETTINGS.map(function (s) { return Object.assign({ value: all[s.key] === undefined ? null : all[s.key] }, s); }) });
}));

router.put('/settings', auth.requireMenu('erp_am'), h.wrap(async function (req, res) {
  var b = req.body || {};
  var out = {};
  CPS_SETTINGS.forEach(function (s) {
    if (b[s.key] === undefined) return;
    var x = Number(b[s.key]);
    if (!isFinite(x) || x < s.min || x > s.max || (s.max === 1 && x !== 0 && x !== 1)) throw h.fail(400, s.label + ': ' + s.min + ' to ' + s.max);
    out[s.key] = String(s.key === 'cps.offline_factor' ? x : Math.round(x));
  });
  await settings.set(out);
  res.json({ saved: Object.keys(out) });
}));

router.sourceList = sourceList;
router.score = score;
router.REPORTS = REPORTS;
module.exports = router;
