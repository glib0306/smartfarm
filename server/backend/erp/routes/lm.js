// ERP land management (SRS 3.5, LM-001 .. LM-015): land register of seed fields and other parcels traced on the
// farm photo, allocation to organisation units, land grading, soil tests and land events with history.
// Mounted at /api/erp/lm, permission `erp_lm`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var geo = require('../../core/geometry');
var bus = require('../../core/events');

var STATUSES = ['active', 'fallow', 'reclamation', 'retired'];
var EVENT_TYPES = ['registration', 'allocation', 'cropping', 'grading', 'land_use', 'status', 'reclamation', 'improvement', 'agroforestry', 'protection', 'consolidation'];
var MANUAL_EVENTS = ['reclamation', 'improvement', 'agroforestry', 'protection', 'consolidation', 'registration'];
var EVENT_STATES = ['planned', 'in_progress', 'done'];

router.use(auth.requireMenu('erp_lm'));

function r2(v) { return v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100; }

// latest soil test per field / parcel
async function latestSoil() {
  var rows = db.num(await db.query('SELECT t.* FROM lm_soil_tests t JOIN (SELECT COALESCE(CONCAT(\'f\', field_id), feature_code) AS k, ' +
    'MAX(sample_date) AS d FROM lm_soil_tests GROUP BY k) x ON x.k = COALESCE(CONCAT(\'f\', t.field_id), t.feature_code) AND x.d = t.sample_date ' +
    'ORDER BY t.id'), ['ph', 'organic_matter', 'n_mg_kg', 'p_mg_kg', 'k_mg_kg', 'moisture_pct', 'ec_ds_m', 'sand_pct', 'silt_pct', 'clay_pct']);
  var m = {};
  rows.forEach(function (t) { m[t.field_id ? 'f' + t.field_id : t.feature_code] = t; });
  return m;
}

// The land register: seed fields plus every parcel and land-use area of lm_map_features.
async function register() {
  var soil = await latestSoil();
  var fields = db.num(await db.query('SELECT f.*, c.name AS cultivar_name, d.name AS department_name, d.code AS department_code ' +
    'FROM fields f JOIN cultivars c ON c.id = f.cultivar_id LEFT JOIN departments d ON d.id = f.department_id ORDER BY f.id'),
  ['area_ha', 'organic_matter', 'ph', 'water_holding_capacity']);
  var features = db.num(await db.query('SELECT m.*, d.name AS department_name, d.code AS department_code FROM lm_map_features m ' +
    'LEFT JOIN departments d ON d.id = m.department_id ORDER BY m.kind, m.code'), ['area_ha']);
  var out = fields.map(function (f) {
    var s = soil['f' + f.id];
    return { key: 'f' + f.id, field_id: f.id, code: f.soil_no, name: f.name || f.soil_no, kind: 'field', land_class: 'cropland',
      land_use: f.land_use + ' — ' + (f.crop === 'rice' ? 'rice' : 'wheat'), crop: f.crop, cultivar_name: f.cultivar_name, block_code: f.block_code,
      area_ha: f.area_ha, grade: f.grade, status: f.status, paddy: f.paddy, soil_texture: f.soil_texture,
      department_id: f.department_id, department_name: f.department_name, department_code: f.department_code,
      ph: s ? s.ph : f.ph, organic_matter: s ? s.organic_matter : f.organic_matter, soil_date: s ? s.sample_date : null,
      water_holding_capacity: f.water_holding_capacity, points: geo.fieldPolygon(f) };
  });
  features.forEach(function (m) {
    var s = soil[m.code];
    var cls = m.kind === 'parcel' ? 'cropland' : m.kind === 'orchard' ? 'orchard' : m.kind === 'livestock' ? 'livestock'
      : m.kind === 'water' ? 'water' : 'facility';
    out.push({ key: m.code, feature_code: m.code, code: m.code, name: m.name, kind: m.kind, land_class: cls,
      land_use: m.land_use || m.name, block_code: m.block_code, area_ha: m.area_ha, grade: m.grade, status: m.status,
      department_id: m.department_id, department_name: m.department_name, department_code: m.department_code,
      ph: s ? s.ph : null, organic_matter: s ? s.organic_matter : null, soil_date: s ? s.sample_date : null, points: geo.parse(m.geometry) });
  });
  return out;
}

