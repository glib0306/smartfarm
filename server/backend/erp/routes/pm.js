// ERP product management (SRS 3.10, PM-001 .. PM-013): yield estimation, expected production, harvest records with
// weighing tickets, acceptance into storage (seed batches or grain), processing, storage, dispatch / distribution,
// expected against actual yield and product traceability. Mounted at /api/erp/pm, permission `erp_pm`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var dates = require('../../core/dates');
var settings = require('../../core/settings');
var registers = require('../../core/registers');
var stock = require('../lib/stock');
var finance = require('../lib/finance');
var bus = require('../../core/events');
var sfm = require('./sfm');

router.use(auth.requireMenu('erp_pm'));

var NEXT_GEN = { breeder: 'foundation', foundation: 'registered', registered: 'certified', certified: 'commercial', commercial: 'commercial' };
var PURPOSES = ['sale', 'state_delivery', 'seed_supply', 'internal'];

function r1(v) { return Math.round(Number(v || 0) * 10) / 10; }
function r2(v) { return Math.round(Number(v || 0) * 100) / 100; }
function today() { return dates.today(); }

var REGS = [
  { key: 'harvests', table: 'pm_harvests', label: 'Harvest records', order: 'harvest_date DESC, id DESC', number: { col: 'harvest_no', prefix: 'HV', dateCol: 'harvest_date' },
    dateCol: 'harvest_date', remove: false,
    locked: function (r) { return r.status !== 'weighing' ? 'The harvest is ' + r.status + '; its record is closed' : null; },
    validate: async function (v, old, ctx, q) {
      var fid = v.field_id || (old && old.field_id);
      var f = (await q('SELECT id, crop, cultivar_id, area_ha FROM fields WHERE id = ?', [fid]))[0];
      if (v.area_ha !== undefined && v.area_ha > Number(f.area_ha) + 0.01) throw h.fail(400, 'The harvested area exceeds the field (' + f.area_ha + ' ha)');
      if (v.harvest_date && v.harvest_date > today()) throw h.fail(400, 'Harvest date: today or earlier');
      if (!old) { v.crop = f.crop; v.cultivar_id = f.cultivar_id; v.status = 'weighing'; }
    },
    columns: [
      { key: 'harvest_no', label: 'Number' }, { key: 'field_id', label: 'Field', type: 'ref', ref: 'fields', required: true },
      { key: 'cultivar_id', label: 'Variety', type: 'ref', ref: 'cultivars', form: false },
      { key: 'harvest_date', label: 'Harvest date', type: 'date', required: true },
      { key: 'area_ha', label: 'Area', type: 'num', unit: 'ha', min: 0.01, required: true },
      { key: 'moisture_pct', label: 'Grain moisture %', type: 'num', min: 5, max: 40 },
      { key: 'gross_kg', label: 'Weighed kg', type: 'num', form: false }, { key: 'net_kg', label: 'Net kg (std. moisture)', type: 'num', form: false },
      { key: 'status', label: 'Status', type: 'select', options: ['weighing', 'accepted', 'rejected'], form: false },
      { key: 'batch_id', label: 'Seed batch', type: 'ref', ref: 'batches', form: false },
      { key: 'notes', label: 'Notes', type: 'textarea', list: false }] },
  { key: 'dispatches', table: 'pm_dispatches', label: 'Dispatches', order: 'dispatch_date DESC, id DESC', create: false, edit: false, remove: false, dateCol: 'dispatch_date',
    columns: [
      { key: 'dispatch_no', label: 'Number' }, { key: 'dispatch_date', label: 'Date', type: 'date' }, { key: 'customer', label: 'Customer' },
      { key: 'purpose', label: 'Purpose', type: 'select', options: PURPOSES }, { key: 'material_id', label: 'Product', type: 'ref', ref: 'materials' },
      { key: 'batch_id', label: 'Batch', type: 'ref', ref: 'batches' }, { key: 'warehouse_id', label: 'From', type: 'ref', ref: 'warehouses' },
      { key: 'qty', label: 'Quantity', type: 'num' }, { key: 'unit_price', label: 'Price', type: 'money' }] },
  { key: 'processing', table: 'pm_processing', label: 'Product processing', order: 'proc_date DESC, id DESC', create: false, edit: false, remove: false, dateCol: 'proc_date',
    columns: [
      { key: 'proc_no', label: 'Number' }, { key: 'proc_date', label: 'Date', type: 'date' },
      { key: 'input_material_id', label: 'Input', type: 'ref', ref: 'materials' }, { key: 'input_qty', label: 'Input qty', type: 'num' },
      { key: 'output_material_id', label: 'Output', type: 'ref', ref: 'materials' }, { key: 'output_qty', label: 'Output qty', type: 'num' },
      { key: 'warehouse_id', label: 'Warehouse', type: 'ref', ref: 'warehouses' }, { key: 'notes', label: 'Notes' }] }
];
// distribution of the harvest: state delivery, seed and feed reserves, members' share in kind, expanded reproduction
var DIST = ['state_delivery', 'seed_reserve', 'feed', 'members_share', 'reproduction', 'reserve', 'other'];
async function harvested(q, crop, year) {
  var r = (await q("SELECT COALESCE(SUM(net_kg), 0) / 1000 AS t FROM pm_harvests WHERE crop = ? AND YEAR(harvest_date) = ? AND status <> 'rejected'", [crop, year]))[0];
  return Number(r.t);
}
REGS.push(
  { key: 'distributions', table: 'pm_distributions', label: 'Distribution', order: 'dist_date DESC, id DESC', dateCol: 'dist_date',
    number: { col: 'dist_no', prefix: 'DS', dateCol: 'dist_date' },
    validate: async function (v, old, ctx, q) {
      var day = v.dist_date || (old && String(old.dist_date).slice(0, 10));
      if (day > today()) throw h.fail(400, 'Date: today or earlier');
      var crop = v.crop || (old && old.crop), year = v.harvest_year || (old && old.harvest_year);
      if (Number(String(day).slice(0, 4)) < year) throw h.fail(400, 'A harvest is distributed in its year or later');
      var qty = v.qty_t !== undefined ? v.qty_t : Number(old.qty_t);
      var have = await harvested(q, crop, year);
      var other = Number((await q('SELECT COALESCE(SUM(qty_t), 0) AS t FROM pm_distributions WHERE crop = ? AND harvest_year = ? AND id <> ?', [crop, year, old ? old.id : 0]))[0].t);
      if (other + qty > have + 0.0005) throw h.fail(409, 'Only ' + Math.round((have - other) * 1000) / 1000 + ' t of the ' + year + ' ' + crop + ' harvest (' + Math.round(have * 1000) / 1000 + ' t net) remain to distribute', { warning: true });
      var cat = v.category || (old && old.category);
      var hh = v.household_id !== undefined ? v.household_id : old && old.household_id;
      if (cat === 'members_share' && !hh) throw h.fail(400, "The members' share in kind names the household");
    },
    columns: [
      { key: 'dist_no', label: 'Number' }, { key: 'dist_date', label: 'Date', type: 'date', required: true },
      { key: 'crop', label: 'Crop', type: 'select', options: ['rice', 'wheat'], required: true }, { key: 'harvest_year', label: 'Harvest year', type: 'int', min: 2000, max: 2100, required: true },
      { key: 'category', label: 'Category', type: 'select', options: DIST, required: true },
      { key: 'department_id', label: 'Unit', type: 'ref', ref: 'departments' }, { key: 'household_id', label: 'Household', type: 'ref', ref: 'households' },
      { key: 'qty_t', label: 'Quantity', type: 'num', unit: 't', min: 0.001, required: true }, { key: 'value', label: 'Value', type: 'money', min: 0, def: 0 },
      { key: 'notes', label: 'Notes', list: false, wide: true, maxLength: 255 }] }
);

