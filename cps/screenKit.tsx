// Pieces shared by the CPS screens: the virtual farm on the bird's-eye photo in three views (crop, growth stage,
// simulated yield), the growth prediction card and stage chevrons of a field, the input data and model status lists.
import React from 'react';
import { Link } from 'react-router-dom';
import { Panel } from '../server/frontend/src/components/ui';
import FarmMap from '../server/frontend/src/components/FarmMap';
import { Icon } from '../server/frontend/src/components/icons';
import { ACTUAL } from '../server/frontend/src/components/charts';
import { CpsField, FocusField, InputGroup, Tone } from './screenTypes';

export const num = (v: number | null | undefined, d = 1): string => (v === null || v === undefined ? '-' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d }));
export const cropName = (c: string): string => (c ? c.charAt(0).toUpperCase() + c.slice(1) : '-');
export const shortCultivar = (n: string): string => String(n || '').replace(/ \(.*\)/, '');

/** growth against the stage the calendar expects */
export const STATUS_COLORS: Record<string, string> = { 'on track': '#1f9d4c', ahead: '#2f86d6', behind: '#d9822b' };
/** simulated yield, one green hue from light (low) to dark (high) */
const YIELD_STEPS = ['#d7efdc', '#a6dbb2', '#6fc185', '#3ea35e', '#1d7a3f'];

export type MapView = 'farm' | 'growth' | 'yield';
const VIEWS: Array<{ key: MapView; label: string; icon: string }> = [
  { key: 'farm', label: 'Virtual Farm', icon: 'map' },
  { key: 'growth', label: 'Growth View', icon: 'sprout' },
  { key: 'yield', label: 'Yield View', icon: 'chart' }
];

function yieldScale(fields: CpsField[]): { color: (v: number | null) => string; legend: Array<{ color: string; label: string }> } {
  const ys = fields.map((f) => f.yield_t_ha).filter((v): v is number => v !== null && v !== undefined);
  const lo = ys.length ? Math.min(...ys) : 0;
  const hi = ys.length ? Math.max(...ys) : 1;
  const step = (hi - lo) / YIELD_STEPS.length || 1;
  const color = (v: number | null): string => (v === null ? '#cfd8d2' : YIELD_STEPS[Math.min(YIELD_STEPS.length - 1, Math.floor((v - lo) / step))]);
  const legend = YIELD_STEPS.map((c, i) => ({ color: c, label: num(lo + i * step) + (i === YIELD_STEPS.length - 1 ? '+' : '') }));
  return { color, legend: legend.concat([{ color: 'transparent', label: 't/ha' }]) };
}

/** the farm on the bird's-eye photo: crop and cultivar, growth stage against the calendar, or simulated yield */
export function CpsFarmMap({ fields, view, onView, height = 360, selectedId, onField }: {
  fields: CpsField[]; view: string; onView: (v: string) => void; height?: number; selectedId?: number | null; onField?: (f: CpsField) => void;
}) {
  const v: MapView = view === 'growth' || view === 'yield' ? view : 'farm';
  const ys = yieldScale(fields);
  const crops = Array.from(new Map(fields.map((f) => [f.cultivar_name, f.color])).entries());
  const fill = (f: CpsField): string => (v === 'farm' ? f.color : v === 'growth' ? STATUS_COLORS[f.stage_status] || '#9aa8a0' : ys.color(f.yield_t_ha));
  const label = (f: CpsField): string[] => (v === 'farm' ? [f.soil_no, shortCultivar(f.cultivar_name)]
    : v === 'growth' ? [f.soil_no, f.stage] : [f.soil_no, f.yield_t_ha === null ? '-' : num(f.yield_t_ha) + ' t/ha']);
  const legend = v === 'farm' ? crops.map(([n, c]) => ({ color: c, label: shortCultivar(n) }))
    : v === 'growth' ? Object.keys(STATUS_COLORS).map((k) => ({ color: STATUS_COLORS[k], label: 'Stage ' + k }))
      : ys.legend.filter((l) => l.color !== 'transparent').map((l) => ({ ...l, label: l.label + ' t/ha' }));
  return (
    <div className="cps-map">
      <div className="cps-views" role="tablist" aria-label="Map view">
        {VIEWS.map((x) => (
          <button key={x.key} role="tab" aria-selected={v === x.key} className={v === x.key ? 'active' : ''} onClick={() => onView(x.key)}>
            <Icon name={x.icon} size={14} />{x.label}</button>
        ))}
      </div>
      <FarmMap<CpsField> fields={fields} height={height} fillFor={fill} labelFor={label} legend={legend} fieldOpacity={0.62}
        selectedId={selectedId} onFieldClick={onField} />
    </div>
  );
}

