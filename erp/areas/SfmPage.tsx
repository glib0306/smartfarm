// ERP seed & farming materials (SRS 3.7, SFM-001 .. SFM-015): warehouses on the bird's-eye photo, stock by item and
// store with the movement ledger (receipt, issue, transfer, adjustment: stock never goes below zero), seed batches
// from breeder to certified seed with their full trace and processing steps, purchase orders from draft to receipt,
// the seed plan of the year and material consumption.
import React, { useMemo, useState } from 'react';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';
import Button from '@mui/material/Button';
import { post, put } from '../../server/frontend/src/api';
import FarmMap, { MapMarker } from '../../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../../server/frontend/src/components/ui';
import { Choice, Field, Kpi, NumInput, TextInput, money, r1, useApi, useQueryParam } from '../../server/frontend/src/components/common';
import { AreaMeta, BLUE, HBars, MonthBars, ORANGE, Period, RefSelect, RegisterTab, Registers, Row, YearSelect, d10, daysAgo, today, useAction, useMeta } from '../../server/frontend/src/components/kit';
import { BatchTrace, Consumption as ConsumptionData, Id, Material, Procurement, Recall, SeedBatch, SeedPlan as SeedPlanData, SfmOverview, StockLine, StockMove } from './types';
import AreaOverview from '../AreaOverview';
import { InventoryPolicy, SupplierScores } from './Analytics';

type OnBatch = { onBatch: (id: Id) => void };
interface PoLine { material_id: Id | string; qty: number | ''; unit_price: number | '' | null }

const WH_COLORS: Record<string, string> = { seed: '#2f9e6f', grain: '#c9a227', chemical: '#c94f7c', fertiliser: '#7b61c9', fuel: '#8a6d4f', parts: '#3fa7b5', cold: '#2a78d6', general: '#9aa8a0' };
const GEN_ORDER = ['breeder', 'pre_basic', 'basic', 'certified'];
const STEPS = ['drying', 'cleaning', 'grading', 'treatment', 'packing'];

function Overview({ onBatch }: OnBatch) {
  const [o] = useApi<SfmOverview>('/erp/sfm/overview');
  const [wh, setWh] = useState<Id | null>(null);
  if (!o) return <Loading />;
  const k = o.kpi;
  const w = wh && o.warehouses.find((x) => x.id === wh);
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label="Stock value" value={money(k.stock_value)} sub={k.items + ' items in stock'} />
        <Kpi label="Below minimum" value={k.low} tone={k.low ? 'bad' : 'good'} />
        <Kpi label="Open purchase orders" value={k.open_pos} />
        <Kpi label="Seed batches" value={k.batches} />
        <Kpi label="Seed in store" value={Math.round(k.seed_kg).toLocaleString()} unit="kg" />
      </div>
      <div className="grid g-side-r">
        <Panel title="Stores on the farm">
          <FarmMap fields={[]} height={430} onMapClick={() => setWh(null)}
            legend={Object.keys(WH_COLORS).filter((kk) => o.warehouses.some((x) => x.kind === kk)).map((kk) => ({ color: WH_COLORS[kk], label: kk, shape: 'circle' }))}>
            {o.warehouses.map((x) => (
              <MapMarker key={x.id} x={x.x} y={x.y} r={6 + Math.min(10, Math.sqrt(x.value / 4000))} color={WH_COLORS[x.kind] || BLUE} label={x.code}
                title={x.name + ' · ' + r1(x.stock_t) + ' t · ' + money(x.value)} onClick={() => setWh(x.id)} />
            ))}
          </FarmMap>
        </Panel>
        <div className="stack">
          {w ? (
            <Panel title={w.name} extra={<IconButton className="btn" size="small" aria-label="Close" onClick={() => setWh(null)}>×</IconButton>}>
              <div className="chips"><span className="chip">{w.code}</span><span className="chip">{w.kind}</span><StatusPill status={w.status} /></div>
              <HBars rows={[{ l: 'Fill', v: w.stock_t, c: w.capacity_t }]} labelKey="l" valueKey="v" max={w.capacity_t || w.stock_t} unit="t" />
              <div className="small muted">{r1(w.stock_t)} t of {r1(w.capacity_t)} t · value {money(w.value)}</div>
            </Panel>
          ) : <div className="info-box">Marker size follows the stock value; click a store for its fill.</div>}
          <Panel title="Stock value by category"><HBars rows={o.by_category} labelKey="category" valueKey="value" fmtV={money} /></Panel>
          <Panel title="Seed batches"><HBars rows={o.batches_by_status} labelKey="status" valueKey="n" fmtV={(v) => v} /></Panel>
        </div>
      </div>
      <div className="grid g2">
        <Panel title="Seed in store by variety and generation">
          <DataTable rows={o.seed_stock} rowKey={(r) => r.cultivar_id + r.generation} maxHeight={300} columns={[
            { key: 'name', label: 'Variety', render: (r) => <span><i className="swatch" style={{ background: r.color }} />{r.name}</span> },
            { key: 'generation', label: 'Generation' }, { key: 'kg', label: 'kg', align: 'right', render: (r) => Math.round(r.kg).toLocaleString() }]} />
        </Panel>
        <Panel title="Latest movements">
          <MovesTable rows={o.recent} onBatch={onBatch} maxHeight={300} />
        </Panel>
      </div>
      {o.low_stock.length > 0 && (
        <Panel title="Below minimum stock">
          <DataTable rows={o.low_stock} rowKey={(r) => r.material_id + '-' + r.warehouse_id} columns={[{ key: 'name', label: 'Item' }, { key: 'warehouse_code', label: 'Store' },
            { key: 'qty', label: 'Stock', align: 'right', render: (r) => r1(r.qty) + ' ' + r.unit }, { key: 'min_stock', label: 'Minimum', align: 'right', render: (r) => r1(r.min_stock) }]} />
        </Panel>
      )}
    </div>
  );
}

