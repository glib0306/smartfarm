// Server console (SRS 5.4 / 9 / 11): services, database, real-time service, audit trail, login history.
// Every value is read from the running server (/api/system/*).
import React, { ChangeEvent, useCallback, useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { api } from '../api';
import { RealtimeMessage, useRealtime } from '../realtime';
import { DataTable, Loading, PageTitle, Panel, notifyError } from '../components/ui';

type Row = Record<string, any>;
interface Service { key: string; name: string; type: string; port: number | null; status: string; note?: string | null; error?: string | null }
interface LanIf { interface: string; address: string; netmask: string }
interface DbGroup { key: string; label: string; tables: number; rows: number; bytes: number }
interface DbTable { name: string; group: string; engine: string; row_estimate: number; bytes: number }
interface DbStatus {
  ok: boolean; error?: string; name: string; version: string; host: string; port: number; tables: number; rows_estimate: number; bytes: number;
  ping_ms: number; pool: { open: number; limit: number; free: number }; groups: DbGroup[]; table_list: DbTable[];
}
interface Status {
  mode: string;
  host: { hostname: string; platform: string; uptime_s: number; total_mem: number; free_mem: number; cpus: number; lan: LanIf[] };
  process: { uptime_s: number; rss: number; node: string; pid: number };
  database: DbStatus;
  websocket: { active_connections: number; messages_sent: number };
  services: Service[];
}
interface RealtimeInfo {
  path: string; started_at: string; active_connections: number;
  channels: Array<{ channel: string; description: string; subscribers: number }>;
  clients: Array<{ user_id: number | null; ip: string; connected_at: string; channels: string[] }>;
}
type LiveMsg = RealtimeMessage & { _id: number };
interface Page<T> { rows: T[]; total: number; limit: number; offset: number }
interface AuditPage extends Page<Row> { last_24h: Array<{ system_code: string; n: number }> }
interface LoginPage extends Page<Row> {
  policy: { maxFailedLogins: number; lockoutMinutes: number };
  today: { ok: number; failed: number };
  locked: Array<{ username: string }>;
}

function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = Number(n);
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return v.toFixed(v >= 100 || i === 0 ? 0 : 1) + ' ' + u[i];
}
function dur(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return (d ? d + ' d ' : '') + (h ? h + ' h ' : '') + m + ' min';
}
function when(t: string | null | undefined): string { return t ? new Date(t).toLocaleString() : '–'; }

const SVC_PILL: Record<string, string> = { running: 'pill-running', stopped: 'pill-stopped', error: 'pill-fault', pending: 'pill-pending' };

function useStatus(intervalMs: number): [Status | null, () => void] {
  const [d, setD] = useState<Status | null>(null);
  const load = useCallback(() => { api<Status>('/system/status').then(setD).catch(notifyError); }, []);
  useEffect(() => { load(); const t = setInterval(load, intervalMs || 10000); return () => clearInterval(t); }, [load, intervalMs]);
  return [d, load];
}

export function ServerStatus() {
  const [d, load] = useStatus(10000);
  if (!d) return <Loading text="Reading server status..." />;
  const memUsed = d.host.total_mem - d.host.free_mem;
  return (
    <div>
      <PageTitle right={<Button className="btn" onClick={load}>Refresh</Button>}>Server status & services</PageTitle>
      <div className="kpi-row">
        <div className="kpi-card"><span className="l">Host</span><span className="v sm">{d.host.hostname}</span><span className="s">{d.host.platform} · {d.mode}</span></div>
        <div className="kpi-card"><span className="l">Server uptime</span><span className="v sm">{dur(d.process.uptime_s)}</span><span className="s">host up {dur(d.host.uptime_s)}</span></div>
        <div className="kpi-card"><span className="l">Memory (host)</span><span className="v sm">{Math.round(100 * memUsed / d.host.total_mem)} %</span><span className="s">{bytes(memUsed)} of {bytes(d.host.total_mem)}</span></div>
        <div className="kpi-card"><span className="l">Server process</span><span className="v sm">{bytes(d.process.rss)}</span><span className="s">Node {d.process.node} · PID {d.process.pid} · {d.host.cpus} CPUs</span></div>
        <div className="kpi-card"><span className="l">Database</span><span className="v sm">{d.database.ok ? d.database.ping_ms + ' ms' : 'error'}</span><span className="s">{d.database.ok ? `${d.database.tables} tables · ${bytes(d.database.bytes)}` : d.database.error}</span></div>
        <div className="kpi-card"><span className="l">Real-time clients</span><span className="v sm">{d.websocket.active_connections}</span><span className="s">{d.websocket.messages_sent} messages sent</span></div>
      </div>
      <div className="grid g2">
        <Panel title="Services">
          <DataTable rows={d.services} rowKey={(r) => r.key} columns={[
            { key: 'name', label: 'Service' }, { key: 'type', label: 'Runs on' }, { key: 'port', label: 'Port', render: (r) => r.port || '–' },
            { key: 'status', label: 'Status', render: (r) => <span className={'pill ' + (SVC_PILL[r.status] || '')}>{r.status}</span> },
            { key: 'note', label: 'Note', render: (r) => r.error || r.note || '' }]} />
        </Panel>
        <Panel title="Network (LAN clients connect here)">
          <DataTable rows={d.host.lan} rowKey={(r) => r.interface + r.address} empty="No LAN interface" columns={[
            { key: 'interface', label: 'Interface' }, { key: 'address', label: 'Address' }, { key: 'netmask', label: 'Netmask' },
            { key: 'url', label: 'Open from another PC', render: (r) => `http://${r.address}:${d.services[0].port}` }]} />
        </Panel>
      </div>
    </div>
  );
}

