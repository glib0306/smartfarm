// Hardware integration API (SRS chapter 6), mounted at /api/hw.
//   devices  register (6.4), status, connection test, restart, maintenance and calibration, communication log
//            read: hw_devices, acs or system; change: hw_devices
//   acs      controllers, I/O points, programs, schedules, commands, E-stop, events (6.5)
//            read: acs; commands and E-stop: acs_control; mode, reset, programs, schedules, overrides: acs_admin
var express = require('express');
var db = require('../core/db');
var auth = require('../core/auth');
var h = require('../core/http');
var settings = require('../core/settings');
var registers = require('../core/registers');
var devices = require('../hardware/devices');
var acs = require('../hardware/acs'); // only for acs.Refusal: calls go through hardware/client.js
var hw = require('../hardware/client');
var drivers = require('../hardware/drivers');

var router = express.Router();
var CATEGORIES = ['env_sensor', 'soil_sensor', 'weather_station', 'greenhouse_controller', 'actuator', 'irrigation_pump', 'irrigation_valve', 'drainage',
  'machinery', 'seed_processing', 'seed_dryer', 'storage_sensor', 'weighing', 'camera', 'plc', 'gateway'];
var INTERFACES = ['usb', 'serial', 'rs232', 'rs485', 'modbus_rtu', 'modbus_tcp', 'tcp', 'websocket', 'http', 'plc', 'camera', 'lora', 'mqtt'];
var DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function writeNeeds(key) {
  return function (req, res, next) { return req.method === 'GET' ? next() : auth.requireMenu(key)(req, res, next); };
}
var canSeeDevices = auth.requireAnyMenu(['hw_devices', 'acs', 'system']);
var canSeeAcs = auth.requireAnyMenu(['acs', 'acs_control', 'acs_admin']);

// ------------------------------------------------------------------ registers
var DEV_REGS = [
  { key: 'devices', table: 'iot_devices', label: 'Devices', order: 'category, device_no', uses: [['iot_comm_log', 'device_id', 'communication log entries']],
    note: 'Every device has a unique ID. Devices marked "hardware simulator" are produced by the simulator, not by physical equipment (AC-018). ' +
      'A device that has communicated is retired, not deleted, so its history stays.',
    stamp: function () { return { created_at: devices.fmt(new Date()), comm_state: 'unknown' }; },
    validate: async function (v) {
      if (v.device_no !== undefined && !/^[A-Za-z0-9_.-]{2,20}$/.test(v.device_no || '')) throw h.fail(400, 'Device ID: 2-20 letters, digits, - _ .');
      if (v.poll_s !== undefined && v.poll_s !== null && (v.poll_s < 5 || v.poll_s > 86400)) throw h.fail(400, 'Communication interval must be 5 s .. 24 h');
      if (v.interface === 'modbus_tcp' && v.address && !/^[^\s:/]+:\d{1,5}$/.test(v.address)) throw h.fail(400, 'Modbus TCP address: host:port, e.g. 10.20.1.40:502');
      if (v.interface === 'modbus_rtu' && v.address && !/^[^\s:/]+:\d{1,5}$/.test(v.address) && !/^(COM\d+|\/dev\/)/i.test(v.address) && !/^\d{1,3}$/.test(v.address)) {
        throw h.fail(400, 'Modbus RTU address: the serial-to-Ethernet gateway as host:port, e.g. 10.20.1.50:4001');
      }
      if (v.conn_config) {
        try { require('../hardware/poller').pointsOf(drivers.conf(v.conn_config)); } catch (e) { throw h.fail(400, 'Connection configuration: ' + e.message); }
      }
      if (v.next_maintenance && v.last_maintenance && v.next_maintenance < v.last_maintenance) throw h.fail(400, 'The next maintenance cannot be before the last one');
    },
    columns: [
      { key: 'device_no', label: 'Device ID', required: true }, { key: 'name', label: 'Name', required: true, wide: true },
      { key: 'category', label: 'Type', type: 'select', options: CATEGORIES, required: true },
      { key: 'group_id', label: 'Group', type: 'ref', ref: 'device_groups' },
      { key: 'manufacturer', label: 'Manufacturer' }, { key: 'model', label: 'Model' }, { key: 'serial_no', label: 'Serial number', list: false },
      { key: 'firmware', label: 'Firmware', list: false },
      { key: 'interface', label: 'Interface', type: 'select', options: INTERFACES, required: true },
      { key: 'address', label: 'Address', hint: 'COM port, bus unit, IP:port or URL' },
      { key: 'conn_config', label: 'Connection configuration', type: 'textarea', list: false, hint: 'key=value per line: unit_id, gateway, register; point.<metric>=input:0:s16*0.1 (Modbus readings); topic, cmd_topic, state_topic (MQTT)' },
      { key: 'poll_s', label: 'Interval (s)', type: 'int', def: 60, min: 5, list: false },
      { key: 'location', label: 'Installation location' },
      { key: 'x', label: 'Map x', type: 'int', min: 0, max: 1658, list: false, hint: 'photo pixels' }, { key: 'y', label: 'Map y', type: 'int', min: 0, max: 949, list: false },
      { key: 'field_id', label: 'Field', type: 'ref', ref: 'fields', list: false }, { key: 'greenhouse_id', label: 'Greenhouse', type: 'ref', ref: 'greenhouses', list: false },
      { key: 'sensor_id', label: 'CPS sensor', type: 'ref', ref: 'sensors', list: false }, { key: 'pump_id', label: 'Pump', type: 'ref', ref: 'pumps', list: false },
      { key: 'facility_id', label: 'Water facility', type: 'ref', ref: 'facilities', list: false }, { key: 'equipment_id', label: 'Machine', type: 'ref', ref: 'equipment', list: false },
      { key: 'warehouse_id', label: 'Warehouse', type: 'ref', ref: 'warehouses', list: false }, { key: 'controller_id', label: 'ACS controller', type: 'ref', ref: 'controllers', list: false },
      { key: 'simulated', label: 'Hardware simulator', type: 'bool', def: 0 },
      { key: 'status', label: 'Status', type: 'select', options: ['active', 'maintenance', 'retired'], def: 'active' },
      { key: 'comm_state', label: 'Communication', form: false }, { key: 'last_seen_at', label: 'Last communication', form: false },
      { key: 'installed_on', label: 'Installed', type: 'date', list: false }, { key: 'last_maintenance', label: 'Last maintenance', type: 'date', list: false },
      { key: 'next_maintenance', label: 'Next maintenance', type: 'date' }, { key: 'maintenance_note', label: 'Maintenance note', list: false, wide: true },
      { key: 'last_calibrated', label: 'Last calibrated', type: 'date', list: false }, { key: 'calibration_due', label: 'Calibration due', type: 'date', list: false },
      { key: 'notes', label: 'Notes', type: 'textarea', list: false }] },
  { key: 'groups', table: 'iot_device_groups', label: 'Device groups', order: 'code', uses: [['iot_devices', 'group_id', 'devices']],
    columns: [{ key: 'code', label: 'Code', required: true }, { key: 'name', label: 'Name', required: true, wide: true }, { key: 'description', label: 'Description', wide: true }] }
];

