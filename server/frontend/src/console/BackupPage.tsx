// Backup and recovery (SRS chapter 11, DB-010, NFR-022, NFR-028, AC-021; mockup 5): manual and scheduled backups of the
// database, the configuration and the application data, the backup history with checksum verification and recovery
// tests (trial restore into a scratch database), restoration with a safety backup taken first, and the storage check
// that backups are not kept only on the database's drive.
// Permissions: backup (take, verify, delete, schedules, folders), restore (restore).
import React, { useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import { del, post, put } from '../api';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../components/ui';
import { Field, Kpi, useApi, useQueryParam } from '../components/common';
import { RegisterTab, useAction, useMeta } from '../components/kit';
import { UserLike, ago, can } from '../../../../cps/cpsKit';
import { BackupDetail, BackupRow, BackupStatus, Drive, ObjectiveState, RecoveryObjectives, RestoreRow, Storage } from './types';

const KIND_TEXT: Record<string, string> = {
  database: 'Database (all tables)', config: 'Configuration (settings, roles, permissions, schedules, config files)',
  application: 'Application data (farm photos and images)', full: 'Full (database + configuration + application data)'
};
export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '-';
  if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}
const VERIFY_LABEL: Record<string, string> = { ok: 'checksums ok', failed: 'FAILED', restore_ok: 'recovery tested' };
function VerifyTag({ b }: { b: BackupRow }) {
  if (!b.verify_status) return <span className="small muted">not verified</span>;
  return <span className={'small ' + (b.verify_status === 'failed' ? 'text-bad' : 'text-good')} title={b.verify_note || ''}>{VERIFY_LABEL[b.verify_status]}</span>;
}

function NewBackup({ kinds, onClose, onDone }: { kinds: string[]; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState('full');
  const [note, setNote] = useState('');
  const [verify, setVerify] = useState(true);
  const [run, busy] = useAction(() => { onDone(); onClose(); });
  return (
    <Modal title="Back up now" onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" disabled={busy} onClick={() => run(() => post<BackupRow>('/backup/backups', { kind, note, verify }),
        (r: BackupRow) => r.backup_no + ' done (' + bytes(r.bytes) + ')')} variant="contained" color="primary">{busy ? 'Backing up ...' : 'Start backup'}</Button>
    </>}>
      <Field label="What">{kinds.map((k) => (
        <FormControlLabel key={k} className="radio-line" label={KIND_TEXT[k] || k} control={<Radio size="small" name="kind" checked={kind === k} onChange={() => setKind(k)} />} />
      ))}</Field>
      <Field label="Note"><TextField type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. before the season start" inputProps={{ maxLength: 200 }} fullWidth /></Field>
      <FormControlLabel className="small" label="verify the checksums right after the backup" control={<Checkbox size="small" checked={verify} onChange={(e) => setVerify(e.target.checked)} />} />
      <p className="small muted">The database is dumped from one consistent snapshot while the system keeps running. The set is written to the backup folder and copied to the second folder.</p>
    </Modal>
  );
}

