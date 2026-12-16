// ERP production planning (SRS 3.2, PL-001 .. PL-046): the plan tree (annual plans with seasonal child plans),
// crop allocation per field on the farm photo, production targets for the other enterprises, resource requirements
// by month, approval with versions and history, plan review against execution, and the crop & variety master.
// Approved annual plans feed the MES annual production schedule (MES-001). Mounted at /api/erp/pl.
//   erp_pl          prepare plans, crops & varieties
//   erp_pl_approve  approve / reject plans (never one's own submission, except administrators)
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var dates = require('../../core/dates');
var settings = require('../../core/settings');
var planning = require('../lib/planning');
var bus = require('../../core/events');

var EDITABLE = ['draft', 'rejected'];
var SECTIONS = ['crops', 'vegetables', 'fruit', 'livestock', 'sericulture', 'procurement'];
var MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

router.use(function (req, res, next) {
  if (auth.can(req.user, 'erp_pl') || auth.can(req.user, 'erp_pl_approve')) return next();
  res.status(403).json({ error: 'You do not have access to production planning' });
});
function needEdit(req) { if (!auth.can(req.user, 'erp_pl')) throw h.fail(403, 'You may view plans but not prepare them'); }
function needApprove(req) { if (!auth.can(req.user, 'erp_pl_approve')) throw h.fail(403, 'You are not authorised to approve plans'); }
// what happened to a plan goes on the event bus (core/events.js), which also tells the screens (erp.events, "plan-...")
function announce(q, what, p, user, extra) {
  return bus.emit(q, 'erp.plan.' + what, Object.assign({ id: p.id, plan_no: p.plan_no, version: p.version, name: p.name, year: p.year,
    text: (p.name || p.plan_no) + (p.version ? ' v' + p.version : '') + ' ' + what }, extra || {}), { ref_id: p.id, user_id: user.id });
}
function r2(v) { return Math.round(Number(v) * 100) / 100; }
function pad(n) { return (n < 10 ? '0' : '') + n; }

async function history(q, plan, action, from, to, comment, user) {
  await q('INSERT INTO pl_plan_history (plan_id, version, action, from_status, to_status, comment, user_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())',
    [plan.id, plan.version, action, from || null, to || null, comment || null, user ? user.id : null]);
}

async function getPlan(id) {
  var p = await db.one('SELECT p.*, d.name AS department_name, cu.full_name AS created_by_name, su.full_name AS submitted_by_name, ' +
    'du.full_name AS decided_by_name, pp.plan_no AS parent_no, pp.status AS parent_status FROM pl_plans p ' +
    'LEFT JOIN departments d ON d.id = p.department_id LEFT JOIN users cu ON cu.id = p.created_by LEFT JOIN users su ON su.id = p.submitted_by ' +
    'LEFT JOIN users du ON du.id = p.decided_by LEFT JOIN pl_plans pp ON pp.id = p.parent_id WHERE p.id = ?', [id]);
  if (!p) throw h.fail(404, 'Plan not found');
  p.mech_ratio = Number(p.mech_ratio);
  return p;
}

function editable(p) {
  if (EDITABLE.indexOf(p.status) < 0) throw h.fail(409, 'Only draft or rejected plans can be changed. Revise the plan to create a new version.', { warning: true });
}

async function deptNames() {
  var m = {};
  (await db.query('SELECT id, name FROM departments')).forEach(function (d) { m[d.id] = d.name; });
  return m;
}

async function planLines(planId, ctx) {
  var rows = db.num(await db.query('SELECT * FROM pl_crop_lines WHERE plan_id = ? ORDER BY crop, field_id', [planId]),
    ['area_ha', 'target_yield_t_ha', 'hist_yield_t_ha', 'suitability']);
  var names = await deptNames();
  return rows.map(function (l) {
    var c = planning.finishLine(planning.computeLine(l, ctx));
    c.department_name = names[c.department_id] || null;
    return c;
  });
}

async function planTargets(planId) {
  return db.num(await db.query('SELECT t.*, d.name AS department_name FROM pl_target_lines t LEFT JOIN departments d ON d.id = t.department_id ' +
    'WHERE t.plan_id = ? ORDER BY FIELD(t.section, ?), t.id', [planId, SECTIONS]), ['area_ha', 'quantity']);
}

// resources: the stored snapshot once a plan has been submitted, otherwise calculated live
async function planResources(p, lines, ctx) {
  if (EDITABLE.indexOf(p.status) < 0) {
    var stored = db.num(await db.query('SELECT resource_type, item, month, quantity, unit, cost FROM pl_resource_lines WHERE plan_id = ? ' +
      'ORDER BY resource_type, item, month', [p.id]), ['quantity', 'cost']);
    if (stored.length) return stored;
  }
  return planning.resources(lines, ctx, p.mech_ratio);
}

function resourceTotals(res) {
  var t = {};
  res.forEach(function (r) {
    var k = r.resource_type;
    var x = t[k] = t[k] || { resource_type: k, quantity: 0, unit: r.unit, cost: 0, items: {} };
    if (k !== 'material') x.quantity += r.quantity;
    x.cost += r.cost;
    x.items[r.item] = x.items[r.item] || { item: r.item, quantity: 0, unit: r.unit, cost: 0 };
    x.items[r.item].quantity = r2(x.items[r.item].quantity + r.quantity);
    x.items[r.item].cost = r2(x.items[r.item].cost + r.cost);
  });
  return Object.keys(t).map(function (k) {
    var x = t[k];
    return { resource_type: k, quantity: k === 'material' ? null : r2(x.quantity), unit: k === 'material' ? null : x.unit, cost: r2(x.cost),
      items: Object.keys(x.items).map(function (i) { return x.items[i]; }) };
  });
}

