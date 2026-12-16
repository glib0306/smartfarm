// Virtual demonstration data for the tables that the hand-written data of server/database/smartfarm.sql leaves empty or thin.
//   node server/tools/demo-data.js            generate into the scratch database smartfarm_gen and report (smartfarm.sql unchanged)
//   node server/tools/demo-data.js --write    ... and write the generated block into server/database/smartfarm.sql
// Steps: (1) smartfarm.sql without its generated block is imported into smartfarm_gen (DB_NAME), (2) the generators in
// server/tools/demo-data/*.js run in file-name order with one seeded random generator, each reading what the data (and the
// generators before it) hold and adding consistent rows, which are inserted at once, so the database checks every row,
// (3) the INSERT statements go between the markers at the end of smartfarm.sql. The same input gives the same output.
// The live database is not touched. Afterwards: node server/backend/cli/db-setup.js import (DB_NAME=smartfarm) to load it.
'use strict';
var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var DB = process.env.DB_NAME = process.env.DB_NAME || 'smartfarm_gen';
if (DB === 'smartfarm') { console.error('demo-data: refusing to work on the live database smartfarm; use a scratch name'); process.exit(1); }
var SQL_FILE = path.join(__dirname, '..', 'database', 'smartfarm.sql');
var DIR = path.join(__dirname, 'demo-data');
var BEGIN = '-- ---------------------------------------------------------------- virtual demonstration data (server/tools/demo-data.js)';
var END = '-- ---------------------------------------------------------------- end of virtual demonstration data';
var NOW = '2026-12-13 17:00:00'; // the demonstration "now": the last day with recorded work in smartfarm.sql

/** smartfarm.sql without the generated block */
function baseSql() {
  var text = fs.readFileSync(SQL_FILE, 'utf8');
  var a = text.indexOf(BEGIN);
  if (a < 0) return text;
  var b = text.indexOf(END, a);
  if (b < 0) throw new Error('smartfarm.sql has the start marker of the generated block but not its end');
  var nl = text.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
  return text.slice(0, a).replace(/(\r?\n)+$/, nl + nl) + text.slice(b + END.length).replace(/^(\r?\n)+/, '');
}

// ------------------------------------------------------------------ deterministic helpers
function mulberry32(seed) {
  return function () {
    seed = (seed + 0x6D2B79F5) | 0;
    var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function pad(n) { return (n < 10 ? '0' : '') + n; }
function parse(s) { s = String(s); return new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), +(s.slice(11, 13) || 0), +(s.slice(14, 16) || 0), +(s.slice(17, 19) || 0))); }
function fmtDate(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
function fmtDT(d) { return fmtDate(d) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()); }

function makeCtx(q) {
  var rng = mulberry32(20261216);
  var ctx = {
    NOW: NOW,
    TODAY: NOW.slice(0, 10),
    q: q,
    rng: rng,
    /** integer in [a, b] */
    int: function (a, b) { return a + Math.floor(rng() * (b - a + 1)); },
    /** number in [a, b) rounded to dec places */
    num: function (a, b, dec) { var f = Math.pow(10, dec === undefined ? 2 : dec); return Math.round((a + rng() * (b - a)) * f) / f; },
    pick: function (arr) { return arr[Math.floor(rng() * arr.length)]; },
    chance: function (p) { return rng() < p; },
    shuffle: function (arr) { var a = arr.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; } return a; },
    /** 'YYYY-MM-DD[ hh:mm:ss]' plus days (fractions allowed), formatted as a date or a date-time like the input */
    addDays: function (s, days) { var d = new Date(parse(s).getTime() + Math.round(days * 86400000)); return String(s).length > 10 ? fmtDT(d) : fmtDate(d); },
    addMinutes: function (s, min) { return fmtDT(new Date(parse(s).getTime() + Math.round(min * 60000))); },
    /** a date-time on day s (YYYY-MM-DD) between the hours h1 and h2 */
    at: function (s, h1, h2) { var m = ctx.int(h1 * 60, h2 * 60 - 1); return String(s).slice(0, 10) + ' ' + pad(Math.floor(m / 60)) + ':' + pad(m % 60) + ':' + pad(ctx.int(0, 59)); },
    daysBetween: function (a, b) { return Math.round((parse(b) - parse(a)) / 86400000); },
    fmtDate: fmtDate,
    fmtDT: fmtDT,
    parse: parse,
    pad: pad,
    sql: [],
    counts: {}
  };
  /** inserts rows (objects with the same keys; an AUTO_INCREMENT id is assigned when missing) and records the SQL; returns the rows with ids */
  ctx.add = async function (table, rows) {
    if (!rows || !rows.length) return [];
    var cols = Object.keys(rows[0]);
    rows.forEach(function (r, i) {
      var k = Object.keys(r);
      if (k.length !== cols.length || k.some(function (c, j) { return c !== cols[j]; })) throw new Error(table + ' row ' + i + ' has other columns than the first row');
    });
    var auto = (await q("SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND EXTRA LIKE '%auto_increment%'", [DB, table]));
    if (auto.length && cols.indexOf(auto[0].c) < 0) {
      var idc = auto[0].c;
      var next = Number((await q('SELECT COALESCE(MAX(`' + idc + '`), 0) AS m FROM `' + table + '`'))[0].m) + 1;
      rows = rows.map(function (r) { var o = {}; o[idc] = next++; Object.keys(r).forEach(function (k) { o[k] = r[k]; }); return o; });
      cols = [idc].concat(cols);
    }
    var esc = require('mysql').escape;
    var lines = rows.map(function (r) { return '(' + cols.map(function (c) { var v = r[c]; return v === undefined || v === null ? 'NULL' : typeof v === 'number' ? String(v) : esc(String(v)); }).join(', ') + ')'; });
    var head = 'INSERT INTO `' + table + '` (' + cols.map(function (c) { return '`' + c + '`'; }).join(', ') + ') VALUES';
    for (var i = 0; i < lines.length; i += 500) {
      var stmt = head + '\n' + lines.slice(i, i + 500).join(',\n') + ';';
      await q(stmt);
      ctx.sql.push(stmt);
    }
    ctx.counts[table] = (ctx.counts[table] || 0) + rows.length;
    return rows;
  };
  return ctx;
}

