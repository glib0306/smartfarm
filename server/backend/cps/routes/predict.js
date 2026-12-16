// CPS prediction and simulation records (SRS 5.5, CPS-028 .. CPS-034): prediction runs with history and measured
// outcomes, production scenarios (alternative conditions, yield under different conditions) and recorded simulation
// results from every CPS simulator (plan, scenario, response measures, growth, pest spread).
var express = require('express');
var db = require('../../core/db');
var h = require('../../core/http');
var registers = require('../../core/registers');
var bus = require('../../core/events');
var preds = require('../lib/predictions');
var scenario = require('../lib/scenario');
var prices = require('../../core/prices');

var router = express.Router();
var KINDS = ['plan', 'scenario', 'response', 'growth', 'pest'];
var MAX_JSON = 2 * 1024 * 1024;

// ------------------------------------------------------------------ predictions
router.get('/predictions/runs', h.wrap(async function (req, res) {
  res.json(db.num(await db.query('SELECT p.run_no, MIN(p.made_at) AS made_at, COUNT(*) AS n, COUNT(DISTINCT p.field_id) AS fields, SUM(p.actual_value IS NOT NULL) AS reconciled, ' +
    "GROUP_CONCAT(DISTINCT p.kind ORDER BY p.kind) AS kinds, MAX(u.full_name) AS made_by, ROUND(SUM(IF(p.kind = 'yield', p.value * f.area_ha, 0)), 1) AS production_t " +
    'FROM cps_predictions p LEFT JOIN users u ON u.id = p.created_by LEFT JOIN fields f ON f.id = p.field_id GROUP BY p.run_no ORDER BY made_at DESC LIMIT 100'),
  ['n', 'fields', 'reconciled', 'production_t']));
}));

router.get('/predictions', h.wrap(async function (req, res) {
  var where = [];
  var params = [];
  ['run_no', 'kind', 'field_id'].forEach(function (k) { if (req.query[k]) { where.push('p.' + k + ' = ?'); params.push(req.query[k]); } });
  if (req.query.reconciled === '1') where.push('p.actual_value IS NOT NULL');
  res.json(db.num(await db.query('SELECT p.*, f.soil_no, f.area_ha FROM cps_predictions p LEFT JOIN fields f ON f.id = p.field_id ' +
    (where.length ? 'WHERE ' + where.join(' AND ') : '') + ' ORDER BY p.made_at DESC, p.field_id LIMIT 3000', params), ['value', 'low', 'high', 'actual_value', 'area_ha']));
}));

router.post('/predictions/run', h.wrap(async function (req, res) {
  var out = await preds.run(req.user.id);
  out.reconciled = await preds.reconcile();
  res.json(out);
}));

router.get('/predictions/accuracy', h.wrap(async function (req, res) {
  await preds.reconcile();
  var pairs = db.num(await db.query("SELECT p.field_id, f.soil_no, p.crop, p.made_at, p.target_date, p.value, p.low, p.high, p.actual_value, p.actual_source FROM cps_predictions p " +
    "JOIN fields f ON f.id = p.field_id WHERE p.kind = 'yield' AND p.actual_value IS NOT NULL ORDER BY p.target_date DESC LIMIT 200"), ['value', 'low', 'high', 'actual_value']);
  res.json({ models: await preds.accuracy(), yield_pairs: pairs });
}));

// ------------------------------------------------------------------ production scenarios (CPS-031, CPS-032)
router.get('/scenarios/options', h.wrap(async function (req, res) {
  // pest control with its cost per ha from the prices table
  var cost = (await prices.scenarioCosts()).pest_per_ha;
  var pest = {};
  Object.keys(scenario.PEST).forEach(function (k) { pest[k] = Object.assign({ cost: cost[k] }, scenario.PEST[k]); });
  res.json({ weather: scenario.WEATHER, irrigation: scenario.IRRIGATION, pest_control: pest });
}));

async function record(user, b) {
  if (KINDS.indexOf(b.kind) < 0) throw h.fail(400, 'Simulation kind: one of ' + KINDS.join(', '));
  var title = String(b.title || '').trim().slice(0, 160);
  if (!title) throw h.fail(400, 'Give the simulation a title');
  var json = function (v) { return v === undefined || v === null ? null : JSON.stringify(v); };
  var params = json(b.params);
  var summary = json(b.summary);
  var result = json(b.result);
  if ((result || '').length > MAX_JSON || (params || '').length > MAX_JSON) throw h.fail(413, 'The simulation result is too large to record');
  var id = await db.transaction(async function (q) {
    var no = await registers.nextNo(q, 'cps_simulations', 'sim_no', 'SIM', null);
    var simId = (await q('INSERT INTO cps_simulations (sim_no, kind, title, params, summary, result, production_plan_id, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())',
      [no, b.kind, title, params, summary, result, b.production_plan_id || null, b.note ? String(b.note).slice(0, 255) : null, user.id])).insertId;
    await bus.emit(q, 'cps.simulation.recorded', { id: simId, sim_no: no, kind: b.kind, title: title, production_plan_id: b.production_plan_id || null },
      { ref_id: simId, user_id: user.id });
    return simId;
  });
  var row = await db.one('SELECT id, sim_no, kind, title, created_at FROM cps_simulations WHERE id = ?', [id]);
  return row;
}

router.post('/scenarios', h.wrap(async function (req, res) {
  var b = req.body || {};
  var out = await scenario.simulate(b);
  if (!out.fields) throw h.fail(404, 'No active fields for this selection');
  if (b.record) {
    out.recorded = await record(req.user, { kind: 'scenario', title: b.title || 'Scenario comparison · ' + out.crop + ' · ' + out.scenarios.length + ' scenarios',
      params: { crop: out.crop, runs: out.runs, scenarios: out.scenarios.map(function (s) { return s.settings; }) },
      summary: out.scenarios.map(function (s) { return { name: s.name, production_t: s.production_t.mean, p10: s.production_t.p10, p90: s.production_t.p90, margin: s.margin }; }),
      result: Object.assign({}, out, { options: undefined }), note: b.note });
  }
  res.json(out);
}));

// ------------------------------------------------------------------ recorded simulation results (CPS-033)
router.get('/simulations', h.wrap(async function (req, res) {
  var where = req.query.kind ? 'WHERE s.kind = ?' : '';
  var rows = await db.query('SELECT s.id, s.sim_no, s.kind, s.title, s.summary, s.production_plan_id, s.note, s.created_at, u.full_name AS created_by_name FROM cps_simulations s ' +
    'LEFT JOIN users u ON u.id = s.created_by ' + where + ' ORDER BY s.created_at DESC, s.id DESC LIMIT 300', req.query.kind ? [req.query.kind] : []);
  rows.forEach(function (x) { try { x.summary = x.summary ? JSON.parse(x.summary) : null; } catch (e) { x.summary = null; } });
  res.json(rows);
}));
router.get('/simulations/:id', h.wrap(async function (req, res) {
  var s = await db.one('SELECT s.*, u.full_name AS created_by_name FROM cps_simulations s LEFT JOIN users u ON u.id = s.created_by WHERE s.id = ?', [req.params.id]);
  if (!s) throw h.fail(404, 'Simulation not found');
  ['params', 'summary', 'result'].forEach(function (k) { try { s[k] = s[k] ? JSON.parse(s[k]) : null; } catch (e) { s[k] = null; } });
  res.json(s);
}));
router.post('/simulations', h.wrap(async function (req, res) { res.json(await record(req.user, req.body || {})); }));

module.exports = router;
