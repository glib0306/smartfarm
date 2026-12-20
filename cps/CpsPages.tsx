// CPS (SRS 5.3): simulation of production plan performance, growth by growth stage (3D), response measures and
// disease & pest infestation, all driven by MES data in the shared database. Served by /api/cps.
import React, { ReactNode, useCallback, useEffect, useState } from 'react';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import { Bar, BarChart, CartesianGrid, ComposedChart, ErrorBar, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api as rootApi, post as rootPost } from '../server/frontend/src/api';
import CropScene from '../server/frontend/src/components/CropScene';
import FarmMap, { STATUS_COLORS } from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Option, Panel, Select, color, notifyError, SERIES } from '../server/frontend/src/components/ui';
import { RecordButton } from './cpsKit';

const api = <T = any>(path: string, o?: { method?: string; body?: unknown }): Promise<T> => rootApi<T>('/cps' + path, o);
const post = <T = any>(path: string, body?: unknown): Promise<T> => rootPost<T>('/cps' + path, body);

type Row = Record<string, any>;
type TipValue = number | string | Array<number | string>;
interface PlanOption { id: number; label: string; status: string }
interface YieldDist { crop: string; mean: number; p10: number; p50: number; p90: number }
interface PlanSim {
  runs: number;
  yields: YieldDist[];
  compare: Array<{ name: string; yield_t: number; profit_mean: number; profit_p10: number; profit_p90: number }>;
  plan: { expected_cost: number; revenue_share: number | string };
  profit: { mean: number; p10: number; p90: number; histogram: Array<{ from: number; to: number; count: number }> };
}
/** one growth state of a crop or a field (MES prediction) */
interface GrowthState { week: number; stage: string; das: number; leaf: number; tiller: number; height_cm: number | null; ripeness: number; fields?: number; height_fields?: number; [k: string]: any }
interface Measure { key: string; label: string }
interface GrowthField { id: number; soil_no: string; cultivar_name: string }
interface FieldConditions {
  survey?: { spad: number | null; date: string } | null;
  nutrition?: { spad: number | null; status: string; diag_date: string | null } | null;
  soil?: { water_level: number; moisture: number; at: string } | null;
  weeds?: { coverage_pct: number; species: string; last: string } | null;
  pests?: { damaged_pct: number; records: Array<{ name: string; m2: number; last: string }> } | null;
  lodging_pct?: number | null;
  assessed?: boolean;
  yield?: { value: number; unit: string; low: number; high: number } | null;
}
interface ResponseInputs { soil_moisture: number; water_level_cm: number; damaged_m2: number; min_forecast_temp: number }
interface FieldSim {
  field: { soil_no: string; cultivar_name: string; crop: string; area_ha: number; das: number; maturity_days: number };
  series: GrowthState[];
  conditions: FieldConditions | null;
  compare?: { yield_base: number; yield_measure: number; measures: string[]; labels: Measure[]; base: GrowthState[]; measure: GrowthState[]; inputs: ResponseInputs;
    stress?: { water_stress: number; pest_loss: number; n_deficit?: number; cold_risk?: number } } | null;
}
interface GrowthSim { weeks: number; crops: Record<string, GrowthState[] | undefined> }
interface ResponseSim {
  measures: Measure[];
  yield_base: number;
  yield_measure: number;
  inputs: ResponseInputs;
  stress: { water_stress: number; pest_loss: number; n_deficit?: number; cold_risk?: number };
  series: Row[];
}
interface PestExpected { pest_name: string; individuals: number; damaged_area_m2: number; probability: number }
interface PestField { id: number; soil_no: string; state: string; expected: PestExpected[]; [k: string]: any }
interface PestSim { days: number; fields: PestField[]; daily: Row[] }

