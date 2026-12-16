// Phase 6 backup and recovery test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/backup_test.ts [port]
// Covers SRS chapter 11 (manual backups of the database, the configuration and the application data, the second copy
// on another folder / drive, backup history, checksum verification and detection of a damaged file, the recovery
// test by trial restore, restoration with a safety backup and the maintenance answer while it runs, configuration and
// application restore, import of a backup set, cleanup), DB-010 / NFR-022 / NFR-028 / AC-021 and the permissions.
// RUN IT LAST: it restores the database to the state of its own backup (taken at the start, so nothing is lost).
import * as http from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
interface Res<T = any> { status: number; body: T }

function call<T = any>(method: string, p: string, body?: unknown, token?: string): Promise<Res<T>> {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api' + p, method, headers: h }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        let j: any;
        try { j = JSON.parse(s); } catch (e) { j = s; }
        resolve({ status: res.statusCode || 0, body: j });
      });
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message as any }));
    if (data) req.write(data);
    req.end();
  });
}
let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  const extra = info !== undefined && !ok ? ' ' + (typeof info === 'string' ? info : JSON.stringify(info).slice(0, 400)) : '';
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + extra);
}
async function login(u: string): Promise<string> { return (await call('POST', '/auth/login', { username: u, password: '1234' })).body.token; }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function copyDir(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  fs.readdirSync(from).forEach((f) => fs.copyFileSync(path.join(from, f), path.join(to, f)));
}

