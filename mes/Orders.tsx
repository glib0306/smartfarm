// MES production orders (SRS 4.3 - 4.7): daily orders issued from the approved 5-day plans, ad-hoc orders of the other
// production areas, the ten-status life cycle, progress reports, monitoring and the report of actual results to ERP.
// The bird's-eye photo shows where today's work is and how far it has got.
import React, { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { post, put } from '../server/frontend/src/api';
import { useRealtime } from '../server/frontend/src/realtime';
import FarmMap, { MapField, bbox, centroid, useMapView } from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Modal, Option, PageTitle, Panel, Row, StatusPill, Tabs, Warning, notify, notifyError } from '../server/frontend/src/components/ui';
import { Choice, Field, Kpi, NumInput, TextInput, dt, r1, r2, money, useApi, useQueryParam } from '../server/frontend/src/components/common';

/** a production order as /api/orders returns it (order header, lists, events; loosely shaped) */
type Order = Row;
interface OrderWorker { user_id: number; planned_hours: number; role: string }
interface OrderMachine { equipment_id: number | undefined; planned_hours: number | '' }
interface OrderMaterial { material: string; unit: string; planned_qty: number | ''; unit_price: number }
interface OrderFormState {
  category: string; process: string; department_id: number | string; order_date: string; field_id: number | string; feature_code: string;
  planned_qty: number | ''; unit: string; start: string; end: string; priority: number; instructions: string; quality_requirements: string;
  workers: OrderWorker[]; machines: OrderMachine[]; materials: OrderMaterial[]; comment: string;
}
interface OrderOptions {
  categories: string[]; departments: Array<{ id: number; name: string }>; statuses: string[]; quality: Record<string, string>;
  fields: Array<{ id: number; department_id: number; soil_no: string; cultivar_name: string; area_ha: number }>;
  features: Array<{ code: string; name: string; kind: string }>;
  workers: Array<{ id: number; full_name: string; role: string }>;
  equipment: Array<{ id: number; designation: string; equipment_no: string; status: string }>;
  materials: Array<{ material: string; unit: string; price: number }>;
  can: { manage: boolean; approve: boolean };
}
interface OrderField extends MapField { soil_no: string; crop: string }
interface BarRow { label: string; planned: number; actual: number; unit?: string }

const PLAN_C = '#2a78d6';
const ACTUAL_C = '#c8641f';
const LABEL: Record<string, string> = {
  draft: 'Draft', pending: 'Pending approval', approved: 'Approved', scheduled: 'Scheduled', ready: 'Ready', running: 'Running',
  paused: 'Paused', delayed: 'Delayed', completed: 'Completed', cancelled: 'Cancelled'
};
const CAT_LABEL = (c: string | null | undefined): string => (c || '').replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase());
// the map groups the ten statuses into five states
const MAP_STATE = [
  { key: 'waiting', label: 'Not started', color: '#9aa9b8', statuses: ['draft', 'pending', 'approved', 'scheduled', 'ready'] },
  { key: 'running', label: 'In progress', color: PLAN_C, statuses: ['running'] },
  { key: 'late', label: 'Paused / delayed', color: '#d64545', statuses: ['paused', 'delayed'] },
  { key: 'done', label: 'Completed', color: '#2f9e6f', statuses: ['completed'] }
];
const stateOf = (s: string) => MAP_STATE.find((m) => m.statuses.indexOf(s) >= 0);
const ACTION_LABEL: Record<string, string> = {
  submit: 'Submit for approval', approve: 'Approve', reject: 'Reject', schedule: 'Schedule', release: 'Release to the field', start: 'Start',
  progress: 'Report progress', pause: 'Pause', resume: 'Resume', complete: 'Complete', cancel: 'Cancel order', reschedule: 'Reschedule', edit: 'Edit'
};
const NEEDS_FORM = ['reject', 'pause', 'cancel', 'reschedule', 'complete', 'progress'];
const PRIORITY: Record<number, string> = { 1: 'High', 2: 'Normal', 3: 'Low' };

function ymd(d: Date): string { const p = (n: number) => (n < 10 ? '0' : '') + n; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }
function shift(day: string, n: number): string { const d = new Date(day + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); }
const today = () => ymd(new Date());
const pct = (a: number, b: number): number | null => (b ? Math.round(a / b * 1000) / 10 : null);

