// model_params: the training runs SmartFarm made itself on this demonstration data (model_params.json, exported from the
// database after the application trained them), stored as they were trained, the parameters byte for byte. Nothing is
// invented here: a model is only what training produced. Migration 014 adds each run's checksum (SHA-256 of params) on import.
'use strict';
var data = require('./model_params.json');

module.exports = async function (ctx) {
  await ctx.add('model_params', data.runs.map(function (r, i) {
    return { model: r.model, cultivar_id: r.cultivar_id, params: r.params, samples: r.samples, rmse: r.rmse, trained_at: ctx.addMinutes(ctx.TODAY + ' 06:00:00', i * 5) };
  }));
};
