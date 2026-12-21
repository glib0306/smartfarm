// ERP management review (SRS 3.13, MR-001 .. MR-013): analyses that bring the ERP areas and the MES records
// together for management - production plan against actual, labour, equipment, materials, water, finance,
// procurement, the crop season, quality and technology - the recorded management reviews with their findings and
// decisions, the performance report by unit (screen, CSV, print) and the annual settlement report.
// Mounted at /api/erp/mr, permission `erp_mr`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var analytics = require('../lib/analytics');
var dates = require('../../core/dates');
var registers = require('../../core/registers');
var finance = require('../lib/finance');
var fi = require('./fi');
var fem = require('./fem');
var wm = require('./wm');
var pm = require('./pm');

router.use(auth.requireMenu('erp_mr'));
// forecasts with rolling-origin validation (Eagle reference §2, §15): power, water, fuel and fertiliser use
router.get('/field-results', h.wrap(async function (req, res) { res.json(await analytics.fieldResults(req.query.year)); }));
router.get('/forecast', h.wrap(async function (req, res) {
  if (!req.query.series) return res.json({ series: Object.keys(analytics.SERIES).map(function (k) { return { key: k, label: analytics.SERIES[k].label }; }) });
  var out = await analytics.forecast(req.query.series, req.query.horizon);
  if (!out) throw h.fail(404, 'Unknown series ' + req.query.series);
  res.json(out);
}));

var r2 = finance.r2;
function r1(v) { return Math.round(Number(v || 0) * 10) / 10; }
function pct(a, b) { return b ? r1(a / b * 100) : null; }
function today() { return dates.today(); }
var SCOPES = ['production', 'labour', 'equipment', 'materials', 'water', 'finance', 'procurement', 'season', 'quality', 'technology', 'annual'];

var REGS = [
  { key: 'reviews', table: 'mr_reviews', label: 'Management reviews', order: 'review_date DESC', dateCol: 'review_date',
    number: { col: 'review_no', prefix: 'MRV', dateCol: 'review_date' },
    locked: function (r) { return r.status === 'approved' ? 'An approved review is a record of the decisions taken' : null; },
    stamp: function () { return { status: 'draft' }; },
    validate: async function (v, old) {
      var a = v.period_from || (old && String(old.period_from).slice(0, 10)), b = v.period_to || (old && String(old.period_to).slice(0, 10));
      if (a && b && b < a) throw h.fail(400, 'The review period ends before it starts');
    },
    columns: [
      { key: 'review_no', label: 'Number' }, { key: 'review_date', label: 'Date', type: 'date', required: true },
      { key: 'scope', label: 'Scope', type: 'select', options: SCOPES, required: true }, { key: 'title', label: 'Title', required: true, wide: true },
      { key: 'period_from', label: 'Period from', type: 'date', required: true }, { key: 'period_to', label: 'Period to', type: 'date', required: true },
      { key: 'chaired_by', label: 'Chaired by', type: 'ref', ref: 'users' },
      { key: 'status', label: 'Status', type: 'select', options: ['draft', 'approved'], form: false },
      { key: 'findings', label: 'Findings', type: 'textarea', list: false, wide: true }, { key: 'decisions', label: 'Decisions', type: 'textarea', list: false, wide: true }] }
];
router.use(registers.router('mr', REGS));

