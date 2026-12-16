// Tabbed view of plan variants: calendar, labour & equipment, materials, economic efficiency, and the
// submission (annual -> ERP) or approval buttons.
// The submission / approval buttons are Material UI buttons.
import React, { ReactElement, useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import Button from '@mui/material/Button';
import { post } from '../api';
import PlanCalendar, { PlanTask } from './PlanCalendar';
import { DataTable, Panel, StatusPill, TabDef, Tabs, fmt, notify, notifyError, SERIES } from './ui';

/** a resource line of a plan: labour, equipment or material for one process */
interface PlanResource { resource_type: 'labor' | 'equipment' | 'material' | string; process: string; name: string; unit: string; quantity: number; cost: number }
/** one plan variant as /api/plans/* returns it */
export interface PlanVariant {
  id: number; variant_no: number; variant_name: string; status: string; status_at?: string | null; status_by_name?: string | null;
  department_name?: string; period_start: string; period_end: string; tasks: PlanTask[]; resources: PlanResource[];
  mech_ratio: number; expected_cost: number; expected_revenue: number; expected_yield_t: number; efficiency: number;
  cost_breakdown: { labor: number; equipment: number; material: number };
}
/** a plan level's answer: the variants and what the user may do with them */
export interface PlanViewData { plans?: PlanVariant[]; can_submit?: boolean; can_approve?: boolean }
interface LaborRow { process: string; labor: number; equipment: PlanResource[] }
interface MaterialRow { name: string; unit: string; quantity: number; cost: number; processes: string[] }

function laborEquipmentRows(plan: PlanVariant): LaborRow[] {
  const map = new Map<string, LaborRow>();
  plan.resources.forEach((r) => {
    if (r.resource_type === 'material') return;
    const row = map.get(r.process) || { process: r.process, labor: 0, equipment: [] };
    if (r.resource_type === 'labor') row.labor += r.quantity;
    else row.equipment.push(r);
    map.set(r.process, row);
  });
  return Array.from(map.values());
}

function materialRows(plan: PlanVariant): MaterialRow[] {
  const map = new Map<string, MaterialRow>();
  plan.resources.filter((r) => r.resource_type === 'material').forEach((r) => {
    const k = r.name + '|' + r.unit;
    const row = map.get(k) || { name: r.name, unit: r.unit, quantity: 0, cost: 0, processes: [] };
    row.quantity += r.quantity;
    row.cost += r.cost;
    if (row.processes.indexOf(r.process) < 0) row.processes.push(r.process);
    map.set(k, row);
  });
  return Array.from(map.values());
}

function LaborEquipment({ plan }: { plan: PlanVariant }): ReactElement {
  const rows = laborEquipmentRows(plan);
  const labor = rows.reduce((a, r) => a + r.labor, 0);
  return (
    <>
      <DataTable<LaborRow> rowKey={(r) => r.process} rows={rows} maxHeight={300} columns={[
        { key: 'process', label: 'Process' },
        { key: 'labor', label: 'Labour (man-day)', align: 'right', render: (r) => fmt(r.labor, 1) },
        { key: 'eq', label: 'Equipment', render: (r) => r.equipment.map((e) => e.name).join(', ') || '-' },
        { key: 'h', label: 'Machine hours', align: 'right', render: (r) => fmt(r.equipment.reduce((a, e) => a + e.quantity, 0), 1) }
      ]} />
      <div className="row small muted" style={{ marginTop: 6 }}>
        Total labour {fmt(labor, 1)} man-day · Mechanisation ratio {Math.round(plan.mech_ratio * 100)}%
      </div>
    </>
  );
}

function Materials({ plan }: { plan: PlanVariant }): ReactElement {
  return (
    <DataTable<MaterialRow> rowKey={(r) => r.name + r.unit} rows={materialRows(plan)} maxHeight={300} columns={[
      { key: 'name', label: 'Material' },
      { key: 'quantity', label: 'Quantity', align: 'right', render: (r) => fmt(r.quantity, 1) },
      { key: 'unit', label: 'Unit' },
      { key: 'cost', label: 'Cost', align: 'right', render: (r) => fmt(r.cost, 0) }
    ]} />
  );
}

function Economics({ plans, current }: { plans: PlanVariant[]; current: PlanVariant }): ReactElement {
  const data = plans.map((p) => ({
    name: 'V' + p.variant_no, Labour: Math.round(p.cost_breakdown.labor), Equipment: Math.round(p.cost_breakdown.equipment),
    Materials: Math.round(p.cost_breakdown.material), Revenue: Math.round(p.expected_revenue), Efficiency: p.efficiency
  }));
  return (
    <div>
      <ResponsiveContainer width="100%" height={240}>
        <ComposedChart data={data} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
          <CartesianGrid stroke="#e3e8e4" vertical={false} />
          <XAxis dataKey="name" />
          <YAxis yAxisId="c" tickFormatter={(v: number) => (v / 1000).toFixed(0) + 'k'} />
          <YAxis yAxisId="e" orientation="right" domain={[0, 'auto']} />
          <Tooltip formatter={(v: number | string, n: string) => (n === 'Efficiency' ? v : v.toLocaleString())} />
          <Legend />
          <Bar yAxisId="c" dataKey="Labour" stackId="c" fill={SERIES[0]} />
          <Bar yAxisId="c" dataKey="Equipment" stackId="c" fill={SERIES[1]} />
          <Bar yAxisId="c" dataKey="Materials" stackId="c" fill={SERIES[2]} />
          <Bar yAxisId="c" dataKey="Revenue" fill={SERIES[4]} />
          <Line yAxisId="e" dataKey="Efficiency" stroke={SERIES[3]} strokeWidth={2} dot={{ r: 4 }} />
        </ComposedChart>
      </ResponsiveContainer>
      <div className="small muted">Selected: {current.variant_name} — revenue / cost = {current.efficiency}</div>
    </div>
  );
}

function Summary({ plan }: { plan: PlanVariant }): ReactElement {
  const data = [
    { name: 'Labour', v: Math.round(plan.cost_breakdown.labor) },
    { name: 'Equipment', v: Math.round(plan.cost_breakdown.equipment) },
    { name: 'Materials', v: Math.round(plan.cost_breakdown.material) }
  ];
  return (
    <div className="grid g2">
      <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="kpi"><span className="v">{fmt(plan.expected_yield_t, 0)} t</span><span className="l">Expected seed yield</span></div>
        <div className="kpi"><span className="v">{fmt(plan.expected_cost, 0)}</span><span className="l">Expected cost</span></div>
        <div className="kpi"><span className="v">{fmt(plan.expected_revenue, 0)}</span><span className="l">Expected revenue</span></div>
        <div className="kpi"><span className="v">{plan.efficiency}</span><span className="l">Economic efficiency</span></div>
      </div>
      <ResponsiveContainer width="100%" height={150}>
        <BarChart data={data} layout="vertical" margin={{ left: 20 }}>
          <XAxis type="number" hide />
          <YAxis type="category" dataKey="name" width={80} />
          <Tooltip formatter={(v: number | string) => v.toLocaleString()} />
          <Bar dataKey="v" name="Cost" fill={SERIES[0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// layout: the plan level (annual, monthly, fifteen, five)
export default function PlanView({ data, layout, onReload }: { data: PlanViewData; layout: string; onReload: () => void }): ReactElement | null {
  const plans = useMemo(() => data.plans || [], [data.plans]);
  // tab keys are the plan ids as text
  const preferred = useMemo(() => {
    const a = plans.find((p) => p.status === 'approved' || p.status === 'submitted');
    return a ? String(a.id) : plans[0] ? String(plans[0].id) : '';
  }, [plans]);
  const [active, setActive] = useState(preferred);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!plans.some((p) => String(p.id) === active)) setActive(preferred); }, [plans, active, preferred]);
  const plan = plans.find((p) => String(p.id) === active);
  if (!plan) return null;

  const isAnnual = layout === 'annual';
  const canAct = isAnnual ? data.can_submit : data.can_approve;
  async function act(path: string) {
    if (!plan) return;
    setBusy(true);
    try {
      const r = await post<{ message: string }>('/plans/' + plan.id + path);
      notify(r.message, r.message && r.message.indexOf('Warning') >= 0 ? 'warning' : 'success');
      onReload();
    } catch (e) { notifyError(e); } finally { setBusy(false); }
  }

  let action: ReactElement;
  if (isAnnual) {
    action = plan.status === 'submitted'
      ? <Button className="btn btn-danger" color="error" disabled={!canAct || busy} onClick={() => act('/cancel-submit')}>Cancel submission</Button>
      : <Button className="btn btn-primary" variant="contained" color="primary" disabled={!canAct || busy} onClick={() => act('/submit')}>Submit to ERP</Button>;
  } else {
    action = plan.status === 'approved'
      ? <Button className="btn btn-danger" color="error" disabled={!canAct || busy} onClick={() => act('/cancel-approval')}>Cancel approval</Button>
      : <Button className="btn btn-primary" variant="contained" color="primary" disabled={!canAct || busy} onClick={() => act('/approve')}>Approve</Button>;
  }

  const tabs: TabDef[] = plans.map((p) => ({ key: String(p.id), label: p.variant_name, badge: p.status !== 'draft' ? (p.status === 'submitted' ? 'submitted' : 'approved') : null }));
  const calendar = (
    <Panel title="Production plan (calendar)" extra={<span className="small muted">{plan.period_start} .. {plan.period_end}</span>}>
      <PlanCalendar start={plan.period_start} end={plan.period_end} tasks={plan.tasks} />
    </Panel>
  );
  const labor = <Panel title={layout === 'annual' || layout === 'monthly' ? 'Required labour and equipment' : 'Required manpower and equipment per process'}><LaborEquipment plan={plan} /></Panel>;
  const materials = <Panel title="Required materials"><Materials plan={plan} /></Panel>;

  let body: ReactElement;
  if (layout === 'fifteen') {
    body = (
      <div className="grid g2">
        {calendar}
        {materials}
        <div className="span2">{labor}</div>
      </div>
    );
  } else {
    body = (
      <div className="grid g2">
        {calendar}
        {materials}
        {labor}
        {layout === 'monthly'
          ? <Panel title="Economic efficiency of the variants"><Economics plans={plans} current={plan} /></Panel>
          : <Panel title="Plan summary"><Summary plan={plan} /></Panel>}
      </div>
    );
  }

  return (
    <div>
      <Tabs tabs={tabs} active={active} onChange={setActive} />
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <div className="row small">
          <StatusPill status={plan.status} />
          {plan.status_at && <span className="muted">{plan.status} by {plan.status_by_name || '-'} at {plan.status_at}</span>}
          <span className="muted">Department: {plan.department_name}</span>
          <span className="muted">Mechanisation {Math.round(plan.mech_ratio * 100)}% · cost {fmt(plan.expected_cost, 0)} · efficiency {plan.efficiency}</span>
        </div>
        <div className="row">
          {!canAct && <span className="small muted">{isAnnual ? 'Submission' : 'Approval'} requires higher authority</span>}
          {action}
        </div>
      </div>
      {body}
    </div>
  );
}
