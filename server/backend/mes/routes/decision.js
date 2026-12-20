// Decision support: yield prediction (BP neural network), soil fertility & water holding capacity (PLS),
// resource redistribution (linear programming) and reporting optimised solutions to ERP.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var py = require('../../core/python');
var dates = require('../../core/dates');

router.use(auth.requireMenu('decision'));

// ------------------------------------------------------------------ yield prediction (BPNN, self-learning)
// The networks learn from the yield history, but they predict this season only from inputs that are really known for
// it: the land grade, the cultivar's potential yield and the growth surveys since sowing (latest SPAD; peak tillers once
// tillering is over, read from the CPS growth stage). Nitrogen applied and the season's mean temperature and rainfall are
// in the history but not known for the current season (no nitrogen applications are recorded per field; the history
// holds whole-season weather, known only at harvest), so they are not used and not guessed. A field still in tillering is predicted by a second network
// trained without tillers; a field without a survey since sowing gets no prediction.
var BPNN_SETS = {
  tillers: ['grade', 'potential_yield', 'max_tillers', 'spad'],
  early: ['grade', 'potential_yield', 'spad']
};
var BPNN_SET_LABELS = { tillers: 'grade, cultivar potential, peak tillers, latest SPAD', early: 'grade, cultivar potential, latest SPAD (tillering not over)' };
var BPNN_LEFT_OUT = [
  { input: 'n_applied', reason: 'Nitrogen applied per field is not recorded for the current season.' },
  { input: 'avg_temp', reason: 'The history holds the mean temperature of the whole season; for the current season it is known only at harvest.' },
  { input: 'rainfall', reason: 'The history holds the rainfall of the whole season; for the current season it is known only at harvest.' }
];
var estimate = require('../../cps/lib/estimate');
var et0Lib = require('../../cps/lib/et0');

router.get('/yield', h.wrap(async function (req, res) {
  var hist = db.num(await db.query('SELECT y.n_applied, y.avg_temp, y.rainfall, y.max_tillers, y.spad, f.grade, c.potential_yield, y.yield_t_ha ' +
    'FROM yield_history y JOIN fields f ON f.id = y.field_id JOIN cultivars c ON c.id = y.cultivar_id'),
  ['n_applied', 'avg_temp', 'rainfall', 'max_tillers', 'spad', 'potential_yield', 'yield_t_ha']);
  var rows = await db.query('SELECT f.id AS field_id, f.soil_no, f.crop, f.area_ha, f.grade, c.potential_yield, c.maturity_days, ' +
    'DATEDIFF(CURDATE(), f.sowing_date) AS das, ' +
    '(SELECT MAX(g.tiller_number) FROM growth_surveys g WHERE g.field_id = f.id AND g.survey_date >= f.sowing_date) AS max_tillers, ' +
    '(SELECT g.spad FROM growth_surveys g WHERE g.field_id = f.id AND g.survey_date >= f.sowing_date AND g.spad IS NOT NULL ORDER BY g.survey_date DESC LIMIT 1) AS spad ' +
    'FROM fields f JOIN cultivars c ON c.id = f.cultivar_id ORDER BY f.id');
  var cur = [];
  var unpredicted = [];
  rows.forEach(function (c) {
    if (c.spad === null || c.das === null) { unpredicted.push({ field_id: c.field_id, soil_no: c.soil_no, reason: c.das === null ? 'no sowing date' : 'no growth survey since sowing' }); return; }
    var st = estimate.stage(c.crop, Number(c.das), Number(c.maturity_days));
    var names = (estimate.STAGES[c.crop] || estimate.STAGES.rice).map(function (x) { return x[1]; });
    var pastTillering = names.indexOf(st) > names.indexOf('Tillering');
    cur.push({ field_id: c.field_id, soil_no: c.soil_no, crop: c.crop, area_ha: Number(c.area_ha), grade: Number(c.grade),
      potential_yield: Number(c.potential_yield), spad: Number(c.spad), max_tillers: pastTillering ? Number(c.max_tillers) : null,
      stage: st, set: pastTillering && c.max_tillers !== null ? 'tillers' : 'early' });
  });
  var saved = await require('../../core/models').latest('bpnn_yield');
  var sp = null;
  try { sp = saved ? JSON.parse(saved.params) : null; } catch (e) { sp = null; }
  // a model stored before the input sets (or with other sets) is trained again
  var usable = sp && sp.nets && sp.sets && JSON.stringify(sp.sets) === JSON.stringify(BPNN_SETS);
  var retrain = req.query.retrain === '1' || !usable;
  var out = await py.run('yield_bpnn', { history: hist, current: cur, sets: BPNN_SETS, retrain: retrain, saved: usable ? sp.nets : null,
    saved_rmse: usable ? sp.rmse : null, epochs: 150 }, 300000);
  if (retrain) {
    await require('../../core/models').save('bpnn_yield', null, { sets: BPNN_SETS, nets: out.models, rmse: out.rmse_by_set }, out.samples, out.rmse_by_set.tillers);
  }
  var byField = {};
  cur.forEach(function (c) { byField[c.field_id] = c; });
  var totals = {};
  out.predictions.forEach(function (p) {
    var c = byField[p.field_id];
    p.stage = c.stage; p.spad = c.spad; p.max_tillers = c.max_tillers;
    totals[p.crop] = (totals[p.crop] || 0) + p.yield_t_ha * p.area_ha;
  });
  var models = Object.keys(BPNN_SETS).map(function (k) {
    return { key: k, label: BPNN_SET_LABELS[k], features: BPNN_SETS[k], rmse: out.rmse_by_set[k],
      fields: out.predictions.filter(function (p) { return p.inputs === k; }).length, loss: (out.loss_by_set || {})[k] || [] };
  });
  res.json({ predictions: out.predictions, rmse: out.rmse_by_set.tillers, samples: out.samples, loss: out.loss_by_set.tillers || [], retrained: retrain,
    trained_at: retrain ? new Date().toISOString() : saved.trained_at, models: models, left_out: BPNN_LEFT_OUT, unpredicted: unpredicted,
    totals: Object.keys(totals).map(function (k) { return { crop: k, tonnes: Math.round(totals[k] * 10) / 10 }; }) });
}));

