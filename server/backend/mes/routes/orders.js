// MES production orders (SRS 4.3 - 4.7): daily orders from 5-day plans, ad-hoc orders, the ten-status life cycle,
// progress reports, monitoring (MES-029 .. MES-038) and the report of actual results to ERP (MES-040).
// Mounted at /api/orders. Permissions: `orders` (view; managers create, schedule, complete; assigned workers start,
// pause, resume and report progress), `orders_approve` (approve ad-hoc orders, cancel approved orders).
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var analytics = require('../../erp/lib/analytics');
var dates = require('../../core/dates');
var settings = require('../../core/settings');
var svc = require('../lib/orders');
var planService = require('../lib/planService');
var events = require('../../core/events');
var sync = require('../../core/sync'); // recordedAt: when work recorded offline was done (an offline client's replay)

router.use(auth.requireMenu('orders'));
// dispatching rules compared on the open orders (Eagle reference §7): FIFO, SPT, EDD, critical ratio
router.get('/dispatch-analysis', h.wrap(async function (req, res) { res.json(await analytics.dispatchAnalysis(req.query.day)); }));

var delayTimer = setInterval(function () { svc.checkDelays().catch(function (e) { console.error('delay check', e.message); }); }, 5 * 60 * 1000);
if (delayTimer.unref) delayTimer.unref();

var ORDER_SQL = 'SELECT o.*, d.name AS department_name, f.soil_no, f.block_code, c.name AS cultivar_name, c.color AS cultivar_color, ' +
  'p.variant_name AS plan_name, p.period_start AS plan_start, p.period_end AS plan_end, cu.full_name AS created_by_name, au.full_name AS approved_by_name, ' +
  '(SELECT COUNT(*) FROM mes_order_workers w WHERE w.order_id = o.id) AS workers, ' +
  '(SELECT COUNT(*) FROM mes_order_machines m WHERE m.order_id = o.id) AS machines ' +
  'FROM mes_production_orders o JOIN departments d ON d.id = o.department_id LEFT JOIN fields f ON f.id = o.field_id ' +
  'LEFT JOIN cultivars c ON c.id = o.cultivar_id LEFT JOIN production_plans p ON p.id = o.plan_id ' +
  'LEFT JOIN users cu ON cu.id = o.created_by LEFT JOIN users au ON au.id = o.approved_by ';
var NUMS = ['planned_qty', 'actual_qty', 'workers', 'machines'];

async function assignedIds(userId, orderIds) {
  if (!orderIds.length) return {};
  var m = {};
  (await db.query('SELECT order_id FROM mes_order_workers WHERE user_id = ? AND order_id IN (?)', [userId, orderIds])).forEach(function (r) { m[r.order_id] = true; });
  return m;
}

async function getOrder(id) {
  var o = (await db.query(ORDER_SQL + 'WHERE o.id = ?', [id]))[0];
  if (!o) throw h.fail(404, 'Production order not found');
  return db.num([o], NUMS)[0];
}

// farmers see the orders they are assigned to; everyone else the orders of their scope
async function visible(user, o, teams) {
  if (!svc.inScope(teams, o.department_id)) return false;
  if (user.role !== 'farmer') return true;
  return !!(await db.one('SELECT 1 AS x FROM mes_order_workers WHERE order_id = ? AND user_id = ?', [o.id, user.id]));
}

async function detail(id, user) {
  var o = await getOrder(id);
  var teams = await svc.scopeTeams(user);
  if (!(await visible(user, o, teams))) throw h.fail(403, 'This order belongs to another team');
  o.worker_list = db.num(await db.query('SELECT w.*, u.full_name, u.employee_no FROM mes_order_workers w JOIN users u ON u.id = w.user_id WHERE w.order_id = ? ORDER BY u.full_name',
    [o.id]), ['planned_hours', 'actual_hours']);
  o.machine_list = db.num(await db.query('SELECT m.*, e.designation, e.equipment_no, e.type, e.status AS equipment_status FROM mes_order_machines m JOIN equipment e ' +
    'ON e.id = m.equipment_id WHERE m.order_id = ? ORDER BY e.type, e.id', [o.id]), ['planned_hours', 'actual_hours']);
  o.material_list = db.num(await db.query('SELECT * FROM mes_order_materials WHERE order_id = ? ORDER BY id', [o.id]), ['planned_qty', 'actual_qty', 'unit_price']);
  o.progress = db.num(await db.query('SELECT p.*, u.full_name FROM mes_order_progress p LEFT JOIN users u ON u.id = p.user_id WHERE p.order_id = ? ORDER BY p.reported_at',
    [o.id]), ['qty', 'hours']);
  o.events = await db.query('SELECT e.*, u.full_name FROM mes_order_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.order_id = ? ORDER BY e.at, e.id', [o.id]);
  var mine = o.worker_list.some(function (w) { return w.user_id === user.id; });
  o.actions = svc.actionsFor(o, user, teams, mine);
  o.task = o.plan_task_id ? db.num([await db.one('SELECT * FROM plan_tasks WHERE id = ?', [o.plan_task_id])], ['planned_qty', 'executed_qty'])[0] : null;
  return o;
}

