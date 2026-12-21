// ERP seed and farming materials (SRS 3.7, SFM-001 .. SFM-018): warehouses, materials, seed batches with their full
// life cycle and traceability, stock receipts / issues / transfers, procurement with receiving, seed processing,
// seed requirement planning and material consumption. Mounted at /api/erp/sfm, permission `erp_sfm`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var analytics = require('../lib/analytics');
var dates = require('../../core/dates');
var registers = require('../../core/registers');
var stock = require('../lib/stock');
var finance = require('../lib/finance');
var planning = require('../lib/planning');
var bus = require('../../core/events');

router.use(auth.requireMenu('erp_sfm'));
// inventory policy (Eagle reference §3): EOQ, safety stock, reorder point, ABC / XYZ from the issue history and the receipt lead times
router.get('/supplier-scores', h.wrap(async function (req, res) { res.json(await analytics.supplierScores()); }));
router.get('/inventory-policy', h.wrap(async function (req, res) { res.json(await analytics.inventoryPolicy(req.query.days)); }));

var WH_KINDS = ['seed', 'material', 'fuel', 'product', 'cold'];
var CATEGORIES = ['seed', 'fertilizer', 'pesticide', 'fuel', 'spare_part', 'supply', 'packaging', 'product', 'feed'];
var GENERATIONS = ['breeder', 'foundation', 'registered', 'certified', 'commercial'];
var BATCH_STATUS = ['harvested', 'processing', 'inspected', 'certified', 'rejected', 'released', 'exhausted'];
var STEPS = ['drying', 'cleaning', 'grading', 'treatment', 'packing'];

var REGS = [
  { key: 'warehouses', table: 'sfm_warehouses', label: 'Warehouses', order: 'code',
    uses: [['sfm_stock_moves', 'warehouse_id', 'stock movements']],
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'name', label: 'Name', required: true },
      { key: 'kind', label: 'Kind', type: 'select', options: WH_KINDS, required: true },
      { key: 'capacity_t', label: 'Capacity', type: 'num', unit: 't', min: 0 },
      { key: 'manager_id', label: 'Manager', type: 'ref', ref: 'users' },
      { key: 'status', label: 'Status', type: 'select', options: ['active', 'closed'], def: 'active' },
      { key: 'x', label: 'Map x', type: 'int', list: false, hint: 'position on the photo' }, { key: 'y', label: 'Map y', type: 'int', list: false }] },
  { key: 'suppliers', table: 'sfm_suppliers', label: 'Suppliers', order: 'name',
    uses: [['sfm_procurements', 'supplier_id', 'purchase orders']],
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'name', label: 'Name', required: true }, { key: 'category', label: 'Supplies', required: true },
      { key: 'contact', label: 'Contact' }, { key: 'phone', label: 'Phone' },
      { key: 'rating', label: 'Rating', type: 'int', min: 1, max: 5, def: 3 },
      { key: 'status', label: 'Status', type: 'select', options: ['active', 'blocked'], def: 'active' }] },
  { key: 'materials', table: 'sfm_materials', label: 'Materials & items', order: 'category, name', refs: ['departments', 'equipment', 'materials'],
    uses: [['sfm_stock_moves', 'material_id', 'stock movements'], ['sfm_seed_batches', 'material_id', 'seed batches']],
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'name', label: 'Name', required: true },
      { key: 'category', label: 'Category', type: 'select', options: CATEGORIES, required: true },
      { key: 'unit', label: 'Unit', required: true }, { key: 'unit_price', label: 'Unit price', type: 'money', min: 0, def: 0 },
      { key: 'min_stock', label: 'Minimum stock', type: 'num', min: 0, def: 0 },
      { key: 'cultivar_id', label: 'Seed of variety', type: 'ref', ref: 'cultivars', list: false },
      { key: 'shelf_life_days', label: 'Shelf life (days)', type: 'int', min: 0, list: false },
      { key: 'status', label: 'Status', type: 'select', options: ['active', 'inactive'], def: 'active' }] },
  { key: 'batches', table: 'sfm_seed_batches', label: 'Seed batches', order: 'produced_on DESC, id DESC', create: false, remove: false,
    note: 'Batches are created when a harvest is accepted (Product management) or purchased seed is received.',
    columns: [
      { key: 'batch_no', label: 'Batch', form: false }, { key: 'cultivar_id', label: 'Variety', type: 'ref', ref: 'cultivars', form: false },
      { key: 'generation', label: 'Generation', type: 'select', options: GENERATIONS, required: true },
      { key: 'origin', label: 'Origin', type: 'select', options: ['own', 'purchase'], form: false },
      { key: 'field_id', label: 'Production field', type: 'ref', ref: 'fields', form: false },
      { key: 'parent_batch_id', label: 'Sown from batch', type: 'ref', ref: 'batches' },
      { key: 'produced_on', label: 'Produced', type: 'date', form: false }, { key: 'qty_kg', label: 'Initial kg', type: 'num', form: false },
      { key: 'warehouse_id', label: 'Warehouse', type: 'ref', ref: 'warehouses', form: false },
      { key: 'status', label: 'Status', type: 'select', options: BATCH_STATUS, form: false },
      { key: 'germination_pct', label: 'Germination %', type: 'num', min: 0, max: 100, form: false },
      { key: 'purity_pct', label: 'Purity %', type: 'num', min: 0, max: 100, form: false },
      { key: 'moisture_pct', label: 'Moisture %', type: 'num', min: 0, max: 40, form: false },
      { key: 'notes', label: 'Notes', type: 'textarea', list: false }] },
  { key: 'procurements', table: 'sfm_procurements', label: 'Purchase orders', order: 'order_date DESC, id DESC', number: { col: 'po_no', prefix: 'PUR', dateCol: 'order_date' },
    remove: false, dateCol: 'order_date',
    locked: function (r) { return ['draft', 'ordered'].indexOf(r.status) < 0 ? 'Purchase order is ' + r.status + ' and cannot be changed' : null; },
    stamp: function (ctx) { return { created_by: ctx.user.id, created_at: new Date(), status: 'draft' }; },
    columns: [
      { key: 'po_no', label: 'Number' }, { key: 'supplier_id', label: 'Supplier', type: 'ref', ref: 'suppliers', required: true },
      { key: 'order_date', label: 'Order date', type: 'date', required: true }, { key: 'expected_date', label: 'Expected', type: 'date' },
      { key: 'warehouse_id', label: 'Deliver to', type: 'ref', ref: 'warehouses', required: true },
      { key: 'status', label: 'Status', type: 'select', options: ['draft', 'ordered', 'partial', 'received', 'cancelled'], form: false },
      { key: 'notes', label: 'Notes', type: 'textarea', list: false }] }
];
router.use(registers.router('sfm', REGS));

