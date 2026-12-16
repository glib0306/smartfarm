// ERP production organisation (SRS 3.9, PO-001 .. PO-016): the production sectors of the farm (crop, livestock,
// fruit, sericulture and the service units), production processes with their operations, technical requirements
// and resource norms (crop processes are the process norms the planning engine uses), the timed operation calendar,
// material supply against SFM stock, and the implementation review of plans and production orders.
// Mounted at /api/erp/po, permission `erp_po`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var dates = require('../../core/dates');
var registers = require('../../core/registers');
var stock = require('../lib/stock');

router.use(auth.requireMenu('erp_po'));

function today() { return dates.today(); }
function r1(v) { return Math.round(Number(v || 0) * 10) / 10; }
function r2(v) { return Math.round(Number(v || 0) * 100) / 100; }
var SECTORS = ['crop', 'livestock', 'fruit', 'sericulture', 'machinery', 'water', 'service'];
function doyRange(v, old) {
  var s = v.start_doy !== undefined ? v.start_doy : old && old.start_doy;
  var e = v.end_doy !== undefined ? v.end_doy : old && old.end_doy;
  if (s !== undefined && e !== undefined && e < s) throw h.fail(400, 'The operation ends before it starts (day of year)');
}
function doyDate(year, doy) { return dates.ymd(dates.addDays(new Date(year, 0, 1), doy - 1)); }

var REGS = [
  { key: 'processes', table: 'po_processes', label: 'Production processes', order: 'sector, code',
    uses: [['po_operations', 'process_id', 'operations']],
    validate: async function (v, old) {
      var sector = v.sector || (old && old.sector), crop = v.crop !== undefined ? v.crop : old && old.crop;
      if (sector === 'crop' && !crop) throw h.fail(400, 'A crop process names its crop; its operations are the crop\'s process norms');
      if (sector !== 'crop' && crop) throw h.fail(400, 'Only crop processes have a crop');
      if (sector === 'crop') v.unit = 'ha';
    },
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'name', label: 'Process', required: true },
      { key: 'sector', label: 'Sector', type: 'select', options: ['crop', 'livestock', 'fruit', 'sericulture'], required: true },
      { key: 'crop', label: 'Crop', type: 'select', options: ['rice', 'wheat'] }, { key: 'unit', label: 'Unit', def: 'ha', hint: 'ha, head, box, tree ...' },
      { key: 'department_id', label: 'Responsible unit', type: 'ref', ref: 'departments' },
      { key: 'volume', label: 'Volume this year', type: 'num', min: 0, def: 0, hint: 'Units in production (non-crop processes)' },
      { key: 'status', label: 'Status', type: 'select', options: ['active', 'inactive'], def: 'active' },
      { key: 'description', label: 'Description', wide: true, list: false }] },
  { key: 'operations', table: 'po_operations', label: 'Process operations', order: 'process_id, seq',
    validate: async function (v, old, ctx, q) {
      doyRange(v, old);
      var pid = v.process_id || (old && old.process_id);
      var p = (await q('SELECT sector FROM po_processes WHERE id = ?', [pid]))[0];
      if (p.sector === 'crop') throw h.fail(400, 'Crop process operations are the process norms; edit them under Crop norms');
    },
    columns: [
      { key: 'process_id', label: 'Process', type: 'ref', ref: 'processes', required: true }, { key: 'seq', label: 'Step', type: 'int', min: 1, required: true },
      { key: 'name', label: 'Operation', required: true }, { key: 'start_doy', label: 'From day', type: 'int', min: 1, max: 366, required: true },
      { key: 'end_doy', label: 'To day', type: 'int', min: 1, max: 366, required: true },
      { key: 'labour_h_per_unit', label: 'Labour h / unit', type: 'num', min: 0, def: 0 },
      { key: 'equipment_type', label: 'Machine', type: 'ref', ref: 'equipment_types' }, { key: 'machine_h_per_unit', label: 'Machine h / unit', type: 'num', min: 0, def: 0 },
      { key: 'material_id', label: 'Material', type: 'ref', ref: 'materials' }, { key: 'material_per_unit', label: 'Material / unit', type: 'num', min: 0, def: 0 },
      { key: 'requirements', label: 'Technical requirements', wide: true, list: false }] },
  // PO-009 .. PO-011: the crop process norms; linking an SFM material carries its name, unit and price into planning
  { key: 'norms', table: 'process_norms', label: 'Crop process norms', order: 'crop, seq', create: false, remove: false,
    validate: async function (v, old) { doyRange(v, old); },
    after: async function (q, row) {
      if (row.material_id) {
        var m = (await q('SELECT name, unit, unit_price FROM sfm_materials WHERE id = ?', [row.material_id]))[0];
        await q('UPDATE process_norms SET material = ?, material_unit = ?, material_price = ? WHERE id = ?', [m.name, m.unit, m.unit_price, row.id]);
      }
    },
    columns: [
      { key: 'crop', label: 'Crop', form: false }, { key: 'seq', label: 'Step', form: false }, { key: 'process', label: 'Operation', form: false },
      { key: 'start_doy', label: 'From day', type: 'int', min: 1, max: 366, required: true }, { key: 'end_doy', label: 'To day', type: 'int', min: 1, max: 366, required: true },
      { key: 'labor_manual', label: 'Man-days / ha (manual)', type: 'num', min: 0 }, { key: 'labor_mech', label: 'Man-days / ha (mech.)', type: 'num', min: 0 },
      { key: 'equipment_type', label: 'Machine type' }, { key: 'machine_h', label: 'Machine h / ha', type: 'num', min: 0 },
      { key: 'material_id', label: 'Material (SFM)', type: 'ref', ref: 'materials' }, { key: 'material', label: 'Material', form: false },
      { key: 'material_per_ha', label: 'Material / ha', type: 'num', min: 0 }, { key: 'material_unit', label: 'Unit', form: false },
      { key: 'requirements', label: 'Technical requirements', wide: true }] }
];
router.use(registers.router('po', REGS));