// ------------------------------------------------------------------ list, options
router.get('/', h.wrap(async function (req, res) {
  await svc.checkDelays();
  var u = req.user;
  var teams = await svc.scopeTeams(u);
  var where = ['1 = 1'];
  var params = [];
  var from = req.query.from || req.query.date || dates.today();
  var to = req.query.to || req.query.date || from;
  where.push('o.order_date BETWEEN ? AND ?'); params.push(from, to);
  if (teams !== null) { where.push('o.department_id IN (?)'); params.push(teams); }
  if (req.query.department_id) { where.push('o.department_id = ?'); params.push(req.query.department_id); }
  if (req.query.status) { where.push('o.status IN (?)'); params.push(String(req.query.status).split(',')); }
  if (req.query.category) { where.push('o.category = ?'); params.push(req.query.category); }
  if (u.role === 'farmer' || req.query.mine) { where.push('EXISTS (SELECT 1 FROM mes_order_workers w WHERE w.order_id = o.id AND w.user_id = ?)'); params.push(u.id); }
  var rows = db.num(await db.query(ORDER_SQL + 'WHERE ' + where.join(' AND ') + ' ORDER BY o.order_date, o.department_id, o.priority, o.order_no', params), NUMS);
  var mine = await assignedIds(u.id, rows.map(function (r) { return r.id; }));
  rows.forEach(function (r) { r.actions = svc.actionsFor(r, u, teams, !!mine[r.id]); r.assigned_to_me = !!mine[r.id]; });
  var counts = {};
  svc.STATUSES.forEach(function (s) { counts[s] = 0; });
  rows.forEach(function (r) { counts[r.status]++; });
  res.json({ from: from, to: to, orders: rows, counts: counts,
    totals: { planned_qty: rows.filter(function (r) { return r.unit === 'ha' && r.status !== 'cancelled'; }).reduce(function (a, r) { return a + r.planned_qty; }, 0),
      actual_qty: rows.filter(function (r) { return r.unit === 'ha'; }).reduce(function (a, r) { return a + r.actual_qty; }, 0) } });
}));

router.get('/options', h.wrap(async function (req, res) {
  var u = req.user;
  var teams = await svc.scopeTeams(u);
  var deps = await db.query("SELECT id, code, name, level, parent_id, crop FROM departments WHERE level = 3 AND status = 'active' ORDER BY sort_order, id");
  deps = deps.filter(function (d) { return svc.inScope(teams, d.id); });
  var deptId = Number(req.query.department_id) || (deps[0] && deps[0].id);
  var five = deptId ? await db.one("SELECT id, variant_name, period_start, period_end FROM production_plans WHERE plan_type = 'five' AND status = 'approved' " +
    'AND department_id = ? AND period_start <= ? AND period_end >= ? LIMIT 1', [deptId, req.query.date || dates.today(), req.query.date || dates.today()]) : null;
  res.json({
    departments: deps, statuses: svc.STATUSES, categories: svc.CATEGORIES, quality: svc.QUALITY, five_plan: five || null,
    workers: deptId ? await db.query("SELECT id, full_name, employee_no, role FROM users WHERE department_id = ? AND approved = 1 AND active = 1 ORDER BY role, full_name", [deptId]) : [],
    equipment: await db.query("SELECT id, designation, equipment_no, type, status FROM equipment ORDER BY type, id"),
    fields: db.num(await db.query('SELECT f.id, f.soil_no, f.crop, f.area_ha, f.cultivar_id, f.department_id, c.name AS cultivar_name FROM fields f JOIN cultivars c ON c.id = f.cultivar_id ORDER BY f.id'), ['area_ha']),
    features: await db.query("SELECT code, name, kind, land_use FROM lm_map_features WHERE kind <> 'parcel' OR land_use IS NOT NULL ORDER BY kind, code"),
    materials: db.num(await db.query("SELECT DISTINCT material, material_unit AS unit, material_price AS price FROM process_norms WHERE material IS NOT NULL ORDER BY material"), ['price']),
    cultivars: await db.query("SELECT id, crop, name FROM cultivars WHERE status = 'active' ORDER BY crop, id"),
    can: { manage: svc.has(u, 'orders') && svc.isManager(u), approve: svc.has(u, 'orders_approve') }
  });
}));

// ------------------------------------------------------------------ daily order generation (MES-005)
router.post('/generate', h.wrap(async function (req, res) {
  var u = req.user;
  var b = req.body || {};
  if (!svc.isManager(u)) throw h.fail(403, 'Production orders are issued by work team leaders and managers');
  var teams = await svc.scopeTeams(u);
  var day = b.date || dates.today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw h.fail(400, 'Date is required');
  if (day < dates.today()) throw h.fail(400, 'Orders are issued for today or later days');
  var deps = b.department_id ? [Number(b.department_id)]
    : (await db.query('SELECT id FROM departments WHERE level = 3')).map(function (d) { return d.id; }).filter(function (id) { return svc.inScope(teams, id); });
  var out = [];
  for (var i = 0; i < deps.length; i++) {
    if (!svc.inScope(teams, deps[i])) throw h.fail(403, 'Department not in your scope');
    var r = await svc.generateDaily(deps[i], day, u);
    if (r.plan) out.push({ department_id: deps[i], plan: r.plan.variant_name, created: r.created.length, existing: r.existing });
  }
  var created = out.reduce(function (a, r) { return a + r.created; }, 0);
  // each team's orders were committed by generateDaily; the summary is announced once all are in
  if (created) await events.emit(db.query, 'mes.orders.issued', { date: day, count: created, teams: out.map(function (t) { return t.department_id; }), by: u.full_name,
    text: created + ' production orders issued for ' + day }, { user_id: u.id });
  res.json({ ok: true, date: day, teams: out, created: created,
    message: !out.length ? 'No approved 5-day plan covers ' + day + ' for the selected team(s).'
      : created ? created + ' daily production orders issued for ' + day + '.' : 'The daily orders for ' + day + ' were already issued.' });
}));