function MovesTable({ rows, onBatch, maxHeight }: OnBatch & { rows: StockMove[]; maxHeight?: number }) {
  return (
    <DataTable rows={rows} rowKey={(r) => r.id} maxHeight={maxHeight} columns={[
      { key: 'move_date', label: 'Date', render: (r) => d10(r.move_date) }, { key: 'move_no', label: 'No' },
      { key: 'kind', label: 'Kind', render: (r) => <StatusPill status={r.kind} /> }, { key: 'material_name', label: 'Item' },
      { key: 'qty', label: 'Qty', align: 'right', render: (r) => <span className={r.qty < 0 ? 'text-bad' : ''}>{r1(r.qty)} {r.unit}</span> },
      { key: 'warehouse_code', label: 'Store' },
      { key: 'batch_no', label: 'Batch', render: (r) => (r.batch_no ? <button className="link" onClick={(e) => { e.stopPropagation(); if (r.batch_id) onBatch(r.batch_id); }}>{r.batch_no}</button> : '-') },
      { key: 'ref', label: 'For', render: (r) => r.department_name || r.counterparty || r.ref_type }]} />
  );
}

function MoveForm({ meta, materials, init, onClose, onSaved }: { meta: AreaMeta; materials: Material[]; init: Row; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Row>({ kind: 'issue', date: today(), qty: '', ...init });
  const [run, busy] = useAction(onSaved);
  const mat = materials.find((m) => String(m.id) === String(v.material_id));
  const set = (k: string) => (x: unknown) => setV({ ...v, [k]: x });
  return (
    <Modal title="Stock movement" onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post<{ moves: Array<{ move_no: string }> }>('/erp/sfm/moves', v), (r) => 'Booked ' + r.moves.map((m) => m.move_no).join(', '))}>Book</Button>
    </>}>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Movement"><Choice value={v.kind} onChange={set('kind')} options={[{ value: 'receipt', label: 'Receipt' }, { value: 'issue', label: 'Issue' },
          { value: 'transfer', label: 'Transfer' }, { value: 'adjust', label: 'Adjustment (stock count)' }]} /></Field>
        <Field label="Date"><TextField size="small" fullWidth type="date" value={v.date} onChange={(e) => set('date')(e.target.value)} inputProps={{ max: today() }} /></Field>
        <Field label="Item *"><RefSelect required value={v.material_id} onChange={set('material_id')}
          options={materials.map((m) => ({ value: m.id, label: m.name + ' (' + m.unit + ')', grp: m.category }))} /></Field>
        <Field label={v.kind === 'transfer' ? 'From store *' : 'Store *'}><RefSelect required value={v.warehouse_id} onChange={set('warehouse_id')} options={meta.options.warehouses} /></Field>
        {v.kind === 'transfer' && <Field label="To store *"><RefSelect required value={v.to_warehouse_id} onChange={set('to_warehouse_id')} options={meta.options.warehouses} /></Field>}
        <Field label={'Quantity' + (mat ? ' (' + mat.unit + ')' : '') + ' *'} hint={v.kind === 'adjust' ? 'negative for a loss, positive for a surplus' : undefined}>
          <NumInput value={v.qty} onChange={set('qty')} /></Field>
        {mat && mat.category === 'seed' && <Field label="Seed batch"><RefSelect value={v.batch_id} onChange={set('batch_id')} options={meta.options.batches} /></Field>}
        {v.kind === 'receipt' && <Field label="Unit price" hint={mat ? 'register price ' + mat.unit_price : undefined}><NumInput value={v.unit_price} onChange={set('unit_price')} /></Field>}
        {v.kind === 'issue' && <Field label="Issued to unit"><RefSelect value={v.department_id} onChange={set('department_id')} options={meta.options.departments || []} /></Field>}
        {(v.kind === 'receipt' || v.kind === 'issue') && <Field label={v.kind === 'receipt' ? 'Supplier / from' : 'Receiver'}><TextInput value={v.counterparty} onChange={set('counterparty')} /></Field>}
        <div style={{ gridColumn: '1 / -1' }}><Field label={v.kind === 'adjust' ? 'Reason *' : 'Notes'}><TextInput value={v.notes} onChange={set('notes')} /></Field></div>
      </div>
    </Modal>
  );
}

