// Farming process of one field (MES interface mock-up "Farming Process"): the crop's process steps for the year with
// dates and progress (from the annual plan submitted to ERP and the process norms), the production records of the field
// (orders with workers, machines and materials), the inputs used and the expected / harvested output.
// Permissions: orders or fulfilment.
import React, { useState } from 'react';
import { DataTable, Loading, PageTitle, Panel, StatusPill } from '../server/frontend/src/components/ui';
import { Choice, Kpi, r1, useApi, useQueryParam } from '../server/frontend/src/components/common';
import { YearSelect } from '../server/frontend/src/components/kit';
import { Gantt } from '../server/frontend/src/components/charts';
import { KpiTiles } from '../server/frontend/src/components/AreaOverview';
import { Icon } from '../server/frontend/src/components/icons';
import { FieldOption, ProcessStep, ProcessView } from './types';

function Progress({ v }: { v: number }) {
  return (
    <div className="row" style={{ gap: 6 }} title={v + ' %'}>
      <div className="bar" style={{ flex: 1 }}><span style={{ display: 'block', height: '100%', width: Math.min(100, v) + '%', background: v >= 100 ? '#2f9e6f' : '#2a78d6' }} /></div>
      <span className="small" style={{ width: 38, textAlign: 'right' }}>{v} %</span>
    </div>
  );
}

function StepList({ steps }: { steps: ProcessStep[] }) {
  return (
    <ol className="process-steps">
      {steps.map((s) => (
        <li key={s.seq} className={'step-' + s.status.replace(' ', '_')}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <b>{s.seq}. {s.process}</b>
            <StatusPill status={s.status} />
          </div>
          <div className="small muted">{s.start} – {s.end}{s.equipment_type ? ' · ' + s.equipment_type : ''}{s.material ? ' · ' + s.material : ''}</div>
          <Progress v={s.progress} />
          {s.requirements && <div className="small muted">{s.requirements}</div>}
        </li>
      ))}
    </ol>
  );
}

// the icon of a process step by its kind of work
const STEP_ICONS: Array<[RegExp, string]> = [
  [/harvest|thresh|dry/i, 'package'], [/land|plough|plow|till|harrow|level|puddl/i, 'tractor'], [/seed|sow|plant/i, 'sprout'],
  [/irrig|water|flood/i, 'droplet'], [/fertil|manur|nitrogen|top.?dress/i, 'flask'], [/weed|herbic/i, 'leaf'],
  [/pest|spray|fungic|disease|protect/i, 'alert'], [/survey|monitor|inspect|overwinter/i, 'clipboard']
];
const stepIcon = (name: string): string => { const m = STEP_ICONS.find(([re]) => re.test(name)); return m ? m[1] : 'check'; };

/** the process steps as a chain of chevrons, done steps ticked, the current step highlighted */
function StepChain({ steps }: { steps: ProcessStep[] }) {
  return (
    <ol className="mes-steps" aria-label="Process steps">
      {steps.map((s) => (
        <li key={s.seq} className={s.status.replace(' ', '_')} title={`${s.process}: ${s.start} – ${s.end} · ${s.progress} %`}>
          <span className="st-ico"><Icon name={stepIcon(s.process)} size={18} /></span>
          <span className="st-txt"><b>{s.process}</b><small>{s.status === 'completed' ? '✓ done' : s.status === 'in progress' ? s.progress + ' %' : s.start.slice(5)}</small></span>
        </li>
      ))}
    </ol>
  );
}

const KIND = { completed: 'actual', 'in progress': 'plan', planned: 'grow' } as Record<string, string>;