// ---------------------------------------------------------------- map
function FeatureOrders({ byFeature, selected, onSelect }: { byFeature: Record<string, Order>; selected: number | null; onSelect: (o: Order) => void }) {
  const { k, info } = useMapView();
  if (!info) return null;
  return <>{info.features.filter((ft) => byFeature[ft.code] && ft.points.length >= 3).map((ft) => {
    const o = byFeature[ft.code];
    const st = stateOf(o.status);
    const [cx, cy] = centroid(ft.points);
    const sel = selected === o.id;
    return (
      <g key={ft.code} onClick={(e) => { e.stopPropagation(); onSelect(o); }} style={{ cursor: 'pointer' }}>
        <polygon points={ft.points.map((p) => p.join(',')).join(' ')} fill={st ? st.color : '#999'} fillOpacity={0.45}
          stroke={sel ? '#ffe066' : '#fff'} strokeWidth={(sel ? 3 : 1.5) * k}>
          <title>{ft.name}: {o.order_no} · {o.process} · {LABEL[o.status]}</title>
        </polygon>
        {bbox(ft.points).w / k > 60 && <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" className="lbl" style={{ fontSize: 11 * k }}>{o.order_no.slice(-3)}</text>}
      </g>
    );
  })}</>;
}

function OrdersMap({ orders, selectedId, onSelect, fields }: { orders: Order[]; selectedId: number | null; onSelect: (o: Order) => void; fields: OrderField[] }) {
  // the most urgent order of each field decides its colour
  const rank: Record<string, number> = { delayed: 0, paused: 1, running: 2, ready: 3, scheduled: 4, approved: 5, pending: 6, draft: 7, completed: 8 };
  const byField: Record<number, Order> = {};
  const byFeature: Record<string, Order> = {};
  orders.filter((o) => o.status !== 'cancelled').forEach((o) => {
    if (o.field_id) { const c = byField[o.field_id]; if (!c || rank[o.status] < rank[c.status]) byField[o.field_id] = o; }
    if (o.feature_code) { const c = byFeature[o.feature_code]; if (!c || rank[o.status] < rank[c.status]) byFeature[o.feature_code] = o; }
  });
  const sel = orders.find((o) => o.id === selectedId);
  return (
    <FarmMap fields={fields} height={460} fieldOpacity={0.62} showFeatures featureLabels
      selectedId={sel && sel.field_id} onFieldClick={(f) => byField[f.id] && onSelect(byField[f.id])}
      fillFor={(f) => (byField[f.id] ? stateOf(byField[f.id].status)!.color : 'rgba(255,255,255,0.05)')}
      labelFor={(f) => (byField[f.id] ? [f.soil_no, byField[f.id].process] : [])}
      legend={MAP_STATE.map((m) => ({ color: m.color, label: m.label }))}>
      <FeatureOrders byFeature={byFeature} selected={selectedId} onSelect={onSelect} />
    </FarmMap>
  );
}

// ---------------------------------------------------------------- order form (new ad-hoc order / revision)
function OrderForm({ order, defaults, onClose, onSaved }: { order?: Order; defaults?: { department_id?: number | string }; onClose: () => void; onSaved: (o: Order) => void }) {
  const editing = !!order;
  const [f, setF] = useState<OrderFormState>(() => (order ? {
    category: order.category, process: order.process, department_id: order.department_id, order_date: String(order.order_date).slice(0, 10),
    field_id: order.field_id || '', feature_code: order.feature_code || '', planned_qty: order.planned_qty, unit: order.unit,
    start: String(order.planned_start).slice(11, 16), end: String(order.planned_end).slice(11, 16), priority: order.priority,
    instructions: order.instructions || '', quality_requirements: order.quality_requirements || '',
    workers: order.worker_list.map((w: OrderWorker) => ({ user_id: w.user_id, planned_hours: w.planned_hours, role: w.role })),
    machines: order.machine_list.map((m: OrderMachine) => ({ equipment_id: m.equipment_id, planned_hours: m.planned_hours })),
    materials: order.material_list.map((m: OrderMaterial) => ({ material: m.material, unit: m.unit, planned_qty: m.planned_qty, unit_price: m.unit_price })),
    comment: ''
  } : {
    category: 'greenhouse', process: '', department_id: (defaults && defaults.department_id) || '', order_date: shift(today(), 1), field_id: '', feature_code: 'GH',
    planned_qty: 1, unit: 'ha', start: '07:00', end: '18:00', priority: 2, instructions: '', quality_requirements: '', workers: [], machines: [], materials: [], comment: ''
  }));
  const [opt] = useApi<OrderOptions>('/orders/options?department_id=' + (f.department_id || '') + '&date=' + f.order_date);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof OrderFormState>(k: K, v: OrderFormState[K]) => setF((s) => ({ ...s, [k]: v }));
  if (!opt) return <Modal title={editing ? 'Revise order' : 'New production order'} onClose={onClose}><Loading /></Modal>;
  const daily = !!order && order.origin === 'daily';
  const lockAll = !!order && order.status === 'ready';
  const teamFields = opt.fields.filter((x) => !f.department_id || x.department_id === Number(f.department_id));
  const toggleWorker = (id: number) => set('workers', f.workers.some((w) => w.user_id === id) ? f.workers.filter((w) => w.user_id !== id) : f.workers.concat([{ user_id: id, planned_hours: 8, role: 'worker' }]));
  const save = () => {
    const body: Row = {
      category: f.category, process: f.process, department_id: f.department_id, order_date: f.order_date, field_id: f.field_id || null,
      feature_code: f.field_id ? null : f.feature_code || null, planned_qty: f.planned_qty, unit: f.unit, priority: f.priority,
      planned_start: f.order_date + ' ' + f.start + ':00', planned_end: f.order_date + ' ' + f.end + ':00', instructions: f.instructions,
      quality_requirements: f.quality_requirements || opt.quality[f.category], workers: f.workers, machines: f.machines, materials: f.materials, comment: f.comment
    };
    if (daily) { delete body.category; delete body.process; delete body.department_id; }
    if (lockAll) Object.keys(body).forEach((k) => { if (['workers', 'machines', 'materials', 'comment'].indexOf(k) < 0) delete body[k]; });
    setBusy(true);
    (order ? put<Order>('/orders/' + order.id, body) : post<Order>('/orders', body))
      .then((o) => { notify(editing ? 'Order ' + o.order_no + ' revised' : 'Order ' + o.order_no + ' created as draft'); onSaved(o); })
      .catch(notifyError).finally(() => setBusy(false));
  };
  return (
    <Modal wide title={order ? 'Revise order ' + order.order_no : 'New production order (ad-hoc)'} onClose={onClose}
      footer={<><Button className="btn" onClick={onClose}>Close</Button><Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={save}>{editing ? 'Save revision' : 'Create draft'}</Button></>}>
      {lockAll && <div className="info-box">The order is released to the field: only the assigned people, machines and materials can change.</div>}
      {daily && !lockAll && <div className="info-box">Daily order of a 5-day plan: the team and the operation come from the plan.</div>}
      <div className="form-grid">
        <Field label="Operation category"><Choice value={f.category} onChange={(v) => set('category', v)} disabled={daily || lockAll}
          options={opt.categories.map((c) => ({ value: c, label: CAT_LABEL(c) }))} /></Field>
        <Field label="Operation" wide><TextInput value={f.process} onChange={(v) => set('process', v)} disabled={daily || lockAll} placeholder="e.g. Winter pruning of the apple rows" /></Field>
        <Field label="Executing work team"><Choice value={f.department_id} disabled={daily || lockAll} onChange={(v) => setF((s) => ({ ...s, department_id: v, workers: [] }))}
          options={([{ value: '', label: '- choose -' }] as Option[]).concat(opt.departments.map((d) => ({ value: d.id, label: d.name })))} /></Field>
        <Field label="Order date"><TextField size="small" fullWidth type="date" value={f.order_date} disabled={lockAll} onChange={(e) => set('order_date', e.target.value)} /></Field>
        <Field label="Planned start"><TextField size="small" fullWidth type="time" value={f.start} disabled={lockAll} onChange={(e) => set('start', e.target.value)} /></Field>
        <Field label="Planned completion"><TextField size="small" fullWidth type="time" value={f.end} disabled={lockAll} onChange={(e) => set('end', e.target.value)} /></Field>
        <Field label="Field"><Choice value={f.field_id} disabled={lockAll} onChange={(v) => set('field_id', v)}
          options={([{ value: '', label: '- none (other area) -' }] as Option[]).concat(teamFields.map((x) => ({ value: x.id, label: x.soil_no + ' · ' + x.cultivar_name + ' · ' + x.area_ha + ' ha' })))} /></Field>
        <Field label="Area on the map" hint="greenhouse, barns, orchard ..."><Choice value={f.field_id ? '' : f.feature_code} disabled={!!f.field_id || lockAll} onChange={(v) => set('feature_code', v)}
          options={([{ value: '', label: '- none -' }] as Option[]).concat(opt.features.filter((x) => x.kind !== 'parcel').map((x) => ({ value: x.code, label: x.name })))} /></Field>
        <Field label="Planned quantity"><NumInput value={f.planned_qty} disabled={lockAll} onChange={(v) => set('planned_qty', v)} min="0" step="0.1" /></Field>
        <Field label="Unit"><TextInput value={f.unit} disabled={lockAll} onChange={(v) => set('unit', v)} /></Field>
        <Field label="Priority"><Choice value={f.priority} disabled={lockAll} onChange={(v) => set('priority', Number(v))} options={[1, 2, 3].map((p) => ({ value: p, label: PRIORITY[p] }))} /></Field>
        <Field label="Work instructions" wide><TextField size="small" fullWidth multiline minRows={3} value={f.instructions} disabled={lockAll} onChange={(e) => set('instructions', e.target.value)} /></Field>
        <Field label="Quality requirements" wide hint="empty = the standard of the category"><TextField size="small" fullWidth multiline minRows={3} value={f.quality_requirements} disabled={lockAll}
          placeholder={opt.quality[f.category]} onChange={(e) => set('quality_requirements', e.target.value)} /></Field>
      </div>
      <h4 style={{ margin: '14px 0 6px' }}>Employees ({f.workers.length})</h4>
      {!f.department_id ? <div className="small muted">Choose the work team first.</div> : (
        <div className="perm-list">
          {opt.workers.map((u) => {
            const w = f.workers.find((x) => x.user_id === u.id);
            return (
              <label key={u.id}>
                <Checkbox size="small" sx={{ p: 0.25 }} checked={!!w} onChange={() => toggleWorker(u.id)} />
                {u.full_name} <span className="small muted">{u.role}</span>
                {w && <TextField size="small" type="number" sx={{ width: 54, ml: 'auto' }} value={w.planned_hours} inputProps={{ min: '0', max: '16', title: 'planned hours' }}
                  onChange={(e) => set('workers', f.workers.map((x) => (x.user_id === u.id ? { ...x, planned_hours: Number(e.target.value) } : x)))} />}
              </label>
            );
          })}
        </div>
      )}
      <h4 style={{ margin: '14px 0 6px' }}>Machines</h4>
      {f.machines.map((m, i) => (
        <div key={i} className="row" style={{ display: 'flex', gap: 8, marginBottom: 4 }}>
          <Choice value={m.equipment_id} onChange={(v) => set('machines', f.machines.map((x, j) => (j === i ? { ...x, equipment_id: Number(v) } : x)))}
            options={opt.equipment.map((e) => ({ value: e.id, label: e.designation + ' (' + e.equipment_no + ')' + (e.status === 'repair' ? ' - under repair' : '') }))} />
          <NumInput value={m.planned_hours} style={{ width: 80 }} onChange={(v) => set('machines', f.machines.map((x, j) => (j === i ? { ...x, planned_hours: v } : x)))} title="planned hours" />
          <Button className="btn" onClick={() => set('machines', f.machines.filter((x, j) => j !== i))}>Remove</Button>
        </div>
      ))}
      <Button className="btn" onClick={() => set('machines', f.machines.concat([{ equipment_id: (opt.equipment.find((e) => e.status !== 'repair') || { id: undefined }).id, planned_hours: 4 }]))}>Add machine</Button>
      <h4 style={{ margin: '14px 0 6px' }}>Materials</h4>
      {f.materials.map((m, i) => (
        <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 4 }}>
          <TextInput value={m.material} list="order-materials" onChange={(v) => {
            const known = opt.materials.find((x) => x.material === v);
            set('materials', f.materials.map((x, j) => (j === i ? { ...x, material: v, unit: known ? known.unit : x.unit, unit_price: known ? known.price : x.unit_price } : x)));
          }} placeholder="material" />
          <NumInput value={m.planned_qty} style={{ width: 90 }} onChange={(v) => set('materials', f.materials.map((x, j) => (j === i ? { ...x, planned_qty: v } : x)))} />
          <TextInput value={m.unit} style={{ width: 60 }} onChange={(v) => set('materials', f.materials.map((x, j) => (j === i ? { ...x, unit: v } : x)))} />
          <Button className="btn" onClick={() => set('materials', f.materials.filter((x, j) => j !== i))}>Remove</Button>
        </div>
      ))}
      <datalist id="order-materials">{opt.materials.map((m) => <option key={m.material} value={m.material} />)}</datalist>
      <Button className="btn" onClick={() => set('materials', f.materials.concat([{ material: '', unit: '', planned_qty: 0, unit_price: 0 }]))}>Add material</Button>
      {editing && <Field label="Reason for the revision" wide><TextInput value={f.comment} onChange={(v) => set('comment', v)} /></Field>}
    </Modal>
  );
}

