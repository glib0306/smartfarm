// Production diary (daily information): third-level teams enter daily plan / execution per farmer.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var dates = require('../../core/dates');
var rule = require('../lib/editRule');
var planExec = require('../lib/planExec');

router.use(auth.requireMenu('diary'));

function currentFive(deptId, day) {
  return db.one("SELECT * FROM production_plans WHERE plan_type = 'five' AND status = 'approved' AND department_id = ? " +
    'AND period_start <= ? AND period_end >= ? LIMIT 1', [deptId, day, day]);
}

// one team's diary for today
async function diaryFor(dept, day) {
  var plan = await currentFive(dept.id, day);
  if (!plan) {
    return { approved: false, level_ok: true, department: dept.name, date: day,
      message: 'The 5-day production plan of ' + dept.name + ' is not approved, so the diary has not been written.' };
  }
  var farmers = await db.query("SELECT id, full_name FROM users WHERE department_id = ? AND approved = 1 AND role IN ('farmer', 'operator') ORDER BY id",
    [dept.id]);
  var reports = db.num(await db.query('SELECT * FROM daily_reports WHERE department_id = ? AND report_date = ?', [dept.id, day]),
    ['plan_qty', 'exec_qty']);
  var tasks = db.num(await db.query('SELECT process, crop, planned_qty, executed_qty FROM plan_tasks WHERE plan_id = ?', [plan.id]),
    ['planned_qty', 'executed_qty']);
  var totalPlan = tasks.reduce(function (s, t) { return s + t.planned_qty; }, 0);
  var days = dates.daysBetween(plan.period_start, plan.period_end);
  var suggested = farmers.length ? Math.round(100 * totalPlan / days / farmers.length) / 100 : 0;
  var rows = farmers.map(function (f) {
    var r = reports.filter(function (x) { return x.farmer_id === f.id; })[0];
    return { farmer_id: f.id, full_name: f.full_name, report_id: r ? r.id : null, plan_qty: r ? r.plan_qty : suggested,
      exec_qty: r ? r.exec_qty : 0, saved: !!r };
  });
  var history = db.num(await db.query('SELECT report_date, SUM(plan_qty) AS plan_qty, SUM(exec_qty) AS exec_qty FROM daily_reports ' +
    'WHERE five_plan_id = ? GROUP BY report_date ORDER BY report_date', [plan.id]), ['plan_qty', 'exec_qty']);
  var orders = await db.one("SELECT COUNT(*) AS n FROM mes_production_orders WHERE plan_id = ?", [plan.id]);
  return { approved: true, level_ok: true, date: day, department: dept.name, executed_by_orders: Number(orders.n) > 0,
    plan: { id: plan.id, variant_name: plan.variant_name, period_start: plan.period_start, period_end: plan.period_end,
      tasks: tasks, total_planned: totalPlan },
    rows: rows, history: history };
}

// the work teams a first- or second-level user supervises (all teams, or the teams of the user's unit)
async function supervisedTeams(u, day) {
  var teams = u.department_level === 2
    ? await db.query('SELECT id, name FROM departments WHERE level = 3 AND parent_id = ? ORDER BY id', [u.department_id])
    : await db.query('SELECT id, name FROM departments WHERE level = 3 ORDER BY id');
  if (!teams.length) return [];
  var withPlan = (await db.query("SELECT DISTINCT department_id FROM production_plans WHERE plan_type = 'five' AND status = 'approved' " +
    'AND department_id IN (?) AND period_start <= ? AND period_end >= ?', [teams.map(function (t) { return t.id; }), day, day]))
    .map(function (r) { return r.department_id; });
  var written = (await db.query('SELECT DISTINCT department_id FROM daily_reports WHERE report_date = ?', [day])).map(function (r) { return r.department_id; });
  return teams.map(function (t) { return { id: t.id, name: t.name, has_plan: withPlan.indexOf(t.id) >= 0, written: written.indexOf(t.id) >= 0 }; });
}

// A work team writes its own diary. Higher levels see their teams' diaries read-only (?team=id; default: the first team with
// an approved 5-day plan).
router.get('/', h.wrap(async function (req, res) {
  var u = req.user;
  var day = dates.today();
  if (u.department_level === 3) return res.json(Object.assign(await diaryFor({ id: u.department_id, name: u.department_name }, day), { writable: true }));
  var teams = await supervisedTeams(u, day);
  if (!teams.length) {
    return res.json({ approved: false, level_ok: false, writable: false, teams: [],
      message: 'The production diary is written by third-level departments (work teams); there are no teams under ' + u.department_name + '.' });
  }
  var pick = teams.filter(function (t) { return String(t.id) === String(req.query.team); })[0] ||
    teams.filter(function (t) { return t.has_plan; })[0] || teams[0];
  res.json(Object.assign(await diaryFor(pick, day), { writable: false, teams: teams, team_id: pick.id }));
}));

// Saves today's reports (the date comes from the server clock) and updates the 5-day plan execution.
router.post('/', h.wrap(async function (req, res) {
  var u = req.user;
  if (u.department_level !== 3) throw h.fail(403, 'Only third-level departments write the diary');
  var plan = await currentFive(u.department_id, dates.today());
  if (!plan) throw h.fail(409, 'The 5-day production plan is not approved', { warning: true });
  var rows = (req.body && req.body.rows) || [];
  var valid = (await db.query('SELECT id FROM users WHERE department_id = ?', [u.department_id])).map(function (r) { return r.id; });
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (valid.indexOf(Number(r.farmer_id)) < 0) continue;
    await db.query('INSERT INTO daily_reports (department_id, farmer_id, report_date, five_plan_id, plan_qty, exec_qty, created_by, created_at, updated_at) ' +
      'VALUES (?, ?, CURDATE(), ?, ?, ?, ?, NOW(), NOW()) ON DUPLICATE KEY UPDATE plan_qty = VALUES(plan_qty), exec_qty = VALUES(exec_qty), ' +
      'five_plan_id = VALUES(five_plan_id), updated_at = NOW()',
    [u.department_id, r.farmer_id, plan.id, Math.max(0, Number(r.plan_qty) || 0), Math.max(0, Number(r.exec_qty) || 0), u.id]);
  }
  var tot = await planExec.recomputeFivePlan(plan.id);
  await planExec.rollupAnnual(new Date().getFullYear());
  res.json({ ok: true, message: tot.source === 'orders'
    ? 'Daily report saved. This 5-day plan is executed through production orders; its progress comes from the orders (' + tot.executed.toFixed(2) + ' / ' + tot.planned.toFixed(2) + ' ha).'
    : 'Daily report saved. 5-day plan execution updated: ' + tot.executed.toFixed(2) + ' / ' + tot.planned.toFixed(2) + ' ha.' });
}));

// Earlier dates: editing requires joint ratification (data editing rule).
router.put('/report/:id', h.wrap(async function (req, res) {
  res.json(await rule.editOrRequest('daily_reports', req.params.id, req.body || {}, req.user, function (rec) {
    return planExec.recomputeFivePlan(rec.five_plan_id);
  }));
}));

router.get('/history', h.wrap(async function (req, res) {
  res.json(db.num(await db.query('SELECT r.*, u.full_name FROM daily_reports r JOIN users u ON u.id = r.farmer_id WHERE r.department_id = ? ' +
    'ORDER BY r.report_date DESC, u.full_name LIMIT 200', [req.user.department_id]), ['plan_qty', 'exec_qty']));
}));

module.exports = router;