router.post('/reviews/:id/approve', h.wrap(async function (req, res) {
  var r = await db.one('SELECT * FROM mr_reviews WHERE id = ?', [req.params.id]);
  if (!r) throw h.fail(404, 'Review not found');
  if (r.status === 'approved') throw h.fail(409, 'Already approved', { warning: true });
  if (!r.findings || !r.decisions) throw h.fail(400, 'Record the findings and the decisions before approving the review');
  await db.query("UPDATE mr_reviews SET status = 'approved', chaired_by = COALESCE(chaired_by, ?) WHERE id = ?", [req.user.id, r.id]);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ analyses
// Each analysis returns { kpis: [{ key, label, value, unit, good }], tables: [{ key, title, columns: [{ key, label, type }], rows }] }
function kpi(key, label, value, unit, good) { return { key: key, label: label, value: value, unit: unit || null, good: good === undefined ? null : good }; }
function table(key, title, columns, rows) {
  return { key: key, title: title, columns: columns.map(function (c) { var p = c.split(':'); return { key: p[0], label: p[1], type: p[2] || 'text' }; }), rows: rows };
}

var A = {};

// MR-001 production plan vs actual
A.production = async function (from, to) {
  var tasks = db.num(await db.query("SELECT t.crop, t.process, SUM(t.planned_qty) AS planned, SUM(t.executed_qty) AS executed FROM plan_tasks t " +
    "JOIN production_plans p ON p.id = t.plan_id AND p.plan_type = 'five' AND p.status = 'approved' WHERE t.start_date <= ? AND t.end_date >= ? " +
    'GROUP BY t.crop, t.process ORDER BY t.crop, t.process', [to, from]), ['planned', 'executed']);
  tasks.forEach(function (t) { t.pct = pct(t.executed, t.planned); t.planned = r1(t.planned); t.executed = r1(t.executed); });
  var o = db.num(await db.query("SELECT COUNT(*) AS n, SUM(status = 'completed') AS done, SUM(status = 'cancelled') AS cancelled, SUM(status = 'delayed') AS n_delayed, " +
    "SUM(status = 'completed' AND actual_end > planned_end) AS late FROM mes_production_orders WHERE order_date BETWEEN ? AND ?", [from, to]), ['n', 'done', 'cancelled', 'n_delayed', 'late'])[0];
  var y = await pm.yields(Number(to.slice(0, 4)));
  var tp = tasks.reduce(function (a, t) { return a + t.planned; }, 0), te = tasks.reduce(function (a, t) { return a + t.executed; }, 0);
  var plT = y.by_variety.reduce(function (a, v) { return a + v.planned_t; }, 0), acT = y.by_variety.reduce(function (a, v) { return a + v.actual_t; }, 0);
  return { kpis: [kpi('plan_pct', 'Plan tasks executed', pct(te, tp), '%', pct(te, tp) >= 90), kpi('orders', 'Production orders', o.n - o.cancelled),
    kpi('completion', 'Orders completed', pct(o.done, o.n - o.cancelled), '%'), kpi('on_time', 'Completed on time', pct(o.done - o.late, o.done), '%'),
    kpi('delayed', 'Delayed now', o.n_delayed, null, o.n_delayed === 0), kpi('harvest', 'Harvest vs plan (year)', pct(acT, plT), '%')],
  tables: [table('tasks', 'Plan tasks: planned vs executed (ha)', ['crop:Crop', 'process:Operation', 'planned:Planned:num', 'executed:Executed:num', 'pct:%:pct'], tasks),
    table('varieties', 'Yield by variety ' + y.year + ' (t)', ['crop:Crop', 'cultivar_name:Variety', 'area_ha:Area ha:num', 'planned_t:Planned t:num', 'estimate_t:Estimate t:num', 'actual_t:Harvested t:num'], y.by_variety)] };
};

// MR-002 labour
A.labour = async function (from, to) {
  var by = db.num(await db.query("SELECT d.name AS department, COUNT(DISTINCT w.user_id) AS people, SUM(w.actual_hours) AS hours, SUM(w.planned_hours) AS planned FROM mes_order_workers w " +
    "JOIN mes_production_orders o ON o.id = w.order_id JOIN departments d ON d.id = o.department_id WHERE o.status = 'completed' AND o.order_date BETWEEN ? AND ? " +
    'GROUP BY d.id, d.name ORDER BY d.sort_order', [from, to]), ['people', 'hours', 'planned']);
  by.forEach(function (r) { r.hours = r1(r.hours); r.planned = r1(r.planned); r.vs_plan = pct(r.hours, r.planned); });
  var pay = db.num(await db.query('SELECT period, COUNT(*) AS people, SUM(hours) AS hours, SUM(work_points) AS points, SUM(amount) AS amount FROM hr_remuneration WHERE period BETWEEN ? AND ? GROUP BY period ORDER BY period',
    [from.slice(0, 7), to.slice(0, 7)]), ['people', 'hours', 'points', 'amount']);
  var att = db.num(await db.query("SELECT SUM(status = 'present') AS p, SUM(status = 'absent') AS a, SUM(status <> 'holiday') AS n FROM hr_attendance WHERE work_date BETWEEN ? AND ?", [from, to]), ['p', 'a', 'n'])[0];
  var emp = Number((await db.one("SELECT COUNT(*) AS n FROM hr_employees WHERE status = 'active'")).n);
  var hrs = by.reduce(function (a, r) { return a + r.hours; }, 0);
  var inc = Number((await db.one("SELECT COUNT(*) AS n FROM hr_safety_records WHERE kind = 'incident' AND record_date BETWEEN ? AND ?", [from, to])).n);
  return { kpis: [kpi('employees', 'Active employees', emp), kpi('hours', 'Worked hours', r1(hrs), 'h'), kpi('attendance', 'Attendance', pct(att.p, att.n), '%'),
    kpi('pay', 'Remuneration settled', r2(pay.reduce(function (a, p) { return a + p.amount; }, 0)), 'money'), kpi('incidents', 'Safety incidents', inc, null, inc === 0)],
  tables: [table('units', 'Worked hours by unit', ['department:Unit', 'people:People:num', 'planned:Planned h:num', 'hours:Worked h:num', 'vs_plan:% of plan:pct'], by),
    table('pay', 'Remuneration by month', ['period:Month', 'people:People:num', 'hours:Hours:num', 'points:Work points:num', 'amount:Amount:money'], pay)] };
};

// MR-003 equipment
A.equipment = async function (from, to) {
  var u = await fem.utilisation(from, to);
  var wo = db.num(await db.query("SELECT kind, COUNT(*) AS n, SUM(status = 'done') AS done, SUM(labour_cost + parts_cost) AS cost, SUM(downtime_h) AS downtime FROM fem_work_orders " +
    'WHERE reported_on BETWEEN ? AND ? GROUP BY kind', [from, to]), ['n', 'done', 'cost', 'downtime']);
  var due = (await fem.maintenanceDue()).filter(function (p) { return p.state === 'overdue'; }).length;
  var w = u.machines.reduce(function (a, m) { return a + m.worked_h; }, 0), av = u.machines.reduce(function (a, m) { return a + m.available_h; }, 0);
  var rep = Number((await db.one("SELECT COUNT(*) AS n FROM equipment WHERE status = 'repair'")).n);
  return { kpis: [kpi('machines', 'Machines', u.machines.length), kpi('util', 'Utilisation', pct(w, av), '%'), kpi('hours', 'Machine hours', r1(w), 'h'),
    kpi('repair', 'In repair now', rep, null, rep === 0), kpi('overdue', 'Maintenance overdue', due, null, due === 0),
    kpi('cost', 'Maintenance & repair cost', r2(wo.reduce(function (a, x) { return a + x.cost; }, 0)), 'money')],
  tables: [table('types', 'Utilisation by machine type', ['type:Type', 'machines:Machines:num', 'worked_h:Worked h:num', 'downtime_h:Downtime h:num', 'utilisation_pct:Utilisation:pct', 'in_repair:In repair:num'], u.by_type),
    table('wo', 'Work orders', ['kind:Kind', 'n:Reported:num', 'done:Done:num', 'downtime:Downtime h:num', 'cost:Cost:money'], wo)] };
};

// MR-004 materials
A.materials = async function (from, to) {
  var use = db.num(await db.query("SELECT m.category, m.name, m.unit, SUM(-s.qty) AS qty, SUM(-s.qty * s.unit_price) AS value FROM sfm_stock_moves s JOIN sfm_materials m ON m.id = s.material_id " +
    "WHERE s.kind = 'issue' AND s.move_date BETWEEN ? AND ? GROUP BY m.id ORDER BY value DESC", [from, to]), ['qty', 'value']);
  use.forEach(function (r) { r.qty = r2(r.qty); r.value = r2(r.value); });
  var rec = db.num(await db.query("SELECT SUM(qty * unit_price) AS v FROM sfm_stock_moves WHERE kind = 'receipt' AND move_date BETWEEN ? AND ?", [from, to]), ['v'])[0].v || 0;
  var low = db.num(await db.query("SELECT m.name, m.unit, m.min_stock, COALESCE(SUM(s.qty), 0) AS qty FROM sfm_materials m LEFT JOIN sfm_stock_moves s ON s.material_id = m.id " +
    "WHERE m.status = 'active' AND m.min_stock > 0 GROUP BY m.id HAVING qty < m.min_stock ORDER BY m.name"), ['min_stock', 'qty']);
  var v = await fi.valuation();
  return { kpis: [kpi('issued', 'Materials issued', r2(use.reduce(function (a, r) { return a + r.value; }, 0)), 'money'), kpi('received', 'Materials received', r2(rec), 'money'),
    kpi('stock', 'Stock value now', v.total, 'money'), kpi('low', 'Below minimum stock', low.length, null, low.length === 0)],
  tables: [table('use', 'Consumption by material', ['category:Category', 'name:Material', 'unit:Unit', 'qty:Issued:num', 'value:Value:money'], use),
    table('low', 'Below minimum stock', ['name:Material', 'unit:Unit', 'qty:In stock:num', 'min_stock:Minimum:num'], low)] };
};

// MR-005 water
A.water = async function (from, to) {
  var b = await wm.balance(Number(to.slice(0, 4)));
  var m1 = Number(from.slice(0, 4)) < Number(to.slice(0, 4)) ? 1 : Number(from.slice(5, 7)), m2 = Number(to.slice(5, 7));
  var ms = b.months.filter(function (m) { return m.month >= m1 && m.month <= m2; });
  function s(k) { return ms.reduce(function (a, m) { return a + m[k]; }, 0); }
  var src = db.num(await db.query('SELECT code, name, kind, capacity_m3, current_m3, status FROM wm_sources ORDER BY code'), ['capacity_m3', 'current_m3']);
  src.forEach(function (x) { x.fill_pct = pct(x.current_m3, x.capacity_m3); });
  var fl = Number((await db.one("SELECT COUNT(*) AS n FROM wm_flood_records WHERE risk = 'high' AND record_date BETWEEN ? AND ?", [from, to])).n);
  return { kpis: [kpi('required', 'Required (plan)', s('required_m3'), 'm³'), kpi('consumed', 'Consumed (metered)', s('consumed_m3'), 'm³'),
    kpi('vs_req', 'Consumed vs required', pct(s('consumed_m3'), s('required_m3')), '%'), kpi('energy', 'Pumping energy', s('energy_kwh'), 'kWh'),
    kpi('flood', 'High flood risk days', fl, null, fl === 0)],
  tables: [table('months', 'Water by month ' + b.year + ' (m³)', ['month:Month', 'required_m3:Required:num', 'available_m3:Pump capacity:num', 'allocated_m3:Allocated:num', 'consumed_m3:Consumed:num', 'utilisation_pct:Capacity used:pct'], ms),
    table('sources', 'Water sources', ['code:Code', 'name:Source', 'kind:Kind', 'current_m3:Reserve m³:num', 'fill_pct:Fill:pct', 'status:Status'], src)] };
};

// MR-006 finance
A.finance = async function (from, to) {
  var tx = db.num(await db.query('SELECT kind, category, SUM(amount) AS amount, COUNT(*) AS n FROM fi_transactions WHERE tx_date BETWEEN ? AND ? GROUP BY kind, category ORDER BY kind DESC, amount DESC', [from, to]), ['amount', 'n']);
  var inc = tx.filter(function (t) { return t.kind === 'income'; }).reduce(function (a, t) { return a + t.amount; }, 0);
  var exp = tx.filter(function (t) { return t.kind === 'expense'; }).reduce(function (a, t) { return a + t.amount; }, 0);
  var c = await finance.productionCosts(from, to);
  var s = await fi.summary(Number(to.slice(0, 4)));
  return { kpis: [kpi('income', 'Income', r2(inc), 'money'), kpi('expense', 'Expenses', r2(exp), 'money'), kpi('result', 'Cash result', r2(inc - exp), 'money', inc >= exp),
    kpi('production', 'Production cost', c.total, 'money'), kpi('budget', 'Expense budget used (year)', pct(s.expense, s.budget.expense), '%')],
  tables: [table('tx', 'Cash flows by category', ['kind:Kind', 'category:Category', 'n:Entries:num', 'amount:Amount:money'], tx),
    table('cost', 'Production cost by crop', ['crop:Crop', 'labour:Labour:money', 'machinery:Machinery:money', 'material:Material:money', 'total:Total:money'], c.by_crop)] };
};

// MR-007 procurement
A.procurement = async function (from, to) {
  var po = db.num(await db.query("SELECT p.id, p.po_no, p.order_date, p.expected_date, p.status, s.name AS supplier, SUM(l.qty * l.unit_price) AS value, SUM(l.received_qty * l.unit_price) AS received, " +
    "(SELECT MAX(m.move_date) FROM sfm_stock_moves m WHERE m.ref_type = 'purchase' AND m.ref_id = p.id) AS last_receipt FROM sfm_procurements p " +
    'JOIN sfm_suppliers s ON s.id = p.supplier_id LEFT JOIN sfm_procurement_lines l ON l.procurement_id = p.id WHERE p.order_date BETWEEN ? AND ? GROUP BY p.id ORDER BY p.order_date', [from, to]),
  ['value', 'received']);
  var bySup = {};
  po.forEach(function (p) {
    p.on_time = p.last_receipt && p.expected_date ? String(p.last_receipt).slice(0, 10) <= String(p.expected_date).slice(0, 10) : null;
    var s = bySup[p.supplier] || (bySup[p.supplier] = { supplier: p.supplier, orders: 0, value: 0, received: 0, on_time: 0, delivered: 0 });
    s.orders++; s.value += p.value; s.received += p.received;
    if (p.on_time !== null) { s.delivered++; if (p.on_time) s.on_time++; }
  });
  var sup = Object.keys(bySup).map(function (k) { var s = bySup[k]; s.value = r2(s.value); s.received = r2(s.received); s.on_time_pct = pct(s.on_time, s.delivered); return s; });
  var del = po.filter(function (p) { return p.on_time !== null; });
  var val = po.filter(function (p) { return p.status !== 'cancelled'; }).reduce(function (a, p) { return a + p.value; }, 0);
  return { kpis: [kpi('orders', 'Purchase orders', po.length), kpi('value', 'Ordered value', r2(val), 'money'),
    kpi('received', 'Received value', r2(po.reduce(function (a, p) { return a + p.received; }, 0)), 'money'),
    kpi('on_time', 'Delivered on time', pct(del.filter(function (p) { return p.on_time; }).length, del.length), '%'),
    kpi('open', 'Still open', po.filter(function (p) { return ['ordered', 'partial'].indexOf(p.status) >= 0; }).length)],
  tables: [table('suppliers', 'By supplier', ['supplier:Supplier', 'orders:Orders:num', 'value:Ordered:money', 'received:Received:money', 'on_time_pct:On time:pct'], sup),
    table('orders', 'Purchase orders', ['po_no:Number', 'order_date:Ordered:date', 'supplier:Supplier', 'status:Status', 'value:Value:money', 'last_receipt:Received:date'], po)] };
};

// MR-008 crop season
A.season = async function (from, to) {
  var y = await pm.yields(Number(to.slice(0, 4)));
  var hv = db.num(await db.query("SELECT crop, COUNT(*) AS n, SUM(area_ha) AS ha, SUM(net_kg) / 1000 AS t, AVG(moisture_pct) AS moisture FROM pm_harvests WHERE status = 'accepted' AND harvest_date BETWEEN ? AND ? GROUP BY crop",
    [from, to]), ['n', 'ha', 't', 'moisture']);
  hv.forEach(function (r) { r.ha = r2(r.ha); r.t = r2(r.t); r.t_ha = r.ha ? r2(r.t / r.ha) : null; r.moisture = r1(r.moisture); });
  var seed = db.num(await db.query("SELECT generation, status, COUNT(*) AS n, SUM(qty_kg) / 1000 AS t FROM sfm_seed_batches WHERE produced_on BETWEEN ? AND ? GROUP BY generation, status ORDER BY generation, status",
    [from, to]), ['n', 't']);
  seed.forEach(function (s) { s.t = r2(s.t); });
  var disp = db.num(await db.query("SELECT purpose, SUM(qty) AS qty, SUM(qty * unit_price) AS value FROM pm_dispatches WHERE dispatch_date BETWEEN ? AND ? GROUP BY purpose", [from, to]), ['qty', 'value']);
  var cert = seed.filter(function (s) { return s.status === 'certified' || s.status === 'released'; }).reduce(function (a, s) { return a + s.t; }, 0);
  return { kpis: [kpi('harvest', 'Harvested', r2(hv.reduce(function (a, r) { return a + r.t; }, 0)), 't'), kpi('area', 'Area harvested', r2(hv.reduce(function (a, r) { return a + r.ha; }, 0)), 'ha'),
    kpi('certified', 'Seed certified / released', r2(cert), 't'), kpi('sales', 'Dispatched value', r2(disp.reduce(function (a, d) { return a + d.value; }, 0)), 'money')],
  tables: [table('harvest', 'Harvest by crop', ['crop:Crop', 'n:Harvests:num', 'ha:Area ha:num', 't:Net t:num', 't_ha:t/ha:num', 'moisture:Moisture %:num'], hv),
    table('varieties', 'Yield by variety ' + y.year, ['crop:Crop', 'cultivar_name:Variety', 'area_ha:Area ha:num', 'planned_t:Planned t:num', 'actual_t:Harvested t:num'], y.by_variety),
    table('seed', 'Seed batches produced', ['generation:Generation', 'status:Status', 'n:Batches:num', 't:Quantity t:num'], seed),
    table('dispatch', 'Dispatches', ['purpose:Purpose', 'qty:Quantity:num', 'value:Value:money'], disp)] };
};

// MR-009 quality
A.quality = async function (from, to) {
  var ins = db.num(await db.query("SELECT subject_type, COUNT(*) AS n, SUM(result = 'pass') AS pass, SUM(result = 'conditional') AS cond, SUM(result = 'fail') AS fail FROM qm_inspections " +
    'WHERE inspected_on BETWEEN ? AND ? GROUP BY subject_type ORDER BY n DESC', [from, to]), ['n', 'pass', 'cond', 'fail']);
  ins.forEach(function (r) { r.pass_pct = pct(r.pass, r.n); });
  var dev = db.num(await db.query("SELECT severity, COUNT(*) AS n, SUM(status = 'closed') AS closed FROM qm_deviations WHERE found_on BETWEEN ? AND ? GROUP BY severity", [from, to]), ['n', 'closed']);
  var mesQ = db.num(await db.query("SELECT SUM(quality_result = 'passed') AS p, SUM(quality_result IN ('rework', 'failed')) AS f FROM mes_production_orders WHERE status = 'completed' AND order_date BETWEEN ? AND ?",
    [from, to]), ['p', 'f'])[0];
  var n = ins.reduce(function (a, r) { return a + r.n; }, 0), p = ins.reduce(function (a, r) { return a + r.pass; }, 0);
  var open = Number((await db.one("SELECT COUNT(*) AS n FROM qm_deviations WHERE status <> 'closed'")).n);
  return { kpis: [kpi('inspections', 'Inspections', n), kpi('pass', 'Passed', pct(p, n), '%'), kpi('process', 'Work passed first time', pct(mesQ.p, mesQ.p + mesQ.f), '%'),
    kpi('open', 'Open deviations', open, null, open === 0)],
  tables: [table('ins', 'Inspections by subject', ['subject_type:Subject', 'n:Inspections:num', 'pass:Pass:num', 'cond:Conditional:num', 'fail:Fail:num', 'pass_pct:Pass rate:pct'], ins),
    table('dev', 'Deviations', ['severity:Severity', 'n:Raised:num', 'closed:Closed:num'], dev)] };
};

// MR-010 technology
A.technology = async function (from, to) {
  var rv = db.num(await db.query("SELECT d.code, d.title, COUNT(r.id) AS reviews, SUM(r.area_ha) AS area, AVG(r.yield_effect_pct) AS yield_effect, AVG(r.cost_effect) AS cost_effect, " +
    "SUM(r.assessment = 'effective') AS effective FROM tm_reviews r JOIN tm_documents d ON d.id = r.document_id WHERE r.review_date BETWEEN ? AND ? GROUP BY d.id ORDER BY area DESC", [from, to]),
  ['reviews', 'area', 'yield_effect', 'cost_effect', 'effective']);
  rv.forEach(function (r) { r.area = r1(r.area); r.yield_effect = r1(r.yield_effect); r.cost_effect = r2(r.cost_effect); });
  var pr = db.num(await db.query("SELECT code, title, status, progress_pct, budget, spent FROM tm_projects WHERE start_date <= ? AND end_date >= ? ORDER BY code", [to, from]),
    ['progress_pct', 'budget', 'spent']);
  var res = db.num(await db.query('SELECT COUNT(*) AS n, SUM(adopted) AS adopted, SUM(adoption_area_ha) AS area FROM tm_results WHERE result_date BETWEEN ? AND ?', [from, to]), ['n', 'adopted', 'area'])[0];
  return { kpis: [kpi('projects', 'Research projects', pr.length), kpi('results', 'Results', res.n), kpi('adopted', 'Adopted', res.adopted || 0),
    kpi('area', 'Area under reviewed technologies', r1(rv.reduce(function (a, r) { return a + r.area; }, 0)), 'ha')],
  tables: [table('tech', 'Technologies in production', ['code:Code', 'title:Technology', 'reviews:Reviews:num', 'area:Area ha:num', 'yield_effect:Yield effect %:num', 'cost_effect:Cost effect/ha:money'], rv),
    table('projects', 'Research projects', ['code:Code', 'title:Project', 'status:Status', 'progress_pct:Progress:pct', 'budget:Budget:money', 'spent:Spent:money'], pr)] };
};

// MR-011 annual: the headline figures of every area
A.annual = async function (from, to) {
  var keys = ['production', 'labour', 'equipment', 'materials', 'finance', 'season', 'quality'];
  var out = { kpis: [], tables: [] };
  for (var i = 0; i < keys.length; i++) {
    var r = await A[keys[i]](from, to);
    out.kpis = out.kpis.concat(r.kpis.slice(0, 2).map(function (k) { return Object.assign({}, k, { key: keys[i] + '.' + k.key, area: keys[i] }); }));
  }
  return out;
};

function period(q) {
  var to = q.to || today();
  var from = q.from || to.slice(0, 4) + '-01-01';
  if (!registers.isDate(from) || !registers.isDate(to) || from > to) throw h.fail(400, 'Choose a valid period');
  return { from: from, to: to };
}
router.get('/analysis/:scope', h.wrap(async function (req, res) {
  if (!A[req.params.scope]) throw h.fail(404, 'Unknown analysis: ' + SCOPES.join(', '));
  var p = period(req.query);
  res.json(Object.assign({ scope: req.params.scope, from: p.from, to: p.to }, await A[req.params.scope](p.from, p.to)));
}));

// ------------------------------------------------------------------ performance report by unit (MR-012)
async function performance(from, to) {
  var pv = await require('../../core/settings').num('hr.point_value', 1.6);
  var gf = await finance.gradeFactors();
  var deps = await db.query('SELECT id, code, name, level FROM departments WHERE level = 3 ORDER BY sort_order, id');
  var o = {};
  db.num(await db.query("SELECT department_id, COUNT(*) AS orders, SUM(status = 'completed') AS completed, SUM(status = 'cancelled') AS cancelled, " +
    "SUM(status = 'completed' AND actual_end > planned_end) AS late, SUM(quality_result IN ('rework', 'failed')) AS quality_issues, " +
    "SUM(CASE WHEN status = 'completed' AND unit = 'ha' THEN actual_qty ELSE 0 END) AS ha_worked FROM mes_production_orders WHERE order_date BETWEEN ? AND ? GROUP BY department_id", [from, to]),
  ['orders', 'completed', 'cancelled', 'late', 'quality_issues', 'ha_worked']).forEach(function (r) { o[r.department_id] = r; });
  var lab = {};
  db.num(await db.query("SELECT o.department_id, COALESCE(e.skill_grade, 1) AS grade, SUM(w.actual_hours) AS hours FROM mes_order_workers w JOIN mes_production_orders o ON o.id = w.order_id " +
    "LEFT JOIN hr_employees e ON e.user_id = w.user_id WHERE o.status = 'completed' AND o.order_date BETWEEN ? AND ? GROUP BY o.department_id, grade", [from, to]), ['grade', 'hours'])
    .forEach(function (r) { var x = lab[r.department_id] || (lab[r.department_id] = { hours: 0, cost: 0 }); x.hours += r.hours; x.cost += r.hours * finance.factor(gf, r.grade) * pv; });
  var hv = {};
  db.num(await db.query("SELECT f.department_id, SUM(hh.net_kg) / 1000 AS t, SUM(hh.area_ha) AS ha FROM pm_harvests hh JOIN fields f ON f.id = hh.field_id WHERE hh.status = 'accepted' AND hh.harvest_date BETWEEN ? AND ? GROUP BY f.department_id",
    [from, to]), ['t', 'ha']).forEach(function (r) { hv[r.department_id] = r; });
  return deps.map(function (d) {
    var x = o[d.id] || { orders: 0, completed: 0, cancelled: 0, late: 0, quality_issues: 0, ha_worked: 0 }, l = lab[d.id] || { hours: 0, cost: 0 }, hh = hv[d.id] || { t: 0, ha: 0 };
    var active = x.orders - x.cancelled;
    return { department: d.name, code: d.code, orders: active, completed: x.completed, completion_pct: pct(x.completed, active), on_time_pct: pct(x.completed - x.late, x.completed),
      quality_issues: x.quality_issues, ha_worked: r1(x.ha_worked), hours: r1(l.hours), labour_cost: r2(l.cost), hours_per_ha: x.ha_worked ? r2(l.hours / x.ha_worked) : null,
      harvested_t: r2(hh.t), yield_t_ha: hh.ha ? r2(hh.t / hh.ha) : null };
  });
}
var PERF_COLS = ['code:Code', 'department:Unit', 'orders:Orders:num', 'completed:Completed:num', 'completion_pct:Completion:pct', 'on_time_pct:On time:pct',
  'quality_issues:Quality issues:num', 'ha_worked:Area worked ha:num', 'hours:Hours:num', 'hours_per_ha:h/ha:num', 'labour_cost:Labour cost:money', 'harvested_t:Harvested t:num', 'yield_t_ha:t/ha:num'];
router.get('/performance', h.wrap(async function (req, res) {
  var p = period(req.query);
  var rows = await performance(p.from, p.to);
  var t = table('performance', 'Performance by unit ' + p.from + ' - ' + p.to, PERF_COLS, rows);
  if (req.query.format === 'csv') {
    var esc = function (v) { var s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    var csv = [t.columns.map(function (c) { return esc(c.label); }).join(',')].concat(rows.map(function (r) { return t.columns.map(function (c) { return esc(r[c.key]); }).join(','); })).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="performance_' + p.from + '_' + p.to + '.csv"');
    return res.send('﻿' + csv);
  }
  res.json(Object.assign({ from: p.from, to: p.to }, t));
}));

// ------------------------------------------------------------------ annual settlement report (MR-013)
router.get('/annual/:year', h.wrap(async function (req, res) {
  var year = Number(req.params.year);
  if (!(year > 2000 && year < 2100)) throw h.fail(400, 'Year');
  var from = year + '-01-01', to = year + '-12-31';
  var s = await fi.settlementPreview(year);
  var c = await fi.costReport(year);
  var heads = await A.annual(from, to);
  res.json({ year: year, settlement: s, costs: c, kpis: heads.kpis, performance: table('performance', 'Performance by unit', PERF_COLS, await performance(from, to)) });
}));

router.get('/overview', h.wrap(async function (req, res) {
  var to = today(), from = to.slice(0, 4) + '-01-01';
  var heads = await A.annual(from, to);
  var reviews = await db.query('SELECT r.*, u.full_name AS chaired_by_name FROM mr_reviews r LEFT JOIN users u ON u.id = r.chaired_by ORDER BY r.review_date DESC LIMIT 8');
  res.json({ from: from, to: to, scopes: SCOPES, kpis: heads.kpis, reviews: reviews });
}));

module.exports = router;