// ------------------------------------------------------------------ sectors (PO-001 .. PO-004)
router.get('/sectors', h.wrap(async function (req, res) {
  var deps = await db.query('SELECT d.id, d.code, d.name, d.level, d.parent_id, d.crop, d.production_sector, ' +
    "(SELECT COUNT(*) FROM hr_employees e WHERE e.department_id = d.id AND e.status = 'active') AS people, " +
    '(SELECT COUNT(*) FROM equipment q WHERE q.department_id = d.id) AS machines, ' +
    '(SELECT COALESCE(SUM(f.area_ha), 0) FROM fields f WHERE f.department_id = d.id) AS area_ha, ' +
    '(SELECT COUNT(*) FROM po_processes p WHERE p.department_id = d.id) AS processes ' +
    "FROM departments d WHERE d.status = 'active' ORDER BY d.sort_order, d.id");
  db.num(deps, ['people', 'machines', 'area_ha', 'processes']);
  var by = {};
  deps.forEach(function (d) {
    var k = d.production_sector || 'unassigned';
    var s = by[k] || (by[k] = { sector: k, units: [], people: 0, machines: 0, area_ha: 0 });
    s.units.push(d); s.people += d.people; s.machines += d.machines; s.area_ha = r2(s.area_ha + d.area_ha);
  });
  var procs = db.num(await db.query('SELECT p.*, d.name AS department_name FROM po_processes p LEFT JOIN departments d ON d.id = p.department_id ORDER BY p.sector, p.code'), ['volume']);
  // production in the farm's sectors this year: crop area from the fields, other sectors from their processes and MES orders
  var orders = db.num(await db.query("SELECT category, COUNT(*) AS orders, SUM(status = 'completed') AS completed, SUM(actual_qty) AS qty FROM mes_production_orders " +
    'WHERE YEAR(order_date) = YEAR(CURDATE()) GROUP BY category'), ['orders', 'completed', 'qty']);
  res.json({ sectors: SECTORS.concat(['unassigned']).filter(function (k) { return by[k]; }).map(function (k) { return by[k]; }), processes: procs, orders: orders });
}));

