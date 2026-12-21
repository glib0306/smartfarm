// ERP farm equipment management (SRS 3.8, FEM-001 .. FEM-014) on the bird's-eye photo: the machine park where it
// stands, utilisation from the logbook (filled by the completed MES work orders), preventive maintenance by engine
// hours or days, repair and service work orders with labour and spare parts (issued from the store), technical
// inspections and the acquisition of new machines.
import React, { useState } from 'react';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import IconButton from '@mui/material/IconButton';
import FormControlLabel from '@mui/material/FormControlLabel';
import Checkbox from '@mui/material/Checkbox';
import TextField from '@mui/material/TextField';
import Button from '@mui/material/Button';
import { post } from '../../server/frontend/src/api';
import FarmMap, { MapMarker } from '../../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../../server/frontend/src/components/ui';
import { Choice, Field, Kpi, NumInput, TextInput, money, r1, useApi, useQueryParam } from '../../server/frontend/src/components/common';
import { AreaMeta, BLUE, HBars, MonthBars, Period, RefSelect, RegisterTab, Registers, Row, d10, daysAgo, pct, today, useAction, useMeta } from '../../server/frontend/src/components/kit';
import { DueTask, FemOverview, FemUtilisation, Id, MachineCardData, User } from './types';
import { FemInspections } from './ErpExtras';
import AreaOverview from '../AreaOverview';
import { Reliability } from './Analytics';

type OnMachine = { onMachine: (id: Id) => void };
interface Part { material_id: string; warehouse_id: string; qty: number | '' }

const EQ_COLORS: Record<string, string> = { operating: '#2f9e6f', idle: '#2a78d6', repair: '#d64545' };
const DUE_COLORS: Record<string, string> = { overdue: '#c8641f', due: '#e9a46a', ok: '#2a78d6' };

function DueTable({ rows, onCreated, onMachine, maxHeight }: OnMachine & { rows: DueTask[]; onCreated: () => unknown; maxHeight?: number }) {
  const [run, busy] = useAction(onCreated);
  return (
    <DataTable rows={rows} rowKey={(r) => r.id} maxHeight={maxHeight} empty="Nothing due" onRowClick={(r) => onMachine(r.equipment_id)} columns={[
      { key: 'designation', label: 'Machine' }, { key: 'task', label: 'Task' },
      { key: 'basis', label: 'Interval', render: (r) => (r.basis === 'hours' ? r.interval_hours + ' h' : r.interval_days + ' d') },
      { key: 'last_done_on', label: 'Last done', render: (r) => d10(r.last_done_on) },
      { key: 'due_pct', label: 'Used', align: 'right', render: (r) => <span style={{ color: DUE_COLORS[r.state] }}>{pct(r.due_pct)}</span> },
      { key: 'state', label: '', render: (r) => <StatusPill status={r.state} /> },
      { key: 'wo', label: '', render: (r) => (r.open_wo ? <span className="small muted">{r.open_wo}</span> : (
        <Button className="btn" disabled={busy} onClick={(e) => { e.stopPropagation(); run(() => post<{ wo_no: string }>('/erp/fem/plans/' + r.id + '/work-order'), (x) => 'Work order ' + x.wo_no + ' opened'); }}>Open WO</Button>)) }]} />
  );
}

