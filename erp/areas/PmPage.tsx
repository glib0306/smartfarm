// ERP product management (SRS 3.10, PM-001 .. PM-012) on the bird's-eye photo: planned, estimated and harvested yield
// of every field, harvest records with weighbridge tickets and acceptance into store (as a seed batch or as grain),
// product processing (milling, ...), dispatches (sale, state delivery, seed supply) and the trace of every batch.
import React, { useState } from 'react';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';
import Button from '@mui/material/Button';
import { post } from '../../server/frontend/src/api';
import FarmMap, { LegendItem } from '../../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../../server/frontend/src/components/ui';
import { Choice, Field, Kpi, NumInput, TextInput, money, r1, useApi, useQueryParam } from '../../server/frontend/src/components/common';
import { GREY, HBars, RefSelect, RegisterTab, YearSelect, d10, pct, today, useAction, useMeta } from '../../server/frontend/src/components/kit';
import { TraceView } from './SfmPage';
import { AreaMeta, Row } from '../../server/frontend/src/components/kit';
import { Harvest, Id, PmOverview, PmYields, YieldField } from './types';
import { PmDistribution } from './ErpExtras';
import AreaOverview from '../AreaOverview';

type FormProps = { meta: AreaMeta; onClose: () => void; onSaved: () => void };

function vsColor(f: YieldField): string | null {
  if (f.actual_t_ha === null || f.actual_t_ha === undefined || !f.harvested_ha) return null;
  const v = f.vs_plan_pct; // deviation of the harvested yield from the target, in %
  if (v === null || v === undefined) return GREY;
  if (v < -15) return '#c8641f';
  if (v < -5) return '#e9a46a';
  if (v <= 5) return '#cfd8d2';
  if (v <= 15) return '#8fb8e6';
  return '#2a78d6';
}
const VS_LEGEND: LegendItem[] = [{ color: '#c8641f', label: 'more than 15 % below plan' }, { color: '#e9a46a', label: '5 - 15 % below' },
  { color: '#cfd8d2', label: 'on plan (± 5 %)' }, { color: '#8fb8e6', label: '5 - 15 % above' }, { color: '#2a78d6', label: 'more than 15 % above' },
  { color: '#ffffff', label: 'not harvested' }];

