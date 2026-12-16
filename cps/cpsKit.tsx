// Shared pieces of the CPS screens (SRS chapter 5):
//  - BasisBadge: says whether a number is measured, predicted, simulated, forecast or planned (SRS 12.5)
//  - SimTag: marks devices of the hardware simulator, which are not physical equipment (AC-018)
//  - TimeChart: hourly series of several sensors on one axis, hover crosshair with all values, legend
//  - RecordButton: records the result of a simulation in the CPS history (CPS-033)
import React, { ReactNode, useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import { post } from '../server/frontend/src/api';
import { Modal, StatusPill } from '../server/frontend/src/components/ui';
import { Field } from '../server/frontend/src/components/common';
import { useAction } from '../server/frontend/src/components/kit';
import { Basis, CommState, SimulationRow } from './types';

/** categorical series colours in fixed order (validated: CVD and normal-vision separation pass; contrast needs legends). */
export const CAT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17'];
export const COMM_COLORS: Record<CommState, string> = { online: '#2f9e44', late: '#e0a100', offline: '#d64545', unknown: '#9aa8a0' };
export const LEVEL_COLORS: Record<string, string> = { low: '#cfe3d4', medium: '#f2c14e', high: '#d64545' };
export const PRIORITY_COLORS: Record<string, string> = { high: '#d64545', medium: '#e0a100', low: '#9aa8a0' };

export interface UserLike { role: string; permissions?: string[] }
export const can = (user: UserLike | null | undefined, key: string): boolean => !!user && (user.role === 'admin' || (user.permissions || []).indexOf(key) >= 0);

export const METRICS: Record<string, { label: string; unit: string; digits: number }> = {
  temperature: { label: 'Air temperature', unit: '°C', digits: 1 }, humidity: { label: 'Humidity', unit: '%', digits: 0 },
  rainfall: { label: 'Rainfall', unit: 'mm', digits: 1 }, wind_speed: { label: 'Wind speed', unit: 'm/s', digits: 1 }, wind_dir: { label: 'Wind direction', unit: '°', digits: 0 },
  solar: { label: 'Solar radiation', unit: 'W/m²', digits: 0 }, pressure: { label: 'Air pressure', unit: 'hPa', digits: 1 },
  soil_moisture: { label: 'Soil moisture', unit: '%', digits: 1 }, soil_temp: { label: 'Soil temperature', unit: '°C', digits: 1 },
  water_level: { label: 'Water level', unit: 'cm', digits: 1 }, water_temp: { label: 'Water temperature', unit: '°C', digits: 1 },
  flow: { label: 'Flow', unit: 'm³/h', digits: 0 }, co2: { label: 'CO₂', unit: 'ppm', digits: 0 }, light: { label: 'Light', unit: 'lux', digits: 0 }
};
export const metricLabel = (m: string): string => (METRICS[m] ? METRICS[m].label : m.replace(/_/g, ' '));
export function fmtMetric(m: string, v: number | null | undefined, unit?: string): string {
  if (v === null || v === undefined || !isFinite(Number(v))) return '-';
  const d = METRICS[m] ? METRICS[m].digits : 1;
  const u = unit === 'C' ? '°C' : unit === 'm3/h' ? 'm³/h' : unit === 'W/m2' ? 'W/m²' : unit || (METRICS[m] ? METRICS[m].unit : '');
  return Number(v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d > 0 && Math.abs(Number(v)) < 1000 ? Math.min(1, d) : 0 }) + (u ? ' ' + u : '');
}
export const n1 = (v: number | null | undefined, unit = ''): string => (v === null || v === undefined ? '-' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 1 }) + unit);
export const hhmm = (s: string | null | undefined): string => (s ? String(s).slice(5, 16).replace('-', '/') : '-');
export function ago(s: string | null | undefined): string {
  if (!s) return 'never';
  const t = new Date(String(s).replace(' ', 'T')).getTime();
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 120) return m + ' min ago';
  if (m < 48 * 60) return Math.round(m / 60) + ' h ago';
  return Math.round(m / 1440) + ' days ago';
}