function RestoreDialog({ b, keep, onClose, onDone }: { b: BackupDetail; keep: string[]; onClose: () => void; onDone: () => void }) {
  const scopes = b.kind === 'full' ? ['database', 'config', 'application'] : [b.kind];
  const [scope, setScope] = useState(scopes[0]);
  const [confirm, setConfirm] = useState('');
  const [reason, setReason] = useState('');
  const [res, setRes] = useState<RestoreRow | null>(null);
  const [run, busy] = useAction((r: RestoreRow) => { setRes(r); onDone(); });
  return (
    <Modal title={'Restore from ' + b.backup_no} onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>{res ? 'Close' : 'Cancel'}</Button>
      {!res && <Button className="btn btn-danger" disabled={busy || confirm.trim() !== b.backup_no || !reason.trim()} onClick={() => run(() => post<RestoreRow>('/backup/backups/' + b.id + '/restore', { scope, confirm, reason }), 'Restore finished')} color="error">{busy ? 'Restoring ...' : 'Restore'}</Button>}
    </>}>
      {res ? (
        <div>
          <p><StatusPill status={res.status} /> {res.detail}</p>
          {res.safety_backup_no && <p className="small">The state before the restore is kept as {res.safety_backup_no}.</p>}
          {res.scope === 'database' && <p className="small muted">Sign in again if your session ends: user accounts now come from the backup.</p>}
        </div>
      ) : <>
        <Alert className="small" severity="warning">
          {scope === 'database' ? <>The database goes back to {b.started_at}. Everything entered since then is replaced. First a safety backup of the current
            database is taken; during the restore the system answers "maintenance" and the background jobs pause; if anything fails, the safety backup is loaded back.
            Kept as they are: {keep.join(', ')}.</>
            : scope === 'config' ? <>Settings, role permissions, user grants and backup schedules go back to {b.started_at}. Configuration files are compared, not overwritten.</>
              : <>The farm photos and images are written back from the backup.</>}
        </Alert>
        {scopes.length > 1 && <Field label="Restore">{scopes.map((s) => (
          <FormControlLabel key={s} className="radio-line" label={KIND_TEXT[s]} control={<Radio size="small" name="scope" checked={scope === s} onChange={() => setScope(s)} />} />
        ))}</Field>}
        <Field label="Reason"><TextField type="text" value={reason} onChange={(e) => setReason(e.target.value)} inputProps={{ maxLength: 200 }} fullWidth /></Field>
        <Field label={'Type ' + b.backup_no + ' to confirm'}><TextField type="text" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" fullWidth /></Field>
      </>}
    </Modal>
  );
}

function BackupModal({ id, user, keep, onClose, onChanged }: { id: number; user: UserLike; keep: string[]; onClose: () => void; onChanged: () => void }) {
  const [b, reload] = useApi<BackupDetail>('/backup/backups/' + id);
  const [restore, setRestore] = useState(false);
  const changed = () => { reload(); onChanged(); };
  const [run, busy] = useAction(changed);
  const mayB = can(user, 'backup');
  if (!b) return <Modal title="Backup" onClose={onClose}><Loading /></Modal>;
  const ok = b.status === 'success';
  return (
    <Modal wide title={b.backup_no + ' · ' + b.kind} onClose={onClose} footer={<>
      {mayB && ok && <Button className="btn" disabled={busy} onClick={() => run(() => post<BackupRow>('/backup/backups/' + b.id + '/verify', { deep: false }), (r: BackupRow) => 'Verification: ' + (r.verify_status || '-'))}>Verify checksums</Button>}
      {mayB && ok && <Button className="btn" disabled={busy} onClick={() => run(() => post<BackupRow>('/backup/backups/' + b.id + '/verify', { deep: true }), (r: BackupRow) => 'Recovery test: ' + (r.verify_status || '-'))} title="Loads the backup into a scratch database and compares every table">{busy ? 'Working ...' : 'Recovery test'}</Button>}
      {can(user, 'restore') && ok && <Button className="btn btn-danger" onClick={() => setRestore(true)} color="error">Restore ...</Button>}
      {mayB && b.status !== 'running' && b.status !== 'deleted' && <Button className="btn" disabled={busy} onClick={() => { if (window.confirm('Delete ' + b.backup_no + ' and its files?')) run(() => del('/backup/backups/' + b.id), 'Deleted').then(onClose); }}>Delete</Button>}
      <Button className="btn btn-primary" onClick={onClose} variant="contained" color="primary">Close</Button>
    </>}>
      <div className="grid g2">
        <Table className="table" size="small"><TableBody>
          <TableRow><TableCell>Content</TableCell><TableCell>{KIND_TEXT[b.kind]}</TableCell></TableRow>
          <TableRow><TableCell>Status</TableCell><TableCell><StatusPill status={b.status} /> {b.trigger_type}{b.created_by_name ? ' · ' + b.created_by_name : ''}</TableCell></TableRow>
          <TableRow><TableCell>Time</TableCell><TableCell>{b.started_at} → {b.finished_at || '-'}</TableCell></TableRow>
          <TableRow><TableCell>Size</TableCell><TableCell>{bytes(b.bytes)} in {b.files || 0} files{b.tables_n ? ' · ' + b.tables_n + ' tables, ' + (b.rows_n || 0).toLocaleString() + ' rows' : ''}</TableCell></TableRow>
          <TableRow><TableCell>Folder</TableCell><TableCell className="small mono">{b.folder || '-'} {b.folder ? (b.folder_exists ? '' : <span className="text-bad">(missing)</span>) : null}</TableCell></TableRow>
          <TableRow><TableCell>Second copy</TableCell><TableCell className="small mono">{b.mirror_folder || <span className="text-bad">none</span>} {b.mirror_folder && !b.mirror_exists ? <span className="text-bad">(missing)</span> : null}</TableCell></TableRow>
          <TableRow><TableCell>Verification</TableCell><TableCell><VerifyTag b={b} />{b.verified_at ? ' · ' + b.verified_at : ''}{b.verify_note ? <div className="small">{b.verify_note}</div> : null}</TableCell></TableRow>
          {b.error ? <TableRow><TableCell>Error</TableCell><TableCell className="text-bad">{b.error}</TableCell></TableRow> : null}
          {b.note ? <TableRow><TableCell>Note</TableCell><TableCell>{b.note}</TableCell></TableRow> : null}
          {b.manifest_sha256 ? <TableRow><TableCell>Manifest SHA-256</TableCell><TableCell className="small mono">{b.manifest_sha256}</TableCell></TableRow> : null}
        </TableBody></Table>
        <div>
          {b.manifest ? <>
            <h4 style={{ marginTop: 0 }}>Files</h4>
            <DataTable rows={b.manifest.files} rowKey={(f) => f.name} columns={[{ key: 'name', label: 'File' }, { key: 'bytes', label: 'Size', align: 'right', render: (f) => bytes(f.bytes) },
              { key: 'sha256', label: 'SHA-256', render: (f) => <span className="small mono">{f.sha256.slice(0, 16)}…</span> }]} />
            {b.manifest.tables.length ? <>
              <h4>Largest tables</h4>
              <DataTable rows={b.manifest.tables.slice().sort((x, y) => y.rows - x.rows).slice(0, 8)} rowKey={(t) => t.name} columns={[{ key: 'name', label: 'Table' },
                { key: 'rows', label: 'Rows', align: 'right', render: (t) => t.rows.toLocaleString() }]} />
            </> : null}
          </> : <p className="small muted">No manifest: the backup folder is missing or the backup failed.</p>}
          {b.restores.length ? <>
            <h4>Restores from this backup</h4>
            <DataTable rows={b.restores} rowKey={(r) => r.id} columns={[{ key: 'started_at', label: 'Time' }, { key: 'scope', label: 'Scope' },
              { key: 'status', label: 'Result', render: (r) => <StatusPill status={r.status} /> }, { key: 'by', label: 'By', render: (r) => r.restored_by_name || '-' }]} />
          </> : null}
        </div>
      </div>
      {restore && <RestoreDialog b={b} keep={keep} onClose={() => setRestore(false)} onDone={changed} />}
    </Modal>
  );
}

