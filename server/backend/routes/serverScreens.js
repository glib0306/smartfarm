// Server console screens (the light-theme mock-ups "Server Dashboard" and "Logs & Audit"), under /api/system with the
// 'system' menu key:
//   GET /overview   server state for the dashboard: CPU, memory and disk use, services, database, LAN, clients of the
//                   apps over WebSocket, devices and ACS controllers, requests per minute by system, recent events and
//                   the warnings and errors of today
//   GET /logs       the four logs of the server - operation audit (audit_log), sign-ins (am_login_history), device
//                   communication (iot_comm_log) and ACS events (acs_events) - counted, by level, by hour or day, and the
//                   latest records; filters: hours (24, 168, 720), level, source, user
// Everything is read from the running server and the database.
var os = require('os');
var db = require('../core/db');
var h = require('../core/http');
var config = require('../core/config');
var realtime = require('../realtime');
var apiStats = require('../core/apiStats');

// CPU use of the host: sampled every 5 s from the processor times (os.loadavg is always 0 on Windows)
function cpuTimes() {
  var total = 0;
  var idle = 0;
  os.cpus().forEach(function (c) { Object.keys(c.times).forEach(function (k) { total += c.times[k]; }); idle += c.times.idle; });
  return { total: total, idle: idle };
}
var cpuPrev = cpuTimes();
var cpuPct = null;
var cpuTimer = setInterval(function () {
  var now = cpuTimes();
  var dt = now.total - cpuPrev.total;
  if (dt > 0) cpuPct = Math.round(1000 * (1 - (now.idle - cpuPrev.idle) / dt)) / 10;
  cpuPrev = now;
}, 5000);
if (cpuTimer.unref) cpuTimer.unref();

var r1 = function (v) { return Math.round(v * 10) / 10; };
var two = function (n) { return (n < 10 ? '0' : '') + n; };
function stamp(d) {
  if (!d) return null;
  var x = d instanceof Date ? d : new Date(d);
  if (isNaN(x.getTime())) return String(d);
  return x.getFullYear() + '-' + two(x.getMonth() + 1) + '-' + two(x.getDate()) + ' ' + two(x.getHours()) + ':' + two(x.getMinutes()) + ':' + two(x.getSeconds());
}

// the four logs as one list: time, source, module, user, level, message
var LOG_SQL =
  "SELECT a.occurred_at AS at, 'operation' AS source, a.system_code AS module, a.username AS user, " +
  "CASE WHEN a.status_code >= 500 THEN 'error' WHEN a.status_code >= 400 THEN 'warning' ELSE 'info' END AS level, " +
  "CONCAT(a.action, ' ', a.path, ' (', a.status_code, ')') AS message FROM audit_log a " +
  "UNION ALL SELECT l.occurred_at, 'access', 'Auth', l.username, IF(l.success = 1, 'notice', 'warning'), " +
  "IF(l.success = 1, CONCAT('Signed in from ', IFNULL(l.ip, 'unknown address')), CONCAT('Sign-in failed', IFNULL(CONCAT(': ', l.reason), ''))) FROM am_login_history l " +
  "UNION ALL SELECT c.at, 'device', 'Device', u.username, " +
  "CASE WHEN c.event IN ('offline', 'late') THEN 'warning' WHEN c.event LIKE '%fail%' OR c.event = 'error' THEN 'error' ELSE 'info' END, " +
  "CONCAT(IFNULL(d.device_no, CONCAT('device ', c.device_id)), ' ', c.event, IFNULL(CONCAT(': ', c.detail), '')) " +
  'FROM iot_comm_log c LEFT JOIN iot_devices d ON d.id = c.device_id LEFT JOIN users u ON u.id = c.user_id ' +
  "UNION ALL SELECT e.at, 'acs', 'ACS', u.username, " +
  "CASE e.severity WHEN 'critical' THEN 'critical' WHEN 'serious' THEN 'error' WHEN 'warning' THEN 'warning' ELSE 'info' END, " +
  "CONCAT(IFNULL(CONCAT(k.code, ': '), ''), e.message) FROM acs_events e LEFT JOIN acs_controllers k ON k.id = e.controller_id LEFT JOIN users u ON u.id = e.user_id";

