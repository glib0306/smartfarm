// MES overview screens (the MES interface mock-ups): farming process per field, resource allocation, quality control by
// production factor, land management (land grades, fertility measures, water use by field - MES function 7), reports
// with CSV export, and the MES settings. Every figure is read from the shared smartfarm database.
// Mounted at /api/mes by the SmartFarm IIMS server.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var settings = require('../../core/settings');
var dates = require('../../core/dates');

function n(v, d) { var x = Number(v); return isFinite(x) ? Math.round(x * Math.pow(10, d === undefined ? 1 : d)) / Math.pow(10, d === undefined ? 1 : d) : null; }
function period(q) {
  var to = /^\d{4}-\d{2}-\d{2}$/.test(q.to || '') ? q.to : dates.today();
  var from = /^\d{4}-\d{2}-\d{2}$/.test(q.from || '') ? q.from : ymd(dates.addDays(dates.parse(to), -29));
  if (from > to) throw h.fail(400, 'The period starts after it ends');
  return { from: from, to: to };
}
function ymd(v) { return v instanceof Date ? dates.ymd(v) : String(v).slice(0, 10); }
function numRow(r, keys) { return db.num([r], keys)[0]; }
function doyDate(year, doy) { return ymd(dates.addDays(new Date(year, 0, 1), Math.max(0, doy - 1))); }

// ------------------------------------------------------------------ farming process of one field
router.get('/process/fields', auth.requireAnyMenu(['orders', 'fulfilment']), h.wrap(async function (req, res) {
  // orders: production orders of the field this year (the screen opens the busiest field)
  res.json(db.num(await db.query('SELECT f.id, f.name, f.soil_no, f.crop, f.area_ha, c.name AS cultivar_name, d.name AS department_name, ' +
    "(SELECT COUNT(*) FROM mes_production_orders o WHERE o.field_id = f.id AND YEAR(o.order_date) = YEAR(CURDATE()) AND o.status <> 'cancelled') AS orders FROM fields f " +
    'JOIN cultivars c ON c.id = f.cultivar_id LEFT JOIN departments d ON d.id = f.department_id ORDER BY f.crop, f.id'), ['area_ha']));
}));

