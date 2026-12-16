// Inventory engine (SFM-014 .. SFM-018, DB-008): every receipt, issue, transfer and adjustment is a row of
// sfm_stock_moves, stock is their sum, and no warehouse / batch may go below zero. Used by SFM, PM (harvest
// acceptance, processing, dispatch), FEM (spare parts) and MES (material consumption of completed orders).
var db = require('../../core/db');
var h = require('../../core/http');
var registers = require('../../core/registers');

function r3(v) { return Math.round(Number(v) * 1000) / 1000; }

// batchId: a batch, null = every batch, 'none' = only stock held without a batch. lock: a locking read, which sees the
// latest committed movements (a plain read in a transaction sees the snapshot taken at its first read)
async function balance(q, materialId, warehouseId, batchId, lock) {
  var sql = 'SELECT COALESCE(SUM(qty), 0) AS s FROM sfm_stock_moves WHERE material_id = ?';
  var p = [materialId];
  if (warehouseId) { sql += ' AND warehouse_id = ?'; p.push(warehouseId); }
  if (batchId === 'none') sql += ' AND batch_id IS NULL';
  else if (batchId) { sql += ' AND batch_id = ?'; p.push(batchId); }
  return r3((await q(sql + (lock ? ' FOR UPDATE' : ''), p))[0].s);
}

// One movement. m: { date, kind, material_id, warehouse_id, qty (positive), batch_id, unit_price, ref_type, ref_id,
// department_id, counterparty, notes, user_id }. Outgoing kinds (issue, transfer_out, negative adjust) check stock.
async function move(q, m) {
  var qty = Number(m.qty);
  if (!(qty > 0) && m.kind !== 'adjust') throw h.fail(400, 'Quantity must be greater than zero');
  var out = ['issue', 'transfer_out'].indexOf(m.kind) >= 0;
  var signed = m.kind === 'adjust' ? qty : out ? -qty : qty;
  if (m.kind === 'adjust' && !signed) throw h.fail(400, 'An adjustment needs a quantity (+ or -)');
  var mat = (await q('SELECT id, name, unit, unit_price FROM sfm_materials WHERE id = ?', [m.material_id]))[0];
  if (!mat) throw h.fail(400, 'Material not found');
  if (!(await q('SELECT 1 AS x FROM sfm_warehouses WHERE id = ?', [m.warehouse_id])).length) throw h.fail(400, 'Warehouse not found');
  if (signed < 0) {
    // Outgoing movements of an item wait for each other (the item's row is locked until the transaction ends), and the
    // stock is read with a locking read, so two issues at once cannot both take the last stock. Stock held in a batch
    // leaves only with its batch: an issue without one takes only stock held without a batch.
    await q('SELECT id FROM sfm_materials WHERE id = ? FOR UPDATE', [m.material_id]);
    var have = await balance(q, m.material_id, m.warehouse_id, m.batch_id || 'none', true);
    if (have + signed < -0.0005) {
      var inBatches = m.batch_id ? 0 : r3(await balance(q, m.material_id, m.warehouse_id, null, true) - have);
      throw h.fail(409, 'Not enough ' + mat.name + ' in stock: ' + have + ' ' + mat.unit + ' available' + (m.batch_id ? ' in this batch' : inBatches > 0.0005 ? ' without a batch (' + inBatches +
        ' ' + mat.unit + ' are held in batches: choose the batch)' : '') + ', ' + (-signed) + ' requested', { warning: true, available: have });
    }
  }
  var day = m.date || new Date().toISOString().slice(0, 10);
  var no = await registers.nextNo(q, 'sfm_stock_moves', 'move_no', { receipt: 'GR', issue: 'GI', transfer_in: 'TR', transfer_out: 'TR', adjust: 'ADJ' }[m.kind] || 'MV', day);
  var r = await q('INSERT INTO sfm_stock_moves (move_no, move_date, kind, material_id, batch_id, warehouse_id, qty, unit_price, ref_type, ref_id, ' +
    'department_id, counterparty, notes, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())',
  [no, day, m.kind, m.material_id, m.batch_id || null, m.warehouse_id, r3(signed), m.unit_price !== undefined && m.unit_price !== null ? m.unit_price : mat.unit_price,
    m.ref_type || 'manual', m.ref_id || null, m.department_id || null, m.counterparty || null, m.notes || null, m.user_id || null]);
  return { id: r.insertId, move_no: no, qty: r3(signed) };
}

