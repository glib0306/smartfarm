// CPS API (cyber-physical system, SRS chapter 5): plan, growth, response-measure and pest simulations driven by the MES
// data in the shared smartfarm database, plus (phase 5) sensors, environmental monitoring, crop growth intelligence,
// predictions, scenarios, the digital twin and decision support (routes/*.js, lib/*.js). Mounted by the SmartFarm IIMS server at /api/cps (see server/app.js).
var router = require('express').Router();
var db = require('../core/db');
var h = require('../core/http');
var py = require('../core/python');
var gi = require('../core/growthInput');
var pestInput = require('../core/pestInput');
var est = require('./lib/estimate');

var prices = require('../core/prices');
var TYPE_LABEL = { annual: 'Annual', monthly: 'Monthly', fifteen: '15-day', five: '5-day' };

router.get('/fields', h.wrap(async function (req, res) {
  res.json(db.num(await db.query('SELECT f.*, c.name AS cultivar_name, c.color AS cultivar_color FROM fields f JOIN cultivars c ON c.id = f.cultivar_id ORDER BY f.id'),
    ['area_ha']));
}));

router.get('/cultivars', h.wrap(async function (req, res) { res.json(await db.query('SELECT * FROM cultivars ORDER BY crop DESC, id')); }));

// ------------------------------------------------------------------ production plan simulation
router.get('/plans', h.wrap(async function (req, res) {
  var rows = db.num(await db.query('SELECT p.id, p.plan_type, p.variant_name, p.status, p.period_start, p.period_end, p.mech_ratio, p.expected_cost, ' +
    'p.expected_revenue, p.efficiency, d.name AS department_name FROM production_plans p JOIN departments d ON d.id = p.department_id ' +
    "WHERE p.period_end >= CURDATE() - INTERVAL 45 DAY OR p.plan_type = 'annual' ORDER BY FIELD(p.plan_type, 'annual', 'monthly', 'fifteen', 'five'), " +
    'p.period_start DESC, p.department_id, p.variant_no LIMIT 300'), ['mech_ratio', 'expected_cost', 'expected_revenue', 'efficiency']);
  rows.forEach(function (r) {
    r.label = TYPE_LABEL[r.plan_type] + ' ' + r.period_start + ' .. ' + r.period_end + ' | ' + r.department_name + ' | ' + r.variant_name + ' [' + r.status + ']';
  });
  res.json(rows);
}));

async function teamsOf(deptId) {
  var d = await db.one('SELECT * FROM departments WHERE id = ?', [deptId]);
  if (d.level === 3) return [d.id];
  if (d.level === 2) return (await db.query('SELECT id FROM departments WHERE parent_id = ?', [d.id])).map(function (r) { return r.id; });
  return (await db.query('SELECT id FROM departments WHERE level = 3')).map(function (r) { return r.id; });
}

async function simulatePlan(plan) {
  var VALUE = await prices.seedValues(); // per tonne, by variety: as the ERP plan and the MES plans value it
  var teams = await teamsOf(plan.department_id);
  var fields = db.num(await db.query('SELECT f.id, f.crop, f.cultivar_id, f.area_ha, f.grade, c.potential_yield, c.max_tillers, ' +
    '(SELECT MAX(tiller_number) FROM growth_surveys g WHERE g.field_id = f.id) AS tmax FROM fields f JOIN cultivars c ON c.id = f.cultivar_id ' +
    'WHERE f.department_id IN (?)', [teams]), ['area_ha', 'potential_yield', 'max_tillers', 'tmax']);
  fields.forEach(function (f) { f.tiller_ratio = f.tmax ? f.tmax / f.max_tillers : 1; f.value_per_t = VALUE[f.cultivar_id]; });
  var fullRevenue = fields.reduce(function (a, f) { return a + f.area_ha * f.potential_yield * (1 - 0.06 * (f.grade - 1)) * f.value_per_t; }, 0);
  var share = fullRevenue > 0 ? Math.min(1, Number(plan.expected_revenue) / fullRevenue) : 1;
  var out = await py.run('scenario_yield', { plan: { mech_ratio: Number(plan.mech_ratio), cost: Number(plan.expected_cost), revenue_share: share },
    fields: fields, runs: 400, seed: plan.id });
  out.plan = { id: plan.id, variant_name: plan.variant_name, plan_type: plan.plan_type, status: plan.status, period_start: plan.period_start,
    period_end: plan.period_end, expected_cost: Number(plan.expected_cost), expected_revenue: Number(plan.expected_revenue),
    mech_ratio: Number(plan.mech_ratio), revenue_share: Math.round(share * 1000) / 1000 };
  return out;
}

