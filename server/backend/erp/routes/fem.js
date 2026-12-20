// ERP farming equipment management (SRS 3.8, FEM-001 .. FEM-014): the equipment register with specifications,
// allocation and operators, acquisition requests, preventive maintenance plans, repair / maintenance work orders
// with spare parts from stock, inspections, storage, availability and utilisation from the MES order records.
// Mounted at /api/erp/fem, permission `erp_fem`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var analytics = require('../lib/analytics');
var dates = require('../../core/dates');
var settings = require('../../core/settings');
var registers = require('../../core/registers');
var stock = require('../lib/stock');
var finance = require('../lib/finance');
var geometry = require('../../core/geometry');
var bus = require('../../core/events');

router.use(auth.requireMenu('erp_fem'));
// reliability (Eagle reference §9, §6): MTBF, MTTR, availability, Weibull per machine type, failure risk, machine OEE
router.get('/reliability', h.wrap(async function (req, res) { res.json(await analytics.reliability(req.query.days)); }));

// where new machines are placed: the centre of the machinery workshop's traced outline (lm_map_features WSH)
async function workshop(q) {
  var row = (await q("SELECT geometry FROM lm_map_features WHERE code = 'WSH'"))[0];
  var pts = row && geometry.parse(row.geometry);
  return pts ? geometry.centroid(pts).map(function (v) { return Math.round(v); }) : [null, null];
}
function today() { return dates.today(); }
function r1(v) { return Math.round(Number(v || 0) * 10) / 10; }
function r2(v) { return Math.round(Number(v || 0) * 100) / 100; }