async function outputTag(controllerId, tag) {
  var p = await db.one('SELECT io FROM acs_points WHERE controller_id = ? AND tag = ?', [controllerId, tag]);
  if (!p) throw h.fail(400, tag + ' is not an I/O point of this controller');
  return p;
}
var ACS_REGS = [
  { key: 'schedules', table: 'acs_schedules', label: 'ACS schedules', order: 'controller_id, at_time', refs: ['controllers'],
    // a schedule whose window is running is disabled first: the ACS then returns its output to the safe value
    locked: function (s) {
      var running = s.last_start_at && (!s.last_end_at || String(s.last_end_at) < String(s.last_start_at));
      return running ? 'The schedule is running (started ' + s.last_start_at + '): disable it first, the output then returns to its safe value' : null;
    },
    note: 'A schedule sets an output at its time and returns it to its safe value at the end. It runs only in automatic mode and passes the same safety checks as an operator command.',
    validate: async function (v, old) {
      var cid = v.controller_id || (old && old.controller_id);
      var tag = v.point_tag || (old && old.point_tag);
      var p = await outputTag(cid, tag);
      if (p.io !== 'DO' && p.io !== 'AO') throw h.fail(400, tag + ' is an input');
      if (v.at_time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v.at_time || '')) throw h.fail(400, 'Time: HH:MM');
      if (v.days !== undefined) {
        var ds = String(v.days || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
        if (!ds.length || ds.some(function (x) { return DAY_NAMES.indexOf(x) < 0; })) throw h.fail(400, 'Days: Mon,Tue,Wed,Thu,Fri,Sat,Sun');
        v.days = ds.join(',');
      }
      if (v.duration_min !== undefined && (v.duration_min < 1 || v.duration_min > 1440)) throw h.fail(400, 'Duration: 1 .. 1440 minutes');
    },
    columns: [
      { key: 'controller_id', label: 'Controller', type: 'ref', ref: 'controllers', required: true }, { key: 'name', label: 'Name', required: true, wide: true },
      { key: 'point_tag', label: 'Output tag', required: true, hint: 'e.g. LAMPS, MIST, B1_RUN' }, { key: 'value', label: 'Value', type: 'num', def: 1 },
      { key: 'days', label: 'Days', def: 'Mon,Tue,Wed,Thu,Fri,Sat,Sun' }, { key: 'at_time', label: 'Start (HH:MM)', required: true },
      { key: 'duration_min', label: 'Minutes', type: 'int', def: 60, min: 1 }, { key: 'enabled', label: 'Enabled', type: 'bool', def: 1 },
      { key: 'last_start_at', label: 'Last start', form: false }, { key: 'last_result', label: 'Last result', form: false }] },
  { key: 'programs', table: 'acs_programs', label: 'Control programs', order: 'controller_id, code', refs: ['controllers'],
    note: 'cool: the output goes on above set point + band and off below set point - band (vents, fans). heat: the opposite (heater, CO2). ' +
      'guard: protection - the output is switched off while the input is below the set point (dry-running pumps). Programs act only in automatic mode.',
    validate: async function (v, old) {
      var cid = v.controller_id || (old && old.controller_id);
      var outT = v.output_tag || (old && old.output_tag);
      var inT = v.input_tag !== undefined ? v.input_tag : old && old.input_tag;
      var o = await outputTag(cid, outT);
      if (o.io !== 'DO' && o.io !== 'AO') throw h.fail(400, outT + ' is an input, not an output');
      if (inT) await outputTag(cid, inT);
      if (v.band !== undefined && v.band !== null && v.band < 0) throw h.fail(400, 'The band cannot be negative');
    },
    columns: [
      { key: 'controller_id', label: 'Controller', type: 'ref', ref: 'controllers', required: true }, { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Name', required: true, wide: true },
      { key: 'kind', label: 'Kind', type: 'select', options: ['temperature', 'humidity', 'ventilation', 'lighting', 'co2', 'irrigation', 'drying', 'protection'], required: true },
      { key: 'input_tag', label: 'Input tag' }, { key: 'output_tag', label: 'Output tag', required: true },
      { key: 'setpoint', label: 'Set point', type: 'num', required: true }, { key: 'band', label: 'Band ±', type: 'num', def: 1 },
      { key: 'direction', label: 'Direction', type: 'select', options: ['cool', 'heat', 'guard'], def: 'cool' },
      { key: 'on_value', label: 'On value', type: 'num', def: 1, list: false }, { key: 'off_value', label: 'Off value', type: 'num', def: 0, list: false },
      { key: 'enabled', label: 'Enabled', type: 'bool', def: 1 }, { key: 'status', label: 'Status', form: false }, { key: 'last_action', label: 'Last action', form: false }] }
];

router.use('/d', canSeeDevices, writeNeeds('hw_devices'), registers.router('hw', DEV_REGS));
router.use('/a', canSeeAcs, writeNeeds('acs_admin'), registers.router('acs', ACS_REGS));

// ------------------------------------------------------------------ devices
router.get('/overview', canSeeDevices, h.wrap(async function (req, res) {
  var all = await db.query("SELECT category, comm_state, status, simulated, group_id FROM iot_devices WHERE status <> 'retired'");
  var count = function (f) { return all.filter(f).length; };
  var by = function (k) { var o = {}; all.forEach(function (d) { o[d[k]] = (o[d[k]] || 0) + 1; }); return o; };
  var groups = await db.query('SELECT g.id, g.code, g.name, COUNT(d.id) AS n, SUM(d.comm_state = \'online\') AS online FROM iot_device_groups g ' +
    "LEFT JOIN iot_devices d ON d.group_id = g.id AND d.status <> 'retired' GROUP BY g.id ORDER BY g.code");
  var events = await db.query("SELECT DATE_FORMAT(at, '%Y-%m-%d %H:00') AS hour, SUM(event IN ('offline', 'timeout', 'test_failed', 'error')) AS failures, " +
    "SUM(event IN ('online', 'test_ok', 'restart')) AS recoveries FROM iot_comm_log WHERE at > NOW() - INTERVAL 24 HOUR GROUP BY hour ORDER BY hour");
  var due = db.num(await db.query("SELECT COUNT(*) AS n FROM iot_devices WHERE status <> 'retired' AND (next_maintenance <= CURDATE() + INTERVAL 14 DAY OR calibration_due <= CURDATE() + INTERVAL 14 DAY)"), ['n'])[0].n;
  res.json({
    total: all.length, online: count(function (d) { return d.comm_state === 'online'; }), late: count(function (d) { return d.comm_state === 'late'; }),
    offline: count(function (d) { return d.comm_state === 'offline'; }), unknown: count(function (d) { return d.comm_state === 'unknown'; }),
    simulated: count(function (d) { return d.simulated; }), maintenance: count(function (d) { return d.status === 'maintenance'; }),
    controllers: (await db.one('SELECT COUNT(*) AS n FROM acs_controllers')).n, groups: db.num(groups, ['n', 'online']),
    by_category: by('category'), by_state: by('comm_state'), events_24h: db.num(events, ['failures', 'recoveries']), maintenance_due: due,
    watchdog: hw.devices.state()
  });
}));

router.get('/devices', canSeeDevices, h.wrap(async function (req, res) {
  var where = ["d.status <> 'retired'"];
  var params = [];
  if (req.query.all === '1') where = ['1 = 1'];
  if (req.query.category) { where.push('d.category = ?'); params.push(req.query.category); }
  if (req.query.group_id) { where.push('d.group_id = ?'); params.push(req.query.group_id); }
  if (req.query.state) { where.push('d.comm_state = ?'); params.push(req.query.state); }
  if (req.query.q) { where.push('(d.device_no LIKE ? OR d.name LIKE ? OR d.location LIKE ?)'); var like = '%' + req.query.q + '%'; params.push(like, like, like); }
  res.json(await db.query('SELECT d.id, d.device_no, d.name, d.category, d.group_id, g.code AS group_code, g.name AS group_name, d.manufacturer, d.model, d.interface, ' +
    'd.address, d.location, d.x, d.y, d.simulated, d.status, d.comm_state, d.last_seen_at, d.next_maintenance, d.calibration_due, d.controller_id, c.code AS controller_code, ' +
    'd.sensor_id, d.pump_id, d.equipment_id FROM iot_devices d LEFT JOIN iot_device_groups g ON g.id = d.group_id LEFT JOIN acs_controllers c ON c.id = d.controller_id ' +
    'WHERE ' + where.join(' AND ') + ' ORDER BY d.category, d.device_no', params));
}));

router.get('/devices/:id', canSeeDevices, h.wrap(async function (req, res) {
  var d = await db.one('SELECT d.*, g.name AS group_name, c.code AS controller_code, s.sensor_no, f.soil_no, gh.code AS greenhouse_code, p.name AS pump_name, p.status AS pump_status, ' +
    'e.designation AS machine, w.code AS warehouse_code, wf.code AS facility_code FROM iot_devices d LEFT JOIN iot_device_groups g ON g.id = d.group_id ' +
    'LEFT JOIN acs_controllers c ON c.id = d.controller_id LEFT JOIN cps_sensors s ON s.id = d.sensor_id LEFT JOIN fields f ON f.id = d.field_id ' +
    'LEFT JOIN cps_greenhouses gh ON gh.id = d.greenhouse_id LEFT JOIN irrigation_pumps p ON p.id = d.pump_id LEFT JOIN equipment e ON e.id = d.equipment_id ' +
    'LEFT JOIN sfm_warehouses w ON w.id = d.warehouse_id LEFT JOIN wm_facilities wf ON wf.id = d.facility_id WHERE d.id = ?', [req.params.id]);
  if (!d) throw h.fail(404, 'Device not found');
  d.log = await db.query('SELECT l.*, u.full_name AS user_name FROM iot_comm_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.device_id = ? ORDER BY l.at DESC, l.id DESC LIMIT 100', [d.id]);
  d.points = db.num(await db.query('SELECT p.id, p.tag, p.name, p.io, p.unit, p.value, p.feedback, p.override, c.code AS controller_code FROM acs_points p ' +
    'JOIN acs_controllers c ON c.id = p.controller_id WHERE p.device_id = ? ORDER BY p.sort', [d.id]), ['value', 'feedback']);
  d.real_driver = devices.usesRealDriver(d);
  res.json(d);
}));

// one still image of a real camera with a snapshot URL (hardware/camera.js), as the image itself
router.get('/devices/:id/snapshot', canSeeDevices, h.wrap(async function (req, res) {
  var s;
  try { s = await hw.devices.snapshot(req.params.id); } catch (e) { throw h.fail(e.status || 502, e.message); }
  if (!s) throw h.fail(404, 'Device not found');
  res.set({ 'Content-Type': s.type, 'Cache-Control': 'no-store', 'X-Image-Size': (s.width || '?') + 'x' + (s.height || '?') });
  res.send(Buffer.from(s.data, 'base64'));
}));
router.post('/devices/:id/test', auth.requireMenu('hw_devices'), h.wrap(async function (req, res) {
  var r = await hw.devices.test(req.params.id, req.user.id);
  if (!r) throw h.fail(404, 'Device not found');
  res.json(r);
}));
// ------------------------------------------------------------------ drivers: Modbus reading and MQTT (roadmap R3)
router.get('/drivers', canSeeDevices, h.wrap(async function (req, res) {
  var counts = await db.query("SELECT interface, COUNT(*) AS n, SUM(simulated = 0 OR conn_config LIKE '%driver=real%') AS real_n FROM iot_devices WHERE status <> 'retired' GROUP BY interface ORDER BY interface");
  res.json({
    interfaces: db.num(counts, ['n', 'real_n']).map(function (c) {
      var how = { modbus_tcp: 'Modbus TCP', modbus_rtu: 'Modbus RTU through a serial-to-Ethernet gateway', mqtt: 'MQTT 3.1.1',
        tcp: 'TCP connect test', websocket: 'JSON readings streamed over a WebSocket (path= or url=), else TCP connect test', http: 'JSON readings over HTTP(S) (path= or url=), else TCP connect test', camera: 'Still image from the snapshot URL (snapshot= or snapshot_url=), else TCP connect test (RTSP port)' }[c.interface];
      return Object.assign(c, { driver: how || null, missing: how ? null : 'No driver installed', advice: how ? null : drivers.ADVICE[c.interface] || null });
    }),
    modbus_reading: hw.poller.state(),
    mqtt: await hw.mqtt.status(),
    websocket: await hw.ws.status()
  });
}));

// device discovery: what answers on a host range, behind an RS-485 gateway, or on the MQTT broker, and is not registered yet
router.post('/discover', auth.requireMenu('hw_devices'), h.wrap(async function (req, res) {
  res.json(await hw.discover(req.body || {}));
}));

var MQTT_KEYS = ['hw.mqtt_url', 'hw.mqtt_user', 'hw.mqtt_broker', 'hw.mqtt_broker_port', 'hw.mqtt_broker_tls', 'hw.mqtt_fingerprint'];
router.get('/mqtt', canSeeDevices, h.wrap(async function (req, res) {
  var out = {};
  for (var i = 0; i < MQTT_KEYS.length; i++) out[MQTT_KEYS[i]] = await settings.get(MQTT_KEYS[i], '');
  out['hw.mqtt_url'] = String(out['hw.mqtt_url']).replace(/\/\/[^@/]*@/, '//');
  out.password_set = !!(await settings.get('hw.mqtt_password', ''));
  out.farm_certificate = !!require('../core/config').tls;
  res.json({ settings: out, status: await hw.mqtt.status() });
}));
router.put('/mqtt', auth.requireMenu('hw_devices'), h.wrap(async function (req, res) {
  if (req.user.role !== 'admin') throw h.fail(403, 'Only an administrator can change the MQTT connection');
  var b = req.body || {};
  var out = {};
  if (b['hw.mqtt_url'] !== undefined) {
    var url = String(b['hw.mqtt_url']).trim();
    if (url && !require('../hardware/mqtt').parseUrl(url)) throw h.fail(400, 'Broker address: mqtt://host:1883 or mqtts://host:8883 (or empty to switch MQTT off)');
    if (/\/\/[^@/]*@/.test(url)) throw h.fail(400, 'Enter the user name and password in their own fields, not in the address');
    out['hw.mqtt_url'] = url;
  }
  if (b['hw.mqtt_user'] !== undefined) out['hw.mqtt_user'] = String(b['hw.mqtt_user']).trim().slice(0, 60);
  if (b['hw.mqtt_password'] !== undefined && b['hw.mqtt_password'] !== null) out['hw.mqtt_password'] = String(b['hw.mqtt_password']).slice(0, 120);
  if (b['hw.mqtt_broker'] !== undefined) {
    if (['0', '1'].indexOf(String(b['hw.mqtt_broker'])) < 0) throw h.fail(400, 'Built-in broker: 1 (on) or 0 (off)');
    out['hw.mqtt_broker'] = String(b['hw.mqtt_broker']);
  }
  if (b['hw.mqtt_broker_port'] !== undefined) {
    var port = Number(b['hw.mqtt_broker_port']);
    if (!(port >= 1 && port <= 65535 && Math.round(port) === port)) throw h.fail(400, 'Broker port: 1 .. 65535');
    out['hw.mqtt_broker_port'] = String(port);
  }
  if (b['hw.mqtt_broker_tls'] !== undefined) {
    if (['0', '1'].indexOf(String(b['hw.mqtt_broker_tls'])) < 0) throw h.fail(400, 'Broker TLS: 1 (on) or 0 (off)');
    if (String(b['hw.mqtt_broker_tls']) === '1' && !require('../core/config').tls) throw h.fail(400, 'Broker TLS needs the farm certificate: start the server with HTTPS_PFX (server/tools/make-cert.js)');
    out['hw.mqtt_broker_tls'] = String(b['hw.mqtt_broker_tls']);
  }
  if (b['hw.mqtt_fingerprint'] !== undefined) {
    var fp = String(b['hw.mqtt_fingerprint'] || '').trim();
    if (fp && !require('../hardware/mqtt').validFingerprint(fp)) throw h.fail(400, 'Broker fingerprint: the SHA-256 fingerprint, 64 hexadecimal digits (colons allowed), or empty');
    out['hw.mqtt_fingerprint'] = fp ? require('../hardware/mqtt').fingerprintOf(fp).replace(/(..)(?!$)/g, '$1:') : '';
  }
  await settings.set(out);
  var st = await hw.mqtt.restart();
  if (st.url) { try { await new Promise(function (resolve) { setTimeout(resolve, 1500); }); } catch (e) { /* only a short wait for the first connection */ } }
  res.json({ saved: Object.keys(out).map(function (k) { return k === 'hw.mqtt_password' ? k + ' (not shown)' : k; }), status: await hw.mqtt.status() });
}));

router.post('/devices/:id/restart', auth.requireMenu('hw_devices'), h.wrap(async function (req, res) {
  var r = await hw.devices.restart(req.params.id, req.user.id);
  if (!r) throw h.fail(404, 'Device not found');
  if (!r.ok) throw h.fail(409, r.detail, { warning: true });
  res.json(r);
}));

function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }
router.post('/devices/:id/maintenance', auth.requireMenu('hw_devices'), h.wrap(async function (req, res) {
  var b = req.body || {};
  var d = await db.one('SELECT * FROM iot_devices WHERE id = ?', [req.params.id]);
  if (!d) throw h.fail(404, 'Device not found');
  var kind = b.kind === 'calibration' ? 'calibration' : 'maintenance';
  if (!isDate(b.done_on)) throw h.fail(400, 'Date done: YYYY-MM-DD');
  if (b.done_on > devices.fmt(new Date()).slice(0, 10)) throw h.fail(400, 'The date done cannot be in the future');
  if (!isDate(b.next_due) || b.next_due <= b.done_on) throw h.fail(400, 'Next due date: after the date done');
  var note = String(b.note || '').trim().slice(0, 200);
  if (kind === 'maintenance') {
    await db.query('UPDATE iot_devices SET last_maintenance = ?, next_maintenance = ?, maintenance_note = ? WHERE id = ?', [b.done_on, b.next_due, note || null, d.id]);
  } else {
    await db.query('UPDATE iot_devices SET last_calibrated = ?, calibration_due = ? WHERE id = ?', [b.done_on, b.next_due, d.id]);
    // a CPS sensor's calibration lives in cps_sensors too: the overdue-calibration alarm clears on the next watchdog run
    if (d.sensor_id) await require('../cps/lib/sensors').setCalibration(d.sensor_id, b.done_on, b.next_due);
  }
  await devices.log(d.id, kind === 'maintenance' ? 'maintenance' : 'calibration', kind + ' done ' + b.done_on + ', next ' + b.next_due + (note ? ': ' + note : ''), null, req.user.id);
  res.json(await db.one('SELECT * FROM iot_devices WHERE id = ?', [d.id]));
}));

