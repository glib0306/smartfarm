// Recovery objectives (SAD 15): what the farm accepts to lose and how long it accepts to be without the system, set per
// deployment, against what the backups really give.
//
//   RPO (recovery point)  planned:  the longest gap between two scheduled database backups (database or full kind) in a week
//                         current:  the age of the last successful database backup that did not fail its verification
//   RTO (recovery time)   estimate: the time before a restore can start (allowance, a setting) + the time loading the
//                                   database takes, from the latest recovery test or real database restore, scaled to the
//                                   size of the latest backup (rows)
// Each is ok, over (the target is missed) or unknown (nothing to measure yet). watch() raises one alert when an objective
// is missed and one when it is met again; the backup scheduler calls it every minute.
var db = require('../core/db');
var settings = require('../core/settings');
var realtime = require('../realtime');

var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
var WEEK_MIN = 7 * 1440;
var DB_KINDS = ['database', 'full'];

function r1(v) { return v === null || v === undefined ? null : Math.round(v * 10) / 10; }

/** Longest gap in hours between scheduled database backups over a week, or null without any */
function plannedGap(schedules) {
  var times = [];
  schedules.forEach(function (s) {
    if (!Number(s.enabled) || DB_KINDS.indexOf(s.kind) < 0) return;
    var hm = String(s.at_time).split(':');
    var minute = Number(hm[0]) * 60 + Number(hm[1]);
    String(s.days).split(',').forEach(function (d) {
      var i = DAYS.indexOf(d.trim());
      if (i >= 0 && times.indexOf(i * 1440 + minute) < 0) times.push(i * 1440 + minute);
    });
  });
  if (!times.length) return null;
  times.sort(function (a, b) { return a - b; });
  var gap = times[0] + WEEK_MIN - times[times.length - 1];
  for (var i = 1; i < times.length; i++) gap = Math.max(gap, times[i] - times[i - 1]);
  return gap / 60;
}

function seconds(from, to) { return from && to ? Math.max(0, (new Date(to).getTime() - new Date(from).getTime()) / 1000) : null; }

async function targets() {
  return { rpo_h: await settings.num('backup.rpo_target_h', 24), rto_min: await settings.num('backup.rto_target_min', 120),
    allowance_min: await settings.num('backup.rto_allowance_min', 30) };
}

async function evaluate(now) {
  now = now || new Date();
  var t = await targets();
  var schedules = await db.query('SELECT kind, days, at_time, enabled FROM sys_backup_schedules');
  var planned = plannedGap(schedules);
  var last = await db.one("SELECT id, backup_no, started_at, rows_n FROM sys_backups WHERE status = 'success' AND kind IN ('database', 'full') " +
    "AND (verify_status IS NULL OR verify_status <> 'failed') ORDER BY started_at DESC, id DESC LIMIT 1");
  var exposure = last ? (now.getTime() - new Date(last.started_at).getTime()) / 3600000 : null;

  // database load times actually measured: recovery tests and real database restores
  var test = await db.one("SELECT backup_no, verified_at AS at, verify_seconds AS secs, rows_n FROM sys_backups WHERE verify_status = 'restore_ok' " +
    'AND verify_seconds IS NOT NULL ORDER BY verified_at DESC LIMIT 1');
  var rest = await db.one("SELECT b.backup_no, r.finished_at AS at, r.started_at, r.rows_n FROM sys_restores r JOIN sys_backups b ON b.id = r.backup_id " +
    "WHERE r.status = 'success' AND r.scope = 'database' ORDER BY r.finished_at DESC LIMIT 1");
  var measures = [];
  if (test) measures.push({ source: 'recovery test', backup_no: test.backup_no, at: test.at, seconds: Number(test.secs), rows: Number(test.rows_n) || null });
  if (rest) measures.push({ source: 'database restore', backup_no: rest.backup_no, at: rest.at, seconds: seconds(rest.started_at, rest.at), rows: Number(rest.rows_n) || null });
  measures.sort(function (a, b) { return new Date(b.at).getTime() - new Date(a.at).getTime(); });
  var m = measures[0] || null;
  var loadMin = null;
  var scaled = false;
  if (m) {
    loadMin = m.seconds / 60;
    if (last && m.rows && Number(last.rows_n) > m.rows) { loadMin = loadMin * Number(last.rows_n) / m.rows; scaled = true; }
  }
  var rto = loadMin === null ? null : t.allowance_min + loadMin;

  function state(v, target) { return v === null ? 'unknown' : v <= target ? 'ok' : 'over'; }
  var out = {
    targets: t,
    rpo: {
      planned_h: r1(planned), planned_state: planned === null ? 'over' : state(planned, t.rpo_h),
      current_h: r1(exposure), current_state: exposure === null ? 'over' : state(exposure, t.rpo_h),
      last_backup: last ? { backup_no: last.backup_no, started_at: last.started_at } : null
    },
    rto: {
      estimate_min: r1(rto), state: state(rto, t.rto_min), load_min: r1(loadMin), allowance_min: t.allowance_min, scaled_to_rows: scaled ? Number(last.rows_n) : null,
      measured: m, measurements: measures
    }
  };
  var notes = [];
  if (planned === null) notes.push('No enabled schedule backs up the database: there is no recovery point.');
  else if (planned > t.rpo_h) notes.push('The schedules leave up to ' + r1(planned) + ' h between database backups; the target is ' + t.rpo_h + ' h. Back up the database more often.');
  if (exposure === null) notes.push('There is no good database backup yet.');
  else if (exposure > t.rpo_h) notes.push('The last good database backup is ' + r1(exposure) + ' h old; the target is ' + t.rpo_h + ' h.');
  if (rto === null) notes.push('The restore time is not measured yet: run a recovery test.');
  else if (rto > t.rto_min) notes.push('A database restore is estimated at ' + Math.round(rto) + ' min; the target is ' + t.rto_min + ' min.');
  out.notes = notes;
  out.ok = out.rpo.planned_state === 'ok' && out.rpo.current_state === 'ok' && out.rto.state === 'ok';
  return out;
}

// ----- alerts when an objective is missed or met again (in memory: the first check after a start reports a miss once)
var last = {};
function alertOn(key, isOver, text, okText) {
  if (last[key] === isOver) return;
  var first = last[key] === undefined;
  last[key] = isOver;
  if (isOver) realtime.publish('system.alerts', 'backup-objective', { level: 'warning', objective: key, message: text });
  else if (!first) realtime.publish('system.alerts', 'backup-objective', { level: 'info', objective: key, message: okText });
}

async function watch() {
  var o = await evaluate();
  alertOn('rpo', o.rpo.current_state === 'over' || o.rpo.planned_state === 'over',
    'Recovery point objective missed: ' + o.notes.filter(function (n) { return !/restore/i.test(n); }).join(' '),
    'Recovery point objective met again (' + o.targets.rpo_h + ' h)');
  alertOn('rto', o.rto.state === 'over', 'Recovery time objective missed: ' + o.notes.filter(function (n) { return /restore is estimated/.test(n); }).join(' '),
    'Recovery time objective met again (' + o.targets.rto_min + ' min)');
  return o;
}

module.exports = { evaluate: evaluate, watch: watch, plannedGap: plannedGap, targets: targets };
