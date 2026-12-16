// Shared pieces of the phase 4 ERP area screens (SRS 3.3 - 3.13):
//  - RegisterTab: list / search / add / edit / delete of one register, driven by the server's register metadata
//    (GET /api/erp/<area>/meta, or <base>/meta for a full base path such as /cps/s), so every register gets the same behaviour and the server's validation messages
//  - ReportTable: renders the { columns, rows } tables the analysis endpoints return
//  - MonthBars / HBars: small SVG charts (two series at most: blue and orange; values and tooltips on the marks)
//  - useAction: run a server action with a notification and a reload
// Buttons, inputs, selects and check boxes are Material UI components with the mock-up classes.
import React, { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import ListSubheader from '@mui/material/ListSubheader';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { api, del, getToken, post, put } from '../api';
import { Column, DataTable, Loading, Modal, Option, Panel, Row, StatusPill, Tabs, notify, notifyError } from './ui';
import { FILL, Field, MONTHS, money, r1, useQueryParam } from './common';

export type { Row, Column, Option };

export const BLUE = '#2a78d6';
export const ORANGE = '#c8641f';
export const GREEN = '#2f9e6f';
export const GREY = '#9aa8a0';

// ------------------------------------------------------------------ register metadata (GET /api/erp/<area>/meta)
export type ColumnType = 'text' | 'textarea' | 'int' | 'num' | 'money' | 'date' | 'bool' | 'select' | 'ref';
export interface RegColumn {
  key: string;
  label: string;
  type?: ColumnType;
  required?: boolean;
  options?: string[];
  ref?: string;
  min?: number;
  max?: number;
  def?: unknown;
  list?: boolean;
  form?: boolean;
  hint?: string;
  wide?: boolean;
  unit?: string;
}
export interface RegisterDef {
  label: string;
  columns: RegColumn[];
  create: boolean;
  edit: boolean;
  remove: boolean;
  note: string | null;
  dateCol: string | null;
}
export interface AreaMeta {
  area: string;
  registers: Record<string, RegisterDef>;
  options: Record<string, Option[]>;
}

/** A key figure as the analysis endpoints return it. */
export interface KpiDef { key: string; label: string; value: number | null; unit: string | null; good: boolean | null; area?: string }
/** A report table as the analysis endpoints return it. */
export interface ReportTableDef { key: string; title: string; columns: Array<{ key: string; label: string; type?: string }>; rows: Row[] }

// API base of an area's registers: an ERP area name ('qm' -> /erp/qm) or a full base path ('/cps/s')
export const regBase = (area: string): string => (area.charAt(0) === '/' ? area : '/erp/' + area);

export function today(): string { return new Date().toISOString().slice(0, 10); }
export function daysAgo(n: number): string { return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10); }
export const pct = (v: number | null | undefined): string => (v === null || v === undefined ? '-' : r1(v) + ' %');
export const d10 = (v: string | null | undefined): string => (v ? String(v).slice(0, 10) : '-');

// run an action against the server: notify, then reload what changed
type OkText<R> = string | ((r: R) => string);
export function useAction(after?: (r: any) => unknown): [<R = any>(fn: () => Promise<R>, okText?: OkText<R>) => Promise<R | null>, boolean] {
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <R,>(fn: () => Promise<R>, okText?: OkText<R>): Promise<R | null> => {
    setBusy(true);
    try {
      const r = await fn();
      if (okText) notify(typeof okText === 'function' ? okText(r) : okText);
      const w = r && (r as unknown as { erp_warnings?: string[] }).erp_warnings;
      if (w) w.forEach((x) => notify(x, 'warning'));
      if (after) await after(r);
      return r;
    } catch (e) { notifyError(e); return null; } finally { setBusy(false); }
  }, [after]);
  return [run, busy];
}

// the register metadata of an area, loaded once per page
export function useMeta(area: string): [AreaMeta | null, () => Promise<void>] {
  const [meta, setMeta] = useState<AreaMeta | null>(null);
  const load = useCallback(() => api<AreaMeta>(regBase(area) + '/meta').then(setMeta).catch(notifyError), [area]);
  useEffect(() => { load(); }, [load]);
  return [meta, load];
}

