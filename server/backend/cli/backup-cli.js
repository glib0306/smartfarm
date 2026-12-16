// Backups from the command line, used by the desktop app while the server is NOT running (SRS 14.4 update safeguards):
// before a new program version starts the first time the app takes a database backup, and it can
// restore that backup when the update has to be rolled back.
//   node server/backend/cli/backup-cli.js backup <database|config|application|full> [trigger=manual] [note]
//   node server/backend/cli/backup-cli.js restore <id | BK-yyyy-nnnn> [scope=database] [note]
//   node server/backend/cli/backup-cli.js list [n=10]
// Output: one JSON object on stdout; exit code 0 = ok, 1 = failed.
var db = require('../core/db');
var backup = require('../backup');

function out(o) { process.stdout.write(JSON.stringify(o) + '\n'); }

async function find(ref) {
  var b = /^\d+$/.test(String(ref)) ? await db.one('SELECT * FROM sys_backups WHERE id = ?', [Number(ref)])
    : await db.one('SELECT * FROM sys_backups WHERE backup_no = ?', [String(ref)]);
  if (!b) throw new Error('Backup not found: ' + ref);
  return b;
}

async function main(a) {
  if (a[0] === 'backup') {
    var row = await backup.backup(a[1] || 'database', a[2] || 'manual', null, a[3] || null);
    var v = await backup.verify(row.id, false, null);
    return Object.assign({ ok: v.verify_status === 'ok' }, row, { verify_status: v.verify_status, verify_note: v.verify_note });
  }
  if (a[0] === 'restore') {
    var b = await find(a[1]);
    var r = await backup.restore(b.id, a[2] || 'database', null, a[3] || 'restored from the desktop app');
    return Object.assign({ ok: r.status === 'success', backup_no: b.backup_no }, r);
  }
  if (a[0] === 'list') {
    return { ok: true, backups: await db.query("SELECT id, backup_no, kind, trigger_type, status, started_at, bytes, verify_status, note FROM sys_backups WHERE status <> 'deleted' " +
      'ORDER BY started_at DESC, id DESC LIMIT ' + Math.max(1, Math.min(100, Number(a[1]) || 10))) };
  }
  return { ok: false, message: 'usage: backup-cli.js backup <kind> [trigger] [note] | restore <id|backup_no> [scope] [note] | list [n]' };
}

main(process.argv.slice(2))
  .then(function (r) { out(r); process.exitCode = r.ok ? 0 : 1; })
  .catch(function (e) { out({ ok: false, code: e.code, message: e.message }); process.exitCode = 1; })
  .then(function () { db.pool.end(function () {}); });