function today() { return dates.today(); }
function r2(v) { return Math.round(Number(v || 0) * 100) / 100; }

// ------------------------------------------------------------------ overview
router.get('/overview', h.wrap(async function (req, res) {
  var totals = await stock.totals();
  var whs = db.num(await db.query("SELECT w.*, COALESCE(SUM(CASE WHEN m.unit IN ('kg', 't') THEN s.qty * IF(m.unit = 't', 1000, 1) ELSE 0 END), 0) / 1000 AS stock_t, " +
    'COALESCE(SUM(s.qty * s.unit_price), 0) AS value FROM sfm_warehouses w LEFT JOIN sfm_stock_moves s ON s.warehouse_id = w.id ' +
    'LEFT JOIN sfm_materials m ON m.id = s.material_id GROUP BY w.id ORDER BY w.code'), ['capacity_t', 'stock_t', 'value']);
  var batches = await db.query('SELECT status, COUNT(*) AS n FROM sfm_seed_batches GROUP BY status');
  var byCat = {};
  totals.forEach(function (t) { byCat[t.category] = (byCat[t.category] || 0) + t.value; });
  var pos = await db.query("SELECT status, COUNT(*) AS n FROM sfm_procurements WHERE status IN ('draft', 'ordered', 'partial') GROUP BY status");
  var recent = await movesList({ limit: 12 });
  var seedStock = db.num(await db.query("SELECT c.id AS cultivar_id, c.name, c.color, b.generation, SUM(s.qty) AS kg FROM sfm_stock_moves s JOIN sfm_seed_batches b ON b.id = s.batch_id " +
    "JOIN cultivars c ON c.id = b.cultivar_id GROUP BY c.id, b.generation HAVING kg > 0.5 ORDER BY c.crop, c.id"), ['kg']);
  res.json({
    kpi: { items: totals.length, stock_value: r2(totals.reduce(function (a, t) { return a + t.value; }, 0)), low: totals.filter(function (t) { return t.low; }).length,
      open_pos: pos.reduce(function (a, p) { return a + Number(p.n); }, 0), batches: batches.reduce(function (a, b) { return a + Number(b.n); }, 0),
      seed_kg: Math.round(seedStock.reduce(function (a, s) { return a + s.kg; }, 0)) },
    warehouses: whs.map(function (w) { w.stock_t = Math.round(w.stock_t * 10) / 10; w.value = r2(w.value); return w; }),
    by_category: Object.keys(byCat).map(function (k) { return { category: k, value: r2(byCat[k]) }; }).sort(function (a, b) { return b.value - a.value; }),
    batches_by_status: batches, seed_stock: seedStock, low_stock: totals.filter(function (t) { return t.low; }), recent: recent
  });
}));

