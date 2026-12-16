// CPS summaries for the CPS screens (mounted inside the CPS router, /api/cps, menu cps), all from the farm records and
// the CPS models - nothing here is sample data:
//   GET /dashboard?field=   fields monitored, area, growth performance, simulated yield against the plan, the farm map,
//                           the growth prediction of one field, yield by crop, the state of the inputs and the models
//   GET /summary/growth     crop growth: stages, SPAD trend, status and leaf forecast by crop, growth progress of a field
//   GET /summary/yield      yield simulation: simulated against planned production by crop and field, inputs, scenarios
//   GET /summary/sources    data sources: the five input groups, coverage of the fields, the latest data of a field
//   GET /summary/models     model analysis: accuracy of the yield model by crop, predicted against actual, model inputs
//   GET /summary/scenarios  four standard production scenarios run on the scenario simulator, and the saved simulations
//   GET /summary/reports    the report kinds with their rows in a period, key indicators, predicted against actual yield
// "Growth performance" is the CPS growth index: leaf and tiller numbers of the latest survey against the cultivar peers,
// corrected for thermal time (100 % = as the peers). Simulated yield is the CPS factor model (lib/estimate.js).
var router = require('express').Router();
var db = require('../../core/db');
var h = require('../../core/http');
var dates = require('../../core/dates');
var est = require('../lib/estimate');
var scenario = require('../lib/scenario');
var admin = require('./admin');

function r(v, n) { if (v === null || v === undefined || !isFinite(v)) return null; var f = Math.pow(10, n === undefined ? 1 : n); return Math.round(Number(v) * f) / f; }
function sum(list, fn) { return list.reduce(function (a, x) { return a + (Number(fn(x)) || 0); }, 0); }
function ts(v) { if (!v) return null; return v instanceof Date ? dates.ymd(v) + ' ' + v.toTimeString().slice(0, 5) : String(v).slice(0, 16); }
function d10(v) { return v instanceof Date ? dates.ymd(v) : v ? String(v).slice(0, 10) : null; }
function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
function pctOf(a, b) { return b ? r(100 * a / b) : null; }

async function farm() {
  var ctx = await est.context();
  return { ctx: ctx, fields: est.fieldStates(ctx) };
}

// the stage of a field (surveyed, else expected), the next stage and the days until it by the cultivar's calendar
function stageInfo(f) {
  var list = est.STAGES[f.crop] || est.STAGES.rice;
  var names = list.map(function (x) { return x[1]; });
  var cur = f.survey && names.indexOf(f.survey.stage) >= 0 ? f.survey.stage : f.stage_expected;
  var i = names.indexOf(cur);
  var next = i >= 0 && i < names.length - 1 ? names[i + 1] : null;
  return { stage: cur, index: i, stages: names, next_stage: next, next_in_days: next ? Math.max(0, Math.round(list[i][0] * f.maturity_days - f.das)) : null };
}

// area-weighted mean growth performance of the fields with a survey
function avgPerf(fs) {
  var w = 0, s = 0;
  fs.forEach(function (f) { if (f.performance !== null) { s += f.performance * f.area_ha; w += f.area_ha; } });
  return w ? r(s / w) : null;
}
function mostCommon(list) {
  var m = {};
  list.forEach(function (x) { m[x] = (m[x] || 0) + 1; });
  return Object.keys(m).sort(function (a, b) { return m[b] - m[a]; })[0] || null;
}

function byCrop(fs) {
  var out = {};
  fs.forEach(function (f) {
    var c = out[f.crop] = out[f.crop] || { crop: f.crop, fields: [], };
    c.fields.push(f);
  });
  return Object.keys(out).sort().map(function (k) {
    var l = out[k].fields;
    var planned = l.filter(function (f) { return f.plan; });
    var plan = sum(planned, function (f) { return f.plan.target_yield_t_ha * f.area_ha; });
    var sim = sum(l, function (f) { return f.yield.production_t; });
    return {
      crop: k, fields: l.length, area_ha: r(sum(l, function (f) { return f.area_ha; }), 2), performance: avgPerf(l),
      stage: mostCommon(l.map(function (f) { return stageInfo(f).stage; })), progress_pct: r(sum(l, function (f) { return f.progress_pct; }) / l.length),
      on_track: l.filter(function (f) { return f.stage_status === 'on track'; }).length, behind: l.filter(function (f) { return f.stage_status === 'behind'; }).length,
      ahead: l.filter(function (f) { return f.stage_status === 'ahead'; }).length,
      plan_t: planned.length ? r(plan) : null, simulated_t: r(sim),
      // the plan comparison counts only the fields that have a plan line
      simulated_planned_t: r(sum(planned, function (f) { return f.yield.production_t; }))
    };
  });
}