// ---------------------------------------------------------------- production plan simulation
export function PlanSimulation() {
  const [plans, setPlans] = useState<PlanOption[] | null>(null);
  const [id, setId] = useState('');
  const [sim, setSim] = useState<PlanSim | null>(null);
  useEffect(() => {
    api<PlanOption[]>('/plans').then((p) => { setPlans(p); const a = p.find((x) => x.status !== 'draft') || p[0]; if (a) setId(String(a.id)); }).catch(notifyError);
  }, []);
  useEffect(() => { if (!id) return; setSim(null); api<PlanSim>('/plan-sim/' + id).then(setSim).catch(notifyError); }, [id]);
  if (!plans) return <Loading />;
  const yields = sim ? sim.yields.map((y) => ({ crop: y.crop, mean: y.mean, p50: y.p50, err: [y.p50 - y.p10, y.p90 - y.p50], p10: y.p10, p90: y.p90 })) : [];
  return (
    <div>
      <div className="row" style={{ marginBottom: 10 }}>
        <Select label="Production plan (MES scenario)" value={id} onChange={setId} style={{ maxWidth: '100%' }}
          options={plans.map((p) => ({ value: p.id, label: p.label }))} />
        {sim && <RecordButton kind="plan" planId={Number(id)} params={{ production_plan_id: Number(id) }} result={sim}
          title={'Plan simulation · ' + ((plans.find((p) => String(p.id) === id) || { label: '' }).label || 'plan ' + id)} />}
      </div>
      {!sim ? <Loading text="Running Monte-Carlo simulation..." /> : (
        <div className="grid g2">
          <Panel title="Expected yield of the selected plan" extra={<span className="small muted">{sim.runs} weather / pest scenarios</span>}>
            <ResponsiveContainer width="100%" height={280}>
              <ComposedChart data={yields} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#e3e8e4" vertical={false} />
                <XAxis dataKey="crop" />
                <YAxis unit=" t" />
                <Tooltip formatter={(v: number | string | Array<number | string>) => (Array.isArray(v) ? v.join(' / ') : v + ' t')} />
                <Legend />
                <Bar dataKey="p50" name="Median seed yield (P10–P90)" fill={SERIES[2]}>
                  <ErrorBar dataKey="err" width={10} strokeWidth={2} stroke="#1d2a22" />
                </Bar>
              </ComposedChart>
            </ResponsiveContainer>
            <DataTable rows={sim.yields} rowKey={(r) => r.crop} columns={[
              { key: 'crop', label: 'Crop' }, { key: 'p10', label: 'P10 t', align: 'right' }, { key: 'p50', label: 'P50 t', align: 'right' },
              { key: 'p90', label: 'P90 t', align: 'right' }, { key: 'mean', label: 'Mean t', align: 'right' }]} />
            <h4>Yield of all variants of this plan period</h4>
            <ResponsiveContainer width="100%" height={180}>
              <BarChart data={sim.compare}><CartesianGrid stroke="#e3e8e4" vertical={false} /><XAxis dataKey="name" tick={{ fontSize: 11 }} /><YAxis unit=" t" />
                <Tooltip /><Bar dataKey="yield_t" name="Expected yield" fill={SERIES[0]} /></BarChart>
            </ResponsiveContainer>
          </Panel>
          <Panel title="Economic profit" extra={<span className="small muted">cost {sim.plan.expected_cost.toLocaleString()} · revenue share {sim.plan.revenue_share}</span>}>
            <div className="grid g3" style={{ marginBottom: 8 }}>
              <div className="kpi"><span className="v">{sim.profit.mean.toLocaleString()}</span><span className="l">Mean profit</span></div>
              <div className="kpi"><span className="v">{sim.profit.p10.toLocaleString()}</span><span className="l">P10 (bad year)</span></div>
              <div className="kpi"><span className="v">{sim.profit.p90.toLocaleString()}</span><span className="l">P90 (good year)</span></div>
            </div>
            <ResponsiveContainer width="100%" height={230}>
              <BarChart data={sim.profit.histogram.map((h) => ({ ...h, label: Math.round((h.from + h.to) / 2000) + 'k' }))}>
                <CartesianGrid stroke="#e3e8e4" vertical={false} /><XAxis dataKey="label" /><YAxis />
                <Tooltip formatter={(v: TipValue) => v + ' scenarios'} labelFormatter={(l: string) => 'Profit ≈ ' + l} />
                <Bar dataKey="count" name="Scenarios" fill={SERIES[4]} />
              </BarChart>
            </ResponsiveContainer>
            <h4>Profit of all variants (mean with P10–P90)</h4>
            <ResponsiveContainer width="100%" height={180}>
              <BarChart data={sim.compare.map((c) => ({ ...c, err: [c.profit_mean - c.profit_p10, c.profit_p90 - c.profit_mean] }))}>
                <CartesianGrid stroke="#e3e8e4" vertical={false} /><XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={(v: number) => Math.round(v / 1000) + 'k'} /><Tooltip formatter={(v: number | string | Array<number | string>) => (Array.isArray(v) ? '' : v.toLocaleString())} />
                <Bar dataKey="profit_mean" name="Mean profit" fill={SERIES[1]}><ErrorBar dataKey="err" width={8} stroke="#1d2a22" /></Bar>
              </BarChart>
            </ResponsiveContainer>
          </Panel>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- growth simulation by growth stage (3D)
const MEASURES: Measure[] = [{ key: 'n_topdress', label: 'N top-dressing' }, { key: 'irrigation', label: 'Irrigation' },
  { key: 'pest_control', label: 'Pest control' }, { key: 'cold_protection', label: 'Cold protection' }];

// the field conditions the 3D plot shows, from the field's last measurements
function sceneConditions(c: FieldConditions | null) {
  if (!c) return null;
  const spad = c.survey && c.survey.spad != null ? c.survey.spad : c.nutrition ? c.nutrition.spad : null;
  return { spad, water_cm: c.soil ? c.soil.water_level : null, moisture: c.soil ? c.soil.moisture : null,
    weeds_pct: c.weeds ? c.weeds.coverage_pct : 0, damage_pct: c.pests ? c.pests.damaged_pct : 0, lodging_pct: c.lodging_pct || 0 };
}

function StateRow({ s }: { s: GrowthState | null | undefined }) {
  if (!s) return null;
  return (
    <div className="row small" style={{ marginTop: 6 }}>
      <b>{s.stage}</b><span>DAS {s.das}</span><span>leaves {s.leaf}</span><span>tillers {s.tiller}</span>
      <span>height {s.height_cm == null ? 'not surveyed' : s.height_cm + ' cm'}</span>
      <span>ripeness {Math.round(s.ripeness * 100)}%</span>
      {(s.fields || 0) > 1 && <span className="muted">{s.fields} fields{(s.height_fields || 0) < (s.fields || 0) ? `, height from ${s.height_fields}` : ''}</span>}
    </div>
  );
}

// what the 3D plot of one field is built from: each measurement with its date
function ConditionList({ c, crop }: { c: FieldConditions | null; crop: string }) {
  if (!c) return <div className="muted small">No field state for this field.</div>;
  const rows: Array<[string, string]> = [
    ['Leaf colour', c.survey && c.survey.spad != null ? `SPAD ${c.survey.spad} (survey ${c.survey.date})` : c.nutrition && c.nutrition.spad != null ? `SPAD ${c.nutrition.spad} (diagnosis ${c.nutrition.diag_date})` : 'no SPAD reading: default green'],
    ['Nutrition', c.nutrition ? `${c.nutrition.status}${c.nutrition.diag_date ? ' (' + c.nutrition.diag_date + ')' : ''}` : 'no diagnosis'],
    [crop === 'rice' ? 'Paddy water' : 'Soil moisture', c.soil ? (crop === 'rice' ? `${c.soil.water_level} cm` : `${c.soil.moisture}%`) + ` (probe ${c.soil.at})` : 'no probe reading'],
    ['Weeds', c.weeds && c.weeds.coverage_pct ? `${c.weeds.coverage_pct}% cover, ${c.weeds.species} (${c.weeds.last})` : 'none recorded'],
    ['Lesions', c.pests && c.pests.records.length ? `${c.pests.damaged_pct}% of the field damaged: ` + c.pests.records.map((r) => `${r.name} ${r.m2} m² (${r.last})`).join(', ') : 'no damage in 30 days'],
    ['Lodging', c.assessed ? `${c.lodging_pct}% (MES assessment)` : 'not assessed'],
    ['Predicted yield', c.yield ? `${c.yield.value} ${c.yield.unit} (${c.yield.low}–${c.yield.high})` : '—'],
  ];
  return (
    <Table className="table small" size="small"><TableBody>
      {rows.map(([k, v]) => <TableRow key={k}><TableCell className="muted" style={{ whiteSpace: 'nowrap' }}>{k}</TableCell><TableCell style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{v}</TableCell></TableRow>)}
    </TableBody></Table>
  );
}

export function GrowthSimulation() {
  const [mode, setMode] = useState('crops');
  const [fields, setFields] = useState<GrowthField[]>([]);
  const [fieldId, setFieldId] = useState('');
  const [measures, setMeasures] = useState<string[]>(['n_topdress']);
  const [d, setD] = useState<GrowthSim | null>(null);
  const [f, setF] = useState<FieldSim | null>(null);
  const [week, setWeek] = useState(0);
  const [play, setPlay] = useState(false);
  useEffect(() => {
    api<GrowthSim>('/growth-sim?weeks=8').then(setD).catch(notifyError);
    api<{ fields: GrowthField[] }>('/growth/fields').then((r) => { setFields(r.fields); if (r.fields.length) setFieldId(String(r.fields[0].id)); }).catch(notifyError);
  }, []);
  useEffect(() => {
    if (mode === 'crops' || !fieldId) return undefined;
    let live = true; // a slower answer for an earlier selection must not replace the current one
    setF(null);
    api<FieldSim>(`/growth-sim/field/${fieldId}?weeks=8` + (mode === 'compare' ? '&measures=' + measures.join(',') : ''))
      .then((r) => { if (live) setF(r); }).catch(notifyError);
    return () => { live = false; };
  }, [mode, fieldId, measures]);
  const weeks = d ? d.weeks : 8;
  useEffect(() => {
    if (!play) return undefined;
    const t = setInterval(() => setWeek((w) => { if (w >= weeks) { setPlay(false); return w; } return w + 1; }), 900);
    return () => clearInterval(t);
  }, [play, weeks]);
  if (!d) return <Loading text="Loading MES growth predictions..." />;
  const field = fields.find((x) => String(x.id) === fieldId);
  const cond = f ? sceneConditions(f.conditions) : null;
  const cmp = f ? f.compare : null;
  const chart = (data: Row[], lines: Array<{ key: string; name: string }>): ReactNode => (
    <ResponsiveContainer width="100%" height={150}>
      <LineChart data={data} margin={{ top: 8, right: 8, left: -10, bottom: 0 }}>
        <CartesianGrid stroke="#e3e8e4" /><XAxis dataKey="week" tickFormatter={(w: number) => 'W' + w} /><YAxis />
        <Tooltip /><Legend wrapperStyle={{ fontSize: 11 }} />
        {lines.map((l, i) => <Line key={l.key} dataKey={l.key} name={l.name} stroke={color(i)} dot={false} />)}
      </LineChart>
    </ResponsiveContainer>
  );
  const hint = <span className="small muted">drag to rotate · wheel to zoom</span>;
  return (
    <div>
      <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
        <div className="row">{[['crops', 'Crop averages'], ['field', 'One field'], ['compare', 'Response measures']].map(([k, l]) => (
          <Button key={k} className={'btn' + (k === mode ? ' btn-primary' : '')} variant={k === mode ? 'contained' : undefined} color={k === mode ? 'primary' : undefined}
            onClick={() => setMode(k)}>{l}</Button>))}</div>
        {mode !== 'crops' && (
          <Select label="Field" value={fieldId} onChange={setFieldId}
            options={fields.map((x) => ({ value: String(x.id), label: `${x.soil_no} · ${x.cultivar_name}` }))} />
        )}
        {mode === 'compare' && MEASURES.map((m) => (
          <FormControlLabel key={m.key} className="field-inline" label={m.label} control={(
            <Checkbox size="small" checked={measures.indexOf(m.key) >= 0}
              onChange={(e) => setMeasures(e.target.checked ? measures.concat(m.key) : measures.filter((x) => x !== m.key))} />)} />
        ))}
      </div>
      <div className="row" style={{ marginBottom: 10 }}>
        <Button className="btn" onClick={() => { if (week >= weeks) setWeek(0); setPlay(!play); }}>{play ? 'Pause' : 'Play'}</Button>
        <label className="field-inline">Week
          <input type="range" min="0" max={weeks} value={week} onChange={(e) => { setPlay(false); setWeek(Number(e.target.value)); }} style={{ width: 240 }} />
        </label>
        <b>{week === 0 ? 'Current (last survey)' : `+${week} week${week > 1 ? 's' : ''}`}</b>
        <div className="row">{Array.from({ length: weeks + 1 }, (_, i) => (
          <Button key={i} className={'btn' + (i === week ? ' btn-primary' : '')} variant={i === week ? 'contained' : undefined} color={i === week ? 'primary' : undefined}
            onClick={() => { setPlay(false); setWeek(i); }}>{i === 0 ? 'Now' : 'W' + i}</Button>))}</div>
        {mode === 'crops' && <RecordButton kind="growth" params={{ weeks: d.weeks }} result={d} title={'Growth simulation · ' + d.weeks + ' weeks'} />}
      </div>
      {mode === 'crops' && (
        <div className="grid g2">
          {['rice', 'wheat'].map((crop) => {
            const cs = d.crops[crop];
            return (
              <Panel key={crop} title={`${crop === 'rice' ? 'Rice' : 'Wheat'} — 3D growth simulation (MES prediction)`} extra={hint}>
                {cs ? <CropScene crop={crop} state={cs[week]} /> : <div className="muted">No {crop} fields</div>}
                <StateRow s={cs && cs[week]} />
                {cs && chart(cs, [{ key: 'leaf', name: 'Leaves' }, { key: 'tiller', name: 'Tillers' }])}
              </Panel>
            );
          })}
        </div>
      )}
      {mode === 'field' && (!f ? <Loading text="Simulating the field..." /> : (
        <div className="grid g-side-r">
          <Panel title={`${f.field.soil_no} — ${f.field.cultivar_name}, 3D growth with measured conditions`} extra={hint}>
            <CropScene crop={f.field.crop} state={f.series[week]} conditions={cond} height={420} />
            <StateRow s={f.series[week]} />
            {chart(f.series, [{ key: 'leaf', name: 'Leaves' }, { key: 'tiller', name: 'Tillers' }])}
          </Panel>
          <Panel title="What the plot shows">
            <div className="small muted" style={{ marginBottom: 6 }}>
              {f.field.area_ha} ha · DAS {f.field.das} of {f.field.maturity_days} · conditions as last measured, kept through the forecast weeks
            </div>
            <ConditionList c={f.conditions} crop={f.field.crop} />
          </Panel>
        </div>
      ))}
      {mode === 'compare' && (!f || !cmp ? <Loading text="Running the response model..." /> : (
        <div>
          <div className="grid g2">
            <Panel title={`${f.field.soil_no} — without measures`} extra={<span className="small">yield <b>{cmp.yield_base} t/ha</b></span>}>
              <CropScene crop={f.field.crop} state={cmp.base[week]} conditions={cond} />
              <StateRow s={cmp.base[week]} />
            </Panel>
            <Panel title={`${f.field.soil_no} — with ${cmp.measures.length ? cmp.labels.filter((m) => cmp.measures.indexOf(m.key) >= 0).map((m) => m.label).join(', ') : 'no measures'}`}
              extra={<span className="small">yield <b>{cmp.yield_measure} t/ha</b></span>}>
              <CropScene crop={f.field.crop} state={cmp.measure[week]} conditions={cond} />
              <StateRow s={cmp.measure[week]} />
            </Panel>
          </div>
          <Panel title="Tillers per plant: without and with the measures">
            {chart(cmp.base.map((x, i) => ({ week: x.week, base: x.tiller, measure: cmp.measure[i].tiller })),
              [{ key: 'base', name: 'Without measures' }, { key: 'measure', name: 'With measures' }])}
            <div className="small muted">
              Response model inputs ({field ? field.soil_no : ''}): soil moisture {Math.round(cmp.inputs.soil_moisture * 10) / 10}%,
              water level {Math.round(cmp.inputs.water_level_cm * 10) / 10} cm, damage {cmp.inputs.damaged_m2} m² in 30 days,
              lowest forecast temperature {cmp.inputs.min_forecast_temp} °C
              {cmp.stress ? ' · nitrogen deficit ' + Math.round((cmp.stress.n_deficit || 0) * 100) + ' %, cold risk ' + Math.round((cmp.stress.cold_risk || 0) * 100) + ' %' : ''}.
              A measure gains only what its stress takes.
            </div>
          </Panel>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- response measures for the crop growth period
export function ResponseSimulation() {
  const [cultivars, setCultivars] = useState<Array<{ id: number; name: string; crop: string }>>([]);
  const [crop, setCrop] = useState('rice');
  const [cultivar, setCultivar] = useState('');
  const [measures, setMeasures] = useState<string[]>(['n_topdress']);
  const [d, setD] = useState<ResponseSim | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('/cultivars').then(setCultivars).catch(notifyError); }, []);
  const run = useCallback(() => {
    setBusy(true);
    post<ResponseSim>('/response', { crop, cultivar_id: cultivar || null, measures, horizon: 45 }).then(setD).catch(notifyError).finally(() => setBusy(false));
  }, [crop, cultivar, measures]);
  useEffect(() => { run(); }, [run]);
  const all: Measure[] = d ? d.measures : [{ key: 'n_topdress', label: 'N top-dressing' }, { key: 'irrigation', label: 'Irrigation' },
    { key: 'pest_control', label: 'Pest control' }, { key: 'cold_protection', label: 'Cold protection' }];
  return (
    <div className="grid g-side">
      <Panel title="Scenario">
        <div className="grid">
          <Select label="Crop" value={crop} onChange={(v) => { setCrop(v); setCultivar(''); }} options={[{ value: 'rice', label: 'Rice' }, { value: 'wheat', label: 'Wheat' }]} />
          <Select label="Cultivar" value={cultivar} onChange={setCultivar}
            options={([{ value: '', label: 'All' }] as Option[]).concat(cultivars.filter((c) => c.crop === crop).map((c) => ({ value: c.id, label: c.name })))} />
          <div><b className="small">Response measures</b>
            {all.map((m) => (
              <FormControlLabel key={m.key} className="field-inline" style={{ display: 'flex' }} label={m.label} control={(
                <Checkbox size="small" checked={measures.indexOf(m.key) >= 0}
                  onChange={(e) => setMeasures(e.target.checked ? measures.concat(m.key) : measures.filter((x) => x !== m.key))} />)} />
            ))}
          </div>
          {busy && <span className="small muted">Simulating…</span>}
          {d && !busy && <RecordButton kind="response" params={{ crop, cultivar_id: cultivar || null, measures, horizon: 45 }} result={d}
            summary={{ yield_base: d.yield_base, yield_measure: d.yield_measure }} title={'Response measures · ' + crop + ' · ' + (measures.join(', ') || 'none')} />}
          {d && (
            <div className="grid" style={{ gridTemplateColumns: 'auto 1fr', gap: '4px 10px' }}>
              <span className="muted small">Soil moisture</span><span className="small">{d.inputs.soil_moisture.toFixed(1)} %</span>
              <span className="muted small">Paddy water</span><span className="small">{d.inputs.water_level_cm.toFixed(1)} cm</span>
              <span className="muted small">Pest damage (30 d)</span><span className="small">{Math.round(d.inputs.damaged_m2)} m²</span>
              <span className="muted small">Min forecast temp</span><span className="small">{d.inputs.min_forecast_temp} °C</span>
              <span className="muted small">Water stress</span><span className="small">{(d.stress.water_stress * 100).toFixed(1)} %</span>
              <span className="muted small">Pest loss</span><span className="small">{(d.stress.pest_loss * 100).toFixed(1)} %</span>
              <span className="muted small">Nitrogen deficit</span><span className="small">{((d.stress.n_deficit || 0) * 100).toFixed(0)} % (from SPAD)</span>
              <span className="muted small">Cold risk</span><span className="small">{((d.stress.cold_risk || 0) * 100).toFixed(0)} %</span>
            </div>
          )}
        </div>
      </Panel>
      {d ? (
        <div className="grid" style={{ alignContent: 'start' }}>
          <div className="grid g3">
            <Panel><div className="kpi"><span className="v">{d.yield_base} t/ha</span><span className="l">Expected yield without measures</span></div></Panel>
            <Panel><div className="kpi"><span className="v">{d.yield_measure} t/ha</span><span className="l">Expected yield with measures</span></div></Panel>
            <Panel><div className="kpi"><span className="v">{(((d.yield_measure - d.yield_base) / d.yield_base) * 100).toFixed(1)} %</span><span className="l">Effect of measures</span></div></Panel>
          </div>
          <Panel title="Predicted tiller number for the next 45 days">
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={d.series}><CartesianGrid stroke="#e3e8e4" /><XAxis dataKey="day" /><YAxis domain={['auto', 'auto']} /><Tooltip /><Legend />
                <Line dataKey="tiller_base" name="Without measures" stroke={color(1)} dot={false} strokeDasharray="5 4" />
                <Line dataKey="tiller_measure" name="With measures" stroke={color(2)} dot={false} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </Panel>
          <Panel title="Predicted leaf number for the next 45 days">
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={d.series}><CartesianGrid stroke="#e3e8e4" /><XAxis dataKey="day" /><YAxis domain={['auto', 'auto']} /><Tooltip /><Legend />
                <Line dataKey="leaf_base" name="Without measures" stroke={color(1)} dot={false} strokeDasharray="5 4" />
                <Line dataKey="leaf_measure" name="With measures" stroke={color(0)} dot={false} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </Panel>
        </div>
      ) : <Loading />}
    </div>
  );
}

// ---------------------------------------------------------------- disease & pest infestation simulation
export function PestSimulation() {
  const [days, setDays] = useState(21);
  const [d, setD] = useState<PestSim | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  useEffect(() => { setD(null); api<PestSim>('/pest-sim?days=' + days).then(setD).catch(notifyError); }, [days]);
  const f = d && d.fields.find((x) => x.id === sel);
  return (
    <div>
      <div className="row" style={{ marginBottom: 10 }}>
        <Select label="Simulation horizon" value={days} onChange={(v) => setDays(Number(v))}
          options={[7, 14, 21, 30, 45].map((n) => ({ value: n, label: n + ' days' }))} />
        {d && <RecordButton kind="pest" params={{ days }} result={d} title={'Pest spread · ' + days + ' days'} />}
      </div>
      {!d ? <Loading text="Simulating infestation spread..." /> : (
        <div className="grid g-side-r">
          <Panel title={`Expected infestation after ${d.days} days`}>
            <FarmMap fields={d.fields} selectedId={sel} onFieldClick={(x: PestField) => setSel(x.id)}
              fillFor={(x: PestField) => STATUS_COLORS[x.state]}
              labelFor={(x: PestField) => [x.soil_no].concat(x.expected.slice(0, 2).map((e) => e.pest_name))}
              legend={[{ color: STATUS_COLORS.normal, label: 'Normal' }, { color: STATUS_COLORS.disease, label: 'Disease expected' },
                { color: STATUS_COLORS.pest, label: 'Pests expected' }]} />
          </Panel>
          <div className="grid" style={{ alignContent: 'start' }}>
            <Panel title="Field details">
              {f ? (f.expected.length ? (
                <DataTable rows={f.expected} rowKey={(e) => e.pest_name} columns={[
                  { key: 'pest_name', label: f.soil_no + ' · expected pest' }, { key: 'individuals', label: 'Individuals', align: 'right' },
                  { key: 'damaged_area_m2', label: 'Damaged m²', align: 'right' }, { key: 'probability', label: 'Prob.', align: 'right' }]} />
              ) : <span className="small muted">{f.soil_no}: no infestation expected.</span>) : <span className="small muted">Click a field.</span>}
            </Panel>
            <Panel title="Spread over time">
              <ResponsiveContainer width="100%" height={240}>
                <LineChart data={d.daily}><CartesianGrid stroke="#e3e8e4" /><XAxis dataKey="day" /><YAxis /><Tooltip /><Legend />
                  <Line dataKey="disease_fields" name="Disease fields" stroke="#d64545" dot={false} />
                  <Line dataKey="pest_fields" name="Pest fields" stroke="#c9a227" dot={false} />
                  <Line dataKey="damaged_area_ha" name="Damaged ha" stroke={color(4)} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}
