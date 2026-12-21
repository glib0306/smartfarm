// Database setup for the desktop installation (SRS 14.2): the farm's own MySQL 5.6+ / MariaDB server is used.
// The connection comes from the usual DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME variables.
//   node server/backend/cli/db-setup.js check            connection, server version, whether the database exists and its state
//   node server/backend/cli/db-setup.js import [file]    create the database from server/database/smartfarm.sql (DROPS an existing one)
// Output: one JSON object per line on stdout; {"progress": ...} lines while importing, then the result.
// Exit code 0 = ok, 1 = failed (the JSON says why).
var fs = require('fs');
var path = require('path');
var mysql = require('mysql');
var config = require('../core/config');

var SQL_FILE = path.join(config.serverDir, 'database', 'smartfarm.sql');

function out(o) { process.stdout.write(JSON.stringify(o) + '\n'); }

function connect(withDb) {
  var c = mysql.createConnection({ host: config.db.host, port: config.db.port, user: config.db.user, password: config.db.password,
    database: withDb ? config.db.database : undefined, connectTimeout: 8000, charset: 'utf8_general_ci' });
  var q = function (sql, params) {
    return new Promise(function (ok, ko) { c.query(sql, params || [], function (e, r) { if (e) ko(e); else ok(r); }); });
  };
  return new Promise(function (ok, ko) { c.connect(function (e) { if (e) ko(e); else ok({ q: q, end: function () { c.end(); } }); }); });
}

/** splits an SQL script into statements: ; outside quotes and comments ends a statement */
function splitSql(text) {
  var stmts = [];
  var cur = '';
  var i = 0;
  var n = text.length;
  while (i < n) {
    var ch = text[i];
    var next = text[i + 1];
    if (ch === '-' && next === '-' && (i + 2 >= n || /\s/.test(text[i + 2]))) { var e1 = text.indexOf('\n', i); i = e1 < 0 ? n : e1 + 1; cur += '\n'; continue; }
    if (ch === '#') { var e2 = text.indexOf('\n', i); i = e2 < 0 ? n : e2 + 1; cur += '\n'; continue; }
    if (ch === '/' && next === '*') { var e3 = text.indexOf('*/', i + 2); i = e3 < 0 ? n : e3 + 2; cur += ' '; continue; }
    if (ch === '\'' || ch === '"' || ch === '`') {
      var j = i + 1;
      while (j < n) {
        if (text[j] === '\\' && ch !== '`') { j += 2; continue; }
        if (text[j] === ch) { if (text[j + 1] === ch) { j += 2; continue; } break; }
        j++;
      }
      cur += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === ';') { if (cur.trim()) stmts.push(cur.trim()); cur = ''; i++; continue; }
    cur += ch;
    i++;
  }
  if (cur.trim()) stmts.push(cur.trim());
  return stmts;
}

function versionInfo(v) {
  var m = /^(\d+)\.(\d+)/.exec(v) || [0, 0, 0];
  var maria = /mariadb/i.test(v);
  var major = Number(m[1]);
  var minor = Number(m[2]);
  var supported = maria ? major >= 10 : major > 5 || (major === 5 && minor >= 6);
  return { version: v, mariadb: maria, supported: supported };
}