function Overview({ onMachine }: OnMachine) {
  const [o, reload] = useApi<FemOverview>('/erp/fem/overview');
  if (!o) return <Loading />;
  const k = o.kpi;
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label="Machines" value={k.machines} />
        <Kpi label="Available" value={r1(k.available_pct)} unit="%" tone={k.available_pct >= 85 ? 'good' : 'bad'} />
        <Kpi label="In repair" value={k.in_repair} tone={k.in_repair ? 'bad' : 'good'} />
        <Kpi label="Maintenance due" value={k.due} tone={k.due ? 'bad' : 'good'} />
        <Kpi label="Open work orders" value={k.open_work_orders} />
        <Kpi label="Utilisation (30 days)" value={r1(k.utilisation_pct)} unit="%" />
      </div>
      <div className="grid g-side-r">
        <Panel title="Where the machines are">
          <FarmMap fields={[]} height={440} legend={Object.keys(EQ_COLORS).map((s) => ({ color: EQ_COLORS[s], label: s, shape: 'circle' }))}>
            {o.positions.map((p) => <MapMarker key={p.id} x={p.x} y={p.y} r={6} color={EQ_COLORS[p.status] || BLUE} title={p.designation + ' · ' + p.status}
              onClick={() => onMachine(p.id)} />)}
          </FarmMap>
        </Panel>
        <div className="stack">
          <Panel title="By status"><HBars rows={o.by_status} labelKey="status" valueKey="n" fmtV={(v) => v} color={(r) => EQ_COLORS[r.status] || BLUE} /></Panel>
          <Panel title="Open work orders">
            <DataTable rows={o.work_orders} rowKey={(r) => r.id} empty="None" onRowClick={(r) => onMachine(r.equipment_id)} columns={[{ key: 'wo_no', label: 'WO' },
              { key: 'designation', label: 'Machine' }, { key: 'kind', label: 'Kind' }, { key: 'status', label: '', render: (r) => <StatusPill status={r.status} /> }]} />
          </Panel>
        </div>
      </div>
      <Panel title="Maintenance due"><DueTable rows={o.due} onCreated={reload} onMachine={onMachine} /></Panel>
      <Panel title="Utilisation by machine type (30 days)">
        <HBars rows={o.by_type} labelKey="type" valueKey="utilisation_pct" max={100} unit="%" />
      </Panel>
    </div>
  );
}

function Utilisation({ onMachine }: OnMachine) {
  const [p, setP] = useState({ from: daysAgo(89), to: today() });
  const [d] = useApi<FemUtilisation>('/erp/fem/utilisation?from=' + p.from + '&to=' + p.to);
  return (
    <div className="stack">
      <div className="reg-toolbar"><Period from={p.from} to={p.to} onChange={(from, to) => setP({ from, to })} />
        {d && <span className="small muted">{d.days} days · available hours exclude repair downtime</span>}</div>
      {!d ? <Loading /> : (
        <div className="grid g-side">
          <Panel title="By machine type">
            <HBars rows={d.by_type} labelKey="type" valueKey="utilisation_pct" max={100} unit="%" />
          </Panel>
          <Panel title="Machines">
            <DataTable rows={d.machines} rowKey={(r) => r.id} maxHeight={600} onRowClick={(r) => onMachine(r.id)} columns={[
              { key: 'designation', label: 'Machine' }, { key: 'type', label: 'Type' }, { key: 'department_name', label: 'Unit' },
              { key: 'worked_h', label: 'Worked h', align: 'right', render: (r) => r1(r.worked_h) }, { key: 'orders', label: 'Orders', align: 'right' },
              { key: 'downtime_h', label: 'Down h', align: 'right', render: (r) => r1(r.downtime_h) },
              { key: 'utilisation_pct', label: 'Utilisation', align: 'right', render: (r) => pct(r.utilisation_pct) },
              { key: 'cost', label: 'Cost', align: 'right', render: (r) => money(r.cost) }, { key: 'status', label: '', render: (r) => <StatusPill status={r.status} /> }]} />
          </Panel>
        </div>
      )}
    </div>
  );
}

