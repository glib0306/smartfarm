// Internal domain events (SAD 6.3, 12): a module announces what has happened; other modules subscribe to it.
// The emitter does not know its subscribers, so MES no longer calls into ERP code and does not write ERP tables.
//
//   emit(q, type, payload, meta)   inside the writer's transaction (q from db.transaction, or db.query outside one):
//     1. records the event in sys_events (the outbox) with the same connection, so it exists only if the change commits;
//     2. runs the transactional subscribers with q, in the order they subscribed; what they return (arrays of warnings)
//        comes back to the emitter, and a subscriber that throws rolls the whole change back.
//   on(type, name, fn(q, event))   transactional subscriber: same transaction, same outcome.
//   after(type, name, fn(event))   subscriber run after commit by the dispatcher, at least once: a delivery is recorded per
//                                   event and subscriber in sys_event_deliveries, and a failure is retried (5 tries, back-off).
//   live(fn(event))                every event, once, right after its commit; in memory, no retry (core/eventsLive.js feeds
//                                   the WebSocket channels with it). An event whose transaction rolls back is never seen.
//
// Event types are "<module>.<thing>.<what happened>", for example mes.order.completed.
var db = require('./db');

var MODULES = ['erp', 'mes', 'cps', 'hardware', 'backup', 'platform'];
var MAX_TRIES = 5;
var POLL_MS = 5000;

var inTx = {};   // type -> [{ name, fn }]
var later = {};  // type -> [{ name, fn }]
var names = {};
var timer = null;
var running = null;
var again = false;
var watchers = [];
var KEEP_DAYS = 30;
var stats = { emitted: 0, delivered: 0, failed: 0, last_error: null };

function check(type, name) {
  if (!/^[a-z]+\.[a-z_]+\.[a-z_]+$/.test(type) || MODULES.indexOf(type.split('.')[0]) < 0) throw new Error('events: bad event type ' + type);
  if (!/^[a-z]+\.[a-z_.-]+$/.test(name || '')) throw new Error('events: a subscriber needs a name "<module>.<what>"');
  if (names[name + '@' + type]) throw new Error('events: ' + name + ' already subscribes to ' + type);
  names[name + '@' + type] = true;
}

function on(type, name, fn) { check(type, name); (inTx[type] = inTx[type] || []).push({ name: name, fn: fn }); }
function after(type, name, fn) { check(type, name); (later[type] = later[type] || []).push({ name: name, fn: fn }); }
function live(fn) { watchers.push(fn); }

function tell(ev) {
  watchers.forEach(function (fn) {
    try { fn(ev); } catch (e) { stats.last_error = 'live: ' + e.message; console.error('Live event watcher failed on ' + ev.type + ': ' + e.message); }
  });
}

/** Records the event and runs the transactional subscribers. Returns { id, results: [...] }. */
async function emit(q, type, payload, meta) {
  if (!/^[a-z]+\.[a-z_]+\.[a-z_]+$/.test(type)) throw new Error('events: bad event type ' + type);
  meta = meta || {};
  var r = await q('INSERT INTO sys_events (type, source, ref_id, payload, user_id, created_at) VALUES (?, ?, ?, ?, ?, NOW(3))',
    [type, type.split('.')[0], meta.ref_id === undefined ? null : meta.ref_id, JSON.stringify(payload === undefined ? null : payload), meta.user_id || null]);
  stats.emitted++;
  var ev = { id: r.insertId, type: type, payload: payload, user_id: meta.user_id || null, ref_id: meta.ref_id === undefined ? null : meta.ref_id, created_at: new Date() };
  var results = [];
  var subs = inTx[type] || [];
  for (var i = 0; i < subs.length; i++) {
    var out = await subs[i].fn(q, ev);
    if (out !== undefined) results.push(out);
  }
  var committed = function () { if (later[type]) kick(); if (watchers.length) tell(ev); };
  if (typeof q.onCommit === 'function') q.onCommit(committed); // in a transaction: once it commits
  else committed();                                          // db.query: already committed
  return { id: ev.id, results: results };
}

/** The warnings the transactional subscribers returned, as one list */
function warnings(res) {
  var out = [];
  (res && res.results || []).forEach(function (x) { if (Array.isArray(x)) out = out.concat(x); });
  return out;
}

// ----- dispatcher for the after-commit subscribers

function kick() {
  if (running) { again = true; return; }
  setTimeout(function () { dispatch().catch(function (e) { stats.last_error = e.message; }); }, 25);
}