async function detail(id, user) {
  var p = await getPlan(id);
  var ctx = await planning.load();
  var lines = await planLines(p.id, ctx);
  var targets = await planTargets(p.id);
  var res = await planResources(p, lines, ctx);
  var supply = await planning.waterSupply();
  p.lines = lines;
  p.targets = targets;
  p.summary = planning.summary(lines, targets);
  p.resources = res;
  p.resource_totals = resourceTotals(res);
  p.water = planning.waterBalance(res, supply);
  p.water_supply = { pump_flow_m3h: supply.pump_flow_m3h, hours_per_day: supply.hours_per_day };
  p.history = await db.query('SELECT h.*, u.full_name AS user_name FROM pl_plan_history h LEFT JOIN users u ON u.id = h.user_id ' +
    'WHERE h.plan_id = ? ORDER BY h.at, h.id', [p.id]);
  p.versions = await db.query('SELECT id, version, status, decided_at FROM pl_plans WHERE plan_no = ? ORDER BY version', [p.plan_no]);
  p.children = await db.query('SELECT id, plan_no, version, name, crop, status, period_start, period_end FROM pl_plans WHERE parent_id = ? ORDER BY crop, version', [p.id]);
  var newer = await db.one("SELECT id, version, status FROM pl_plans WHERE plan_no = ? AND version > ? ORDER BY version DESC LIMIT 1", [p.plan_no, p.version]);
  p.newer_version = newer || null;
  if (p.plan_level === 'annual') {
    p.mes_plans = db.num(await db.query("SELECT id, variant_name, status, expected_yield_t, expected_cost FROM production_plans WHERE plan_type = 'annual' " +
      'AND erp_plan_id = ? ORDER BY variant_no', [p.id]), ['expected_yield_t', 'expected_cost']);
  }
  p.can = {
    edit: auth.can(user, 'erp_pl') && EDITABLE.indexOf(p.status) >= 0,
    submit: auth.can(user, 'erp_pl') && EDITABLE.indexOf(p.status) >= 0 && lines.length + targets.length > 0,
    withdraw: p.status === 'pending' && (p.submitted_by === user.id || user.role === 'admin'),
    decide: p.status === 'pending' && auth.can(user, 'erp_pl_approve') && (p.submitted_by !== user.id || user.role === 'admin'),
    revise: auth.can(user, 'erp_pl') && ['approved', 'rejected'].indexOf(p.status) >= 0 && !newer,
    seasonal: auth.can(user, 'erp_pl') && p.plan_level === 'annual' && p.status === 'approved',
    close: auth.can(user, 'erp_pl_approve') && p.status === 'approved' && p.year < new Date().getFullYear(),
    remove: auth.can(user, 'erp_pl') && p.status === 'draft' && p.version === 1 && !p.children.length
  };
  return p;
}

// ------------------------------------------------------------------ reference data
router.get('/meta', h.wrap(async function (req, res) {
  var crops = db.num(await db.query('SELECT * FROM crop_types ORDER BY planted DESC, name'), ['typical_yield_t_ha', 'harvest_moisture_max',
    'harvest_moisture_min', 'storage_moisture']);
  var cultivars = db.num(await db.query('SELECT * FROM cultivars ORDER BY crop, id'), ['potential_yield', 'seed_price', 'ph_min', 'ph_max',
    'seed_rate_kg_ha', 'seed_recovery']);
  var depts = await db.query("SELECT id, code, name, level, parent_id, crop FROM departments WHERE status = 'active' ORDER BY level, sort_order, id");
  var seasons = await db.query('SELECT * FROM pl_crop_seasons');
  var years = (await db.query('SELECT DISTINCT year FROM pl_plans ORDER BY year')).map(function (r) { return r.year; });
  res.json({ crops: crops, cultivars: cultivars, departments: depts, seasons: seasons, sections: SECTIONS, years: years,
    mech_ratio: await settings.num('planning.mech_ratio', 0.5),
    can: { edit: auth.can(req.user, 'erp_pl'), approve: auth.can(req.user, 'erp_pl_approve') } });
}));

// fields with their land data and the suitability of every active variety (PL-003, PL-004)
router.get('/suitability', h.wrap(async function (req, res) {
  var ctx = await planning.load();
  var active = ctx.cultivars.filter(function (c) { return c.status === 'active'; });
  res.json(ctx.fields.map(function (f) {
    return { field_id: f.id, soil_no: f.soil_no, crop: f.crop, area_ha: f.area_ha, grade: f.grade, ph: f.ph, paddy: f.paddy, status: f.status,
      options: active.map(function (c) {
        var s = planning.suitability(f, c);
        return { cultivar_id: c.id, cultivar_name: c.name, crop: c.crop, score: s.score, target_yield_t_ha: r2(c.potential_yield * s.score), reasons: s.reasons };
      }).sort(function (a, b) { return b.score - a.score; }) };
  }));
}));

// ------------------------------------------------------------------ plan tree (PL-041)
router.get('/tree', h.wrap(async function (req, res) {
  var year = parseInt(req.query.year || new Date().getFullYear(), 10);
  var rows = await db.query('SELECT p.id, p.plan_no, p.name, p.plan_level, p.year, p.crop, p.parent_id, p.version, p.previous_id, p.status, ' +
    'p.period_start, p.period_end, p.submitted_at, p.decided_at, u.full_name AS decided_by_name, ' +
    '(SELECT COALESCE(SUM(l.area_ha), 0) FROM pl_crop_lines l WHERE l.plan_id = p.id) AS area_ha ' +
    'FROM pl_plans p LEFT JOIN users u ON u.id = p.decided_by WHERE p.year = ? ORDER BY p.plan_level, p.plan_no, p.version', [year]);
  db.num(rows, ['area_ha']);
  var latest = {};
  rows.forEach(function (r) { if (!latest[r.plan_no] || latest[r.plan_no].version < r.version) latest[r.plan_no] = r; });
  rows.forEach(function (r) { r.latest = latest[r.plan_no].id === r.id; });
  var annual = rows.filter(function (r) { return r.plan_level === 'annual'; });
  annual.forEach(function (a) { a.children = rows.filter(function (r) { return r.parent_id === a.id; }); });
  res.json({ year: year, plans: annual, current: (annual.filter(function (a) { return a.status === 'approved' || a.status === 'closed'; }).pop() || null) });
}));

router.get('/plans/:id', h.wrap(async function (req, res) { res.json(await detail(req.params.id, req.user)); }));

