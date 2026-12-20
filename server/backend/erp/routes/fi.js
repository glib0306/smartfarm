// ERP finance (SRS 3.12, FI-001 .. FI-015): budgets and funding, the cash book of income and expenses (automatic
// postings from payroll, procurement, sales, maintenance and acquisitions, and manual entries), planned production
// costs from the approved plan against actual costs from the execution records, unit cost per tonne, valuation of
// stock and products, financial summaries, and the annual settlement that closes a year.
// Mounted at /api/erp/fi, permission `erp_fi`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var analytics = require('../lib/analytics');
var dates = require('../../core/dates');
var registers = require('../../core/registers');
var priceList = require('../../core/prices');
var finance = require('../lib/finance');
var planning = require('../lib/planning');
var stock = require('../lib/stock');
var bus = require('../../core/events');

router.use(auth.requireMenu('erp_fi'));
// finance indicators (Eagle reference §5): gross profit and margin, inventory turnover, days of inventory
router.get('/indicators', h.wrap(async function (req, res) { res.json(await analytics.financeIndicators(req.query.year)); }));

var r2 = finance.r2;
function r1(v) { return Math.round(Number(v || 0) * 10) / 10; }
function today() { return dates.today(); }
var ALL_CATS = finance.INCOME.concat(finance.EXPENSE);
async function openYear(q, year) {
  if (await finance.closedYear(q, year)) throw h.fail(409, 'The financial year ' + year + ' is settled and closed', { warning: true });
}
// a change must leave a settled year alone: both the year a row had and the year it gets
async function openYears(q, v, old) {
  var years = [v && v.year, old && old.year].filter(function (y) { return y; }).map(Number);
  for (var i = 0; i < years.length; i++) await openYear(q, years[i]);
}

var REGS = [
  { key: 'budgets', table: 'fi_budgets', label: 'Budgets', order: 'year DESC, kind DESC, category', remove: true,
    locked: function (r) { return r.status === 'approved' ? 'An approved budget line is not changed; add a correction line' : null; },
    validate: async function (v, old, ctx, q) {
      var kind = v.kind || old.kind, cat = v.category || old.category;
      if ((kind === 'income' ? finance.INCOME : finance.EXPENSE).indexOf(cat) < 0) throw h.fail(400, 'The category does not belong to ' + kind);
      await openYears(q, v, old);
    },
    beforeDelete: async function (q, row) { await openYear(q, row.year); },
    columns: [
      { key: 'year', label: 'Year', type: 'int', min: 2000, max: 2100, required: true }, { key: 'department_id', label: 'Unit', type: 'ref', ref: 'departments' },
      { key: 'kind', label: 'Kind', type: 'select', options: ['income', 'expense'], required: true },
      { key: 'category', label: 'Category', type: 'select', options: ALL_CATS, required: true },
      { key: 'amount', label: 'Amount', type: 'money', min: 0, required: true },
      { key: 'status', label: 'Status', type: 'select', options: ['draft', 'approved'], def: 'draft' }, { key: 'notes', label: 'Notes', wide: true }] },
  { key: 'funding', table: 'fi_funding', label: 'Funding', order: 'year DESC, planned_date',
    locked: function (r) { return r.status === 'received' ? 'Received funding is posted in the cash book' : null; },
    validate: async function (v, old, ctx, q) {
      if (v.status === 'received') {
        if (!v.received_date) v.received_date = today();
        if (v.received_date > today()) throw h.fail(400, 'Received date: today or earlier');
      }
      await openYears(q, v, old);
    },
    beforeDelete: async function (q, row) { await openYear(q, row.year); },
    // received outside funding enters the cash book (own funds are internal)
    after: async function (q, row, old, ctx) {
      if (row.status === 'received' && (!old || old.status !== 'received') && row.source !== 'own') {
        await finance.post(q, { date: row.received_date, kind: 'income', category: row.source === 'subsidy' ? 'subsidy' : 'other_income', amount: row.amount,
          ref_type: 'funding', ref_id: row.id, description: row.source + ': ' + row.purpose, user_id: ctx.user.id });
      }
    },
    columns: [
      { key: 'year', label: 'Year', type: 'int', min: 2000, max: 2100, required: true },
      { key: 'source', label: 'Source', type: 'select', options: ['own', 'subsidy', 'loan', 'advance'], required: true },
      { key: 'purpose', label: 'Purpose', required: true, wide: true }, { key: 'amount', label: 'Amount', type: 'money', min: 1, required: true },
      { key: 'planned_date', label: 'Planned', type: 'date', required: true }, { key: 'received_date', label: 'Received', type: 'date' },
      { key: 'status', label: 'Status', type: 'select', options: ['planned', 'received'], def: 'planned' }] },
  { key: 'transactions', table: 'fi_transactions', label: 'Cash book', order: 'tx_date DESC, id DESC', dateCol: 'tx_date', create: false, edit: false, remove: false,
    columns: [
      { key: 'tx_no', label: 'Number' }, { key: 'tx_date', label: 'Date', type: 'date' }, { key: 'kind', label: 'Kind', type: 'select', options: ['income', 'expense'] },
      { key: 'category', label: 'Category', type: 'select', options: ALL_CATS }, { key: 'amount', label: 'Amount', type: 'money' },
      { key: 'department_id', label: 'Unit', type: 'ref', ref: 'departments' }, { key: 'ref_type', label: 'Source' },
      { key: 'counterparty', label: 'Counterparty' }, { key: 'description', label: 'Description', wide: true }] }
];
// prices and unit costs used by the ERP and MES plans and the CPS models (core/prices.js); the rows those need can be
// repriced but keep their code and cannot be deleted
REGS.push({ key: 'prices', table: 'prices', label: 'Prices & unit costs', order: 'item',
  validate: async function (v, old) {
    if (v.item !== undefined) {
      if (!/^[a-z][a-z0-9_]{1,39}$/.test(v.item)) throw h.fail(400, 'Item: a code of lower-case letters, digits and _ (for example diesel_l)');
      if (old && v.item !== old.item && priceList.SYSTEM_ITEMS.indexOf(old.item) >= 0) {
        throw h.fail(409, old.item + ' is read by the planning or the CPS models under this code; change its price, not its code', { warning: true });
      }
    }
  },
  beforeDelete: async function (q, row) {
    if (priceList.SYSTEM_ITEMS.indexOf(row.item) >= 0) throw h.fail(409, row.item + ' is read by the planning or the CPS models; it cannot be deleted', { warning: true });
  },
  columns: [
    { key: 'item', label: 'Item', required: true, hint: 'code, for example diesel_l' },
    { key: 'value', label: 'Price', type: 'num', min: 0, required: true },
    { key: 'unit', label: 'Unit', required: true, hint: 'for example per t' },
    { key: 'description', label: 'Used for', wide: true }] });
