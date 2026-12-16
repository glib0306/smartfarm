// The overview of an ERP or MES area in the layout of their screens: key-figure tiles (four to six), a breakdown donut,
// plan against actual by month or by day, the latest records with progress bars, rate bars, and where the area has them
// a short list of figures (cost and usage) and a schedule. The figures come from GET /api/erp/summary/:area or
// GET /api/mes/summary/:area: the records of the area. The latest records are a Material UI table.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { Loading, Panel, StatusPill } from './ui';
import { money, useApi } from './common';
import { MonthBars, YearSelect } from './kit';
import { ACTUAL, CAT, Donut, FactItem, Facts, Gantt, GanttRow, LineChart, PLAN, ProgressList } from './charts';
import { Icon } from './icons';

export interface SummaryKpi {
  key: string; label: string; value: number; unit?: string; sub?: string; pct?: number; tone?: 'good' | 'bad' | 'warn' | null; link?: string;
  /** % change against the period before; lower_better: a fall is the good direction (costs, water use) */
  change?: number | null; lower_better?: boolean;
  /** a word in place of the number (system status) */
  text?: string;
}
export interface SummaryColumn { key: string; label: string; type?: 'date' | 'status' | 'num' | 'money' | 'pct' | 'bar' }
export interface AreaSummary {
  area: string; year: number;
  kpis: SummaryKpi[];
  donut: { title: string; unit: string; items: Array<{ label: string; value: number }> };
  /** by month (12 values), or by the days in labels */
  trend: { title: string; unit: string; series: [string, string]; values: [number[], number[]]; labels?: string[] };
  recent: { title: string; link?: string; columns: SummaryColumn[]; rows: Array<Record<string, any>> };
  bars: { title: string; items: Array<{ label: string; value: number | string; pct: number }> };
  facts?: { title: string; items: FactItem[] };
  gantt?: { title: string; from: string; to: string; rows: GanttRow[] };
}

export const TONES = ['#1f9d4c', '#2f86d6', '#c9970f', '#9b59d0', '#e8739e', '#3aa3d9'];

const num = (v: number, digits = 1): string => Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: digits });

export function kpiValue(k: SummaryKpi): { v: string; unit: string } {
  if (k.text) return { v: k.text, unit: '' };
  if (k.unit === 'money') return { v: money(k.value), unit: '' };
  if (k.unit === '%') return { v: num(k.value), unit: '%' };
  return { v: num(k.value), unit: k.unit || '' };
}

export function KpiTile({ k, icon, color }: { k: SummaryKpi; icon: string; color: string }) {
  const { v, unit } = kpiValue(k);
  const body = (
    <>
      <span className="ek-ico solid"><Icon name={icon} size={22} /></span>
      <span className="ek-txt">
        <span className="ek-l">{k.label}</span>
        <span className={'ek-v' + (k.tone ? ' tone-' + k.tone : '') + (k.text ? ' is-text' : '')}>{v}{unit && <small> {unit}</small>}</span>
        <span className="ek-s">
          {k.change !== undefined && k.change !== null && <span className={'ek-chg ' + ((k.change >= 0) !== !!k.lower_better ? 'good' : 'bad')} title={(k.change >= 0 ? 'up ' : 'down ') + Math.abs(k.change) + '% against the period before'}>{k.change >= 0 ? '▲' : '▼'} {Math.abs(k.change)}%</span>}
          {k.pct !== undefined && k.pct !== null && k.unit !== '%' && <b>{num(k.pct)}%</b>}
          {k.sub && <span> {k.sub}</span>}
        </span>
      </span>
    </>
  );
  const style = { '--tone': color } as React.CSSProperties;
  return k.link ? <Link to={k.link} className="erp-kpi" style={style}>{body}</Link> : <div className="erp-kpi" style={style}>{body}</div>;
}

export function KpiTiles({ kpis, icons }: { kpis: SummaryKpi[]; icons: string[] }) {
  return (
    <div className={'erp-kpis' + (kpis.length === 5 ? ' five' : kpis.length > 5 ? ' six' : '')}>
      {kpis.map((k, i) => <KpiTile key={k.key} k={k} icon={icons[i] || 'grid'} color={TONES[i % TONES.length]} />)}
    </div>
  );
}

/** a share in a table cell */
export function CellBar({ pct }: { pct: number }) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  return <span className="cell-bar" title={num(pct) + '%'}><span><i style={{ width: p + '%' }} /></span><b>{num(pct, 0)}%</b></span>;
}

const RIGHT = (c: SummaryColumn) => (c.type === 'num' || c.type === 'money' || c.type === 'pct' ? { textAlign: 'right' as const } : undefined);