function StorageBox({ s }: { s: Storage }) {
  return (
    <div>
      {s.warning ? <Alert className="small" severity="warning">{s.warning}</Alert> : <div className="reg-note">The second copy is on drive {s.mirror_drive}, not only on the drive of the database ({s.database_drive}).</div>}
      <Table className="table" size="small"><TableBody>
        <TableRow><TableCell>Backup folder</TableCell><TableCell className="small mono">{s.dir} <b>({s.primary_drive})</b></TableCell></TableRow>
        <TableRow><TableCell>Second copy</TableCell><TableCell className="small mono">{s.mirror_dir || <span className="text-bad">not set</span>}{s.mirror_drive ? <b> ({s.mirror_drive})</b> : null}</TableCell></TableRow>
        <TableRow><TableCell>Database files</TableCell><TableCell className="small mono">{s.database_datadir || '-'}{s.database_drive ? <b> ({s.database_drive})</b> : null}</TableCell></TableRow>
      </TableBody></Table>
    </div>
  );
}

function DriveList({ drives }: { drives: Drive[] }) {
  if (!drives.length) return <p className="small muted">The drive list is not available on this server.</p>;
  return (
    <DataTable rows={drives} rowKey={(d) => d.drive} columns={[
      { key: 'drive', label: 'Drive', render: (d) => <b>{d.drive}</b> }, { key: 'label', label: 'Label' }, { key: 'type', label: 'Type' },
      { key: 'free', label: 'Free', align: 'right', render: (d) => bytes(d.free) }, { key: 'size', label: 'Size', align: 'right', render: (d) => bytes(d.size) },
      { key: 'use', label: 'Used', render: (d) => (d.size ? <span className="meter"><i style={{ width: Math.round((1 - (d.free || 0) / d.size) * 100) + '%' }} /></span> : null) }]} />
  );
}