// the harvest balance of a year: net harvest per crop against what has been distributed, by category
router.get('/distribution', h.wrap(async function (req, res) {
  var year = Number(req.query.year) || new Date().getFullYear();
  var crops = await db.query("SELECT crop, SUM(net_kg) / 1000 AS harvested_t, SUM(area_ha) AS area_ha FROM pm_harvests WHERE YEAR(harvest_date) = ? AND status <> 'rejected' GROUP BY crop ORDER BY crop", [year]);
  var rows = db.num(await db.query('SELECT crop, category, SUM(qty_t) AS qty_t, SUM(value) AS value, COUNT(*) AS n FROM pm_distributions WHERE harvest_year = ? GROUP BY crop, category', [year]), ['qty_t', 'value', 'n']);
  var out = crops.map(function (c) {
    var h0 = Math.round(Number(c.harvested_t) * 1000) / 1000, by = {};
    DIST.forEach(function (k) { by[k] = 0; });
    rows.filter(function (r) { return r.crop === c.crop; }).forEach(function (r) { by[r.category] = Math.round(r.qty_t * 1000) / 1000; });
    var dist = DIST.reduce(function (a, k) { return a + by[k]; }, 0);
    return { crop: c.crop, area_ha: Number(c.area_ha), harvested_t: h0, distributed_t: Math.round(dist * 1000) / 1000, remaining_t: Math.round((h0 - dist) * 1000) / 1000,
      pct: h0 ? Math.round(dist / h0 * 1000) / 10 : 0, by: by };
  });
  var households = db.num(await db.query("SELECT d.household_id, hh.household_no, hh.head_name, SUM(d.qty_t) AS qty_t FROM pm_distributions d JOIN hr_households hh ON hh.id = d.household_id " +
    "WHERE d.harvest_year = ? AND d.category = 'members_share' GROUP BY d.household_id ORDER BY hh.household_no", [year]), ['qty_t']);
  res.json({ year: year, categories: DIST, crops: out, households: households });
}));
router.use(registers.router('pm', REGS));

