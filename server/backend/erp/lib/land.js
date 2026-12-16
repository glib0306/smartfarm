// ERP land management (LM) as a library: the land history and the changes other modules make to a field.
// Every change of a land unit is written to lm_land_events, so the register keeps its history (LM-014, DB-005).
var db = require('../../core/db');
var h = require('../../core/http');

/** writes one land history record with the transaction's q */
async function logEvent(q, e, user) {
  await q('INSERT INTO lm_land_events (field_id, feature_code, event_date, event_type, title, old_value, new_value, area_ha, cost, state, notes, ' +
    'recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())', [e.field_id || null, e.feature_code || null, e.event_date || new Date(),
    e.event_type, e.title, e.old_value === undefined || e.old_value === null ? null : String(e.old_value), e.new_value === undefined || e.new_value === null ? null : String(e.new_value),
    e.area_ha || null, e.cost || null, e.state || 'done', e.notes || null, user.id]);
}

/**
 * Sets the variety sown on a field (MES variety layout) and notes it in the land history as a cropping event.
 * Returns { changed: false } when the field already has that variety.
 */
async function setFieldCultivar(fieldId, cultivarId, user, note) {
  var c = await db.one('SELECT id, crop, name FROM cultivars WHERE id = ?', [cultivarId]);
  if (!c) throw h.fail(400, 'Unknown cultivar');
  var f = await db.one('SELECT f.id, f.soil_no, f.area_ha, f.cultivar_id, f.crop, c.name AS cultivar_name FROM fields f LEFT JOIN cultivars c ON c.id = f.cultivar_id WHERE f.id = ?', [fieldId]);
  if (!f) throw h.fail(404, 'Field not found');
  if (f.cultivar_id === c.id) return { changed: false };
  await db.transaction(async function (q) {
    await q('UPDATE fields SET cultivar_id = ?, crop = ? WHERE id = ?', [c.id, c.crop, f.id]);
    await logEvent(q, { field_id: f.id, event_type: 'cropping', title: 'Variety changed' + (note ? ' (' + note + ')' : ''),
      old_value: f.cultivar_name || f.crop, new_value: c.name, area_ha: f.area_ha }, user);
  });
  return { changed: true };
}

module.exports = { logEvent: logEvent, setFieldCultivar: setFieldCultivar };
