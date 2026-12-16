// Backup and recovery (SRS chapter 11, DB-010, NFR-022, NFR-028, AC-021). Pure Node: no mysqldump needed.
// A backup set is a folder  <backup.dir>/<BK-yyyy-nnnn>_<yyyymmdd-hhmmss>/  holding, by kind:
//   database.sql.gz    consistent dump (one InnoDB snapshot) of every table: DROP / CREATE / INSERT statements, one
//                      statement per line, table markers and an end marker; it can also be loaded with the mysql client
//   config.json.gz     sys_settings, roles, role permissions and direct user grants, schedules, plus the configuration
//                      files (server/backend/core/config.js and menus.js, package.json)
//   application.json.gz application data files: the farm photos and images (assets/, frontend/public/images/)
//   manifest.json      kind, server and database versions, every file with its size and SHA-256, rows per table
// The set is copied to backup.mirror_dir (meant for another drive: backups must not live only on the database's
// drive) and both copies are checked. Verification: quick = checksums + structure + row counts of the dump;
// full = a trial restore into the scratch database <db>_verify with row counts compared (recovery test, 13.7).
// Restore: a safety backup is taken first; while the database is restored the API answers 503 (maintenance) and the
// background jobs pause; if anything fails the safety backup is loaded back. Append-only history is never
// overwritten by a restore: audit_log, am_login_history and the backup history itself keep their current rows.
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var crypto = require('crypto');
var readline = require('readline');
var execFile = require('child_process').execFile;
var mysql = require('mysql');
var db = require('../core/db');
var config = require('../core/config');
var settings = require('../core/settings');
var realtime = require('../realtime');
var registers = require('../core/registers');
var maintenance = require('../core/maintenance');

