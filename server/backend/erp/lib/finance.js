// Finance engine (FI): cash postings with their source document, refused in a settled year (FI-015), and the
// production cost accounting that turns MES / HR / SFM / FEM actuals into labour, machinery and material costs
// per crop and unit (FI-009 .. FI-013).
var db = require('../../core/db');
var h = require('../../core/http');
var settings = require('../../core/settings');
var registers = require('../../core/registers');

var INCOME = ['seed_sales', 'grain_sales', 'product_sales', 'subsidy', 'services', 'other_income'];
var EXPENSE = ['labour', 'procurement', 'machinery', 'maintenance', 'water_power', 'research', 'overhead', 'tax', 'other_expense'];

function r2(v) { return Math.round(Number(v || 0) * 100) / 100; }

// work points per hour for skill grades 1 .. 6 (HR-008 / HR-013), from hr.grade_factors
async function gradeFactors() {
  var s = (await settings.get('hr.grade_factors')) || '1,1.1,1.2,1.35,1.5,1.7';
  return s.split(',').map(Number);
}
function factor(f, grade) { return f[Math.max(1, Math.min(f.length, Number(grade) || 1)) - 1] || 1; }

// A shared locking read: in a transaction it holds the year (also a year with no settlement yet, through the index) until
// the transaction ends, so the year's settlement cannot be closed while this posting is being made, and a posting waits
// for a settlement being closed and then sees it (erp/routes/fi.js /settlement/:year/close)
async function closedYear(q, year) {
  return !!(await q('SELECT 1 AS x FROM fi_settlements WHERE year = ? LOCK IN SHARE MODE', [year])).length;
}

// t: { date, kind, category, amount, department_id, ref_type, ref_id, counterparty, description, user_id }
async function post(q, t) {
  var day = String(t.date || new Date().toISOString()).slice(0, 10);
  if (await closedYear(q, Number(day.slice(0, 4)))) throw h.fail(409, 'The financial year ' + day.slice(0, 4) + ' is settled and closed; post into an open year', { warning: true });
  if ((t.kind === 'income' ? INCOME : EXPENSE).indexOf(t.category) < 0) throw h.fail(400, 'Unknown ' + t.kind + ' category');
  if (!(Number(t.amount) > 0)) throw h.fail(400, 'The amount must be greater than zero');
  var no = await registers.nextNo(q, 'fi_transactions', 'tx_no', t.kind === 'income' ? 'IN' : 'EX', day);
  var r = await q('INSERT INTO fi_transactions (tx_no, tx_date, kind, category, amount, department_id, ref_type, ref_id, counterparty, description, created_by, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())', [no, day, t.kind, t.category, r2(t.amount), t.department_id || null, t.ref_type || 'manual', t.ref_id || null,
    t.counterparty || null, t.description || null, t.user_id || null]);
  return { id: r.insertId, tx_no: no };
}

