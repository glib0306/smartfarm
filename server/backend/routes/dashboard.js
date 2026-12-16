// Integrated dashboard (SRS 8.3) and shared farm map. Every figure comes from database records; planned,
// measured and estimated values are returned under separate keys so the screen can label them (SRS 12.5).
var router = require('express').Router();
var db = require('../core/db');
var auth = require('../core/auth');
var h = require('../core/http');
var config = require('../core/config');
var geo = require('../core/geometry');
var realtime = require('../realtime');
var machinery = require('../mes/lib/machinery');

function n(v) { return v === null || v === undefined ? null : Number(v); }
function r1(v) { return v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10; }

// ------------------------------------------------------------------ farm map (bird's-eye photo + traced geometry)
router.get('/map', h.wrap(async function (req, res) {
  var settings = {};
  (await db.query('SELECT setting_key, setting_value FROM sys_settings')).forEach(function (s) { settings[s.setting_key] = s.setting_value; });
  var features = db.num(await db.query('SELECT id, code, kind, name, land_use, block_code, geometry, area_ha FROM lm_map_features ORDER BY kind, code'),
    ['area_ha']);
  features.forEach(function (f) { f.points = geo.parse(f.geometry); delete f.geometry; });
  // field outlines traced on the photo, so every screen can draw real field shapes whatever its own query returns
  var fields = db.num(await db.query('SELECT id, soil_no, crop, block_code, area_ha, x, y, w, h, boundary FROM fields ORDER BY id'), ['area_ha']);
  fields = fields.map(function (f) { return { id: f.id, soil_no: f.soil_no, crop: f.crop, block_code: f.block_code, area_ha: f.area_ha,
    points: geo.fieldPolygon(f) }; });
  // the road network (3D map): each segment with its width and state
  var roads = db.num(await db.query('SELECT e.road_class, e.width_m, e.road_state, a.x AS ax, a.y AS ay, b.x AS bx, b.y AS by_ FROM road_edges e ' +
    'JOIN road_nodes a ON a.id = e.from_node JOIN road_nodes b ON b.id = e.to_node'), ['width_m']).map(function (e) {
    return { cls: e.road_class, width_m: e.width_m, state: e.road_state, a: [e.ax, e.ay], b: [e.bx, e.by_] };
  });
  res.json({
    farm_name: settings.farm_name || 'SmartFarm',
    image: settings.map_image || config.map.image,
    width: Number(settings.map_width) || config.map.width,
    height: Number(settings.map_height) || config.map.height,
    meters_per_unit: Number(settings.meters_per_unit) || config.map.metersPerUnit,
    features: features,
    fields: fields,
    roads: roads,
    model: '/images/farm-model.json?v=20261214'
  });
}));

