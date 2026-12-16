// ERP water management (SRS 3.6, WM-001 .. WM-014) on the bird's-eye photo: water sources and their reserve, pumps,
// canals and hydraulic facilities, the irrigation state of every field, the monthly water balance (required by the
// crops against what the pumps can deliver), allocation, schedules, consumption, flood control and asset upkeep.
import React, { useState } from 'react';
import IconButton from '@mui/material/IconButton';
import Button from '@mui/material/Button';
import { post } from '../../server/frontend/src/api';
import FarmMap, { LegendItem, MapMarker, useMapView } from '../../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../../server/frontend/src/components/ui';
import { Field, Kpi, NumInput, money, r1, useApi, useQueryParam } from '../../server/frontend/src/components/common';
import { BLUE, ORANGE, MonthBars, Registers, YearSelect, d10, pct, useAction, useMeta } from '../../server/frontend/src/components/kit';
import { Id, WaterSource, WmBalance, WmMap, WmOverview } from './types';
import AreaOverview from '../AreaOverview';

const STATE_COLORS: Record<string, string> = { ok: '#2a78d6', short: '#e9a46a', dry: '#c8641f', no_need: '#cfd8d2' };
const STATE_LEGEND: LegendItem[] = [{ color: STATE_COLORS.ok, label: 'Supplied' }, { color: STATE_COLORS.short, label: 'Under-supplied' },
  { color: STATE_COLORS.dry, label: 'Too dry' }, { color: STATE_COLORS.no_need, label: 'No irrigation now' }];
const PUMP_COLORS: Record<string, string> = { running: '#2f9e6f', stopped: '#9aa8a0', fault: '#d64545' };
const SOURCE_COLORS: Record<string, string> = { operating: '#2a78d6', low: '#e9a46a', dry: '#c8641f' };

function Canals({ canals, facilities }: Pick<WmMap, 'canals' | 'facilities'>) {
  const { k } = useMapView();
  return (
    <g>
      {canals.map((c) => (
        <polyline key={c.id} points={c.points.map((p) => p.join(',')).join(' ')} fill="none" stroke="#7fd3ff"
          strokeWidth={(c.canal_type === 'main' ? 4 : 2.5) * k} strokeLinecap="round" strokeLinejoin="round" opacity={0.95}>
          <title>{c.name} · {c.capacity_m3h} m³/h</title>
        </polyline>
      ))}
      {facilities.map((f) => (
        <rect key={f.id} x={f.x - 4 * k} y={f.y - 4 * k} width={8 * k} height={8 * k} fill={f.status === 'operating' ? '#ffffff' : '#d64545'} stroke="#1d2a22" strokeWidth={1 * k}>
          <title>{f.code} · {f.name} ({f.kind}) · {f.status}</title>
        </rect>
      ))}
    </g>
  );
}

function LevelForm({ source, onClose, onSaved }: { source: WaterSource; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<number | ''>(Math.round(source.current_m3));
  const [run, busy] = useAction(onSaved);
  return (
    <Modal title={'Measured reserve · ' + source.name} onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post('/erp/wm/sources/' + source.id + '/level', { current_m3: v }), 'Reserve updated')}>Save</Button>
    </>}>
      <Field label={'Reserve (m³) of ' + Math.round(source.capacity_m3).toLocaleString() + ' m³'}><NumInput value={v} onChange={setV} min={0} /></Field>
    </Modal>
  );
}