router.get('/process', auth.requireAnyMenu(['orders', 'fulfilment']), h.wrap(async function (req, res) {
  var f = await db.one('SELECT f.*, c.name AS cultivar_name, c.potential_yield, d.name AS department_name FROM fields f JOIN cultivars c ON c.id = f.cultivar_id ' +
    'LEFT JOIN departments d ON d.id = f.department_id WHERE f.id = ?', [parseInt(req.query.field_id, 10) || 1]);
  if (!f) throw h.fail(404, 'Field not found');
  var year = parseInt(req.query.year, 10) || new Date().getFullYear();
  var today = dates.today();
  var norms = await db.query('SELECT * FROM process_norms WHERE crop = ? ORDER BY seq', [f.crop]);
  // the dates and executed share come from the annual plan submitted to ERP for that year (the field's work team)
  var tasks = await db.query("SELECT t.process, MIN(t.start_date) AS s, MAX(t.end_date) AS e, SUM(t.planned_qty) AS pq, SUM(t.executed_qty) AS eq " +
    "FROM plan_tasks t JOIN production_plans p ON p.id = t.plan_id WHERE p.plan_type = 'annual' AND p.status IN ('submitted', 'approved') " +
    'AND YEAR(p.period_start) = ? AND t.crop = ? AND t.department_id = ? GROUP BY t.process', [year, f.crop, f.department_id]);
  var byProc = {};
  tasks.forEach(function (t) { byProc[t.process] = t; });
  var steps = norms.map(function (p) {
    var t = byProc[p.process];
    var start = t ? ymd(t.s) : doyDate(year, p.start_doy);
    var end = t ? ymd(t.e) : doyDate(year, p.end_doy);
    if (end < start) end = doyDate(year + 1, p.end_doy);
    var status = end < today ? 'completed' : (start <= today ? 'in progress' : 'planned');
    var recorded = t && Number(t.eq) > 0;
    var progress = recorded ? Math.min(100, 100 * Number(t.eq) / Number(t.pq))
      : (status === 'completed' ? 100 : status === 'planned' ? 0 : 100 * dates.daysBetween(start, today) / dates.daysBetween(start, end));
    return { seq: p.seq, process: p.process, start: start, end: end, status: status, progress: n(progress, 0), basis: recorded ? 'recorded' : 'schedule',
      planned_ha: t ? n(t.pq, 2) : null, executed_ha: t ? n(t.eq, 2) : null, material: p.material, equipment_type: p.equipment_type, requirements: p.requirements };
  });
  var orders = db.num(await db.query('SELECT o.id, o.order_no, o.process, o.order_date, o.status, o.planned_qty, o.actual_qty, o.unit, o.quality_result, ' +
    '(SELECT COUNT(*) FROM mes_order_workers w WHERE w.order_id = o.id) AS workers, ' +
    '(SELECT SUM(COALESCE(w.actual_hours, w.planned_hours)) FROM mes_order_workers w WHERE w.order_id = o.id) AS labor_h, ' +
    "(SELECT GROUP_CONCAT(e.equipment_no SEPARATOR ', ') FROM mes_order_machines m JOIN equipment e ON e.id = m.equipment_id WHERE m.order_id = o.id) AS machines, " +
    '(SELECT SUM(COALESCE(m.actual_hours, m.planned_hours)) FROM mes_order_machines m WHERE m.order_id = o.id) AS machine_h ' +
    "FROM mes_production_orders o WHERE (o.field_id = ? OR (o.field_id IS NULL AND o.department_id = ? AND o.crop = ?)) AND o.status <> 'cancelled' " +
    'AND YEAR(o.order_date) = ? ORDER BY o.order_date DESC, o.id DESC LIMIT 40', [f.id, f.department_id, f.crop, year]),
  ['planned_qty', 'actual_qty', 'labor_h', 'machine_h']);
  var ids = orders.map(function (o) { return o.id; });
  var materials = ids.length ? db.num(await db.query('SELECT material, unit, SUM(COALESCE(actual_qty, planned_qty)) AS qty FROM mes_order_materials ' +
    'WHERE order_id IN (?) GROUP BY material, unit ORDER BY material', [ids]), ['qty']) : [];
  var water = await db.one('SELECT SUM(actual_m3) AS m3 FROM wm_allocations WHERE field_id = ? AND YEAR(alloc_date) = ?', [f.id, year]);
  var pred = await db.one("SELECT value, low, high, unit, made_at FROM cps_predictions WHERE kind = 'yield' AND field_id = ? ORDER BY made_at DESC LIMIT 1", [f.id]);
  var harvest = await db.one('SELECT SUM(net_kg) AS kg, MAX(harvest_date) AS last FROM pm_harvests WHERE field_id = ? AND YEAR(harvest_date) = ?', [f.id, year]);
  var area = Number(f.area_ha);
  var estTha = pred ? Number(pred.value) : Number(f.potential_yield) * (1 - 0.06 * (f.grade - 1));
  var done = steps.filter(function (s) { return s.status === 'completed'; }).length;
  res.json({
    year: year,
    field: { id: f.id, name: f.name, soil_no: f.soil_no, crop: f.crop, cultivar_name: f.cultivar_name, area_ha: area, grade: f.grade,
      department_name: f.department_name, sowing_date: f.sowing_date ? ymd(f.sowing_date) : null },
    progress: n(steps.reduce(function (a, s) { return a + s.progress; }, 0) / Math.max(1, steps.length), 0),
    completed_steps: done, steps: steps, records: orders,
    inputs: { labor_h: n(orders.reduce(function (a, o) { return a + (o.labor_h || 0); }, 0)), machine_h: n(orders.reduce(function (a, o) { return a + (o.machine_h || 0); }, 0)),
      water_m3: n(water.m3, 0), materials: materials },
    output: { est_t_ha: n(estTha, 2), est_basis: pred ? 'CPS yield prediction ' + ymd(pred.made_at) : 'cultivar potential and land grade',
      est_t: n(estTha * area, 1), harvested_t: harvest.kg ? n(Number(harvest.kg) / 1000, 1) : 0, last_harvest: harvest.last ? ymd(harvest.last) : null }
  });
}));

