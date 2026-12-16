// ERP production organisation (SRS 3.9, PO-001 .. PO-012): production sectors and the units in them, production
// processes with their operations and the crop process norms, the operation calendar of the year (Gantt), labour /
// machine / material requirements, the material supply check against stock and purchase orders, and how the plan
// is carried out by the units (MES work orders).
import React, { useState } from 'react';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Button from '@mui/material/Button';
import { put } from '../../server/frontend/src/api';
import { DataTable, Loading, PageTitle, Panel, StatusPill, Tabs } from '../../server/frontend/src/components/ui';
import { Choice, Kpi, MONTHS, r1, useApi, useQueryParam } from '../../server/frontend/src/components/common';
import { BLUE, Column, HBars, ORANGE, Period, Registers, YearSelect, d10, daysAgo, pct, today, useAction, useMeta } from '../../server/frontend/src/components/kit';
import { Operation, PoCalendar, PoImplementation, PoOverview, PoSectors, PoSupply } from './types';
import AreaOverview from '../AreaOverview';

const SECTORS = ['crop', 'livestock', 'fruit', 'sericulture'];
const SECTOR_COLORS: Record<string, string> = { crop: '#2f9e6f', livestock: '#c9a227', fruit: '#7b61c9', sericulture: '#3fa7b5' };

function Overview() {
  const [o] = useApi<PoOverview>('/erp/po/overview');
  if (!o) return <Loading />;
  const opCols: Column<Operation>[] = [{ key: 'process', label: 'Process' }, { key: 'operation', label: 'Operation' },
    { key: 'dates', label: 'Dates', render: (r) => d10(r.start).slice(5) + ' – ' + d10(r.end).slice(5) },
    { key: 'volume', label: 'Volume', align: 'right', render: (r) => r1(r.volume) + ' ' + r.unit },
    { key: 'labour_h', label: 'Labour h', align: 'right', render: (r) => r1(r.labour_h) }, { key: 'machine_h', label: 'Machine h', align: 'right', render: (r) => r1(r.machine_h) },
    { key: 'material', label: 'Material', render: (r) => (r.material ? r1(r.material_qty) + ' ' + r.material_unit + ' ' + r.material : '-') }];
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label="Rice area" value={r1(o.areas.rice)} unit="ha" />
        <Kpi label="Wheat area" value={r1(o.areas.wheat)} unit="ha" />
        <Kpi label={'Operations ' + o.year} value={o.totals.operations} />
        <Kpi label="Labour need" value={Math.round(o.totals.labour_h).toLocaleString()} unit="h" />
        <Kpi label="Machine need" value={Math.round(o.totals.machine_h).toLocaleString()} unit="h" />
      </div>
      <div className="grid g-side">
        <Panel title="Processes by sector"><HBars rows={o.processes} labelKey="sector" valueKey="n" fmtV={(v) => v} color={(r) => SECTOR_COLORS[r.sector] || BLUE} /></Panel>
        <Panel title="Operations running now"><DataTable rows={o.operations_now} rowKey={(r) => r.process_id + '-' + r.seq} empty="No operation in season today" columns={opCols} /></Panel>
      </div>
      <Panel title="Starting in the next 30 days"><DataTable rows={o.operations_next_30d} rowKey={(r) => r.process_id + '-' + r.seq} empty="Nothing starts in the next 30 days" columns={opCols} /></Panel>
    </div>
  );
}

function Sectors() {
  const [d, reload] = useApi<PoSectors>('/erp/po/sectors');
  const [run, busy] = useAction(reload);
  if (!d) return <Loading />;
  return (
    <div className="stack">
      <div className="grid g2">
        {d.sectors.map((s) => (
          <Panel key={s.sector} title={<span><i className="swatch" style={{ background: SECTOR_COLORS[s.sector] || '#9aa8a0' }} />{s.sector}</span>}
            extra={<span className="small muted">{s.people} people · {s.machines} machines · {r1(s.area_ha)} ha</span>}>
            <DataTable rows={s.units} rowKey={(r) => r.id} columns={[{ key: 'name', label: 'Unit' }, { key: 'people', label: 'People', align: 'right' },
              { key: 'machines', label: 'Machines', align: 'right' }, { key: 'area_ha', label: 'ha', align: 'right', render: (r) => r1(r.area_ha) },
              { key: 'sector', label: 'Sector', render: (r) => (
                <TextField select size="small" value={r.production_sector || ''} disabled={busy} inputProps={{ 'aria-label': 'Sector of ' + r.name }} SelectProps={{ displayEmpty: true }}
                  onChange={(e) => run(() => put('/erp/po/sectors/' + r.id, { production_sector: e.target.value || null }), r.name + ': sector changed')}>
                  <MenuItem value="">unassigned</MenuItem>{SECTORS.map((x) => <MenuItem key={x} value={x}>{x}</MenuItem>)}
                </TextField>) }]} />
          </Panel>
        ))}
      </div>
      <div className="grid g2">
        <Panel title="Production processes">
          <DataTable rows={d.processes} rowKey={(r) => r.id} columns={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Process' }, { key: 'sector', label: 'Sector' },
            { key: 'department_name', label: 'Unit' }, { key: 'volume', label: 'Volume', align: 'right', render: (r) => r1(r.volume) + ' ' + r.unit },
            { key: 'status', label: '', render: (r) => <StatusPill status={r.status} /> }]} />
        </Panel>
        <Panel title="Work orders this year by category">
          <HBars rows={d.orders} labelKey="category" valueKey="completed" refKey="orders" fmtV={(v) => v} />
          <div className="small muted">bar = completed, line = all orders</div>
        </Panel>
      </div>
    </div>
  );
}

