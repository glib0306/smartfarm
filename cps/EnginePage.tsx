// CPS tabs built on the formula library (server/backend/core/formulas, the two engineering references):
//  - Water balance: daily FAO-56 Penman-Monteith ET0 from the weather station, the root-zone balance of each upland field
//    (soil probes fused by a Kalman filter), days to stress on the forecast and an irrigation proposal; paddy fields: daily
//    water need against the measured water level
//  - Greenhouse climate: VPD, dew point, PPFD and daily light integral per house against its limits
//  - Sensor health: flat lines, outliers against the sensor's own week and against its peers
//  - Formula library: every formula with its source, units and worked example, evaluated with your own inputs
// Each result carries its basis: OK (measured), ESTIMATED (a value was missing and a stated default used), STALE, NOT_APPLICABLE.
import React, { useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { post } from '../server/frontend/src/api';
import { DataTable, Loading, Panel, StatusPill, notifyError } from '../server/frontend/src/components/ui';
import { Kpi, useApi } from '../server/frontend/src/components/common';
import { BasisBadge, CAT, TimeChart, ago, metricLabel, n1 } from './cpsKit';

// ------------------------------------------------------------------ water balance
interface Et0Day { date: string; tmax?: number | null; tmin?: number | null; rh?: number | null; u2?: number | null; rs?: number | null; rain: number | null; et0: number | null; status: string; notes: string[]; conditions?: string }
interface Proposal { action: string; net_mm: number; gross_mm?: number; volume_m3?: number; pump_hours?: number | null; by?: string }
interface WbField {
  id: number; soil_no: string; crop: string; cultivar: string; area_ha: number; season_pct: number | null; kc: number | null; root_m: number | null;
  status: string; reason?: string; etc_today_mm?: number | null;
  // paddy
  percolation_mm?: number; water_need_mm_day?: number; ponded_mm?: number | null; measured_on?: string | null; reserve_days?: number | null;
  // upland
  taw_mm?: number; raw_mm?: number; dr_mm?: number; dr_sd_mm?: number; ks?: number; deep_percolation_mm?: number; probe_days?: number;
  last_probe?: { date: string; theta_pct: number; dr_measured: number } | null; days_to_stress?: number | null;
  probe_conflicts?: number; probe_check?: { probe_mm: number; model_mm: number; hint: string } | null;
  season_etc_mm?: number; season_rain_mm?: number; season_irrigation_mm?: number; proposal: Proposal | null;
}
interface WbResponse {
  location: { lat: number; elevation: number; source: string };
  settings: { field_capacity_pct: number; irrigation_efficiency: number; paddy_percolation_mm: number; running_pump_flow_m3h: number | null };
  et0: { days: Et0Day[]; forecast: Et0Day[]; mean_mm: number | null }; fields: WbField[]; method: string;
}

function needOf(f: WbField): string {
  if (f.proposal) return 'irrigate';
  if (f.probe_check) return 'check probe';
  if (f.days_to_stress === 0) return 'stress';
  return f.status;
}

export function WaterBalanceTab() {
  const [d] = useApi<WbResponse>('/cps/water-balance');
  const [crop, setCrop] = useState('all');
  if (!d) return <Loading text="Computing the water balance..." />;
  const rows = d.et0.days.map((x) => ({ t: x.date, et0: x.et0, rain: x.rain })).concat(d.et0.forecast.map((x) => ({ t: x.date, et0: null, rain: null, fc: x.et0 } as any)));
  const fields = d.fields.filter((f) => crop === 'all' || f.crop === crop).sort((a, b) => Number(!!b.proposal) - Number(!!a.proposal) || (a.days_to_stress === undefined || a.days_to_stress === null ? 99 : a.days_to_stress) - (b.days_to_stress === undefined || b.days_to_stress === null ? 99 : b.days_to_stress));
  const props = d.fields.filter((f) => f.proposal);
  const crops = Array.from(new Set(d.fields.map((f) => f.crop)));
  const est = d.et0.days.filter((x) => x.status !== 'OK').length;
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Reference ET0 (14 days)" value={n1(d.et0.mean_mm)} unit="mm/day" sub={est ? est + ' of ' + d.et0.days.length + ' days estimated' : 'all days measured'} />
        <Kpi label="Fields to irrigate" value={props.length} tone={props.length ? 'bad' : 'good'} sub={d.fields.filter((f) => f.probe_check).length + ' probe(s) to check'} />
        <Kpi label="Irrigation efficiency" value={Math.round(d.settings.irrigation_efficiency * 100) + ' %'} sub={'field capacity ' + d.settings.field_capacity_pct + ' % vol'} />
        <Kpi label="Site" value={d.location.lat + '° · ' + d.location.elevation + ' m'} sub={d.location.source} tone={/default/.test(d.location.source) ? 'bad' : null} />
      </div>
      <Panel title="Reference evapotranspiration (FAO-56 Penman-Monteith)" extra={<BasisBadge basis="measured" text="station; forecast dashed" />}>
        <TimeChart rows={rows} series={[{ key: 'et0', label: 'ET0 mm/day', color: CAT[0] }, { key: 'fc', label: 'ET0 forecast', color: CAT[1], dashed: true }]} unit="mm" height={170} xFmt={(x) => x.slice(5)} />
        <p className="small muted">{d.et0.days.filter((x) => x.notes && x.notes.length).slice(-1).map((x) => 'Latest estimated day: ' + x.notes.join('; ') + '.')}</p>
      </Panel>
      <Panel title="Fields" extra={<TextField select value={crop} onChange={(e) => setCrop(e.target.value)} inputProps={{ 'aria-label': 'Crop' }}>
        <MenuItem value="all">all crops</MenuItem>{crops.map((c) => <MenuItem key={c} value={c}>{c}</MenuItem>)}</TextField>}>
        <DataTable rows={fields} rowKey={(f) => f.id} maxHeight={520} columns={[
          { key: 'soil_no', label: 'Field', render: (f) => <span>{f.soil_no} <span className="muted small">{f.cultivar}</span></span> },
          { key: 'season_pct', label: 'Season', align: 'right', render: (f) => (f.season_pct === null ? '-' : f.season_pct + ' %') },
          { key: 'kc', label: 'Kc', align: 'right', render: (f) => n1(f.kc) },
          { key: 'etc', label: 'ETc today', align: 'right', render: (f) => n1(f.etc_today_mm, ' mm') },
          { key: 'state', label: 'Water state', render: (f) => (f.crop === 'rice'
            ? <span>ponded {n1(f.ponded_mm, ' mm')} · need {n1(f.water_need_mm_day, ' mm/d')} · {f.reserve_days === null || f.reserve_days === undefined ? '-' : f.reserve_days + ' days reserve'}</span>
            : <span title={'TAW ' + n1(f.taw_mm) + ' mm, RAW ' + n1(f.raw_mm) + ' mm'}>depletion {n1(f.dr_mm)} ± {n1(f.dr_sd_mm)} of {n1(f.raw_mm)} mm{f.last_probe ? ' · probe ' + n1(f.last_probe.theta_pct) + ' %' : ''}{f.probe_check ? <span className="text-bad"> (probe says {n1(f.probe_check.probe_mm)} mm)</span> : null}</span>) },
          { key: 'stress', label: 'Days to stress', align: 'right', render: (f) => (f.days_to_stress === null || f.days_to_stress === undefined ? (f.crop === 'rice' ? '-' : '> forecast') : f.days_to_stress) },
          { key: 'season', label: 'Season ETc / rain / irrig.', align: 'right', render: (f) => n1(f.season_etc_mm) + ' / ' + n1(f.season_rain_mm) + ' / ' + n1(f.season_irrigation_mm) },
          { key: 'need', label: '', render: (f) => <span title={(f.probe_check ? f.probe_check.hint : f.reason) || ''}><StatusPill status={needOf(f)} /></span> }]} />
        <p className="small muted">{d.method}. Paddy fields are flooded, so the root-zone depletion does not apply; their need is ETc plus percolation
          ({d.settings.paddy_percolation_mm} mm/day) against the measured water level. Settings: farm.latitude, farm.elevation_m, cps.field_capacity_pct,
          cps.irrigation_efficiency, cps.paddy_percolation_mm. <i>Check probe</i>: the latest probe reading is more than 3σ from what the balance
          predicted; the balance then leans on the model, so look at the probe (placement, calibration) or at this soil's field capacity.</p>
      </Panel>
      {props.length > 0 && <Panel title="Irrigation proposals">
        <DataTable rows={props} rowKey={(f) => f.id} columns={[
          { key: 'soil_no', label: 'Field' }, { key: 'action', label: 'Action', render: (f) => (f.proposal as Proposal).action },
          { key: 'net', label: 'Net mm', align: 'right', render: (f) => n1((f.proposal as Proposal).net_mm) },
          { key: 'gross', label: 'Gross mm', align: 'right', render: (f) => n1((f.proposal as Proposal).gross_mm) },
          { key: 'vol', label: 'Volume m³', align: 'right', render: (f) => n1((f.proposal as Proposal).volume_m3) },
          { key: 'pump', label: 'Pump time', align: 'right', render: (f) => n1((f.proposal as Proposal).pump_hours, ' h') },
          { key: 'by', label: 'By', render: (f) => (f.proposal as Proposal).by || '-' }]} />
        <p className="small muted">A proposal only: irrigation is scheduled in MES and the pumps are switched through the ACS.</p>
      </Panel>}
    </div>
  );
}