export function optionLabel(meta: AreaMeta | null, ref: string | undefined, value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  const o = ((meta && ref && meta.options[ref]) || []).find((x) => String(x.value) === String(value));
  return o ? o.label : String(value);
}

const PILL_KEYS = ['status', 'result', 'severity', 'risk', 'assessment'];
// one cell of a register row
export function cell(meta: AreaMeta | null, c: RegColumn, v: any): ReactNode {
  if (v === null || v === undefined || v === '') return '-';
  if (c.type === 'ref') return optionLabel(meta, c.ref, v);
  if (c.type === 'select' && PILL_KEYS.indexOf(c.key) >= 0) return <StatusPill status={v} />;
  if (c.type === 'bool') return Number(v) ? '✓' : '';
  if (c.type === 'money') return money(v);
  if (c.type === 'date') return d10(v);
  if (c.type === 'num' || c.type === 'int') return Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }) + (c.unit ? ' ' + c.unit : '');
  if (c.type === 'textarea') return String(v).slice(0, 60);
  return String(v);
}

type Val = string | number | null | undefined;
const asValue = (v: unknown): string | number => (v === null || v === undefined ? '' : (v as string | number));
// the menu of a select: not taller than 360 px
const SELECT_PROPS = { displayEmpty: true, MenuProps: { PaperProps: { sx: { maxHeight: 360 } } } };

// a select of reference options, grouped (list sub-headers) where the options carry a group
export function RefSelect({ options, value, onChange, required }: { options: Option[] | undefined; value: unknown; onChange: (v: string) => void; required?: boolean }) {
  const groups: Record<string, Option[]> = {};
  const plain: Option[] = [];
  (options || []).forEach((o) => { if (o.grp !== undefined && o.grp !== null) (groups[o.grp] = groups[o.grp] || []).push(o); else plain.push(o); });
  // the menu's children as a flat list (MUI Select does not look into fragments)
  const items: ReactNode[] = [<MenuItem key="" value="">{required ? 'Choose ...' : '-'}</MenuItem>];
  plain.forEach((o) => items.push(<MenuItem key={o.value} value={String(o.value)}>{o.label}</MenuItem>));
  Object.keys(groups).forEach((g) => {
    items.push(<ListSubheader key={'g:' + g}>{g}</ListSubheader>);
    groups[g].forEach((o) => items.push(<MenuItem key={o.value} value={String(o.value)}>{o.label}</MenuItem>));
  });
  return (
    <TextField select sx={FILL} value={String(asValue(value))} onChange={(e) => onChange(e.target.value)} SelectProps={SELECT_PROPS}>
      {items}
    </TextField>
  );
}

function input(c: RegColumn, meta: AreaMeta, value: any, onChange: (v: any) => void): ReactNode {
  if (c.type === 'ref') return <RefSelect options={c.ref ? meta.options[c.ref] : []} value={value} onChange={onChange} required={c.required} />;
  if (c.type === 'select') {
    return (
      <TextField select sx={FILL} value={String(asValue(value))} onChange={(e) => onChange(e.target.value)} SelectProps={SELECT_PROPS}>
        {!c.required && <MenuItem value="">-</MenuItem>}
        {(c.options || []).map((o) => <MenuItem key={o} value={o}>{o.replace(/_/g, ' ')}</MenuItem>)}
      </TextField>
    );
  }
  if (c.type === 'bool') return <Checkbox size="small" sx={{ alignSelf: 'flex-start', p: 0.5 }} checked={!!Number(value)} onChange={(e) => onChange(e.target.checked ? 1 : 0)} />;
  if (c.type === 'date') return <TextField type="date" sx={FILL} value={value ? String(value).slice(0, 10) : ''} onChange={(e) => onChange(e.target.value)} />;
  if (c.type === 'textarea') return <TextField multiline minRows={4} sx={FILL} value={asValue(value)} onChange={(e) => onChange(e.target.value)} />;
  if (c.type === 'int' || c.type === 'num' || c.type === 'money') {
    return <TextField type="number" sx={FILL} inputProps={{ step: c.type === 'int' ? 1 : 'any', min: c.min, max: c.max }} value={asValue(value)}
      onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />;
  }
  return <TextField type="text" sx={FILL} value={asValue(value)} onChange={(e) => onChange(e.target.value)} />;
}

