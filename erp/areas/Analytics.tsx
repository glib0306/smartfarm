// The analysis tabs of the ERP areas, built on the formula library (server/backend/erp/lib/analytics.js):
//  - SFM  Inventory policy: EOQ, safety stock, reorder point, ABC/XYZ, Croston for intermittent demand
//  - FEM  Reliability: MTBF, MTTR, availability, Weibull per machine type, failure probability over the horizon
//  - QM   Process control: individuals charts with rule signals, Cp/Cpk, DPMO
//  - MR   Forecasts: six models compared on past weeks (rolling origin), the best one's forecast with an 80 % interval
//  - FI   Indicators: gross profit and margin, operating result, inventory turnover, days of inventory
//  - MR   Field results: yield gap to the attainable yield, gross margin per field, water-use efficiency per work team
//  - SFM  Supplier scores: weighted on-time, lateness, fill rate, price index and rating
// Every figure comes from the farm's own records; where a figure cannot be computed the screen says why.
import React, { useState } from 'react';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { DataTable, Loading, Panel, StatusPill } from '../../server/frontend/src/components/ui';
import { Kpi, money, r1, r2, useApi } from '../../server/frontend/src/components/common';
import { LineChart } from '../../server/frontend/src/components/charts';
import { BLUE, ORANGE, GREY, YearSelect, d10 } from '../../server/frontend/src/components/kit';

const pctOf = (v: number | null | undefined, d = 1): string => (v === null || v === undefined ? '-' : (Math.round(v * 100 * Math.pow(10, d)) / Math.pow(10, d)).toLocaleString() + ' %');
const RED = '#d64545';

// ------------------------------------------------------------------ SFM inventory policy
interface PolicyRow {
  id: number; code: string; name: string; category: string; unit: string; unit_price: number; on_hand: number; on_order: number; position: number;
  min_stock: number | null; demand_per_day: number | null; annual_demand: number | null; cv_weekly: number | null; intermittent: boolean;
  croston_per_week: number | null; lead_time_days: number; lead_time_sd: number; lead_time_basis: string; safety_stock: number | null;
  reorder_point: number | null; eoq: number | null; annual_cost_at_eoq: number | null; reorder_now: boolean; note: string | null;
  abc: string | null; xyz: string | null; usage_value: number | null;
}
interface PolicyResponse { days: number; settings: { order_cost: number; holding_rate: number; service_level: number; z: number; default_lead_time_days: number }; materials: PolicyRow[]; reorder: number; method: string }

export function InventoryPolicy() {
  const [d] = useApi<PolicyResponse>('/erp/sfm/inventory-policy');
  const [only, setOnly] = useState('all');
  if (!d) return <Loading />;
  const rows = d.materials.filter((m) => only === 'all' || (only === 'reorder' ? m.reorder_now : m.abc === only))
    .sort((a, b) => Number(b.reorder_now) - Number(a.reorder_now) || (b.usage_value || 0) - (a.usage_value || 0));
  const s = d.settings;
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Items with demand" value={d.materials.filter((m) => m.annual_demand).length} sub={'issues of the last ' + d.days + ' days'} />
        <Kpi label="Reorder now" value={d.reorder} tone={d.reorder ? 'bad' : 'good'} sub="stock position at or below the reorder point" />
        <Kpi label="Service level" value={pctOf(s.service_level, 0)} sub={'z = ' + s.z} />
        <Kpi label="Order cost / holding" value={money(s.order_cost)} sub={pctOf(s.holding_rate, 0) + ' of the price a year'} />
      </div>
      <Panel title="Order policy per item" extra={<TextField select value={only} onChange={(e) => setOnly(e.target.value)} inputProps={{ 'aria-label': 'Show' }}>
        <MenuItem value="all">all items</MenuItem><MenuItem value="reorder">reorder now</MenuItem>
        <MenuItem value="A">class A</MenuItem><MenuItem value="B">class B</MenuItem><MenuItem value="C">class C</MenuItem></TextField>}>
        <DataTable rows={rows} rowKey={(r) => r.id} maxHeight={520} empty="No items" columns={[
          { key: 'name', label: 'Item', render: (r) => <span>{r.name} <span className="muted small">{r.code}</span></span> },
          { key: 'abc', label: 'ABC / XYZ', render: (r) => (r.abc ? r.abc + ' / ' + (r.xyz || '-') : '-') },
          { key: 'position', label: 'Position', align: 'right', render: (r) => r1(r.position) + ' ' + r.unit },
          { key: 'demand_per_day', label: 'Demand / day', align: 'right', render: (r) => (r.intermittent ? <span title="intermittent demand: Croston-SBA rate">{r1((r.croston_per_week || 0) / 7)} *</span> : r1(r.demand_per_day)) },
          { key: 'lead_time_days', label: 'Lead time', align: 'right', render: (r) => <span title={r.lead_time_basis}>{r1(r.lead_time_days)} d</span> },
          { key: 'safety_stock', label: 'Safety stock', align: 'right', render: (r) => r1(r.safety_stock) },
          { key: 'reorder_point', label: 'Reorder point', align: 'right', render: (r) => r1(r.reorder_point) },
          { key: 'eoq', label: 'Order qty (EOQ)', align: 'right', render: (r) => r1(r.eoq) },
          { key: 'reorder_now', label: '', render: (r) => (r.reorder_now ? <StatusPill status="reorder" /> : r.note ? <span className="muted small">{r.note}</span> : null) }]} />
        <p className="small muted">{d.method.replace(/\.+$/, '')}. * intermittent demand: Croston's method (SBA) instead of the daily mean. Position = on hand + on order.
          Settings: sfm.order_cost, sfm.holding_rate, sfm.service_level, sfm.lead_time_days.</p>
      </Panel>
    </div>
  );
}

