// ERP summaries for the ERP screens: the ERP dashboard (GET /api/erp/dashboard?from&to) and one uniform overview per
// management area (GET /api/erp/summary/:area?year), all from the records of the shared database:
//   kpis   - 4 headline figures {key, label, value, unit, sub, pct}
//   donut  - a breakdown by category {title, unit, items: [{label, value}]}
//   trend  - two monthly series of the year {title, unit, series: [a, b], values: [[12], [12]]}
//   recent - the latest records {title, columns: [{key, label, type}], rows}
//   bars   - shares or rates {title, items: [{label, value, pct}]}
// Each area needs its own menu permission; the dashboard shows the blocks of the areas the user may open.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var dates = require('../../core/dates');

var S = require('../../core/summaries');
var n = S.n, r1 = S.r1, pct = S.pct, label = S.label, yearOf = S.yearOf, monthly = S.monthly, breakdown = S.breakdown, shares = S.shares, rows = S.rows;

var STOCK = 'SELECT m.id, m.category, m.min_stock, m.unit_price, COALESCE(SUM(s.qty), 0) AS qty FROM sfm_materials m ' +
  'LEFT JOIN sfm_stock_moves s ON s.material_id = m.id GROUP BY m.id';
// production quantity in tonnes of a material unit
var TONNES = "(CASE m.unit WHEN 't' THEN 1 WHEN 'kg' THEN 0.001 ELSE 0 END)";