var REGS = [
  { key: 'equipment', table: 'equipment', label: 'Equipment register', order: 'type, id', remove: false,
    validate: async function (v, old, ctx, q) {
      if (!old) { var ws = await workshop(q); v.x = ws[0]; v.y = ws[1]; v.status = 'idle'; v.updated_at = new Date(); }
      if (v.status !== undefined && old && v.status !== old.status) {
        var open = (await q("SELECT COUNT(*) AS n FROM fem_work_orders WHERE equipment_id = ? AND kind = 'repair' AND status IN ('open', 'in_progress')", [old.id]))[0].n;
        if (v.status === 'repair') throw h.fail(400, 'Open a repair work order to take a machine out of service');
        if (old.status === 'repair' && Number(open)) throw h.fail(409, 'The machine has an open repair work order; complete it first', { warning: true });
        v.updated_at = new Date();
      }
    },
    columns: [
      { key: 'equipment_no', label: 'Number', required: true }, { key: 'designation', label: 'Designation', required: true },
      { key: 'type', label: 'Type', type: 'ref', ref: 'equipment_types', required: true },
      { key: 'department_id', label: 'Allocated to', type: 'ref', ref: 'departments', required: true },
      { key: 'operator_id', label: 'Operator', type: 'ref', ref: 'users' },
      { key: 'status', label: 'Status', type: 'select', options: ['operating', 'idle', 'repair'], def: 'idle' },
      { key: 'model', label: 'Model', list: false }, { key: 'manufacturer', label: 'Manufacturer', list: false },
      { key: 'year_built', label: 'Year built', type: 'int', min: 1950, max: 2100, list: false },
      { key: 'acquired_on', label: 'Acquired', type: 'date', list: false }, { key: 'acquisition_cost', label: 'Acquisition cost', type: 'money', min: 0, list: false },
      { key: 'power_kw', label: 'Power', type: 'num', unit: 'kW', min: 0, list: false }, { key: 'specs', label: 'Specifications', type: 'textarea', list: false },
      { key: 'storage_location', label: 'Stored at' }, { key: 'hourly_cost', label: 'Cost per hour', type: 'money', min: 0, def: 0 },
      { key: 'engine_hours', label: 'Engine hours', type: 'num', min: 0, def: 0 }] },
  // FEM-013: hand-kept logbook entries (work outside production orders); order hours are logged on completion
  { key: 'log', table: 'fem_machine_log', label: 'Machine logbook', order: 'log_date DESC, id DESC', dateCol: 'log_date',
    locked: function (r) { return r.order_id ? 'Logged from a production order; correct the order instead' : null; },
    validate: async function (v, old) {
      if (v.log_date && v.log_date > today()) throw h.fail(400, 'Log the hours on or after the day of work');
    },
    after: async function (q, row, old) {
      await q('UPDATE equipment SET engine_hours = GREATEST(0, engine_hours + ? - ?) WHERE id = ?', [Number(row.hours), old ? Number(old.hours) : 0, row.equipment_id]);
    },
    beforeDelete: async function (q, row) { await q('UPDATE equipment SET engine_hours = GREATEST(0, engine_hours - ?) WHERE id = ?', [Number(row.hours), row.equipment_id]); },
    columns: [
      { key: 'log_date', label: 'Date', type: 'date', required: true }, { key: 'equipment_id', label: 'Machine', type: 'ref', ref: 'equipment', required: true },
      { key: 'hours', label: 'Hours', type: 'num', min: 0.1, max: 24, required: true }, { key: 'department_id', label: 'For unit', type: 'ref', ref: 'departments' },
      { key: 'crop', label: 'Crop', type: 'select', options: ['rice', 'wheat'] }, { key: 'operator_id', label: 'Operator', type: 'ref', ref: 'users' },
      { key: 'work', label: 'Work', wide: true }, { key: 'order_id', label: 'Order', form: false }] },
  { key: 'plans', table: 'fem_maintenance_plans', label: 'Maintenance plans', order: 'equipment_id, id',
    uses: [['fem_work_orders', 'plan_id', 'work orders']],
    validate: async function (v, old) {
      var ih = v.interval_hours !== undefined ? v.interval_hours : old && old.interval_hours;
      var id = v.interval_days !== undefined ? v.interval_days : old && old.interval_days;
      if (!ih && !id) throw h.fail(400, 'Give an interval in engine hours, in days or both');
    },
    columns: [
      { key: 'equipment_id', label: 'Machine', type: 'ref', ref: 'equipment', required: true }, { key: 'task', label: 'Task', required: true },
      { key: 'interval_hours', label: 'Every (engine h)', type: 'int', min: 1 }, { key: 'interval_days', label: 'Every (days)', type: 'int', min: 1 },
      { key: 'last_done_on', label: 'Last done', type: 'date' }, { key: 'last_done_hours', label: 'At engine h', type: 'num', min: 0 }] },
  { key: 'workorders', table: 'fem_work_orders', label: 'Work orders', refs: ['materials', 'warehouses'], order: "FIELD(status, 'open', 'in_progress', 'done', 'cancelled'), reported_on DESC",
    number: { col: 'wo_no', prefix: 'WO', dateCol: 'reported_on' }, remove: false, dateCol: 'reported_on',
    locked: function (r) { return ['done', 'cancelled'].indexOf(r.status) >= 0 ? 'Work order ' + r.wo_no + ' is ' + r.status : null; },
    stamp: function () { return { status: 'open' }; },
    validate: async function (v, old, ctx, q) {
      if (v.reported_on && v.reported_on > today()) throw h.fail(400, 'Reported on: today or earlier');
      if (!old && v.kind === 'preventive' && !v.plan_id) throw h.fail(400, 'Preventive work refers to a maintenance plan');
      if (v.plan_id) {
        var p = (await q('SELECT equipment_id FROM fem_maintenance_plans WHERE id = ?', [v.plan_id]))[0];
        if (p.equipment_id !== (v.equipment_id || old.equipment_id)) throw h.fail(400, 'The maintenance plan belongs to another machine');
      }
    },
    after: async function (q, row, old) {
      if (!old && row.kind === 'repair') {
        await q("UPDATE equipment SET status = 'repair', reason = ?, updated_at = NOW() WHERE id = ?", [String(row.description).slice(0, 120), row.equipment_id]);
      }
    },
    columns: [
      { key: 'wo_no', label: 'Number' }, { key: 'equipment_id', label: 'Machine', type: 'ref', ref: 'equipment', required: true },
      { key: 'kind', label: 'Kind', type: 'select', options: ['repair', 'preventive'], required: true },
      { key: 'plan_id', label: 'Maintenance plan', type: 'ref', ref: 'maintenance_plans', list: false },
      { key: 'reported_on', label: 'Reported', type: 'date', required: true }, { key: 'description', label: 'Fault / task', required: true, wide: true },
      { key: 'mechanic_id', label: 'Mechanic', type: 'ref', ref: 'users' },
      { key: 'status', label: 'Status', type: 'select', options: ['open', 'in_progress', 'done', 'cancelled'], form: false },
      { key: 'completed_on', label: 'Completed', type: 'date', form: false }, { key: 'downtime_h', label: 'Downtime h', type: 'num', form: false },
      { key: 'labour_cost', label: 'Labour', type: 'money', form: false }, { key: 'parts_cost', label: 'Parts', type: 'money', form: false }] },
  { key: 'acquisitions', table: 'fem_acquisitions', label: 'Acquisition requests', order: 'requested_on DESC', number: { col: 'request_no', prefix: 'ACQ', dateCol: 'requested_on' },
    remove: false, locked: function (r) { return r.status !== 'requested' ? 'The request is ' + r.status : null; },
    stamp: function (ctx) { return { requested_by: ctx.user.id, status: 'requested' }; },
    columns: [
      { key: 'request_no', label: 'Number' }, { key: 'equipment_type', label: 'Type', type: 'ref', ref: 'equipment_types', required: true },
      { key: 'qty', label: 'Quantity', type: 'int', min: 1, def: 1 }, { key: 'est_unit_cost', label: 'Est. unit cost', type: 'money', min: 0, required: true },
      { key: 'requested_on', label: 'Requested', type: 'date', required: true }, { key: 'justification', label: 'Justification', required: true, wide: true },
      { key: 'status', label: 'Status', type: 'select', options: ['requested', 'approved', 'rejected', 'purchased'], form: false },
      { key: 'decided_on', label: 'Decided', type: 'date', form: false }] }
];
// draught animals with implements, and the inspection committee for machines, implements, animals, storage and usage order
REGS.push(
  { key: 'animals', table: 'fem_draught_animals', label: 'Draught animals', order: "FIELD(`condition`, 'good', 'fair', 'poor', 'sick', 'retired'), tag_no",
    uses: [['fem_inspections', 'animal_id', 'inspections']],
    validate: async function (v) {
      if (v.born_year && (v.born_year < 1990 || v.born_year > new Date().getFullYear())) throw h.fail(400, 'Born: between 1990 and this year');
    },
    columns: [
      { key: 'tag_no', label: 'Tag', required: true, maxLength: 20 }, { key: 'name', label: 'Name', maxLength: 40 },
      { key: 'species', label: 'Species', type: 'select', options: ['ox', 'cow', 'horse', 'donkey', 'mule'], required: true },
      { key: 'born_year', label: 'Born', type: 'int', min: 1990, max: 2100 }, { key: 'department_id', label: 'Unit', type: 'ref', ref: 'departments' },
      { key: 'keeper_id', label: 'Keeper', type: 'ref', ref: 'employees' }, { key: 'work_ha_day', label: 'Ploughs', type: 'num', unit: 'ha/day', min: 0, max: 5 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['good', 'fair', 'poor', 'sick', 'retired'], def: 'good' },
      { key: 'notes', label: 'Notes', list: false, wide: true, maxLength: 255 }] },
  { key: 'inspections', table: 'fem_inspections', label: 'Inspection committee', order: 'insp_date DESC, id DESC', dateCol: 'insp_date',
    number: { col: 'insp_no', prefix: 'EI', dateCol: 'insp_date' },
    validate: async function (v, old) {
      var sc = v.scope || (old && old.scope);
      var eq = v.equipment_id !== undefined ? v.equipment_id : old && old.equipment_id;
      var an = v.animal_id !== undefined ? v.animal_id : old && old.animal_id;
      if ((sc === 'machine' || sc === 'implement') && !eq) throw h.fail(400, 'Name the machine or implement inspected');
      if (sc === 'animal' && !an) throw h.fail(400, 'Name the draught animal inspected');
      var day = v.insp_date || (old && String(old.insp_date).slice(0, 10));
      if (day > today()) throw h.fail(400, 'Inspection date: today or earlier');
      var nd = v.next_due !== undefined ? v.next_due : old && old.next_due;
      if (nd && String(nd).slice(0, 10) <= day) throw h.fail(400, 'The next inspection falls after this one');
    },
    after: async function (q, row, old) {
      if (!old && row.result === 'fail' && row.equipment_id) {
        await q("UPDATE equipment SET status = 'repair', reason = ?, updated_at = NOW() WHERE id = ? AND status <> 'retired'", ['Inspection ' + row.insp_no + ' failed', row.equipment_id]);
      }
    },
    columns: [
      { key: 'insp_no', label: 'Number' }, { key: 'insp_date', label: 'Date', type: 'date', required: true },
      { key: 'scope', label: 'Scope', type: 'select', options: ['machine', 'implement', 'animal', 'storage', 'usage'], required: true },
      { key: 'equipment_id', label: 'Machine / implement', type: 'ref', ref: 'equipment' }, { key: 'animal_id', label: 'Animal', type: 'ref', ref: 'animals' },
      { key: 'chair_id', label: 'Chair', type: 'ref', ref: 'employees' }, { key: 'members', label: 'Committee members', list: false, wide: true, maxLength: 255 },
      { key: 'result', label: 'Result', type: 'select', options: ['pass', 'conditional', 'fail'], required: true },
      { key: 'findings', label: 'Findings', wide: true, maxLength: 255 }, { key: 'actions', label: 'Actions ordered', list: false, wide: true, maxLength: 255 },
      { key: 'next_due', label: 'Next inspection', type: 'date' }] }
);

