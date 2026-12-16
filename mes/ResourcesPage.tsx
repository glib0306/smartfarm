// Resource allocation (MES function 6, mock-up "Resource Allocation"): labour, equipment, materials, water and land
// allocated to production orders in a period against what is available, the schedule by process and the materials of the
// approved 5-day plans. Permissions: orders or fulfilment.
import React, { useState } from 'react';
import { DataTable, Loading, PageTitle, Panel } from '../server/frontend/src/components/ui';
import { money, r1, useApi } from '../server/frontend/src/components/common';
import { Period, today } from '../server/frontend/src/components/kit';
import { CAT, Gantt, ProgressList } from '../server/frontend/src/components/charts';
import { KpiTiles, SummaryKpi } from '../server/frontend/src/components/AreaOverview';
import { ResourceRow, ResourcesView } from './types';

function monthAgo(): string { return new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10); }
const amount = (r: ResourceRow, v: number | null): string => (v === null ? '-' : r.unit === 'cost' ? money(v) : r1(v) + ' ' + r.unit);

const RES_ICONS: Record<string, string> = { labor: 'users', equipment: 'tractor', materials: 'box', water: 'droplet', land: 'map' };

function tile(r: ResourceRow): SummaryKpi {
  return { key: r.key, label: r.label, value: r.allocated, unit: r.unit === 'cost' ? 'money' : r.unit, pct: r.utilization === null ? undefined : r.utilization,
    sub: (r.available !== null ? 'of ' + amount(r, r.available) + ' · ' : '') + r.detail, tone: r.utilization !== null && r.utilization > 100 ? 'bad' : null };
}

export default function ResourcesPage() {
  const [p, setP] = useState({ from: monthAgo(), to: today() });
  const [d] = useApi<ResourcesView>('/mes/resources?from=' + p.from + '&to=' + p.to);
  return (
    <div>
      <PageTitle right={<Period from={p.from} to={p.to} onChange={(from, to) => setP({ from, to })} />}>Resource allocation</PageTitle>
      {!d ? <Loading /> : <>
        <KpiTiles kpis={d.resources.map(tile)} icons={d.resources.map((r) => RES_ICONS[r.key] || 'grid')} />
        <div className="erp-row">
          <Panel title="Resource usage vs available" className="erp-card">
            <ProgressList items={d.resources.filter((r) => r.utilization !== null).map((r) => ({ label: r.label, pct: r.utilization || 0, sub: amount(r, r.allocated) + (r.available !== null ? ' of ' + amount(r, r.available) : '') }))}
              color={(i) => CAT[i % CAT.length]} />
          </Panel>
          <Panel title="Resource allocation schedule" className="erp-card span2" extra={<span className="small muted">{d.from} – {d.to}</span>}>
            <Gantt from={d.from} to={d.to}
              rows={d.schedule.slice(0, 12).map((x) => ({ label: x.process, sub: x.workers + ' workers · ' + x.machines + ' machines',
                bars: [{ from: x.start, to: x.end, label: x.orders + ' orders', kind: x.end < today() ? 'actual' : 'plan' }] }))} />
          </Panel>
        </div>
        <div className="erp-row">
          <Panel title="Allocation details by process" className="erp-card span2">
            <DataTable rows={d.schedule} maxHeight={520} empty="No production orders in this period" columns={[
              { key: 'process', label: 'Process' },
              { key: 'start', label: 'Start' },
              { key: 'end', label: 'End' },
              { key: 'orders', label: 'Orders', align: 'right' },
              { key: 'workers', label: 'Workers', align: 'right' },
              { key: 'machines', label: 'Machines', align: 'right' }]} />
          </Panel>
          <Panel title="Materials (approved 5-day plans)" className="erp-card">
            <DataTable rows={d.materials} empty="No materials planned in this period" columns={[
              { key: 'name', label: 'Material' },
              { key: 'qty', label: 'Quantity', align: 'right', render: (m) => r1(m.qty) + ' ' + m.unit },
              { key: 'cost', label: 'Cost', align: 'right', render: (m) => money(m.cost) }]} />
          </Panel>
        </div>
      </>}
    </div>
  );
}