function Stock({ meta, materials, onBatch }: OnBatch & { meta: AreaMeta | null; materials: Material[] }) {
  const [stock, reloadStock] = useApi<StockLine[]>('/erp/sfm/stock');
  const [p, setP] = useState({ from: daysAgo(60), to: today(), kind: '' });
  const [moves, reloadMoves] = useApi<StockMove[]>('/erp/sfm/moves?from=' + p.from + '&to=' + p.to + (p.kind ? '&kind=' + p.kind : '') + '&limit=1000');
  const [form, setForm] = useState<Row | null>(null);
  const [q, setQ] = useState('');
  const shown = useMemo(() => (stock || []).filter((s) => !q || (s.name + s.code + s.category + s.warehouse_code).toLowerCase().indexOf(q.toLowerCase()) >= 0), [stock, q]);
  if (!stock || !meta) return <Loading />;
  return (
    <div className="stack">
      <Panel title="Stock by item and store" extra={<Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setForm({})}>+ Movement</Button>}>
        <div className="reg-toolbar"><TextField size="small" type="search" placeholder="Search ..." value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="small muted">{shown.length} lines · {money(shown.reduce((a, s) => a + s.value, 0))}</span></div>
        <DataTable rows={shown} rowKey={(r) => r.material_id + '-' + r.warehouse_id} maxHeight={380} onRowClick={(r) => setForm({ material_id: r.material_id, warehouse_id: r.warehouse_id })} columns={[
          { key: 'code', label: 'Code' }, { key: 'name', label: 'Item' }, { key: 'category', label: 'Category' }, { key: 'warehouse_code', label: 'Store' },
          { key: 'qty', label: 'Stock', align: 'right', render: (r) => <span className={r.min_stock && r.qty < r.min_stock ? 'text-bad' : ''}>{r1(r.qty)} {r.unit}</span> },
          { key: 'min_stock', label: 'Min', align: 'right', render: (r) => (r.min_stock ? r1(r.min_stock) : '-') },
          { key: 'unit_price', label: 'Price', align: 'right', render: (r) => r1(r.unit_price) }, { key: 'value', label: 'Value', align: 'right', render: (r) => money(r.value) },
          { key: 'last_move', label: 'Last move', render: (r) => d10(r.last_move) }]} />
      </Panel>
      <Panel title="Movement ledger">
        <div className="reg-toolbar"><Period from={p.from} to={p.to} onChange={(from, to) => setP({ ...p, from, to })} />
          <Choice value={p.kind} onChange={(kind) => setP({ ...p, kind })} options={[{ value: '', label: 'All movements' }, { value: 'receipt', label: 'Receipts' },
            { value: 'issue', label: 'Issues' }, { value: 'transfer', label: 'Transfers' }, { value: 'adjust', label: 'Adjustments' }]} />
          <span className="small muted">{moves ? moves.length + ' movements' : ''}</span></div>
        {!moves ? <Loading /> : <MovesTable rows={moves} onBatch={onBatch} maxHeight={420} />}
      </Panel>
      {form && <MoveForm meta={meta} materials={materials} init={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); reloadStock(); reloadMoves(); }} />}
    </div>
  );
}

