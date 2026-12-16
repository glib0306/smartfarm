// ERP water management (SRS 3.5, WM-001 .. WM-015): water sources and their reserve, pumping stations, canals and
// hydraulic facilities on the farm photo, water allocation to units and fields, irrigation schedules, the water
// requirement of the approved production plan against the pumping capacity, metered consumption, flood control
// records and the maintenance of the water assets. Mounted at /api/erp/wm, permission `erp_wm`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var dates = require('../../core/dates');
var registers = require('../../core/registers');
var planning = require('../lib/planning');
var finance = require('../lib/finance');
var bus = require('../../core/events');

router.use(auth.requireMenu('erp_wm'));

function today() { return dates.today(); }
function r1(v) { return Math.round(Number(v || 0) * 10) / 10; }
var MAP_W = 1658, MAP_H = 949;   // farm photo units (database/farm_layout.py)

// reserve status of a source from its fill level (WM-002)
function sourceStatus(cur, cap, old) {
  if (old === 'closed') return 'closed';
  if (!(cap > 0)) return old || 'operating';
  var f = cur / cap;
  return f < 0.02 ? 'dry' : f < 0.2 ? 'low' : 'operating';
}
function onMap(v) {
  if (v.x !== undefined && (v.x < 0 || v.x > MAP_W)) throw h.fail(400, 'X lies outside the farm photo (0 .. ' + MAP_W + ')');
  if (v.y !== undefined && (v.y < 0 || v.y > MAP_H)) throw h.fail(400, 'Y lies outside the farm photo (0 .. ' + MAP_H + ')');
}

