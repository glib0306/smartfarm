// Executed quantities of the plan chain.
//  - A 5-day plan executed through production orders takes each task's executed quantity from the actual quantities of
//    its orders (MES-037). A plan without orders keeps the prototype rule: the team's daily reports, distributed over
//    the tasks pro rata to plan.
//  - The ratified annual plan of a year sums the executed quantities of the approved 5-day plans by crop, operation
//    and team, so the annual schedule and the ERP plan review show real progress (MES-040). A 5-day plan whose approval
//    was cancelled after orders were worked under it still counts: the work was done.
//  - Cancelled orders do not count, the same as in the execution monitor.
var db = require('../../core/db');

async function recomputeFivePlan(planId) {
  if (!planId) return;
  var planned = await db.one('SELECT COALESCE(SUM(planned_qty), 0) AS p FROM plan_tasks WHERE plan_id = ?', [planId]);
  var orders = await db.one('SELECT COUNT(*) AS n FROM mes_production_orders WHERE plan_id = ? AND plan_task_id IS NOT NULL', [planId]);
  if (Number(orders.n)) {
    await db.query("UPDATE plan_tasks t LEFT JOIN (SELECT plan_task_id, SUM(actual_qty) AS q FROM mes_production_orders WHERE plan_id = ? AND status <> 'cancelled' " +
      'GROUP BY plan_task_id) o ON o.plan_task_id = t.id SET t.executed_qty = ROUND(COALESCE(o.q, 0), 2) WHERE t.plan_id = ?', [planId, planId]);
    var ex = await db.one('SELECT COALESCE(SUM(executed_qty), 0) AS e FROM plan_tasks WHERE plan_id = ?', [planId]);
    return { executed: Number(ex.e), planned: Number(planned.p), source: 'orders' };
  }
  var tot = await db.one('SELECT COALESCE(SUM(exec_qty), 0) AS ex FROM daily_reports WHERE five_plan_id = ?', [planId]);
  var p = Number(planned.p);
  var e = Number(tot.ex);
  await db.query('UPDATE plan_tasks SET executed_qty = ROUND(? * planned_qty / ?, 2) WHERE plan_id = ?', [e, p > 0 ? p : 1, planId]);
  return { executed: e, planned: p, source: 'diary' };
}

async function rollupAnnual(year) {
  var annual = await db.one("SELECT id FROM production_plans WHERE plan_type = 'annual' AND status = 'submitted' AND YEAR(period_start) = ? LIMIT 1", [year]);
  if (!annual) return;
  await db.query('UPDATE plan_tasks a LEFT JOIN (SELECT t.crop, t.process, t.department_id, SUM(t.executed_qty) AS ex FROM plan_tasks t ' +
    "JOIN production_plans p ON p.id = t.plan_id WHERE p.plan_type = 'five' AND YEAR(p.period_start) = ? AND (p.status = 'approved' OR " +
    "EXISTS (SELECT 1 FROM mes_production_orders o WHERE o.plan_id = p.id AND o.status <> 'cancelled' AND o.actual_qty > 0)) " +
    'GROUP BY t.crop, t.process, t.department_id) x ON x.crop = a.crop AND x.process = a.process AND x.department_id = a.department_id ' +
    'SET a.executed_qty = ROUND(COALESCE(x.ex, 0), 2) WHERE a.plan_id = ?', [year, annual.id]);
}

module.exports = { recomputeFivePlan: recomputeFivePlan, rollupAnnual: rollupAnnual };
