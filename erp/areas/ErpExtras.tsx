// ERP views added from the SRS gap review (smartfarm.pdf): social insurance and welfare (labour protection, living
// conditions, social security), draught animals and the equipment inspection committee, and the distribution of the
// harvest (state delivery, seed and feed reserves, members' share in kind, expanded reproduction). Every figure comes
// from the registers below: nothing is estimated.
import React, { useState } from 'react';
import { DataTable, Loading, Panel, StatusPill } from '../../server/frontend/src/components/ui';
import { Kpi, money, r1, useApi } from '../../server/frontend/src/components/common';
import { AreaMeta, BLUE, GREEN, HBars, RegisterTab, YearSelect, d10, pct } from '../../server/frontend/src/components/kit';

const label = (k: string): string => {
  const s = k.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const t3 = (v: number): string => (Math.round(v * 1000) / 1000).toLocaleString();

// ------------------------------------------------------------------ HR: social insurance and welfare
interface Scheme { scheme: string; covered: number; uncovered: number; pct: number; employee_share: number; farm_share: number }
interface Welfare { category: string; measures: number; people: number; amount: number; provided: number }
interface WelfareData {
  year: number; active: number; schemes: Scheme[]; welfare: Welfare[]; monthly: { employee: number; farm: number };
  uninsured: { id: number; employee_no: string; full_name: string; department_name: string | null }[];
}

export function HrWelfare({ meta, onEmployee }: { meta: AreaMeta | null; onEmployee: (id: number) => void }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const [d, reload] = useApi<WelfareData>('/erp/hr/welfare?year=' + year);
  if (!d || !meta) return <Loading />;
  const pension = d.schemes.find((s) => s.scheme === 'pension');
  const spent = d.welfare.reduce((a, w) => a + w.amount, 0);
  const people = d.welfare.reduce((a, w) => a + w.people, 0);
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label="Active employees" value={d.active} sub={d.uninsured.length + ' without any insurance'} tone={d.uninsured.length ? 'bad' : undefined} />
        <Kpi label="Pension cover" value={pct(pension ? pension.pct : 0)} sub={(pension ? pension.covered : 0) + ' insured'} />
        <Kpi label="Contributions / month" value={money(d.monthly.employee + d.monthly.farm)} sub={'farm ' + money(d.monthly.farm) + ' · staff ' + money(d.monthly.employee)} />
        <Kpi label={'Welfare ' + d.year} value={money(spent)} sub={people + ' beneficiaries'} />
      </div>
      <div className="grid g2">
        <Panel title="Social insurance coverage" extra={<span className="muted">share of active employees</span>}>
          <HBars rows={d.schemes.map((s) => ({ ...s, label: label(s.scheme) }))} labelKey="label" valueKey="covered" max={Math.max(1, d.active)}
            fmtV={(v) => v + ' / ' + d.active} color={BLUE} />
        </Panel>
        <Panel title="Welfare and living conditions" extra={<YearSelect value={year} onChange={setYear} />}>
          {spent || people
            ? <HBars rows={d.welfare.filter((w) => w.measures).map((w) => ({ ...w, label: label(w.category) }))} labelKey="label" valueKey="amount" color={GREEN} fmtV={(v) => money(v)} />
            : <div className="muted">No welfare measures recorded for {d.year}.</div>}
        </Panel>
      </div>
      {d.uninsured.length > 0 && (
        <Panel title={'Active employees without insurance (' + d.uninsured.length + ')'}>
          <DataTable rows={d.uninsured} maxHeight={220} onRowClick={(r: any) => onEmployee(r.id)} columns={[
            { key: 'employee_no', label: 'No.' }, { key: 'full_name', label: 'Employee' }, { key: 'department_name', label: 'Unit', render: (r: any) => r.department_name || '-' }]} />
        </Panel>
      )}
      <Panel title="Social insurance register"><RegisterTab area="hr" reg="insurance" meta={meta} onChanged={reload} /></Panel>
      <Panel title="Welfare register"><RegisterTab area="hr" reg="welfare" meta={meta} onChanged={reload} /></Panel>
    </div>
  );
}