// fields for the farm map
function mapFields(fs) {
  return fs.map(function (f) {
    var s = stageInfo(f);
    return { id: f.id, soil_no: f.soil_no, crop: f.crop, cultivar_name: f.cultivar_name, color: f.color, boundary: f.boundary, x: f.x, y: f.y, w: f.w, h: f.h,
      area_ha: f.area_ha, stage: s.stage, stage_status: f.stage_status, performance: f.performance, progress_pct: f.progress_pct, yield_t_ha: f.yield.value,
      production_t: f.yield.production_t, plan_t_ha: f.plan ? f.plan.target_yield_t_ha : null, vs_plan_pct: f.plan ? f.plan.vs_plan_pct : null,
      pest: f.pest_risk ? f.pest_risk.level : null, alarms: f.alarms };
  });
}

// latest growth (leaf number) prediction of each field
async function growthForecasts() {
  var rows = await db.query("SELECT p.field_id, p.value, p.target_date, p.detail, p.made_at FROM cps_predictions p WHERE p.kind = 'growth' AND p.id IN " +
    "(SELECT MAX(id) FROM cps_predictions WHERE kind = 'growth' GROUP BY field_id)");
  var m = {};
  rows.forEach(function (x) {
    var d = {};
    try { d = JSON.parse(x.detail || '{}'); } catch (e) { d = {}; }
    m[x.field_id] = { leaf_now: d.from_leaf === undefined ? null : Number(d.from_leaf), leaf_forecast: r(x.value, 1), date: d10(x.target_date), made_at: ts(x.made_at) };
  });
  return m;
}

function focusOf(fs, req) {
  var id = Number(req.query.field);
  var f = fs.filter(function (x) { return x.id === id; })[0];
  if (f) return f;
  // without a choice: the field surveyed last
  var surveyed = fs.filter(function (x) { return x.survey; }).sort(function (a, b) { return a.survey.date < b.survey.date ? 1 : a.survey.date > b.survey.date ? -1 : a.id - b.id; });
  return surveyed[0] || fs[0] || null;
}
function focusView(f, gf) {
  if (!f) return null;
  var s = stageInfo(f);
  var g = gf[f.id] || null;
  return { id: f.id, soil_no: f.soil_no, crop: f.crop, cultivar_name: f.cultivar_name, area_ha: f.area_ha, das: f.das, maturity_days: f.maturity_days,
    progress_pct: f.progress_pct, stage: s.stage, stages: s.stages, stage_index: s.index, next_stage: s.next_stage, next_in_days: s.next_in_days,
    stage_status: f.stage_status, performance: f.performance, survey: f.survey, growth: g, yield: { value: f.yield.value, low: f.yield.low, high: f.yield.high },
    plan_t_ha: f.plan ? f.plan.target_yield_t_ha : null, harvest_date: f.harvest_date };
}