interface RecordFormProps {
  area: string; reg: string; meta: AreaMeta; row?: Row; defaults?: Row; onClose: () => void; onSaved: () => void;
  /** fields given by the defaults and not shown (e.g. the employee of a profile section) */
  fixed?: string[];
  /** title of the form instead of the register name */
  label?: string;
}

// add / edit form of one register record
export function RecordForm({ area, reg, meta, row, defaults, onClose, onSaved, fixed = [], label }: RecordFormProps) {
  const def = meta.registers[reg];
  const cols = def.columns.filter((c) => c.form);
  const shownCols = cols.filter((c) => fixed.indexOf(c.key) < 0);
  const [v, setV] = useState<Row>(() => {
    const o: Row = {};
    cols.forEach((c) => { o[c.key] = row ? row[c.key] : (defaults && defaults[c.key] !== undefined ? defaults[c.key] : c.def !== undefined ? c.def : ''); });
    return o;
  });
  const [run, busy] = useAction(onSaved);
  const save = () => {
    const body: Row = {};
    cols.forEach((c) => { body[c.key] = v[c.key] === '' ? null : v[c.key]; });
    return run(() => (row ? put(regBase(area) + '/r/' + reg + '/' + row.id, body) : post(regBase(area) + '/r/' + reg, body)), row ? 'Saved' : 'Added');
  };
  const remove = () => {
    if (!row || !window.confirm('Delete this record?')) return null;
    return run(() => del(regBase(area) + '/r/' + reg + '/' + row.id), 'Deleted');
  };
  const locked = !!row && !def.edit;
  const shown = row ? def.columns.filter((c) => !c.form && row[c.key] !== null && row[c.key] !== undefined) : [];
  return (
    <Modal title={(row ? (locked ? '' : 'Edit · ') : 'New · ') + (label || def.label)} onClose={onClose} wide={shownCols.length > 8}
      footer={<>
        {row && def.remove && <Button className="btn btn-danger" color="error" onClick={remove} disabled={busy} style={{ marginRight: 'auto' }}>Delete</Button>}
        <Button className="btn" onClick={onClose}>{locked ? 'Close' : 'Cancel'}</Button>
        {!locked && <Button className="btn btn-primary" variant="contained" color="primary" onClick={save} disabled={busy}>{row ? 'Save' : 'Add'}</Button>}
      </>}>
      {row && shown.length > 0 && (
        <div className="chips" style={{ marginBottom: 10 }}>
          {shown.map((c) => <span key={c.key} className="chip">{c.label}: {cell(meta, c, row[c.key])}</span>)}
        </div>
      )}
      <div className="form-grid" style={{ gridTemplateColumns: shownCols.length > 8 ? 'repeat(3, 1fr)' : '1fr 1fr' }}>
        {shownCols.map((c) => (
          <div key={c.key} style={c.wide || c.type === 'textarea' ? { gridColumn: '1 / -1' } : undefined}>
            <Field label={c.label + (c.unit ? ' (' + c.unit + ')' : '') + (c.required ? ' *' : '')} hint={c.hint}>
              {locked ? <span>{cell(meta, c, v[c.key])}</span> : input(c, meta, v[c.key], (x) => setV({ ...v, [c.key]: x }))}
            </Field>
          </div>
        ))}
      </div>
    </Modal>
  );
}

export interface RegisterTabProps {
  area: string;
  reg: string;
  meta: AreaMeta | null;
  filters?: Record<string, Val>;
  defaults?: Row;
  actions?: (row: Row, reload: () => Promise<void>) => ReactNode;
  onOpen?: (row: Row, reload: () => Promise<void>) => void;
  /** replaces the generic form for a new record */
  onNew?: (reload: () => Promise<void>) => void;
  title?: ReactNode;
  maxHeight?: number;
  reloadKey?: unknown;
  onChanged?: () => void;
  hide?: string[];
}

