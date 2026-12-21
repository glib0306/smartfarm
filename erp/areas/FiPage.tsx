// ERP finance (SRS 3.12, FI-001 .. FI-012): budgets against actuals by category and month, the cash book (filled by
// sales, purchases, remuneration, repairs and the other areas; manual entries for the rest), funding, production cost
// per crop and per tonne against the plan, stock valuation and the closing of a year (settlement).
import React, { useState } from 'react';
import TextField from '@mui/material/TextField';
import Button from '@mui/material/Button';
import { post } from '../../server/frontend/src/api';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../../server/frontend/src/components/ui';
import { Choice, Field, Kpi, NumInput, TextInput, money, r1, useApi, useQueryParam } from '../../server/frontend/src/components/common';
import { AreaMeta, BLUE, HBars, MonthBars, ORANGE, RefSelect, RegisterTab, Registers, Row, YearSelect, d10, pct, today, useAction, useMeta } from '../../server/frontend/src/components/kit';
import { CategoryLine, CropCost, FiCosts, FiOverview, FiValuation, Settlement as SettlementData } from './types';
import AreaOverview from '../AreaOverview';
import { FinanceIndicators } from './Analytics';

const INCOME = ['seed_sales', 'grain_sales', 'product_sales', 'subsidy', 'services', 'other_income'];
const EXPENSE = ['labour', 'procurement', 'machinery', 'maintenance', 'water_power', 'research', 'overhead', 'tax', 'other_expense'];
const label = (c: string): string => c.replace(/_/g, ' ');

function CategoryTable({ rows }: { rows: CategoryLine[] }) {
  return (
    <DataTable rows={rows} rowKey={(r) => r.kind + r.category} columns={[{ key: 'kind', label: 'Kind', render: (r) => <StatusPill status={r.kind} /> },
      { key: 'category', label: 'Category', render: (r) => label(r.category) }, { key: 'budget', label: 'Budget', align: 'right', render: (r) => money(r.budget) },
      { key: 'actual', label: 'Actual', align: 'right', render: (r) => money(r.actual) },
      { key: 'used_pct', label: 'Of budget', align: 'right', render: (r) => <span className={r.kind === 'expense' && (r.used_pct || 0) > 100 ? 'text-bad' : ''}>{pct(r.used_pct)}</span> },
      { key: 'bar', label: '', render: (r) => (r.budget ? <div className="bar" style={{ width: 120, height: 8 }}><span style={{ width: Math.min(100, r.used_pct || 0) + '%',
        background: r.kind === 'expense' && (r.used_pct || 0) > 100 ? ORANGE : BLUE }} /></div> : null) }]} />
  );
}

function CropCosts({ crops }: { crops: CropCost[] }) {
  return (
    <DataTable rows={crops} rowKey={(r) => r.crop} columns={[{ key: 'crop', label: 'Crop' },
      { key: 'harvested', label: 'Harvested', align: 'right', render: (r) => r1(r.harvested_t) + ' t from ' + r1(r.harvested_ha) + ' ha' },
      { key: 'planned', label: 'Planned cost', align: 'right', render: (r) => money(r.planned ? r.planned.total : null) },
      { key: 'actual', label: 'Actual cost', align: 'right', render: (r) => money(r.actual ? r.actual.total : null) },
      { key: 'variance', label: 'Variance', align: 'right', render: (r) => <span className={r.variance > 0 ? 'text-bad' : ''}>{r.variance > 0 ? '+' : ''}{money(r.variance)}</span> },
      { key: 'planned_cost_per_t', label: 'Plan / t', align: 'right', render: (r) => money(r.planned_cost_per_t) },
      { key: 'actual_cost_per_t', label: 'Actual / t', align: 'right', render: (r) => <b>{money(r.actual_cost_per_t)}</b> }]} />
  );
}

