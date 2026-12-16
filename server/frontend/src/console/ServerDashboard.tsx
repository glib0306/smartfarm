// The server dashboard (mock-up "Server Dashboard"): server state, mode, LAN address and uptime; CPU, memory and disk
// use; the services; the shared database, the LAN and the device and ACS connectivity; the architecture of the local
// server; requests per minute by system; recent events and the warnings and errors of today. Everything comes from
// GET /api/system/overview (the running server, the database and the logs). Users without the system menu see the
// integrated farm dashboard instead.
import React from 'react';
import { Link, Redirect } from 'react-router-dom';
import { Loading, Panel } from '../components/ui';
import { useApi } from '../components/common';
import { allowed } from '../components/Shell';
import { Icon } from '../components/icons';
import { CAT, LineChart } from '../components/charts';
import { ServerOverview } from './screenTypes';
import { LevelIcon, Meter, SvcPill, bytes, lanOf, uptime } from './serverKit';

const SVC_ICONS: Record<string, string> = { api: 'code', ws: 'wifi', db: 'database', python: 'flask', hardware: 'chip', cps_jobs: 'activity', backup: 'history' };
const SVC_SHORT: Record<string, string> = { api: 'REST API', ws: 'WebSocket', db: 'Database', python: 'Python analytics', hardware: 'Devices & ACS', cps_jobs: 'CPS scheduler', backup: 'Backup' };

function Architecture({ o }: { o: ServerOverview }) {
  const lan = lanOf(o.host.lan);
  return (
    <div className="srv-arch" aria-label="Architecture of the local server">
      <div className="col">
        <a className="box appbox erp" href="/erp"><Icon name="monitor" size={18} /><span><b>ERP</b><small>Management · {o.clients.by_app.erp} open</small></span></a>
        <a className="box appbox mes" href="/mes"><Icon name="monitor" size={18} /><span><b>MES</b><small>Execution · {o.clients.by_app.mes} open</small></span></a>
        <a className="box appbox cps" href="/cps"><Icon name="monitor" size={18} /><span><b>CPS</b><small>Prediction &amp; simulation · {o.clients.by_app.cps} open</small></span></a>
      </div>
      <span className="link"><span>REST API /<br />WebSocket<br />(LAN)</span></span>
      <div className="core">
        <span className="core-h">Server (backend)</span>
        <span className="core-row"><Icon name="code" size={20} /><span><b>Node.js {o.process.node}</b><small>Express: API &amp; core services, port {o.host.port}</small></span></span>
        <span className="core-row"><Icon name="flask" size={20} /><span><b>{(o.services.find((s) => s.key === 'python') || { type: 'Python' }).type}</b><small>CPS models &amp; analytics</small></span></span>
        <span className="core-ip">{lan ? lan.address : o.host.hostname}</span>
      </div>
      <span className="link both"><span>SQL</span></span>
      <div className="col">
        <div className="box db"><Icon name="database" size={22} /><span><b>{o.database.version || 'MySQL'}</b><small>{o.database.name} (shared database)</small></span></div>
        <Link className="box acs" to="/server/acs"><Icon name="settings" size={20} /><span><b>ACS / field devices</b><small>{o.devices.controllers} controllers · {o.devices.total} devices (LAN)</small></span></Link>
      </div>
    </div>
  );
}

