// Notifications (the bell of every app), read from the database, so they are the same in the four apps, survive a restart
// and show only what the user may see:
//  - alarms that still need someone: CPS sensor alarms that are open or acknowledged (cps_alarms), unacknowledged serious
//    and critical ACS events of the last 7 days (acs_events), devices in service that are offline (iot_devices), failed
//    backups and backup checks of the last 7 days (sys_backups), accounts locked in the last 24 h (am_login_history);
//  - the latest farm events of the domain-event log (sys_events), of the systems the user can open.
// The WebSocket only says "something changed"; the screens read this list again.
var db = require('./db');
var auth = require('./auth');
var MENUS = require('./menus').MENUS;

var SEVERITY_RANK = { critical: 0, serious: 1, error: 1, warning: 2, info: 3 };

/** the systems (ERP, MES, CPS, SYS) of which the user holds at least one permission */
function systemsOf(user) {
  var out = {};
  MENUS.forEach(function (m) { if (auth.can(user, m.key)) out[m.system] = true; });
  if (auth.can(user, 'cps')) out.CPS = true;
  return out;
}

var SOURCE_SYSTEM = { erp: 'ERP', mes: 'MES', cps: 'CPS', hardware: 'SYS', platform: 'SYS', backup: 'SYS' };

/** a line for an event of the log: its own text, else what it is about */
function eventText(type, p) {
  if (p.text) return String(p.text);
  if (type === 'cps.recommendation.decided') return 'Recommendation ' + (p.rec_no || p.id) + ' ' + p.status + (p.title ? ': ' + p.title : '');
  if (type === 'cps.recommendations.refreshed') return 'Recommendations refreshed: ' + (p.created || 0) + ' new, ' + (p.expired || 0) + ' expired';
  if (type === 'mes.actuals.reported') return 'Actual results ' + p.from + ' .. ' + p.to + ' reported to ERP' + (p.kpi ? ' (' + p.kpi.fulfilment_pct + ' % fulfilled)' : '');
  if (type === 'cps.prediction.run') return 'Yield predictions recalculated';
  if (type === 'cps.simulation.recorded') return 'Simulation recorded' + (p.title ? ': ' + p.title : '');
  return type.split('.').slice(1).join(' ').replace(/_/g, ' ');
}

