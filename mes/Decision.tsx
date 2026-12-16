// Decision support: BP neural network yield prediction, PLS soil fertility & water holding analysis,
// LP resource redistribution, and providing the optimised solutions to ERP.
import React, { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, post } from '../server/frontend/src/api';
import FarmMap, { MapField } from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, PageTitle, Panel, Row, Select, Tabs, notify, notifyError, SERIES } from '../server/frontend/src/components/ui';

interface DecisionField extends MapField { soil_no: string }
interface YieldPrediction {
  field_id: number; soil_no: string; crop: string; area_ha: number; yield_t_ha: number;
  /** the input set of the network that predicted the field: tillers (tillering over) or early */
  inputs: string; stage: string; spad: number; max_tillers: number | null;
}
interface YieldModel { key: string; label: string; features: string[]; rmse: number | null; fields: number }
interface YieldView {
  predictions: YieldPrediction[];
  totals: Array<{ crop: string; tonnes: number }>; rmse: number; samples: number; trained_at: string; retrained: boolean;
  loss: Array<{ epoch: number; mse: number }> | null;
  /** one network per input set */
  models: YieldModel[];
  /** inputs of the history that are not known for the current season, with the reason */
  left_out: Array<{ input: string; reason: string }>;
  unpredicted: Array<{ field_id: number; soil_no: string; reason: string }>;
}
interface FertilityView {
  variables: string[]; vip: number[]; coefficients: number[]; rmse: number; et0: number;
  grades: Array<{ grade: number; fields: number; whc: number; organic_matter: number; yield_index: number }>;
  fields: Array<{ field_id: number; soil_no: string; grade: number; fertility_index: number; taw_mm: number; irrigation_interval_days: number; recommendations: string[] }>;
}
interface AllocationView { unit: string; balance: Array<{ name: string; available: number; required: number; after: number }>; transfers: Row[] }

async function toErp(kind: string, data: unknown) {
  try { const r = await post<{ message: string }>('/decision/submit', { kind, data }); notify(r.message); } catch (e) { notifyError(e); }
}

function yieldColor(v: number): string {
  const t = Math.max(0, Math.min(1, (v - 3.5) / 5));
  const r = Math.round(230 - t * 180);
  const g = Math.round(200 - t * 40);
  const b = Math.round(120 - t * 60);
  return `rgb(${r},${g},${b})`;
}

