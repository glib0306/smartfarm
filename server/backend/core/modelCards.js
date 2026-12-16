// Model cards (SAD 9.4, roadmap R6): for every model whose parameters are stored in model_params, what it is, which run is
// in use (run number, date, SmartFarm version, SHA-256 of the stored parameters), what data it learned from and over
// which ranges, how it was scored and on what, the licences involved, what it is for and what it must not be used for.
// Built from the stored runs and the records themselves; nothing here is typed in by hand except the descriptions.
var crypto = require('crypto');
var db = require('./db');

var FEATURES = [
  ['wheat', 'Crop (wheat vs rice)'], ['n_applied', 'Nitrogen applied (kg/ha)'], ['avg_temp', 'Season mean temperature (°C)'],
  ['rainfall', 'Season rainfall (mm)'], ['max_tillers', 'Maximum tillers'], ['spad', 'SPAD (leaf greenness)'], ['grade', 'Land grade'],
  ['potential_yield', 'Variety potential yield (t/ha)']
];
var LIBS = {
  numpy: { name: 'numpy', version: '1.21.6', licence: 'BSD-3-Clause' },
  torch: { name: 'PyTorch (CPU)', version: '1.13.1', licence: 'BSD-3-Clause' },
  python: { name: 'Python', version: '3.7.9', licence: 'PSF-2.0' }
};
var OWN = 'SmartFarm IIMS code; the parameters are learned from the farm\'s own records and belong to the farm';

var YIELD = {
  baseline: { name: 'Field history mean', family: 'statistical baseline', libs: ['python'],
    method: 'The field\'s mean yield in the training seasons (the crop mean for a field without one). The reference every other model must beat.' },
  ridge: { name: 'Ridge regression', family: 'linear model', libs: ['numpy'], onnx: true,
    method: 'Linear regression on the standardised inputs with an L2 penalty; the penalty is chosen by leave-one-season-out cross-validation inside the training seasons.' },
  mlp: { name: 'Neural network (ensemble of 3)', family: 'neural network', libs: ['torch', 'numpy'], onnx: true,
    method: 'Multilayer perceptron 8-16-8-1 with tanh, Adam, weight decay; the average of 3 networks trained with different seeds.' },
  forest: { name: 'Random forest', family: 'tree ensemble', libs: ['numpy'],
    method: 'Regression trees on bootstrap samples of the records, a third of the inputs tried at each split, predictions averaged (server/analytics/trees.py).' },
  boosting: { name: 'Gradient-boosted trees', family: 'tree ensemble', libs: ['numpy'],
    method: 'Shallow regression trees fitted in turn to the remaining error, each shrunk by the learning rate, on a random 80 % of the rows (server/analytics/trees.py).' }
};

function lib(keys) { return keys.map(function (k) { return LIBS[k]; }); }
function sha(text) { return crypto.createHash('sha256').update(text, 'utf8').digest('hex'); }
function run(row) {
  return { run_id: row.id, trained_at: row.trained_at, app_version: row.app_version || null, samples: row.samples,
    // the checksum of the parameters as stored; runs before migration 014 get it from the migration, else here
    checksum: row.checksum || sha(row.params), checksum_of: 'SHA-256 of the stored parameters (model_params.params, UTF-8)' };
}

// the records the yield models learn from: one row per field and season (also what the ONNX check runs on)
async function history() {
  return db.num(await db.query('SELECT y.field_id, y.year, y.crop, y.n_applied, y.avg_temp, y.rainfall, y.max_tillers, y.spad, f.grade, ' +
    'c.potential_yield, y.yield_t_ha FROM yield_history y JOIN fields f ON f.id = y.field_id JOIN cultivars c ON c.id = y.cultivar_id ' +
    'ORDER BY y.year, y.field_id, y.crop'), ['n_applied', 'avg_temp', 'rainfall', 'max_tillers', 'spad', 'potential_yield', 'yield_t_ha']);
}