async function list(user, opts) {
  opts = opts || {};
  var sys = systemsOf(user);
  var alarms = [];

  if (auth.can(user, 'cps')) {
    (await db.query("SELECT a.id, a.category, a.severity, a.message, a.status, a.raised_at, a.last_at, a.occurrences, s.sensor_no FROM cps_alarms a " +
      "LEFT JOIN cps_sensors s ON s.id = a.sensor_id WHERE a.status IN ('open', 'acknowledged') ORDER BY a.last_at DESC LIMIT 50")).forEach(function (a) {
      alarms.push({ key: 'cps:' + a.id, source: 'CPS', kind: a.category, severity: a.severity, text: a.message, at: a.last_at || a.raised_at,
        state: a.status, count: a.occurrences, app: 'cps', ack: a.status === 'open' && auth.can(user, 'cps_sensors') ? '/cps/alarms/' + a.id + '/ack' : null });
    });
  }
  if (['acs', 'acs_control', 'acs_admin'].some(function (k) { return auth.can(user, k); })) {
    (await db.query("SELECT e.id, e.category, e.severity, e.message, e.at, c.code FROM acs_events e LEFT JOIN acs_controllers c ON c.id = e.controller_id " +
      "WHERE e.severity IN ('critical', 'serious') AND e.ack_at IS NULL AND e.at > NOW() - INTERVAL 7 DAY ORDER BY e.at DESC LIMIT 30")).forEach(function (e) {
      alarms.push({ key: 'acs:' + e.id, source: 'ACS', kind: e.category, severity: e.severity, text: e.message, at: e.at, state: 'open', app: 'server',
        ack: auth.can(user, 'acs_control') ? '/hw/acs/events/' + e.id + '/ack' : null });
    });
  }
  if (['hw_devices', 'acs', 'system'].some(function (k) { return auth.can(user, k); })) {
    (await db.query("SELECT id, device_no, name, last_seen_at FROM iot_devices WHERE status = 'active' AND comm_state = 'offline' ORDER BY last_seen_at DESC")).forEach(function (d) {
      alarms.push({ key: 'dev:' + d.id, source: 'Devices', kind: 'offline', severity: 'warning', state: 'open', app: 'server', ack: null,
        text: d.device_no + ' · ' + d.name + ' is offline' + (d.last_seen_at ? ' (last seen ' + String(d.last_seen_at).slice(0, 16) + ')' : ''), at: d.last_seen_at });
    });
  }
  if (['backup', 'restore', 'system'].some(function (k) { return auth.can(user, k); })) {
    (await db.query("SELECT id, backup_no, kind, status, verify_status, error, verify_note, started_at, verified_at FROM sys_backups " +
      "WHERE status <> 'deleted' AND (status = 'failed' OR verify_status = 'failed') AND COALESCE(verified_at, started_at) > NOW() - INTERVAL 7 DAY ORDER BY id DESC LIMIT 10")).forEach(function (b) {
      var failedRun = b.status === 'failed';
      alarms.push({ key: 'bk:' + b.id, source: 'Backup', kind: failedRun ? 'backup' : 'verification', severity: 'serious', state: 'open', app: 'server', ack: null,
        text: b.backup_no + ' (' + b.kind + ') ' + (failedRun ? 'failed: ' + (b.error || 'see the backup log') : 'did not pass its check: ' + (b.verify_note || 'see the backup log')),
        at: failedRun ? b.started_at : b.verified_at });
    });
  }
  if (auth.can(user, 'erp_am') || auth.can(user, 'system')) {
    // one alarm for all lockouts of the last 24 hours (a burst of guessed names must not fill the bell); a warning while one is in force
    var lockMin = (await require('./settings').security()).lockoutMinutes;
    var locks = await db.query("SELECT username, MAX(occurred_at) AS at, COUNT(*) AS n, MAX(occurred_at) > NOW() - INTERVAL ? MINUTE AS active FROM am_login_history " +
      "WHERE success = 0 AND reason LIKE 'locked%' AND occurred_at > NOW() - INTERVAL 1 DAY GROUP BY username ORDER BY at DESC", [lockMin]);
    if (locks.length) {
      var active = locks.filter(function (l) { return Number(l.active) === 1; }).length;
      var names = locks.slice(0, 3).map(function (l) { return l.username; }).join(', ') + (locks.length > 3 ? ' and ' + (locks.length - 3) + ' more' : '');
      alarms.push({ key: 'lock:24h', source: 'Security', kind: 'lockout', severity: active ? 'warning' : 'info', state: 'open', app: 'erp', ack: null, at: locks[0].at,
        text: locks.length + ' account' + (locks.length > 1 ? 's' : '') + ' locked after repeated failed sign-ins in the last 24 h: ' + names +
          (active ? ' (' + active + ' still locked)' : ' (all unlocked again)') });
    }
  }
  alarms.sort(function (a, b) {
    return (SEVERITY_RANK[a.severity] === undefined ? 3 : SEVERITY_RANK[a.severity]) - (SEVERITY_RANK[b.severity] === undefined ? 3 : SEVERITY_RANK[b.severity]) ||
      (String(b.at) > String(a.at) ? 1 : String(b.at) < String(a.at) ? -1 : 0);
  });

  var systems = Object.keys(SOURCE_SYSTEM).filter(function (s) { return sys[SOURCE_SYSTEM[s]]; });
  var events = [];
  if (systems.length) {
    var rows = await db.query('SELECT e.id, e.type, e.source, e.payload, e.created_at, u.full_name FROM sys_events e LEFT JOIN users u ON u.id = e.user_id ' +
      'WHERE e.source IN (?) ORDER BY e.id DESC LIMIT ?', [systems, Math.max(1, Math.min(100, Number(opts.limit) || 30))]);
    events = rows.map(function (e) {
      var p = {};
      try { p = JSON.parse(e.payload || '{}') || {}; } catch (x) { p = {}; }
      return { id: e.id, source: String(e.source || '').toUpperCase(), type: e.type, text: eventText(e.type, p), at: e.created_at, by: e.full_name || null };
    });
  }
  return { alarms: alarms, events: events, counts: { alarms: alarms.length, open: alarms.filter(function (a) { return a.state === 'open' && a.severity !== 'info'; }).length,
    critical: alarms.filter(function (a) { return a.severity === 'critical' || a.severity === 'serious' || a.severity === 'error'; }).length } };
}

module.exports = { list: list, eventText: eventText };
