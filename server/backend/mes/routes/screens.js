// MES summaries for the MES screens: the MES dashboard (GET /api/mes/dashboard) and the overview of the areas that
// gather several MES pages (GET /api/mes/summary/:area - production, daily, equipment, irrigation, power), all from the
// records of the shared database. An overview has the shape of the ERP area overviews (erp/routes/summary.js):
//   kpis, donut, trend {series, values, labels?}, recent, bars; and optionally facts (a list of figures) and gantt.
// Each area needs one of its menu permissions; the dashboard needs `home` and shows the blocks the user may open.
// GET /api/mes/status: the state of the services the MES relies on, for the settings page (home or fulfilment).
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var dates = require('../../core/dates');
var S = require('../../core/summaries');
var n = S.n, r1 = S.r1, pct = S.pct, label = S.label, monthly = S.monthly, breakdown = S.breakdown, shares = S.shares, rows = S.rows;

function today() { return dates.today(); }
function dayOf(req, fallback) { return /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : fallback; }
// the last `days` days up to `to` as labels and an empty series
function lastDays(to, days) {
  var out = [];
  for (var i = days - 1; i >= 0; i--) out.push(dates.ymd(dates.addDays(dates.parse(to), -i)));
  return out;
}
async function byDay(sql, params, days) {
  var m = {};
  (await db.query(sql, params)).forEach(function (r) { m[S.d10(r.d)] = r1(r.v); });
  return days.map(function (d) { return m[d] || 0; });
}
var ACTIVE = "('approved', 'scheduled', 'pending', 'delayed')";
// production quantity of a material line in tonnes
var TONNES = "(CASE m.unit WHEN 't' THEN m.actual_qty WHEN 'kg' THEN m.actual_qty / 1000 ELSE 0 END)";

// the process step of an order (crop process names of the farm calendar), for the process overview
var STEPS = [
  { key: 'land', label: 'Land preparation', re: /land|plough|puddl|tillage|harrow/i },
  { key: 'sowing', label: 'Sowing / transplanting', re: /sow|plant|transplant|nursery|seedling/i },
  { key: 'irrigation', label: 'Irrigation', re: /irrigat|canal|water/i },
  { key: 'fertilizing', label: 'Fertilizing', re: /fertili|top-dress|manur/i },
  { key: 'weeding', label: 'Weeding', re: /weed/i },
  { key: 'pest', label: 'Pest monitoring', re: /pest|disease|spray/i },
  { key: 'survey', label: 'Crop survey', re: /survey|rogu|overwinter|inspection/i },
  { key: 'harvest', label: 'Harvesting', re: /harvest|thresh|seed lot|drying|collect/i }
];
function stepOf(process) {
  for (var i = 0; i < STEPS.length; i++) if (STEPS[i].re.test(process || '')) return STEPS[i];
  return null;
}

