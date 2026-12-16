// CPS predictions (SRS 5.5, CPS-027, CPS-028, CPS-034): a prediction run stores, for every active field, the predicted
// yield, the leaf number in 14 days, the 7-day pest / disease risk and the harvest date. Runs are never overwritten
// (history); when the outcome is measured (harvest weighed, survey done, pest recorded) reconcile() writes it next to
// the prediction so that the accuracy of each model can be followed.
var db = require('../../core/db');
var dates = require('../../core/dates');
var bus = require('../../core/events');
var est = require('./estimate');

function pad(n) { return (n < 10 ? '0' : '') + n; }
function r(v, n) { var f = Math.pow(10, n === undefined ? 2 : n); return Math.round(v * f) / f; }

async function run(userId) {
  var ctx = await est.context();
  var states = est.fieldStates(ctx);
  var now = new Date();
  var runNo = 'PR-' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
  var today = dates.today();
  var in7 = dates.ymd(dates.addDays(new Date(), 7));
  var in14 = dates.ymd(dates.addDays(new Date(), 14));
  var avgT = ctx.env.forecast.t_avg !== null ? ctx.env.forecast.t_avg : ctx.env.measured.t_avg_72h || 15;
  var rows = [];
  states.forEach(function (f) {
    var base = [runNo, null, f.id, f.crop, dates.ymd(now) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds())];
    rows.push(base.concat(['yield', f.harvest_date, 'CPS factor model v1', f.yield.value, f.yield.low, f.yield.high, 't/ha',
      JSON.stringify({ factors: f.yield.factors, performance: f.performance, stage: f.survey ? f.survey.stage : f.stage_expected, production_t: f.yield.production_t })]));
    if (f.survey) {
      var cv = ctx.fields.filter(function (x) { return x.id === f.id; })[0];
      var leaf = Math.min(cv.max_leaves, f.survey.leaf + 14 * Math.max(0, avgT - cv.base_temp) / cv.phyllochron);
      rows.push(base.concat(['growth', in14, 'thermal time (phyllochron)', r(leaf), r(leaf - 0.6), r(Math.min(cv.max_leaves, leaf + 0.6)), 'leaves',
        JSON.stringify({ from_leaf: f.survey.leaf, survey_date: f.survey.date, forecast_t: avgT })]));
    }
    if (f.risks && f.risks.length) {
      var top = f.risks[0];
      rows.push(base.concat(['pest_risk', in7, 'pest risk model', top.risk_7d, null, null, 'score', JSON.stringify({ pest: top.pest, level: top.level,
        all: f.risks.map(function (x) { return { pest: x.pest, risk_7d: x.risk_7d }; }) })]));
    }
    var days = dates.daysBetween(today, f.harvest_date) - 1;
    rows.push(base.concat(['harvest_date', f.harvest_date, f.mes_assessment && f.mes_assessment.est_harvest_date ? 'MES harvest assessment' : 'cultivar maturity days',
      days, days - 5, days + 5, 'days', JSON.stringify({ das: f.das, maturity_days: f.maturity_days })]));
  });
  var values = rows.map(function (x) { return [x[0], x[5], x[2], x[3], x[4], x[6], x[7], x[8], x[9], x[10], x[11], x[12], userId || null]; });
  await db.transaction(async function (q) {
    await q('INSERT INTO cps_predictions (run_no, kind, field_id, crop, made_at, target_date, model, value, low, high, unit, detail, created_by) VALUES ?', [values]);
    await bus.emit(q, 'cps.prediction.run', { run_no: runNo, predictions: values.length, fields: states.length }, { user_id: userId || null });
  });
  return { run_no: runNo, predictions: values.length, fields: states.length };
}