router.get('/comm-log', canSeeDevices, h.wrap(async function (req, res) {
  var where = ['l.at > NOW() - INTERVAL ' + Math.max(1, Math.min(24 * 90, Number(req.query.hours) || 72)) + ' HOUR'];
  var params = [];
  if (req.query.device_id) { where.push('l.device_id = ?'); params.push(req.query.device_id); }
  if (req.query.event) { where.push('l.event = ?'); params.push(req.query.event); }
  if (req.query.failures === '1') where.push("l.event IN ('offline', 'late', 'timeout', 'test_failed', 'error')");
  var limit = Math.min(500, Number(req.query.limit) || 200);
  var offset = Math.max(0, Number(req.query.offset) || 0);
  var rows = await db.query('SELECT l.*, d.device_no, d.name AS device_name, d.simulated, u.full_name AS user_name FROM iot_comm_log l JOIN iot_devices d ON d.id = l.device_id ' +
    'LEFT JOIN users u ON u.id = l.user_id WHERE ' + where.join(' AND ') + ' ORDER BY l.at DESC, l.id DESC LIMIT ' + limit + ' OFFSET ' + offset, params);
  var total = (await db.one('SELECT COUNT(*) AS n FROM iot_comm_log l WHERE ' + where.join(' AND '), params)).n;
  res.json({ rows: rows, total: Number(total), limit: limit, offset: offset });
}));

