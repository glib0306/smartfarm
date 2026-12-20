// ERP quality control (SRS 3.11, QM-001 .. QM-014): quality standards with measurable limits, inspections of seed,
// soil, materials, equipment, production processes, harvested products, processing and storage, evaluated against
// the standard; deviations with corrective actions; seed certificates; quality history.
// Mounted at /api/erp/qm, permission `erp_qm`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var analytics = require('../lib/analytics');
var dates = require('../../core/dates');
var registers = require('../../core/registers');
var bus = require('../../core/events');

router.use(auth.requireMenu('erp_qm'));
// statistical process control (Eagle reference §8): I-MR control limits, run rules, Cp / Cpk, DPMO per standard parameter
router.get('/spc', h.wrap(async function (req, res) { res.json(await analytics.spc()); }));

var SUBJECTS = ['seed', 'soil', 'material', 'equipment', 'process', 'product', 'processing', 'storage'];
var SUBJECT_REF = { seed: 'batch_id', soil: 'field_id', material: 'material_id', equipment: 'equipment_id', process: 'order_id', product: 'harvest_id',
  processing: 'batch_id', storage: 'warehouse_id' };
function today() { return dates.today(); }

async function deviationNo(q, day) { return registers.nextNo(q, 'qm_deviations', 'dev_no', 'DEV', day); }

var REGS = [
  { key: 'standards', table: 'qm_standards', label: 'Quality standards', order: 'subject_type, code', uses: [['qm_inspections', 'standard_id', 'inspections']],
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'title', label: 'Title', required: true, wide: true },
      { key: 'subject_type', label: 'Applies to', type: 'select', options: SUBJECTS, required: true },
      { key: 'crop', label: 'Crop', type: 'select', options: ['rice', 'wheat'] }, { key: 'version', label: 'Version', def: '1.0' },
      { key: 'status', label: 'Status', type: 'select', options: ['current', 'withdrawn'], def: 'current' },
      { key: 'description', label: 'Description', type: 'textarea', list: false }] },
  { key: 'inspections', table: 'qm_inspections', label: 'Inspections', refs: ['orders', 'harvests'], order: 'inspected_on DESC, id DESC', create: false, edit: false, remove: false, dateCol: 'inspected_on',
    columns: [
      { key: 'insp_no', label: 'Number' }, { key: 'inspected_on', label: 'Date', type: 'date' },
      { key: 'subject_type', label: 'Subject', type: 'select', options: SUBJECTS }, { key: 'standard_id', label: 'Standard', type: 'ref', ref: 'standards' },
      { key: 'batch_id', label: 'Batch', type: 'ref', ref: 'batches' }, { key: 'field_id', label: 'Field', type: 'ref', ref: 'fields' },
      { key: 'material_id', label: 'Material', type: 'ref', ref: 'materials', list: false }, { key: 'equipment_id', label: 'Machine', type: 'ref', ref: 'equipment', list: false },
      { key: 'warehouse_id', label: 'Store', type: 'ref', ref: 'warehouses', list: false },
      { key: 'result', label: 'Result', type: 'select', options: ['pending', 'pass', 'conditional', 'fail'] }, { key: 'inspector_id', label: 'Inspector', type: 'ref', ref: 'users' }] },
  { key: 'deviations', table: 'qm_deviations', label: 'Deviations', order: "FIELD(status, 'open', 'in_action', 'closed'), found_on DESC", number: { col: 'dev_no', prefix: 'DEV', dateCol: 'found_on' },
    remove: false, dateCol: 'found_on',
    locked: function (r) { return r.status === 'closed' ? 'The deviation is closed' : null; },
    stamp: function (ctx) { return { raised_by: ctx.user.id, status: 'open' }; },
    columns: [
      { key: 'dev_no', label: 'Number' }, { key: 'found_on', label: 'Found on', type: 'date', required: true },
      { key: 'subject_type', label: 'Subject', type: 'select', options: SUBJECTS, required: true },
      { key: 'description', label: 'Description', required: true, wide: true },
      { key: 'severity', label: 'Severity', type: 'select', options: ['minor', 'major', 'critical'], def: 'minor' },
      { key: 'batch_id', label: 'Batch', type: 'ref', ref: 'batches', list: false },
      { key: 'root_cause', label: 'Root cause', type: 'textarea', list: false },
      { key: 'status', label: 'Status', type: 'select', options: ['open', 'in_action', 'closed'], form: false },
      { key: 'closed_on', label: 'Closed', type: 'date', form: false }] },
  { key: 'actions', table: 'qm_actions', label: 'Corrective actions', order: "FIELD(status, 'planned', 'done'), due_date", dateCol: 'due_date',
    after: async function (q, row, old) {
      // the first action puts the deviation in action; a planned action keeps it from being closed
      await q("UPDATE qm_deviations SET status = 'in_action' WHERE id = ? AND status = 'open'", [row.deviation_id]);
      if (row.status === 'done' && !row.done_on) await q('UPDATE qm_actions SET done_on = CURDATE() WHERE id = ?', [row.id]);
    },
    columns: [
      { key: 'deviation_id', label: 'Deviation', type: 'ref', ref: 'deviations', required: true },
      { key: 'action', label: 'Action', required: true, wide: true }, { key: 'responsible_id', label: 'Responsible', type: 'ref', ref: 'users' },
      { key: 'due_date', label: 'Due', type: 'date', required: true },
      { key: 'status', label: 'Status', type: 'select', options: ['planned', 'done'], def: 'planned' },
      { key: 'done_on', label: 'Done on', type: 'date' }, { key: 'result', label: 'Result', type: 'textarea', list: false }] },
  { key: 'certificates', table: 'qm_certificates', label: 'Seed certificates', order: 'issued_on DESC', create: false, edit: false, remove: false,
    columns: [
      { key: 'cert_no', label: 'Certificate' }, { key: 'batch_id', label: 'Batch', type: 'ref', ref: 'batches' },
      { key: 'cert_class', label: 'Class', type: 'select', options: ['foundation', 'registered', 'certified'] },
      { key: 'issued_on', label: 'Issued', type: 'date' }, { key: 'valid_until', label: 'Valid until', type: 'date' },
      { key: 'status', label: 'Status', type: 'select', options: ['valid', 'revoked'] }] }
];
router.use(registers.router('qm', REGS));