const STATE_TEXT: Record<ObjectiveState, string> = { ok: 'met', over: 'missed', unknown: 'not measured' };
function ObjectiveRow({ label, value, target, state, sub }: { label: string; value: string; target: string; state: ObjectiveState; sub?: string }) {
  return (
    <TableRow>
      <TableCell>{label}{sub && <div className="small muted">{sub}</div>}</TableCell>
      <TableCell align="right"><b>{value}</b></TableCell>
      <TableCell align="right" className="small">{target}</TableCell>
      <TableCell><Chip className={'pill pill-' + (state === 'ok' ? 'ok' : state === 'over' ? 'fail' : 'unknown')} label={STATE_TEXT[state]} size="small" /></TableCell>
    </TableRow>
  );
}

// recovery point and recovery time objectives of this deployment (SAD 15) against the schedules, the last good backup
// and the restore times really measured
export function ObjectivesBox({ o }: { o: RecoveryObjectives }) {
  const h = (v: number | null) => (v === null ? '-' : v + ' h');
  const m = o.rto.measured;
  return (
    <>
      <Table size="small" className="table">
        <TableBody>
          <ObjectiveRow label="Recovery point, planned" sub="longest gap between scheduled database backups" value={o.rpo.planned_h === null ? 'none' : h(o.rpo.planned_h)}
            target={'≤ ' + o.targets.rpo_h + ' h'} state={o.rpo.planned_state} />
          <ObjectiveRow label="Recovery point, now" sub={o.rpo.last_backup ? 'since ' + o.rpo.last_backup.backup_no : 'no good database backup'} value={h(o.rpo.current_h)}
            target={'≤ ' + o.targets.rpo_h + ' h'} state={o.rpo.current_state} />
          <ObjectiveRow label="Recovery time, estimated" value={o.rto.estimate_min === null ? '-' : Math.round(o.rto.estimate_min) + ' min'} target={'≤ ' + o.targets.rto_min + ' min'}
            state={o.rto.state} sub={m ? o.rto.allowance_min + ' min to get ready + ' + o.rto.load_min + ' min to load (' + m.source + ' of ' + m.backup_no + ', ' + m.seconds + ' s' +
              (o.rto.scaled_to_rows ? ', scaled to ' + o.rto.scaled_to_rows.toLocaleString() + ' rows' : '') + ')' : 'run a recovery test to measure it'} />
        </TableBody>
      </Table>
      {o.notes.map((n) => <Alert key={n} className="small" severity="warning" sx={{ mt: 1 }}>{n}</Alert>)}
      <p className="small muted">Targets are set for this farm under Settings. A missed objective raises a system alert.</p>
    </>
  );
}