// the full history of a seed batch: generations up and down, the field and harvest it came from, processing,
// inspections and certificates, every stock movement and every dispatch
export function TraceView({ id, onClose, onBatch, area = 'sfm' }: OnBatch & { id: Id | string; onClose: () => void; area?: 'sfm' | 'pm' }) {
  const [t, reload] = useApi<BatchTrace>(area === 'sfm' ? '/erp/sfm/batches/' + id + '/trace' : '/erp/' + area + '/trace/' + id);
  const [meta] = useApi<AreaMeta>(area === 'sfm' ? '/erp/sfm/meta' : null);
  const [proc, setProc] = useState(false);
  const [fwd, setFwd] = useState(false);
  if (!t) return <Modal title="Seed batch" onClose={onClose}><Loading /></Modal>;
  const b = t.batch;
  const chain = t.ancestors.slice().reverse().concat([b]);
  return (
    <Modal title={'Seed batch ' + b.batch_no} onClose={onClose} wide footer={<>
      {area === 'sfm' && ['rejected', 'exhausted'].indexOf(b.status) < 0 && <Button className="btn" onClick={() => setProc(true)} style={{ marginRight: 'auto' }}>Processing step</Button>}
      <Button className="btn no-print" onClick={() => setFwd(true)} title="Every later generation of this batch, where it is and who received it">Forward trace (recall)</Button>
      <Button className="btn no-print" onClick={() => window.print()}>Print</Button>
      <Button className="btn" onClick={onClose}>Close</Button></>}>
      <div className="stack">
        <div className="chips">
          <span className="chip"><i className="swatch" style={{ background: b.color }} />{b.cultivar_name}</span><span className="chip">{b.generation}</span>
          <span className="chip">{r1(b.qty_kg)} kg produced · {r1(b.stock_kg)} kg in stock</span><span className="chip">{b.warehouse_code}</span>
          {b.cert_no && <span className="chip">Certificate {b.cert_no}</span>}<StatusPill status={b.status} />
        </div>
        <div className="grid g2">
          <Panel title="Lineage">
            <ul className="trace-tree">
              {chain.map((c, i) => (
                <li key={c.id} style={{ marginLeft: i * 16 }}>
                  {c.id === b.id ? <b>{c.batch_no}</b> : <button className="link" onClick={() => onBatch(c.id)}>{c.batch_no}</button>}
                  {' · '}{c.generation} · {c.origin}{c.soil_no ? ' · field ' + c.soil_no : ''} · {d10(c.produced_on)} · {r1(c.qty_kg)} kg
                </li>
              ))}
              {t.children.map((c) => (
                <li key={c.id} style={{ marginLeft: chain.length * 16 }}>
                  <button className="link" onClick={() => onBatch(c.id)}>{c.batch_no}</button> · {c.generation} · {d10(c.produced_on)} · {r1(c.qty_kg)} kg
                </li>
              ))}
            </ul>
            <div className="small muted">Quality: germination {b.germination_pct === null ? '-' : r1(b.germination_pct) + ' %'} · purity {b.purity_pct === null ? '-' : r1(b.purity_pct) + ' %'} · moisture {b.moisture_pct === null ? '-' : r1(b.moisture_pct) + ' %'}</div>
          </Panel>
          <Panel title="Field and harvest">
            {t.field ? <p>Field <b>{t.field.soil_no}</b> ({t.field.crop}, {r1(t.field.area_ha)} ha, {t.field.department_name})</p> : <p className="muted">Not grown on the farm ({b.origin}).</p>}
            {t.harvest && <p>Harvest <b>{t.harvest.harvest_no}</b> on {d10(t.harvest.harvest_date)}: {Math.round(t.harvest.net_kg).toLocaleString()} kg net, accepted by {t.harvest.accepted_by_name || '-'}</p>}
            {t.weighings.length > 0 && <DataTable rows={t.weighings} rowKey={(r) => r.id} columns={[{ key: 'ticket_no', label: 'Ticket' }, { key: 'vehicle', label: 'Vehicle' },
              { key: 'net_kg', label: 'Net kg', align: 'right', render: (r) => Math.round(r.net_kg).toLocaleString() }]} />}
            {t.orders.length > 0 && <div className="small">Work orders: {t.orders.map((o) => o.order_no).join(', ')}</div>}
          </Panel>
        </div>
        <div className="grid g2">
          <Panel title="Processing">
            <DataTable rows={t.processing} rowKey={(r) => r.id} empty="No processing yet" columns={[{ key: 'process_date', label: 'Date', render: (r) => d10(r.process_date) },
              { key: 'step', label: 'Step' }, { key: 'input_kg', label: 'In kg', align: 'right', render: (r) => r1(r.input_kg) },
              { key: 'output_kg', label: 'Out kg', align: 'right', render: (r) => r1(r.output_kg) }, { key: 'designation', label: 'Machine', render: (r) => r.designation || '-' }]} />
          </Panel>
          <Panel title="Inspections and certificates">
            <DataTable rows={t.inspections.map((i) => ({ k: 'i' + i.id, day: i.inspected_on, what: i.insp_no + ' · ' + i.standard_code + ' · ' + (i.inspector_name || ''), st: i.result }))
              .concat(t.certificates.map((c) => ({ k: 'c' + c.id, day: c.issued_on, what: c.cert_no + ' · class ' + c.cert_class + ' · valid until ' + d10(c.valid_until), st: c.status })))}
            rowKey={(r) => r.k} empty="Not inspected yet" columns={[{ key: 'day', label: 'Date', render: (r) => d10(r.day) }, { key: 'what', label: 'Record' },
              { key: 'st', label: '', render: (r) => <StatusPill status={r.st} /> }]} />
          </Panel>
        </div>
        <Panel title="Stock movements and dispatches">
          <DataTable rows={t.moves.map((m) => ({ k: 'm' + m.id, day: m.move_date, no: m.move_no, kind: m.kind, qty: m.qty, where: m.warehouse_code, who: m.department_name || m.counterparty || m.ref_type }))
            .concat(t.dispatches.map((d) => ({ k: 'd' + d.id, day: d.dispatch_date, no: d.dispatch_no, kind: 'dispatch', qty: -d.qty, where: d.purpose, who: d.customer })))}
          rowKey={(r) => r.k} columns={[{ key: 'day', label: 'Date', render: (r) => d10(r.day) }, { key: 'no', label: 'No' }, { key: 'kind', label: 'Kind', render: (r) => <StatusPill status={r.kind} /> },
            { key: 'qty', label: 'kg', align: 'right', render: (r) => r1(r.qty) }, { key: 'where', label: 'Store / purpose' }, { key: 'who', label: 'For' }]} />
        </Panel>
      </div>
      {proc && <ProcessForm batch={b} meta={meta} onClose={() => setProc(false)} onSaved={() => { setProc(false); reload(); }} />}
      {fwd && <RecallView area={area} query={'batch_id=' + b.id} onClose={() => setFwd(false)} onBatch={(x) => { setFwd(false); onBatch(x); }} />}
    </Modal>
  );
}