// ------------------------------------------------------------------ greenhouse climate
interface House {
  id: number; code: string; name: string; status: string; measured_at: string | null; temperature: number | null; humidity: number | null; co2: number | null;
  vpd_kpa: number | null; dew_point: number | null; ppfd: number | null; dli_today: number | null; dli_yesterday: number | null; warnings: string[]; note?: string;
}
export function GreenhouseClimateTab() {
  const [d] = useApi<{ ppfd_factor: number; houses: House[] }>('/cps/greenhouse-climate');
  if (!d) return <Loading />;
  return (
    <div className="grid g2">
      {d.houses.map((h) => (
        <Panel key={h.id} title={h.name} extra={<StatusPill status={h.status} />}>
          <div className="kpi-row">
            <Kpi label="Vapour pressure deficit" value={n1(h.vpd_kpa)} unit="kPa" sub={n1(h.temperature, ' °C') + ' · ' + n1(h.humidity, ' % RH')} />
            <Kpi label="Dew point" value={n1(h.dew_point)} unit="°C" sub={h.temperature !== null && h.dew_point !== null ? n1(h.temperature - h.dew_point, ' K margin') : ''} />
            <Kpi label="Light (PPFD)" value={n1(h.ppfd)} unit="µmol/m²/s" sub={'CO₂ ' + n1(h.co2, ' ppm')} />
            <Kpi label="Daily light integral" value={n1(h.dli_today)} unit="mol/m²" sub={'yesterday ' + n1(h.dli_yesterday)} />
          </div>
          {h.warnings.length > 0 ? <ul className="small">{h.warnings.map((w) => <li key={w} className="text-bad">{w}</li>)}</ul> : <p className="small muted">Within the house's limits.</p>}
          <p className="small muted">Measured {ago(h.measured_at)}. {h.note}</p>
        </Panel>
      ))}
      {!d.houses.length && <Panel><p className="muted">No greenhouses registered.</p></Panel>}
    </div>
  );
}

// ------------------------------------------------------------------ sensor health
interface Finding { sensor_id: number; sensor_no: string; kind: string; metric: string; latest: number | null; smoothed: number | null; readings: number; issues: Array<{ check: string; severity: string; detail: string }> }
export function SensorHealthTab() {
  const [hours, setHours] = useState(24);
  const [d] = useApi<{ hours: number; series_checked: number; findings: Finding[]; method: string }>('/cps/sensor-health?hours=' + hours);
  const sel = <TextField select value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} inputProps={{ 'aria-label': 'Period' }}>
    {[6, 24, 72].map((h) => <MenuItem key={h} value={String(h)}>{h} h</MenuItem>)}</TextField>;
  if (!d || d.hours !== hours) return <Panel title="Sensor health" extra={sel}><Loading /></Panel>;
  const sev = (f: Finding) => (f.issues.some((i) => i.severity === 'critical') ? 'critical' : f.issues.some((i) => i.severity === 'warning') ? 'warning' : 'info');
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Series checked" value={d.series_checked} sub={'last ' + hours + ' h'} />
        <Kpi label="Warnings" value={d.findings.filter((f) => sev(f) !== 'info').length} tone={d.findings.some((f) => sev(f) !== 'info') ? 'bad' : 'good'} />
        <Kpi label="Notes" value={d.findings.filter((f) => sev(f) === 'info').length} />
      </div>
      <Panel title="Findings" extra={sel}>
        <DataTable rows={d.findings} rowKey={(f) => f.sensor_id + f.metric} maxHeight={520} empty="No sensor shows a flat line or an outlier." columns={[
          { key: 'sensor_no', label: 'Sensor', render: (f) => <span>{f.sensor_no} <span className="muted small">{f.kind.replace(/_/g, ' ')}</span></span> },
          { key: 'metric', label: 'Metric', render: (f) => metricLabel(f.metric) },
          { key: 'latest', label: 'Latest', align: 'right', render: (f) => n1(f.latest) },
          { key: 'smoothed', label: 'Smoothed', align: 'right', render: (f) => n1(f.smoothed) },
          { key: 'issues', label: 'Finding', render: (f) => <span>{f.issues.map((i) => <div key={i.check}><StatusPill status={i.severity} /> <b>{i.check}</b>: {i.detail}</div>)}</span> }]} />
        <p className="small muted">{d.method}</p>
      </Panel>
    </div>
  );
}