// ------------------------------------------------------------------ stock and movements (SFM-014 .. SFM-017)
router.get('/stock', h.wrap(async function (req, res) {
  res.json(req.query.by === 'material' ? await stock.totals() : await stock.levels({ warehouse_id: req.query.warehouse_id, category: req.query.category }));
}));

async function movesList(f) {
  var where = ['1 = 1'];
  var p = [];
  if (f.from) { where.push('s.move_date >= ?'); p.push(f.from); }
  if (f.to) { where.push('s.move_date <= ?'); p.push(f.to); }
  ['material_id', 'warehouse_id', 'batch_id', 'ref_type', 'kind', 'department_id'].forEach(function (k) { if (f[k]) { where.push('s.' + k + ' = ?'); p.push(f[k]); } });
  return db.num(await db.query('SELECT s.*, m.name AS material_name, m.unit, m.category, w.code AS warehouse_code, b.batch_no, d.name AS department_name, u.full_name AS user_name ' +
    'FROM sfm_stock_moves s JOIN sfm_materials m ON m.id = s.material_id JOIN sfm_warehouses w ON w.id = s.warehouse_id LEFT JOIN sfm_seed_batches b ON b.id = s.batch_id ' +
    'LEFT JOIN departments d ON d.id = s.department_id LEFT JOIN users u ON u.id = s.user_id WHERE ' + where.join(' AND ') +
    ' ORDER BY s.move_date DESC, s.id DESC LIMIT ' + Math.min(2000, Number(f.limit) || 500), p), ['qty', 'unit_price']);
}
router.get('/moves', h.wrap(async function (req, res) { res.json(await movesList(req.query)); }));

router.post('/moves', h.wrap(async function (req, res) {
  var b = req.body || {};
  var kinds = ['receipt', 'issue', 'transfer', 'adjust'];
  if (kinds.indexOf(b.kind) < 0) throw h.fail(400, 'Movement: receipt, issue, transfer or adjust');
  if (b.date && (!registers.isDate(b.date) || b.date > today())) throw h.fail(400, 'Movement date: today or earlier');
  if (b.kind === 'adjust' && !(b.notes && String(b.notes).trim())) throw h.fail(400, 'An adjustment needs a reason (stock count, damage, loss ...)');
  if (!isFinite(Number(b.qty)) || Math.abs(Number(b.qty)) >= 1e8) throw h.fail(400, 'Quantity: a number below 100,000,000');
  if (b.unit_price !== '' && b.unit_price !== undefined && b.unit_price !== null && !(Number(b.unit_price) >= 0 && Number(b.unit_price) < 1e8)) {
    throw h.fail(400, 'Unit price: 0 or more, below 100,000,000');
  }
  var base = { date: b.date || today(), material_id: b.material_id, warehouse_id: b.warehouse_id, batch_id: b.batch_id || null, qty: Number(b.qty),
    unit_price: b.unit_price === '' || b.unit_price === undefined ? undefined : Number(b.unit_price), department_id: b.department_id || null,
    counterparty: b.counterparty, notes: b.notes, ref_type: b.kind === 'transfer' ? 'transfer' : 'manual', user_id: req.user.id };
  var out = await db.transaction(async function (q) {
    await openDay(q, base.date);
    var moves;
    if (b.kind === 'transfer') {
      if (!b.to_warehouse_id || Number(b.to_warehouse_id) === Number(b.warehouse_id)) throw h.fail(400, 'Choose a different destination warehouse');
      var a = await stock.move(q, Object.assign({}, base, { kind: 'transfer_out' }));
      var c = await stock.move(q, Object.assign({}, base, { kind: 'transfer_in', warehouse_id: b.to_warehouse_id, ref_id: a.id }));
      moves = [a, c];
    } else moves = [await stock.move(q, Object.assign({}, base, { kind: b.kind }))];
    var nos = moves.map(function (m) { return m.move_no; });
    await bus.emit(q, 'erp.stock.moved', { kind: b.kind, material_id: base.material_id, warehouse_id: base.warehouse_id, qty: base.qty, moves: nos,
      text: 'Stock ' + b.kind + ' ' + nos.join(', ') }, { ref_id: moves[0].id, user_id: req.user.id });
    return moves;
  });
  res.json({ ok: true, moves: out });
}));

// a movement dated in a settled financial year would change that year's material cost after it was closed
async function openDay(q, day) {
  if (await finance.closedYear(q, Number(String(day).slice(0, 4)))) throw h.fail(409, 'The financial year ' + String(day).slice(0, 4) + ' is settled and closed: date the movement in an open year', { warning: true });
}