// ------------------------------------------------------------------ FEM: inspection committee and draught animals
interface Due { id: number; insp_no: string; scope: string; result: string; insp_date: string; next_due: string; days: number;
  designation: string | null; equipment_no: string | null; tag_no: string | null; species: string | null }

export function FemInspections({ meta }: { meta: AreaMeta | null }) {
  const [due, reload] = useApi<Due[]>('/erp/fem/inspections-due');
  if (!meta || !due) return <Loading />;
  const overdue = due.filter((x) => x.days < 0).length;
  return (
    <div className="stack">
      <Panel title="Inspections due within 30 days" extra={overdue ? <b style={{ color: 'var(--bad)' }}>{overdue} overdue</b> : null}>
        {due.length === 0 ? <div className="muted">No inspection falls due in the next 30 days.</div> : (
          <DataTable rows={due} maxHeight={240} columns={[
            { key: 'next_due', label: 'Due', render: (r: Due) => d10(r.next_due) },
            { key: 'days', label: 'Days', align: 'right', render: (r: Due) => (r.days < 0 ? <b style={{ color: 'var(--bad)' }}>{r.days}</b> : String(r.days)) },
            { key: 'scope', label: 'Scope', render: (r: Due) => label(r.scope) },
            { key: 'item', label: 'Item', render: (r: Due) => (r.designation ? r.designation + ' · ' + r.equipment_no : r.tag_no ? r.tag_no + ' · ' + r.species : '-') },
            { key: 'insp_no', label: 'Last inspection', render: (r: Due) => r.insp_no + ' (' + d10(r.insp_date) + ')' },
            { key: 'result', label: 'Result', render: (r: Due) => <StatusPill status={r.result} /> }]} />
        )}
      </Panel>
      <Panel title="Inspection committee"><RegisterTab area="fem" reg="inspections" meta={meta} onChanged={reload} /></Panel>
      <Panel title="Draught animals and implements"><RegisterTab area="fem" reg="animals" meta={meta} /></Panel>
    </div>
  );
}

// ------------------------------------------------------------------ PM: distribution of the harvest
interface CropBal { crop: string; area_ha: number; harvested_t: number; distributed_t: number; remaining_t: number; pct: number; by: Record<string, number> }
interface DistData { year: number; categories: string[]; crops: CropBal[]; households: { household_id: number; household_no: string; head_name: string; qty_t: number }[] }

export function PmDistribution({ meta }: { meta: AreaMeta | null }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const [d, reload] = useApi<DistData>('/erp/pm/distribution?year=' + year);
  if (!meta || !d) return <Loading />;
  return (
    <div className="stack">
      <Panel title={'Harvest balance ' + d.year} extra={<YearSelect value={year} onChange={setYear} />}>
        {d.crops.length === 0 ? <div className="muted">No accepted harvest weighed in {d.year}.</div> : (
          <DataTable rows={d.crops} rowKey={(r: CropBal) => r.crop} columns={[
            { key: 'crop', label: 'Crop', render: (r: CropBal) => label(r.crop) },
            { key: 'area_ha', label: 'Harvested ha', align: 'right', render: (r: CropBal) => r1(r.area_ha) },
            { key: 'harvested_t', label: 'Net harvest t', align: 'right', render: (r: CropBal) => t3(r.harvested_t) },
            ...d.categories.map((c) => ({ key: c, label: label(c), align: 'right' as const, render: (r: CropBal) => (r.by[c] ? t3(r.by[c]) : '-') })),
            { key: 'remaining_t', label: 'Undistributed t', align: 'right', render: (r: CropBal) => <b>{t3(r.remaining_t)}</b> },
            { key: 'pct', label: 'Distributed', align: 'right', render: (r: CropBal) => pct(r.pct) }]} />
        )}
      </Panel>
      {d.households.length > 0 && (
        <Panel title="Members' share in kind by household">
          <HBars rows={d.households.map((x) => ({ ...x, label: x.household_no + ' · ' + x.head_name }))} labelKey="label" valueKey="qty_t" unit="t" fmtV={t3} />
        </Panel>
      )}
      <Panel title="Distribution register"><RegisterTab area="pm" reg="distributions" meta={meta} onChanged={reload} defaults={{ harvest_year: year }} /></Panel>
    </div>
  );
}
