// CPS model analysis with trained models and the local AI.
//  * Trained yield models (analytics/ml.py): baseline, ridge regression, a PyTorch neural network, a random forest and
//    gradient-boosted trees (analytics/trees.py) learned from the
//    recorded seasons (yield_history), validated leave-one-season-out. A run takes about a minute; it is stored in
//    model_params ('yield_ml') and the screen reads the latest run. Without a run one is started automatically.
//  * Model cards (core/modelCards.js) of every stored model, and the ONNX export of the neural network and the ridge
//    regression (analytics/onnx_export.py), checked against the stored model before it is handed out.
//  * Analysis notes by the local AI (core/llm.js): the screen's figures go to the local language model, which writes
//    short notes; every number in a note is checked against the figures, and the notes are kept in ai_notes.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var py = require('../../core/python');
var llm = require('../../core/llm');
var screens = require('./screens');

var training = null; // the running training, if any
var MODEL_NAMES = { baseline: 'field history mean', ridge: 'ridge regression', mlp: 'neural network', forest: 'random forest', boosting: 'gradient-boosted trees' };
var lastError = null;

var history = require('../../core/modelCards').history;
var modelStore = require('../../core/models');

function train() {
  if (training) return training;
  lastError = null;
  training = (async function () {
    var rows = await history();
    var out = await py.run('yield_ml', { history: rows }, 900000);
    if (out.error) throw new Error(out.error);
    out.data = require('../../core/modelCards').describe(rows); // what this run learned from, for its model card
    await require('../../core/models').save('yield_ml', null, out, out.samples, out.validation[out.best].rmse);
  })().catch(function (e) { lastError = e.message; }).then(function () { training = null; });
  return training;
}

async function latestRun() {
  var row = await modelStore.latest('yield_ml');
  if (!row) return null;
  var p = JSON.parse(row.params);
  delete p.models; // the weights stay in the database
  p.id = row.id;
  p.trained_at = row.trained_at;
  return p;
}

router.get('/models/ml', h.wrap(async function (req, res) {
  var run = await latestRun();
  // the first view starts a training run only for someone who may train (cps_advice), as POST /models/ml/train
  if (!run && !training && !lastError && auth.can(req.user, 'cps_advice')) train();
  res.json({ run: run, training: !!training, error: lastError, can_train: auth.can(req.user, 'cps_advice') });
}));

router.post('/models/ml/train', auth.requireMenu('cps_advice'), h.wrap(async function (req, res) {
  var already = !!training;
  train();
  res.json({ ok: true, training: true, message: already ? 'Training is already running.' : 'Training started: about a minute.' });
}));

// ------------------------------------------------------------------ model cards and ONNX export (R6)
router.get('/models/cards', h.wrap(async function (req, res) {
  res.json({ cards: await require('../../core/modelCards').cards(), can_export: auth.can(req.user, 'cps_advice') });
}));

var onnxCache = {}; // run id + model -> promise of the checked file; both models of the latest run are kept, and requests
                    // that come together share one export
router.get('/models/ml/onnx', auth.requireMenu('cps_advice'), h.wrap(async function (req, res) {
  var which = String(req.query.model || 'mlp');
  if (['mlp', 'ridge'].indexOf(which) < 0) throw h.fail(400, 'ONNX export: model mlp or ridge (the tree models are kept as JSON)');
  var row = await modelStore.latest('yield_ml');
  if (!row) throw h.fail(404, 'No trained run yet');
  var key = row.id + ':' + which;
  if (!onnxCache[key]) {
    Object.keys(onnxCache).forEach(function (k) { if (k.split(':')[0] !== String(row.id)) delete onnxCache[k]; });
    var made = onnxCache[key] = (async function () {
    var rows = (await history()).map(function (r) {
      return [r.crop === 'wheat' ? 1 : 0, r.n_applied, r.avg_temp, r.rainfall, r.max_tillers, r.spad, Number(r.grade), r.potential_yield];
    });
    var out = await py.run('yield_onnx', { params: JSON.parse(row.params), which: which, check_rows: rows }, 300000);
    if (out.error) throw h.fail(500, out.error);
    // the file must give the stored model's predictions on the recorded seasons before anyone gets it
    if (!out.check || !(out.check.max_abs_diff < 0.001)) throw h.fail(500, 'The ONNX file does not reproduce the model (difference ' + (out.check && out.check.max_abs_diff) + ')');
    return { buf: Buffer.from(out.onnx_base64, 'base64'), sha256: out.sha256, check: out.check, features: out.features, opset: out.opset };
    })();
    made.catch(function () { if (onnxCache[key] === made) delete onnxCache[key]; }); // a failed export is tried again next time
  }
  var f = await onnxCache[key];
  var info = { run_id: row.id, model: which, params_checksum: row.checksum, onnx_sha256: f.sha256, bytes: f.buf.length, opset: f.opset,
    input: { name: 'features', shape: ['n', f.features.length], order: f.features, note: 'wheat = 1 for wheat, 0 for rice' },
    output: { name: 'yield_t_ha', shape: ['n', 1] }, check: f.check };
  if (req.query.info === '1') return res.json(info);
  res.set('Content-Type', 'application/octet-stream');
  res.set('Content-Disposition', 'attachment; filename="smartfarm-yield-' + which + '-run' + row.id + '.onnx"');
  res.set('X-Onnx-Sha256', f.sha256);
  res.send(f.buf);
}));