// Actual production costs of a period from the execution records:
//  labour    = settled remuneration of the months in the period (HR-013), and for months not yet settled the worked
//              hours of completed orders x hourly pay (work point value x grade factor); the crop is the unit's crop
//  machinery = logged machine hours x the machine's hourly cost (FEM-013) + repair / maintenance work orders
//  material  = stock issued to production (orders and teams) x issue price
// A unit without a crop of its own (machinery, irrigation, administration) is booked as 'other'.
var CROP_OF_DEPT = 'COALESCE(d.crop, (SELECT p.crop FROM departments p WHERE p.id = d.parent_id))';
async function productionCosts(from, to) {
  var pv = await settings.num('hr.point_value', 1.6);
  var gf = await gradeFactors();
  var settled = (await db.query('SELECT DISTINCT period FROM hr_remuneration WHERE period BETWEEN ? AND ?', [from.slice(0, 7), to.slice(0, 7)])).map(function (r) { return r.period; });
  var paid = db.num(await db.query('SELECT ' + CROP_OF_DEPT + ' AS crop, SUM(r.amount) AS cost, SUM(r.hours) AS hours FROM hr_remuneration r JOIN hr_employees e ON e.id = r.employee_id ' +
    'JOIN departments d ON d.id = e.department_id WHERE r.period BETWEEN ? AND ? GROUP BY crop', [from.slice(0, 7), to.slice(0, 7)]), ['cost', 'hours']);
  var labour = db.num(await db.query("SELECT o.crop, COALESCE(e.skill_grade, 1) AS grade, SUM(w.actual_hours) AS hours " +
    "FROM mes_order_workers w JOIN mes_production_orders o ON o.id = w.order_id LEFT JOIN hr_employees e ON e.user_id = w.user_id " +
    "WHERE o.status = 'completed' AND o.order_date BETWEEN ? AND ?" + (settled.length ? " AND DATE_FORMAT(o.order_date, '%Y-%m') NOT IN (?)" : '') +
    ' GROUP BY o.crop, grade', settled.length ? [from, to, settled] : [from, to]), ['grade', 'hours']);
  labour.forEach(function (r) { r.cost = r.hours * factor(gf, r.grade) * pv; });
  var machinery = db.num(await db.query('SELECT COALESCE(l.crop, ' + CROP_OF_DEPT + ') AS crop, SUM(l.hours) AS hours, SUM(l.hours * e.hourly_cost) AS cost ' +
    'FROM fem_machine_log l JOIN equipment e ON e.id = l.equipment_id LEFT JOIN departments d ON d.id = l.department_id WHERE l.log_date BETWEEN ? AND ? GROUP BY crop', [from, to]), ['hours', 'cost']);
  var material = db.num(await db.query('SELECT COALESCE(o.crop, ' + CROP_OF_DEPT + ') AS crop, SUM(-s.qty * s.unit_price) AS cost FROM sfm_stock_moves s ' +
    "LEFT JOIN mes_production_orders o ON o.id = s.ref_id AND s.ref_type = 'order' LEFT JOIN departments d ON d.id = s.department_id " +
    "WHERE s.kind = 'issue' AND s.ref_type IN ('order', 'production') AND s.move_date BETWEEN ? AND ? GROUP BY crop", [from, to]), ['cost']);
  var repairs = db.num(await db.query("SELECT SUM(labour_cost + parts_cost) AS cost FROM fem_work_orders WHERE status = 'done' AND completed_on BETWEEN ? AND ?",
    [from, to]), ['cost'])[0].cost || 0;
  var byCrop = {};
  function add(crop, k, v) {
    var key = crop || 'other';
    if (!byCrop[key]) byCrop[key] = { crop: key, labour: 0, machinery: 0, material: 0, total: 0 };
    byCrop[key][k] += v; byCrop[key].total += v;
  }
  paid.forEach(function (r) { add(r.crop, 'labour', r.cost); });
  labour.forEach(function (r) { add(r.crop, 'labour', r.cost); });
  machinery.forEach(function (r) { add(r.crop, 'machinery', r.cost); });
  material.forEach(function (r) { add(r.crop, 'material', r.cost); });
  var crops = Object.keys(byCrop).map(function (k) { var c = byCrop[k]; ['labour', 'machinery', 'material', 'total'].forEach(function (x) { c[x] = r2(c[x]); }); return c; });
  var sum = function (k) { return r2(crops.reduce(function (a, c) { return a + c[k]; }, 0)); };
  return { from: from, to: to, point_value: pv, by_crop: crops, labour: sum('labour'), machinery: r2(sum('machinery') + repairs), material: sum('material'),
    repairs: r2(repairs), total: r2(sum('total') + repairs),
    hours: { labour: r2(paid.reduce(function (a, r) { return a + r.hours; }, 0) + labour.reduce(function (a, r) { return a + r.hours; }, 0)), machine: r2(machinery.reduce(function (a, r) { return a + r.hours; }, 0)) } };
}

module.exports = { CROP_OF_DEPT: CROP_OF_DEPT, INCOME: INCOME, EXPENSE: EXPENSE, gradeFactors: gradeFactors, factor: factor, post: post, closedYear: closedYear, productionCosts: productionCosts, r2: r2 };