router.get('/maintenance', canSeeDevices, h.wrap(async function (req, res) {
  res.json(await db.query("SELECT id, device_no, name, category, location, simulated, status, last_maintenance, next_maintenance, maintenance_note, last_calibrated, calibration_due, " +
    "next_maintenance < CURDATE() AS maintenance_overdue, calibration_due < CURDATE() AS calibration_overdue FROM iot_devices WHERE status <> 'retired' " +
    'AND (next_maintenance <= CURDATE() + INTERVAL 30 DAY OR calibration_due <= CURDATE() + INTERVAL 30 DAY) ORDER BY LEAST(COALESCE(next_maintenance, \'9999-12-31\'), ' +
    "COALESCE(calibration_due, '9999-12-31'))"));
}));

// ------------------------------------------------------------------ ACS
function refusal(res, e) {
  if (e instanceof acs.Refusal) return res.status(e.kind === 'not_found' ? 404 : 409).json({ error: e.message, warning: true, refusal: e.kind });
  throw e;
}

router.get('/acs/overview', canSeeAcs, h.wrap(async function (req, res) {
  var cs = await db.query('SELECT c.*, u.full_name AS estop_by_name FROM acs_controllers c LEFT JOIN users u ON u.id = c.estop_by ORDER BY c.code');
  var pts = db.num(await db.query('SELECT p.*, d.device_no, d.status AS device_status FROM acs_points p LEFT JOIN iot_devices d ON d.id = p.device_id ORDER BY p.controller_id, p.sort, p.id'),
    ['min_value', 'max_value', 'safe_value', 'value', 'feedback']);
  var progs = db.num(await db.query('SELECT * FROM acs_programs ORDER BY controller_id, code'), ['setpoint', 'band', 'on_value', 'off_value']);
  var sched = db.num(await db.query('SELECT * FROM acs_schedules ORDER BY controller_id, at_time'), ['value']);
  var cmd = db.num(await db.query("SELECT status, COUNT(*) AS n FROM acs_commands WHERE requested_at > NOW() - INTERVAL 24 HOUR GROUP BY status"), ['n']);
  var alarms = (await db.one("SELECT COUNT(*) AS n FROM acs_events WHERE ack_at IS NULL AND severity IN ('warning', 'serious', 'critical') AND at > CURDATE()")).n;
  cs.forEach(function (c) {
    c.points = pts.filter(function (p) { return p.controller_id === c.id; });
    c.programs = progs.filter(function (p) { return p.controller_id === c.id; });
    c.schedules = sched.filter(function (s) { return s.controller_id === c.id; });
  });
  var counts = {};
  cmd.forEach(function (r) { counts[r.status] = r.n; });
  res.json({ controllers: cs, io_channels: pts.length, programs_running: progs.filter(function (p) { return p.enabled && p.status === 'running'; }).length,
    programs: progs.length, schedules: sched.filter(function (s) { return s.enabled; }).length, alarms_today: Number(alarms), commands_24h: counts,
    simulator: (await settings.get('acs.simulator', '1')) === '1', loop: hw.acs.state(), reservoir_min_m: await settings.num('acs.reservoir_min_m', 1.0),
    command_timeout_s: await settings.num('acs.command_timeout_s', 5) });
}));