// ------------------------------------------------------------------ procurement (SFM-013, PM-010)
// the order's row, locked until the transaction ends: changes of one purchase order run one after the other
async function lockOrder(q, id) {
  var r = (await q('SELECT id, status FROM sfm_procurements WHERE id = ? FOR UPDATE', [id]))[0];
  if (!r) throw h.fail(404, 'Purchase order not found');
  return r;
}
async function procurement(id) {
  var p = await db.one('SELECT p.*, s.name AS supplier_name, w.code AS warehouse_code FROM sfm_procurements p JOIN sfm_suppliers s ON s.id = p.supplier_id ' +
    'JOIN sfm_warehouses w ON w.id = p.warehouse_id WHERE p.id = ?', [id]);
  if (!p) throw h.fail(404, 'Purchase order not found');
  p.lines = db.num(await db.query('SELECT l.*, m.name AS material_name, m.unit, m.category FROM sfm_procurement_lines l JOIN sfm_materials m ON m.id = l.material_id ' +
    'WHERE l.procurement_id = ? ORDER BY l.id', [id]), ['qty', 'unit_price', 'received_qty']);
  p.total = r2(p.lines.reduce(function (a, l) { return a + l.qty * l.unit_price; }, 0));
  p.received_value = r2(p.lines.reduce(function (a, l) { return a + l.received_qty * l.unit_price; }, 0));
  return p;
}
router.get('/procurements/:id', h.wrap(async function (req, res) { res.json(await procurement(req.params.id)); }));

router.put('/procurements/:id/lines', h.wrap(async function (req, res) {
  var p = await procurement(req.params.id);
  if (p.status !== 'draft') throw h.fail(409, 'Lines can only change while the purchase order is a draft', { warning: true });
  var lines = (req.body && req.body.lines) || [];
  lines.forEach(function (l) {
    if (!l.material_id || !(Number(l.qty) > 0) || !(Number(l.unit_price) >= 0)) throw h.fail(400, 'Every line needs an item, a quantity and a price');
    if (!(Number(l.qty) < 1e8) || !(Number(l.unit_price) < 1e8)) throw h.fail(400, 'Quantity and price must be below 100,000,000');
  });
  await db.transaction(async function (q) {
    // checked again under the order's lock: an order placed meanwhile keeps its lines
    if ((await lockOrder(q, p.id)).status !== 'draft') throw h.fail(409, 'Lines can only change while the purchase order is a draft', { warning: true });
    await q('DELETE FROM sfm_procurement_lines WHERE procurement_id = ?', [p.id]);
    if (lines.length) await q('INSERT INTO sfm_procurement_lines (procurement_id, material_id, qty, unit_price) VALUES ?', [lines.map(function (l) {
      return [p.id, Number(l.material_id), Number(l.qty), Number(l.unit_price)];
    })]);
  });
  res.json(await procurement(p.id));
}));

router.post('/procurements/:id/:action(order|cancel)', h.wrap(async function (req, res) {
  var p = await procurement(req.params.id);
  if (req.params.action === 'order') {
    if (p.status !== 'draft') throw h.fail(409, 'Only a draft can be ordered', { warning: true });
    if (!p.lines.length) throw h.fail(409, 'Add the items to buy first', { warning: true });
  } else if (['draft', 'ordered'].indexOf(p.status) < 0) throw h.fail(409, 'A purchase order with receipts cannot be cancelled', { warning: true });
  // only from the status just checked: a receipt or an order placed meanwhile wins
  var from = req.params.action === 'order' ? ['draft'] : ['draft', 'ordered'];
  var up = await db.query('UPDATE sfm_procurements SET status = ? WHERE id = ? AND status IN (?)', [req.params.action === 'order' ? 'ordered' : 'cancelled', p.id, from]);
  if (!up.affectedRows) throw h.fail(409, 'The purchase order changed meanwhile; reload it', { warning: true });
  res.json(await procurement(p.id));
}));