// ------------------------------------------------------------------ create / edit (PL-001, PL-042)
router.post('/plans', h.wrap(async function (req, res) {
  needEdit(req);
  var b = req.body || {};
  var year = parseInt(b.year, 10);
  if (!(year >= 2000 && year <= 2100)) throw h.fail(400, 'Plan year is required');
  var planNo = 'PL-' + year + '-A';
  var open = await db.one("SELECT id, version, status FROM pl_plans WHERE plan_no = ? ORDER BY version DESC LIMIT 1", [planNo]);
  if (open) throw h.fail(409, 'An annual plan for ' + year + ' already exists (version ' + open.version + ', ' + open.status + '). Revise it instead.', { warning: true, plan_id: open.id });
  var ctx = await planning.load();
  var mech = b.mech_ratio === undefined ? await settings.num('planning.mech_ratio', 0.5) : Number(b.mech_ratio);
  if (!(mech >= 0 && mech <= 1)) throw h.fail(400, 'Mechanisation ratio must be between 0 and 1');
  var root = await db.one('SELECT id FROM departments WHERE parent_id IS NULL ORDER BY id LIMIT 1');
  var id = await db.transaction(async function (q) {
    var r = await q("INSERT INTO pl_plans (plan_no, name, plan_level, year, version, period_start, period_end, status, department_id, mech_ratio, notes, " +
      "created_by, created_at, updated_by, updated_at) VALUES (?, ?, 'annual', ?, 1, ?, ?, 'draft', ?, ?, ?, ?, NOW(), ?, NOW())",
    [planNo, b.name || 'Annual production plan ' + year, year, year + '-01-01', year + '-12-31', root.id, mech, b.notes || null, req.user.id, req.user.id]);
    var plan = { id: r.insertId, version: 1 };
    // start from the current land allocation: every active field with its present variety and work team
    var lines = ctx.fields.filter(function (f) { return f.status === 'active'; }).map(function (f) { return planning.defaultLine(f, null, ctx); });
    if (b.optimise) lines = planning.optimiseVarieties(lines, ctx, b.max_share);
    await insertLines(q, plan.id, lines);
    await history(q, plan, 'created', null, 'draft', b.optimise ? 'Created with optimised variety choice' : 'Created from the current land allocation', req.user);
    await announce(q, 'created', { id: plan.id, plan_no: planNo, version: 1, name: b.name || 'Annual production plan ' + year, year: year }, req.user);
    return plan.id;
  });
  res.json({ ok: true, id: id, message: 'Annual plan ' + year + ' created as a draft.' });
}));

async function insertLines(q, planId, lines) {
  if (!lines.length) return;
  await q('INSERT INTO pl_crop_lines (plan_id, field_id, crop, cultivar_id, department_id, area_ha, target_yield_t_ha, hist_yield_t_ha, suitability, ' +
    'sowing_date, harvest_date, notes) VALUES ?', [lines.map(function (l) {
    return [planId, l.field_id, l.crop, l.cultivar_id, l.department_id || null, l.area_ha, l.target_yield_t_ha, l.hist_yield_t_ha === undefined ? null : l.hist_yield_t_ha,
      l.suitability === undefined ? null : l.suitability, l.sowing_date || null, l.harvest_date || null, l.notes || null];
  })]);
}

router.put('/plans/:id', h.wrap(async function (req, res) {
  needEdit(req);
  var p = await getPlan(req.params.id);
  editable(p);
  var b = req.body || {};
  if (b.name !== undefined && !String(b.name).trim()) throw h.fail(400, 'Plan name is required');
  if (b.mech_ratio !== undefined && !(Number(b.mech_ratio) >= 0 && Number(b.mech_ratio) <= 1)) throw h.fail(400, 'Mechanisation ratio must be between 0 and 1');
  await db.transaction(async function (q) {
    await q('UPDATE pl_plans SET name = ?, notes = ?, mech_ratio = ?, updated_by = ?, updated_at = NOW() WHERE id = ?',
      [b.name !== undefined ? String(b.name).trim() : p.name, b.notes !== undefined ? b.notes : p.notes,
        b.mech_ratio !== undefined ? Number(b.mech_ratio) : p.mech_ratio, req.user.id, p.id]);
    await history(q, p, 'edited', p.status, p.status, 'Plan header changed', req.user);
  });
  res.json(await detail(p.id, req.user));
}));

router.delete('/plans/:id', h.wrap(async function (req, res) {
  needEdit(req);
  var p = await getPlan(req.params.id);
  if (p.status !== 'draft' || p.version !== 1) throw h.fail(409, 'Only a first-version draft can be deleted', { warning: true });
  var kids = await db.one('SELECT COUNT(*) AS n FROM pl_plans WHERE parent_id = ?', [p.id]);
  if (kids.n) throw h.fail(409, 'The plan has seasonal plans', { warning: true });
  await db.transaction(async function (q) {
    await q('DELETE FROM pl_crop_lines WHERE plan_id = ?', [p.id]);
    await q('DELETE FROM pl_target_lines WHERE plan_id = ?', [p.id]);
    await q('DELETE FROM pl_resource_lines WHERE plan_id = ?', [p.id]);
    await q('DELETE FROM pl_plan_history WHERE plan_id = ?', [p.id]);
    await q('DELETE FROM pl_plans WHERE id = ?', [p.id]);
  });
  res.json({ ok: true });
}));

// crop allocation per field (PL-002 .. PL-014): replaces the plan's crop lines
async function validateLines(p, input, ctx) {
  if (!Array.isArray(input)) throw h.fail(400, 'lines must be a list');
  var seen = {};
  return input.map(function (x, i) {
    var row = 'Line ' + (i + 1) + ': ';
    var f = ctx.fieldById[x.field_id];
    if (!f) throw h.fail(400, row + 'field not found');
    if (seen[f.id]) throw h.fail(400, row + 'field ' + f.soil_no + ' is allocated twice');
    seen[f.id] = true;
    var c = ctx.cultivarById[x.cultivar_id];
    if (!c) throw h.fail(400, row + 'variety not found');
    if (p.plan_level === 'seasonal' && c.crop !== p.crop) throw h.fail(400, row + 'a ' + p.crop + ' season plan can only hold ' + p.crop + ' varieties');
    var area = Number(x.area_ha === undefined ? f.area_ha : x.area_ha);
    if (!(area > 0)) throw h.fail(400, row + 'area must be greater than zero');
    if (area > f.area_ha + 1e-6) throw h.fail(400, row + 'area ' + area + ' ha exceeds field ' + f.soil_no + ' (' + f.area_ha + ' ha)');
    var s = planning.suitability(f, c);
    if (s.score <= 0) throw h.fail(400, row + c.name + ' cannot be grown on ' + f.soil_no + ': ' + s.reasons.join(', '));
    var target = x.target_yield_t_ha === undefined || x.target_yield_t_ha === null || x.target_yield_t_ha === '' ? planning.targetYield(f, c) : Number(x.target_yield_t_ha);
    if (!(target > 0 && target <= c.potential_yield * 1.2)) throw h.fail(400, row + 'planned yield must be between 0 and ' + r2(c.potential_yield * 1.2) + ' t/ha for ' + c.name);
    if (x.sowing_date && x.harvest_date && x.harvest_date <= x.sowing_date) throw h.fail(400, row + 'harvest must be after sowing');
    return { field_id: f.id, crop: c.crop, cultivar_id: c.id, department_id: x.department_id || f.department_id, area_ha: area, target_yield_t_ha: target,
      hist_yield_t_ha: null, suitability: s.score, sowing_date: x.sowing_date || null, harvest_date: x.harvest_date || null, notes: x.notes || null };
  });
}