router.get('/acs/trend', canSeeAcs, h.wrap(async function (req, res) {
  var hours = Math.max(1, Math.min(168, Number(req.query.hours) || 24));
  var pts = await db.query('SELECT tag, name, unit, source_sensor_id, source_metric FROM acs_points WHERE controller_id = ? AND io = \'AI\' AND source_sensor_id IS NOT NULL ORDER BY sort',
    [req.query.controller_id]);
  var series = {};
  for (var i = 0; i < pts.length; i++) {
    series[pts[i].tag] = db.num(await db.query("SELECT DATE_FORMAT(measured_at, '%Y-%m-%d %H:00') AS t, ROUND(AVG(value), 2) AS v FROM cps_readings WHERE sensor_id = ? AND metric = ? " +
      "AND quality = 'ok' AND measured_at > NOW() - INTERVAL " + hours + ' HOUR GROUP BY t ORDER BY t', [pts[i].source_sensor_id, pts[i].source_metric]), ['v']);
  }
  var times = {};
  Object.keys(series).forEach(function (k) { series[k].forEach(function (r) { times[r.t] = times[r.t] || { t: r.t }; times[r.t][k] = r.v; }); });
  res.json({ points: pts.map(function (p) { return { tag: p.tag, name: p.name, unit: p.unit }; }),
    rows: Object.keys(times).sort().map(function (k) { return times[k]; }), basis: 'measured' });
}));