export function ServerDatabase() {
  const [d, load] = useStatus(30000);
  const [group, setGroup] = useState('');
  if (!d) return <Loading />;
  const db = d.database;
  if (!db.ok) return <Alert severity="warning">Database unavailable: {db.error}</Alert>;
  const tables = db.table_list.filter((t) => !group || t.group === group);
  return (
    <div>
      <PageTitle right={<Button className="btn" onClick={load}>Refresh</Button>}>Database · {db.name}</PageTitle>
      <div className="kpi-row">
        <div className="kpi-card"><span className="l">Server</span><span className="v sm">{db.version}</span><span className="s">{db.host}:{db.port}</span></div>
        <div className="kpi-card"><span className="l">Tables</span><span className="v sm">{db.tables}</span><span className="s">≈ {db.rows_estimate.toLocaleString()} rows</span></div>
        <div className="kpi-card"><span className="l">Size</span><span className="v sm">{bytes(db.bytes)}</span><span className="s">data + indexes</span></div>
        <div className="kpi-card"><span className="l">Connection pool</span><span className="v sm">{db.pool.open}/{db.pool.limit}</span><span className="s">{db.pool.free} idle</span></div>
      </div>
      <div className="grid g-side">
        <Panel title="Tables by system (SRS prefixes)">
          <DataTable rows={db.groups} rowKey={(r) => r.key} onRowClick={(r) => setGroup(group === r.key ? '' : r.key)} selectedKey={group} columns={[
            { key: 'label', label: 'Group' }, { key: 'tables', label: 'Tables', align: 'right' },
            { key: 'rows', label: 'Rows ≈', align: 'right', render: (r) => r.rows.toLocaleString() }, { key: 'bytes', label: 'Size', align: 'right', render: (r) => bytes(r.bytes) }]} />
          <div className="small muted" style={{ marginTop: 6 }}>Click a group to filter. Prototype tables get SRS prefixes as their areas are rebuilt.</div>
        </Panel>
        <Panel title={`Tables${group ? ' · ' + group : ''} (${tables.length})`}>
          <DataTable rows={tables} rowKey={(r) => r.name} maxHeight={520} columns={[
            { key: 'name', label: 'Table' }, { key: 'group', label: 'Group' }, { key: 'engine', label: 'Engine' },
            { key: 'row_estimate', label: 'Rows ≈', align: 'right', render: (r) => r.row_estimate.toLocaleString() },
            { key: 'bytes', label: 'Size', align: 'right', render: (r) => bytes(r.bytes) }]} />
        </Panel>
      </div>
      <SlowQueries />
    </div>
  );
}