// a register as a tab: search, period filter, list, add / edit / delete
export function RegisterTab({ area, reg, meta, filters, defaults, actions, onOpen, onNew, title, maxHeight = 560, reloadKey, onChanged, hide = [] }: RegisterTabProps) {
  const def = meta ? meta.registers[reg] : null;
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [edit, setEdit] = useState<{ row?: Row } | null>(null);
  const qs = useMemo(() => {
    const p = new URLSearchParams();
    const f = filters || {};
    Object.keys(f).forEach((k) => { const x = f[k]; if (x !== undefined && x !== null && x !== '') p.set(k, String(x)); });
    if (q) p.set('q', q);
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    p.set('limit', '1000');
    return p.toString();
  }, [filters, q, from, to]);
  const load = useCallback(() => api<Row[]>(regBase(area) + '/r/' + reg + '?' + qs).then(setRows).catch(notifyError), [area, reg, qs]);
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q, reloadKey]);
  if (!def || !meta) return <Loading />;
  const cols: Column[] = def.columns.filter((c) => c.list && hide.indexOf(c.key) < 0).map((c) => ({
    key: c.key, label: c.label, align: c.type === 'int' || c.type === 'num' || c.type === 'money' ? 'right' : 'left', render: (r: Row) => cell(meta, c, r[c.key])
  }));
  if (actions) cols.push({ key: '_act', label: '', render: (r: Row) => <span className="row" onClick={(e) => e.stopPropagation()}>{actions(r, load)}</span> });
  const saved = () => { setEdit(null); load(); if (onChanged) onChanged(); };
  return (
    <div>
      <div className="reg-toolbar">
        {title && <strong style={{ marginRight: 8 }}>{title}</strong>}
        <TextField type="search" placeholder="Search ..." value={q} onChange={(e) => setQ(e.target.value)} inputProps={{ 'aria-label': 'Search ' + def.label }} sx={{ minWidth: 200 }} />
        {def.dateCol && <>
          <label className="small muted">from <TextField type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="small muted">to <TextField type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </>}
        <span className="small muted">{rows ? rows.length + ' records' : ''}</span>
        <span style={{ flex: 1 }} />
        {def.create && <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => (onNew ? onNew(load) : setEdit({}))}>+ New</Button>}
      </div>
      {def.note && <div className="reg-note">{def.note}</div>}
      {!rows ? <Loading /> : (
        <DataTable rows={rows} columns={cols} rowKey={(r) => r.id} maxHeight={maxHeight}
          onRowClick={(r) => (onOpen ? onOpen(r, load) : setEdit({ row: r }))} />
      )}
      {edit && <RecordForm area={area} reg={reg} meta={meta} row={edit.row} defaults={defaults} onClose={() => setEdit(null)} onSaved={saved} />}
    </div>
  );
}

// several registers of an area behind small tabs (the "Registers" tab of each area page)
export function Registers({ area, meta, regs, extra = {}, param = 'reg' }: {
  area: string; meta: AreaMeta | null; regs: string[]; extra?: Record<string, Partial<RegisterTabProps>>; param?: string;
}) {
  const [sel, setSel] = useQueryParam(param, '');
  if (!meta) return <Loading />;
  const keys = regs.filter((k) => meta.registers[k]);
  const k = keys.indexOf(sel) >= 0 ? sel : keys[0];
  return (
    <Panel>
      <Tabs small tabs={keys.map((x) => ({ key: x, label: meta.registers[x].label }))} active={k} onChange={setSel} />
      <RegisterTab key={k} area={area} reg={k} meta={meta} {...(extra[k] || {})} />
    </Panel>
  );
}

