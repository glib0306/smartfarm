// CPS digital twin (SRS 5.6): one picture of the farm on the bird's-eye photo with the state of every asset -
// fields and plots (crop, stage, soil, pest risk, predicted yield), greenhouses, the irrigation system (reservoir,
// canals, pumps, flow), sensors and agricultural equipment - plus the CPS overview, recommendations (5.7) and the feed
// that CPS gives ERP and MES (12.4).
var express = require('express');
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var bus = require('../../core/events');
var est = require('../lib/estimate');
var advice = require('../lib/advice');
var simulator = require('../lib/simulator');

var router = express.Router();

function r(v, n) { if (v === null || v === undefined) return null; var f = Math.pow(10, n === undefined ? 1 : n); return Math.round(Number(v) * f) / f; }

async function latestValues(where) {
  var by = {};
  (await db.query("SELECT r.sensor_id, r.metric, r.value, r.measured_at FROM cps_readings r JOIN (SELECT r2.sensor_id, r2.metric, MAX(r2.id) AS id FROM cps_readings r2 " +
    "JOIN cps_sensors s2 ON s2.id = r2.sensor_id WHERE r2.quality = 'ok' AND r2.measured_at > NOW() - INTERVAL 3 DAY" + (where ? ' AND ' + where : '') +
    ' GROUP BY r2.sensor_id, r2.metric) x ON x.id = r.id')).forEach(function (x) {
    var o = by[x.sensor_id] = by[x.sensor_id] || { at: x.measured_at };
    o[x.metric] = r(x.value, 2);
    if (x.measured_at > o.at) o.at = x.measured_at;
  });
  return by;
}

router.get('/twin', h.wrap(async function (req, res) {
  var ctx = await est.context();
  var states = est.fieldStates(ctx);
  var vals = await latestValues();
  var sensors = db.num(await db.query("SELECT id, sensor_no, name, kind, x, y, field_id, greenhouse_id, pump_id, feature_code, simulated, status, comm_state, last_seen_at FROM cps_sensors WHERE status <> 'retired' ORDER BY sensor_no"),
    ['simulated']);
  sensors.forEach(function (s) { s.values = vals[s.id] || {}; });
  var greenhouses = db.num(await db.query('SELECT * FROM cps_greenhouses ORDER BY code'), ['area_m2', 't_min', 't_max', 'rh_min', 'rh_max', 'co2_max']);
  greenhouses.forEach(function (g) {
    var s = sensors.filter(function (x) { return x.greenhouse_id === g.id; })[0];
    g.sensor_no = s ? s.sensor_no : null;
    g.values = s ? s.values : {};
    var v = g.values;
    g.state = !s || v.temperature === undefined ? 'no data' : v.temperature > g.t_max ? 'too warm' : v.temperature < g.t_min ? 'too cold' : v.humidity > g.rh_max ? 'too humid' : 'in range';
  });
  var canals = db.num(await db.query('SELECT id, name, canal_type, pump_id, points, capacity_m3h FROM irrigation_canals ORDER BY id'), ['capacity_m3h']);
  var pumps = db.num(await db.query('SELECT id, name, x, y, status, flow_m3h, power_kw FROM irrigation_pumps ORDER BY id'), ['flow_m3h', 'power_kw']);
  pumps.forEach(function (p) {
    var s = sensors.filter(function (x) { return x.pump_id === p.id; })[0];
    p.measured_flow = s && s.values.flow !== undefined ? s.values.flow : null;
    p.sensor_no = s ? s.sensor_no : null;
  });
  var facilities = await db.query('SELECT id, code, name, kind, x, y, status FROM wm_facilities ORDER BY code');
  var features = await db.query("SELECT code, kind, name, geometry FROM lm_map_features WHERE kind <> 'parcel' ORDER BY kind, code");
  var reservoir = sensors.filter(function (s) { return s.feature_code === 'POND' || s.sensor_no === 'WL-01'; })[0];
  var equipment = db.num(await db.query('SELECT e.id, e.equipment_no, e.designation, e.type, t.x, t.y, t.heading, t.speed_kmh, t.status, t.task, t.recorded_at, t.field_id FROM equipment e ' +
    'JOIN (SELECT equipment_id, MAX(id) AS id FROM machine_telemetry WHERE recorded_at > NOW() - INTERVAL 2 DAY GROUP BY equipment_id) m ON m.equipment_id = e.id ' +
    'JOIN machine_telemetry t ON t.id = m.id ORDER BY e.id'), ['x', 'y', 'heading', 'speed_kmh']);
  var counts = await db.one("SELECT (SELECT COUNT(*) FROM cps_alarms WHERE status IN ('open', 'acknowledged')) AS alarms, " +
    "(SELECT COUNT(*) FROM cps_recommendations WHERE status = 'open') AS recommendations, (SELECT COUNT(*) FROM equipment) AS machines");
  res.json({
    fields: states.map(function (f) {
      return { id: f.id, soil_no: f.soil_no, crop: f.crop, cultivar_name: f.cultivar_name, color: f.color, department_name: f.department_name, area_ha: f.area_ha, grade: f.grade,
        boundary: f.boundary, x: f.x, y: f.y, w: f.w, h: f.h, das: f.das, progress_pct: f.progress_pct, stage: f.survey ? f.survey.stage : f.stage_expected,
        stage_status: f.stage_status, survey: f.survey, performance: f.performance, performance_status: f.performance_status, nutrition: f.nutrition.status,
        weeds_pct: f.weeds ? f.weeds.coverage_pct : null, soil: f.soil, water_status: f.water_status, probe: f.probe, pest_risk: f.pest_risk,
        yield: { value: f.yield.value, low: f.yield.low, high: f.yield.high, production_t: f.yield.production_t }, plan: f.plan, harvest_date: f.harvest_date, alarms: f.alarms };
    }),
    greenhouses: greenhouses, sensors: sensors, canals: canals, pumps: pumps, facilities: facilities, features: features, equipment: equipment,
    reservoir: reservoir ? { sensor_no: reservoir.sensor_no, level_m: reservoir.values.water_level === undefined ? null : reservoir.values.water_level, at: reservoir.values.at } : null,
    env: ctx.env, counts: { alarms: Number(counts.alarms), recommendations: Number(counts.recommendations), machines: Number(counts.machines) }
  });
}));