// receive delivered quantities: stock receipt per line (seed items create a purchased seed batch), procurement cost to FI
router.post('/procurements/:id/receive', h.wrap(async function (req, res) {
  var p = await procurement(req.params.id);
  if (['ordered', 'partial'].indexOf(p.status) < 0) throw h.fail(409, 'Only ordered purchase orders can be received', { warning: true });
  var b = req.body || {};
  var day = b.date || today();
  if (!registers.isDate(day) || day > today()) throw h.fail(400, 'Receipt date: today or earlier');
  var got = b.lines || {};
  var any = false;
  var value = 0;
  await db.transaction(async function (q) {
    // the order and its lines are read again under the order's lock: two receipts at once are booked one after the other,
    // and the second sees what the first received
    if (['ordered', 'partial'].indexOf((await lockOrder(q, p.id)).status) < 0) throw h.fail(409, 'Only ordered purchase orders can be received', { warning: true });
    var now = {};
    (await q('SELECT id, received_qty FROM sfm_procurement_lines WHERE procurement_id = ?', [p.id])).forEach(function (r) { now[r.id] = Number(r.received_qty); });
    for (var i = 0; i < p.lines.length; i++) {
      var l = p.lines[i];
      var qty = Number(got[l.id] || 0);
      if (!qty) continue;
      if (!isFinite(qty)) throw h.fail(400, l.material_name + ': the received quantity must be a number');
      l.received_qty = now[l.id] === undefined ? l.received_qty : now[l.id];
      if (qty < 0 || l.received_qty + qty > l.qty * 1.05 + 0.001) throw h.fail(400, l.material_name + ': more than ordered (' + l.qty + ' ' + l.unit + ')');
      any = true;
      var batchId = null;
      if (l.category === 'seed') {
        var mat = (await q('SELECT cultivar_id FROM sfm_materials WHERE id = ?', [l.material_id]))[0];
        if (mat && mat.cultivar_id) {
          var no = await registers.nextNo(q, 'sfm_seed_batches', 'batch_no', 'SB', day);
          batchId = (await q("INSERT INTO sfm_seed_batches (batch_no, cultivar_id, material_id, generation, origin, supplier_id, produced_on, qty_kg, warehouse_id, status, notes) " +
            "VALUES (?, ?, ?, 'certified', 'purchase', ?, ?, ?, ?, 'released', ?)", [no, mat.cultivar_id, l.material_id, p.supplier_id, day, qty, p.warehouse_id, 'Purchased with ' + p.po_no])).insertId;
        }
      }
      await stock.move(q, { date: day, kind: 'receipt', material_id: l.material_id, warehouse_id: p.warehouse_id, batch_id: batchId, qty: qty, unit_price: l.unit_price,
        ref_type: 'purchase', ref_id: p.id, counterparty: p.supplier_name, notes: p.po_no, user_id: req.user.id });
      await q('UPDATE sfm_procurement_lines SET received_qty = received_qty + ? WHERE id = ?', [qty, l.id]);
      value += qty * l.unit_price;
    }
    if (!any) throw h.fail(400, 'Enter the received quantities');
    var left = (await q('SELECT SUM(GREATEST(qty - received_qty, 0)) AS s FROM sfm_procurement_lines WHERE procurement_id = ?', [p.id]))[0].s;
    await q('UPDATE sfm_procurements SET status = ? WHERE id = ?', [Number(left) > 0.001 ? 'partial' : 'received', p.id]);
    await finance.post(q, { date: day, kind: 'expense', category: 'procurement', amount: value, ref_type: 'procurement', ref_id: p.id, counterparty: p.supplier_name,
      description: 'Goods received on ' + p.po_no, user_id: req.user.id });
    await bus.emit(q, 'erp.goods.received', { procurement_id: p.id, po_no: p.po_no, value: value, text: 'Goods received on ' + p.po_no }, { ref_id: p.id, user_id: req.user.id });
  });
  res.json(await procurement(p.id));
}));

// ------------------------------------------------------------------ seed batches (SFM-002 .. SFM-009, SFM-018)
async function batchList(where, params) {
  var rows = db.num(await db.query('SELECT b.*, c.name AS cultivar_name, c.crop, c.color, f.soil_no, w.code AS warehouse_code, p.batch_no AS parent_no, ' +
    '(SELECT COALESCE(SUM(s.qty), 0) FROM sfm_stock_moves s WHERE s.batch_id = b.id) AS stock_kg, ' +
    "(SELECT cert_no FROM qm_certificates q WHERE q.batch_id = b.id AND q.status = 'valid' ORDER BY q.id DESC LIMIT 1) AS cert_no " +
    'FROM sfm_seed_batches b JOIN cultivars c ON c.id = b.cultivar_id LEFT JOIN fields f ON f.id = b.field_id LEFT JOIN sfm_warehouses w ON w.id = b.warehouse_id ' +
    'LEFT JOIN sfm_seed_batches p ON p.id = b.parent_batch_id WHERE ' + (where || '1 = 1') + ' ORDER BY b.produced_on DESC, b.id DESC', params || []),
  ['qty_kg', 'stock_kg', 'germination_pct', 'purity_pct', 'moisture_pct']);
  rows.forEach(function (r) { r.stock_kg = Math.round(r.stock_kg * 10) / 10; });
  return rows;
}
router.get('/batches', h.wrap(async function (req, res) {
  var w = ['1 = 1'];
  var p = [];
  ['cultivar_id', 'status', 'generation', 'warehouse_id'].forEach(function (k) { if (req.query[k]) { w.push('b.' + k + ' = ?'); p.push(req.query[k]); } });
  res.json(await batchList(w.join(' AND '), p));
}));