var REGS = [
  { key: 'sources', table: 'wm_sources', label: 'Water sources', order: 'code',
    uses: [['wm_allocations', 'source_id', 'allocations'], ['wm_consumption', 'source_id', 'consumption readings']],
    validate: async function (v, old) {
      onMap(v);
      var cap = v.capacity_m3 !== undefined ? v.capacity_m3 : old && Number(old.capacity_m3);
      var cur = v.current_m3 !== undefined ? v.current_m3 : old && Number(old.current_m3);
      if (cap > 0 && cur > cap) throw h.fail(400, 'The reserve cannot exceed the capacity');
      if (v.status !== 'closed') v.status = sourceStatus(cur, cap, v.status || (old && old.status));
    },
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'name', label: 'Name', required: true },
      { key: 'kind', label: 'Kind', type: 'select', options: ['reservoir', 'well', 'river_intake', 'pond'], required: true },
      { key: 'capacity_m3', label: 'Capacity', type: 'num', unit: 'm³', min: 0, def: 0 }, { key: 'current_m3', label: 'Reserve', type: 'num', unit: 'm³', min: 0, def: 0 },
      { key: 'safe_yield_m3h', label: 'Safe yield', type: 'num', unit: 'm³/h', min: 0, def: 0 }, { key: 'depth_m', label: 'Depth', type: 'num', unit: 'm', min: 0, list: false },
      { key: 'x', label: 'Map X', type: 'int', required: true, list: false, hint: 'Point on the farm photo' }, { key: 'y', label: 'Map Y', type: 'int', required: true, list: false },
      { key: 'status', label: 'Status', type: 'select', options: ['operating', 'low', 'dry', 'closed'], def: 'operating', hint: 'Low / dry follow the reserve' },
      { key: 'notes', label: 'Notes', wide: true, list: false }] },
  { key: 'facilities', table: 'wm_facilities', label: 'Hydraulic facilities', order: 'code',
    validate: async function (v) { onMap(v); },
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'name', label: 'Name', required: true },
      { key: 'kind', label: 'Kind', type: 'select', options: ['sluice', 'gate', 'culvert', 'drain_outlet', 'dyke', 'meter', 'sensor'], required: true },
      { key: 'canal_id', label: 'Canal', type: 'ref', ref: 'canals' },
      { key: 'x', label: 'Map X', type: 'int', required: true, list: false }, { key: 'y', label: 'Map Y', type: 'int', required: true, list: false },
      { key: 'status', label: 'Status', type: 'select', options: ['ok', 'fault', 'maintenance'], def: 'ok' }, { key: 'notes', label: 'Notes', wide: true }] },
  { key: 'allocations', table: 'wm_allocations', label: 'Water allocation', order: 'alloc_date DESC, id DESC', dateCol: 'alloc_date',
    validate: async function (v, old, ctx, q) {
      var src = v.source_id || (old && old.source_id);
      var s = (await q('SELECT name, status, current_m3 FROM wm_sources WHERE id = ?', [src]))[0];
      if (!old && ['dry', 'closed'].indexOf(s.status) >= 0) throw h.fail(409, s.name + ' is ' + s.status + '; allocate from another source', { warning: true });
      var day = v.alloc_date || (old && old.alloc_date);
      if (v.actual_m3 !== undefined && v.actual_m3 !== null && String(day).slice(0, 10) > today()) throw h.fail(400, 'The delivered volume is recorded after the day');
      var planned = v.planned_m3 !== undefined ? v.planned_m3 : Number(old.planned_m3);
      var other = (await q('SELECT COALESCE(SUM(planned_m3), 0) AS m FROM wm_allocations WHERE source_id = ? AND alloc_date = ? AND id <> ?', [src, day, old ? old.id : 0]))[0].m;
      if (!old && planned + Number(other) > Number(s.current_m3)) throw h.fail(409, 'Allocations of ' + s.name + ' on ' + String(day).slice(0, 10) + ' would exceed its reserve (' + Math.round(s.current_m3) + ' m³)', { warning: true });
      var f = v.field_id || (old && old.field_id);
      var dep = v.department_id || (old && old.department_id);
      if (f) {
        var fd = (await q('SELECT department_id FROM fields WHERE id = ?', [f]))[0];
        var team = (await q('SELECT id, parent_id FROM departments WHERE id = ?', [fd.department_id]))[0];
        if (dep !== fd.department_id && dep !== team.parent_id) throw h.fail(400, 'The field belongs to another unit');
      }
    },
    columns: [
      { key: 'alloc_date', label: 'Date', type: 'date', required: true }, { key: 'source_id', label: 'Source', type: 'ref', ref: 'water_sources', required: true },
      { key: 'department_id', label: 'Unit', type: 'ref', ref: 'departments', required: true }, { key: 'field_id', label: 'Field', type: 'ref', ref: 'fields' },
      { key: 'planned_m3', label: 'Allocated', type: 'num', unit: 'm³', min: 1, required: true }, { key: 'actual_m3', label: 'Delivered', type: 'num', unit: 'm³', min: 0 },
      { key: 'notes', label: 'Notes' }] },
  { key: 'schedules', table: 'wm_schedules', label: 'Irrigation schedules', order: "FIELD(status, 'active', 'planned', 'done'), start_date",
    validate: async function (v, old) {
      var s = v.start_date || (old && String(old.start_date).slice(0, 10)), e = v.end_date || (old && String(old.end_date).slice(0, 10));
      if (s && e && e < s) throw h.fail(400, 'The schedule ends before it starts');
      if (v.status === 'done' && e > today()) throw h.fail(400, 'A schedule is done after its end date');
    },
    columns: [
      { key: 'field_id', label: 'Field', type: 'ref', ref: 'fields', required: true },
      { key: 'start_date', label: 'From', type: 'date', required: true }, { key: 'end_date', label: 'To', type: 'date', required: true },
      { key: 'depth_mm', label: 'Depth', type: 'num', unit: 'mm', min: 1, max: 300, required: true }, { key: 'interval_days', label: 'Every', type: 'int', unit: 'days', min: 1, max: 60, def: 7 },
      { key: 'method', label: 'Method', type: 'select', options: ['flooding', 'furrow', 'sprinkler'], def: 'flooding' },
      { key: 'source_id', label: 'Source', type: 'ref', ref: 'water_sources' },
      { key: 'status', label: 'Status', type: 'select', options: ['planned', 'active', 'done'], def: 'planned' }, { key: 'notes', label: 'Notes', list: false }] },
  // a metered withdrawal lowers the source reserve (WM-002 / WM-011)
  { key: 'consumption', table: 'wm_consumption', label: 'Water consumption', order: 'reading_date DESC, id DESC', dateCol: 'reading_date', remove: false,
    validate: async function (v, old) {
      if (v.reading_date && v.reading_date > today()) throw h.fail(400, 'Readings are taken today or earlier');
      if (!old && !v.source_id && !v.pump_id) throw h.fail(400, 'Give the source or the pump');
    },
    after: async function (q, row, old) {
      var prevSrc = old && old.source_id, prevVol = old ? Number(old.volume_m3) : 0;
      if (prevSrc) await q('UPDATE wm_sources SET current_m3 = LEAST(capacity_m3, current_m3 + ?) WHERE id = ?', [prevVol, prevSrc]);
      if (row.source_id) {
        await q('UPDATE wm_sources SET current_m3 = GREATEST(0, current_m3 - ?) WHERE id = ?', [Number(row.volume_m3), row.source_id]);
        var s = (await q('SELECT current_m3, capacity_m3, status FROM wm_sources WHERE id = ?', [row.source_id]))[0];
        await q('UPDATE wm_sources SET status = ? WHERE id = ?', [sourceStatus(Number(s.current_m3), Number(s.capacity_m3), s.status), row.source_id]);
      }
    },
    columns: [
      { key: 'reading_date', label: 'Date', type: 'date', required: true }, { key: 'source_id', label: 'Source', type: 'ref', ref: 'water_sources' },
      { key: 'pump_id', label: 'Pump', type: 'ref', ref: 'pumps' }, { key: 'volume_m3', label: 'Volume', type: 'num', unit: 'm³', min: 0, required: true },
      { key: 'energy_kwh', label: 'Energy', type: 'num', unit: 'kWh', min: 0 },
      { key: 'method', label: 'Method', type: 'select', options: ['meter', 'pump_hours', 'estimate'], def: 'meter' }] },
  { key: 'flood', table: 'wm_flood_records', label: 'Flood control', order: 'record_date DESC', dateCol: 'record_date',
    validate: async function (v, old) {
      var lvl = v.water_level_m !== undefined ? v.water_level_m : old && Number(old.water_level_m);
      var warn = v.warning_level_m !== undefined ? v.warning_level_m : old && Number(old.warning_level_m);
      v.risk = lvl >= warn ? 'high' : lvl >= warn * 0.85 ? 'medium' : 'low';
      if (v.risk === 'high' && !(v.measures || (old && old.measures))) throw h.fail(400, 'The level is at or above the warning level: record the measures taken');
    },
    after: async function (q, row, old) {
      if (row.risk === 'high' && (!old || old.risk !== 'high')) {
        await bus.emit(q, 'erp.flood.warning', { id: row.id, location: row.location, water_level_m: Number(row.water_level_m), warning_level_m: Number(row.warning_level_m),
          text: 'Flood warning at ' + row.location + ': ' + row.water_level_m + ' m' }, { ref_id: row.id });
      }
    },
    columns: [
      { key: 'record_date', label: 'Date', type: 'date', required: true }, { key: 'location', label: 'Location', required: true },
      { key: 'water_level_m', label: 'Level', type: 'num', unit: 'm', required: true }, { key: 'warning_level_m', label: 'Warning level', type: 'num', unit: 'm', required: true },
      { key: 'rainfall_mm', label: 'Rainfall', type: 'num', unit: 'mm', min: 0 }, { key: 'risk', label: 'Risk', form: false },
      { key: 'measures', label: 'Measures', wide: true }] },
  { key: 'maintenance', table: 'wm_maintenance', label: 'Water asset maintenance', order: "FIELD(status, 'planned', 'done'), planned_date", dateCol: 'planned_date',
    locked: function (r) { return r.status === 'done' ? 'Completed maintenance is history' : null; },
    validate: async function (v) {
      if (v.status === 'done') {
        if (!v.done_date) v.done_date = today();
        if (v.done_date > today()) throw h.fail(400, 'Done date: today or earlier');
      } else if (v.done_date) throw h.fail(400, 'Set the status to done when recording the done date');
    },
    // the cost of completed maintenance is paid (FI)
    after: async function (q, row, old, ctx) {
      if (row.status === 'done' && (!old || old.status !== 'done') && Number(row.cost) > 0) {
        await finance.post(q, { date: row.done_date, kind: 'expense', category: 'maintenance', amount: row.cost, department_id: 10, ref_type: 'water_maintenance', ref_id: row.id,
          description: row.kind + ': ' + row.asset_name, user_id: ctx.user.id });
      }
    },
    columns: [
      { key: 'asset_kind', label: 'Asset kind', type: 'select', options: ['source', 'pump', 'canal', 'facility'], required: true },
      { key: 'asset_name', label: 'Asset', required: true }, { key: 'kind', label: 'Work', type: 'select', options: ['dredging', 'repair', 'inspection', 'cleaning'], required: true },
      { key: 'planned_date', label: 'Planned', type: 'date', required: true }, { key: 'done_date', label: 'Done', type: 'date' },
      { key: 'cost', label: 'Cost', type: 'money', min: 0, def: 0 }, { key: 'status', label: 'Status', type: 'select', options: ['planned', 'done'], def: 'planned' },
      { key: 'notes', label: 'Notes', wide: true, list: false }] }
];
router.use(registers.router('wm', REGS));