function YieldMap({ onField }: { onField: (id: Id) => void }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const [mode, setMode] = useState('vs');
  const [d] = useApi<PmYields>('/erp/pm/yields?year=' + year);
  const [sel, setSel] = useState<Id | null>(null);
  if (!d) return <Loading />;
  const fields = d.fields.map((f) => ({ ...f, id: f.field_id }));
  const f = sel && fields.find((x) => x.id === sel);
  return (
    <div className="stack">
      <div className="reg-toolbar"><YearSelect value={year} onChange={setYear} />
        <Choice value={mode} onChange={setMode} options={[{ value: 'vs', label: 'Harvest against plan' }, { value: 'variety', label: 'Variety' }]} />
        <span className="small muted">{d.plan ? 'targets from plan ' + d.plan.plan_no + ' v' + d.plan.version : 'no approved plan for ' + year}</span></div>
      <div className="grid g-side-r">
        <Panel title={'Yields ' + year}>
          <FarmMap fields={fields} fieldOpacity={0.65} selectedId={sel} onFieldClick={(x) => setSel(x.id)} onMapClick={() => setSel(null)} featureLabels={false}
            fillFor={(x) => (mode === 'variety' ? x.color : vsColor(x) || '#ffffff')}
            labelFor={(x) => [x.soil_no, x.actual_t_ha ? r1(x.actual_t_ha) + ' t/ha' : x.estimate_t_ha ? '~' + r1(x.estimate_t_ha) : '']}
            legend={mode === 'variety' ? d.by_variety.map((v) => ({ color: v.color, label: v.cultivar_name })) : VS_LEGEND} />
        </Panel>
        <div className="stack">
          {f ? (
            <Panel title={'Field ' + f.soil_no} extra={<IconButton className="btn" size="small" aria-label="Close" onClick={() => setSel(null)}>×</IconButton>}>
              <div className="chips"><span className="chip"><i className="swatch" style={{ background: f.color }} />{f.cultivar_name}</span><span className="chip">{r1(f.area_ha)} ha</span>
                <span className="chip">{f.department_name}</span>{f.readiness && <StatusPill status={f.readiness} />}</div>
              <table className="table"><tbody>
                <tr><td>Target</td><td className="num">{r1(f.target_t_ha)} t/ha · {r1(f.planned_t)} t</td></tr>
                <tr><td>Estimate</td><td className="num">{f.estimate_t_ha === null ? '-' : r1(f.estimate_t_ha) + ' t/ha · ' + r1(f.estimate_t) + ' t'}</td></tr>
                <tr><td>Harvested</td><td className="num">{r1(f.harvested_ha)} ha · {r1(f.actual_t)} t</td></tr>
                <tr><td>Yield</td><td className="num">{f.actual_t_ha ? r1(f.actual_t_ha) + ' t/ha' : '-'}</td></tr>
                <tr><td>Against plan</td><td className="num">{f.vs_plan_pct === null ? '-' : (f.vs_plan_pct > 0 ? '+' : '') + pct(f.vs_plan_pct)}</td></tr>
                <tr><td>Last harvest</td><td>{d10(f.last_harvest)}</td></tr>
              </tbody></table>
              <Button className="btn" onClick={() => onField(f.field_id)}>Harvest records</Button>
            </Panel>
          ) : <div className="info-box">Labels show the harvested yield (t/ha) or, with ~, the estimate from the growth records.</div>}
          <Panel title="By variety">
            <HBars rows={d.by_variety} labelKey="cultivar_name" valueKey="actual_t" refKey="planned_t" unit="t" color={(r) => r.color} />
            <div className="small muted">bar = harvested, line = planned</div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

function Overview() {
  const [o] = useApi<PmOverview>('/erp/pm/overview');
  if (!o) return <Loading />;
  const k = o.kpi;
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label={'Planned ' + o.year} value={r1(k.planned_t)} unit="t" />
        <Kpi label="Estimated" value={r1(k.estimate_t)} unit="t" />
        <Kpi label="Harvested" value={r1(k.actual_t)} unit="t" sub={r1(k.harvested_ha) + ' of ' + r1(k.area_ha) + ' ha'} tone={k.actual_t >= k.planned_t ? 'good' : undefined} />
        <Kpi label="Harvests to accept" value={k.waiting} tone={k.waiting ? 'bad' : undefined} />
        <Kpi label="Dispatched" value={money(k.dispatched_value)} />
      </div>
      <div className="grid g2">
        <Panel title="Planned, estimated and harvested by variety">
          <DataTable rows={o.by_variety} rowKey={(r) => r.cultivar_name} columns={[
            { key: 'cultivar_name', label: 'Variety', render: (r) => <span><i className="swatch" style={{ background: r.color }} />{r.cultivar_name}</span> },
            { key: 'area_ha', label: 'ha', align: 'right', render: (r) => r1(r.area_ha) }, { key: 'planned_t', label: 'Planned t', align: 'right', render: (r) => r1(r.planned_t) },
            { key: 'estimate_t', label: 'Estimate t', align: 'right', render: (r) => r1(r.estimate_t) }, { key: 'actual_t', label: 'Harvested t', align: 'right', render: (r) => r1(r.actual_t) }]} />
        </Panel>
        <Panel title="Dispatches by purpose"><HBars rows={o.dispatches} labelKey="purpose" valueKey="value" fmtV={money} /></Panel>
      </div>
      <Panel title="Products in store">
        <DataTable rows={o.products} rowKey={(r) => r.material_id + '-' + r.warehouse_id} columns={[{ key: 'name', label: 'Product' }, { key: 'warehouse_code', label: 'Store' },
          { key: 'qty', label: 'Stock', align: 'right', render: (r) => r1(r.qty) + ' ' + r.unit }, { key: 'value', label: 'Value', align: 'right', render: (r) => money(r.value) }]} />
      </Panel>
    </div>
  );
}

function HarvestDetail({ id, meta, onClose, onChanged, onBatch }: { id: Id; meta: AreaMeta; onClose: () => void; onChanged: () => void; onBatch: (id: Id) => void }) {
  const [x, reload] = useApi<Harvest>('/erp/pm/harvests/' + id);
  const [w, setW] = useState<{ vehicle: string; gross_kg: number | ''; tare_kg: number | '' }>({ vehicle: '', gross_kg: '', tare_kg: '' });
  const [acc, setAcc] = useState<{ use: string; warehouse_id: string; parent_batch_id: string } | null>(null);
  const [run, busy] = useAction(async () => { await reload(); onChanged(); });
  if (!x) return <Modal title="Harvest" onClose={onClose}><Loading /></Modal>;
  const weighing = x.status === 'weighing';
  return (
    <Modal title={'Harvest ' + x.harvest_no} onClose={onClose} wide footer={<>
      {weighing && <Button className="btn btn-danger" color="error" style={{ marginRight: 'auto' }} disabled={busy} onClick={() => {
        const reason = window.prompt('Why is the harvest rejected?');
        if (reason) run(() => post('/erp/pm/harvests/' + x.id + '/reject', { reason }), 'Harvest rejected');
      }}>Reject</Button>}
      {weighing && <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy || !x.net_kg} onClick={() => setAcc({ use: x.crop === 'rice' || x.crop === 'wheat' ? 'seed' : 'grain', warehouse_id: '', parent_batch_id: '' })}>Accept into store</Button>}
      {x.batch_id && <Button className="btn" onClick={() => x.batch_id && onBatch(x.batch_id)}>Batch {x.batch_no}</Button>}
      <Button className="btn" onClick={onClose}>Close</Button></>}>
      <div className="chips" style={{ marginBottom: 10 }}>
        <span className="chip">Field {x.soil_no}</span><span className="chip">{x.cultivar_name}</span><span className="chip">{d10(x.harvest_date)}</span>
        <span className="chip">{r1(x.area_ha)} ha</span><span className="chip">moisture {r1(x.moisture_pct)} %</span>
        <span className="chip">{Math.round(x.net_kg).toLocaleString()} kg net{x.yield_t_ha ? ' · ' + r1(x.yield_t_ha) + ' t/ha' : ''}</span>
        {x.warehouse_code && <span className="chip">in {x.warehouse_code}</span>}{x.accepted_by_name && <span className="chip">accepted by {x.accepted_by_name}</span>}
        <StatusPill status={x.status} />
      </div>
      <Panel title="Weighbridge tickets">
        <DataTable rows={x.weighings} rowKey={(r) => r.id} empty="Not weighed yet" columns={[{ key: 'ticket_no', label: 'Ticket' }, { key: 'weighed_at', label: 'Weighed', render: (r) => String(r.weighed_at).slice(0, 16) },
          { key: 'vehicle', label: 'Vehicle' }, { key: 'gross_kg', label: 'Gross kg', align: 'right', render: (r) => Math.round(r.gross_kg).toLocaleString() },
          { key: 'tare_kg', label: 'Tare kg', align: 'right', render: (r) => Math.round(r.tare_kg).toLocaleString() },
          { key: 'net_kg', label: 'Net kg', align: 'right', render: (r) => Math.round(r.net_kg).toLocaleString() }, { key: 'full_name', label: 'By' }]} />
        {weighing && (
          <div className="reg-toolbar" style={{ marginTop: 8 }}>
            <TextInput value={w.vehicle} onChange={(v) => setW({ ...w, vehicle: v })} placeholder="Vehicle" aria-label="Vehicle" />
            <NumInput value={w.gross_kg} onChange={(v) => setW({ ...w, gross_kg: v })} placeholder="Gross kg" aria-label="Gross kg" />
            <NumInput value={w.tare_kg} onChange={(v) => setW({ ...w, tare_kg: v })} placeholder="Tare kg" aria-label="Tare kg" />
            <Button className="btn" disabled={busy} onClick={() => run(() => post('/erp/pm/harvests/' + x.id + '/weighings', w), 'Ticket recorded').then((r) => r && setW({ vehicle: '', gross_kg: '', tare_kg: '' }))}>+ Ticket</Button>
          </div>
        )}
      </Panel>
      {acc && (
        <Modal title={'Accept ' + x.harvest_no} onClose={() => setAcc(null)} footer={<>
          <Button className="btn" onClick={() => setAcc(null)}>Cancel</Button>
          <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post<Harvest>('/erp/pm/harvests/' + x.id + '/accept', acc),
            (r) => (r && r.batch_no ? 'Seed batch ' + r.batch_no + ' created' : 'Accepted into store')).then((r) => r && setAcc(null))}>Accept</Button></>}>
          <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
            <Field label="Use"><Choice value={acc.use} onChange={(v) => setAcc({ ...acc, use: v })} options={[{ value: 'seed', label: 'Seed (new seed batch, to be certified)' },
              { value: 'grain', label: 'Grain (commercial product)' }]} /></Field>
            <Field label="Store *"><RefSelect required value={acc.warehouse_id} onChange={(v) => setAcc({ ...acc, warehouse_id: v })} options={meta.options.warehouses} /></Field>
            {acc.use === 'seed' && <Field label="Sown from batch" hint="sets the generation of the new batch; empty: certified seed">
              <RefSelect value={acc.parent_batch_id} onChange={(v) => setAcc({ ...acc, parent_batch_id: v })}
                options={x.parent_options.map((b) => ({ value: b.id, label: b.batch_no + ' · ' + b.generation }))} /></Field>}
          </div>
        </Modal>
      )}
    </Modal>
  );
}