router.put('/sectors/:departmentId', h.wrap(async function (req, res) {
  var s = (req.body || {}).production_sector || null;
  if (s && SECTORS.indexOf(s) < 0) throw h.fail(400, 'Sector: ' + SECTORS.join(', '));
  var r = await db.query('UPDATE departments SET production_sector = ? WHERE id = ?', [s, req.params.departmentId]);
  if (!r.affectedRows) throw h.fail(404, 'Unit not found');
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ calendar and requirements (PO-005 .. PO-012)
// Every operation of every active process with its dates in the year and its labour / machine / material needs for
// the volume in production (crop area from the approved annual plan, otherwise the fields).
async function calendar(year) {
  var plan = await db.one("SELECT id FROM pl_plans WHERE plan_level = 'annual' AND year = ? AND status IN ('approved', 'closed') ORDER BY version DESC LIMIT 1", [year]);
  var areas = {};
  db.num(plan ? await db.query('SELECT crop, SUM(area_ha) AS a FROM pl_crop_lines WHERE plan_id = ? GROUP BY crop', [plan.id])
    : await db.query('SELECT crop, SUM(area_ha) AS a FROM fields GROUP BY crop'), ['a']).forEach(function (r) { areas[r.crop] = r.a; });
  var procs = db.num(await db.query("SELECT * FROM po_processes WHERE status = 'active' ORDER BY sector, code"), ['volume']);
  var norms = db.num(await db.query('SELECT n.*, m.code AS material_code FROM process_norms n LEFT JOIN sfm_materials m ON m.id = n.material_id ORDER BY n.crop, n.seq'),
    ['labor_manual', 'labor_mech', 'machine_h', 'material_per_ha', 'material_price']);
  var ops = db.num(await db.query('SELECT o.*, m.name AS material_name, m.unit AS material_unit, m.unit_price FROM po_operations o LEFT JOIN sfm_materials m ON m.id = o.material_id ORDER BY o.process_id, o.seq'),
    ['labour_h_per_unit', 'machine_h_per_unit', 'material_per_unit', 'unit_price']);
  var out = [];
  procs.forEach(function (p) {
    if (p.sector === 'crop') {
      var a = areas[p.crop] || 0;
      norms.filter(function (n) { return n.crop === p.crop; }).forEach(function (n) {
        out.push({ process_id: p.id, process_code: p.code, process: p.name, sector: p.sector, seq: n.seq, operation: n.process, start_doy: n.start_doy, end_doy: n.end_doy,
          start: doyDate(year, n.start_doy), end: doyDate(year, n.end_doy), volume: r2(a), unit: 'ha', requirements: n.requirements,
          labour_h: r1(a * (n.labor_manual + n.labor_mech) / 2 * 8), equipment_type: n.equipment_type, machine_h: r1(a * n.machine_h),
          material_id: n.material_id, material: n.material, material_unit: n.material_unit, material_qty: r2(a * n.material_per_ha) });
      });
    } else {
      ops.filter(function (o) { return o.process_id === p.id; }).forEach(function (o) {
        out.push({ process_id: p.id, process_code: p.code, process: p.name, sector: p.sector, seq: o.seq, operation: o.name, start_doy: o.start_doy, end_doy: o.end_doy,
          start: doyDate(year, o.start_doy), end: doyDate(year, o.end_doy), volume: p.volume, unit: p.unit, requirements: o.requirements,
          labour_h: r1(p.volume * o.labour_h_per_unit), equipment_type: o.equipment_type, machine_h: r1(p.volume * o.machine_h_per_unit),
          material_id: o.material_id, material: o.material_name, material_unit: o.material_unit, material_qty: r2(p.volume * o.material_per_unit) });
      });
    }
  });
  return { year: year, plan_id: plan ? plan.id : null, areas: areas, operations: out };
}
router.get('/calendar', h.wrap(async function (req, res) { res.json(await calendar(Number(req.query.year) || new Date().getFullYear())); }));

// PO-012 / PO-013: materials the operations of the coming window need against SFM stock
router.get('/supply', h.wrap(async function (req, res) {
  var from = req.query.from || today();
  var days = Math.max(7, Math.min(366, Number(req.query.days) || 90));
  var to = dates.ymd(dates.addDays(dates.parse(from), days - 1));
  var cal = await calendar(Number(from.slice(0, 4)));
  if (to.slice(0, 4) !== from.slice(0, 4)) {
    var next = await calendar(Number(to.slice(0, 4)));
    cal.operations = cal.operations.concat(next.operations);
  }
  var need = {};
  cal.operations.forEach(function (o) {
    if (!o.material || !(o.material_qty > 0) || o.end < from || o.start > to) return;
    // the share of the operation's window inside the period
    var s = o.start > from ? o.start : from, e = o.end < to ? o.end : to;
    var share = dates.daysBetween(s, e) / dates.daysBetween(o.start, o.end);
    var k = o.material_id ? 'id' + o.material_id : 'n' + o.material;
    var x = need[k] || (need[k] = { material_id: o.material_id, material: o.material, unit: o.material_unit, required: 0, first_needed: s, operations: [] });
    x.required += o.material_qty * share;
    if (s < x.first_needed) x.first_needed = s;
    x.operations.push(o.process_code + ' ' + o.operation);
  });
  var st = {};
  (await stock.totals()).forEach(function (t) { st[t.id] = t; });
  var onOrder = {};
  db.num(await db.query("SELECT l.material_id, SUM(l.qty - l.received_qty) AS q FROM sfm_procurement_lines l JOIN sfm_procurements p ON p.id = l.procurement_id " +
    "WHERE p.status IN ('ordered', 'partial') GROUP BY l.material_id"), ['q']).forEach(function (r) { onOrder[r.material_id] = r.q; });
  var rows = Object.keys(need).map(function (k) {
    var x = need[k];
    var s = x.material_id && st[x.material_id];
    var have = s ? s.qty : 0, ord = onOrder[x.material_id] || 0;
    return { material_id: x.material_id, material: x.material, unit: x.unit, required: r2(x.required), in_stock: r2(have), on_order: r2(ord),
      shortage: r2(Math.max(0, x.required - have - ord)), first_needed: x.first_needed, linked: !!s, operations: x.operations.slice(0, 6),
      state: !s ? 'unlinked' : x.required <= have ? 'covered' : x.required <= have + ord ? 'on_order' : 'short' };
  }).sort(function (a, b) { return b.shortage - a.shortage || a.first_needed.localeCompare(b.first_needed); });
  res.json({ from: from, to: to, materials: rows });
}));

// ------------------------------------------------------------------ implementation review (PO-014 .. PO-016)
router.get('/implementation', h.wrap(async function (req, res) {
  var to = req.query.to || today(), from = req.query.from || dates.ymd(dates.addDays(dates.parse(to), -29));
  var tasks = db.num(await db.query("SELECT t.crop, t.process, t.department_id, d.name AS department_name, SUM(t.planned_qty) AS planned, SUM(t.executed_qty) AS executed, COUNT(*) AS tasks " +
    "FROM plan_tasks t JOIN production_plans p ON p.id = t.plan_id AND p.plan_type = 'five' AND p.status = 'approved' LEFT JOIN departments d ON d.id = t.department_id " +
    'WHERE t.start_date <= ? AND t.end_date >= ? GROUP BY t.crop, t.process, t.department_id, d.name ORDER BY d.name, t.process', [to, from]), ['planned', 'executed', 'tasks']);
  tasks.forEach(function (t) { t.pct = t.planned ? r1(t.executed / t.planned * 100) : null; });
  var orders = db.num(await db.query("SELECT o.department_id, d.name AS department_name, COUNT(*) AS orders, SUM(o.status = 'completed') AS completed, " +
    "SUM(o.status = 'delayed') AS n_delayed, SUM(o.status = 'cancelled') AS cancelled, SUM(o.quality_result IN ('rework', 'failed')) AS quality_issues, " +
    "SUM(o.planned_qty) AS planned_qty, SUM(CASE WHEN o.status = 'completed' THEN o.actual_qty ELSE 0 END) AS actual_qty, " +
    "SUM(o.status = 'completed' AND o.actual_end > o.planned_end) AS late " +
    'FROM mes_production_orders o JOIN departments d ON d.id = o.department_id WHERE o.order_date BETWEEN ? AND ? GROUP BY o.department_id, d.name ORDER BY d.sort_order', [from, to]),
  ['orders', 'completed', 'n_delayed', 'cancelled', 'quality_issues', 'planned_qty', 'actual_qty', 'late']);
  orders.forEach(function (o) { o.delayed = o.n_delayed; delete o.n_delayed; o.completion_pct = o.orders ? r1(o.completed / (o.orders - o.cancelled || 1) * 100) : null; o.on_time_pct = o.completed ? r1((o.completed - o.late) / o.completed * 100) : null; });
  var byCat = db.num(await db.query("SELECT category, COUNT(*) AS orders, SUM(status = 'completed') AS completed, SUM(actual_qty) AS qty FROM mes_production_orders WHERE order_date BETWEEN ? AND ? GROUP BY category ORDER BY orders DESC",
    [from, to]), ['orders', 'completed', 'qty']);
  var totP = tasks.reduce(function (a, t) { return a + t.planned; }, 0), totE = tasks.reduce(function (a, t) { return a + t.executed; }, 0);
  var totO = orders.reduce(function (a, o) { return a + o.orders - o.cancelled; }, 0), totC = orders.reduce(function (a, o) { return a + o.completed; }, 0);
  res.json({ from: from, to: to, kpi: { plan_pct: totP ? r1(totE / totP * 100) : null, orders: totO, completion_pct: totO ? r1(totC / totO * 100) : null,
    delayed: orders.reduce(function (a, o) { return a + o.delayed; }, 0), quality_issues: orders.reduce(function (a, o) { return a + o.quality_issues; }, 0) },
  tasks: tasks, by_unit: orders, by_category: byCat });
}));

router.get('/overview', h.wrap(async function (req, res) {
  var year = new Date().getFullYear();
  var cal = await calendar(year);
  var t = today();
  var now = cal.operations.filter(function (o) { return o.start <= t && o.end >= t; });
  var soon = cal.operations.filter(function (o) { return o.start > t && o.start <= dates.ymd(dates.addDays(new Date(), 30)); });
  var procs = await db.query("SELECT sector, COUNT(*) AS n FROM po_processes WHERE status = 'active' GROUP BY sector");
  res.json({ year: year, areas: cal.areas, processes: procs, operations_now: now, operations_next_30d: soon,
    totals: { labour_h: r1(cal.operations.reduce(function (a, o) { return a + o.labour_h; }, 0)), machine_h: r1(cal.operations.reduce(function (a, o) { return a + o.machine_h; }, 0)),
      operations: cal.operations.length } });
}));

module.exports = router;