// ------------------------------------------------------------------ yield: estimate, expected, actual (PM-001, PM-002, PM-003, PM-012)
async function yields(year) {
  var plan = await db.one("SELECT id, plan_no, version FROM pl_plans WHERE plan_level = 'annual' AND year = ? AND status IN ('approved', 'closed') ORDER BY version DESC LIMIT 1", [year]);
  var lines = plan ? db.num(await db.query('SELECT field_id, cultivar_id, area_ha, target_yield_t_ha FROM pl_crop_lines WHERE plan_id = ? AND field_id IS NOT NULL', [plan.id]),
    ['area_ha', 'target_yield_t_ha']) : [];
  var planned = {};
  lines.forEach(function (l) { planned[l.field_id] = l; });
  var est = {};
  db.num(await db.query('SELECT h.* FROM harvest_conditions h JOIN (SELECT field_id, MAX(assessed_on) AS d FROM harvest_conditions GROUP BY field_id) x ' +
    'ON x.field_id = h.field_id AND x.d = h.assessed_on'), ['expected_yield_t_ha', 'harvested_pct', 'maturity_pct']).forEach(function (r) { est[r.field_id] = r; });
  var act = {};
  db.num(await db.query("SELECT field_id, SUM(area_ha) AS area, SUM(net_kg) AS kg, MAX(harvest_date) AS last FROM pm_harvests WHERE status <> 'rejected' AND YEAR(harvest_date) = ? GROUP BY field_id",
    [year]), ['area', 'kg']).forEach(function (r) { act[r.field_id] = r; });
  var fields = db.num(await db.query('SELECT f.id, f.soil_no, f.crop, f.area_ha, f.cultivar_id, c.name AS cultivar_name, c.color, d.name AS department_name ' +
    'FROM fields f JOIN cultivars c ON c.id = f.cultivar_id LEFT JOIN departments d ON d.id = f.department_id ORDER BY f.id'), ['area_ha']);
  var rows = fields.map(function (f) {
    var p = planned[f.id];
    var e = est[f.id];
    var a = act[f.id];
    var plannedT = p ? p.area_ha * p.target_yield_t_ha : null;
    var estT = e ? e.expected_yield_t_ha * f.area_ha : null;
    var actualT = a ? a.kg / 1000 : 0;
    return { field_id: f.id, soil_no: f.soil_no, crop: f.crop, cultivar_name: f.cultivar_name, color: f.color, department_name: f.department_name, area_ha: f.area_ha,
      target_t_ha: p ? p.target_yield_t_ha : null, planned_t: plannedT === null ? null : r1(plannedT),
      estimate_t_ha: e ? e.expected_yield_t_ha : null, estimate_t: estT === null ? null : r1(estT), readiness: e ? e.readiness : null,
      harvested_ha: a ? r2(a.area) : 0, actual_t: r1(actualT), actual_t_ha: a && a.area ? r2(actualT / a.area) : null, last_harvest: a ? a.last : null,
      vs_plan_pct: plannedT && a && a.area ? r1((actualT / a.area) / p.target_yield_t_ha * 100 - 100) : null };
  });
  var byCrop = {};
  rows.forEach(function (r) {
    var k = r.crop + '|' + r.cultivar_name;
    if (!byCrop[k]) byCrop[k] = { crop: r.crop, cultivar_name: r.cultivar_name, color: r.color, area_ha: 0, planned_t: 0, estimate_t: 0, actual_t: 0, harvested_ha: 0 };
    var c = byCrop[k];
    c.area_ha += r.area_ha; c.planned_t += r.planned_t || 0; c.estimate_t += r.estimate_t || 0; c.actual_t += r.actual_t; c.harvested_ha += r.harvested_ha;
  });
  return { year: year, plan: plan, fields: rows, by_variety: Object.keys(byCrop).map(function (k) {
    var c = byCrop[k]; ['area_ha', 'planned_t', 'estimate_t', 'actual_t', 'harvested_ha'].forEach(function (x) { c[x] = r1(c[x]); }); return c; }) };
}
router.get('/yields', h.wrap(async function (req, res) { res.json(await yields(Number(req.query.year) || new Date().getFullYear())); }));

