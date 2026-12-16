// Backup and recovery API (SRS chapter 11, DB-010, NFR-022, NFR-028, AC-021), mounted at /api/backup.
//   read (status, history, schedules, restores): backup or restore or system
//   take / verify / delete / import / cleanup a backup, edit schedules and folders: backup
//   restore: restore - the request must repeat the backup number (confirm) and give a reason
var express = require('express');
var fs = require('fs');
var path = require('path');
var db = require('../core/db');
var auth = require('../core/auth');
var h = require('../core/http');
var settings = require('../core/settings');
var maintenance = require('../core/maintenance');
var registers = require('../core/registers');
var backup = require('../backup');
var objectives = require('../backup/objectives');
var config = require('../core/config');

var router = express.Router();
var canSee = auth.requireAnyMenu(['backup', 'restore', 'system']);
var DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

router.use(canSee);

var REGS = [
  { key: 'schedules', table: 'sys_backup_schedules', label: 'Backup schedules', order: 'at_time',
    note: 'Scheduled backups run on the server at their time; a run missed while the server was off is made up within 6 hours. ' +
      'Cleanup removes backups older than the retention period but always keeps the newest successful ones.',
    validate: async function (v) {
      if (v.at_time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v.at_time || '')) throw h.fail(400, 'Time: HH:MM');
      if (v.days !== undefined) {
        var ds = String(v.days || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
        if (!ds.length || ds.some(function (x) { return DAY_NAMES.indexOf(x) < 0; })) throw h.fail(400, 'Days: Mon,Tue,Wed,Thu,Fri,Sat,Sun');
        v.days = ds.join(',');
      }
    },
    columns: [
      { key: 'name', label: 'Name', required: true, wide: true },
      { key: 'kind', label: 'Kind', type: 'select', options: backup.KINDS.concat(['cleanup']), required: true },
      { key: 'days', label: 'Days', def: 'Mon,Tue,Wed,Thu,Fri,Sat,Sun' }, { key: 'at_time', label: 'Time (HH:MM)', required: true },
      { key: 'verify', label: 'Verify after', type: 'bool', def: 1 }, { key: 'enabled', label: 'Enabled', type: 'bool', def: 1 },
      { key: 'last_run_at', label: 'Last run', form: false }, { key: 'last_result', label: 'Last result', form: false }] }
];
router.use('/reg', function (req, res, next) { return req.method === 'GET' ? next() : auth.requireMenu('backup')(req, res, next); }, registers.router('backup', REGS));

async function summary() {
  var last = await db.one("SELECT * FROM sys_backups WHERE status = 'success' ORDER BY started_at DESC, id DESC LIMIT 1");
  var lastDb = await db.one("SELECT backup_no, started_at FROM sys_backups WHERE status = 'success' AND kind IN ('database', 'full') ORDER BY started_at DESC, id DESC LIMIT 1");
  var lastVerified = await db.one("SELECT backup_no, verified_at, verify_status FROM sys_backups WHERE verified_at IS NOT NULL AND status = 'success' ORDER BY verified_at DESC LIMIT 1");
  var lastRecovery = await db.one("SELECT backup_no, verified_at FROM sys_backups WHERE verify_status = 'restore_ok' ORDER BY verified_at DESC LIMIT 1");
  var c = await db.one("SELECT SUM(status = 'success') AS ok, SUM(status = 'failed') AS failed, SUM(CASE WHEN status = 'success' THEN bytes ELSE 0 END) AS bytes, " +
    "SUM(status = 'success' AND verify_status = 'failed') AS verify_failed, SUM(status = 'failed' AND started_at > NOW() - INTERVAL 7 DAY) AS failed_7d FROM sys_backups");
  return { last: last, last_database: lastDb, last_verified: lastVerified, last_recovery_test: lastRecovery, kept: Number(c.ok || 0), failed: Number(c.failed || 0),
    failed_7d: Number(c.failed_7d || 0), verify_failed: Number(c.verify_failed || 0), bytes: Number(c.bytes || 0) };
}

router.get('/status', h.wrap(async function (req, res) {
  res.json({ summary: await summary(), storage: await backup.storage(), busy: backup.state.busy, maintenance: maintenance.on ? maintenance.reason : null,
    last_check: backup.state.last_check, schedules: await db.query('SELECT * FROM sys_backup_schedules ORDER BY at_time'),
    retention_days: await settings.num('backup.retention_days', 30), keep_min: await settings.num('backup.keep_min', 3), kinds: backup.KINDS,
    kept_on_restore: backup.KEEP_ON_RESTORE, objectives: await objectives.evaluate() });
}));