function CompleteForm({ wo, meta, onClose, onSaved }: { wo: Row; meta: AreaMeta; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Row>({ date: today(), labour_h: '', downtime_h: '', findings: '' });
  const [parts, setParts] = useState<Part[]>([]);
  const [run, busy] = useAction(onSaved);
  const set = (k: string) => (x: unknown) => setV({ ...v, [k]: x });
  const setPart = (i: number, k: keyof Part, x: string | number) => setParts(parts.map((p, j) => (j === i ? { ...p, [k]: x } : p)));
  return (
    <Modal title={'Complete ' + wo.wo_no} onClose={onClose} wide footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post('/erp/fem/workorders/' + wo.id + '/complete', { ...v, parts }), 'Work order completed')}>Complete</Button></>}>
      <div className="form-grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        <Field label="Completed on"><TextField size="small" fullWidth type="date" value={v.date} onChange={(e) => set('date')(e.target.value)} inputProps={{ max: today() }} /></Field>
        <Field label="Mechanic hours *"><NumInput value={v.labour_h} onChange={set('labour_h')} min={0} /></Field>
        <Field label="Downtime (h)" hint={wo.kind === 'repair' ? 'empty: the mechanic hours' : undefined}><NumInput value={v.downtime_h} onChange={set('downtime_h')} min={0} /></Field>
        <div style={{ gridColumn: '1 / -1' }}><Field label="Findings *"><TextInput value={v.findings} onChange={set('findings')} /></Field></div>
      </div>
      <h4>Spare parts and consumables <span className="small muted">issued from the store</span></h4>
      <Table className="table" size="small"><TableBody>
        {parts.map((p, i) => (
          <TableRow key={i}>
            <TableCell><RefSelect required value={p.material_id} onChange={(x) => setPart(i, 'material_id', x)} options={meta.options.materials} /></TableCell>
            <TableCell><RefSelect required value={p.warehouse_id} onChange={(x) => setPart(i, 'warehouse_id', x)} options={meta.options.warehouses} /></TableCell>
            <TableCell><NumInput value={p.qty} onChange={(x) => setPart(i, 'qty', x)} placeholder="qty" style={{ width: 90 }} /></TableCell>
            <TableCell><IconButton className="btn" size="small" onClick={() => setParts(parts.filter((_, j) => j !== i))} aria-label="Remove part">×</IconButton></TableCell>
          </TableRow>
        ))}
      </TableBody></Table>
      <Button className="btn" onClick={() => setParts(parts.concat([{ material_id: '', warehouse_id: '', qty: '' }]))}>+ Part</Button>
    </Modal>
  );
}

function WorkOrders({ meta, onMachine }: OnMachine & { meta: AreaMeta | null }) {
  const [done, setDone] = useState<Row | null>(null);
  const [key, setKey] = useState(0);
  const bump = () => setKey(key + 1);
  const [run, busy] = useAction(bump);
  if (!meta) return <Loading />;
  return (
    <Panel>
      <RegisterTab area="fem" reg="workorders" meta={meta} reloadKey={key} actions={(r) => (
        <>
          <Button className="btn" onClick={() => onMachine(r.equipment_id)}>Machine</Button>
          {r.status === 'open' && <Button className="btn" disabled={busy} onClick={() => run(() => post('/erp/fem/workorders/' + r.id + '/start'), 'Work started')}>Start</Button>}
          {['open', 'in_progress'].indexOf(r.status) >= 0 && <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setDone(r)}>Complete</Button>}
          {['open', 'in_progress'].indexOf(r.status) >= 0 && <Button className="btn" disabled={busy} onClick={() => {
            const reason = window.prompt('Why is ' + r.wo_no + ' cancelled?');
            if (reason) run(() => post('/erp/fem/workorders/' + r.id + '/cancel', { reason }), 'Cancelled');
          }}>Cancel</Button>}
        </>
      )} />
      {done && <CompleteForm wo={done} meta={meta} onClose={() => setDone(null)} onSaved={() => { setDone(null); bump(); }} />}
    </Panel>
  );
}