let liveSeq = 0;
export function ServerRealtime() {
  const [d, setD] = useState<RealtimeInfo | null>(null);
  const [live, setLive] = useState<LiveMsg[]>([]);
  const load = useCallback(() => { api<RealtimeInfo>('/system/realtime').then(setD).catch(notifyError); }, []);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  useRealtime(['erp.events', 'mes.events', 'cps.events', 'acs.devices', 'system.alerts'], (m: RealtimeMessage) => setLive((s) => [{ ...m, _id: ++liveSeq }].concat(s).slice(0, 100)));
  if (!d) return <Loading />;
  return (
    <div>
      <PageTitle right={<span className="small muted">ws://…{d.path} · started {when(d.started_at)}</span>}>Real-time service (WebSocket)</PageTitle>
      <div className="grid g2">
        <Panel title="Channels">
          <DataTable rows={d.channels} rowKey={(r) => r.channel} columns={[
            { key: 'channel', label: 'Channel' }, { key: 'description', label: 'Carries' }, { key: 'subscribers', label: 'Subscribers', align: 'right' }]} />
        </Panel>
        <Panel title={`Connected clients (${d.active_connections})`}>
          <DataTable rows={d.clients} rowKey={(r) => r.connected_at + r.ip + r.user_id} columns={[
            { key: 'user_id', label: 'User id' }, { key: 'ip', label: 'Address' }, { key: 'connected_at', label: 'Since', render: (r) => when(r.connected_at) },
            { key: 'channels', label: 'Channels', render: (r) => r.channels.join(', ') }]} />
        </Panel>
      </div>
      <Panel title="Live messages (this browser, newest first)" style={{ marginTop: 12 }}>
        <DataTable rows={live} rowKey={(r) => r._id} empty="Waiting for messages..." maxHeight={360} columns={[
          { key: 'at', label: 'Time', render: (r) => new Date(r.at || '').toLocaleTimeString() }, { key: 'channel', label: 'Channel' }, { key: 'event', label: 'Event' },
          { key: 'data', label: 'Data', render: (r) => <code className="small">{JSON.stringify(r.data).slice(0, 140)}</code> }]} />
      </Panel>
    </div>
  );
}

function Pager({ total, limit, offset, onChange }: { total: number; limit: number; offset: number; onChange: (offset: number) => void }) {
  return (
    <div className="row small">
      <Button className="btn" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>‹ Newer</Button>
      <span>{total === 0 ? 0 : offset + 1}–{Math.min(total, offset + limit)} of {total}</span>
      <Button className="btn" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>Older ›</Button>
    </div>
  );
}

type AuditKey = 'system' | 'username' | 'action' | 'from' | 'to';
export function ServerAudit() {
  const [q, setQ] = useState<Record<AuditKey, string>>({ system: '', username: '', action: '', from: '', to: '' });
  const [offset, setOffset] = useState(0);
  const [d, setD] = useState<AuditPage | null>(null);
  const load = useCallback(() => {
    const p = (Object.keys(q) as AuditKey[]).filter((k) => q[k]).map((k) => k + '=' + encodeURIComponent(q[k]));
    api<AuditPage>('/system/audit?limit=50&offset=' + offset + (p.length ? '&' + p.join('&') : '')).then(setD).catch(notifyError);
  }, [q, offset]);
  useEffect(() => { load(); }, [load]);
  const set = (k: AuditKey) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setOffset(0); setQ({ ...q, [k]: e.target.value }); };
  return (
    <div>
      <PageTitle>Audit trail</PageTitle>
      <Panel title="Every change made through ERP, MES, CPS and the console" extra={d && <span className="small muted">last 24 h: {d.last_24h.map((s) => s.system_code + ' ' + s.n).join(' · ') || 'none'}</span>}>
        <div className="row" style={{ marginBottom: 10 }}>
          <label className="field-inline">System<TextField select value={q.system} onChange={set('system')} SelectProps={{ displayEmpty: true }} sx={{ minWidth: 100 }}>
            <MenuItem value="">All</MenuItem>{['ERP', 'MES', 'CPS', 'SYS'].map((s) => <MenuItem key={s} value={s}>{s}</MenuItem>)}</TextField></label>
          <label className="field-inline">Action<TextField select value={q.action} onChange={set('action')} SelectProps={{ displayEmpty: true }} sx={{ minWidth: 100 }}>
            <MenuItem value="">All</MenuItem>{['POST', 'PUT', 'PATCH', 'DELETE'].map((s) => <MenuItem key={s} value={s}>{s}</MenuItem>)}</TextField></label>
          <label className="field-inline">User<TextField type="text" value={q.username} onChange={set('username')} sx={{ width: 120 }} /></label>
          <label className="field-inline">From<TextField type="date" value={q.from} onChange={set('from')} /></label>
          <label className="field-inline">To<TextField type="date" value={q.to} onChange={set('to')} /></label>
        </div>
        {!d ? <Loading /> : (
          <>
            <DataTable rows={d.rows} rowKey={(r) => r.id} maxHeight={560} columns={[
              { key: 'occurred_at', label: 'Time', render: (r) => when(r.occurred_at) }, { key: 'system_code', label: 'System' },
              { key: 'username', label: 'User', render: (r) => r.username || '–' }, { key: 'action', label: 'Action' }, { key: 'path', label: 'Path' },
              { key: 'status_code', label: 'Result', render: (r) => <span className={'pill ' + (r.status_code < 400 ? 'pill-approved' : 'pill-fault')}>{r.status_code}</span> },
              { key: 'duration_ms', label: 'ms', align: 'right' }, { key: 'ip', label: 'Address' },
              { key: 'detail', label: 'Detail', render: (r) => <span className="small muted" title={r.detail}>{(r.detail || '').slice(0, 60)}</span> }]} />
            <Pager total={d.total} limit={d.limit} offset={d.offset} onChange={setOffset} />
          </>
        )}
      </Panel>
    </div>
  );
}