function DispatchForm({ meta, onClose, onSaved }: FormProps) {
  const [v, setV] = useState<Row>({ purpose: 'sale', date: today(), customer: '', qty: '' });
  const [run, busy] = useAction(onSaved);
  const set = (k: string) => (x: unknown) => setV({ ...v, [k]: x });
  return (
    <Modal title="Dispatch" onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post<{ dispatch_no: string }>('/erp/pm/dispatches', v), (r) => 'Dispatched ' + (r && r.dispatch_no ? r.dispatch_no : ''))}>Dispatch</Button></>}>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Purpose"><Choice value={v.purpose} onChange={set('purpose')} options={[{ value: 'sale', label: 'Sale' }, { value: 'state_delivery', label: 'State delivery' },
          { value: 'seed_supply', label: 'Seed supply to other farms' }, { value: 'internal', label: 'Internal use' }]} /></Field>
        <Field label="Date"><TextField size="small" fullWidth type="date" value={v.date} onChange={(e) => set('date')(e.target.value)} inputProps={{ max: today() }} /></Field>
        <Field label="Product *"><RefSelect required value={v.material_id} onChange={set('material_id')} options={meta.options.materials} /></Field>
        <Field label="Store *"><RefSelect required value={v.warehouse_id} onChange={set('warehouse_id')} options={meta.options.warehouses} /></Field>
        <Field label="Seed batch" hint="seed leaves the farm only when certified"><RefSelect value={v.batch_id} onChange={set('batch_id')} options={meta.options.batches} /></Field>
        <Field label="Quantity *"><NumInput value={v.qty} onChange={set('qty')} /></Field>
        <Field label="Receiver *"><TextInput value={v.customer} onChange={set('customer')} /></Field>
        <Field label="Unit price" hint="empty: register price"><NumInput value={v.unit_price} onChange={set('unit_price')} /></Field>
        <div style={{ gridColumn: '1 / -1' }}><Field label="Notes"><TextInput value={v.notes} onChange={set('notes')} /></Field></div>
      </div>
    </Modal>
  );
}