function OverviewTab({ st, user, reload, open }: { st: BackupStatus; user: UserLike; reload: () => void; open: (id: number) => void }) {
  const [list] = useApi<BackupRow[]>('/backup/backups?limit=8');
  const [nb, setNb] = useState(false);
  const s = st.summary;
  return (
    <>
      {st.maintenance && <Alert severity="warning"><b>Maintenance:</b> {st.maintenance}</Alert>}
      {st.busy && <Alert className="small" severity="warning">Running now: {st.busy}</Alert>}
      <div className="kpi-row">
        <Kpi label="Last backup" value={s.last ? ago(s.last.started_at) : 'never'} sub={s.last ? s.last.backup_no + ' · ' + s.last.kind : 'take the first backup'} tone={s.last ? null : 'bad'} />
        <Kpi label="Last database backup" value={s.last_database ? ago(s.last_database.started_at) : 'never'} sub={s.last_database ? s.last_database.backup_no : ''}
          tone={!s.last_database || Date.now() - new Date(s.last_database.started_at.replace(' ', 'T')).getTime() > 2 * 86400000 ? 'bad' : 'good'} />
        <Kpi label="Last recovery test" value={s.last_recovery_test ? ago(s.last_recovery_test.verified_at) : 'never'} sub={s.last_recovery_test ? s.last_recovery_test.backup_no : 'run one from a backup'} />
        <Kpi label="Backups kept" value={s.kept} sub={bytes(s.bytes)} />
        <Kpi label="Failed (7 days)" value={s.failed_7d} tone={s.failed_7d ? 'bad' : null} sub={s.verify_failed ? s.verify_failed + ' failed verification' : ''} />
      </div>
      <div className="grid g2">
        <Panel title="Recent backups" extra={can(user, 'backup') ? <Button className="btn btn-primary" disabled={!!st.busy} onClick={() => setNb(true)} variant="contained" color="primary">Back up now</Button> : null}>
          {!list ? <Loading /> : <DataTable rows={list} rowKey={(b) => b.id} onRowClick={(b) => open(b.id)} empty="No backups yet" columns={[
            { key: 'backup_no', label: 'Backup', render: (b) => <b>{b.backup_no}</b> }, { key: 'kind', label: 'Kind' },
            { key: 'started_at', label: 'Time', render: (b) => <span className="small">{b.started_at.slice(0, 16)}</span> },
            { key: 'trigger_type', label: 'Trigger', render: (b) => <span className="small">{b.trigger_type.replace('_', ' ')}</span> },
            { key: 'bytes', label: 'Size', align: 'right', render: (b) => bytes(b.bytes) }, { key: 'status', label: 'Status', render: (b) => <StatusPill status={b.status} /> },
            { key: 'verify', label: 'Verification', render: (b) => <VerifyTag b={b} /> }]} />}
        </Panel>
        <div className="stack">
          {st.objectives && <Panel title="Recovery objectives"><ObjectivesBox o={st.objectives} /></Panel>}
          <Panel title="Where the backups are"><StorageBox s={st.storage} /></Panel>
          <Panel title="Schedules">
            <DataTable rows={st.schedules} rowKey={(x) => x.id} columns={[
              { key: 'name', label: 'Schedule' }, { key: 'when', label: 'When', render: (x) => <span className="small">{x.days.split(',').length === 7 ? 'daily' : x.days} {x.at_time}</span> },
              { key: 'enabled', label: '', render: (x) => (x.enabled ? '' : <span className="small muted">off</span>) },
              { key: 'last', label: 'Last run', render: (x) => <span className="small">{x.last_run_at ? ago(x.last_run_at) + ' · ' + (x.last_result || '') : 'not yet'}</span> }]} />
            <p className="small muted">Kept {st.retention_days} days; the newest {st.keep_min} successful backups are always kept. Scheduler checked {st.last_check || 'not yet'}.</p>
          </Panel>
        </div>
      </div>
      {nb && <NewBackup kinds={st.kinds} onClose={() => setNb(false)} onDone={reload} />}
    </>
  );
}

