// The MES dashboard (mock-up "MES Dashboard"): the chain of plans from the annual plan to today's daily report, the farm
// map with its layers, today's farming process execution, crop growth and the yield estimate, weather and field
// sensors, today's resource allocation, power, quality alerts and the latest daily production summary. Everything comes
// from GET /api/mes/dashboard (plans, orders, daily reports, surveys, sensors, power and quality records) and the map from
// GET /api/farm/home.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { Loading, Panel, StatusPill } from '../server/frontend/src/components/ui';
import { useApi } from '../server/frontend/src/components/common';
import { allowed } from '../server/frontend/src/components/Shell';
import { ACTUAL, CAT } from '../server/frontend/src/components/charts';
import { CellBar } from '../server/frontend/src/components/AreaOverview';
import { MonthBars } from '../server/frontend/src/components/kit';
import { Icon } from '../server/frontend/src/components/icons';
import FarmMap, { MapMarker } from '../server/frontend/src/components/FarmMap';

interface ChainStep { key: string; label: string; plans: number; from: string | null; to: string | null; planned: number; executed: number; status: string | null; link: string; area_ha?: number }
interface Dashboard {
  date: string; time: string;
  chain: ChainStep[];
  daily: { date: string | null; reports: number; progress: number | null; link: string };
  execution: Array<{ label: string; orders: number; pct: number; status: string }>;
  growth: { field: string; crop: string; cultivar: string; survey_date: string; stage: string; day: number; of: number; yield_t_ha: number | null; plan_t_ha: number | null; vs_plan: number | null } | null;
  weather: { date: string; conditions: string; t_avg: number; t_max: number; t_min: number; humidity: number; rain: number; soil_moisture: number | null; soil_temp: number | null; water_level: number | null; soil_at: string | null } | null;
  resources: Array<{ key: string; label: string; value: number; of?: number; unit: string; pct: number | null }>;
  power?: { date: string; kwh: number; avg: number; vs_avg: number; days: string[]; values: number[] };
  quality: { link: string; items: Array<{ level: 'critical' | 'serious' | 'warning'; text: string; action: string }> };
  summary: Array<{ unit: string; crop: string; plan: number; done: number; pct: number }>;
}
interface HomeField { id: number; soil_no: string; cultivar_name: string; cultivar_color: string; crop: string; workers: number; visitors: number; [k: string]: any }
interface HomeData { time: string; fields: HomeField[]; equipment: Array<{ id: number; x: number; y: number; status: string; designation: string; equipment_no: string }> }

const num = (v: number | null | undefined, d = 1): string => (v === null || v === undefined ? '-' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d }));
const pctOf = (a: number, b: number): number => (b > 0 ? Math.round((1000 * a) / b) / 10 : 0);
const EQ = { operating: '#1f9d4c', idle: '#c9970f', repair: '#d64545' } as Record<string, string>;
const RES_ICONS: Record<string, string> = { labor: 'users', equipment: 'tractor', materials: 'box', water: 'droplet', land: 'map' };

function Chain({ chain, daily }: { chain: ChainStep[]; daily: Dashboard['daily'] }) {
  return (
    <div className="mes-chain" aria-label="From the annual plan to the daily report">
      {chain.map((c, i) => (
        <React.Fragment key={c.key}>
          <Link to={c.link} className="mes-chain-step">
            <span className="ms-ico" style={{ color: CAT[i], background: CAT[i] + '1a' }}><Icon name={i === 0 ? 'clipboard' : 'calendar'} size={20} /></span>
            <span className="ms-txt">
              <span className="ms-l">{c.label}{c.status && <StatusPill status={c.status} />}</span>
              {c.key === 'annual' && c.area_ha !== undefined
                ? <b>{num(c.area_ha)} <small>ha</small></b>
                : <b>{c.plans ? num(pctOf(c.executed, c.planned)) + ' %' : '-'} <small>{c.plans ? 'executed' : 'no plan'}</small></b>}
              <span className="ms-s">{c.from ? c.from.slice(5) + ' – ' + (c.to || '').slice(5) : 'not drawn up'}{c.plans > 1 ? ' · ' + c.plans + ' plans' : ''}</span>
            </span>
          </Link>
          <span className="mes-chain-arrow" aria-hidden="true">›</span>
        </React.Fragment>
      ))}
      <Link to={daily.link} className="mes-chain-step">
        <span className="ms-ico" style={{ color: CAT[4], background: CAT[4] + '1a' }}><Icon name="log" size={20} /></span>
        <span className="ms-txt">
          <span className="ms-l">Daily report</span>
          <b>{daily.progress === null ? '-' : num(daily.progress) + ' %'} <small>progress</small></b>
          <span className="ms-s">{daily.date ? daily.date + ' · ' + daily.reports + ' reports' : 'no report yet'}</span>
        </span>
      </Link>
    </div>
  );
}