// ------------------------------------------------------------------ local AI notes

// the figures the notes are written from (only what the screen shows)
async function facts(req) {
  var m = await screens.AREAS.models(req);
  var run = await latestRun();
  var f = {
    live_factor_model: {
      description: 'CPS factor model v1 makes the live yield predictions: cultivar potential times limiting factors',
      scored_on: 'harvests of the current season with a recorded yield',
      all_crops: m.overall ? { harvests: m.overall.n, mape_pct: m.overall.mape, rmse_t_ha: m.overall.rmse, r2: m.overall.r2, bias_t_ha: m.overall.bias, in_range_pct: m.overall.coverage } : null,
      by_crop: m.crops.map(function (c) { return { crop: c.crop, harvests: c.n, mape_pct: c.mape, rmse_t_ha: c.rmse }; }),
      limiting_factors_now: m.factors.map(function (x) { return { factor: x.label, mean: x.mean, lowest: x.min }; })
    }
  };
  if (run) {
    var v = run.validation;
    f.trained_models = {
      description: 'learned from recorded seasons, tested on whole seasons they were not trained on (leave-one-season-out)',
      comparison_with_live_model: 'not comparable: the trained models are scored on past seasons, the live factor model on this season, so neither can be called better',
      seasons: run.seasons, records: run.samples, best_model: run.best,
      models: ['baseline', 'ridge', 'mlp', 'forest', 'boosting'].filter(function (k) { return v[k]; }).map(function (k) {
        return { model: MODEL_NAMES[k], key: k,
          mape_pct: v[k].mape, rmse_t_ha: v[k].rmse, r2: v[k].r2, rice_mape_pct: v[k].crops.rice ? v[k].crops.rice.mape : null,
          wheat_mape_pct: v[k].crops.wheat ? v[k].crops.wheat.mape : null };
      }),
      input_importance: run.importance.map(function (x) { return { input: x.label, rmse_increase_t_ha: x.rmse_increase }; })
    };
  }
  return f;
}

// the facts as short plain statements, ranked: a small language model follows these more reliably than nested JSON
function statements(f) {
  var L = [];
  var lf = f.live_factor_model;
  L.push('LIVE FACTOR MODEL (makes the live yield predictions; scored on this season\'s harvests):');
  if (lf.all_crops) L.push('- all crops: ' + lf.all_crops.harvests + ' harvests, MAPE ' + lf.all_crops.mape_pct + ' %, RMSE ' + lf.all_crops.rmse_t_ha + ' t/ha, R2 ' + lf.all_crops.r2 +
    ', bias ' + lf.all_crops.bias_t_ha + ' t/ha, ' + lf.all_crops.in_range_pct + ' % of harvests inside the predicted range');
  lf.by_crop.forEach(function (c) { L.push('- ' + c.crop + ': MAPE ' + c.mape_pct + ' %, RMSE ' + c.rmse_t_ha + ' t/ha'); });
  var lim = lf.limiting_factors_now.slice().sort(function (x, y) { return x.mean - y.mean; })[0];
  if (lim) L.push('- strongest limit on yield now: ' + lim.factor + ' (mean factor ' + lim.mean + ', lowest ' + lim.lowest + ')');
  var t = f.trained_models;
  if (t) {
    L.push('TRAINED MODELS (learned from ' + t.records + ' recorded seasons ' + t.seasons[0] + '-' + t.seasons[t.seasons.length - 1] +
      ', each scored on whole seasons it was not trained on). They are NOT comparable with the live factor model.');
    t.models.slice().sort(function (x, y) { return x.rmse_t_ha - y.rmse_t_ha; }).forEach(function (m, i) {
      L.push('- rank ' + (i + 1) + (m.key === t.best_model ? ' (best)' : '') + ': ' + m.model + ': RMSE ' + m.rmse_t_ha + ' t/ha, MAPE ' + m.mape_pct + ' %, R2 ' + m.r2 +
        ', rice MAPE ' + m.rice_mape_pct + ' %, wheat MAPE ' + m.wheat_mape_pct + ' %');
    });
    var big = t.input_importance.filter(function (x) { return x.rmse_increase_t_ha >= 0.05; });
    var none = t.input_importance.filter(function (x) { return x.rmse_increase_t_ha < 0.05; });
    L.push('- inputs that matter, most first (held-out error rise when shuffled): ' + big.map(function (x) { return x.input + ' +' + x.rmse_increase_t_ha + ' t/ha'; }).join('; '));
    if (none.length) L.push('- inputs that add little or nothing: ' + none.map(function (x) { return x.input; }).join('; '));
  }
  return L.join('\n');
}