// ------------------------------------------------------------------ CPS overview
router.get('/overview', h.wrap(async function (req, res) {
  var sensors = await db.query("SELECT status, comm_state, simulated, COUNT(*) AS n FROM cps_sensors GROUP BY status, comm_state, simulated");
  var sum = { total: 0, online: 0, late: 0, offline: 0, unknown: 0, simulated: 0, out_of_service: 0 };
  sensors.forEach(function (x) {
    var n = Number(x.n);
    sum.total += n;
    if (x.status === 'active') sum[x.comm_state] += n; else sum.out_of_service += n;
    if (Number(x.simulated)) sum.simulated += n;
  });
  var q24 = await db.one("SELECT COUNT(*) AS n, SUM(quality = 'ok') AS ok, SUM(quality = 'suspect') AS suspect, SUM(quality = 'rejected') AS rejected FROM cps_readings WHERE received_at > NOW() - INTERVAL 24 HOUR");
  var alarms = await db.query("SELECT a.id, a.category, a.severity, a.message, a.last_at, a.status, s.sensor_no FROM cps_alarms a LEFT JOIN cps_sensors s ON s.id = a.sensor_id " +
    "WHERE a.status IN ('open', 'acknowledged') ORDER BY FIELD(a.status, 'open', 'acknowledged'), FIELD(a.severity, 'critical', 'serious', 'warning'), a.last_at DESC");
  var recs = await db.query("SELECT r.id, r.rec_no, r.category, r.priority, r.title, r.basis, r.status, f.soil_no FROM cps_recommendations r LEFT JOIN fields f ON f.id = r.field_id " +
    "WHERE r.status = 'open' ORDER BY FIELD(r.priority, 'high', 'medium', 'low'), r.created_at DESC LIMIT 8");
  var recCount = await db.query("SELECT priority, COUNT(*) AS n FROM cps_recommendations WHERE status = 'open' GROUP BY priority");
  var lastRun = await db.one("SELECT run_no, MAX(made_at) AS made_at, COUNT(*) AS n FROM cps_predictions GROUP BY run_no ORDER BY made_at DESC LIMIT 1");
  var sims = await db.one('SELECT COUNT(*) AS n, MAX(created_at) AS last FROM cps_simulations');
  var ctx = await est.context();
  var states = est.fieldStates(ctx);
  var station = await db.query("SELECT r.metric, r.value, r.measured_at FROM cps_readings r JOIN (SELECT r2.metric, MAX(r2.id) AS id FROM cps_readings r2 JOIN cps_sensors s ON s.id = r2.sensor_id " +
    "WHERE s.kind = 'weather_station' AND r2.quality = 'ok' AND r2.measured_at > NOW() - INTERVAL 1 DAY GROUP BY r2.metric) x ON x.id = r.id");
  var now = {};
  station.forEach(function (x) { now[x.metric] = r(x.value, 1); now.at = x.measured_at; });
  var crops = {};
  states.forEach(function (f) {
    var c = crops[f.crop] = crops[f.crop] || { crop: f.crop, fields: 0, area_ha: 0, production_t: 0, planned_t: 0, risk_high: 0, dry: 0, stages: {} };
    c.fields++; c.area_ha += f.area_ha; c.production_t += f.yield.production_t;
    if (f.plan) c.planned_t += f.plan.target_yield_t_ha * f.area_ha;
    if (f.pest_risk && f.pest_risk.level === 'high') c.risk_high++;
    if (f.water_status !== 'ok' && f.water_status !== 'no data') c.dry++;
    var st = f.survey ? f.survey.stage : f.stage_expected;
    c.stages[st] = (c.stages[st] || 0) + 1;
  });
  res.json({
    sensors: sum, readings_24h: { n: Number(q24.n || 0), ok: Number(q24.ok || 0), suspect: Number(q24.suspect || 0), rejected: Number(q24.rejected || 0) },
    alarms: alarms, recommendations: recs, recommendation_counts: recCount.reduce(function (a, x) { a[x.priority] = Number(x.n); return a; }, {}),
    last_run: lastRun ? { run_no: lastRun.run_no, made_at: lastRun.made_at, n: Number(lastRun.n) } : null, simulations: { n: Number(sims.n), last: sims.last },
    weather_now: now, env: ctx.env, simulator: { enabled: simulator.state.running, ticks: simulator.state.ticks, last_tick: simulator.state.last_tick },
    crops: Object.keys(crops).sort().map(function (k) { var c = crops[k]; return Object.assign(c, { area_ha: r(c.area_ha), production_t: r(c.production_t), planned_t: c.planned_t ? r(c.planned_t) : null }); })
  });
}));