function MapCard() {
  const [home] = useApi<HomeData>('/farm/home');
  const [crops, setCrops] = useState(true);
  const [eq, setEq] = useState(true);
  const [labels, setLabels] = useState(true);
  // the layer list folds up; on a phone it starts folded so the small map stays visible
  const [layersOpen, setLayersOpen] = useState(() => !(window.matchMedia && window.matchMedia('(max-width: 700px)').matches));
  return (
    <Panel title="Farm Map (GeoJSON)" className="erp-card span2" extra={<Link className="small" to="/mes/map">Open map ›</Link>}>
      {!home ? <Loading /> : (
        <div className="mes-map">
          <FarmMap fields={home.fields} height={330} showLabels={labels}
            fillFor={(f) => (crops ? f.cultivar_color : 'transparent')}
            labelFor={(f) => [f.soil_no, String(f.cultivar_name || '').replace(/ \(.*\)/, '')]}
            legend={eq ? [{ color: EQ.operating, label: 'Operating', shape: 'circle' }, { color: EQ.idle, label: 'Idle', shape: 'circle' }, { color: EQ.repair, label: 'Under repair', shape: 'circle' }] : []}>
            {eq && home.equipment.map((e) => <MapMarker key={e.id} x={e.x} y={e.y} r={6} color={EQ[e.status] || '#888'} title={`${e.designation} (${e.equipment_no}): ${e.status}`} />)}
          </FarmMap>
          <div className="mes-layers" role="group" aria-label="Map layers">
            <button type="button" className="mes-layers-head" onClick={() => setLayersOpen(!layersOpen)} aria-expanded={layersOpen}>Layers <span aria-hidden="true">{layersOpen ? '▴' : '▾'}</span></button>
            {layersOpen && <>
            <FormControlLabel disableTypography sx={{ m: 0 }} label={'Fields by crop'} control={<Checkbox size="small" sx={{ p: 0.25 }} checked={crops} onChange={(e) => setCrops(e.target.checked)} />} />
            <FormControlLabel disableTypography sx={{ m: 0 }} label={'Equipment'} control={<Checkbox size="small" sx={{ p: 0.25 }} checked={eq} onChange={(e) => setEq(e.target.checked)} />} />
            <FormControlLabel disableTypography sx={{ m: 0 }} label={'Labels'} control={<Checkbox size="small" sx={{ p: 0.25 }} checked={labels} onChange={(e) => setLabels(e.target.checked)} />} />
            </>}
          </div>
        </div>
      )}
    </Panel>
  );
}