// ------------------------------------------------------------------ soil fertility by land grade & water holding capacity
router.get('/fertility', h.wrap(async function (req, res) {
  var fields = db.num(await db.query('SELECT f.id AS field_id, f.soil_no, f.crop, f.grade, f.water_holding_capacity, f.organic_matter, f.ph, ' +
    '(SELECT AVG(y.yield_t_ha / c.potential_yield) FROM yield_history y JOIN cultivars c ON c.id = y.cultivar_id WHERE y.field_id = f.id) AS mean_yield_index ' +
    'FROM fields f ORDER BY f.id'), ['water_holding_capacity', 'organic_matter', 'ph', 'mean_yield_index']);
  // reference evapotranspiration: mean of the last 14 days by FAO-56 Penman-Monteith (engine reference F01) from the weather
  // station and the daily record; days without wind or radiation readings are estimated and counted in et0_status
  var et0Days = await et0Lib.weatherDays(dates.ymd(dates.addDays(new Date(), -14)), await et0Lib.site());
  var et0 = et0Days.length ? et0Days.reduce(function (a, d) { return a + d.et0; }, 0) / et0Days.length : 2;
  var out = await py.run('fertility', { fields: fields, et0_mm_day: et0, root_depth_m: 0.4 });
  var byGrade = {};
  fields.forEach(function (f) {
    var g = byGrade[f.grade] = byGrade[f.grade] || { grade: f.grade, n: 0, whc: 0, om: 0, yi: 0 };
    g.n += 1; g.whc += f.water_holding_capacity; g.om += f.organic_matter; g.yi += f.mean_yield_index;
  });
  out.grades = Object.keys(byGrade).sort().map(function (k) {
    var g = byGrade[k];
    return { grade: g.grade, fields: g.n, whc: Math.round(g.whc / g.n), organic_matter: Math.round(100 * g.om / g.n) / 100, yield_index: Math.round(100 * g.yi / g.n) / 100 };
  });
  out.et0 = Math.round(et0 * 100) / 100;
  out.et0_method = 'FAO-56 Penman-Monteith, mean of ' + et0Days.length + ' days';
  out.et0_estimated_days = et0Days.filter(function (d) { return d.status !== 'OK'; }).length;
  res.json(out);
}));