// inspections that are due: the latest per machine / animal whose next date has passed or comes within 30 days
router.get('/inspections-due', h.wrap(async function (req, res) {
  res.json(await db.query("SELECT i.id, i.insp_no, i.scope, i.result, i.insp_date, i.next_due, e.designation, e.equipment_no, a.tag_no, a.species, " +
    "DATEDIFF(i.next_due, CURDATE()) AS days FROM fem_inspections i LEFT JOIN equipment e ON e.id = i.equipment_id LEFT JOIN fem_draught_animals a ON a.id = i.animal_id " +
    "WHERE i.next_due IS NOT NULL AND i.next_due <= CURDATE() + INTERVAL 30 DAY AND NOT EXISTS (SELECT 1 FROM fem_inspections j WHERE j.scope = i.scope " +
    "AND j.equipment_id <=> i.equipment_id AND j.animal_id <=> i.animal_id AND (j.insp_date > i.insp_date OR (j.insp_date = i.insp_date AND j.id > i.id))) ORDER BY i.next_due"));
}));
router.use(registers.router('fem', REGS));

// ------------------------------------------------------------------ maintenance due (FEM-008)
function dueState(p, engineHours) {
  var pct = 0;
  var why = [];
  if (p.interval_hours) {
    var since = Number(engineHours) - Number(p.last_done_hours || 0);
    pct = Math.max(pct, since / p.interval_hours);
    why.push(Math.round(since) + ' of ' + p.interval_hours + ' h');
  }
  if (p.interval_days) {
    var days = p.last_done_on ? dates.daysBetween(String(p.last_done_on).slice(0, 10), today()) - 1 : p.interval_days;
    pct = Math.max(pct, days / p.interval_days);
    why.push(days + ' of ' + p.interval_days + ' days');
  }
  return { due_pct: Math.round(pct * 100), state: pct >= 1 ? 'overdue' : pct >= 0.9 ? 'due' : 'ok', basis: why.join(' · ') };
}
async function maintenanceDue() {
  var rows = db.num(await db.query('SELECT p.*, e.designation, e.type, e.engine_hours, e.status AS equipment_status, ' +
    "(SELECT wo_no FROM fem_work_orders w WHERE w.plan_id = p.id AND w.status IN ('open', 'in_progress') LIMIT 1) AS open_wo " +
    'FROM fem_maintenance_plans p JOIN equipment e ON e.id = p.equipment_id ORDER BY e.type, e.id'), ['engine_hours', 'last_done_hours']);
  return rows.map(function (p) { return Object.assign(p, dueState(p, p.engine_hours)); });
}