router.get('/register', h.wrap(async function (req, res) { res.json(await register()); }));

// organisation units land can be allocated to
router.get('/orgs', h.wrap(async function (req, res) {
  res.json(await db.query("SELECT id, code, name, parent_id, level, crop FROM departments WHERE status = 'active' ORDER BY level, sort_order, id"));
}));

router.get('/overview', h.wrap(async function (req, res) {
  var reg = await register();
  var total = 0;
  var byClass = {};
  var byStatus = {};
  var byGrade = {};
  var byOrg = {};
  reg.forEach(function (r) {
    total += r.area_ha || 0;
    byClass[r.land_class] = (byClass[r.land_class] || 0) + (r.area_ha || 0);
    if (r.land_class === 'cropland' || r.land_class === 'orchard') {
      byStatus[r.status] = (byStatus[r.status] || 0) + (r.area_ha || 0);
      if (r.grade) byGrade[r.grade] = (byGrade[r.grade] || 0) + (r.area_ha || 0);
      var k = r.department_name || 'Not allocated';
      byOrg[k] = (byOrg[k] || 0) + (r.area_ha || 0);
    }
  });
  var map = function (o, key) { return Object.keys(o).map(function (k) { var x = { ha: r2(o[k]) }; x[key] = k; return x; }); };
  var events = await db.query('SELECT e.*, f.soil_no, u.full_name AS recorded_by_name FROM lm_land_events e LEFT JOIN fields f ON f.id = e.field_id ' +
    "LEFT JOIN users u ON u.id = e.recorded_by WHERE e.event_type IN ('reclamation', 'improvement', 'agroforestry', 'protection', 'consolidation') ORDER BY e.event_date DESC, e.id DESC LIMIT 8");
  var soil = await db.one('SELECT COUNT(*) AS n, MAX(sample_date) AS last FROM lm_soil_tests');
  var acid = reg.filter(function (r) { return r.ph !== null && r.ph < 5.5; }).length;
  res.json({ total_ha: r2(total), by_class: map(byClass, 'land_class'), by_status: map(byStatus, 'status'),
    by_grade: map(byGrade, 'grade').sort(function (a, b) { return a.grade - b.grade; }), by_org: map(byOrg, 'organisation'),
    counts: { fields: reg.filter(function (r) { return r.kind === 'field'; }).length, parcels: reg.filter(function (r) { return r.kind === 'parcel'; }).length,
      other: reg.filter(function (r) { return r.kind !== 'field' && r.kind !== 'parcel'; }).length },
    soil: { tests: Number(soil.n), last: soil.last, acidic_units: acid }, recent_works: events });
}));

// one unit with its soil tests, land events, crop history and planned allocation (LM-014)
router.get('/units/:code', h.wrap(async function (req, res) {
  var reg = await register();
  var u = reg.filter(function (r) { return r.code === req.params.code; })[0];
  if (!u) throw h.fail(404, 'Land unit not found');
  var where = u.field_id ? 'field_id = ?' : 'feature_code = ?';
  var key = u.field_id || u.feature_code;
  u.soil_tests = db.num(await db.query('SELECT t.*, us.full_name AS recorded_by_name FROM lm_soil_tests t LEFT JOIN users us ON us.id = t.recorded_by WHERE ' +
    't.' + where + ' ORDER BY t.sample_date DESC, t.id DESC', [key]), ['ph', 'organic_matter', 'n_mg_kg', 'p_mg_kg', 'k_mg_kg', 'moisture_pct', 'ec_ds_m',
    'sand_pct', 'silt_pct', 'clay_pct']);
  u.events = db.num(await db.query('SELECT e.*, us.full_name AS recorded_by_name FROM lm_land_events e LEFT JOIN users us ON us.id = e.recorded_by WHERE e.' +
    where + ' ORDER BY e.event_date DESC, e.id DESC', [key]), ['area_ha', 'cost']);
  if (u.field_id) {
    u.crop_history = db.num(await db.query('SELECT y.year, y.crop, c.name AS cultivar_name, y.yield_t_ha FROM yield_history y JOIN cultivars c ' +
      'ON c.id = y.cultivar_id WHERE y.field_id = ? ORDER BY y.year DESC', [u.field_id]), ['yield_t_ha']);
    u.planned = db.num(await db.query('SELECT p.id AS plan_id, p.plan_no, p.version, p.year, p.status, l.crop, c.name AS cultivar_name, l.area_ha, ' +
      'l.target_yield_t_ha FROM pl_crop_lines l JOIN pl_plans p ON p.id = l.plan_id JOIN cultivars c ON c.id = l.cultivar_id ' +
      "WHERE l.field_id = ? AND p.plan_level = 'annual' ORDER BY p.year DESC, p.version DESC", [u.field_id]), ['area_ha', 'target_yield_t_ha']);
  }
  res.json(u);
}));