/** the growth stages of the crop as chevrons, the current one highlighted */
export function StageChevrons({ f }: { f: FocusField }) {
  return (
    <ol className="cps-chevrons" aria-label="Growth stages">
      {f.stages.map((s, i) => (
        <li key={s} className={i < f.stage_index ? 'done' : i === f.stage_index ? 'now' : ''} title={s}>
          <span>{s}</span>
        </li>
      ))}
    </ol>
  );
}

/** the growth prediction of a field: stage, growth performance, next stage, leaf forecast and yield estimate */
export function FocusCard({ f, title, className = 'erp-card' }: { f: FocusField | null; title: string; className?: string }) {
  return (
    <Panel title={title} className={className} extra={f ? <Link className="small" to={'/cps/crops?page=monitoring&field=' + f.id}>Field ›</Link> : null}>
      {!f ? <div className="chart-empty">No growth survey yet</div> : (
        <div className="cps-focus">
          <div className="mg-head"><Icon name="sprout" size={22} /><div><b>{f.cultivar_name}</b>
            <span className="muted small">Field {f.soil_no} · {num(f.area_ha, 2)} ha · day {f.das} of {f.maturity_days}</span></div></div>
          <div className="cps-focus-grid">
            <div><span>Growth stage</span><b>{f.stage}</b><small className={'st-' + f.stage_status.replace(' ', '-')}>{f.stage_status}</small></div>
            <div><span>Growth performance</span><b>{f.performance === null ? '-' : num(f.performance) + ' %'}</b><small>100 % = cultivar peers</small></div>
            <div><span>Next stage</span><b>{f.next_stage || 'Harvest'}</b><small>{f.next_in_days === null ? (f.harvest_date ? 'harvest ' + f.harvest_date : '') : 'estimated in ' + f.next_in_days + ' days'}</small></div>
            <div><span>Leaf count (14 days)</span><b>{f.growth ? num(f.growth.leaf_now) + ' → ' + num(f.growth.leaf_forecast) : '-'}</b><small>{f.growth ? 'forecast for ' + f.growth.date : 'no forecast run'}</small></div>
          </div>
          <div className="pl-bar" title={num(f.progress_pct) + ' % of the season'}><span style={{ width: Math.min(100, f.progress_pct) + '%', background: ACTUAL }} /></div>
          <div className="muted small">{num(f.progress_pct, 0)} % of the season{f.harvest_date ? ' · harvest ' + f.harvest_date : ''}</div>
          <StageChevrons f={f} />
          <div className="mg-yield">
            <div><span>Yield estimate</span><b>{num(f.yield.value, 2)} <small>t/ha</small></b></div>
            <div><span>Range (P10–P90)</span><b>{num(f.yield.low, 2)}–{num(f.yield.high, 2)}</b></div>
            <div><span>Plan target</span><b>{num(f.plan_t_ha, 2)} <small>t/ha</small></b></div>
          </div>
          {f.survey && <div className="muted small">Survey {f.survey.date}: {num(f.survey.leaf)} leaves, {num(f.survey.tiller)} tillers, {num(f.survey.height, 0)} cm, SPAD {num(f.survey.spad)}</div>}
        </div>
      )}
    </Panel>
  );
}

const STATE_TEXT: Record<string, string> = { ok: 'Connected', late: 'Late', stale: 'Stale', empty: 'No data' };
export const stateTone = (s: string): Tone => (s === 'ok' ? 'good' : s === 'late' ? 'warn' : 'bad');

/** the input data groups (MES, weather, micro-weather, soil, sensors) and their state */
export function InputStatus({ groups }: { groups: InputGroup[] }) {
  return (
    <ul className="cps-inputs">
      {groups.map((g) => (
        <li key={g.key}>
          <i className={'dot tone-' + stateTone(g.status)} aria-hidden="true" />
          <span className="t"><b>{g.label}</b><small>{g.desc}</small></span>
          <span className={'cps-state tone-' + stateTone(g.status)}>{STATE_TEXT[g.status] || g.status}</span>
          <span className="muted small">{g.last || '-'}</span>
        </li>
      ))}
    </ul>
  );
}

export function ModelStatus({ items }: { items: Array<{ key: string; label: string; state: string; tone: Tone; detail: string }> }) {
  return (
    <ul className="cps-model-status">
      {items.map((s) => (
        <li key={s.key}>
          <i className={'dot tone-' + (s.tone || 'good')} aria-hidden="true" />
          <span className="t"><b>{s.label}</b><small>{s.detail}</small></span>
          <span className={'cps-state tone-' + (s.tone || 'good')}>{s.state}</span>
        </li>
      ))}
    </ul>
  );
}