// ------------------------------------------------------------------ report tables
export function fmtCell(type: string | undefined, v: any): ReactNode {
  if (v === null || v === undefined || v === '') return '-';
  if (type === 'money') return money(v);
  if (type === 'pct') return pct(v);
  if (type === 'date') return d10(v);
  if (type === 'num') return Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (type === 'status' || type === 'result' || type === 'state') return <StatusPill status={v} />;
  return String(v);
}
export function ReportTable({ table, maxHeight }: { table: Pick<ReportTableDef, 'columns' | 'rows'>; maxHeight?: number }) {
  return (
    <DataTable rows={table.rows} maxHeight={maxHeight} columns={table.columns.map((c) => ({
      key: c.key, label: c.label, align: c.type === 'num' || c.type === 'money' || c.type === 'pct' ? 'right' : 'left', render: (r: Row) => fmtCell(c.type, r[c.key])
    }))} />
  );
}

export function KpiTiles({ kpis }: { kpis: KpiDef[] }) {
  return (
    <div className="kpi-row">
      {kpis.map((k) => (
        <div key={k.key} className={'kpi-card' + (k.good === true ? ' kpi-good' : k.good === false ? ' kpi-bad' : '')}>
          <span className="l">{k.label}</span>
          <span className="v">{k.value === null || k.value === undefined ? '-' : k.unit === 'money' ? money(k.value) : Number(k.value).toLocaleString(undefined, { maximumFractionDigits: 1 })}
            {k.unit && k.unit !== 'money' ? <small> {k.unit}</small> : null}</span>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ charts
export interface Series { key: string; label: string; color: string }

export function ChartLegend({ items }: { items: Array<{ label: string; color: string }> }) {
  return <div className="chart-legend">{items.map((i) => <span key={i.label}><i style={{ background: i.color }} />{i.label}</span>)}</div>;
}

const defaultFmt = (v: number): string => Math.round(v).toLocaleString();
// axis ticks stay short: 1.5M, 250k, 900
const tickFmt = (v: number): string => (Math.abs(v) >= 1e6 ? +(v / 1e6).toFixed(1) + 'M' : Math.abs(v) >= 1e4 ? +(v / 1e3).toFixed(0) + 'k' : Math.round(v).toLocaleString());

// grouped bars by month (or any labelled category), at most two series, one y-axis
export function MonthBars({ rows, series, labelKey = 'month', height = 190, unit = '', fmtV = defaultFmt, width = 640 }: {
  rows: Row[]; series: Series[]; labelKey?: string; height?: number; unit?: string; fmtV?: (v: number) => string; width?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = width;
  const H = height;
  const pad = { l: 46, r: 8, t: 10, b: 22 };
  const max = Math.max(1, ...rows.map((r) => Math.max(...series.map((s) => Number(r[s.key]) || 0))));
  const nice = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / nice) * nice;
  const bw = (W - pad.l - pad.r) / Math.max(1, rows.length);
  const gw = Math.min(28, (bw - 6) / series.length);
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
  const ticks = [0, 0.5, 1].map((f) => f * top);
  const labelOf = (r: Row): string => (labelKey === 'month' && typeof r.month === 'number' ? MONTHS[r.month - 1] : String(r[labelKey]));
  return (
    <div>
      {series.length > 1 && <ChartLegend items={series} />}
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={series.map((s) => s.label).join(' and ') + ' by ' + labelKey}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#e3e9e5" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end">{tickFmt(t)}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const x0 = pad.l + i * bw + (bw - gw * series.length - 2 * (series.length - 1)) / 2;
          const lbl = labelOf(r);
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={pad.l + i * bw} y={pad.t} width={bw} height={H - pad.t - pad.b} fill={hover === i ? '#f1f5f2' : 'transparent'} />
              {series.map((s, k) => {
                const v = Number(r[s.key]) || 0;
                const h = Math.max(0, y(0) - y(v));
                return <rect key={s.key} x={x0 + k * (gw + 2)} y={y(v)} width={gw} height={h} rx={Math.min(4, gw / 2)} fill={s.color}>
                  <title>{lbl} · {s.label}: {fmtV(v)} {unit}</title></rect>;
              })}
              <text x={pad.l + i * bw + bw / 2} y={H - 6} textAnchor="middle">{lbl}</text>
            </g>
          );
        })}
      </svg>
      {hover !== null && rows[hover] && (
        <div className="small" style={{ textAlign: 'center' }}>
          <b>{labelOf(rows[hover])}</b>
          {series.map((s) => <span key={s.key} style={{ marginLeft: 12 }}><i style={{ display: 'inline-block', width: 8, height: 8, background: s.color, marginRight: 4 }} />
            {s.label}: {fmtV(Number(rows[hover][s.key]) || 0)} {unit}</span>)}
        </div>
      )}
    </div>
  );
}

const hbarFmt = (v: number): string => Number(v).toLocaleString(undefined, { maximumFractionDigits: 1 });

// horizontal bars: one value per row (and an optional second, drawn as a thin marker for plan / limit)
export function HBars<T extends Row = Row>({ rows, labelKey, valueKey, refKey, color = BLUE, fmtV = hbarFmt, unit = '', max }: {
  rows: T[]; labelKey: string; valueKey: string; refKey?: string; color?: string | ((row: T) => string); fmtV?: (v: number) => ReactNode; unit?: string; max?: number;
}) {
  const m = max || Math.max(1, ...rows.map((r) => Math.max(Number(r[valueKey]) || 0, refKey ? Number(r[refKey]) || 0 : 0)));
  return (
    <table className="table hbars"><tbody>
      {rows.map((r, i) => {
        const v = Number(r[valueKey]) || 0;
        const ref = refKey ? Number(r[refKey]) || 0 : 0;
        return (
          <tr key={i} title={`${r[labelKey]}: ${fmtV(v)}${refKey ? ' of ' + fmtV(ref) : ''} ${unit}`}>
            <td style={{ width: '34%' }}>{r[labelKey]}</td>
            <td style={{ width: '46%' }}>
              <div className="bar" style={{ position: 'relative', height: 10 }}>
                <span style={{ width: Math.min(100, 100 * v / m) + '%', background: typeof color === 'function' ? color(r) : color }} />
                {refKey && ref ? <i style={{ position: 'absolute', top: -2, bottom: -2, width: 2, background: '#1d2a22', left: Math.min(100, 100 * ref / m) + '%' }} /> : null}
              </div>
            </td>
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtV(v)}{unit ? ' ' + unit : ''}</td>
          </tr>
        );
      })}
    </tbody></table>
  );
}