// the same map as GeoJSON (MES farm map export): every seed field and traced feature as a polygon. The map is traced on the
// photo, so coordinates are local metres from the photo's top-left corner (x east, y north) unless the photo is georeferenced
// with the map_origin_lat / map_origin_lon settings (the corner's position), when they are WGS84 longitude / latitude.
router.get('/map/geojson', h.wrap(async function (req, res) {
  var settings = {};
  (await db.query('SELECT setting_key, setting_value FROM sys_settings')).forEach(function (s) { settings[s.setting_key] = s.setting_value; });
  var mpu = Number(settings.meters_per_unit) || config.map.metersPerUnit;
  var height = Number(settings.map_height) || config.map.height;
  var lat0 = Number(settings.map_origin_lat), lon0 = Number(settings.map_origin_lon);
  var wgs = !!String(settings.map_origin_lat || '').trim() && !!String(settings.map_origin_lon || '').trim() && isFinite(lat0) && isFinite(lon0);
  function pt(p) {
    var x = p[0] * mpu, y = (height - p[1]) * mpu;
    if (!wgs) return [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
    var yFromTop = p[1] * mpu;
    return [+(lon0 + x / (111320 * Math.cos(lat0 * Math.PI / 180))).toFixed(7), +(lat0 - yFromTop / 110540).toFixed(7)];
  }
  function ring(points) { var r = points.map(pt); if (r.length) r.push(r[0]); return [r]; }
  var out = [];
  var fields = db.num(await db.query('SELECT f.id, f.soil_no, f.name, f.crop, f.block_code, f.area_ha, f.grade, f.x, f.y, f.w, f.h, f.boundary, c.name AS cultivar, d.name AS work_team ' +
    'FROM fields f JOIN cultivars c ON c.id = f.cultivar_id LEFT JOIN departments d ON d.id = f.department_id ORDER BY f.id'), ['area_ha']);
  fields.forEach(function (f) {
    out.push({ type: 'Feature', id: f.soil_no, geometry: { type: 'Polygon', coordinates: ring(geo.fieldPolygon(f)) },
      properties: { layer: 'seed_field', code: f.soil_no, name: f.name, crop: f.crop, cultivar: f.cultivar, grade: f.grade, block: f.block_code, work_team: f.work_team, area_ha: f.area_ha } });
  });
  var features = db.num(await db.query('SELECT code, kind, name, land_use, block_code, geometry, area_ha, status FROM lm_map_features ORDER BY kind, code'), ['area_ha']);
  features.forEach(function (f) {
    var pts = geo.parse(f.geometry);
    if (pts.length < 3) return;
    out.push({ type: 'Feature', id: f.code, geometry: { type: 'Polygon', coordinates: ring(pts) },
      properties: { layer: f.kind, code: f.code, name: f.name, land_use: f.land_use, block: f.block_code, status: f.status, area_ha: f.area_ha } });
  });
  var body = { type: 'FeatureCollection', name: settings.farm_name || 'SmartFarm',
    crs_note: wgs ? 'WGS84 longitude / latitude (from map_origin_lat / map_origin_lon)' : 'local metres from the top-left corner of the photo, x east, y north (' + mpu + ' m per pixel)',
    features: out };
  if (req.query.download) res.setHeader('Content-Disposition', 'attachment; filename="farm-map.geojson"');
  res.type('application/geo+json').send(JSON.stringify(body));
}));

// ------------------------------------------------------------------ notifications (the bell): alarms and farm events from the database
router.get('/notifications', h.wrap(async function (req, res) {
  res.json(await require('../core/notifications').list(req.user, { limit: req.query.limit }));
}));

// ------------------------------------------------------------------ recent real-time events (live list, kept for the console)
router.get('/events', function (req, res) {
  // the latest events, and the latest alerts even when many ordinary events came after them (an alarm is not crowded out)
  var all = realtime.recentEvents(['system.alerts', 'erp.events', 'mes.events', 'cps.events', 'broadcast'], 30);
  realtime.recentEvents(['system.alerts'], 15).forEach(function (m) { if (all.indexOf(m) < 0) all.push(m); });
  all.sort(function (x, y) { return x.at < y.at ? 1 : x.at > y.at ? -1 : 0; });
  res.json(all);
});

// ------------------------------------------------------------------ integrated dashboard
router.get('/dashboard', auth.requireMenu('dashboard'), h.wrap(async function (req, res) {
  var fieldArea = await db.query('SELECT crop, COUNT(*) AS fields, SUM(area_ha) AS ha FROM fields GROUP BY crop');
  var parcels = await db.query("SELECT land_use, COUNT(*) AS parcels, SUM(area_ha) AS ha FROM lm_map_features WHERE kind = 'parcel' GROUP BY land_use");
  var otherLand = await db.query("SELECT kind, SUM(area_ha) AS ha FROM lm_map_features WHERE kind <> 'parcel' GROUP BY kind");

  var plans = await db.query('SELECT plan_type, status, COUNT(*) AS n FROM production_plans WHERE period_start <= CURDATE() AND period_end >= CURDATE() ' +
    "AND status IN ('approved', 'submitted') GROUP BY plan_type, status");
  var annual = await db.one("SELECT id, variant_name, status, expected_yield_t, expected_cost, expected_revenue FROM production_plans " +
    "WHERE plan_type = 'annual' AND status IN ('submitted', 'approved') AND period_start <= CURDATE() AND period_end >= CURDATE() ORDER BY status = 'approved' DESC, id LIMIT 1");

  // actual execution: daily production reports (ha worked) against the plan of the same day
  var month = await db.one('SELECT SUM(plan_qty) AS planned, SUM(exec_qty) AS executed, COUNT(DISTINCT report_date) AS days FROM daily_reports ' +
    "WHERE report_date >= DATE_FORMAT(CURDATE(), '%Y-%m-01') AND report_date <= CURDATE()");
  var trend = await db.query("SELECT DATE_FORMAT(report_date, '%Y-%m') AS month, SUM(plan_qty) AS planned, SUM(exec_qty) AS executed " +
    'FROM daily_reports WHERE report_date > CURDATE() - INTERVAL 6 MONTH AND report_date <= CURDATE() GROUP BY month ORDER BY month');

  var harvest = await db.query('SELECT h.readiness, COUNT(*) AS fields, SUM(f.area_ha) AS ha, SUM(f.area_ha * h.harvested_pct / 100) AS harvested_ha, ' +
    'SUM(f.area_ha * h.expected_yield_t_ha) AS est_yield_t FROM harvest_conditions h JOIN fields f ON f.id = h.field_id ' +
    'WHERE h.assessed_on = (SELECT MAX(assessed_on) FROM harvest_conditions WHERE assessed_on <= CURDATE()) GROUP BY h.readiness');

  var people = await db.query('SELECT kind, COUNT(*) AS n FROM attendance WHERE att_date = CURDATE() GROUP BY kind');
  var staff = await db.one('SELECT COUNT(*) AS n, SUM(approved) AS approved FROM users');
  var equipment = await db.query('SELECT status, COUNT(*) AS n FROM equipment GROUP BY status');
  var pumps = await db.query('SELECT status, COUNT(*) AS n, SUM(flow_m3h) AS flow FROM irrigation_pumps GROUP BY status');
  var power = await db.query('SELECT reading_date, SUM(kwh) AS kwh FROM power_consumption WHERE reading_date >= CURDATE() - INTERVAL 1 DAY ' +
    'AND reading_date <= CURDATE() GROUP BY reading_date ORDER BY reading_date');
  var powerFaults = await db.query("SELECT name FROM power_stations WHERE status = 'fault'");

  var sensors = await db.query('SELECT s.sensor_no, s.location, s.x, s.y, m.measured_at, m.temperature, m.humidity, m.wind_speed, ' +
    'TIMESTAMPDIFF(MINUTE, m.measured_at, NOW()) AS age_min FROM weather_sensors s LEFT JOIN (SELECT sensor_id, MAX(measured_at) AS mx ' +
    'FROM micro_climate WHERE measured_at <= NOW() GROUP BY sensor_id) l ON l.sensor_id = s.id ' +
    'LEFT JOIN micro_climate m ON m.sensor_id = s.id AND m.measured_at = l.mx ORDER BY s.sensor_no');
  var soil = await db.one('SELECT AVG(r.moisture_pct) AS moisture, AVG(r.soil_temp) AS soil_temp, MAX(r.measured_at) AS measured_at FROM soil_readings r ' +
    'JOIN (SELECT field_id, MAX(measured_at) AS mx FROM soil_readings WHERE measured_at <= NOW() GROUP BY field_id) l ' +
    'ON l.field_id = r.field_id AND l.mx = r.measured_at');

  var abnormal = await db.query("SELECT f.soil_no, g.survey_date FROM growth_surveys g JOIN fields f ON f.id = g.field_id WHERE g.status = 'abnormal' " +
    'AND g.survey_date = (SELECT MAX(survey_date) FROM growth_surveys x WHERE x.field_id = g.field_id) ORDER BY f.id');
  var pests = await db.query('SELECT p.pest_name, p.category, p.occurred_on, f.soil_no FROM pests p JOIN fields f ON f.id = p.field_id ' +
    'WHERE p.occurred_on >= CURDATE() - INTERVAL 7 DAY ORDER BY p.occurred_on DESC');
  var closedRoads = await db.query("SELECT name, note FROM road_edges WHERE road_state = 'closed'");
  var live = await machinery.liveMachines();

  var alarms = [];
  powerFaults.forEach(function (p) { alarms.push({ level: 'error', source: 'Power', text: p.name + ' is in fault state' }); });
  pumps.filter(function (p) { return p.status === 'fault'; }).forEach(function (p) {
    alarms.push({ level: 'error', source: 'Irrigation', text: p.n + ' irrigation pump(s) in fault state' });
  });
  live.alerts.filter(function (a) { return a.level === 'warning'; }).forEach(function (a) { alarms.push({ level: 'warning', source: 'Machinery', text: a.text }); });
  closedRoads.forEach(function (r) { alarms.push({ level: 'info', source: 'Roads', text: r.name + ' closed: ' + r.note }); });
  sensors.filter(function (s) { return s.age_min === null || s.age_min > 120; }).forEach(function (s) {
    alarms.push({ level: 'warning', source: 'Sensors', text: s.sensor_no + ' (' + s.location + ') has not reported for over 2 hours' });
  });

  var count = function (rows, key) { var o = {}; rows.forEach(function (r) { o[r[key]] = Number(r.n); }); return o; };
  var latest = sensors.filter(function (s) { return s.measured_at; });
  var avg = function (k) { return latest.length ? r1(latest.reduce(function (a, s) { return a + Number(s[k]); }, 0) / latest.length) : null; };

  res.json({
    time: new Date().toISOString(),
    land: {
      seed_fields: fieldArea.map(function (r) { return { crop: r.crop, fields: Number(r.fields), ha: r1(r.ha) }; }),
      parcels: parcels.map(function (r) { return { land_use: r.land_use, parcels: Number(r.parcels), ha: r1(r.ha) }; }),
      other: otherLand.map(function (r) { return { kind: r.kind, ha: r1(r.ha) }; }),
      cultivated_ha: r1(fieldArea.reduce(function (a, r) { return a + Number(r.ha); }, 0) + parcels.reduce(function (a, r) { return a + Number(r.ha); }, 0))
    },
    plans: {
      active: plans.map(function (p) { return { plan_type: p.plan_type, status: p.status, n: Number(p.n) }; }),
      annual: annual ? { id: annual.id, variant_name: annual.variant_name, status: annual.status, planned_yield_t: n(annual.expected_yield_t),
        planned_cost: n(annual.expected_cost), planned_revenue: n(annual.expected_revenue) } : null
    },
    execution: {
      month_planned_ha: r1(month.planned), month_executed_ha: r1(month.executed), report_days: Number(month.days),
      progress_pct: Number(month.planned) > 0 ? r1(100 * month.executed / month.planned) : null,
      trend: trend.map(function (t) { return { month: t.month, planned_ha: r1(t.planned), executed_ha: r1(t.executed) }; })
    },
    harvest: harvest.map(function (r) { return { readiness: r.readiness, fields: Number(r.fields), ha: r1(r.ha), harvested_ha: r1(r.harvested_ha),
      estimated_yield_t: r1(r.est_yield_t) }; }),
    workforce: { present: count(people, 'kind'), users: Number(staff.n), approved_users: Number(staff.approved) },
    equipment: count(equipment, 'status'),
    irrigation: { pumps: pumps.map(function (p) { return { status: p.status, n: Number(p.n), flow_m3h: r1(p.flow) }; }) },
    power: { daily: power.map(function (p) { return { date: p.reading_date, kwh: r1(p.kwh) }; }) },
    sensors: {
      list: sensors.map(function (s) { return { sensor_no: s.sensor_no, location: s.location, x: s.x, y: s.y, measured_at: s.measured_at,
        age_min: s.age_min === null ? null : Number(s.age_min), temperature: n(s.temperature), humidity: n(s.humidity) }; }),
      online: sensors.filter(function (s) { return s.age_min !== null && s.age_min <= 120; }).length,
      total: sensors.length,
      measured: { temperature: avg('temperature'), humidity: avg('humidity'), soil_moisture: r1(soil.moisture), soil_temp: r1(soil.soil_temp),
        soil_measured_at: soil.measured_at }
    },
    quality: { abnormal_growth: abnormal, pests_7d: pests },
    alarms: alarms
  });
}));

module.exports = router;