// ------------------------------------------------------------------ resource allocation (MES function 6)
router.get('/resources', auth.requireAnyMenu(['orders', 'fulfilment']), h.wrap(async function (req, res) {
  var p = period(req.query);
  var inPeriod = "o.status <> 'cancelled' AND DATE(COALESCE(o.planned_start, o.order_date)) <= ? AND DATE(COALESCE(o.planned_end, o.order_date)) >= ?";
  var args = [p.to, p.from];
  var staff = await db.one("SELECT COUNT(*) AS n FROM hr_employees WHERE status = 'active'");
  var labor = await db.one('SELECT COUNT(DISTINCT w.user_id) AS people, SUM(w.planned_hours) AS ph, SUM(w.actual_hours) AS ah FROM mes_order_workers w ' +
    'JOIN mes_production_orders o ON o.id = w.order_id WHERE ' + inPeriod, args);
  var fleet = await db.one("SELECT COUNT(*) AS n, SUM(status = 'operating') AS ok FROM equipment");
  var machines = await db.one('SELECT COUNT(DISTINCT m.equipment_id) AS units, SUM(m.planned_hours) AS ph, SUM(m.actual_hours) AS ah FROM mes_order_machines m ' +
    'JOIN mes_production_orders o ON o.id = m.order_id WHERE ' + inPeriod, args);
  var mats = db.num(await db.query("SELECT r.name, r.unit, SUM(r.quantity) AS qty, SUM(r.cost) AS cost FROM plan_resources r JOIN production_plans pp ON pp.id = r.plan_id " +
    "WHERE pp.plan_type = 'five' AND pp.status = 'approved' AND r.resource_type = 'material' AND pp.period_start <= ? AND pp.period_end >= ? " +
    'GROUP BY r.name, r.unit ORDER BY cost DESC', [p.to, p.from]), ['qty', 'cost']);
  var water = await db.one('SELECT SUM(planned_m3) AS pl, SUM(actual_m3) AS ac FROM wm_allocations WHERE alloc_date BETWEEN ? AND ?', [p.from, p.to]);
  var land = await db.one("SELECT SUM(area_ha) AS total, SUM(CASE WHEN status = 'active' THEN area_ha ELSE 0 END) AS used FROM fields");
  var landInOrders = await db.one("SELECT COUNT(DISTINCT o.field_id) AS fields, SUM(f.area_ha) AS ha FROM (SELECT DISTINCT field_id FROM mes_production_orders o WHERE " +
    inPeriod + ' AND field_id IS NOT NULL) o JOIN fields f ON f.id = o.field_id', args);
  var schedule = db.num(await db.query('SELECT o.process, MIN(DATE(COALESCE(o.planned_start, o.order_date))) AS start, MAX(DATE(COALESCE(o.planned_end, o.order_date))) AS end, ' +
    'COUNT(*) AS orders, (SELECT COUNT(DISTINCT w.user_id) FROM mes_order_workers w JOIN mes_production_orders x ON x.id = w.order_id WHERE x.process = o.process AND ' +
    inPeriod.replace(/o\./g, 'x.') + ') AS workers, ' +
    '(SELECT COUNT(DISTINCT m.equipment_id) FROM mes_order_machines m JOIN mes_production_orders x ON x.id = m.order_id WHERE x.process = o.process AND ' +
    inPeriod.replace(/o\./g, 'x.') + ') AS machines FROM mes_production_orders o WHERE ' + inPeriod + ' GROUP BY o.process ORDER BY start, o.process',
  args.concat(args).concat(args)), []);
  schedule.forEach(function (s) { s.start = ymd(s.start); s.end = ymd(s.end); });
  function row(key, label, allocated, available, unit, detail) {
    return { key: key, label: label, allocated: n(allocated, 1), available: available === null ? null : n(available, 1), unit: unit,
      utilization: available ? n(100 * allocated / available, 0) : null, detail: detail };
  }
  var matCost = mats.reduce(function (a, m) { return a + (m.cost || 0); }, 0);
  res.json({
    from: p.from, to: p.to,
    resources: [
      row('labor', 'Labour', Number(labor.people || 0), Number(staff.n), 'people', n(labor.ah || 0) + ' h worked of ' + n(labor.ph || 0) + ' h planned'),
      row('equipment', 'Equipment', Number(machines.units || 0), Number(fleet.ok || 0), 'units', n(machines.ah || 0) + ' h used of ' + n(machines.ph || 0) + ' h planned; ' + fleet.n + ' units in the register'),
      row('materials', 'Materials', matCost, null, 'cost', mats.length + ' materials in approved 5-day plans'),
      row('water', 'Water', Number(water.ac || 0), Number(water.pl || 0), 'm³', 'delivered against the water allocation plan'),
      row('land', 'Land', Number(landInOrders.ha || 0), Number(land.used || 0), 'ha', (landInOrders.fields || 0) + ' fields worked in the period; ' + n(land.total) + ' ha registered')
    ],
    materials: mats, schedule: schedule
  });
}));