router.put('/plans/:id/lines', h.wrap(async function (req, res) {
  needEdit(req);
  var p = await getPlan(req.params.id);
  editable(p);
  var ctx = await planning.load();
  var lines = await validateLines(p, (req.body || {}).lines, ctx);
  lines.forEach(function (l) { l.hist_yield_t_ha = planning.computeLine(l, ctx).hist_yield_t_ha; });
  await db.transaction(async function (q) {
    await q('DELETE FROM pl_crop_lines WHERE plan_id = ?', [p.id]);
    await insertLines(q, p.id, lines);
    await q('UPDATE pl_plans SET updated_by = ?, updated_at = NOW() WHERE id = ?', [req.user.id, p.id]);
    await history(q, p, 'edited', p.status, p.status, 'Crop allocation: ' + lines.length + ' fields', req.user);
  });
  res.json(await detail(p.id, req.user));
}));

// PL-005: proposed variety choice (not saved unless apply = true)
router.post('/plans/:id/suggest', h.wrap(async function (req, res) {
  var p = await getPlan(req.params.id);
  var ctx = await planning.load();
  var current = await planLines(p.id, ctx);
  var maxShare = Number((req.body || {}).max_share) || 0.5;
  if (maxShare < 0.2 || maxShare > 1) throw h.fail(400, 'Maximum variety share must be between 0.2 and 1');
  var proposed = planning.optimiseVarieties(current, ctx, maxShare);
  var names = await deptNames();
  proposed.forEach(function (l) { l.department_name = names[l.department_id] || null; });
  var before = planning.summary(current, []).totals;
  var after = planning.summary(proposed, []).totals;
  var changes = proposed.filter(function (l, i) { return l.cultivar_id !== current[i].cultivar_id; }).map(function (l) {
    var old = current.filter(function (c) { return c.field_id === l.field_id; })[0];
    return { field_id: l.field_id, soil_no: l.soil_no, from: old.cultivar_name, to: l.cultivar_name, from_yield: old.target_yield_t_ha, to_yield: l.target_yield_t_ha };
  });
  if ((req.body || {}).apply) {
    needEdit(req);
    editable(p);
    await db.transaction(async function (q) {
      await q('DELETE FROM pl_crop_lines WHERE plan_id = ?', [p.id]);
      await insertLines(q, p.id, proposed);
      await history(q, p, 'edited', p.status, p.status, 'Optimised variety choice applied (' + changes.length + ' fields changed)', req.user);
    });
  }
  res.json({ max_share: maxShare, changes: changes, lines: proposed, before: before, after: after, applied: !!(req.body || {}).apply });
}));

// production targets of the other enterprises (PL-015 .. PL-032)
router.put('/plans/:id/targets', h.wrap(async function (req, res) {
  needEdit(req);
  var p = await getPlan(req.params.id);
  editable(p);
  var input = (req.body || {}).targets;
  if (!Array.isArray(input)) throw h.fail(400, 'targets must be a list');
  var rows = input.map(function (t, i) {
    var row = 'Target ' + (i + 1) + ': ';
    if (SECTIONS.indexOf(t.section) < 0) throw h.fail(400, row + 'section must be one of ' + SECTIONS.join(', '));
    if (!t.item || !String(t.item).trim()) throw h.fail(400, row + 'item is required');
    if (!(Number(t.quantity) >= 0)) throw h.fail(400, row + 'quantity must be zero or more');
    if (!t.unit) throw h.fail(400, row + 'unit is required');
    if (t.area_ha !== undefined && t.area_ha !== null && t.area_ha !== '' && !(Number(t.area_ha) >= 0)) throw h.fail(400, row + 'area cannot be negative');
    return [p.id, t.section, String(t.item).trim(), t.area_ha === '' || t.area_ha === undefined ? null : t.area_ha, Number(t.quantity), t.unit, t.department_id || null, t.notes || null];
  });
  await db.transaction(async function (q) {
    await q('DELETE FROM pl_target_lines WHERE plan_id = ?', [p.id]);
    if (rows.length) await q('INSERT INTO pl_target_lines (plan_id, section, item, area_ha, quantity, unit, department_id, notes) VALUES ?', [rows]);
    await history(q, p, 'edited', p.status, p.status, 'Production targets: ' + rows.length + ' items', req.user);
  });
  res.json(await detail(p.id, req.user));
}));

// ------------------------------------------------------------------ approval workflow (PL-043 .. PL-046)
router.post('/plans/:id/submit', h.wrap(async function (req, res) {
  needEdit(req);
  var p = await getPlan(req.params.id);
  editable(p);
  if (p.plan_level === 'seasonal' && p.parent_status !== 'approved') throw h.fail(409, 'The annual plan this season plan belongs to is not approved', { warning: true });
  var ctx = await planning.load();
  var lines = await planLines(p.id, ctx);
  var targets = await planTargets(p.id);
  if (!lines.length && !targets.length) throw h.fail(400, 'The plan has no crop allocation and no production targets');
  var res0 = planning.resources(lines, ctx, p.mech_ratio);
  await db.transaction(async function (q) {
    await q('DELETE FROM pl_resource_lines WHERE plan_id = ?', [p.id]);
    if (res0.length) {
      await q('INSERT INTO pl_resource_lines (plan_id, resource_type, item, month, quantity, unit, cost) VALUES ?',
        [res0.map(function (r) { return [p.id, r.resource_type, r.item, r.month, r.quantity, r.unit, r.cost]; })]);
    }
    // the stored per-line history figures are refreshed at submission, so approvers compare with current data
    for (var i = 0; i < lines.length; i++) {
      await q('UPDATE pl_crop_lines SET hist_yield_t_ha = ? WHERE id = ?', [lines[i].hist_yield_t_ha, lines[i].id]);
    }
    await q("UPDATE pl_plans SET status = 'pending', submitted_by = ?, submitted_at = NOW(), decided_by = NULL, decided_at = NULL, " +
      'decision_comment = NULL WHERE id = ?', [req.user.id, p.id]);
    await history(q, p, 'submitted', p.status, 'pending', (req.body || {}).comment, req.user);
    await announce(q, 'submitted', p, req.user);
  });
  res.json({ ok: true, message: p.name + ' (v' + p.version + ') was submitted for approval.' });
}));

router.post('/plans/:id/withdraw', h.wrap(async function (req, res) {
  var p = await getPlan(req.params.id);
  if (p.status !== 'pending') throw h.fail(409, 'The plan is not waiting for approval', { warning: true });
  if (p.submitted_by !== req.user.id && req.user.role !== 'admin') throw h.fail(403, 'Only the person who submitted the plan can withdraw it');
  await db.transaction(async function (q) {
    await q("UPDATE pl_plans SET status = 'draft' WHERE id = ?", [p.id]);
    await q('DELETE FROM pl_resource_lines WHERE plan_id = ?', [p.id]);
    await history(q, p, 'withdrawn', 'pending', 'draft', (req.body || {}).comment, req.user);
  });
  res.json({ ok: true, message: 'Submission withdrawn; the plan is a draft again.' });
}));

