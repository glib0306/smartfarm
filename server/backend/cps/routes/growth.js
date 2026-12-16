// CPS crop growth intelligence (SRS 5.4, CPS-020 .. CPS-027): growth and weed surveys (recorded by `cps_survey`),
// growth stage analysis, nutritional status, weeds, pest risk forecast, disease indicators, growth performance and
// yield estimates per field. Analysis: permission `cps`.
var express = require('express');
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var dates = require('../../core/dates');
var registers = require('../../core/registers');
var est = require('../lib/estimate');

var router = express.Router();
var STAGE_NAMES = Array.from(new Set(est.STAGES.rice.concat(est.STAGES.wheat).map(function (s) { return s[1]; })));

function writeNeeds(key) {
  return function (req, res, next) { return req.method === 'GET' ? next() : auth.requireMenu(key)(req, res, next); };
}
function noFuture(col, label) {
  return function (v) { if (v[col] && v[col] > dates.today()) throw h.fail(400, label + ' cannot be in the future'); };
}

var REGS = [
  { key: 'surveys', table: 'growth_surveys', label: 'Growth surveys', order: 'survey_date DESC, id DESC', dateCol: 'survey_date', remove: false,
    note: 'Leaf and tiller numbers are the means of the sampled plants. Days after sowing are filled in from the field\'s sowing date.',
    stamp: function (ctx) { return { surveyed_by: ctx.user.id }; },
    validate: async function (v, old, ctx, q) {
      noFuture('survey_date', 'Survey date')(v);
      var fid = v.field_id || (old && old.field_id);
      var day = v.survey_date || (old && String(old.survey_date).slice(0, 10));
      var f = (await q('SELECT crop, sowing_date FROM fields WHERE id = ?', [fid]))[0];
      if (f && day) v.days_after_sowing = Math.max(0, dates.daysBetween(String(f.sowing_date).slice(0, 10), day) - 1);
      var stage = v.growth_stage || (old && old.growth_stage);
      if (f && stage && !est.STAGES[f.crop].some(function (s) { return s[1] === stage; })) throw h.fail(400, stage + ' is not a ' + f.crop + ' growth stage');
    },
    columns: [
      { key: 'field_id', label: 'Field', type: 'ref', ref: 'fields', required: true }, { key: 'survey_date', label: 'Date', type: 'date', required: true },
      { key: 'days_after_sowing', label: 'DAS', type: 'int', form: false },
      { key: 'growth_stage', label: 'Growth stage', type: 'select', options: STAGE_NAMES, required: true },
      { key: 'leaf_number', label: 'Leaves', type: 'num', min: 0, max: 25, required: true }, { key: 'tiller_number', label: 'Tillers', type: 'num', min: 0, max: 60, required: true },
      { key: 'plant_height', label: 'Height cm', type: 'num', min: 0, max: 200, required: true }, { key: 'spad', label: 'SPAD', type: 'num', min: 0, max: 70, required: true },
      { key: 'status', label: 'Condition', type: 'select', options: ['normal', 'abnormal', 'harvest'], def: 'normal' },
      { key: 'notes', label: 'Notes', type: 'textarea', list: false }, { key: 'surveyed_by', label: 'Surveyed by', type: 'ref', ref: 'users', form: false }] },
  { key: 'weeds', table: 'cps_weed_surveys', label: 'Weed surveys', order: 'survey_date DESC, id DESC', dateCol: 'survey_date', remove: false,
    stamp: function (ctx) { return { surveyed_by: ctx.user.id, created_at: dates.today() + ' ' + new Date().toTimeString().slice(0, 8) }; },
    validate: async function (v) { noFuture('survey_date', 'Survey date')(v); },
    columns: [
      { key: 'field_id', label: 'Field', type: 'ref', ref: 'fields', required: true }, { key: 'survey_date', label: 'Date', type: 'date', required: true },
      { key: 'species', label: 'Species', required: true }, { key: 'coverage_pct', label: 'Cover %', type: 'num', min: 0, max: 100, required: true },
      { key: 'density_m2', label: 'Plants / m²', type: 'num', min: 0 },
      { key: 'weed_stage', label: 'Weed stage', type: 'select', options: ['seedling', 'vegetative', 'flowering', 'seeding'] },
      { key: 'notes', label: 'Notes', type: 'textarea', list: false }, { key: 'surveyed_by', label: 'Surveyed by', type: 'ref', ref: 'users', form: false }] }
];
router.use('/g', writeNeeds('cps_survey'), registers.router('cps', REGS));