// ------------------------------------------------------------------ FEM reliability
interface RelMachine {
  id: number; equipment_no: string; designation: string; type: string; status: string; operating_h: number; failures: number; downtime_h: number;
  mtbf_h: number | null; mttr_h: number | null; availability: number | null; hours_since_repair: number | null;
  oee: { availability: number | null; performance: number | null; quality: number | null; oee: number | null } | null;
  p_fail_next: number | null; expected_loss: number | null;
}
interface RelType { type: string; failures: number; censored: number; weibull: { beta: number; eta_h: number; r2: number; hazard_trend: string } | null }
interface RelResponse { days: number; horizon_h: number; equipment: RelMachine[]; types: RelType[]; note: string }

export function Reliability() {
  const [d] = useApi<RelResponse>('/erp/fem/reliability');
  if (!d) return <Loading />;
  const failed = d.equipment.filter((e) => e.failures > 0);
  const avail = failed.filter((e) => e.availability !== null).map((e) => e.availability as number);
  const rows = d.equipment.slice().sort((a, b) => (b.p_fail_next || 0) - (a.p_fail_next || 0));
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Machines" value={d.equipment.length} sub={'last ' + d.days + ' days'} />
        <Kpi label="With failures" value={failed.length} sub={failed.reduce((s, e) => s + e.failures, 0) + ' repairs'} />
        <Kpi label="Mean availability" value={avail.length ? pctOf(avail.reduce((a, b) => a + b, 0) / avail.length) : '-'} sub="machines with a repair" />
        <Kpi label="Weibull fits" value={d.types.filter((t) => t.weibull).length} sub={'of ' + d.types.length + ' machine types'} />
      </div>
      <div>
        <Panel title={'Machines by failure risk (next ' + d.horizon_h + ' operating hours)'}>
          <DataTable rows={rows} rowKey={(r) => r.id} maxHeight={520} columns={[
            { key: 'designation', label: 'Machine', render: (r) => <span>{r.designation} <span className="muted small">{r.equipment_no}</span></span> },
            { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status} /> },
            { key: 'operating_h', label: 'Hours', align: 'right', render: (r) => r1(r.operating_h) },
            { key: 'failures', label: 'Failures', align: 'right' },
            { key: 'mtbf_h', label: 'MTBF h', align: 'right', render: (r) => r1(r.mtbf_h) },
            { key: 'mttr_h', label: 'MTTR h', align: 'right', render: (r) => r1(r.mttr_h) },
            { key: 'availability', label: 'Availability', align: 'right', render: (r) => pctOf(r.availability) },
            { key: 'p_fail_next', label: 'P(fail)', align: 'right', render: (r) => <span className={r.p_fail_next !== null && r.p_fail_next >= 0.5 ? 'text-bad' : ''}>{pctOf(r.p_fail_next, 0)}</span> },
            { key: 'expected_loss', label: 'Expected cost', align: 'right', render: (r) => money(r.expected_loss) }]} />
        </Panel>
        <Panel title="Failure model per machine type (Weibull)">
          <DataTable rows={d.types} rowKey={(r) => r.type} columns={[
            { key: 'type', label: 'Type' },
            { key: 'failures', label: 'Failures', align: 'right', render: (r) => r.failures + (r.censored ? ' + ' + r.censored + ' running' : '') },
            { key: 'beta', label: 'β', align: 'right', render: (r) => (r.weibull ? r2(r.weibull.beta) : '-') },
            { key: 'eta', label: 'η h', align: 'right', render: (r) => (r.weibull ? r1(r.weibull.eta_h) : '-') },
            { key: 'trend', label: 'Failure pattern', render: (r) => (r.weibull ? r.weibull.hazard_trend : <span className="muted small">too few failures</span>) }]} />
          <p className="small muted">β &lt; 1: early failures (fix the cause, not the schedule); β ≈ 1: random; β &gt; 1: wear-out (preventive maintenance pays).
            Machines still running are counted as censored times.</p>
        </Panel>
      </div>
      <p className="small muted">{d.note}</p>
    </div>
  );
}

