// The shared model store (model_params): trained model parameters, one row per training run; the latest row of a model
// (and cultivar) is the one in use. CPS (yield_ml), MES decision support (bpnn_yield) and the growth model (growth) all save
// through here, so the table has one writer.
var crypto = require('crypto');
var db = require('./db');
var state = require('../state');

var MODELS = ['growth', 'yield_ml', 'bpnn_yield'];

/** stores a training run: model name, cultivar (or null for all), parameters (JSON-serialisable), samples, RMSE */
async function save(model, cultivarId, params, samples, rmse) {
  if (MODELS.indexOf(model) < 0) throw new Error('model store: unknown model ' + model);
  var text = JSON.stringify(params);
  // checksum of the parameters as stored, and the version that trained them (model cards, migration 014)
  var sum = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
  var r = await db.query('INSERT INTO model_params (model, cultivar_id, params, samples, rmse, checksum, app_version, trained_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())',
    [model, cultivarId === undefined ? null : cultivarId, text, samples === undefined ? null : samples, rmse === undefined ? null : rmse, sum, state.version]);
  return r.insertId;
}

/** the run in use of a model: its latest row (id, model, cultivar_id, params, samples, rmse, checksum, app_version, trained_at), or null.
 *  The read interface of the store: other modules read model runs through here, not from the table. */
async function latest(model) {
  if (MODELS.indexOf(model) < 0) throw new Error('model store: unknown model ' + model);
  return db.one('SELECT * FROM model_params WHERE model = ? ORDER BY trained_at DESC, id DESC LIMIT 1', [model]);
}
/** true when the model was trained today (the daily self-learning snapshot is taken once a day) */
async function trainedToday(model) {
  var r = await db.one('SELECT MAX(trained_at) AS t FROM model_params WHERE model = ? AND DATE(trained_at) = CURDATE()', [model]);
  return !!(r && r.t);
}

module.exports = { save: save, latest: latest, trainedToday: trainedToday, MODELS: MODELS };