function Execution({ rows }: { rows: Dashboard['execution'] }) {
  return (
    <Panel title="Daily Farming Process Execution (Today)" className="erp-card" extra={<Link className="small" to="/mes/production?tab=orders">Orders ›</Link>}>
      {!rows.length ? <div className="chart-empty">No orders today</div> : (
        <ul className="mes-exec">
          {rows.map((r, i) => (
            <li key={i}>
              <span className="lbl" title={r.label}>{r.label}<small>{r.orders} order{r.orders === 1 ? '' : 's'}</small></span>
              <CellBar pct={r.pct} />
              <StatusPill status={r.status} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Growth({ g }: { g: Dashboard['growth'] }) {
  return (
    <Panel title="Crop Growth Stage & Yield Estimate" className="erp-card" extra={<Link className="small" to="/mes/quality?tab=growth">Forecast ›</Link>}>
      {!g ? <div className="chart-empty">No growth survey yet</div> : (
        <div className="mes-growth">
          <div className="mg-head"><Icon name="sprout" size={22} /><div><b>{g.cultivar}</b><span className="muted small">Field {g.field} · surveyed {g.survey_date}</span></div></div>
          <div className="mg-stage"><span>Growth stage</span><b>{g.stage}</b></div>
          <div className="pl-bar" title={`day ${g.day} of ${g.of}`}><span style={{ width: Math.min(100, pctOf(g.day, g.of)) + '%', background: ACTUAL }} /></div>
          <div className="muted small">Day {g.day} of {g.of} ({num(pctOf(g.day, g.of), 0)} % of the season)</div>
          <div className="mg-yield">
            <div><span>Yield estimate (CPS model)</span><b>{num(g.yield_t_ha)} <small>t/ha</small></b></div>
            <div><span>Plan target</span><b>{num(g.plan_t_ha)} <small>t/ha</small></b></div>
            {g.vs_plan !== null && <div><span>Against the plan</span><b className={g.vs_plan >= 0 ? 'text-good' : 'text-bad'}>{g.vs_plan >= 0 ? '▲' : '▼'} {Math.abs(g.vs_plan)} %</b></div>}
          </div>
        </div>
      )}
    </Panel>
  );
}

function Weather({ w }: { w: Dashboard['weather'] }) {
  if (!w) return <Panel title="Weather & Field Sensors" className="erp-card"><div className="chart-empty">No weather records</div></Panel>;
  const items: Array<[string, string, string, string]> = [
    ['thermo', 'Temperature', num(w.t_avg), '°C'], ['thermo', 'Min / max', num(w.t_min, 0) + ' / ' + num(w.t_max, 0), '°C'],
    ['droplet', 'Humidity', num(w.humidity, 0), '%'], ['droplet', 'Rainfall', num(w.rain), 'mm'],
    ['leaf', 'Soil moisture', num(w.soil_moisture), '%'], ['thermo', 'Soil temperature', num(w.soil_temp), '°C'],
    ['gauge', 'Paddy water level', num(w.water_level), 'cm']
  ];
  return (
    <Panel title="Weather & Field Sensors" className="erp-card" extra={<span className="small muted">{w.date} · {w.conditions}</span>}>
      <ul className="mes-sensors">
        {items.map(([ic, l, v, u]) => <li key={l}><Icon name={ic} size={18} /><span>{l}</span><b>{v} <small>{u}</small></b></li>)}
      </ul>
      {w.soil_at && <div className="muted small">Field sensors: average of the latest readings ({w.soil_at.slice(0, 16).replace('T', ' ')})</div>}
    </Panel>
  );
}

function Resources({ rows }: { rows: Dashboard['resources'] }) {
  return (
    <Panel title="Resource Allocation (Today)" className="erp-card" extra={<Link className="small" to="/mes/resources">Details ›</Link>}>
      <div className="mes-res">
        {rows.map((r, i) => (
          <div key={r.key} className="mes-res-tile">
            <span className="ek-ico" style={{ color: CAT[i], background: CAT[i] + '1a' }}><Icon name={RES_ICONS[r.key] || 'grid'} size={18} /></span>
            <span className="l">{r.label}</span>
            <b>{num(r.value)}{r.of !== undefined && r.of !== null ? <small> / {num(r.of)}</small> : null}</b>
            <span className="u">{r.unit}</span>
            {r.pct !== null && <CellBar pct={r.pct} />}
          </div>
        ))}
      </div>
    </Panel>
  );
}

function Power({ p }: { p: NonNullable<Dashboard['power']> }) {
  return (
    <Panel title="Power Consumption" className="erp-card" extra={<Link className="small" to="/mes/power">Details ›</Link>}>
      <div className="mes-power-head">
        <div><span className="muted small">Today ({p.date})</span><b>{num(p.kwh, 0)} <small>kWh</small></b></div>
        <div><span className="muted small">Against the 30-day average</span>
          <b className={p.vs_avg <= 100 ? 'text-good' : 'text-bad'}>{num(p.vs_avg)} %</b></div>
      </div>
      <MonthBars rows={p.days.map((d, i) => ({ day: d, kwh: p.values[i] }))} labelKey="day" height={170} width={400} unit="kWh" series={[{ key: 'kwh', label: 'Consumption', color: ACTUAL }]} />
    </Panel>
  );
}

const LEVEL_ICON = { critical: 'alert', serious: 'alert', warning: 'info' } as Record<string, string>;

function Quality({ q }: { q: Dashboard['quality'] }) {
  return (
    <Panel title="Quality Control / Inspection" className="erp-card" extra={<Link className="small" to={q.link}>All ›</Link>}>
      {!q.items.length ? <div className="chart-empty">No open deviations or high pest risk</div> : (
        <ul className="erp-alerts mes-quality">
          {q.items.map((it, i) => (
            <li key={i} className={'lvl-' + it.level}>
              <Icon name={LEVEL_ICON[it.level] || 'info'} size={18} />
              <span className="txt">{it.text}</span>
              <Button component={Link} to={q.link} className="btn btn-small" size="small">{it.action}</Button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Summary({ rows, date }: { rows: Dashboard['summary']; date: string | null }) {
  return (
    <Panel title={'Daily Production Summary' + (date ? ' (' + date + ')' : '')} className="erp-card" extra={<Link className="small" to="/mes/diary">Daily ›</Link>}>
      {!rows.length ? <div className="chart-empty">No daily report yet</div> : (
        <div className="table-x"><Table size="small" className="table erp-table">
          <TableHead><TableRow><TableCell>Unit</TableCell><TableCell>Crop</TableCell><TableCell align="right">Plan</TableCell><TableCell align="right">Done</TableCell><TableCell>Progress</TableCell></TableRow></TableHead>
          <TableBody>{rows.map((r, i) => <TableRow key={i}><TableCell>{r.unit}</TableCell><TableCell>{r.crop}</TableCell><TableCell align="right">{num(r.plan, 2)}</TableCell><TableCell align="right">{num(r.done, 2)}</TableCell><TableCell><CellBar pct={r.pct} /></TableCell></TableRow>)}</TableBody>
        </Table></div>
      )}
    </Panel>
  );
}

export default function MesDashboard({ user }: { user: any }) {
  const [d] = useApi<Dashboard>('/mes/dashboard');
  if (d === undefined) return null;
  if (!d) return <Loading />;
  return (
    <div className="mes-dash">
      <Chain chain={d.chain} daily={d.daily} />
      <div className="erp-row">
        <MapCard />
        <Execution rows={d.execution} />
      </div>
      <div className="erp-row">
        <Growth g={d.growth} />
        <Weather w={d.weather} />
        <Resources rows={d.resources} />
      </div>
      <div className="erp-row">
        {d.power && allowed(user, ['power_consumption', 'power_system']) ? <Power p={d.power} /> : null}
        <Quality q={d.quality} />
        <Summary rows={d.summary} date={d.daily.date} />
      </div>
    </div>
  );
}