router.get('/plan-sim/:id', h.wrap(async function (req, res) {
  var plan = await db.one('SELECT * FROM production_plans WHERE id = ?', [req.params.id]);
  if (!plan) throw h.fail(404, 'Plan not found');
  var main = await simulatePlan(plan);
  // compare all variants (production scenarios) of the same plan period and department
  var siblings = await db.query('SELECT * FROM production_plans WHERE plan_type = ? AND department_id = ? AND period_start = ? AND period_end = ? ORDER BY variant_no',
    [plan.plan_type, plan.department_id, plan.period_start, plan.period_end]);
  var compare = [];
  for (var i = 0; i < siblings.length; i++) {
    var s = siblings[i].id === plan.id ? main : await simulatePlan(siblings[i]);
    compare.push({ id: siblings[i].id, name: siblings[i].variant_name, profit_mean: s.profit.mean, profit_p10: s.profit.p10, profit_p90: s.profit.p90,
      yield_t: s.yields.reduce(function (a, y) { return a + y.mean; }, 0) });
  }
  main.compare = compare;
  res.json(main);
}));

// ------------------------------------------------------------------ growth simulation by growth stage (3D, weekly)
// a field's weekly growth from the MES growth model (growth_forecast): week 0 is the latest survey. The plant height is
// the surveyed height, grown in proportion to the leaf number (null without a surveyed height); stage and ripeness follow
// the days after sowing against the cultivar's maturity.
function weekly(src, series, weeks) {
  var last = src.surveys[src.surveys.length - 1] || null;
  var out = [];
  for (var w = 0; w <= weeks; w++) {
    var s = w === 0 ? null : series[w * 7 - 1];
    var leaf = s ? s.leaf : last ? last.leaf : series[0].leaf;
    var till = s ? s.tiller : last ? last.tiller : series[0].tiller;
    var das = src.das_today + w * 7;
    var progress = das / src.cultivar.maturity_days;
    out.push({ week: w, leaf: leaf, tiller: till, das: das, progress: progress, ripeness: Math.max(0, Math.min(1, (progress - 0.7) / 0.3)),
      height_cm: last && last.height ? last.height * Math.max(1, leaf / Math.max(0.5, last.leaf)) : null });
  }
  return out;
}
function rn(v, n) { return v === null || v === undefined ? null : Math.round(v * Math.pow(10, n)) / Math.pow(10, n); }
function avg(a) { return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length : null; }
function weekRow(crop, rows) {
  var hs = rows.filter(function (x) { return x.height_cm !== null; });
  var prog = avg(rows.map(function (x) { return x.progress; }));
  return { week: rows[0].week, leaf: rn(avg(rows.map(function (x) { return x.leaf; })), 2), tiller: rn(avg(rows.map(function (x) { return x.tiller; })), 2),
    das: Math.round(avg(rows.map(function (x) { return x.das; }))), height_cm: hs.length ? rn(avg(hs.map(function (x) { return x.height_cm; })), 1) : null,
    ripeness: rn(avg(rows.map(function (x) { return x.ripeness; })), 2), stage: est.stage(crop, prog, 1), fields: rows.length, height_fields: hs.length };
}

// ------------------------------------------------------------------ growth simulation by growth stage (3D): crop averages
router.get('/growth-sim', h.wrap(async function (req, res) {
  var weeks = Math.min(16, Math.max(2, parseInt(req.query.weeks || '8', 10)));
  var fields = await gi.build();
  var out = await py.run('growth_forecast', { fields: fields, future_temps: await gi.futureTemps(weeks * 7), horizon: weeks * 7 });
  var byCrop = {};
  out.fields.forEach(function (f, i) { (byCrop[fields[i].crop] = byCrop[fields[i].crop] || []).push(weekly(fields[i], f.series, weeks)); });
  var result = {};
  Object.keys(byCrop).forEach(function (k) {
    var list = byCrop[k];
    result[k] = list[0].map(function (x, w) { return weekRow(k, list.map(function (l) { return l[w]; })); });
  });
  res.json({ weeks: weeks, crops: result });
}));