// ------------------------------------------------------------------ ad-hoc orders and revisions (MES-012, MES-025 .. MES-028)
async function validateBody(b, isNew, current) {
  var out = {};
  if (isNew || b.category !== undefined) { if (svc.CATEGORIES.indexOf(b.category) < 0) throw h.fail(400, 'Unknown operation category'); out.category = b.category; }
  if (isNew || b.process !== undefined) { if (!b.process || !String(b.process).trim()) throw h.fail(400, 'Describe the operation'); out.process = String(b.process).trim().slice(0, 60); }
  if (isNew || b.department_id !== undefined) {
    if (!(await db.one('SELECT id FROM departments WHERE id = ? AND level = 3', [b.department_id]))) throw h.fail(400, 'Choose the executing work team');
    out.department_id = Number(b.department_id);
  }
  if (isNew || b.planned_qty !== undefined) { if (!(Number(b.planned_qty) > 0)) throw h.fail(400, 'Planned quantity must be greater than zero'); out.planned_qty = Number(b.planned_qty); }
  if (b.unit !== undefined) out.unit = String(b.unit || 'ha').slice(0, 12);
  if (b.field_id !== undefined) {
    if (b.field_id) {
      var f = await db.one('SELECT id, crop, cultivar_id, area_ha FROM fields WHERE id = ?', [b.field_id]);
      if (!f) throw h.fail(400, 'Field not found');
      if ((out.unit || (current && current.unit) || 'ha') === 'ha' && Number(out.planned_qty || (current && current.planned_qty)) > Number(f.area_ha) + 0.001) throw h.fail(400, 'The quantity exceeds the field area (' + f.area_ha + ' ha)');
      out.field_id = f.id;
      if (b.cultivar_id === undefined) { out.cultivar_id = f.cultivar_id; out.crop = f.crop; }
    } else out.field_id = null;
  }
  if (b.feature_code !== undefined) out.feature_code = b.feature_code || null;
  if (b.crop !== undefined) out.crop = b.crop || null;
  if (b.cultivar_id !== undefined) out.cultivar_id = b.cultivar_id || null;
  if (isNew || b.order_date !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.order_date || '') || !dates.valid(b.order_date)) throw h.fail(400, 'Order date is required (a real date, YYYY-MM-DD)');
    // a new or moved order is for yesterday or later: older work is recorded in the diary, not ordered
    var moved = isNew || !current || b.order_date !== String(current.order_date).slice(0, 10);
    if (moved && b.order_date < dates.ymd(dates.addDays(new Date(), -1))) throw h.fail(400, 'The order date cannot be in the past');
    out.order_date = b.order_date;
  }
  var wd = await svc.workday();
  var day = out.order_date || (current && String(current.order_date).slice(0, 10));
  if (b.planned_start !== undefined || isNew) out.planned_start = b.planned_start || day + ' ' + wd.start + ':00';
  if (b.planned_end !== undefined || isNew) out.planned_end = b.planned_end || day + ' ' + wd.end + ':00';
  var ps = out.planned_start || (current && current.planned_start);
  var pe = out.planned_end || (current && current.planned_end);
  if (ps && pe && String(pe) <= String(ps)) throw h.fail(400, 'The planned completion must be after the planned start');
  if (b.priority !== undefined) out.priority = [1, 2, 3].indexOf(Number(b.priority)) >= 0 ? Number(b.priority) : 2;
  if (b.instructions !== undefined) out.instructions = b.instructions || null;
  if (b.quality_requirements !== undefined) out.quality_requirements = b.quality_requirements || null;
  return out;
}