// the five input groups of the CPS models, from the data sources
var GROUPS = [
  { key: 'mes', label: 'MES data', desc: 'Production plan, field operations, growth survey', sources: ['mes_orders', 'mes_daily', 'mes_plans', 'growth'] },
  { key: 'weather', label: 'Meteorological data', desc: 'Weather, temperature, rainfall, humidity, wind', sources: ['weather'] },
  { key: 'micro', label: 'Micro-meteorological', desc: 'Field climate stations: temperature, humidity, wind, solar radiation', sources: ['micro'] },
  { key: 'soil', label: 'Soil data', desc: 'Soil moisture, water level, laboratory tests (pH, N, P, K)', sources: ['soil', 'soil_tests'] },
  { key: 'sensors', label: 'Field sensors (IoT)', desc: 'Probes, water level, flow, greenhouse climate', sources: ['sensors'] }
];
var RANK = { ok: 0, late: 1, stale: 2, empty: 3 };
function groups(src) {
  return GROUPS.map(function (g) {
    var l = src.sources.filter(function (s) { return g.sources.indexOf(s.key) >= 0; });
    var worst = l.reduce(function (a, s) { return RANK[s.status] > RANK[a] ? s.status : a; }, 'ok');
    var last = l.reduce(function (a, s) { return s.last && (!a || s.last > a) ? s.last : a; }, null);
    return { key: g.key, label: g.label, desc: g.desc, status: l.length ? worst : 'empty', last: last, records: sum(l, function (s) { return s.records; }), sources: l.map(function (s) { return s.name; }) };
  });
}

async function yieldScores() {
  var rows = await db.query("SELECT p.crop, p.value, p.low, p.high, p.actual_value FROM cps_predictions p WHERE p.kind = 'yield' AND p.actual_value IS NOT NULL");
  var pairs = function (l) { return l.map(function (x) { return { p: Number(x.value), a: Number(x.actual_value), low: x.low === null ? null : Number(x.low), high: x.high === null ? null : Number(x.high) }; }); };
  var crops = {};
  rows.forEach(function (x) { (crops[x.crop] = crops[x.crop] || []).push(x); });
  return { all: admin.score(pairs(rows)), crops: Object.keys(crops).sort().map(function (c) { return Object.assign({ crop: c }, admin.score(pairs(crops[c]))); }) };
}
async function lastRun(kind) {
  return db.one('SELECT MAX(made_at) AS at, COUNT(DISTINCT run_no) AS runs FROM cps_predictions WHERE kind = ?', [kind]);
}
function modelState(run) {
  if (!run || !run.at) return { text: 'No run', tone: 'bad' };
  var hours = (Date.now() - new Date(run.at).getTime()) / 3600000;
  return hours <= 48 ? { text: 'Up to date', tone: 'good' } : { text: 'Run due', tone: 'warn' };
}

// predicted and actual yield (t/ha) by month of the harvest the prediction was for
async function monthlyAccuracy() {
  var rows = await db.query("SELECT DATE_FORMAT(target_date, '%Y-%m') AS m, AVG(value) AS p, AVG(actual_value) AS a, COUNT(*) AS n FROM cps_predictions " +
    "WHERE kind = 'yield' AND actual_value IS NOT NULL GROUP BY m ORDER BY m");
  return rows.map(function (x) { return { month: x.m, predicted: r(x.p, 2), actual: r(x.a, 2), n: Number(x.n) }; });
}

// four standard production scenarios on the scenario simulator (seeded: the same farm state gives the same result)
var STANDARD = [
  { name: 'Current practice', key: 'S-01', conditions: 'Current plan, standard irrigation and pest control' },
  { name: 'Optimized input', key: 'S-02', irrigation: 'full', pest_control: 'intensive', conditions: 'Full irrigation, intensive pest control' },
  { name: 'Water saving', key: 'S-03', irrigation: 'deficit', conditions: 'Deficit irrigation, same inputs' },
  { name: 'Climate risk (dry)', key: 'S-04', weather: 'dry', conditions: 'Dry season, current practice' }
];
// The four runs (4 x 300 Monte-Carlo runs over every field) depend on the field analysis and the prices, which move slowly: the
// result is reused for up to SCENARIO_MS while nothing was changed through the API (a saved survey, price or decision, or a
// device reading, makes the next request run them again).
var SCENARIO_MS = 60000;
var scenarioCache = null;
async function standardScenarios() {
  var count = est.changeCount();
  if (scenarioCache && scenarioCache.count === count && Date.now() - scenarioCache.at < SCENARIO_MS) return JSON.parse(scenarioCache.json);
  var value = await runStandardScenarios();
  if (count === est.changeCount()) scenarioCache = { count: count, at: Date.now(), json: JSON.stringify(value) };
  return value;
}
async function runStandardScenarios() {
  var out = await scenario.simulate({ crop: 'all', runs: 300, scenarios: STANDARD });
  return {
    area_ha: out.area_ha, fields: out.fields, runs: out.runs,
    scenarios: out.scenarios.map(function (s, i) {
      return { key: STANDARD[i].key, name: s.name, conditions: STANDARD[i].conditions, labels: s.labels, production_t: s.production_t, yield_t_ha: s.yield_t_ha,
        water_m3: s.water_m3, cost: s.cost, revenue: s.revenue, margin: s.margin, vs_base_pct: s.vs_first.production_pct, settings: s.settings };
    })
  };
}