// what a set of records covers, and a SHA-256 of their values: stored with a training run, so its card shows the data
// the run learned from (not today's records) and notices any change to them, an edited value as well as a new record
function describe(rows) {
  var cols = FEATURES.slice(1).map(function (f) { return f[0]; });
  var lines = rows.map(function (r) {
    return JSON.stringify([Number(r.field_id), Number(r.year), String(r.crop)].concat(cols.map(function (k) { return Number(r[k]); }), [Number(r.yield_t_ha)]));
  }).sort();
  function span(get) {
    var v = rows.map(get).filter(function (x) { return isFinite(x); });
    return v.length ? { min: Math.min.apply(null, v), max: Math.max.apply(null, v) } : { min: null, max: null };
  }
  var inputs = {};
  FEATURES.slice(1).forEach(function (f) { var s = span(function (r) { return Number(r[f[0]]); }); inputs[f[0]] = { label: f[1], min: s.min, max: s.max }; });
  var fields = {};
  rows.forEach(function (r) { fields[r.field_id] = 1; });
  var years = span(function (r) { return Number(r.year); });
  return { records: rows.length, seasons: [years.min, years.max], fields: Object.keys(fields).length,
    rice: rows.filter(function (r) { return r.crop === 'rice'; }).length, wheat: rows.filter(function (r) { return r.crop === 'wheat'; }).length,
    inputs: inputs, yield_t_ha: span(function (r) { return Number(r.yield_t_ha); }), sha256: sha(lines.join('\n')) };
}

async function yieldCards() {
  var row = await db.one("SELECT * FROM model_params WHERE model = 'yield_ml' ORDER BY trained_at DESC, id DESC LIMIT 1");
  if (!row) return [];
  var p = JSON.parse(row.params);
  var now = describe(await history());
  // runs trained before the training data was stored with them: today's records stand in, and the card says so
  var data = p.data || now;
  var stale = p.data ? (now.sha256 !== p.data.sha256 ? 'The records changed since this run (' + now.records + ' now, ' + p.data.records +
    ' then' + (now.records === p.data.records ? ', values edited' : '') + '): train again.' : null) :
    (now.records !== p.samples ? 'The records changed since this run (' + now.records + ' now, ' + p.samples + ' then): train again.' : null);
  var r = run(row);
  return Object.keys(YIELD).filter(function (k) { return p.validation[k]; }).map(function (k) {
    var d = YIELD[k];
    var v = p.validation[k];
    return {
      key: 'yield_ml.' + k, model: 'yield_ml', name: d.name, family: d.family, area: 'CPS model analysis',
      purpose: 'Predicts a field\'s yield (t/ha) for a season from the season\'s records, to compare model families on the farm\'s own history.',
      intended_use: 'Analysis and comparison (CPS > Model analysis). The live yield predictions of CPS come from the factor model, not from this model.',
      not_for: ['Fields of another farm, crops other than rice and wheat, or inputs outside the ranges it learned from (below)',
        'A season still in progress before its maximum tillers and SPAD are known',
        'Decisions on its own: the held-out error below is the uncertainty to expect'],
      version: 'yield_ml run ' + row.id + (p.best === k ? ' (best of this run)' : ''),
      run: r, method: d.method, settings: (p.settings && p.settings[k]) || null,
      inputs: FEATURES.map(function (f) { return { key: f[0], label: f[1] }; }), output: 'Yield (t/ha) of the field in that season',
      data: { source: 'yield_history: one record per field and season with its inputs and the harvested yield', records: p.samples,
        seasons: p.seasons, fields: data.fields, crops: { rice: data.rice, wheat: data.wheat }, ranges: data.inputs, yield_t_ha: data.yield_t_ha,
        ranges_from: p.data ? 'the records this run learned from' : "today's records (this run was trained before its data was stored with it)",
        records_sha256: p.data ? p.data.sha256 : null, current_records: now.records },
      evaluation: { method: 'leave-one-season-out: each season is predicted by the model trained on the other seasons' +
        (p.best === k ? ' (this model was chosen as the best on these same seasons, so its error is slightly optimistic)' : ''), held_out: true,
        rmse: v.rmse, mae: v.mae, mape: v.mape, r2: v.r2, bias: v.bias,
        by_crop: Object.keys(v.crops || {}).map(function (c) { return { crop: c, n: v.crops[c].n, rmse: v.crops[c].rmse, mape: v.crops[c].mape }; }) },
      licence: { model: OWN, libraries: lib(d.libs) },
      exports: ['JSON (the run\'s parameters)'].concat(d.onnx ? ['ONNX (GET /api/cps/models/ml/onnx?model=' + k + ')'] : []),
      stale: stale
    };
  });
}