// ------------------------------------------------------------------ standards with limits (QM-009)
async function standard(id) {
  var s = await db.one('SELECT * FROM qm_standards WHERE id = ?', [id]);
  if (!s) throw h.fail(404, 'Standard not found');
  s.params = db.num(await db.query('SELECT * FROM qm_standard_params WHERE standard_id = ? ORDER BY id', [id]), ['min_value', 'max_value']);
  return s;
}
router.get('/standards/:id', h.wrap(async function (req, res) { res.json(await standard(req.params.id)); }));
router.get('/standards-full', h.wrap(async function (req, res) {
  var list = await db.query("SELECT * FROM qm_standards WHERE status = 'current' ORDER BY subject_type, code");
  var params = db.num(await db.query('SELECT * FROM qm_standard_params ORDER BY standard_id, id'), ['min_value', 'max_value']);
  list.forEach(function (s) { s.params = params.filter(function (p) { return p.standard_id === s.id; }); });
  res.json(list);
}));
router.put('/standards/:id/params', h.wrap(async function (req, res) {
  var s = await standard(req.params.id);
  var rows = (req.body && req.body.params) || [];
  rows.forEach(function (p) {
    if (!p.param || !String(p.param).trim()) throw h.fail(400, 'Every limit needs a parameter name');
    var mn = p.min_value === '' || p.min_value === null || p.min_value === undefined ? null : Number(p.min_value);
    var mx = p.max_value === '' || p.max_value === null || p.max_value === undefined ? null : Number(p.max_value);
    if (mn === null && mx === null) throw h.fail(400, p.param + ': give a minimum, a maximum or both');
    if (mn !== null && mx !== null && mn > mx) throw h.fail(400, p.param + ': minimum above maximum');
    p.min_value = mn; p.max_value = mx;
  });
  await db.transaction(async function (q) {
    await q('DELETE FROM qm_standard_params WHERE standard_id = ?', [s.id]);
    if (rows.length) await q('INSERT INTO qm_standard_params (standard_id, param, unit, min_value, max_value) VALUES ?', [rows.map(function (p) {
      return [s.id, String(p.param).trim(), p.unit || null, p.min_value, p.max_value];
    })]);
  });
  res.json(await standard(s.id));
}));