var logEvent = require('../lib/land').logEvent;

// Changes to a land unit are written to lm_land_events, so the register keeps its history (LM-014, DB-005).
// writes: fields, lm_map_features
async function changeUnit(table, idCol, id, current, b, user, ident, also) {
  var checks = [
    ['status', 'status', 'Status changed', function (v) { if (STATUSES.indexOf(v) < 0) throw h.fail(400, 'Unknown status'); }],
    ['grade', 'grading', 'Land quality grade changed', function (v) { if (!(Number(v) >= 1 && Number(v) <= 5)) throw h.fail(400, 'Grade must be 1 (best) to 5'); }],
    ['land_use', 'land_use', 'Land use changed', function (v) { if (!v || !String(v).trim()) throw h.fail(400, 'Land use is required'); }],
    ['department_id', 'allocation', 'Allocated to another unit', null]
  ];
  var sets = [];
  var vals = [];
  var events = [];
  for (var i = 0; i < checks.length; i++) {
    var c = checks[i];
    if (b[c[0]] === undefined || String(b[c[0]] === null ? '' : b[c[0]]) === String(current[c[0]] === null ? '' : current[c[0]])) continue;
    if (c[3]) c[3](b[c[0]]);
    var v = b[c[0]] === '' ? null : b[c[0]];
    if (c[0] === 'department_id' && v !== null && !(await db.one('SELECT id FROM departments WHERE id = ?', [v]))) throw h.fail(400, 'Organisation not found');
    sets.push(c[0] + ' = ?');
    vals.push(v);
    var oldV = current[c[0]];
    var newV = v;
    if (c[0] === 'department_id') {
      oldV = oldV ? (await db.one('SELECT name FROM departments WHERE id = ?', [oldV])).name : 'not allocated';
      newV = v ? (await db.one('SELECT name FROM departments WHERE id = ?', [v])).name : 'not allocated';
    }
    events.push(Object.assign({ event_type: c[1], title: c[2], old_value: oldV, new_value: newV, area_ha: current.area_ha }, ident));
  }
  ['name', 'soil_texture', 'paddy', 'notes'].forEach(function (k) {
    if (b[k] !== undefined && current[k] !== undefined) { sets.push(k + ' = ?'); vals.push(k === 'paddy' ? (b[k] ? 1 : 0) : b[k] || null); }
  });
  if (!sets.length) return 0;
  await db.transaction(async function (q) {
    await q('UPDATE ' + table + ' SET ' + sets.join(', ') + ' WHERE ' + idCol + ' = ?', vals.concat([id]));
    for (var j = 0; j < events.length; j++) await logEvent(q, Object.assign({ notes: b.reason || null }, events[j]), user);
    if (also) await also(q, events);
  });
  return events.length;
}

router.put('/fields/:id', h.wrap(async function (req, res) {
  var f = await db.one('SELECT * FROM fields WHERE id = ?', [req.params.id]);
  if (!f) throw h.fail(404, 'Field not found');
  if (req.body && req.body.department_id === '') throw h.fail(400, 'A seed field must stay allocated to a production unit');
  var n = await changeUnit('fields', 'id', f.id, f, req.body || {}, req.user, { field_id: f.id }, function (q, changes) {
    return bus.emit(q, 'erp.land.changed', { field_id: f.id, code: f.soil_no, changes: changes.map(function (c) { return c.event_type; }), by: req.user.username,
      text: 'Land record ' + f.soil_no + ' updated' }, { ref_id: f.id, user_id: req.user.id });
  });
  res.json({ ok: true, events: n });
}));