export function ServerLogins() {
  const [offset, setOffset] = useState(0);
  const [filter, setFilter] = useState('');
  const [d, setD] = useState<LoginPage | null>(null);
  const load = useCallback(() => { api<LoginPage>('/system/logins?limit=50&offset=' + offset + (filter ? '&success=' + filter : '')).then(setD).catch(notifyError); }, [offset, filter]);
  useEffect(() => { load(); }, [load]);
  useRealtime(['system.alerts'], (m: RealtimeMessage) => { if (m.event === 'account-locked') load(); });
  if (!d) return <Loading />;
  return (
    <div>
      <PageTitle right={<span className="small muted">Lock after {d.policy.maxFailedLogins} failures for {d.policy.lockoutMinutes} min</span>}>Login history</PageTitle>
      <div className="kpi-row">
        <div className="kpi-card"><span className="l">Successful logins today</span><span className="v">{d.today.ok}</span></div>
        <div className="kpi-card"><span className="l">Failed logins today</span><span className="v">{d.today.failed}</span></div>
        <div className="kpi-card"><span className="l">Locked accounts</span><span className="v">{d.locked.length}</span>
          <span className="s">{d.locked.map((l) => l.username).join(', ') || 'none'}</span></div>
      </div>
      <Panel title="Attempts" extra={(
        <TextField select value={filter} onChange={(e) => { setOffset(0); setFilter(e.target.value); }} SelectProps={{ displayEmpty: true }} sx={{ minWidth: 120 }}>
          <MenuItem value="">All</MenuItem><MenuItem value="1">Successful</MenuItem><MenuItem value="0">Failed</MenuItem>
        </TextField>)}>
        <DataTable rows={d.rows} rowKey={(r) => r.id} maxHeight={560} columns={[
          { key: 'occurred_at', label: 'Time', render: (r) => when(r.occurred_at) }, { key: 'username', label: 'User name' },
          { key: 'success', label: 'Result', render: (r) => <span className={'pill ' + (r.success ? 'pill-approved' : 'pill-fault')}>{r.success ? 'success' : 'failed'}</span> },
          { key: 'reason', label: 'Reason', render: (r) => r.reason || '' }, { key: 'ip', label: 'Address' },
          { key: 'user_agent', label: 'Client', render: (r) => <span className="small muted">{(r.user_agent || '').slice(0, 50)}</span> }]} />
        <Pager total={d.total} limit={d.limit} offset={d.offset} onChange={setOffset} />
      </Panel>
    </div>
  );
}

interface AiTask { engine: string; task: string; runs: number; failed: number; avg_ms: number; max_ms: number; last_at: string }
interface AiRun { id: number; finished_at: string; engine: string; task: string; ms: number; ok: number; error: string | null; in_bytes: number; out_bytes: number }
interface AiLog { days: number; keep_days: number; tasks: AiTask[]; recent: AiRun[]; lost_rows: number }
const AI_ENGINE: Record<string, string> = { python: 'Analytics (Python)', llm: 'Language model' };