// apply an approved annual plan's allocation to the land register: variety and work team per field (LM link)
async function applyToFields(q, lines, ctx, user, planNo) {
  var changed = 0;
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i];
    var f = ctx.fieldById[l.field_id];
    if (!f) continue;
    if (f.cultivar_id !== l.cultivar_id) {
      var oldC = ctx.cultivarById[f.cultivar_id];
      await q('UPDATE fields SET crop = ?, cultivar_id = ? WHERE id = ?', [l.crop, l.cultivar_id, f.id]);
      await q("INSERT INTO lm_land_events (field_id, event_date, event_type, title, old_value, new_value, area_ha, state, notes, recorded_by, created_at) " +
        "VALUES (?, CURDATE(), 'cropping', 'Variety changed by approved plan', ?, ?, ?, 'done', ?, ?, NOW())",
      [f.id, oldC ? oldC.name : null, ctx.cultivarById[l.cultivar_id].name, l.area_ha, planNo, user.id]);
      changed++;
    }
    if (l.department_id && f.department_id !== l.department_id) {
      await q('UPDATE fields SET department_id = ? WHERE id = ?', [l.department_id, f.id]);
      await q("INSERT INTO lm_land_events (field_id, event_date, event_type, title, old_value, new_value, area_ha, state, notes, recorded_by, created_at) " +
        "VALUES (?, CURDATE(), 'allocation', 'Allocated by approved plan', ?, ?, ?, 'done', ?, ?, NOW())",
      [f.id, f.department_id, l.department_id, l.area_ha, planNo, user.id]);
      changed++;
    }
  }
  return changed;
}

router.post('/plans/:id/decide', h.wrap(async function (req, res) {
  needApprove(req);
  var b = req.body || {};
  var p = await getPlan(req.params.id);
  if (p.status !== 'pending') throw h.fail(409, 'The plan is not waiting for approval', { warning: true });
  if (p.submitted_by === req.user.id && req.user.role !== 'admin') throw h.fail(403, 'You cannot decide on a plan you submitted yourself');
  if (['approve', 'reject'].indexOf(b.decision) < 0) throw h.fail(400, 'decision must be approve or reject');
  if (b.decision === 'reject' && !(b.comment && String(b.comment).trim())) throw h.fail(400, 'Give the reason for rejecting the plan');
  var to = b.decision === 'approve' ? 'approved' : 'rejected';
  var applied = 0;
  await db.transaction(async function (q) {
    await q('UPDATE pl_plans SET status = ?, decided_by = ?, decided_at = NOW(), decision_comment = ? WHERE id = ?', [to, req.user.id, b.comment || null, p.id]);
    await history(q, p, to, 'pending', to, b.comment, req.user);
    await announce(q, to, p, req.user, { by: req.user.full_name });
    if (to !== 'approved') return;
    // earlier approved versions are replaced by this one
    var old = await q("SELECT id, version, status FROM pl_plans WHERE plan_no = ? AND version < ? AND status = 'approved'", [p.plan_no, p.version]);
    for (var i = 0; i < old.length; i++) {
      await q("UPDATE pl_plans SET status = 'superseded' WHERE id = ?", [old[i].id]);
      await history(q, old[i], 'superseded', 'approved', 'superseded', 'Replaced by version ' + p.version, req.user);
    }
    if (p.plan_level === 'annual' && b.apply_to_fields) {
      var ctx = await planning.load();
      applied = await applyToFields(q, await planLines(p.id, ctx), ctx, req.user, p.plan_no + ' v' + p.version);
      if (applied) await history(q, p, 'applied', to, to, applied + ' field changes written to the land register', req.user);
    }
  });
  res.json({ ok: true, status: to, applied: applied,
    message: p.name + ' v' + p.version + (to === 'approved' ? ' approved.' + (p.plan_level === 'annual' ? ' MES will build the annual production schedule from it.' : '') : ' rejected.') });
}));

// a new version of an approved or rejected plan (the old one stays for the history)
router.post('/plans/:id/revise', h.wrap(async function (req, res) {
  needEdit(req);
  var p = await getPlan(req.params.id);
  if (['approved', 'rejected'].indexOf(p.status) < 0) throw h.fail(409, 'Only approved or rejected plans are revised; edit the draft instead', { warning: true });
  var newer = await db.one('SELECT id, version FROM pl_plans WHERE plan_no = ? AND version > ?', [p.plan_no, p.version]);
  if (newer) throw h.fail(409, 'Version ' + newer.version + ' of this plan already exists', { warning: true, plan_id: newer.id });
  var reason = (req.body || {}).comment;
  if (!(reason && String(reason).trim())) throw h.fail(400, 'Give the reason for the revision');
  var id = await db.transaction(async function (q) {
    var r = await q('INSERT INTO pl_plans (plan_no, name, plan_level, year, crop, parent_id, version, previous_id, period_start, period_end, status, ' +
      "department_id, mech_ratio, notes, created_by, created_at, updated_by, updated_at) SELECT plan_no, name, plan_level, year, crop, parent_id, version + 1, id, " +
      "period_start, period_end, 'draft', department_id, mech_ratio, notes, ?, NOW(), ?, NOW() FROM pl_plans WHERE id = ?", [req.user.id, req.user.id, p.id]);
    var nid = r.insertId;
    await q('INSERT INTO pl_crop_lines (plan_id, field_id, crop, cultivar_id, department_id, area_ha, target_yield_t_ha, hist_yield_t_ha, suitability, sowing_date, ' +
      'harvest_date, notes) SELECT ?, field_id, crop, cultivar_id, department_id, area_ha, target_yield_t_ha, hist_yield_t_ha, suitability, sowing_date, harvest_date, notes ' +
      'FROM pl_crop_lines WHERE plan_id = ?', [nid, p.id]);
    await q('INSERT INTO pl_target_lines (plan_id, section, item, area_ha, quantity, unit, department_id, notes) SELECT ?, section, item, area_ha, quantity, unit, ' +
      'department_id, notes FROM pl_target_lines WHERE plan_id = ?', [nid, p.id]);
    await history(q, { id: nid, version: p.version + 1 }, 'revised', null, 'draft', 'Revision of v' + p.version + ': ' + reason, req.user);
    return nid;
  });
  res.json({ ok: true, id: id, message: 'Version ' + (p.version + 1) + ' created as a draft. Version ' + p.version + ' stays in force until the new one is approved.' });
}));