// ------------------------------------------------------------------ quality control by production factor
router.get('/quality', auth.requireAnyMenu(['growth', 'pest', 'fulfilment']), h.wrap(async function (req, res) {
  var seed = numRow(await db.one("SELECT COUNT(*) AS batches, AVG(germination_pct) AS germination, AVG(purity_pct) AS purity, AVG(moisture_pct) AS moisture, " +
    "SUM(germination_pct < 85 OR purity_pct < 98) AS below FROM sfm_seed_batches WHERE status <> 'consumed'"), ['germination', 'purity', 'moisture']);
  var soil = numRow(await db.one('SELECT AVG(t.ph) AS ph, AVG(t.organic_matter) AS om, AVG(t.n_mg_kg) AS n, AVG(t.p_mg_kg) AS p, AVG(t.k_mg_kg) AS k, AVG(t.moisture_pct) AS moisture ' +
    'FROM lm_soil_tests t JOIN (SELECT field_id, MAX(sample_date) AS d FROM lm_soil_tests WHERE field_id IS NOT NULL GROUP BY field_id) l ON l.field_id = t.field_id AND l.d = t.sample_date'),
  ['ph', 'om', 'n', 'p', 'k', 'moisture']);
  var grades = await db.query('SELECT grade, COUNT(*) AS fields, SUM(area_ha) AS ha FROM fields GROUP BY grade ORDER BY grade');
  var equip = await db.one("SELECT COUNT(*) AS units, SUM(status = 'operating') AS operating, SUM(status = 'repair') AS repair FROM equipment");
  var proc = await db.one("SELECT SUM(status = 'completed') AS completed, SUM(quality_result = 'pass') AS pass, SUM(quality_result = 'fail') AS fail, " +
    "SUM(status = 'delayed') AS late FROM mes_production_orders WHERE order_date > CURDATE() - INTERVAL 90 DAY");
  var store = numRow(await db.one("SELECT AVG(moisture_pct) AS moisture, COUNT(*) AS harvests FROM pm_harvests WHERE harvest_date > CURDATE() - INTERVAL 365 DAY"), ['moisture']);
  var stdMoist = await settings.num('pm.standard_moisture', 14);
  var bySubject = await db.query('SELECT subject_type, COUNT(*) AS total, SUM(result = \'pass\') AS pass, SUM(result = \'fail\') AS fail FROM qm_inspections GROUP BY subject_type');
  var subj = {};
  bySubject.forEach(function (s) { subj[s.subject_type] = { total: Number(s.total), pass: Number(s.pass), fail: Number(s.fail) }; });
  function rate(k) { var s = subj[k]; return s && s.total ? n(100 * s.pass / s.total, 0) : null; }
  var recent = await db.query('SELECT i.insp_no, i.subject_type, i.inspected_on, i.result, i.notes, s.title AS standard, f.name AS field_name, b.batch_no, e.equipment_no, o.order_no ' +
    'FROM qm_inspections i LEFT JOIN qm_standards s ON s.id = i.standard_id LEFT JOIN fields f ON f.id = i.field_id LEFT JOIN sfm_seed_batches b ON b.id = i.batch_id ' +
    'LEFT JOIN equipment e ON e.id = i.equipment_id LEFT JOIN mes_production_orders o ON o.id = i.order_id ORDER BY i.inspected_on DESC, i.id DESC LIMIT 30');
  recent.forEach(function (r) { r.inspected_on = ymd(r.inspected_on); r.subject = r.field_name || r.batch_no || r.equipment_no || r.order_no || '-'; });
  var total = bySubject.reduce(function (a, s) { return a + Number(s.total); }, 0);
  var pass = bySubject.reduce(function (a, s) { return a + Number(s.pass); }, 0);
  var phOk = soil.ph >= 5.5 && soil.ph <= 7.5;
  res.json({
    totals: { inspections: total, pass: pass, fail: total - pass, pass_rate: total ? n(100 * pass / total, 1) : null,
      open_deviations: Number((await db.one("SELECT COUNT(*) AS n FROM qm_deviations WHERE status <> 'closed'")).n) },
    factors: [
      { key: 'seed', title: 'Seed quality', pass_rate: rate('seed'), checks: [
        { label: 'Germination (avg)', value: n(seed.germination) + ' %', ok: seed.germination >= 85 },
        { label: 'Purity (avg)', value: n(seed.purity) + ' %', ok: seed.purity >= 98 },
        { label: 'Moisture (avg)', value: n(seed.moisture) + ' %', ok: seed.moisture <= stdMoist },
        { label: 'Batches below standard', value: String(seed.below || 0) + ' of ' + seed.batches, ok: !Number(seed.below) }] },
      { key: 'land', title: 'Land & soil quality', pass_rate: null, checks: [
        { label: 'Soil acidity (pH)', value: String(n(soil.ph)), ok: phOk },
        { label: 'Organic matter', value: n(soil.om, 2) + ' %', ok: soil.om >= 2 },
        { label: 'N / P / K (mg/kg)', value: n(soil.n, 0) + ' / ' + n(soil.p, 0) + ' / ' + n(soil.k, 0), ok: soil.n >= 80 && soil.p >= 15 && soil.k >= 80 },
        { label: 'Soil moisture', value: n(soil.moisture) + ' %', ok: soil.moisture >= 20 },
        { label: 'Fields by grade 1-5', value: grades.map(function (g) { return g.fields; }).join(' / '), ok: null }] },
      { key: 'equipment', title: 'Equipment & materials', pass_rate: rate('equipment'), checks: [
        { label: 'Operating units', value: equip.operating + ' of ' + equip.units, ok: Number(equip.repair) === 0 },
        { label: 'In repair', value: String(equip.repair), ok: Number(equip.repair) === 0 },
        { label: 'Material inspections passed', value: rate('material') === null ? '-' : rate('material') + ' %', ok: rate('material') === null ? null : rate('material') >= 95 }] },
      { key: 'process', title: 'Production process', pass_rate: rate('process'), checks: [
        { label: 'Orders completed (90 days)', value: String(proc.completed || 0), ok: null },
        { label: 'Quality result pass / fail', value: (proc.pass || 0) + ' / ' + (proc.fail || 0), ok: !Number(proc.fail) },
        { label: 'Delayed orders', value: String(proc.late || 0), ok: !Number(proc.late) }] },
      { key: 'storage', title: 'Storage & processing', pass_rate: rate('storage'), checks: [
        { label: 'Harvest moisture (avg, 12 months)', value: store.moisture === null ? '-' : n(store.moisture) + ' %', ok: store.moisture === null ? null : store.moisture <= stdMoist + 6 },
        { label: 'Storage inspections passed', value: rate('storage') === null ? '-' : rate('storage') + ' %', ok: rate('storage') === null ? null : rate('storage') >= 95 },
        { label: 'Product inspections passed', value: rate('product') === null ? '-' : rate('product') + ' %', ok: rate('product') === null ? null : rate('product') >= 95 }] }
    ],
    inspections: recent
  });
}));