export function YearSelect({ value, onChange, from = -3, to = 1 }: { value: number; onChange: (y: number) => void; from?: number; to?: number }) {
  const y = new Date().getFullYear();
  const ys: number[] = [];
  for (let i = y + to; i >= y + from; i--) ys.push(i);
  return (
    <TextField select value={String(value)} onChange={(e) => onChange(Number(e.target.value))} inputProps={{ 'aria-label': 'Year' }}>
      {ys.map((x) => <MenuItem key={x} value={String(x)}>{x}</MenuItem>)}
    </TextField>
  );
}

export function Period({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  return (
    <span className="row">
      <label className="small muted">from <TextField type="date" value={from} onChange={(e) => onChange(e.target.value, to)} /></label>
      <label className="small muted">to <TextField type="date" value={to} onChange={(e) => onChange(from, e.target.value)} /></label>
    </span>
  );
}

// downloads a file from the API with the signed-in user's token (CSV exports)
export async function downloadCsv(path: string, name: string): Promise<void> {
  try {
    const res = await fetch('/api' + path, { headers: { Authorization: 'Bearer ' + getToken() } });
    if (!res.ok) throw new Error('Export failed (' + res.status + ')');
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  } catch (e) { notifyError(e); }
}

// a list of { value, label } for a Choice from rows
export const toOptions = (rows: Row[] | null | undefined, label: (r: Row) => string, empty?: string): Option[] =>
  (empty !== undefined ? [{ value: '', label: empty }] : []).concat((rows || []).map((r) => ({ value: r.id, label: label(r) })));