router.post('/plans/:id/close', h.wrap(async function (req, res) {
  needApprove(req);
  var p = await getPlan(req.params.id);
  if (p.status !== 'approved') throw h.fail(409, 'Only an approved plan can be closed', { warning: true });
  if (p.year >= new Date().getFullYear()) throw h.fail(409, 'A plan is closed after its year has ended', { warning: true });
  await db.transaction(async function (q) {
    await q("UPDATE pl_plans SET status = 'closed' WHERE id = ? OR (parent_id = ? AND status = 'approved')", [p.id, p.id]);
    await history(q, p, 'closed', 'approved', 'closed', (req.body || {}).comment, req.user);
  });
  res.json({ ok: true, message: p.name + ' closed.' });
}));

// ------------------------------------------------------------------ seasonal plans (PL-041)
function lastDay(y, m) { return m === 2 && y % 4 === 0 ? 29 : MONTH_DAYS[m - 1]; }
function doyDate(year, doy) { return dates.ymd(dates.addDays(new Date(year, 0, 1), doy)); }

// one seasonal plan per crop of an approved annual plan, the season taken from pl_crop_seasons
router.post('/plans/:id/seasonal', h.wrap(async function (req, res) {
  needEdit(req);
  var p = await getPlan(req.params.id);
  if (p.plan_level !== 'annual' || p.status !== 'approved') throw h.fail(409, 'Seasonal plans are prepared from an approved annual plan', { warning: true });
  var ctx = await planning.load();
  var lines = await planLines(p.id, ctx);
  var crops = {};
  lines.forEach(function (l) { crops[l.crop] = true; });
  var created = [];
  await db.transaction(async function (q) {
    for (var i = 0; i < ctx.seasons.length; i++) {
      var s = ctx.seasons[i];
      if (!crops[s.crop]) continue;
      var no = 'PL-' + p.year + '-S-' + s.crop.toUpperCase();
      var exist = await q("SELECT id FROM pl_plans WHERE plan_no = ? AND parent_id = ? AND status <> 'superseded'", [no, p.id]);
      if (exist.length) continue;
      var vRow = await q('SELECT COALESCE(MAX(version), 0) AS v FROM pl_plans WHERE plan_no = ?', [no]);
      var version = Number(vRow[0].v) + 1;
      var y0 = p.year + Number(s.start_year_offset);
      var ps = y0 + '-' + pad(s.start_month) + '-01';
      var pe = p.year + '-' + pad(s.end_month) + '-' + lastDay(p.year, s.end_month);
      var r = await q("INSERT INTO pl_plans (plan_no, name, plan_level, year, crop, parent_id, version, period_start, period_end, status, department_id, mech_ratio, " +
        "notes, created_by, created_at, updated_by, updated_at) VALUES (?, ?, 'seasonal', ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, NOW(), ?, NOW())",
      [no, s.season_name + ' ' + p.year, p.year, s.crop, p.id, version, ps, pe, p.department_id, p.mech_ratio, 'From ' + p.plan_no + ' v' + p.version, req.user.id, req.user.id]);
      // sowing / transplanting and harvest windows from the process norms
      var sow = ctx.norms.filter(function (n) { return n.crop === s.crop && /^(Sowing|Transplanting)/.test(n.process); })[0];
      var harv = ctx.norms.filter(function (n) { return n.crop === s.crop && /^Harvest/.test(n.process); })[0];
      var sowYear = s.crop === 'wheat' ? y0 : p.year;
      var cropLines = lines.filter(function (l) { return l.crop === s.crop; }).map(function (l) {
        return Object.assign({}, l, { sowing_date: sow ? doyDate(sowYear, sow.start_doy) : null, harvest_date: harv ? doyDate(p.year, harv.start_doy) : null });
      });
      await insertLines(q, r.insertId, cropLines);
      await history(q, { id: r.insertId, version: version }, 'created', null, 'draft', 'Seasonal plan from ' + p.plan_no + ' v' + p.version, req.user);
      created.push({ id: r.insertId, plan_no: no, crop: s.crop });
    }
  });
  res.json({ ok: true, created: created, message: created.length ? created.length + ' seasonal plan(s) created.' : 'All seasonal plans already exist.' });
}));

// ------------------------------------------------------------------ approval queue and history
router.get('/approvals', h.wrap(async function (req, res) {
  var rows = await db.query('SELECT p.id, p.plan_no, p.version, p.name, p.plan_level, p.year, p.crop, p.status, p.submitted_at, p.submitted_by, ' +
    'su.full_name AS submitted_by_name, (SELECT COALESCE(SUM(area_ha), 0) FROM pl_crop_lines l WHERE l.plan_id = p.id) AS area_ha, ' +
    '(SELECT COUNT(*) FROM pl_target_lines t WHERE t.plan_id = p.id) AS targets, ' +
    "(SELECT COALESCE(SUM(cost), 0) FROM pl_resource_lines r WHERE r.plan_id = p.id AND r.resource_type = 'funding') AS funding " +
    "FROM pl_plans p LEFT JOIN users su ON su.id = p.submitted_by WHERE p.status = 'pending' ORDER BY p.submitted_at");
  db.num(rows, ['area_ha', 'funding']);
  rows.forEach(function (r) { r.can_decide = auth.can(req.user, 'erp_pl_approve') && (r.submitted_by !== req.user.id || req.user.role === 'admin'); });
  var decided = await db.query('SELECT h.*, p.plan_no, p.name, u.full_name AS user_name FROM pl_plan_history h JOIN pl_plans p ON p.id = h.plan_id ' +
    "LEFT JOIN users u ON u.id = h.user_id WHERE h.action IN ('approved', 'rejected') ORDER BY h.at DESC, h.id DESC LIMIT 20");
  res.json({ pending: rows, decided: decided });
}));

router.get('/history', h.wrap(async function (req, res) {
  var where = ['1 = 1'];
  var params = [];
  if (req.query.plan_no) { where.push('p.plan_no = ?'); params.push(req.query.plan_no); }
  if (req.query.year) { where.push('p.year = ?'); params.push(req.query.year); }
  res.json(await db.query('SELECT h.*, p.plan_no, p.name, p.plan_level, u.full_name AS user_name FROM pl_plan_history h JOIN pl_plans p ON p.id = h.plan_id ' +
    'LEFT JOIN users u ON u.id = h.user_id WHERE ' + where.join(' AND ') + ' ORDER BY h.at DESC, h.id DESC LIMIT 300', params));
}));