router.use(registers.router('fi', REGS));

// FI-005: a manual cash book entry (corrections are a reverse entry, never an edit)
router.post('/transactions', h.wrap(async function (req, res) {
  var b = req.body || {};
  if (!b.description || !String(b.description).trim()) throw h.fail(400, 'Describe the entry');
  var day = b.date || today();
  if (!registers.isDate(day) || day > today()) throw h.fail(400, 'Date: today or earlier');
  var r = await db.transaction(function (q) {
    return finance.post(q, { date: day, kind: b.kind, category: b.category, amount: Number(b.amount), department_id: Number(b.department_id) || null,
      counterparty: b.counterparty || null, description: b.description, user_id: req.user.id });
  });
  res.json(r);
}));

// ------------------------------------------------------------------ costs (FI-007 .. FI-013)
async function annualPlan(year) {
  return db.one("SELECT * FROM pl_plans WHERE plan_level = 'annual' AND year = ? AND status IN ('approved', 'closed') ORDER BY version DESC LIMIT 1", [year]);
}
// planned costs by resource type and crop: stored snapshot of the plan, or computed from its crop lines
async function plannedCosts(year) {
  var p = await annualPlan(year);
  if (!p) return null;
  var lines = db.num(await db.query('SELECT crop, area_ha, target_yield_t_ha FROM pl_crop_lines WHERE plan_id = ?', [p.id]), ['area_ha', 'target_yield_t_ha']);
  var res = db.num(await db.query('SELECT resource_type, item, month, quantity, unit, cost FROM pl_resource_lines WHERE plan_id = ?', [p.id]), ['quantity', 'cost', 'month']);
  var ctx = await planning.load();
  if (!res.length) res = planning.resources(lines, ctx, p.mech_ratio);
  var byCrop = {};
  ['rice', 'wheat'].forEach(function (c) {
    var ls = lines.filter(function (l) { return l.crop === c; });
    byCrop[c] = { crop: c, area_ha: r2(ls.reduce(function (a, l) { return a + l.area_ha; }, 0)), production_t: r2(ls.reduce(function (a, l) { return a + l.area_ha * l.target_yield_t_ha; }, 0)),
      labour: 0, machinery: 0, material: 0, total: 0 };
  });
  res.forEach(function (r) {
    if (r.resource_type === 'funding' || r.resource_type === 'water') return;
    var crop = /rice/i.test(r.item) ? 'rice' : /wheat/i.test(r.item) ? 'wheat' : null;
    var k = r.resource_type === 'labor' ? 'labour' : r.resource_type;
    // machinery and material items do not name the crop: split by the crop's share of the norm cost
    if (!crop) {
      var shares = ctx.norms.filter(function (n) { return (n.equipment_type === r.item || n.material === r.item); }).map(function (n) { return n.crop; });
      var cs = shares.filter(function (c, i) { return shares.indexOf(c) === i && byCrop[c]; });
      var tot = cs.reduce(function (a, c) { return a + byCrop[c].area_ha; }, 0) || 1;
      cs.forEach(function (c) { byCrop[c][k] += r.cost * byCrop[c].area_ha / tot; byCrop[c].total += r.cost * byCrop[c].area_ha / tot; });
      return;
    }
    if (byCrop[crop]) { byCrop[crop][k] += r.cost; byCrop[crop].total += r.cost; }
  });
  var crops = Object.keys(byCrop).map(function (c) { var x = byCrop[c]; ['labour', 'machinery', 'material', 'total'].forEach(function (k) { x[k] = r2(x[k]); });
    x.cost_per_t = x.production_t ? r2(x.total / x.production_t) : null; x.cost_per_ha = x.area_ha ? r2(x.total / x.area_ha) : null; return x; });
  return { plan_id: p.id, plan_no: p.plan_no, version: p.version, by_crop: crops,
    labour: r2(crops.reduce(function (a, c) { return a + c.labour; }, 0)), machinery: r2(crops.reduce(function (a, c) { return a + c.machinery; }, 0)),
    material: r2(crops.reduce(function (a, c) { return a + c.material; }, 0)), total: r2(crops.reduce(function (a, c) { return a + c.total; }, 0)) };
}