// ------------------------------------------------------------------ overview
router.get('/overview', h.wrap(async function (req, res) {
  var year = new Date().getFullYear();
  var y = await yields(year);
  var hv = db.num(await db.query("SELECT status, COUNT(*) AS n, SUM(net_kg) AS kg FROM pm_harvests WHERE YEAR(harvest_date) = ? GROUP BY status", [year]), ['n', 'kg']);
  var disp = db.num(await db.query("SELECT purpose, SUM(qty) AS qty, SUM(qty * unit_price) AS value FROM pm_dispatches WHERE YEAR(dispatch_date) = ? GROUP BY purpose", [year]), ['qty', 'value']);
  var products = (await stock.levels({})).filter(function (s) { return ['seed', 'product', 'feed'].indexOf(s.category) >= 0; });
  var sum = function (k) { return r1(y.fields.reduce(function (a, r) { return a + (r[k] || 0); }, 0)); };
  res.json({ year: year, kpi: { planned_t: sum('planned_t'), estimate_t: sum('estimate_t'), actual_t: sum('actual_t'), harvested_ha: sum('harvested_ha'),
    area_ha: sum('area_ha'), waiting: (hv.filter(function (r) { return r.status === 'weighing'; })[0] || { n: 0 }).n,
    dispatched_value: r2(disp.reduce(function (a, d) { return a + d.value; }, 0)) },
  by_variety: y.by_variety, harvests: hv, dispatches: disp, products: products });
}));

// ------------------------------------------------------------------ weighing and acceptance (PM-004, PM-005)
async function harvest(id) {
  var x = await db.one('SELECT h.*, f.soil_no, c.name AS cultivar_name, w.code AS warehouse_code, b.batch_no, u.full_name AS accepted_by_name FROM pm_harvests h ' +
    'JOIN fields f ON f.id = h.field_id JOIN cultivars c ON c.id = h.cultivar_id LEFT JOIN sfm_warehouses w ON w.id = h.warehouse_id ' +
    'LEFT JOIN sfm_seed_batches b ON b.id = h.batch_id LEFT JOIN users u ON u.id = h.accepted_by WHERE h.id = ?', [id]);
  if (!x) throw h.fail(404, 'Harvest record not found');
  x = db.num([x], ['area_ha', 'moisture_pct', 'gross_kg', 'net_kg'])[0];
  x.weighings = db.num(await db.query('SELECT w.*, u.full_name FROM pm_weighings w LEFT JOIN users u ON u.id = w.user_id WHERE w.harvest_id = ? ORDER BY w.weighed_at, w.id', [id]),
    ['gross_kg', 'tare_kg', 'net_kg']);
  x.yield_t_ha = x.area_ha ? r2(x.net_kg / 1000 / x.area_ha) : null;
  x.parent_options = await db.query("SELECT id, batch_no, generation FROM sfm_seed_batches WHERE cultivar_id = ? AND status IN ('certified', 'released', 'exhausted') ORDER BY produced_on DESC LIMIT 10", [x.cultivar_id]);
  return x;
}
router.get('/harvests/:id', h.wrap(async function (req, res) { res.json(await harvest(req.params.id)); }));