function ProcessingForm({ meta, onClose, onSaved }: FormProps) {
  const [v, setV] = useState<Row>({ date: today() });
  const [run, busy] = useAction(onSaved);
  const set = (k: string) => (x: unknown) => setV({ ...v, [k]: x });
  return (
    <Modal title="Product processing" onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post('/erp/pm/processing', v), 'Processing recorded: input issued, output received')}>Record</Button></>}>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Date"><TextField size="small" fullWidth type="date" value={v.date} onChange={(e) => set('date')(e.target.value)} inputProps={{ max: today() }} /></Field>
        <Field label="Store *"><RefSelect required value={v.warehouse_id} onChange={set('warehouse_id')} options={meta.options.warehouses} /></Field>
        <Field label="Input product *"><RefSelect required value={v.input_material_id} onChange={set('input_material_id')} options={meta.options.materials} /></Field>
        <Field label="Input quantity *"><NumInput value={v.input_qty} onChange={set('input_qty')} /></Field>
        <Field label="Output product *"><RefSelect required value={v.output_material_id} onChange={set('output_material_id')} options={meta.options.materials} /></Field>
        <Field label="Output quantity *"><NumInput value={v.output_qty} onChange={set('output_qty')} /></Field>
        <div style={{ gridColumn: '1 / -1' }}><Field label="Notes"><TextInput value={v.notes} onChange={set('notes')} /></Field></div>
      </div>
    </Modal>
  );
}

