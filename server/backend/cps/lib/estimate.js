// CPS crop growth intelligence (SRS 5.4, CPS-020 .. CPS-027) and the state of every field for the digital twin.
// One context load reads the measured inputs (surveys, nutrient diagnoses, weed surveys, pest records, soil probes,
// weather station, forecast); the functions below derive the analysis. Every derived number names its basis:
// measured (from a sensor or survey), predicted (model output) or planned (ERP plan).
var db = require('../../core/db');
var dates = require('../../core/dates');
var agro = require('../../core/formulas/agro');

var STAGES = {
  rice: [[0.15, 'Seedling'], [0.35, 'Tillering'], [0.55, 'Panicle initiation'], [0.7, 'Heading'], [0.85, 'Grain filling'], [9, 'Maturity']],
  wheat: [[0.12, 'Emergence'], [0.3, 'Tillering'], [0.6, 'Overwintering'], [0.75, 'Jointing'], [0.88, 'Heading'], [9, 'Maturity']]
};
function stage(crop, das, maturity) {
  var names = STAGES[crop] || STAGES.rice;
  var p = das / maturity;
  for (var i = 0; i < names.length; i++) if (p <= names[i][0]) return names[i][1];
  return 'Maturity';
}
function stageIndex(crop, name) {
  var names = (STAGES[crop] || STAGES.rice).map(function (s) { return s[1]; });
  return names.indexOf(name);
}