function Calendar() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [sector, setSector] = useState('');
  const [d] = useApi<PoCalendar>('/erp/po/calendar?year=' + year);
  if (!d) return <Loading />;
  const ops = d.operations.filter((o) => !sector || o.sector === sector);
  const days = (year % 4 === 0 ? 366 : 365);
  const now = new Date();
  const todayDoy = now.getFullYear() === year ? Math.floor((now.getTime() - new Date(year, 0, 0).getTime()) / 86400000) : null;
  let last: string | null = null;
  return (
    <div className="stack">
      <div className="reg-toolbar"><YearSelect value={year} onChange={setYear} />
        <Choice value={sector} onChange={setSector} options={[{ value: '', label: 'All sectors' }].concat(SECTORS.map((s) => ({ value: s, label: s })))} />
        <span className="small muted">{ops.length} operations · crop volumes from {d.plan_id ? 'the approved annual plan' : 'the field areas'}</span></div>
      <Panel title={'Operation calendar ' + year}>
        <div className="gantt">
          <div className="gantt-head"><span /><div className="gantt-months">{MONTHS.map((m) => <span key={m}>{m}</span>)}</div></div>
          {ops.map((o) => {
            const head = o.process !== last;
            last = o.process;
            const wrap = o.end_doy < o.start_doy;
            const bars = wrap ? [[o.start_doy, days], [1, o.end_doy]] : [[o.start_doy, o.end_doy]];
            return (
              <React.Fragment key={o.process_id + '-' + o.seq}>
                {head && <div className="gantt-row"><b>{o.process}</b><span /></div>}
                <div className="gantt-row" title={o.operation + ': ' + d10(o.start) + ' – ' + d10(o.end) + ' · ' + r1(o.labour_h) + ' labour h · ' + r1(o.machine_h) + ' machine h'}>
                  <span style={{ paddingLeft: 12 }}>{o.operation}</span>
                  <div className="gantt-track">
                    {bars.map(([a, b], i) => <span key={i} className="gantt-bar" style={{ left: (100 * (a - 1) / days) + '%', width: Math.max(0.4, 100 * (b - a + 1) / days) + '%',
                      background: SECTOR_COLORS[o.sector] || BLUE }} />)}
                    {todayDoy && <span className="gantt-today" style={{ left: (100 * (todayDoy - 1) / days) + '%' }} />}
                  </div>
                </div>
              </React.Fragment>
            );
          })}
        </div>
      </Panel>
      <Panel title="Requirements">
        <DataTable rows={ops} rowKey={(r) => r.process_id + '-' + r.seq} maxHeight={420} columns={[{ key: 'process_code', label: 'Process' }, { key: 'operation', label: 'Operation' },
          { key: 'dates', label: 'Dates', render: (r) => d10(r.start).slice(5) + ' – ' + d10(r.end).slice(5) },
          { key: 'volume', label: 'Volume', align: 'right', render: (r) => r1(r.volume) + ' ' + r.unit },
          { key: 'labour_h', label: 'Labour h', align: 'right', render: (r) => r1(r.labour_h) },
          { key: 'equipment_type', label: 'Machine', render: (r) => r.equipment_type || '-' }, { key: 'machine_h', label: 'Machine h', align: 'right', render: (r) => r1(r.machine_h) },
          { key: 'material', label: 'Material', render: (r) => (r.material ? r1(r.material_qty) + ' ' + r.material_unit + ' ' + r.material : '-') },
          { key: 'requirements', label: 'Requirements', render: (r) => r.requirements || '-' }]} />
      </Panel>
    </div>
  );
}

