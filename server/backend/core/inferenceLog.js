// AI inference log (SAD section 17): every run of the Python analytics engine (core/python.js) and every answer of the local
// language model (core/llm.js) gets a row in ai_inference_log: engine, task, time taken, success or the error, bytes in and
// out. The inputs are not kept. Rows older than 90 days are removed now and then. Logging never slows down or fails a run:
// the row is written after the answer, and a database error only counts as a lost row.
var db = require('./db');

var KEEP_DAYS = 90;
var calls = 0;
var lost = 0;

function record(e) {
  var error = e.ok ? null : String(e.error || 'failed').slice(0, 300);
  db.query('INSERT INTO ai_inference_log (finished_at, engine, task, ms, ok, error, in_bytes, out_bytes) VALUES (NOW(3), ?, ?, ?, ?, ?, ?, ?)',
    [e.engine, String(e.task || '?').slice(0, 80), Math.max(0, Math.round(e.ms || 0)), e.ok ? 1 : 0, error, e.in_bytes || 0, e.out_bytes || 0])
    .catch(function () { lost++; });
  if (calls++ % 200 === 0) {
    db.query('DELETE FROM ai_inference_log WHERE finished_at < NOW() - INTERVAL ' + KEEP_DAYS + ' DAY').catch(function () { /* next time */ });
  }
}

/** wraps a promise of one run: records it when it settles and passes the result or the error on */
function track(engine, task, inBytes, promise, outBytes) {
  var t0 = Date.now();
  return promise.then(function (v) {
    record({ engine: engine, task: task, ms: Date.now() - t0, ok: true, in_bytes: inBytes, out_bytes: outBytes ? outBytes(v) : 0 });
    return v;
  }, function (err) {
    record({ engine: engine, task: task, ms: Date.now() - t0, ok: false, error: err && err.message, in_bytes: inBytes });
    throw err;
  });
}

/** runs by engine and task over the last days, and the latest runs */
async function summary(days, limit) {
  days = Math.min(365, Math.max(1, Number(days) || 7));
  limit = Math.min(500, Math.max(1, Number(limit) || 100));
  var tasks = await db.query('SELECT engine, task, COUNT(*) AS runs, SUM(ok = 0) AS failed, ROUND(AVG(ms)) AS avg_ms, MAX(ms) AS max_ms, ' +
    'MAX(finished_at) AS last_at FROM ai_inference_log WHERE finished_at > NOW() - INTERVAL ? DAY GROUP BY engine, task ORDER BY runs DESC', [days]);
  var recent = await db.query('SELECT id, finished_at, engine, task, ms, ok, error, in_bytes, out_bytes FROM ai_inference_log ' +
    'ORDER BY id DESC LIMIT ?', [limit]);
  tasks.forEach(function (t) { ['runs', 'failed', 'avg_ms', 'max_ms'].forEach(function (k) { t[k] = Number(t[k]) || 0; }); });
  return { days: days, keep_days: KEEP_DAYS, tasks: tasks, recent: recent, lost_rows: lost };
}

module.exports = { record: record, track: track, summary: summary, KEEP_DAYS: KEEP_DAYS };