router.put('/parcels/:code', h.wrap(async function (req, res) {
  var m = await db.one('SELECT * FROM lm_map_features WHERE code = ?', [req.params.code]);
  if (!m) throw h.fail(404, 'Parcel not found');
  var n = await changeUnit('lm_map_features', 'code', m.code, m, req.body || {}, req.user, { feature_code: m.code });
  res.json({ ok: true, events: n });
}));

// ------------------------------------------------------------------ soil tests (LM-006 .. LM-009)
var SOIL_RANGES = { ph: [3, 10], organic_matter: [0, 20], n_mg_kg: [0, 1000], p_mg_kg: [0, 500], k_mg_kg: [0, 2000], moisture_pct: [0, 100],
  ec_ds_m: [0, 30], sand_pct: [0, 100], silt_pct: [0, 100], clay_pct: [0, 100] };

function texture(sand, clay) {
  if (sand === null || clay === null) return null;
  if (clay >= 40) return 'clay';
  if (clay >= 27) return sand <= 20 ? 'silty clay loam' : 'clay loam';
  if (sand >= 70) return 'loamy sand';
  if (sand >= 52) return 'sandy loam';
  return sand <= 20 ? 'silt loam' : 'loam';
}

router.get('/soil', h.wrap(async function (req, res) {
  var rows = await db.query('SELECT t.*, f.soil_no, u.full_name AS recorded_by_name FROM lm_soil_tests t LEFT JOIN fields f ON f.id = t.field_id ' +
    'LEFT JOIN users u ON u.id = t.recorded_by ORDER BY t.sample_date DESC, t.id DESC LIMIT 300');
  res.json(db.num(rows, Object.keys(SOIL_RANGES)));
}));

router.get('/soil/latest', h.wrap(async function (req, res) {
  var m = await latestSoil();
  res.json(Object.keys(m).map(function (k) { return m[k]; }));
}));

router.post('/soil', h.wrap(async function (req, res) {
  var b = req.body || {};
  var field = b.field_id ? await db.one('SELECT id, soil_no FROM fields WHERE id = ?', [b.field_id]) : null;
  var feature = !field && b.feature_code ? await db.one('SELECT code FROM lm_map_features WHERE code = ?', [b.feature_code]) : null;
  if (!field && !feature) throw h.fail(400, 'Choose the field or parcel that was sampled');
  if (!b.sample_date || !/^\d{4}-\d{2}-\d{2}$/.test(b.sample_date)) throw h.fail(400, 'Sample date is required');
  if (new Date(b.sample_date) > new Date()) throw h.fail(400, 'The sample date cannot be in the future');
  var vals = {};
  var any = false;
  Object.keys(SOIL_RANGES).forEach(function (k) {
    if (b[k] === undefined || b[k] === null || b[k] === '') { vals[k] = null; return; }
    var v = Number(b[k]);
    if (!isFinite(v) || v < SOIL_RANGES[k][0] || v > SOIL_RANGES[k][1]) throw h.fail(400, k + ' must be between ' + SOIL_RANGES[k][0] + ' and ' + SOIL_RANGES[k][1]);
    vals[k] = v;
    any = true;
  });
  if (!any) throw h.fail(400, 'Enter at least one measured value');
  var parts = [vals.sand_pct, vals.silt_pct, vals.clay_pct];
  if (parts.every(function (p) { return p !== null; }) && Math.abs(parts[0] + parts[1] + parts[2] - 100) > 2) {
    throw h.fail(400, 'Sand, silt and clay must add up to 100 %');
  }
  var tex = b.texture || texture(vals.sand_pct, vals.clay_pct);
  var id;
  await db.transaction(async function (q) {
    var r = await q('INSERT INTO lm_soil_tests (field_id, feature_code, sample_date, depth_cm, ph, organic_matter, n_mg_kg, p_mg_kg, k_mg_kg, moisture_pct, ' +
      'ec_ds_m, sand_pct, silt_pct, clay_pct, texture, lab, notes, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())',
    [field ? field.id : null, feature ? feature.code : null, b.sample_date, Number(b.depth_cm) || 20, vals.ph, vals.organic_matter, vals.n_mg_kg, vals.p_mg_kg,
      vals.k_mg_kg, vals.moisture_pct, vals.ec_ds_m, vals.sand_pct, vals.silt_pct, vals.clay_pct, tex, b.lab || null, b.notes || null, req.user.id]);
    id = r.insertId;
    // the field record carries the latest measured acidity and organic matter (used by MES fertility analysis)
    if (field) {
      var newest = await q('SELECT MAX(sample_date) AS d FROM lm_soil_tests WHERE field_id = ?', [field.id]);
      if (String(newest[0].d) === b.sample_date) {
        if (vals.ph !== null) await q('UPDATE fields SET ph = ? WHERE id = ?', [vals.ph, field.id]);
        if (vals.organic_matter !== null) await q('UPDATE fields SET organic_matter = ? WHERE id = ?', [vals.organic_matter, field.id]);
        if (tex) await q('UPDATE fields SET soil_texture = ? WHERE id = ?', [tex, field.id]);
      }
    }
  });
  res.json({ id: id, texture: tex });
}));