// SFM-018 / PM-013: everything known about a seed batch, back to the field and the seed it was sown from
async function trace(id) {
  var b = (await batchList('b.id = ?', [id]))[0];
  if (!b) throw h.fail(404, 'Seed batch not found');
  var chain = [];
  var cur = b;
  while (cur && cur.parent_batch_id && chain.length < 8) {
    cur = (await batchList('b.id = ?', [cur.parent_batch_id]))[0];
    if (cur) chain.push(cur);
  }
  var harvest = b.harvest_id ? db.num([await db.one('SELECT h.*, u.full_name AS accepted_by_name FROM pm_harvests h LEFT JOIN users u ON u.id = h.accepted_by WHERE h.id = ?', [b.harvest_id])],
    ['area_ha', 'gross_kg', 'net_kg', 'moisture_pct'])[0] : null;
  var weighings = harvest ? db.num(await db.query('SELECT * FROM pm_weighings WHERE harvest_id = ? ORDER BY weighed_at', [harvest.id]), ['gross_kg', 'tare_kg', 'net_kg']) : [];
  var year = String(b.produced_on).slice(0, 4);
  var orders = b.field_id ? db.num(await db.query("SELECT o.id, o.order_no, o.order_date, o.process, o.status, o.planned_qty, o.actual_qty, o.quality_result FROM mes_production_orders o " +
    "WHERE o.field_id = ? AND YEAR(o.order_date) = ? AND o.status <> 'cancelled' ORDER BY o.order_date", [b.field_id, year]), ['planned_qty', 'actual_qty']) : [];
  return {
    batch: b, ancestors: chain,
    children: await batchList('b.parent_batch_id = ?', [b.id]),
    field: b.field_id ? await db.one('SELECT f.id, f.soil_no, f.crop, f.area_ha, f.block_code, d.name AS department_name FROM fields f LEFT JOIN departments d ON d.id = f.department_id WHERE f.id = ?', [b.field_id]) : null,
    harvest: harvest, weighings: weighings, orders: orders,
    processing: db.num(await db.query('SELECT p.*, e.designation FROM sfm_seed_processing p LEFT JOIN equipment e ON e.id = p.equipment_id WHERE p.batch_id = ? ORDER BY p.process_date, p.id', [b.id]),
      ['input_kg', 'output_kg', 'moisture_after']),
    inspections: await db.query('SELECT i.*, s.code AS standard_code, u.full_name AS inspector_name FROM qm_inspections i LEFT JOIN qm_standards s ON s.id = i.standard_id ' +
      'LEFT JOIN users u ON u.id = i.inspector_id WHERE i.batch_id = ? ORDER BY i.inspected_on', [b.id]),
    certificates: await db.query('SELECT * FROM qm_certificates WHERE batch_id = ? ORDER BY issued_on', [b.id]),
    moves: await movesList({ batch_id: b.id, limit: 200 }),
    dispatches: db.num(await db.query('SELECT * FROM pm_dispatches WHERE batch_id = ? ORDER BY dispatch_date', [b.id]), ['qty', 'unit_price'])
  };
}
router.get('/batches/:id/trace', h.wrap(async function (req, res) { res.json(await trace(req.params.id)); }));