// ------------------------------------------------------------------ formula library
interface FInput { name: string; unit: string; label: string; type: string }
interface Formula { id: string; source: string; area: string; title: string; inputs: FInput[]; output: string; example: Record<string, unknown> }

function toText(v: unknown): string { return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); }

function FormulaForm({ f }: { f: Formula }) {
  const names = useMemo(() => {
    const out = f.inputs.map((i) => i.name);
    Object.keys(f.example || {}).forEach((k) => { if (out.indexOf(k) < 0) out.push(k); });
    return out;
  }, [f]);
  const [vals, setVals] = useState<Record<string, string>>(() => { const o: Record<string, string> = {}; names.forEach((k) => { o[k] = toText((f.example || {})[k]); }); return o; });
  const [out, setOut] = useState<unknown>(null);
  const [err, setErr] = useState<string | null>(null);
  const meta = (k: string) => f.inputs.find((i) => i.name === k);
  const run = async () => {
    const inputs: Record<string, unknown> = {};
    try {
      names.forEach((k) => {
        const s = (vals[k] || '').trim();
        if (!s) return;
        const m = meta(k);
        const t = m ? m.type : 'auto';
        if (t === 'number') { const v = Number(s); if (!isFinite(v)) throw new Error(k + ' must be a number'); inputs[k] = v; }
        else if (t === 'string') inputs[k] = s;
        else { try { inputs[k] = JSON.parse(s); } catch (e) { if (t === 'auto') inputs[k] = s; else throw new Error(k + ' must be JSON, e.g. [1, 2, 3]'); } }
      });
    } catch (e) { setErr((e as Error).message); return; }
    setErr(null);
    try { const r = await post<{ result: unknown }>('/formulas/' + encodeURIComponent(f.id), { inputs }); setOut(r.result); } catch (e) { notifyError(e); }
  };
  return (
    <div>
      <div className="form-grid">
        {names.map((k) => {
          const m = meta(k);
          const wide = m && (m.type === 'array' || m.type === 'json');
          return <TextField key={k} label={(m ? m.label : k) + (m && m.unit && m.unit !== '-' ? ' (' + m.unit + ')' : '')} value={vals[k] || ''} multiline={!!wide}
            onChange={(e) => setVals({ ...vals, [k]: e.target.value })} helperText={m ? (m.type !== 'number' ? m.type : '') : 'alternative input'} sx={wide ? { gridColumn: '1 / -1' } : undefined} />;
        })}
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <Button className="btn btn-primary" variant="contained" color="primary" onClick={run}>Calculate</Button>
        <Button className="btn" onClick={() => { const o: Record<string, string> = {}; names.forEach((k) => { o[k] = toText((f.example || {})[k]); }); setVals(o); setOut(null); setErr(null); }}>Worked example</Button>
        <span className="muted small">Result in {f.output}</span>
      </div>
      {err && <p className="text-bad small">{err}</p>}
      {out !== null && <pre className="small" style={{ maxHeight: 320, overflow: 'auto', background: 'var(--surface-2)', padding: 10, borderRadius: 6 }}>{JSON.stringify(out, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e4) / 1e4 : v), 2)}</pre>}
    </div>
  );
}