function HistoryTab({ open, reloadKey }: { open: (id: number) => void; reloadKey: number }) {
  const [kind, setKind] = useState('');
  const [all, setAll] = useState(false);
  const [rows] = useApi<BackupRow[]>('/backup/backups?limit=500' + (kind ? '&kind=' + kind : '') + (all ? '&all=1' : '') + '&k=' + reloadKey);
  return (
    <Panel title="Backup history" extra={<span className="row">
      <TextField select value={kind} onChange={(e) => setKind(e.target.value)} inputProps={{ 'aria-label': 'Kind' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All kinds</MenuItem>{Object.keys(KIND_TEXT).map((k) => <MenuItem key={k} value={k}>{k}</MenuItem>)}</TextField>
      <FormControlLabel className="small" label="include deleted" control={<Checkbox size="small" checked={all} onChange={(e) => setAll(e.target.checked)} />} />
    </span>}>
      {!rows ? <Loading /> : <DataTable rows={rows} rowKey={(b) => b.id} maxHeight={620} onRowClick={(b) => open(b.id)} empty="No backups" columns={[
        { key: 'backup_no', label: 'Backup', render: (b) => <b>{b.backup_no}</b> }, { key: 'kind', label: 'Kind' }, { key: 'trigger_type', label: 'Trigger', render: (b) => b.trigger_type.replace('_', ' ') },
        { key: 'started_at', label: 'Started' }, { key: 'dur', label: 'Took', align: 'right', render: (b) => (b.finished_at ? Math.round((new Date(b.finished_at.replace(' ', 'T')).getTime() - new Date(b.started_at.replace(' ', 'T')).getTime()) / 1000) + ' s' : '-') },
        { key: 'bytes', label: 'Size', align: 'right', render: (b) => bytes(b.bytes) },
        { key: 'rows_n', label: 'Rows', align: 'right', render: (b) => (b.rows_n ? b.rows_n.toLocaleString() : '-') },
        { key: 'mirror', label: '2nd copy', render: (b) => (b.mirror_folder ? 'yes' : <span className="muted">no</span>) },
        { key: 'status', label: 'Status', render: (b) => <StatusPill status={b.status} /> }, { key: 'verify', label: 'Verification', render: (b) => <VerifyTag b={b} /> },
        { key: 'by', label: 'By', render: (b) => <span className="small">{b.created_by_name || 'scheduler'}</span> },
        { key: 'note', label: 'Note', render: (b) => <span className={'small' + (b.error ? ' text-bad' : '')}>{b.error || b.note || ''}</span> }]} />}
    </Panel>
  );
}

function RestoresTab() {
  const [rows] = useApi<RestoreRow[]>('/backup/restores');
  return (
    <Panel title="Restores and recovery">
      <p className="small muted">Every restore is recorded with the backup it came from and the safety backup taken just before it. Recovery tests (trial restores into a scratch database) are shown in the backup history as "recovery tested".</p>
      {!rows ? <Loading /> : <DataTable rows={rows} rowKey={(r) => r.id} empty="No restores yet" columns={[
        { key: 'started_at', label: 'Time' }, { key: 'backup_no', label: 'From' }, { key: 'scope', label: 'Scope' },
        { key: 'status', label: 'Result', render: (r) => <StatusPill status={r.status} /> },
        { key: 'n', label: 'Restored', render: (r) => <span className="small">{r.tables_n ? r.tables_n + ' tables, ' : ''}{r.rows_n !== null ? r.rows_n.toLocaleString() + (r.scope === 'application' ? ' files' : ' rows') : ''}</span> },
        { key: 'safety', label: 'Safety backup', render: (r) => r.safety_backup_no || '-' }, { key: 'by', label: 'By', render: (r) => r.restored_by_name || '-' },
        { key: 'note', label: 'Reason / error', render: (r) => <span className={'small' + (r.error ? ' text-bad' : '')}>{r.error || r.note || ''}</span> }]} />}
    </Panel>
  );
}

function SettingsTab({ user, reload }: { user: UserLike; reload: () => void }) {
  const [cfg, reloadCfg] = useApi<{ dir: string; mirror_dir: string; retention_days: number; keep_min: number; rpo_target_h: number; rto_target_min: number; rto_allowance_min: number }>('/backup/settings');
  const [drives] = useApi<Drive[]>('/backup/drives');
  const [st] = useApi<BackupStatus>('/backup/status');
  const [form, setForm] = useState<{ dir: string; mirror_dir: string; retention_days: string; keep_min: string; rpo: string; rto: string; allowance: string } | null>(null);
  const [folder, setFolder] = useState('');
  const [run, busy] = useAction(() => { reloadCfg(); reload(); setForm(null); });
  const may = can(user, 'backup');
  if (!cfg) return <Loading />;
  const f = form || { dir: cfg.dir, mirror_dir: cfg.mirror_dir, retention_days: String(cfg.retention_days), keep_min: String(cfg.keep_min),
    rpo: String(cfg.rpo_target_h), rto: String(cfg.rto_target_min), allowance: String(cfg.rto_allowance_min) };
  const set = (k: keyof typeof f, v: string) => setForm({ ...f, [k]: v });
  return (
    <div className="grid g2">
      <Panel title="Backup folders, retention and recovery objectives">
        <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
          <Field label="Backup folder" hint="full path on the server; created if missing"><TextField type="text" value={f.dir} disabled={!may} onChange={(e) => set('dir', e.target.value)} fullWidth /></Field>
          <Field label="Second copy folder" hint="on another drive (USB disk, second disk or network share), not the drive of the database">
            <TextField type="text" value={f.mirror_dir} disabled={!may} placeholder="e.g. E:\SmartFarmBackups" onChange={(e) => set('mirror_dir', e.target.value)} fullWidth /></Field>
          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Field label="Keep backups (days)"><TextField type="number" value={f.retention_days} disabled={!may} onChange={(e) => set('retention_days', e.target.value)} inputProps={{ min: 1 }} fullWidth /></Field>
            <Field label="Always keep the newest"><TextField type="number" value={f.keep_min} disabled={!may} onChange={(e) => set('keep_min', e.target.value)} inputProps={{ min: 1 }} fullWidth /></Field>
          </div>
          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
            <Field label="Recovery point objective (h)" hint="recent data the farm accepts to lose"><TextField type="number" value={f.rpo} disabled={!may} onChange={(e) => set('rpo', e.target.value)} inputProps={{ min: 1, max: 720 }} fullWidth /></Field>
            <Field label="Recovery time objective (min)" hint="time the farm accepts to be without the system"><TextField type="number" value={f.rto} disabled={!may} onChange={(e) => set('rto', e.target.value)} inputProps={{ min: 5 }} fullWidth /></Field>
            <Field label="Time before a restore can start (min)" hint="server computer, MariaDB, backup drive ready"><TextField type="number" value={f.allowance} disabled={!may} onChange={(e) => set('allowance', e.target.value)} inputProps={{ min: 0 }} fullWidth /></Field>
          </div>
        </div>
        {may && <div className="row" style={{ marginTop: 8 }}>
          <Button className="btn btn-primary" disabled={busy || !form} onClick={() => run(() => put('/backup/settings', { dir: f.dir, mirror_dir: f.mirror_dir, retention_days: Number(f.retention_days), keep_min: Number(f.keep_min),
            rpo_target_h: Number(f.rpo), rto_target_min: Number(f.rto), rto_allowance_min: Number(f.allowance) }), 'Saved')} variant="contained" color="primary">Save</Button>
          <Button className="btn" disabled={busy} onClick={() => run(() => post<{ removed: string[] }>('/backup/cleanup', {}), (r: { removed: string[] }) => 'Cleanup: ' + r.removed.length + ' backup(s) removed')}>Run cleanup now</Button>
        </div>}
        {st && <div style={{ marginTop: 12 }}><StorageBox s={st.storage} /></div>}
      </Panel>
      <div className="stack">
        <Panel title="Drives of the server">{!drives ? <Loading /> : <DriveList drives={drives} />}</Panel>
        {may && (
          <Panel title="Import a backup set">
            <p className="small muted">A backup set copied from another computer or a USB drive can be registered here, then verified and restored.</p>
            <div className="row">
              <TextField type="text" style={{ flex: 1 }} value={folder} placeholder="E:\SmartFarmBackups\BK-2026-0012_20261201-220000" onChange={(e) => setFolder(e.target.value)} />
              <Button className="btn" disabled={busy || !folder.trim()} onClick={() => run(() => post<BackupRow>('/backup/import', { folder }), (r: BackupRow) => 'Imported as ' + r.backup_no)}>Import</Button>
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}

export default function BackupPage({ user }: { user: UserLike }) {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [st, reload] = useApi<BackupStatus>('/backup/status');
  const [meta] = useMeta('/backup/reg');
  const [sel, setSel] = useState<number | null>(null);
  const [key, setKey] = useState(0);
  const changed = () => { reload(); setKey((k) => k + 1); };
  return (
    <div>
      <PageTitle>Backup &amp; restore</PageTitle>
      <Tabs active={tab} onChange={setTab} tabs={[{ key: 'overview', label: 'Overview' }, { key: 'history', label: 'Backup history' }, { key: 'restores', label: 'Restores' },
        { key: 'schedules', label: 'Schedules' }, { key: 'settings', label: 'Storage & settings' }]} />
      {!st ? <Loading /> : <div key={key}>
        {tab === 'overview' && <OverviewTab st={st} user={user} reload={changed} open={setSel} />}
        {tab === 'history' && <HistoryTab open={setSel} reloadKey={key} />}
        {tab === 'restores' && <RestoresTab />}
        {tab === 'schedules' && <Panel title="Backup schedules"><RegisterTab area="/backup/reg" reg="schedules" meta={meta} onChanged={reload} /></Panel>}
        {tab === 'settings' && <SettingsTab user={user} reload={reload} />}
      </div>}
      {sel !== null && st && <BackupModal id={sel} user={user} keep={st.kept_on_restore} onClose={() => setSel(null)} onChanged={changed} />}
    </div>
  );
}