router.get('/acs/commands', canSeeAcs, h.wrap(async function (req, res) {
  var where = ['1 = 1'];
  var params = [];
  ['controller_id', 'status', 'source', 'point_id'].forEach(function (k) { if (req.query[k]) { where.push('m.' + k + ' = ?'); params.push(req.query[k]); } });
  if (req.query.hours) where.push('m.requested_at > NOW() - INTERVAL ' + Math.max(1, Math.min(24 * 365, Number(req.query.hours) || 24)) + ' HOUR');
  var limit = Math.min(500, Number(req.query.limit) || 100);
  var offset = Math.max(0, Number(req.query.offset) || 0);
  var rows = db.num(await db.query('SELECT m.*, c.code AS controller_code, p.tag, p.name AS point_name, p.unit, u.full_name AS requested_by_name FROM acs_commands m ' +
    'JOIN acs_controllers c ON c.id = m.controller_id LEFT JOIN acs_points p ON p.id = m.point_id LEFT JOIN users u ON u.id = m.requested_by WHERE ' + where.join(' AND ') +
    ' ORDER BY m.requested_at DESC, m.id DESC LIMIT ' + limit + ' OFFSET ' + offset, params), ['value', 'prev_value', 'feedback']);
  var total = (await db.one('SELECT COUNT(*) AS n FROM acs_commands m WHERE ' + where.join(' AND '), params)).n;
  res.json({ rows: rows, total: Number(total), limit: limit, offset: offset });
}));