// the weather station now (latest value of each metric in the last day)
async function stationNow() {
  var rows = await db.query("SELECT r.metric, r.value, r.measured_at FROM cps_readings r JOIN (SELECT r2.metric, MAX(r2.id) AS id FROM cps_readings r2 JOIN cps_sensors s ON s.id = r2.sensor_id " +
    "WHERE s.kind = 'weather_station' AND r2.quality = 'ok' AND r2.measured_at > NOW() - INTERVAL 1 DAY GROUP BY r2.metric) x ON x.id = r.id");
  var now = {};
  rows.forEach(function (x) { now[x.metric] = r(x.value, 1); now.at = ts(x.measured_at); });
  return now;
}

// ------------------------------------------------------------------ dashboard
router.get('/dashboard', h.wrap(async function (req, res) {
  // the reads do not depend on each other: they run at the same time
  var got = await Promise.all([farm(), growthForecasts(), admin.sourceList(),
    db.one("SELECT COUNT(*) AS n, SUM(comm_state = 'online') AS online FROM cps_sensors WHERE status = 'active'"), lastRun('growth'), lastRun('yield'), yieldScores()]);
  var F = got[0];
  var fs = F.fields;
  var gf = got[1];
  var crops = byCrop(fs);
  var src = got[2];
  var online = fs.filter(function (f) { return f.probe && f.probe.comm_state === 'online'; }).length;
  var area = sum(fs, function (f) { return f.area_ha; });
  var sim = sum(fs, function (f) { return f.yield.production_t; });
  var plan = sum(crops, function (c) { return c.plan_t; });
  var simPlanned = sum(crops, function (c) { return c.simulated_planned_t; });
  var vs = plan ? r((simPlanned / plan - 1) * 100) : null;
  var sensors = got[3];
  var gRun = got[4];
  var yRun = got[5];
  var sc = got[6];
  res.json({
    date: dates.today(), plan_no: (F.ctx.plan && F.ctx.plan.plan_no) || null,
    kpis: [
      { key: 'monitored', label: 'Fields monitored', value: online, unit: '/ ' + fs.length, sub: 'field probes online', pct: pctOf(online, fs.length) },
      { key: 'area', label: 'Cultivated area', value: r(area), unit: 'ha', sub: fs.length + ' fields' },
      { key: 'growth', label: 'Avg. growth performance', value: avgPerf(fs), unit: '%', sub: 'latest surveys vs cultivar peers' },
      { key: 'yield', label: 'Simulated total yield', value: r(sim), unit: 't', sub: 'CPS factor model' },
      { key: 'plan', label: 'vs. plan', value: vs === null ? 0 : vs, text: vs === null ? 'no plan' : (vs >= 0 ? '+' : '') + vs + ' %', unit: '%', tone: vs === null ? null : vs >= 0 ? 'good' : 'bad',
        sub: plan ? r(simPlanned) + ' of ' + r(plan) + ' t planned' : 'no approved plan lines' }
    ],
    fields: mapFields(fs),
    focus: focusView(focusOf(fs, req), gf),
    yield_by_crop: crops.map(function (c) { return { crop: c.crop, area_ha: c.area_ha, plan_t: c.plan_t, simulated_t: c.simulated_planned_t, simulated_all_t: c.simulated_t }; }),
    totals: { plan_t: r(plan), simulated_t: r(simPlanned), difference_t: r(simPlanned - plan), difference_pct: vs },
    inputs: groups(src),
    status: [
      { key: 'growth', label: 'Crop growth model', state: modelState(gRun).text, tone: modelState(gRun).tone, detail: gRun && gRun.at ? 'last run ' + ts(gRun.at) : 'no run yet' },
      { key: 'yield', label: 'Yield simulation model', state: modelState(yRun).text, tone: modelState(yRun).tone,
        detail: sc.all ? 'MAPE ' + sc.all.mape + ' % on ' + sc.all.n + ' harvests' : 'not validated yet' },
      { key: 'sync', label: 'Data synchronization', state: Number(sensors.online) === Number(sensors.n) ? 'Up to date' : 'Partly offline',
        tone: Number(sensors.online) === Number(sensors.n) ? 'good' : 'warn', detail: Number(sensors.online || 0) + ' of ' + Number(sensors.n) + ' sensors online' },
      { key: 'db', label: 'Database (shared)', state: 'Connected', tone: 'good', detail: 'ERP, MES and CPS on one database' }
    ]
  });
}));