export default function ProcessPage() {
  const [fieldParam, setFieldId] = useQueryParam('field', '');
  const [year, setYear] = useState(new Date().getFullYear());
  const [fields] = useApi<FieldOption[]>('/mes/process/fields');
  // without a chosen field: the field with the most production orders this year
  const busiest = fields && fields.length ? fields.reduce((a, f) => (Number(f.orders) > Number(a.orders) ? f : a)) : null;
  const fieldId = fieldParam || (busiest ? String(busiest.id) : '');
  const [d] = useApi<ProcessView>(fieldId ? '/mes/process?field_id=' + fieldId + '&year=' + year : null);
  const options = (fields || []).map((f) => ({ value: f.id, label: f.soil_no + ' ' + f.name + ' (' + f.crop + ')', grp: f.crop }));
  return (
    <div>
      <PageTitle right={<span className="row">
        <Choice value={fieldId} onChange={setFieldId} options={options} aria-label="Field" />
        <YearSelect value={year} onChange={setYear} />
      </span>}>Farming process</PageTitle>
      {!d ? <Loading /> : <>
        <StepChain steps={d.steps} />
        <KpiTiles icons={['map', 'trend', 'sprout', 'package']} kpis={[
          { key: 'field', label: 'Field', value: 0, text: d.field.soil_no, sub: d.field.cultivar_name + ' · ' + r1(d.field.area_ha) + ' ha · grade ' + d.field.grade },
          { key: 'progress', label: 'Process progress', value: d.progress, unit: '%', sub: d.completed_steps + ' of ' + d.steps.length + ' steps completed' },
          { key: 'yield', label: 'Expected yield', value: Number(r1(d.output.est_t)), unit: 't', sub: d.output.est_t_ha + ' t/ha · ' + d.output.est_basis },
          { key: 'harvest', label: 'Harvested', value: Number(r1(d.output.harvested_t)), unit: 't', sub: d.output.last_harvest ? 'last on ' + d.output.last_harvest : 'none in ' + d.year }
        ]} />
        <div className="erp-row">
          <Panel title={'Process steps ' + d.year} className="erp-card" extra={<span className="small muted">{d.field.department_name}</span>}>
            <StepList steps={d.steps} />
            <p className="small muted">Dates come from the annual plan submitted to ERP, or from the process norms where the plan has none. Progress is the
              executed area of the work team where it was recorded, otherwise the share of the step's period that has passed.</p>
          </Panel>
          <div className="span2 mes-stack">
            <Panel title="Process schedule" className="erp-card">
              {d.steps.length ? <Gantt from={d.steps.reduce((m, s) => (s.start < m ? s.start : m), d.steps[0].start)} to={d.steps.reduce((m, s) => (s.end > m ? s.end : m), d.steps[0].end)}
                rows={d.steps.map((s) => ({ label: s.seq + '. ' + s.process, bars: [{ from: s.start, to: s.end, label: s.progress + ' %', kind: KIND[s.status] || 'plan' }] }))} />
                : <div className="chart-empty">No process steps</div>}
            </Panel>
            <Panel title="Production records" className="erp-card">
              <DataTable rows={d.records} maxHeight={460} empty={'No production orders for this field in ' + d.year} columns={[
                { key: 'order_date', label: 'Date' },
                { key: 'order_no', label: 'Order' },
                { key: 'process', label: 'Work' },
                { key: 'workers', label: 'Workers', align: 'right' },
                { key: 'labor_h', label: 'Labour h', align: 'right', render: (o) => r1(o.labor_h) },
                { key: 'machines', label: 'Machines', render: (o) => o.machines || '-' },
                { key: 'actual_qty', label: 'Done', align: 'right', render: (o) => (o.actual_qty === null ? '-' : r1(o.actual_qty) + ' / ' + r1(o.planned_qty) + ' ' + (o.unit || '')) },
                { key: 'status', label: 'Status', render: (o) => <StatusPill status={o.status} /> }]} />
            </Panel>
            <Panel title="Process input usage" className="erp-card">
              <div className="grid g3">
                <Kpi label="Labour" value={r1(d.inputs.labor_h)} unit="h" />
                <Kpi label="Machinery" value={r1(d.inputs.machine_h)} unit="h" />
                <Kpi label="Water" value={d.inputs.water_m3 === null ? '-' : Math.round(d.inputs.water_m3).toLocaleString()} unit="m³" />
              </div>
              {d.inputs.materials.length > 0 && <DataTable rows={d.inputs.materials} columns={[
                { key: 'material', label: 'Material' },
                { key: 'qty', label: 'Quantity', align: 'right', render: (m) => r1(m.qty) + ' ' + m.unit }]} />}
            </Panel>
          </div>
        </div>
      </>}
    </div>
  );
}