// ------------------------------------------------------------------ utilisation and availability (FEM-013, FEM-014)
async function utilisation(from, to) {
  var days = dates.daysBetween(from, to);
  var hpd = 8;
  var eq = db.num(await db.query('SELECT e.id, e.designation, e.equipment_no, e.type, e.status, e.department_id, d.name AS department_name, e.hourly_cost FROM equipment e ' +
    'LEFT JOIN departments d ON d.id = e.department_id ORDER BY e.type, e.id'), ['hourly_cost']);
  var used = {};
  // worked hours from the machine logbook; planned hours and order count from the production orders
  db.num(await db.query('SELECT equipment_id, SUM(hours) AS h FROM fem_machine_log WHERE log_date BETWEEN ? AND ? GROUP BY equipment_id', [from, to]), ['h'])
    .forEach(function (r) { used[r.equipment_id] = { h: r.h, p: 0, orders: 0 }; });
  db.num(await db.query("SELECT m.equipment_id, SUM(m.planned_hours) AS p, COUNT(*) AS orders FROM mes_order_machines m " +
    "JOIN mes_production_orders o ON o.id = m.order_id WHERE o.order_date BETWEEN ? AND ? AND o.status <> 'cancelled' GROUP BY m.equipment_id", [from, to]), ['p', 'orders'])
    .forEach(function (r) { var u = used[r.equipment_id] || (used[r.equipment_id] = { h: 0, p: 0, orders: 0 }); u.p = r.p; u.orders = r.orders; });
  var down = {};
  db.num(await db.query("SELECT equipment_id, SUM(downtime_h) AS h FROM fem_work_orders WHERE status = 'done' AND completed_on BETWEEN ? AND ? GROUP BY equipment_id",
    [from, to]), ['h']).forEach(function (r) { down[r.equipment_id] = r.h; });
  var rows = eq.map(function (e) {
    var u = used[e.id] || { h: 0, p: 0, orders: 0 };
    var avail = Math.max(0, days * hpd - (down[e.id] || 0));
    return { id: e.id, designation: e.designation, equipment_no: e.equipment_no, type: e.type, status: e.status, department_name: e.department_name,
      worked_h: r1(u.h), planned_h: r1(u.p), orders: u.orders, downtime_h: r1(down[e.id] || 0), available_h: avail,
      utilisation_pct: avail ? r1(u.h / avail * 100) : 0, cost: r2(u.h * e.hourly_cost) };
  });
  var byType = {};
  rows.forEach(function (r) {
    var t = byType[r.type] || (byType[r.type] = { type: r.type, machines: 0, worked_h: 0, available_h: 0, downtime_h: 0, in_repair: 0 });
    t.machines++; t.worked_h += r.worked_h; t.available_h += r.available_h; t.downtime_h += r.downtime_h; if (r.status === 'repair') t.in_repair++;
  });
  return { from: from, to: to, days: days, machines: rows, by_type: Object.keys(byType).map(function (k) {
    var t = byType[k]; t.worked_h = r1(t.worked_h); t.utilisation_pct = t.available_h ? r1(t.worked_h / t.available_h * 100) : 0; return t;
  }).sort(function (a, b) { return b.worked_h - a.worked_h; }) };
}
router.get('/utilisation', h.wrap(async function (req, res) {
  res.json(await utilisation(req.query.from || dates.ymd(dates.addDays(new Date(), -29)), req.query.to || today()));
}));