function Supply() {
  const [days, setDays] = useState(60);
  const [d] = useApi<PoSupply>('/erp/po/supply?days=' + days);
  return (
    <div className="stack">
      <div className="reg-toolbar"><span className="small muted">Operations starting in the next</span>
        <Choice value={days} onChange={(x) => setDays(Number(x))} options={[30, 60, 90, 180].map((x) => ({ value: x, label: x + ' days' }))} />
        {d && <span className="small muted">{d.from} – {d.to}</span>}</div>
      {!d ? <Loading /> : (
        <Panel title="Material supply for the coming operations">
          <DataTable rows={d.materials} rowKey={(r) => r.material_id || r.material} empty="No material is needed in this period" columns={[
            { key: 'material', label: 'Material' }, { key: 'first_needed', label: 'First needed', render: (r) => d10(r.first_needed) },
            { key: 'required', label: 'Required', align: 'right', render: (r) => r1(r.required) + ' ' + r.unit },
            { key: 'in_stock', label: 'In stock', align: 'right', render: (r) => r1(r.in_stock) }, { key: 'on_order', label: 'On order', align: 'right', render: (r) => r1(r.on_order) },
            { key: 'shortage', label: 'Short', align: 'right', render: (r) => <b className={r.shortage > 0 ? 'text-bad' : ''}>{r1(r.shortage)}</b> },
            { key: 'operations', label: 'For', render: (r) => r.operations.join(', ') }, { key: 'state', label: '', render: (r) => <StatusPill status={r.state} /> }]} />
          <div className="small muted">short items are bought through a purchase order in Seed &amp; farming materials; unlinked norms name a material that is not in the register.</div>
        </Panel>
      )}
    </div>
  );
}

function Implementation() {
  const [p, setP] = useState({ from: today().slice(0, 4) + '-01-01', to: today() });
  const [d] = useApi<PoImplementation>('/erp/po/implementation?from=' + p.from + '&to=' + p.to);
  return (
    <div className="stack">
      <div className="reg-toolbar"><Period from={p.from} to={p.to} onChange={(from, to) => setP({ from, to })} />
        <Button className="btn" onClick={() => setP({ from: daysAgo(29), to: today() })}>Last 30 days</Button></div>
      {!d ? <Loading /> : (
        <>
          <div className="kpi-row">
            <Kpi label="Plan carried out" value={r1(d.kpi.plan_pct)} unit="%" />
            <Kpi label="Work orders" value={d.kpi.orders} sub={pct(d.kpi.completion_pct) + ' completed'} />
            <Kpi label="Delayed" value={d.kpi.delayed} tone={d.kpi.delayed ? 'bad' : 'good'} />
            <Kpi label="Quality issues" value={d.kpi.quality_issues} tone={d.kpi.quality_issues ? 'bad' : 'good'} />
          </div>
          <div className="grid g2">
            <Panel title="Planned tasks carried out">
              <HBars rows={d.tasks.map((t) => ({ ...t, label: t.process + ' · ' + t.department_name }))} labelKey="label" valueKey="executed" refKey="planned" unit="ha"
                color={(r) => (r.pct >= 90 ? BLUE : ORANGE)} />
              <div className="small muted">bar = carried out, line = planned</div>
            </Panel>
            <Panel title="Work orders by category">
              <HBars rows={d.by_category} labelKey="category" valueKey="completed" refKey="orders" fmtV={(v) => v} />
            </Panel>
          </div>
          <Panel title="By unit">
            <DataTable rows={d.by_unit} rowKey={(r) => r.department_id} columns={[{ key: 'department_name', label: 'Unit' }, { key: 'orders', label: 'Orders', align: 'right' },
              { key: 'completed', label: 'Completed', align: 'right' }, { key: 'cancelled', label: 'Cancelled', align: 'right' },
              { key: 'completion_pct', label: 'Completion', align: 'right', render: (r) => pct(r.completion_pct) },
              { key: 'on_time_pct', label: 'On time', align: 'right', render: (r) => pct(r.on_time_pct) },
              { key: 'delayed', label: 'Delayed', align: 'right' }, { key: 'quality_issues', label: 'Quality issues', align: 'right' }]} />
          </Panel>
        </>
      )}
    </div>
  );
}

export default function PoPage() {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [meta] = useMeta('po');
  return (
    <div>
      <PageTitle>Production organisation</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Overview' }, { key: 'sectors', label: 'Sectors' }, { key: 'calendar', label: 'Calendar' },
        { key: 'supply', label: 'Material supply' }, { key: 'implementation', label: 'Implementation' }, { key: 'registers', label: 'Processes & norms' }]} active={tab} onChange={setTab} />
      {tab === 'overview' && <><AreaOverview area="po" /><div className="area-details"><Overview /></div></>}
      {tab === 'sectors' && <Sectors />}
      {tab === 'calendar' && <Calendar />}
      {tab === 'supply' && <Supply />}
      {tab === 'implementation' && <Implementation />}
      {tab === 'registers' && <Registers area="po" meta={meta} regs={['processes', 'operations', 'norms']} />}
    </div>
  );
}
