// Charts of the ERP screens: donut by category with a share legend, a two-series line with a hover crosshair, and
// progress bars. Categories take the colours of CAT in order (palette checked for colour-blind separation; three
// of its colours are light on white, so every chart also names its values in a legend or a tooltip).
import React, { useState } from 'react';

export const CAT = ['#1f9d4c', '#2f86d6', '#c9970f', '#9b59d0', '#e8739e', '#3aa3d9'];
/** plan (light) and actual (dark) of a plan-against-actual chart: one hue, two steps */
export const PLAN = '#a6dbb2';
export const ACTUAL = '#1f9d4c';

const fmt = (v: number, digits = 1): string => Number(v).toLocaleString(undefined, { maximumFractionDigits: digits });
const short = (v: number): string => (Math.abs(v) >= 1e6 ? fmt(v / 1e6) + 'M' : Math.abs(v) >= 1e4 ? fmt(v / 1e3, 0) + 'k' : fmt(v));

export interface DonutItem { label: string; value: number }

export function Donut({ items, unit = '', size = 168, centerLabel = 'Total', fmtV = fmt }: {
  items: DonutItem[]; unit?: string; size?: number; centerLabel?: string; fmtV?: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const total = items.reduce((s, i) => s + (i.value > 0 ? i.value : 0), 0);
  if (!items.length || !total) return <div className="chart-empty">No records yet</div>;
  const r = 60;
  const C = 2 * Math.PI * r;
  const gap = items.length > 1 ? 2 : 0;
  let acc = 0;
  const share = (v: number): number => Math.round((1000 * v) / total) / 10;
  const h = hover !== null ? items[hover] : null;
  return (
    <div className="donut">
      <svg viewBox="0 0 160 160" width={size} height={size} role="img" aria-label={items.map((i) => `${i.label} ${share(i.value)}%`).join(', ')}>
        <circle cx="80" cy="80" r={r} fill="none" stroke="#eef2ef" strokeWidth="22" />
        {items.map((it, i) => {
          const len = (C * it.value) / total;
          const seg = (
            <circle key={i} cx="80" cy="80" r={r} fill="none" stroke={CAT[i % CAT.length]} strokeWidth={hover === i ? 26 : 22}
              strokeDasharray={`${Math.max(0, len - gap)} ${C}`} strokeDashoffset={-acc} transform="rotate(-90 80 80)"
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} style={{ cursor: 'default', transition: 'stroke-width .12s' }}>
              <title>{`${it.label}: ${fmtV(it.value)} ${unit} (${share(it.value)}%)`}</title>
            </circle>
          );
          acc += len;
          return seg;
        })}
        <text x="80" y="76" textAnchor="middle" className="donut-v">{h ? share(h.value) + '%' : short(total)}</text>
        <text x="80" y="95" textAnchor="middle" className="donut-l">{h ? h.label.slice(0, 18) : centerLabel + (unit && unit !== 'money' ? ' ' + unit : '')}</text>
      </svg>
      <ul className="donut-legend">
        {items.map((it, i) => (
          <li key={i} className={hover === i ? 'on' : ''} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <i style={{ background: CAT[i % CAT.length] }} /><span className="lbl">{it.label}</span><b>{share(it.value)}%</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface ProgressItem { label: string; pct: number; value?: number | string; sub?: string }

/** labelled bars of a share or a rate (0 - 100 %, longer values are capped) */
export function ProgressList({ items, color = ACTUAL, showValue }: { items: ProgressItem[]; color?: string | ((i: number) => string); showValue?: boolean }) {
  if (!items.length) return <div className="chart-empty">No records yet</div>;
  return (
    <ul className="progress-list">
      {items.map((it, i) => (
        <li key={i} title={`${it.label}: ${it.pct}%${it.value !== undefined ? ' (' + it.value + ')' : ''}`}>
          <div className="pl-head"><span>{it.label}</span><b>{showValue && it.value !== undefined ? it.value : fmt(it.pct) + '%'}</b></div>
          <div className="pl-bar"><span style={{ width: Math.max(0, Math.min(100, it.pct)) + '%', background: typeof color === 'function' ? color(i) : color }} /></div>
          {it.sub && <div className="pl-sub">{it.sub}</div>}
        </li>
      ))}
    </ul>
  );
}

/** values: null where the series has no value (the line breaks there) */
export interface LineSeries { label: string; color: string; values: Array<number | null>; dashed?: boolean }

const has = (v: number | null | undefined): v is number => v !== null && v !== undefined && !Number.isNaN(v);
/** the unbroken runs of a series as polyline point lists */
function runs(values: Array<number | null>, x: (i: number) => number, y: (v: number) => number): string[] {
  const out: string[][] = [];
  let cur: string[] = [];
  values.forEach((v, i) => {
    if (has(v)) cur.push(x(i) + ',' + y(v));
    else if (cur.length) { out.push(cur); cur = []; }
  });
  if (cur.length) out.push(cur);
  return out.map((r) => r.join(' '));
}

/**
 * lines over the same x labels; hover shows a crosshair and the values of every series.
 * width: the drawing width (a wide panel needs a wider drawing, or the text is scaled up with it);
 * fromZero false: the axis spans the values (a control chart), else it starts at zero.
 */
export function LineChart({ labels, series, height = 200, unit = '', width = 560, fromZero = true }: {
  labels: string[]; series: LineSeries[]; height?: number; unit?: string; width?: number; fromZero?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (!labels.length) return <div className="chart-empty">No records in the period</div>;
  const W = width;
  const H = height;
  const pad = { l: 44, r: 12, t: 12, b: 24 };
  const all = ([] as number[]).concat(...series.map((s) => s.values.filter(has)));
  let bottom = 0;
  let top: number;
  if (fromZero || !all.length) {
    const max = Math.max(1, ...series.map((s) => Math.max(0, ...s.values.filter(has))));
    const nice = Math.pow(10, Math.floor(Math.log10(max)));
    top = Math.ceil(max / nice) * nice;
  } else {
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    const span = hi - lo || Math.abs(hi) || 1;
    bottom = lo - span * 0.08;
    top = hi + span * 0.08;
  }
  const n = labels.length;
  const x = (i: number): number => pad.l + (n === 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (n - 1));
  const y = (v: number): number => pad.t + (H - pad.t - pad.b) * (1 - (v - bottom) / (top - bottom));
  const step = Math.max(1, Math.ceil(n / Math.max(4, Math.round(W / 80))));
  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * (W - pad.l - pad.r);
    setHover(Math.max(0, Math.min(n - 1, Math.round((px / (W - pad.l - pad.r)) * (n - 1)))));
  };
  return (
    <div className="linechart">
      <div className="chart-legend">{series.map((s) => <span key={s.label}><i style={{ background: s.color }} />{s.label}</span>)}</div>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={series.map((s) => s.label).join(' and ')}>
        {[0, 0.5, 1].map((f) => { const v = bottom + f * (top - bottom); return (
          <g key={f}><line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="#e8ede9" />
            <text x={pad.l - 6} y={y(v) + 4} textAnchor="end">{short(v)}</text></g>
        ); })}
        {labels.map((l, i) => ((i % step === 0 && n - 1 - i >= step / 2) || i === n - 1 ? <text key={i} x={x(i)} y={H - 6} textAnchor="middle">{l}</text> : null))}
        {series.map((s) => runs(s.values, x, y).map((pts, k) => (
          <polyline key={s.label + k} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray={s.dashed ? '5 4' : undefined} strokeLinejoin="round"
            points={pts} />
        )))}
        {hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="#9aa8a0" strokeDasharray="3 3" />
            {series.map((s) => { const v = s.values[hover]; return has(v) ? <circle key={s.label} cx={x(hover)} cy={y(v)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} /> : null; })}
          </g>
        )}
        <rect x={pad.l} y={pad.t} width={W - pad.l - pad.r} height={H - pad.t - pad.b} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
      </svg>
      <div className="chart-tip small">
        {hover !== null ? <><b>{labels[hover]}</b>{series.map((s) => <span key={s.label}><i style={{ background: s.color }} />{s.label}: {has(s.values[hover]) ? fmt(s.values[hover] as number) + (unit ? ' ' + unit : '') : '-'}</span>)}</>
          : <span className="muted">Point at the chart for the values</span>}
      </div>
    </div>
  );
}

export interface GanttBar { from: string; to: string; label: string; kind?: string }
export interface GanttRow { label: string; sub?: string; bars: GanttBar[] }

/** colours of the bar kinds of a schedule: plan / sowing (blue), growing (light green), harvest (gold), actual (green) */
export const GANTT_KINDS: Record<string, { color: string; label: string }> = {
  plan: { color: CAT[1], label: 'Planned work' }, grow: { color: PLAN, label: 'Growing' }, harvest: { color: CAT[2], label: 'Harvest' },
  actual: { color: ACTUAL, label: 'Done' }, late: { color: '#d64545', label: 'Delayed' }, other: { color: CAT[3], label: 'Other' }
};
const DAY = 86400000;
const time = (d: string): number => new Date(d.slice(0, 10) + 'T00:00:00Z').getTime();
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** a schedule: one row per crop / process / resource, its bars between from and to, months on top, today as a red line */
export function Gantt({ from, to, rows, today = new Date().toISOString().slice(0, 10) }: { from: string; to: string; rows: GanttRow[]; today?: string }) {
  if (!rows.length) return <div className="chart-empty">Nothing scheduled in the period</div>;
  const t0 = time(from);
  const t1 = time(to) + DAY;
  const span = Math.max(DAY, t1 - t0);
  const pos = (d: string): number => Math.max(0, Math.min(100, ((time(d) - t0) / span) * 100));
  const ticks: Array<{ at: number; label: string }> = [];
  const days = span / DAY;
  if (days > 62) {
    const d = new Date(t0);
    for (let m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)); m.getTime() < t1; m = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1))) {
      if (m.getTime() >= t0) ticks.push({ at: ((m.getTime() - t0) / span) * 100, label: MON[m.getUTCMonth()] });
    }
  } else {
    const step = days > 21 ? 7 : days > 10 ? 2 : 1;
    for (let i = 0; i < days; i += step) {
      const d = new Date(t0 + i * DAY);
      ticks.push({ at: (i / days) * 100, label: two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()) });
    }
  }
  const kinds = Array.from(new Set(rows.reduce((a: string[], r) => a.concat(r.bars.map((b) => b.kind || 'plan')), [])));
  const tt = time(today);
  const showToday = tt >= t0 && tt < t1;
  return (
    <div className="gantt">
      <div className="chart-legend">{kinds.map((k) => <span key={k}><i style={{ background: (GANTT_KINDS[k] || GANTT_KINDS.other).color }} />{(GANTT_KINDS[k] || GANTT_KINDS.other).label}</span>)}
        {showToday && <span><i style={{ background: '#d64545', width: 2 }} />Today</span>}</div>
      <div className="gantt-grid">
        <div className="gantt-head"><span className="gantt-lbl" />
          <div className="gantt-track">{ticks.map((t, i) => <span key={i} className="gantt-tick" style={{ left: t.at + '%' }}>{t.label}</span>)}</div></div>
        {rows.map((r, i) => (
          <div key={i} className="gantt-row">
            <span className="gantt-lbl" title={r.label}>{r.label}{r.sub && <small>{r.sub}</small>}</span>
            <div className="gantt-track">
              {ticks.map((t, k) => <i key={k} className="gantt-line" style={{ left: t.at + '%' }} />)}
              {r.bars.filter((b) => time(b.to) + DAY > t0 && time(b.from) < t1).map((b, k) => {
                const l = pos(b.from);
                const w = Math.max(1.2, pos(b.to) + (100 * DAY) / span - l);
                const c = (GANTT_KINDS[b.kind || 'plan'] || GANTT_KINDS.other).color;
                return <span key={k} className="gantt-bar" style={{ left: l + '%', width: Math.min(w, 100 - l) + '%', background: c }}
                  title={`${r.label} · ${b.label}: ${b.from.slice(0, 10)}${b.to !== b.from ? ' - ' + b.to.slice(0, 10) : ''}`}>{w > 9 ? b.label : ''}</span>;
              })}
              {showToday && <i className="gantt-today" style={{ left: pos(today) + '%' }} />}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
function two(n: number): string { return (n < 10 ? '0' : '') + n; }

export interface FactItem { label: string; value: number | string; unit?: string; total?: boolean }

/** a short list of named figures (cost and usage, water supply); the total row is set apart */
export function Facts({ items, fmtMoney }: { items: FactItem[]; fmtMoney: (v: number) => string }) {
  if (!items.length) return <div className="chart-empty">No records yet</div>;
  return (
    <ul className="facts">
      {items.map((f, i) => (
        <li key={i} className={f.total ? 'total' : ''}><span>{f.label}</span>
          <b>{typeof f.value === 'number' ? (f.unit === 'money' ? fmtMoney(f.value) : fmt(f.value)) : f.value}{f.unit && f.unit !== 'money' ? <small> {f.unit}</small> : null}</b></li>
      ))}
    </ul>
  );
}