// ------------------------------------------------------------------ growth simulation of one field (3D), with its measured conditions
// and, with ?measures=a,b, the same field with response measures (the response model) side by side
router.get('/growth-sim/field/:id', h.wrap(async function (req, res) {
  var weeks = Math.min(16, Math.max(2, parseInt(req.query.weeks || '8', 10)));
  var id = Number(req.params.id);
  var fields = await gi.build('f.id = ?', [id]);
  if (!fields.length) throw h.fail(404, 'Field not found');
  var src = fields[0];
  var fc = await py.run('growth_forecast', { fields: fields, future_temps: await gi.futureTemps(weeks * 7), horizon: weeks * 7 });
  var series = weekly(src, fc.fields[0].series, weeks).map(function (x) { return weekRow(src.crop, [x]); });
  var ctx = await est.context();
  var st = est.fieldStates(ctx).filter(function (x) { return x.id === id; })[0] || null;
  var pests = ctx.pests[id] || [];
  var dmg = pests.reduce(function (a, x) { return a + x.dmg; }, 0);
  var conditions = st ? {
    survey: st.survey, nutrition: st.nutrition, weeds: st.weeds, soil: st.soil, water_status: st.water_status,
    pests: { damaged_m2: rn(dmg, 1), damaged_pct: rn(100 * dmg / (st.area_ha * 10000), 2), records: pests.map(function (x) { return { name: x.pest_name, category: x.category, last: x.last, m2: rn(x.dmg, 1) }; }),
      risk: st.pest_risk },
    lodging_pct: st.mes_assessment ? st.mes_assessment.lodging_pct : null, assessed: !!st.mes_assessment, yield: st.yield
  } : null;
  var compare = null;
  if (req.query.measures !== undefined) {
    var measures = String(req.query.measures).split(',').filter(Boolean);
    var r = await responseRun(fields, measures, weeks * 7);
    var pick = function (key) {
      return series.map(function (x, w) {
        if (!w) return x;
        var d = r.out.series[w * 7 - 1];
        var leaf = d['leaf_' + key], till = d['tiller_' + key];
        var h0 = series[0].height_cm, l0 = series[0].leaf;
        return Object.assign({}, x, { leaf: leaf, tiller: till, height_cm: h0 === null ? null : rn(h0 * Math.max(1, leaf / Math.max(0.5, l0)), 1) });
      });
    };
    compare = { measures: measures, labels: r.out.measures, yield_base: r.out.yield_base, yield_measure: r.out.yield_measure, stress: r.stress, inputs: r.inputs,
      base: pick('base'), measure: pick('measure') };
  }
  res.json({ field: { id: src.field_id, soil_no: src.soil_no, crop: src.crop, cultivar_name: src.cultivar_name, area_ha: src.area_ha, das: src.das_today,
    maturity_days: src.cultivar.maturity_days }, weeks: weeks, series: series, conditions: conditions, compare: compare });
}));