// ------------------------------------------------------------------ land works and history (LM-011 .. LM-014)
router.get('/events', h.wrap(async function (req, res) {
  var where = ['1 = 1'];
  var params = [];
  if (req.query.type) { where.push('e.event_type = ?'); params.push(req.query.type); }
  if (req.query.code) { where.push('(f.soil_no = ? OR e.feature_code = ?)'); params.push(req.query.code, req.query.code); }
  var rows = await db.query('SELECT e.*, COALESCE(f.soil_no, e.feature_code) AS code, u.full_name AS recorded_by_name FROM lm_land_events e ' +
    'LEFT JOIN fields f ON f.id = e.field_id LEFT JOIN users u ON u.id = e.recorded_by WHERE ' + where.join(' AND ') +
    ' ORDER BY e.event_date DESC, e.id DESC LIMIT 300', params);
  res.json(db.num(rows, ['area_ha', 'cost']));
}));

router.post('/events', h.wrap(async function (req, res) {
  var b = req.body || {};
  if (MANUAL_EVENTS.indexOf(b.event_type) < 0) throw h.fail(400, 'Event type must be one of: ' + MANUAL_EVENTS.join(', '));
  if (!b.title || !String(b.title).trim()) throw h.fail(400, 'Describe the work');
  if (!b.event_date) throw h.fail(400, 'Date is required');
  if (b.state && EVENT_STATES.indexOf(b.state) < 0) throw h.fail(400, 'Unknown state');
  var field = b.field_id ? await db.one('SELECT id, area_ha FROM fields WHERE id = ?', [b.field_id]) : null;
  var feature = !field && b.feature_code ? await db.one('SELECT code, area_ha FROM lm_map_features WHERE code = ?', [b.feature_code]) : null;
  if (!field && !feature) throw h.fail(400, 'Choose the field or parcel');
  if (b.area_ha !== undefined && b.area_ha !== null && b.area_ha !== '' && !(Number(b.area_ha) > 0)) throw h.fail(400, 'Area must be positive');
  if (b.cost !== undefined && b.cost !== null && b.cost !== '' && !(Number(b.cost) >= 0)) throw h.fail(400, 'Cost cannot be negative');
  await db.transaction(function (q) {
    return logEvent(q, { field_id: field && field.id, feature_code: feature && feature.code, event_date: b.event_date, event_type: b.event_type,
      title: String(b.title).trim(), area_ha: Number(b.area_ha) || Number((field || feature).area_ha), cost: Number(b.cost) || null,
      state: b.state || 'planned', notes: b.notes }, req.user);
  });
  res.json({ ok: true });
}));

router.put('/events/:id', h.wrap(async function (req, res) {
  var e = await db.one('SELECT * FROM lm_land_events WHERE id = ?', [req.params.id]);
  if (!e) throw h.fail(404, 'Event not found');
  if (MANUAL_EVENTS.indexOf(e.event_type) < 0) throw h.fail(409, 'Recorded changes cannot be edited; they are the register history');
  var b = req.body || {};
  if (b.state && EVENT_STATES.indexOf(b.state) < 0) throw h.fail(400, 'Unknown state');
  await db.query('UPDATE lm_land_events SET state = ?, cost = ?, notes = ? WHERE id = ?',
    [b.state || e.state, b.cost === undefined ? e.cost : (Number(b.cost) || null), b.notes === undefined ? e.notes : b.notes, e.id]);
  res.json({ ok: true });
}));

module.exports = router;
module.exports.EVENT_TYPES = EVENT_TYPES;