export default function ServerDashboard({ user }: { user: any }) {
  const [o] = useApi<ServerOverview>(allowed(user, 'system') ? '/system/overview' : null);
  if (!allowed(user, 'system')) return <Redirect to="/overview" />;
  if (o === undefined) return null;
  if (!o) return <Loading />;
  const lan = lanOf(o.host.lan);
  const down = o.services.filter((s) => s.status !== 'running');
  const pool = o.database.pool;
  return (
    <div className="srv-screen">
      <div className="srv-top">
        <div className="srv-state">
          <span className={'srv-state-ico' + (down.length ? ' warn' : '')}><Icon name="server" size={34} /></span>
          <div className="srv-state-txt"><span>Server status</span><b className={down.length ? 'tone-warn' : 'tone-good'}>{down.length ? down.length + ' service' + (down.length === 1 ? '' : 's') + ' not running' : 'Running'}</b></div>
          <ul className="srv-facts">
            <li><Icon name="monitor" size={16} /><span>Mode</span><b>{o.mode.toUpperCase()}</b></li>
            <li><Icon name="network" size={16} /><span>Network</span><b>{lan ? 'LAN (' + lan.address + ')' : 'no LAN address'}</b></li>
            <li><Icon name="history" size={16} /><span>Uptime</span><b>{uptime(o.process.uptime_s)}</b></li>
          </ul>
        </div>
        <Meter icon="chip" label="CPU" pct={o.host.cpu_pct} sub={o.host.cpus + ' cores'} />
        <Meter icon="server" label="RAM" pct={o.host.mem_pct} sub={bytes(o.host.mem_used) + ' of ' + bytes(o.host.mem_total)} />
        <Meter icon="box" label={'Disk' + (o.host.disk ? ' ' + o.host.disk.drive : '')} pct={o.host.disk ? o.host.disk.used_pct : null}
          sub={o.host.disk ? bytes(o.host.disk.free) + ' free' : 'not available'} />
      </div>

      <Panel title="Service Status" className="erp-card" extra={<Link className="small" to="/server/services">Services ›</Link>}>
        <div className="srv-svcs">
          {o.services.map((s) => (
            <div key={s.key} className="srv-svc" title={s.name + (s.note ? ' · ' + s.note : '') + (s.error ? ' · ' + s.error : '')}>
              <Icon name={SVC_ICONS[s.key] || 'settings'} size={24} />
              <b>{SVC_SHORT[s.key] || s.name}</b>
              <small>{s.type}</small>
              <SvcPill status={s.status} />
            </div>
          ))}
        </div>
      </Panel>

      <div className="erp-row">
        <Panel title="Shared Database" className="erp-card" extra={<Link className="small" to="/server/database">Database ›</Link>}>
          <div className="srv-split">
            <div className="srv-big"><Icon name="database" size={34} /><b>{o.database.version || 'MySQL'}</b><span className="srv-chip">{o.database.name}</span>
              <SvcPill status={o.database.ok ? 'running' : 'error'} text={o.database.ok ? 'Connected' : 'Error'} /></div>
            <ul className="facts">
              <li><span>Connections (open / limit)</span><b>{pool ? pool.open + ' / ' + pool.limit : '-'}</b></li>
              <li><span>Pool (idle)</span><b>{pool ? pool.free : '-'}</b></li>
              <li><span>Database size</span><b>{bytes(o.database.bytes || 0)}</b></li>
              <li><span>Response</span><b>{o.database.ping_ms === undefined ? '-' : o.database.ping_ms + ' ms'}</b></li>
            </ul>
          </div>
        </Panel>
        <Panel title="LAN Network" className="erp-card" extra={<Link className="small" to="/server/network">Network ›</Link>}>
          <SvcPill status={lan ? 'running' : 'error'} text={lan ? 'Normal' : 'No LAN address'} />
          <ul className="facts">
            <li><span>Server IP</span><b>{lan ? lan.address : '-'}</b></li>
            <li><span>Clients (total)</span><b>{o.clients.total}</b></li>
            <li><span>ERP · MES · CPS · console</span><b>{o.clients.by_app.erp} · {o.clients.by_app.mes} · {o.clients.by_app.cps} · {o.clients.by_app.server}</b></li>
          </ul>
        </Panel>
        <Panel title="ACS / Device Connectivity" className="erp-card" extra={<Link className="small" to="/server/devices">Devices ›</Link>}>
          <SvcPill status={o.devices.offline ? 'paused' : 'running'} text={o.devices.offline ? o.devices.offline + ' offline' : 'Connected'} />
          <ul className="facts">
            <li><span>ACS controllers (online)</span><b>{o.devices.controllers_online} / {o.devices.controllers}</b></li>
            <li><span>Field devices</span><b>{o.devices.total}</b></li>
            <li><span>Online · offline</span><b><span className="text-good">{o.devices.online}</span> · <span className={o.devices.offline ? 'text-bad' : ''}>{o.devices.offline}</span></b></li>
          </ul>
        </Panel>
      </div>

      <div className="erp-row">
        <Panel title="SmartFarm IIMS Server Architecture (Local / Offline)" className="erp-card span2"><Architecture o={o} /></Panel>
        <Panel title="Service Performance (requests per minute)" className="erp-card" extra={<Link className="small" to="/server/api">API ›</Link>}>
          <LineChart labels={o.api.per_minute.map((m) => m.t)} height={200}
            series={(['ERP', 'MES', 'CPS', 'System'] as const).map((k, i) => ({ label: k, color: CAT[i], values: o.api.per_minute.map((m) => m[k]) }))} />
          <div className="muted small">Last 30 minutes · {o.api.requests.toLocaleString()} requests since {o.api.since}</div>
        </Panel>
      </div>

      <div className="erp-row">
        <Panel title="Recent System Events" className="erp-card span2" extra={<Link className="small" to="/server/logs">Logs ›</Link>}>
          <ul className="srv-events">
            {o.events.map((e, i) => <li key={i}><LevelIcon level={e.level} /><span className="t">{e.at.slice(11)}</span><span className="m">{e.module}</span><span className="msg">{e.message}</span></li>)}
          </ul>
        </Panel>
        <Panel title="Error Log (Today)" className="erp-card">
          <ul className="srv-levels">
            <li><LevelIcon level="error" /><span>Errors</span><b>{o.today.errors}</b></li>
            <li><LevelIcon level="warning" /><span>Warnings</span><b>{o.today.warnings}</b></li>
            <li><LevelIcon level="info" /><span>Info</span><b>{o.today.info}</b></li>
          </ul>
          <div className="muted small">From the operation audit, sign-ins, device communication and ACS events.</div>
        </Panel>
      </div>
    </div>
  );
}