const BASIS_TEXT: Record<Basis, string> = {
  measured: 'Measured by sensors or surveys', predicted: 'Predicted by a CPS model', simulated: 'Simulated scenario - not a measurement',
  forecast: 'Weather forecast', planned: 'Planned value (ERP plan)', mixed: 'Measured evidence combined with a prediction'
};
export function BasisBadge({ basis, text }: { basis: Basis; text?: ReactNode }) {
  return <span className={'basis basis-' + basis} title={BASIS_TEXT[basis]}>{text || basis}</span>;
}
export function SimTag({ on }: { on: number | boolean | null | undefined }) {
  return on ? <span className="simtag" title="Hardware simulator device - not a physical sensor">SIM</span> : null;
}
export function CommPill({ state }: { state: CommState | string | null | undefined }) {
  return <span className="comm" style={{ ['--c' as string]: COMM_COLORS[(state || 'unknown') as CommState] || '#9aa8a0' }}>{state || 'unknown'}</span>;
}
export function Dot({ color, children }: { color: string; children?: ReactNode }) {
  return <span className="dot-label"><i style={{ background: color }} />{children}</span>;
}
export { StatusPill };

// ------------------------------------------------------------------ time series chart (hourly rows, one column per series)
export interface TSeries { key: string; label: string; color: string; dashed?: boolean }
export interface RefLine { y: number; label: string; color?: string }
const tick = (v: number): string => (Math.abs(v) >= 10000 ? Math.round(v / 1000) + 'k' : Math.abs(v) >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10));