var SOURCES = [
  { key: 'operation', label: 'Operation audit' }, { key: 'access', label: 'Access (sign-ins)' },
  { key: 'device', label: 'Device communication' }, { key: 'acs', label: 'ACS events' }
];
var LEVELS = ['info', 'notice', 'warning', 'error', 'critical'];

module.exports = function (helpers) {
  var router = require('express').Router();

  router.get('/overview', h.wrap(async function (req, res) {
    var dbInfo;
    try { dbInfo = await helpers.databaseInfo(); } catch (e) { dbInfo = { ok: false, error: e.message }; }
    var services = await helpers.services(dbInfo);
    var ws = realtime.stats();
    var api = apiStats.stats();
    var backup = require('../backup');
    var drives = await backup.drives();
    var drive = (/^([a-z]):/i.exec(process.cwd()) || [])[1];
    var disk = drives.filter(function (d) { return drive && d.drive.toUpperCase() === drive.toUpperCase() + ':'; })[0] || null;

    var ids = ws.clients.map(function (c) { return c.user_id; }).filter(Boolean);
    var users = ids.length ? await db.query('SELECT id, username, full_name FROM users WHERE id IN (?)', [ids]) : [];
    var byId = {};
    users.forEach(function (u) { byId[u.id] = u; });
    var byApp = { erp: 0, mes: 0, cps: 0, server: 0, other: 0 };
    ws.clients.forEach(function (c) { byApp[c.app] = (byApp[c.app] || 0) + 1; });

    var dev = await db.one("SELECT COUNT(*) AS total, SUM(comm_state = 'online') AS online, SUM(comm_state = 'offline') AS offline FROM iot_devices WHERE status <> 'retired'");
    var ctl = await db.one("SELECT COUNT(*) AS n, SUM(comm_state = 'online') AS online FROM acs_controllers");
    var events = await db.query('SELECT * FROM (' + LOG_SQL + ') x ORDER BY at DESC LIMIT 8');
    var today = await db.query('SELECT level, COUNT(*) AS n FROM (' + LOG_SQL + ') x WHERE at >= CURDATE() GROUP BY level');
    var lv = {};
    today.forEach(function (t) { lv[t.level] = Number(t.n); });

    var mem = process.memoryUsage();
    res.json({
      time: stamp(new Date()),
      mode: 'local / offline',
      host: {
        hostname: os.hostname(), platform: os.platform() + ' ' + os.release(), cpus: os.cpus().length, cpu_pct: cpuPct,
        mem_total: os.totalmem(), mem_used: os.totalmem() - os.freemem(), mem_pct: r1(100 * (1 - os.freemem() / os.totalmem())),
        disk: disk && disk.size ? { drive: disk.drive, size: disk.size, free: disk.free, used_pct: r1(100 * (1 - disk.free / disk.size)) } : null,
        lan: helpers.lanAddresses(), port: config.port
      },
      process: { node: process.version, pid: process.pid, uptime_s: Math.round(process.uptime()), rss: mem.rss, heap_used: mem.heapUsed },
      services: services,
      database: { ok: dbInfo.ok, error: dbInfo.error, name: config.db.database, host: config.db.host, port: config.db.port, version: dbInfo.version,
        tables: dbInfo.tables, rows: dbInfo.rows_estimate, bytes: dbInfo.bytes, pool: dbInfo.pool, ping_ms: dbInfo.ping_ms },
      clients: {
        total: ws.active_connections, by_app: byApp,
        list: ws.clients.map(function (c) {
          var u = byId[c.user_id] || {};
          return { app: c.app, username: u.username || null, full_name: u.full_name || null, ip: c.ip, connected_at: stamp(c.connected_at) };
        })
      },
      devices: { total: Number(dev.total) || 0, online: Number(dev.online) || 0, offline: Number(dev.offline) || 0,
        controllers: Number(ctl.n) || 0, controllers_online: Number(ctl.online) || 0 },
      api: { since: stamp(api.since), requests: api.requests, server_errors: api.server_errors, avg_ms: api.avg_ms, systems: api.systems,
        per_minute: api.per_minute.slice(-30).map(function (m) { return { t: stamp(m.t).slice(11, 16), ERP: m.ERP, MES: m.MES, CPS: m.CPS, System: m.System }; }) },
      events: events.map(function (e) { return { at: stamp(e.at), source: e.source, module: e.module, user: e.user, level: e.level, message: e.message }; }),
      today: { errors: (lv.error || 0) + (lv.critical || 0), warnings: lv.warning || 0, info: (lv.info || 0) + (lv.notice || 0) }
    });
  }));

  router.get('/logs', h.wrap(async function (req, res) {
    var hours = [24, 168, 720].indexOf(Number(req.query.hours)) >= 0 ? Number(req.query.hours) : 24;
    var where = ['at > NOW() - INTERVAL ? HOUR'];
    var params = [hours];
    if (LEVELS.indexOf(req.query.level) >= 0) { where.push('level = ?'); params.push(req.query.level); }
    if (SOURCES.some(function (s) { return s.key === req.query.source; })) { where.push('source = ?'); params.push(req.query.source); }
    if (req.query.user) { where.push('user = ?'); params.push(String(req.query.user)); }
    var w = ' WHERE ' + where.join(' AND ');

    var totals = await db.query('SELECT source, COUNT(*) AS n FROM (' + LOG_SQL + ') x GROUP BY source');
    var levels = await db.query('SELECT level, COUNT(*) AS n FROM (' + LOG_SQL + ') x' + w + ' GROUP BY level', params);
    var fmt = hours === 24 ? '%Y-%m-%d %H:00' : '%Y-%m-%d';
    var trend = await db.query('SELECT DATE_FORMAT(at, ?) AS b, source, COUNT(*) AS n FROM (' + LOG_SQL + ') x' + w + ' GROUP BY b, source', [fmt].concat(params));
    var rows = await db.query('SELECT * FROM (' + LOG_SQL + ') x' + w + ' ORDER BY at DESC LIMIT 100', params);
    var users = await db.query('SELECT DISTINCT user FROM (' + LOG_SQL + ') x WHERE user IS NOT NULL AND at > NOW() - INTERVAL 30 DAY ORDER BY user');

    // buckets of the period: 24 hours, or days
    var buckets = [];
    var now = new Date();
    if (hours === 24) {
      for (var i = 23; i >= 0; i--) {
        var t = new Date(now.getTime() - i * 3600000);
        buckets.push(t.getFullYear() + '-' + two(t.getMonth() + 1) + '-' + two(t.getDate()) + ' ' + two(t.getHours()) + ':00');
      }
    } else {
      for (var j = hours / 24 - 1; j >= 0; j--) {
        var d = new Date(now.getTime() - j * 86400000);
        buckets.push(d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()));
      }
    }
    var cell = {};
    trend.forEach(function (t) { cell[t.b + '|' + t.source] = Number(t.n); });
    var tot = {};
    totals.forEach(function (t) { tot[t.source] = Number(t.n); });
    var lv = {};
    levels.forEach(function (l) { lv[l.level] = Number(l.n); });
    var inPeriod = LEVELS.reduce(function (a, k) { return a + (lv[k] || 0); }, 0);

    res.json({
      hours: hours,
      sources: SOURCES.map(function (s) { return { key: s.key, label: s.label, records: tot[s.key] || 0 }; }),
      total: SOURCES.reduce(function (a, s) { return a + (tot[s.key] || 0); }, 0),
      levels: LEVELS.map(function (k) { return { level: k, records: lv[k] || 0, pct: inPeriod ? r1(100 * (lv[k] || 0) / inPeriod) : 0 }; }),
      in_period: inPeriod,
      trend: { labels: buckets.map(function (b) { return hours === 24 ? b.slice(11, 16) : b.slice(5); }),
        series: SOURCES.map(function (s) { return { key: s.key, label: s.label, values: buckets.map(function (b) { return cell[b + '|' + s.key] || 0; }) }; }) },
      records: rows.map(function (e) { return { at: stamp(e.at), source: e.source, module: e.module, user: e.user, level: e.level, message: e.message }; }),
      users: users.map(function (u) { return u.user; })
    });
  }));

  return router;
};