async function deliverOne(sub, row) {
  var ev = { id: row.id, type: row.type, payload: row.payload ? JSON.parse(row.payload) : null, user_id: row.user_id, ref_id: row.ref_id, created_at: row.created_at };
  try {
    await sub.fn(ev);
    await db.query('INSERT INTO sys_event_deliveries (event_id, subscriber, attempts, delivered_at, last_error, next_at) VALUES (?, ?, 1, NOW(3), NULL, NULL) ' +
      'ON DUPLICATE KEY UPDATE attempts = attempts + 1, delivered_at = NOW(3), last_error = NULL, next_at = NULL', [row.id, sub.name]);
    stats.delivered++;
  } catch (e) {
    stats.failed++;
    stats.last_error = sub.name + ': ' + e.message;
    var tries = (row.attempts || 0) + 1;
    await db.query('INSERT INTO sys_event_deliveries (event_id, subscriber, attempts, delivered_at, last_error, next_at) VALUES (?, ?, 1, NULL, ?, NOW() + INTERVAL ? SECOND) ' +
      'ON DUPLICATE KEY UPDATE attempts = attempts + 1, last_error = VALUES(last_error), next_at = VALUES(next_at)',
    [row.id, sub.name, String(e.message).slice(0, 255), Math.pow(4, tries)]);
    console.error('Event ' + row.type + ' #' + row.id + ' -> ' + sub.name + ' failed (try ' + tries + ' of ' + MAX_TRIES + '): ' + e.message);
  }
}

/** Delivers every pending event to the after-commit subscribers. Resolves with the number delivered. */
function dispatch() {
  if (running) { again = true; return running; }
  running = (async function () {
    var n = 0;
    do {
      again = false;
      var types = Object.keys(later);
      for (var t = 0; t < types.length; t++) {
        for (var s = 0; s < later[types[t]].length; s++) {
          var sub = later[types[t]][s];
          var rows = await db.query('SELECT e.id, e.type, e.payload, e.user_id, e.ref_id, e.created_at, d.attempts FROM sys_events e ' +
            'LEFT JOIN sys_event_deliveries d ON d.event_id = e.id AND d.subscriber = ? ' +
            'WHERE e.type = ? AND e.created_at > NOW() - INTERVAL 7 DAY AND (d.event_id IS NULL OR (d.delivered_at IS NULL AND d.attempts < ? AND d.next_at <= NOW())) ' +
            'ORDER BY e.id LIMIT 200', [sub.name, types[t], MAX_TRIES]);
          for (var i = 0; i < rows.length; i++) { await deliverOne(sub, rows[i]); n++; }
        }
      }
    } while (again);
    return n;
  })();
  return running.then(function (n) { running = null; return n; }, function (e) { running = null; throw e; });
}

/** Starts the dispatcher: delivers what is pending (after a restart too), then polls for retries. */
function start() {
  if (timer) return;
  timer = setInterval(function () { if (Object.keys(later).length) dispatch().catch(function (e) { stats.last_error = e.message; }); }, POLL_MS);
  if (timer.unref) timer.unref();
  prune().catch(function (e) { stats.last_error = e.message; });
  var daily = setInterval(function () { prune().catch(function (e) { stats.last_error = e.message; }); }, 24 * 3600 * 1000);
  if (daily.unref) daily.unref();
  kick();
}

/** Deletes events older than 30 days (their deliveries go with them) */
async function prune() {
  var r = await db.query('DELETE FROM sys_events WHERE created_at < NOW() - INTERVAL ? DAY', [KEEP_DAYS]);
  return r.affectedRows;
}
function stop() { if (timer) clearInterval(timer); timer = null; }

/** Subscribers and delivery figures, for the server console */
async function status() {
  var subs = [];
  Object.keys(inTx).forEach(function (t) { inTx[t].forEach(function (s) { subs.push({ type: t, name: s.name, mode: 'transaction' }); }); });
  Object.keys(later).forEach(function (t) { later[t].forEach(function (s) { subs.push({ type: t, name: s.name, mode: 'after commit' }); }); });
  var pending = 0;
  var failedRows = [];
  if (Object.keys(later).length) {
    var cnt = 0;
    var types = Object.keys(later);
    for (var i = 0; i < types.length; i++) {
      for (var j = 0; j < later[types[i]].length; j++) {
        var r = await db.query('SELECT COUNT(*) AS n FROM sys_events e LEFT JOIN sys_event_deliveries d ON d.event_id = e.id AND d.subscriber = ? ' +
          'WHERE e.type = ? AND e.created_at > NOW() - INTERVAL 7 DAY AND (d.event_id IS NULL OR (d.delivered_at IS NULL AND d.attempts < ?))', [later[types[i]][j].name, types[i], MAX_TRIES]);
        cnt += Number(r[0].n);
      }
    }
    pending = cnt;
    failedRows = await db.query('SELECT d.event_id, e.type, d.subscriber, d.attempts, d.last_error FROM sys_event_deliveries d JOIN sys_events e ON e.id = d.event_id ' +
      'WHERE d.delivered_at IS NULL AND d.attempts >= ? ORDER BY d.event_id DESC LIMIT 20', [MAX_TRIES]);
  }
  if (watchers.length) subs.push({ type: '*', name: 'live (' + watchers.length + ')', mode: 'live' });
  return { subscribers: subs, pending: pending, given_up: failedRows, since_start: stats };
}

module.exports = { on: on, after: after, live: live, emit: emit, warnings: warnings, dispatch: dispatch, start: start, stop: stop, status: status, prune: prune, MAX_TRIES: MAX_TRIES };