async function harvested(from, to) {
  var m = {};
  db.num(await db.query("SELECT crop, SUM(net_kg) / 1000 AS t, SUM(area_ha) AS ha FROM pm_harvests WHERE status = 'accepted' AND harvest_date BETWEEN ? AND ? GROUP BY crop", [from, to]),
    ['t', 'ha']).forEach(function (r) { m[r.crop] = r; });
  return m;
}

async function costReport(year) {
  var from = year + '-01-01', to = year + '-12-31';
  var actual = await finance.productionCosts(from, to);
  var planned = await plannedCosts(year);
  var harv = await harvested(from, to);
  var crops = ['rice', 'wheat'].map(function (c) {
    var a = actual.by_crop.filter(function (x) { return x.crop === c; })[0] || { labour: 0, machinery: 0, material: 0, total: 0 };
    var p = planned ? planned.by_crop.filter(function (x) { return x.crop === c; })[0] : null;
    var hv = harv[c] || { t: 0, ha: 0 };
    return { crop: c, actual: a, planned: p, harvested_t: r2(hv.t), harvested_ha: r2(hv.ha),
      actual_cost_per_t: hv.t ? r2(a.total / hv.t) : null, planned_cost_per_t: p ? p.cost_per_t : null,
      variance: p ? r2(a.total - p.total) : null };
  });
  return { year: year, actual: actual, planned: planned, crops: crops };
}
router.get('/costs', h.wrap(async function (req, res) { res.json(await costReport(Number(req.query.year) || new Date().getFullYear())); }));

// FI-012: value of stock - materials at their price, products at this year's actual unit cost when known
async function valuation() {
  var lv = await stock.levels();
  var year = new Date().getFullYear();
  var rep = await costReport(year);
  var unit = {};
  rep.crops.forEach(function (c) { if (c.actual_cost_per_t) unit[c.crop] = c.actual_cost_per_t; });
  var codeCrop = { 'P-RICE': 'rice', 'P-WHEAT': 'wheat' };
  var rows = lv.map(function (r) {
    var crop = codeCrop[r.code];
    var price = crop && unit[crop] ? unit[crop] : r.unit_price;
    return { material_id: r.material_id, code: r.code, name: r.name, category: r.category, unit: r.unit, warehouse_code: r.warehouse_code, qty: r.qty, price: r2(price),
      basis: crop && unit[crop] ? 'unit cost ' + year : 'price list', value: r2(r.qty * price) };
  });
  var byCat = {};
  rows.forEach(function (r) { byCat[r.category] = r2((byCat[r.category] || 0) + r.value); });
  return { rows: rows, by_category: Object.keys(byCat).map(function (k) { return { category: k, value: byCat[k] }; }).sort(function (a, b) { return b.value - a.value; }),
    total: r2(rows.reduce(function (a, r) { return a + r.value; }, 0)) };
}
router.get('/valuation', h.wrap(async function (req, res) { res.json(await valuation()); }));