// ------------------------------------------------------------------ recommendations (5.7)
router.get('/recommendations', h.wrap(async function (req, res) {
  var st = req.query.status || 'live';
  var where = st === 'live' ? "r.status IN ('open', 'accepted')" : st === 'all' ? '1 = 1' : 'r.status = ?';
  res.json(db.num(await db.query('SELECT r.*, f.soil_no, f.crop, g.code AS greenhouse_code, s.sensor_no, u.full_name AS decided_by_name FROM cps_recommendations r ' +
    'LEFT JOIN fields f ON f.id = r.field_id LEFT JOIN cps_greenhouses g ON g.id = r.greenhouse_id LEFT JOIN cps_sensors s ON s.id = r.sensor_id ' +
    'LEFT JOIN users u ON u.id = r.decided_by WHERE ' + where + " ORDER BY FIELD(r.status, 'open', 'accepted', 'done', 'dismissed', 'expired'), FIELD(r.priority, 'high', 'medium', 'low'), " +
    'r.created_at DESC LIMIT 500', st === 'live' || st === 'all' ? [] : [st]), ['quantity']));
}));

router.post('/recommendations/refresh', h.wrap(async function (req, res) { res.json(await advice.refresh()); }));

router.post('/recommendations/:id/decide', auth.requireMenu('cps_advice'), h.wrap(async function (req, res) {
  var b = req.body || {};
  var rec = await db.one('SELECT * FROM cps_recommendations WHERE id = ?', [req.params.id]);
  if (!rec) throw h.fail(404, 'Recommendation not found');
  var to = { accept: 'accepted', dismiss: 'dismissed', done: 'done' }[b.decision];
  if (!to) throw h.fail(400, 'Decision: accept, dismiss or done');
  var allowed = { accepted: ['open'], dismissed: ['open', 'accepted'], done: ['accepted'] }[to];
  if (allowed.indexOf(rec.status) < 0) throw h.fail(409, 'A recommendation that is ' + rec.status + ' cannot be ' + to, { warning: true });
  var note = String(b.note || '').trim().slice(0, 255);
  if (to === 'dismissed' && !note) throw h.fail(400, 'Say why the recommendation is dismissed');
  // announced as cps.recommendation.decided: an accepted one is shown to the people who plan the work in MES (mes/events.js);
  // CPS does not switch any equipment
  await db.transaction(async function (q) {
    // from the status checked above only: a parallel decision (or an expiry) gets 409 and announces nothing
    var upd = await q('UPDATE cps_recommendations SET status = ?, decided_by = ?, decided_at = NOW(), decision_note = ? WHERE id = ? AND status = ?', [to, req.user.id, note || null, rec.id, rec.status]);
    if (!upd.affectedRows) throw h.fail(409, 'The recommendation changed meanwhile; reload it', { warning: true });
    await bus.emit(q, 'cps.recommendation.decided', { id: rec.id, rec_no: rec.rec_no, status: to, from: rec.status, title: rec.title, action: rec.action,
      priority: rec.priority, field_id: rec.field_id, note: note || null }, { ref_id: rec.id, user_id: req.user.id });
  });
  res.json(await db.one('SELECT * FROM cps_recommendations WHERE id = ?', [rec.id]));
}));

module.exports = router;