// forward trace for a recall: every batch grown from the source in later generations, the stock still on hand and every
// customer who received some, so the office knows what to hold back and whom to call (it changes nothing itself)
export function RecallView({ area, query, onClose, onBatch }: OnBatch & { area: 'sfm' | 'pm'; query: string; onClose: () => void }) {
  const [r] = useApi<Recall>('/erp/' + area + '/recall?' + query);
  if (!r) return <Modal title="Forward trace" onClose={onClose}><Loading /></Modal>;
  const t = r.totals;
  return (
    <Modal title={'Forward trace · ' + r.source.label} onClose={onClose} wide footer={<>
      <Button className="btn no-print" onClick={() => window.print()}>Print</Button><Button className="btn" onClick={onClose}>Close</Button></>}>
      <div className="stack">
        <div className="chips">
          <span className="chip">{t.batches} batches over {t.generations} later generation{t.generations === 1 ? '' : 's'}</span>
          <span className="chip">grown on {t.fields} field{t.fields === 1 ? '' : 's'}</span>
          <span className="chip">{r1(t.in_stock_kg)} kg still in stock ({t.in_stock_batches} batches)</span>
          <span className="chip">{r1(t.dispatched_kg)} kg dispatched to {t.customers} customer{t.customers === 1 ? '' : 's'}</span>
        </div>
        {r.truncated && <div className="small muted">{r.truncated}.</div>}
        <Panel title="Customers who received seed from these batches">
          <DataTable rows={r.customers} rowKey={(c) => c.customer} empty="Nothing dispatched" columns={[{ key: 'customer', label: 'Customer' },
            { key: 'qty_kg', label: 'kg', align: 'right', render: (c) => r1(c.qty_kg) }, { key: 'dispatches', label: 'Dispatches', align: 'right' },
            { key: 'batches', label: 'Batches', render: (c) => c.batches.join(', ') }, { key: 'first', label: 'Dates', render: (c) => d10(c.first) + (d10(c.last) !== d10(c.first) ? ' – ' + d10(c.last) : '') }]} />
        </Panel>
        <Panel title="Batches">
          <DataTable rows={r.batches} rowKey={(b) => b.id} columns={[{ key: 'batch_no', label: 'Batch', render: (b) => <button className="link" onClick={() => onBatch(b.id)}>{b.batch_no}</button> },
            { key: 'depth', label: 'Generation', render: (b) => b.depth === 0 ? 'source' : '+' + b.depth + ' (' + b.generation + ')' }, { key: 'parent_no', label: 'From', render: (b) => b.parent_no || '-' },
            { key: 'soil_no', label: 'Field', render: (b) => b.soil_no || b.origin }, { key: 'produced_on', label: 'Produced', render: (b) => d10(b.produced_on) },
            { key: 'stock_kg', label: 'In stock kg', align: 'right', render: (b) => r1(b.stock_kg) }, { key: 'warehouse_code', label: 'Store' },
            { key: 'status', label: 'Status', render: (b) => <StatusPill status={b.status} /> }]} />
        </Panel>
        <Panel title="Dispatches">
          <DataTable rows={r.dispatches} rowKey={(d) => d.id} empty="Nothing dispatched" columns={[{ key: 'dispatch_date', label: 'Date', render: (d) => d10(d.dispatch_date) },
            { key: 'dispatch_no', label: 'No' }, { key: 'batch_no', label: 'Batch' }, { key: 'customer', label: 'Customer' }, { key: 'purpose', label: 'Purpose' },
            { key: 'qty', label: 'kg', align: 'right', render: (d) => r1(d.qty) }]} />
        </Panel>
      </div>
    </Modal>
  );
}

function ProcessForm({ batch, meta, onClose, onSaved }: { batch: SeedBatch; meta: AreaMeta | null | undefined; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Row>({ step: 'cleaning', date: today(), input_kg: batch.stock_kg, output_kg: '' });
  const [run, busy] = useAction(onSaved);
  const set = (k: string) => (x: unknown) => setV({ ...v, [k]: x });
  return (
    <Modal title={'Processing · ' + batch.batch_no} onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post('/erp/sfm/batches/' + batch.id + '/process', v), 'Processing step recorded')}>Record</Button></>}>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Step"><Choice value={v.step} onChange={set('step')} options={STEPS.map((s) => ({ value: s, label: s }))} /></Field>
        <Field label="Date"><TextField size="small" fullWidth type="date" value={v.date} onChange={(e) => set('date')(e.target.value)} inputProps={{ max: today() }} /></Field>
        <Field label="Input (kg)" hint={'in stock: ' + r1(batch.stock_kg) + ' kg'}><NumInput value={v.input_kg} onChange={set('input_kg')} /></Field>
        <Field label="Output (kg)" hint="the difference leaves the stock as a processing loss"><NumInput value={v.output_kg} onChange={set('output_kg')} /></Field>
        <Field label="Moisture after (%)"><NumInput value={v.moisture_after} onChange={set('moisture_after')} /></Field>
        <Field label="Machine"><RefSelect value={v.equipment_id} onChange={set('equipment_id')} options={meta ? meta.options.equipment : []} /></Field>
        <div style={{ gridColumn: '1 / -1' }}><Field label="Notes"><TextInput value={v.notes} onChange={set('notes')} /></Field></div>
      </div>
    </Modal>
  );
}