export default function PmPage() {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [batch, setBatch] = useQueryParam('batch', '');
  const [hv, setHv] = useState<Id | null>(null);
  const [field, setField] = useState('');
  const [form, setForm] = useState<'dispatch' | 'processing' | null>(null);
  const [key, setKey] = useState(0);
  const [meta] = useMeta('pm');
  const bump = () => setKey(key + 1);
  const openBatch = (id: Id) => setBatch(String(id));
  return (
    <div>
      <PageTitle>Product management</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Overview' }, { key: 'yields', label: 'Yield map' }, { key: 'harvests', label: 'Harvests' },
        { key: 'dispatches', label: 'Dispatches' }, { key: 'processing', label: 'Processing' }, { key: 'distribution', label: 'Distribution' }]} active={tab} onChange={setTab} />
      {tab === 'overview' && <><AreaOverview area="pm" /><div className="area-details"><Overview /></div></>}
      {tab === 'distribution' && <PmDistribution meta={meta} />}
      {tab === 'yields' && <YieldMap onField={(id) => { setField(String(id)); setTab('harvests'); }} />}
      {!meta && tab !== 'overview' && tab !== 'yields' && tab !== 'distribution' && <Loading />}
      {meta && tab === 'harvests' && (
        <Panel>
          {field && <div className="reg-note">Field filter on <button className="link" onClick={() => setField('')}>× clear</button></div>}
          <RegisterTab area="pm" reg="harvests" meta={meta} reloadKey={key} filters={{ field_id: field }} onOpen={(r) => setHv(r.id)}
            actions={(r) => (r.batch_id ? <Button className="btn" onClick={() => openBatch(r.batch_id)}>Trace</Button> : null)} />
        </Panel>
      )}
      {meta && tab === 'dispatches' && (
        <Panel extra={<Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setForm('dispatch')}>+ Dispatch</Button>} title="Dispatches">
          <RegisterTab area="pm" reg="dispatches" meta={meta} reloadKey={key}
            actions={(r) => (r.batch_id ? <Button className="btn" onClick={() => openBatch(r.batch_id)}>Trace</Button> : null)} />
        </Panel>
      )}
      {meta && tab === 'processing' && (
        <Panel extra={<Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setForm('processing')}>+ Processing</Button>} title="Product processing">
          <RegisterTab area="pm" reg="processing" meta={meta} reloadKey={key} />
        </Panel>
      )}
      {hv && meta && <HarvestDetail id={hv} meta={meta} onClose={() => setHv(null)} onChanged={bump} onBatch={openBatch} />}
      {form === 'dispatch' && meta && <DispatchForm meta={meta} onClose={() => setForm(null)} onSaved={() => { setForm(null); bump(); }} />}
      {form === 'processing' && meta && <ProcessingForm meta={meta} onClose={() => setForm(null)} onSaved={() => { setForm(null); bump(); }} />}
      {batch && <TraceView key={batch} id={batch} area="pm" onClose={() => setBatch('')} onBatch={openBatch} />}
    </div>
  );
}