function Overview({ year }: { year: number }) {
  const [o] = useApi<FiOverview>('/erp/fi/overview?year=' + year);
  if (!o) return <Loading />;
  const k = o.kpi;
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label={'Income ' + o.year} value={money(k.income)} />
        <Kpi label="Expense" value={money(k.expense)} />
        <Kpi label="Cash result" value={money(k.result)} tone={k.result >= 0 ? 'good' : 'bad'} />
        <Kpi label="Expense budget used" value={r1(k.budget_used_pct)} unit="%" sub={'of ' + money(k.budget_expense)} tone={k.budget_used_pct > 100 ? 'bad' : undefined} />
        <Kpi label="Crop production cost" value={money(k.production_cost)} sub={money(k.planned_cost) + ' planned · ' + money(k.other_cost) + ' other sectors'}
          tone={k.production_cost > k.planned_cost ? 'bad' : 'good'} />
      </div>
      <Panel title={'Income and expense by month ' + o.year}>
        <MonthBars rows={o.months} series={[{ key: 'income', label: 'Income', color: BLUE }, { key: 'expense', label: 'Expense', color: ORANGE }]} fmtV={money} height={210} />
      </Panel>
      <Panel title="Production cost per crop"><CropCosts crops={o.crops} /></Panel>
      <div className="grid g-side-r">
        <Panel title="Budget against actual"><CategoryTable rows={o.categories} /></Panel>
        <div className="stack">
          <Panel title="Latest entries">
            <DataTable rows={o.recent} rowKey={(r) => r.id} columns={[{ key: 'tx_date', label: 'Date', render: (r) => d10(r.tx_date) }, { key: 'category', label: 'Category', render: (r) => label(r.category) },
              { key: 'amount', label: 'Amount', align: 'right', render: (r) => <span className={r.kind === 'expense' ? 'text-bad' : ''}>{r.kind === 'expense' ? '−' : ''}{money(r.amount)}</span> }]} />
          </Panel>
          <Panel title="Settled years">
            <DataTable rows={o.settled} rowKey={(r) => r.year} empty="None" columns={[{ key: 'year', label: 'Year' }, { key: 'cash_result', label: 'Result', align: 'right', render: (r) => money(r.cash_result) },
              { key: 'closed_at', label: 'Closed', render: (r) => d10(r.closed_at) }]} />
          </Panel>
        </div>
      </div>
    </div>
  );
}

function Costs({ year }: { year: number }) {
  const [c] = useApi<FiCosts>('/erp/fi/costs?year=' + year);
  if (!c) return <Loading />;
  const rows = (['labour', 'machinery', 'material'] as const).map((k) => ({ k, label: k, actual: c.actual[k], planned: c.planned ? c.planned[k] : 0 }));
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label="Actual production cost" value={money(c.actual.total)} sub={c.actual.from + ' – ' + c.actual.to} />
        <Kpi label="Planned" value={money(c.planned ? c.planned.total : null)} sub={c.planned ? 'plan ' + c.planned.plan_no + ' v' + c.planned.version : 'no approved plan'} />
        <Kpi label="Labour hours" value={Math.round(c.actual.hours.labour).toLocaleString()} unit="h" sub={'point value ' + c.actual.point_value} />
        <Kpi label="Machine hours" value={Math.round(c.actual.hours.machine).toLocaleString()} unit="h" />
        <Kpi label="Of which repairs" value={money(c.actual.repairs)} />
      </div>
      <div className="grid g2">
        <Panel title="Cost elements: actual against plan">
          <MonthBars rows={rows} labelKey="label" series={[{ key: 'planned', label: 'Planned', color: BLUE }, { key: 'actual', label: 'Actual', color: ORANGE }]} fmtV={money} height={200} />
        </Panel>
        <Panel title="Actual cost by crop">
          <DataTable rows={c.actual.by_crop} rowKey={(r) => r.crop} columns={[{ key: 'crop', label: 'Crop' }, { key: 'labour', label: 'Labour', align: 'right', render: (r) => money(r.labour) },
            { key: 'machinery', label: 'Machinery', align: 'right', render: (r) => money(r.machinery) }, { key: 'material', label: 'Material', align: 'right', render: (r) => money(r.material) },
            { key: 'total', label: 'Total', align: 'right', render: (r) => <b>{money(r.total)}</b> }]} />
          <div className="small muted">"other" is the work of the livestock, fruit and service units.</div>
        </Panel>
      </div>
      <Panel title="Unit cost per tonne"><CropCosts crops={c.crops} /></Panel>
      {c.planned && (
        <Panel title="Planned cost by crop">
          <DataTable rows={c.planned.by_crop} rowKey={(r) => r.crop} columns={[{ key: 'crop', label: 'Crop' }, { key: 'area_ha', label: 'ha', align: 'right', render: (r) => r1(r.area_ha) },
            { key: 'production_t', label: 'Production t', align: 'right', render: (r) => r1(r.production_t) }, { key: 'labour', label: 'Labour', align: 'right', render: (r) => money(r.labour) },
            { key: 'machinery', label: 'Machinery', align: 'right', render: (r) => money(r.machinery) }, { key: 'material', label: 'Material', align: 'right', render: (r) => money(r.material) },
            { key: 'total', label: 'Total', align: 'right', render: (r) => money(r.total) }, { key: 'cost_per_ha', label: 'per ha', align: 'right', render: (r) => money(r.cost_per_ha) },
            { key: 'cost_per_t', label: 'per t', align: 'right', render: (r) => money(r.cost_per_t) }]} />
        </Panel>
      )}
    </div>
  );
}