// recovery objectives: targets of this deployment against the schedules, the last good backup and measured restore times
router.get('/objectives', h.wrap(async function (req, res) { res.json(await objectives.evaluate()); }));

router.get('/backups', h.wrap(async function (req, res) {
  var where = ["b.status <> 'deleted'"];
  var params = [];
  if (req.query.all === '1') where = ['1 = 1'];
  if (req.query.kind) { where.push('b.kind = ?'); params.push(req.query.kind); }
  if (req.query.status) { where.push('b.status = ?'); params.push(req.query.status); }
  res.json(await db.query('SELECT b.*, u.full_name AS created_by_name FROM sys_backups b LEFT JOIN users u ON u.id = b.created_by WHERE ' + where.join(' AND ') +
    ' ORDER BY b.started_at DESC, b.id DESC LIMIT ' + Math.min(500, Number(req.query.limit) || 200), params));
}));

router.get('/backups/:id', h.wrap(async function (req, res) {
  var b = await db.one('SELECT b.*, u.full_name AS created_by_name FROM sys_backups b LEFT JOIN users u ON u.id = b.created_by WHERE b.id = ?', [req.params.id]);
  if (!b) throw h.fail(404, 'Backup not found');
  b.manifest = null;
  var mf = b.folder && path.join(b.folder, 'manifest.json');
  if (mf && fs.existsSync(mf)) { try { b.manifest = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch (e) { b.manifest = null; } }
  b.folder_exists = !!(b.folder && fs.existsSync(b.folder));
  b.mirror_exists = !!(b.mirror_folder && fs.existsSync(b.mirror_folder));
  b.restores = await db.query('SELECT r.*, u.full_name AS restored_by_name FROM sys_restores r LEFT JOIN users u ON u.id = r.restored_by WHERE r.backup_id = ? ORDER BY r.started_at DESC', [b.id]);
  res.json(b);
}));

router.post('/backups', auth.requireMenu('backup'), h.wrap(async function (req, res) {
  var b = req.body || {};
  var row = await backup.backup(b.kind || 'database', 'manual', req.user.id, b.note ? String(b.note).slice(0, 255) : null);
  if (b.verify) row = Object.assign(row, { verification: await backup.verify(row.id, false, req.user.id) });
  res.json(row);
}));

router.post('/backups/:id/verify', auth.requireMenu('backup'), h.wrap(async function (req, res) {
  res.json(await backup.verify(Number(req.params.id), !!(req.body && req.body.deep), req.user.id));
}));

router.post('/backups/:id/restore', auth.requireMenu('restore'), h.wrap(async function (req, res) {
  var b = req.body || {};
  var bk = await db.one('SELECT backup_no, trigger_type FROM sys_backups WHERE id = ?', [req.params.id]);
  if (!bk) throw h.fail(404, 'Backup not found');
  // an imported set was not made by this server: its database file runs as the database administrator, so only an
  // administrator restores it
  if (bk.trigger_type === 'imported' && req.user.role !== 'admin') throw h.fail(403, 'Only an administrator can restore an imported backup');
  if (String(b.confirm || '').trim() !== bk.backup_no) throw h.fail(400, 'Type the backup number ' + bk.backup_no + ' to confirm the restore');
  var reason = String(b.reason || '').trim();
  if (!reason) throw h.fail(400, 'Give the reason for the restore');
  var r = await backup.restore(Number(req.params.id), b.scope || 'database', req.user.id, reason.slice(0, 200));
  if ((b.scope || 'database') !== 'application') {
    // controller state and settings now come from the restored data
    try { await require('../hardware/client').acs.load(); } catch (e) { console.error('ACS reload after restore:', e.message); }
  }
  res.json(r);
}));

router.delete('/backups/:id', auth.requireMenu('backup'), h.wrap(async function (req, res) {
  res.json({ ok: await backup.remove(Number(req.params.id)) });
}));

router.get('/restores', h.wrap(async function (req, res) {
  res.json(await db.query('SELECT r.*, b.backup_no, b.kind, s.backup_no AS safety_backup_no, u.full_name AS restored_by_name FROM sys_restores r ' +
    'LEFT JOIN sys_backups b ON b.id = r.backup_id LEFT JOIN sys_backups s ON s.id = r.safety_backup_id LEFT JOIN users u ON u.id = r.restored_by ' +
    'ORDER BY r.started_at DESC, r.id DESC LIMIT 200'));
}));

router.get('/settings', h.wrap(async function (req, res) {
  var d = await backup.dirs();
  var t = await objectives.targets();
  res.json({ dir: d.dir, mirror_dir: d.mirror || '', retention_days: await settings.num('backup.retention_days', 30), keep_min: await settings.num('backup.keep_min', 3),
    rpo_target_h: t.rpo_h, rto_target_min: t.rto_min, rto_allowance_min: t.allowance_min });
}));

// folders the server hands out without a login (app.js): a backup there would publish the database
var SERVED = [path.join(config.serverDir, 'assets'), path.join(config.serverDir, 'frontend', 'public'), path.join(config.serverDir, 'frontend', 'build')];
function inside(child, parent) {
  var rel = path.relative(path.resolve(parent).toLowerCase(), path.resolve(child).toLowerCase());
  return rel === '' || (rel.slice(0, 2) !== '..' && !path.isAbsolute(rel));
}
function checkDir(p, label) {
  if (SERVED.some(function (x) { return inside(p, x); })) throw h.fail(400, label + ': not inside a folder the server publishes (' + p + ')');
  if (!path.isAbsolute(p)) throw h.fail(400, label + ' must be a full path, e.g. D:\\SmartFarmBackups');
  try {
    fs.mkdirSync(p, { recursive: true });
    var probe = path.join(p, '.smartfarm-write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
  } catch (e) {
    throw h.fail(400, label + ': the server cannot write to ' + p + ' (' + e.code + ')');
  }
  return path.resolve(p);
}

router.put('/settings', auth.requireMenu('backup'), h.wrap(async function (req, res) {
  var b = req.body || {};
  // where the database copies go is an administrator's choice
  if ((b.dir !== undefined || b.mirror_dir !== undefined) && req.user.role !== 'admin') throw h.fail(403, 'Only an administrator can change the backup folders');
  var out = {};
  if (b.dir !== undefined) out['backup.dir'] = String(b.dir).trim() ? checkDir(String(b.dir).trim(), 'Backup folder') : '';
  if (b.mirror_dir !== undefined) out['backup.mirror_dir'] = String(b.mirror_dir).trim() ? checkDir(String(b.mirror_dir).trim(), 'Second copy folder') : '';
  var dir = out['backup.dir'] !== undefined ? out['backup.dir'] : (await backup.dirs()).dir;
  if (out['backup.mirror_dir'] && dir && path.resolve(dir) === path.resolve(out['backup.mirror_dir'])) throw h.fail(400, 'The second copy must be in a different folder');
  if (b.retention_days !== undefined) {
    var days = Number(b.retention_days);
    if (!(days >= 1 && days <= 3650)) throw h.fail(400, 'Retention: 1 .. 3650 days');
    out['backup.retention_days'] = String(Math.round(days));
  }
  if (b.keep_min !== undefined) {
    var k = Number(b.keep_min);
    if (!(k >= 1 && k <= 100)) throw h.fail(400, 'Always keep: 1 .. 100 backups');
    out['backup.keep_min'] = String(Math.round(k));
  }
  [['rpo_target_h', 'backup.rpo_target_h', 1, 720, 'Recovery point objective: 1 .. 720 hours'],
    ['rto_target_min', 'backup.rto_target_min', 5, 10080, 'Recovery time objective: 5 .. 10080 minutes'],
    ['rto_allowance_min', 'backup.rto_allowance_min', 0, 10080, 'Time before a restore can start: 0 .. 10080 minutes']].forEach(function (x) {
    if (b[x[0]] === undefined) return;
    var v = Number(b[x[0]]);
    if (!(v >= x[2] && v <= x[3]) || b[x[0]] === '' || b[x[0]] === null) throw h.fail(400, x[4]);
    out[x[1]] = String(Math.round(v * 10) / 10);
  });
  await settings.set(out);
  res.json({ settings: await (async function () { var d = await backup.dirs(); return { dir: d.dir, mirror_dir: d.mirror || '' }; })(), storage: await backup.storage(), objectives: await objectives.evaluate() });
}));

router.get('/drives', h.wrap(async function (req, res) { res.json(await backup.drives()); }));

router.post('/import', auth.requireMenu('backup'), h.wrap(async function (req, res) {
  if (req.user.role !== 'admin') throw h.fail(403, 'Only an administrator can import a backup made elsewhere');
  res.json(await backup.importFolder((req.body || {}).folder, req.user.id));
}));

router.post('/cleanup', auth.requireMenu('backup'), h.wrap(async function (req, res) {
  res.json(await backup.cleanup());
}));

module.exports = router;