// ------------------------------------------------------------------ inspections evaluated against the standard (QM-010, QM-011)
function evaluate(params, values) {
  var lim = {};
  params.forEach(function (p) { lim[p.param.toLowerCase()] = p; });
  var out = values.map(function (v) {
    var p = lim[String(v.param).toLowerCase()];
    var ok = null;
    if (p) ok = (p.min_value === null || v.value >= p.min_value) && (p.max_value === null || v.value <= p.max_value);
    return { param: p ? p.param : v.param, value: v.value, unit: v.unit || (p && p.unit) || null, ok: ok, min: p ? p.min_value : null, max: p ? p.max_value : null };
  });
  var missing = params.filter(function (p) { return !out.some(function (o) { return o.param.toLowerCase() === p.param.toLowerCase(); }); }).map(function (p) { return p.param; });
  return { values: out, missing: missing, failed: out.filter(function (o) { return o.ok === false; }) };
}

async function inspection(id) {
  var i = await db.one('SELECT i.*, s.code AS standard_code, s.title AS standard_title, u.full_name AS inspector_name, b.batch_no, f.soil_no, e.designation, m.name AS material_name, ' +
    'w.code AS warehouse_code, o.order_no, hv.harvest_no FROM qm_inspections i LEFT JOIN qm_standards s ON s.id = i.standard_id LEFT JOIN users u ON u.id = i.inspector_id ' +
    'LEFT JOIN sfm_seed_batches b ON b.id = i.batch_id LEFT JOIN fields f ON f.id = i.field_id LEFT JOIN equipment e ON e.id = i.equipment_id ' +
    'LEFT JOIN sfm_materials m ON m.id = i.material_id LEFT JOIN sfm_warehouses w ON w.id = i.warehouse_id LEFT JOIN mes_production_orders o ON o.id = i.order_id ' +
    'LEFT JOIN pm_harvests hv ON hv.id = i.harvest_id WHERE i.id = ?', [id]);
  if (!i) throw h.fail(404, 'Inspection not found');
  i.values = db.num(await db.query('SELECT * FROM qm_inspection_values WHERE inspection_id = ? ORDER BY id', [id]), ['value']);
  i.deviations = await db.query('SELECT * FROM qm_deviations WHERE inspection_id = ?', [id]);
  return i;
}
router.get('/inspections/:id', h.wrap(async function (req, res) { res.json(await inspection(req.params.id)); }));