// Issue a quantity from wherever it is stocked (largest stock first, batches oldest first). Returns { issued, short }.
// With allowShort the available part is issued and the rest reported; otherwise a shortage is refused.
async function issueAny(q, materialId, qty, opts) {
  var rows = await q('SELECT warehouse_id, batch_id, SUM(qty) AS s FROM sfm_stock_moves WHERE material_id = ? GROUP BY warehouse_id, batch_id ' +
    'HAVING s > 0.0005 ORDER BY batch_id IS NULL DESC, s DESC', [materialId]);
  var left = Number(qty);
  var total = rows.reduce(function (a, r) { return a + Number(r.s); }, 0);
  if (total + 0.0005 < left && !opts.allowShort) {
    var mat = (await q('SELECT name, unit FROM sfm_materials WHERE id = ?', [materialId]))[0];
    throw h.fail(409, 'Not enough ' + (mat ? mat.name : 'material') + ' in stock: ' + r3(total) + ' available, ' + r3(left) + ' requested', { warning: true });
  }
  var moves = [];
  for (var i = 0; i < rows.length && left > 0.0005; i++) {
    var take = r3(Math.min(left, Number(rows[i].s)));
    moves.push(await move(q, Object.assign({}, opts, { kind: 'issue', material_id: materialId, warehouse_id: rows[i].warehouse_id, batch_id: rows[i].batch_id, qty: take })));
    left = r3(left - take);
  }
  return { issued: r3(Number(qty) - left), short: left > 0.0005 ? left : 0, moves: moves };
}

// stock by material and warehouse (optionally one warehouse / category), with value and minimum-stock flags
async function levels(filter) {
  var where = [];
  var p = [];
  if (filter && filter.warehouse_id) { where.push('s.warehouse_id = ?'); p.push(filter.warehouse_id); }
  if (filter && filter.category) { where.push('m.category = ?'); p.push(filter.category); }
  var rows = db.num(await db.query('SELECT m.id AS material_id, m.code, m.name, m.category, m.unit, m.unit_price, m.min_stock, s.warehouse_id, w.code AS warehouse_code, ' +
    'w.name AS warehouse_name, SUM(s.qty) AS qty, MAX(s.move_date) AS last_move FROM sfm_stock_moves s JOIN sfm_materials m ON m.id = s.material_id ' +
    'JOIN sfm_warehouses w ON w.id = s.warehouse_id' + (where.length ? ' WHERE ' + where.join(' AND ') : '') +
    ' GROUP BY m.id, s.warehouse_id HAVING ABS(qty) > 0.0005 ORDER BY m.category, m.name, w.code', p), ['unit_price', 'min_stock', 'qty']);
  rows.forEach(function (r) { r.qty = r3(r.qty); r.value = Math.round(r.qty * r.unit_price * 100) / 100; });
  return rows;
}

// totals per material over every warehouse, including items with no stock (for minimum stock alerts)
async function totals() {
  var rows = db.num(await db.query('SELECT m.id, m.code, m.name, m.category, m.unit, m.unit_price, m.min_stock, COALESCE(SUM(s.qty), 0) AS qty ' +
    "FROM sfm_materials m LEFT JOIN sfm_stock_moves s ON s.material_id = m.id WHERE m.status = 'active' GROUP BY m.id ORDER BY m.category, m.name"),
  ['unit_price', 'min_stock', 'qty']);
  rows.forEach(function (r) { r.qty = r3(r.qty); r.value = Math.round(r.qty * r.unit_price * 100) / 100; r.low = r.min_stock > 0 && r.qty < r.min_stock; });
  return rows;
}

module.exports = { balance: balance, move: move, issueAny: issueAny, levels: levels, totals: totals, r3: r3 };
