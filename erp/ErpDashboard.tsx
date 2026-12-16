// ERP dashboard (the ERP home): key figures of the period with the change against the period before, plan against
// actual production, crop area, resource utilization, the open production orders, the production trend, alerts
// from every area the user may open (GET /api/erp/dashboard?from&to), and this year's crop allocation on the farm photo.
import React from 'react';
import Alert from '@mui/material/Alert';
import { Link } from 'react-router-dom';
import { Loading, Panel, StatusPill } from '../server/frontend/src/components/ui';
import { useApi, useQueryParam } from '../server/frontend/src/components/common';
import { MonthBars, Period, today } from '../server/frontend/src/components/kit';
import { ACTUAL, CAT, Donut, LineChart, PLAN, ProgressList } from '../server/frontend/src/components/charts';
import { Icon } from '../server/frontend/src/components/icons';
import { allowed } from '../server/frontend/src/components/Shell';
import { KpiTile, SummaryKpi } from './AreaOverview';
import { AllocationMap, RecentDecisions } from './ErpOverview';

interface Dashboard {
  from: string; to: string; year: number;
  kpis: SummaryKpi[];
  production?: { title: string; unit: string; series: [string, string]; values: [number[], number[]] };
  crop_area?: { title: string; unit: string; items: Array<{ label: string; value: number }> };
  utilization: Array<{ key: string; label: string; pct: number; sub: string }>;
  tasks?: Array<{ id: number; order_no: string; process: string; crop: string | null; planned_start: string; planned_end: string; status: string;
    planned_qty: number; actual_qty: number | null; unit: string; department: string | null }>;
  trend?: { title: string; unit: string; series: [string, string]; days: Array<{ day: string; plan: number; done: number }> };
  alerts: Array<{ level: 'critical' | 'serious' | 'warning' | 'info'; text: string; link: string }>;
}

const KPI_ICON: Record<string, string> = { production: 'sprout', labor: 'users', equipment: 'tractor', water: 'droplet', materials: 'box', cost: 'coins' };
const UTIL_COLOR: Record<string, string> = { land: CAT[0], water: CAT[5], equipment: CAT[2], labor: CAT[3] };
const ALERT_ICON: Record<string, string> = { critical: 'alert', serious: 'alert', warning: 'alert', info: 'info' };

function jan1(): string { return new Date().getFullYear() + '-01-01'; }

export default function ErpDashboard({ user }: { user: any }) {
  const [from, setFrom] = useQueryParam('from', jan1());
  const [to, setTo] = useQueryParam('to', today());
  const [d] = useApi<Dashboard>('/erp/dashboard?from=' + from + '&to=' + to);
  return (
    <div className="erp-dash">
      <div className="erp-dash-head">
        <div>
          <h1>ERP Dashboard</h1>
          <p>Enterprise resource management and agricultural planning at a glance.</p>
        </div>
        <div className="erp-range"><Icon name="calendar" size={18} /><Period from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} /></div>
      </div>
      {d === undefined && <Alert severity="warning" className="warning-box">The dashboard could not be loaded.</Alert>}
      {d === null && <Loading />}
      {d && (
        <>
          <div className="erp-kpis six">
            {d.kpis.map((k, i) => <KpiTile key={k.key} k={k} icon={KPI_ICON[k.key] || 'grid'} color={CAT[i % CAT.length]} />)}
          </div>
          <div className="erp-row">
            {d.production && (
              <Panel title={d.production.title + ' ' + d.year} className="erp-card" extra={<span className="small muted">tonnes</span>}>
                <MonthBars height={220} unit="t" rows={d.production.values[0].map((p, i) => ({ month: i + 1, plan: p, actual: d.production!.values[1][i] }))}
                  series={[{ key: 'plan', label: 'Plan', color: PLAN }, { key: 'actual', label: 'Actual', color: ACTUAL }]} />
              </Panel>
            )}
            {d.crop_area && (
              <Panel title={d.crop_area.title} className="erp-card"><Donut items={d.crop_area.items} unit="ha" /></Panel>
            )}
            <Panel title="Resource Utilization" className="erp-card">
              <ProgressList items={d.utilization.map((u) => ({ label: u.label, pct: u.pct, sub: u.sub }))} color={(i) => UTIL_COLOR[d.utilization[i].key] || CAT[i]} />
            </Panel>
          </div>
          <div className="erp-row">
            {d.tasks && (
              <Panel title="Key Tasks" className="erp-card" extra={<a className="small" href="/mes/orders">All orders ›</a>}>
                {d.tasks.length ? (
                  <ul className="erp-tasks">
                    {d.tasks.map((t) => {
                      const p = t.planned_qty ? Math.min(100, Math.round((100 * (t.actual_qty || 0)) / t.planned_qty)) : 0;
                      return (
                        <li key={t.id}>
                          <div className="t-head"><b>{t.process}</b><StatusPill status={t.status} /></div>
                          <div className="t-meta">{t.order_no} · {t.department || '-'} · due {String(t.planned_end || '').slice(0, 10)}</div>
                          <div className="pl-bar"><span style={{ width: p + '%', background: t.status === 'delayed' ? CAT[4] : ACTUAL }} /></div>
                        </li>
                      );
                    })}
                  </ul>
                ) : <div className="chart-empty">No open production orders</div>}
              </Panel>
            )}
            {d.trend && (
              <Panel title={d.trend.title} className="erp-card" extra={<span className="small muted">daily work units</span>}>
                <LineChart labels={d.trend.days.map((x) => x.day.slice(5))} unit="units"
                  series={[{ label: 'Plan', color: CAT[1], values: d.trend.days.map((x) => x.plan), dashed: true }, { label: 'Executed', color: ACTUAL, values: d.trend.days.map((x) => x.done) }]} />
              </Panel>
            )}
            <Panel title="Alerts & Reminders" className="erp-card">
              {d.alerts.length ? (
                <ul className="erp-alerts">
                  {d.alerts.map((a, i) => (
                    <li key={i} className={'lvl-' + a.level}>
                      <span className="a-ico"><Icon name={ALERT_ICON[a.level]} size={17} /></span>
                      {a.link.indexOf('/erp') === 0 ? <Link to={a.link}>{a.text}</Link> : <a href={a.link}>{a.text}</a>}
                      <span className="a-lvl">{a.level}</span>
                    </li>
                  ))}
                </ul>
              ) : <div className="chart-empty">Nothing needs attention</div>}
            </Panel>
          </div>
        </>
      )}
      {allowed(user, ['erp_pl', 'erp_pl_approve']) && (
        <div className="grid g-side-r erp-row-map">
          <AllocationMap year={new Date().getFullYear()} />
          <RecentDecisions />
        </div>
      )}
    </div>
  );
}