router.post('/inspections', h.wrap(async function (req, res) {
  var b = req.body || {};
  if (SUBJECTS.indexOf(b.subject_type) < 0) throw h.fail(400, 'Subject: ' + SUBJECTS.join(', '));
  var refCol = SUBJECT_REF[b.subject_type];
  if (!b[refCol]) throw h.fail(400, 'Choose what was inspected');
  var day = b.inspected_on || today();
  if (day > today()) throw h.fail(400, 'Inspection date: today or earlier');
  var st = b.standard_id ? await standard(b.standard_id) : null;
  if (st && st.subject_type !== b.subject_type) throw h.fail(400, 'Standard ' + st.code + ' applies to ' + st.subject_type);
  var values = (b.values || []).filter(function (v) { return v.param && v.value !== '' && v.value !== null && v.value !== undefined; })
    .map(function (v) { return { param: String(v.param), value: Number(v.value), unit: v.unit }; });
  values.forEach(function (v) { if (!isFinite(v.value)) throw h.fail(400, v.param + ': not a number'); });
  var ev = evaluate(st ? st.params : [], values);
  if (st && ev.missing.length) throw h.fail(400, 'Measure every parameter of the standard: missing ' + ev.missing.join(', '));
  var result = ev.failed.length ? 'fail' : b.result === 'conditional' ? 'conditional' : values.length || b.result === 'pass' ? 'pass' : 'pending';
  var id = await db.transaction(async function (q) {
    var no = await registers.nextNo(q, 'qm_inspections', 'insp_no', 'QI', day);
    var cols = { insp_no: no, subject_type: b.subject_type, standard_id: st ? st.id : null, inspected_on: day, inspector_id: req.user.id, result: result, notes: b.notes || null };
    cols[refCol] = b[refCol];
    if (b.batch_id && refCol !== 'batch_id') cols.batch_id = b.batch_id;
    var keys = Object.keys(cols);
    var iid = (await q('INSERT INTO qm_inspections (' + keys.join(', ') + ') VALUES (' + keys.map(function () { return '?'; }).join(', ') + ')', keys.map(function (k) { return cols[k]; }))).insertId;
    if (ev.values.length) await q('INSERT INTO qm_inspection_values (inspection_id, param, value, unit, ok) VALUES ?', [ev.values.map(function (v) {
      return [iid, v.param, v.value, v.unit, v.ok === null ? null : v.ok ? 1 : 0];
    })]);
    if (result === 'fail') {
      await q("INSERT INTO qm_deviations (dev_no, found_on, subject_type, inspection_id, batch_id, description, severity, status, raised_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)",
        [await deviationNo(q, day), day, b.subject_type, iid, cols.batch_id || null, 'Inspection ' + no + ' out of limits: ' + ev.failed.map(function (f) {
          return f.param + ' ' + f.value + (f.min !== null && f.value < f.min ? ' < ' + f.min : ' > ' + f.max);
        }).join('; '), b.subject_type === 'seed' ? 'major' : 'minor', req.user.id]);
    }
    // seed lots carry their latest laboratory values and move on in their life cycle
    if (b.subject_type === 'seed') {
      var get = function (re) { var v = ev.values.filter(function (x) { return re.test(x.param); })[0]; return v ? v.value : null; };
      var sets = ['status = ?'];
      var p = [result === 'fail' ? 'rejected' : 'inspected'];
      [['germination_pct', /germination/i], ['purity_pct', /purity/i], ['moisture_pct', /moisture/i]].forEach(function (c) { var v = get(c[1]); if (v !== null) { sets.push(c[0] + ' = ?'); p.push(v); } });
      await q('UPDATE sfm_seed_batches SET ' + sets.join(', ') + " WHERE id = ? AND status NOT IN ('certified', 'released', 'exhausted')", p.concat([b.batch_id]));
    }
    await bus.emit(q, 'erp.inspection.recorded', { id: iid, subject_type: b.subject_type, batch_id: b.batch_id || null, result: result,
      text: 'Inspection ' + result + (result === 'fail' ? ': deviation raised' : '') }, { ref_id: iid, user_id: req.user.id });
    return iid;
  });
  res.json(await inspection(id));
}));