// ------------------------------------------------------------------ land management (MES function 7)
function measures(f) {
  var out = [];
  if (f.ph !== null && f.ph < 5.5) out.push('Acidic soil: apply lime (about ' + n((5.8 - f.ph) * 2, 1) + ' t/ha)');
  if (f.ph !== null && f.ph > 7.8) out.push('Alkaline soil: gypsum and acidifying fertiliser');
  if (f.om !== null && f.om < 2) out.push('Low organic matter: organic fertiliser / green manure');
  if (f.n !== null && f.n < 80) out.push('Nitrogen low: raise N top-dressing');
  if (f.p !== null && f.p < 15) out.push('Phosphorus low: basal P fertiliser');
  if (f.k !== null && f.k < 80) out.push('Potassium low: potash');
  if (f.water_ratio !== null && f.water_ratio < 0.8) out.push('Under-irrigated: ' + n(100 * f.water_ratio, 0) + ' % of the requirement delivered');
  if (f.water_ratio !== null && f.water_ratio > 1.3) out.push('Over-irrigated: check drainage and gate settings');
  if (f.grade >= 4 && !out.length) out.push('Low grade: soil improvement plan (drainage, deep tillage)');
  return out;
}

router.get('/land', auth.requireAnyMenu(['irrigation', 'layout', 'fulfilment']), h.wrap(async function (req, res) {
  var days = Math.min(365, Math.max(7, parseInt(req.query.days, 10) || 30));
  var fields = db.num(await db.query('SELECT f.id, f.name, f.soil_no, f.crop, f.area_ha, f.grade, f.status, f.paddy, f.soil_texture, c.name AS cultivar_name, d.name AS department_name, ' +
    't.ph, t.organic_matter AS om, t.n_mg_kg AS n, t.p_mg_kg AS p, t.k_mg_kg AS k, t.sample_date, ' +
    '(SELECT SUM(a.actual_m3) FROM wm_allocations a WHERE a.field_id = f.id AND a.alloc_date > CURDATE() - INTERVAL ? DAY) AS water_m3 ' +
    'FROM fields f JOIN cultivars c ON c.id = f.cultivar_id LEFT JOIN departments d ON d.id = f.department_id ' +
    'LEFT JOIN lm_soil_tests t ON t.id = (SELECT x.id FROM lm_soil_tests x WHERE x.field_id = f.id ORDER BY x.sample_date DESC, x.id DESC LIMIT 1) ORDER BY f.id', [days]),
  ['area_ha', 'ph', 'om', 'n', 'p', 'k', 'water_m3']);
  // water requirement: monthly irrigation norm (mm) x area; 1 mm on 1 ha = 10 m³
  var norms = await db.query('SELECT crop, month, irrigation_mm FROM pl_water_norms');
  var normMap = {};
  norms.forEach(function (r) { normMap[r.crop + ':' + r.month] = Number(r.irrigation_mm); });
  var monthsDays = {};
  for (var i = 0; i < days; i++) { var d = dates.addDays(new Date(), -i); var m = d.getMonth() + 1; monthsDays[m] = (monthsDays[m] || 0) + 1; }
  var deliveredAny = fields.some(function (f) { return f.water_m3 > 0; });
  fields.forEach(function (f) {
    var mm = 0;
    Object.keys(monthsDays).forEach(function (m) { var v = normMap[f.crop + ':' + m]; if (v) mm += v * monthsDays[m] / 30; });
    f.water_need_m3 = n(mm * 10 * f.area_ha, 0);
    f.water_ratio = deliveredAny && f.water_need_m3 > 0 ? n((f.water_m3 || 0) / f.water_need_m3, 2) : null;
    f.sample_date = f.sample_date ? ymd(f.sample_date) : null;
    f.measures = measures(f);
  });
  var total = fields.reduce(function (a, f) { return a + f.area_ha; }, 0);
  function avg(k) { var v = fields.filter(function (f) { return f[k] !== null; }); return v.length ? n(v.reduce(function (a, f) { return a + f[k]; }, 0) / v.length, 2) : null; }
  var byGrade = [1, 2, 3, 4, 5].map(function (g) {
    var fs = fields.filter(function (f) { return f.grade === g; });
    return { grade: g, fields: fs.length, ha: n(fs.reduce(function (a, f) { return a + f.area_ha; }, 0), 2) };
  });
  var byCrop = {};
  fields.forEach(function (f) { byCrop[f.crop] = (byCrop[f.crop] || 0) + f.area_ha; });
  var features = await db.query('SELECT kind, COUNT(*) AS n FROM lm_map_features GROUP BY kind ORDER BY n DESC').catch(function () { return []; });
  // water by irrigation system (canals and their pumps) - who gets the water
  var canals = db.num(await db.query('SELECT c.id, c.name, c.canal_type, c.capacity_m3h, p.name AS pump_name FROM irrigation_canals c LEFT JOIN irrigation_pumps p ON p.id = c.pump_id ORDER BY c.id'),
    ['capacity_m3h']);
  var sources = db.num(await db.query('SELECT s.name, s.kind, s.capacity_m3, s.current_m3, ' +
    '(SELECT SUM(a.actual_m3) FROM wm_allocations a WHERE a.source_id = s.id AND a.alloc_date > CURDATE() - INTERVAL ? DAY) AS delivered_m3 FROM wm_sources s ORDER BY s.id', [days]),
  ['capacity_m3', 'current_m3', 'delivered_m3']);
  res.json({
    days: days,
    totals: { area_ha: n(total, 2), fields: fields.length, active_ha: n(fields.filter(function (f) { return f.status === 'active'; }).reduce(function (a, f) { return a + f.area_ha; }, 0), 2),
      paddy_ha: n(fields.filter(function (f) { return f.paddy; }).reduce(function (a, f) { return a + f.area_ha; }, 0), 2),
      needing_measures: fields.filter(function (f) { return f.measures.length; }).length },
    soil: { ph: avg('ph'), om: avg('om'), n: avg('n'), p: avg('p'), k: avg('k') },
    by_grade: byGrade, by_crop: Object.keys(byCrop).map(function (k) { return { crop: k, ha: n(byCrop[k], 2) }; }),
    features: features, canals: canals, sources: sources, fields: fields
  });
}));

