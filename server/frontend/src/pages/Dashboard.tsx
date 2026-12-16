// Integrated dashboard (SRS 8.3): one screen over ERP plans, MES execution, field sensors and alarms, on top of the
// bird's-eye photo. Every number is read from /api/dashboard; planned, measured and estimated values are labelled.
import React, { ReactNode, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api';
import { useRealtime } from '../realtime';
import FarmMap, { MapInfo, MapMarker, useMapInfo } from '../components/FarmMap';
import { Loading, Panel, notifyError } from '../components/ui';
import { allowed } from '../components/Shell';
import CpsFeedPanel from '../../../../cps/CpsFeedPanel';

// validated pair (light surface): CVD ΔE 25.9, contrast >= 3:1
const PLANNED = '#2a78d6';
const EXECUTED = '#c8641f';
const CROP_FILL: Record<string, string> = { rice: '#3fbf5f', wheat: '#f0c419' };
const ALARM_ICON: Record<string, string> = { error: '⛔', warning: '⚠', info: 'ℹ' };

type Row = Record<string, any>;
interface DashboardData {
  time: string;
  sensors: {
    online: number; total: number;
    measured: { temperature: number | null; humidity: number | null; soil_moisture: number | null };
    list: Array<{ sensor_no: string; location: string; x: number; y: number; age_min: number | null; temperature: number | null; humidity: number | null }>;
  };
  land: { cultivated_ha: number; seed_fields: Array<{ crop: string; ha: number }>; parcels: Array<{ land_use: string; ha: number }> };
  execution: { progress_pct: number | null; month_executed_ha: number; month_planned_ha: number; trend: Row[] };
  plans: {
    annual: { planned_yield_t: number; variant_name: string; planned_revenue: number; planned_cost: number } | null;
    active: Array<{ plan_type: string; status: string; n: number }>;
  };
  harvest: Array<{ estimated_yield_t: number | null; harvested_ha: number | null; readiness: string; fields: number }>;
  equipment: Record<string, number | undefined>;
  workforce: { present: Record<string, number | undefined> };
  irrigation: { pumps: Array<{ status: string; n: number }> };
  power: { daily: Array<{ date: string; kwh: number }> };
  quality: { abnormal_growth: Array<{ soil_no: string }>; pests_7d: Array<{ soil_no: string; category: string; pest_name: string }> };
  alarms: Array<{ level: string; source: string; text: string }>;
}
/** a traced seed field of the map (soil_no, crop, ...) */
type DashField = MapInfo['fields'][number];
type TipValue = number | string | Array<number | string>;

declare global {
  interface Window { __sfDash?: ReturnType<typeof setTimeout> }
}

function fmtNum(v: number | null | undefined, d = 0): string { return v === null || v === undefined ? '–' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d }); }

function Kpi({ label, value, unit, sub, to }: { label: ReactNode; value: ReactNode; unit?: ReactNode; sub?: ReactNode; to?: string }) {
  const body = (
    <>
      <span className="l">{label}</span>
      <span className="v">{value}{unit && <small> {unit}</small>}</span>
      {sub && <span className="s">{sub}</span>}
    </>
  );
  return to ? <Link to={to} className="kpi-card">{body}</Link> : <div className="kpi-card">{body}</div>;
}