// ------------------------------------------------------------------ deviations (QM-011, QM-012)
router.get('/deviations/:id', h.wrap(async function (req, res) {
  var d = await db.one('SELECT d.*, u.full_name AS raised_by_name, i.insp_no, o.order_no, b.batch_no FROM qm_deviations d LEFT JOIN users u ON u.id = d.raised_by ' +
    'LEFT JOIN qm_inspections i ON i.id = d.inspection_id LEFT JOIN mes_production_orders o ON o.id = d.order_id LEFT JOIN sfm_seed_batches b ON b.id = d.batch_id WHERE d.id = ?', [req.params.id]);
  if (!d) throw h.fail(404, 'Deviation not found');
  d.actions = await db.query('SELECT a.*, u.full_name AS responsible_name FROM qm_actions a LEFT JOIN users u ON u.id = a.responsible_id WHERE a.deviation_id = ? ORDER BY a.due_date', [d.id]);
  res.json(d);
}));
router.post('/deviations/:id/close', h.wrap(async function (req, res) {
  var d = await db.one('SELECT * FROM qm_deviations WHERE id = ?', [req.params.id]);
  if (!d) throw h.fail(404, 'Deviation not found');
  if (d.status === 'closed') throw h.fail(409, 'Already closed', { warning: true });
  var acts = await db.query('SELECT status FROM qm_actions WHERE deviation_id = ?', [d.id]);
  if (!acts.length && d.severity !== 'minor') throw h.fail(409, 'A ' + d.severity + ' deviation needs at least one corrective action', { warning: true });
  if (acts.some(function (a) { return a.status !== 'done'; })) throw h.fail(409, 'Complete every corrective action first', { warning: true });
  if (!(req.body && req.body.root_cause) && !d.root_cause) throw h.fail(400, 'Record the root cause');
  await db.query("UPDATE qm_deviations SET status = 'closed', closed_on = CURDATE(), root_cause = COALESCE(?, root_cause) WHERE id = ?", [req.body.root_cause || null, d.id]);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ seed certification (QM-013)
router.post('/certify', h.wrap(async function (req, res) {
  var b = req.body || {};
  var batch = await db.one('SELECT * FROM sfm_seed_batches WHERE id = ?', [b.batch_id]);
  if (!batch) throw h.fail(404, 'Seed batch not found');
  if (['certified', 'released'].indexOf(batch.status) >= 0) throw h.fail(409, 'Batch ' + batch.batch_no + ' is already certified', { warning: true });
  var insp = await db.one("SELECT * FROM qm_inspections WHERE batch_id = ? AND subject_type = 'seed' ORDER BY inspected_on DESC, id DESC LIMIT 1", [batch.id]);
  if (!insp || insp.result !== 'pass') throw h.fail(409, 'Only seed whose latest laboratory inspection passed can be certified', { warning: true });
  if (!insp.standard_id) throw h.fail(409, 'The inspection must be made against a seed standard', { warning: true });
  var cls = ['foundation', 'registered', 'certified'].indexOf(b.cert_class) >= 0 ? b.cert_class : (['foundation', 'registered'].indexOf(batch.generation) >= 0 ? batch.generation : 'certified');
  var months = Math.max(1, Math.min(24, Number(b.valid_months) || 12));
  var out = await db.transaction(async function (q) {
    var no = await registers.nextNo(q, 'qm_certificates', 'cert_no', 'CERT', today());
    var until = dates.ymd(new Date(new Date().setMonth(new Date().getMonth() + months)));
    await q("INSERT INTO qm_certificates (cert_no, batch_id, inspection_id, cert_class, issued_on, valid_until, status, issued_by) VALUES (?, ?, ?, ?, CURDATE(), ?, 'valid', ?)",
      [no, batch.id, insp.id, cls, until, req.user.id]);
    await q("UPDATE sfm_seed_batches SET status = 'certified' WHERE id = ?", [batch.id]);
    await bus.emit(q, 'erp.seed.certified', { batch_id: batch.id, batch_no: batch.batch_no, cert_no: no, cert_class: cls, valid_until: until,
      text: 'Seed batch ' + batch.batch_no + ' certified (' + no + ')' }, { ref_id: batch.id, user_id: req.user.id });
    return { cert_no: no, valid_until: until };
  });
  res.json(out);
}));
router.post('/certificates/:id/revoke', h.wrap(async function (req, res) {
  var c = await db.one('SELECT * FROM qm_certificates WHERE id = ?', [req.params.id]);
  if (!c || c.status !== 'valid') throw h.fail(409, 'Certificate not valid', { warning: true });
  if (!(req.body && req.body.reason)) throw h.fail(400, 'Give the reason');
  await db.transaction(async function (q) {
    await q("UPDATE qm_certificates SET status = 'revoked' WHERE id = ?", [c.id]);
    await q("UPDATE sfm_seed_batches SET status = 'rejected' WHERE id = ? AND status IN ('certified', 'released')", [c.batch_id]);
    await q("INSERT INTO qm_deviations (dev_no, found_on, subject_type, batch_id, description, severity, status, raised_by) VALUES (?, CURDATE(), 'seed', ?, ?, 'critical', 'open', ?)",
      [await deviationNo(q, today()), c.batch_id, 'Certificate ' + c.cert_no + ' revoked: ' + req.body.reason, req.user.id]);
  });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ soil quality from the land register (QM-002)
router.get('/soil', h.wrap(async function (req, res) {
  var st = await db.one("SELECT id FROM qm_standards WHERE subject_type = 'soil' AND status = 'current' ORDER BY id LIMIT 1");
  var params = st ? (await standard(st.id)).params : [];
  var rows = db.num(await db.query('SELECT t.*, f.soil_no, f.crop FROM lm_soil_tests t JOIN fields f ON f.id = t.field_id JOIN (SELECT field_id, MAX(sample_date) AS d FROM lm_soil_tests ' +
    'WHERE field_id IS NOT NULL GROUP BY field_id) x ON x.field_id = t.field_id AND x.d = t.sample_date ORDER BY f.id'), ['ph', 'organic_matter', 'n_mg_kg', 'p_mg_kg', 'k_mg_kg']);
  var map = { pH: 'ph', 'Organic matter': 'organic_matter', N: 'n_mg_kg', P: 'p_mg_kg', K: 'k_mg_kg' };
  rows = rows.map(function (r) {
    var ev = evaluate(params, Object.keys(map).filter(function (k) { return r[map[k]] !== null && r[map[k]] !== undefined; }).map(function (k) { return { param: k, value: r[map[k]] }; }));
    return { field_id: r.field_id, soil_no: r.soil_no, crop: r.crop, sample_date: r.sample_date, ph: r.ph, organic_matter: r.organic_matter, n: r.n_mg_kg, p: r.p_mg_kg, k: r.k_mg_kg,
      failed: ev.failed.map(function (f) { return f.param; }), ok: !ev.failed.length };
  });
  res.json({ standard: st ? await standard(st.id) : null, fields: rows });
}));

// ------------------------------------------------------------------ overview and history (QM-014)
router.get('/overview', h.wrap(async function (req, res) {
  var from = dates.ymd(dates.addDays(new Date(), -365));
  var bySubject = db.num(await db.query("SELECT subject_type, COUNT(*) AS n, SUM(result = 'pass') AS pass, SUM(result = 'fail') AS fail, SUM(result = 'conditional') AS cond " +
    'FROM qm_inspections WHERE inspected_on >= ? GROUP BY subject_type ORDER BY n DESC', [from]), ['n', 'pass', 'fail', 'cond']);
  var dev = db.num(await db.query("SELECT severity, SUM(status <> 'closed') AS open, COUNT(*) AS n FROM qm_deviations GROUP BY severity"), ['open', 'n']);
  var overdue = await db.query("SELECT a.*, d.dev_no, u.full_name AS responsible_name FROM qm_actions a JOIN qm_deviations d ON d.id = a.deviation_id LEFT JOIN users u ON u.id = a.responsible_id " +
    "WHERE a.status = 'planned' AND a.due_date < CURDATE() ORDER BY a.due_date");
  var certs = await db.one("SELECT COUNT(*) AS n FROM qm_certificates WHERE status = 'valid' AND valid_until >= CURDATE()");
  var awaiting = await db.query("SELECT b.id, b.batch_no, b.status, c.name AS cultivar_name, b.produced_on FROM sfm_seed_batches b JOIN cultivars c ON c.id = b.cultivar_id " +
    "WHERE b.status IN ('harvested', 'processing', 'inspected') ORDER BY b.produced_on");
  var process = db.num(await db.query("SELECT quality_result, COUNT(*) AS n FROM mes_production_orders WHERE status = 'completed' AND order_date >= ? GROUP BY quality_result", [from]), ['n']);
  var history = await db.query("SELECT 'inspection' AS kind, i.id, i.insp_no AS no, i.inspected_on AS day, i.subject_type, i.result AS state, COALESCE(b.batch_no, f.soil_no, e.designation, w.code, '') AS subject " +
    'FROM qm_inspections i LEFT JOIN sfm_seed_batches b ON b.id = i.batch_id LEFT JOIN fields f ON f.id = i.field_id LEFT JOIN equipment e ON e.id = i.equipment_id ' +
    "LEFT JOIN sfm_warehouses w ON w.id = i.warehouse_id UNION ALL SELECT 'deviation', d.id, d.dev_no, d.found_on, d.subject_type, d.status, LEFT(d.description, 60) FROM qm_deviations d " +
    "UNION ALL SELECT 'certificate', c.id, c.cert_no, c.issued_on, 'seed', c.status, b.batch_no FROM qm_certificates c JOIN sfm_seed_batches b ON b.id = c.batch_id ORDER BY day DESC LIMIT 40");
  var total = bySubject.reduce(function (a, r) { return a + r.n; }, 0);
  var pass = bySubject.reduce(function (a, r) { return a + r.pass; }, 0);
  res.json({ kpi: { inspections: total, pass_pct: total ? Math.round(pass / total * 1000) / 10 : null, open_deviations: dev.reduce(function (a, d) { return a + d.open; }, 0),
    overdue_actions: overdue.length, valid_certificates: Number(certs.n), awaiting: awaiting.length },
  by_subject: bySubject, deviations: dev, overdue: overdue, awaiting: awaiting, process: process, history: history });
}));

module.exports = router;
module.exports.SUBJECTS = SUBJECTS;