// ---------------------------------------------------------------- action dialog (comment, reschedule, completion, progress)
interface ActionState { comment: string; qty: number | ''; hours: number | ''; actual_qty: number | ''; quality_result: string; planned_start: string; planned_end: string }

function ActionForm({ order, action, onClose, onDone }: { order: Order; action: string; onClose: () => void; onDone: (o: Order) => void }) {
  const [f, setF] = useState<ActionState>(() => ({
    comment: '', qty: '', hours: '', actual_qty: Math.round((order.actual_qty || order.planned_qty) * 100) / 100, quality_result: 'passed',
    planned_start: today() + ' ' + String(order.planned_start).slice(11, 16), planned_end: today() + ' ' + String(order.planned_end).slice(11, 16)
  }));
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof ActionState>(k: K, v: ActionState[K]) => setF((s) => ({ ...s, [k]: v }));
  const dev = order.planned_qty ? Math.abs(Number(f.actual_qty) - order.planned_qty) / order.planned_qty * 100 : 0;
  const go = () => {
    let body: Row = { comment: f.comment };
    if (action === 'progress') body = { qty: f.qty, hours: f.hours, notes: f.comment };
    if (action === 'complete') body = { actual_qty: f.actual_qty, quality_result: f.quality_result, comment: f.comment };
    if (action === 'reschedule') body = { planned_start: f.planned_start.replace('T', ' ') + ':00', planned_end: f.planned_end.replace('T', ' ') + ':00', comment: f.comment };
    setBusy(true);
    post<Order>('/orders/' + order.id + '/' + action, body).then((o) => { notify(order.order_no + ': ' + ACTION_LABEL[action].toLowerCase() + ' - done'); onDone(o); })
      .catch(notifyError).finally(() => setBusy(false));
  };
  return (
    <Modal title={ACTION_LABEL[action] + ' · ' + order.order_no} onClose={onClose}
      footer={<><Button className="btn" onClick={onClose}>Close</Button><Button className={'btn ' + (action === 'cancel' ? 'btn-danger' : 'btn-primary')} variant={action === 'cancel' ? undefined : 'contained'} color={action === 'cancel' ? 'error' : 'primary'} disabled={busy} onClick={go}>{ACTION_LABEL[action]}</Button></>}>
      <div className="small muted" style={{ marginBottom: 8 }}>{order.process} · {order.soil_no || order.feature_code || order.department_name} · planned {r2(order.planned_qty)} {order.unit}, done {r2(order.actual_qty)} {order.unit}</div>
      <div className="form-grid">
        {action === 'progress' && <>
          <Field label={'Quantity done since the last report (' + order.unit + ')'}><NumInput value={f.qty} onChange={(v) => set('qty', v)} min="0" step="0.01" autoFocus /></Field>
          <Field label="Hours worked"><NumInput value={f.hours} onChange={(v) => set('hours', v)} min="0" step="0.5" /></Field>
        </>}
        {action === 'complete' && <>
          <Field label={'Actual quantity (' + order.unit + ')'} hint={'deviation ' + Math.round(dev) + ' %'}><NumInput value={f.actual_qty} onChange={(v) => set('actual_qty', v)} min="0" step="0.01" /></Field>
          <Field label="Quality result"><Choice value={f.quality_result} onChange={(v) => set('quality_result', v)}
            options={[{ value: 'passed', label: 'Passed' }, { value: 'rework', label: 'Rework needed' }, { value: 'failed', label: 'Failed' }]} /></Field>
        </>}
        {action === 'reschedule' && <>
          <Field label="New planned start"><TextField size="small" fullWidth type="datetime-local" value={f.planned_start.replace(' ', 'T')} onChange={(e) => set('planned_start', e.target.value)} /></Field>
          <Field label="New planned completion"><TextField size="small" fullWidth type="datetime-local" value={f.planned_end.replace(' ', 'T')} onChange={(e) => set('planned_end', e.target.value)} /></Field>
        </>}
        <Field wide label={action === 'progress' ? 'Notes' : action === 'complete' ? 'Completion notes' + (dev > 10 ? ' (explain the deviation)' : '') : 'Reason'}>
          <TextField size="small" fullWidth multiline minRows={3} value={f.comment} onChange={(e) => set('comment', e.target.value)} />
        </Field>
      </div>
      {action === 'complete' && <div className="small muted">Worked hours, machine hours and material use are recorded from the plan, scaled by the actual quantity.</div>}
    </Modal>
  );
}