async function saveResources(q, orderId, b, deptId) {
  if (Array.isArray(b.workers)) {
    var ids = b.workers.map(function (w) { return Number(w.user_id); });
    if (ids.length) {
      var ok = await q('SELECT id FROM users WHERE id IN (?) AND active = 1 AND approved = 1', [ids]);
      if (ok.length !== ids.length) throw h.fail(400, 'An assigned employee is not an active account');
      // only people who see the team's orders: its members, its division and the farm level (scopeTeams)
      var team = await q('SELECT parent_id FROM departments WHERE id = ?', [deptId]);
      var seen = await q("SELECT u.id FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id IN (?) AND (u.role = 'admin' OR d.level = 1 OR u.department_id = ? OR u.department_id = ?)",
        [ids, deptId, team.length ? team[0].parent_id : deptId]);
      if (seen.length !== ids.length) throw h.fail(400, 'An assigned employee belongs to another team and would not see this order');
    }
    await q('DELETE FROM mes_order_workers WHERE order_id = ?', [orderId]);
    if (ids.length) await q('INSERT INTO mes_order_workers (order_id, user_id, role, planned_hours) VALUES ?', [b.workers.map(function (w) {
      return [orderId, Number(w.user_id), ['leader', 'worker', 'operator'].indexOf(w.role) >= 0 ? w.role : 'worker', Math.max(0, Math.min(16, Number(w.planned_hours) || 8))];
    })]);
  }
  if (Array.isArray(b.machines)) {
    var mids = b.machines.map(function (m) { return Number(m.equipment_id); });
    if (mids.length) {
      var eq = await q('SELECT id, designation, status FROM equipment WHERE id IN (?)', [mids]);
      if (eq.length !== mids.length) throw h.fail(400, 'Machine not found');
      var broken = eq.filter(function (e) { return e.status === 'repair'; });
      if (broken.length) throw h.fail(400, broken[0].designation + ' is under repair and cannot be assigned');
    }
    await q('DELETE FROM mes_order_machines WHERE order_id = ?', [orderId]);
    if (mids.length) await q('INSERT INTO mes_order_machines (order_id, equipment_id, planned_hours) VALUES ?', [b.machines.map(function (m) {
      return [orderId, Number(m.equipment_id), Math.max(0, Math.min(24, Number(m.planned_hours) || 0))];
    })]);
  }
  if (Array.isArray(b.materials)) {
    b.materials.forEach(function (m) { if (!m.material || !(Number(m.planned_qty) >= 0)) throw h.fail(400, 'Every material needs a name and a quantity'); });
    await q('DELETE FROM mes_order_materials WHERE order_id = ?', [orderId]);
    if (b.materials.length) await q('INSERT INTO mes_order_materials (order_id, material, unit, planned_qty, actual_qty, unit_price) VALUES ?', [b.materials.map(function (m) {
      return [orderId, String(m.material).slice(0, 60), String(m.unit || '').slice(0, 10), Number(m.planned_qty), Number(m.actual_qty) || 0, Number(m.unit_price) || 0];
    })]);
  }
}

router.post('/', h.wrap(async function (req, res) {
  var u = req.user;
  if (!svc.isManager(u)) throw h.fail(403, 'Production orders are created by work team leaders and managers');
  var b = req.body || {};
  var v = await validateBody(b, true, null);
  var teams = await svc.scopeTeams(u);
  if (!svc.inScope(teams, v.department_id)) throw h.fail(403, 'Department not in your scope');
  if (!v.quality_requirements) v.quality_requirements = svc.QUALITY[v.category];
  var id = await db.transaction(async function (q) {
    var no = await svc.nextOrderNo(q, v.order_date);
    var cols = Object.keys(v);
    var r = await q('INSERT INTO mes_production_orders (order_no, origin, status, created_by, created_at, updated_at, ' + cols.join(', ') + ") VALUES (?, 'adhoc', 'draft', ?, NOW(), NOW(), " +
      cols.map(function () { return '?'; }).join(', ') + ')', [no, u.id].concat(cols.map(function (c) { return v[c]; })));
    await saveResources(q, r.insertId, b, v.department_id);
    await svc.event(q, r.insertId, 'created', null, 'draft', b.comment || 'Ad-hoc order', u.id);
    return r.insertId;
  });
  res.json(await detail(id, u));
}));

var EDITABLE = ['draft', 'approved', 'scheduled', 'ready'];
router.put('/:id', h.wrap(async function (req, res) {
  var u = req.user;
  var o = await detail(req.params.id, u);
  if (o.actions.indexOf('edit') < 0) throw h.fail(409, 'This order can no longer be changed (' + o.status + ')', { warning: true });
  var b = req.body || {};
  var v = await validateBody(b, false, o);
  if (o.origin === 'daily') ['department_id', 'category', 'process'].forEach(function (k) { delete v[k]; }); // fixed by the 5-day plan
  if (o.status === 'ready') v = {}; // released to the field: only resources may change
  var cols = Object.keys(v);
  var changes = cols.filter(function (c) { return String(v[c]) !== String(o[c]); });
  await db.transaction(async function (q) {
    if (cols.length) await q('UPDATE mes_production_orders SET ' + cols.map(function (c) { return c + ' = ?'; }).join(', ') + ', updated_at = NOW() WHERE id = ?',
      cols.map(function (c) { return v[c]; }).concat([o.id]));
    await saveResources(q, o.id, b, o.department_id);
    var what = changes.concat(['workers', 'machines', 'materials'].filter(function (k) { return Array.isArray(b[k]); }));
    await svc.event(q, o.id, 'revised', o.status, o.status, (b.comment ? b.comment + ' · ' : '') + 'changed: ' + (what.join(', ') || 'nothing'), u.id);
  });
  res.json(await detail(o.id, u));
}));

// ------------------------------------------------------------------ production monitoring (MES-029 .. MES-038)
function r2(v) { return Math.round(Number(v || 0) * 100) / 100; }

