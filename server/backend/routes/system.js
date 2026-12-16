// Server console API (administration): services, database, WebSocket, audit trail, login history.
// Everything here is read from the running server and the database - nothing is a fixed demo value.
var router = require('express').Router();
var os = require('os');
var spawn = require('child_process').spawn;
var db = require('../core/db');
var auth = require('../core/auth');
var h = require('../core/http');
var config = require('../core/config');
var settings = require('../core/settings');
var realtime = require('../realtime');
var maintenance = require('../core/maintenance');

// prefix groups of SRS 7.2 / 7.3; tables without a prefix come from the MES / CPS prototype
var GROUPS = [
  { key: 'ERP', label: 'ERP (management)', prefixes: ['am_', 'pl_', 'hr_', 'tm_', 'lm_', 'wm_', 'sfm_', 'fem_', 'po_', 'pm_', 'qm_', 'fi_', 'mr_'] },
  { key: 'MES', label: 'MES (execution)', prefixes: ['mes_'] },
  { key: 'CPS', label: 'CPS, devices & ACS', prefixes: ['cps_', 'iot_', 'acs_'] },
  { key: 'SYS', label: 'System (settings, workflow, audit, reports, integration)', prefixes: ['sys_', 'wf_', 'audit_', 'rpt_', 'int_'] }
];

function groupOf(table) {
  for (var i = 0; i < GROUPS.length; i++) {
    if (GROUPS[i].prefixes.some(function (p) { return table.indexOf(p) === 0; })) return GROUPS[i].key;
  }
  return 'PROTO';
}