async function otherCards() {
  var out = [];
  var b = await db.one("SELECT * FROM model_params WHERE model = 'bpnn_yield' ORDER BY trained_at DESC, id DESC LIMIT 1");
  if (b) {
    var bp = JSON.parse(b.params);
    out.push({
      key: 'bpnn_yield', model: 'bpnn_yield', name: 'Yield estimate for decision support (BP neural network)', family: 'neural network', area: 'MES decision support',
      purpose: 'Estimates each field\'s yield this season for MES decision support, with two input sets: after tillering and before it.',
      intended_use: 'MES > Decision support: yield estimate per field and the plan comparison.',
      not_for: ['Fields without a growth survey since sowing (they are listed as not predicted)', 'Other farms or crops'],
      version: 'bpnn_yield run ' + b.id, run: run(b),
      method: 'Back-propagation network (server/analytics/mathlib.py BPNet), one per input set, 150 epochs; kept until the input sets change or a retraining is asked for.',
      settings: { sets: bp.sets, epochs: 150 },
      inputs: Object.keys(bp.sets || {}).map(function (s) { return { key: s, label: 'set "' + s + '": ' + bp.sets[s].join(', ') }; }),
      output: 'Yield (t/ha) of the field this season',
      data: { source: 'yield_history (all recorded seasons)', records: b.samples },
      evaluation: { method: 'error on the training records (not held out): expect a larger error on a new season', held_out: false,
        rmse_by_set: bp.rmse || null, rmse: Number(b.rmse) },
      licence: { model: OWN, libraries: lib(['python']) }, exports: ['JSON (the run\'s parameters)'], stale: null
    });
  }
  var g = await db.query("SELECT m.*, c.name AS cultivar_name FROM model_params m LEFT JOIN cultivars c ON c.id = m.cultivar_id WHERE m.model = 'growth' AND m.id = " +
    "(SELECT m2.id FROM model_params m2 WHERE m2.model = 'growth' AND m2.cultivar_id <=> m.cultivar_id ORDER BY m2.trained_at DESC, m2.id DESC LIMIT 1) ORDER BY m.cultivar_id");
  g.forEach(function (row) {
    out.push({
      key: 'growth.' + (row.cultivar_id || 'all'), model: 'growth', name: 'Crop growth model' + (row.cultivar_name ? ' · ' + row.cultivar_name : ''), family: 'process model',
      area: 'MES growth forecast and CPS growth simulation',
      purpose: 'Leaf and tiller development of the variety over the season, from the temperature sum; re-calibrated from the growth surveys.',
      intended_use: 'Growth forecast (MES) and growth simulation (CPS) of fields of this variety.',
      not_for: ['Other varieties (each variety has its own calibration)'],
      version: 'growth run ' + row.id, run: run(row), method: 'Logistic leaf and tiller curves over the temperature sum; parameters fitted to the surveys (self-learning).',
      settings: JSON.parse(row.params), inputs: [{ key: 'temperature', label: 'Daily mean temperature' }, { key: 'surveys', label: 'Growth surveys (leaves, tillers)' }],
      output: 'Leaf number and tiller number by day', data: { source: 'growth_surveys of fields of this variety', records: row.samples },
      evaluation: { method: 'fit error on the surveys it was calibrated on (not held out)', held_out: false, rmse: Number(row.rmse) },
      licence: { model: OWN, libraries: lib(['python']) }, exports: ['JSON (the run\'s parameters)'], stale: null
    });
  });
  return out;
}

async function cards() {
  return (await yieldCards()).concat(await otherCards());
}

module.exports = { cards: cards, sha: sha, history: history, describe: describe };