// ------------------------------------------------------------------ requirement vs supply vs use (WM-006 .. WM-012)
// The requirement is the irrigation norm of the approved annual plan's crop lines (falls back to the current fields).
async function fieldNeeds(year) {
  var plan = await db.one("SELECT id FROM pl_plans WHERE plan_level = 'annual' AND year = ? AND status IN ('approved', 'closed') ORDER BY version DESC LIMIT 1", [year]);
  var lines = plan
    ? await db.query('SELECT l.field_id, l.crop, l.area_ha FROM pl_crop_lines l WHERE l.plan_id = ? AND l.field_id IS NOT NULL', [plan.id])
    : await db.query('SELECT id AS field_id, crop, area_ha FROM fields');
  var norms = db.num(await db.query('SELECT crop, month, irrigation_mm FROM pl_water_norms'), ['month', 'irrigation_mm']);
  return { plan_id: plan ? plan.id : null, lines: db.num(lines, ['area_ha']), norms: norms };
}
async function balance(year) {
  var n = await fieldNeeds(year);
  var supply = await planning.waterSupply();
  var area = {};
  n.lines.forEach(function (l) { area[l.crop] = (area[l.crop] || 0) + l.area_ha; });
  var alloc = {}, used = {};
  db.num(await db.query('SELECT MONTH(alloc_date) AS m, SUM(planned_m3) AS planned, SUM(COALESCE(actual_m3, 0)) AS delivered FROM wm_allocations WHERE YEAR(alloc_date) = ? GROUP BY m', [year]),
    ['m', 'planned', 'delivered']).forEach(function (r) { alloc[r.m] = r; });
  db.num(await db.query('SELECT MONTH(reading_date) AS m, SUM(volume_m3) AS v, SUM(energy_kwh) AS kwh FROM wm_consumption WHERE YEAR(reading_date) = ? GROUP BY m', [year]),
    ['m', 'v', 'kwh']).forEach(function (r) { used[r.m] = r; });
  var months = supply.months.map(function (s) {
    var need = n.norms.filter(function (x) { return x.month === s.month; }).reduce(function (a, x) { return a + (area[x.crop] || 0) * x.irrigation_mm * 10; }, 0);
    var a = alloc[s.month] || {}, u = used[s.month] || {};
    return { month: s.month, required_m3: Math.round(need), available_m3: s.available_m3, allocated_m3: Math.round(a.planned || 0), delivered_m3: Math.round(a.delivered || 0),
      consumed_m3: Math.round(u.v || 0), energy_kwh: Math.round(u.kwh || 0), balance_m3: Math.round(s.available_m3 - need),
      utilisation_pct: s.available_m3 ? r1(100 * need / s.available_m3) : null };
  });
  return { year: year, plan_id: n.plan_id, pump_flow_m3h: supply.pump_flow_m3h, hours_per_day: supply.hours_per_day, months: months,
    totals: ['required_m3', 'available_m3', 'allocated_m3', 'delivered_m3', 'consumed_m3', 'energy_kwh'].reduce(function (o, k) {
      o[k] = months.reduce(function (a, m) { return a + m[k]; }, 0); return o;
    }, {}) };
}
router.get('/balance', h.wrap(async function (req, res) { res.json(await balance(Number(req.query.year) || new Date().getFullYear())); }));

