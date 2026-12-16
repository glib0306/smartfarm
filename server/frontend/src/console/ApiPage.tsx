// API & WebSocket (server console mock-up "API & WebSocket"): REST requests since the server started - per endpoint
// group with status classes and response times, requests per minute for the last hour - and the WebSocket service
// (connections, channels, messages). Refreshes every 5 seconds. Permission: system.
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { DataTable, Loading, PageTitle, Panel, notifyError } from '../components/ui';
import { Kpi } from '../components/common';
import { ApiStats } from './types';

function PerMinute({ rows }: { rows: ApiStats['api']['per_minute'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = 150, pad = { l: 36, r: 6, t: 8, b: 20 };
  const max = Math.max(5, ...rows.map((r) => r.requests));
  const bw = (W - pad.l - pad.r) / rows.length;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const hm = (t: string) => new Date(t).toTimeString().slice(0, 5);
  const h = hover === null ? null : rows[hover];
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Requests per minute, last hour">
        {[0, max / 2, max].map((t) => <g key={t}><line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#e3e9e5" />
          <text x={pad.l - 6} y={y(t) + 4} textAnchor="end">{Math.round(t)}</text></g>)}
        {rows.map((r, i) => (
          <g key={r.t} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <rect x={pad.l + i * bw} y={pad.t} width={bw} height={H - pad.t - pad.b} fill={hover === i ? '#f1f5f2' : 'transparent'} />
            <rect x={pad.l + i * bw + 1} y={y(r.requests)} width={Math.max(1, bw - 2)} height={y(0) - y(r.requests)} rx={2} fill="#2a78d6" />
            {r.errors > 0 && <rect x={pad.l + i * bw + 1} y={y(r.errors)} width={Math.max(1, bw - 2)} height={y(0) - y(r.errors)} rx={2} fill="#d1495b" />}
            {i % 10 === 0 && <text x={pad.l + i * bw} y={H - 5}>{hm(r.t)}</text>}
          </g>
        ))}
      </svg>
      <div className="small" style={{ textAlign: 'center', minHeight: 18 }}>
        {h ? <><b>{hm(h.t)}</b> · {h.requests} requests{h.errors ? ' · ' + h.errors + ' server errors' : ''}</> : 'Requests per minute (blue), server errors (red)'}
      </div>
    </div>
  );
}

export default function ApiPage() {
  const [d, setD] = useState<ApiStats | null>(null);
  const load = useCallback(() => api<ApiStats>('/system/api-stats').then(setD).catch(notifyError), []);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  if (!d) return <div><PageTitle>API & WebSocket</PageTitle><Loading /></div>;
  const a = d.api;
  return (
    <div>
      <PageTitle right={<span className="small muted">REST /api · WebSocket {d.realtime.path} · counting since {new Date(a.since).toLocaleString()}</span>}>API & WebSocket</PageTitle>
      <div className="kpi-row">
        <Kpi label="REST requests" value={a.requests.toLocaleString()} sub={a.endpoint_count + ' endpoint groups'} />
        <Kpi label="Last minute" value={a.last_minute} unit="req" />
        <Kpi label="Average response" value={a.avg_ms} unit="ms" tone={a.avg_ms <= 500 ? 'good' : 'bad'} />
        <Kpi label="Server errors (5xx)" value={a.server_errors} tone={a.server_errors ? 'bad' : 'good'} />
        <Kpi label="WebSocket clients" value={d.realtime.active_connections} sub={d.realtime.connections_total + ' connections · ' + d.realtime.messages_sent.toLocaleString() + ' messages sent'}
          tone={d.realtime.running ? null : 'bad'} />
      </div>
      <div className="grid g-side-r">
        <Panel title="Requests, last hour"><PerMinute rows={a.per_minute} /></Panel>
        <Panel title="WebSocket channels" extra={<Link className="small" to="/server/realtime">clients and live messages</Link>}>
          <DataTable rows={d.realtime.channels} rowKey={(c) => c.channel} columns={[
            { key: 'channel', label: 'Channel', render: (c) => <span title={c.description}>{c.channel}</span> },
            { key: 'description', label: 'Carries', render: (c) => <span className="small">{c.description}</span> },
            { key: 'subscribers', label: 'Subs.', align: 'right' }]} />
        </Panel>
      </div>
      <Panel title="Endpoints" style={{ marginTop: 12 }}>
        <DataTable rows={a.endpoints} rowKey={(e) => e.endpoint} maxHeight={480} columns={[
          { key: 'endpoint', label: 'Endpoint', render: (e) => <code className="small">{e.endpoint}</code> },
          { key: 'requests', label: 'Requests', align: 'right' },
          { key: 'ok', label: '2xx/3xx', align: 'right' },
          { key: 'client_errors', label: '4xx', align: 'right' },
          { key: 'server_errors', label: '5xx', align: 'right', render: (e) => <span className={e.server_errors ? 'text-bad' : ''}>{e.server_errors}</span> },
          { key: 'avg_ms', label: 'Avg ms', align: 'right' },
          { key: 'max_ms', label: 'Max ms', align: 'right' },
          { key: 'last', label: 'Last call', render: (e) => new Date(e.last).toLocaleTimeString() }]} />
      </Panel>
    </div>
  );
}