// a note that names one model must quote that model's own figures; a trained model called best must be the best one
var NAMES = [['factor', /factor model/i], ['baseline', /baseline|history mean|field history/i], ['ridge', /ridge/i], ['mlp', /neural|mlp/i],
  ['forest', /random forest|\bforest\b/i], ['boosting', /boost/i]];
function issuesOf(text, f) {
  var named = NAMES.filter(function (n) { return n[1].test(text); }).map(function (n) { return n[0]; });
  var out = [];
  var t = f.trained_models;
  if (named.length !== 1) return out;
  var k = named[0];
  var own = k === 'factor' ? f.live_factor_model : t ? t.models.filter(function (m) { return m.key === k; })[0] : null;
  if (own) {
    var wrong = llm.checkNumbers(text, { own: own, seasons: t ? t.seasons : [], records: t ? t.records : null, importance: t ? t.input_importance : [] });
    if (wrong.length) out.push('not this model\'s figures: ' + wrong.join(', '));
  }
  if (t && k !== 'factor' && /\bbest\b|outperform|most accurate/i.test(text) && k !== t.best_model) out.push('the best model is ' + t.best_model);
  return out;
}

var SYSTEM = 'You are an agronomy data analyst for a seed farm. Write only from the facts you are given. ' +
  'Never invent a number: every number you write must appear in the facts, next to the same model. Write 5 to 7 notes, one short sentence each, ' +
  'each on its own line starting with "- ". Plain English, no headings, no markdown other than the dashes. ' +
  'The live factor model and the trained models are scored on different harvests: never say one is more or less accurate than the other.';

router.get('/models/ai', h.wrap(async function (req, res) {
  var st = await llm.status();
  var last = await db.one("SELECT n.id, n.model, n.notes, n.ms, n.created_at, u.full_name AS created_by_name FROM ai_notes n " +
    "LEFT JOIN users u ON u.id = n.created_by WHERE n.page = 'cps.models' ORDER BY n.created_at DESC, n.id DESC LIMIT 1");
  res.json({ status: st, can_write: auth.can(req.user, 'cps_advice'),
    latest: last ? { id: last.id, model: last.model, ms: last.ms, created_at: last.created_at, created_by: last.created_by_name, notes: JSON.parse(last.notes) } : null });
}));

router.post('/models/ai', auth.requireMenu('cps_advice'), h.wrap(async function (req, res) {
  var st = await llm.status();
  if (!st.installed) throw h.fail(409, st.message || 'The local AI is not available', { warning: true });
  var f = await facts(req);
  var out = await llm.generate(SYSTEM, 'Facts:\n' + statements(f) + '\n\nWrite the notes about the yield models: how accurate the live factor ' +
    'model is, how the trained models compare with each other on held-out seasons, which inputs matter most, and what the farm should watch.');
  var notes = out.text.split(/\r?\n/).map(function (l) { return l.replace(/^\s*[-*•\d.)]+\s*/, '').trim(); }).filter(Boolean)
    .map(function (t) { return { text: t, unverified: llm.checkNumbers(t, f), issues: issuesOf(t, f) }; });
  if (!notes.length) throw h.fail(502, 'The local AI returned no notes');
  var ins = await db.query("INSERT INTO ai_notes (page, model, facts, notes, ms, created_by, created_at) VALUES ('cps.models', ?, ?, ?, ?, ?, NOW())",
    [out.model, JSON.stringify(f), JSON.stringify(notes), out.ms, req.user.id]);
  res.json({ id: ins.insertId, model: out.model, ms: out.ms, notes: notes });
}));

module.exports = router;
