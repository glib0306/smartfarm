// CPS reports (mock-up "Reports"): report categories, the reports of the period with their row counts (view on screen,
// download as CSV), key indicators, predicted against actual yield by month, and the open report (first 500 rows; the
// CSV has all). Reports: predictions, growth surveys, daily weather, daily sensor averages and saved simulations, from
// GET /api/cps/reports/:kind; the indicators from GET /api/cps/summary/reports. Permissions: cps.
import React, { useState } from 'react';
import Button from '@mui/material/Button';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { Link } from 'react-router-dom';
import { Loading, Panel } from '../server/frontend/src/components/ui';
import { useApi, useQueryParam } from '../server/frontend/src/components/common';
import { Period, ReportTable, downloadCsv, today } from '../server/frontend/src/components/kit';
import { KpiTiles } from '../server/frontend/src/components/AreaOverview';
import { ACTUAL, CAT, LineChart } from '../server/frontend/src/components/charts';
import { Icon } from '../server/frontend/src/components/icons';
import { CpsReport } from './adminTypes';
import { ReportsSummary } from './screenTypes';
import { num } from './screenKit';

function monthAgo(): string { return new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10); }

const KIND_ICONS: Record<string, string> = { predictions: 'chart', growth: 'sprout', environment: 'thermo', sensors: 'gauge', simulations: 'target' };
// the report categories of the screens: a report of this page, or the page that holds it
const CATEGORIES = [
  { label: 'Crop Growth', sub: 'Growth surveys of the fields', icon: 'sprout', report: 'growth' },
  { label: 'Yield Simulation', sub: 'Yield and growth predictions', icon: 'chart', report: 'predictions' },
  { label: 'Data Sources', sub: 'Daily weather and sensor averages', icon: 'layers', report: 'environment' },
  { label: 'Model Analysis', sub: 'Accuracy against the harvests', icon: 'flask', to: '/cps/models' },
  { label: 'Scenarios', sub: 'Saved simulations', icon: 'target', report: 'simulations' },
  { label: 'Field Sensors', sub: 'Daily averages per sensor', icon: 'gauge', report: 'sensors' }
];

export default function CpsReportsPage() {
  const [p, setP] = useState({ from: monthAgo(), to: today() });
  const [kind, setKind] = useQueryParam('report', 'predictions');
  const qs = '?from=' + p.from + '&to=' + p.to;
  const [s] = useApi<ReportsSummary>('/cps/summary/reports' + qs);
  const [r] = useApi<CpsReport>('/cps/reports/' + kind + qs);
  const csv = (k: string) => downloadCsv('/cps/reports/' + k + qs + '&format=csv', 'cps_' + k + '_' + p.from + '_' + p.to + '.csv');
  return (
    <div className="cps-screen">
      <div className="cps-repcards">
        {CATEGORIES.map((c) => {
          const body = <><span className="sc-ico"><Icon name={c.icon} size={20} /></span><span className="sc-txt"><b>{c.label}</b><small>{c.sub}</small></span></>;
          return c.to ? <Link key={c.label} to={c.to} className="mes-setcard">{body}</Link>
            : <button key={c.label} className={'mes-setcard' + (kind === c.report ? ' on' : '')} onClick={() => setKind(c.report as string)}>{body}</button>;
        })}
      </div>
      {s && <KpiTiles kpis={s.kpis} icons={['sprout', 'chart', 'gauge', 'target']} />}
      <div className="erp-row">
        <Panel title="Reports of the Period" className="erp-card span2" extra={<Period from={p.from} to={p.to} onChange={(from, to) => setP({ from, to })} />}>
          {!s ? <Loading /> : (
            <Table className="table erp-table" size="small">
              <TableHead><TableRow><TableCell component="th">Report</TableCell><TableCell component="th">Period</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Rows</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Actions</TableCell></TableRow></TableHead>
              <TableBody>
                {s.kinds.map((k) => (
                  <TableRow key={k.key} className={kind === k.key ? 'on' : ''}>
                    <TableCell><span className="cps-rep-name"><Icon name={KIND_ICONS[k.key] || 'clipboard'} size={15} /><b>{k.title}</b></span></TableCell>
                    <TableCell>{s.from} – {s.to}</TableCell><TableCell style={{ textAlign: 'right' }}>{num(k.rows, 0)}</TableCell>
                    <TableCell style={{ textAlign: 'right' }}><span className="row" style={{ justifyContent: 'flex-end' }}>
                      <Button className="btn btn-small" onClick={() => setKind(k.key)} size="small">View</Button>
                      <Button className="btn btn-small" disabled={!k.rows} onClick={() => csv(k.key)} size="small">CSV</Button></span></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Panel>
        <Panel title="Predicted and Actual Yield (t/ha)" className="erp-card">
          {!s ? <Loading /> : (
            <LineChart labels={s.monthly.map((x) => x.month)} unit="t/ha" height={180}
              series={[{ label: 'Predicted', color: CAT[1], values: s.monthly.map((x) => x.predicted), dashed: true }, { label: 'Actual', color: ACTUAL, values: s.monthly.map((x) => x.actual) }]} />
          )}
          <div className="muted small">Harvested fields by month of harvest, all seasons.</div>
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title={r ? r.title + ' · ' + r.from + ' – ' + r.to : 'Report'} className="erp-card span3"
          extra={<span className="row">{r && r.truncated && <span className="small muted">first 500 rows; the CSV has all</span>}
            <Button className="btn" onClick={() => csv(kind)}><Icon name="box" size={14} /> Export CSV</Button></span>}>
          {!r ? <Loading /> : r.rows.length
            ? <ReportTable maxHeight={520} table={{ columns: r.columns.map((c) => ({ ...c, type: typeof r.rows[0][c.key] === 'number' ? 'num' : undefined })), rows: r.rows }} />
            : <p className="muted">No data in this period.</p>}
        </Panel>
      </div>
    </div>
  );
}