// ------------------------------------------------------------------ area summaries
var AREAS = {};

AREAS.growth = async function (req) {
  var F = await farm();
  var fs = F.fields;
  var gf = await growthForecasts();
  var crops = byCrop(fs);
  var surveyed = fs.filter(function (f) { return f.survey; });
  var stages = {};
  fs.forEach(function (f) { var s = stageInfo(f).stage; stages[s] = (stages[s] || 0) + 1; });
  var weeks = await db.query("SELECT DATE_SUB(g.survey_date, INTERVAL WEEKDAY(g.survey_date) DAY) AS wk, f.crop, AVG(g.spad) AS spad FROM growth_surveys g JOIN fields f ON f.id = g.field_id " +
    'WHERE g.spad IS NOT NULL AND g.survey_date > CURDATE() - INTERVAL 8 WEEK AND g.survey_date <= CURDATE() GROUP BY wk, f.crop ORDER BY wk');
  var labels = [];
  weeks.forEach(function (x) { var d = d10(x.wk); if (labels.indexOf(d) < 0) labels.push(d); });
  var cropNames = crops.map(function (c) { return c.crop; });
  return {
    kpis: [
      { key: 'monitored', label: 'Monitored fields', value: surveyed.length, unit: '/ ' + fs.length, sub: 'with a growth survey' },
      { key: 'crops', label: 'Crops', value: crops.length, sub: cropNames.map(cap).join(', ') },
      { key: 'area', label: 'Cultivated area', value: r(sum(fs, function (f) { return f.area_ha; })), unit: 'ha' },
      { key: 'growth', label: 'Avg. growth performance', value: avgPerf(fs), unit: '%', sub: fs.filter(function (f) { return f.stage_status === 'on track'; }).length + ' fields on track' },
      { key: 'stage', label: 'Current stage', value: 0, text: mostCommon(fs.map(function (f) { return stageInfo(f).stage; })) || '-', sub: 'most fields' }
    ],
    stages: Object.keys(stages).map(function (k) { return { label: k, value: stages[k] }; }).sort(function (a, b) { return b.value - a.value; }),
    spad: { labels: labels.map(function (d) { return d.slice(5); }), series: cropNames.map(function (c) {
      return { label: cap(c), values: labels.map(function (d) {
        var x = weeks.filter(function (w) { return d10(w.wk) === d && w.crop === c; })[0];
        return x ? r(x.spad) : null;
      }) };
    }) },
    crops: crops.map(function (c) {
      var l = fs.filter(function (f) { return f.crop === c.crop && gf[f.id] && gf[f.id].leaf_now !== null; });
      var now = l.length ? sum(l, function (f) { return gf[f.id].leaf_now; }) / l.length : null;
      var fc = l.length ? sum(l, function (f) { return gf[f.id].leaf_forecast; }) / l.length : null;
      return Object.assign({}, c, { leaf_now: r(now), leaf_forecast: r(fc), leaf_change_pct: now ? r((fc / now - 1) * 100) : null,
        forecast_date: l.length ? gf[l[0].id].date : null });
    }),
    fields: mapFields(fs),
    focus: focusView(focusOf(fs, req), gf)
  };
};