function Acquisitions({ meta, user }: { meta: AreaMeta | null; user: User }) {
  const [key, setKey] = useState(0);
  const [buy, setBuy] = useState<{ r: Row; unit_cost: number | ''; department_id: string } | null>(null);
  const [run, busy] = useAction(() => setKey(key + 1));
  const decides = user.role === 'admin' || (user.role === 'manager' && user.department_level === 1);
  if (!meta) return <Loading />;
  return (
    <Panel>
      {!decides && <div className="reg-note">Requests are approved by the farm management (HQ).</div>}
      <RegisterTab area="fem" reg="acquisitions" meta={meta} reloadKey={key} actions={(r) => (
        <>
          {decides && r.status === 'requested' && <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post('/erp/fem/acquisitions/' + r.id + '/approve'), 'Approved')}>Approve</Button>}
          {decides && r.status === 'requested' && <Button className="btn" disabled={busy} onClick={() => run(() => post('/erp/fem/acquisitions/' + r.id + '/reject'), 'Rejected')}>Reject</Button>}
          {r.status === 'approved' && <Button className="btn" onClick={() => setBuy({ r, unit_cost: r.est_unit_cost, department_id: '' })}>Purchased</Button>}
        </>
      )} />
      {buy && (
        <Modal title={'Purchased · ' + buy.r.request_no} onClose={() => setBuy(null)} footer={<>
          <Button className="btn" onClick={() => setBuy(null)}>Cancel</Button>
          <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post('/erp/fem/acquisitions/' + buy.r.id + '/purchased', { unit_cost: buy.unit_cost, department_id: buy.department_id || null }),
            (x) => 'Registered ' + (x && x.equipment_ids ? x.equipment_ids.length : '') + ' new machines').then(() => setBuy(null))}>Register machines</Button></>}>
          <p>{buy.r.qty} × {buy.r.equipment_type} enter the equipment register at the workshop; the cost is booked in finance.</p>
          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Field label="Unit cost paid"><NumInput value={buy.unit_cost} onChange={(x) => setBuy({ ...buy, unit_cost: x })} /></Field>
            <Field label="Assigned to unit"><RefSelect value={buy.department_id} onChange={(x) => setBuy({ ...buy, department_id: x })} options={meta.options.departments} /></Field>
          </div>
        </Modal>
      )}
    </Panel>
  );
}