// FI-014: income and expenses by category and month, against the budget
async function summary(year) {
  var tx = db.num(await db.query('SELECT kind, category, MONTH(tx_date) AS month, SUM(amount) AS amount FROM fi_transactions WHERE YEAR(tx_date) = ? GROUP BY kind, category, month', [year]),
    ['month', 'amount']);
  var bud = db.num(await db.query('SELECT kind, category, SUM(amount) AS amount FROM fi_budgets WHERE year = ? GROUP BY kind, category', [year]), ['amount']);
  var cats = {};
  function cat(kind, c) { return cats[kind + '|' + c] || (cats[kind + '|' + c] = { kind: kind, category: c, budget: 0, actual: 0, months: Array(12).fill(0) }); }
  tx.forEach(function (t) { var x = cat(t.kind, t.category); x.actual += t.amount; x.months[t.month - 1] += t.amount; });
  bud.forEach(function (b) { cat(b.kind, b.category).budget += b.amount; });
  var rows = Object.keys(cats).map(function (k) { var x = cats[k]; x.actual = r2(x.actual); x.budget = r2(x.budget); x.months = x.months.map(r2);
    x.used_pct = x.budget ? r1(x.actual / x.budget * 100) : null; return x; })
    .sort(function (a, b) { return a.kind === b.kind ? b.actual - a.actual : a.kind === 'income' ? -1 : 1; });
  var months = [];
  for (var m = 1; m <= 12; m++) {
    months.push({ month: m, income: r2(tx.filter(function (t) { return t.kind === 'income' && t.month === m; }).reduce(function (a, t) { return a + t.amount; }, 0)),
      expense: r2(tx.filter(function (t) { return t.kind === 'expense' && t.month === m; }).reduce(function (a, t) { return a + t.amount; }, 0)) });
  }
  var inc = r2(months.reduce(function (a, m) { return a + m.income; }, 0)), exp = r2(months.reduce(function (a, m) { return a + m.expense; }, 0));
  var fund = db.num(await db.query('SELECT source, status, SUM(amount) AS amount FROM fi_funding WHERE year = ? GROUP BY source, status', [year]), ['amount']);
  return { year: year, income: inc, expense: exp, result: r2(inc - exp), categories: rows, months: months, funding: fund,
    budget: { income: r2(bud.filter(function (b) { return b.kind === 'income'; }).reduce(function (a, b) { return a + b.amount; }, 0)),
      expense: r2(bud.filter(function (b) { return b.kind === 'expense'; }).reduce(function (a, b) { return a + b.amount; }, 0)) } };
}
router.get('/summary', h.wrap(async function (req, res) { res.json(await summary(Number(req.query.year) || new Date().getFullYear())); }));

// ------------------------------------------------------------------ annual settlement (FI-015)
async function settlementPreview(year) {
  var done = await db.one('SELECT s.*, u.full_name AS closed_by_name FROM fi_settlements s LEFT JOIN users u ON u.id = s.closed_by WHERE s.year = ?', [year]);
  if (done) return Object.assign({ closed: true }, db.num([done], ['income', 'expense', 'production_cost', 'labour_cost', 'machinery_cost', 'material_cost', 'stock_value', 'cash_result'])[0]);
  var s = await summary(year);
  var c = await finance.productionCosts(year + '-01-01', year + '-12-31');
  var v = await valuation();
  var open = {
    unsettled_pay_months: (await db.query("SELECT DISTINCT DATE_FORMAT(o.order_date, '%Y-%m') AS period FROM mes_order_workers w JOIN mes_production_orders o ON o.id = w.order_id " +
      "JOIN hr_employees e ON e.user_id = w.user_id WHERE o.status = 'completed' AND YEAR(o.order_date) = ? AND NOT EXISTS (SELECT 1 FROM hr_remuneration r WHERE r.employee_id = e.id " +
      "AND r.period = DATE_FORMAT(o.order_date, '%Y-%m')) ORDER BY period", [year])).map(function (r) { return r.period; }),
    open_procurements: Number((await db.one("SELECT COUNT(*) AS n FROM sfm_procurements WHERE status IN ('ordered', 'partial') AND YEAR(order_date) = ?", [year])).n),
    open_work_orders: Number((await db.one("SELECT COUNT(*) AS n FROM fem_work_orders WHERE status IN ('open', 'in_progress') AND YEAR(reported_on) = ?", [year])).n)
  };
  var blockers = [];
  if (year >= new Date().getFullYear()) blockers.push('The year has not ended');
  if (open.unsettled_pay_months.length) blockers.push('Remuneration not settled for ' + open.unsettled_pay_months.join(', '));
  var prevTx = await db.one('SELECT 1 AS x FROM fi_transactions WHERE YEAR(tx_date) = ? LIMIT 1', [year - 1]);
  if (prevTx && !(await db.one('SELECT 1 AS x FROM fi_settlements WHERE year = ?', [year - 1]))) blockers.push('Settle ' + (year - 1) + ' first');
  return { closed: false, year: year, income: s.income, expense: s.expense, cash_result: s.result, production_cost: c.total, labour_cost: c.labour,
    machinery_cost: c.machinery, material_cost: c.material, stock_value: v.total, open: open, blockers: blockers,
    warnings: [open.open_procurements ? open.open_procurements + ' procurement orders are still open' : null,
      open.open_work_orders ? open.open_work_orders + ' work orders are still open' : null].filter(Boolean) };
}
router.get('/settlement/:year', h.wrap(async function (req, res) { res.json(await settlementPreview(Number(req.params.year))); }));