function r(v, n) { if (v === null || v === undefined || !isFinite(v)) return null; var f = Math.pow(10, n === undefined ? 1 : n); return Math.round(v * f) / f; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function mean(a) { return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length : null; }
function centroid(f) {
  if (f.boundary) {
    var pts = String(f.boundary).split(';').map(function (p) { return p.split(',').map(Number); });
    return [mean(pts.map(function (p) { return p[0]; })), mean(pts.map(function (p) { return p[1]; }))];
  }
  return [f.x + f.w / 2, f.y + f.h / 2];
}
function byKey(rows, key) { var m = {}; rows.forEach(function (x) { m[x[key]] = x; }); return m; }
function groupBy(rows, key) { var m = {}; rows.forEach(function (x) { (m[x[key]] = m[x[key]] || []).push(x); }); return m; }

// ------------------------------------------------------------------ environment (CPS-011 .. CPS-016), measured + forecast
async function environment() {
  var air = db.num(await db.query("SELECT r.metric, AVG(r.value) AS avg, MIN(r.value) AS min, MAX(r.value) AS max, SUM(r.value) AS sum, COUNT(*) AS n " +
    "FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id WHERE s.kind = 'weather_station' AND r.quality = 'ok' AND r.measured_at > NOW() - INTERVAL 72 HOUR " +
    'GROUP BY r.metric'), ['avg', 'min', 'max', 'sum', 'n']);
  var a = byKey(air, 'metric');
  var wet = await db.one("SELECT COUNT(DISTINCT DATE_FORMAT(r.measured_at, '%Y-%m-%d %H')) AS h FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id " +
    "WHERE s.kind IN ('weather_station', 'micro_climate') AND r.metric = 'humidity' AND r.quality = 'ok' AND r.value >= 90 AND r.measured_at > NOW() - INTERVAL 48 HOUR");
  var fc = db.num(await db.query('SELECT forecast_date, conditions, t_max, t_min, t_avg, humidity FROM weather_forecast WHERE forecast_date > CURDATE() ' +
    'ORDER BY forecast_date LIMIT 7'), ['t_max', 't_min', 't_avg', 'humidity']);
  var avgOf = function (m) { return a[m] ? a[m].avg : null; };
  return {
    measured: { t_avg_72h: r(avgOf('temperature')), t_min_72h: r(a.temperature && a.temperature.min), t_max_72h: r(a.temperature && a.temperature.max),
      rh_avg_72h: r(avgOf('humidity')), rain_72h: r(a.rainfall ? a.rainfall.sum : 0), wind_avg_72h: r(avgOf('wind_speed')), wind_max_72h: r(a.wind_speed && a.wind_speed.max),
      wet_hours_48h: Number(wet.h || 0) },
    forecast: { days: fc.length, t_avg: r(mean(fc.map(function (x) { return x.t_avg; }))), t_min: fc.length ? Math.min.apply(null, fc.map(function (x) { return x.t_min; })) : null,
      rh_avg: r(mean(fc.map(function (x) { return x.humidity; }))), rain_days: fc.filter(function (x) { return x.conditions === 'rain' || x.conditions === 'snow'; }).length,
      daily: fc }
  };
}

// ------------------------------------------------------------------ everything the field analysis needs, in one load
// The queries do not depend on each other (only the plan lines on the plan), so they run at the same time on the pool:
// the load takes about as long as its slowest query, not the sum of all of them.
async function loadContext() {
  var planLinesP = db.one("SELECT id, plan_no, year FROM pl_plans WHERE plan_level = 'annual' AND status IN ('approved', 'closed') ORDER BY year DESC, version DESC LIMIT 1")
    .then(function (plan) {
      if (!plan) return { plan: plan, lines: [] };
      return db.query('SELECT field_id, target_yield_t_ha, area_ha FROM pl_crop_lines WHERE plan_id = ? AND field_id IS NOT NULL', [plan.id])
        .then(function (lines) { return { plan: plan, lines: lines }; });
    });
  var r = await Promise.all([
    db.query('SELECT f.id, f.soil_no, f.crop, f.cultivar_id, f.department_id, f.area_ha, f.grade, f.sowing_date, f.boundary, f.x, f.y, f.w, f.h, ' +
      'DATEDIFF(CURDATE(), f.sowing_date) AS das, c.name AS cultivar_name, c.color, c.maturity_days, c.base_temp, c.phyllochron, c.max_leaves, c.max_tillers, ' +
      'c.potential_yield, d.name AS department_name FROM fields f JOIN cultivars c ON c.id = f.cultivar_id LEFT JOIN departments d ON d.id = f.department_id ' +
      "WHERE f.status = 'active' ORDER BY f.id"),
    db.query('SELECT obs_date, t_avg FROM weather_daily ORDER BY obs_date'),
    db.query('SELECT g.* FROM growth_surveys g JOIN (SELECT field_id, MAX(survey_date) AS d FROM growth_surveys GROUP BY field_id) x ' +
      'ON x.field_id = g.field_id AND x.d = g.survey_date ORDER BY g.id'),
    db.query('SELECT g.field_id, g.spad FROM growth_surveys g JOIN (SELECT field_id, MAX(survey_date) AS d FROM growth_surveys g2 ' +
      'WHERE survey_date < (SELECT MAX(survey_date) FROM growth_surveys g3 WHERE g3.field_id = g2.field_id) GROUP BY field_id) x ON x.field_id = g.field_id AND x.d = g.survey_date'),
    db.query('SELECT n.* FROM nutrient_status n JOIN (SELECT field_id, MAX(id) AS id FROM nutrient_status GROUP BY field_id) x ON x.id = n.id'),
    db.query('SELECT field_id, MAX(coverage_pct) AS coverage, MAX(survey_date) AS last, ' +
      "SUBSTRING_INDEX(GROUP_CONCAT(species ORDER BY coverage_pct DESC SEPARATOR '|'), '|', 1) AS species FROM cps_weed_surveys " +
      'WHERE survey_date > CURDATE() - INTERVAL 30 DAY GROUP BY field_id'),
    db.query('SELECT p.field_id, p.pest_name, p.category, MAX(p.occurred_on) AS last, SUM(p.damaged_area_m2) AS dmg, SUM(p.individuals) AS n ' +
      'FROM pests p WHERE p.occurred_on > CURDATE() - INTERVAL 30 DAY GROUP BY p.field_id, p.pest_name, p.category'),
    db.query('SELECT * FROM pest_catalog ORDER BY crop, id'),
    db.query("SELECT s.field_id, s.sensor_no, s.comm_state, r.metric, r.value, r.measured_at FROM cps_readings r JOIN (SELECT r2.sensor_id, r2.metric, MAX(r2.id) AS id " +
      "FROM cps_readings r2 JOIN cps_sensors s2 ON s2.id = r2.sensor_id WHERE s2.kind = 'soil' AND r2.quality = 'ok' AND r2.measured_at > NOW() - INTERVAL 3 DAY " +
      'GROUP BY r2.sensor_id, r2.metric) m ON m.id = r.id JOIN cps_sensors s ON s.id = r.sensor_id'),
    db.query("SELECT field_id, sensor_no, comm_state, last_seen_at FROM cps_sensors WHERE kind = 'soil' AND status = 'active'"),
    db.query('SELECT h.* FROM harvest_conditions h JOIN (SELECT field_id, MAX(assessed_on) AS d FROM harvest_conditions GROUP BY field_id) x ' +
      'ON x.field_id = h.field_id AND x.d = h.assessed_on'),
    db.query("SELECT field_id, severity, message FROM cps_alarms WHERE status IN ('open', 'acknowledged') AND field_id IS NOT NULL"),
    planLinesP,
    environment()
  ]);
  var fields = db.num(r[0], ['area_ha', 'grade', 'das', 'maturity_days', 'base_temp', 'phyllochron', 'max_leaves', 'max_tillers', 'potential_yield', 'x', 'y', 'w', 'h']);
  var weather = db.num(r[1], ['t_avg']);
  var surveys = groupBy(db.num(r[2], ['leaf_number', 'tiller_number', 'plant_height', 'spad', 'days_after_sowing']), 'field_id');
  var prevSpad = byKey(db.num(r[3], ['spad']), 'field_id');
  var nutr = byKey(db.num(r[4], ['n_pct', 'p_pct', 'k_pct', 'spad']), 'field_id');
  var weeds = byKey(db.num(r[5], ['coverage']), 'field_id');
  var pests = groupBy(db.num(r[6], ['dmg', 'n']), 'field_id');
  var catalog = db.num(r[7], ['growth_rate', 'spread_prob', 'optimum_temp', 'dose_per_ha']);
  var soil = {};
  r[8].forEach(function (x) {
    var o = soil[x.field_id] = soil[x.field_id] || { sensor_no: x.sensor_no, comm_state: x.comm_state, at: x.measured_at };
    o[x.metric] = Number(x.value);
    if (x.measured_at > o.at) o.at = x.measured_at;
  });
  var probes = byKey(r[9], 'field_id');
  var harvest = byKey(db.num(r[10], ['maturity_pct', 'grain_moisture_pct', 'lodging_pct', 'expected_yield_t_ha', 'harvested_pct']), 'field_id');
  var alarms = groupBy(r[11], 'field_id');
  var plan = r[12].plan;
  var planLines = plan ? byKey(db.num(r[12].lines, ['target_yield_t_ha', 'area_ha']), 'field_id') : {};
  return { fields: fields, weather: weather, surveys: surveys, prevSpad: prevSpad, nutr: nutr, weeds: weeds, pests: pests, catalog: catalog, soil: soil, probes: probes,
    harvest: harvest, plan: plan, planLines: planLines, alarms: alarms, env: r[13] };
}

// growing degree days since sowing (daily observations; the remaining days use the last observed mean)
function gdd(ctx, f) {
  var sow = String(f.sowing_date).slice(0, 10);
  var sum = 0;
  ctx.weather.forEach(function (w) { if (String(w.obs_date).slice(0, 10) >= sow) sum += agro.gdd(w.t_avg, w.t_avg, f.base_temp); }); // E-F07 on the daily mean
  return sum;
}

// ------------------------------------------------------------------ pest & disease risk (CPS-024, CPS-025)
function pestRisks(ctx, f) {
  var env = ctx.env;
  var here = ctx.pests[f.id] || [];
  var c = centroid(f);
  var near = ctx.fields.filter(function (g) {
    if (g.id === f.id || g.crop !== f.crop) return false;
    var d = centroid(g);
    return Math.hypot(d[0] - c[0], d[1] - c[1]) < 220;
  });
  var tNow = env.measured.t_avg_72h !== null ? env.measured.t_avg_72h : env.forecast.t_avg;
  var rhNow = env.measured.rh_avg_72h !== null ? env.measured.rh_avg_72h : env.forecast.rh_avg;
  var wet = clamp(env.measured.wet_hours_48h / 12, 0, 1);
  return ctx.catalog.filter(function (p) { return p.crop === f.crop; }).map(function (p) {
    var disease = p.category === 'disease';
    var rec = here.filter(function (x) { return x.pest_name === p.name; })[0];
    var share = rec ? rec.dmg / (f.area_ha * 10000) : 0;
    var neighbours = near.filter(function (g) { return (ctx.pests[g.id] || []).some(function (x) { return x.pest_name === p.name; }); }).map(function (g) { return g.soil_no; });
    function score(t, rh, w) {
      var tf = t === null ? 0.5 : Math.exp(-Math.pow((t - p.optimum_temp) / 7, 2));
      var hum = rh === null ? 0.3 : clamp((rh - 55) / 35, 0, 1);
      var s = 0.25 * tf + (disease ? 0.22 * Math.max(hum, w) : 0.12 * hum) + (rec ? 0.33 + Math.min(0.15, share * 5) : 0) +
        (neighbours.length ? Math.min(0.25, 0.12 * neighbours.length * p.spread_prob / 0.12) : 0);
      return Math.round(100 * clamp(s, 0, 1));
    }
    var now = score(tNow, rhNow, wet);
    var next = Math.min(100, Math.round(score(env.forecast.t_avg, env.forecast.rh_avg, 0) * (rec ? 1 + p.growth_rate : 1)));
    var lvl = function (s) { return s >= 60 ? 'high' : s >= 35 ? 'medium' : 'low'; };
    return { pest: p.name, category: p.category, catalog_id: p.id, risk_now: now, risk_7d: next, level: lvl(Math.max(now, next)),
      present: !!rec, damaged_m2: rec ? r(rec.dmg) : 0, damaged_pct: r(share * 100, 2), neighbours: neighbours, optimum_temp: p.optimum_temp,
      control: p.control_measure, pesticide: p.pesticide, dose_per_ha: p.dose_per_ha, dose_unit: p.dose_unit };
  }).sort(function (a, b) { return Math.max(b.risk_now, b.risk_7d) - Math.max(a.risk_now, a.risk_7d); });
}

// ------------------------------------------------------------------ field states
function computeFieldStates(ctx) {
  // cultivar peers: mean leaf, tillers and thermal time of the latest surveys (the reference for the performance index)
  var peers = {};
  ctx.fields.forEach(function (f) {
    f._gdd = gdd(ctx, f);
    var s = (ctx.surveys[f.id] || [])[0];
    if (!s) return;
    var p = peers[f.cultivar_id] = peers[f.cultivar_id] || { leaf: [], tiller: [], gdd: [] };
    p.leaf.push(s.leaf_number); p.tiller.push(s.tiller_number); p.gdd.push(f._gdd);
  });
  return ctx.fields.map(function (f) {
    var s = (ctx.surveys[f.id] || [])[0] || null;
    var expected = stage(f.crop, f.das, f.maturity_days);
    var recorded = s ? s.growth_stage : null;
    var diff = recorded ? stageIndex(f.crop, recorded) - stageIndex(f.crop, expected) : null;
    var progress = clamp(f.das / f.maturity_days, 0, 1);
    // growth performance (CPS-026): leaf and tiller numbers against cultivar peers, corrected for thermal time
    var perf = null;
    var leafExp = null;
    var tillerExp = null;
    var p = peers[f.cultivar_id];
    if (s && p && p.leaf.length) {
      var pl = mean(p.leaf);
      leafExp = Math.min(f.max_leaves, pl + (f._gdd - mean(p.gdd)) / f.phyllochron);
      tillerExp = Math.min(f.max_tillers, mean(p.tiller) * (leafExp / Math.max(0.5, pl)));
      perf = 100 * (0.5 * clamp(s.leaf_number / Math.max(0.5, leafExp), 0.5, 1.3) + 0.5 * clamp(s.tiller_number / Math.max(0.3, tillerExp), 0.5, 1.3));
    }
    // nutrition (CPS-022)
    var n = ctx.nutr[f.id] || null;
    var spad = s && s.spad ? s.spad : n ? n.spad : null;
    var spadDrop = s && ctx.prevSpad[f.id] && s.spad ? ctx.prevSpad[f.id].spad - s.spad : null;
    var nStatus = n && n.status === 'deficient' ? 'deficient' : spad !== null && spad < 35 ? 'low SPAD' : n ? 'sufficient' : 'no data';
    // weeds (CPS-023)
    var wd = ctx.weeds[f.id] || null;
    // soil and water (measured by the field probe)
    var soil = ctx.soil[f.id] || null;
    var probe = ctx.probes[f.id] || null;
    var dry = soil && f.crop === 'wheat' && soil.soil_moisture !== undefined && soil.soil_moisture < 20;
    var paddyLow = soil && f.crop === 'rice' && soil.water_level !== undefined && soil.water_level < 1;
    // pest and disease risk
    var risks = pestRisks(ctx, f);
    var top = risks[0] || null;
    var dmgShare = (ctx.pests[f.id] || []).reduce(function (a, x) { return a + x.dmg; }, 0) / (f.area_ha * 10000);
    var indicators = [];
    if (ctx.env.measured.wet_hours_48h >= 6) indicators.push(ctx.env.measured.wet_hours_48h + ' h of humidity >= 90 % in 48 h (leaf wetness)');
    if (spadDrop !== null && spadDrop > 3) indicators.push('SPAD fell by ' + r(spadDrop) + ' since the previous survey');
    (ctx.pests[f.id] || []).filter(function (x) { return x.category === 'disease'; }).forEach(function (x) { indicators.push(x.pest_name + ' recorded ' + x.last + ' (' + r(x.dmg) + ' m2)'); });
    // yield estimate (CPS-027): potential x land grade x measured condition factors
    var factors = {
      land_grade: 1 - 0.06 * (f.grade - 1),
      growth: perf === null ? 1 : 0.85 + 0.15 * Math.min(1.1, perf / 100),
      nutrition: nStatus === 'deficient' ? 0.94 : nStatus === 'low SPAD' ? 0.96 : 1,
      pests: 1 - Math.min(0.25, dmgShare * 3),
      weeds: wd ? 1 - Math.min(0.2, wd.coverage / 100 * 0.6) : 1,
      water: dry ? 0.95 : paddyLow ? 0.96 : 1,
      weather: f.crop === 'rice' && progress > 0.5 && ctx.env.forecast.t_min !== null && ctx.env.forecast.t_min < 15 ? 0.97 :
        f.crop === 'wheat' && ctx.env.forecast.t_min !== null && ctx.env.forecast.t_min < -12 ? 0.95 : 1
    };
    var y = f.potential_yield;
    Object.keys(factors).forEach(function (k) { y *= factors[k]; factors[k] = r(factors[k], 3); });
    var band = 0.06 + 0.12 * (1 - progress);
    var hc = ctx.harvest[f.id] || null;
    var pl = ctx.planLines[f.id] || null;
    var harvestDate = dates.ymd(dates.addDays(dates.parse(f.sowing_date), f.maturity_days));
    return {
      id: f.id, soil_no: f.soil_no, crop: f.crop, cultivar_id: f.cultivar_id, cultivar_name: f.cultivar_name, color: f.color, department_name: f.department_name,
      area_ha: f.area_ha, grade: f.grade, sowing_date: String(f.sowing_date).slice(0, 10), das: f.das, maturity_days: f.maturity_days, progress_pct: r(progress * 100),
      gdd: r(f._gdd, 0), boundary: f.boundary, x: f.x, y: f.y, w: f.w, h: f.h,
      stage_expected: expected, stage_recorded: recorded, stage_diff: diff,
      stage_status: diff === null ? 'no survey' : diff > 0 ? 'ahead' : diff < 0 ? 'behind' : 'on track',
      survey: s ? { date: String(s.survey_date).slice(0, 10), leaf: s.leaf_number, tiller: s.tiller_number, height: s.plant_height, spad: s.spad, stage: s.growth_stage } : null,
      performance: r(perf), leaf_expected: r(leafExp), tiller_expected: r(tillerExp),
      performance_status: perf === null ? 'no survey' : perf >= 95 ? 'good' : perf >= 85 ? 'fair' : 'poor',
      nutrition: { status: nStatus, n_pct: n ? n.n_pct : null, p_pct: n ? n.p_pct : null, k_pct: n ? n.k_pct : null, spad: spad, spad_drop: r(spadDrop), diag_date: n ? String(n.diag_date).slice(0, 10) : null },
      weeds: wd ? { coverage_pct: wd.coverage, species: wd.species, last: String(wd.last).slice(0, 10) } : null,
      soil: soil ? { moisture: r(soil.soil_moisture), water_level: r(soil.water_level), soil_temp: r(soil.soil_temp), at: soil.at } : null,
      probe: probe ? { sensor_no: probe.sensor_no, comm_state: probe.comm_state, last_seen_at: probe.last_seen_at } : null,
      water_status: dry ? 'dry' : paddyLow ? 'low water' : soil ? 'ok' : 'no data',
      pest_risk: top ? { level: top.level, score: Math.max(top.risk_now, top.risk_7d), pest: top.pest } : null,
      risks: risks, disease_indicators: indicators,
      yield: { value: r(y, 2), low: r(y * (1 - band), 2), high: r(y * (1 + band), 2), unit: 't/ha', production_t: r(y * f.area_ha, 1), factors: factors,
        basis: 'predicted', model: 'CPS factor model v1', potential: f.potential_yield },
      mes_assessment: hc ? { expected_yield_t_ha: hc.expected_yield_t_ha, maturity_pct: hc.maturity_pct, readiness: hc.readiness,
        est_harvest_date: hc.est_harvest_date ? String(hc.est_harvest_date).slice(0, 10) : null, grain_moisture_pct: hc.grain_moisture_pct, lodging_pct: hc.lodging_pct } : null,
      plan: pl ? { target_yield_t_ha: pl.target_yield_t_ha, plan_no: ctx.plan.plan_no, vs_plan_pct: r((y / pl.target_yield_t_ha - 1) * 100) } : null,
      harvest_date: hc && hc.est_harvest_date ? String(hc.est_harvest_date).slice(0, 10) : harvestDate,
      alarms: (ctx.alarms[f.id] || []).length
    };
  });
}

// ------------------------------------------------------------------ one shared, recent field analysis
// The context (about 15 queries) and the field states are read by many screens and jobs at once: the CPS dashboard and summaries,
// the digital twin, the feed, the advice. They share one copy for up to CACHE_MS, and the callers that ask while it is being
// loaded wait for that one load. Every change a user makes (core/audit onChange) starts a new copy at once, so a saved survey or
// alarm decision shows immediately; sensor readings and the background jobs appear within CACHE_MS. Each caller gets a copy of
// its own (the data survive JSON unchanged: dates are strings), so no request can alter what another one reads.
var CACHE_MS = 5000;
var generation = 0;
var snapshot = null;     // { gen, at, json } of the context
var loading = null;      // { gen, promise } of the load in progress
var statesCopy = null;   // { snap, json } of the field states of one loaded snapshot (not only one generation: readings
                         // written in process do not change the generation, so each reload gets its own states)
var loads = 0;           // numbers each loaded snapshot
function invalidate() { generation++; snapshot = null; statesCopy = null; }
require('../../core/audit').onChange(invalidate);
function withGeneration(ctx, gen, snap) {
  Object.defineProperty(ctx, '__generation', { value: gen, enumerable: false });
  Object.defineProperty(ctx, '__snapshot', { value: snap, enumerable: false });
  return ctx;
}

async function context() {
  if (snapshot && snapshot.gen === generation && Date.now() - snapshot.at < CACHE_MS) return withGeneration(JSON.parse(snapshot.json), snapshot.gen, snapshot.id);
  if (!loading || loading.gen !== generation) {
    var gen = generation;
    var id = ++loads;
    var promise = loadContext().then(function (ctx) {
      var json = JSON.stringify(ctx);
      if (gen === generation) { snapshot = { gen: gen, id: id, at: Date.now(), json: json }; statesCopy = null; }
      return json;
    });
    loading = { gen: gen, id: id, promise: promise };
    promise.then(function () { if (loading && loading.promise === promise) loading = null; }, function () { if (loading && loading.promise === promise) loading = null; });
  }
  var mine = loading;
  return withGeneration(JSON.parse(await mine.promise), mine.gen, mine.id);
}

/** identifies the current shared copy (null when there is none): results computed from it can be reused while it is unchanged */
function snapshotKey() {
  return snapshot && snapshot.gen === generation && Date.now() - snapshot.at < CACHE_MS ? snapshot.gen + ':' + snapshot.at : null;
}

/** the number of changes made through the API so far: results that depend on farm data stay valid while it is unchanged */
function changeCount() { return generation; }

function fieldStates(ctx) {
  var gen = ctx ? ctx.__generation : undefined;
  var snap = ctx ? ctx.__snapshot : undefined;
  if (snap !== undefined && statesCopy && statesCopy.snap === snap) return JSON.parse(statesCopy.json);
  var states = computeFieldStates(ctx);
  if (snap !== undefined && gen === generation && snapshot && snapshot.id === snap) statesCopy = { snap: snap, json: JSON.stringify(states) };
  return states;
}

module.exports = { context: context, snapshotKey: snapshotKey, changeCount: changeCount, environment: environment, fieldStates: fieldStates, pestRisks: pestRisks, stage: stage, STAGES: STAGES, centroid: centroid };
