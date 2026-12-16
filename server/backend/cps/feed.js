// What CPS gives ERP and MES (SRS 12.4): crop growth analysis, environmental analysis, pest and disease risk, yield
// predictions, production simulation results and decision-support recommendations. Any logged-in user may read it
// (it is shown on the integrated dashboard); the detail stays behind the CPS permissions. Mounted at /api/cps-feed.
var router = require('express').Router();
var db = require('../core/db');
var h = require('../core/http');
var est = require('./lib/estimate');

function r(v) { return v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10; }

router.get('/', h.wrap(async function (req, res) {
  var ctx = await est.context();
  var states = est.fieldStates(ctx);
  var crops = {};
  states.forEach(function (f) {
    var c = crops[f.crop] = crops[f.crop] || { crop: f.crop, fields: 0, area_ha: 0, predicted_t: 0, low_t: 0, high_t: 0, planned_t: 0, perf: [], stages: {}, behind: 0 };
    c.fields++; c.area_ha += f.area_ha; c.predicted_t += f.yield.production_t; c.low_t += f.yield.low * f.area_ha; c.high_t += f.yield.high * f.area_ha;
    if (f.plan) c.planned_t += f.plan.target_yield_t_ha * f.area_ha;
    if (f.performance !== null) c.perf.push(f.performance);
    if (f.stage_status === 'behind') c.behind++;
    var st = f.survey ? f.survey.stage : f.stage_expected;
    c.stages[st] = (c.stages[st] || 0) + 1;
  });
  var risk = [];
  states.forEach(function (f) {
    if (f.pest_risk && f.pest_risk.level !== 'low') risk.push({ field_id: f.id, soil_no: f.soil_no, crop: f.crop, pest: f.pest_risk.pest, level: f.pest_risk.level, score: f.pest_risk.score });
  });
  risk.sort(function (a, b) { return b.score - a.score; });
  var sims = await db.query('SELECT id, sim_no, kind, title, created_at FROM cps_simulations ORDER BY created_at DESC, id DESC LIMIT 5');
  var recs = await db.query("SELECT r.id, r.rec_no, r.category, r.priority, r.title, r.action, r.basis, r.status, f.soil_no FROM cps_recommendations r LEFT JOIN fields f ON f.id = r.field_id " +
    "WHERE r.status IN ('open', 'accepted') ORDER BY FIELD(r.status, 'accepted', 'open'), FIELD(r.priority, 'high', 'medium', 'low'), r.created_at DESC LIMIT 10");
  var alarms = await db.one("SELECT COUNT(*) AS n, SUM(severity <> 'warning') AS serious FROM cps_alarms WHERE status = 'open'");
  res.json({
    basis: { growth: 'measured (surveys) + analysis', yield: 'predicted (CPS factor model)', environment: 'measured (sensors) + forecast', pest_risk: 'predicted (pest risk model)' },
    growth: Object.keys(crops).sort().map(function (k) {
      var c = crops[k];
      return { crop: c.crop, fields: c.fields, area_ha: r(c.area_ha), stages: c.stages, behind: c.behind,
        performance: c.perf.length ? r(c.perf.reduce(function (a, b) { return a + b; }, 0) / c.perf.length) : null };
    }),
    yield: Object.keys(crops).sort().map(function (k) {
      var c = crops[k];
      return { crop: c.crop, predicted_t: r(c.predicted_t), low_t: r(c.low_t), high_t: r(c.high_t), planned_t: c.planned_t ? r(c.planned_t) : null,
        vs_plan_pct: c.planned_t ? r((c.predicted_t / c.planned_t - 1) * 100) : null };
    }),
    environment: Object.assign({ open_alarms: Number(alarms.n || 0), serious_alarms: Number(alarms.serious || 0) }, ctx.env.measured,
      { forecast_t_min: ctx.env.forecast.t_min, forecast_rain_days: ctx.env.forecast.rain_days }),
    pest_risk: risk.slice(0, 8), simulations: sims, recommendations: recs
  });
}));

module.exports = router;