async function monitorData(user, query) {
  var teams = await svc.scopeTeams(user);
  var to = query.to || dates.today();
  var from = query.from || dates.ymd(dates.addDays(dates.parse(to), -13));
  if (from > to) throw h.fail(400, 'The period start is after its end');
  var where = 'o.order_date BETWEEN ? AND ?';
  var params = [from, to];
  if (teams !== null) { where += ' AND o.department_id IN (?)'; params.push(teams); }
  if (query.department_id) { where += ' AND o.department_id = ?'; params.push(query.department_id); }
  var live = where + " AND o.status <> 'cancelled'";
  var done = where + " AND o.status = 'completed'"; // resources are compared on finished work only
  var tol = await settings.num('mes.deviation_pct', 10);
  var counts = {};
  svc.STATUSES.forEach(function (s) { counts[s] = 0; });
  (await db.query('SELECT o.status, COUNT(*) AS n FROM mes_production_orders o WHERE ' + where + ' GROUP BY o.status', params))
    .forEach(function (r) { counts[r.status] = Number(r.n); });
  var total = svc.STATUSES.reduce(function (a, s) { return a + counts[s]; }, 0);
  var byCat = db.num(await db.query("SELECT o.category, o.unit, COUNT(*) AS orders, SUM(o.planned_qty) AS planned, SUM(o.actual_qty) AS actual, " +
    "SUM(o.status = 'completed') AS completed FROM mes_production_orders o WHERE " + live + ' GROUP BY o.category, o.unit ORDER BY planned DESC', params),
  ['orders', 'planned', 'actual', 'completed']);
  var labour = db.num(await db.query('SELECT d.name AS department, SUM(w.planned_hours) AS planned, SUM(COALESCE(w.actual_hours, 0)) AS actual, ' +
    'COUNT(DISTINCT w.user_id) AS people FROM mes_order_workers w JOIN mes_production_orders o ON o.id = w.order_id JOIN departments d ON d.id = o.department_id WHERE ' + done + ' GROUP BY d.id, d.name ORDER BY d.sort_order, d.id', params), ['planned', 'actual', 'people']);
  var equipment = db.num(await db.query('SELECT e.type, COUNT(DISTINCT e.id) AS machines, SUM(m.planned_hours) AS planned, SUM(COALESCE(m.actual_hours, 0)) AS actual, ' +
    'SUM(COALESCE(m.actual_hours, 0) * e.hourly_cost) AS cost FROM mes_order_machines m JOIN equipment e ON e.id = m.equipment_id ' +
    'JOIN mes_production_orders o ON o.id = m.order_id WHERE ' + done + ' GROUP BY e.type ORDER BY planned DESC', params), ['machines', 'planned', 'actual', 'cost']);
  var materials = db.num(await db.query('SELECT mt.material, mt.unit, SUM(mt.planned_qty) AS planned, SUM(mt.actual_qty) AS actual, ' +
    'SUM(mt.actual_qty * mt.unit_price) AS cost FROM mes_order_materials mt JOIN mes_production_orders o ON o.id = mt.order_id WHERE ' + done +
    ' GROUP BY mt.material, mt.unit ORDER BY mt.material', params), ['planned', 'actual', 'cost']);
  var daily = db.num(await db.query("SELECT o.order_date AS day, SUM(o.planned_qty) AS planned, SUM(o.actual_qty) AS actual, COUNT(*) AS orders, " +
    "SUM(o.status = 'completed') AS completed FROM mes_production_orders o WHERE " + live + " AND o.unit = 'ha' GROUP BY o.order_date ORDER BY o.order_date", params),
  ['planned', 'actual', 'orders', 'completed']);
  var irrigation = db.num(await db.query("SELECT f.soil_no, o.field_id, SUM(o.planned_qty) AS planned, SUM(o.actual_qty) AS actual, MAX(o.order_date) AS last_day " +
    "FROM mes_production_orders o LEFT JOIN fields f ON f.id = o.field_id WHERE " + live + " AND o.category = 'irrigation' GROUP BY o.field_id, f.soil_no ORDER BY f.soil_no",
  params), ['planned', 'actual']);
  var deviations = db.num(await db.query("SELECT o.id, o.order_no, o.order_date, o.process, o.planned_qty, o.actual_qty, o.unit, o.completion_notes, f.soil_no, d.name AS department_name " +
    "FROM mes_production_orders o LEFT JOIN fields f ON f.id = o.field_id JOIN departments d ON d.id = o.department_id WHERE " + where +
    " AND o.status = 'completed' AND ABS(o.actual_qty - o.planned_qty) > o.planned_qty * ? / 100 ORDER BY o.order_date DESC, o.order_no", params.concat([tol])),
  ['planned_qty', 'actual_qty']);
  deviations.forEach(function (r) { r.deviation_pct = Math.round((r.actual_qty - r.planned_qty) / r.planned_qty * 1000) / 10; });
  var delays = db.num(await db.query("SELECT o.id, o.order_no, o.order_date, o.process, o.planned_qty, o.actual_qty, o.unit, o.delay_reason, o.status_before_delay, " +
    "o.planned_start, o.planned_end, f.soil_no, d.name AS department_name FROM mes_production_orders o LEFT JOIN fields f ON f.id = o.field_id " +
    "JOIN departments d ON d.id = o.department_id WHERE " + where + " AND o.status = 'delayed' ORDER BY o.planned_start", params), ['planned_qty', 'actual_qty']);
  var onTime = await db.one("SELECT COUNT(*) AS n, SUM(o.actual_end <= o.planned_end) AS ok FROM mes_production_orders o WHERE " + where + " AND o.status = 'completed'", params);
  var plannedHa = daily.reduce(function (a, r) { return a + r.planned; }, 0);
  var actualHa = daily.reduce(function (a, r) { return a + r.actual; }, 0);
  var lp = labour.reduce(function (a, r) { return a + r.planned; }, 0);
  var la = labour.reduce(function (a, r) { return a + r.actual; }, 0);
  return {
    from: from, to: to, tolerance_pct: tol, counts: counts, total: total,
    kpi: {
      planned_ha: r2(plannedHa), actual_ha: r2(actualHa), fulfilment_pct: plannedHa ? Math.round(actualHa / plannedHa * 1000) / 10 : null,
      completed: counts.completed, on_time_pct: Number(onTime.n) ? Math.round(Number(onTime.ok) / Number(onTime.n) * 1000) / 10 : null, delayed: counts.delayed, deviations: deviations.length,
      labour_planned_h: r2(lp), labour_actual_h: r2(la),
      material_cost: r2(materials.reduce(function (a, r) { return a + r.cost; }, 0)),
      machine_cost: r2(equipment.reduce(function (a, r) { return a + r.cost; }, 0))
    },
    by_category: byCat, labour: labour, equipment: equipment, materials: materials, daily: daily, irrigation: irrigation,
    deviations: deviations, delays: delays
  };
}