async function check() {
  var c;
  try { c = await connect(false); } catch (e) { return out({ ok: false, step: 'connect', code: e.code, message: e.message }); }
  try {
    var v = versionInfo((await c.q('SELECT VERSION() AS v'))[0].v);
    var exists = (await c.q('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [config.db.database])).length > 0;
    var res = { ok: true, server: v, database: config.db.database, exists: exists, tables: 0, smartfarm: false, users: 0 };
    if (exists) {
      res.tables = (await c.q('SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?', [config.db.database]))[0].n;
      var t = (await c.q("SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('users', 'am_roles')",
        [config.db.database])).map(function (r) { return r.t; });
      res.smartfarm = t.indexOf('users') >= 0 && t.indexOf('am_roles') >= 0;
      if (res.smartfarm) {
        res.users = (await c.q('SELECT COUNT(*) AS n FROM `' + config.db.database + '`.users'))[0].n;
      }
    }
    var grants = (await c.q('SHOW GRANTS')).map(function (r) { return r[Object.keys(r)[0]]; });
    res.can_create = grants.some(function (g) { return /ALL PRIVILEGES ON \*\.\*|GRANT .*CREATE.* ON \*\.\*/i.test(g); });
    out(res);
  } catch (e) {
    out({ ok: false, step: 'inspect', code: e.code, message: e.message });
  } finally { c.end(); }
}

async function importSql(file) {
  var text;
  try { text = fs.readFileSync(file || SQL_FILE, 'utf8'); } catch (e) { return out({ ok: false, step: 'read', message: 'Cannot read ' + (file || SQL_FILE) }); }
  var name = config.db.database;
  if (!/^[A-Za-z0-9_]+$/.test(name)) return out({ ok: false, step: 'name', message: 'Bad database name ' + name });
  var stmts = splitSql(text).map(function (s) {
    // the script creates `smartfarm`; another configured name (tests) is put in its place
    return /^(DROP DATABASE|CREATE DATABASE|USE)\b/i.test(s) ? s.replace(/`smartfarm`/g, '`' + name + '`') : s;
  });
  // a dump of the tables only (a Navicat or phpMyAdmin export of one database) neither creates nor selects a database:
  // drop and create the configured one and select it first, as this command promises
  if (!stmts.some(function (s) { return /^USE\b/i.test(s); })) {
    stmts.unshift('DROP DATABASE IF EXISTS `' + name + '`', 'CREATE DATABASE `' + name + '` CHARACTER SET utf8 COLLATE utf8_general_ci', 'USE `' + name + '`');
  }
  var c;
  try { c = await connect(false); } catch (e) { return out({ ok: false, step: 'connect', code: e.code, message: e.message }); }
  var started = Date.now();
  var i = 0;
  try {
    for (; i < stmts.length; i++) {
      await c.q(stmts[i]);
      if (i % 25 === 0 || i === stmts.length - 1) out({ progress: i + 1, total: stmts.length });
    }
    var users = (await c.q('SELECT COUNT(*) AS n FROM `' + name + '`.users'))[0].n;
    out({ ok: true, database: name, statements: stmts.length, users: users, seconds: Math.round((Date.now() - started) / 100) / 10 });
  } catch (e) {
    out({ ok: false, step: 'import', statement: i + 1, code: e.code, message: e.message, sql: stmts[i] ? stmts[i].slice(0, 160) : null });
  } finally { c.end(); }
}

// migration status, or apply the pending migrations (as the server does at start; a migration marked for backup gets one first)
async function migrations(apply) {
  var mig = require('../core/migrations');
  var db = require('../core/db');
  try {
    if (apply) {
      // stop the server first: the migrations should not run while it writes to the database
      var mc = await mig.oneConnection(db.pool);
      var done;
      try {
        done = await mig.migrate(mc.q, { log: function (t) { out({ progress: t }); },
          backup: function (m) { return require('../backup').backup('database', 'migration', null, 'Before migration ' + m.name); } });
      } finally { mc.release(); }
      out({ ok: true, applied: done });
    } else {
      out(Object.assign({ ok: true }, await mig.status(db.query)));
    }
  } catch (e) {
    out({ ok: false, code: e.code, message: e.message, statement: e.statement || undefined });
  } finally { await new Promise(function (r) { db.pool.end(function () { r(); }); }); }
}

// exported before the command runs: the migrate command loads core/migrations.js, which requires this file back
module.exports = { splitSql: splitSql, versionInfo: versionInfo };

if (require.main === module) {
  var cmd = process.argv[2];
  var p = cmd === 'check' ? check() : cmd === 'import' ? importSql(process.argv[3]) : cmd === 'status' ? migrations(false) : cmd === 'migrate' ? migrations(true)
    : Promise.resolve(out({ ok: false, message: 'usage: db-setup.js check | import [file] | status | migrate' }));
  p.then(function () { process.exitCode = 0; }).catch(function (e) { out({ ok: false, message: e.message }); process.exitCode = 1; });
}