// field water status for the month: requirement, latest sensor reading, schedule and allocation (WM-008, WM-013)
async function fieldStatus(day) {
  var year = Number(day.slice(0, 4)), month = Number(day.slice(5, 7));
  var n = await fieldNeeds(year);
  var mm = {};
  n.norms.filter(function (x) { return x.month === month; }).forEach(function (x) { mm[x.crop] = x.irrigation_mm; });
  var fields = db.num(await db.query('SELECT f.id, f.soil_no, f.crop, f.area_ha, f.x, f.y, f.w, f.h, f.department_id, d.name AS department_name, ' +
    '(SELECT CONCAT(r.water_level_cm, \'|\', r.moisture_pct, \'|\', r.measured_at) FROM soil_readings r WHERE r.field_id = f.id ORDER BY r.measured_at DESC LIMIT 1) AS reading ' +
    'FROM fields f JOIN departments d ON d.id = f.department_id ORDER BY f.id'), ['area_ha']);
  var sched = {};
  (await db.query("SELECT * FROM wm_schedules WHERE status <> 'done' AND start_date <= ? AND end_date >= ?", [day, day])).forEach(function (s) { sched[s.field_id] = s; });
  var alloc = {};
  db.num(await db.query('SELECT field_id, SUM(planned_m3) AS planned, SUM(COALESCE(actual_m3, 0)) AS delivered FROM wm_allocations WHERE field_id IS NOT NULL AND YEAR(alloc_date) = ? AND MONTH(alloc_date) = ? GROUP BY field_id',
    [year, month]), ['planned', 'delivered']).forEach(function (a) { alloc[a.field_id] = a; });
  return fields.map(function (f) {
    var p = f.reading ? f.reading.split('|') : null;
    var need = Math.round((mm[f.crop] || 0) * 10 * f.area_ha);
    var a = alloc[f.id] || { planned: 0, delivered: 0 };
    var r = { id: f.id, soil_no: f.soil_no, crop: f.crop, area_ha: f.area_ha, x: f.x, y: f.y, w: f.w, h: f.h, department_name: f.department_name,
      required_m3: need, allocated_m3: Math.round(a.planned), delivered_m3: Math.round(a.delivered),
      water_level_cm: p ? Number(p[0]) : null, moisture_pct: p ? Number(p[1]) : null, measured_at: p ? p[2] : null, schedule: sched[f.id] || null };
    r.coverage_pct = need ? r1(r.allocated_m3 / need * 100) : null;
    r.state = !need ? 'no_need' : r.moisture_pct !== null && r.moisture_pct < (f.crop === 'rice' ? 35 : 18) ? 'dry' : r.coverage_pct < 50 ? 'short' : 'ok';
    return r;
  });
}
router.get('/fields', h.wrap(async function (req, res) { res.json(await fieldStatus(req.query.date || today())); }));

