// Versioned schema migrations (SAD section 7.4).
//
// server/database/smartfarm.sql is the baseline. Its sections 001_system_foundation .. 006_hardware_backup are recorded in
// sys_schema_migrations (version, name, SHA-256) when the file is imported. Every later change of the schema or of reference
// data is a file server/database/migrations/NNN_name.sql (NNN = version, 007 onwards). At server start the files not yet
// recorded are applied in version order, statement by statement, and each is recorded with its checksum.
// A change that must look at the data first is a NNN_name.js file instead: it exports up(q, log), where q(sql, params) runs
// a query on the one connection of the migrations, and log(text) reports; it must be safe to run again after a failure.
//
// Rules:
// - an applied migration must not change: a file whose checksum differs from the recorded one stops the start;
// - a migration is applied only after every lower version: a missing lower version stops the start;
// - a migration that contains the line "-- smartfarm: backup" ("// smartfarm: backup" in a .js file) gets a database backup
//   before it runs (destructive changes);
// - MySQL cannot roll back DDL, so a failed migration is not recorded and stops the start with the failing statement.
//   Fix the database or the file, then start again; the statements before the failing one must be safe to repeat.
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var splitSql = require('../cli/db-setup').splitSql;

var DIR = path.join(__dirname, '..', '..', 'database', 'migrations');
var FILE = /^(\d{3,})_([a-z0-9_]+)\.(sql|js)$/;
var BACKUP_MARK = { sql: /^--\s*smartfarm:\s*backup\s*$/m, js: /^\/\/\s*smartfarm:\s*backup\s*$/m };

function sha256(text) { return crypto.createHash('sha256').update(text, 'utf8').digest('hex'); }

/** the migration files of a folder, by version: { version, name, file, sql, checksum, backup } */
function files(dir) {
  dir = dir || DIR;
  if (!fs.existsSync(dir)) return [];
  var seen = {};
  return fs.readdirSync(dir).filter(function (f) { return /\.(sql|js)$/i.test(f); }).map(function (f) {
    var m = FILE.exec(f);
    if (!m) throw new Error('Migration file name must be NNN_name.sql or NNN_name.js (lower case): ' + f);
    var version = parseInt(m[1], 10);
    if (seen[version]) throw new Error('Two migrations with version ' + version + ': ' + seen[version] + ', ' + f);
    seen[version] = f;
    // line endings do not change the checksum, so a checkout with CRLF and one with LF agree
    var sql = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n');
    return { version: version, name: f.replace(/\.(sql|js)$/, ''), file: f, kind: m[3], path: path.join(dir, f), sql: sql, checksum: sha256(sql),
      backup: BACKUP_MARK[m[3]].test(sql) };
  }).sort(function (a, b) { return a.version - b.version; });
}

async function ensureTable(q) {
  await q('CREATE TABLE IF NOT EXISTS `sys_schema_migrations` (`version` INT NOT NULL, `name` VARCHAR(120) NOT NULL, ' +
    '`checksum` CHAR(64) NOT NULL, `applied_at` DATETIME NOT NULL, PRIMARY KEY (`version`)) ENGINE=InnoDB');
}

/**
 * What is applied and what is pending. q(sql, params) runs a query on the database.
 * applied: recorded versions (baseline: recorded without a file); pending: files not recorded; changed: recorded files whose
 * checksum differs; gaps: pending files below the highest recorded version.
 */
async function status(q, dir) {
  await ensureTable(q);
  var rows = await q('SELECT version, name, checksum, applied_at FROM sys_schema_migrations ORDER BY version');
  var byVersion = {};
  rows.forEach(function (r) { byVersion[r.version] = r; });
  var fs_ = files(dir);
  var withFile = {};
  fs_.forEach(function (f) { withFile[f.version] = f; });
  var top = rows.length ? Number(rows[rows.length - 1].version) : 0;
  var pending = fs_.filter(function (f) { return !byVersion[f.version]; });
  return {
    version: top,
    applied: rows.map(function (r) {
      return { version: Number(r.version), name: r.name, applied_at: r.applied_at, baseline: !withFile[r.version] };
    }),
    pending: pending.map(function (f) { return { version: f.version, name: f.name, backup: f.backup }; }),
    changed: fs_.filter(function (f) { return byVersion[f.version] && byVersion[f.version].checksum !== f.checksum; })
      .map(function (f) { return { version: f.version, name: f.name }; }),
    gaps: pending.filter(function (f) { return f.version < top; }).map(function (f) { return { version: f.version, name: f.name }; })
  };
}

/**
 * Applies the pending migrations in order. opts.backup(migration) is awaited before a migration marked for backup;
 * opts.log(text) reports progress. Resolves to the applied { version, name } list; rejects (with .migration and .statement)
 * when a rule is broken or a statement fails.
 */
async function migrate(q, opts) {
  opts = opts || {};
  var log = opts.log || function () {};
  var st = await status(q, opts.dir);
  if (st.changed.length) {
    throw Object.assign(new Error('Applied migration changed since it ran: ' + st.changed.map(function (c) { return c.name; }).join(', ') +
      '. An applied migration must not be edited: put the change in a new migration.'), { code: 'MIGRATION_CHANGED' });
  }
  if (st.gaps.length) {
    throw Object.assign(new Error('Migration below the database version ' + st.version + ' was never applied: ' +
      st.gaps.map(function (g) { return g.name; }).join(', ') + '. Give it a version above ' + st.version + '.'), { code: 'MIGRATION_GAP' });
  }
  var todo = files(opts.dir).filter(function (f) { return st.pending.some(function (p) { return p.version === f.version; }); });
  var done = [];
  for (var i = 0; i < todo.length; i++) {
    var m = todo[i];
    if (m.backup) {
      if (!opts.backup) throw Object.assign(new Error(m.name + ' needs a backup first, and none can be taken here'), { code: 'MIGRATION_BACKUP' });
      log('Backing up the database before ' + m.name);
      await opts.backup(m);
    }
    if (m.kind === 'js') {
      log('Applying ' + m.name);
      delete require.cache[require.resolve(m.path)];
      try { await require(m.path).up(q, log); } catch (e) {
        throw Object.assign(new Error(m.name + ': ' + e.message),
          { code: 'MIGRATION_FAILED', migration: m.name, statement: e.sql ? String(e.sql).slice(0, 200) : undefined });
      }
    } else {
      var stmts = splitSql(m.sql);
      log('Applying ' + m.name + ' (' + stmts.length + ' statements)');
      for (var k = 0; k < stmts.length; k++) {
        try { await q(stmts[k]); } catch (e) {
          throw Object.assign(new Error(m.name + ', statement ' + (k + 1) + ' of ' + stmts.length + ': ' + e.message),
            { code: 'MIGRATION_FAILED', migration: m.name, statement: stmts[k].slice(0, 200) });
        }
      }
    }
    await q('INSERT INTO sys_schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, NOW())', [m.version, m.name, m.checksum]);
    done.push({ version: m.version, name: m.name });
  }
  return done;
}

/** a query function on one connection of the pool (session settings of a migration stay on it); release() returns it */
function oneConnection(pool) {
  return new Promise(function (resolve, reject) {
    pool.getConnection(function (err, cn) {
      if (err) return reject(err);
      resolve({
        q: function (sql, params) {
          return new Promise(function (res, rej) { cn.query(sql, params || [], function (e, rows) { if (e) rej(e); else res(rows); }); });
        },
        release: function () { cn.release(); }
      });
    });
  });
}

module.exports = { files: files, status: status, migrate: migrate, oneConnection: oneConnection, DIR: DIR };
