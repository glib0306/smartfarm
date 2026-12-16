// Shared pieces of the ERP screens: data loading hook, KPI cards, labelled form fields, query-string state.
// The inputs are Material UI text fields (TextInput, NumInput) and selects (Choice) with the old value/onChange API.
import React, { CSSProperties, InputHTMLAttributes, ReactElement, ReactNode, SelectHTMLAttributes, useCallback, useEffect, useState } from 'react';
import { useHistory, useLocation } from 'react-router-dom';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { api } from '../api';
import { notifyError, Option } from './ui';

// GET a resource; returns [data, reload]. A null path loads nothing.
/** GET a resource: [data, reload]; data is null while loading, undefined after an error. A null path loads nothing. */
export function useApi<T = any>(path: string | null): [T | null | undefined, () => Promise<void>] {
  const [data, setData] = useState<T | null | undefined>(null);
  const load = useCallback((): Promise<void> => {
    if (!path) { setData(null); return Promise.resolve(); }
    return api<T>(path).then(setData).catch((e) => { notifyError(e); setData(undefined); });
  }, [path]);
  useEffect(() => { load(); }, [load]);
  return [data, load];
}

// one query-string parameter as page state (tabs and selections survive a reload and can be linked to)
export function useQueryParam(name: string, fallback: string): [string, (v: string | null | undefined) => void] {
  const loc = useLocation();
  const history = useHistory();
  const value = new URLSearchParams(loc.search).get(name);
  const set = useCallback((v: string | null | undefined) => {
    const q = new URLSearchParams(window.location.search);
    if (v === null || v === undefined || v === '') q.delete(name); else q.set(name, v);
    history.replace({ pathname: window.location.pathname, search: q.toString() ? '?' + q.toString() : '' });
  }, [history, name]);
  return [value === null ? fallback : value, set];
}

export interface KpiProps { label: ReactNode; value: ReactNode; unit?: ReactNode; sub?: ReactNode; tone?: 'good' | 'bad' | null }

export function Kpi({ label, value, unit, sub, tone }: KpiProps): ReactElement {
  return (
    <div className={'kpi-card' + (tone ? ' kpi-' + tone : '')}>
      <span className="l">{label}</span>
      <span className="v">{value}{unit ? <small> {unit}</small> : null}</span>
      {sub && <span className="s">{sub}</span>}
    </div>
  );
}

export interface FieldProps { label: ReactNode; children?: ReactNode; wide?: boolean; hint?: ReactNode }

export function Field({ label, children, wide, hint }: FieldProps): ReactElement {
  return (
    <label className={'ff' + (wide ? ' ff-wide' : '')}>
      <span className="ff-l">{label}</span>
      {children}
      {hint && <span className="ff-h">{hint}</span>}
    </label>
  );
}

type Base<E> = Omit<E, 'value' | 'onChange'>;
export type TextInputProps = Base<InputHTMLAttributes<HTMLInputElement>> & { value: string | null | undefined; onChange: (v: string) => void };
export type NumInputProps = Base<InputHTMLAttributes<HTMLInputElement>> & { value: number | string | null | undefined; onChange: (v: number | '') => void };
export type ChoiceProps = Base<SelectHTMLAttributes<HTMLSelectElement>> & { value: string | number | null | undefined; onChange: (v: string) => void; options: Option[] };

// inside a form field (.ff) the input fills the field, as the old `.ff input { width: 100% }` rule did
export const FILL = { '.ff > &': { width: '100%' } };

/** the TextField props of the old input attributes: class and style on the field, the rest on the <input> */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Attrs = { className?: string; style?: CSSProperties; disabled?: boolean; required?: boolean; autoFocus?: boolean; placeholder?: string; size?: unknown; color?: unknown; [attr: string]: any };
/* eslint-enable @typescript-eslint/no-explicit-any */
function split(rest: Attrs) {
  const { className, style, disabled, required, autoFocus, placeholder, size: _size, color: _color, ...input } = rest;
  return { field: { className, style, disabled, required, autoFocus, placeholder }, input };
}

export function TextInput({ value, onChange, ...rest }: TextInputProps): ReactElement {
  const { field, input } = split(rest);
  return <TextField type="text" {...field} sx={FILL} value={value === null || value === undefined ? '' : value}
    onChange={(e) => onChange(e.target.value)} inputProps={input} />;
}

export function NumInput({ value, onChange, ...rest }: NumInputProps): ReactElement {
  const { field, input } = split(rest);
  return <TextField type="number" {...field} sx={FILL} value={value === null || value === undefined ? '' : value}
    onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} inputProps={input} />;
}

export function Choice({ value, onChange, options, ...rest }: ChoiceProps): ReactElement {
  const { field, input } = split(rest);
  return (
    <TextField select {...field} sx={FILL} value={value === null || value === undefined ? '' : String(value)}
      onChange={(e) => onChange(e.target.value)} inputProps={input}
      SelectProps={{ displayEmpty: true, MenuProps: { PaperProps: { sx: { maxHeight: 360 } } } }}>
      {options.map((o) => <MenuItem key={o.value} value={String(o.value)}>{o.label}</MenuItem>)}
    </TextField>
  );
}

export const r1 = (v: number | null | undefined): string => (v === null || v === undefined ? '-' : (Math.round(v * 10) / 10).toLocaleString());
export const r2 = (v: number | null | undefined): string => (v === null || v === undefined ? '-' : (Math.round(v * 100) / 100).toLocaleString());
export const money = (v: number | null | undefined): string => (v === null || v === undefined ? '-' : Math.round(v).toLocaleString());
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dt(s: string | null | undefined): string { return s ? String(s).slice(0, 16).replace('T', ' ') : '-'; }

interface OrgLike { id: number; parent_id: number | null; name: string }

// organisations as an indented option list
export function orgOptions(orgs: OrgLike[], empty?: string): Option[] {
  const byParent: Record<number, OrgLike[]> = {};
  orgs.forEach((o) => { (byParent[o.parent_id || 0] = byParent[o.parent_id || 0] || []).push(o); });
  const out: Option[] = empty ? [{ value: '', label: empty }] : [];
  (function walk(pid: number, depth: number) {
    (byParent[pid] || []).forEach((o) => { out.push({ value: o.id, label: '  '.repeat(depth) + (depth ? '└ ' : '') + o.name }); walk(o.id, depth + 1); });
  })(0, 0);
  return out;
}