// everything the farm photo shows for water (WM-003 / WM-004 / WM-013)
router.get('/map', h.wrap(async function (req, res) {
  res.json({
    sources: db.num(await db.query('SELECT * FROM wm_sources ORDER BY code'), ['capacity_m3', 'current_m3', 'safe_yield_m3h']),
    pumps: db.num(await db.query('SELECT * FROM irrigation_pumps ORDER BY id'), ['flow_m3h', 'power_kw']),
    canals: db.num(await db.query('SELECT * FROM irrigation_canals ORDER BY id'), ['capacity_m3h']).map(function (c) {
      c.points = String(c.points).split(';').filter(Boolean).map(function (p) { return p.split(',').map(Number); }); return c;
    }),
    facilities: await db.query('SELECT f.*, c.name AS canal_name FROM wm_facilities f LEFT JOIN irrigation_canals c ON c.id = f.canal_id ORDER BY f.code'),
    fields: await fieldStatus(today())
  });
}));

// a level survey of a source: sets the reserve and its status (WM-002)
router.post('/sources/:id/level', h.wrap(async function (req, res) {
  var s = await db.one('SELECT * FROM wm_sources WHERE id = ?', [req.params.id]);
  if (!s) throw h.fail(404, 'Source not found');
  var cur = Number((req.body || {}).current_m3);
  if (!(cur >= 0)) throw h.fail(400, 'Give the measured reserve in m³');
  if (Number(s.capacity_m3) > 0 && cur > Number(s.capacity_m3)) throw h.fail(400, 'The reserve cannot exceed the capacity (' + Math.round(s.capacity_m3) + ' m³)');
  var st = sourceStatus(cur, Number(s.capacity_m3), s.status);
  await db.transaction(async function (q) {
    await q('UPDATE wm_sources SET current_m3 = ?, status = ? WHERE id = ?', [cur, st, s.id]);
    if (st !== s.status && st !== 'operating') {
      await bus.emit(q, 'erp.water.low', { source_id: s.id, name: s.name, status: st, from: s.status, current_m3: cur, text: s.name + ' is ' + st }, { ref_id: s.id, user_id: req.user.id });
    }
  });
  res.json(await db.one('SELECT * FROM wm_sources WHERE id = ?', [s.id]));
}));