async function recompute(q, id) {
  var std = await settings.num('pm.standard_moisture', 14);
  var hv = (await q('SELECT moisture_pct FROM pm_harvests WHERE id = ?', [id]))[0];
  var g = Number((await q('SELECT COALESCE(SUM(net_kg), 0) AS s FROM pm_weighings WHERE harvest_id = ?', [id]))[0].s);
  var m = hv.moisture_pct === null ? std : Number(hv.moisture_pct);
  var net = m > std ? g * (100 - m) / (100 - std) : g; // shrink to standard moisture
  await q('UPDATE pm_harvests SET gross_kg = ?, net_kg = ? WHERE id = ?', [r1(g), r1(net), id]);
}

router.post('/harvests/:id/weighings', h.wrap(async function (req, res) {
  var x = await harvest(req.params.id);
  if (x.status !== 'weighing') throw h.fail(409, 'The harvest is ' + x.status + '; no more weighing', { warning: true });
  var b = req.body || {};
  var gross = Number(b.gross_kg);
  var tare = Number(b.tare_kg);
  if (!(gross > 0) || !(tare >= 0) || tare >= gross) throw h.fail(400, 'Gross weight must exceed the tare');
  if (gross - tare > 40000) throw h.fail(400, 'One ticket above 40 t: check the scale reading');
  await db.transaction(async function (q) {
    var no = await registers.nextNo(q, 'pm_weighings', 'ticket_no', 'WT', today());
    await q('INSERT INTO pm_weighings (harvest_id, ticket_no, weighed_at, vehicle, gross_kg, tare_kg, net_kg, user_id) VALUES (?, ?, NOW(), ?, ?, ?, ?, ?)',
      [x.id, no, b.vehicle || null, gross, tare, r1(gross - tare), req.user.id]);
    await recompute(q, x.id);
  });
  res.json(await harvest(x.id));
}));