router.get('/overview', h.wrap(async function (req, res) {
  var st = await db.query('SELECT status, COUNT(*) AS n FROM equipment GROUP BY status');
  var total = st.reduce(function (a, s) { return a + Number(s.n); }, 0);
  var inRepair = (st.filter(function (s) { return s.status === 'repair'; })[0] || { n: 0 }).n;
  var due = (await maintenanceDue()).filter(function (p) { return p.state !== 'ok'; });
  var wos = await db.query("SELECT w.*, e.designation FROM fem_work_orders w JOIN equipment e ON e.id = w.equipment_id WHERE w.status IN ('open', 'in_progress') ORDER BY w.reported_on");
  var u = await utilisation(dates.ymd(dates.addDays(new Date(), -29)), today());
  var worked = u.machines.reduce(function (a, m) { return a + m.worked_h; }, 0);
  var avail = u.machines.reduce(function (a, m) { return a + m.available_h; }, 0);
  var positions = await db.query('SELECT id, designation, type, status, x, y FROM equipment ORDER BY id');
  res.json({ kpi: { machines: total, available_pct: total ? r1((total - inRepair) / total * 100) : null, in_repair: Number(inRepair), due: due.length,
    open_work_orders: wos.length, utilisation_pct: avail ? r1(worked / avail * 100) : 0 },
  by_status: st, due: due, work_orders: wos, by_type: u.by_type, positions: positions });
}));

router.get('/maintenance-due', h.wrap(async function (req, res) { res.json(await maintenanceDue()); }));