function MapTab() {
  const [m, reload] = useApi<WmMap>('/erp/wm/map');
  const [sel, setSel] = useState<Id | null>(null);
  const [level, setLevel] = useState<WaterSource | null>(null);
  if (!m) return <Loading />;
  const f = sel && m.fields.find((x) => x.id === sel);
  return (
    <div className="grid g-side-r">
      <Panel title="Irrigation state" extra={<span className="small muted">canals in light blue · squares are gates and facilities</span>}>
        <FarmMap fields={m.fields} fillFor={(x) => STATE_COLORS[x.state]} fieldOpacity={0.6} labelFor={(x) => [x.soil_no]} selectedId={sel}
          onFieldClick={(x) => setSel(x.id)} onMapClick={() => setSel(null)} featureLabels={false}
          legend={STATE_LEGEND.concat([{ color: PUMP_COLORS.running, label: 'Pump running', shape: 'circle' }, { color: PUMP_COLORS.fault, label: 'Pump fault', shape: 'circle' },
            { color: SOURCE_COLORS.operating, label: 'Water source', shape: 'circle' }])}>
          <Canals canals={m.canals} facilities={m.facilities} />
          {m.pumps.map((p) => <MapMarker key={'p' + p.id} x={p.x} y={p.y} r={8} color={PUMP_COLORS[p.status] || '#9aa8a0'} icon="P"
            title={p.name + ' · ' + p.status + ' · ' + p.flow_m3h + ' m³/h'} />)}
          {m.sources.map((s) => <MapMarker key={'s' + s.id} x={s.x} y={s.y} r={10} color={SOURCE_COLORS[s.status] || BLUE} label={s.code}
            title={s.name + (s.capacity_m3 ? ': ' + Math.round(s.current_m3).toLocaleString() + ' of ' + Math.round(s.capacity_m3).toLocaleString() + ' m³' : ': ' + s.safe_yield_m3h + ' m³/h safe yield')}
            onClick={s.capacity_m3 ? () => setLevel(s) : undefined} />)}
        </FarmMap>
      </Panel>
      <div className="stack">
        {f ? (
          <Panel title={'Field ' + f.soil_no} extra={<IconButton className="btn" size="small" aria-label="Close" onClick={() => setSel(null)}>×</IconButton>}>
            <div className="chips"><span className="chip">{f.crop}</span><span className="chip">{r1(f.area_ha)} ha</span><span className="chip">{f.department_name}</span>
              <StatusPill status={f.state} /></div>
            <table className="table"><tbody>
              <tr><td>Required this month</td><td className="num">{money(f.required_m3)} m³</td></tr>
              <tr><td>Allocated this month</td><td className="num">{money(f.allocated_m3)} m³</td></tr>
              <tr><td>Delivered</td><td className="num">{money(f.delivered_m3)} m³</td></tr>
              <tr><td>Water level</td><td className="num">{f.water_level_cm === null ? '-' : r1(f.water_level_cm) + ' cm'}</td></tr>
              <tr><td>Soil moisture</td><td className="num">{f.moisture_pct === null ? '-' : pct(f.moisture_pct)}</td></tr>
              <tr><td>Measured</td><td>{d10(f.measured_at)}</td></tr>
              <tr><td>Schedule</td><td>{f.schedule ? d10(f.schedule.start_date) + ' – ' + d10(f.schedule.end_date) + ', ' + f.schedule.depth_mm + ' mm every ' + f.schedule.interval_days + ' d' : 'none'}{f.coverage_pct !== null ? ' · ' + pct(f.coverage_pct) + ' covered' : ''}</td></tr>
            </tbody></table>
          </Panel>
        ) : <div className="info-box">Click a field for its water figures, a pond to record its measured reserve.</div>}
        <Panel title="Water sources" extra={<span className="small muted">ponds: reserve · rivers and wells: safe yield</span>}>
          <DataTable rows={m.sources} rowKey={(r) => r.id} onRowClick={(r) => r.capacity_m3 && setLevel(r)} columns={[{ key: 'name', label: 'Source' },
            { key: 'fill', label: 'Reserve', align: 'right', render: (r) => (r.capacity_m3 ? pct(100 * r.current_m3 / r.capacity_m3) : money(r.safe_yield_m3h) + ' m³/h') },
            { key: 'status', label: '', render: (r) => <StatusPill status={r.status} /> }]} />
        </Panel>
        <Panel title="Pumps">
          <DataTable rows={m.pumps} rowKey={(r) => r.id} columns={[{ key: 'name', label: 'Pump' }, { key: 'flow_m3h', label: 'm³/h', align: 'right' },
            { key: 'status', label: '', render: (r) => <StatusPill status={r.status} /> }]} />
        </Panel>
      </div>
      {level && <LevelForm source={level} onClose={() => setLevel(null)} onSaved={() => { setLevel(null); reload(); }} />}
    </div>
  );
}

function Balance() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [b] = useApi<WmBalance>('/erp/wm/balance?year=' + year);
  return (
    <div className="stack">
      <div className="reg-toolbar"><YearSelect value={year} onChange={setYear} />
        {b && <span className="small muted">pump capacity {money(b.pump_flow_m3h)} m³/h × {b.hours_per_day} h a day{b.plan_id ? '' : ' · no approved plan: field areas used'}</span>}</div>
      {!b ? <Loading /> : (
        <>
          <div className="kpi-row">
            <Kpi label="Required by the crops" value={money(b.totals.required_m3)} unit="m³" />
            <Kpi label="Pump capacity" value={money(b.totals.available_m3)} unit="m³" />
            <Kpi label="Allocated" value={money(b.totals.allocated_m3)} unit="m³" />
            <Kpi label="Consumed (metered)" value={money(b.totals.consumed_m3)} unit="m³" />
            <Kpi label="Pump energy" value={money(b.totals.energy_kwh)} unit="kWh" />
          </div>
          <Panel title={'Water balance ' + b.year}>
            <MonthBars rows={b.months} series={[{ key: 'required_m3', label: 'Required', color: ORANGE }, { key: 'available_m3', label: 'Pump capacity', color: BLUE }]} unit="m³" height={220} />
          </Panel>
          <Panel title="By month">
            <DataTable rows={b.months} rowKey={(r) => r.month} columns={[{ key: 'month', label: 'Month' },
              { key: 'required_m3', label: 'Required m³', align: 'right', render: (r) => money(r.required_m3) },
              { key: 'available_m3', label: 'Capacity m³', align: 'right', render: (r) => money(r.available_m3) },
              { key: 'balance_m3', label: 'Balance m³', align: 'right', render: (r) => <span className={r.balance_m3 < 0 ? 'text-bad' : ''}>{money(r.balance_m3)}</span> },
              { key: 'allocated_m3', label: 'Allocated m³', align: 'right', render: (r) => money(r.allocated_m3) },
              { key: 'consumed_m3', label: 'Consumed m³', align: 'right', render: (r) => money(r.consumed_m3) },
              { key: 'utilisation_pct', label: 'Pump use', align: 'right', render: (r) => pct(r.utilisation_pct) }]} />
          </Panel>
        </>
      )}
    </div>
  );
}