router.get('/monitor', h.wrap(async function (req, res) {
  await svc.checkDelays();
  var m = await monitorData(req.user, req.query);
  res.json(m);
}));

// ------------------------------------------------------------------ actual results reported to ERP (MES-040)
router.get('/erp-reports', h.wrap(async function (req, res) {
  var rows = await db.query("SELECT e.id, e.ref_id, e.status, e.submitted_at, e.payload, u.full_name AS submitted_by_name FROM erp_submissions e " +
    "LEFT JOIN users u ON u.id = e.submitted_by WHERE e.ref_type = 'actuals' ORDER BY e.submitted_at DESC, e.id DESC LIMIT 50");
  res.json(rows.map(function (r) {
    var p = {};
    try { p = JSON.parse(r.payload); } catch (e) { /* keep empty */ }
    return { id: r.id, erp_plan_id: r.ref_id, status: r.status, submitted_at: r.submitted_at, submitted_by_name: r.submitted_by_name,
      from: p.from, to: p.to, erp_plan_no: p.erp_plan_no, kpi: p.kpi };
  }));
}));

router.post('/erp-report', h.wrap(async function (req, res) {
  var u = req.user;
  if (!svc.has(u, 'orders_approve')) throw h.fail(403, 'Actual results are reported to ERP by the production managers (orders_approve)');
  var b = req.body || {};
  var m = await monitorData(u, { from: b.from, to: b.to || dates.today() });
  if (m.to > dates.today()) throw h.fail(400, 'Only past and current days can be reported');
  if (!m.kpi.completed) throw h.fail(409, 'There are no completed orders in this period', { warning: true });
  var year = Number(m.to.slice(0, 4));
  var erp = await planService.erpAnnual(year);
  var tasks = db.num(await db.query("SELECT t.crop, t.process, SUM(t.planned_qty) AS planned, SUM(t.executed_qty) AS executed FROM plan_tasks t " +
    "JOIN production_plans p ON p.id = t.plan_id WHERE p.plan_type = 'annual' AND p.status = 'submitted' AND YEAR(p.period_start) = ? GROUP BY t.crop, t.process " +
    'ORDER BY t.crop, MIN(t.start_date)', [year]), ['planned', 'executed']);
  var payload = { from: m.from, to: m.to, year: year, erp_plan_id: erp ? erp.id : null, erp_plan_no: erp ? erp.plan_no + ' v' + erp.version : null,
    kpi: m.kpi, counts: m.counts, by_category: m.by_category, labour: m.labour, equipment: m.equipment, materials: m.materials,
    deviations: m.deviations.map(function (d) { return { order_no: d.order_no, process: d.process, planned: d.planned_qty, actual: d.actual_qty, pct: d.deviation_pct, notes: d.completion_notes }; }),
    annual_progress: tasks, comment: b.comment || null };
  var id = await db.transaction(async function (q) {
    var r = await q("INSERT INTO erp_submissions (ref_type, ref_id, payload, status, submitted_by, submitted_at) VALUES ('actuals', ?, ?, 'submitted', ?, NOW())",
      [erp ? erp.id : 0, JSON.stringify(payload), u.id]);
    // ERP notes it in the history of its annual plan and tells its screens (erp/events.js)
    await events.emit(q, 'mes.actuals.reported', { erp_plan_id: erp ? erp.id : null, from: m.from, to: m.to,
      kpi: { actual_ha: m.kpi.actual_ha, planned_ha: m.kpi.planned_ha, fulfilment_pct: m.kpi.fulfilment_pct, completed: m.kpi.completed } },
    { ref_id: r.insertId, user_id: u.id });
    return r.insertId;
  });
  res.json({ ok: true, id: id, erp_plan_no: payload.erp_plan_no, message: 'Actual results ' + m.from + ' .. ' + m.to + ' reported to ERP' + (erp ? ' (plan ' + payload.erp_plan_no + ')' : '') + '.' });
}));

router.get('/:id', h.wrap(async function (req, res) {
  if (!/^\d+$/.test(req.params.id)) throw h.fail(404, 'Unknown endpoint');
  res.json(await detail(req.params.id, req.user));
}));

// ------------------------------------------------------------------ status transitions (SRS 4.7)
var ACTIONS = {
  submit: { to: 'pending' },
  approve: { to: 'approved' },
  reject: { to: 'draft', need: 'comment' },
  schedule: { to: 'scheduled' },
  release: { to: 'ready' },
  start: { to: 'running' },
  pause: { to: 'paused', need: 'comment' },
  resume: { to: 'running' },
  complete: { to: 'completed' },
  cancel: { to: 'cancelled', need: 'comment' },
  reschedule: { to: 'scheduled' }
};

/** the plan roll-up after a committed change: a failure is logged, not answered as an error, because the change itself
 * is saved (an offline device would otherwise not know whether its report counted); the next roll-up catches up */