// ------------------------------------------------------------------ plan review (PL-046): plan against execution and results
router.get('/review', h.wrap(async function (req, res) {
  var year = parseInt(req.query.year || new Date().getFullYear(), 10);
  var plan = await db.one("SELECT id FROM pl_plans WHERE plan_level = 'annual' AND year = ? AND status IN ('approved', 'closed') ORDER BY version DESC LIMIT 1", [year]);
  if (!plan) return res.json({ year: year, plan: null, message: 'There is no approved annual plan for ' + year });
  var ctx = await planning.load();
  var p = await getPlan(plan.id);
  var lines = await planLines(p.id, ctx);
  // results: the recorded yield of that year, else the latest harvest assessment (expected yield, share harvested)
  var actual = {};
  db.num(await db.query('SELECT field_id, cultivar_id, yield_t_ha FROM yield_history WHERE year = ?', [year]), ['yield_t_ha']).forEach(function (y) {
    actual[y.field_id] = { yield_t_ha: y.yield_t_ha, source: 'recorded', cultivar_id: y.cultivar_id };
  });
  if (year >= new Date().getFullYear()) {
    db.num(await db.query('SELECT hc.field_id, hc.expected_yield_t_ha, hc.harvested_pct, hc.readiness FROM harvest_conditions hc JOIN ' +
      '(SELECT field_id, MAX(assessed_on) AS d FROM harvest_conditions WHERE YEAR(assessed_on) = ? GROUP BY field_id) m ON m.field_id = hc.field_id AND m.d = hc.assessed_on',
    [year]), ['expected_yield_t_ha', 'harvested_pct']).forEach(function (c) {
      if (!actual[c.field_id]) actual[c.field_id] = { yield_t_ha: c.expected_yield_t_ha, source: 'assessed', harvested_pct: c.harvested_pct, readiness: c.readiness };
    });
  }
  var fields = lines.map(function (l) {
    var a = actual[l.field_id];
    var ay = a ? a.yield_t_ha : null;
    return { field_id: l.field_id, soil_no: l.soil_no, crop: l.crop, cultivar_name: l.cultivar_name, area_ha: l.area_ha, planned_t_ha: l.target_yield_t_ha,
      actual_t_ha: ay, source: a ? a.source : null, planned_t: l.expected_t, actual_t: ay === null ? null : r2(ay * l.area_ha),
      variance_pct: ay === null ? null : Math.round(1000 * (ay - l.target_yield_t_ha) / l.target_yield_t_ha) / 10 };
  });
  var crops = {};
  fields.forEach(function (f) {
    var c = crops[f.crop] = crops[f.crop] || { crop: f.crop, area_ha: 0, planned_t: 0, actual_t: 0, actual_area: 0, fields: 0, with_result: 0 };
    c.fields++;
    c.area_ha = r2(c.area_ha + f.area_ha);
    c.planned_t = r2(c.planned_t + f.planned_t);
    if (f.actual_t !== null) { c.actual_t = r2(c.actual_t + f.actual_t); c.actual_area = r2(c.actual_area + f.area_ha); c.with_result++; }
  });
  // MES execution: the work orders of the MES annual schedule derived from this plan (or the one ratified that year)
  var mes = await db.one("SELECT id, variant_name, erp_plan_id FROM production_plans WHERE plan_type = 'annual' AND YEAR(period_start) = ? AND status = 'submitted' " +
    'ORDER BY (erp_plan_id = ?) DESC, id DESC LIMIT 1', [year, p.id]);
  var execution = [];
  if (mes) {
    execution = db.num(await db.query('SELECT crop, process, MIN(start_date) AS start_date, MAX(end_date) AS end_date, SUM(planned_qty) AS planned_ha, ' +
      'SUM(executed_qty) AS executed_ha FROM plan_tasks WHERE plan_id = ? GROUP BY crop, process ORDER BY crop, MIN(start_date)', [mes.id]),
    ['planned_ha', 'executed_ha']);
    var today = dates.today();
    execution.forEach(function (e) {
      e.progress_pct = e.planned_ha ? Math.round(1000 * e.executed_ha / e.planned_ha) / 10 : 0;
      e.state = e.progress_pct >= 99.9 ? 'done' : e.end_date < today ? 'late' : e.start_date > today ? 'not started' : 'in progress';
    });
  }
  res.json({ year: year, plan: { id: p.id, plan_no: p.plan_no, version: p.version, name: p.name, status: p.status },
    crops: Object.keys(crops).map(function (k) {
      var c = crops[k];
      c.actual_t_ha = c.actual_area ? r2(c.actual_t / c.actual_area) : null;
      c.planned_t_ha = c.area_ha ? r2(c.planned_t / c.area_ha) : null;
      return c;
    }), fields: fields, mes_plan: mes || null, execution: execution, targets: await planTargets(p.id) });
}));

// ------------------------------------------------------------------ crops and varieties (PL-002, PL-003)
router.get('/crops', h.wrap(async function (req, res) {
  var crops = db.num(await db.query('SELECT c.*, (SELECT COUNT(*) FROM cultivars v WHERE v.crop = c.code) AS varieties, ' +
    '(SELECT COALESCE(SUM(area_ha), 0) FROM fields f WHERE f.crop = c.code) AS area_ha FROM crop_types c ORDER BY c.planted DESC, c.name'),
  ['typical_yield_t_ha', 'harvest_moisture_max', 'harvest_moisture_min', 'storage_moisture', 'area_ha']);
  var cultivars = db.num(await db.query('SELECT v.*, (SELECT COUNT(*) FROM fields f WHERE f.cultivar_id = v.id) AS fields, ' +
    '(SELECT COALESCE(SUM(area_ha), 0) FROM fields f WHERE f.cultivar_id = v.id) AS area_ha, ' +
    '(SELECT ROUND(AVG(yield_t_ha), 2) FROM yield_history y WHERE y.cultivar_id = v.id) AS hist_yield_t_ha FROM cultivars v ORDER BY v.crop, v.id'),
  ['potential_yield', 'seed_price', 'ph_min', 'ph_max', 'seed_rate_kg_ha', 'seed_recovery', 'area_ha', 'hist_yield_t_ha', 'base_temp', 'phyllochron', 'max_leaves', 'max_tillers']);
  res.json({ crops: crops, cultivars: cultivars });
}));