function YieldTab({ fields }: { fields: DecisionField[] }) {
  const [d, setD] = useState<YieldView | null>(null);
  const [busy, setBusy] = useState(false);
  const load = (retrain: boolean) => { setBusy(true); api<YieldView>('/decision/yield' + (retrain ? '?retrain=1' : '')).then(setD).catch(notifyError).finally(() => setBusy(false)); };
  useEffect(() => { load(false); }, []);
  if (!d) return <Loading text="Training BP neural network..." />;
  const pred: Record<number, number> = {};
  d.predictions.forEach((p) => { pred[p.field_id] = p.yield_t_ha; });
  return (
    <div className="grid g2">
      <Panel title="Predicted seed yield by field (t/ha)" extra={
        <div className="row">
          <Button className="btn" disabled={busy} onClick={() => load(true)}>Re-train (self-learning)</Button>
          <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => toErp('yield_prediction', { totals: d.totals, fields: d.predictions })}>Provide to ERP</Button>
        </div>}>
        <FarmMap fields={fields} fillFor={(f) => (pred[f.id] === undefined ? '#c9d1cc' : yieldColor(pred[f.id]))} labelFor={(f) => [f.soil_no, pred[f.id] === undefined ? 'no prediction' : pred[f.id].toFixed(2) + ' t/ha']}
          legend={[{ color: yieldColor(4), label: '≈ 4 t/ha' }, { color: yieldColor(6), label: '≈ 6 t/ha' }, { color: yieldColor(8), label: '≈ 8 t/ha' }]} />
      </Panel>
      <div className="grid" style={{ alignContent: 'start' }}>
        <Panel title="Model">
          <div className="grid g3">
            <div className="kpi"><span className="v">{d.samples}</span><span className="l">Training samples</span></div>
            {d.totals.map((t) => <div key={t.crop} className="kpi"><span className="v">{t.tonnes} t</span><span className="l">Expected {t.crop} seed</span></div>)}
          </div>
          <DataTable rowKey={(m) => m.key} rows={d.models} columns={[
            { key: 'label', label: 'Network inputs' },
            { key: 'net', label: 'Layers', render: (m) => m.features.length + '-8-1' },
            { key: 'fields', label: 'Fields', align: 'right' },
            { key: 'rmse', label: 'RMSE t/ha (training)', align: 'right' }]} />
          <div className="small muted" style={{ marginTop: 6 }}>BP neural networks trained on the yield history · {String(d.trained_at).slice(0, 19)} {d.retrained ? '(just now)' : '(stored models)'}.
            Peak tillers are used once a field is past tillering (CPS growth stage).</div>
          {d.left_out.length > 0 && (
            <Alert severity="info" sx={{ mt: 1 }}>
              Not used, because not known for the current season (never estimated):
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{d.left_out.map((x) => <li key={x.input}><b>{x.input.replace(/_/g, ' ')}</b>: {x.reason}</li>)}</ul>
            </Alert>
          )}
          {d.unpredicted.length > 0 && (
            <Alert severity="warning" sx={{ mt: 1 }}>No prediction for {d.unpredicted.map((u) => u.soil_no + ' (' + u.reason + ')').join(', ')}.</Alert>
          )}
          {d.loss && d.loss.length > 0 && (
            <ResponsiveContainer width="100%" height={160}>
              <LineChart data={d.loss}><CartesianGrid stroke="#e3e8e4" /><XAxis dataKey="epoch" /><YAxis /><Tooltip />
                <Line dataKey="mse" name="Training MSE" stroke={SERIES[0]} dot={false} /></LineChart>
            </ResponsiveContainer>
          )}
        </Panel>
        <Panel title="Predictions">
          <DataTable maxHeight={300} rowKey={(r) => r.field_id} rows={d.predictions} columns={[
            { key: 'soil_no', label: 'Soil no.' }, { key: 'crop', label: 'Crop' }, { key: 'area_ha', label: 'ha', align: 'right' },
            { key: 'stage', label: 'Stage' }, { key: 'spad', label: 'SPAD', align: 'right' },
            { key: 'max_tillers', label: 'Peak tillers', align: 'right', render: (r) => (r.max_tillers === null ? 'in tillering' : r.max_tillers) },
            { key: 'yield_t_ha', label: 't/ha', align: 'right' }]} />
        </Panel>
      </div>
    </div>
  );
}

function FertilityTab() {
  const [d, setD] = useState<FertilityView | null>(null);
  useEffect(() => { api<FertilityView>('/decision/fertility').then(setD).catch(notifyError); }, []);
  if (!d) return <Loading text="Running PLS regression..." />;
  const vip = d.variables.map((v, i) => ({ name: v.replace(/_/g, ' '), VIP: d.vip[i], coef: d.coefficients[i] }));
  return (
    <div className="grid g2">
      <div className="grid" style={{ alignContent: 'start' }}>
        <Panel title="Partial least squares: what drives yield (VIP)" extra={
          <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => toErp('soil_fertility', { grades: d.grades, fields: d.fields })}>Provide to ERP</Button>}>
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={vip} layout="vertical" margin={{ left: 60 }}>
              <CartesianGrid stroke="#e3e8e4" horizontal={false} /><XAxis type="number" /><YAxis type="category" dataKey="name" width={150} />
              <Tooltip /><Bar dataKey="VIP" fill={SERIES[0]} />
            </BarChart>
          </ResponsiveContainer>
          <div className="small muted">PLS RMSE {d.rmse} · reference evapotranspiration {d.et0} mm/day</div>
        </Panel>
        <Panel title="Land grades">
          <DataTable rowKey={(g) => g.grade} rows={d.grades} columns={[
            { key: 'grade', label: 'Grade' }, { key: 'fields', label: 'Fields', align: 'right' },
            { key: 'whc', label: 'Water holding mm/m', align: 'right' }, { key: 'organic_matter', label: 'Organic matter %', align: 'right' },
            { key: 'yield_index', label: 'Yield index', align: 'right' }]} />
        </Panel>
      </div>
      <Panel title="Water holding capacity and soil fertility measures (lowest fertility first)">
        <DataTable maxHeight={620} rowKey={(r) => r.field_id} rows={d.fields} columns={[
          { key: 'soil_no', label: 'Soil no.' }, { key: 'grade', label: 'Grade', align: 'right' },
          { key: 'fertility_index', label: 'Fertility idx', align: 'right' }, { key: 'taw_mm', label: 'Avail. water mm', align: 'right' },
          { key: 'irrigation_interval_days', label: 'Irrig. interval d', align: 'right' },
          { key: 'recommendations', label: 'Measures', render: (r) => <span style={{ whiteSpace: 'normal' }}>{r.recommendations.join('; ')}</span> }]} />
      </Panel>
    </div>
  );
}