// ------------------------------------------------------------------ reports (overview + CSV)
var REPORTS = {
  production: { title: 'Production by crop', sql: 'SELECT f.crop, COUNT(*) AS fields, ROUND(SUM(f.area_ha), 2) AS area_ha, ' +
    'ROUND(COALESCE((SELECT SUM(h.net_kg) FROM pm_harvests h WHERE h.crop = f.crop AND h.harvest_date BETWEEN ? AND ?), 0) / 1000, 1) AS harvested_t ' +
    'FROM fields f GROUP BY f.crop', args: 2 },
  process: { title: 'Production orders by process', sql: "SELECT o.process, COUNT(*) AS orders, SUM(o.status = 'completed') AS completed, SUM(o.status = 'delayed') AS delayed_orders, " +
    'SUM(o.planned_qty) AS planned_qty, SUM(o.actual_qty) AS actual_qty FROM mes_production_orders o WHERE o.order_date BETWEEN ? AND ? GROUP BY o.process ORDER BY orders DESC', args: 2 },
  resources: { title: 'Labour and machine hours by work team', sql: 'SELECT d.name AS work_team, COUNT(DISTINCT o.id) AS orders, ' +
    '(SELECT SUM(w.actual_hours) FROM mes_order_workers w JOIN mes_production_orders x ON x.id = w.order_id WHERE x.department_id = d.id AND x.order_date BETWEEN ? AND ?) AS labour_h, ' +
    '(SELECT SUM(m.actual_hours) FROM mes_order_machines m JOIN mes_production_orders x ON x.id = m.order_id WHERE x.department_id = d.id AND x.order_date BETWEEN ? AND ?) AS machine_h ' +
    'FROM mes_production_orders o JOIN departments d ON d.id = o.department_id WHERE o.order_date BETWEEN ? AND ? GROUP BY d.id, d.name ORDER BY d.name', args: 6 },
  quality: { title: 'Quality inspections', sql: "SELECT subject_type AS subject, COUNT(*) AS inspections, SUM(result = 'pass') AS passed, SUM(result = 'fail') AS failed " +
    'FROM qm_inspections WHERE inspected_on BETWEEN ? AND ? GROUP BY subject_type ORDER BY subject_type', args: 2 },
  equipment: { title: 'Equipment use', sql: 'SELECT e.equipment_no, e.designation, e.type, e.status, ' +
    '(SELECT SUM(m.actual_hours) FROM mes_order_machines m JOIN mes_production_orders o ON o.id = m.order_id WHERE m.equipment_id = e.id AND o.order_date BETWEEN ? AND ?) AS hours ' +
    'FROM equipment e ORDER BY hours DESC, e.equipment_no', args: 2 },
  irrigation: { title: 'Water delivered by source', sql: 'SELECT s.name AS source, s.kind, SUM(a.planned_m3) AS planned_m3, SUM(a.actual_m3) AS delivered_m3 FROM wm_allocations a ' +
    'JOIN wm_sources s ON s.id = a.source_id WHERE a.alloc_date BETWEEN ? AND ? GROUP BY s.id, s.name, s.kind ORDER BY s.name', args: 2 },
  land: { title: 'Land by grade and crop', sql: 'SELECT grade, crop, COUNT(*) AS fields, SUM(area_ha) AS area_ha FROM fields GROUP BY grade, crop ORDER BY grade, crop', args: 0 },
  power: { title: 'Power consumption by work unit', sql: 'SELECT d.name AS unit, SUM(c.kwh) AS kwh FROM power_consumption c JOIN departments d ON d.id = c.department_id ' +
    'WHERE c.reading_date BETWEEN ? AND ? GROUP BY d.id, d.name ORDER BY kwh DESC', args: 2 }
};