export function MachineCard({ id, onClose }: { id: Id | string; onClose: () => void }) {
  const [c, reload] = useApi<MachineCardData>('/erp/fem/equipment/' + id + '/card');
  const [insp, setInsp] = useState<{ result: string; notes: string } | null>(null);
  const [run, busy] = useAction(async () => { setInsp(null); await reload(); });
  return (
    <Modal title={c ? c.designation + ' · ' + c.equipment_no : 'Machine'} onClose={onClose} wide footer={<>
      <Button className="btn" style={{ marginRight: 'auto' }} onClick={() => setInsp({ result: 'pass', notes: '' })}>Technical inspection</Button>
      <Button className="btn" onClick={onClose}>Close</Button></>}>
      {!c ? <Loading /> : (
        <div className="stack">
          <div className="chips">
            <span className="chip">{c.type}</span><span className="chip">{c.manufacturer} {c.model}</span><span className="chip">built {c.year_built || '-'}</span>
            <span className="chip">{Math.round(c.engine_hours).toLocaleString()} engine h</span><span className="chip">{c.department_name}</span>
            <span className="chip">operator {c.operator_name || '-'}</span><span className="chip">{money(c.hourly_cost)} / h</span><StatusPill status={c.status} />
          </div>
          <div className="grid g2">
            <Panel title="Hours worked by month">
              <MonthBars rows={c.usage.map((u) => ({ ...u, label: u.month.slice(2) }))} labelKey="label" series={[{ key: 'hours', label: 'Hours', color: BLUE }]} height={150} unit="h" />
            </Panel>
            <Panel title="Maintenance plan">
              <DataTable rows={c.plans} rowKey={(r) => r.id} empty="No plan" columns={[{ key: 'task', label: 'Task' },
                { key: 'basis', label: 'Every', render: (r) => (r.basis === 'hours' ? r.interval_hours + ' h' : r.interval_days + ' d') },
                { key: 'last_done_on', label: 'Last', render: (r) => d10(r.last_done_on) }, { key: 'due_pct', label: 'Used', align: 'right', render: (r) => pct(r.due_pct) },
                { key: 'state', label: '', render: (r) => <StatusPill status={r.state} /> }]} />
            </Panel>
          </div>
          <div className="grid g2">
            <Panel title="Work orders">
              <DataTable rows={c.work_orders} rowKey={(r) => r.id} empty="None" columns={[{ key: 'wo_no', label: 'WO' }, { key: 'kind', label: 'Kind' },
                { key: 'reported_on', label: 'Reported', render: (r) => d10(r.reported_on) }, { key: 'findings', label: 'Findings', render: (r) => r.findings || r.description },
                { key: 'cost', label: 'Cost', align: 'right', render: (r) => money((r.labour_cost || 0) + (r.parts_cost || 0)) },
                { key: 'status', label: '', render: (r) => <StatusPill status={r.status} /> }]} />
            </Panel>
            <Panel title="Technical inspections">
              <DataTable rows={c.inspections} rowKey={(r) => r.id} empty="None recorded" columns={[{ key: 'inspected_on', label: 'Date', render: (r) => d10(r.inspected_on) },
                { key: 'insp_no', label: 'No' }, { key: 'notes', label: 'Notes', render: (r) => r.notes || '-' }, { key: 'result', label: '', render: (r) => <StatusPill status={r.result} /> }]} />
            </Panel>
          </div>
        </div>
      )}
      {insp && (
        <Modal title="Technical inspection" onClose={() => setInsp(null)} footer={<>
          <Button className="btn" onClick={() => setInsp(null)}>Cancel</Button>
          <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post('/erp/fem/equipment/' + id + '/inspection', insp),
            insp.result === 'fail' ? 'Inspection failed: a repair work order was opened' : 'Inspection recorded')}>Record</Button></>}>
          <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
            <Field label="Result"><Choice value={insp.result} onChange={(x) => setInsp({ ...insp, result: x })} options={[{ value: 'pass', label: 'Pass' },
              { value: 'conditional', label: 'Conditional' }, { value: 'fail', label: 'Fail (opens a repair work order)' }]} /></Field>
            <Field label={'Notes' + (insp.result === 'pass' ? '' : ' *')}><TextInput value={insp.notes} onChange={(x) => setInsp({ ...insp, notes: x })} /></Field>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

function Maintenance({ onMachine }: OnMachine) {
  const [rows, reload] = useApi<DueTask[]>('/erp/fem/maintenance-due');
  const [all, setAll] = useState(false);
  if (!rows) return <Loading />;
  const shown = all ? rows : rows.filter((r) => r.state !== 'ok');
  return (
    <Panel title="Preventive maintenance" extra={<FormControlLabel className="small" control={<Checkbox size="small" checked={all} onChange={(e) => setAll(e.target.checked)} />} label={'show all ' + rows.length + ' tasks'} />}>
      <DueTable rows={shown} onCreated={reload} onMachine={onMachine} maxHeight={620} />
    </Panel>
  );
}

export default function FemPage({ user }: { user: User }) {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [machine, setMachine] = useQueryParam('machine', '');
  const [meta] = useMeta('fem');
  const open = (id: Id) => setMachine(String(id));
  return (
    <div>
      <PageTitle>Farm equipment management</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Overview' }, { key: 'utilisation', label: 'Utilisation' }, { key: 'maintenance', label: 'Maintenance' }, { key: 'reliability', label: 'Reliability' },
        { key: 'workorders', label: 'Work orders' }, { key: 'acquisitions', label: 'Acquisitions' }, { key: 'inspections', label: 'Inspection & draught' }, { key: 'registers', label: 'Registers' }]} active={tab} onChange={setTab} />
      {tab === 'overview' && <><AreaOverview area="fem" /><div className="area-details"><Overview onMachine={open} /></div></>}
      {tab === 'utilisation' && <Utilisation onMachine={open} />}
      {tab === 'maintenance' && <Maintenance onMachine={open} />}
      {tab === 'reliability' && <Reliability />}
      {tab === 'workorders' && <WorkOrders meta={meta} onMachine={open} />}
      {tab === 'acquisitions' && <Acquisitions meta={meta} user={user} />}
      {tab === 'inspections' && <FemInspections meta={meta} />}
      {tab === 'registers' && <Registers area="fem" meta={meta} regs={['equipment', 'log', 'plans', 'animals', 'inspections']}
        extra={{ equipment: { actions: (r) => <Button className="btn" onClick={() => open(r.id)}>Card</Button> } }} />}
      {machine && <MachineCard key={machine} id={machine} onClose={() => setMachine('')} />}
    </div>
  );
}