async function main(): Promise<void> {
  let admin = await login('admin');
  const security = await login('security');
  const op = await login('acs_operator');
  check('logins', admin && security && op);

  // ------------------------------------------------------------------ permissions
  check('ACS operator cannot see backups', (await call('GET', '/backup/status', null, op)).status === 403);
  check('security officer sees backups', (await call('GET', '/backup/status', null, security)).status === 200);
  check('security officer cannot change folders without the right', (await call('PUT', '/backup/settings', { retention_days: 31 }, op)).status === 403);

  // ------------------------------------------------------------------ settings and storage
  const orig = (await call('GET', '/backup/settings', null, admin)).body;
  check('settings', orig.dir && orig.retention_days > 0, orig);
  check('relative folder refused', (await call('PUT', '/backup/settings', { mirror_dir: 'backups2' }, admin)).status === 400);
  check('second copy in the same folder refused', (await call('PUT', '/backup/settings', { mirror_dir: orig.dir }, admin)).status === 400);
  check('retention 0 refused', (await call('PUT', '/backup/settings', { retention_days: 0 }, admin)).status === 400);
  const mirror = path.join(os.tmpdir(), 'smartfarm-backup-test-mirror');
  const sv = await call('PUT', '/backup/settings', { mirror_dir: mirror }, admin);
  check('second copy folder set', sv.status === 200 && sv.body.settings.mirror_dir === path.resolve(mirror) && fs.existsSync(mirror), sv.body);
  check('storage check knows the drives', sv.body.storage.primary_drive && sv.body.storage.mirror_drive && sv.body.storage.database_drive, sv.body.storage);
  const drives = (await call('GET', '/backup/drives', null, admin)).body;
  check('drive list', Array.isArray(drives) && (process.platform !== 'win32' || drives.some((d: any) => d.drive === 'C:')), drives);

  // ------------------------------------------------------------------ backups
  check('unknown kind refused', (await call('POST', '/backup/backups', { kind: 'everything' }, admin)).status === 400);
  check('security officer may back up but not restore', (await call('POST', '/backup/backups/1/restore', { confirm: 'x', reason: 'x' }, security)).status === 403);
  const [b1, b2] = await Promise.all([call('POST', '/backup/backups', { kind: 'database', note: 'backup test', verify: true }, security),
    (async () => { await sleep(150); return call('POST', '/backup/backups', { kind: 'config' }, admin); })()]);
  check('database backup with verification', b1.status === 200 && b1.body.status === 'success' && b1.body.verification.verify_status === 'ok' && b1.body.tables_n > 100 && b1.body.rows_n > 10000, b1.body);
  check('a second backup at the same time is refused (busy)', b2.status === 409 && /Busy/.test(b2.body.error), b2.body);
  const db1 = b1.body;
  check('backup has a second copy', db1.mirror_folder && fs.existsSync(path.join(db1.mirror_folder, 'manifest.json')), db1.mirror_folder);
  check('backup files and manifest', ['database.sql.gz', 'manifest.json'].every((f) => fs.existsSync(path.join(db1.folder, f))));
  const det = (await call('GET', '/backup/backups/' + db1.id, null, security)).body;
  check('backup detail with manifest', det.manifest && det.manifest.format === 'smartfarm-backup/1' && det.manifest.files.every((f: any) => /^[0-9a-f]{64}$/.test(f.sha256)) && det.folder_exists && det.mirror_exists, det.manifest && det.manifest.files);
  const cfg = (await call('POST', '/backup/backups', { kind: 'config' }, admin)).body;
  check('configuration backup', cfg.status === 'success' && fs.existsSync(path.join(cfg.folder, 'config.json.gz')), cfg);
  const app = (await call('POST', '/backup/backups', { kind: 'application' }, admin)).body;
  check('application data backup', app.status === 'success' && app.files >= 1 && app.bytes > 100000, app);
  const hist = (await call('GET', '/backup/backups', null, security)).body as any[];
  check('backup history', [db1.id, cfg.id, app.id].every((id) => hist.some((b) => b.id === id)) && hist.every((b) => b.backup_no && b.kind && b.status));

  // ------------------------------------------------------------------ verification: damaged file detected
  const cfgFile = path.join(cfg.folder, 'config.json.gz');
  fs.appendFileSync(cfgFile, 'x');
  const bad = (await call('POST', '/backup/backups/' + cfg.id + '/verify', { deep: false }, admin)).body;
  check('damaged file detected', bad.verify_status === 'failed' && /primary copy: .*damaged/i.test(bad.verify_note), bad);
  check('the second copy is checked separately and still good', /second copy ok/.test(bad.verify_note), bad.verify_note);
  const rmC = await call('DELETE', '/backup/backups/' + cfg.id, null, admin);
  check('damaged backup deleted', rmC.status === 200 && !fs.existsSync(cfg.folder), rmC.body);
  check('deleted backup cannot be restored', (await call('POST', '/backup/backups/' + cfg.id + '/restore', { confirm: cfg.backup_no, reason: 'x' }, admin)).status === 409);

  // ------------------------------------------------------------------ recovery test (trial restore)
  const deep = (await call('POST', '/backup/backups/' + db1.id + '/verify', { deep: true }, admin)).body;
  check('recovery test: trial restore identical', deep.verify_status === 'restore_ok' && /identical/.test(deep.verify_note), deep);
  check('recovery test: its duration is recorded', typeof deep.verify_seconds === 'number' && deep.verify_seconds >= 0, deep.verify_seconds);

  // ------------------------------------------------------------------ restore of the database
  const marker = 'RST-' + (Date.now() % 100000);
  const mk = await call('POST', '/hw/d/r/devices', { device_no: marker, name: 'Made after the backup', category: 'gateway', interface: 'tcp' }, admin);
  check('a record made after the backup', mk.status === 200);
  const nAudit = (await call('GET', '/system/audit?limit=1', null, admin)).body;
  check('wrong confirmation refused', (await call('POST', '/backup/backups/' + db1.id + '/restore', { confirm: 'BK-0', reason: 'test' }, admin)).status === 400);
  check('restore without a reason refused', (await call('POST', '/backup/backups/' + db1.id + '/restore', { confirm: db1.backup_no }, admin)).status === 400);
  const pending = call('POST', '/backup/backups/' + db1.id + '/restore', { scope: 'database', confirm: db1.backup_no, reason: 'backup test: restore' }, admin);
  let done = false;
  let saw503 = false;
  let backupAnswered = false;
  pending.then(() => { done = true; });
  while (!done) {
    const r = await call('GET', '/hw/overview', null, admin);
    if (r.status === 503 && r.body.maintenance) {
      saw503 = true;
      backupAnswered = backupAnswered || (await call('GET', '/backup/status', null, admin)).status === 200;
    }
    await sleep(150);
  }
  const rs = await pending;
  check('database restored', rs.status === 200 && rs.body.status === 'success' && rs.body.tables_n > 100, rs.body);
  check('safety backup taken first', rs.body.safety_backup_no && rs.body.safety_backup_id, rs.body);
  check('the API answered "maintenance" during the restore', saw503);
  check('the backup console answered during the restore', backupAnswered);
  admin = await login('admin');
  const after = (await call('GET', '/hw/devices', null, admin)).body as any[];
  check('record made after the backup is gone', Array.isArray(after) && !after.some((d) => d.device_no === marker), after.length);
  const hist2 = (await call('GET', '/backup/backups?all=1', null, admin)).body as any[];
  check('backup history survives the restore', [db1.id, app.id, rs.body.safety_backup_id].every((id) => hist2.some((b) => b.id === id)));
  const audit2 = (await call('GET', '/system/audit?limit=1', null, admin)).body;
  check('audit trail survives the restore', audit2.total >= nAudit.total, [nAudit.total, audit2.total]);
  const rl = (await call('GET', '/backup/restores', null, admin)).body as any[];
  check('restore recorded', rl.some((r) => r.backup_id === db1.id && r.status === 'success' && r.safety_backup_no && String(r.note).indexOf('backup test: restore') === 0), rl[0]);
  const ok2 = (await call('GET', '/hw/acs/overview', null, admin)).body;
  check('ACS works on the restored data', ok2.controllers && ok2.controllers.length === 4);

  // ------------------------------------------------------------------ configuration and application restore
  await call('PUT', '/backup/settings', { retention_days: 45 }, admin);
  const full = (await call('POST', '/backup/backups', { kind: 'config', note: 'config with retention 45' }, admin)).body;
  await call('PUT', '/backup/settings', { retention_days: 46 }, admin);
  const rc = await call('POST', '/backup/backups/' + full.id + '/restore', { scope: 'config', confirm: full.backup_no, reason: 'backup test: config' }, admin);
  check('configuration restored', rc.status === 200 && rc.body.status === 'success', rc.body);
  check('setting back to the backup value', (await call('GET', '/backup/settings', null, admin)).body.retention_days === 45);
  const ra = await call('POST', '/backup/backups/' + app.id + '/restore', { scope: 'application', confirm: app.backup_no, reason: 'backup test: application' }, admin);
  check('application data restored', ra.status === 200 && ra.body.status === 'success' && ra.body.rows_n > 0, ra.body);
  check('scope must match the backup', (await call('POST', '/backup/backups/' + app.id + '/restore', { scope: 'database', confirm: app.backup_no, reason: 'x' }, admin)).status >= 400);

  // ------------------------------------------------------------------ import from external media
  check('registered folder is not imported twice', (await call('POST', '/backup/import', { folder: db1.folder }, admin)).status === 409);
  check('folder without a backup refused', (await call('POST', '/backup/import', { folder: os.tmpdir() }, admin)).status === 404);
  const ext = path.join(os.tmpdir(), 'smartfarm-backup-test-usb', path.basename(db1.folder));
  copyDir(db1.folder, ext);
  const im = await call('POST', '/backup/import', { folder: ext }, admin);
  check('backup set imported', im.status === 200 && im.body.trigger_type === 'imported', im.body);
  const iv = (await call('POST', '/backup/backups/' + im.body.id + '/verify', { deep: false }, admin)).body;
  check('imported set verified', iv.verify_status === 'ok', iv);
  check('imported set removed', (await call('DELETE', '/backup/backups/' + im.body.id, null, admin)).status === 200);

  // ------------------------------------------------------------------ status, cleanup, service
  const cl = await call('POST', '/backup/cleanup', {}, admin);
  check('cleanup', cl.status === 200 && Array.isArray(cl.body.removed), cl.body);
  const st = (await call('GET', '/backup/status', null, admin)).body;
  check('status: last backup and recovery test', st.summary.last && st.summary.last_recovery_test && st.summary.kept >= 2, st.summary);
  check('status: schedules', st.schedules.length >= 4 && st.schedules.some((s: any) => s.kind === 'database'));
  const sys = (await call('GET', '/system/status', null, admin)).body;
  const svc = sys.services.find((s: any) => s.key === 'backup');
  check('backup service running', svc && svc.status === 'running', svc);
  check('schedules register', (await call('GET', '/backup/reg/r/schedules', null, admin)).body.length >= 4);
  check('schedule with bad days refused', (await call('POST', '/backup/reg/r/schedules', { name: 'x', kind: 'database', at_time: '03:00', days: 'Funday' }, admin)).status === 400);

  // ------------------------------------------------------------------ recovery objectives (RPO / RTO)
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const gap: (s: any[]) => number | null = require('../backend/backup/objectives').plannedGap;
  check('planned RPO: the longest gap between scheduled database backups', gap([{ kind: 'database', days: 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', at_time: '22:00', enabled: 1 },
    { kind: 'full', days: 'Sun', at_time: '02:00', enabled: 1 }, { kind: 'config', days: 'Mon', at_time: '12:00', enabled: 1 }]) === 24 &&
    gap([{ kind: 'full', days: 'Sun', at_time: '02:00', enabled: 1 }]) === 168 && gap([{ kind: 'database', days: 'Mon', at_time: '01:00', enabled: 0 }]) === null &&
    gap([{ kind: 'database', days: 'Mon,Fri', at_time: '06:00', enabled: 1 }]) === 96);
  const sec2 = await login('security');
  const op2 = await login('acs_operator');
  const ob = (await call('GET', '/backup/objectives', null, sec2)).body;
  check('objectives: the targets, the planned and current recovery point', ob.targets && ob.targets.rpo_h > 0 && ob.rpo.planned_h > 0 &&
    ob.rpo.current_h !== null && ob.rpo.current_h < 1 && ob.rpo.last_backup, ob);
  check('objectives: the restore time measured by the recovery test and the restore', ob.rto.measured && ob.rto.measurements.length >= 1 &&
    ob.rto.measurements.some((m: any) => m.source === 'database restore') && Math.abs(ob.rto.estimate_min - (ob.targets.allowance_min + ob.rto.load_min)) < 0.11, ob.rto);
  check('objectives: shown in the status', st.objectives && st.objectives.targets);
  check('objective targets: out of range refused', (await call('PUT', '/backup/settings', { rpo_target_h: 0 }, admin)).status === 400 &&
    (await call('PUT', '/backup/settings', { rto_target_min: 'soon' }, admin)).status === 400 &&
    (await call('PUT', '/backup/settings', { rto_allowance_min: -1 }, admin)).status === 400);
  check('objective targets: only with the backup right', (await call('PUT', '/backup/settings', { rpo_target_h: 12 }, op2)).status === 403);
  const tight = await call('PUT', '/backup/settings', { rto_target_min: 5, rto_allowance_min: 10, rpo_target_h: 12 }, admin);
  check('a missed recovery time objective is reported', tight.status === 200 && tight.body.objectives.rto.state === 'over' && !tight.body.objectives.ok &&
    tight.body.objectives.rpo.planned_state === 'over' && tight.body.objectives.notes.some((n: string) => /restore is estimated/.test(n)), tight.body.objectives);
  const os2 = (await call('GET', '/backup/settings', null, admin)).body;
  check('objective targets are saved', os2.rto_target_min === 5 && os2.rto_allowance_min === 10 && os2.rpo_target_h === 12, os2);
  await call('PUT', '/backup/settings', { rpo_target_h: orig.rpo_target_h, rto_target_min: orig.rto_target_min, rto_allowance_min: orig.rto_allowance_min }, admin);

  // settings back as they were
  await call('PUT', '/backup/settings', { mirror_dir: orig.mirror_dir, retention_days: orig.retention_days }, admin);
  // remove the backup sets this test made (each run adds four, about 7 MB) and its second-copy folder
  const mine = [db1.id, app.id, full.id, rs.body.safety_backup_id].filter(Boolean);
  const removedAll = (await Promise.all(mine.map((id: number) => call('DELETE', '/backup/backups/' + id, null, admin)))).every((r) => r.status === 200);
  check('the test removes the backup sets it made', removedAll && mine.length === 4, mine);
  for (const dir of [mirror, path.dirname(ext)]) { try { fs.rmdirSync(dir, { recursive: true }); } catch (e) { /* in use: left for the next run */ } }
  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nAll backup checks passed');
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