// Forward trace for a recall: from a batch, or from every batch bought from a supplier, all the batches grown from them in
// later generations (any depth), where each one grew, what is still in stock and every dispatch, with the customers.
// Read only: what to do with the batches (reject, stop dispatches, call the customers) stays with the people.
var RECALL_MAX = 500;
async function recall(q) {
  var roots;
  var source;
  if (q.batch_id) {
    roots = await batchList('b.id = ?', [q.batch_id]);
    if (!roots.length) throw h.fail(404, 'Seed batch not found');
    source = { kind: 'batch', id: roots[0].id, label: 'Seed batch ' + roots[0].batch_no };
  } else if (q.supplier_id) {
    var s = await db.one('SELECT id, code, name FROM sfm_suppliers WHERE id = ?', [q.supplier_id]);
    if (!s) throw h.fail(404, 'Supplier not found');
    roots = await batchList('b.supplier_id = ?', [s.id]);
    source = { kind: 'supplier', id: s.id, label: 'Supplier ' + s.name + ' (' + s.code + ')' };
  } else {
    throw h.fail(400, 'Give batch_id or supplier_id');
  }
  var seen = {};
  var out = [];
  roots.forEach(function (r) { seen[r.id] = true; out.push(Object.assign(r, { depth: 0 })); });
  var level = roots.map(function (r) { return r.id; });
  var depth = 0;
  var cut = false;
  while (level.length && !cut) { // generation by generation; a loop in the parent links cannot run for ever (seen)
    depth++;
    var next = (await batchList('b.parent_batch_id IN (?)', [level])).filter(function (c) { return !seen[c.id]; });
    level = [];
    for (var i = 0; i < next.length; i++) {
      if (out.length >= RECALL_MAX) { cut = true; break; }
      seen[next[i].id] = true;
      out.push(Object.assign(next[i], { depth: depth }));
      level.push(next[i].id);
    }
  }
  var ids = out.map(function (b) { return b.id; });
  var dispatches = ids.length ? db.num(await db.query('SELECT d.id, d.dispatch_no, d.dispatch_date, d.customer, d.purpose, d.batch_id, d.qty, b.batch_no FROM pm_dispatches d ' +
    'JOIN sfm_seed_batches b ON b.id = d.batch_id WHERE d.batch_id IN (?) ORDER BY d.dispatch_date, d.id', [ids]), ['qty']) : [];
  var customers = {};
  dispatches.forEach(function (d) {
    var c = customers[d.customer] = customers[d.customer] || { customer: d.customer, qty_kg: 0, dispatches: 0, batches: {}, first: d.dispatch_date, last: d.dispatch_date };
    c.qty_kg += d.qty; c.dispatches++; c.batches[d.batch_no] = true;
    if (String(d.dispatch_date) < String(c.first)) c.first = d.dispatch_date;
    if (String(d.dispatch_date) > String(c.last)) c.last = d.dispatch_date;
  });
  var fields = {};
  out.forEach(function (b) { if (b.field_id) fields[b.field_id] = b.soil_no; });
  var r1 = function (x) { return Math.round(x * 10) / 10; };
  return {
    source: source, batches: out, dispatches: dispatches,
    customers: Object.keys(customers).map(function (k) {
      var c = customers[k];
      return { customer: c.customer, qty_kg: r1(c.qty_kg), dispatches: c.dispatches, batches: Object.keys(c.batches), first: c.first, last: c.last };
    }).sort(function (a, b) { return b.qty_kg - a.qty_kg; }),
    totals: { batches: out.length, generations: out.reduce(function (a, b) { return Math.max(a, b.depth); }, 0), fields: Object.keys(fields).length,
      in_stock_kg: r1(out.reduce(function (a, b) { return a + Math.max(0, b.stock_kg); }, 0)),
      in_stock_batches: out.filter(function (b) { return b.stock_kg > 0.05; }).length,
      dispatched_kg: r1(dispatches.reduce(function (a, d) { return a + d.qty; }, 0)), customers: Object.keys(customers).length },
    truncated: cut ? 'Only the first ' + RECALL_MAX + ' batches are listed' : null
  };
}
router.get('/recall', h.wrap(async function (req, res) { res.json(await recall(req.query)); }));