var AREAS = {
  // ------------------------------------------------------------------ production management
  production: { keys: ['annual', 'monthly', 'fifteen', 'five', 'orders', 'fulfilment', 'layout', 'weather'], build: async function (req) {
    var y = S.yearOf(req);
    var area = await db.one("SELECT COALESCE(SUM(area_ha), 0) AS ha, COUNT(*) AS n FROM fields WHERE status = 'active'");
    var o = await db.one('SELECT SUM(status IN ' + ACTIVE + ") AS active, SUM(status = 'delayed') AS n_delayed, SUM(status = 'completed') AS completed, " +
      "SUM(status NOT IN ('draft', 'cancelled')) AS released FROM mes_production_orders WHERE YEAR(order_date) = ?", [y]);
    var t = await db.one("SELECT COALESCE(SUM(t.planned_qty), 0) AS plan, COALESCE(SUM(t.executed_qty), 0) AS done FROM plan_tasks t JOIN production_plans p ON p.id = t.plan_id " +
      "WHERE p.plan_type = 'annual' AND p.status IN ('approved', 'submitted') AND YEAR(p.period_start) = ?", [y]);
    var est = await db.one("SELECT COALESCE(SUM(p.value * f.area_ha), 0) AS t FROM cps_predictions p JOIN fields f ON f.id = p.field_id " +
      "WHERE p.kind = 'yield' AND p.id IN (SELECT MAX(id) FROM cps_predictions WHERE kind = 'yield' GROUP BY field_id)");
    var cal = await db.query("SELECT l.crop, MIN(l.sowing_date) AS sow_from, MAX(l.sowing_date) AS sow_to, MIN(l.harvest_date) AS harvest_from, MAX(l.harvest_date) AS harvest_to " +
      "FROM pl_crop_lines l JOIN pl_plans p ON p.id = l.plan_id WHERE p.plan_level = 'seasonal' AND p.status IN ('approved', 'closed') AND p.year = ? GROUP BY l.crop", [y]);
    var orders = rows(await db.query("SELECT o.order_no, o.crop, f.soil_no AS field, o.process, o.planned_qty, o.actual_qty, o.unit, o.status FROM mes_production_orders o " +
      'LEFT JOIN fields f ON f.id = o.field_id WHERE o.status IN ' + ACTIVE + " ORDER BY o.status = 'delayed' DESC, o.planned_end, o.id LIMIT 6"));
    orders.forEach(function (r) { r.progress = r.planned_qty ? Math.min(100, pct(r.actual_qty, r.planned_qty)) : 0; r.crop = r.crop || '-'; });
    return {
      kpis: [
        { key: 'area', label: 'Cultivation area', value: r1(area.ha), unit: 'ha', sub: n(area.n) + ' seed fields' },
        { key: 'active', label: 'Active orders', value: n(o.active), sub: 'of ' + n(o.released) + ' released', link: '/mes/production?tab=orders' },
        { key: 'delayed', label: 'Delayed', value: n(o.n_delayed), tone: n(o.n_delayed) ? 'bad' : null },
        { key: 'completed', label: 'Completed', value: n(o.completed), pct: pct(o.completed, o.released), sub: 'of released' },
        { key: 'progress', label: 'Plan progress', value: pct(t.done, t.plan), unit: '%', sub: r1(t.done) + ' of ' + r1(t.plan) + ' units (annual)' },
        { key: 'yield', label: 'Est. yield', value: r1(est.t), unit: 't', sub: 'CPS yield prediction' }
      ],
      donut: { title: 'Production by crop (area)', unit: 'ha', items: await breakdown("SELECT COALESCE(c.name, f.crop) AS k, SUM(f.area_ha) AS v FROM fields f LEFT JOIN cultivars c ON c.id = f.cultivar_id WHERE f.status = 'active' GROUP BY k") },
      trend: { title: 'Annual plan: planned vs executed work', unit: 'units', series: ['Plan', 'Executed'], values: [
        await monthly("SELECT MONTH(t.start_date) AS m, SUM(t.planned_qty) AS v FROM plan_tasks t JOIN production_plans p ON p.id = t.plan_id WHERE p.plan_type = 'annual' AND p.status IN ('approved', 'submitted') AND YEAR(t.start_date) = ? GROUP BY m", [y]),
        await monthly("SELECT MONTH(t.start_date) AS m, SUM(t.executed_qty) AS v FROM plan_tasks t JOIN production_plans p ON p.id = t.plan_id WHERE p.plan_type = 'annual' AND p.status IN ('approved', 'submitted') AND YEAR(t.start_date) = ? GROUP BY m", [y])] },
      recent: { title: 'Active production orders', link: '/mes/production?tab=orders', columns: [{ key: 'order_no', label: 'Order' }, { key: 'field', label: 'Field' }, { key: 'crop', label: 'Crop' },
        { key: 'process', label: 'Process' }, { key: 'progress', label: 'Progress', type: 'bar' }, { key: 'status', label: 'Status', type: 'status' }], rows: orders },
      bars: { title: 'Orders completed by category (' + y + ')', items: (await db.query("SELECT category, COUNT(*) AS n, SUM(status = 'completed') AS done FROM mes_production_orders WHERE YEAR(order_date) = ? AND status <> 'cancelled' GROUP BY category ORDER BY n DESC LIMIT 6", [y]))
        .map(function (r) { return { label: label(r.category), value: n(r.done) + ' / ' + n(r.n), pct: pct(r.done, r.n) }; }) },
      gantt: { title: 'Production calendar ' + y, from: y + '-01-01', to: y + '-12-31', rows: cal.map(function (c) {
        var bars = [];
        var sf = S.d10(c.sow_from), st = S.d10(c.sow_to), hf = S.d10(c.harvest_from), ht = S.d10(c.harvest_to);
        if (sf && st) bars.push({ from: sf, to: st, label: 'Sowing', kind: 'plan' });
        if (st && hf) bars.push({ from: st, to: hf, label: 'Growing', kind: 'grow' });
        if (hf && ht) bars.push({ from: hf, to: ht, label: 'Harvest', kind: 'harvest' });
        return { label: label(c.crop), bars: bars };
      }) }
    };
  } },

  // ------------------------------------------------------------------ production daily
  daily: { keys: ['diary', 'orders'], build: async function (req) {
    var last = await db.one('SELECT MAX(report_date) AS d FROM daily_reports WHERE report_date <= CURDATE()');
    var day = dayOf(req, today());
    var fields = await db.one("SELECT COUNT(*) AS n FROM fields WHERE status = 'active'");
    var on = "o.status NOT IN ('draft', 'cancelled') AND DATE(o.planned_start) <= ? AND DATE(o.planned_end) >= ?";
    var w = await db.one('SELECT COUNT(DISTINCT o.field_id) AS fields, COUNT(*) AS orders FROM mes_production_orders o WHERE ' + on, [day, day]);
    var lab = await db.one('SELECT COUNT(DISTINCT w.user_id) AS n FROM mes_order_workers w JOIN mes_production_orders o ON o.id = w.order_id WHERE ' + on, [day, day]);
    var mac = await db.one('SELECT COUNT(DISTINCT mm.equipment_id) AS n FROM mes_order_machines mm JOIN mes_production_orders o ON o.id = mm.order_id WHERE ' + on, [day, day]);
    var mat = await db.one('SELECT COALESCE(SUM(' + TONNES + '), 0) AS t FROM mes_order_materials m JOIN mes_production_orders o ON o.id = m.order_id WHERE ' + on, [day, day]);
    var water = await db.one('SELECT COALESCE(SUM(volume_m3), 0) AS v FROM wm_consumption WHERE reading_date = ?', [day]);
    var out = await db.one('SELECT COALESCE(SUM(net_kg), 0) / 1000 AS t FROM pm_harvests WHERE harvest_date = ?', [day]);
    var acts = rows(await db.query('SELECT f.soil_no AS field, COALESCE(o.crop, \'-\') AS crop, o.process, o.planned_qty, o.actual_qty, o.unit, o.status FROM mes_production_orders o ' +
      'LEFT JOIN fields f ON f.id = o.field_id WHERE ' + on + " ORDER BY o.status = 'delayed' DESC, o.id LIMIT 8", [day, day]));
    acts.forEach(function (r) { r.progress = r.planned_qty ? Math.min(100, pct(r.actual_qty, r.planned_qty)) : 0; r.field = r.field || '-'; });
    var steps = {};
    (await db.query('SELECT o.process, SUM(o.planned_qty) AS plan, SUM(COALESCE(o.actual_qty, 0)) AS done FROM mes_production_orders o WHERE ' + on + ' GROUP BY o.process', [day, day]))
      .forEach(function (r) { var k = label(r.process); steps[k] = steps[k] || { plan: 0, done: 0 }; steps[k].plan += n(r.plan); steps[k].done += n(r.done); });
    var to = day;
    var days = lastDays(to, 14);
    return {
      date: day, last_report: S.d10(last.d),
      kpis: [
        { key: 'fields', label: 'Fields working', value: n(w.fields), unit: '/ ' + n(fields.n), sub: n(w.orders) + ' orders' },
        { key: 'labor', label: 'Labor assigned', value: n(lab.n), unit: 'people' },
        { key: 'equipment', label: 'Equipment', value: n(mac.n), unit: 'machines' },
        { key: 'materials', label: 'Materials used', value: r1(mat.t), unit: 't' },
        { key: 'water', label: 'Water used', value: Math.round(n(water.v)), unit: 'm³' },
        { key: 'output', label: 'Output (harvest)', value: r1(out.t), unit: 't' }
      ],
      donut: { title: 'Work of the day by category', unit: 'orders', items: await breakdown('SELECT o.category AS k, COUNT(*) AS v FROM mes_production_orders o WHERE ' + on + ' GROUP BY o.category', [day, day]) },
      trend: { title: 'Work orders per day (14 days)', unit: 'orders', series: ['Issued', 'Completed'], labels: days.map(function (d) { return d.slice(5); }), values: [
        await byDay("SELECT order_date AS d, COUNT(*) AS v FROM mes_production_orders WHERE order_date BETWEEN ? AND ? AND status NOT IN ('draft', 'cancelled') GROUP BY order_date", [days[0], to], days),
        await byDay("SELECT order_date AS d, SUM(status = 'completed') AS v FROM mes_production_orders WHERE order_date BETWEEN ? AND ? GROUP BY order_date", [days[0], to], days)] },
      recent: { title: 'Field activities on ' + day, link: '/mes/production?tab=orders', columns: [{ key: 'field', label: 'Field' }, { key: 'crop', label: 'Crop' }, { key: 'process', label: 'Activity' },
        { key: 'planned_qty', label: 'Plan', type: 'num' }, { key: 'actual_qty', label: 'Actual', type: 'num' }, { key: 'progress', label: 'Progress', type: 'bar' }, { key: 'status', label: 'Status', type: 'status' }], rows: acts },
      bars: { title: 'Progress by process', items: Object.keys(steps).map(function (k) { return { label: k, value: r1(steps[k].done) + ' / ' + r1(steps[k].plan), pct: Math.min(100, pct(steps[k].done, steps[k].plan)) }; }) }
    };
  } },

  // ------------------------------------------------------------------ equipment
  equipment: { keys: ['equipment', 'machinery_map'], build: async function (req) {
    var y = S.yearOf(req);
    var e = await db.one("SELECT COUNT(*) AS n, SUM(status = 'operating') AS op, SUM(status = 'repair') AS rep, SUM(status = 'idle') AS idle FROM equipment");
    var due = await db.one('SELECT COUNT(*) AS n FROM fem_maintenance_plans WHERE interval_days IS NOT NULL AND last_done_on IS NOT NULL AND DATE_ADD(last_done_on, INTERVAL interval_days DAY) <= CURDATE() + INTERVAL 7 DAY');
    var hours = await db.one('SELECT COALESCE(SUM(l.hours), 0) AS h, COALESCE(SUM(l.hours * e.hourly_cost), 0) AS cost FROM fem_machine_log l JOIN equipment e ON e.id = l.equipment_id WHERE YEAR(l.log_date) = ?', [y]);
    var mc = await db.one('SELECT COALESCE(SUM(labour_cost + parts_cost), 0) AS v, COALESCE(SUM(downtime_h), 0) AS down FROM fem_work_orders WHERE YEAR(reported_on) = ?', [y]);
    var fuel = await db.one('SELECT COALESCE(SUM(l.hours * t.fuel_l_h), 0) AS l FROM fem_machine_log l JOIN equipment e ON e.id = l.equipment_id JOIN machine_types t ON t.type = e.type WHERE YEAR(l.log_date) = ?', [y]);
    var list = rows(await db.query('SELECT e.equipment_no, e.designation, e.type, d.name AS location, e.status, ' +
      '(SELECT COALESCE(SUM(l.hours), 0) FROM fem_machine_log l WHERE l.equipment_id = e.id AND l.log_date > CURDATE() - INTERVAL 30 DAY) AS hours_30d, ' +
      '(SELECT MIN(DATE_ADD(p.last_done_on, INTERVAL p.interval_days DAY)) FROM fem_maintenance_plans p WHERE p.equipment_id = e.id AND p.interval_days IS NOT NULL) AS next_maintenance ' +
      "FROM equipment e LEFT JOIN departments d ON d.id = e.department_id ORDER BY e.status = 'operating' DESC, hours_30d DESC LIMIT 6"));
    list.forEach(function (r) { r.utilization = Math.min(100, pct(r.hours_30d, 30 * 8)); });
    return {
      kpis: [
        { key: 'total', label: 'Total equipment', value: n(e.n) },
        { key: 'operating', label: 'In operation', value: n(e.op), pct: pct(e.op, e.n) },
        { key: 'repair', label: 'Under maintenance', value: n(e.rep), pct: pct(e.rep, e.n), tone: n(e.rep) ? 'bad' : null },
        { key: 'idle', label: 'Idle / available', value: n(e.idle), pct: pct(e.idle, e.n) },
        { key: 'due', label: 'Maintenance due (7 days)', value: n(due.n), tone: n(due.n) ? 'warn' : null }
      ],
      donut: { title: 'Equipment by type', unit: 'units', items: await breakdown('SELECT COALESCE(t.category, e.type) AS k, COUNT(*) AS v FROM equipment e LEFT JOIN machine_types t ON t.type = e.type GROUP BY k') },
      trend: { title: 'Machine hours: planned vs logged', unit: 'h', series: ['Planned', 'Logged'], values: [
        await monthly('SELECT MONTH(o.planned_start) AS m, SUM(mm.planned_hours) AS v FROM mes_order_machines mm JOIN mes_production_orders o ON o.id = mm.order_id WHERE YEAR(o.planned_start) = ? GROUP BY m', [y]),
        await monthly('SELECT MONTH(log_date) AS m, SUM(hours) AS v FROM fem_machine_log WHERE YEAR(log_date) = ? GROUP BY m', [y])] },
      recent: { title: 'Equipment list (summary)', link: '/mes/equipment?tab=list', columns: [{ key: 'equipment_no', label: 'Equipment ID' }, { key: 'designation', label: 'Name' },
        { key: 'location', label: 'Unit' }, { key: 'status', label: 'Status', type: 'status' }, { key: 'utilization', label: 'Utilization (30 d)', type: 'bar' }, { key: 'next_maintenance', label: 'Next maintenance', type: 'date' }], rows: list },
      bars: { title: 'Operation status by type', items: (await db.query("SELECT COALESCE(t.category, e.type) AS k, COUNT(*) AS n, SUM(e.status = 'operating') AS op FROM equipment e LEFT JOIN machine_types t ON t.type = e.type GROUP BY k ORDER BY n DESC LIMIT 6"))
        .map(function (r) { return { label: label(r.k), value: n(r.op) + ' / ' + n(r.n), pct: pct(r.op, r.n) }; }) },
      facts: { title: 'Cost & usage (' + y + ')', items: [
        { label: 'Fuel consumption (estimated)', value: Math.round(n(fuel.l)), unit: 'L' },
        { label: 'Machine hours logged', value: Math.round(n(hours.h)), unit: 'h' },
        { label: 'Maintenance cost', value: Math.round(n(mc.v)), unit: 'money' },
        { label: 'Operation cost', value: Math.round(n(hours.cost)), unit: 'money' },
        { label: 'Total equipment cost', value: Math.round(n(mc.v) + n(hours.cost)), unit: 'money', total: true }] }
    };
  } },

  // ------------------------------------------------------------------ irrigation
  irrigation: { keys: ['irrigation'], build: async function (req) {
    var y = S.yearOf(req);
    var day = today();
    var paddy = await db.one("SELECT COALESCE(SUM(area_ha), 0) AS ha FROM fields WHERE status = 'active'");
    var st = await db.one('SELECT COALESCE(SUM(CASE WHEN s.start_date <= ? AND s.end_date >= ? THEN f.area_ha END), 0) AS now, ' +
      "COALESCE(SUM(CASE WHEN s.status = 'done' THEN f.area_ha END), 0) AS done FROM wm_schedules s JOIN fields f ON f.id = s.field_id", [day, day]);
    var lastDay = await db.one('SELECT MAX(reading_date) AS d FROM wm_consumption WHERE reading_date <= CURDATE()');
    var ld = S.d10(lastDay.d) || day;
    var used = await db.one('SELECT COALESCE(SUM(volume_m3), 0) AS v, COALESCE(SUM(energy_kwh), 0) AS kwh FROM wm_consumption WHERE reading_date = ?', [ld]);
    var season = await db.one('SELECT COALESCE(SUM(volume_m3), 0) AS v FROM wm_consumption WHERE YEAR(reading_date) = ?', [y]);
    var pumps = await db.one("SELECT COUNT(*) AS n, SUM(status = 'running') AS run, SUM(status = 'fault') AS fault, COALESCE(SUM(flow_m3h), 0) AS flow FROM irrigation_pumps");
    var src = await db.one('SELECT COALESCE(SUM(capacity_m3), 0) AS cap, COALESCE(SUM(current_m3), 0) AS cur FROM wm_sources');
    // status of the seed fields by their irrigation schedules
    var fieldsState = await db.query('SELECT f.id, f.area_ha, ' +
      'MAX(s.start_date <= ? AND s.end_date >= ?) AS now, MAX(s.start_date > ?) AS later, MAX(s.status = \'done\' AND YEAR(s.end_date) = ?) AS done ' +
      "FROM fields f LEFT JOIN wm_schedules s ON s.field_id = f.id WHERE f.status = 'active' GROUP BY f.id", [day, day, day, y]);
    var cls = { 'In progress': 0, Scheduled: 0, Irrigated: 0, 'Not irrigated': 0 };
    fieldsState.forEach(function (f) { cls[n(f.now) ? 'In progress' : n(f.later) ? 'Scheduled' : n(f.done) ? 'Irrigated' : 'Not irrigated'] += n(f.area_ha); });
    var maxFlow = Math.max(1, n(pumps.flow));
    return {
      kpis: [
        { key: 'area', label: 'Irrigable area', value: r1(paddy.ha), unit: 'ha' },
        { key: 'now', label: 'Irrigation now', value: r1(st.now), unit: 'ha', pct: pct(st.now, paddy.ha) },
        { key: 'used', label: 'Water used', value: Math.round(n(used.v)), unit: 'm³', sub: 'on ' + ld },
        { key: 'pumps', label: 'Active pumps', value: n(pumps.run), unit: '/ ' + n(pumps.n), sub: n(pumps.fault) ? n(pumps.fault) + ' in fault' : 'no faults', tone: n(pumps.fault) ? 'warn' : null },
        { key: 'storage', label: 'Reservoir level', value: pct(src.cur, src.cap), unit: '%', sub: Math.round(n(src.cur)).toLocaleString() + ' m³' },
        { key: 'status', label: 'System status', value: n(pumps.fault) ? 1 : 0, text: n(pumps.fault) ? 'Check pumps' : 'Normal', tone: n(pumps.fault) ? 'warn' : 'good' }
      ],
      donut: { title: 'Irrigation status (' + r1(paddy.ha) + ' ha)', unit: 'ha', items: Object.keys(cls).map(function (k) { return { label: k, value: r1(cls[k]) }; }).filter(function (i) { return i.value > 0; }) },
      trend: { title: 'Water allocation: planned vs used', unit: 'm³', series: ['Planned', 'Used'], values: [
        await monthly('SELECT MONTH(alloc_date) AS m, SUM(planned_m3) AS v FROM wm_allocations WHERE YEAR(alloc_date) = ? GROUP BY m', [y]),
        await monthly('SELECT MONTH(reading_date) AS m, SUM(volume_m3) AS v FROM wm_consumption WHERE YEAR(reading_date) = ? GROUP BY m', [y])] },
      recent: { title: 'Irrigation schedule', link: '/mes/irrigation?tab=system', columns: [{ key: 'field', label: 'Field' }, { key: 'crop', label: 'Crop' }, { key: 'start_date', label: 'From', type: 'date' },
        { key: 'end_date', label: 'To', type: 'date' }, { key: 'depth_mm', label: 'Depth mm', type: 'num' }, { key: 'method', label: 'Method' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT f.soil_no AS field, f.crop, s.start_date, s.end_date, s.depth_mm, s.method, s.status FROM wm_schedules s JOIN fields f ON f.id = s.field_id ' +
          'ORDER BY ABS(DATEDIFF(s.start_date, CURDATE())), s.id LIMIT 6')) },
      bars: { title: 'Pumps', items: (await db.query('SELECT name, status, flow_m3h, power_kw FROM irrigation_pumps ORDER BY name'))
        .map(function (p) { return { label: p.name + ' · ' + p.status, value: r1(p.flow_m3h) + ' m³/h', pct: p.status === 'running' ? pct(p.flow_m3h, maxFlow) : 0 }; }) },
      facts: { title: 'Water source & supply', items: [
        { label: 'Reservoir level', value: pct(src.cur, src.cap), unit: '%' },
        { label: 'Pump capacity', value: Math.round(n(pumps.flow)), unit: 'm³/h' },
        { label: 'Supply on ' + ld, value: Math.round(n(used.v)), unit: 'm³' },
        { label: 'Pumping energy on ' + ld, value: Math.round(n(used.kwh)), unit: 'kWh' },
        { label: 'Season total ' + y, value: Math.round(n(season.v)), unit: 'm³', total: true }] }
    };
  } },

  // ------------------------------------------------------------------ power
  power: { keys: ['power_consumption', 'power_system'], build: async function () {
    var last = await db.one('SELECT MAX(reading_date) AS d FROM power_consumption WHERE reading_date <= CURDATE()');
    var ld = S.d10(last.d) || today();
    var tday = await db.one('SELECT COALESCE(SUM(kwh), 0) AS v FROM power_consumption WHERE reading_date = ?', [ld]);
    var avg = await db.one('SELECT COALESCE(SUM(kwh), 0) / 30 AS v FROM power_consumption WHERE reading_date > ? - INTERVAL 30 DAY AND reading_date <= ?', [ld, ld]);
    var st = await db.one("SELECT COUNT(*) AS n, COALESCE(SUM(load_kw), 0) AS load_kw, COALESCE(SUM(capacity_kw), 0) AS cap, SUM(status <> 'normal') AS faults FROM power_stations");
    var pl = await db.one("SELECT COUNT(*) AS n, SUM(status <> 'normal') AS faults FROM power_lines");
    var days = lastDays(ld, 14);
    var series = await byDay('SELECT reading_date AS d, SUM(kwh) AS v FROM power_consumption WHERE reading_date BETWEEN ? AND ? GROUP BY reading_date', [days[0], ld], days);
    var mean = r1(series.reduce(function (s, v) { return s + v; }, 0) / days.length);
    return {
      date: ld,
      kpis: [
        { key: 'today', label: 'Consumption ' + ld.slice(5), value: Math.round(n(tday.v)), unit: 'kWh', change: n(avg.v) ? Math.round(((n(tday.v) - n(avg.v)) / n(avg.v)) * 1000) / 10 : null, lower_better: true, sub: 'vs 30-d avg' },
        { key: 'avg', label: 'Daily average (30 d)', value: Math.round(n(avg.v)), unit: 'kWh' },
        { key: 'load', label: 'Load now', value: Math.round(n(st.load_kw)), unit: 'kW', sub: 'of ' + Math.round(n(st.cap)) + ' kW' },
        { key: 'util', label: 'Utilization', value: pct(st.load_kw, st.cap), unit: '%', pct: pct(st.load_kw, st.cap) },
        { key: 'faults', label: 'Faults & warnings', value: n(st.faults) + n(pl.faults), unit: '/ ' + (n(st.n) + n(pl.n)), sub: 'stations and lines', tone: n(st.faults) + n(pl.faults) ? 'bad' : 'good' }
      ],
      donut: { title: 'Consumption by unit (30 days)', unit: 'kWh', items: await breakdown('SELECT COALESCE(d.name, \'Other\') AS k, SUM(p.kwh) AS v FROM power_consumption p LEFT JOIN departments d ON d.id = p.department_id ' +
        'WHERE p.reading_date > ? - INTERVAL 30 DAY AND p.reading_date <= ? GROUP BY k', [ld, ld]) },
      trend: { title: 'Power consumption (14 days)', unit: 'kWh', series: ['14-day average', 'Consumption'], labels: days.map(function (d) { return d.slice(5); }),
        values: [days.map(function () { return mean; }), series] },
      recent: { title: 'Real-time power monitoring', link: '/mes/power?tab=system', columns: [{ key: 'name', label: 'Station' }, { key: 'type', label: 'Type' },
        { key: 'load_kw', label: 'Load kW', type: 'num' }, { key: 'capacity_kw', label: 'Capacity kW', type: 'num' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query("SELECT name, type, load_kw, capacity_kw, status FROM power_stations ORDER BY status = 'fault' DESC, load_kw DESC LIMIT 8")) },
      bars: { title: 'Load by station', items: (await db.query('SELECT name, load_kw, capacity_kw FROM power_stations WHERE capacity_kw > 0 ORDER BY load_kw DESC LIMIT 6'))
        .map(function (s) { return { label: s.name, value: r1(s.load_kw) + ' kW', pct: pct(s.load_kw, s.capacity_kw) }; }) }
    };
  } }
};

router.get('/summary/:area', h.wrap(async function (req, res) {
  var a = AREAS[req.params.area];
  if (!a) throw h.fail(404, 'Unknown MES area');
  if (!a.keys.some(function (k) { return auth.can(req.user, k); })) throw h.fail(403, 'You do not have permission for this function (' + a.keys.join(' or ') + ')');
  var out = await a.build(req);
  out.area = req.params.area;
  out.year = S.yearOf(req);
  res.json(out);
}));

// ------------------------------------------------------------------ MES dashboard
router.get('/dashboard', auth.requireMenu('home'), h.wrap(async function (req, res) {
  var u = req.user;
  var day = today();
  var out = { date: day, time: new Date().toISOString() };

  // the plan chain: annual plan (ERP), monthly, 15-day and 5-day plans in force today, the daily report
  var levels = [['annual', 'Annual plan'], ['monthly', 'Monthly directive'], ['fifteen', '15-day plan'], ['five', '5-day directive']];
  out.chain = [];
  for (var i = 0; i < levels.length; i++) {
    var lv = levels[i][0];
    var p = await db.one("SELECT COUNT(DISTINCT p.id) AS plans, MIN(p.period_start) AS f, MAX(p.period_end) AS t, COALESCE(SUM(t.planned_qty), 0) AS q, COALESCE(SUM(t.executed_qty), 0) AS e, " +
      "MAX(p.status = 'approved') AS approved FROM production_plans p LEFT JOIN plan_tasks t ON t.plan_id = p.id " +
      "WHERE p.plan_type = ? AND p.period_start <= ? AND p.period_end >= ? AND p.status IN ('approved', 'submitted')", [lv, day, day]);
    out.chain.push({ key: lv, label: levels[i][1], plans: n(p.plans), from: S.d10(p.f), to: S.d10(p.t), planned: r1(p.q), executed: r1(p.e),
      status: n(p.plans) ? (n(p.approved) ? 'approved' : 'submitted') : 'none', link: '/mes/production?tab=plans&level=' + lv });
  }
  var ann = await db.one("SELECT COALESCE(SUM(l.area_ha), 0) AS ha FROM pl_crop_lines l JOIN pl_plans p ON p.id = l.plan_id WHERE p.plan_level = 'annual' AND p.status = 'approved' AND p.year = ?", [Number(day.slice(0, 4))]);
  out.chain[0].area_ha = r1(ann.ha);
  var dr = await db.one('SELECT MAX(report_date) AS d FROM daily_reports WHERE report_date <= ?', [day]);
  var drd = S.d10(dr.d);
  var drs = drd ? await db.one('SELECT COALESCE(SUM(plan_qty), 0) AS p, COALESCE(SUM(exec_qty), 0) AS e, COUNT(*) AS n FROM daily_reports WHERE report_date = ?', [drd]) : { p: 0, e: 0, n: 0 };
  out.daily = { date: drd, reports: n(drs.n), progress: Math.min(100, pct(drs.e, drs.p)), link: '/mes/diary' };

  // process execution of the orders running today, by process step
  var on = "o.status NOT IN ('draft', 'cancelled') AND DATE(o.planned_start) <= ? AND DATE(o.planned_end) >= ?";
  var steps = {};
  (await db.query('SELECT o.process, o.status, o.planned_qty, COALESCE(o.actual_qty, 0) AS actual_qty FROM mes_production_orders o WHERE ' + on, [day, day])).forEach(function (o) {
    var s = stepOf(o.process);
    var k = s ? s.label : label(o.process);
    var x = steps[k] = steps[k] || { label: k, plan: 0, done: 0, orders: 0, delayed: 0 };
    x.plan += n(o.planned_qty); x.done += n(o.actual_qty); x.orders++; if (o.status === 'delayed') x.delayed++;
  });
  // the 7 steps with the most orders, the rest folded into one row, so every running order is counted
  var list = Object.keys(steps).map(function (k) { return steps[k]; }).sort(function (a, b) { return b.orders - a.orders; });
  if (list.length > 8) {
    var rest = list.slice(7).reduce(function (a, x) {
      a.plan += x.plan; a.done += x.done; a.orders += x.orders; a.delayed += x.delayed; return a;
    }, { label: 'Other steps (' + (list.length - 7) + ')', plan: 0, done: 0, orders: 0, delayed: 0 });
    list = list.slice(0, 7).concat([rest]);
  }
  out.execution = list.map(function (x) {
    var p2 = Math.min(100, pct(x.done, x.plan));
    return { label: x.label, orders: x.orders, pct: p2, status: p2 >= 100 ? 'completed' : x.delayed ? 'delayed' : p2 > 0 ? 'in_progress' : 'planned' };
  });

  // growth stage and the yield estimate of the field with the latest survey
  var g = await db.one('SELECT s.field_id, s.survey_date, s.days_after_sowing, s.growth_stage, f.soil_no, f.crop, f.area_ha, c.name AS cultivar, c.maturity_days FROM growth_surveys s ' +
    'JOIN fields f ON f.id = s.field_id LEFT JOIN cultivars c ON c.id = f.cultivar_id ORDER BY s.survey_date DESC, s.id DESC LIMIT 1');
  if (g) {
    var yp = await db.one("SELECT value, unit, made_at FROM cps_predictions WHERE kind = 'yield' AND field_id = ? ORDER BY made_at DESC, id DESC LIMIT 1", [g.field_id]);
    var pl = await db.one("SELECT l.target_yield_t_ha FROM pl_crop_lines l JOIN pl_plans p ON p.id = l.plan_id WHERE l.field_id = ? AND p.status IN ('approved', 'closed') ORDER BY p.year DESC, p.id DESC LIMIT 1", [g.field_id]);
    out.growth = { field: g.soil_no, crop: g.crop, cultivar: g.cultivar, survey_date: S.d10(g.survey_date), stage: g.growth_stage, day: n(g.days_after_sowing), of: n(g.maturity_days),
      yield_t_ha: yp ? r1(yp.value) : null, plan_t_ha: pl ? r1(pl.target_yield_t_ha) : null,
      vs_plan: yp && pl && n(pl.target_yield_t_ha) ? Math.round(((n(yp.value) - n(pl.target_yield_t_ha)) / n(pl.target_yield_t_ha)) * 1000) / 10 : null };
  }

  // weather of today and the latest soil readings
  var wx = await db.one('SELECT obs_date, conditions, t_max, t_min, t_avg, humidity, rainfall FROM weather_daily WHERE obs_date <= ? ORDER BY obs_date DESC LIMIT 1', [day]);
  var soil = await db.one('SELECT AVG(r.moisture_pct) AS moisture, AVG(r.soil_temp) AS temp, AVG(r.water_level_cm) AS level, MAX(r.measured_at) AS at FROM soil_readings r ' +
    'WHERE r.measured_at >= (SELECT MAX(measured_at) FROM soil_readings) - INTERVAL 3 HOUR');
  out.weather = wx ? { date: S.d10(wx.obs_date), conditions: wx.conditions, t_avg: r1(wx.t_avg), t_max: r1(wx.t_max), t_min: r1(wx.t_min), humidity: r1(wx.humidity), rain: r1(wx.rainfall),
    soil_moisture: r1(soil.moisture), soil_temp: r1(soil.temp), water_level: r1(soil.level), soil_at: soil.at ? new Date(soil.at).toISOString() : null } : null;

  // resources allocated to the orders of today against what there is
  var emp = await db.one("SELECT COUNT(*) AS n FROM hr_employees WHERE status = 'active'");
  var lab = await db.one('SELECT COUNT(DISTINCT w.user_id) AS n FROM mes_order_workers w JOIN mes_production_orders o ON o.id = w.order_id WHERE ' + on, [day, day]);
  var eq = await db.one("SELECT COUNT(*) AS n, SUM(status <> 'repair') AS ok FROM equipment");
  var mac = await db.one('SELECT COUNT(DISTINCT mm.equipment_id) AS n FROM mes_order_machines mm JOIN mes_production_orders o ON o.id = mm.order_id WHERE ' + on, [day, day]);
  var mat = await db.one('SELECT COALESCE(SUM(CASE m.unit WHEN \'t\' THEN m.planned_qty WHEN \'kg\' THEN m.planned_qty / 1000 ELSE 0 END), 0) AS t FROM mes_order_materials m JOIN mes_production_orders o ON o.id = m.order_id WHERE ' + on, [day, day]);
  var wa = await db.one('SELECT COALESCE(SUM(planned_m3), 0) AS plan, COALESCE(SUM(actual_m3), 0) AS act FROM wm_allocations WHERE YEAR(alloc_date) = YEAR(?) AND MONTH(alloc_date) = MONTH(?)', [day, day]);
  var fl = await db.one("SELECT COALESCE(SUM(area_ha), 0) AS total, COALESCE(SUM(CASE WHEN id IN (SELECT field_id FROM mes_production_orders o WHERE " + on + ') THEN area_ha END), 0) AS used FROM fields WHERE status = \'active\'', [day, day]);
  out.resources = [
    { key: 'labor', label: 'Labor', value: n(lab.n), of: n(emp.n), unit: 'people', pct: pct(lab.n, emp.n) },
    { key: 'equipment', label: 'Equipment', value: n(mac.n), of: n(eq.ok), unit: 'machines', pct: pct(mac.n, eq.ok) },
    { key: 'materials', label: 'Materials', value: r1(mat.t), unit: 't planned', pct: null },
    { key: 'water', label: 'Water (month)', value: Math.round(n(wa.act)), of: Math.round(n(wa.plan)), unit: 'm³', pct: pct(wa.act, wa.plan) },
    { key: 'land', label: 'Land', value: r1(fl.used), of: r1(fl.total), unit: 'ha', pct: pct(fl.used, fl.total) }
  ];

  // power of the last day against the 30-day average
  if (auth.can(u, 'power_consumption') || auth.can(u, 'power_system')) {
    var pd = await db.one('SELECT MAX(reading_date) AS d FROM power_consumption WHERE reading_date <= ?', [day]);
    var pdd = S.d10(pd.d);
    if (pdd) {
      var pv = await db.one('SELECT COALESCE(SUM(kwh), 0) AS v FROM power_consumption WHERE reading_date = ?', [pdd]);
      var pa = await db.one('SELECT COALESCE(SUM(kwh), 0) / 30 AS v FROM power_consumption WHERE reading_date > ? - INTERVAL 30 DAY AND reading_date <= ?', [pdd, pdd]);
      var week = lastDays(pdd, 7);
      out.power = { date: pdd, kwh: Math.round(n(pv.v)), avg: Math.round(n(pa.v)), vs_avg: pct(pv.v, pa.v), days: week.map(function (d) { return d.slice(5); }),
        values: await byDay('SELECT reading_date AS d, SUM(kwh) AS v FROM power_consumption WHERE reading_date BETWEEN ? AND ? GROUP BY reading_date', [week[0], pdd], week) };
    }
  }

  // quality: open deviations, pest alerts, inspections due
  var q = [];
  (await db.query("SELECT d.dev_no, d.description, d.severity, d.status FROM qm_deviations d WHERE d.status <> 'closed' ORDER BY d.found_on DESC LIMIT 3")).forEach(function (d) {
    q.push({ level: d.severity === 'major' ? 'critical' : 'serious', text: d.dev_no + ': ' + d.description, action: d.status === 'open' ? 'Action' : 'Check' });
  });
  var pr = await db.query("SELECT f.soil_no, p.value FROM cps_predictions p JOIN fields f ON f.id = p.field_id WHERE p.kind = 'pest_risk' AND p.id IN (SELECT MAX(id) FROM cps_predictions WHERE kind = 'pest_risk' GROUP BY field_id) AND p.value >= 50 ORDER BY p.value DESC LIMIT 2");
  pr.forEach(function (p) { q.push({ level: 'warning', text: p.soil_no + ': pest risk score ' + Math.round(n(p.value)), action: 'Check' }); });
  out.quality = { link: '/mes/quality', items: q };

  // production of the last daily report by unit
  out.summary = drd ? rows(await db.query('SELECT d.name AS unit, d.crop, COUNT(*) AS reports, SUM(r.plan_qty) AS plan, SUM(r.exec_qty) AS done FROM daily_reports r JOIN departments d ON d.id = r.department_id ' +
    'WHERE r.report_date = ? GROUP BY d.id ORDER BY d.name', [drd])).map(function (r) { return { unit: r.unit, crop: r.crop, plan: r1(r.plan), done: r1(r.done), pct: Math.min(100, pct(r.done, r.plan)) }; }) : [];

  res.json(out);
}));

// the services the MES relies on, from their own records: database, this server, CPS data intake and models, the map
// (field boundaries), the database size and the last backup
router.get('/status', auth.requireAnyMenu(['home', 'fulfilment']), h.wrap(async function (req, res) {
  var state = require('../../state');
  var ver = await db.one('SELECT VERSION() AS v');
  var size = await db.one('SELECT COALESCE(SUM(data_length + index_length), 0) AS b FROM information_schema.tables WHERE table_schema = DATABASE()');
  var sensor = await db.one('SELECT MAX(measured_at) AS at FROM soil_readings');
  var model = await db.one('SELECT MAX(made_at) AS at FROM cps_predictions');
  var map = await db.one('SELECT COUNT(*) AS n, SUM(boundary IS NOT NULL) AS b FROM fields');
  var bk = await require('../../backup').lastGood();
  var iso = function (d) { return d ? new Date(d).toISOString() : null; };
  var up = Math.round(process.uptime());
  res.json({ time: new Date().toISOString(), items: [
    { key: 'db', label: 'Database', status: 'ok', detail: ver.v },
    { key: 'mes', label: 'MES server', status: 'ok', detail: 'version ' + state.version + ' · up ' + Math.floor(up / 3600) + ' h ' + Math.floor((up % 3600) / 60) + ' min' },
    { key: 'cps', label: 'CPS data', status: sensor.at ? 'ok' : 'warning', detail: sensor.at ? 'last reading ' + iso(sensor.at).slice(0, 16).replace('T', ' ') : 'no sensor readings', at: iso(model.at) },
    { key: 'map', label: 'Map service (GeoJSON)', status: n(map.b) === n(map.n) ? 'ok' : 'warning', detail: n(map.b) + ' of ' + n(map.n) + ' field boundaries' },
    { key: 'storage', label: 'Database size', status: 'ok', detail: r1(n(size.b) / 1048576) + ' MB' },
    { key: 'backup', label: 'Last backup', status: bk ? 'ok' : 'warning', detail: bk ? bk.backup_no + ' · ' + iso(bk.finished_at).slice(0, 16).replace('T', ' ') : 'no backup yet' }
  ] });
}));

module.exports = router;