AREAS.yield = async function () {
  var F = await farm();
  var fs = F.fields;
  var crops = byCrop(fs);
  var plan = sum(crops, function (c) { return c.plan_t; });
  var simPlanned = sum(crops, function (c) { return c.simulated_planned_t; });
  var sim = sum(fs, function (f) { return f.yield.production_t; });
  var area = sum(fs, function (f) { return f.area_ha; });
  var yRun = await lastRun('yield');
  var src = await admin.sourceList();
  return {
    plan_no: (F.ctx.plan && F.ctx.plan.plan_no) || null,
    kpis: [
      { key: 'simulated', label: 'Simulated total yield', value: r(sim), unit: 't', sub: fs.length + ' fields' },
      { key: 'plan', label: 'MES plan yield', value: r(plan), unit: 't', sub: 'approved plan targets' },
      { key: 'difference', label: 'Difference', value: r(simPlanned - plan), text: (simPlanned >= plan ? '+' : '') + r(simPlanned - plan) + ' t', unit: 't',
        sub: plan ? (simPlanned >= plan ? '+' : '') + r((simPlanned / plan - 1) * 100) + ' % against the plan' : '', tone: simPlanned >= plan ? 'good' : 'bad' },
      { key: 'per_ha', label: 'Avg. yield per ha', value: area ? r(sim / area, 2) : 0, unit: 't/ha' },
      { key: 'model', label: 'Simulation model', value: 0, text: 'Factor v1', sub: 'CPS factor model' },
      { key: 'status', label: 'Model status', value: 0, text: modelState(yRun).text, tone: modelState(yRun).tone, sub: yRun && yRun.at ? 'run ' + ts(yRun.at) : '' }
    ],
    crops: crops.map(function (c) {
      return { crop: c.crop, area_ha: c.area_ha, plan_t: c.plan_t, simulated_t: c.simulated_planned_t,
        difference_t: c.plan_t === null ? null : r(c.simulated_planned_t - c.plan_t), difference_pct: c.plan_t ? r((c.simulated_planned_t / c.plan_t - 1) * 100) : null };
    }),
    total: { area_ha: r(area, 2), plan_t: r(plan), simulated_t: r(simPlanned), difference_t: r(simPlanned - plan), difference_pct: plan ? r((simPlanned / plan - 1) * 100) : null },
    fields: mapFields(fs),
    by_field: fs.filter(function (f) { return f.plan; }).map(function (f) { return { field: f.soil_no, crop: f.crop, plan_t_ha: f.plan.target_yield_t_ha, simulated_t_ha: f.yield.value }; }),
    inputs: groups(src).concat([{ key: 'growth', label: 'Crop growth (current)', status: fs.some(function (f) { return f.survey; }) ? 'ok' : 'empty',
      last: fs.reduce(function (a, f) { return f.survey && (!a || f.survey.date > a) ? f.survey.date : a; }, null) }]),
    scenarios: await standardScenarios()
  };
};