router.post('/acs/command', auth.requireMenu('acs_control'), h.wrap(async function (req, res) {
  var b = req.body || {};
  try {
    var row = await hw.acs.command({ controller_id: Number(b.controller_id), point_id: b.point_id ? Number(b.point_id) : null, tag: b.tag, action: b.action, value: b.value,
      source: 'operator', user_id: req.user.id, reason: b.reason, ref: b.ref });
    if (row.status === 'rejected') return res.status(409).json({ error: row.reject_reason, warning: true, refusal: row.refusal, command: row });
    if (row.status !== 'confirmed') return res.status(504).json({ error: row.cmd_no + ' ' + row.status + ': ' + (row.error || 'no feedback'), command: row });
    res.json(row);
  } catch (e) { refusal(res, e); }
}));

router.post('/acs/estop', auth.requireMenu('acs_control'), h.wrap(async function (req, res) {
  var b = req.body || {};
  res.json({ stopped: await hw.acs.estop(b.controller_id ? Number(b.controller_id) : null, req.user.id, String(b.reason || '').slice(0, 255) || 'emergency stop') });
}));

router.post('/acs/controllers/:id/reset', auth.requireMenu('acs_admin'), h.wrap(async function (req, res) {
  var reason = String((req.body && req.body.reason) || '').trim();
  if (!reason) throw h.fail(400, 'Say why it is safe to reset the emergency stop');
  try { res.json(await hw.acs.reset(Number(req.params.id), req.user.id, reason.slice(0, 200))); } catch (e) { refusal(res, e); }
}));
router.post('/acs/controllers/:id/mode', auth.requireMenu('acs_admin'), h.wrap(async function (req, res) {
  var b = req.body || {};
  try { res.json(await hw.acs.setMode(Number(req.params.id), b.mode, req.user.id, b.reason)); } catch (e) { refusal(res, e); }
}));
router.post('/acs/controllers/:id/override', auth.requireMenu('acs_admin'), h.wrap(async function (req, res) {
  var b = req.body || {};
  try { res.json({ ok: await hw.acs.setOverride(Number(req.params.id), b.point_id ? Number(b.point_id) : null, !!b.on, req.user.id) }); } catch (e) { refusal(res, e); }
}));
router.post('/acs/controllers/:id/profile', auth.requireMenu('acs_admin'), h.wrap(async function (req, res) {
  try { res.json(await hw.acs.setProfile(Number(req.params.id), (req.body || {}).profile, req.user.id)); } catch (e) { refusal(res, e); }
}));
router.post('/acs/programs/:id/enable', auth.requireMenu('acs_admin'), h.wrap(async function (req, res) {
  var p = await db.one('SELECT * FROM acs_programs WHERE id = ?', [req.params.id]);
  if (!p) throw h.fail(404, 'Program not found');
  var on = !!(req.body && req.body.enabled);
  await db.query('UPDATE acs_programs SET enabled = ?, status = ?, last_action = ? WHERE id = ?', [on ? 1 : 0, on ? 'running' : 'stopped', on ? 'enabled' : 'disabled', p.id]);
  await db.query('INSERT INTO acs_events (controller_id, at, category, severity, message, user_id) VALUES (?, NOW(), \'program\', \'info\', ?, ?)',
    [p.controller_id, p.code + ' ' + (on ? 'enabled' : 'disabled'), req.user.id]);
  res.json(await db.one('SELECT * FROM acs_programs WHERE id = ?', [p.id]));
}));

