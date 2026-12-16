// The overviews of the server console areas in the layout of the server screens (mock-ups "Services", "API &
// WebSocket", "Database", "Network & Devices", "Devices", "ACS Integration", "Security & Users", "Logs & Audit" and
// "Backup & Restore"): key-figure tiles, diagrams, charts and tables. Everything comes from the running server and the
// database: /api/system (status, overview, realtime, security, logins, logs), /api/hw and /api/backup.
import React, { useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import { Link } from 'react-router-dom';
import { post } from '../api';
import { Loading, Panel } from '../components/ui';
import { useApi } from '../components/common';
import { allowed } from '../components/Shell';
import { Icon } from '../components/icons';
import { CAT, Donut, LineChart, ProgressList } from '../components/charts';
import { KpiTiles } from '../components/AreaOverview';
import { useAction } from '../components/kit';
import { CATEGORY_LABEL } from './DevicesPage';
import { AcsOverview as AcsView, BackupRow, BackupStatus, DeviceOverview, DeviceRow, SecurityView } from './types';
import { LogsView, ServerOverview, StatusView } from './screenTypes';
import { LevelIcon, LevelTag, SvcPill, bytes, lanOf, uptime } from './serverKit';
import { ObjectivesBox } from './BackupPage';

const n0 = (v: number | null | undefined): string => (v === null || v === undefined ? '-' : Number(v).toLocaleString());
const pct = (a: number, b: number): number => (b > 0 ? Math.round((1000 * a) / b) / 10 : 0);
const R = { textAlign: 'right' as const };

// ---------------------------------------------------------------------------------------------------- services

const SVC_ICONS: Record<string, string> = { api: 'code', ws: 'wifi', db: 'database', python: 'flask', hardware: 'chip', cps_jobs: 'activity', backup: 'history' };

export function ServicesOverview() {
  const [s] = useApi<StatusView>('/system/status');
  const [o] = useApi<ServerOverview>('/system/overview');
  if (s === undefined) return null;
  if (!s) return <Loading />;
  const running = s.services.filter((x) => x.status === 'running' || x.status === 'busy').length;
  return (
    <div className="srv-screen">
      <KpiTiles icons={['layers', 'check', 'alert', 'play', 'history']} kpis={[
        { key: 'total', label: 'Total services', value: s.services.length },
        { key: 'running', label: 'Running', value: running, tone: running === s.services.length ? 'good' : 'warn' },
        { key: 'stopped', label: 'Stopped or paused', value: s.services.length - running, tone: s.services.length - running ? 'bad' : null },
        { key: 'auto', label: 'Auto start', value: 0, text: 'With the server', tone: 'good', sub: 'started by the server process' },
        { key: 'uptime', label: 'Server uptime', value: 0, text: uptime(s.process.uptime_s), sub: 'since ' + new Date(Date.now() - s.process.uptime_s * 1000).toLocaleString() }
      ]} />
      <div className="erp-row">
        <Panel title="Service List" className="erp-card span2">
          <Table className="table erp-table srv-svctable" size="small">
            <TableHead><TableRow><TableCell component="th">No.</TableCell><TableCell component="th">Service</TableCell><TableCell component="th">Type</TableCell><TableCell component="th" style={R}>Port</TableCell><TableCell component="th">Status</TableCell></TableRow></TableHead>
            <TableBody>
              {s.services.map((x, i) => (
                <TableRow key={x.key}><TableCell>{i + 1}</TableCell><TableCell><span className="srv-name"><Icon name={SVC_ICONS[x.key] || 'settings'} size={17} /><b>{x.name}</b></span></TableCell>
                  <TableCell><span className="srv-chip">{x.type}</span></TableCell><TableCell style={R}>{x.port || '-'}</TableCell><TableCell><SvcPill status={x.status} /></TableCell></TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
        <Panel title="Service Resource Usage" className="erp-card">
          <ul className="facts">
            <li><span>Server process (Node.js {s.process.node}, PID {s.process.pid})</span><b>{bytes(s.process.rss)}</b></li>
            <li><span>JavaScript heap in use</span><b>{bytes(s.process.heap_used)}</b></li>
            <li><span>Database {s.database.name}</span><b>{bytes(s.database.bytes)}</b></li>
            <li><span>Host CPU ({s.host.cpus} cores)</span><b>{o && o.host.cpu_pct !== null ? o.host.cpu_pct + ' %' : '-'}</b></li>
            <li><span>Host memory in use</span><b>{bytes(s.host.total_mem - s.host.free_mem)} <small>of {bytes(s.host.total_mem)}</small></b></li>
          </ul>
          <div className="muted small">The REST API, WebSocket, device and ACS loop, CPS scheduler and backup service run in the one server process; Python
            analytics starts for each model run.</div>
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="Service Details" className="erp-card span3">
          <ul className="srv-notes">
            {s.services.map((x) => (
              <li key={x.key}><Icon name={SVC_ICONS[x.key] || 'settings'} size={16} /><b>{x.name}</b><span>{x.note || x.error || (x.port ? 'listening on port ' + x.port : x.type)}</span></li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- API & WebSocket

const API_BASE: Record<string, string> = { ERP: '/api/erp/*', MES: '/api/plans, /orders, /diary, /farm …', CPS: '/api/cps/*', System: '/api/system, /hw, /backup, /auth' };
const API_ICON: Record<string, string> = { ERP: 'monitor', MES: 'sprout', CPS: 'layers', System: 'settings' };
const CH_TONE: Record<string, string> = { 'erp.events': 'g', 'mes.events': 'b', 'cps.events': 'p', 'acs.devices': 'y', 'system.alerts': 'r', broadcast: 'c' };

export function ApiOverview() {
  const [o] = useApi<ServerOverview>('/system/overview');
  const [rt] = useApi<StatusView['websocket']>('/system/realtime');
  if (o === undefined) return null;
  if (!o) return <Loading />;
  const lan = lanOf(o.host.lan);
  const ok = o.api.requests ? 100 - pct(o.api.server_errors, o.api.requests) : 100;
  return (
    <div className="srv-screen">
      <KpiTiles icons={['server', 'wifi', 'chart', 'users', 'check']} kpis={[
        { key: 'api', label: 'API status', value: 0, text: 'Running', tone: 'good', sub: 'port ' + o.host.port },
        { key: 'ws', label: 'WebSocket status', value: 0, text: rt && rt.running ? 'Running' : 'Stopped', tone: rt && rt.running ? 'good' : 'bad', sub: 'path /ws' },
        { key: 'calls', label: 'API calls', value: o.api.requests, sub: 'since ' + o.api.since },
        { key: 'conn', label: 'Active WS connections', value: o.clients.total },
        { key: 'rate', label: 'Request success rate', value: ok, unit: '%', sub: o.api.server_errors + ' server errors', tone: ok >= 99 ? 'good' : 'warn' }
      ]} />
      <div className="erp-row">
        <Panel title="API Services (REST)" className="erp-card span2" extra={<Link className="small" to="/server/api?page=endpoints">Endpoints ›</Link>}>
          <Table className="table erp-table" size="small">
            <TableHead><TableRow><TableCell component="th">No.</TableCell><TableCell component="th">API</TableCell><TableCell component="th">Base URL (local)</TableCell><TableCell component="th">Methods used</TableCell><TableCell component="th">Status</TableCell><TableCell component="th" style={R}>Calls</TableCell><TableCell component="th" style={R}>Avg.</TableCell></TableRow></TableHead>
            <TableBody>
              {o.api.systems.map((x, i) => (
                <TableRow key={x.system}><TableCell>{i + 1}</TableCell><TableCell><span className="srv-name"><Icon name={API_ICON[x.system]} size={17} /><b>{x.system} API</b></span></TableCell>
                  <TableCell className="small">{API_BASE[x.system]}</TableCell>
                  <TableCell>{['GET', 'POST', 'PUT', 'DELETE'].map((m) => <span key={m} className={'srv-method m-' + m.toLowerCase() + (x.methods[m] ? '' : ' off')} title={(x.methods[m] || 0) + ' ' + m + ' requests'}>{m}</span>)}</TableCell>
                  <TableCell><SvcPill status={x.server_errors ? 'paused' : 'running'} text={x.server_errors ? x.server_errors + ' errors' : 'Running'} /></TableCell>
                  <TableCell style={R}>{n0(x.requests)}</TableCell><TableCell style={R}>{x.requests ? x.avg_ms + ' ms' : '-'}</TableCell></TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
        <Panel title="WebSocket (Real-Time)" className="erp-card">
          <ul className="facts">
            <li><span>URL (local)</span><b className="srv-mono">ws://{lan ? lan.address : 'server'}:{o.host.port}/ws</b></li>
            <li><span>Status</span><b><SvcPill status={rt && rt.running ? 'running' : 'stopped'} /></b></li>
            <li><span>Active connections</span><b>{o.clients.total}</b></li>
            <li><span>Connections since start</span><b>{rt ? rt.connections_total : '-'}</b></li>
            <li><span>Messages sent</span><b>{rt ? n0(rt.messages_sent) : '-'}</b></li>
            <li><span>Channels</span><b>{rt ? rt.channels.length : '-'}</b></li>
          </ul>
          <Button className="btn srv-wide" component={Link} to="/server/api?page=websocket"><Icon name="wifi" size={15} /> Connections &amp; channels</Button>
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="API Usage (requests per minute)" className="erp-card span2">
          <LineChart labels={o.api.per_minute.map((m) => m.t)} height={210}
            series={(['ERP', 'MES', 'CPS', 'System'] as const).map((k, i) => ({ label: k, color: CAT[i], values: o.api.per_minute.map((m) => m[k]) }))} />
          <div className="muted small">Last 30 minutes, counted in memory since the server started ({o.api.since}).</div>
        </Panel>
        <Panel title="WebSocket Channels" className="erp-card">
          {!rt ? <Loading /> : (
            <Table className="table erp-table" size="small">
              <TableHead><TableRow><TableCell component="th">Channel</TableCell><TableCell component="th">Description</TableCell><TableCell component="th" style={R}>Subscribers</TableCell></TableRow></TableHead>
              <TableBody>{rt.channels.map((c) => <TableRow key={c.channel}><TableCell><span className={'srv-ch ch-' + (CH_TONE[c.channel] || 'c')}>{c.channel}</span></TableCell><TableCell className="small">{c.description}</TableCell><TableCell style={R}>{c.subscribers}</TableCell></TableRow>)}</TableBody>
            </Table>
          )}
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- database

const GROUP_ICON: Record<string, string> = { ERP: 'monitor', MES: 'sprout', CPS: 'layers', SYS: 'settings', PROTO: 'box' };

export function DatabaseOverview({ user }: { user: any }) {
  const [s, reload] = useApi<StatusView>('/system/status');
  const [o] = useApi<ServerOverview>('/system/overview');
  const [backups, reloadBackups] = useApi<BackupRow[]>(allowed(user, ['backup', 'restore']) ? '/backup/backups' : null);
  const [run, busy] = useAction(() => { reload(); reloadBackups(); });
  if (s === undefined) return null;
  if (!s) return <Loading />;
  const d = s.database;
  const disk = o && o.host.disk;
  const top = d.top_tables.slice(0, 5);
  return (
    <div className="srv-screen">
      <div className="srv-dbhead">
        <div className="srv-big"><Icon name="database" size={40} /><span><span className="muted">Database</span><b>{d.name}</b></span></div>
        <ul className="srv-dbfacts">
          <li><Icon name="database" size={15} /><span>DBMS</span><b>{d.version}</b></li>
          <li><Icon name="server" size={15} /><span>Host</span><b>{d.host}</b></li>
          <li><Icon name="link" size={15} /><span>Port</span><b>{d.port}</b></li>
          <li><Icon name="activity" size={15} /><span>Response</span><b>{d.ping_ms} ms</b></li>
        </ul>
        <KpiTiles icons={['grid', 'layers', 'database']} kpis={[
          { key: 'tables', label: 'Total tables', value: d.tables },
          { key: 'rows', label: 'Total records', value: d.rows_estimate, sub: 'estimate of the storage engine' },
          { key: 'size', label: 'Database size', value: 0, text: bytes(d.bytes) }
        ]} />
      </div>
      <div className="erp-row">
        <Panel title="Module Data (Table Groups)" className="erp-card span2" extra={<Link className="small" to="/server/database?page=tables">Tables ›</Link>}>
          <Table className="table erp-table" size="small">
            <TableHead><TableRow><TableCell component="th">Module</TableCell><TableCell component="th" style={R}>Tables</TableCell><TableCell component="th" style={R}>Records</TableCell><TableCell component="th" style={R}>Size</TableCell></TableRow></TableHead>
            <TableBody>{d.groups.filter((g) => g.tables).map((g) => (
              <TableRow key={g.key}><TableCell><span className="srv-name"><Icon name={GROUP_ICON[g.key] || 'box'} size={17} /><b>{g.key === 'PROTO' ? 'Other' : g.key}</b> <small className="muted">{g.label}</small></span></TableCell>
                <TableCell style={R}>{g.tables}</TableCell><TableCell style={R}>{n0(g.rows)}</TableCell><TableCell style={R}>{bytes(g.bytes)}</TableCell></TableRow>
            ))}</TableBody>
          </Table>
        </Panel>
        <div className="mes-stack">
          <Panel title="Database Status" className="erp-card">
            <SvcPill status={d.ok ? 'running' : 'error'} text={d.ok ? 'Normal' : 'Error'} />
            <ul className="facts">
              <li><span>Connection pool (open / limit)</span><b>{d.pool.open} / {d.pool.limit}</b></li>
              <li><span>Idle connections</span><b>{d.pool.free}</b></li>
              <li><span>Server uptime</span><b>{uptime(s.process.uptime_s)}</b></li>
            </ul>
          </Panel>
          <Panel title="Storage Usage" className="erp-card">
            {disk ? <>
              <div className="srv-storage"><b>{bytes(d.bytes)}</b><span>database · drive {disk.drive.replace(/:$/, '')}: {bytes(disk.size - disk.free)} of {bytes(disk.size)} used</span></div>
              <span className="srv-bar"><i style={{ width: Math.min(100, disk.used_pct) + '%' }} /></span>
              <div className="muted small">{disk.used_pct} % of the drive in use, {bytes(disk.free)} free</div>
            </> : <div className="muted">{bytes(d.bytes)} (drive size not available)</div>}
          </Panel>
        </div>
      </div>
      <div className="erp-row">
        <Panel title="Recent Database Operations" className="erp-card span2" extra={allowed(user, 'backup') ? (
          <span className="row">
            <Button className="btn btn-primary" disabled={busy} onClick={() => run(() => post('/backup/backups', { kind: 'database', verify: true }), 'Database backup made')} variant="contained" color="primary"><Icon name="history" size={14} /> Backup now</Button>
            <Button className="btn" onClick={() => { reload(); reloadBackups(); }}><Icon name="history" size={14} /> Refresh</Button>
          </span>) : null}>
          {!backups ? <div className="muted">Backups are listed for users with backup permission.</div> : !backups.length ? <div className="chart-empty">No backup made yet</div> : (
            <Table className="table erp-table" size="small">
              <TableHead><TableRow><TableCell component="th" /><TableCell component="th">Time</TableCell><TableCell component="th">Operation</TableCell><TableCell component="th">Result</TableCell><TableCell component="th">User</TableCell></TableRow></TableHead>
              <TableBody>{backups.slice(0, 6).map((b) => (
                <TableRow key={b.id}><TableCell><LevelIcon level={b.status === 'failed' ? 'error' : 'info'} /></TableCell><TableCell>{String(b.started_at).slice(0, 16)}</TableCell>
                  <TableCell>Backup ({b.kind}) {b.backup_no}</TableCell><TableCell>{b.status}{b.bytes ? ' (' + bytes(b.bytes) + ')' : ''}{b.verify_status ? ', verified ' + b.verify_status : ''}</TableCell><TableCell>{b.created_by_name || 'schedule'}</TableCell></TableRow>
              ))}</TableBody>
            </Table>
          )}
        </Panel>
        <Panel title="Table Usage (Top 5 by Records)" className="erp-card">
          <ProgressList showValue items={top.map((t) => ({ label: t.name, pct: pct(t.row_estimate, top[0] ? top[0].row_estimate : 1), value: n0(t.row_estimate) }))} />
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- network & devices

export function NetworkOverview() {
  const [o] = useApi<ServerOverview>('/system/overview');
  const [hw] = useApi<DeviceOverview>('/hw/overview');
  const [logs] = useApi<LogsView>('/system/logs?source=device');
  if (o === undefined) return null;
  if (!o) return <Loading />;
  const lan = lanOf(o.host.lan);
  return (
    <div className="srv-screen">
      <KpiTiles icons={['network', 'monitor', 'chip', 'wifi', 'alert']} kpis={[
        { key: 'lan', label: 'LAN network', value: 0, text: lan ? 'Normal' : 'No address', tone: lan ? 'good' : 'bad', sub: lan ? lan.interface : '' },
        { key: 'clients', label: 'Connected clients', value: o.clients.total, sub: 'apps open over WebSocket' },
        { key: 'devices', label: 'Total devices', value: o.devices.total },
        { key: 'online', label: 'Online devices', value: o.devices.online, tone: 'good' },
        { key: 'offline', label: 'Offline devices', value: o.devices.offline, tone: o.devices.offline ? 'bad' : null }
      ]} />
      <div className="erp-row">
        <Panel title="Network Topology" className="erp-card span2">
          <div className="srv-topo">
            <div className="col">
              {(['erp', 'mes', 'cps'] as const).map((a) => <a key={a} className={'box appbox ' + a} href={'/' + a}><Icon name="monitor" size={18} /><span><b>{a.toUpperCase()}</b><small>{o.clients.by_app[a]} client{o.clients.by_app[a] === 1 ? '' : 's'}</small></span></a>)}
            </div>
            <span className="arrow" aria-hidden="true">⇄</span>
            <div className="hub"><Icon name="server" size={34} /><b>SmartFarm IIMS Server</b><small>{lan ? lan.address : o.host.hostname}:{o.host.port}</small></div>
            <span className="arrow" aria-hidden="true">⇄</span>
            <div className="col">
              <Link className="box acs" to="/server/acs"><Icon name="settings" size={18} /><span><b>ACS / controllers</b><small>{o.devices.controllers_online} of {o.devices.controllers} online</small></span></Link>
              <Link className="box dev" to="/server/devices"><Icon name="wifi" size={18} /><span><b>Field devices</b><small>{o.devices.online} of {o.devices.total} online</small></span></Link>
              <div className="box db"><Icon name="database" size={18} /><span><b>Database</b><small>{o.database.host}:{o.database.port}</small></span></div>
            </div>
          </div>
        </Panel>
        <Panel title="Network Information" className="erp-card">
          <ul className="facts">
            <li><span>Network mode</span><b><span className="srv-chip">LAN (local)</span></b></li>
            <li><span>Server IP</span><b>{lan ? lan.address : '-'}</b></li>
            <li><span>Subnet mask</span><b>{lan ? lan.netmask : '-'}</b></li>
            <li><span>Port (HTTP and WebSocket)</span><b>{o.host.port}</b></li>
            <li><span>Host name</span><b>{o.host.hostname}</b></li>
            {o.host.lan.filter((a) => a !== lan).map((a) => <li key={a.address}><span>Other interface: {a.interface}</span><b>{a.address}</b></li>)}
          </ul>
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="Connected Clients (ERP / MES / CPS)" className="erp-card">
          {!o.clients.list.length ? <div className="chart-empty">No app is open</div> : (
            <Table className="table erp-table" size="small">
              <TableHead><TableRow><TableCell component="th">User</TableCell><TableCell component="th">App</TableCell><TableCell component="th">IP address</TableCell><TableCell component="th">Since</TableCell></TableRow></TableHead>
              <TableBody>{o.clients.list.slice(0, 8).map((c, i) => (
                <TableRow key={i}><TableCell>{c.username || '-'}</TableCell><TableCell><span className={'srv-app app-' + c.app}>{c.app === 'server' ? 'Console' : c.app.toUpperCase()}</span></TableCell><TableCell>{c.ip}</TableCell><TableCell>{c.connected_at.slice(11, 16)}</TableCell></TableRow>
              ))}</TableBody>
            </Table>
          )}
        </Panel>
        <Panel title="Field Devices (by group)" className="erp-card">
          {!hw ? <Loading /> : (
            <Table className="table erp-table" size="small">
              <TableHead><TableRow><TableCell component="th">Group</TableCell><TableCell component="th" style={R}>Total</TableCell><TableCell component="th" style={R}>Online</TableCell><TableCell component="th" style={R}>Offline</TableCell></TableRow></TableHead>
              <TableBody>{hw.groups.map((g) => (
                <TableRow key={g.id}><TableCell>{g.name}</TableCell><TableCell style={R}>{g.n}</TableCell><TableCell style={R} className="text-good">{g.online}</TableCell><TableCell style={R} className={g.n - g.online ? 'text-bad' : ''}>{g.n - g.online}</TableCell></TableRow>
              ))}</TableBody>
            </Table>
          )}
        </Panel>
        <Panel title="Recent Network Events" className="erp-card" extra={<Link className="small" to="/server/logs?source=device">Device logs ›</Link>}>
          {!logs ? <Loading /> : !logs.records.length ? <div className="chart-empty">No device events in 24 hours</div> : (
            <ul className="srv-events">
              {logs.records.slice(0, 7).map((e, i) => <li key={i}><LevelIcon level={e.level} /><span className="t">{e.at.slice(11, 19)}</span><span className="msg">{e.message}</span></li>)}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- devices

const CAT_TONE: Record<string, string> = { plc: 'g', greenhouse_controller: 'g', env_sensor: 'b', weather_station: 'b', soil_sensor: 'y', actuator: 'r', machinery: 'p' };

export function DevicesOverview() {
  const [d] = useApi<DeviceOverview>('/hw/overview');
  const [list] = useApi<DeviceRow[]>('/hw/devices');
  if (d === undefined) return null;
  if (!d) return <Loading />;
  const cats = Object.keys(d.by_category).map((k) => ({ label: CATEGORY_LABEL[k] || k, value: d.by_category[k] })).sort((a, b) => b.value - a.value);
  const donut = cats.slice(0, 5).concat(cats.length > 5 ? [{ label: 'Other', value: cats.slice(5).reduce((a, c) => a + c.value, 0) }] : []);
  const recent = (list || []).slice().sort((a, b) => String(b.last_seen_at).localeCompare(String(a.last_seen_at)));
  const problems = (list || []).filter((x) => x.comm_state !== 'online');
  const rows = problems.concat(recent.filter((x) => x.comm_state === 'online')).slice(0, 8);
  return (
    <div className="srv-screen">
      <KpiTiles icons={['chip', 'wifi', 'alert', 'layers', 'settings']} kpis={[
        { key: 'total', label: 'Total devices', value: d.total, sub: d.simulated + ' simulated' },
        { key: 'online', label: 'Online', value: d.online, tone: 'good' },
        { key: 'offline', label: 'Offline', value: d.offline + d.late, tone: d.offline + d.late ? 'bad' : null, sub: d.late ? d.late + ' late' : '' },
        { key: 'groups', label: 'Device groups', value: d.groups.length },
        { key: 'ctl', label: 'ACS controllers', value: d.controllers }
      ]} />
      <div className="erp-row">
        <Panel title="Devices by Type" className="erp-card"><Donut items={donut} centerLabel="Devices" /></Panel>
        <Panel title="Device Status (last 24 hours)" className="erp-card span2">
          {!d.events_24h.length ? <div className="chart-empty">No status change in 24 hours</div> : (
            <LineChart labels={d.events_24h.map((e) => e.hour.slice(11))} height={200}
              series={[{ label: 'Recoveries (online)', color: CAT[0], values: d.events_24h.map((e) => e.recoveries) }, { label: 'Failures (offline)', color: '#d64545', values: d.events_24h.map((e) => e.failures) }]} />
          )}
          <div className="muted small">Communication events per hour; watchdog {d.watchdog.running ? 'running' : 'stopped'}, last run {d.watchdog.last_run || '-'}, {d.maintenance_due} devices due for maintenance.</div>
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="Registered Devices" className="erp-card span2" extra={<Link className="small" to="/server/devices?page=devices&tab=list">Device list ›</Link>}>
          {!list ? <Loading /> : (
            <Table className="table erp-table" size="small">
              <TableHead><TableRow><TableCell component="th">Device</TableCell><TableCell component="th">Type</TableCell><TableCell component="th">Group</TableCell><TableCell component="th">Comm.</TableCell><TableCell component="th">Status</TableCell><TableCell component="th">Last update</TableCell></TableRow></TableHead>
              <TableBody>{rows.map((x) => (
                <TableRow key={x.id}><TableCell><b>{x.device_no}</b> <small className="muted">{x.name}</small></TableCell>
                  <TableCell><span className={'srv-ch ch-' + (CAT_TONE[x.category] || 'c')}>{CATEGORY_LABEL[x.category] || x.category}</span></TableCell><TableCell>{x.group_name || '-'}</TableCell>
                  <TableCell>{x.interface.replace('_', ' ').toUpperCase()}</TableCell><TableCell><SvcPill status={x.comm_state === 'online' ? 'running' : 'error'} text={x.comm_state} /></TableCell><TableCell>{x.last_seen_at ? x.last_seen_at.slice(5, 16) : '-'}</TableCell></TableRow>
              ))}</TableBody>
            </Table>
          )}
          <div className="muted small">Devices with a problem first, then the latest reports.</div>
        </Panel>
        <Panel title="Quick Actions" className="erp-card">
          <div className="mes-actions">
            <Link className="mes-action" to="/server/devices?page=devices&tab=list"><span className="sc-ico"><Icon name="list" size={18} /></span><span className="sc-txt"><b>Device list</b><small>Register, test, restart</small></span></Link>
            <Link className="mes-action" to="/server/devices?page=devices&tab=log"><span className="sc-ico"><Icon name="log" size={18} /></span><span className="sc-txt"><b>Communication log</b><small>Online and offline events</small></span></Link>
            <Link className="mes-action" to="/server/devices?page=devices&tab=maintenance"><span className="sc-ico"><Icon name="wrench" size={18} /></span><span className="sc-txt"><b>Maintenance</b><small>{d.maintenance_due} due</small></span></Link>
            <Link className="mes-action" to="/server/acs"><span className="sc-ico"><Icon name="settings" size={18} /></span><span className="sc-txt"><b>ACS controllers</b><small>Control and programs</small></span></Link>
          </div>
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- ACS

const PROG_ICON: Record<string, string> = { temperature: 'thermo', humidity: 'droplet', co2: 'activity', irrigation: 'droplet', light: 'info', ventilation: 'settings' };
const CONTROL_KINDS = [
  { key: 'greenhouse', label: 'Greenhouse control', icon: 'leaf' }, { key: 'irrigation', label: 'Irrigation control', icon: 'droplet' },
  { key: 'drainage', label: 'Drainage control', icon: 'droplet' }, { key: 'storage', label: 'Storage & drying control', icon: 'box' }
];

export function AcsOverview() {
  const [a] = useApi<AcsView>('/hw/acs/overview');
  const first = a && a.controllers.find((c) => c.kind === 'greenhouse');
  const [trend] = useApi<{ points: Array<{ tag: string; name: string; unit: string }>; rows: Array<Record<string, any>> }>(first ? '/hw/acs/trend?controller_id=' + first.id : null);
  if (a === undefined) return null;
  if (!a) return <Loading />;
  const online = a.controllers.filter((c) => c.comm_state === 'online').length;
  const programs = a.controllers.reduce((acc: Array<AcsView["controllers"][0]["programs"][0] & { ctl: string }>, c) => acc.concat(c.programs.map((p) => ({ ...p, ctl: c.code }))), []);
  const kinds = CONTROL_KINDS.filter((k) => a.controllers.some((c) => c.kind === k.key)).concat(
    a.controllers.filter((c) => !CONTROL_KINDS.some((k) => k.key === c.kind)).map((c) => ({ key: c.kind, label: c.kind.charAt(0).toUpperCase() + c.kind.slice(1) + ' control', icon: 'settings' })));
  const val = (c: AcsView['controllers'][0], tag: string): string => {
    const p = c.points.find((x) => x.tag === tag);
    return p && p.value !== null ? Number(p.value).toFixed(1) + ' ' + (p.unit || '') : '-';
  };
  const rows = trend ? trend.rows.slice(-12) : [];
  return (
    <div className="srv-screen">
      <KpiTiles icons={['settings', 'server', 'activity', 'play', 'calendar', 'bell']} kpis={[
        { key: 'status', label: 'ACS status', value: 0, text: a.loop.running ? (a.loop.paused ? 'Paused' : 'Running') : 'Stopped', tone: a.loop.running && !a.loop.paused ? 'good' : 'bad', sub: a.loop.ticks + ' control cycles' },
        { key: 'ctl', label: 'Controllers', value: 0, text: online + ' online / ' + a.controllers.length, tone: online === a.controllers.length ? 'good' : 'warn' },
        { key: 'io', label: 'I/O channels', value: a.io_channels },
        { key: 'prog', label: 'Active programs', value: a.programs_running, sub: 'of ' + a.programs },
        { key: 'sched', label: 'Schedules', value: a.schedules },
        { key: 'alarms', label: 'Alarms (today)', value: a.alarms_today, tone: a.alarms_today ? 'bad' : null }
      ]} />
      <div className="erp-row">
        <Panel title="ACS System Architecture" className="erp-card">
          <div className="srv-acsarch">
            <div className="col">{['ERP', 'MES', 'CPS'].map((x) => <span key={x} className={'box appbox ' + x.toLowerCase()}><b>{x}</b></span>)}</div>
            <span className="arrow" aria-hidden="true">›</span>
            <div className="hub"><Icon name="server" size={28} /><b>ACS</b><small>control server</small></div>
            <span className="arrow" aria-hidden="true">›</span>
            <div className="col">{kinds.map((k) => <span key={k.key} className="box out"><Icon name={k.icon} size={15} />{k.label}</span>)}</div>
          </div>
        </Panel>
        <Panel title="Field Control Status (Real-Time)" className="erp-card span2" extra={<Link className="small" to="/server/acs?page=control&tab=controllers">Controllers ›</Link>}>
          <div className="srv-gh">
            {a.controllers.map((c) => (
              <div key={c.id} className="srv-gh-card">
                <b>{c.name}</b>
                <SvcPill status={c.estop ? 'error' : c.comm_state === 'online' ? 'running' : 'stopped'} text={c.estop ? 'E-stop' : c.mode === 'auto' ? 'Auto' : 'Manual'} />
                {c.points.filter((p) => p.io === 'AI').slice(0, 3).map((p) => (
                  <span key={p.id} className="srv-gh-v"><Icon name={p.unit === '°C' ? 'thermo' : p.unit === '%' ? 'droplet' : 'activity'} size={15} />{p.name}<b>{val(c, p.tag)}</b></span>
                ))}
              </div>
            ))}
          </div>
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="ACS Controllers" className="erp-card">
          <Table className="table erp-table" size="small">
            <TableHead><TableRow><TableCell component="th">Controller</TableCell><TableCell component="th">Mode</TableCell><TableCell component="th">Status</TableCell></TableRow></TableHead>
            <TableBody>{a.controllers.map((c) => (
              <TableRow key={c.id}><TableCell><b>{c.code}</b> <small className="muted">{c.name}</small></TableCell><TableCell>{c.mode}</TableCell>
                <TableCell><SvcPill status={c.comm_state === 'online' ? 'running' : 'error'} text={c.comm_state} /></TableCell></TableRow>
            ))}</TableBody>
          </Table>
        </Panel>
        <Panel title="Control Program Status" className="erp-card" extra={<Link className="small" to="/server/acs?page=control&tab=programs">Programs ›</Link>}>
          <ul className="srv-progs">
            {programs.map((p) => (
              <li key={p.id}><Icon name={PROG_ICON[p.kind] || 'play'} size={18} /><span><b>{p.name}</b><small>{p.ctl} · setpoint {p.setpoint} ± {p.band}</small></span>
                <SvcPill status={p.enabled ? (p.status === 'running' ? 'running' : 'paused') : 'stopped'} text={p.enabled ? p.status : 'disabled'} /></li>
            ))}
          </ul>
        </Panel>
        <Panel title={'Trends' + (first ? ' (' + first.name + ')' : '')} className="erp-card">
          {!trend ? <Loading /> : !rows.length ? <div className="chart-empty">No readings in 24 hours</div> : (
            <LineChart labels={rows.map((r) => String(r.t).slice(11))} height={200}
              series={trend.points.filter((p) => p.tag === 'TEMP' || p.tag === 'RH').map((p, i) => ({ label: p.name + ' (' + p.unit + ')', color: i ? CAT[1] : '#d64545', values: rows.map((r) => r[p.tag] === undefined ? null : r[p.tag]) }))} />
          )}
          <div className="muted small">Hourly averages of the controller's sensors, last 12 hours.</div>
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- security

const MATRIX = [
  { label: 'Server management', icon: 'server', keys: ['system'] },
  { label: 'Database management', icon: 'database', keys: ['system'] },
  { label: 'Device & ACS integration', icon: 'chip', keys: ['hw_devices', 'acs', 'acs_control', 'acs_admin'] },
  { label: 'Logs & audit', icon: 'log', keys: ['system'] },
  { label: 'Backup & restore', icon: 'history', keys: ['backup', 'restore'] },
  { label: 'Users & permissions (ERP)', icon: 'users', keys: ['erp_am'] }
];
interface LoginRow { id: number; occurred_at: string; username: string; success: number; reason: string | null; ip: string | null }

export function SecurityOverview() {
  const [s] = useApi<SecurityView>('/system/security');
  const [l] = useApi<{ rows: LoginRow[] }>('/system/logins?limit=6');
  if (s === undefined) return null;
  if (!s) return <Loading />;
  const locked = s.failures.filter((f) => f.locked).length;
  const roles = s.roles.filter((r) => r.status !== 'inactive');
  return (
    <div className="srv-screen">
      <KpiTiles icons={['users', 'layers', 'monitor', 'key', 'alert', 'shield']} kpis={[
        { key: 'users', label: 'Total users', value: s.users.total, sub: s.users.active + ' active' },
        { key: 'roles', label: 'User roles', value: roles.length },
        { key: 'sessions', label: 'Active sessions', value: s.sessions.length, sub: 'signed in within ' + s.policy.sessionHours + ' h' },
        { key: 'logins', label: 'Logins (24 h)', value: s.logins_24h.ok },
        { key: 'failed', label: 'Failed logins (24 h)', value: s.logins_24h.failed, tone: s.logins_24h.failed ? 'warn' : null },
        { key: 'status', label: 'Security status', value: 0, text: locked ? locked + ' locked' : 'Secure', tone: locked ? 'warn' : 'good', sub: s.users.unapproved ? s.users.unapproved + ' accounts await approval' : 'no locked account' }
      ]} />
      <div className="erp-row">
        <Panel title="User Roles" className="erp-card"><Donut items={roles.map((r) => ({ label: r.name, value: r.users }))} centerLabel="Users" /></Panel>
        <Panel title="Recent Login Activity" className="erp-card span2" extra={<Link className="small" to="/server/logs?page=access">Login history ›</Link>}>
          {!l ? <Loading /> : (
            <Table className="table erp-table" size="small">
              <TableHead><TableRow><TableCell component="th">Time</TableCell><TableCell component="th">User</TableCell><TableCell component="th">IP address</TableCell><TableCell component="th">Result</TableCell></TableRow></TableHead>
              <TableBody>{l.rows.map((x) => (
                <TableRow key={x.id}><TableCell>{String(x.occurred_at).replace('T', ' ').slice(0, 19)}</TableCell><TableCell>{x.username}</TableCell><TableCell>{x.ip || '-'}</TableCell>
                  <TableCell><SvcPill status={x.success ? 'running' : 'error'} text={x.success ? 'Success' : 'Failed' + (x.reason ? ': ' + x.reason : '')} /></TableCell></TableRow>
              ))}</TableBody>
            </Table>
          )}
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="Access Permission Matrix" className="erp-card span2" extra={<a className="small" href="/erp/am">Manage roles ›</a>}>
          <div className="cps-scroll srv-xscroll">
            <table className="table erp-table srv-matrix">
              <thead><tr><th>Module / function</th>{roles.map((r) => <th key={r.id} title={r.name}>{r.code}</th>)}</tr></thead>
              <tbody>{MATRIX.map((m) => (
                <tr key={m.label}><td><span className="srv-name"><Icon name={m.icon} size={16} />{m.label}</span></td>
                  {roles.map((r) => { const on = r.permissions.includes('*') || m.keys.some((k) => r.permissions.includes(k)); return <td key={r.id} className={on ? 'on' : ''}>{on ? <Icon name="check" size={15} /> : '–'}</td>; })}</tr>
              ))}</tbody>
            </table>
          </div>
        </Panel>
        <Panel title="Security Settings" className="erp-card" extra={<Link className="small" to="/server/settings">Settings ›</Link>}>
          <ul className="facts">
            <li><span>Minimum password length</span><b>{s.policy.passwordMinLength} characters</b></li>
            <li><span>Account lockout</span><b>{s.policy.maxFailedLogins} failed attempts</b></li>
            <li><span>Lockout duration</span><b>{s.policy.lockoutMinutes} minutes</b></li>
            <li><span>Session lifetime</span><b>{s.policy.sessionHours} hours</b></li>
            <li><span>Accounts awaiting approval</span><b>{s.users.unapproved}</b></li>
          </ul>
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- logs & audit

const SRC_ICON: Record<string, string> = { operation: 'clipboard', access: 'users', device: 'chip', acs: 'settings' };
const LVL_COLOR: Record<string, string> = { info: '#1f9d4c', notice: '#2f86d6', warning: '#c9970f', error: '#d64545', critical: '#a32a22' };

function toCsv(rows: LogsView['records']): string {
  const q = (v: unknown) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
  return ['time,level,source,module,user,message'].concat(rows.map((r) => [r.at, r.level, r.source, r.module, r.user, r.message].map(q).join(','))).join('\r\n');
}

export function LogsOverview() {
  const [f, setF] = useState({ hours: '24', level: '', source: new URLSearchParams(window.location.search).get('source') || '', user: '' });
  const qs = '?hours=' + f.hours + (f.level ? '&level=' + f.level : '') + (f.source ? '&source=' + f.source : '') + (f.user ? '&user=' + encodeURIComponent(f.user) : '');
  const [d] = useApi<LogsView>('/system/logs' + qs);
  const exportCsv = () => {
    if (!d) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([toCsv(d.records)], { type: 'text/csv' }));
    a.download = 'smartfarm_logs_' + f.hours + 'h.csv';
    a.click();
  };
  if (d === undefined) return null;
  if (!d) return <Loading />;
  const errs = d.levels.filter((x) => x.level === 'warning' || x.level === 'error' || x.level === 'critical').reduce((a, x) => a + x.records, 0);
  return (
    <div className="srv-screen">
      <KpiTiles icons={['log', 'clipboard', 'users', 'chip', 'settings', 'alert']} kpis={[
        { key: 'total', label: 'Total log records', value: d.total }
      ].concat(d.sources.map((s) => ({ key: s.key, label: s.label, value: s.records })), [
        { key: 'warn', label: 'Error / warning (' + (f.hours === '24' ? '24 h' : f.hours === '168' ? '7 days' : '30 days') + ')', value: errs, tone: errs ? 'bad' : null } as any
      ])} />
      <div className="erp-row">
        <Panel title={'Log Trend (' + (f.hours === '24' ? 'last 24 hours' : f.hours === '168' ? 'last 7 days' : 'last 30 days') + ')'} className="erp-card span2">
          <LineChart labels={d.trend.labels} height={210} series={d.trend.series.map((s, i) => ({ label: s.label, color: CAT[i], values: s.values }))} />
        </Panel>
        <div className="mes-stack">
          <Panel title="Log Summary" className="erp-card">
            <ul className="srv-levels">
              {d.levels.map((x) => <li key={x.level}><LevelIcon level={x.level} /><span style={{ textTransform: 'capitalize' }}>{x.level}</span><b>{n0(x.records)}</b><small>{x.pct} %</small></li>)}
            </ul>
          </Panel>
          <Panel title="Quick Actions" className="erp-card">
            <div className="mes-actions">
              <button className="mes-action" onClick={exportCsv}><span className="sc-ico"><Icon name="box" size={18} /></span><span className="sc-txt"><b>Export logs</b><small>CSV of the list below</small></span></button>
              <Link className="mes-action" to="/server/logs?page=operation"><span className="sc-ico"><Icon name="clipboard" size={18} /></span><span className="sc-txt"><b>Audit report</b><small>Operation audit</small></span></Link>
              <Link className="mes-action" to="/server/logs?page=access"><span className="sc-ico"><Icon name="users" size={18} /></span><span className="sc-txt"><b>Access audit</b><small>Sign-ins</small></span></Link>
              <Link className="mes-action" to="/server/settings"><span className="sc-ico"><Icon name="settings" size={18} /></span><span className="sc-txt"><b>Log settings</b><small>Retention, policy</small></span></Link>
            </div>
          </Panel>
        </div>
      </div>
      <div className="erp-row">
        <Panel title="Recent Log Records" className="erp-card span2">
          {!d.records.length ? <div className="chart-empty">No record matches the filter</div> : (
            <div className="cps-scroll">
              <Table className="table erp-table" size="small">
                <TableHead><TableRow><TableCell component="th">Time</TableCell><TableCell component="th">Level</TableCell><TableCell component="th">Source</TableCell><TableCell component="th">Module</TableCell><TableCell component="th">User</TableCell><TableCell component="th">Message</TableCell></TableRow></TableHead>
                <TableBody>{d.records.map((r, i) => (
                  <TableRow key={i}><TableCell>{r.at.slice(5)}</TableCell><TableCell><LevelTag level={r.level} /></TableCell><TableCell><span className="srv-name"><Icon name={SRC_ICON[r.source]} size={14} />{r.source}</span></TableCell>
                    <TableCell>{r.module}</TableCell><TableCell>{r.user || 'system'}</TableCell><TableCell className="small">{r.message}</TableCell></TableRow>
                ))}</TableBody>
              </Table>
            </div>
          )}
        </Panel>
        <Panel title="Log Filter" className="erp-card">
          <div className="srv-filter">
            <label>Period<TextField select value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })}><MenuItem value="24">Last 24 hours</MenuItem><MenuItem value="168">Last 7 days</MenuItem><MenuItem value="720">Last 30 days</MenuItem></TextField></label>
            <label>Level<TextField select value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })} SelectProps={{ displayEmpty: true }}><MenuItem value="">All levels</MenuItem>{d.levels.map((x) => <MenuItem key={x.level} value={String(x.level)}>{x.level}</MenuItem>)}</TextField></label>
            <label>Source<TextField select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} SelectProps={{ displayEmpty: true }}><MenuItem value="">All sources</MenuItem>{d.sources.map((s) => <MenuItem key={s.key} value={String(s.key)}>{s.label}</MenuItem>)}</TextField></label>
            <label>User<TextField select value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} SelectProps={{ displayEmpty: true }}><MenuItem value="">All users</MenuItem>{d.users.map((u) => <MenuItem key={u} value={String(u)}>{u}</MenuItem>)}</TextField></label>
            <Button className="btn" onClick={() => setF({ hours: '24', level: '', source: '', user: '' })}><Icon name="history" size={14} /> Reset</Button>
          </div>
          <div className="muted small">{n0(d.in_period)} records in the period; the list shows the latest 100.</div>
          <div className="srv-legend">{Object.keys(LVL_COLOR).map((k) => <span key={k}><i style={{ background: LVL_COLOR[k] }} />{k}</span>)}</div>
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- backup & restore

const KIND_LABEL: Record<string, string> = { database: 'Database', config: 'System configuration', application: 'Application', full: 'Full' };

export function BackupOverview({ user }: { user: any }) {
  const [s, reload] = useApi<BackupStatus>('/backup/status');
  const [list, reloadList] = useApi<BackupRow[]>('/backup/backups');
  const [run, busy] = useAction(() => { reload(); reloadList(); });
  if (s === undefined) return null;
  if (!s) return <Loading />;
  const kept = (list || []).filter((b) => b.status === 'success');
  const byKind = Object.keys(KIND_LABEL).map((k) => ({ label: KIND_LABEL[k], value: kept.filter((b) => b.kind === k).reduce((a, b) => a + (b.bytes || 0), 0) })).filter((x) => x.value > 0);
  const last = s.summary.last;
  const auto = s.schedules.filter((x) => x.enabled).length;
  const mayBackup = allowed(user, 'backup');
  return (
    <div className="srv-screen">
      <KpiTiles icons={['database', 'check', 'layers', 'box', 'calendar', 'shield']} kpis={[
        { key: 'last', label: 'Last backup', value: 0, text: last ? String(last.started_at).slice(0, 16) : 'None yet', sub: last ? last.backup_no : 'run one now' },
        { key: 'status', label: 'Backup status', value: 0, text: last ? (last.status === 'success' ? 'Success' : last.status) : 'No backup', tone: last ? (last.status === 'success' ? 'good' : 'bad') : null,
          sub: s.summary.failed_7d ? s.summary.failed_7d + ' failed in 7 days' : '' },
        { key: 'files', label: 'Total backups kept', value: s.summary.kept },
        { key: 'size', label: 'Total size', value: 0, text: bytes(s.summary.bytes) },
        { key: 'auto', label: 'Auto backup', value: 0, text: auto ? 'Enabled' : 'Off', tone: auto ? 'good' : 'warn', sub: auto + ' of ' + s.schedules.length + ' schedules' },
        { key: 'ret', label: 'Retention', value: 0, text: s.retention_days + ' days', sub: 'at least ' + s.keep_min + ' kept' }
      ]} />
      {s.storage.warning && <Alert severity="warning">{s.storage.warning}</Alert>}
      <div className="erp-row">
        <Panel title="Backup Summary" className="erp-card">
          {byKind.length ? <Donut items={byKind} centerLabel="Bytes" fmtV={(v) => bytes(v)} /> : <div className="chart-empty">No backup kept yet</div>}
        </Panel>
        <Panel title="Backup Schedule" className="erp-card span2" extra={<Link className="small" to="/server/backup?page=manage&tab=schedules">Schedules ›</Link>}>
          <Table className="table erp-table" size="small">
            <TableHead><TableRow><TableCell component="th">Task</TableCell><TableCell component="th">Type</TableCell><TableCell component="th">Schedule</TableCell><TableCell component="th">Last run</TableCell><TableCell component="th">Status</TableCell></TableRow></TableHead>
            <TableBody>{s.schedules.map((x) => (
              <TableRow key={x.id}><TableCell><b>{x.name}</b></TableCell><TableCell><span className="srv-chip">{KIND_LABEL[x.kind] || x.kind}</span></TableCell>
                <TableCell>{x.days.split(',').length === 7 ? 'Every day' : 'Every ' + x.days.replace(/,/g, ', ')} at {x.at_time}</TableCell><TableCell>{x.last_run_at ? String(x.last_run_at).slice(0, 16) : '-'}</TableCell>
                <TableCell><SvcPill status={x.enabled ? 'running' : 'stopped'} text={x.enabled ? 'Enabled' : 'Disabled'} /></TableCell></TableRow>
            ))}</TableBody>
          </Table>
        </Panel>
      </div>
      {s.objectives && <Panel title="Recovery Objectives" className="erp-card"
        extra={<Link className="small" to="/server/backup?page=manage&tab=settings">Targets ›</Link>}><ObjectivesBox o={s.objectives} /></Panel>}
      <div className="erp-row">
        <Panel title="Recent Backup History" className="erp-card">
          {!list ? <Loading /> : !list.length ? <div className="chart-empty">No backup made yet</div> : (
            <Table className="table erp-table" size="small">
              <TableHead><TableRow><TableCell component="th">Time</TableCell><TableCell component="th">Type</TableCell><TableCell component="th" style={R}>Size</TableCell><TableCell component="th">Result</TableCell></TableRow></TableHead>
              <TableBody>{list.slice(0, 6).map((b) => (
                <TableRow key={b.id}><TableCell>{String(b.started_at).slice(0, 16)}</TableCell><TableCell><span className="srv-chip">{KIND_LABEL[b.kind] || b.kind}</span></TableCell><TableCell style={R}>{b.bytes ? bytes(b.bytes) : '-'}</TableCell>
                  <TableCell><SvcPill status={b.status === 'success' ? 'running' : b.status === 'running' ? 'busy' : 'error'} text={b.status} /></TableCell></TableRow>
              ))}</TableBody>
            </Table>
          )}
        </Panel>
        <Panel title="Restore Options" className="erp-card">
          <div className="srv-restore">
            {[['database', 'Restore database', 'MySQL tables'], ['config', 'Restore system', 'Services & configuration'], ['full', 'Restore full backup', 'Database, system, apps']].map(([k, t, sub]) => (
              <Link key={k} className="mes-setcard" to="/server/backup?page=manage&tab=history"><span className="sc-ico"><Icon name="history" size={20} /></span><span className="sc-txt"><b>{t}</b><small>{sub}</small></span><span className="srv-go">→</span></Link>
            ))}
          </div>
          <div className="muted small">Restoring needs the restore permission; the server makes a safety backup first.</div>
        </Panel>
        <Panel title="Quick Actions" className="erp-card">
          <div className="srv-qa">
            {mayBackup && <Button className="btn btn-primary" disabled={busy || !!s.busy} onClick={() => run(() => post('/backup/backups', { kind: 'full', verify: true }), 'Full backup made and verified')} variant="contained" color="primary">
              <Icon name="play" size={16} /> {s.busy ? 'Backup running …' : 'Run full backup now'}</Button>}
            {mayBackup && <Button className="btn" disabled={busy || !!s.busy} onClick={() => run(() => post('/backup/backups', { kind: 'database', verify: true }), 'Database backup made and verified')}>
              <Icon name="database" size={16} /> Back up database</Button>}
            <Button className="btn" component={Link} to="/server/backup?page=manage&tab=history"><Icon name="history" size={16} /> Restore from backup</Button>
            <Button className="btn" component={Link} to="/server/backup?page=manage&tab=history"><Icon name="check" size={16} /> Verify a backup</Button>
            {mayBackup && <Button className="btn" disabled={busy} onClick={() => run(() => post('/backup/cleanup', {}), 'Old backups cleaned up')}><Icon name="box" size={16} /> Clean up old backups</Button>}
          </div>
        </Panel>
      </div>
    </div>
  );
}