// SFM-007: a processing step; the loss (input - output) leaves the stock as an adjustment
router.post('/batches/:id/process', h.wrap(async function (req, res) {
  var b = (await batchList('b.id = ?', [req.params.id]))[0];
  if (!b) throw h.fail(404, 'Seed batch not found');
  if (['rejected', 'exhausted'].indexOf(b.status) >= 0) throw h.fail(409, 'Batch is ' + b.status, { warning: true });
  var x = req.body || {};
  if (STEPS.indexOf(x.step) < 0) throw h.fail(400, 'Step: ' + STEPS.join(', '));
  var inp = Number(x.input_kg);
  var outp = Number(x.output_kg);
  if (!(inp > 0) || !(outp >= 0) || outp > inp) throw h.fail(400, 'Output must be between 0 and the input quantity');
  if (inp > b.stock_kg + 0.05) throw h.fail(400, 'Only ' + b.stock_kg + ' kg of this batch are in stock');
  var day = x.date || today();
  if (!registers.isDate(day) || day > today()) throw h.fail(400, 'Processing date: today or earlier');
  await db.transaction(async function (q) {
    await openDay(q, day);
    await q('INSERT INTO sfm_seed_processing (batch_id, process_date, step, input_kg, output_kg, moisture_after, equipment_id, operator_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [b.id, day, x.step, inp, outp, x.moisture_after || null, x.equipment_id || null, req.user.id, x.notes || null]);
    if (inp - outp > 0.05) {
      await stock.move(q, { date: day, kind: 'adjust', material_id: b.material_id, warehouse_id: b.warehouse_id, batch_id: b.id, qty: -(inp - outp),
        ref_type: 'processing', ref_id: b.id, notes: x.step + ' loss', user_id: req.user.id });
    }
    var sets = ['status = ?'];
    var p = [['harvested', 'processing'].indexOf(b.status) >= 0 ? 'processing' : b.status];
    if (x.moisture_after) { sets.push('moisture_pct = ?'); p.push(Number(x.moisture_after)); }
    await q('UPDATE sfm_seed_batches SET ' + sets.join(', ') + ' WHERE id = ?', p.concat([b.id]));
  });
  res.json(await trace(b.id));
}));

// ------------------------------------------------------------------ seed requirement and acquisition plan (SFM-003)
router.get('/seed-plan', h.wrap(async function (req, res) {
  var year = Number(req.query.year) || new Date().getFullYear() + 1;
  var plan = await db.one("SELECT id, plan_no, version, status, year FROM pl_plans WHERE plan_level = 'annual' AND year = ? AND status IN ('approved', 'pending', 'draft') " +
    "ORDER BY FIELD(status, 'approved', 'pending', 'draft'), version DESC LIMIT 1", [year]);
  var ctx = await planning.load();
  var need = {};
  if (plan) {
    (await db.query('SELECT cultivar_id, SUM(area_ha) AS area FROM pl_crop_lines WHERE plan_id = ? GROUP BY cultivar_id', [plan.id])).forEach(function (l) {
      var cv = ctx.cultivarById[l.cultivar_id];
      var rate = planning.seedRate(cv, ctx);
      need[l.cultivar_id] = { area_ha: r2(l.area), rate_kg_ha: rate, need_kg: Math.round(Number(l.area) * rate) };
    });
  }
  var have = {};
  (await db.query("SELECT b.cultivar_id, SUM(s.qty) AS kg FROM sfm_stock_moves s JOIN sfm_seed_batches b ON b.id = s.batch_id WHERE b.status IN ('certified', 'released') " +
    'GROUP BY b.cultivar_id')).forEach(function (r) { have[r.cultivar_id] = Number(r.kg); });
  var pending = {};
  (await db.query("SELECT b.cultivar_id, SUM(s.qty) AS kg FROM sfm_stock_moves s JOIN sfm_seed_batches b ON b.id = s.batch_id WHERE b.status IN ('harvested', 'processing', 'inspected') " +
    'GROUP BY b.cultivar_id')).forEach(function (r) { pending[r.cultivar_id] = Number(r.kg); });
  var cvs = await db.query("SELECT c.id, c.name, c.crop, c.color, m.id AS material_id, m.unit_price FROM cultivars c LEFT JOIN sfm_materials m ON m.cultivar_id = c.id AND m.category = 'seed' ORDER BY c.crop, c.id");
  var rows = cvs.map(function (c) {
    var n = need[c.id] || { area_ha: 0, rate_kg_ha: null, need_kg: 0 };
    var certified = Math.round(have[c.id] || 0);
    var inProcess = Math.round(pending[c.id] || 0);
    var gap = Math.max(0, n.need_kg - certified - inProcess);
    return { cultivar_id: c.id, name: c.name, crop: c.crop, color: c.color, material_id: c.material_id, area_ha: n.area_ha, rate_kg_ha: n.rate_kg_ha, need_kg: n.need_kg,
      certified_kg: certified, in_process_kg: inProcess, to_buy_kg: gap, cost: r2(gap * Number(c.unit_price || 0)) };
  }).filter(function (r) { return r.need_kg || r.certified_kg || r.in_process_kg; });
  res.json({ year: year, plan: plan, rows: rows });
}));

// ------------------------------------------------------------------ consumption (SFM-017)
router.get('/consumption', h.wrap(async function (req, res) {
  var from = req.query.from || dates.ymd(dates.addDays(new Date(), -89));
  var to = req.query.to || today();
  var byMaterial = db.num(await db.query("SELECT m.id, m.name, m.unit, m.category, SUM(-s.qty) AS qty, SUM(-s.qty * s.unit_price) AS value FROM sfm_stock_moves s " +
    "JOIN sfm_materials m ON m.id = s.material_id WHERE s.kind = 'issue' AND s.move_date BETWEEN ? AND ? GROUP BY m.id ORDER BY value DESC", [from, to]), ['qty', 'value']);
  var byUnit = db.num(await db.query("SELECT COALESCE(d.name, 'Not assigned') AS department, SUM(-s.qty * s.unit_price) AS value FROM sfm_stock_moves s " +
    "LEFT JOIN departments d ON d.id = s.department_id WHERE s.kind = 'issue' AND s.move_date BETWEEN ? AND ? GROUP BY d.id ORDER BY value DESC", [from, to]), ['value']);
  var byPurpose = db.num(await db.query("SELECT s.ref_type, SUM(-s.qty * s.unit_price) AS value, COUNT(*) AS moves FROM sfm_stock_moves s WHERE s.kind = 'issue' " +
    'AND s.move_date BETWEEN ? AND ? GROUP BY s.ref_type ORDER BY value DESC', [from, to]), ['value', 'moves']);
  var byMonth = db.num(await db.query("SELECT DATE_FORMAT(s.move_date, '%Y-%m') AS month, SUM(CASE WHEN s.qty < 0 AND s.kind = 'issue' THEN -s.qty * s.unit_price ELSE 0 END) AS issued, " +
    "SUM(CASE WHEN s.kind = 'receipt' THEN s.qty * s.unit_price ELSE 0 END) AS received FROM sfm_stock_moves s WHERE s.move_date BETWEEN ? AND ? GROUP BY month ORDER BY month",
  [from, to]), ['issued', 'received']);
  res.json({ from: from, to: to, by_material: byMaterial, by_unit: byUnit, by_purpose: byPurpose, by_month: byMonth });
}));

module.exports = router;
module.exports.trace = trace;
module.exports.recall = recall;
module.exports.batchList = batchList;