var AREAS = {
  am: { key: 'erp_am', build: async function (y) {
    var o = await db.one("SELECT (SELECT COUNT(*) FROM departments WHERE status = 'active') AS orgs, " +
      '(SELECT COUNT(*) FROM users WHERE active = 1 AND approved = 1) AS users, (SELECT COUNT(*) FROM users) AS all_users, ' +
      '(SELECT COUNT(*) FROM users WHERE active = 1 AND approved = 0) AS pending, (SELECT COUNT(*) FROM am_roles) AS roles, ' +
      '(SELECT COUNT(*) FROM am_login_history WHERE DATE(occurred_at) = CURDATE()) AS logins, ' +
      '(SELECT COUNT(*) FROM am_login_history WHERE DATE(occurred_at) = CURDATE() AND success = 0) AS failed');
    return {
      kpis: [
        { key: 'orgs', label: 'Organizations', value: n(o.orgs), sub: 'active units' },
        { key: 'users', label: 'Active users', value: n(o.users), pct: pct(o.users, o.all_users), sub: 'of all accounts' },
        { key: 'roles', label: 'Roles', value: n(o.roles), sub: n(o.pending) + ' accounts waiting' },
        { key: 'logins', label: 'Sign-ins today', value: n(o.logins), sub: n(o.failed) + ' failed' }
      ],
      donut: { title: 'Users by role', unit: 'users', items: await breakdown('SELECT role AS k, COUNT(*) AS v FROM users WHERE active = 1 GROUP BY role') },
      trend: { title: 'Sign-ins by month', unit: 'sign-ins', series: ['Successful', 'Failed'], values: [
        await monthly('SELECT MONTH(occurred_at) AS m, COUNT(*) AS v FROM am_login_history WHERE YEAR(occurred_at) = ? AND success = 1 GROUP BY m', [y]),
        await monthly('SELECT MONTH(occurred_at) AS m, COUNT(*) AS v FROM am_login_history WHERE YEAR(occurred_at) = ? AND success = 0 GROUP BY m', [y])] },
      recent: { title: 'Recent accounts', link: '/erp/am?tab=users', columns: [{ key: 'username', label: 'User' }, { key: 'full_name', label: 'Name' },
        { key: 'department', label: 'Organization' }, { key: 'role', label: 'Role' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query("SELECT u.username, u.full_name, d.name AS department, u.role, IF(u.active = 0, 'deactivated', IF(u.approved = 1, 'active', 'pending')) AS status " +
          'FROM users u LEFT JOIN departments d ON d.id = u.department_id ORDER BY u.created_at DESC, u.id DESC LIMIT 6')) },
      bars: { title: 'Organizations by type', items: await shares("SELECT org_type AS k, COUNT(*) AS v FROM departments WHERE status = 'active' GROUP BY org_type ORDER BY v DESC") }
    };
  } },

  pl: { key: ['erp_pl', 'erp_pl_approve'], build: async function (y) {
    var o = await db.one("SELECT COUNT(*) AS plans, SUM(status = 'approved') AS approved, SUM(status = 'pending') AS pending FROM pl_plans WHERE year = ?", [y]);
    var area = await db.one("SELECT COALESCE(SUM(l.area_ha), 0) AS ha, COUNT(DISTINCT l.crop) AS crops FROM pl_crop_lines l JOIN pl_plans p ON p.id = l.plan_id " +
      "WHERE p.year = ? AND p.status = 'approved' AND p.plan_level = 'annual'", [y]);
    var targets = await breakdown("SELECT t.section AS k, SUM(COALESCE(t.area_ha, 0)) AS v FROM pl_target_lines t JOIN pl_plans p ON p.id = t.plan_id " +
      "WHERE p.year = ? AND p.status IN ('approved', 'closed') GROUP BY t.section", [y]);
    if (!targets.length) targets = await breakdown('SELECT l.crop AS k, SUM(l.area_ha) AS v FROM pl_crop_lines l JOIN pl_plans p ON p.id = l.plan_id WHERE p.year = ? GROUP BY l.crop', [y]);
    return {
      kpis: [
        { key: 'plans', label: 'Plans ' + y, value: n(o.plans), sub: 'all levels' },
        { key: 'approved', label: 'Approved', value: n(o.approved), pct: pct(o.approved, o.plans), sub: 'of the plans' },
        { key: 'pending', label: 'Waiting for approval', value: n(o.pending), tone: n(o.pending) ? 'warn' : null },
        { key: 'area', label: 'Planned seed crop area', value: r1(area.ha), unit: 'ha', sub: n(area.crops) + ' crops' }
      ],
      donut: { title: 'Production targets by section', unit: 'ha', items: targets },
      trend: { title: 'Harvest area: plan vs actual', unit: 'ha', series: ['Plan', 'Actual'], values: [
        await monthly("SELECT MONTH(l.harvest_date) AS m, SUM(l.area_ha) AS v FROM pl_crop_lines l JOIN pl_plans p ON p.id = l.plan_id WHERE p.year = ? AND p.status IN ('approved', 'closed') AND p.plan_level = 'seasonal' GROUP BY m", [y]),
        await monthly('SELECT MONTH(harvest_date) AS m, SUM(area_ha) AS v FROM pm_harvests WHERE YEAR(harvest_date) = ? GROUP BY m', [y])] },
      recent: { title: 'Recent plans', link: '/erp/planning', columns: [{ key: 'plan_no', label: 'Plan' }, { key: 'name', label: 'Name' }, { key: 'plan_level', label: 'Level' },
        { key: 'period_start', label: 'From', type: 'date' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT plan_no, name, plan_level, period_start, status FROM pl_plans ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 6')) },
      bars: { title: 'Plans by status', items: await shares('SELECT status AS k, COUNT(*) AS v FROM pl_plans WHERE year = ? GROUP BY status ORDER BY v DESC', [y]) }
    };
  } },

  hr: { key: 'erp_hr', build: async function (y) {
    var o = await db.one("SELECT (SELECT COUNT(*) FROM hr_employees WHERE status = 'active') AS employees, " +
      "(SELECT COUNT(*) FROM hr_attendance WHERE work_date > CURDATE() - INTERVAL 30 DAY) AS days, (SELECT SUM(status = 'present') FROM hr_attendance WHERE work_date > CURDATE() - INTERVAL 30 DAY) AS present, " +
      '(SELECT COALESCE(SUM(hours), 0) FROM hr_attendance WHERE work_date > CURDATE() - INTERVAL 30 DAY) AS hours, (SELECT COUNT(*) FROM hr_trainings WHERE YEAR(start_date) = ?) AS trainings', [y]);
    return {
      kpis: [
        { key: 'employees', label: 'Employees', value: n(o.employees), sub: 'active workforce' },
        { key: 'attendance', label: 'Attendance', value: pct(o.present, o.days), unit: '%', pct: pct(o.present, o.days), sub: 'last 30 days' },
        { key: 'hours', label: 'Hours worked', value: Math.round(n(o.hours)), unit: 'h', sub: 'last 30 days' },
        { key: 'trainings', label: 'Trainings ' + y, value: n(o.trainings) }
      ],
      donut: { title: 'Workforce by position', unit: 'people', items: await breakdown("SELECT position AS k, COUNT(*) AS v FROM hr_employees WHERE status = 'active' GROUP BY position") },
      trend: { title: 'Workdays planned vs worked', unit: 'days', series: ['Planned', 'Worked'], values: [
        await monthly("SELECT MONTH(work_date) AS m, SUM(status <> 'holiday') AS v FROM hr_attendance WHERE YEAR(work_date) = ? GROUP BY m", [y]),
        await monthly("SELECT MONTH(work_date) AS m, SUM(status = 'present') AS v FROM hr_attendance WHERE YEAR(work_date) = ? GROUP BY m", [y])] },
      recent: { title: 'Recent trainings', link: '/erp/hr?tab=registers', columns: [{ key: 'code', label: 'Code' }, { key: 'title', label: 'Training' },
        { key: 'start_date', label: 'Start', type: 'date' }, { key: 'hours', label: 'Hours', type: 'num' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT code, title, start_date, hours, status FROM hr_trainings ORDER BY start_date DESC, id DESC LIMIT 6')) },
      bars: { title: 'Attendance by status (30 days)', items: await shares('SELECT status AS k, COUNT(*) AS v FROM hr_attendance WHERE work_date > CURDATE() - INTERVAL 30 DAY GROUP BY status ORDER BY v DESC') }
    };
  } },

  tm: { key: 'erp_tm', build: async function (y) {
    var o = await db.one("SELECT COUNT(*) AS projects, SUM(status = 'active') AS active, AVG(CASE WHEN status = 'active' THEN progress_pct END) AS progress, " +
      'COALESCE(SUM(budget), 0) AS budget, COALESCE(SUM(spent), 0) AS spent, (SELECT COUNT(*) FROM tm_documents) AS docs FROM tm_projects');
    var budget = await db.one("SELECT COALESCE(SUM(amount), 0) AS v FROM fi_budgets WHERE year = ? AND kind = 'expense' AND category = 'research'", [y]);
    var perMonth = r1(n(budget.v) / 12);
    return {
      kpis: [
        { key: 'projects', label: 'Research projects', value: n(o.projects), sub: n(o.active) + ' active' },
        { key: 'progress', label: 'Average progress', value: r1(o.progress), unit: '%', pct: r1(o.progress), sub: 'active projects' },
        { key: 'spent', label: 'Budget spent', value: pct(o.spent, o.budget), unit: '%', pct: pct(o.spent, o.budget), sub: 'of project budgets' },
        { key: 'docs', label: 'Technical documents', value: n(o.docs) }
      ],
      donut: { title: 'Projects by research area', unit: 'projects', items: await breakdown('SELECT area AS k, COUNT(*) AS v FROM tm_projects GROUP BY area') },
      trend: { title: 'Research budget vs spending', unit: 'money', series: ['Budget', 'Spent'], values: [
        [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0].map(function () { return perMonth; }),
        await monthly("SELECT MONTH(tx_date) AS m, SUM(amount) AS v FROM fi_transactions WHERE YEAR(tx_date) = ? AND kind = 'expense' AND category = 'research' GROUP BY m", [y])] },
      recent: { title: 'Research projects', link: '/erp/tm?tab=registers', columns: [{ key: 'code', label: 'Code' }, { key: 'title', label: 'Project' },
        { key: 'area', label: 'Area' }, { key: 'progress_pct', label: 'Progress', type: 'pct' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT code, title, area, progress_pct, status FROM tm_projects ORDER BY start_date DESC, id DESC LIMIT 6')) },
      bars: { title: 'Progress of active projects', items: (await db.query("SELECT title, progress_pct FROM tm_projects WHERE status = 'active' ORDER BY progress_pct DESC LIMIT 6"))
        .map(function (r) { return { label: r.title, value: r1(r.progress_pct), pct: r1(r.progress_pct) }; }) }
    };
  } },

  lm: { key: 'erp_lm', build: async function (y) {
    var f = await db.one('SELECT COUNT(*) AS n, COALESCE(SUM(area_ha), 0) AS ha FROM fields');
    var p = await db.one('SELECT COUNT(*) AS n, COALESCE(SUM(area_ha), 0) AS ha FROM lm_map_features');
    var soil = await db.one('SELECT COUNT(*) AS n FROM lm_soil_tests WHERE YEAR(sample_date) = ?', [y]);
    var total = n(f.ha) + n(p.ha);
    var use = await breakdown("SELECT k, SUM(v) AS v FROM (SELECT 'Seed production' AS k, area_ha AS v FROM fields UNION ALL SELECT COALESCE(land_use, kind), area_ha FROM lm_map_features) x GROUP BY k");
    return {
      kpis: [
        { key: 'total', label: 'Land in the register', value: r1(total), unit: 'ha' },
        { key: 'fields', label: 'Seed fields', value: n(f.n), sub: r1(f.ha) + ' ha', pct: pct(f.ha, total) },
        { key: 'parcels', label: 'Other land units', value: n(p.n), sub: r1(p.ha) + ' ha' },
        { key: 'soil', label: 'Soil tests ' + y, value: n(soil.n) }
      ],
      donut: { title: 'Land by use', unit: 'ha', items: use },
      trend: { title: 'Land works: planned vs done', unit: 'works', series: ['Planned', 'Done'], values: [
        await monthly('SELECT MONTH(event_date) AS m, COUNT(*) AS v FROM lm_land_events WHERE YEAR(event_date) = ? GROUP BY m', [y]),
        await monthly("SELECT MONTH(event_date) AS m, COUNT(*) AS v FROM lm_land_events WHERE YEAR(event_date) = ? AND state = 'done' GROUP BY m", [y])] },
      recent: { title: 'Recent land records', link: '/erp/land?tab=history', columns: [{ key: 'event_date', label: 'Date', type: 'date' }, { key: 'event_type', label: 'Type' },
        { key: 'title', label: 'Record' }, { key: 'area_ha', label: 'Area (ha)', type: 'num' }, { key: 'state', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT event_date, event_type, title, area_ha, state FROM lm_land_events ORDER BY event_date DESC, id DESC LIMIT 6')) },
      bars: { title: 'Land by block', items: await shares("SELECT block_code AS k, SUM(area_ha) AS v FROM (SELECT block_code, area_ha FROM fields UNION ALL SELECT block_code, area_ha FROM lm_map_features) x WHERE block_code IS NOT NULL AND block_code <> '' GROUP BY block_code ORDER BY v DESC LIMIT 6") }
    };
  } },

  wm: { key: 'erp_wm', build: async function (y) {
    var s = await db.one('SELECT COUNT(*) AS n, COALESCE(SUM(capacity_m3), 0) AS cap, COALESCE(SUM(current_m3), 0) AS cur FROM wm_sources');
    var use = await db.one('SELECT COALESCE(SUM(volume_m3), 0) AS v FROM wm_consumption WHERE YEAR(reading_date) = ?', [y]);
    var sch = await db.one("SELECT COUNT(*) AS n FROM wm_schedules WHERE status = 'planned'");
    return {
      kpis: [
        { key: 'sources', label: 'Water sources', value: n(s.n) },
        { key: 'storage', label: 'Water in storage', value: Math.round(n(s.cur)), unit: 'm³', pct: pct(s.cur, s.cap), sub: 'of the capacity' },
        { key: 'use', label: 'Water used ' + y, value: Math.round(n(use.v)), unit: 'm³' },
        { key: 'schedules', label: 'Planned irrigations', value: n(sch.n) }
      ],
      donut: { title: 'Storage capacity by source type', unit: 'm³', items: await breakdown('SELECT kind AS k, SUM(capacity_m3) AS v FROM wm_sources GROUP BY kind') },
      trend: { title: 'Water allocation: planned vs actual', unit: 'm³', series: ['Planned', 'Actual'], values: [
        await monthly('SELECT MONTH(alloc_date) AS m, SUM(planned_m3) AS v FROM wm_allocations WHERE YEAR(alloc_date) = ? GROUP BY m', [y]),
        await monthly('SELECT MONTH(alloc_date) AS m, SUM(actual_m3) AS v FROM wm_allocations WHERE YEAR(alloc_date) = ? GROUP BY m', [y])] },
      recent: { title: 'Maintenance of water facilities', link: '/erp/water?tab=registers', columns: [{ key: 'asset_name', label: 'Facility' }, { key: 'kind', label: 'Work' },
        { key: 'planned_date', label: 'Planned', type: 'date' }, { key: 'cost', label: 'Cost', type: 'money' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT asset_name, kind, planned_date, cost, status FROM wm_maintenance ORDER BY planned_date DESC, id DESC LIMIT 6')) },
      bars: { title: 'Fill level by source', items: (await db.query('SELECT name, current_m3, capacity_m3 FROM wm_sources WHERE capacity_m3 > 0 ORDER BY capacity_m3 DESC LIMIT 6'))
        .map(function (r) { return { label: r.name, value: Math.round(n(r.current_m3)), pct: pct(r.current_m3, r.capacity_m3) }; }) }
    };
  } },

  sfm: { key: 'erp_sfm', build: async function (y) {
    var stock = await db.query(STOCK);
    var low = stock.filter(function (m) { return n(m.min_stock) > 0 && n(m.qty) < n(m.min_stock); }).length;
    var o = await db.one("SELECT (SELECT COUNT(*) FROM sfm_procurements WHERE status IN ('draft', 'ordered', 'partial')) AS open_po, (SELECT COUNT(*) FROM sfm_seed_batches) AS batches");
    var byCat = {};
    stock.forEach(function (m) { var v = n(m.qty) * n(m.unit_price); if (v > 0) byCat[m.category] = (byCat[m.category] || 0) + v; });
    var value = Object.keys(byCat).reduce(function (s, k) { return s + byCat[k]; }, 0);
    var items = Object.keys(byCat).map(function (k) { return { label: label(k), value: r1(byCat[k]) }; }).sort(function (a, b) { return b.value - a.value; });
    if (items.length > 6) items = items.slice(0, 5).concat([{ label: 'Other', value: r1(items.slice(5).reduce(function (s, r) { return s + r.value; }, 0)) }]);
    return {
      kpis: [
        { key: 'materials', label: 'Materials', value: stock.length, sub: 'in the register' },
        { key: 'value', label: 'Stock value', value: Math.round(value), unit: 'money' },
        { key: 'low', label: 'Below minimum stock', value: low, pct: pct(low, stock.length), tone: low ? 'bad' : null },
        { key: 'open_po', label: 'Open purchase orders', value: n(o.open_po), sub: n(o.batches) + ' seed batches' }
      ],
      donut: { title: 'Stock value by category', unit: 'money', items: items },
      trend: { title: 'Materials received vs issued (value)', unit: 'money', series: ['Received', 'Issued'], values: [
        await monthly("SELECT MONTH(move_date) AS m, SUM(qty * unit_price) AS v FROM sfm_stock_moves WHERE YEAR(move_date) = ? AND kind = 'receipt' GROUP BY m", [y]),
        await monthly("SELECT MONTH(move_date) AS m, SUM(-qty * unit_price) AS v FROM sfm_stock_moves WHERE YEAR(move_date) = ? AND kind = 'issue' AND qty < 0 GROUP BY m", [y])] },
      recent: { title: 'Recent purchase orders', link: '/erp/sfm?tab=registers', columns: [{ key: 'po_no', label: 'Order' }, { key: 'supplier', label: 'Supplier' },
        { key: 'order_date', label: 'Ordered', type: 'date' }, { key: 'expected_date', label: 'Expected', type: 'date' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT p.po_no, s.name AS supplier, p.order_date, p.expected_date, p.status FROM sfm_procurements p LEFT JOIN sfm_suppliers s ON s.id = p.supplier_id ORDER BY p.order_date DESC, p.id DESC LIMIT 6')) },
      bars: { title: 'Purchase orders by status', items: await shares('SELECT status AS k, COUNT(*) AS v FROM sfm_procurements GROUP BY status ORDER BY v DESC') }
    };
  } },

  fem: { key: 'erp_fem', build: async function (y) {
    var o = await db.one("SELECT COUNT(*) AS n, SUM(status = 'operating') AS operating, SUM(status = 'repair') AS repair FROM equipment");
    var wo = await db.one("SELECT COUNT(*) AS n FROM fem_work_orders WHERE status IN ('open', 'in_progress')");
    return {
      kpis: [
        { key: 'equipment', label: 'Equipment', value: n(o.n), sub: 'machines and facilities' },
        { key: 'operating', label: 'Operating', value: n(o.operating), pct: pct(o.operating, o.n), sub: 'of the equipment' },
        { key: 'repair', label: 'In repair', value: n(o.repair), tone: n(o.repair) ? 'bad' : null },
        { key: 'open_wo', label: 'Open work orders', value: n(wo.n) }
      ],
      donut: { title: 'Equipment by category', unit: 'machines', items: await breakdown('SELECT COALESCE(t.category, e.type) AS k, COUNT(*) AS v FROM equipment e LEFT JOIN machine_types t ON t.type = e.type GROUP BY k') },
      trend: { title: 'Work orders: reported vs completed', unit: 'orders', series: ['Reported', 'Completed'], values: [
        await monthly('SELECT MONTH(reported_on) AS m, COUNT(*) AS v FROM fem_work_orders WHERE YEAR(reported_on) = ? GROUP BY m', [y]),
        await monthly('SELECT MONTH(completed_on) AS m, COUNT(*) AS v FROM fem_work_orders WHERE YEAR(completed_on) = ? GROUP BY m', [y])] },
      recent: { title: 'Recent work orders', link: '/erp/equipment?tab=workorders', columns: [{ key: 'wo_no', label: 'Order' }, { key: 'equipment', label: 'Equipment' },
        { key: 'kind', label: 'Kind' }, { key: 'reported_on', label: 'Reported', type: 'date' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT w.wo_no, e.designation AS equipment, w.kind, w.reported_on, w.status FROM fem_work_orders w LEFT JOIN equipment e ON e.id = w.equipment_id ORDER BY w.reported_on DESC, w.id DESC LIMIT 6')) },
      bars: { title: 'Equipment by status', items: await shares('SELECT status AS k, COUNT(*) AS v FROM equipment GROUP BY status ORDER BY v DESC') }
    };
  } },

  po: { key: 'erp_po', build: async function (y) {
    var o = await db.one("SELECT COUNT(*) AS n, COUNT(DISTINCT sector) AS sectors FROM po_processes WHERE status = 'active' OR status IS NULL");
    var ord = await db.one("SELECT COUNT(*) AS n, SUM(status IN ('approved', 'scheduled', 'pending', 'delayed')) AS active FROM mes_production_orders WHERE YEAR(order_date) = ?", [y]);
    var ful = await db.one('SELECT COALESCE(SUM(plan_qty), 0) AS plan, COALESCE(SUM(exec_qty), 0) AS done FROM daily_reports WHERE YEAR(report_date) = ?', [y]);
    return {
      kpis: [
        { key: 'processes', label: 'Production processes', value: n(o.n), sub: n(o.sectors) + ' sectors' },
        { key: 'orders', label: 'Production orders ' + y, value: n(ord.n) },
        { key: 'active', label: 'Orders in progress', value: n(ord.active), pct: pct(ord.active, ord.n) },
        { key: 'fulfilment', label: 'Plan fulfilment', value: pct(ful.done, ful.plan), unit: '%', pct: pct(ful.done, ful.plan), sub: 'daily reports' }
      ],
      donut: { title: 'Production orders by category', unit: 'orders', items: await breakdown('SELECT category AS k, COUNT(*) AS v FROM mes_production_orders WHERE YEAR(order_date) = ? GROUP BY category', [y]) },
      trend: { title: 'Daily work: plan vs executed', unit: 'units', series: ['Plan', 'Executed'], values: [
        await monthly('SELECT MONTH(report_date) AS m, SUM(plan_qty) AS v FROM daily_reports WHERE YEAR(report_date) = ? GROUP BY m', [y]),
        await monthly('SELECT MONTH(report_date) AS m, SUM(exec_qty) AS v FROM daily_reports WHERE YEAR(report_date) = ? GROUP BY m', [y])] },
      recent: { title: 'Recent production orders', link: '/mes/orders', columns: [{ key: 'order_no', label: 'Order' }, { key: 'process', label: 'Process' },
        { key: 'order_date', label: 'Date', type: 'date' }, { key: 'planned_qty', label: 'Planned', type: 'num' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT order_no, process, order_date, planned_qty, status FROM mes_production_orders ORDER BY order_date DESC, id DESC LIMIT 6')) },
      bars: { title: 'Production orders by status', items: await shares('SELECT status AS k, COUNT(*) AS v FROM mes_production_orders WHERE YEAR(order_date) = ? GROUP BY status ORDER BY v DESC', [y]) }
    };
  } },

  pm: { key: 'erp_pm', build: async function (y) {
    var hv = await db.one('SELECT COUNT(*) AS n, COALESCE(SUM(net_kg), 0) / 1000 AS t, COALESCE(SUM(area_ha), 0) AS ha FROM pm_harvests WHERE YEAR(harvest_date) = ?', [y]);
    var ds = await db.one('SELECT COALESCE(SUM(d.qty * ' + TONNES + '), 0) AS t FROM pm_dispatches d JOIN sfm_materials m ON m.id = d.material_id WHERE YEAR(d.dispatch_date) = ?', [y]);
    var pr = await db.one('SELECT COUNT(*) AS n FROM pm_processing WHERE YEAR(proc_date) = ?', [y]);
    return {
      kpis: [
        { key: 'harvest', label: 'Harvested ' + y, value: r1(hv.t), unit: 't', sub: n(hv.n) + ' harvests' },
        { key: 'yield', label: 'Average yield', value: hv.ha ? r1(n(hv.t) / n(hv.ha)) : 0, unit: 't/ha', sub: r1(hv.ha) + ' ha' },
        { key: 'dispatched', label: 'Dispatched', value: r1(ds.t), unit: 't', pct: pct(ds.t, hv.t), sub: 'of the harvest' },
        { key: 'processing', label: 'Processing runs', value: n(pr.n) }
      ],
      donut: { title: 'Dispatches by purpose', unit: 't', items: await breakdown('SELECT d.purpose AS k, SUM(d.qty * ' + TONNES + ') AS v FROM pm_dispatches d JOIN sfm_materials m ON m.id = d.material_id WHERE YEAR(d.dispatch_date) = ? GROUP BY d.purpose', [y]) },
      trend: { title: 'Harvested vs dispatched', unit: 't', series: ['Harvested', 'Dispatched'], values: [
        await monthly('SELECT MONTH(harvest_date) AS m, SUM(net_kg) / 1000 AS v FROM pm_harvests WHERE YEAR(harvest_date) = ? GROUP BY m', [y]),
        await monthly('SELECT MONTH(d.dispatch_date) AS m, SUM(d.qty * ' + TONNES + ') AS v FROM pm_dispatches d JOIN sfm_materials m ON m.id = d.material_id WHERE YEAR(d.dispatch_date) = ? GROUP BY m', [y])] },
      recent: { title: 'Recent harvests', link: '/erp/products?tab=harvests', columns: [{ key: 'harvest_no', label: 'Harvest' }, { key: 'crop', label: 'Crop' },
        { key: 'harvest_date', label: 'Date', type: 'date' }, { key: 'net_t', label: 'Net (t)', type: 'num' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT harvest_no, crop, harvest_date, ROUND(net_kg / 1000, 1) AS net_t, status FROM pm_harvests ORDER BY harvest_date DESC, id DESC LIMIT 6')) },
      bars: { title: 'Harvest by crop', items: await shares('SELECT crop AS k, SUM(net_kg) / 1000 AS v FROM pm_harvests WHERE YEAR(harvest_date) = ? GROUP BY crop ORDER BY v DESC', [y]) }
    };
  } },

  qm: { key: 'erp_qm', build: async function (y) {
    var o = await db.one("SELECT COUNT(*) AS n, SUM(result = 'pass') AS pass FROM qm_inspections WHERE YEAR(inspected_on) = ?", [y]);
    var dv = await db.one("SELECT SUM(status <> 'closed') AS open FROM qm_deviations");
    var ct = await db.one("SELECT COUNT(*) AS n FROM qm_certificates WHERE (valid_until IS NULL OR valid_until >= CURDATE()) AND (status IS NULL OR status = 'valid' OR status = 'issued')");
    return {
      kpis: [
        { key: 'inspections', label: 'Inspections ' + y, value: n(o.n) },
        { key: 'pass', label: 'Pass rate', value: pct(o.pass, o.n), unit: '%', pct: pct(o.pass, o.n) },
        { key: 'deviations', label: 'Open deviations', value: n(dv.open), tone: n(dv.open) ? 'bad' : null },
        { key: 'certificates', label: 'Valid seed certificates', value: n(ct.n) }
      ],
      donut: { title: 'Inspections by subject', unit: 'inspections', items: await breakdown('SELECT subject_type AS k, COUNT(*) AS v FROM qm_inspections WHERE YEAR(inspected_on) = ? GROUP BY subject_type', [y]) },
      trend: { title: 'Inspections: passed vs failed', unit: 'inspections', series: ['Passed', 'Failed'], values: [
        await monthly("SELECT MONTH(inspected_on) AS m, COUNT(*) AS v FROM qm_inspections WHERE YEAR(inspected_on) = ? AND result = 'pass' GROUP BY m", [y]),
        await monthly("SELECT MONTH(inspected_on) AS m, COUNT(*) AS v FROM qm_inspections WHERE YEAR(inspected_on) = ? AND result = 'fail' GROUP BY m", [y])] },
      recent: { title: 'Recent inspections', link: '/erp/quality?tab=inspections', columns: [{ key: 'insp_no', label: 'Inspection' }, { key: 'subject_type', label: 'Subject' },
        { key: 'inspected_on', label: 'Date', type: 'date' }, { key: 'inspector', label: 'Inspector' }, { key: 'result', label: 'Result', type: 'status' }],
        rows: rows(await db.query('SELECT i.insp_no, i.subject_type, i.inspected_on, u.full_name AS inspector, i.result FROM qm_inspections i LEFT JOIN users u ON u.id = i.inspector_id ORDER BY i.inspected_on DESC, i.id DESC LIMIT 6')) },
      bars: { title: 'Deviations by status', items: await shares('SELECT status AS k, COUNT(*) AS v FROM qm_deviations GROUP BY status ORDER BY v DESC') }
    };
  } },

  fi: { key: 'erp_fi', build: async function (y) {
    var t = await db.one("SELECT COALESCE(SUM(CASE WHEN kind = 'income' THEN amount END), 0) AS income, COALESCE(SUM(CASE WHEN kind = 'expense' THEN amount END), 0) AS expense FROM fi_transactions WHERE YEAR(tx_date) = ?", [y]);
    var b = await db.one("SELECT COALESCE(SUM(amount), 0) AS v FROM fi_budgets WHERE year = ? AND kind = 'expense'", [y]);
    var budgets = await db.query("SELECT b.category, SUM(b.amount) AS budget, (SELECT COALESCE(SUM(t.amount), 0) FROM fi_transactions t WHERE t.kind = 'expense' AND t.category = b.category AND YEAR(t.tx_date) = ?) AS spent " +
      "FROM fi_budgets b WHERE b.year = ? AND b.kind = 'expense' GROUP BY b.category ORDER BY budget DESC LIMIT 6", [y, y]);
    var perMonth = r1(n(b.v) / 12);
    return {
      kpis: [
        { key: 'income', label: 'Income ' + y, value: Math.round(n(t.income)), unit: 'money' },
        { key: 'expense', label: 'Expenditure ' + y, value: Math.round(n(t.expense)), unit: 'money' },
        { key: 'result', label: 'Result', value: Math.round(n(t.income) - n(t.expense)), unit: 'money', tone: n(t.income) < n(t.expense) ? 'bad' : 'good' },
        { key: 'budget', label: 'Budget used', value: pct(t.expense, b.v), unit: '%', pct: pct(t.expense, b.v), sub: 'of the expense budget' }
      ],
      donut: { title: 'Expenditure by category', unit: 'money', items: await breakdown("SELECT category AS k, SUM(amount) AS v FROM fi_transactions WHERE YEAR(tx_date) = ? AND kind = 'expense' GROUP BY category", [y]) },
      trend: { title: 'Expenditure: budget vs actual', unit: 'money', series: ['Budget', 'Actual'], values: [
        [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0].map(function () { return perMonth; }),
        await monthly("SELECT MONTH(tx_date) AS m, SUM(amount) AS v FROM fi_transactions WHERE YEAR(tx_date) = ? AND kind = 'expense' GROUP BY m", [y])] },
      recent: { title: 'Recent transactions', link: '/erp/finance?tab=cashbook', columns: [{ key: 'tx_no', label: 'Number' }, { key: 'tx_date', label: 'Date', type: 'date' },
        { key: 'category', label: 'Category' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'kind', label: 'Kind', type: 'status' }],
        rows: rows(await db.query('SELECT tx_no, tx_date, category, amount, kind FROM fi_transactions ORDER BY tx_date DESC, id DESC LIMIT 6')) },
      bars: { title: 'Budget use by category', items: budgets.map(function (r) { return { label: label(r.category), value: Math.round(n(r.spent)), pct: pct(r.spent, r.budget) }; }) }
    };
  } },

  mr: { key: 'erp_mr', build: async function (y) {
    var rv = await db.one("SELECT COUNT(*) AS n, SUM(status = 'approved') AS approved FROM mr_reviews WHERE YEAR(review_date) = ?", [y]);
    var t = await db.one("SELECT COALESCE(SUM(CASE WHEN kind = 'income' THEN amount END), 0) AS income, COALESCE(SUM(CASE WHEN kind = 'expense' THEN amount END), 0) AS expense FROM fi_transactions WHERE YEAR(tx_date) = ?", [y]);
    var ful = await db.one('SELECT COALESCE(SUM(plan_qty), 0) AS plan, COALESCE(SUM(exec_qty), 0) AS done FROM daily_reports WHERE YEAR(report_date) = ?', [y]);
    var q = await db.one("SELECT COUNT(*) AS n, SUM(result = 'pass') AS pass FROM qm_inspections WHERE YEAR(inspected_on) = ?", [y]);
    var att = await db.one("SELECT COUNT(*) AS n, SUM(status = 'present') AS present FROM hr_attendance WHERE YEAR(work_date) = ? AND status <> 'holiday'", [y]);
    var eq = await db.one("SELECT COUNT(*) AS n, SUM(status <> 'repair') AS ok FROM equipment");
    var bud = await db.one("SELECT COALESCE(SUM(amount), 0) AS v FROM fi_budgets WHERE year = ? AND kind = 'income'", [y]);
    var dv = await db.one("SELECT COUNT(*) AS n, SUM(status = 'closed') AS closed FROM qm_deviations");
    return {
      kpis: [
        { key: 'reviews', label: 'Reviews ' + y, value: n(rv.n), sub: n(rv.approved) + ' approved' },
        { key: 'result', label: 'Financial result', value: Math.round(n(t.income) - n(t.expense)), unit: 'money', tone: n(t.income) < n(t.expense) ? 'bad' : 'good' },
        { key: 'fulfilment', label: 'Plan fulfilment', value: pct(ful.done, ful.plan), unit: '%', pct: pct(ful.done, ful.plan) },
        { key: 'quality', label: 'Quality pass rate', value: pct(q.pass, q.n), unit: '%', pct: pct(q.pass, q.n) }
      ],
      donut: { title: 'Income by source', unit: 'money', items: await breakdown("SELECT category AS k, SUM(amount) AS v FROM fi_transactions WHERE YEAR(tx_date) = ? AND kind = 'income' GROUP BY category", [y]) },
      trend: { title: 'Income vs expenditure', unit: 'money', series: ['Income', 'Expenditure'], values: [
        await monthly("SELECT MONTH(tx_date) AS m, SUM(amount) AS v FROM fi_transactions WHERE YEAR(tx_date) = ? AND kind = 'income' GROUP BY m", [y]),
        await monthly("SELECT MONTH(tx_date) AS m, SUM(amount) AS v FROM fi_transactions WHERE YEAR(tx_date) = ? AND kind = 'expense' GROUP BY m", [y])] },
      recent: { title: 'Management reviews', link: '/erp/review?tab=reviews', columns: [{ key: 'review_no', label: 'Review' }, { key: 'title', label: 'Title' },
        { key: 'scope', label: 'Scope' }, { key: 'review_date', label: 'Date', type: 'date' }, { key: 'status', label: 'Status', type: 'status' }],
        rows: rows(await db.query('SELECT review_no, title, scope, review_date, status FROM mr_reviews ORDER BY review_date DESC, id DESC LIMIT 6')) },
      bars: { title: 'Performance indicators', items: [
        { label: 'Plan fulfilment', value: pct(ful.done, ful.plan), pct: pct(ful.done, ful.plan) },
        { label: 'Income against budget', value: pct(t.income, bud.v), pct: pct(t.income, bud.v) },
        { label: 'Quality pass rate', value: pct(q.pass, q.n), pct: pct(q.pass, q.n) },
        { label: 'Attendance', value: pct(att.present, att.n), pct: pct(att.present, att.n) },
        { label: 'Equipment available', value: pct(eq.ok, eq.n), pct: pct(eq.ok, eq.n) },
        { label: 'Deviations closed', value: pct(dv.closed, dv.n), pct: pct(dv.closed, dv.n) }] }
    };
  } }
};

router.get('/summary/:area', h.wrap(async function (req, res) {
  var a = AREAS[req.params.area];
  if (!a) throw h.fail(404, 'Unknown ERP area');
  var keys = [].concat(a.key);
  if (!keys.some(function (k) { return auth.can(req.user, k); })) throw h.fail(403, 'You do not have permission for this function (' + keys.join(' or ') + ')');
  var y = yearOf(req);
  var out = await a.build(y);
  out.area = req.params.area;
  out.year = y;
  res.json(out);
}));

// ------------------------------------------------------------------ ERP dashboard
function range(req) {
  var re = /^\d{4}-\d{2}-\d{2}$/;
  var to = re.test(req.query.to || '') ? req.query.to : dates.today();
  var from = re.test(req.query.from || '') ? req.query.from : to.slice(0, 4) + '-01-01';
  if (from > to) throw h.fail(400, 'The start date is after the end date');
  var days = dates.daysBetween(from, to);
  var prevTo = dates.ymd(dates.addDays(dates.parse(from), -1));
  var prevFrom = dates.ymd(dates.addDays(dates.parse(from), -days));
  return { from: from, to: to, prevFrom: prevFrom, prevTo: prevTo, days: days };
}
function change(cur, prev) { return n(prev) ? Math.round(((n(cur) - n(prev)) / n(prev)) * 1000) / 10 : null; }

router.get('/dashboard', auth.requireMenu('dashboard'), h.wrap(async function (req, res) {
  var r = range(req);
  var u = req.user;
  var y = Number(r.to.slice(0, 4));
  var kpis = [];
  var out = { from: r.from, to: r.to, year: y, kpis: kpis };
  // The sections read different tables and do not depend on each other, so their queries run at the same time; the answer is
  // put together in the same order as before. Each section yields nothing when the user may not open its area.
  var when = function (ok, fn) { return ok ? fn() : Promise.resolve(null); };
  var canPlan = auth.can(u, 'erp_pl') || auth.can(u, 'erp_pl_approve');
  var canOrders = auth.can(u, 'erp_po') || auth.can(u, 'orders');

  var kpiTasks = [
    when(auth.can(u, 'erp_po') || canPlan, async function () {
      var q = 'SELECT COALESCE(SUM(plan_qty), 0) AS plan, COALESCE(SUM(exec_qty), 0) AS done FROM daily_reports WHERE report_date BETWEEN ? AND ?';
      var v = await Promise.all([db.one(q, [r.from, r.to]), db.one(q, [r.prevFrom, r.prevTo])]);
      var cur = v[0], prev = v[1];
      return { key: 'production', label: 'Production plan', value: pct(cur.done, cur.plan), unit: '%', sub: 'executed of planned work', change: change(pct(cur.done, cur.plan), pct(prev.done, prev.plan)), link: '/erp/production' };
    }),
    when(auth.can(u, 'erp_hr'), async function () {
      var aq = "SELECT COUNT(*) AS n, SUM(status = 'present') AS present FROM hr_attendance WHERE work_date BETWEEN ? AND ? AND status <> 'holiday'";
      var v = await Promise.all([db.one("SELECT COUNT(*) AS n FROM hr_employees WHERE status = 'active'"), db.one(aq, [r.from, r.to]), db.one(aq, [r.prevFrom, r.prevTo])]);
      var emp = v[0], ac = v[1], ap = v[2];
      return { key: 'labor', label: 'Labor active', value: n(emp.n), unit: 'people', sub: pct(ac.present, ac.n) + '% attendance', change: change(pct(ac.present, ac.n), pct(ap.present, ap.n)), link: '/erp/hr' };
    }),
    when(auth.can(u, 'erp_fem'), async function () {
      var hq = 'SELECT COALESCE(SUM(hours), 0) AS h FROM fem_machine_log WHERE log_date BETWEEN ? AND ?';
      var v = await Promise.all([db.one("SELECT COUNT(*) AS n, SUM(status = 'operating') AS operating FROM equipment"), db.one(hq, [r.from, r.to]), db.one(hq, [r.prevFrom, r.prevTo])]);
      var eq = v[0], hc = v[1], hp = v[2];
      return { key: 'equipment', label: 'Equipment on duty', value: n(eq.operating), unit: 'of ' + n(eq.n), sub: Math.round(n(hc.h)) + ' machine hours', change: change(hc.h, hp.h), link: '/erp/equipment' };
    }),
    when(auth.can(u, 'erp_wm'), async function () {
      var wq = 'SELECT COALESCE(SUM(volume_m3), 0) AS v FROM wm_consumption WHERE reading_date BETWEEN ? AND ?';
      var v = await Promise.all([db.one(wq, [r.from, r.to]), db.one(wq, [r.prevFrom, r.prevTo])]);
      return { key: 'water', label: 'Water use', value: Math.round(n(v[0].v)), unit: 'm³', change: change(v[0].v, v[1].v), lower_better: true, link: '/erp/water' };
    }),
    when(auth.can(u, 'erp_sfm'), async function () {
      var v = await Promise.all([db.query(STOCK),
        db.one("SELECT COALESCE(SUM(CASE WHEN move_date BETWEEN ? AND ? THEN qty * unit_price END), 0) AS cur FROM sfm_stock_moves WHERE kind = 'receipt'", [r.from, r.to])]);
      var stock = v[0], mv = v[1];
      var value = stock.reduce(function (s, m) { var x = n(m.qty) * n(m.unit_price); return s + (x > 0 ? x : 0); }, 0);
      var low = stock.filter(function (m) { return n(m.min_stock) > 0 && n(m.qty) < n(m.min_stock); });
      out.low_stock = low.length;
      return { key: 'materials', label: 'Materials in stock', value: Math.round(value), unit: 'money', sub: low.length + ' below minimum', change: null, received: Math.round(n(mv.cur)), link: '/erp/sfm' };
    }),
    when(auth.can(u, 'erp_fi'), async function () {
      var cq = "SELECT COALESCE(SUM(amount), 0) AS v FROM fi_transactions WHERE kind = 'expense' AND tx_date BETWEEN ? AND ?";
      var v = await Promise.all([db.one(cq, [r.from, r.to]), db.one(cq, [r.prevFrom, r.prevTo])]);
      return { key: 'cost', label: 'Total cost', value: Math.round(n(v[0].v)), unit: 'money', change: change(v[0].v, v[1].v), lower_better: true, link: '/erp/finance' };
    })
  ];

  // plan vs actual production of the year (tonnes): seasonal plan targets (area x target yield) by harvest month, harvests by month
  var productionTask = when(canPlan || auth.can(u, 'erp_pm'), async function () {
    var v = await Promise.all([
      monthly("SELECT MONTH(l.harvest_date) AS m, SUM(l.area_ha * l.target_yield_t_ha) AS v FROM pl_crop_lines l JOIN pl_plans p ON p.id = l.plan_id WHERE p.year = ? AND p.status IN ('approved', 'closed') AND p.plan_level = 'seasonal' GROUP BY m", [y]),
      monthly('SELECT MONTH(harvest_date) AS m, SUM(net_kg) / 1000 AS v FROM pm_harvests WHERE YEAR(harvest_date) = ? GROUP BY m', [y]),
      breakdown("SELECT COALESCE(c.name, l.crop) AS k, SUM(l.area_ha) AS v FROM pl_crop_lines l JOIN pl_plans p ON p.id = l.plan_id LEFT JOIN cultivars c ON c.id = l.cultivar_id " +
        "WHERE p.year = ? AND p.status = 'approved' AND p.plan_level = 'annual' GROUP BY k", [y]),
      breakdown("SELECT COALESCE(land_use, kind) AS k, SUM(area_ha) AS v FROM lm_map_features WHERE land_use IS NOT NULL AND land_use <> 'Fallow' GROUP BY k", [], 4)
    ]);
    var crops = v[2];
    if (!crops.length) crops = await breakdown('SELECT crop AS k, SUM(area_ha) AS v FROM fields GROUP BY crop');
    return {
      production: { title: 'Plan vs actual production', unit: 't', series: ['Plan', 'Actual'], values: [v[0], v[1]] },
      crop_area: { title: 'Crop area ' + y, unit: 'ha', items: crops.concat(v[3]).sort(function (a, b) { return b.value - a.value; }).slice(0, 6) }
    };
  });

  // utilization of the main resources
  var utilTasks = [
    when(auth.can(u, 'erp_lm'), async function () {
      var v = await Promise.all([db.one('SELECT COALESCE(SUM(area_ha), 0) AS total FROM fields'),
        db.one("SELECT COALESCE(SUM(l.area_ha), 0) AS used FROM pl_crop_lines l JOIN pl_plans p ON p.id = l.plan_id WHERE p.year = ? AND p.status = 'approved' AND p.plan_level = 'annual'", [y])]);
      var la = v[0], lp = v[1];
      return { key: 'land', label: 'Land', pct: Math.min(100, pct(lp.used, la.total)), sub: r1(lp.used) + ' of ' + r1(la.total) + ' ha planned' };
    }),
    when(auth.can(u, 'erp_wm'), async function () {
      var wa = await db.one('SELECT COALESCE(SUM(planned_m3), 0) AS plan, COALESCE(SUM(actual_m3), 0) AS act FROM wm_allocations WHERE alloc_date BETWEEN ? AND ?', [r.from, r.to]);
      return { key: 'water', label: 'Water', pct: pct(wa.act, wa.plan), sub: 'allocated water used' };
    }),
    when(auth.can(u, 'erp_fem'), async function () {
      var ec = await db.one("SELECT COUNT(*) AS n, SUM(status = 'operating') AS operating FROM equipment");
      return { key: 'equipment', label: 'Equipment', pct: pct(ec.operating, ec.n), sub: n(ec.operating) + ' of ' + n(ec.n) + ' operating' };
    }),
    when(auth.can(u, 'erp_hr'), async function () {
      var at = await db.one("SELECT COUNT(*) AS n, SUM(status = 'present') AS present FROM hr_attendance WHERE work_date BETWEEN ? AND ? AND status <> 'holiday'", [r.from, r.to]);
      return { key: 'labor', label: 'Labor', pct: pct(at.present, at.n), sub: 'attendance' };
    })
  ];

  // key tasks: production orders that are open, nearest first; the daily production trend of the period
  var tasksTask = when(canOrders, async function () {
    var v = await Promise.all([
      db.query("SELECT o.id, o.order_no, o.process, o.crop, o.planned_start, o.planned_end, o.status, o.planned_qty, o.actual_qty, o.unit, d.name AS department " +
        "FROM mes_production_orders o LEFT JOIN departments d ON d.id = o.department_id WHERE o.status IN ('approved', 'scheduled', 'pending', 'delayed') " +
        "ORDER BY o.status = 'delayed' DESC, o.planned_end, o.id LIMIT 6"),
      db.query('SELECT report_date AS day, SUM(plan_qty) AS plan, SUM(exec_qty) AS done FROM daily_reports WHERE report_date BETWEEN ? AND ? GROUP BY report_date ORDER BY report_date', [r.from, r.to])
    ]);
    return { tasks: rows(v[0]), trend: { title: 'Production trend', unit: 'units', series: ['Plan', 'Executed'],
      days: rows(v[1]).map(function (d) { return { day: d.day, plan: r1(d.plan), done: r1(d.done) }; }) } };
  });

  // alerts & reminders from the areas the user may open (the counts; the texts are made below in their fixed order)
  var alertTasks = [
    when(auth.can(u, 'erp_fem'), function () { return Promise.all([db.one("SELECT COUNT(*) AS n FROM equipment WHERE status = 'repair'"),
      db.one('SELECT COUNT(*) AS n FROM fem_maintenance_plans WHERE interval_days IS NOT NULL AND last_done_on IS NOT NULL AND DATE_ADD(last_done_on, INTERVAL interval_days DAY) < CURDATE()')]); }),
    when(auth.can(u, 'erp_qm'), function () { return db.one("SELECT COUNT(*) AS n FROM qm_deviations WHERE status <> 'closed'"); }),
    when(canPlan, function () { return db.one("SELECT COUNT(*) AS n FROM pl_plans WHERE status = 'pending'"); }),
    when(canOrders, function () { return db.one("SELECT COUNT(*) AS n FROM mes_production_orders WHERE status = 'delayed'"); }),
    when(auth.can(u, 'erp_wm'), function () { return db.one("SELECT COUNT(*) AS n FROM wm_flood_records WHERE record_date > CURDATE() - INTERVAL 7 DAY AND risk IN ('high', 'critical')"); }),
    when(auth.can(u, 'erp_hr'), function () { return db.one('SELECT COUNT(*) AS n FROM hr_qualifications WHERE expires_on BETWEEN CURDATE() AND CURDATE() + INTERVAL 30 DAY'); })
  ];

  var all = await Promise.all([Promise.all(kpiTasks), productionTask, Promise.all(utilTasks), tasksTask, Promise.all(alertTasks)]);
  all[0].forEach(function (k) { if (k) kpis.push(k); });
  if (all[1]) { out.production = all[1].production; out.crop_area = all[1].crop_area; }
  out.utilization = all[2].filter(Boolean);
  if (all[3]) { out.tasks = all[3].tasks; out.trend = all[3].trend; }

  var a = all[4];
  var alerts = [];
  if (out.low_stock) alerts.push({ level: 'warning', text: out.low_stock + ' materials are below their minimum stock', link: '/erp/sfm?tab=stock' });
  if (a[0]) {
    if (n(a[0][0].n)) alerts.push({ level: 'critical', text: n(a[0][0].n) + ' machines are in repair', link: '/erp/equipment?tab=maintenance' });
    if (n(a[0][1].n)) alerts.push({ level: 'warning', text: n(a[0][1].n) + ' maintenance tasks are overdue', link: '/erp/equipment?tab=maintenance' });
  }
  if (a[1] && n(a[1].n)) alerts.push({ level: 'serious', text: n(a[1].n) + ' quality deviations are open', link: '/erp/quality?tab=deviations' });
  if (a[2] && n(a[2].n)) alerts.push({ level: 'info', text: n(a[2].n) + ' plans are waiting for approval', link: '/erp/planning?tab=approval' });
  if (a[3] && n(a[3].n)) alerts.push({ level: 'serious', text: n(a[3].n) + ' production orders are delayed', link: '/mes/orders' });
  if (a[4] && n(a[4].n)) alerts.push({ level: 'critical', text: 'Flood risk reported at ' + n(a[4].n) + ' places this week', link: '/erp/water' });
  if (a[5] && n(a[5].n)) alerts.push({ level: 'info', text: n(a[5].n) + ' qualifications expire within 30 days', link: '/erp/hr?tab=registers' });
  out.alerts = alerts;
  res.json(out);
}));
module.exports = router;
