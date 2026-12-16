// CPS prediction and simulation (SRS 5.5, CPS-028 .. CPS-035): prediction runs (yield, growth, pest risk, harvest date)
// with their accuracy against what was later measured, a production-scenario builder (Monte-Carlo, P10/P50/P90),
// the recorded simulation history and the existing simulators (plan, growth, response, pest). Every number here is
// predicted or simulated, never measured; the badges say so (SRS 12.5).
import React, { useState } from 'react';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import { post } from '../server/frontend/src/api';
import { DataTable, Loading, Modal, PageTitle, Panel, Tabs } from '../server/frontend/src/components/ui';
import { useApi, useQueryParam, money } from '../server/frontend/src/components/common';
import { HBars, useAction } from '../server/frontend/src/components/kit';
import { GrowthSimulation, PestSimulation, PlanSimulation, ResponseSimulation } from './CpsPages';
import { BasisBadge, CAT, Dot, RecordButton, TimeChart, n1 } from './cpsKit';
import { Accuracy, Prediction, PredictionRun, ScenarioOptions, ScenarioResponse, ScenarioSettings, SimulationFull, SimulationRow } from './types';

const KIND_LABEL: Record<string, string> = { yield: 'Yield (t/ha)', growth: 'Leaves in 14 days', pest_risk: 'Pest risk in 7 days', harvest_date: 'Harvest date' };

// ------------------------------------------------------------------ predictions
function RunModal({ run, onClose }: { run: string; onClose: () => void }) {
  const [kind, setKind] = useState('yield');
  const [rows] = useApi<Prediction[]>('/cps/predictions?run_no=' + encodeURIComponent(run) + '&kind=' + kind);
  return (
    <Modal wide title={'Prediction run ' + run} onClose={onClose}>
      <div className="row">
        <TextField select value={kind} onChange={(e) => setKind(e.target.value)} inputProps={{ 'aria-label': 'Kind' }}>
          {Object.keys(KIND_LABEL).map((k) => <MenuItem key={k} value={k}>{KIND_LABEL[k]}</MenuItem>)}
        </TextField>
        <BasisBadge basis="predicted" />
      </div>
      {!rows ? <Loading /> : (
        <DataTable rows={rows} rowKey={(p) => p.id} maxHeight={480} columns={[
          { key: 'soil_no', label: 'Field' }, { key: 'crop', label: 'Crop' }, { key: 'target_date', label: 'For' },
          { key: 'value', label: 'Predicted', align: 'right', render: (p) => <b>{n1(p.value)}</b> },
          { key: 'band', label: 'Range', render: (p) => (p.low === null ? '-' : <span className="small muted">{n1(p.low)}–{n1(p.high)}</span>) },
          { key: 'unit', label: 'Unit' },
          { key: 'actual_value', label: 'Actual', align: 'right', render: (p) => (p.actual_value === null ? <span className="muted">pending</span> : <span>{n1(p.actual_value)} <BasisBadge basis="measured" /></span>) },
          { key: 'model', label: 'Model', render: (p) => <span className="small muted">{p.model}</span> },
          { key: 'detail', label: 'Detail', render: (p) => <span className="small">{p.detail || ''}</span> }]} />
      )}
    </Modal>
  );
}