// accept: as seed (a new seed batch, generation after the parent) or as grain (product), into a warehouse
router.post('/harvests/:id/accept', h.wrap(async function (req, res) {
  var x = await harvest(req.params.id);
  if (x.status !== 'weighing') throw h.fail(409, 'The harvest is already ' + x.status, { warning: true });
  if (!(x.net_kg > 0)) throw h.fail(409, 'Weigh the harvest first', { warning: true });
  var b = req.body || {};
  var use = b.use === 'grain' ? 'grain' : 'seed';
  if (!b.warehouse_id) throw h.fail(400, 'Choose the store');
  var batchNo = null;
  await db.transaction(async function (q) {
    var mat;
    var batchId = null;
    if (use === 'seed') {
      mat = (await q("SELECT id, unit_price FROM sfm_materials WHERE category = 'seed' AND cultivar_id = ? LIMIT 1", [x.cultivar_id]))[0];
      if (!mat) throw h.fail(409, 'No seed item for this variety in the material register', { warning: true });
      var parent = b.parent_batch_id ? (await q('SELECT id, generation, cultivar_id FROM sfm_seed_batches WHERE id = ?', [b.parent_batch_id]))[0] : null;
      if (b.parent_batch_id && (!parent || parent.cultivar_id !== x.cultivar_id)) throw h.fail(400, 'The parent batch must be of the same variety');
      batchNo = await registers.nextNo(q, 'sfm_seed_batches', 'batch_no', 'SB', x.harvest_date);
      batchId = (await q("INSERT INTO sfm_seed_batches (batch_no, cultivar_id, material_id, generation, origin, field_id, parent_batch_id, harvest_id, produced_on, qty_kg, " +
        "warehouse_id, status, moisture_pct) VALUES (?, ?, ?, ?, 'own', ?, ?, ?, ?, ?, ?, 'harvested', ?)",
      [batchNo, x.cultivar_id, mat.id, parent ? NEXT_GEN[parent.generation] : 'certified', x.field_id, parent ? parent.id : null, x.id, x.harvest_date, x.net_kg,
        b.warehouse_id, x.moisture_pct])).insertId;
    } else {
      mat = (await q("SELECT id, unit_price FROM sfm_materials WHERE category = 'product' AND code = ? LIMIT 1", [x.crop === 'rice' ? 'P-RICE' : 'P-WHEAT']))[0];
      if (!mat) throw h.fail(409, 'No grain product item in the material register', { warning: true });
    }
    await stock.move(q, { date: x.harvest_date, kind: 'receipt', material_id: mat.id, warehouse_id: b.warehouse_id, batch_id: batchId,
      qty: use === 'seed' ? x.net_kg : r2(x.net_kg / 1000), ref_type: 'harvest', ref_id: x.id, notes: x.harvest_no + ' ' + x.soil_no, user_id: req.user.id });
    await q("UPDATE pm_harvests SET status = 'accepted', warehouse_id = ?, batch_id = ?, accepted_by = ?, accepted_at = NOW(), notes = CONCAT(COALESCE(notes, ''), ?) WHERE id = ?",
      [b.warehouse_id, batchId, req.user.id, use === 'grain' ? ' [accepted as grain]' : '', x.id]);
    await bus.emit(q, 'erp.harvest.accepted', { id: x.id, harvest_no: x.harvest_no, use: use, batch_id: batchId || null, batch_no: batchNo || null, warehouse_id: b.warehouse_id,
      text: 'Harvest ' + x.harvest_no + ' accepted' + (batchNo ? ' as seed batch ' + batchNo : ' as grain') }, { ref_id: x.id, user_id: req.user.id });
  });
  res.json(await harvest(x.id));
}));

router.post('/harvests/:id/reject', h.wrap(async function (req, res) {
  var x = await harvest(req.params.id);
  if (x.status !== 'weighing') throw h.fail(409, 'The harvest is already ' + x.status, { warning: true });
  if (!(req.body && req.body.reason)) throw h.fail(400, 'Give the reason');
  await db.query("UPDATE pm_harvests SET status = 'rejected', accepted_by = ?, accepted_at = NOW(), notes = ? WHERE id = ?", [req.user.id, req.body.reason, x.id]);
  res.json(await harvest(x.id));
}));

