// MySQL connection pool with promise helpers (mysqljs works with MySQL 5.x and the MariaDB shipped in XAMPP).
var mysql = require('mysql');
var config = require('./config');

// Slow-query log (SAD 17): statements that took longer than slow.ms (500 ms; DB_SLOW_MS), grouped by their SQL text with
// whitespace collapsed. Parameters are not kept (they can hold personal data). The time includes waiting for a free
// connection, which is what the caller felt. Read by GET /api/system/slow-queries (server console > Database).
var slow = { ms: Number(process.env.DB_SLOW_MS) || 500, since: new Date().toISOString(), groups: {}, max: 200 };
function timed(sql, t0) {
  var ms = Date.now() - t0;
  if (ms < slow.ms) return;
  var key = String(sql).replace(/\s+/g, ' ').trim().slice(0, 400);
  var g = slow.groups[key];
  if (!g) {
    var keys = Object.keys(slow.groups);
    if (keys.length >= slow.max) { // forget the group seen longest ago
      keys.sort(function (a, b) { return slow.groups[a].last_at < slow.groups[b].last_at ? -1 : 1; });
      delete slow.groups[keys[0]];
    }
    g = slow.groups[key] = { sql: key, count: 0, total_ms: 0, max_ms: 0, last_ms: 0, last_at: null };
  }
  g.count++; g.total_ms += ms; g.last_ms = ms; g.last_at = new Date().toISOString();
  if (ms > g.max_ms) g.max_ms = ms;
}
function slowQueries() {
  var list = Object.keys(slow.groups).map(function (k) { var g = slow.groups[k]; return Object.assign({ avg_ms: Math.round(g.total_ms / g.count) }, g); });
  list.sort(function (a, b) { return b.max_ms - a.max_ms; });
  return { threshold_ms: slow.ms, since: slow.since, groups: list };
}

var pool = mysql.createPool(Object.assign({ connectionLimit: 10, dateStrings: true, multipleStatements: false,
  supportBigNumbers: true }, config.db));

function query(sql, params) {
  var t0 = Date.now();
  return new Promise(function (resolve, reject) {
    pool.query(sql, params || [], function (err, rows) {
      timed(sql, t0);
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

function one(sql, params) {
  return query(sql, params).then(function (rows) { return rows[0] || null; });
}

// Runs fn(q) inside a transaction; q has the same signature as query().
function transaction(fn) {
  return new Promise(function (resolve, reject) {
    pool.getConnection(function (err, conn) {
      if (err) return reject(err);
      function q(sql, params) {
        var t0 = Date.now();
        return new Promise(function (res, rej) {
          conn.query(sql, params || [], function (e, rows) { timed(sql, t0); return e ? rej(e) : res(rows); });
        });
      }
      // q.onCommit(fn): run fn once this transaction has committed (never after a rollback)
      var hooks = [];
      q.onCommit = function (fn) { hooks.push(fn); };
      conn.beginTransaction(function (e) {
        if (e) { conn.release(); return reject(e); }
        Promise.resolve().then(function () { return fn(q); }).then(function (result) {
          conn.commit(function (ce) {
            conn.release();
            if (ce) return reject(ce);
            hooks.forEach(function (fn) { try { fn(); } catch (he) { console.error('on-commit hook:', he.message); } });
            resolve(result);
          });
        }).catch(function (fe) {
          conn.rollback(function () { conn.release(); reject(fe); });
        });
      });
    });
  });
}

// Converts DECIMAL strings to numbers for chart-friendly JSON.
function num(rows, keys) {
  rows.forEach(function (r) {
    keys.forEach(function (k) { if (r[k] !== null && r[k] !== undefined) r[k] = Number(r[k]); });
  });
  return rows;
}

module.exports = { pool: pool, query: query, one: one, transaction: transaction, num: num, slow: slow, slowQueries: slowQueries };