// The Python check starts a Python process. A result up to a minute old is answered at once; an older one is answered too while
// one check runs in the background, shared by all callers. Only the first call after the start waits.
var pythonCache = null;
var pythonCheck = null;
function pythonVersion() {
  if (pythonCache) {
    if (Date.now() - pythonCache.at >= 60000) checkPython();
    return Promise.resolve(pythonCache.value);
  }
  return checkPython();
}
function checkPython() {
  if (pythonCheck) return pythonCheck;
  pythonCheck = runPython().then(function (v) { pythonCheck = null; return v; });
  return pythonCheck;
}
function runPython() {
  return new Promise(function (resolve) {
    var out = '';
    var p;
    try {
      p = spawn(config.python, ['-c', 'import sys; print(sys.version.split()[0])'], { windowsHide: true });
    } catch (e) { return resolve({ ok: false, error: e.message }); }
    var timer = setTimeout(function () { p.kill(); }, 8000);
    p.stdout.on('data', function (d) { out += d; });
    p.on('error', function (e) { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
    p.on('close', function (code) {
      clearTimeout(timer);
      var value = code === 0 ? { ok: true, version: out.trim(), command: config.python } : { ok: false, error: 'exit code ' + code };
      pythonCache = { at: Date.now(), value: value };
      resolve(value);
    });
  });
}

function lanAddresses() {
  var out = [];
  var ifs = os.networkInterfaces();
  Object.keys(ifs).forEach(function (name) {
    ifs[name].forEach(function (a) { if (a.family === 'IPv4' && !a.internal) out.push({ interface: name, address: a.address, netmask: a.netmask }); });
  });
  return out;
}

async function databaseInfo() {
  var t0 = Date.now();
  var version = (await db.one('SELECT VERSION() AS v')).v;
  var ping = Date.now() - t0;
  var tables = await db.query('SELECT table_name AS name, table_rows AS row_estimate, data_length + index_length AS bytes, engine ' +
    'FROM information_schema.TABLES WHERE table_schema = ? ORDER BY table_name', [config.db.database]);
  var groups = {};
  GROUPS.concat([{ key: 'PROTO', label: 'MES / CPS prototype tables (no prefix yet)' }]).forEach(function (g) {
    groups[g.key] = { key: g.key, label: g.label, tables: 0, rows: 0, bytes: 0 };
  });
  tables.forEach(function (t) {
    t.group = groupOf(t.name);
    t.row_estimate = Number(t.row_estimate) || 0;
    t.bytes = Number(t.bytes) || 0;
    var g = groups[t.group];
    g.tables++; g.rows += t.row_estimate; g.bytes += t.bytes;
  });
  var pool = db.pool;
  return {
    ok: true, version: version, ping_ms: ping, host: config.db.host, port: config.db.port, name: config.db.database,
    tables: tables.length, bytes: tables.reduce(function (a, t) { return a + t.bytes; }, 0),
    rows_estimate: tables.reduce(function (a, t) { return a + t.row_estimate; }, 0),
    groups: Object.keys(groups).map(function (k) { return groups[k]; }),
    top_tables: tables.slice().sort(function (a, b) { return b.row_estimate - a.row_estimate; }).slice(0, 8),
    pool: { limit: pool.config.connectionLimit, open: (pool._allConnections || []).length, free: (pool._freeConnections || []).length },
    table_list: tables
  };
}

function hardwareService() {
  var hw = require('../hardware/client');
  var dev = hw.devices.state();
  var loop = hw.acs.state();
  var proc = hw.status();
  var on = dev.running && loop.running;
  var where = proc.mode === 'process' ? 'own process ' + proc.pid + (proc.ready ? '' : ' (restarting)') + (proc.restarts ? ', restarted ' + proc.restarts + ' time(s)' : '') : 'in the server process';
  return { key: 'hardware', name: 'Hardware integration (devices, ACS control loop, Modbus, MQTT)', type: 'Modbus TCP/RTU, MQTT, hardware simulator', port: null,
    status: proc.mode === 'process' && !proc.ready ? 'restarting' : on ? (maintenance.on ? 'paused' : 'running') : 'stopped', process: proc,
    note: where + '; device watchdog ' + (dev.last_run || 'not run yet') + ', ACS loop ' + (loop.last_tick || 'not run yet') + ' (' + (loop.ticks || 0) + ' cycles)' };
}
function cpsService() {
  var jobs = require('../cps/lib/jobs');
  var sim = require('../cps/lib/simulator').state;
  var last = jobs.state.last;
  return { key: 'cps_jobs', name: 'CPS scheduler (sensor simulator, predictions, recommendations)', type: 'background jobs', port: null,
    status: jobs.state.running ? (maintenance.on ? 'paused' : 'running') : 'stopped',
    note: 'sensor simulator ' + (sim.last_tick || 'not run yet') + ' (' + sim.ticks + ' cycles); predictions hourly' +
      (last.predictions ? ', last ' + new Date(last.predictions).toLocaleString('sv-SE').slice(0, 16) : '') + '; recommendations every 15 min' };
}
function backupService() {
  var backup = require('../backup');
  return { key: 'backup', name: 'Backup service', type: 'scheduler + verification', port: null,
    status: backup.state.timer ? (backup.state.busy ? 'busy' : 'running') : 'stopped',
    note: backup.state.busy ? backup.state.busy : 'last schedule check ' + (backup.state.last_check || 'not yet') };
}

router.use(auth.requireMenu('system'));

// the services of the server (one Node.js process with its database, Python analytics and background loops)
async function servicesOf(dbInfo) {
  var py = await pythonVersion();
  var ws = realtime.stats();
  return [
    { key: 'api', name: 'REST API (ERP / MES / CPS)', type: 'Node.js ' + process.version + ' + Express', port: config.port, status: 'running' },
    { key: 'ws', name: 'WebSocket service', type: 'ws (path /ws)', port: config.port, status: ws.running ? 'running' : 'stopped' },
    { key: 'db', name: 'Database ' + config.db.database, type: dbInfo.ok ? dbInfo.version : 'MySQL', port: config.db.port,
      status: dbInfo.ok ? 'running' : 'error', error: dbInfo.error },
    { key: 'python', name: 'Python analytics', type: py.ok ? 'Python ' + py.version : 'Python', port: null, status: py.ok ? 'running' : 'error',
      error: py.error },
    hardwareService(),
    cpsService(),
    backupService()
  ];
}

router.get('/status', h.wrap(async function (req, res) {
  var dbInfo;
  try { dbInfo = await databaseInfo(); } catch (e) { dbInfo = { ok: false, error: e.message }; }
  var ws = realtime.stats();
  var mem = process.memoryUsage();
  var services = await servicesOf(dbInfo);
  res.json({
    time: new Date().toISOString(),
    mode: 'local / offline',
    host: { hostname: os.hostname(), platform: os.platform() + ' ' + os.release(), arch: os.arch(), cpus: os.cpus().length,
      total_mem: os.totalmem(), free_mem: os.freemem(), uptime_s: Math.round(os.uptime()), lan: lanAddresses() },
    process: { node: process.version, pid: process.pid, uptime_s: Math.round(process.uptime()), rss: mem.rss, heap_used: mem.heapUsed },
    services: services,
    database: dbInfo,
    websocket: ws
  });
}));

function paging(req) {
  return { limit: Math.min(200, Math.max(1, parseInt(req.query.limit || '50', 10))), offset: Math.max(0, parseInt(req.query.offset || '0', 10)) };
}

router.get('/audit', h.wrap(async function (req, res) {
  var where = ['1 = 1'];
  var params = [];
  if (req.query.system) { where.push('system_code = ?'); params.push(req.query.system); }
  if (req.query.username) { where.push('username = ?'); params.push(req.query.username); }
  if (req.query.action) { where.push('action = ?'); params.push(req.query.action); }
  if (req.query.from) { where.push('occurred_at >= ?'); params.push(req.query.from); }
  if (req.query.to) { where.push('occurred_at < ? + INTERVAL 1 DAY'); params.push(req.query.to); }
  var p = paging(req);
  var total = (await db.one('SELECT COUNT(*) AS n FROM audit_log WHERE ' + where.join(' AND '), params)).n;
  var rows = await db.query('SELECT * FROM audit_log WHERE ' + where.join(' AND ') + ' ORDER BY id DESC LIMIT ? OFFSET ?',
    params.concat([p.limit, p.offset]));
  var bySystem = await db.query('SELECT system_code, COUNT(*) AS n FROM audit_log WHERE occurred_at > NOW() - INTERVAL 1 DAY GROUP BY system_code');
  res.json({ total: Number(total), limit: p.limit, offset: p.offset, rows: rows, last_24h: bySystem });
}));

router.get('/logins', h.wrap(async function (req, res) {
  var policy = await settings.security();
  var where = ['1 = 1'];
  var params = [];
  if (req.query.username) { where.push('username = ?'); params.push(req.query.username); }
  if (req.query.success === '0' || req.query.success === '1') { where.push('success = ?'); params.push(Number(req.query.success)); }
  var p = paging(req);
  var total = (await db.one('SELECT COUNT(*) AS n FROM am_login_history WHERE ' + where.join(' AND '), params)).n;
  var rows = await db.query('SELECT * FROM am_login_history WHERE ' + where.join(' AND ') + ' ORDER BY id DESC LIMIT ? OFFSET ?',
    params.concat([p.limit, p.offset]));
  var today = await db.one('SELECT SUM(success = 1) AS ok, SUM(success = 0) AS failed FROM am_login_history WHERE occurred_at >= CURDATE()');
  var locked = await db.query('SELECT username, COUNT(*) AS failures, MAX(occurred_at) AS last_failure FROM am_login_history h ' +
    'WHERE success = 0 AND occurred_at > NOW() - INTERVAL ? MINUTE AND occurred_at > COALESCE((SELECT MAX(occurred_at) FROM am_login_history s ' +
    "WHERE s.username = h.username AND s.success = 1), '1970-01-01') GROUP BY username HAVING COUNT(*) >= ?",
  [policy.lockoutMinutes, policy.maxFailedLogins]);
  res.json({ total: Number(total), limit: p.limit, offset: p.offset, rows: rows,
    today: { ok: Number(today.ok) || 0, failed: Number(today.failed) || 0 }, locked: locked, policy: policy });
}));


router.get('/realtime', function (req, res) { res.json(realtime.stats()); });

// statements slower than the threshold since the server started, grouped by SQL text (core/db.js)
router.get('/slow-queries', function (req, res) { res.json(require('../core/db').slowQueries()); });

// the AI inference log (core/inferenceLog.js): runs by engine and task over ?days= (7), and the latest ?limit= (100) runs
router.get('/inference-log', h.wrap(async function (req, res) {
  res.json(await require('../core/inferenceLog').summary(req.query.days, req.query.limit));
}));

// ------------------------------------------------------------------ internal domain events and table ownership (SAD 6.3, 7.3)
router.get('/events', h.wrap(async function (req, res) {
  var events = require('../core/events');
  var st = await events.status();
  st.recent = await db.query('SELECT e.id, e.type, e.source, e.ref_id, e.created_at, u.username, ' +
    '(SELECT COUNT(*) FROM sys_event_deliveries d WHERE d.event_id = e.id AND d.delivered_at IS NOT NULL) AS delivered ' +
    'FROM sys_events e LEFT JOIN users u ON u.id = e.user_id ORDER BY e.id DESC LIMIT 50');
  st.by_type = db.num(await db.query('SELECT type, COUNT(*) AS n, MAX(created_at) AS last_at FROM sys_events GROUP BY type ORDER BY type'), ['n']);
  res.json(st);
}));
router.get('/ownership', function (req, res) {
  var own = require('../core/ownership');
  res.json({ owners: Object.keys(own.OWNERS).map(function (m) { return { module: m, tables: own.OWNERS[m].split(/\s+/) }; }), links: own.LINKS });
});

// ------------------------------------------------------------------ API statistics (mock-up "API & WebSocket")
router.get('/api-stats', function (req, res) {
  res.json({ api: require('../core/apiStats').stats(), realtime: realtime.stats() });
});

// ------------------------------------------------------------------ security & users overview (mock-up "Security & Users")
router.get('/security', h.wrap(async function (req, res) {
  var menus = require('../core/menus').MENUS;
  var policy = await settings.security();
  var users = await db.one('SELECT COUNT(*) AS total, SUM(active = 1) AS active, SUM(active = 1 AND approved = 0) AS unapproved, ' +
    'SUM(active = 1 AND last_login_at > NOW() - INTERVAL 30 DAY) AS recent FROM users');
  // tokens are signed and not stored, so open sessions are estimated: users whose last successful sign-in is younger than the session lifetime
  var sessions = await db.query('SELECT u.username, u.full_name, u.role, MAX(l.occurred_at) AS signed_in, MAX(l.ip) AS ip FROM am_login_history l JOIN users u ON u.id = l.user_id ' +
    'WHERE l.success = 1 AND l.occurred_at > NOW() - INTERVAL ? HOUR GROUP BY u.id, u.username, u.full_name, u.role ORDER BY signed_in DESC LIMIT 100', [policy.sessionHours]);
  var logins = await db.one('SELECT SUM(success = 1) AS ok, SUM(success = 0) AS failed FROM am_login_history WHERE occurred_at > NOW() - INTERVAL 1 DAY');
  var failures = await db.query('SELECT username, COUNT(*) AS failures, MAX(occurred_at) AS last_failure, MAX(ip) AS ip FROM am_login_history ' +
    'WHERE success = 0 AND occurred_at > NOW() - INTERVAL 7 DAY GROUP BY username ORDER BY failures DESC LIMIT 20');
  var roles = await db.query("SELECT r.id, r.code, r.name, r.status, (SELECT COUNT(*) FROM am_user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role_id = r.id AND u.active = 1) AS users " +
    'FROM am_roles r ORDER BY r.id');
  var grants = await db.query('SELECT role_id, menu_key FROM am_role_permissions');
  var byRole = {};
  grants.forEach(function (g) { (byRole[g.role_id] = byRole[g.role_id] || []).push(g.menu_key); });
  res.json({
    policy: policy,
    users: { total: Number(users.total), active: Number(users.active || 0), unapproved: Number(users.unapproved || 0), recent: Number(users.recent || 0) },
    sessions: sessions,
    logins_24h: { ok: Number(logins.ok || 0), failed: Number(logins.failed || 0) },
    failures: failures.map(function (f) { return { username: f.username, failures: Number(f.failures), last_failure: f.last_failure, ip: f.ip, locked: Number(f.failures) >= policy.maxFailedLogins }; }),
    menus: menus,
    roles: roles.map(function (r) { return { id: r.id, code: r.code, name: r.name, status: r.status, users: Number(r.users), permissions: r.code === 'ADMIN' ? ['*'] : byRole[r.id] || [] }; })
  });
}));

// ------------------------------------------------------------------ system settings (mock-up "System Settings")
var SYS_SETTINGS = [
  { key: 'farm_name', label: 'Farm / organisation name', type: 'text' },
  { key: 'meters_per_unit', label: 'Map scale (metres per photo pixel)', type: 'num', min: 0.01, max: 100 },
  { key: 'map_origin_lat', label: 'Photo top-left latitude (GeoJSON, optional)', type: 'num', min: -90, max: 90, optional: true },
  { key: 'map_origin_lon', label: 'Photo top-left longitude (GeoJSON, optional)', type: 'num', min: -180, max: 180, optional: true },
  { key: 'backup.retention_days', label: 'Keep backups (days)', type: 'num', min: 1, max: 3650 },
  { key: 'backup.keep_min', label: 'Always keep at least (backups)', type: 'num', min: 1, max: 100 },
  { key: 'security.session_hours', label: 'Session lifetime (hours)', type: 'num', min: 1, max: 72 },
  { key: 'security.max_failed_logins', label: 'Lock after failed sign-ins', type: 'num', min: 3, max: 20 },
  { key: 'security.lockout_minutes', label: 'Lockout (minutes)', type: 'num', min: 1, max: 1440 },
  { key: 'security.password_min_length', label: 'Minimum password length', type: 'num', min: 4, max: 32 }
];

router.get('/settings', h.wrap(async function (req, res) {
  var all = await settings.all();
  res.json({ editable: req.user.role === 'admin', items: SYS_SETTINGS.map(function (s) { return Object.assign({ value: all[s.key] === undefined ? null : all[s.key] }, s); }) });
}));

router.put('/settings', h.wrap(async function (req, res) {
  if (req.user.role !== 'admin') throw h.fail(403, 'Only an administrator can change the system settings');
  var b = req.body || {};
  var out = {};
  SYS_SETTINGS.forEach(function (s) {
    if (b[s.key] === undefined) return;
    var v = String(b[s.key]).trim();
    if (s.type === 'num') {
      if (v === '' && s.optional) { out[s.key] = ''; return; }
      var x = Number(v);
      if (v === '' || !isFinite(x) || x < s.min || x > s.max) throw h.fail(400, s.label + ' must be between ' + s.min + ' and ' + s.max);
    } else if (!v || v.length > 80) throw h.fail(400, s.label + ' is required (at most 80 characters)');
    out[s.key] = v;
  });
  await settings.set(out);
  res.json({ saved: Object.keys(out) });
}));


// the light-theme screens of the server console: dashboard overview and logs
router.use(require('./serverScreens')({ databaseInfo: databaseInfo, services: servicesOf, lanAddresses: lanAddresses }));

module.exports = router;
module.exports.pythonVersion = pythonVersion;