function Batches({ onBatch }: OnBatch) {
  const [rows] = useApi<SeedBatch[]>('/erp/sfm/batches');
  const [f, setF] = useState({ q: '', gen: '', status: '' });
  if (!rows) return <Loading />;
  const shown = rows.filter((b) => (!f.gen || b.generation === f.gen) && (!f.status || b.status === f.status) &&
    (!f.q || (b.batch_no + b.cultivar_name + (b.soil_no || '')).toLowerCase().indexOf(f.q.toLowerCase()) >= 0));
  const statuses = Array.from(new Set(rows.map((b) => b.status)));
  return (
    <Panel title="Seed batches" extra={<span className="small muted">click a batch for its full trace</span>}>
      <div className="reg-toolbar">
        <TextField size="small" type="search" placeholder="Search ..." value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <Choice value={f.gen} onChange={(gen) => setF({ ...f, gen })} options={[{ value: '', label: 'All generations' }].concat(GEN_ORDER.map((g) => ({ value: g, label: g })))} />
        <Choice value={f.status} onChange={(status) => setF({ ...f, status })} options={[{ value: '', label: 'All statuses' }].concat(statuses.map((s) => ({ value: s, label: s })))} />
        <span className="small muted">{shown.length} batches</span>
      </div>
      <DataTable rows={shown} rowKey={(r) => r.id} maxHeight={600} onRowClick={(r) => onBatch(r.id)} columns={[
        { key: 'batch_no', label: 'Batch' }, { key: 'cultivar_name', label: 'Variety', render: (r) => <span><i className="swatch" style={{ background: r.color }} />{r.cultivar_name}</span> },
        { key: 'generation', label: 'Generation' }, { key: 'origin', label: 'Origin' }, { key: 'soil_no', label: 'Field', render: (r) => r.soil_no || '-' },
        { key: 'parent_no', label: 'From', render: (r) => r.parent_no || '-' }, { key: 'produced_on', label: 'Produced', render: (r) => d10(r.produced_on) },
        { key: 'stock_kg', label: 'In stock kg', align: 'right', render: (r) => Math.round(r.stock_kg).toLocaleString() },
        { key: 'germination_pct', label: 'Germ. %', align: 'right', render: (r) => r1(r.germination_pct) },
        { key: 'cert_no', label: 'Certificate', render: (r) => r.cert_no || '-' }, { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status} /> }]} />
    </Panel>
  );
}