async function rollupAfter(planId) {
  try { await svc.rollup(planId); } catch (e) { console.error('Plan roll-up of plan ' + planId + ' failed after a saved order change: ' + e.message); }
}
/** a time stored as 'YYYY-MM-DD HH:MM:SS' (local) or a Date, as a Date; null when empty */
function asDate(v) { if (!v) return null; var d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T')); return isNaN(d.getTime()) ? null : d; }
/** a recorded time not before the floor (an offline report that is older than the order's start) */
function notBefore(t, floor) { var f = asDate(floor); return f && t < f ? f : t; }

router.post('/:id/progress', h.wrap(async function (req, res) {
  var u = req.user;
  var o = await detail(req.params.id, u);
  if (o.actions.indexOf('progress') < 0) throw h.fail(409, 'Progress is reported on running orders by the team or the assigned workers', { warning: true });
  var b = req.body || {};
  var qty = Number(b.qty);
  if (!(qty > 0) || !isFinite(qty)) throw h.fail(400, 'Report the quantity done since the last report');
  var hours = b.hours === undefined || b.hours === null || b.hours === '' ? null : Number(b.hours);
  if (hours !== null && !(hours >= 0 && hours <= 24)) throw h.fail(400, 'Hours: 0 to 24');
  await db.transaction(async function (q) {
    // the order row is locked first, so parallel reports queue up and the 150 % cap holds on the committed total
    var cur = db.num(await q('SELECT status, actual_qty, planned_qty FROM mes_production_orders WHERE id = ? FOR UPDATE', [o.id]), ['actual_qty', 'planned_qty'])[0];
    if (!cur || cur.status !== o.status) throw h.fail(409, 'Order ' + o.order_no + ' changed meanwhile (now ' + (cur ? cur.status : 'gone') + '); reload it', { warning: true });
    if (cur.actual_qty + qty > cur.planned_qty * 1.5) throw h.fail(400, 'The total would exceed 150 % of the planned quantity; check the figure or revise the order');
    o.actual_qty = cur.actual_qty;
    await q('INSERT INTO mes_order_progress (order_id, reported_at, qty, hours, notes, user_id) VALUES (?, ?, ?, ?, ?, ?)', [o.id, notBefore(sync.recordedAt(req), o.actual_start), qty, hours || null, b.notes || null, u.id]);
    await q('UPDATE mes_production_orders SET actual_qty = actual_qty + ?, updated_at = NOW() WHERE id = ?', [qty, o.id]);
    await events.emit(q, 'mes.order.progress', { id: o.id, order_no: o.order_no, qty: qty, unit: o.unit, actual_qty: o.actual_qty + qty, planned_qty: o.planned_qty,
      text: o.order_no + ': +' + qty + ' ' + o.unit + ' reported' }, { ref_id: o.id, user_id: u.id });
  });
  await rollupAfter(o.plan_id);
  res.json(await detail(o.id, u));
}));

router.post('/:id/:action', h.wrap(async function (req, res) {
  var u = req.user;
  var act = ACTIONS[req.params.action];
  if (!act) throw h.fail(404, 'Unknown action');
  var o = await detail(req.params.id, u);
  var name = req.params.action;
  if (o.actions.indexOf(name) < 0) {
    throw h.fail(409, 'Cannot ' + name + ' order ' + o.order_no + ' while it is ' + o.status + (svc.TERMINAL.indexOf(o.status) >= 0 ? '' : ' (or you are not authorised)'), { warning: true });
  }
  var b = req.body || {};
  if (act.need === 'comment' && !(b.comment && String(b.comment).trim())) throw h.fail(400, 'Give a reason');
  var sets = { status: act.to };
  // business rules of each transition
  if (name === 'approve') { sets.approved_by = u.id; sets.approved_at = new Date(); }
  if (name === 'schedule' || name === 'release') {
    if (!o.worker_list.length) throw h.fail(409, 'Assign at least one employee before scheduling the order', { warning: true });
  }
  if (name === 'release') {
    var down = o.machine_list.filter(function (m) { return m.equipment_status === 'repair'; });
    if (down.length) throw h.fail(409, down[0].designation + ' is under repair: assign another machine before releasing the order', { warning: true });
    if (String(o.order_date).slice(0, 10) > dates.ymd(dates.addDays(new Date(), 1))) throw h.fail(409, 'Orders are released to the field at most one day ahead', { warning: true });
  }
  var when = sync.recordedAt(req);
  if (name === 'start') { sets.actual_start = when; sets.delay_reason = o.status === 'delayed' ? o.delay_reason : null; }
  if (name === 'resume' && o.status === 'delayed') sets.status_before_delay = null;
  if (name === 'reschedule') {
    var dt = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/;
    if (!dt.test(b.planned_start || '') || !dt.test(b.planned_end || '') || !dates.valid(b.planned_start.slice(0, 10)) || b.planned_end <= b.planned_start) {
      throw h.fail(400, 'Give the new planned start and completion (YYYY-MM-DD HH:MM)');
    }
    if (b.planned_start.slice(0, 10) < dates.today()) throw h.fail(400, 'The new start cannot be in the past');
    sets.planned_start = b.planned_start; sets.planned_end = b.planned_end; sets.order_date = b.planned_start.slice(0, 10); sets.status_before_delay = null;
  }
  if (name === 'complete') {
    var actual = b.actual_qty !== undefined && b.actual_qty !== '' ? Number(b.actual_qty) : o.actual_qty;
    if (!(actual > 0) || !isFinite(actual)) throw h.fail(400, 'Record the actual quantity produced');
    if (actual > o.planned_qty * 1.5) throw h.fail(400, 'The actual quantity cannot exceed 150 % of the planned quantity; check the figure or revise the order');
    // entered hours and quantities: finite, not negative, and within a day's work
    var bad = function (obj, max) { return Object.keys(obj || {}).some(function (k) { var v = Number(obj[k]); return obj[k] === '' || obj[k] === null || !(v >= 0 && v <= max); }); };
    if (b.worker_hours && (typeof b.worker_hours !== 'object' || bad(b.worker_hours, 16))) throw h.fail(400, 'Worked hours: 0 to 16 per worker');
    if (b.machine_hours && (typeof b.machine_hours !== 'object' || bad(b.machine_hours, 24))) throw h.fail(400, 'Machine hours: 0 to 24 per machine');
    if (b.material_qty && (typeof b.material_qty !== 'object' || bad(b.material_qty, 1e7))) throw h.fail(400, 'Material quantities cannot be negative');
    if (b.quality_result && ['passed', 'rework', 'failed'].indexOf(b.quality_result) < 0) throw h.fail(400, 'Quality result: passed, rework or failed');
    var tol = await settings.num('mes.deviation_pct', 10);
    var dev = Math.abs(actual - o.planned_qty) / o.planned_qty * 100;
    if (dev > tol && !(b.comment && String(b.comment).trim())) throw h.fail(400, 'The actual quantity deviates ' + Math.round(dev) + ' % from plan (tolerance ' + tol + ' %): explain the deviation', { deviation: true });
    sets.actual_qty = actual; sets.actual_end = notBefore(when, o.actual_start); sets.quality_result = b.quality_result || 'passed';
    sets.completion_notes = b.comment || null;
    if (!o.actual_start) sets.actual_start = when;
  }
  if (name === 'cancel') sets.cancel_reason = b.comment;
  var cols = Object.keys(sets);
  var erpWarnings = [];
  await db.transaction(async function (q) {
    // only from the status the checks above saw: a parallel change (a second complete, start against cancel) gets 409
    // and its history, events and ERP postings roll back with it
    var upd = await q('UPDATE mes_production_orders SET ' + cols.map(function (c) { return c + ' = ?'; }).join(', ') + ', updated_at = NOW() WHERE id = ? AND status = ?',
      cols.map(function (c) { return sets[c]; }).concat([o.id, o.status]));
    if (!upd.affectedRows) throw h.fail(409, 'Order ' + o.order_no + ' changed meanwhile; reload it and try again', { warning: true });
    if (name === 'complete') {
      // worked hours and consumed materials: as entered, else the plan scaled by the actual quantity
      var ratio = sets.actual_qty / o.planned_qty;
      var wh = b.worker_hours || {};
      var mh = b.machine_hours || {};
      var mq = b.material_qty || {};
      for (var i = 0; i < o.worker_list.length; i++) {
        var w = o.worker_list[i];
        await q('UPDATE mes_order_workers SET actual_hours = ? WHERE order_id = ? AND user_id = ?', [wh[w.user_id] !== undefined ? Number(wh[w.user_id]) : Math.round(w.planned_hours * Math.min(1.25, ratio) * 10) / 10, o.id, w.user_id]);
      }
      for (var j = 0; j < o.machine_list.length; j++) {
        var m = o.machine_list[j];
        await q('UPDATE mes_order_machines SET actual_hours = ? WHERE order_id = ? AND equipment_id = ?', [mh[m.equipment_id] !== undefined ? Number(mh[m.equipment_id]) : Math.round(m.planned_hours * ratio * 10) / 10, o.id, m.equipment_id]);
      }
      for (var k = 0; k < o.material_list.length; k++) {
        var mt = o.material_list[k];
        await q('UPDATE mes_order_materials SET actual_qty = ? WHERE id = ?', [mq[mt.id] !== undefined ? Number(mq[mt.id]) : Math.round(mt.planned_qty * ratio * 100) / 100, mt.id]);
      }
      // report the actuals to ERP: stock issues, engine hours, quality deviations
      // (announced as an event: ERP's subscriber in erp/events.js does this inside this transaction)
      erpWarnings = events.warnings(await events.emit(q, 'mes.order.completed', { id: o.id, order_no: o.order_no, process: o.process, crop: o.crop || null,
        cultivar_id: o.cultivar_id || null, department_id: o.department_id, from: o.status, status: act.to, by: u.full_name,
        text: 'Order ' + o.order_no + ': ' + o.status + ' → ' + act.to }, { ref_id: o.id, user_id: u.id }));
    } else {
      await events.emit(q, 'mes.order.status_changed', { id: o.id, order_no: o.order_no, action: name, from: o.status, status: act.to, by: u.full_name,
        department_id: o.department_id, text: 'Order ' + o.order_no + ': ' + o.status + ' → ' + act.to }, { ref_id: o.id, user_id: u.id });
    }
    await svc.event(q, o.id, name, o.status, act.to, b.comment, u.id);
  });
  if (['complete', 'cancel'].indexOf(name) >= 0) await rollupAfter(o.plan_id);
  var out = await detail(o.id, u);
  if (erpWarnings.length) out.erp_warnings = erpWarnings;
  res.json(out);
}));

module.exports = router;