async function main() {
  var write = process.argv.indexOf('--write') >= 0;
  var root = path.join(__dirname, '..', '..');
  // (1) the hand-written data alone, in the scratch database
  var tmp = path.join(require('os').tmpdir(), 'smartfarm-demo-base.sql');
  var base = baseSql();
  fs.writeFileSync(tmp, base);
  var imp = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'backend', 'cli', 'db-setup.js'), 'import', tmp], { cwd: root, env: process.env, encoding: 'utf8' });
  fs.unlinkSync(tmp);
  var last = String(imp.stdout || '').trim().split('\n').pop();
  if (!/"ok":true/.test(last)) throw new Error('import into ' + DB + ' failed: ' + last + (imp.stderr || ''));
  console.log('imported the hand-written data into ' + DB);

  // (2) the generators
  var db = require('../backend/core/db');
  var ctx = makeCtx(db.query);
  await db.query('SET FOREIGN_KEY_CHECKS = 1');
  // DEMO_ONLY=10-hr.js,20-erp.js runs only these generators (while one is being written; not with --write)
  var only = (process.env.DEMO_ONLY || '').split(',').filter(Boolean);
  if (only.length && write) throw new Error('--write needs all generators: leave DEMO_ONLY out');
  var mods = fs.readdirSync(DIR).filter(function (f) { return /\.js$/.test(f) && (!only.length || only.indexOf(f) >= 0); }).sort();
  for (var i = 0; i < mods.length; i++) {
    var before = ctx.sql.length;
    await require(path.join(DIR, mods[i]))(ctx);
    console.log(mods[i] + ': ' + (ctx.sql.length - before) + ' statement(s)');
  }
  console.log('\nrows added per table:');
  Object.keys(ctx.counts).sort().forEach(function (t) { console.log('  ' + t + ' ' + ctx.counts[t]); });

  // (3) the block in smartfarm.sql, before the final SET FOREIGN_KEY_CHECKS = 1
  if (write) {
    var nl = base.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
    var block = [BEGIN, '-- Generated, not hand-written: rows that make every table of the demonstration usable (histories, logs, HR records,',
      '-- registers). Regenerate with: node server/tools/demo-data.js --write'].concat(ctx.sql).concat([END]).join(nl).split('\n').join(nl).replace(/\r\r/g, '\r');
    var tail = /SET FOREIGN_KEY_CHECKS = 1;\s*$/;
    if (!tail.test(base)) throw new Error('smartfarm.sql does not end with SET FOREIGN_KEY_CHECKS = 1;');
    var out = base.replace(tail, block + nl + nl + 'SET FOREIGN_KEY_CHECKS = 1;' + nl);
    fs.writeFileSync(SQL_FILE, out);
    console.log('\nwrote ' + ctx.sql.length + ' statement(s) into ' + path.relative(root, SQL_FILE));
  } else console.log('\n(smartfarm.sql unchanged; --write puts the block into it)');
  db.pool.end(function () {});
}

main().catch(function (e) { console.error(e && e.sql ? e.message + '\n' + e.sql.slice(0, 600) : e); process.exit(1); });
