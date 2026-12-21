// ERP management review (SRS 3.13, MR-001 .. MR-010): the farm's key figures from every area, analyses by scope and
// period (production, labour, equipment, materials, water, finance, procurement, season, quality, technology), the
// performance table of the units (CSV and print), the annual report and the minutes of the management reviews.
import React, { useState } from 'react';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Button from '@mui/material/Button';
import { post } from '../../server/frontend/src/api';
import { Loading, PageTitle, Panel, StatusPill, Tabs } from '../../server/frontend/src/components/ui';
import { Choice, money, r1, useApi, useQueryParam } from '../../server/frontend/src/components/common';
import { AreaMeta, KpiTiles, Period, RegisterTab, ReportTable, YearSelect, d10, downloadCsv, today, useAction, useMeta } from '../../server/frontend/src/components/kit';
import { AnnualReport, Analysis as AnalysisData, MrOverview, Performance as PerformanceData } from './types';
import AreaOverview from '../AreaOverview';
import { FieldResults, Forecasts } from './Analytics';

const AREA_NAMES: Record<string, string> = { production: 'Production', labour: 'Labour', equipment: 'Equipment', materials: 'Materials', water: 'Water', finance: 'Finance',
  procurement: 'Procurement', season: 'Season', quality: 'Quality', technology: 'Technology', annual: 'Annual' };

function Overview() {
  const [o] = useApi<MrOverview>('/erp/mr/overview');
  if (!o) return <Loading />;
  const areas: string[] = [];
  o.kpis.forEach((k) => { if (k.area && areas.indexOf(k.area) < 0) areas.push(k.area); });
  return (
    <div className="stack">
      <div className="reg-note">Key figures {o.from} – {o.to}; green and orange mark figures against their target.</div>
      <div className="grid g2">
        {areas.map((a) => (
          <Panel key={a} title={AREA_NAMES[a] || a}><KpiTiles kpis={o.kpis.filter((k) => k.area === a)} /></Panel>
        ))}
      </div>
      <Panel title="Latest management reviews">
        <Table className="table" size="small"><TableBody>{o.reviews.map((r) => (
          <TableRow key={r.id}><TableCell>{d10(r.review_date)}</TableCell><TableCell>{r.review_no}</TableCell><TableCell>{r.title}</TableCell><TableCell>{r.chaired_by_name}</TableCell><TableCell><StatusPill status={r.status} /></TableCell></TableRow>
        ))}</TableBody></Table>
      </Panel>
    </div>
  );
}

function Analysis() {
  const [scope, setScope] = useQueryParam('scope', 'production');
  const [p, setP] = useState({ from: today().slice(0, 4) + '-01-01', to: today() });
  const [d] = useApi<AnalysisData>('/erp/mr/analysis/' + scope + '?from=' + p.from + '&to=' + p.to);
  return (
    <div className="stack">
      <div className="reg-toolbar">
        <Choice value={scope} onChange={setScope} options={Object.keys(AREA_NAMES).filter((k) => k !== 'annual').map((k) => ({ value: k, label: AREA_NAMES[k] }))} aria-label="Analysis" />
        <Period from={p.from} to={p.to} onChange={(from, to) => setP({ from, to })} />
        <span style={{ flex: 1 }} /><Button className="btn" onClick={() => window.print()}>Print</Button>
      </div>
      {!d ? <Loading /> : (
        <>
          <h3 className="print-only">{AREA_NAMES[scope]} analysis {d.from} – {d.to}</h3>
          <KpiTiles kpis={d.kpis} />
          {d.tables.map((t) => <Panel key={t.key} title={t.title}><ReportTable table={t} /></Panel>)}
        </>
      )}
    </div>
  );
}

function Performance() {
  const [p, setP] = useState({ from: today().slice(0, 4) + '-01-01', to: today() });
  const qs = '?from=' + p.from + '&to=' + p.to;
  const [d] = useApi<PerformanceData>('/erp/mr/performance' + qs);
  return (
    <div className="stack">
      <div className="reg-toolbar"><Period from={p.from} to={p.to} onChange={(from, to) => setP({ from, to })} /><span style={{ flex: 1 }} />
        <Button className="btn" onClick={() => downloadCsv('/erp/mr/performance' + qs + '&format=csv', 'performance_' + p.from + '_' + p.to + '.csv')}>CSV</Button>
        <Button className="btn" onClick={() => window.print()}>Print</Button></div>
      {!d ? <Loading /> : (
        <Panel title={d.title + ' · ' + d.from + ' – ' + d.to}><ReportTable table={d} /></Panel>
      )}
    </div>
  );
}