// the AI inference log (GET /api/system/inference-log, core/inferenceLog.js): every run of the analytics engine and the local language model
export function ServerAiRuns() {
  const [days, setDays] = useState(7);
  const [d, setD] = useState<AiLog | null>(null);
  const load = useCallback(() => { api<AiLog>('/system/inference-log?days=' + days).then(setD).catch(notifyError); }, [days]);
  useEffect(() => { load(); }, [load]);
  if (!d) return <Loading />;
  const runs = d.tasks.reduce((s, t) => s + t.runs, 0);
  const failed = d.tasks.reduce((s, t) => s + t.failed, 0);
  const slowest = d.tasks.reduce((m, t) => Math.max(m, t.max_ms), 0);
  return (
    <div>
      <PageTitle right={<div className="row">
        <TextField select size="small" value={days} onChange={(e: ChangeEvent<HTMLInputElement>) => setDays(Number(e.target.value))}>
          {[1, 7, 30, 90].map((n) => <MenuItem key={n} value={n}>{n === 1 ? 'Last day' : 'Last ' + n + ' days'}</MenuItem>)}
        </TextField>
        <Button className="btn" onClick={load}>Refresh</Button></div>}>AI runs</PageTitle>
      <div className="kpi-row">
        <div className="kpi-card"><span className="l">Runs</span><span className="v sm">{runs}</span><span className="s">{d.tasks.length} tasks</span></div>
        <div className="kpi-card"><span className="l">Failed</span><span className="v sm">{failed}</span><span className="s">{runs ? Math.round(failed / runs * 1000) / 10 + ' %' : '–'}</span></div>
        <div className="kpi-card"><span className="l">Longest run</span><span className="v sm">{slowest ? (slowest / 1000).toFixed(1) + ' s' : '–'}</span><span className="s">kept {d.keep_days} days</span></div>
      </div>
      <Panel title={'By task (' + (days === 1 ? 'last day' : 'last ' + days + ' days') + ')'}>
        <DataTable<AiTask> rows={d.tasks} rowKey={(r) => r.engine + ':' + r.task} empty="No AI run in this period" columns={[
          { key: 'engine', label: 'Engine', render: (r) => AI_ENGINE[r.engine] || r.engine }, { key: 'task', label: 'Task', render: (r) => <span className="mono">{r.task}</span> },
          { key: 'runs', label: 'Runs', align: 'right' }, { key: 'failed', label: 'Failed', align: 'right', render: (r) => r.failed ? <span className="text-bad">{r.failed}</span> : '0' },
          { key: 'avg_ms', label: 'Mean ms', align: 'right' }, { key: 'max_ms', label: 'Max ms', align: 'right' }, { key: 'last_at', label: 'Last', render: (r) => when(r.last_at) }]} />
      </Panel>
      <Panel title="Latest runs">
        <DataTable<AiRun> rows={d.recent} rowKey={(r) => String(r.id)} maxHeight={420} empty="No AI run yet" columns={[
          { key: 'finished_at', label: 'Finished', render: (r) => when(r.finished_at) }, { key: 'engine', label: 'Engine', render: (r) => AI_ENGINE[r.engine] || r.engine },
          { key: 'task', label: 'Task', render: (r) => <span className="mono">{r.task}</span> }, { key: 'ms', label: 'ms', align: 'right' },
          { key: 'ok', label: 'Result', render: (r) => r.ok ? 'ok' : <span className="text-bad" style={{ whiteSpace: 'normal' }}>{r.error}</span> },
          { key: 'in_bytes', label: 'In', align: 'right', render: (r) => bytes(r.in_bytes) }, { key: 'out_bytes', label: 'Out', align: 'right', render: (r) => bytes(r.out_bytes) }]} />
        <div className="small muted" style={{ marginTop: 6 }}>Every run of the analytics engine (predictions, optimisation, training, ONNX export) and every answer of the
          local language model. The inputs are not kept.{d.lost_rows ? ' ' + d.lost_rows + ' rows could not be written since the server started.' : ''}</div>
      </Panel>
    </div>
  );
}

interface SlowGroup { sql: string; count: number; avg_ms: number; max_ms: number; last_ms: number; last_at: string }
/** statements slower than the threshold since the server started (GET /api/system/slow-queries, core/db.js) */
function SlowQueries() {
  const [d, setD] = useState<{ threshold_ms: number; since: string; groups: SlowGroup[] } | null>(null);
  const load = useCallback(() => { api('/system/slow-queries').then(setD).catch(notifyError); }, []);
  useEffect(() => { load(); }, [load]);
  if (!d) return null;
  return (
    <Panel title={'Slow queries (over ' + d.threshold_ms + ' ms, since ' + d.since.slice(0, 16).replace('T', ' ') + ')'} extra={<Button className="btn" onClick={load}>Refresh</Button>}>
      <DataTable<SlowGroup> rows={d.groups} rowKey={(r) => r.sql} maxHeight={360} empty="No slow statement since the server started" columns={[
        { key: 'sql', label: 'Statement', render: (r) => <code style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>{r.sql}</code> },
        { key: 'count', label: 'Times', align: 'right' }, { key: 'avg_ms', label: 'Mean ms', align: 'right' },
        { key: 'max_ms', label: 'Max ms', align: 'right' }, { key: 'last_at', label: 'Last', render: (r) => r.last_at.slice(0, 19).replace('T', ' ') }]} />
      <div className="small muted" style={{ marginTop: 6 }}>Grouped by the statement text; the values are not kept. The time includes waiting for a free database connection.
        The threshold is the DB_SLOW_MS environment variable (default 500 ms).</div>
    </Panel>
  );
}