export function PredictionsTab() {
  const [runs, reload] = useApi<PredictionRun[]>('/cps/predictions/runs');
  const [acc, reloadAcc] = useApi<Accuracy>('/cps/predictions/accuracy');
  const [open, setOpen] = useState<string | null>(null);
  const [run, busy] = useAction(() => { reload(); reloadAcc(); });
  const pairs = acc ? acc.yield_pairs.slice().reverse().map((p) => ({ t: p.soil_no + ' ' + p.target_date.slice(0, 10), pred: p.value, low: p.low, high: p.high, actual: p.actual_value })) : [];
  return (
    <div>
      <Panel title="Prediction runs" extra={<Button className="btn btn-primary" disabled={busy} onClick={() => run(() => post<{ run_no: string; n: number }>('/cps/predictions/run', {}), (r) => 'Run ' + r.run_no + ': ' + r.n + ' predictions')} variant="contained" color="primary">Run predictions now</Button>}>
        <p className="small muted">A run is made every day by the CPS jobs; each run stores yield, growth, pest-risk and harvest-date predictions per field. They are reconciled with what is measured later (harvests, growth surveys, pest records).</p>
        {!runs ? <Loading /> : (
          <DataTable rows={runs} rowKey={(r) => r.run_no} maxHeight={300} onRowClick={(r) => setOpen(r.run_no)} columns={[
            { key: 'run_no', label: 'Run' }, { key: 'made_at', label: 'Made', render: (r) => r.made_at.slice(0, 16).replace('T', ' ') },
            { key: 'made_by', label: 'By', render: (r) => r.made_by || 'CPS jobs' }, { key: 'kinds', label: 'Kinds' },
            { key: 'fields', label: 'Fields', align: 'right' }, { key: 'n', label: 'Predictions', align: 'right' },
            { key: 'production_t', label: 'Seed production t', align: 'right', render: (r) => n1(r.production_t) },
            { key: 'reconciled', label: 'With actuals', align: 'right' }]} />
        )}
      </Panel>
      <div className="grid g2">
        <Panel title="Model accuracy" extra={<span className="small muted">against measured outcomes</span>}>
          {!acc ? <Loading /> : (
            <DataTable rows={acc.models} rowKey={(m) => m.kind + m.model} empty="No outcome measured yet" columns={[
              { key: 'kind', label: 'Prediction', render: (m) => KIND_LABEL[m.kind] || m.kind }, { key: 'model', label: 'Model', render: (m) => <span className="small">{m.model}</span> },
              { key: 'n', label: 'n', align: 'right' }, { key: 'mae', label: 'MAE', align: 'right', render: (m) => n1(m.mae) },
              { key: 'mape_pct', label: 'MAPE %', align: 'right', render: (m) => n1(m.mape_pct) },
              { key: 'in_band_pct', label: 'In range %', align: 'right', render: (m) => n1(m.in_band_pct) },
              { key: 'hit_rate_pct', label: 'Hit rate %', align: 'right', render: (m) => n1(m.hit_rate_pct) }]} />
          )}
          <p className="small muted">MAE: mean absolute error. MAPE: mean absolute percentage error. In range: share of actuals inside the predicted range. Hit rate: pest risk forecasts that were followed (or not) by a recorded infestation.</p>
        </Panel>
        <Panel title="Yield: predicted against harvested" extra={<span><BasisBadge basis="predicted" /> <BasisBadge basis="measured" /></span>}>
          {pairs.length ? <TimeChart rows={pairs} series={[{ key: 'pred', label: 'Predicted t/ha', color: CAT[0], dashed: true }, { key: 'actual', label: 'Harvested t/ha', color: CAT[2] }]}
            height={230} xFmt={(x) => x.split(' ')[0]} /> : <p className="muted">No yield prediction has been reconciled yet.</p>}
        </Panel>
      </div>
      {open && <RunModal run={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ production scenarios
const blank = (i: number): ScenarioSettings => ({ name: i === 0 ? 'Current practice' : 'Scenario ' + (i + 1), weather: 'normal', irrigation: 'normal', n_rate: '', pest_control: 'standard', weeding: true });

export function ScenariosTab() {
  const [opts] = useApi<ScenarioOptions>('/cps/scenarios/options');
  const [crop, setCrop] = useState('rice');
  const [runs, setRuns] = useState(300);
  const [list, setList] = useState<ScenarioSettings[]>([blank(0), { ...blank(1), name: 'Dry season, full irrigation', weather: 'dry', irrigation: 'full' }]);
  const [out, setOut] = useState<ScenarioResponse | null>(null);
  const [run, busy] = useAction();
  if (!opts) return <Loading />;
  const set = (i: number, k: keyof ScenarioSettings, v: unknown) => setList(list.map((s, j) => (j === i ? { ...s, [k]: v } : s)));
  const simulate = () => run(() => post<ScenarioResponse>('/cps/scenarios', { crop, runs, scenarios: list }).then((r) => { setOut(r); return r; }));
  const sel = (i: number, k: 'weather' | 'irrigation' | 'pest_control', o: Record<string, { label: string }>) => (
    <TextField select value={list[i][k]} onChange={(e) => set(i, k, e.target.value)} inputProps={{ 'aria-label': k }}>{Object.keys(o).map((x) => <MenuItem key={x} value={x}>{o[x].label}</MenuItem>)}</TextField>
  );
  return (
    <div>
      <Panel title="Production scenarios" extra={<span className="row">
        <TextField select value={crop} onChange={(e) => setCrop(e.target.value)} inputProps={{ 'aria-label': 'Crop' }}><MenuItem value="rice">Rice</MenuItem><MenuItem value="wheat">Wheat</MenuItem><MenuItem value="all">Both crops</MenuItem></TextField>
        <label className="small">runs <TextField type="number" value={runs} onChange={(e) => setRuns(Number(e.target.value))} style={{ width: 70 }} inputProps={{ min: 50, max: 1000, step: 50 }} /></label>
        <Button className="btn" disabled={list.length >= 6} onClick={() => setList([...list, blank(list.length)])}>Add scenario</Button>
        <Button className="btn btn-primary" disabled={busy} onClick={simulate} variant="contained" color="primary">Simulate</Button>
      </span>}>
        <p className="small muted">Each scenario is simulated from today's state of every field (growth, nutrition, pests, weeds, soil water) to harvest, with the weather drawn at random {runs} times.
          Nitrogen empty = current practice. Results are simulations; they do not change any plan or record.</p>
        <Table className="table" size="small">
          <TableHead><TableRow><TableCell component="th">Name</TableCell><TableCell component="th">Weather</TableCell><TableCell component="th">Irrigation</TableCell><TableCell component="th">N kg/ha</TableCell><TableCell component="th">Pest control</TableCell><TableCell component="th">Weeding</TableCell><TableCell component="th" /></TableRow></TableHead>
          <TableBody>{list.map((s, i) => (
            <TableRow key={i}>
              <TableCell><TextField type="text" value={s.name} onChange={(e) => set(i, 'name', e.target.value)} inputProps={{ maxLength: 60, 'aria-label': 'Name' }} /></TableCell>
              <TableCell>{sel(i, 'weather', opts.weather)}</TableCell><TableCell>{sel(i, 'irrigation', opts.irrigation)}</TableCell>
              <TableCell><TextField type="number" value={s.n_rate} placeholder="current" style={{ width: 80 }} onChange={(e) => set(i, 'n_rate', e.target.value === '' ? '' : Number(e.target.value))} inputProps={{ min: 0, max: 300, 'aria-label': 'Nitrogen' }} /></TableCell>
              <TableCell>{sel(i, 'pest_control', opts.pest_control)}</TableCell>
              <TableCell><Checkbox size="small" checked={s.weeding} onChange={(e) => set(i, 'weeding', e.target.checked)} inputProps={{ 'aria-label': 'Weeding' }} /></TableCell>
              <TableCell>{list.length > 1 && <Button className="btn btn-sm" onClick={() => setList(list.filter((_, j) => j !== i))} size="small">Remove</Button>}</TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      </Panel>
      {busy && !out && <Loading text="Simulating ..." />}
      {out && (
        <Panel title={'Result · ' + out.fields + ' fields · ' + out.area_ha + ' ha · ' + out.runs + ' runs'} extra={<span className="row"><BasisBadge basis="simulated" />
          <RecordButton kind="scenario" title={'Scenario comparison · ' + out.crop + ' · ' + out.scenarios.length + ' scenarios'}
            params={{ crop: out.crop, runs: out.runs, scenarios: out.scenarios.map((s) => s.settings) }}
            summary={out.scenarios.map((s) => ({ name: s.name, production_t: s.production_t.mean, p10: s.production_t.p10, p90: s.production_t.p90, margin: s.margin }))}
            result={{ ...out, options: undefined }} /></span>}>
          <HBars rows={out.scenarios.map((s) => ({ name: s.name, p50: s.production_t.p50 }))} labelKey="name" valueKey="p50" unit="t (P50)" color={CAT[0]} />
          <DataTable rows={out.scenarios} rowKey={(s) => s.name} columns={[
            { key: 'name', label: 'Scenario', render: (s) => (s.name === out.best ? <Dot color={CAT[2]}><b>{s.name}</b> (best margin)</Dot> : s.name) },
            { key: 'p10', label: 'P10 t', align: 'right', render: (s) => n1(s.production_t.p10) }, { key: 'p50', label: 'P50 t', align: 'right', render: (s) => <b>{n1(s.production_t.p50)}</b> },
            { key: 'p90', label: 'P90 t', align: 'right', render: (s) => n1(s.production_t.p90) }, { key: 'y', label: 't/ha', align: 'right', render: (s) => s.yield_t_ha },
            { key: 'water', label: 'Water m³', align: 'right', render: (s) => money(s.water_m3) }, { key: 'cost', label: 'Cost', align: 'right', render: (s) => money(s.cost) },
            { key: 'margin', label: 'Margin', align: 'right', render: (s) => money(s.margin) }, { key: 'mha', label: 'per ha', align: 'right', render: (s) => money(s.margin_per_ha) },
            { key: 'vs', label: 'vs first', align: 'right', render: (s) => (s.vs_first.production_pct > 0 ? '+' : '') + s.vs_first.production_pct + ' %' }]} />
        </Panel>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ recorded simulations
function SimulationModal({ id, onClose }: { id: number; onClose: () => void }) {
  const [s] = useApi<SimulationFull>('/cps/simulations/' + id);
  return (
    <Modal wide title={s ? s.sim_no + ' · ' + s.title : 'Simulation'} onClose={onClose}>
      {!s ? <Loading /> : <>
        <p className="small"><BasisBadge basis="simulated" /> {s.kind} · recorded {s.created_at.slice(0, 16).replace('T', ' ')} by {s.created_by_name || '-'}{s.note ? ' · ' + s.note : ''}</p>
        <h4>Parameters</h4><pre className="code">{JSON.stringify(s.params, null, 2)}</pre>
        {s.summary !== null && <><h4>Summary</h4><pre className="code">{JSON.stringify(s.summary, null, 2)}</pre></>}
        <h4>Result</h4><pre className="code" style={{ maxHeight: 360 }}>{JSON.stringify(s.result, null, 2)}</pre>
      </>}
    </Modal>
  );
}

export function HistoryTab() {
  const [kind, setKind] = useState('');
  const [rows] = useApi<SimulationRow[]>('/cps/simulations' + (kind ? '?kind=' + kind : ''));
  const [open, setOpen] = useState<number | null>(null);
  return (
    <Panel title="Recorded simulations" extra={<TextField select value={kind} onChange={(e) => setKind(e.target.value)} inputProps={{ 'aria-label': 'Kind' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All kinds</MenuItem>
      {['scenario', 'plan', 'growth', 'response', 'pest'].map((k) => <MenuItem key={k} value={k}>{k}</MenuItem>)}</TextField>}>
      {!rows ? <Loading /> : (
        <DataTable rows={rows} rowKey={(r) => r.id} maxHeight={560} empty="Nothing recorded yet: use Record result on a simulation" onRowClick={(r) => setOpen(Number(r.id))} columns={[
          { key: 'sim_no', label: 'No.' }, { key: 'kind', label: 'Kind' }, { key: 'title', label: 'Title' },
          { key: 'created_at', label: 'Recorded', render: (r) => r.created_at.slice(0, 16).replace('T', ' ') }, { key: 'created_by_name', label: 'By' },
          { key: 'note', label: 'Note', render: (r) => <span className="small">{r.note || ''}</span> }]} />
      )}
      {open !== null && <SimulationModal id={open} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

export default function SimulationPage() {
  const [tab, setTab] = useQueryParam('tab', 'predictions');
  return (
    <div>
      <PageTitle right={<BasisBadge basis="simulated" text="predictions and simulations, not measurements" />}>Prediction &amp; simulation</PageTitle>
      <Tabs tabs={[{ key: 'predictions', label: 'Predictions' }, { key: 'scenarios', label: 'Production scenarios' }, { key: 'plan', label: 'Plan simulation' },
        { key: 'growth', label: 'Growth simulation' }, { key: 'response', label: 'Fertiliser & irrigation response' }, { key: 'pest', label: 'Pest spread' },
        { key: 'history', label: 'Recorded results' }]} active={tab} onChange={setTab} />
      {tab === 'predictions' && <PredictionsTab />}
      {tab === 'scenarios' && <ScenariosTab />}
      {tab === 'plan' && <PlanSimulation />}
      {tab === 'growth' && <GrowthSimulation />}
      {tab === 'response' && <ResponseSimulation />}
      {tab === 'pest' && <PestSimulation />}
      {tab === 'history' && <HistoryTab />}
    </div>
  );
}
