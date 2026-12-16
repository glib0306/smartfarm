// MES production orders (SRS 4.3 - 4.7): daily order generation from approved 5-day plans (MES-005 .. MES-010),
// the ten-status life cycle with its business rules (SRS 4.7), automatic delay detection (MES-036) and the
// roll-up of actual production into the plan chain (MES-037, MES-040).
var db = require('../../core/db');
var bus = require('../../core/events');
var dates = require('../../core/dates');
var settings = require('../../core/settings');
var planExec = require('./planExec');

var STATUSES = ['draft', 'pending', 'approved', 'scheduled', 'ready', 'running', 'paused', 'delayed', 'completed', 'cancelled'];
var TERMINAL = ['completed', 'cancelled'];
var CATEGORIES = ['field_preparation', 'seed_preparation', 'planting', 'irrigation', 'fertilization', 'weeding', 'pest_control', 'survey',
  'harvesting', 'threshing', 'collection', 'greenhouse', 'livestock', 'fruit', 'sericulture', 'other'];
var START_GRACE_H = 2; // an order not started this long after its planned start is delayed

// operation family of a process norm (MES-014 .. MES-024)
function categoryOf(process) {
  var p = String(process || '').toLowerCase();
  if (/seed selection|seed treatment|nursery/.test(p)) return 'seed_preparation';
  if (/land preparation|puddling|overwintering/.test(p)) return 'field_preparation';
  if (/transplant|^sowing/.test(p)) return 'planting';
  if (/irrigation/.test(p)) return 'irrigation';
  if (/fertilis|top-dressing/.test(p)) return 'fertilization';
  if (/weeding/.test(p)) return 'weeding';
  if (/roguing|survey/.test(p)) return 'survey';
  if (/pest|disease/.test(p)) return 'pest_control';
  if (/harvest/.test(p)) return 'harvesting';
  if (/drying|processing|threshing/.test(p)) return 'threshing';
  return 'other';
}

var QUALITY = {
  field_preparation: 'Surface level difference below 3 cm; no clods larger than 5 cm; bunds intact and closed.',
  seed_preparation: 'Germination at least 90 %; disinfectant dose as prescribed; every lot labelled with variety and lot number.',
  planting: 'Spacing and seed rate as instructed; missing hills or gaps below 5 %; one variety per field, no mixing.',
  irrigation: 'Rice: standing water 3-5 cm; wheat: soil moisture 70-80 % of field capacity; no overflow into neighbouring fields.',
  fertilization: 'Dose within ±5 % of the prescription and spread evenly; no application on waterlogged soil.',
  weeding: 'Weed cover below 5 % after the work; no damage to the crop rows.',
  survey: 'Off-types and other varieties removed; off-type rate below 0.1 % for certified seed; findings recorded.',
  pest_control: 'Product and dose as in the technical measure; no spraying within 3 h of rain or above 4 m/s wind; protective equipment.',
  harvesting: 'Grain moisture inside the crop\'s harvest window; losses below 3 %; varieties harvested and stored separately.',
  threshing: 'Seed dried to storage moisture; purity at least 98 %; bags labelled with variety, lot and field.',
  collection: 'Lots kept separate and weighed on arrival; delivery note signed by the warehouse.',
  greenhouse: 'Temperature and humidity inside the crop range; hygiene rules at the entrance.',
  livestock: 'Feeding ration and timetable kept; animal health checks recorded.',
  fruit: 'Pruning and thinning as instructed; picked fruit graded and kept in the shade.',
  sericulture: 'Fresh, clean mulberry leaves; rearing room temperature 23-26 °C; cocoons graded on collection.',
  other: 'Work done as instructed and recorded.'
};