function checkCrop(b, isNew) {
  if (isNew && !/^[a-z][a-z0-9_]{1,9}$/.test(b.code || '')) throw h.fail(400, 'Crop code: 2-10 lower-case letters or digits');
  if (!b.name || !String(b.name).trim()) throw h.fail(400, 'Crop name is required');
  if (!/^#[0-9a-fA-F]{6}$/.test(b.color || '')) throw h.fail(400, 'Colour must be #RRGGBB');
  if (!(Number(b.typical_yield_t_ha) > 0 && Number(b.typical_yield_t_ha) < 100)) throw h.fail(400, 'Typical yield must be between 0 and 100 t/ha');
  var mx = Number(b.harvest_moisture_max);
  var mn = Number(b.harvest_moisture_min);
  if (!(mn > 0 && mx > mn && mx < 60)) throw h.fail(400, 'Harvest moisture: minimum must be below maximum (0-60 %)');
}

router.post('/crops', h.wrap(async function (req, res) {
  needEdit(req);
  var b = req.body || {};
  checkCrop(b, true);
  if (await db.one('SELECT code FROM crop_types WHERE code = ?', [b.code])) throw h.fail(409, 'Crop ' + b.code + ' already exists');
  await db.query('INSERT INTO crop_types (code, name, family, color, harvest_moisture_max, harvest_moisture_min, storage_moisture, typical_yield_t_ha, ' +
    'harvest_machine_type, planted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [b.code, b.name, b.family || 'Other', b.color, b.harvest_moisture_max,
    b.harvest_moisture_min, b.storage_moisture || 13, b.typical_yield_t_ha, b.harvest_machine_type || 'Combine harvester', b.planted ? 1 : 0]);
  res.json({ ok: true });
}));

router.put('/crops/:code', h.wrap(async function (req, res) {
  needEdit(req);
  var c = await db.one('SELECT * FROM crop_types WHERE code = ?', [req.params.code]);
  if (!c) throw h.fail(404, 'Crop not found');
  var b = Object.assign({}, c, req.body || {});
  checkCrop(b, false);
  var used = await db.one('SELECT COUNT(*) AS n FROM fields WHERE crop = ?', [c.code]);
  if (c.planted && !Number(b.planted) && used.n) throw h.fail(409, c.name + ' is grown on ' + used.n + ' fields and stays a planted crop', { warning: true });
  await db.query('UPDATE crop_types SET name = ?, family = ?, color = ?, harvest_moisture_max = ?, harvest_moisture_min = ?, storage_moisture = ?, ' +
    'typical_yield_t_ha = ?, harvest_machine_type = ?, planted = ? WHERE code = ?', [b.name, b.family, b.color, b.harvest_moisture_max, b.harvest_moisture_min,
    b.storage_moisture, b.typical_yield_t_ha, b.harvest_machine_type, Number(b.planted) ? 1 : 0, c.code]);
  res.json({ ok: true });
}));

function checkVariety(b) {
  if (!b.name || !String(b.name).trim()) throw h.fail(400, 'Variety name is required');
  if (b.code && !/^[A-Za-z0-9_-]{2,20}$/.test(b.code)) throw h.fail(400, 'Variety code: 2-20 letters, digits, - or _');
  if (!/^#[0-9a-fA-F]{6}$/.test(b.color || '')) throw h.fail(400, 'Colour must be #RRGGBB');
  if (!(Number(b.potential_yield) > 0 && Number(b.potential_yield) < 30)) throw h.fail(400, 'Potential yield must be between 0 and 30 t/ha');
  if (!(Number(b.seed_price) >= 0)) throw h.fail(400, 'Seed price cannot be negative');
  if (!(Number(b.maturity_days) >= 60 && Number(b.maturity_days) <= 330)) throw h.fail(400, 'Maturity must be 60-330 days');
  if (!(Number(b.ph_min) >= 3 && Number(b.ph_max) <= 10 && Number(b.ph_min) < Number(b.ph_max))) throw h.fail(400, 'pH range: minimum below maximum, between 3 and 10');
  if (b.seed_rate_kg_ha !== null && b.seed_rate_kg_ha !== undefined && b.seed_rate_kg_ha !== '' && !(Number(b.seed_rate_kg_ha) > 0)) throw h.fail(400, 'Seed rate must be positive');
  if (!(Number(b.seed_recovery) > 0 && Number(b.seed_recovery) <= 1)) throw h.fail(400, 'Seed recovery is a share between 0 and 1');
  if (['active', 'inactive'].indexOf(b.status) < 0) throw h.fail(400, 'Status must be active or inactive');
}

var VARIETY_COLS = ['code', 'name', 'color', 'maturity_days', 'potential_yield', 'seed_price', 'ph_min', 'ph_max', 'seed_rate_kg_ha', 'seed_recovery',
  'status', 'description'];

router.post('/varieties', h.wrap(async function (req, res) {
  needEdit(req);
  var b = Object.assign({ status: 'active', seed_recovery: 0.85 }, req.body || {});
  if (!(await db.one('SELECT code FROM crop_types WHERE code = ?', [b.crop]))) throw h.fail(400, 'Unknown crop');
  checkVariety(b);
  if (b.code && await db.one('SELECT id FROM cultivars WHERE code = ?', [b.code])) throw h.fail(409, 'Variety code ' + b.code + ' is already used');
  // crop-growth model parameters start from the crop's first variety; the CPS model refines them later
  var tpl = await db.one('SELECT * FROM cultivars WHERE crop = ? ORDER BY id LIMIT 1', [b.crop]) ||
    { base_temp: 8, phyllochron: 90, max_leaves: 14, max_tillers: 6 };
  var r = await db.query('INSERT INTO cultivars (crop, code, name, color, maturity_days, base_temp, phyllochron, max_leaves, max_tillers, potential_yield, seed_price, ' +
    'ph_min, ph_max, seed_rate_kg_ha, seed_recovery, status, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  [b.crop, b.code || null, b.name, b.color, b.maturity_days, tpl.base_temp, tpl.phyllochron, tpl.max_leaves, tpl.max_tillers, b.potential_yield, b.seed_price,
    b.ph_min, b.ph_max, b.seed_rate_kg_ha || null, b.seed_recovery, b.status, b.description || null]);
  res.json({ ok: true, id: r.insertId });
}));

router.put('/varieties/:id', h.wrap(async function (req, res) {
  needEdit(req);
  var v = await db.one('SELECT * FROM cultivars WHERE id = ?', [req.params.id]);
  if (!v) throw h.fail(404, 'Variety not found');
  var b = Object.assign({}, v, req.body || {});
  checkVariety(b);
  if (b.code && await db.one('SELECT id FROM cultivars WHERE code = ? AND id <> ?', [b.code, v.id])) throw h.fail(409, 'Variety code ' + b.code + ' is already used');
  if (v.status === 'active' && b.status === 'inactive') {
    var used = await db.one('SELECT COUNT(*) AS n FROM fields WHERE cultivar_id = ?', [v.id]);
    if (used.n) throw h.fail(409, v.name + ' is sown on ' + used.n + ' fields; reallocate them in a plan before withdrawing the variety', { warning: true });
  }
  await db.query('UPDATE cultivars SET ' + VARIETY_COLS.map(function (c) { return c + ' = ?'; }).join(', ') + ' WHERE id = ?',
    VARIETY_COLS.map(function (c) { return b[c] === '' ? null : b[c]; }).concat([v.id]));
  res.json({ ok: true });
}));

module.exports = router;