router.get('/acs/events', canSeeAcs, h.wrap(async function (req, res) {
  var where = ['1 = 1'];
  var params = [];
  if (req.query.controller_id) { where.push('e.controller_id = ?'); params.push(req.query.controller_id); }
  if (req.query.severity) { where.push('e.severity = ?'); params.push(req.query.severity); }
  if (req.query.unacked === '1') where.push("e.ack_at IS NULL AND e.severity <> 'info'");
  res.json(await db.query('SELECT e.*, c.code AS controller_code, p.tag, u.full_name AS user_name, a.full_name AS ack_name FROM acs_events e LEFT JOIN acs_controllers c ON c.id = e.controller_id ' +
    'LEFT JOIN acs_points p ON p.id = e.point_id LEFT JOIN users u ON u.id = e.user_id LEFT JOIN users a ON a.id = e.ack_by WHERE ' + where.join(' AND ') +
    ' ORDER BY e.at DESC, e.id DESC LIMIT ' + Math.min(500, Number(req.query.limit) || 200), params));
}));
router.post('/acs/events/:id/ack', auth.requireMenu('acs_control'), h.wrap(async function (req, res) {
  var e = await db.one('SELECT * FROM acs_events WHERE id = ?', [req.params.id]);
  if (!e) throw h.fail(404, 'Event not found');
  if (e.ack_at) throw h.fail(409, 'Already acknowledged', { warning: true });
  await db.query('UPDATE acs_events SET ack_by = ?, ack_at = NOW() WHERE id = ?', [req.user.id, e.id]);
  res.json({ ok: true });
}));

router.get('/acs/simulator', canSeeAcs, h.wrap(async function (req, res) {
  res.json({ enabled: (await settings.get('acs.simulator', '1')) === '1', loop: hw.acs.state() });
}));
router.post('/acs/simulator', auth.requireMenu('acs_admin'), h.wrap(async function (req, res) {
  await settings.set({ 'acs.simulator': req.body && req.body.enabled ? '1' : '0' });
  res.json({ enabled: !!(req.body && req.body.enabled) });
}));

module.exports = router;