// ------------------------------------------------------------------ machine card (FEM-001 .. FEM-007, FEM-011, FEM-012)
router.get('/equipment/:id/card', h.wrap(async function (req, res) {
  var e = await db.one('SELECT e.*, d.name AS department_name, u.full_name AS operator_name, t.category, t.operation, t.work_rate_ha_h, t.fuel_l_h FROM equipment e ' +
    'LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN users u ON u.id = e.operator_id LEFT JOIN machine_types t ON t.type = e.type WHERE e.id = ?', [req.params.id]);
  if (!e) throw h.fail(404, 'Machine not found');
  e = db.num([e], ['engine_hours', 'hourly_cost', 'acquisition_cost', 'power_kw', 'work_rate_ha_h', 'fuel_l_h'])[0];
  e.plans = (await maintenanceDue()).filter(function (p) { return p.equipment_id === e.id; });
  e.work_orders = db.num(await db.query('SELECT w.*, u.full_name AS mechanic_name FROM fem_work_orders w LEFT JOIN users u ON u.id = w.mechanic_id WHERE w.equipment_id = ? ORDER BY w.reported_on DESC', [e.id]),
    ['labour_cost', 'parts_cost', 'downtime_h', 'labour_h']);
  e.inspections = await db.query('SELECT i.id, i.insp_no, i.inspected_on, i.result, i.notes, u.full_name AS inspector_name FROM qm_inspections i LEFT JOIN users u ON u.id = i.inspector_id ' +
    "WHERE i.equipment_id = ? ORDER BY i.inspected_on DESC", [e.id]);
  e.usage = db.num(await db.query("SELECT DATE_FORMAT(log_date, '%Y-%m') AS month, SUM(hours) AS hours, COUNT(order_id) AS orders FROM fem_machine_log " +
    'WHERE equipment_id = ? AND log_date >= DATE_SUB(CURDATE(), INTERVAL 12 MONTH) GROUP BY month ORDER BY month', [e.id]), ['hours', 'orders']);
  e.recent_orders = db.num(await db.query('SELECT o.id, o.order_no, o.order_date, o.process, o.status, m.planned_hours, m.actual_hours, f.soil_no FROM mes_order_machines m ' +
    'JOIN mes_production_orders o ON o.id = m.order_id LEFT JOIN fields f ON f.id = o.field_id WHERE m.equipment_id = ? ORDER BY o.order_date DESC LIMIT 12', [e.id]), ['planned_hours', 'actual_hours']);
  res.json(e);
}));