// ------------------------------------------------------------------ QM statistical process control
interface SpcParam {
  standard: string; title: string; param: string; unit: string; lsl: number | null; usl: number | null; n: number; status: string; reason?: string;
  mean?: number; sd?: number; sigma_within?: number; center?: number; ucl?: number; lcl?: number; in_control?: boolean;
  signals?: Array<{ rule: string; value: number; date: string; inspection: string }>; cp?: number | null; cpk?: number | null;
  out_of_spec?: number; dpmo?: number | null; capable?: boolean | null; last?: Array<{ date: string; value: number }>;
}

export function Spc() {
  const [d] = useApi<{ parameters: SpcParam[]; method: string }>('/erp/qm/spc');
  const [sel, setSel] = useState<string | null>(null);
  if (!d) return <Loading />;
  const keyOf = (p: SpcParam) => p.standard + '|' + p.param;
  const ok = d.parameters.filter((p) => p.status === 'OK');
  const cur = ok.find((p) => keyOf(p) === sel) || ok.find((p) => (p.signals || []).length) || ok[0];
  const pts = cur && cur.last ? cur.last : [];
  const flat = (v: number | null | undefined) => pts.map(() => (v === null || v === undefined ? null : v));
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Parameters charted" value={ok.length} sub={'of ' + d.parameters.length + ' (5 or more measurements)'} />
        <Kpi label="Out of control" value={ok.filter((p) => !p.in_control).length} tone={ok.some((p) => !p.in_control) ? 'bad' : 'good'} />
        <Kpi label="Not capable" value={ok.filter((p) => p.capable === false).length} sub="Cpk below 1.33" />
      </div>
      <div>
        <Panel title={cur ? cur.param + ' (' + cur.unit + ') — individuals chart' : 'Individuals chart'}>
          {!cur ? <p className="muted">No parameter has 5 or more measurements yet.</p> : (
            <>
              <LineChart labels={pts.map((p) => d10(p.date).slice(5))} unit={cur.unit} height={260} width={1100} fromZero={false} series={[
                { label: 'Measured', color: BLUE, values: pts.map((p) => p.value) },
                { label: 'Centre', color: GREY, values: flat(cur.center), dashed: true },
                { label: 'Control limits (3σ)', color: ORANGE, values: flat(cur.ucl), dashed: true },
                { label: 'Lower control limit', color: ORANGE, values: flat(cur.lcl), dashed: true },
                ...(cur.usl !== null ? [{ label: 'Upper spec', color: RED, values: flat(cur.usl) }] : []),
                ...(cur.lsl !== null ? [{ label: 'Lower spec', color: RED, values: flat(cur.lsl) }] : [])]} />
              <div className="kpi-row">
                <Kpi label="Mean" value={r2(cur.mean)} unit={cur.unit} sub={'σ within ' + r2(cur.sigma_within)} />
                <Kpi label="Cp / Cpk" value={r2(cur.cp) + ' / ' + r2(cur.cpk)} tone={cur.capable === false ? 'bad' : cur.capable ? 'good' : null} sub={cur.cp === null ? 'one-sided limit: Cpk only' : ''} />
                <Kpi label="Out of spec" value={cur.out_of_spec} sub={'DPMO ' + money(cur.dpmo)} />
              </div>
              {(cur.signals || []).length > 0 && <DataTable rows={cur.signals || []} rowKey={(s) => s.inspection + s.rule} columns={[
                { key: 'date', label: 'Date', render: (s) => d10(s.date) }, { key: 'inspection', label: 'Inspection' },
                { key: 'rule', label: 'Rule' }, { key: 'value', label: 'Value', align: 'right', render: (s) => r2(s.value) }]} />}
            </>
          )}
          <p className="small muted">{d.method}</p>
        </Panel>
        <Panel title="Parameters">
          <DataTable rows={d.parameters} rowKey={keyOf} maxHeight={520} selectedKey={cur ? keyOf(cur) : undefined}
            onRowClick={(p) => { if (p.status === 'OK') setSel(keyOf(p)); }} columns={[
              { key: 'param', label: 'Parameter', render: (p) => <span>{p.param} <span className="muted small">{p.standard}</span></span> },
              { key: 'n', label: 'n', align: 'right' },
              { key: 'spec', label: 'Limits', render: (p) => (p.lsl !== null ? r2(p.lsl) : '') + ' … ' + (p.usl !== null ? r2(p.usl) : '') + ' ' + p.unit },
              { key: 'cpk', label: 'Cpk', align: 'right', render: (p) => (p.status === 'OK' ? <span className={p.capable === false ? 'text-bad' : ''}>{r2(p.cpk)}</span> : '-') },
              { key: 'dpmo', label: 'DPMO', align: 'right', render: (p) => (p.dpmo === null || p.dpmo === undefined ? '-' : money(p.dpmo)) },
              { key: 'st', label: '', render: (p) => (p.status !== 'OK' ? <span className="muted small">{p.reason}</span> : p.in_control ? <StatusPill status="in control" /> : <StatusPill status="signal" />) }]} />
        </Panel>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ MR forecasts
interface FcEval { method: string; n: number; mae: number | null; rmse: number | null; wape: number | null; bias: number | null }
interface FcResponse {
  series: string; label: string; history: Array<{ period: string; value: number }>; weeks: number; test_points: number; evaluation: FcEval[]; best: string | null;
  forecast: Array<{ period: string; forecast: number; low: number | null; high: number | null }>; interval: string; interval_coverage: number | null; method: string; note?: string; reason?: string;
}
const METHOD_LABEL: Record<string, string> = { naive: 'Naive (last week)', moving_average_4: 'Moving average (4 weeks)', ses: 'Exponential smoothing', holt: "Holt's trend", croston_sba: 'Croston (SBA)', arima_110: 'ARIMA(1,1,0)' };

export function Forecasts() {
  const [list] = useApi<{ series: Array<{ key: string; label: string }> }>('/erp/mr/forecast');
  const [key, setKey] = useState('power');
  const [d] = useApi<FcResponse>('/erp/mr/forecast?series=' + key);
  if (!list) return <Loading />;
  const sel = <TextField select value={key} onChange={(e) => setKey(e.target.value)} inputProps={{ 'aria-label': 'Series' }}>
    {list.series.map((s) => <MenuItem key={s.key} value={s.key}>{s.label}</MenuItem>)}</TextField>;
  if (!d || d.series !== key) return <Panel title="Forecast" extra={sel}><Loading /></Panel>;
  const h = d.history || [];
  const f = d.forecast || [];
  const labels = h.map((x) => d10(x.period)).concat(f.map((x) => d10(x.period)));
  const pad = (n: number) => Array(n).fill(null) as Array<number | null>;
  const lastHist = h.length ? h[h.length - 1].value : null;
  return (
    <div>
      <Panel title={d.label} extra={sel}>
        {!h.length ? <p className="muted">{d.reason || 'No weekly records yet.'}</p> : (
          <LineChart labels={labels} height={300} width={1100} series={[
            { label: 'Recorded', color: BLUE, values: (h.map((x) => x.value) as Array<number | null>).concat(pad(f.length)) },
            { label: 'Forecast (' + (METHOD_LABEL[d.best || ''] || d.best || '-') + ')', color: ORANGE, dashed: true, values: pad(h.length - 1).concat([lastHist]).concat(f.map((x) => x.forecast)) },
            { label: '80 % interval low', color: GREY, dashed: true, values: pad(h.length).concat(f.map((x) => x.low)) },
            { label: '80 % interval high', color: GREY, dashed: true, values: pad(h.length).concat(f.map((x) => x.high)) }]} />
        )}
        <p className="small muted">{d.interval}{d.interval_coverage !== null && d.interval_coverage !== undefined ? ' Measured coverage on the test weeks: ' + pctOf(d.interval_coverage, 0) + '.' : ''}{d.note ? ' ' + d.note : ''}</p>
      </Panel>
      <div className="grid g2">
        <Panel title={'Model comparison on ' + d.test_points + ' past weeks'}>
          <DataTable rows={d.evaluation || []} rowKey={(e) => e.method} selectedKey={d.best || undefined} columns={[
            { key: 'method', label: 'Method', render: (e) => <span>{METHOD_LABEL[e.method] || e.method}{e.method === d.best ? <> <StatusPill status="best" /></> : null}</span> },
            { key: 'wape', label: 'WAPE', align: 'right', render: (e) => (e.wape === null ? '-' : r1(e.wape) + ' %') },
            { key: 'mae', label: 'MAE', align: 'right', render: (e) => r1(e.mae) },
            { key: 'rmse', label: 'RMSE', align: 'right', render: (e) => r1(e.rmse) },
            { key: 'bias', label: 'Bias', align: 'right', render: (e) => r1(e.bias) }]} />
        </Panel>
        <Panel title="Next weeks">
          <DataTable rows={f} rowKey={(x) => x.period} columns={[
            { key: 'period', label: 'Week from', render: (x) => d10(x.period) },
            { key: 'forecast', label: 'Forecast', align: 'right', render: (x) => r1(x.forecast) },
            { key: 'range', label: '80 % interval', align: 'right', render: (x) => r1(x.low) + ' … ' + r1(x.high) }]} />
          <p className="small muted">{d.method}</p>
        </Panel>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ FI indicators
interface FiIndicators {
  year: number; revenue: number; other_income: number; cogs: number; gross_profit: number; gross_margin_pct: number | null; operating_expenses: number;
  operating_result: number; average_inventory_value: number; inventory_turnover: number | null; dio_days: number | null;
  by_category: Array<{ kind: string; category: string; amount: number }>; note: string;
}

export function FinanceIndicators() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [d] = useApi<FiIndicators>('/erp/fi/indicators?year=' + year);
  return (
    <div>
      <Panel title={'Financial indicators ' + year} extra={<YearSelect value={year} onChange={setYear} />}>
        {!d || d.year !== year ? <Loading /> : (
          <>
            <div className="kpi-row">
              <Kpi label="Revenue" value={money(d.revenue)} sub={'other income ' + money(d.other_income)} />
              <Kpi label="Gross profit" value={money(d.gross_profit)} sub={'margin ' + (d.gross_margin_pct === null ? '-' : r1(d.gross_margin_pct) + ' %')} tone={d.gross_profit >= 0 ? 'good' : 'bad'} />
              <Kpi label="Operating result" value={money(d.operating_result)} sub={'operating expenses ' + money(d.operating_expenses)} tone={d.operating_result >= 0 ? 'good' : 'bad'} />
              <Kpi label="Inventory turnover" value={r2(d.inventory_turnover)} sub={'average stock ' + money(d.average_inventory_value)} />
              <Kpi label="Days of inventory" value={d.dio_days === null ? '-' : r1(d.dio_days)} unit="days" />
            </div>
            <DataTable rows={d.by_category} rowKey={(r) => r.kind + r.category} maxHeight={360} columns={[
              { key: 'kind', label: 'Kind', render: (r) => <StatusPill status={r.kind} /> }, { key: 'category', label: 'Category' },
              { key: 'amount', label: 'Amount', align: 'right', render: (r) => money(r.amount) }]} />
            <p className="small muted">{d.note}</p>
          </>
        )}
      </Panel>
    </div>
  );
}

// ------------------------------------------------------------------ MR field results: yield gap, gross margin (E-F30), water-use efficiency (E-F23)
interface FieldResultRow {
  harvest_no: string; field: string; department: string; crop: string; cultivar: string; harvest_date: string; area_ha: number; tonnes: number;
  yield_t_ha: number | null; attainable_t_ha: number | null; benchmark_basis: string | null; yield_gap_t_ha: number | null; gap_pct: number | null;
  revenue: number | null; variable_cost: number; gross_margin: number | null; gross_margin_ha: number | null;
}
interface FieldResultsResponse {
  year: number | null; years: number[]; note: string;
  fields: FieldResultRow[];
  departments: Array<{ department: string; area_ha: number; tonnes: number; irrigation_m3: number | null; wue_kg_m3: number | null }>;
  total?: { fields: number; tonnes: number; gross_margin: number; below_attainable: number };
}

export function FieldResults() {
  const [year, setYear] = useState<number | null>(null);
  const [d] = useApi<FieldResultsResponse>('/erp/mr/field-results' + (year ? '?year=' + year : ''));
  if (!d || (year !== null && d.year !== year)) return <Loading />;
  if (!d.year || !d.total) return <Panel title="Field results"><p className="muted">{d.note}</p></Panel>;
  const t = d.total;
  const rows = d.fields.slice().sort((a, b) => (b.gap_pct === null ? -999 : b.gap_pct) - (a.gap_pct === null ? -999 : a.gap_pct));
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Fields harvested" value={t.fields} sub={r1(t.tonnes) + ' t accepted in ' + d.year} />
        <Kpi label="Below attainable yield" value={t.below_attainable} tone={t.below_attainable ? 'bad' : 'good'} sub="fields with a yield gap" />
        <Kpi label="Gross margin" value={money(t.gross_margin)} sub="seed value - variable costs" tone={t.gross_margin >= 0 ? 'good' : 'bad'} />
      </div>
      <Panel title={'Yield gap and gross margin per field, ' + d.year} extra={d.years.length > 1 ? (
        <TextField select value={String(d.year)} onChange={(e) => setYear(Number(e.target.value))} inputProps={{ 'aria-label': 'Harvest year' }}>
          {d.years.map((y) => <MenuItem key={y} value={String(y)}>{y}</MenuItem>)}</TextField>) : undefined}>
        <DataTable rows={rows} rowKey={(r) => r.harvest_no} maxHeight={520} empty="No harvests" columns={[
          { key: 'field', label: 'Field', render: (r) => <span>{r.field} <span className="muted small">{r.department}</span></span> },
          { key: 'cultivar', label: 'Variety' },
          { key: 'area_ha', label: 'Area', align: 'right', render: (r) => r2(r.area_ha) + ' ha' },
          { key: 'yield_t_ha', label: 'Yield', align: 'right', render: (r) => r2(r.yield_t_ha) + ' t/ha' },
          { key: 'attainable_t_ha', label: 'Attainable', align: 'right', render: (r) => <span title={'90th percentile of the ' + (r.benchmark_basis || '') + ' yield history'}>{r2(r.attainable_t_ha)} t/ha</span> },
          { key: 'yield_gap_t_ha', label: 'Yield gap', align: 'right', render: (r) => (r.yield_gap_t_ha === null ? '-' : r.yield_gap_t_ha <= 0
            ? <span className="muted">at or above</span> : <span>{r2(r.yield_gap_t_ha)} t/ha <span className="muted small">({r1(r.gap_pct)} %)</span></span>) },
          { key: 'revenue', label: 'Seed value', align: 'right', render: (r) => money(r.revenue) },
          { key: 'variable_cost', label: 'Variable cost', align: 'right', render: (r) => money(r.variable_cost) },
          { key: 'gross_margin_ha', label: 'Margin / ha', align: 'right', render: (r) => money(r.gross_margin_ha) }]} />
      </Panel>
      <Panel title="Water-use efficiency per work team">
        <DataTable rows={d.departments} rowKey={(r) => r.department} empty="No departments" columns={[
          { key: 'department', label: 'Work team' },
          { key: 'area_ha', label: 'Harvested area', align: 'right', render: (r) => r2(r.area_ha) + ' ha' },
          { key: 'tonnes', label: 'Harvest', align: 'right', render: (r) => r1(r.tonnes) + ' t' },
          { key: 'irrigation_m3', label: 'Irrigation water', align: 'right', render: (r) => (r.irrigation_m3 === null ? '-' : r.irrigation_m3.toLocaleString() + ' m³') },
          { key: 'wue_kg_m3', label: 'Water-use efficiency', align: 'right', render: (r) => (r.wue_kg_m3 === null ? 'no water recorded' : r2(r.wue_kg_m3) + ' kg/m³') }]} />
        <p className="small muted">{d.note}</p>
      </Panel>
    </div>
  );
}

// ------------------------------------------------------------------ SFM supplier scores (Eagle §4, G-4-SUP)
interface SupplierScoreRow {
  code: string; name: string; category: string; status: string; rating: number | null; orders: number; deliveries: number; on_time_pct: number | null;
  days_late: number | null; fill_rate_pct: number | null; price_index: number | null; score: number | null; rank: number | null; reason: string | null;
}
interface SupplierScoresResponse { criteria: Array<{ key: string; label: string; weight: number; higher_is_better: boolean }>; suppliers: SupplierScoreRow[]; note: string }

export function SupplierScores() {
  const [d] = useApi<SupplierScoresResponse>('/erp/sfm/supplier-scores');
  if (!d) return <Loading />;
  const scored = d.suppliers.filter((s) => s.score !== null);
  const dash = (v: number | null, unit = ''): string => (v === null ? '-' : v + unit);
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Suppliers scored" value={scored.length} sub={'of ' + d.suppliers.length + ' (needs a delivery)'} />
        <Kpi label="Best" value={scored.length ? scored[0].name : '-'} sub={scored.length ? 'score ' + scored[0].score : undefined} />
        <Kpi label="Late deliveries" value={scored.filter((s) => (s.on_time_pct || 0) < 100).length} tone={scored.some((s) => (s.on_time_pct || 0) < 100) ? 'bad' : 'good'} sub="suppliers with a delivery after the expected date" />
      </div>
      <Panel title="Supplier scores">
        <DataTable rows={d.suppliers} rowKey={(r) => r.code} maxHeight={560} empty="No suppliers" columns={[
          { key: 'rank', label: '#', align: 'right', render: (r) => dash(r.rank) },
          { key: 'name', label: 'Supplier', render: (r) => <span>{r.name} <span className="muted small">{r.category}</span></span> },
          { key: 'score', label: 'Score', align: 'right', render: (r) => (r.score === null ? '-' : <b>{r.score}</b>) },
          { key: 'on_time_pct', label: 'On time', align: 'right', render: (r) => dash(r.on_time_pct, ' %') },
          { key: 'days_late', label: 'Days late', align: 'right', render: (r) => dash(r.days_late) },
          { key: 'fill_rate_pct', label: 'Fill rate', align: 'right', render: (r) => dash(r.fill_rate_pct, ' %') },
          { key: 'price_index', label: 'Price index', align: 'right', render: (r) => (r.price_index === null ? '-' : r.price_index.toFixed(2)) },
          { key: 'rating', label: 'Rating', align: 'right', render: (r) => dash(r.rating) },
          { key: 'deliveries', label: 'Deliveries', align: 'right', render: (r) => r.deliveries + ' / ' + r.orders },
          { key: 'reason', label: '', render: (r) => (r.reason ? <span className="muted small">{r.reason}</span> : null) }]} />
        <p className="small muted">Weights: {d.criteria.map((c) => c.label + ' ' + Math.round(c.weight * 100) + ' %').join(', ')}. {d.note}</p>
      </Panel>
    </div>
  );
}
