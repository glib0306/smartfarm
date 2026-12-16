// What a completed MES production order reports to the ERP areas (MES-040, SFM-016, FEM-013, QM-011):
//  - the materials it consumed are issued from SFM stock (matched by material name; seed by the order's variety)
//  - the machine hours it used go into the machine logbook and the engine hours (maintenance by hours)
//  - a quality result of rework or failed opens a quality deviation
// Runs inside the order's completion transaction. A shortage of stock does not block the completion of work that
// has already been done: the available part is issued and the shortage is returned as a warning.
var stock = require('./stock');
var registers = require('../../core/registers');

function r3(v) { return Math.round(Number(v) * 1000) / 1000; }
function convert(qty, from, to) {
  if (from === to) return qty;
  if (from === 'kg' && to === 't') return qty / 1000;
  if (from === 't' && to === 'kg') return qty * 1000;
  return null;
}

async function findMaterial(q, order, mt) {
  if (/seed$/i.test(mt.material) && order.cultivar_id) {
    var s = (await q("SELECT id, name, unit FROM sfm_materials WHERE category = 'seed' AND cultivar_id = ? AND status = 'active' ORDER BY id LIMIT 1", [order.cultivar_id]))[0];
    if (s) return s;
  }
  return (await q("SELECT id, name, unit FROM sfm_materials WHERE LOWER(name) = LOWER(?) AND category <> 'product' AND status = 'active' ORDER BY id LIMIT 1", [mt.material]))[0] || null;
}

async function onOrderComplete(q, order, userId) {
  var warnings = [];
  var day = new Date().toISOString().slice(0, 10);
  // materials
  var mats = await q('SELECT id, material, unit, actual_qty FROM mes_order_materials WHERE order_id = ? AND actual_qty > 0', [order.id]);
  for (var i = 0; i < mats.length; i++) {
    var mt = mats[i];
    var m = await findMaterial(q, order, mt);
    if (!m) continue; // not a stocked item (e.g. electricity)
    var qty = convert(Number(mt.actual_qty), mt.unit, m.unit);
    if (qty === null) { warnings.push(mt.material + ': unit ' + mt.unit + ' does not match the stock unit ' + m.unit + '; not issued'); continue; }
    var r = await stock.issueAny(q, m.id, r3(qty), { allowShort: true, date: day, ref_type: 'order', ref_id: order.id, department_id: order.department_id, user_id: userId,
      notes: order.order_no + ' ' + order.process });
    if (r.short > 0) warnings.push('Not enough ' + m.name + ' in stock: ' + r.short + ' ' + m.unit + ' of the consumption could not be issued');
  }
  // machine logbook and engine hours
  await q('INSERT INTO fem_machine_log (equipment_id, log_date, hours, department_id, crop, order_id, work, created_at) ' +
    'SELECT m.equipment_id, ?, m.actual_hours, ?, ?, ?, ?, NOW() FROM mes_order_machines m WHERE m.order_id = ? AND m.actual_hours > 0',
  [day, order.department_id, order.crop || null, order.id, String(order.order_no + ' ' + order.process).slice(0, 80), order.id]);
  await q('UPDATE equipment e JOIN mes_order_machines m ON m.equipment_id = e.id SET e.engine_hours = e.engine_hours + m.actual_hours WHERE m.order_id = ?', [order.id]);
  // quality deviation
  var o = (await q('SELECT quality_result, completion_notes FROM mes_production_orders WHERE id = ?', [order.id]))[0];
  if (o && (o.quality_result === 'rework' || o.quality_result === 'failed')) {
    var no = await registers.nextNo(q, 'qm_deviations', 'dev_no', 'DEV', day);
    await q("INSERT INTO qm_deviations (dev_no, found_on, subject_type, order_id, description, severity, status, raised_by) VALUES (?, ?, 'process', ?, ?, ?, 'open', ?)",
      [no, day, order.id, ('Order ' + order.order_no + ' (' + order.process + ') completed with quality result ' + o.quality_result + (o.completion_notes ? ': ' + o.completion_notes : '')).slice(0, 255),
        o.quality_result === 'failed' ? 'major' : 'minor', userId]);
    warnings.push('Quality deviation ' + no + ' opened');
  }
  return warnings;
}

module.exports = { onOrderComplete: onOrderComplete };