function cell(c: SummaryColumn, v: any) {
  if (v === null || v === undefined || v === '') return <span className="muted">-</span>;
  if (c.type === 'status') return <StatusPill status={String(v)} />;
  if (c.type === 'date') return String(v).slice(0, 10);
  if (c.type === 'money') return money(Number(v));
  if (c.type === 'pct') return num(Number(v)) + '%';
  if (c.type === 'num') return num(Number(v), 2);
  if (c.type === 'bar') return <CellBar pct={Number(v)} />;
  return String(v).replace(/_/g, ' ');
}

export function SummaryTable({ recent }: { recent: AreaSummary['recent'] }) {
  if (!recent.rows.length) return <div className="chart-empty">No records yet</div>;
  return (
    <Table size="small" className="table erp-table">
      <TableHead><TableRow>{recent.columns.map((c) => <TableCell key={c.key} style={RIGHT(c)}>{c.label}</TableCell>)}</TableRow></TableHead>
      <TableBody>
        {recent.rows.map((r, i) => <TableRow key={i}>{recent.columns.map((c) => <TableCell key={c.key} style={RIGHT(c)}>{cell(c, r[c.key])}</TableCell>)}</TableRow>)}
      </TableBody>
    </Table>
  );
}

export function TrendChart({ trend, narrow }: { trend: AreaSummary['trend']; narrow?: boolean }) {
  const unit = trend.unit === 'money' ? '' : trend.unit;
  if (trend.labels) {
    return <LineChart labels={trend.labels} unit={unit} height={210}
      series={[{ label: trend.series[0], color: CAT[1], values: trend.values[0], dashed: true }, { label: trend.series[1], color: ACTUAL, values: trend.values[1] }]} />;
  }
  const rows = trend.values[0].map((p, i) => ({ month: i + 1, plan: p, actual: trend.values[1][i] }));
  return <MonthBars rows={rows} unit={unit} height={narrow ? 230 : 210} width={narrow ? 380 : 640} fmtV={trend.unit === 'money' ? (v: number) => money(v) : undefined}
    series={[{ key: 'plan', label: trend.series[0], color: PLAN }, { key: 'actual', label: trend.series[1], color: ACTUAL }]} />;
}

/**
 * path: the summary's address (the year is added when year is set); icons: the tiles' icons in order.
 */
export default function SummaryOverview({ path, icons, year: withYear = true }: { path: string; icons: string[]; year?: boolean }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const [s] = useApi<AreaSummary>(withYear ? path + (path.indexOf('?') >= 0 ? '&' : '?') + 'year=' + year : path);
  if (s === undefined) return null;
  if (!s) return <Loading />;
  const facts = s.facts;
  return (
    <div className="area-overview">
      <KpiTiles kpis={s.kpis} icons={icons} />
      <div className="erp-row">
        <Panel title={s.donut.title} className="erp-card">
          <Donut items={s.donut.items} unit={s.donut.unit} fmtV={s.donut.unit === 'money' ? (v) => money(v) : undefined} />
        </Panel>
        <Panel title={s.trend.title} className={'erp-card' + (facts ? '' : ' span2')} extra={withYear && !s.trend.labels ? <YearSelect value={year} onChange={setYear} /> : null}>
          <TrendChart trend={s.trend} narrow={!!facts} />
        </Panel>
        {facts && <Panel title={facts.title} className="erp-card"><Facts items={facts.items} fmtMoney={money} /></Panel>}
      </div>
      <div className="erp-row">
        <Panel title={s.recent.title} className="erp-card span2" extra={s.recent.link ? <Link className="small" to={s.recent.link}>View all ›</Link> : null}>
          <SummaryTable recent={s.recent} />
        </Panel>
        <Panel title={s.bars.title} className="erp-card">
          <ProgressList items={s.bars.items.map((b) => ({ label: b.label, pct: b.pct, value: b.value }))} showValue={typeof (s.bars.items[0] || {}).value === 'string'}
            color={(i) => CAT[i % CAT.length]} />
        </Panel>
      </div>
      {s.gantt && (
        <div className="erp-row">
          <Panel title={s.gantt.title} className="erp-card span3"><Gantt from={s.gantt.from} to={s.gantt.to} rows={s.gantt.rows} /></Panel>
        </div>
      )}
    </div>
  );
}

/** only the key-figure tiles of an area */
export function SummaryKpis({ path, icons }: { path: string; icons: string[] }) {
  const [s] = useApi<AreaSummary>(path);
  if (!s) return null;
  return <KpiTiles kpis={s.kpis} icons={icons} />;
}