export function TimeChart({ rows, series, xKey = 't', unit = '', height = 220, refs = [], bars = false, xFmt }: {
  rows: Array<Record<string, any>>; series: TSeries[]; xKey?: string; unit?: string; height?: number; refs?: RefLine[]; bars?: boolean; xFmt?: (x: string) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 720;
  const H = height;
  const pad = { l: 44, r: 12, t: 10, b: 24 };
  const { lo, hi } = useMemo(() => {
    const vals: number[] = [];
    rows.forEach((r) => series.forEach((s) => { const v = r[s.key]; if (v !== null && v !== undefined && isFinite(Number(v))) vals.push(Number(v)); }));
    refs.forEach((x) => vals.push(x.y));
    if (!vals.length) return { lo: 0, hi: 1 };
    let a = Math.min(...vals);
    let b = Math.max(...vals);
    if (bars) a = Math.min(0, a);
    if (a === b) { a -= 1; b += 1; }
    const span = b - a;
    return { lo: bars ? a : a - span * 0.08, hi: b + span * 0.08 };
  }, [rows, series, refs, bars]);
  if (!rows.length) return <div className="muted small" style={{ padding: 20 }}>No readings in this period.</div>;
  const iw = W - pad.l - pad.r;
  const x = (i: number) => pad.l + (rows.length === 1 ? iw / 2 : (iw * i) / (rows.length - 1));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / (hi - lo));
  const ticks = [lo, (lo + hi) / 2, hi];
  const fx = xFmt || ((s: string) => String(s).slice(5, 13).replace('-', '/').replace(' ', ' '));
  const every = Math.max(1, Math.ceil(rows.length / 8));
  const bw = Math.max(2, Math.min(14, iw / rows.length / Math.max(1, series.length) - 1));
  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const box = (e.currentTarget as SVGRectElement).getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * iw;
    setHover(Math.max(0, Math.min(rows.length - 1, Math.round((px / iw) * (rows.length - 1)))));
  };
  const h = hover !== null ? rows[hover] : null;
  return (
    <div className="tchart">
      {series.length > 1 && <div className="chart-legend">{series.map((s) => <span key={s.key}><i style={{ background: s.color, opacity: s.dashed ? 0.6 : 1 }} />{s.label}</span>)}</div>}
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={series.map((s) => s.label).join(', ')}>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#e8ede9" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end">{tick(t)}</text>
          </g>
        ))}
        {refs.map((rf) => (
          <g key={rf.label}>
            <line x1={pad.l} x2={W - pad.r} y1={y(rf.y)} y2={y(rf.y)} stroke={rf.color || '#d64545'} strokeDasharray="4 4" />
            <text x={W - pad.r - 2} y={y(rf.y) - 4} textAnchor="end" style={{ fill: rf.color || '#d64545' }}>{rf.label}</text>
          </g>
        ))}
        {rows.map((r, i) => (i % every === 0 ? <text key={i} x={x(i)} y={H - 6} textAnchor="middle">{fx(String(r[xKey]))}</text> : null))}
        {series.map((s, k) => {
          if (bars) {
            return <g key={s.key}>{rows.map((r, i) => {
              const v = r[s.key];
              if (v === null || v === undefined) return null;
              const top = y(Math.max(0, Number(v)));
              return <rect key={i} x={x(i) - (bw * series.length) / 2 + k * bw} y={top} width={bw - 1} height={Math.max(0, y(0) - top)} fill={s.color} rx={Math.min(2, bw / 3)} />;
            })}</g>;
          }
          let d = '';
          let pen = false;
          rows.forEach((r, i) => {
            const v = r[s.key];
            if (v === null || v === undefined || !isFinite(Number(v))) { pen = false; return; }
            d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(Number(v)).toFixed(1);
            pen = true;
          });
          return <path key={s.key} d={d} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray={s.dashed ? '6 4' : undefined} strokeLinejoin="round" />;
        })}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="#1d2a22" strokeOpacity={0.35} />}
        {hover !== null && !bars && series.map((s) => {
          const v = rows[hover][s.key];
          return v === null || v === undefined ? null : <circle key={s.key} cx={x(hover)} cy={y(Number(v))} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />;
        })}
        <rect x={pad.l} y={pad.t} width={iw} height={H - pad.t - pad.b} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
      </svg>
      <div className="tchart-tip small">
        {h ? <>
          <b>{String(h[xKey])}</b>
          {series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}: {h[s.key] === null || h[s.key] === undefined ? '-' : n1(Number(h[s.key])) + (unit ? ' ' + unit : '')}</span>)}
        </> : <span className="muted">Point at the chart for the values.</span>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ record a simulation result (CPS-033)
export function RecordButton({ kind, title, params, summary, result, planId, label = 'Record result' }: {
  kind: 'plan' | 'scenario' | 'response' | 'growth' | 'pest'; title: string; params?: unknown; summary?: unknown; result: unknown; planId?: number | null; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [t, setT] = useState(title);
  const [note, setNote] = useState('');
  const [run, busy] = useAction(() => setOpen(false));
  return (
    <>
      <Button className="btn" onClick={() => { setT(title); setOpen(true); }} title="Store this simulation result in the CPS history">{label}</Button>
      {open && (
        <Modal title="Record simulation result" onClose={() => setOpen(false)} footer={<>
          <Button className="btn" onClick={() => setOpen(false)}>Cancel</Button>
          <Button className="btn btn-primary" disabled={busy || !t.trim()} onClick={() => run(() => post<SimulationRow>('/cps/simulations', {
            kind, title: t, params, summary, result, production_plan_id: planId || null, note }), (r: SimulationRow) => 'Recorded as ' + r.sim_no)} variant="contained" color="primary">Record</Button>
        </>}>
          <p className="small muted">The result is stored as a simulation (not as measured or planned data) and stays in the history under Prediction &amp; simulation.</p>
          <Field label="Title"><TextField type="text" value={t} onChange={(e) => setT(e.target.value)} inputProps={{ maxLength: 160 }} fullWidth /></Field>
          <Field label="Note"><TextField type="text" value={note} onChange={(e) => setNote(e.target.value)} inputProps={{ maxLength: 255 }} fullWidth /></Field>
        </Modal>
      )}
    </>
  );
}