export function FormulaLibrary() {
  const [d] = useApi<{ count: number; formulas: Formula[] }>('/formulas');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  if (!d) return <Loading />;
  const ql = q.toLowerCase();
  const rows = d.formulas.filter((f) => !ql || (f.id + ' ' + f.title + ' ' + f.area + ' ' + f.source).toLowerCase().indexOf(ql) >= 0);
  const cur = d.formulas.find((f) => f.id === sel) || rows[0];
  return (
    <div className="grid g-side-r">
      <Panel title={d.count + ' formulas'} extra={<TextField value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" inputProps={{ 'aria-label': 'Search formulas' }} />}>
        <DataTable rows={rows} rowKey={(f) => f.id} maxHeight={560} selectedKey={cur ? cur.id : undefined} onRowClick={(f) => setSel(f.id)} columns={[
          { key: 'id', label: 'Id' }, { key: 'title', label: 'Formula' }, { key: 'area', label: 'Area' }]} />
        <p className="small muted">E: Smart Farm Agricultural Intelligence Engine (F01–F32). G: Eagle ERP-MES-CPS Mathematical and AI Algorithms (by section).</p>
      </Panel>
      <Panel title={cur ? cur.title : 'Formula'} extra={cur ? <span className="muted small">{cur.id} · {cur.source}</span> : null}>
        {cur ? <FormulaForm key={cur.id} f={cur} /> : <p className="muted">No formula matches.</p>}
      </Panel>
    </div>
  );
}