function csv(rows) {
  if (!rows.length) return '';
  var cols = Object.keys(rows[0]);
  function q(v) { if (v === null || v === undefined) return ''; var s = v instanceof Date ? ymd(v) : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  return '﻿' + cols.join(',') + '\r\n' + rows.map(function (r) { return cols.map(function (c) { return q(r[c]); }).join(','); }).join('\r\n') + '\r\n';
}

router.get('/reports', auth.requireAnyMenu(['fulfilment', 'orders', 'diary']), h.wrap(async function (req, res) {
  var p = period(req.query);
  var harvest = await db.one('SELECT SUM(net_kg) AS kg FROM pm_harvests WHERE harvest_date BETWEEN ? AND ?', [p.from, p.to]);
  var area = await db.one("SELECT SUM(area_ha) AS ha FROM fields WHERE status = 'active'");
  var util = await db.one("SELECT COUNT(DISTINCT m.equipment_id) AS used, (SELECT COUNT(*) FROM equipment WHERE status <> 'repair') AS fleet FROM mes_order_machines m " +
    'JOIN mes_production_orders o ON o.id = m.order_id WHERE o.order_date BETWEEN ? AND ?', [p.from, p.to]);
  var water = await db.one('SELECT SUM(actual_m3) AS m3 FROM wm_allocations WHERE alloc_date BETWEEN ? AND ?', [p.from, p.to]);
  var power = await db.one('SELECT SUM(kwh) AS kwh FROM power_consumption WHERE reading_date BETWEEN ? AND ?', [p.from, p.to]);
  var orders = await db.one("SELECT COUNT(*) AS n, SUM(status = 'completed') AS done FROM mes_production_orders WHERE order_date BETWEEN ? AND ? AND status <> 'cancelled'", [p.from, p.to]);
  res.json({ from: p.from, to: p.to,
    kpis: [
      { key: 'harvest', label: 'Harvested', value: n(Number(harvest.kg || 0) / 1000, 1), unit: 't', good: null },
      { key: 'area', label: 'Cultivated area', value: n(area.ha, 1), unit: 'ha', good: null },
      { key: 'orders', label: 'Orders completed', value: orders.n ? n(100 * orders.done / orders.n, 0) : null, unit: '%', good: orders.n ? orders.done / orders.n >= 0.9 : null },
      { key: 'equipment', label: 'Equipment used', value: util.fleet ? n(100 * util.used / util.fleet, 0) : null, unit: '%', good: null },
      { key: 'water', label: 'Water delivered', value: n(water.m3 || 0, 0), unit: 'm³', good: null },
      { key: 'power', label: 'Power consumed', value: n(power.kwh || 0, 0), unit: 'kWh', good: null }],
    reports: Object.keys(REPORTS).map(function (k) { return { key: k, title: REPORTS[k].title }; }) });
}));

router.get('/reports/:kind', auth.requireAnyMenu(['fulfilment', 'orders', 'diary']), h.wrap(async function (req, res) {
  var r = REPORTS[req.params.kind];
  if (!r) throw h.fail(404, 'Unknown report');
  var p = period(req.query);
  var args = [];
  for (var i = 0; i < r.args; i += 2) args.push(p.from, p.to);
  var rows = await db.query(r.sql, args);
  rows.forEach(function (row) { Object.keys(row).forEach(function (k) { if (row[k] !== null && typeof row[k] === 'object' && !(row[k] instanceof Date)) row[k] = Number(row[k]); }); });
  if (req.query.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="mes_' + req.params.kind + '_' + p.from + '_' + p.to + '.csv"');
    return res.send(csv(rows));
  }
  var columns = rows.length ? Object.keys(rows[0]).map(function (k) { return { key: k, label: k.replace(/_/g, ' ') }; }) : [];
  rows.forEach(function (row) { Object.keys(row).forEach(function (k) { if (row[k] instanceof Date) row[k] = ymd(row[k]); else if (typeof row[k] === 'string' && /^-?\d+(\.\d+)?$/.test(row[k])) row[k] = Number(row[k]); }); });
  res.json({ key: req.params.kind, title: r.title, from: p.from, to: p.to, columns: columns, rows: rows });
}));

// ------------------------------------------------------------------ MES settings
var MES_SETTINGS = [
  { key: 'farm_name', label: 'Farm / organisation name', type: 'text' },
  { key: 'mes.workday_start', label: 'Working day starts', type: 'time' },
  { key: 'mes.workday_end', label: 'Working day ends', type: 'time' },
  { key: 'mes.deviation_pct', label: 'Plan deviation warning (%)', type: 'num', min: 1, max: 50 },
  { key: 'planning.mech_ratio', label: 'Default mechanisation ratio (0-1)', type: 'num', min: 0, max: 1 },
  { key: 'planning.pump_hours_per_day', label: 'Pump hours per day', type: 'num', min: 1, max: 24 },
  { key: 'pm.standard_moisture', label: 'Standard seed moisture (%)', type: 'num', min: 8, max: 20 }
];

router.get('/settings', auth.requireAnyMenu(['home', 'fulfilment']), h.wrap(async function (req, res) {
  var all = await settings.all();
  res.json({ editable: auth.can(req.user, 'erp_am'), items: MES_SETTINGS.map(function (s) { return Object.assign({ value: all[s.key] === undefined ? null : all[s.key] }, s); }) });
}));

router.put('/settings', auth.requireMenu('erp_am'), h.wrap(async function (req, res) {
  var b = req.body || {};
  var out = {};
  MES_SETTINGS.forEach(function (s) {
    if (b[s.key] === undefined) return;
    var v = String(b[s.key]).trim();
    if (s.type === 'num') {
      var x = Number(v);
      if (!isFinite(x) || x < s.min || x > s.max) throw h.fail(400, s.label + ' must be between ' + s.min + ' and ' + s.max);
    } else if (s.type === 'time') {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw h.fail(400, s.label + ' must be a time (HH:MM)');
    } else if (!v || v.length > 80) throw h.fail(400, s.label + ' is required (at most 80 characters)');
    out[s.key] = v;
  });
  if (out['mes.workday_start'] && out['mes.workday_end'] && out['mes.workday_start'] >= out['mes.workday_end']) throw h.fail(400, 'The working day must end after it starts');
  await settings.set(out);
  res.json({ saved: Object.keys(out) });
}));

module.exports = router;