AREAS.sources = async function (req) {
  var F = await farm();
  var fs = F.fields;
  var src = await admin.sourceList();
  var g = groups(src);
  var micro = src.sensors.filter(function (s) { return s.kind === 'micro_climate'; })[0];
  var n = fs.length;
  var f = focusOf(fs, req);
  var station = await stationNow();
  var probe = f ? await db.one("SELECT sensor_no, comm_state, last_seen_at, poll_s FROM cps_sensors WHERE field_id = ? AND kind = 'soil' ORDER BY id LIMIT 1", [f.id]) : null;
  var weather = g.filter(function (x) { return x.key === 'weather'; })[0];
  return {
    groups: g,
    list: src.sources,
    sensors: src.sensors,
    reading_quality: src.reading_quality,
    coverage: [
      { key: 'mes', label: 'MES data (plan lines)', pct: pctOf(fs.filter(function (x) { return x.plan; }).length, n) },
      { key: 'weather', label: 'Meteorological', pct: weather && weather.status === 'ok' ? 100 : 0 },
      { key: 'micro', label: 'Micro-meteorological (stations online)', pct: micro ? pctOf(micro.online, micro.sensors) : 0 },
      { key: 'soil', label: 'Soil data (fields with readings)', pct: pctOf(fs.filter(function (x) { return x.soil; }).length, n) },
      { key: 'sensors', label: 'Field sensors (probes online)', pct: pctOf(fs.filter(function (x) { return x.probe && x.probe.comm_state === 'online'; }).length, n) }
    ],
    fields: fs.map(function (x) { return { id: x.id, soil_no: x.soil_no, crop: x.crop }; }),
    recent: f ? {
      field: f.soil_no, field_id: f.id, crop: f.crop,
      environment: station,
      soil: f.soil ? Object.assign({}, f.soil, { at: ts(f.soil.at) }) : null,
      survey: f.survey,
      sensor: probe ? { sensor_no: probe.sensor_no, comm_state: probe.comm_state, last_seen_at: ts(probe.last_seen_at), poll_s: probe.poll_s } : null
    } : null
  };
};

AREAS.models = async function () {
  var F = await farm();
  var sc = await yieldScores();
  var gRun = await lastRun('growth');
  var yRun = await lastRun('yield');
  var pts = await db.query("SELECT f.soil_no, p.crop, p.value, p.actual_value, p.target_date FROM cps_predictions p JOIN fields f ON f.id = p.field_id " +
    "WHERE p.kind = 'yield' AND p.actual_value IS NOT NULL ORDER BY p.target_date DESC, f.id LIMIT 12");
  var src = await admin.sourceList();
  var fs = F.fields;
  var FACTORS = [['land_grade', 'Land grade'], ['growth', 'Growth performance'], ['nutrition', 'Nutrition (N status, SPAD)'], ['pests', 'Pest and disease damage'],
    ['weeds', 'Weed cover'], ['water', 'Water (soil moisture, paddy level)'], ['weather', 'Weather (forecast minimum temperature)']];
  var all = sc.all;
  return {
    kpis: [
      { key: 'growth', label: 'Growth model', value: 0, text: modelState(gRun).text, tone: modelState(gRun).tone, sub: 'thermal time (phyllochron)' },
      { key: 'yield', label: 'Yield model', value: 0, text: modelState(yRun).text, tone: modelState(yRun).tone, sub: 'CPS factor model v1' },
      { key: 'accuracy', label: 'Model accuracy', value: all && all.mape !== null ? r(100 - all.mape) : 0, unit: '%', sub: all ? '100 % − MAPE' : 'no harvest to compare yet' },
      { key: 'rmse', label: 'RMSE', value: all ? all.rmse : 0, unit: 't/ha', sub: all ? 'R² ' + all.r2 : '' },
      { key: 'last', label: 'Last run', value: 0, text: yRun && yRun.at ? ts(yRun.at).slice(5) : '-', sub: (yRun ? Number(yRun.runs) : 0) + ' yield runs' },
      { key: 'pairs', label: 'Validation data', value: all ? all.n : 0, unit: 'harvests', sub: 'predictions with a measured yield' }
    ],
    crops: sc.crops,
    overall: all,
    points: pts.reverse().map(function (x) { return { field: x.soil_no, crop: x.crop, predicted: r(x.value, 2), actual: r(x.actual_value, 2), date: d10(x.target_date) }; }),
    monthly: await monthlyAccuracy(),
    factors: FACTORS.map(function (k) {
      var vals = fs.map(function (f) { return f.yield.factors[k[0]]; }).filter(function (v) { return v !== null && v !== undefined; });
      return { key: k[0], label: k[1], mean: vals.length ? r(sum(vals, function (v) { return v; }) / vals.length, 3) : null, min: vals.length ? Math.min.apply(null, vals) : null };
    }),
    inputs: groups(src)
  };
};