router.post('/equipment/:id/inspection', h.wrap(async function (req, res) {
  var b = req.body || {};
  if (['pass', 'conditional', 'fail'].indexOf(b.result) < 0) throw h.fail(400, 'Result: pass, conditional or fail');
  var e = await db.one('SELECT id, designation FROM equipment WHERE id = ?', [req.params.id]);
  if (!e) throw h.fail(404, 'Machine not found');
  await db.transaction(async function (q) {
    var no = await registers.nextNo(q, 'qm_inspections', 'insp_no', 'QI', today());
    await q("INSERT INTO qm_inspections (insp_no, subject_type, equipment_id, inspected_on, inspector_id, result, notes) VALUES (?, 'equipment', ?, CURDATE(), ?, ?, ?)",
      [no, e.id, req.user.id, b.result, b.notes || null]);
    if (b.result === 'fail') {
      var wo = await registers.nextNo(q, 'fem_work_orders', 'wo_no', 'WO', today());
      await q("INSERT INTO fem_work_orders (wo_no, equipment_id, kind, reported_on, status, description) VALUES (?, ?, 'repair', CURDATE(), 'open', ?)",
        [wo, e.id, 'Failed inspection ' + no + (b.notes ? ': ' + b.notes : '')]);
      await q("UPDATE equipment SET status = 'repair', reason = ?, updated_at = NOW() WHERE id = ?", ['Failed inspection ' + no, e.id]);
    }
  });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ work order execution (FEM-009, FEM-010)
async function workOrder(id) {
  var w = await db.one('SELECT w.*, e.designation, e.engine_hours, e.status AS equipment_status, p.task AS plan_task FROM fem_work_orders w JOIN equipment e ON e.id = w.equipment_id ' +
    'LEFT JOIN fem_maintenance_plans p ON p.id = w.plan_id WHERE w.id = ?', [id]);
  if (!w) throw h.fail(404, 'Work order not found');
  w.parts = db.num(await db.query('SELECT p.*, m.name AS material_name, m.unit, wh.code AS warehouse_code FROM fem_work_order_parts p JOIN sfm_materials m ON m.id = p.material_id ' +
    'JOIN sfm_warehouses wh ON wh.id = p.warehouse_id WHERE p.work_order_id = ?', [id]), ['qty', 'unit_price']);
  return w;
}
router.get('/workorders/:id', h.wrap(async function (req, res) { res.json(await workOrder(req.params.id)); }));

router.post('/workorders/:id/start', h.wrap(async function (req, res) {
  var w = await workOrder(req.params.id);
  if (w.status !== 'open') throw h.fail(409, 'Only an open work order can be started', { warning: true });
  await db.query("UPDATE fem_work_orders SET status = 'in_progress', mechanic_id = COALESCE(mechanic_id, ?) WHERE id = ?", [req.user.id, w.id]);
  res.json(await workOrder(w.id));
}));

router.post('/workorders/:id/complete', h.wrap(async function (req, res) {
  var w = await workOrder(req.params.id);
  if (['open', 'in_progress'].indexOf(w.status) < 0) throw h.fail(409, 'Work order is ' + w.status, { warning: true });
  var b = req.body || {};
  var labourH = Number(b.labour_h);
  if (!(labourH > 0)) throw h.fail(400, 'Record the hours worked');
  if (!b.findings || !String(b.findings).trim()) throw h.fail(400, 'Record what was found and done');
  var rate = await settings.num('fem.mechanic_hour_rate', 2.5);
  var parts = (b.parts || []).filter(function (p) { return p.material_id && Number(p.qty) > 0; });
  var day = b.date || today();
  await db.transaction(async function (q) {
    var partsCost = 0;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      var mat = (await q('SELECT unit_price FROM sfm_materials WHERE id = ?', [p.material_id]))[0];
      if (!mat) throw h.fail(400, 'Spare part not found');
      await stock.move(q, { date: day, kind: 'issue', material_id: p.material_id, warehouse_id: p.warehouse_id, qty: Number(p.qty), ref_type: 'maintenance', ref_id: w.id,
        notes: w.wo_no + ' ' + w.designation, user_id: req.user.id, department_id: 9 });
      await q('INSERT INTO fem_work_order_parts (work_order_id, material_id, warehouse_id, qty, unit_price) VALUES (?, ?, ?, ?, ?)', [w.id, p.material_id, p.warehouse_id, Number(p.qty), mat.unit_price]);
      partsCost += Number(p.qty) * Number(mat.unit_price);
    }
    await q("UPDATE fem_work_orders SET status = 'done', completed_on = ?, findings = ?, labour_h = ?, labour_cost = ?, parts_cost = ?, downtime_h = ?, mechanic_id = COALESCE(mechanic_id, ?) WHERE id = ?",
      [day, b.findings, labourH, r2(labourH * rate), r2(partsCost), Number(b.downtime_h) || (w.kind === 'repair' ? labourH : 0), req.user.id, w.id]);
    if (w.plan_id) await q('UPDATE fem_maintenance_plans SET last_done_on = ?, last_done_hours = ? WHERE id = ?', [day, w.engine_hours, w.plan_id]);
    var open = (await q("SELECT COUNT(*) AS n FROM fem_work_orders WHERE equipment_id = ? AND kind = 'repair' AND status IN ('open', 'in_progress')", [w.equipment_id]))[0].n;
    if (!Number(open)) await q("UPDATE equipment SET status = IF(status = 'repair', 'idle', status), reason = IF(status = 'repair', 'Back from repair', reason), updated_at = NOW() WHERE id = ?", [w.equipment_id]);
    await bus.emit(q, 'erp.work_order.done', { id: w.id, wo_no: w.wo_no, equipment_id: w.equipment_id, kind: w.kind, text: 'Work order ' + w.wo_no + ' completed: ' + w.designation },
      { ref_id: w.id, user_id: req.user.id });
  });
  res.json(await workOrder(w.id));
}));

router.post('/workorders/:id/cancel', h.wrap(async function (req, res) {
  var w = await workOrder(req.params.id);
  if (w.status !== 'open') throw h.fail(409, 'Only an open work order can be cancelled', { warning: true });
  if (!(req.body && req.body.reason)) throw h.fail(400, 'Give the reason');
  await db.transaction(async function (q) {
    await q("UPDATE fem_work_orders SET status = 'cancelled', findings = ? WHERE id = ?", [req.body.reason, w.id]);
    var open = (await q("SELECT COUNT(*) AS n FROM fem_work_orders WHERE equipment_id = ? AND kind = 'repair' AND status IN ('open', 'in_progress')", [w.equipment_id]))[0].n;
    if (!Number(open)) await q("UPDATE equipment SET status = IF(status = 'repair', 'idle', status) WHERE id = ?", [w.equipment_id]);
  });
  res.json(await workOrder(w.id));
}));

router.post('/plans/:id/work-order', h.wrap(async function (req, res) {
  var p = (await maintenanceDue()).filter(function (x) { return x.id === Number(req.params.id); })[0];
  if (!p) throw h.fail(404, 'Maintenance plan not found');
  if (p.open_wo) throw h.fail(409, 'Work order ' + p.open_wo + ' is already open for this task', { warning: true });
  var no = await db.transaction(async function (q) {
    var n = await registers.nextNo(q, 'fem_work_orders', 'wo_no', 'WO', today());
    await q("INSERT INTO fem_work_orders (wo_no, equipment_id, kind, plan_id, reported_on, status, description) VALUES (?, ?, 'preventive', ?, CURDATE(), 'open', ?)",
      [n, p.equipment_id, p.id, p.task + ' (' + p.basis + ')']);
    return n;
  });
  res.json({ ok: true, wo_no: no });
}));

// ------------------------------------------------------------------ acquisition (FEM-004)
router.post('/acquisitions/:id/:decision(approve|reject)', h.wrap(async function (req, res) {
  var a = await db.one('SELECT * FROM fem_acquisitions WHERE id = ?', [req.params.id]);
  if (!a) throw h.fail(404, 'Request not found');
  if (a.status !== 'requested') throw h.fail(409, 'Already ' + a.status, { warning: true });
  if (req.user.role !== 'admin' && !(req.user.department_level === 1 && req.user.role === 'manager')) throw h.fail(403, 'Acquisitions are decided by the farm management');
  if (a.requested_by === req.user.id && req.user.role !== 'admin') throw h.fail(403, 'You cannot decide your own request');
  await db.query('UPDATE fem_acquisitions SET status = ?, decided_by = ?, decided_on = CURDATE() WHERE id = ?', [req.params.decision === 'approve' ? 'approved' : 'rejected', req.user.id, a.id]);
  res.json({ ok: true });
}));

// purchased: the machines enter the register and the purchase is paid (FI)
router.post('/acquisitions/:id/purchased', h.wrap(async function (req, res) {
  var a = await db.one('SELECT * FROM fem_acquisitions WHERE id = ?', [req.params.id]);
  if (!a || a.status !== 'approved') throw h.fail(409, 'Only an approved request can be purchased', { warning: true });
  var b = req.body || {};
  var cost = Number(b.unit_cost) || Number(a.est_unit_cost);
  var ids = await db.transaction(async function (q) {
    var out = [];
    var t = (await q('SELECT hourly_cost, department_id FROM equipment WHERE type = ? LIMIT 1', [a.equipment_type]))[0];
    // the department named on the purchase, else the one that runs this type of machine, else the one with the most machines
    var dep = Number(b.department_id) || (t && t.department_id) ||
      ((await q('SELECT department_id FROM equipment GROUP BY department_id ORDER BY COUNT(*) DESC LIMIT 1'))[0] || {}).department_id;
    var ws = await workshop(q);
    var n = (await q('SELECT COUNT(*) AS n FROM equipment WHERE type = ?', [a.equipment_type]))[0].n;
    var maxNo = (await q("SELECT MAX(CAST(SUBSTRING(equipment_no, 4) AS UNSIGNED)) AS m FROM equipment WHERE equipment_no LIKE 'EQ-%'"))[0].m;
    for (var i = 0; i < a.qty; i++) {
      var r = await q("INSERT INTO equipment (designation, equipment_no, type, department_id, status, range_desc, x, y, hourly_cost, updated_at, model, manufacturer, year_built, acquired_on, acquisition_cost, storage_location) " +
        "VALUES (?, ?, ?, ?, 'idle', '-', ?, ?, ?, NOW(), ?, ?, YEAR(CURDATE()), CURDATE(), ?, 'Machinery workshop')",
      [a.equipment_type + ' #' + (Number(n) + i + 1), 'EQ-' + String(Number(maxNo || 0) + i + 1).padStart(3, '0'), a.equipment_type, dep, ws[0], ws[1],
        t ? t.hourly_cost : 0, b.model || null, b.manufacturer || null, cost]);
      out.push(r.insertId);
    }
    await q("UPDATE fem_acquisitions SET status = 'purchased' WHERE id = ?", [a.id]);
    await finance.post(q, { kind: 'expense', category: 'machinery', amount: cost * a.qty, ref_type: 'acquisition', ref_id: a.id, counterparty: b.supplier || null,
      description: a.request_no + ': ' + a.qty + ' x ' + a.equipment_type, user_id: req.user.id });
    return out;
  });
  res.json({ ok: true, equipment_ids: ids });
}));

module.exports = router;
router.utilisation = utilisation;
router.maintenanceDue = maintenanceDue;