// ------------------------------------------------------------------ resource redistribution (manpower, equipment, water)
router.get('/allocation', h.wrap(async function (req, res) {
  var resource = req.query.resource || 'labor';
  var day = dates.today();
  var teams = await db.query('SELECT d.id, d.name, d.parent_id FROM departments d WHERE d.level = 3 AND d.crop IS NOT NULL ORDER BY d.id');
  var units = [];
  var eqHours = await db.one("SELECT COUNT(*) AS n FROM equipment WHERE status <> 'repair'");
  for (var i = 0; i < teams.length; i++) {
    var t = teams[i];
    var plan = await db.one("SELECT * FROM production_plans WHERE plan_type = 'five' AND status = 'approved' AND department_id = ? AND period_start <= ? AND period_end >= ?",
      [t.id, day, day]);
    var days = plan ? dates.daysBetween(plan.period_start, plan.period_end) : 5;
    var required = 0;
    var available = 0;
    if (resource === 'labor') {
      var w = await db.one("SELECT COUNT(*) AS n FROM users WHERE department_id = ? AND role IN ('farmer', 'operator') AND approved = 1", [t.id]);
      available = w.n * days;
      if (plan) required = Number((await db.one("SELECT COALESCE(SUM(quantity), 0) AS q FROM plan_resources WHERE plan_id = ? AND resource_type = 'labor'", [plan.id])).q);
    } else if (resource === 'equipment') {
      available = eqHours.n * 10 * days / teams.length;
      if (plan) required = Number((await db.one("SELECT COALESCE(SUM(quantity), 0) AS q FROM plan_resources WHERE plan_id = ? AND resource_type = 'equipment'", [plan.id])).q);
    } else {
      var fl = await db.query('SELECT crop, SUM(area_ha) AS a FROM fields WHERE department_id = ? GROUP BY crop', [t.id]);
      fl.forEach(function (f) { required += Number(f.a) * (f.crop === 'rice' ? 110 : 35); }); // m3/day: ET + percolation
      var pump = await db.one("SELECT COALESCE(SUM(flow_m3h), 0) AS q FROM irrigation_pumps WHERE status = 'running' AND id = ?", [t.id % 2 === 1 ? 1 : 2]);
      available = Number(pump.q) * 20 / 2; // 20 h operation shared by two teams per intake
    }
    units.push({ id: t.id, name: t.name, parent_id: t.parent_id, available: Math.round(available * 10) / 10, required: Math.round(required * 10) / 10 });
  }
  var distance = {};
  units.forEach(function (a) { units.forEach(function (b) { distance[a.id + '-' + b.id] = a.parent_id === b.parent_id ? 1 : 3; }); });
  var out = await py.run('allocate', { units: units, distance: distance, benefit: 100 });
  out.resource = resource;
  out.unit = resource === 'labor' ? 'man-day' : (resource === 'equipment' ? 'machine-h' : 'm3/day');
  res.json(out);
}));

// ------------------------------------------------------------------ provide optimised solutions to ERP
router.post('/submit', h.wrap(async function (req, res) {
  var b = req.body || {};
  if (!b.kind || !b.data) throw h.fail(400, 'kind and data are required');
  var r = await db.query("INSERT INTO erp_submissions (ref_type, ref_id, payload, status, submitted_by, submitted_at) VALUES ('optimization', 0, ?, 'submitted', ?, NOW())",
    [JSON.stringify({ kind: b.kind, data: b.data }), req.user.id]);
  res.json({ ok: true, id: r.insertId, message: 'Optimised solution (' + b.kind + ') was provided to ERP.' });
}));

module.exports = router;