function AllocationTab() {
  const [res, setRes] = useState('labor');
  const [d, setD] = useState<AllocationView | null>(null);
  useEffect(() => { setD(null); api<AllocationView>('/decision/allocation?resource=' + res).then(setD).catch(notifyError); }, [res]);
  return (
    <Panel title="Resource redistribution (linear programming)" extra={
      <div className="row">
        <Select label="Resource" value={res} onChange={setRes} options={[{ value: 'labor', label: 'Manpower' }, { value: 'equipment', label: 'Equipment' }, { value: 'water', label: 'Water' }]} />
        {d && <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => toErp('allocation_' + res, d)}>Provide to ERP</Button>}
      </div>}>
      {!d ? <Loading /> : (
        <div className="grid g2">
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={d.balance} margin={{ top: 10 }}>
              <CartesianGrid stroke="#e3e8e4" vertical={false} /><XAxis dataKey="name" tick={{ fontSize: 11 }} /><YAxis unit={' ' + d.unit} width={90} />
              <Tooltip /><Legend />
              <Bar dataKey="available" name="Available" fill={SERIES[0]} />
              <Bar dataKey="required" name="Required (current 5-day plan)" fill={SERIES[1]} />
              <Bar dataKey="after" name="After redistribution" fill={SERIES[2]} />
            </BarChart>
          </ResponsiveContainer>
          <div>
            <h4>Optimal transfers</h4>
            <DataTable rows={d.transfers} empty="No surplus can cover a deficit — balance is already optimal or resources are short overall." columns={[
              { key: 'from', label: 'From' }, { key: 'to', label: 'To' }, { key: 'quantity', label: 'Quantity (' + d.unit + ')', align: 'right' }]} />
            {d.balance.some((b) => b.after < b.required) && (
              <Alert severity="warning" style={{ marginTop: 10 }}>
                Remaining shortage: {d.balance.filter((b) => b.after < b.required).map((b) => `${b.name} ${Math.round(b.required - b.after)} ${d.unit}`).join(', ')}.
                Request additional resources from ERP.
              </Alert>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

export default function Decision() {
  const [tab, setTab] = useState('yield');
  const [fields, setFields] = useState<DecisionField[]>([]);
  useEffect(() => { api<DecisionField[]>('/farm/fields').then(setFields).catch(notifyError); }, []);
  return (
    <div>
      <PageTitle>Decision support and ERP optimisation</PageTitle>
      <Tabs tabs={[{ key: 'yield', label: 'Yield prediction (BPNN)' }, { key: 'soil', label: 'Soil fertility & water (PLS)' },
        { key: 'alloc', label: 'Resource redistribution (LP)' }]} active={tab} onChange={setTab} />
      {tab === 'yield' && <YieldTab fields={fields} />}
      {tab === 'soil' && <FertilityTab />}
      {tab === 'alloc' && <AllocationTab />}
    </div>
  );
}