router.post('/settlement/:year/close', h.wrap(async function (req, res) {
  var year = Number(req.params.year);
  var p = await settlementPreview(year);
  if (p.closed) throw h.fail(409, 'The year ' + year + ' is already settled', { warning: true });
  if (p.blockers.length) throw h.fail(409, 'The year cannot be closed: ' + p.blockers.join('; '), { warning: true, blockers: p.blockers });
  try {
    await db.transaction(async function (q) {
      // The row goes in first: it waits for postings into the year still being made and holds off new ones (they read it
      // with a locking read, finance.closedYear). The figures are then worked out again from what is committed, so the
      // settlement holds every posting of the year and none can follow.
      await q('INSERT INTO fi_settlements (year, income, expense, production_cost, labour_cost, machinery_cost, material_cost, stock_value, cash_result, notes, closed_by, closed_at) ' +
        'VALUES (?, 0, 0, 0, 0, 0, 0, 0, 0, ?, ?, NOW())', [year, (req.body && req.body.notes) || null, req.user.id]);
      p = await settlementPreview(year);
      if (p.blockers.length) throw h.fail(409, 'The year cannot be closed: ' + p.blockers.join('; '), { warning: true, blockers: p.blockers });
      await q('UPDATE fi_settlements SET income = ?, expense = ?, production_cost = ?, labour_cost = ?, machinery_cost = ?, material_cost = ?, stock_value = ?, cash_result = ? ' +
        'WHERE year = ?', [p.income, p.expense, p.production_cost, p.labour_cost, p.machinery_cost, p.material_cost, p.stock_value, p.cash_result, year]);
      await bus.emit(q, 'erp.year.settled', { year: year, income: p.income, expense: p.expense, cash_result: p.cash_result, text: 'Financial year ' + year + ' settled and closed' },
        { ref_id: year, user_id: req.user.id });
    });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw h.fail(409, 'The year ' + year + ' is already settled', { warning: true });
    throw e;
  }
  res.json(await settlementPreview(year));
}));

router.get('/overview', h.wrap(async function (req, res) {
  var year = Number(req.query.year) || new Date().getFullYear();
  var s = await summary(year);
  var c = await costReport(year);
  var recent = await db.query('SELECT t.*, u.full_name AS user_name FROM fi_transactions t LEFT JOIN users u ON u.id = t.created_by ORDER BY t.tx_date DESC, t.id DESC LIMIT 10');
  var settled = await db.query('SELECT year, cash_result, closed_at FROM fi_settlements ORDER BY year DESC');
  res.json({ year: year, kpi: { income: s.income, expense: s.expense, result: s.result, budget_expense: s.budget.expense,
    budget_used_pct: s.budget.expense ? r1(s.expense / s.budget.expense * 100) : null, production_cost: r2(c.crops.reduce(function (t, x) { return t + (x.actual ? x.actual.total : 0); }, 0)),
    other_cost: r2(c.actual.total - c.crops.reduce(function (t, x) { return t + (x.actual ? x.actual.total : 0); }, 0)),
    planned_cost: c.planned ? c.planned.total : null },
  months: s.months, categories: s.categories, crops: c.crops, recent: recent, settled: settled });
}));

module.exports = router;
router.costReport = costReport;
router.summary = summary;
router.settlementPreview = settlementPreview;
router.valuation = valuation;
