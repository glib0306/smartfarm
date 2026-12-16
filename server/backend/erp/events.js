// What ERP does when another module reports something (core/events.js). MES announces its events and does not call ERP code
// or write ERP tables; ERP keeps its own records here.
//   mes.order.completed   stock issues, machine logbook and engine hours, quality deviation (erp/lib/erpHooks.js), in the
//                         order's completion transaction; the warnings go back to the person completing the order
//   mes.plan.submitted    the ratified MES annual schedule is noted in the history of the ERP annual plan
//   mes.actuals.reported  the reported actual results are noted in the history of the ERP annual plan, and ERP screens are told
var events = require('../core/events');
var realtime = require('../realtime');
var erpHooks = require('./lib/erpHooks');

events.on('mes.order.completed', 'erp.order-actuals', function (q, ev) {
  return erpHooks.onOrderComplete(q, ev.payload, ev.user_id);
});

events.on('mes.plan.submitted', 'erp.plan-history', async function (q, ev) {
  var p = ev.payload;
  if (!p.erp_plan_id) return;
  var plan = (await q('SELECT id, version FROM pl_plans WHERE id = ?', [p.erp_plan_id]))[0];
  if (!plan) return;
  await q("INSERT INTO pl_plan_history (plan_id, version, action, from_status, to_status, comment, user_id, at) VALUES (?, ?, 'mes_submitted', NULL, NULL, ?, ?, NOW())",
    [plan.id, plan.version, 'MES annual schedule "' + p.variant + '" ratified', ev.user_id]);
});

events.on('mes.actuals.reported', 'erp.plan-history', async function (q, ev) {
  var p = ev.payload;
  if (!p.erp_plan_id) return;
  var plan = (await q('SELECT id, version, status FROM pl_plans WHERE id = ?', [p.erp_plan_id]))[0];
  if (!plan) return;
  var k = p.kpi || {};
  await q("INSERT INTO pl_plan_history (plan_id, version, action, from_status, to_status, comment, user_id, at) VALUES (?, ?, 'mes_actuals', ?, ?, ?, ?, NOW())",
    [plan.id, plan.version, plan.status, plan.status, 'MES actual results ' + p.from + ' .. ' + p.to + ': ' + k.actual_ha + ' of ' + k.planned_ha + ' ha (' +
      (k.fulfilment_pct === null || k.fulfilment_pct === undefined ? '-' : k.fulfilment_pct + ' %') + '), ' + k.completed + ' orders completed', ev.user_id]);
});

events.after('mes.actuals.reported', 'erp.notify', function (ev) {
  realtime.publish('erp.events', 'mes-actuals', { id: ev.ref_id, text: 'MES reported actual results ' + ev.payload.from + ' .. ' + ev.payload.to + ' to ERP' });
});