function PurchaseOrder({ id, materials, onClose, onChanged }: { id: Id; materials: Material[]; onClose: () => void; onChanged: () => void }) {
  const [p, reload] = useApi<Procurement>('/erp/sfm/procurements/' + id);
  const [lines, setLines] = useState<PoLine[] | null>(null);
  const [got, setGot] = useState<Record<string, number | ''>>({});
  const [day, setDay] = useState(today());
  const [run, busy] = useAction(async () => { await reload(); setLines(null); setGot({}); onChanged(); });
  if (!p) return <Modal title="Purchase order" onClose={onClose}><Loading /></Modal>;
  const draft = p.status === 'draft';
  const receiving = ['ordered', 'partial'].indexOf(p.status) >= 0;
  const ls: PoLine[] = lines || p.lines.map((l) => ({ material_id: l.material_id, qty: l.qty, unit_price: l.unit_price }));
  const setLine = (i: number, k: keyof PoLine, x: string | number) => setLines(ls.map((l, j) => {
    if (j !== i) return l;
    const m = k === 'material_id' && (l.unit_price === '' || l.unit_price === null) ? materials.find((y) => String(y.id) === String(x)) : null;
    return { ...l, [k]: x, ...(m ? { unit_price: m.unit_price } : {}) };
  }));
  return (
    <Modal title={'Purchase order ' + p.po_no} onClose={onClose} wide footer={<>
      {['draft', 'ordered'].indexOf(p.status) >= 0 && <Button className="btn btn-danger" color="error" style={{ marginRight: 'auto' }} disabled={busy}
        onClick={() => window.confirm('Cancel this purchase order?') && run(() => post('/erp/sfm/procurements/' + p.id + '/cancel'), 'Cancelled')}>Cancel order</Button>}
      {draft && lines && <Button className="btn" disabled={busy} onClick={() => run(() => put('/erp/sfm/procurements/' + p.id + '/lines', { lines: ls }), 'Lines saved')}>Save lines</Button>}
      {draft && <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy || !!lines} title={lines ? 'Save the lines first' : ''}
        onClick={() => run(() => post('/erp/sfm/procurements/' + p.id + '/order'), 'Ordered from ' + p.supplier_name)}>Place order</Button>}
      {receiving && <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post('/erp/sfm/procurements/' + p.id + '/receive', { date: day, lines: got }), 'Receipt booked into ' + p.warehouse_code)}>Book receipt</Button>}
      <Button className="btn" onClick={onClose}>Close</Button></>}>
      <div className="chips" style={{ marginBottom: 10 }}>
        <span className="chip">{p.supplier_name}</span><span className="chip">to {p.warehouse_code}</span><span className="chip">ordered {d10(p.order_date)}</span>
        <span className="chip">expected {d10(p.expected_date)}</span><span className="chip">total {money(p.total)}</span><span className="chip">received {money(p.received_value)}</span>
        <StatusPill status={p.status} />
      </div>
      {receiving && <div className="reg-toolbar"><label className="small muted">Receipt date <TextField size="small" type="date" value={day} onChange={(e) => setDay(e.target.value)} inputProps={{ max: today() }} /></label>
        <span className="small muted">enter the quantities that arrived</span></div>}
      <Table className="table" size="small">
        <TableHead><TableRow><TableCell>Item</TableCell><TableCell className="num">Qty</TableCell><TableCell className="num">Price</TableCell><TableCell className="num">Value</TableCell><TableCell className="num">Received</TableCell>{receiving && <TableCell className="num">Arrived now</TableCell>}{draft && <TableCell />}</TableRow></TableHead>
        <TableBody>
          {ls.map((l, i) => {
            const orig = p.lines[i];
            return (
              <TableRow key={i}>
                <TableCell>{draft ? <RefSelect required value={l.material_id} onChange={(x) => setLine(i, 'material_id', x)} options={materials.map((m) => ({ value: m.id, label: m.name + ' (' + m.unit + ')', grp: m.category }))} />
                  : (orig && orig.material_name)}</TableCell>
                <TableCell className="num">{draft ? <NumInput value={l.qty} onChange={(x) => setLine(i, 'qty', x)} style={{ width: 90 }} /> : r1(Number(l.qty)) + ' ' + ((orig && orig.unit) || '')}</TableCell>
                <TableCell className="num">{draft ? <NumInput value={l.unit_price} onChange={(x) => setLine(i, 'unit_price', x)} style={{ width: 90 }} /> : r1(Number(l.unit_price))}</TableCell>
                <TableCell className="num">{money((Number(l.qty) || 0) * (Number(l.unit_price) || 0))}</TableCell>
                <TableCell className="num">{orig && !draft ? r1(orig.received_qty) : '-'}</TableCell>
                {receiving && <TableCell className="num"><NumInput value={got[orig.id] || ''} onChange={(x) => setGot({ ...got, [orig.id]: x })} style={{ width: 90 }}
                  placeholder={String(Math.max(0, orig.qty - orig.received_qty))} /></TableCell>}
                {draft && <TableCell><IconButton className="btn" size="small" onClick={() => setLines(ls.filter((_, j) => j !== i))} aria-label="Remove line">×</IconButton></TableCell>}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {draft && <Button className="btn" onClick={() => setLines(ls.concat([{ material_id: '', qty: '', unit_price: '' }]))}>+ Line</Button>}
    </Modal>
  );
}

function SeedPlan() {
  const [year, setYear] = useState(new Date().getFullYear() + (new Date().getMonth() >= 9 ? 1 : 0));
  const [d] = useApi<SeedPlanData>('/erp/sfm/seed-plan?year=' + year);
  return (
    <div className="stack">
      <div className="reg-toolbar"><YearSelect value={year} onChange={setYear} from={-2} to={1} />
        {d && (d.plan ? <span className="small muted">from plan {d.plan.plan_no} v{d.plan.version} ({d.plan.status})</span> : <span className="small muted">no annual plan: field areas used</span>)}</div>
      {!d ? <Loading /> : (
        <>
          <Panel title={'Seed requirement ' + d.year}>
            <DataTable rows={d.rows} rowKey={(r) => r.cultivar_id} columns={[
              { key: 'name', label: 'Variety', render: (r) => <span><i className="swatch" style={{ background: r.color }} />{r.name}</span> }, { key: 'crop', label: 'Crop' },
              { key: 'area_ha', label: 'Area ha', align: 'right', render: (r) => r1(r.area_ha) }, { key: 'rate_kg_ha', label: 'kg/ha', align: 'right' },
              { key: 'need_kg', label: 'Needed kg', align: 'right', render: (r) => Math.round(r.need_kg).toLocaleString() },
              { key: 'certified_kg', label: 'Certified in store', align: 'right', render: (r) => Math.round(r.certified_kg).toLocaleString() },
              { key: 'in_process_kg', label: 'Being certified', align: 'right', render: (r) => Math.round(r.in_process_kg).toLocaleString() },
              { key: 'to_buy_kg', label: 'To buy kg', align: 'right', render: (r) => <b className={r.to_buy_kg > 0 ? 'text-bad' : ''}>{Math.round(r.to_buy_kg).toLocaleString()}</b> },
              { key: 'cost', label: 'Cost', align: 'right', render: (r) => money(r.cost) }]} />
          </Panel>
          <Panel title="Cover of the requirement">
            <HBars rows={d.rows.map((r) => ({ ...r, have: r.certified_kg + r.in_process_kg }))} labelKey="name" valueKey="have" refKey="need_kg" unit="kg"
              color={(r) => (r.have >= r.need_kg ? BLUE : ORANGE)} fmtV={(v) => Math.round(v).toLocaleString()} />
            <div className="small muted">bar = seed in store and being certified, line = requirement</div>
          </Panel>
        </>
      )}
    </div>
  );
}

function Consumption() {
  const [p, setP] = useState({ from: daysAgo(89), to: today() });
  const [d] = useApi<ConsumptionData>('/erp/sfm/consumption?from=' + p.from + '&to=' + p.to);
  return (
    <div className="stack">
      <div className="reg-toolbar"><Period from={p.from} to={p.to} onChange={(from, to) => setP({ from, to })} /></div>
      {!d ? <Loading /> : (
        <>
          <Panel title="Receipts and issues by month (value)">
            <MonthBars rows={d.by_month} labelKey="month" series={[{ key: 'received', label: 'Received', color: BLUE }, { key: 'issued', label: 'Issued', color: ORANGE }]} fmtV={money} />
          </Panel>
          <div className="grid g3">
            <Panel title="By unit"><HBars rows={d.by_unit.map((u) => ({ ...u, department: u.department || 'not assigned' }))} labelKey="department" valueKey="value" fmtV={money} /></Panel>
            <Panel title="By purpose"><HBars rows={d.by_purpose} labelKey="ref_type" valueKey="value" fmtV={money} /></Panel>
            <Panel title="By item">
              <DataTable rows={d.by_material} rowKey={(r) => r.id} maxHeight={360} columns={[{ key: 'name', label: 'Item' },
                { key: 'qty', label: 'Qty', align: 'right', render: (r) => r1(r.qty) + ' ' + r.unit }, { key: 'value', label: 'Value', align: 'right', render: (r) => money(r.value) }]} />
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}

export default function SfmPage() {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [batch, setBatch] = useQueryParam('batch', '');
  const [po, setPo] = useState<Id | null>(null);
  const [recallOf, setRecallOf] = useState<Id | null>(null); // a supplier whose batches are traced forward
  const [poKey, setPoKey] = useState(0);
  const [meta] = useMeta('sfm');
  const [materials] = useApi<Material[]>('/erp/sfm/r/materials?limit=1000');
  const openBatch = (id: Id) => setBatch(String(id));
  return (
    <div>
      <PageTitle>Seed &amp; farming materials</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Overview' }, { key: 'stock', label: 'Stock & movements' }, { key: 'batches', label: 'Seed batches' },
        { key: 'purchasing', label: 'Purchase orders' }, { key: 'seedplan', label: 'Seed plan' }, { key: 'consumption', label: 'Consumption' }, { key: 'policy', label: 'Inventory policy' }, { key: 'suppliers', label: 'Supplier scores' },
        { key: 'registers', label: 'Registers' }]} active={tab} onChange={setTab} />
      {tab === 'overview' && <><AreaOverview area="sfm" /><div className="area-details"><Overview onBatch={openBatch} /></div></>}
      {tab === 'stock' && (materials ? <Stock meta={meta} materials={materials} onBatch={openBatch} /> : <Loading />)}
      {tab === 'batches' && <Batches onBatch={openBatch} />}
      {tab === 'purchasing' && (meta ? (
        <Panel><RegisterTab area="sfm" reg="procurements" meta={meta} reloadKey={poKey} onOpen={(r) => setPo(r.id)}
          actions={(r) => <Button className="btn" onClick={() => setPo(r.id)}>{r.status === 'draft' ? 'Lines' : ['ordered', 'partial'].indexOf(r.status) >= 0 ? 'Receive' : 'Open'}</Button>} /></Panel>
      ) : <Loading />)}
      {tab === 'seedplan' && <SeedPlan />}
      {tab === 'consumption' && <Consumption />}
      {tab === 'policy' && <InventoryPolicy />}
      {tab === 'suppliers' && <SupplierScores />}
      {tab === 'registers' && <Registers area="sfm" meta={meta} regs={['materials', 'warehouses', 'suppliers', 'batches']}
        extra={{ batches: { onOpen: (r) => openBatch(r.id) },
          suppliers: { actions: (r) => <Button className="btn" title="Every batch bought from this supplier and all grown from them: stock and customers" onClick={() => setRecallOf(r.id)}>Forward trace</Button> } }} />}
      {recallOf && <RecallView area="sfm" query={'supplier_id=' + recallOf} onClose={() => setRecallOf(null)} onBatch={(x) => { setRecallOf(null); openBatch(x); }} />}
      {batch && <TraceView key={batch} id={batch} onClose={() => setBatch('')} onBatch={openBatch} />}
      {po && materials && <PurchaseOrder id={po} materials={materials} onClose={() => setPo(null)} onChanged={() => setPoKey(poKey + 1)} />}
    </div>
  );
}