function Valuation() {
  const [v] = useApi<FiValuation>('/erp/fi/valuation');
  if (!v) return <Loading />;
  return (
    <div className="grid g-side">
      <Panel title="Stock value by category">
        <div className="kpi-row"><Kpi label="Stock value" value={money(v.total)} /></div>
        <HBars rows={v.by_category} labelKey="category" valueKey="value" fmtV={money} />
      </Panel>
      <Panel title="Valuation by item">
        <DataTable rows={v.rows} rowKey={(r) => r.material_id + r.warehouse_code} maxHeight={600} columns={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Item' },
          { key: 'warehouse_code', label: 'Store' }, { key: 'qty', label: 'Qty', align: 'right', render: (r) => r1(r.qty) + ' ' + r.unit },
          { key: 'price', label: 'Price', align: 'right', render: (r) => r1(r.price) }, { key: 'basis', label: 'Basis' },
          { key: 'value', label: 'Value', align: 'right', render: (r) => money(r.value) }]} />
      </Panel>
    </div>
  );
}

function EntryForm({ meta, onClose, onSaved }: { meta: AreaMeta; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Row>({ kind: 'expense', category: 'overhead', date: today(), amount: '', description: '' });
  const [run, busy] = useAction(onSaved);
  const set = (k: string) => (x: unknown) => setV({ ...v, [k]: x });
  const cats = v.kind === 'income' ? INCOME : EXPENSE;
  return (
    <Modal title="Cash book entry" onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post('/erp/fi/transactions', v), (r) => 'Booked ' + (r && r.tx_no ? r.tx_no : ''))}>Book</Button></>}>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Kind"><Choice value={v.kind} onChange={(x) => setV({ ...v, kind: x, category: x === 'income' ? 'other_income' : 'overhead' })}
          options={[{ value: 'income', label: 'Income' }, { value: 'expense', label: 'Expense' }]} /></Field>
        <Field label="Category"><Choice value={v.category} onChange={set('category')} options={cats.map((c) => ({ value: c, label: label(c) }))} /></Field>
        <Field label="Date"><TextField size="small" fullWidth type="date" value={v.date} onChange={(e) => set('date')(e.target.value)} inputProps={{ max: today() }} /></Field>
        <Field label="Amount *"><NumInput value={v.amount} onChange={set('amount')} min={0} /></Field>
        <Field label="Unit"><RefSelect value={v.department_id} onChange={set('department_id')} options={meta.options.departments} /></Field>
        <Field label="Counterparty"><TextInput value={v.counterparty} onChange={set('counterparty')} /></Field>
        <div style={{ gridColumn: '1 / -1' }}><Field label="Description *"><TextInput value={v.description} onChange={set('description')} /></Field></div>
      </div>
      <p className="small muted">Sales, purchases, remuneration, repairs and funding are booked by their own areas; enter here only what has no other source.</p>
    </Modal>
  );
}