// ---------------------------------------------------------------- order detail (the 16 order items + execution)
function Item({ label, children, wide }: { label: ReactNode; children?: ReactNode; wide?: boolean }) {
  return <div className={'ff' + (wide ? ' ff-wide' : '')}><span className="ff-l">{label}</span><span style={{ whiteSpace: 'pre-line' }}>{children === null || children === undefined || children === '' ? '-' : children}</span></div>;
}

function OrderDetail({ id, onChanged, onClose }: { id: number; onChanged: (o: Order) => void; onClose: () => void }) {
  const [o, reload] = useApi<Order>(id ? '/orders/' + id : null);
  const box = useRef<HTMLDivElement>(null);
  const loaded = !!o;
  useEffect(() => { if (loaded && box.current && box.current.scrollIntoView) box.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [id, loaded]);
  const [dialog, setDialog] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useRealtime('mes.events', (m) => { if (m.data && m.data.id === id) reload(); });
  if (!id) return null;
  if (!o) return <Panel title="Order"><Loading /></Panel>;
  const done = (n: Order) => { setDialog(null); reload(); onChanged(n); };
  const act = (a: string) => {
    if (a === 'edit' || NEEDS_FORM.indexOf(a) >= 0) { setDialog(a); return; }
    setBusy(true);
    post<Order>('/orders/' + o.id + '/' + a, {}).then((n) => { notify(o.order_no + ': ' + ACTION_LABEL[a].toLowerCase() + ' - done'); done(n); })
      .catch(notifyError).finally(() => setBusy(false));
  };
  const progressPct = o.planned_qty ? Math.min(100, o.actual_qty / o.planned_qty * 100) : 0;
  return (
    <div ref={box}><Panel title={<span>{o.order_no} <StatusPill status={o.status} /></span>}
      extra={<div className="chips">{o.actions.map((a: string) => {
        const danger = a === 'cancel' || a === 'reject';
        const primary = ['approve', 'start', 'complete', 'release', 'progress'].indexOf(a) >= 0;
        return (
          <Button key={a} disabled={busy} className={'btn ' + (danger ? 'btn-danger' : primary ? 'btn-primary' : '')}
            variant={primary && !danger ? 'contained' : undefined} color={danger ? 'error' : primary ? 'primary' : undefined}
            onClick={() => act(a)}>{ACTION_LABEL[a]}</Button>
        );
      })}<Button className="btn" onClick={onClose}>Close</Button></div>}>
      {o.status === 'delayed' && <Warning>Delayed: {o.delay_reason}{o.status_before_delay ? ' (was ' + LABEL[o.status_before_delay] + ')' : ''}.</Warning>}
      {o.status === 'cancelled' && <Warning>Cancelled: {o.cancel_reason}</Warning>}
      <div className="grid g2">
        <div className="form-grid">
          <Item label="1. Order number">{o.order_no}</Item>
          <Item label="2. Origin">{o.origin === 'daily' ? <span>Daily order of <Link to="/mes/production?tab=plans&level=five">{o.plan_name}</Link> ({o.plan_start} .. {o.plan_end})</span> : 'Ad-hoc order'}</Item>
          <Item label="3. Order date">{String(o.order_date).slice(0, 10)}</Item>
          <Item label="4. Executing team">{o.department_name}</Item>
          <Item label="5. Operation category">{CAT_LABEL(o.category)}</Item>
          <Item label="6. Operation">{o.process}</Item>
          <Item label="7. Crop / variety">{o.crop ? o.crop + (o.cultivar_name ? ' · ' + o.cultivar_name : '') : '-'}</Item>
          <Item label="8. Location">{o.soil_no ? o.soil_no + (o.block_code ? ' (block ' + o.block_code + ')' : '') : o.feature_code}</Item>
          <Item label="9. Planned quantity">{r2(o.planned_qty)} {o.unit}</Item>
          <Item label="10. Planned start">{dt(o.planned_start)}</Item>
          <Item label="11. Planned completion">{dt(o.planned_end)}</Item>
          <Item label="12. Priority">{PRIORITY[o.priority]}</Item>
          <Item label="13. Status">{LABEL[o.status]}</Item>
          <Item label="14. Issued / approved">{(o.created_by_name || 'system') + ' · ' + (o.approved_by_name ? 'approved by ' + o.approved_by_name + ' ' + dt(o.approved_at) : 'not approved')}</Item>
          <Item label="15. Work instructions" wide>{o.instructions}</Item>
          <Item label="16. Quality requirements" wide>{o.quality_requirements}</Item>
        </div>
        <div className="stack">
          <div>
            <div className="ff-l">Execution: {r2(o.actual_qty)} of {r2(o.planned_qty)} {o.unit} ({Math.round(progressPct)} %)</div>
            <div className="bar" style={{ height: 10, marginTop: 4 }}><span style={{ width: progressPct + '%', background: o.status === 'completed' ? '#2f9e6f' : PLAN_C }} /></div>
            <div className="small muted" style={{ marginTop: 4 }}>Actual start {dt(o.actual_start)} · actual end {dt(o.actual_end)}
              {o.quality_result ? ' · quality ' + o.quality_result : ''}{o.completion_notes ? ' · ' + o.completion_notes : ''}</div>
            {o.task && <div className="small muted">5-day plan task: {r2(o.task.executed_qty)} of {r2(o.task.planned_qty)} ha executed ({o.task.start_date} .. {o.task.end_date})</div>}
          </div>
          <DataTable rows={o.worker_list} rowKey={(r) => r.user_id} empty="No employee assigned" columns={[
            { key: 'full_name', label: 'Employee' }, { key: 'employee_no', label: 'No.' }, { key: 'role', label: 'Role' },
            { key: 'planned_hours', label: 'Plan h', align: 'right' }, { key: 'actual_hours', label: 'Actual h', align: 'right' }]} />
          {o.machine_list.length > 0 && <DataTable rows={o.machine_list} rowKey={(r) => r.equipment_id} columns={[
            { key: 'designation', label: 'Machine' }, { key: 'equipment_status', label: 'State', render: (r) => <StatusPill status={r.equipment_status} /> },
            { key: 'planned_hours', label: 'Plan h', align: 'right' }, { key: 'actual_hours', label: 'Actual h', align: 'right' }]} />}
          {o.material_list.length > 0 && <DataTable rows={o.material_list} rowKey={(r) => r.id} columns={[
            { key: 'material', label: 'Material' }, { key: 'planned_qty', label: 'Plan', align: 'right', render: (r) => r2(r.planned_qty) + ' ' + r.unit },
            { key: 'actual_qty', label: 'Used', align: 'right', render: (r) => r2(r.actual_qty) + ' ' + r.unit }]} />}
        </div>
      </div>
      <div className="grid g2" style={{ marginTop: 12 }}>
        <div>
          <h4 style={{ margin: '0 0 6px' }}>Progress reports</h4>
          <DataTable rows={o.progress} rowKey={(r) => r.id} empty="No progress reported yet" columns={[
            { key: 'reported_at', label: 'Time', render: (r) => dt(r.reported_at) }, { key: 'qty', label: 'Quantity', align: 'right', render: (r) => r2(r.qty) + ' ' + o.unit },
            { key: 'hours', label: 'Hours', align: 'right' }, { key: 'full_name', label: 'By' }, { key: 'notes', label: 'Notes' }]} />
        </div>
        <div>
          <h4 style={{ margin: '0 0 6px' }}>History</h4>
          <ul className="timeline">
            {o.events.map((e: Row) => (
              <li key={e.id}><b>{e.action}</b>{e.to_status && e.to_status !== e.from_status ? ' → ' + LABEL[e.to_status] : ''}
                <span className="small muted"> · {dt(e.at)} · {e.full_name || 'system'}</span>{e.comment && <div className="small">{e.comment}</div>}</li>
            ))}
          </ul>
        </div>
      </div>
      {dialog === 'edit' && <OrderForm order={o} onClose={() => setDialog(null)} onSaved={done} />}
      {dialog && dialog !== 'edit' && <ActionForm order={o} action={dialog} onClose={() => setDialog(null)} onDone={done} />}
    </Panel></div>
  );
}

// ---------------------------------------------------------------- orders of a day
function OrdersTab({ me }: { me: any }) {
  const [day, setDay] = useQueryParam('date', today());
  const [team, setTeam] = useQueryParam('team', '');
  const [status, setStatus] = useQueryParam('status', '');
  const [sel, setSel] = useQueryParam('id', '');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const q = '/orders?date=' + day + (team ? '&department_id=' + team : '') + (status ? '&status=' + status : '');
  const [data, reload] = useApi<{ orders: Order[]; counts: Record<string, number> }>(q);
  const [opt] = useApi<OrderOptions>('/orders/options');
  const [map] = useApi<{ fields?: OrderField[] }>('/map');
  useRealtime('mes.events', (m) => { if (/^order/.test(String(m.event))) reload(); });
  const fields = useMemo((): OrderField[] => (map && map.fields ? map.fields.map((f) => ({ id: f.id, soil_no: f.soil_no, crop: f.crop })) : []), [map]);
  if (!data || !opt) return <Loading />;
  const issue = () => {
    setBusy(true);
    post<{ message: string; created: number }>('/orders/generate', { date: day, department_id: team || undefined }).then((r) => { notify(r.message, r.created ? 'success' : 'warning'); reload(); })
      .catch(notifyError).finally(() => setBusy(false));
  };
  const c = data.counts;
  const live = data.orders.filter((o) => o.status !== 'cancelled');
  const ha = live.filter((o) => o.unit === 'ha');
  const plannedHa = ha.reduce((a, o) => a + o.planned_qty, 0);
  const actualHa = ha.reduce((a, o) => a + o.actual_qty, 0);
  return (
    <div className="stack">
      <div className="toolbar" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button className="btn" onClick={() => setDay(shift(day, -1))} aria-label="Previous day">‹</Button>
        <TextField size="small" type="date" value={day} onChange={(e) => setDay(e.target.value || today())} />
        <Button className="btn" onClick={() => setDay(shift(day, 1))} aria-label="Next day">›</Button>
        {day !== today() && <Button className="btn" onClick={() => setDay(today())}>Today</Button>}
        <Choice value={team} onChange={setTeam} options={([{ value: '', label: 'All work teams in my scope' }] as Option[]).concat(opt.departments.map((d) => ({ value: d.id, label: d.name })))} />
        <Choice value={status} onChange={setStatus} options={([{ value: '', label: 'Every status' }] as Option[]).concat(opt.statuses.map((s) => ({ value: s, label: LABEL[s] })))} />
        <span style={{ marginLeft: 'auto' }} />
        {opt.can.manage && <Button className="btn" disabled={busy || day < today()} onClick={issue} title="Issue the day's orders from the approved 5-day plans">Issue daily orders</Button>}
        {opt.can.manage && <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setCreating(true)}>New order</Button>}
      </div>
      {me.role === 'farmer' && <div className="info-box">Your assigned orders. Start the work, report progress and pause when needed; the team leader completes the order.</div>}
      <div className="kpi-row">
        <Kpi label="Orders" value={data.orders.length} sub={c.cancelled ? c.cancelled + ' cancelled' : 'on ' + day} />
        <Kpi label="Waiting to start" value={c.draft + c.pending + c.approved + c.scheduled + c.ready} sub={c.pending + ' pending approval · ' + c.ready + ' ready'} />
        <Kpi label="In progress" value={c.running} sub={c.paused ? c.paused + ' paused' : ' '} />
        <Kpi label="Delayed" value={c.delayed} tone={c.delayed ? 'bad' : null} sub="not started or not finished in time" />
        <Kpi label="Completed" value={c.completed} tone={c.completed ? 'good' : null} />
        <Kpi label="Field work" value={r1(actualHa)} unit={'/ ' + r1(plannedHa) + ' ha'} sub={plannedHa ? pct(actualHa, plannedHa) + ' % done' : 'no field orders'} />
      </div>
      <div className="grid g-side-r orders-split">
        <Panel title={'Work on the farm · ' + day}>
          <OrdersMap orders={data.orders} fields={fields} selectedId={Number(sel) || null} onSelect={(o) => setSel(String(o.id))} />
        </Panel>
        <Panel title="Orders" extra={<span className="small muted">{data.orders.length} orders</span>}>
          <DataTable rows={data.orders} rowKey={(r) => r.id} selectedKey={Number(sel) || undefined} onRowClick={(r) => setSel(String(r.id))} maxHeight={470}
            empty={opt.can.manage && day >= today() ? 'No orders yet: issue the daily orders from the 5-day plans' : 'No orders on this day'}
            columns={[
              { key: 'order_no', label: 'Order', render: (r) => <span><b>{r.order_no.slice(-3)}</b><div><StatusPill status={r.status} /></div></span> },
              { key: 'process', label: 'Operation', render: (r) => <span>{r.process}
                <div className="small muted">{r.department_name}{r.soil_no || r.feature_code ? ' · ' + (r.soil_no || r.feature_code) : ''}{r.origin === 'adhoc' ? ' · ad-hoc' : ''}</div></span> },
              { key: 'qty', label: 'Done', align: 'right', render: (r) => <span style={{ whiteSpace: 'nowrap' }}>{r2(r.actual_qty)} / {r2(r.planned_qty)}<div className="small muted">{r.unit}</div></span> }
            ]} />
        </Panel>
      </div>
      {sel && <OrderDetail id={Number(sel)} onClose={() => setSel('')} onChanged={() => reload()} />}
      {creating && <OrderForm defaults={{ department_id: team || (opt.departments[0] && opt.departments[0].id) }} onClose={() => setCreating(false)}
        onSaved={(o) => { setCreating(false); if (String(o.order_date).slice(0, 10) !== day) setDay(String(o.order_date).slice(0, 10)); setSel(String(o.id)); reload(); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- monitoring (MES-029 .. MES-038) and report to ERP (MES-040)
function SimpleBars({ rows, label, unit }: { rows: BarRow[]; label: string; unit?: string }) {
  return (
    <Table size="small" className="table">
      <TableHead><TableRow><TableCell>{label}</TableCell><TableCell style={{ width: '45%' }}>Plan / actual</TableCell><TableCell align="right">Plan</TableCell><TableCell align="right">Actual</TableCell><TableCell align="right">%</TableCell></TableRow></TableHead>
      <TableBody>
        {rows.length === 0 && <TableRow><TableCell colSpan={5} className="empty">No data in this period</TableCell></TableRow>}
        {rows.map((r) => { const max = Math.max(r.planned, r.actual) || 1; return (
          <TableRow key={r.label}>
            <TableCell>{r.label}</TableCell>
            <TableCell>
              <div className="bar" style={{ height: 6, marginBottom: 2 }}><span style={{ width: r.planned / max * 100 + '%', background: PLAN_C }} /></div>
              <div className="bar" style={{ height: 6 }}><span style={{ width: r.actual / max * 100 + '%', background: ACTUAL_C }} /></div>
            </TableCell>
            <TableCell align="right">{r1(r.planned)} {r.unit || unit}</TableCell>
            <TableCell align="right">{r1(r.actual)} {r.unit || unit}</TableCell>
            <TableCell align="right">{r.planned ? Math.round(r.actual / r.planned * 100) : '-'}</TableCell>
          </TableRow>
        ); })}
      </TableBody>
    </Table>
  );
}

function MonitorTab() {
  const [to, setTo] = useQueryParam('to', today());
  const [from, setFrom] = useQueryParam('from', shift(today(), -13));
  const [team, setTeam] = useQueryParam('team', '');
  const [m, reload] = useApi<Row>('/orders/monitor?from=' + from + '&to=' + to + (team ? '&department_id=' + team : ''));
  const [opt] = useApi<OrderOptions>('/orders/options');
  const [reports, reloadReports] = useApi<Row[]>('/orders/erp-reports');
  const [busy, setBusy] = useState(false);
  useRealtime('mes.events', (e) => { if (/^order/.test(String(e.event))) reload(); });
  if (!m || !opt) return <Loading />;
  const k = m.kpi;
  const report = () => {
    setBusy(true);
    post<{ message: string }>('/orders/erp-report', { from, to }).then((r) => { notify(r.message); reloadReports(); }).catch(notifyError).finally(() => setBusy(false));
  };
  const series = m.daily.map((d: Row) => ({ day: String(d.day).slice(5, 10), Planned: Math.round(d.planned * 100) / 100, Actual: Math.round(d.actual * 100) / 100 }));
  return (
    <div className="stack">
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <label className="field-inline"><span>From</span><TextField size="small" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field-inline"><span>To</span><TextField size="small" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <Choice value={team} onChange={setTeam} options={([{ value: '', label: 'All work teams in my scope' }] as Option[]).concat(opt.departments.map((d) => ({ value: d.id, label: d.name })))} />
        <span style={{ marginLeft: 'auto' }} />
        {opt.can.approve && <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy || !k.completed} onClick={report} title="Send the actual results of the period to the ERP production plan">Report actual results to ERP</Button>}
      </div>
      <div className="kpi-row">
        <Kpi label="Field work done" value={k.fulfilment_pct === null ? '-' : k.fulfilment_pct} unit="%" sub={r1(k.actual_ha) + ' of ' + r1(k.planned_ha) + ' ha'}
          tone={k.fulfilment_pct !== null && k.fulfilment_pct < 90 ? 'bad' : null} />
        <Kpi label="Completed orders" value={k.completed} sub={m.total + ' orders in the period'} />
        <Kpi label="Finished on time" value={k.on_time_pct === null ? '-' : k.on_time_pct} unit="%" />
        <Kpi label="Delayed now" value={k.delayed} tone={k.delayed ? 'bad' : null} />
        <Kpi label="Quantity deviations" value={k.deviations} sub={'beyond ±' + m.tolerance_pct + ' %'} tone={k.deviations ? 'bad' : null} />
        <Kpi label="Labour (completed orders)" value={r1(k.labour_actual_h)} unit="h" sub={'planned ' + r1(k.labour_planned_h) + ' h'} />
        <Kpi label="Materials & machine cost" value={money(k.material_cost + k.machine_cost)} sub={'materials ' + money(k.material_cost) + ' · machines ' + money(k.machine_cost)} />
      </div>
      <div className="grid g2">
        <Panel title="Field work per day (ha)">
          {series.length === 0 ? <div className="empty">No field orders in this period</div> : (
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={series} margin={{ top: 12, right: 8, left: -10, bottom: 0 }} barGap={2}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e3e8e5" />
                <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="Planned" fill={PLAN_C} radius={[4, 4, 0, 0]} />
                <Bar dataKey="Actual" fill={ACTUAL_C} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </Panel>
        <Panel title="Production by operation category" extra={<span className="small muted"><span className="swatch" style={{ background: PLAN_C }} />plan <span className="swatch" style={{ background: ACTUAL_C, marginLeft: 8 }} />actual</span>}>
          <SimpleBars label="Category" rows={m.by_category.map((r: Row): BarRow => ({ label: CAT_LABEL(r.category) + ' (' + r.orders + ')', planned: r.planned, actual: r.actual, unit: r.unit }))} />
        </Panel>
        <Panel title="Labour of completed orders (hours)">
          <SimpleBars label="Team" unit="h" rows={m.labour.map((r: Row): BarRow => ({ label: r.department + ' · ' + r.people + ' people', planned: r.planned, actual: r.actual }))} />
        </Panel>
        <Panel title="Machine hours of completed orders">
          <SimpleBars label="Machine type" unit="h" rows={m.equipment.map((r: Row): BarRow => ({ label: r.type + ' (' + r.machines + ')', planned: r.planned, actual: r.actual }))} />
        </Panel>
        <Panel title="Materials of completed orders">
          <SimpleBars label="Material" rows={m.materials.map((r: Row): BarRow => ({ label: r.material, planned: r.planned, actual: r.actual, unit: r.unit }))} />
        </Panel>
        <Panel title="Irrigation orders">
          <SimpleBars label="Field" rows={m.irrigation.map((r: Row): BarRow => ({ label: (r.soil_no || 'canals') + ' · last ' + String(r.last_day).slice(5, 10), planned: r.planned, actual: r.actual }))} unit="" />
        </Panel>
      </div>
      <div className="grid g2">
        <Panel title={'Deviations beyond ±' + m.tolerance_pct + ' %'}>
          <DataTable rows={m.deviations} rowKey={(r) => r.id} empty="No deviations" columns={[
            { key: 'order_no', label: 'Order', render: (r) => <Link to={'/mes/production?tab=orders&date=' + String(r.order_date).slice(0, 10) + '&id=' + r.id}>{r.order_no}</Link> },
            { key: 'process', label: 'Operation', render: (r) => r.process + ' · ' + (r.soil_no || '-') },
            { key: 'qty', label: 'Actual / plan', align: 'right', render: (r) => r2(r.actual_qty) + ' / ' + r2(r.planned_qty) + ' ' + r.unit },
            { key: 'deviation_pct', label: '%', align: 'right', render: (r) => <span style={{ color: r.deviation_pct < 0 ? 'var(--bad)' : 'inherit' }}>{r.deviation_pct > 0 ? '+' : ''}{r.deviation_pct}</span> },
            { key: 'completion_notes', label: 'Explanation' }]} />
        </Panel>
        <Panel title="Delayed orders">
          <DataTable rows={m.delays} rowKey={(r) => r.id} empty="No delayed orders" columns={[
            { key: 'order_no', label: 'Order', render: (r) => <Link to={'/mes/production?tab=orders&date=' + String(r.order_date).slice(0, 10) + '&id=' + r.id}>{r.order_no}</Link> },
            { key: 'process', label: 'Operation', render: (r) => r.process + ' · ' + r.department_name },
            { key: 'planned_end', label: 'Planned end', render: (r) => dt(r.planned_end) },
            { key: 'delay_reason', label: 'Reason' }]} />
        </Panel>
      </div>
      <Panel title="Actual results reported to ERP">
        <DataTable rows={reports || []} rowKey={(r) => r.id} empty="Nothing reported yet" columns={[
          { key: 'submitted_at', label: 'Reported', render: (r) => dt(r.submitted_at) }, { key: 'period', label: 'Period', render: (r) => r.from + ' .. ' + r.to },
          { key: 'erp_plan_no', label: 'ERP plan' }, { key: 'done', label: 'Field work', render: (r) => (r.kpi ? r1(r.kpi.actual_ha) + ' / ' + r1(r.kpi.planned_ha) + ' ha' : '-') },
          { key: 'completed', label: 'Completed orders', align: 'right', render: (r) => (r.kpi ? r.kpi.completed : '-') }, { key: 'submitted_by_name', label: 'By' }]} />
      </Panel>
    </div>
  );
}

// sequencing of the open orders by four dispatching rules (Eagle reference §7): GET /api/orders/dispatch-analysis
interface DispatchRule { rule: string; makespan_h: number; weighted_tardiness_h: number; late: number; sequence: string[] }
const RULE_LABEL: Record<string, string> = { FIFO: 'First in, first out', SPT: 'Shortest work first', EDD: 'Earliest due date', CR: 'Critical ratio' };
function SequencingTab() {
  const [d] = useApi<{ day: string; orders: number; rules: DispatchRule[]; best?: string; note: string }>('/orders/dispatch-analysis');
  if (!d) return <Loading />;
  if (!d.rules.length) return <Panel title="Sequencing"><p className="muted">{d.note}</p></Panel>;
  const best = d.rules.find((x) => x.rule === d.best) || d.rules[0];
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Open orders" value={d.orders} sub={'up to ' + d.day} />
        <Kpi label="Best rule" value={best.rule} sub={RULE_LABEL[best.rule] || ''} />
        <Kpi label="Weighted tardiness" value={r1(best.weighted_tardiness_h)} unit="h" sub={best.late + ' orders late'} />
        <Kpi label="All done after" value={r1(best.makespan_h)} unit="h" />
      </div>
      <div className="grid g2">
        <Panel title="Rules compared">
          <DataTable rows={d.rules} rowKey={(x) => x.rule} selectedKey={best.rule} columns={[
            { key: 'rule', label: 'Rule', render: (x) => <span>{x.rule} <span className="muted small">{RULE_LABEL[x.rule] || ''}</span></span> },
            { key: 'makespan_h', label: 'Makespan h', align: 'right', render: (x) => r1(x.makespan_h) },
            { key: 'weighted_tardiness_h', label: 'Tardiness h', align: 'right', render: (x) => r1(x.weighted_tardiness_h) },
            { key: 'late', label: 'Late', align: 'right' }]} />
        </Panel>
        <Panel title={'Order sequence by ' + best.rule}>
          <ol className="small">{best.sequence.map((o) => <li key={o}>{o}</li>)}</ol>
        </Panel>
      </div>
      <p className="small muted">{d.note}</p>
    </div>
  );
}

export default function Orders({ user }: { user: any }) {
  const [tab, setTab] = useQueryParam('view', 'orders');
  return (
    <div>
      <PageTitle>Production orders</PageTitle>
      <Tabs active={tab} onChange={setTab} tabs={[{ key: 'orders', label: 'Daily orders' }, { key: 'monitor', label: 'Monitoring & ERP report' }, { key: 'sequence', label: 'Sequencing' }]} />
      <div style={{ marginTop: 12 }}>{tab === 'monitor' ? <MonitorTab /> : tab === 'sequence' ? <SequencingTab /> : <OrdersTab me={user} />}</div>
    </div>
  );
}