router.get('/overview', h.wrap(async function (req, res) {
  var year = new Date().getFullYear(), month = new Date().getMonth() + 1;
  var b = await balance(year);
  var sources = db.num(await db.query('SELECT * FROM wm_sources ORDER BY code'), ['capacity_m3', 'current_m3', 'safe_yield_m3h']);
  var pumps = await db.query('SELECT status, COUNT(*) AS n FROM irrigation_pumps GROUP BY status');
  var faults = await db.query("SELECT * FROM wm_facilities WHERE status <> 'ok' ORDER BY code");
  var flood = await db.query('SELECT * FROM wm_flood_records ORDER BY record_date DESC LIMIT 5');
  var maint = await db.query("SELECT * FROM wm_maintenance WHERE status = 'planned' ORDER BY planned_date LIMIT 8");
  var cons = db.num(await db.query('SELECT reading_date AS date, SUM(volume_m3) AS m3 FROM wm_consumption WHERE reading_date >= ? GROUP BY reading_date ORDER BY reading_date',
    [dates.ymd(dates.addDays(new Date(), -29))]), ['m3']);
  var cap = sources.reduce(function (a, s) { return a + s.capacity_m3; }, 0), cur = sources.reduce(function (a, s) { return a + s.current_m3; }, 0);
  var m = b.months[month - 1];
  res.json({ kpi: { sources: sources.length, reserve_m3: Math.round(cur), reserve_pct: cap ? r1(cur / cap * 100) : null,
    pumps_running: Number((pumps.filter(function (p) { return p.status === 'running'; })[0] || { n: 0 }).n), pumps_fault: Number((pumps.filter(function (p) { return p.status === 'fault'; })[0] || { n: 0 }).n),
    month_required_m3: m.required_m3, month_available_m3: m.available_m3, consumed_30d_m3: Math.round(cons.reduce(function (a, c) { return a + c.m3; }, 0)),
    flood_risk: flood.length ? flood[0].risk : 'low', facility_faults: faults.length },
  sources: sources, balance: b, faults: faults, flood: flood, maintenance: maint, consumption: cons });
}));

module.exports = router;
router.balance = balance;