// ------------------------------------------------------------------ response measures for the crop growth period
// the response model on a set of fields: water stress from the soil probes of the last two days, pest loss from the damage
// recorded in 30 days
// the measures analytics/models.py knows (MEASURES); each counts once
var RESPONSE_MEASURES = ['none', 'n_topdress', 'irrigation', 'pest_control', 'cold_protection'];
async function responseRun(fields, measures, horizon) {
  if (!Array.isArray(measures)) throw h.fail(400, 'Measures: a list of ' + RESPONSE_MEASURES.join(', '));
  var unknown = measures.filter(function (m) { return RESPONSE_MEASURES.indexOf(m) < 0; });
  if (unknown.length) throw h.fail(400, 'Unknown measure ' + unknown[0] + ' (known: ' + RESPONSE_MEASURES.join(', ') + ')');
  measures = measures.filter(function (m, i) { return measures.indexOf(m) === i; });
  horizon = Math.max(1, Math.min(112, parseInt(horizon, 10) || 45)); // at most 16 weeks ahead
  var crop = fields[0].crop;
  var ids = fields.map(function (f) { return f.field_id; });
  var soil = await db.one('SELECT AVG(r.moisture_pct) AS m, AVG(r.water_level_cm) AS wl FROM soil_readings r WHERE r.field_id IN (?) AND r.measured_at > NOW() - INTERVAL 2 DAY', [ids]);
  var pests = await db.one('SELECT COALESCE(SUM(damaged_area_m2), 0) AS dmg FROM pests WHERE field_id IN (?) AND occurred_on > CURDATE() - INTERVAL 30 DAY', [ids]);
  var area = fields.reduce(function (a, f) { return a + f.area_ha; }, 0);
  var frost = await db.one('SELECT MIN(t_min) AS tmin FROM weather_forecast WHERE forecast_date <= CURDATE() + INTERVAL 10 DAY');
  var water = crop === 'wheat' ? Math.max(0, (32 - Number(soil.m || 32)) / 100) : Math.max(0, (3 - Number(soil.wl || 3)) / 30);
  // nitrogen deficit from the latest SPAD of each field (survey, else nutrient diagnosis): 0 at SPAD 40 or more, 1 at 30 or
  // less; a diagnosis 'deficient' counts at least 0.5. A field without either reading adds no deficit (no evidence of one).
  var spads = await db.query('SELECT f.id, (SELECT g.spad FROM growth_surveys g WHERE g.field_id = f.id AND g.spad IS NOT NULL ORDER BY g.survey_date DESC, g.id DESC LIMIT 1) AS spad, ' +
    '(SELECT n.spad FROM nutrient_status n WHERE n.field_id = f.id ORDER BY n.id DESC LIMIT 1) AS n_spad, ' +
    '(SELECT n.status FROM nutrient_status n WHERE n.field_id = f.id ORDER BY n.id DESC LIMIT 1) AS n_status FROM fields f WHERE f.id IN (?)', [ids]);
  var deficit = spads.reduce(function (a, s) {
    var v = s.spad !== null ? Number(s.spad) : s.n_spad !== null ? Number(s.n_spad) : null;
    var d = v === null ? 0 : Math.max(0, Math.min(1, (40 - v) / 10));
    return a + (s.n_status === 'deficient' ? Math.max(0.5, d) : d);
  }, 0) / Math.max(1, spads.length);
  // cold risk from the lowest temperature forecast for 10 days: rice below 15 °C (cold-induced spikelet sterility), wheat
  // below -12 °C (winter kill), the same thresholds as the yield estimate; full risk 5 °C under the threshold
  var tmin = frost.tmin === null ? null : Number(frost.tmin);
  var cold = tmin === null ? 0 : Math.max(0, Math.min(1, ((crop === 'wheat' ? -12 : 15) - tmin) / 5));
  // rice spikelets are cold-sensitive from panicle initiation on (half the season, as in the yield estimate): only the
  // share of the fields at that stage is at risk
  if (crop !== 'wheat') {
    cold *= fields.filter(function (f) { return f.das_today >= 0.5 * f.cultivar.maturity_days; }).length / fields.length;
  }
  var stress = { water_stress: Math.round(water * 1000) / 1000, pest_loss: Math.min(0.3, Math.round(5000 * Number(pests.dmg) / (area * 10000)) / 1000), // damaged share x 5 (spread)
    n_deficit: Math.round(deficit * 1000) / 1000, cold_risk: Math.round(cold * 1000) / 1000 };
  var py_ = fields.reduce(function (a, f) { return a + f.potential_yield * (1 - 0.06 * (f.grade - 1)); }, 0) / fields.length;
  var out = await py.run('response', { fields: fields, future_temps: await gi.futureTemps(horizon), horizon: horizon,
    measures: measures, stress: stress, potential_yield: py_ });
  return { out: out, stress: stress,
    inputs: { soil_moisture: Number(soil.m), water_level_cm: Number(soil.wl), damaged_m2: Number(pests.dmg), min_forecast_temp: Number(frost.tmin), fields: fields.length } };
}

router.post('/response', h.wrap(async function (req, res) {
  var b = req.body || {};
  var where = 'f.crop = ?';
  var params = [b.crop || 'rice'];
  if (b.cultivar_id) { where += ' AND f.cultivar_id = ?'; params.push(b.cultivar_id); }
  var fields = await gi.build(where, params);
  if (!fields.length) throw h.fail(404, 'No fields for this selection');
  var r = await responseRun(fields, b.measures || [], b.horizon || 45);
  r.out.stress = r.stress;
  r.out.inputs = r.inputs;
  res.json(r.out);
}));

// ------------------------------------------------------------------ disease & pest infestation simulation
router.get('/pest-sim', h.wrap(async function (req, res) {
  var days = Math.min(60, Math.max(3, parseInt(req.query.days || '21', 10)));
  var out = await py.run('pest_spread', await pestInput.build(days, []));
  var fields = db.num(await db.query('SELECT id, soil_no, crop, x, y, w, h, boundary, area_ha FROM fields ORDER BY id'), ['area_ha']);
  fields.forEach(function (f) {
    f.expected = out.final.filter(function (x) { return x.field_id === f.id; });
    f.state = f.expected.some(function (x) { return x.category === 'disease'; }) ? 'disease' : (f.expected.length ? 'pest' : 'normal');
  });
  res.json({ days: days, daily: out.daily, fields: fields });
}));

// ------------------------------------------------------------------ phase 5: sensors, environment, growth, prediction, twin, decision support
router.use(require('./routes/sensors').router);
router.use(require('./routes/monitor'));
router.use(require('./routes/growth'));
router.use(require('./routes/predict'));
router.use(require('./routes/twin'));
router.use(require('./routes/admin'));
router.use(require('./routes/screens'));
router.use(require('./routes/models'));
router.use(require('./routes/engine')); // water balance, greenhouse climate, sensor health (engine reference formulas)

module.exports = router;