function r2(v) { return Math.round(Number(v) * 100) / 100; }
function pad(n) { return (n < 10 ? '0' : '') + n; }
function nowStr() { var d = new Date(); return dates.ymd(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }

async function workday() {
  return { start: (await settings.get('mes.workday_start')) || '07:00', end: (await settings.get('mes.workday_end')) || '18:00' };
}

// ------------------------------------------------------------------ authority (business rules + permissions)
function has(user, key) { return user.role === 'admin' || (user.permissions || []).indexOf(key) >= 0; }

// work teams a user may see orders of: own team, a division's teams, everything from the farm level
async function scopeTeams(user) {
  if (user.role === 'admin' || user.department_level === 1) return null; // null = all
  if (user.department_level === 2) {
    var kids = (await db.query('SELECT id FROM departments WHERE parent_id = ?', [user.department_id])).map(function (r) { return r.id; });
    return kids.concat([user.department_id]);
  }
  return [user.department_id];
}

function inScope(teams, deptId) { return teams === null || teams.indexOf(deptId) >= 0; }
function isManager(user) { return user.role === 'admin' || user.role === 'manager'; }

// the actions the user may take on an order now (drives both the API and the buttons)
function actionsFor(o, user, teams, assigned) {
  var manage = has(user, 'orders') && isManager(user) && inScope(teams, o.department_id);
  var approve = has(user, 'orders_approve') && inScope(teams, o.department_id) && (o.created_by !== user.id || user.role === 'admin');
  var worker = manage || assigned;
  var started = !!o.actual_start;
  var a = [];
  switch (o.status) {
    case 'draft': if (manage) a.push('submit', 'edit', 'cancel'); break;
    case 'pending': if (approve) a.push('approve', 'reject'); if (manage) a.push('cancel'); break;
    case 'approved': if (manage) a.push('schedule', 'edit'); if (approve) a.push('cancel'); break;
    case 'scheduled': if (manage) a.push('release', 'edit'); if (approve) a.push('cancel'); break;
    case 'ready': if (worker) a.push('start'); if (manage) a.push('edit'); if (approve) a.push('cancel'); break;
    case 'running': if (worker) a.push('progress', 'pause'); if (manage) a.push('complete'); break;
    case 'paused': if (worker) a.push('resume'); if (manage) a.push('complete'); if (approve) a.push('cancel'); break;
    case 'delayed':
      // a late order that was released may still start; one delayed before release is rescheduled (and released) first
      if (started) { if (worker) a.push('resume', 'progress'); if (manage) a.push('complete'); } else { if (worker && o.workers > 0 && o.status_before_delay === 'ready') a.push('start'); if (manage) a.push('reschedule'); }
      if (approve) a.push('cancel');
      break;
    default: break;
  }
  return a;
}

// ------------------------------------------------------------------ history
async function event(q, orderId, action, from, to, comment, userId) {
  await q('INSERT INTO mes_order_events (order_id, action, from_status, to_status, comment, user_id, at) VALUES (?, ?, ?, ?, ?, ?, NOW())',
    [orderId, action, from || null, to || null, comment || null, userId || null]);
}

async function nextOrderNo(q, day) {
  var key = 'PO-' + day.replace(/-/g, '') + '-';
  var r = await q('SELECT order_no FROM mes_production_orders WHERE order_no LIKE ? ORDER BY order_no DESC LIMIT 1', [key + '%']);
  var n = r.length ? parseInt(r[0].order_no.slice(key.length), 10) + 1 : 1;
  return key + (n < 10 ? '00' : n < 100 ? '0' : '') + n;
}

// ------------------------------------------------------------------ daily order generation (MES-005 .. MES-010)
function instructionsFor(task, norm, mech, cultivar, field) {
  var lines = [task.process + (field ? ' on ' + field.soil_no : '') + (cultivar ? ', variety ' + cultivar : '') + '.'];
  if (norm) {
    lines.push('Labour norm ' + norm.labor_manual + ' man-days/ha manual, ' + norm.labor_mech + ' mechanised; planned mechanisation ' + Math.round(mech * 100) + ' %.');
    if (norm.equipment_type && norm.machine_h > 0) lines.push('Machine: ' + norm.equipment_type + ', ' + norm.machine_h + ' h/ha when mechanised.');
    if (norm.material && norm.material_per_ha > 0) lines.push('Material: ' + norm.material + ' ' + norm.material_per_ha + ' ' + norm.material_unit + '/ha.');
  }
  return lines.join('\n');
}

// Generates the daily orders of one work team for one day from its approved 5-day plan. Orders inherit the plan's
// approval (status 'approved'). Returns { created, existing, plan }. One generation per team and day runs at a time,
// and a team that already has daily orders for the day (from this plan or from a variant approved before) gets none.
var generating = {};
function generateDaily(deptId, day, user) {
  var key = deptId + '|' + day;
  var prev = generating[key] || Promise.resolve();
  var run = prev.then(function () { return generateOnce(deptId, day, user); }, function () { return generateOnce(deptId, day, user); });
  generating[key] = run;
  run.then(done, done);
  function done() { if (generating[key] === run) delete generating[key]; }
  return run;
}
async function generateOnce(deptId, day, user) {
  var plan = await db.one("SELECT * FROM production_plans WHERE plan_type = 'five' AND status = 'approved' AND department_id = ? " +
    'AND period_start <= ? AND period_end >= ? ORDER BY id DESC LIMIT 1', [deptId, day, day]);
  if (!plan) return { plan: null, created: [], existing: 0 };
  var existing = await db.one("SELECT COUNT(*) AS n FROM mes_production_orders WHERE department_id = ? AND order_date = ? AND origin = 'daily' AND status <> 'cancelled'", [deptId, day]);
  if (Number(existing.n)) return { plan: plan, created: [], existing: Number(existing.n) };
  var tasks = db.num(await db.query('SELECT * FROM plan_tasks WHERE plan_id = ? AND start_date <= ? AND end_date >= ? ORDER BY start_date, id',
    [plan.id, day, day]), ['planned_qty', 'executed_qty']);
  if (!tasks.length) return { plan: plan, created: [], existing: 0 };
  var norms = {};
  db.num(await db.query('SELECT * FROM process_norms'), ['labor_manual', 'labor_mech', 'machine_h', 'material_per_ha', 'material_price'])
    .forEach(function (n) { norms[n.crop + '|' + n.process] = n; });
  var fields = db.num(await db.query('SELECT f.id, f.soil_no, f.crop, f.area_ha, f.cultivar_id, c.name AS cultivar_name FROM fields f ' +
    "JOIN cultivars c ON c.id = f.cultivar_id WHERE f.department_id = ? AND f.status = 'active' ORDER BY f.id", [deptId]), ['area_ha']);
  var workers = (await db.query("SELECT id FROM users WHERE department_id = ? AND approved = 1 AND active = 1 AND role IN ('farmer', 'operator') ORDER BY id",
    [deptId])).map(function (r) { return r.id; });
  var machines = await db.query("SELECT e.id, e.type FROM equipment e WHERE e.status <> 'repair' ORDER BY e.id");
  var busy = {};
  (await db.query('SELECT m.equipment_id, SUM(m.planned_hours) AS h FROM mes_order_machines m JOIN mes_production_orders o ON o.id = m.order_id ' +
    "WHERE o.order_date = ? AND o.status <> 'cancelled' GROUP BY m.equipment_id", [day])).forEach(function (r) { busy[r.equipment_id] = Number(r.h); });
  var wd = await workday();
  var mech = Number(plan.mech_ratio);
  var pool = workers.slice();
  function takeWorkers(n) {
    var out = [];
    for (var i = 0; i < n && workers.length; i++) {
      if (!pool.length) pool = workers.slice();
      out.push(pool.shift());
    }
    return out.filter(function (x, i, a) { return a.indexOf(x) === i; });
  }
  var specs = [];
  for (var t = 0; t < tasks.length; t++) {
    var task = tasks[t];
    var s = task.start_date > plan.period_start ? task.start_date : plan.period_start;
    var e = task.end_date < plan.period_end ? task.end_date : plan.period_end;
    var daily = task.planned_qty / Math.max(1, dates.daysBetween(s, e));
    if (daily < 0.01) continue;
    var norm = norms[task.crop + '|' + task.process];
    // fields with the least work of this task so far come first
    var done = {};
    (await db.query('SELECT field_id, SUM(planned_qty) AS q FROM mes_production_orders WHERE plan_task_id = ? AND status <> \'cancelled\' GROUP BY field_id',
      [task.id])).forEach(function (r) { done[r.field_id] = Number(r.q); });
    var cands = fields.filter(function (f) { return f.crop === task.crop; }).sort(function (a, b) { return (done[a.id] || 0) - (done[b.id] || 0) || a.id - b.id; });
    var remaining = daily;
    var parts = [];
    if (!cands.length) parts.push({ field: null, qty: daily });
    for (var c = 0; c < cands.length && remaining > 0.01; c++) {
      var q = Math.min(remaining, cands[c].area_ha);
      parts.push({ field: cands[c], qty: q });
      remaining -= q;
    }
    if (remaining > 0.01 && parts.length) parts[parts.length - 1].qty += remaining; // more than one pass over the team's fields
    parts.forEach(function (p) {
      var md = norm ? p.qty * (norm.labor_manual * (1 - mech) + norm.labor_mech * mech) : p.qty;
      var nW = Math.max(1, Math.min(workers.length || 1, Math.ceil(md)));
      var mh = norm && norm.equipment_type && norm.machine_h > 0 ? p.qty * norm.machine_h * mech : 0;
      var mach = [];
      if (mh > 0.05) {
        var n = Math.max(1, Math.ceil(mh / 9));
        machines.filter(function (m) { return m.type === norm.equipment_type; }).sort(function (a, b) { return (busy[a.id] || 0) - (busy[b.id] || 0); })
          .slice(0, n).forEach(function (m) { var hh = r2(mh / n); mach.push({ id: m.id, hours: hh }); busy[m.id] = (busy[m.id] || 0) + hh; });
      }
      specs.push({ task: task, norm: norm, field: p.field, qty: r2(p.qty), workers: takeWorkers(nW), hours: r2(Math.min(10, md * 8 / nW)), machines: mach,
        material: norm && norm.material && norm.material_per_ha > 0 ? { name: norm.material, unit: norm.material_unit, qty: r2(p.qty * norm.material_per_ha), price: norm.material_price } : null });
    });
  }
  var created = await db.transaction(async function (q) {
    var ids = [];
    for (var i = 0; i < specs.length; i++) {
      var sp = specs[i];
      var no = await nextOrderNo(q, day);
      var cat = categoryOf(sp.task.process);
      var r = await q('INSERT INTO mes_production_orders (order_no, origin, plan_id, plan_task_id, category, process, crop, cultivar_id, field_id, department_id, ' +
        "order_date, planned_qty, unit, planned_start, planned_end, priority, instructions, quality_requirements, status, created_by, created_at, approved_by, " +
        "approved_at, updated_at) VALUES (?, 'daily', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ha', ?, ?, 2, ?, ?, 'approved', ?, NOW(), ?, ?, NOW())",
      [no, plan.id, sp.task.id, cat, sp.task.process, sp.task.crop, sp.field ? sp.field.cultivar_id : null, sp.field ? sp.field.id : null, deptId, day, sp.qty,
        day + ' ' + wd.start + ':00', day + ' ' + wd.end + ':00', instructionsFor(sp.task, sp.norm, mech, sp.field && sp.field.cultivar_name, sp.field),
        QUALITY[cat], user ? user.id : null, plan.status_by, plan.status_at]);
      var id = r.insertId;
      if (sp.workers.length) await q('INSERT INTO mes_order_workers (order_id, user_id, role, planned_hours) VALUES ?', [sp.workers.map(function (w) { return [id, w, 'worker', sp.hours]; })]);
      if (sp.machines.length) await q('INSERT INTO mes_order_machines (order_id, equipment_id, planned_hours) VALUES ?', [sp.machines.map(function (m) { return [id, m.id, m.hours]; })]);
      if (sp.material) await q('INSERT INTO mes_order_materials (order_id, material, unit, planned_qty, unit_price) VALUES (?, ?, ?, ?, ?)', [id, sp.material.name, sp.material.unit, sp.material.qty, sp.material.price]);
      await event(q, id, 'created', null, 'approved', 'Daily order from the approved 5-day plan "' + plan.variant_name + '" (' + plan.period_start + ' .. ' + plan.period_end + ')', user ? user.id : null);
      ids.push(id);
    }
    return ids;
  });
  return { plan: plan, created: created, existing: 0 };
}

// ------------------------------------------------------------------ automatic delay detection (MES-036)
// Each order that turns late is announced as mes.order.delayed (core/events.js; the screens see "order-delayed" on mes.events).
async function checkDelays() {
  var now = nowStr();
  var late = await db.query("SELECT id, order_no, status, department_id FROM mes_production_orders WHERE " +
    "(status IN ('approved', 'scheduled', 'ready') AND planned_start < DATE_SUB(?, INTERVAL " + START_GRACE_H + " HOUR)) OR " +
    "(status IN ('running', 'paused') AND planned_end < ?)", [now, now]);
  for (var i = 0; i < late.length; i++) {
    var o = late[i];
    var reason = ['running', 'paused'].indexOf(o.status) >= 0 ? 'Not completed by the planned end' : 'Not started by the planned start';
    await db.transaction(async function (q) {
      var upd = await q("UPDATE mes_production_orders SET status = 'delayed', status_before_delay = ?, delay_reason = ?, updated_at = NOW() WHERE id = ? AND status = ?",
        [o.status, reason, o.id, o.status]);
      if (!upd.affectedRows) return; // another check (or a status change) got there first: no second history row or event
      await event(q, o.id, 'delayed', o.status, 'delayed', reason, null);
      await bus.emit(q, 'mes.order.delayed', { id: o.id, order_no: o.order_no, department_id: o.department_id, from: o.status, reason: reason,
        text: 'Order ' + o.order_no + ' delayed: ' + reason }, { ref_id: o.id });
    });
  }
  return late.length;
}

// ------------------------------------------------------------------ execution roll-up (MES-037, MES-040)
async function rollup(planId) {
  if (!planId) return;
  await planExec.recomputeFivePlan(planId);
  var p = await db.one('SELECT period_start FROM production_plans WHERE id = ?', [planId]);
  if (p) await planExec.rollupAnnual(Number(String(p.period_start).slice(0, 4)));
}

module.exports = { STATUSES: STATUSES, TERMINAL: TERMINAL, CATEGORIES: CATEGORIES, QUALITY: QUALITY, categoryOf: categoryOf, scopeTeams: scopeTeams,
  inScope: inScope, has: has, isManager: isManager, actionsFor: actionsFor, event: event, nextOrderNo: nextOrderNo, generateDaily: generateDaily,
  checkDelays: checkDelays, rollup: rollup, workday: workday, nowStr: nowStr };