var ROOT = config.root;
var KINDS = ['database', 'config', 'application', 'full'];
var KEEP_ON_RESTORE = ['audit_log', 'am_login_history', 'sys_backups', 'sys_restores', 'sys_backup_schedules'];
var CONFIG_FILES = ['server/backend/core/config.js', 'server/backend/core/menus.js', 'package.json'];
var APP_DIRS = ['server/assets', 'server/frontend/public/images'];
// backups made before the project was reorganised (2026-12) name application files from the old top-level folders
function currentAppPath(rel) { return /^(assets|frontend\/public\/images)\//.test(rel) ? 'server/' + rel : rel; }
var VERIFY_DB = config.db.database + '_verify';

var state = { busy: null, maintenance: false, timer: null, last_check: null };

function fmt(d) {
  var p = function (n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function fail(status, msg) { var e = new Error(msg); e.status = status; return e; }

async function dirs() {
  return { dir: path.resolve((await settings.get('backup.dir', '')) || config.backupDir), mirror: (await settings.get('backup.mirror_dir', '')) || null };
}
function driveOf(p) { var m = /^([a-z]):/i.exec(path.resolve(p || '')); return m ? m[1].toUpperCase() + ':' : '/'; }
function mkdirp(p) { fs.mkdirSync(p, { recursive: true }); }
function sha256File(file) {
  return new Promise(function (resolve, reject) {
    var h = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', function (d) { h.update(d); }).on('end', function () { resolve(h.digest('hex')); });
  });
}
function walk(rel) {
  var abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return [];
  var out = [];
  fs.readdirSync(abs).forEach(function (n) {
    var r = rel + '/' + n;
    if (fs.statSync(path.join(ROOT, r)).isDirectory()) out = out.concat(walk(r)); else out.push(r);
  });
  return out;
}
function writeGzJson(file, obj) {
  return new Promise(function (resolve, reject) {
    var gz = zlib.createGzip();
    var out = fs.createWriteStream(file);
    out.on('finish', resolve).on('error', reject);
    gz.pipe(out);
    gz.end(JSON.stringify(obj));
  });
}
function readGzJson(file) { return JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')); }

// ------------------------------------------------------------------ database dump
function connect(database) {
  var c = mysql.createConnection(Object.assign({}, config.db, { database: database || config.db.database, dateStrings: true, supportBigNumbers: true,
    bigNumberStrings: true, multipleStatements: false, charset: 'UTF8MB4_GENERAL_CI' }));
  var q = function (sql, params) {
    return new Promise(function (resolve, reject) { c.query(sql, params || [], function (e, r) { return e ? reject(e) : resolve(r); }); });
  };
  return { conn: c, q: q, end: function () { return new Promise(function (r) { c.end(function () { r(); }); }); } };
}

function esc(v) {
  if (v === null || v === undefined) return 'NULL';
  if (Buffer.isBuffer(v)) return "X'" + v.toString('hex') + "'";
  if (typeof v === 'number') return String(v);
  return mysql.escape(String(v));
}

/** writes the dump to `file`; resolves to { tables: [{ name, rows }], rows } */
async function dumpDatabase(file) {
  var cn = connect();
  var gz = zlib.createGzip({ level: 6 });
  var out = fs.createWriteStream(file);
  var finished = new Promise(function (resolve, reject) { out.on('finish', resolve).on('error', reject); gz.on('error', reject); });
  gz.pipe(out);
  var write = function (s) { return gz.write(s) ? Promise.resolve() : new Promise(function (r) { gz.once('drain', r); }); };
  var tables = [];
  var total = 0;
  try {
    await cn.q('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await cn.q('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    var version = (await cn.q('SELECT VERSION() AS v'))[0].v;
    var list = await cn.q("SELECT table_name AS t FROM information_schema.TABLES WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY table_name",
      [config.db.database]);
    await write('-- SmartFarm IIMS database backup\n-- database ' + config.db.database + ' on ' + version + ', ' + fmt(new Date()) + '\n' +
      'SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET UNIQUE_CHECKS=0;\nSET SQL_MODE=\'NO_AUTO_VALUE_ON_ZERO\';\n');
    for (var i = 0; i < list.length; i++) {
      var t = list[i].t;
      var create = (await cn.q('SHOW CREATE TABLE `' + t + '`'))[0]['Create Table'];
      await write('-- TABLE `' + t + '`\nDROP TABLE IF EXISTS `' + t + '`;\n' + create.replace(/\r?\n/g, ' ') + ';\n');
      var rows = 0;
      await new Promise(function (resolve, reject) {
        var batch = [];
        var cols = null;
        var stream = cn.conn.query('SELECT * FROM `' + t + '`').stream({ highWaterMark: 500 });
        var flush = function () {
          if (!batch.length) return Promise.resolve();
          var s = 'INSERT INTO `' + t + '` (' + cols.map(function (c) { return '`' + c + '`'; }).join(', ') + ') VALUES ' + batch.join(', ') + ';\n';
          batch = [];
          return write(s);
        };
        stream.on('data', function (r) {
          if (!cols) cols = Object.keys(r);
          batch.push('(' + cols.map(function (c) { return esc(r[c]); }).join(', ') + ')');
          rows++;
          if (batch.length >= 300) { stream.pause(); flush().then(function () { stream.resume(); }, reject); }
        });
        stream.on('error', reject);
        stream.on('end', function () { flush().then(resolve, reject); });
      });
      await write('-- END TABLE `' + t + '` rows=' + rows + '\n');
      tables.push({ name: t, rows: rows });
      total += rows;
    }
    await cn.q('COMMIT');
    await write('SET FOREIGN_KEY_CHECKS=1;\nSET UNIQUE_CHECKS=1;\n-- END OF BACKUP tables=' + tables.length + ' rows=' + total + '\n');
    gz.end();
    await finished;
    return { tables: tables, rows: total, version: version };
  } catch (e) {
    gz.destroy();
    out.destroy();
    throw e;
  } finally {
    await cn.end();
  }
}

/** reads a dump: calls onStatement(sql, table) per statement; resolves to { tables: {name: rows}, ended } */
async function readDump(file, onStatement) {
  var rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  var table = null;
  var counts = {};
  var ended = false;
  var pending = '';
  for await (var line of rl) { // eslint-disable-line no-restricted-syntax
    var m;
    if ((m = /^-- TABLE `([^`]+)`$/.exec(line))) { table = m[1]; continue; }
    if ((m = /^-- END TABLE `([^`]+)` rows=(\d+)$/.exec(line))) { counts[m[1]] = Number(m[2]); table = null; continue; }
    if (/^-- END OF BACKUP/.test(line)) { ended = true; continue; }
    if (line.indexOf('--') === 0 || !line.trim()) continue;
    pending = pending ? pending + '\n' + line : line;
    if (!/;$/.test(line)) continue;
    var sql = pending;
    pending = '';
    if (onStatement) await onStatement(sql, table);
  }
  return { tables: counts, ended: ended };
}

// ------------------------------------------------------------------ config and application bundles
async function configBundle() {
  var files = {};
  CONFIG_FILES.forEach(function (rel) {
    var abs = path.join(ROOT, rel);
    if (fs.existsSync(abs)) files[rel] = fs.readFileSync(abs).toString('base64');
  });
  return {
    settings: await db.query('SELECT setting_key, setting_value FROM sys_settings ORDER BY setting_key'),
    roles: await db.query('SELECT code, name, description, builtin FROM am_roles ORDER BY code'),
    role_permissions: await db.query('SELECT r.code AS role, p.menu_key FROM am_role_permissions p JOIN am_roles r ON r.id = p.role_id ORDER BY r.code, p.menu_key'),
    user_permissions: await db.query('SELECT u.username, p.menu_key FROM user_permissions p JOIN users u ON u.id = p.user_id ORDER BY u.username, p.menu_key'),
    backup_schedules: await db.query('SELECT name, kind, days, at_time, verify, enabled FROM sys_backup_schedules ORDER BY id'),
    files: files
  };
}
function appBundle() {
  var files = {};
  APP_DIRS.forEach(function (d) { walk(d).forEach(function (rel) { files[rel] = fs.readFileSync(path.join(ROOT, rel)).toString('base64'); }); });
  return { files: files };
}

// ------------------------------------------------------------------ backup
async function copyDir(from, to) {
  mkdirp(to);
  fs.readdirSync(from).forEach(function (n) { fs.copyFileSync(path.join(from, n), path.join(to, n)); });
}

function lock(what) {
  if (state.busy) throw fail(409, 'Busy: ' + state.busy + ' is running');
  state.busy = what;
}

async function backup(kind, trigger, userId, note) {
  if (KINDS.indexOf(kind) < 0) throw fail(400, 'Backup kind: ' + KINDS.join(', '));
  lock(kind + ' backup');
  var row = null;
  var folder = null;
  try {
    var d = await dirs();
    mkdirp(d.dir);
    var no = await registers.nextNo(db.query, 'sys_backups', 'backup_no', 'BK', null);
    var stamp = fmt(new Date()).replace(/[-:]/g, '').replace(' ', '-');
    folder = path.join(d.dir, no + '_' + stamp);
    var ins = await db.query("INSERT INTO sys_backups (backup_no, kind, trigger_type, status, started_at, folder, created_by, note) VALUES (?, ?, ?, 'running', NOW(), ?, ?, ?)",
      [no, kind, trigger, folder, userId || null, note ? String(note).slice(0, 255) : null]);
    row = { id: ins.insertId, backup_no: no };
    realtime.publish('system.alerts', 'backup', { level: 'info', message: 'Backup ' + no + ' (' + kind + ') started' });
    mkdirp(folder);
    var manifest = { format: 'smartfarm-backup/1', backup_no: no, kind: kind, created_at: fmt(new Date()), database: config.db.database,
      node: process.version, files: [], tables: [], rows: 0 };
    if (kind === 'database' || kind === 'full') {
      var dump = await dumpDatabase(path.join(folder, 'database.sql.gz'));
      manifest.tables = dump.tables;
      manifest.rows = dump.rows;
      manifest.server_version = dump.version;
    }
    if (kind === 'config' || kind === 'full') await writeGzJson(path.join(folder, 'config.json.gz'), await configBundle());
    if (kind === 'application' || kind === 'full') await writeGzJson(path.join(folder, 'application.json.gz'), appBundle());
    var names = fs.readdirSync(folder).sort();
    var bytes = 0;
    for (var i = 0; i < names.length; i++) {
      var st = fs.statSync(path.join(folder, names[i]));
      bytes += st.size;
      manifest.files.push({ name: names[i], bytes: st.size, sha256: await sha256File(path.join(folder, names[i])) });
    }
    var mtext = JSON.stringify(manifest, null, 1);
    fs.writeFileSync(path.join(folder, 'manifest.json'), mtext);
    var msha = crypto.createHash('sha256').update(mtext).digest('hex');
    var mirrorFolder = null;
    var mirrorNote = null;
    if (d.mirror) {
      try { mirrorFolder = path.join(path.resolve(d.mirror), path.basename(folder)); await copyDir(folder, mirrorFolder); }
      catch (e) { mirrorFolder = null; mirrorNote = 'second copy failed: ' + e.message; }
    }
    await db.query("UPDATE sys_backups SET status = 'success', finished_at = NOW(), mirror_folder = ?, bytes = ?, files = ?, tables_n = ?, rows_n = ?, manifest_sha256 = ?, error = ? WHERE id = ?",
      [mirrorFolder, bytes, names.length, manifest.tables.length || null, manifest.tables.length ? manifest.rows : null, msha, mirrorNote, row.id]);
    realtime.publish('system.alerts', 'backup', { level: mirrorNote ? 'warning' : 'info', message: 'Backup ' + no + ' finished' + (mirrorNote ? ' - ' + mirrorNote : '') });
    return await db.one('SELECT * FROM sys_backups WHERE id = ?', [row.id]);
  } catch (e) {
    if (row) {
      await db.query("UPDATE sys_backups SET status = 'failed', finished_at = NOW(), error = ? WHERE id = ?", [String(e.message).slice(0, 255), row.id]);
      realtime.publish('system.alerts', 'backup', { level: 'alarm', message: 'Backup ' + row.backup_no + ' failed: ' + e.message });
    }
    if (folder && fs.existsSync(folder)) { try { fs.rmdirSync(folder, { recursive: true }); } catch (x) { /* keep the partial folder */ } }
    throw e.status ? e : fail(500, 'Backup failed: ' + e.message);
  } finally {
    state.busy = null;
  }
}

// ------------------------------------------------------------------ verification
async function checkCopy(folder, b) {
  if (!folder || !fs.existsSync(folder)) return { ok: false, note: 'folder missing: ' + folder };
  var mf = path.join(folder, 'manifest.json');
  if (!fs.existsSync(mf)) return { ok: false, note: 'manifest.json missing' };
  var mtext = fs.readFileSync(mf, 'utf8');
  if (b.manifest_sha256 && crypto.createHash('sha256').update(mtext).digest('hex') !== b.manifest_sha256) return { ok: false, note: 'manifest was changed' };
  var m = JSON.parse(mtext);
  for (var i = 0; i < m.files.length; i++) {
    var f = path.join(folder, m.files[i].name);
    if (!fs.existsSync(f)) return { ok: false, note: m.files[i].name + ' missing' };
    if ((await sha256File(f)) !== m.files[i].sha256) return { ok: false, note: m.files[i].name + ': checksum differs (file damaged)' };
  }
  return { ok: true, manifest: m };
}

async function verify(id, deep, userId) {
  var b = await db.one('SELECT * FROM sys_backups WHERE id = ?', [id]);
  if (!b) throw fail(404, 'Backup not found');
  if (b.status !== 'success') throw fail(409, 'Only a successful backup can be verified (' + b.status + ')');
  lock('verification of ' + b.backup_no);
  var began = Date.now();
  var notes = [];
  var ok = true;
  var status = 'ok';
  try {
    var prim = await checkCopy(b.folder, b);
    if (!prim.ok) { ok = false; notes.push('primary copy: ' + prim.note); }
    if (b.mirror_folder) {
      var mir = await checkCopy(b.mirror_folder, b);
      if (!mir.ok) { ok = false; notes.push('second copy: ' + mir.note); } else notes.push('second copy ok');
    }
    var m = prim.manifest || (b.mirror_folder && (await checkCopy(b.mirror_folder, b)).manifest);
    var src = prim.ok ? b.folder : b.mirror_folder;
    if (m && m.files.some(function (f) { return f.name === 'database.sql.gz'; }) && (prim.ok || b.mirror_folder)) {
      var expected = {};
      m.tables.forEach(function (t) { expected[t.name] = t.rows; });
      var dumpFile = path.join(src, 'database.sql.gz');
      if (!deep) {
        var stmts = 0;
        var r = await readDump(dumpFile, function () { stmts++; });
        if (!r.ended) { ok = false; notes.push('dump is incomplete (no end marker)'); }
        var bad = Object.keys(expected).filter(function (t) { return r.tables[t] !== expected[t]; });
        if (bad.length) { ok = false; notes.push('row counts differ: ' + bad.slice(0, 5).join(', ')); } else notes.push(m.tables.length + ' tables, ' + m.rows + ' rows checked');
      } else {
        // recovery test: load the dump into a scratch database and count the rows there
        var adm = connect('');
        await adm.q('DROP DATABASE IF EXISTS `' + VERIFY_DB + '`');
        await adm.q('CREATE DATABASE `' + VERIFY_DB + '` CHARACTER SET utf8mb4');
        await adm.end();
        var cn = connect(VERIFY_DB);
        try {
          var rd = await readDump(dumpFile, function (sql) { return cn.q(sql); });
          if (!rd.ended) { ok = false; notes.push('dump is incomplete (no end marker)'); }
          var diff = [];
          var names = Object.keys(expected);
          for (var i = 0; i < names.length; i++) {
            var c = (await cn.q('SELECT COUNT(*) AS n FROM `' + names[i] + '`'))[0].n;
            if (Number(c) !== expected[names[i]]) diff.push(names[i] + ' ' + c + '/' + expected[names[i]]);
          }
          if (diff.length) { ok = false; notes.push('restored row counts differ: ' + diff.slice(0, 5).join(', ')); }
          else { status = 'restore_ok'; notes.push('trial restore into ' + VERIFY_DB + ': ' + names.length + ' tables, ' + m.rows + ' rows identical'); }
        } finally {
          await cn.q('DROP DATABASE IF EXISTS `' + VERIFY_DB + '`').catch(function () {});
          await cn.end();
        }
      }
    }
    ['config.json.gz', 'application.json.gz'].forEach(function (n) {
      if (m && m.files.some(function (f) { return f.name === n; })) {
        try { var j = readGzJson(path.join(src, n)); notes.push(n.split('.')[0] + ': ' + Object.keys(j.files || {}).length + ' files'); }
        catch (e) { ok = false; notes.push(n + ' unreadable'); }
      }
    });
  } catch (e) {
    ok = false;
    notes.push(e.message);
  } finally {
    state.busy = null;
  }
  var note = notes.join('; ').slice(0, 255);
  // verify_seconds: how long the check took; for a recovery test the time the database took to load (measured RTO, objectives.js)
  // (the backup before an update runs on the old schema, before migration 012 added the column)
  try {
    await db.query('UPDATE sys_backups SET verify_status = ?, verified_at = NOW(), verify_note = ?, verify_seconds = ? WHERE id = ?',
      [ok ? status : 'failed', note, Math.round((Date.now() - began) / 1000), b.id]);
  } catch (e) {
    if (e.code !== 'ER_BAD_FIELD_ERROR') throw e;
    await db.query('UPDATE sys_backups SET verify_status = ?, verified_at = NOW(), verify_note = ? WHERE id = ?', [ok ? status : 'failed', note, b.id]);
  }
  if (!ok) realtime.publish('system.alerts', 'backup', { level: 'alarm', message: 'Verification of ' + b.backup_no + ' failed: ' + note });
  return Object.assign(await db.one('SELECT * FROM sys_backups WHERE id = ?', [b.id]), { ok: ok });
}

// ------------------------------------------------------------------ restore
async function loadDump(file) {
  var cn = connect();
  var tables = 0;
  var rows = 0;
  try {
    await cn.q('SET FOREIGN_KEY_CHECKS=0');
    var r = await readDump(file, async function (sql, table) {
      if (table && KEEP_ON_RESTORE.indexOf(table) >= 0) return;
      if (/^SET (FOREIGN_KEY_CHECKS|UNIQUE_CHECKS)=1/.test(sql)) return;
      await cn.q(sql);
      if (/^CREATE TABLE/.test(sql)) tables++;
    });
    Object.keys(r.tables).forEach(function (t) { if (KEEP_ON_RESTORE.indexOf(t) < 0) rows += r.tables[t]; });
    if (!r.ended) throw new Error('the dump is incomplete');
    await cn.q('SET FOREIGN_KEY_CHECKS=1');
    return { tables: tables, rows: rows };
  } finally {
    await cn.end();
  }
}

async function restore(id, scope, userId, note) {
  var b = await db.one('SELECT * FROM sys_backups WHERE id = ?', [id]);
  if (!b) throw fail(404, 'Backup not found');
  if (b.status !== 'success') throw fail(409, 'Only a successful backup can be restored');
  var files = { database: 'database.sql.gz', config: 'config.json.gz', application: 'application.json.gz' };
  if (!files[scope]) throw fail(400, 'Restore scope: database, config or application');
  var chk = await checkCopy(b.folder, b);
  var src = b.folder;
  if (!chk.ok && b.mirror_folder) { var mc = await checkCopy(b.mirror_folder, b); if (mc.ok) { chk = mc; src = b.mirror_folder; } }
  if (!chk.ok) throw fail(409, 'The backup failed its check: ' + chk.note);
  if (!chk.manifest.files.some(function (f) { return f.name === files[scope]; })) throw fail(409, b.backup_no + ' (' + b.kind + ') holds no ' + scope + ' data');

  var safety = null;
  if (scope === 'database') safety = await backup('database', 'pre_restore', userId, 'safety backup before restoring ' + b.backup_no);
  lock('restore of ' + b.backup_no);
  var rs = await db.query("INSERT INTO sys_restores (backup_id, scope, status, started_at, safety_backup_id, restored_by, note) VALUES (?, ?, 'running', NOW(), ?, ?, ?)",
    [b.id, scope, safety ? safety.id : null, userId || null, note ? String(note).slice(0, 255) : null]);
  var rid = rs.insertId;
  realtime.publish('system.alerts', 'backup', { level: 'warning', message: 'Restore of ' + scope + ' from ' + b.backup_no + ' started' });
  var result = { tables: null, rows: null, detail: null };
  var stuck = null; // set when the roll-back after a failed restore failed too
  try {
    if (scope === 'database') {
      state.maintenance = true;
      maintenance.on = true;
      maintenance.reason = 'Restoring the database from ' + b.backup_no;
      await new Promise(function (r) { setTimeout(r, 300); }); // let running background turns finish
      try {
        try {
          var r = await loadDump(path.join(src, files.database));
          result.tables = r.tables;
          result.rows = r.rows;
          result.detail = r.tables + ' tables, ' + r.rows + ' rows loaded; kept as they were: ' + KEEP_ON_RESTORE.join(', ');
        } catch (e) {
          // roll back to the state before the restore
          var back = null;
          try { await loadDump(path.join(safety.folder, 'database.sql.gz')); back = 'the database was rolled back to the safety backup ' + safety.backup_no; }
          catch (e2) {
            back = 'ROLL-BACK FAILED (' + e2.message + '): restore ' + safety.backup_no + ' by hand, then restart the server';
            stuck = 'Restore of ' + b.backup_no + ' failed and so did the roll-back: the database is half restored. Restore ' + safety.backup_no + ' by hand, then restart the server.';
          }
          throw new Error(e.message + '; ' + back);
        }
      } finally {
        // a half-restored database is not served: maintenance stays on until it is put right and the server restarted
        if (stuck) {
          maintenance.reason = stuck;
        } else {
          state.maintenance = false;
          maintenance.on = false;
          maintenance.reason = null;
        }
      }
    } else if (scope === 'config') {
      var cfg = readGzJson(path.join(src, files.config));
      await db.transaction(async function (q) {
        for (var i = 0; i < cfg.settings.length; i++) {
          await q('INSERT INTO sys_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)',
            [cfg.settings[i].setting_key, cfg.settings[i].setting_value]);
        }
        await q('DELETE p FROM am_role_permissions p JOIN am_roles r ON r.id = p.role_id WHERE r.code IN (?)', [cfg.roles.map(function (x) { return x.code; }).concat(['-'])]);
        for (var k = 0; k < cfg.role_permissions.length; k++) {
          await q('INSERT IGNORE INTO am_role_permissions (role_id, menu_key) SELECT id, ? FROM am_roles WHERE code = ?', [cfg.role_permissions[k].menu_key, cfg.role_permissions[k].role]);
        }
        await q('DELETE FROM user_permissions');
        for (var u = 0; u < cfg.user_permissions.length; u++) {
          await q('INSERT IGNORE INTO user_permissions (user_id, menu_key) SELECT id, ? FROM users WHERE username = ?', [cfg.user_permissions[u].menu_key, cfg.user_permissions[u].username]);
        }
      });
      // configuration files are program files: they are compared, not overwritten
      var changed = Object.keys(cfg.files).filter(function (rel) {
        var abs = path.join(ROOT, rel);
        return !fs.existsSync(abs) || fs.readFileSync(abs).toString('base64') !== cfg.files[rel];
      });
      result.rows = cfg.settings.length + cfg.role_permissions.length + cfg.user_permissions.length;
      result.detail = changed.length ? 'files that differ from the backup (not overwritten): ' + changed.join(', ') : 'configuration files identical';
    } else {
      var app = readGzJson(path.join(src, files.application));
      var n = 0;
      Object.keys(app.files).forEach(function (stored) {
        var rel = currentAppPath(stored);
        if (!APP_DIRS.some(function (d) { return rel.indexOf(d + '/') === 0; }) || rel.indexOf('..') >= 0) return;
        mkdirp(path.dirname(path.join(ROOT, rel)));
        fs.writeFileSync(path.join(ROOT, rel), Buffer.from(app.files[stored], 'base64'));
        n++;
      });
      result.rows = n;
      result.detail = n + ' application files written';
    }
    settings.clear();
    await db.query("UPDATE sys_restores SET status = 'success', finished_at = NOW(), tables_n = ?, rows_n = ?, note = CONCAT_WS(' - ', note, ?) WHERE id = ?",
      [result.tables, result.rows, result.detail, rid]);
    realtime.publish('system.alerts', 'backup', { level: 'warning', message: 'Restored ' + scope + ' from ' + b.backup_no });
  } catch (e) {
    await db.query("UPDATE sys_restores SET status = 'failed', finished_at = NOW(), error = ? WHERE id = ?", [String(e.message).slice(0, 255), rid]).catch(function () {});
    realtime.publish('system.alerts', 'backup', { level: 'alarm', message: 'Restore from ' + b.backup_no + ' failed: ' + e.message });
    throw fail(500, 'Restore failed: ' + e.message);
  } finally {
    state.busy = null;
  }
  return Object.assign(await db.one('SELECT * FROM sys_restores WHERE id = ?', [rid]), { safety_backup_no: safety ? safety.backup_no : null, detail: result.detail });
}

// ------------------------------------------------------------------ retention, removal, import
function removeFolder(f) { if (f && fs.existsSync(f)) fs.rmdirSync(f, { recursive: true }); }

async function remove(id) {
  var b = await db.one('SELECT * FROM sys_backups WHERE id = ?', [id]);
  if (!b) throw fail(404, 'Backup not found');
  if (b.status === 'running') throw fail(409, 'The backup is still running');
  removeFolder(b.folder);
  removeFolder(b.mirror_folder);
  await db.query("UPDATE sys_backups SET status = 'deleted' WHERE id = ?", [b.id]);
  return true;
}

async function cleanup() {
  var days = await settings.num('backup.retention_days', 30);
  var keep = await settings.num('backup.keep_min', 3);
  var rows = await db.query("SELECT id, backup_no, started_at FROM sys_backups WHERE status IN ('success', 'failed') ORDER BY started_at DESC, id DESC");
  var success = 0;
  var removed = [];
  for (var i = 0; i < rows.length; i++) {
    var b = await db.one('SELECT * FROM sys_backups WHERE id = ?', [rows[i].id]);
    var old = new Date(String(b.started_at).replace(' ', 'T')).getTime() < Date.now() - days * 86400000;
    if (b.status === 'success') success++;
    if (old && (b.status === 'failed' || success > keep)) { await remove(b.id); removed.push(b.backup_no); }
  }
  return { removed: removed, retention_days: days, keep_min: keep };
}

/** registers a backup set found on external media (e.g. a USB drive) so it can be verified and restored */
async function importFolder(folder, userId) {
  var f = path.resolve(String(folder || ''));
  var mf = path.join(f, 'manifest.json');
  if (!fs.existsSync(mf)) throw fail(404, 'No manifest.json in ' + f);
  var m;
  try { m = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch (e) { throw fail(400, 'manifest.json is not valid'); }
  if (m.format !== 'smartfarm-backup/1') throw fail(400, 'Not a SmartFarm backup set');
  var dup = await db.one("SELECT backup_no FROM sys_backups WHERE folder = ? AND status <> 'deleted'", [f]);
  if (dup) throw fail(409, 'This folder is already registered as ' + dup.backup_no);
  var no = await registers.nextNo(db.query, 'sys_backups', 'backup_no', 'BK', null);
  var bytes = m.files.reduce(function (a, x) { return a + x.bytes; }, 0);
  var ins = await db.query("INSERT INTO sys_backups (backup_no, kind, trigger_type, status, started_at, finished_at, folder, bytes, files, tables_n, rows_n, " +
    "manifest_sha256, note, created_by) VALUES (?, ?, 'imported', 'success', ?, NOW(), ?, ?, ?, ?, ?, ?, ?, ?)",
  [no, m.kind, m.created_at, f, bytes, m.files.length, m.tables.length || null, m.tables.length ? m.rows : null,
    crypto.createHash('sha256').update(fs.readFileSync(mf, 'utf8')).digest('hex'), 'imported from ' + f + ' (originally ' + m.backup_no + ')', userId || null]);
  return db.one('SELECT * FROM sys_backups WHERE id = ?', [ins.insertId]);
}

// ------------------------------------------------------------------ storage check (chapter 11: not only on the database's drive)
var driveCache = null;
// The drives come from PowerShell, which takes a second or more. A list up to a minute old is answered at once; an older one is
// answered too while one refresh runs in the background, shared by all callers. Only the first call after the start waits.
var driveRefresh = null;
function drives() {
  if (driveCache) {
    if (Date.now() - driveCache.at >= 60000) loadDrives();
    return Promise.resolve(driveCache.list);
  }
  return loadDrives();
}
function loadDrives() {
  if (driveRefresh) return driveRefresh;
  driveRefresh = readDrives().then(function (list) { driveRefresh = null; return list; });
  return driveRefresh;
}
function readDrives() {
  return new Promise(function (resolve) {
    if (process.platform !== 'win32') return resolve([]);
    execFile('powershell.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_LogicalDisk | ForEach-Object { "$($_.DeviceID)|$($_.DriveType)|$($_.FreeSpace)|$($_.Size)|$($_.VolumeName)" }'],
      { windowsHide: true, timeout: 15000, encoding: 'utf8' }, function (err, out) {
        var list = err ? [] : String(out).split(/\r?\n/).filter(Boolean).map(function (l) {
          var p = l.split('|');
          var type = { 2: 'removable', 3: 'local disk', 4: 'network', 5: 'optical' }[p[1]] || 'other';
          return { drive: p[0], type: type, free: Number(p[2]) || null, size: Number(p[3]) || null, label: p[4] || '' };
        });
        driveCache = { at: Date.now(), list: list };
        resolve(list);
      });
  });
}

async function storage() {
  var d = await dirs();
  var datadir = null;
  try { datadir = (await db.one('SELECT @@datadir AS d')).d; } catch (e) { datadir = null; }
  var dbDrive = datadir ? driveOf(datadir) : null;
  var list = await drives();
  var primary = driveOf(d.dir);
  var mirror = d.mirror ? driveOf(d.mirror) : null;
  var warning = null;
  if (!mirror) warning = 'No second backup folder is set: every backup is only on drive ' + primary + (primary === dbDrive ? ', the drive of the database' : '');
  else if (mirror === primary && primary === dbDrive) warning = 'Both backup copies are on drive ' + primary + ', the drive of the database: set a folder on another drive';
  else if (mirror === primary) warning = 'Both backup copies are on drive ' + primary;
  return { dir: d.dir, mirror_dir: d.mirror, database_datadir: datadir, database_drive: dbDrive, primary_drive: primary, mirror_drive: mirror,
    separate_drive: !!(mirror && mirror !== dbDrive || primary !== dbDrive), warning: warning, drives: list };
}

// ------------------------------------------------------------------ scheduler
var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
async function due() {
  if (state.busy || maintenance.on) return;
  state.last_check = fmt(new Date());
  try {
    var rows = await db.query('SELECT * FROM sys_backup_schedules WHERE enabled = 1');
    var t = new Date();
    for (var i = 0; i < rows.length; i++) {
      var s = rows[i];
      var hm = s.at_time.split(':');
      var at = new Date(t.getFullYear(), t.getMonth(), t.getDate(), Number(hm[0]), Number(hm[1]), 0);
      var today = s.days.split(',').map(function (x) { return x.trim(); }).indexOf(DAYS[t.getDay()]) >= 0;
      // due at its time; a run missed while the server was down is made up within 6 hours
      if (!today || t < at || t - at > 6 * 3600000 || (s.last_run_at && s.last_run_at >= fmt(at))) continue;
      var result;
      try {
        if (s.kind === 'cleanup') { var c = await cleanup(); result = 'cleanup: ' + c.removed.length + ' backup(s) removed'; }
        else {
          var b = await backup(s.kind, 'scheduled', null, s.name);
          result = b.backup_no + ' ok';
          if (s.verify) { var v = await verify(b.id, false, null); result += ', verified ' + (v.ok ? 'ok' : 'FAILED'); }
        }
      } catch (e) { result = 'failed: ' + e.message; }
      await db.query('UPDATE sys_backup_schedules SET last_run_at = NOW(), last_result = ? WHERE id = ?', [result.slice(0, 160), s.id]);
    }
    await require('./objectives').watch(); // alerts when a recovery objective is missed or met again
  } catch (e) {
    console.error('Backup scheduler:', e.message);
  }
}

function start() {
  if (state.timer) return;
  state.timer = setInterval(due, 60000);
  setTimeout(due, 20000);
}

/** the latest successful backup (backup_no, finished_at), or null: the read other modules use instead of the table */
async function lastGood() {
  return db.one("SELECT backup_no, finished_at FROM sys_backups WHERE status = 'ok' ORDER BY finished_at DESC LIMIT 1");
}

module.exports = { lastGood: lastGood, start: start, backup: backup, verify: verify, restore: restore, remove: remove, cleanup: cleanup, importFolder: importFolder,
  storage: storage, drives: drives, state: state, dirs: dirs, due: due, KINDS: KINDS, KEEP_ON_RESTORE: KEEP_ON_RESTORE };