function Settlement({ onChanged }: { onChanged: () => void }) {
  const [year, setYear] = useState(new Date().getFullYear() - 1);
  const [p, reload] = useApi<SettlementData>('/erp/fi/settlement/' + year);
  const [notes, setNotes] = useState('');
  const [run, busy] = useAction(async () => { await reload(); onChanged(); });
  return (
    <div className="stack">
      <div className="reg-toolbar"><YearSelect value={year} onChange={setYear} from={-4} to={0} /></div>
      {!p ? <Loading /> : (
        <Panel title={'Settlement ' + year} extra={p.closed ? <StatusPill status="closed" /> : <StatusPill status="open" />}>
          <div className="kpi-row">
            <Kpi label="Income" value={money(p.income)} /><Kpi label="Expense" value={money(p.expense)} />
            <Kpi label="Cash result" value={money(p.cash_result)} tone={p.cash_result >= 0 ? 'good' : 'bad'} />
            <Kpi label="Production cost" value={money(p.production_cost)} sub={'labour ' + money(p.labour_cost) + ' · machinery ' + money(p.machinery_cost) + ' · material ' + money(p.material_cost)} />
            <Kpi label="Stock value" value={money(p.stock_value)} />
          </div>
          {p.closed ? (
            <div className="info-box">Closed by {p.closed_by_name} on {d10(p.closed_at)}. {p.notes}<br />Budgets, cash book entries and remuneration of {year} can no longer change.</div>
          ) : (
            <>
              {p.blockers.length > 0 && <div className="info-box"><b>The year cannot be closed yet:</b><ul>{p.blockers.map((b) => <li key={b}>{b}</li>)}</ul></div>}
              {p.warnings.length > 0 && <div className="reg-note">{p.warnings.join(' · ')}</div>}
              <Field label="Notes"><TextInput value={notes} onChange={setNotes} /></Field>
              <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy || p.blockers.length > 0} onClick={() => window.confirm('Close the year ' + year + '? This cannot be undone.') &&
                run(() => post('/erp/fi/settlement/' + year + '/close', { notes }), 'Year ' + year + ' closed')}>Close the year {year}</Button>
            </>
          )}
        </Panel>
      )}
    </div>
  );
}

export default function FiPage() {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [year, setYear] = useState(new Date().getFullYear());
  const [meta] = useMeta('fi');
  const [entry, setEntry] = useState(false);
  const [key, setKey] = useState(0);
  return (
    <div>
      <PageTitle right={['overview', 'costs'].indexOf(tab) >= 0 ? <YearSelect value={year} onChange={setYear} /> : null}>Finance</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Overview' }, { key: 'costs', label: 'Production cost' }, { key: 'valuation', label: 'Stock valuation' }, { key: 'indicators', label: 'Indicators' },
        { key: 'cash', label: 'Cash book' }, { key: 'budgets', label: 'Budgets & funding' }, { key: 'prices', label: 'Prices & unit costs' },
        { key: 'settlement', label: 'Year settlement' }]} active={tab} onChange={setTab} />
      {tab === 'overview' && <><AreaOverview area="fi" /><div className="area-details"><Overview year={year} key={'o' + key} /></div></>}
      {tab === 'costs' && <Costs year={year} />}
      {tab === 'valuation' && <Valuation />}
      {tab === 'indicators' && <FinanceIndicators />}
      {tab === 'cash' && (meta ? (
        <Panel title="Cash book" extra={<Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setEntry(true)}>+ Entry</Button>}>
          <RegisterTab area="fi" reg="transactions" meta={meta} reloadKey={key} />
        </Panel>
      ) : <Loading />)}
      {tab === 'budgets' && <Registers area="fi" meta={meta} regs={['budgets', 'funding']} />}
      {tab === 'prices' && (meta ? (
        <Panel title="Prices & unit costs">
          <div className="reg-note">The ERP and MES plans (labour, machine hours, seed revenue) and the CPS models (yield value, production scenario costs) read
            these prices. A price the planning or the CPS needs can be changed but keeps its code and cannot be deleted.</div>
          <RegisterTab area="fi" reg="prices" meta={meta} />
        </Panel>
      ) : <Loading />)}
      {tab === 'settlement' && <Settlement onChanged={() => setKey(key + 1)} />}
      {entry && meta && <EntryForm meta={meta} onClose={() => setEntry(false)} onSaved={() => { setEntry(false); setKey(key + 1); }} />}
    </div>
  );
}