AREAS.scenarios = async function () {
  var s = await standardScenarios();
  var base = s.scenarios[0];
  var bestYield = s.scenarios.slice().sort(function (a, b) { return b.production_t.mean - a.production_t.mean; })[0];
  var bestMargin = s.scenarios.slice().sort(function (a, b) { return b.margin - a.margin; })[0];
  var saved = await db.query('SELECT s.id, s.sim_no, s.kind, s.title, s.created_at, u.full_name AS created_by_name FROM cps_simulations s LEFT JOIN users u ON u.id = s.created_by ORDER BY s.created_at DESC LIMIT 10');
  var savedN = await db.one('SELECT COUNT(*) AS n FROM cps_simulations');
  return {
    kpis: [
      { key: 'scenarios', label: 'Scenarios', value: s.scenarios.length, sub: Number(savedN.n) + ' saved simulations' },
      { key: 'best', label: 'Best yield scenario', value: 0, text: bestYield.key, sub: bestYield.production_t.mean + ' t, ' + (bestYield.vs_base_pct >= 0 ? '+' : '') + bestYield.vs_base_pct + ' %' },
      { key: 'per_ha', label: 'Avg. yield per ha', value: bestYield.yield_t_ha, unit: 't/ha', sub: 'best yield scenario' },
      { key: 'improvement', label: 'Yield improvement', value: bestYield.vs_base_pct, text: (bestYield.vs_base_pct >= 0 ? '+' : '') + bestYield.vs_base_pct + ' %', unit: '%', tone: bestYield.vs_base_pct > 0 ? 'good' : null, sub: 'against current practice' },
      { key: 'recommended', label: 'Recommended', value: 0, text: bestMargin.key, sub: 'highest margin: ' + bestMargin.name }
    ],
    area_ha: s.area_ha, fields: s.fields, runs: s.runs, base: base.key, best: bestYield.key, recommended: bestMargin.key,
    scenarios: s.scenarios,
    saved: saved.map(function (x) { return { id: x.id, sim_no: x.sim_no, kind: x.kind, title: x.title, created_at: ts(x.created_at), created_by: x.created_by_name }; })
  };
};

// a real calendar day YYYY-MM-DD (not 2026-13-99)
function isDay(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) return false;
  var d = dates.parse(v);
  return !!d && !isNaN(d.getTime()) && dates.ymd(d) === v;
}

AREAS.reports = async function (req) {
  var to = isDay(req.query.to) ? req.query.to : dates.today();
  var from = isDay(req.query.from) ? req.query.from : dates.ymd(dates.addDays(dates.parse(to), -29));
  if (from > to) throw h.fail(400, 'The period starts after it ends');
  var kinds = [];
  var keys = Object.keys(admin.REPORTS);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var c = await db.one('SELECT COUNT(*) AS n FROM (' + admin.REPORTS[k].sql + ') x', [from, to]);
    kinds.push({ key: k, title: admin.REPORTS[k].title, rows: Number(c.n) });
  }
  var F = await farm();
  var fs = F.fields;
  var sc = await yieldScores();
  var sim = sum(fs, function (f) { return f.yield.production_t; });
  var area = sum(fs, function (f) { return f.area_ha; });
  return {
    from: from, to: to, kinds: kinds,
    kpis: [
      { key: 'growth', label: 'Avg. growth performance', value: avgPerf(fs), unit: '%' },
      { key: 'yield', label: 'Simulated yield', value: r(sim), unit: 't' },
      { key: 'per_ha', label: 'Avg. yield per ha', value: area ? r(sim / area, 2) : 0, unit: 't/ha' },
      { key: 'accuracy', label: 'Model accuracy', value: sc.all && sc.all.mape !== null ? r(100 - sc.all.mape) : 0, unit: '%', sub: sc.all ? sc.all.n + ' harvests' : 'no harvest yet' }
    ],
    monthly: await monthlyAccuracy()
  };
};

router.get('/summary/:area', h.wrap(async function (req, res) {
  var a = AREAS[req.params.area];
  if (!a) throw h.fail(404, 'Unknown CPS area: ' + req.params.area);
  var out = await a(req);
  out.area = req.params.area;
  res.json(out);
}));

router.AREAS = AREAS; // the screen summaries, reused by routes/models.js
module.exports = router;