function summarise(states) {
  var crops = {};
  states.forEach(function (f) {
    var c = crops[f.crop] = crops[f.crop] || { crop: f.crop, fields: 0, area_ha: 0, stages: {}, perf: [], behind: 0, nutrition_issues: 0, weeds_over: 0, risk_high: 0, risk_medium: 0,
      production_t: 0, low_t: 0, high_t: 0, planned_t: 0, planned_area: 0 };
    c.fields++;
    c.area_ha += f.area_ha;
    var st = f.survey ? f.survey.stage : f.stage_expected;
    c.stages[st] = (c.stages[st] || 0) + 1;
    if (f.performance !== null) c.perf.push(f.performance);
    if (f.stage_status === 'behind') c.behind++;
    if (f.nutrition.status === 'deficient' || f.nutrition.status === 'low SPAD') c.nutrition_issues++;
    if (f.weeds && f.weeds.coverage_pct >= 12) c.weeds_over++;
    if (f.pest_risk && f.pest_risk.level === 'high') c.risk_high++;
    if (f.pest_risk && f.pest_risk.level === 'medium') c.risk_medium++;
    c.production_t += f.yield.production_t;
    c.low_t += f.yield.low * f.area_ha;
    c.high_t += f.yield.high * f.area_ha;
    if (f.plan) { c.planned_t += f.plan.target_yield_t_ha * f.area_ha; c.planned_area += f.area_ha; }
  });
  return Object.keys(crops).sort().map(function (k) {
    var c = crops[k];
    var r1 = function (v) { return Math.round(v * 10) / 10; };
    return { crop: c.crop, fields: c.fields, area_ha: r1(c.area_ha), stages: c.stages, performance: c.perf.length ? r1(c.perf.reduce(function (a, b) { return a + b; }, 0) / c.perf.length) : null,
      behind: c.behind, nutrition_issues: c.nutrition_issues, weeds_over: c.weeds_over, risk_high: c.risk_high, risk_medium: c.risk_medium,
      production_t: r1(c.production_t), low_t: r1(c.low_t), high_t: r1(c.high_t), yield_t_ha: Math.round(c.production_t / c.area_ha * 100) / 100,
      planned_t: c.planned_area ? r1(c.planned_t) : null };
  });
}

router.get('/growth/fields', h.wrap(async function (req, res) {
  var ctx = await est.context();
  var states = est.fieldStates(ctx);
  res.json({ fields: states, crops: summarise(states), env: ctx.env, plan: ctx.plan });
}));

router.get('/growth/fields/:id', h.wrap(async function (req, res) {
  var ctx = await est.context();
  var f = est.fieldStates(ctx).filter(function (x) { return x.id === Number(req.params.id); })[0];
  if (!f) throw h.fail(404, 'Field not found or not active');
  f.surveys = db.num(await db.query('SELECT g.*, u.full_name AS surveyed_by_name FROM growth_surveys g LEFT JOIN users u ON u.id = g.surveyed_by WHERE g.field_id = ? ORDER BY g.survey_date',
    [f.id]), ['leaf_number', 'tiller_number', 'plant_height', 'spad', 'days_after_sowing']);
  f.nutrients = db.num(await db.query('SELECT diag_date, n_pct, p_pct, k_pct, spad, status FROM nutrient_status WHERE field_id = ? ORDER BY diag_date DESC LIMIT 12', [f.id]),
    ['n_pct', 'p_pct', 'k_pct', 'spad']);
  f.weed_surveys = db.num(await db.query('SELECT survey_date, species, coverage_pct, density_m2, weed_stage FROM cps_weed_surveys WHERE field_id = ? ORDER BY survey_date DESC LIMIT 12', [f.id]),
    ['coverage_pct', 'density_m2']);
  f.pest_records = db.num(await db.query('SELECT occurred_on, pest_name, category, individuals, damaged_area_m2 FROM pests WHERE field_id = ? ORDER BY occurred_on DESC LIMIT 12', [f.id]),
    ['individuals', 'damaged_area_m2']);
  f.soil_series = db.num(await db.query("SELECT DATE(r.measured_at) AS d, r.metric, AVG(r.value) AS v FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id " +
    "WHERE s.field_id = ? AND s.kind = 'soil' AND r.quality = 'ok' AND r.measured_at > NOW() - INTERVAL 14 DAY GROUP BY d, r.metric ORDER BY d", [f.id]), ['v']);
  f.predictions = db.num(await db.query("SELECT made_at, kind, value, low, high, unit, target_date, actual_value, model FROM cps_predictions WHERE field_id = ? AND kind IN ('yield', 'growth') " +
    'ORDER BY made_at DESC LIMIT 60', [f.id]), ['value', 'low', 'high', 'actual_value']);
  res.json(f);
}));

router.get('/growth/pests', h.wrap(async function (req, res) {
  var ctx = await est.context();
  var states = est.fieldStates(ctx);
  var rows = [];
  states.forEach(function (f) {
    f.risks.forEach(function (x) {
      rows.push(Object.assign({ field_id: f.id, soil_no: f.soil_no, crop: f.crop, area_ha: f.area_ha }, x));
    });
  });
  rows.sort(function (a, b) { return Math.max(b.risk_now, b.risk_7d) - Math.max(a.risk_now, a.risk_7d); });
  res.json({ env: ctx.env, risks: rows, fields: states.map(function (f) {
    return { id: f.id, soil_no: f.soil_no, crop: f.crop, boundary: f.boundary, x: f.x, y: f.y, w: f.w, h: f.h, pest_risk: f.pest_risk, disease_indicators: f.disease_indicators };
  }) });
}));

module.exports = router;