export default function Dashboard({ user }: { user: { full_name: string; [k: string]: any } }) {
  const [d, setD] = useState<DashboardData | null>(null);
  const info = useMapInfo();
  const load = useMemo(() => () => api<DashboardData>('/dashboard').then(setD).catch(notifyError), []);
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);
  // refresh soon after any change elsewhere in the system
  useRealtime(['mes.events', 'erp.events', 'system.alerts'], () => { clearTimeout(window.__sfDash); window.__sfDash = setTimeout(load, 1500); });

  const flagged = useMemo(() => {
    const o: Record<string, string> = {};
    if (d) {
      d.quality.abnormal_growth.forEach((a) => { o[a.soil_no] = 'Abnormal growth'; });
      d.quality.pests_7d.forEach((p) => { o[p.soil_no] = (p.category === 'disease' ? 'Disease: ' : 'Pest: ') + p.pest_name; });
    }
    return o;
  }, [d]);

  if (!d) return <Loading text="Loading the integrated dashboard..." />;
  const eq = d.equipment;
  const eqTotal = (eq.operating || 0) + (eq.idle || 0) + (eq.repair || 0);
  const pumps = d.irrigation.pumps.reduce<Record<string, number>>((a, p) => ({ ...a, [p.status]: p.n }), {});
  const pumpTotal = d.irrigation.pumps.reduce((a, p) => a + p.n, 0);
  const powerToday = d.power.daily.length ? d.power.daily[d.power.daily.length - 1].kwh : null;
  const seedHa = d.land.seed_fields.reduce((a, r) => a + r.ha, 0);
  const estYield = d.harvest.reduce((a, r) => a + (r.estimated_yield_t || 0), 0);
  const harvested = d.harvest.reduce((a, r) => a + (r.harvested_ha || 0), 0);
  const land = d.land.seed_fields.map((r) => ({ name: r.crop === 'rice' ? 'Rice (seed)' : 'Wheat (seed)', ha: r.ha }))
    .concat(d.land.parcels.map((p) => ({ name: p.land_use, ha: p.ha }))).sort((a, b) => b.ha - a.ha);
  const m = d.sensors.measured;
  const fields: DashField[] = info ? info.fields : [];

  return (
    <div className="dash">
      <section className="hero" style={{ backgroundImage: `url(${(info && info.image) || '/images/farm-aerial.jpg?v=20261214'})` }}>
        <div className="hero-in">
          <div>
            <div className="hero-k">Integrated dashboard</div>
            <h2>{(info && info.farm_name) || 'SmartFarm'}</h2>
            <div className="hero-sub">Welcome, {user.full_name} · updated {new Date(d.time).toLocaleTimeString()}</div>
          </div>
          <div className="hero-weather" title={'Average of ' + d.sensors.online + ' online field sensors (measured)'}>
            <div><b>{fmtNum(m.temperature, 1)}</b><span>°C air</span></div>
            <div><b>{fmtNum(m.humidity, 0)}</b><span>% humidity</span></div>
            <div><b>{fmtNum(m.soil_moisture, 1)}</b><span>% soil moisture</span></div>
            <div><b>{d.sensors.online}/{d.sensors.total}</b><span>sensors online</span></div>
          </div>
        </div>
      </section>

      <div className="kpi-row">
        <Kpi label="Cultivated land" value={fmtNum(d.land.cultivated_ha, 1)} unit="ha" sub={`${fmtNum(seedHa, 1)} ha seed rice & wheat`} to="/map" />
        <Kpi label="Plan progress (month)" value={d.execution.progress_pct === null ? '–' : fmtNum(d.execution.progress_pct, 1)} unit="%"
          sub={`${fmtNum(d.execution.month_executed_ha, 1)} of ${fmtNum(d.execution.month_planned_ha, 1)} ha executed`} to="/mes/fulfilment" />
        <Kpi label="Seed yield (estimated)" value={fmtNum(estYield, 0)} unit="t"
          sub={d.plans.annual ? `annual plan ${fmtNum(d.plans.annual.planned_yield_t, 0)} t` : 'no annual plan'} to="/mes/machinery-map" />
        <Kpi label="Harvested" value={fmtNum(harvested, 1)} unit="ha" sub={`${d.harvest.filter((h) => h.readiness === 'ready').reduce((a, h) => a + h.fields, 0)} fields ready`} to="/mes/machinery-map" />
        <Kpi label="Machinery operating" value={`${eq.operating || 0}/${eqTotal}`} sub={`${eq.repair || 0} under repair`} to="/mes/equipment" />
        <Kpi label="People on the farm" value={fmtNum((d.workforce.present.operator || 0) + (d.workforce.present.visitor || 0))}
          sub={`${d.workforce.present.operator || 0} operators · ${d.workforce.present.visitor || 0} visitors`} />
        <Kpi label="Irrigation pumps" value={`${pumps.running || 0}/${pumpTotal}`} sub={pumps.fault ? `${pumps.fault} in fault` : 'no faults'} to="/mes/irrigation" />
        <Kpi label="Power today" value={fmtNum(powerToday, 0)} unit="kWh" sub="metered" to="/mes/power/consumption" />
      </div>

      <div className="grid dash-main">
        <Panel title="Farm overview" extra={<Link className="small" to="/map">Open farm map ›</Link>}>
          <FarmMap fields={fields} fillFor={(f: DashField) => (flagged[f.soil_no] ? '#e5484d' : CROP_FILL[f.crop] || '#7cc47c')} fieldOpacity={0.45}
            labelFor={(f: DashField) => [f.soil_no, f.crop === 'rice' ? 'Seed rice' : 'Seed wheat', flagged[f.soil_no]]} featureLabels
            legend={[{ color: CROP_FILL.rice, label: 'Seed rice' }, { color: CROP_FILL.wheat, label: 'Seed wheat' },
              { color: '#e5484d', label: 'Abnormal / pest (7 days)' }, { color: '#2a78d6', label: 'Weather sensor', shape: 'circle' as const }]}>
            {d.sensors.list.map((s) => (
              <MapMarker key={s.sensor_no} x={s.x} y={s.y} r={6} color={s.age_min !== null && s.age_min <= 120 ? '#2a78d6' : '#8a8f8c'}
                title={`${s.sensor_no} ${s.location}: ${fmtNum(s.temperature, 1)} °C, ${fmtNum(s.humidity, 0)} % (${s.age_min} min ago)`} />
            ))}
          </FarmMap>
        </Panel>
        <div className="grid" style={{ alignContent: 'start' }}>
          <Panel title={`Alarms & warnings (${d.alarms.length})`}>
            {d.alarms.length === 0 ? <div className="muted small">No active alarms.</div> : (
              <ul className="alarm-list">
                {d.alarms.map((a, i) => (
                  <li key={i} className={'al-' + a.level}><span aria-hidden="true">{ALARM_ICON[a.level]}</span>
                    <span><b>{a.source}</b> · {a.text}</span></li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Field quality (last 7 days)">
            <div className="small">
              <div><b>{d.quality.abnormal_growth.length}</b> fields with abnormal growth{d.quality.abnormal_growth.length ? ': ' + d.quality.abnormal_growth.map((a) => a.soil_no).join(', ') : ''}</div>
              <div><b>{d.quality.pests_7d.length}</b> pest / disease reports{d.quality.pests_7d.length ? ' in ' + Array.from(new Set(d.quality.pests_7d.map((p) => p.soil_no))).join(', ') : ''}</div>
            </div>
            <Link className="small" to="/mes/quality/pests">Pest monitoring ›</Link>
          </Panel>
          <Panel title="Plans in force">
            <Table className="table" size="small">
              <TableBody>
                {d.plans.active.map((p, i) => (
                  <TableRow key={i}><TableCell>{p.plan_type}</TableCell><TableCell><span className={'pill pill-' + p.status}>{p.status}</span></TableCell>
                    <TableCell align="right">{p.n}</TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
            {d.plans.annual && <div className="small muted" style={{ marginTop: 6 }}>Annual: {d.plans.annual.variant_name} — planned revenue {fmtNum(d.plans.annual.planned_revenue)} ,
              cost {fmtNum(d.plans.annual.planned_cost)}</div>}
          </Panel>
        </div>
      </div>

      <div className="grid g3" style={{ marginTop: 12 }}>
        <Panel title="Field work: planned vs executed (ha)">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={d.execution.trend} margin={{ top: 8, right: 8, left: -12, bottom: 0 }} barGap={2}>
              <CartesianGrid stroke="#e6ebe7" vertical={false} />
              <XAxis dataKey="month" tick={{ fontSize: 11 }} tickLine={false} axisLine={{ stroke: '#c9d3cb' }} />
              <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
              <Tooltip formatter={(v: TipValue) => v + ' ha'} cursor={{ fill: 'rgba(0,0,0,.04)' }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="planned_ha" name="Planned" fill={PLANNED} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
              <Bar dataKey="executed_ha" name="Executed" fill={EXECUTED} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>
        <Panel title="Land use (ha)">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={land} layout="vertical" margin={{ top: 0, right: 30, left: 10, bottom: 0 }}>
              <XAxis type="number" hide />
              <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} interval={0} />
              <Tooltip formatter={(v: TipValue) => v + ' ha'} cursor={{ fill: 'rgba(0,0,0,.04)' }} />
              <Bar dataKey="ha" name="Area" fill={PLANNED} radius={[0, 4, 4, 0]} maxBarSize={14} isAnimationActive={false}
                label={{ position: 'right', fontSize: 11, fill: '#4c5d52' }} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>
        <Panel title="Power consumption (kWh per day, metered)">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={d.power.daily} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="#e6ebe7" vertical={false} />
              <XAxis dataKey="date" tick={{ fontSize: 11 }} tickLine={false} axisLine={{ stroke: '#c9d3cb' }} />
              <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
              <Tooltip formatter={(v: TipValue) => fmtNum(Number(v)) + ' kWh'} cursor={{ fill: 'rgba(0,0,0,.04)' }} />
              <Bar dataKey="kwh" name="Energy" fill={PLANNED} radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>
      </div>
      <CpsFeedPanel linkable={allowed(user, 'cps')} />
    </div>
  );
}
