// MES reports (mock-up "Reports"): key figures for a period and the production, process, resource, quality, equipment,
// irrigation, land and power reports, each viewable and exportable as CSV. Permissions: fulfilment, orders or diary.
import React, { useState } from 'react';
import Button from '@mui/material/Button';
import { Loading, PageTitle, Panel, Tabs } from '../server/frontend/src/components/ui';
import { useApi, useQueryParam } from '../server/frontend/src/components/common';
import { KpiTiles, Period, ReportTable, downloadCsv, today } from '../server/frontend/src/components/kit';
import { ReportData, ReportsOverview } from './types';

function monthAgo(): string { return new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10); }

const REPORT_ICONS: Record<string, string> = { production: 'sprout', process: 'leaf', resources: 'users', quality: 'badge', equipment: 'tractor',
  irrigation: 'droplet', land: 'layers', power: 'gauge' };

export default function ReportsPage() {
  const [p, setP] = useState({ from: monthAgo(), to: today() });
  const [kind, setKind] = useQueryParam('report', 'production');
  const qs = '?from=' + p.from + '&to=' + p.to;
  const [o] = useApi<ReportsOverview>('/mes/reports' + qs);
  const [r] = useApi<ReportData>('/mes/reports/' + kind + qs);
  return (
    <div>
      <PageTitle right={<span className="row">
        <Period from={p.from} to={p.to} onChange={(from, to) => setP({ from, to })} />
        <Button className="btn" onClick={() => downloadCsv('/mes/reports/' + kind + qs + '&format=csv', 'mes_' + kind + '_' + p.from + '_' + p.to + '.csv')}>CSV</Button>
        <Button className="btn" onClick={() => window.print()}>Print</Button>
      </span>}>Reports</PageTitle>
      {!o ? <Loading /> : <>
        <KpiTiles kpis={o.kpis} />
        <Tabs tabs={o.reports.map((x) => ({ key: x.key, label: x.title, icon: REPORT_ICONS[x.key] }))} active={kind} onChange={setKind} />
        {!r ? <Loading /> : (
          <Panel title={r.title + ' · ' + r.from + ' – ' + r.to}>
            {r.rows.length ? <ReportTable table={{ columns: r.columns.map((c) => ({ ...c, type: typeof r.rows[0][c.key] === 'number' ? 'num' : undefined })), rows: r.rows }} />
              : <p className="muted">No data in this period.</p>}
          </Panel>
        )}
      </>}
    </div>
  );
}