function Overview() {
  const [o] = useApi<WmOverview>('/erp/wm/overview');
  if (!o) return <Loading />;
  const k = o.kpi;
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label="Water reserve" value={money(k.reserve_m3)} unit="m³" sub={pct(k.reserve_pct) + ' of capacity'} tone={k.reserve_pct < 30 ? 'bad' : 'good'} />
        <Kpi label="Pumps running" value={k.pumps_running} sub={k.pumps_fault + ' in fault'} tone={k.pumps_fault ? 'bad' : undefined} />
        <Kpi label="This month: required" value={money(k.month_required_m3)} unit="m³" sub={money(k.month_available_m3) + ' m³ pump capacity'}
          tone={k.month_required_m3 > k.month_available_m3 ? 'bad' : 'good'} />
        <Kpi label="Consumed (30 days)" value={money(k.consumed_30d_m3)} unit="m³" />
        <Kpi label="Flood risk" value={k.flood_risk} tone={k.flood_risk === 'high' ? 'bad' : undefined} />
        <Kpi label="Facility faults" value={k.facility_faults} tone={k.facility_faults ? 'bad' : 'good'} />
      </div>
      <div className="grid g2">
        <Panel title={'Water balance ' + o.balance.year}>
          <MonthBars rows={o.balance.months} series={[{ key: 'required_m3', label: 'Required', color: ORANGE }, { key: 'available_m3', label: 'Pump capacity', color: BLUE }]} unit="m³" />
        </Panel>
        <Panel title="Sources">
          <DataTable rows={o.sources} rowKey={(r) => r.id} columns={[{ key: 'name', label: 'Source' }, { key: 'kind', label: 'Kind' },
            { key: 'current_m3', label: 'Reserve m³', align: 'right', render: (r) => (r.capacity_m3 ? money(r.current_m3) : 'flow') },
            { key: 'capacity_m3', label: 'Capacity', align: 'right', render: (r) => (r.capacity_m3 ? money(r.capacity_m3) + ' m³' : money(r.safe_yield_m3h) + ' m³/h') },
            { key: 'status', label: '', render: (r) => <StatusPill status={r.status} /> }]} />
        </Panel>
      </div>
      <div className="grid g3">
        <Panel title="Facility faults">
          <DataTable rows={o.faults} rowKey={(r) => r.id} empty="None" columns={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Facility' },
            { key: 'status', label: '', render: (r) => <StatusPill status={r.status} /> }]} />
        </Panel>
        <Panel title="Flood watch">
          <DataTable rows={o.flood} rowKey={(r) => r.id} columns={[{ key: 'record_date', label: 'Date', render: (r) => d10(r.record_date) }, { key: 'location', label: 'Where' },
            { key: 'water_level_m', label: 'Level / warning', align: 'right', render: (r) => r1(r.water_level_m) + ' / ' + r1(r.warning_level_m) + ' m' },
            { key: 'risk', label: 'Risk', render: (r) => <StatusPill status={r.risk} /> }]} />
        </Panel>
        <Panel title="Open asset maintenance">
          <DataTable rows={o.maintenance} rowKey={(r) => r.id} empty="None" columns={[{ key: 'asset_name', label: 'Asset' }, { key: 'kind', label: 'Work' },
            { key: 'planned_date', label: 'Planned', render: (r) => d10(r.planned_date) }, { key: 'status', label: '', render: (r) => <StatusPill status={r.status} /> }]} />
        </Panel>
      </div>
    </div>
  );
}

export default function WmPage() {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [meta] = useMeta('wm');
  return (
    <div>
      <PageTitle>Water management</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Overview' }, { key: 'map', label: 'Irrigation map' }, { key: 'balance', label: 'Water balance' },
        { key: 'registers', label: 'Registers' }]} active={tab} onChange={setTab} />
      {tab === 'overview' && <><AreaOverview area="wm" /><div className="area-details"><Overview /></div></>}
      {tab === 'map' && <MapTab />}
      {tab === 'balance' && <Balance />}
      {tab === 'registers' && <Registers area="wm" meta={meta} regs={['sources', 'facilities', 'allocations', 'schedules', 'consumption', 'flood', 'maintenance']} />}
    </div>
  );
}