function Annual() {
  const [year, setYear] = useState(new Date().getFullYear() - 1);
  const [d] = useApi<AnnualReport>('/erp/mr/annual/' + year);
  const s = d && d.settlement;
  return (
    <div className="stack">
      <div className="reg-toolbar"><YearSelect value={year} onChange={setYear} from={-4} to={0} /><span style={{ flex: 1 }} />
        <Button className="btn" onClick={() => window.print()}>Print the report</Button></div>
      {!d ? <Loading /> : (
        <div className="stack">
          <h2>Annual report {d.year}</h2>
          <Panel title="Results">
            {s && s.closed ? (
              <table className="table"><tbody>
                <tr><td>Income</td><td className="num">{money(s.income)}</td><td>Production cost</td><td className="num">{money(s.production_cost)}</td></tr>
                <tr><td>Expense</td><td className="num">{money(s.expense)}</td><td>· labour</td><td className="num">{money(s.labour_cost)}</td></tr>
                <tr><td><b>Cash result</b></td><td className="num"><b>{money(s.cash_result)}</b></td><td>· machinery</td><td className="num">{money(s.machinery_cost)}</td></tr>
                <tr><td>Stock value at closing</td><td className="num">{money(s.stock_value)}</td><td>· material</td><td className="num">{money(s.material_cost)}</td></tr>
              </tbody></table>
            ) : <div className="info-box">The year {d.year} is not settled yet: the figures below are provisional.</div>}
          </Panel>
          <Panel title="Key figures"><KpiTiles kpis={d.kpis} /></Panel>
          {d.costs && d.costs.crops && (
            <Panel title="Cost per tonne">
              <Table className="table" size="small"><TableHead><TableRow><TableCell>Crop</TableCell><TableCell className="num">Harvested t</TableCell><TableCell className="num">Planned / t</TableCell><TableCell className="num">Actual / t</TableCell></TableRow></TableHead>
                <TableBody>{d.costs.crops.map((c) => (
                  <TableRow key={c.crop}><TableCell>{c.crop}</TableCell><TableCell className="num">{r1(c.harvested_t)}</TableCell><TableCell className="num">{money(c.planned_cost_per_t)}</TableCell><TableCell className="num">{money(c.actual_cost_per_t)}</TableCell></TableRow>
                ))}</TableBody></Table>
            </Panel>
          )}
          <Panel title={d.performance.title}><ReportTable table={d.performance} /></Panel>
        </div>
      )}
    </div>
  );
}

function Reviews({ meta }: { meta: AreaMeta | null }) {
  const [key, setKey] = useState(0);
  const [run, busy] = useAction(() => setKey(key + 1));
  if (!meta) return <Loading />;
  return (
    <Panel>
      <RegisterTab area="mr" reg="reviews" meta={meta} reloadKey={key} actions={(r) => (r.status !== 'approved' ? (
        <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post('/erp/mr/reviews/' + r.id + '/approve'), 'Review ' + r.review_no + ' approved')}>Approve</Button>) : null)} />
    </Panel>
  );
}

export default function MrPage() {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [meta] = useMeta('mr');
  return (
    <div>
      <PageTitle>Management review</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Key figures' }, { key: 'analysis', label: 'Analysis' }, { key: 'performance', label: 'Unit performance' }, { key: 'fields', label: 'Field results' }, { key: 'forecast', label: 'Forecasts' },
        { key: 'annual', label: 'Annual report' }, { key: 'reviews', label: 'Reviews' }]} active={tab} onChange={setTab} />
      {tab === 'overview' && <><AreaOverview area="mr" /><div className="area-details"><Overview /></div></>}
      {tab === 'analysis' && <Analysis />}
      {tab === 'performance' && <Performance />}
      {tab === 'fields' && <FieldResults />}
      {tab === 'forecast' && <Forecasts />}
      {tab === 'annual' && <Annual />}
      {tab === 'reviews' && <Reviews meta={meta} />}
    </div>
  );
}
