// Field work (offline): the MES page for a phone or tablet in the field (SAD 8, roadmap R4). While connected it is
// registered once as a device and fetches the signed-in user's work for the next days; in the field, without a
// connection, the person starts, pauses, resumes and completes their production orders, reports progress, pests and
// diseases, growth surveys and (team leaders) attendance. Everything goes into the device's queue (field/fieldSync.ts)
// and is sent when the connection is back, by itself or with "Synchronise now". The outbox shows what was sent and what
// the server refused, with its reason (e.g. the order was completed in the meantime).
// The page also runs on its own, without the MES frame, when the app was opened offline (App.tsx, AppDef.offline).
import React, { ReactElement, useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Chip from '@mui/material/Chip';
import Alert from '@mui/material/Alert';
import { Panel, Tabs, notify, notifyError } from '../server/frontend/src/components/ui';
import {
  Device, FieldInfo, FieldOp, FieldOrder, FormColumn, FormDef, OpKind, PestEntry, PullData, SyncResult,
  allOps, available, deleteOp, forgetDevice, getDevice, getPull, kvGet, onChange, record, register, retry, synchronise
} from './field/fieldSync';

interface FieldUser { id: number; full_name: string; username?: string; role?: string }

const today = (): string => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const time = (iso?: string): string => (iso ? new Date(iso).toLocaleString() : '');

// order life cycle as the device sees it after actions recorded offline (the server has the last word)
const AFTER: Record<string, string> = { start: 'running', pause: 'paused', resume: 'running', complete: 'completed' };
const NEXT: Record<string, string[]> = {
  running: ['progress', 'pause', 'complete'], paused: ['resume', 'complete'], scheduled: ['start'], ready: ['start'], delayed: ['start'], approved: ['start']
};
const ACTION_LABEL: Record<string, string> = { start: 'Start', pause: 'Pause', resume: 'Resume', complete: 'Complete', progress: 'Report progress' };
const STATUS_CLASS: Record<string, string> = { applied: 'pill-ok', rejected: 'pill-fail', queued: 'pill-unknown', failed: 'pill-warning', pending: 'pill-unknown', unknown: 'pill-warning' };
const STATUS_TEXT: Record<string, string> = { applied: 'applied', rejected: 'refused', queued: 'waiting to send', failed: 'send again', pending: 'being applied', unknown: 'check in the office' };

function useOnline(): boolean {
  const [on, setOn] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const up = () => setOn(true);
    const down = () => setOn(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  return on;
}

export default function FieldWork({ user, standalone }: { user: FieldUser | null; standalone?: boolean }): ReactElement {
  const online = useOnline();
  const [device, setDevice] = useState<Device | null | undefined>(undefined);
  const [pull, setPull] = useState<PullData | null>(null);
  const [ops, setOps] = useState<FieldOp[]>([]);
  const [last, setLast] = useState<{ at: string; result: SyncResult } | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState('orders');
  const [error, setError] = useState<string>('');

  // offline the user is the one of the last pull (App.tsx gives null then)
  const me: FieldUser | null = user || (pull ? pull.user : null);

  const reload = useCallback(async () => {
    try {
      const [d, p, o, l] = await Promise.all([getDevice(), getPull(), allOps(), kvGet<{ at: string; result: SyncResult }>('last_sync')]);
      setDevice(d || null);
      setPull(p || null);
      setOps(o);
      setLast(l || null);
    } catch (e) { setError((e as Error).message); setDevice(null); }
  }, []);

  const syncNow = useCallback(async (quiet?: boolean) => {
    setBusy(true);
    const r = await synchronise(me ? me.id : null);
    setBusy(false);
    await reload();
    if (r.error) {
      if (r.error.device) setError(r.error.message);
      if (!quiet) notify(r.error.status === 0 ? 'No connection: the work stays on the device and is sent later' : r.error.message, 'error');
    } else {
      setError('');
      if (!quiet || r.sent) notify(r.sent ? r.applied + ' applied, ' + r.rejected + ' refused' + (r.failed ? ', ' + r.failed + ' to send again' : '') : 'Up to date');
    }
  }, [me, reload]);

  useEffect(() => { reload(); return onChange(() => { reload(); }); }, [reload]);
  // (by the ID: every reload from IndexedDB gives a new object)
  const deviceId = device ? device.device_id : '';
  // synchronise when the page opens, when the connection comes back and every minute while connected
  useEffect(() => {
    if (!deviceId || !online) return undefined;
    syncNow(true);
    const t = window.setInterval(() => { if (navigator.onLine) syncNow(true); }, 60000);
    return () => window.clearInterval(t);
  }, [deviceId, online]); // eslint-disable-line react-hooks/exhaustive-deps

  const mine = useMemo(() => ops.filter((o) => !me || o.user_id === me.id), [ops, me]);
  const waiting = mine.filter((o) => o.status === 'queued' || o.status === 'failed' || o.status === 'pending').length;
  const refused = mine.filter((o) => o.status === 'rejected' || o.status === 'unknown').length;
  const others = ops.filter((o) => me && o.user_id !== me.id && o.status !== 'applied');

  // the phone may be on the farm network while the server is out of reach: the last synchronisation tells
  const reach = !online ? 'Offline' : last && last.result && last.result.error && last.result.error.status === 0 ? 'Server out of reach' : 'Connected';
  if (device === undefined) return <div className="field-work">Opening the device's data...</div>;

  const head = (
    <div className="field-head row" style={{ alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
      <Chip size="small" className={reach === 'Connected' ? 'pill-ok' : 'pill-fail'} label={reach} />
      {device && <span className="muted">Device <b>{device.name}</b></span>}
      {last && <span className="muted">Last synchronised {time(last.at)}{last.result && last.result.error ? ' (' + (last.result.error.status === 0 ? 'no connection' : last.result.error.message) + ')' : ''}</span>}
      {pull && <span className="muted">Work fetched {time(pull.at)}</span>}
      <span style={{ flex: 1 }} />
      {device && <Button className="btn btn-primary" variant="contained" disabled={busy || !me} onClick={() => syncNow()}>{busy ? 'Synchronising...' : 'Synchronise now' + (waiting ? ' (' + waiting + ')' : '')}</Button>}
      {standalone && reach === 'Connected' && <Button className="btn" onClick={() => window.location.reload()}>Open the full MES</Button>}
    </div>
  );

  return (
    <div className="field-work">
      {standalone && <h2 style={{ margin: '12px 0' }}>SmartFarm MES · Field work{me ? ' · ' + me.full_name : ''}</h2>}
      {head}
      {error && <Alert severity="error" sx={{ mb: 2 }} action={device ? <Button color="inherit" onClick={async () => { await forgetDevice(); setError(''); }}>Register again</Button> : undefined}>{error}</Alert>}
      {!device ? <RegisterBox user={me} online={online} onDone={() => { reload(); }} />
        : !pull ? (
          <Alert severity="info">This device is registered. Synchronise once while connected to fetch your work for the next days.</Alert>
        ) : !me ? (
          <Alert severity="warning">Sign in to send the recorded work.</Alert>
        ) : (
          <>
            {me.id !== pull.user.id && <Alert severity="info" sx={{ mb: 2 }}>The work on this device was fetched for {pull.user.full_name}; synchronise to fetch yours.</Alert>}
            {others.length > 0 && <Alert severity="info" sx={{ mb: 2 }}>{others.length} recorded operation(s) of {others[0].user_name} wait for their sign-in on this device.</Alert>}
            <Tabs active={tab} onChange={setTab} tabs={[
              { key: 'orders', label: 'My orders', icon: 'clipboard' },
              { key: 'pest', label: 'Pest report', icon: 'alert' },
              { key: 'survey', label: 'Growth survey', icon: 'sprout' },
              { key: 'attendance', label: 'Attendance', icon: 'users' },
              { key: 'outbox', label: 'Outbox', icon: 'history', badge: waiting + refused ? <span className="badge">{waiting + refused}</span> : undefined }
            ]} />
            {tab === 'orders' && <OrdersTab pull={pull} ops={mine} user={me} />}
            {tab === 'pest' && <PestTab pull={pull} user={me} />}
            {tab === 'survey' && <RegisterForm kind="growth.survey" def={available(pull.survey)} why={unavailable(pull.survey)} user={me} labelOf={(v) => 'Growth survey ' + (v.growth_stage || '')} />}
            {tab === 'attendance' && <RegisterForm kind="attendance" def={available(pull.attendance)} why={unavailable(pull.attendance)} user={me} labelOf={(v, d) => 'Attendance ' + optLabel(d, 'employee_id', v.employee_id) + ' ' + (v.status || '')} />}
            {tab === 'outbox' && <Outbox ops={mine} />}
          </>
        )}
    </div>
  );
}

function unavailable(s: unknown): string {
  return s && typeof s === 'object' && 'unavailable' in (s as object) ? String((s as { unavailable: string }).unavailable) : 'not fetched';
}

function optLabel(def: FormDef | null, key: string, value: unknown): string {
  const col = def && def.columns.find((c) => c.key === key);
  const list = col && col.ref && def ? def.options[col.ref] || [] : [];
  const o = list.find((x) => String(x.value) === String(value));
  return o ? o.label.split(' · ')[0] : String(value || '');
}

// ---------------------------------------------------------------- registration
function RegisterBox({ user, online, onDone }: { user: FieldUser | null; online: boolean; onDone: () => void }): ReactElement {
  const [name, setName] = useState(user ? 'Phone of ' + user.full_name : '');
  const [busy, setBusy] = useState(false);
  if (!online || !user) return <Alert severity="warning">Connect to the farm network and sign in once to register this device for offline work.</Alert>;
  return (
    <Panel title="Register this device for offline work">
      <p>The device gets its own key, kept in this browser. The system administrator sees the device in the server console and can withdraw it.</p>
      <div className="row" style={{ gap: 10, alignItems: 'center' }}>
        <TextField size="small" label="Device name" value={name} onChange={(e) => setName(e.target.value)} sx={{ minWidth: 280 }} />
        <Button className="btn btn-primary" variant="contained" disabled={busy || name.trim().length < 2} onClick={async () => {
          setBusy(true);
          try { await register(name.trim()); notify('Device registered'); onDone(); } catch (e) { notifyError(e); }
          setBusy(false);
        }}>Register</Button>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- orders
function OrdersTab({ pull, ops, user }: { pull: PullData; ops: FieldOp[]; user: FieldUser }): ReactElement {
  const orders = available(pull.orders);
  const fields = available(pull.fields) || [];
  if (!orders) return <Alert severity="info">Production orders: {unavailable(pull.orders)}.</Alert>;
  if (!orders.length) return <Alert severity="info">No running or coming orders of yours from yesterday to three days ahead.</Alert>;
  // someone who may complete any order may complete the ones started offline too
  const completer = orders.some((o) => (o.actions || []).indexOf('complete') >= 0);
  return (
    <div className="field-orders">
      {orders.map((o) => <OrderCard key={o.id} order={o} field={fields.find((f) => f.id === o.field_id)} ops={ops.filter((x) => x.data.order_id === o.id)} user={user} completer={completer} />)}
    </div>
  );
}

function OrderCard({ order, field, ops, user, completer }: { order: FieldOrder; field?: FieldInfo; ops: FieldOp[]; user: FieldUser; completer: boolean }): ReactElement {
  const [open, setOpen] = useState<string>('');
  const [v, setV] = useState<Record<string, string>>({});
  // status and quantity after what is still waiting on the device
  const local = ops.filter((o) => o.status !== 'applied' && o.status !== 'rejected' && o.status !== 'unknown');
  let status = order.status;
  let qty = order.actual_qty;
  local.forEach((o) => {
    if (o.kind === 'order.action' && AFTER[String(o.data.action)]) status = AFTER[String(o.data.action)];
    if (o.kind === 'order.progress') qty += Number(o.data.qty) || 0;
  });
  const actions = local.length ? (NEXT[status] || []).filter((a) => a !== 'complete' || completer) : (order.actions || []).filter((a) => ACTION_LABEL[a]);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });

  async function save(): Promise<void> {
    try {
      if (open === 'progress') {
        const q = Number(v.qty);
        if (!(q > 0)) { notify('Give the quantity done since the last report', 'error'); return; }
        await record('order.progress', { order_id: order.id, qty: q, hours: v.hours ? Number(v.hours) : undefined, notes: v.notes || undefined },
          'Progress ' + q + ' ' + order.unit + ' on ' + order.order_no, user);
      } else {
        const data: Record<string, unknown> = { order_id: order.id, action: open };
        if (open === 'pause') {
          if (!(v.comment || '').trim()) { notify('Give a reason for the pause', 'error'); return; }
          data.comment = v.comment;
        }
        if (open === 'complete') {
          const a = v.actual_qty !== undefined && v.actual_qty !== '' ? Number(v.actual_qty) : qty;
          if (!(a > 0)) { notify('Give the actual quantity produced', 'error'); return; }
          if (Math.abs(a - order.planned_qty) / order.planned_qty > 0.1 && !(v.comment || '').trim()) { notify('The quantity deviates from plan: explain the deviation', 'error'); return; }
          data.actual_qty = a;
          data.quality_result = v.quality_result || 'passed';
          if (v.comment) data.comment = v.comment;
        } else if (v.comment && open !== 'pause') data.comment = v.comment;
        await record('order.action', data, ACTION_LABEL[open] + ' ' + order.order_no, user);
      }
      notify('Recorded on the device');
      setOpen('');
      setV({});
    } catch (e) { notifyError(e); }
  }

  return (
    <Panel className="field-order" title={order.order_no + ' · ' + order.process}
      extra={<Chip size="small" label={status + (local.length ? ' (on the device)' : '')} className={status === 'running' ? 'pill-ok' : status === 'delayed' ? 'pill-warning' : 'pill-unknown'} />}>
      <div className="muted">
        {field ? field.soil_no + ' · ' + field.crop + (field.cultivar_name ? ' · ' + field.cultivar_name : '') : order.field_id ? 'Field ' + order.field_id : (order.feature_code || order.crop)} ·
        {' '}{order.planned_start.slice(0, 16)} – {order.planned_end.slice(11, 16)} · done {Math.round(qty * 100) / 100} of {order.planned_qty} {order.unit}
      </div>
      {order.instructions && <div style={{ whiteSpace: 'pre-line', margin: '6px 0' }}>{order.instructions}</div>}
      {order.quality_requirements && <div className="muted" style={{ marginBottom: 6 }}>Quality: {order.quality_requirements}</div>}
      {local.length > 0 && <div className="muted">Waiting to send: {local.map((o) => o.label + ' (' + new Date(o.recorded_at).toLocaleTimeString() + ')').join('; ')}</div>}
      <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        {actions.length === 0 && <span className="muted">Nothing to do on this order now.</span>}
        {actions.map((a) => <Button key={a} className={'btn' + (a === open ? ' btn-primary' : '')} variant={a === open ? 'contained' : 'outlined'} onClick={() => { setOpen(a === open ? '' : a); setV({}); }}>{ACTION_LABEL[a]}</Button>)}
      </div>
      {open && (
        <div className="row" style={{ gap: 10, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          {open === 'progress' && <>
            <TextField size="small" type="number" label={'Done (' + order.unit + ')'} value={v.qty || ''} onChange={set('qty')} />
            <TextField size="small" type="number" label="Hours" value={v.hours || ''} onChange={set('hours')} />
            <TextField size="small" label="Notes" value={v.notes || ''} onChange={set('notes')} sx={{ minWidth: 240 }} />
          </>}
          {open === 'complete' && <>
            <TextField size="small" type="number" label={'Actual (' + order.unit + ')'} value={v.actual_qty === undefined ? String(Math.round(qty * 100) / 100) : v.actual_qty} onChange={set('actual_qty')} />
            <TextField size="small" select label="Quality" value={v.quality_result || 'passed'} onChange={set('quality_result')} sx={{ minWidth: 140 }}>
              {['passed', 'rework', 'failed'].map((q) => <MenuItem key={q} value={q}>{q}</MenuItem>)}
            </TextField>
          </>}
          {(open === 'pause' || open === 'complete' || open === 'start' || open === 'resume') &&
            <TextField size="small" label={open === 'pause' ? 'Reason' : 'Comment'} value={v.comment || ''} onChange={set('comment')} sx={{ minWidth: 260 }} />}
          <Button className="btn btn-primary" variant="contained" onClick={save}>Record</Button>
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- pest report
function PestTab({ pull, user }: { pull: PullData; user: FieldUser }): ReactElement {
  const fields = available(pull.fields);
  const catalog = available(pull.pest_catalog);
  const [v, setV] = useState<Record<string, string>>({ occurred_on: today() });
  if (!fields || !catalog) return <Alert severity="info">Pest reports: {unavailable(!fields ? pull.fields : pull.pest_catalog)}.</Alert>;
  const field = fields.find((f) => String(f.id) === v.field_id);
  const pests: PestEntry[] = catalog.filter((p) => !field || p.crop === field.crop);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });
  const pest = pests.find((p) => p.name === v.pest_name);
  async function save(): Promise<void> {
    if (!v.field_id || !v.pest_name) { notify('Choose the field and the pest or disease', 'error'); return; }
    try {
      await record('pest.report', {
        field_id: Number(v.field_id), pest_name: v.pest_name, category: pest ? pest.category : undefined, occurred_on: v.occurred_on,
        location_desc: v.location_desc || undefined, individuals: v.individuals ? Number(v.individuals) : undefined,
        damaged_area_m2: v.damaged_area_m2 ? Number(v.damaged_area_m2) : undefined
      }, v.pest_name + ' on ' + (field ? field.soil_no : 'field ' + v.field_id), user);
      notify('Recorded on the device');
      setV({ occurred_on: today() });
    } catch (e) { notifyError(e); }
  }
  return (
    <Panel title="Pest or disease found">
      <div className="field-form">
        <TextField size="small" select label="Field" value={v.field_id || ''} onChange={(e) => setV({ ...v, field_id: e.target.value, pest_name: '' })}>
          {fields.map((f) => <MenuItem key={f.id} value={String(f.id)}>{f.soil_no} · {f.crop}</MenuItem>)}
        </TextField>
        <TextField size="small" select label="Pest or disease" value={v.pest_name || ''} onChange={set('pest_name')}>
          {pests.map((p) => <MenuItem key={p.id} value={p.name}>{p.name} ({p.category})</MenuItem>)}
        </TextField>
        <TextField size="small" type="date" label="Found on" InputLabelProps={{ shrink: true }} value={v.occurred_on || ''} onChange={set('occurred_on')} />
        <TextField size="small" type="number" label="Individuals" value={v.individuals || ''} onChange={set('individuals')} />
        <TextField size="small" type="number" label="Damaged area m²" value={v.damaged_area_m2 || ''} onChange={set('damaged_area_m2')} />
        <TextField size="small" label="Where in the field" value={v.location_desc || ''} onChange={set('location_desc')} />
      </div>
      {pest && pest.control_measure && <div className="muted" style={{ margin: '8px 0' }}>Control: {pest.control_measure}</div>}
      <Button className="btn btn-primary" variant="contained" onClick={save}>Record</Button>
    </Panel>
  );
}

// ---------------------------------------------------------------- forms from a register's definition (survey, attendance)
function RegisterForm({ kind, def, why, user, labelOf }: {
  kind: OpKind; def: FormDef | null; why: string; user: FieldUser; labelOf: (v: Record<string, string>, d: FormDef) => string;
}): ReactElement {
  const initial = useCallback((): Record<string, string> => {
    const o: Record<string, string> = {};
    (def ? def.columns : []).forEach((c) => {
      if (c.type === 'date') o[c.key] = today();
      else if (c.def !== undefined && c.def !== null) o[c.key] = String(c.def);
    });
    return o;
  }, [def]);
  const [v, setV] = useState<Record<string, string>>(initial);
  useEffect(() => { setV(initial()); }, [initial]);
  if (!def) return <Alert severity="info">{kind === 'attendance' ? 'Attendance' : 'Growth surveys'}: {why}.</Alert>;
  const d = def;
  async function save(): Promise<void> {
    const missing = d.columns.filter((c) => c.required && (v[c.key] === undefined || v[c.key] === ''));
    if (missing.length) { notify('Fill in ' + missing.map((c) => c.label).join(', '), 'error'); return; }
    const data: Record<string, unknown> = {};
    d.columns.forEach((c) => {
      const x = v[c.key];
      if (x === undefined || x === '') return;
      data[c.key] = c.type === 'num' || c.type === 'ref' ? Number(x) : x;
    });
    try {
      await record(kind, data, labelOf(v, d), user);
      notify('Recorded on the device');
      setV(initial());
    } catch (e) { notifyError(e); }
  }
  return (
    <Panel title={d.label}>
      {d.note && <p className="muted">{d.note}</p>}
      <div className="field-form">
        {d.columns.map((c) => <FormInput key={c.key} col={c} def={d} value={v[c.key] || ''} onChange={(x) => setV({ ...v, [c.key]: x })} />)}
      </div>
      <Button className="btn btn-primary" variant="contained" onClick={save}>Record</Button>
    </Panel>
  );
}

function FormInput({ col, def, value, onChange }: { col: FormColumn; def: FormDef; value: string; onChange: (v: string) => void }): ReactElement {
  const label = col.label + (col.required ? ' *' : '');
  if (col.type === 'ref' || col.type === 'select') {
    const opts = col.type === 'ref' ? (def.options[col.ref || ''] || []).map((o) => ({ value: String(o.value), label: o.label })) : (col.options || []).map((o) => ({ value: o, label: o }));
    return (
      <TextField size="small" select label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {opts.map((o) => <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>)}
      </TextField>
    );
  }
  if (col.type === 'date') return <TextField size="small" type="date" label={label} InputLabelProps={{ shrink: true }} value={value} onChange={(e) => onChange(e.target.value)} />;
  if (col.type === 'num') return <TextField size="small" type="number" label={label} inputProps={{ min: col.min, max: col.max }} value={value} onChange={(e) => onChange(e.target.value)} />;
  return <TextField size="small" label={label} value={value} onChange={(e) => onChange(e.target.value)} />;
}

// ---------------------------------------------------------------- outbox
function Outbox({ ops }: { ops: FieldOp[] }): ReactElement {
  if (!ops.length) return <Alert severity="info">Nothing recorded on this device yet.</Alert>;
  const order: Record<string, number> = { rejected: 0, failed: 1, queued: 2, pending: 3, applied: 4 };
  const list = ops.slice().sort((a, b) => order[a.status] - order[b.status] || (a.recorded_at < b.recorded_at ? 1 : -1));
  return (
    <Panel title="Recorded on this device">
      <table className="table">
        <thead><tr><th>Recorded</th><th>Work</th><th>State</th><th>Server's answer</th><th /></tr></thead>
        <tbody>
          {list.map((o) => (
            <tr key={o.op_id}>
              <td>{time(o.recorded_at)}</td>
              <td>{o.label}</td>
              <td><Chip size="small" className={STATUS_CLASS[o.status]} label={STATUS_TEXT[o.status]} /></td>
              <td>{o.error || (o.status === 'applied' ? 'Applied ' + time(o.sent_at) : '')}</td>
              <td>
                {(o.status === 'rejected' || o.status === 'unknown') && <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  <Button className="btn" onClick={() => { if (o.status === 'rejected' || window.confirm('Send "' + o.label + '" again? Only if the office found that it was not applied.')) retry(o); }}>Send again</Button>
                  <Button className="btn" onClick={() => { if (window.confirm('Discard "' + o.label + '" from this device?')) deleteOp(o.op_id); }}>Discard</Button>
                </span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}