// write measured outcomes next to earlier predictions
async function reconcile() {
  var n = 0;
  n += (await db.query("UPDATE cps_predictions p JOIN (SELECT field_id, MIN(harvest_date) AS hd, SUM(net_kg) / 1000 / SUM(area_ha) AS t_ha, MIN(harvest_no) AS no FROM pm_harvests " +
    "WHERE status = 'accepted' GROUP BY field_id, YEAR(harvest_date), crop) h ON h.field_id = p.field_id AND h.hd >= DATE(p.made_at) AND h.hd <= p.target_date + INTERVAL 60 DAY " +
    "SET p.actual_value = ROUND(h.t_ha, 3), p.actual_source = CONCAT('pm_harvests ', h.no) WHERE p.kind = 'yield' AND p.actual_value IS NULL")).affectedRows;
  n += (await db.query("UPDATE cps_predictions p JOIN pm_harvests h ON h.field_id = p.field_id AND h.status = 'accepted' AND h.harvest_date >= DATE(p.made_at) " +
    "AND h.harvest_date <= p.target_date + INTERVAL 60 DAY SET p.actual_value = DATEDIFF(h.harvest_date, DATE(p.made_at)), p.actual_source = CONCAT('pm_harvests ', h.harvest_no) " +
    "WHERE p.kind = 'harvest_date' AND p.actual_value IS NULL")).affectedRows;
  n += (await db.query("UPDATE cps_predictions p JOIN growth_surveys g ON g.field_id = p.field_id AND g.survey_date BETWEEN p.target_date - INTERVAL 2 DAY AND p.target_date + INTERVAL 2 DAY " +
    "SET p.actual_value = g.leaf_number, p.actual_source = CONCAT('growth survey ', g.survey_date) WHERE p.kind = 'growth' AND p.actual_value IS NULL")).affectedRows;
  // pest risk: after the 7 days, 100 when the pest of the prediction was recorded on the field in the window, else 0
  n += (await db.query("UPDATE cps_predictions p SET p.actual_value = IF(EXISTS (SELECT 1 FROM pests x WHERE x.field_id = p.field_id AND x.occurred_on > DATE(p.made_at) " +
    "AND x.occurred_on <= p.target_date), 100, 0), p.actual_source = 'pest records' WHERE p.kind = 'pest_risk' AND p.actual_value IS NULL AND p.target_date < CURDATE()")).affectedRows;
  return n;
}

// a run per day keeps the history continuous (called by the CPS jobs)
async function daily() {
  var last = await db.one('SELECT MAX(made_at) AS t FROM cps_predictions WHERE DATE(made_at) = CURDATE() AND created_by IS NULL');
  var out = { reconciled: await reconcile() };
  if (!last || !last.t) out.run = await run(null);
  return out;
}

// accuracy per kind and model over the reconciled history
async function accuracy() {
  var rows = db.num(await db.query("SELECT kind, model, COUNT(*) AS n, AVG(ABS(value - actual_value)) AS mae, AVG(ABS(value - actual_value) / NULLIF(ABS(actual_value), 0)) AS mape, " +
    'SUM(actual_value BETWEEN low AND high) AS in_band, SUM(low IS NOT NULL) AS banded FROM cps_predictions WHERE actual_value IS NOT NULL GROUP BY kind, model'),
  ['n', 'mae', 'mape', 'in_band', 'banded']);
  var hits = db.num(await db.query("SELECT SUM((value >= 60) = (actual_value >= 50)) AS hit, COUNT(*) AS n FROM cps_predictions WHERE kind = 'pest_risk' AND actual_value IS NOT NULL"), ['hit', 'n'])[0];
  return rows.map(function (x) {
    return { kind: x.kind, model: x.model, n: x.n, mae: x.mae === null ? null : r(x.mae, 3), mape_pct: x.mape === null ? null : r(x.mape * 100, 1),
      in_band_pct: x.banded ? r(100 * x.in_band / x.banded, 1) : null, hit_rate_pct: x.kind === 'pest_risk' && hits.n ? r(100 * hits.hit / hits.n, 1) : null };
  });
}

module.exports = { run: run, reconcile: reconcile, daily: daily, accuracy: accuracy };