// ------------------------------------------------------------------ processing (PM-006, PM-008)
router.post('/processing', h.wrap(async function (req, res) {
  var b = req.body || {};
  var inQty = Number(b.input_qty);
  var outQty = Number(b.output_qty);
  if (!(inQty > 0) || !(outQty > 0)) throw h.fail(400, 'Input and output quantities are required');
  if (!b.input_material_id || !b.output_material_id || !b.warehouse_id) throw h.fail(400, 'Input, output and warehouse are required');
  var day = b.date || today();
  var out = await db.transaction(async function (q) {
    var inMat = (await q('SELECT unit_price FROM sfm_materials WHERE id = ?', [b.input_material_id]))[0];
    var no = await registers.nextNo(q, 'pm_processing', 'proc_no', 'PP', day);
    var id = (await q('INSERT INTO pm_processing (proc_no, proc_date, input_material_id, input_batch_id, input_qty, output_material_id, output_qty, warehouse_id, notes, user_id) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [no, day, b.input_material_id, b.input_batch_id || null, inQty, b.output_material_id, outQty, b.warehouse_id, b.notes || null, req.user.id])).insertId;
    await stock.move(q, { date: day, kind: 'issue', material_id: b.input_material_id, batch_id: b.input_batch_id || null, warehouse_id: b.warehouse_id, qty: inQty,
      ref_type: 'processing', ref_id: id, notes: no, user_id: req.user.id });
    // the output carries the value of the input
    await stock.move(q, { date: day, kind: 'receipt', material_id: b.output_material_id, warehouse_id: b.warehouse_id, qty: outQty,
      unit_price: inMat ? r2(Number(inMat.unit_price) * inQty / outQty) : 0, ref_type: 'processing', ref_id: id, notes: no, user_id: req.user.id });
    return { id: id, proc_no: no };
  });
  res.json(out);
}));

// ------------------------------------------------------------------ dispatch / distribution (PM-011, SFM-009)
router.post('/dispatches', h.wrap(async function (req, res) {
  var b = req.body || {};
  if (PURPOSES.indexOf(b.purpose) < 0) throw h.fail(400, 'Purpose: ' + PURPOSES.join(', '));
  if (!b.customer || !String(b.customer).trim()) throw h.fail(400, 'Who receives the goods?');
  var qty = Number(b.qty);
  if (!(qty > 0)) throw h.fail(400, 'Quantity must be greater than zero');
  var day = b.date || today();
  if (day > today()) throw h.fail(400, 'Dispatch date: today or earlier');
  var mat = await db.one('SELECT * FROM sfm_materials WHERE id = ?', [b.material_id]);
  if (!mat) throw h.fail(400, 'Choose the product');
  var batch = b.batch_id ? await db.one('SELECT * FROM sfm_seed_batches WHERE id = ?', [b.batch_id]) : null;
  if (mat.category === 'seed') {
    if (!batch) throw h.fail(400, 'Seed is dispatched by batch');
    if (['certified', 'released'].indexOf(batch.status) < 0 && b.purpose !== 'internal') throw h.fail(409, 'Seed batch ' + batch.batch_no + ' is ' + batch.status + ': only certified seed leaves the farm', { warning: true });
  }
  var price = b.unit_price === undefined || b.unit_price === '' ? Number(mat.unit_price) : Number(b.unit_price);
  if (!(price >= 0 && price < 1e8)) throw h.fail(400, 'Unit price: 0 or more, below 100,000,000');
  var out = await db.transaction(async function (q) {
    var no = await registers.nextNo(q, 'pm_dispatches', 'dispatch_no', 'DN', day);
    var id = (await q('INSERT INTO pm_dispatches (dispatch_no, dispatch_date, customer, purpose, material_id, batch_id, warehouse_id, qty, unit_price, user_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [no, day, b.customer, b.purpose, mat.id, batch ? batch.id : null, b.warehouse_id, qty, price, req.user.id, b.notes || null])).insertId;
    await stock.move(q, { date: day, kind: 'issue', material_id: mat.id, batch_id: batch ? batch.id : null, warehouse_id: b.warehouse_id, qty: qty, unit_price: Number(mat.unit_price),
      ref_type: 'dispatch', ref_id: id, counterparty: b.customer, notes: no, user_id: req.user.id });
    if (batch) {
      var left = await stock.balance(q, mat.id, null, batch.id);
      await q('UPDATE sfm_seed_batches SET status = ? WHERE id = ?', [left <= 0.05 ? 'exhausted' : batch.status === 'certified' ? 'released' : batch.status, batch.id]);
    }
    if (b.purpose !== 'internal' && price > 0) {
      await finance.post(q, { date: day, kind: 'income', category: mat.category === 'seed' ? 'seed_sales' : /grain/i.test(mat.name) ? 'grain_sales' : 'product_sales',
        amount: qty * price, ref_type: 'dispatch', ref_id: id, counterparty: b.customer, description: no + ' ' + mat.name, user_id: req.user.id });
    }
    await bus.emit(q, 'erp.goods.dispatched', { id: id, dispatch_no: no, customer: b.customer, purpose: b.purpose, material_id: mat.id, qty: qty,
      text: 'Dispatch ' + no + ' to ' + b.customer }, { ref_id: id, user_id: req.user.id });
    return { id: id, dispatch_no: no };
  });
  res.json(out);
}));

// ------------------------------------------------------------------ traceability (PM-013)
router.get('/trace/:batchId', h.wrap(async function (req, res) { res.json(await sfm.trace(req.params.batchId)); }));
router.get('/recall', h.wrap(async function (req, res) { res.json(await sfm.recall(req.query)); })); // forward trace (erp/routes/sfm.js)
router.get('/batches', h.wrap(async function (req, res) { res.json(await sfm.batchList("b.status <> 'exhausted'", [])); }));

module.exports = router;
router.yields = yields;
