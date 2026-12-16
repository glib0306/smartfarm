// CPS environmental monitoring (SRS 5.3, CPS-011 .. CPS-019): weather station and forecast, micro-climate stations,
// soil conditions per field on the bird's-eye photo, the irrigation system and the greenhouses. All values here are
// measured by sensors unless marked as forecast.
import React, { useState } from 'react';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import FarmMap from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, PageTitle, Panel, StatusPill, Tabs } from '../server/frontend/src/components/ui';
import { Kpi, useApi, useQueryParam } from '../server/frontend/src/components/common';
import { BasisBadge, CAT, CommPill, SimTag, TimeChart, ago, fmtMetric, metricLabel, n1 } from './cpsKit';
import { Greenhouse, IrrigationResponse, SeriesResponse, SoilField, WeatherResponse } from './types';

const HOURS = [24, 72, 168];
function HoursSelect({ value, onChange }: { value: number; onChange: (h: number) => void }) {
  return <TextField select value={String(value)} onChange={(e) => onChange(Number(e.target.value))} inputProps={{ 'aria-label': 'Period' }}>{HOURS.map((h) => <MenuItem key={h} value={String(h)}>{h < 48 ? h + ' h' : h / 24 + ' days'}</MenuItem>)}</TextField>;
}

function Series({ ids, metric, hours, height = 210, refs }: { ids: number[]; metric: string; hours: number; height?: number; refs?: Array<{ y: number; label: string; color?: string }> }) {
  const [d] = useApi<SeriesResponse>(ids.length ? '/cps/env/series?sensor_ids=' + ids.join(',') + '&metric=' + metric + '&hours=' + hours : null);
  if (!d) return <Loading />;
  return <TimeChart rows={d.rows} series={d.sensors.map((s, i) => ({ key: s, label: s, color: CAT[i % CAT.length] }))} unit={d.unit === 'C' ? '°C' : d.unit}
    height={height} refs={refs} bars={metric === 'rainfall'} />;
}

function WeatherTab() {
  const [w] = useApi<WeatherResponse>('/cps/env/weather');
  const [hours, setHours] = useState(72);
  const [metric, setMetric] = useState('temperature');
  if (!w) return <Loading />;
  const st = w.station;
  const v = st ? st.values : {};
  const daily = w.daily.map((d) => ({ t: d.d, t_max: d.t_max, t_min: d.t_min, rain: d.rainfall }));
  const fc = w.forecast.map((d) => ({ t: d.d, t_max: d.t_max, t_min: d.t_min }));
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Air temperature" value={fmtMetric('temperature', v.temperature)} sub={'72 h: ' + n1(w.env.measured.t_min_72h) + ' … ' + n1(w.env.measured.t_max_72h) + ' °C'} />
        <Kpi label="Humidity" value={fmtMetric('humidity', v.humidity)} sub={w.env.measured.wet_hours_48h + ' h ≥ 90 % in 48 h'} />
        <Kpi label="Rain (72 h)" value={n1(w.env.measured.rain_72h)} unit="mm" sub={'now ' + fmtMetric('rainfall', v.rainfall)} />
        <Kpi label="Wind" value={fmtMetric('wind_speed', v.wind_speed)} sub={'from ' + Math.round(Number(v.wind_dir || 0)) + '° · max 72 h ' + n1(w.env.measured.wind_max_72h) + ' m/s'} />
        <Kpi label="Solar radiation" value={fmtMetric('solar', v.solar)} />
        <Kpi label="Air pressure" value={fmtMetric('pressure', v.pressure)} />
      </div>
      <div className="grid g2">
        <Panel title={<span>Weather station {st ? st.sensor_no : ''} <SimTag on={st ? st.simulated : 0} /></span>} extra={<span className="row">
          <TextField select value={metric} onChange={(e) => setMetric(e.target.value)} inputProps={{ 'aria-label': 'Metric' }}>
            {['temperature', 'humidity', 'rainfall', 'wind_speed', 'solar', 'pressure'].map((m) => <MenuItem key={m} value={m}>{metricLabel(m)}</MenuItem>)}</TextField>
          <HoursSelect value={hours} onChange={setHours} /><BasisBadge basis="measured" /></span>}>
          {st ? <Series ids={[st.id]} metric={metric} hours={hours} /> : <p className="muted">No weather station registered.</p>}
          {st && <p className="small muted">Last report {ago(st.at)} · <CommPill state={st.comm_state} /></p>}
        </Panel>
        <Panel title="Daily observations (30 days)" extra={<BasisBadge basis="measured" />}>
          <TimeChart rows={daily} series={[{ key: 't_max', label: 'Max °C', color: CAT[1] }, { key: 't_min', label: 'Min °C', color: CAT[0] }]} unit="°C" height={150} xFmt={(x) => x.slice(5)} />
          <TimeChart rows={daily} series={[{ key: 'rain', label: 'Rain mm', color: CAT[0] }]} unit="mm" height={110} bars xFmt={(x) => x.slice(5)} />
        </Panel>
      </div>
      <Panel title="Forecast" extra={<BasisBadge basis="forecast" />}>
        <div className="grid g2">
          <TimeChart rows={fc} series={[{ key: 't_max', label: 'Max °C', color: CAT[1], dashed: true }, { key: 't_min', label: 'Min °C', color: CAT[0], dashed: true }]} unit="°C" height={170} xFmt={(x) => x.slice(5)} />
          <DataTable rows={w.forecast} rowKey={(d) => d.d} maxHeight={200} columns={[
            { key: 'd', label: 'Day' }, { key: 'conditions', label: 'Conditions' }, { key: 't_min', label: 'Min °C', align: 'right' },
            { key: 't_max', label: 'Max °C', align: 'right' }, { key: 'humidity', label: 'RH %', align: 'right' }]} />
        </div>
      </Panel>
    </div>
  );
}

function MicroTab() {
  const [w] = useApi<WeatherResponse>('/cps/env/weather');
  const [metric, setMetric] = useState('temperature');
  const [hours, setHours] = useState(72);
  if (!w) return <Loading />;
  const ids = w.micro.map((m) => m.id);
  return (
    <div className="grid g-side-r">
      <Panel title="Micro-climate stations" extra={<span className="row">
        <TextField select value={metric} onChange={(e) => setMetric(e.target.value)} inputProps={{ 'aria-label': 'Metric' }}>
          {['temperature', 'humidity', 'wind_speed', 'rainfall', 'solar'].map((m) => <MenuItem key={m} value={m}>{metricLabel(m)}</MenuItem>)}</TextField>
        <HoursSelect value={hours} onChange={setHours} /><BasisBadge basis="measured" /></span>}>
        <Series ids={ids} metric={metric} hours={hours} height={300} />
        <p className="small muted">Hourly means of accepted readings. Stations stand in different parts of the farm, so their differences are the micro-climate.</p>
      </Panel>
      <Panel title="Now">
        <DataTable rows={w.micro} rowKey={(m) => m.id} columns={[
          { key: 'sensor_no', label: 'Station', render: (m) => <span>{m.sensor_no} <SimTag on={m.simulated} /></span> },
          { key: 't', label: '°C', align: 'right', render: (m) => n1(m.values.temperature) }, { key: 'h', label: 'RH %', align: 'right', render: (m) => n1(m.values.humidity) },
          { key: 'w', label: 'm/s', align: 'right', render: (m) => n1(m.values.wind_speed) }, { key: 'c', label: '', render: (m) => <CommPill state={m.comm_state} /> }]} />
        <h4>Spread between stations</h4>
        <Table className="table" size="small"><TableBody>
          {w.micro_spread.map((s) => <TableRow key={s.metric}><TableCell>{metricLabel(s.metric)}</TableCell><TableCell className="num">{fmtMetric(s.metric, s.min)} … {fmtMetric(s.metric, s.max)}</TableCell></TableRow>)}
        </TableBody></Table>
        <p className="small muted">{w.micro.map((m) => m.sensor_no + ': ' + m.name.split(' - ')[1]).join(' · ')}</p>
      </Panel>
    </div>
  );
}

const SOIL_COLORS: Record<string, string> = { ok: '#257de0', dry: '#c8641f', 'low water': '#f2a600', 'no data': '#c9d1cc' };
function moistColor(v: number | undefined): string {
  if (v === undefined) return '#c9d1cc';
  const steps: Array<[number, string]> = [[18, '#c8641f'], [24, '#f2b28a'], [32, '#cce3fd'], [45, '#84b9f3'], [999, '#257de0']];
  return (steps.find((s) => v < s[0]) as [number, string])[1];
}
function SoilTab() {
  const [d] = useApi<{ fields: SoilField[] }>('/cps/env/soil');
  const [mode, setMode] = useState('status');
  const [sel, setSel] = useState<number | null>(null);
  const [hours, setHours] = useState(168);
  if (!d) return <Loading />;
  const f = sel ? d.fields.find((x) => x.id === sel) : null;
  return (
    <div className="grid g-side-r">
      <Panel title={<span className="row">Soil <TextField select value={mode} onChange={(e) => setMode(e.target.value)} inputProps={{ 'aria-label': 'Colouring' }}>
        <MenuItem value="status">status against limits</MenuItem><MenuItem value="moisture">moisture</MenuItem></TextField></span>} extra={<BasisBadge basis="measured" text="measured by field probes" />}>
        <FarmMap fields={d.fields} fillFor={(x) => (mode === 'status' ? SOIL_COLORS[x.status] : moistColor(x.values.soil_moisture))} fieldOpacity={0.6}
          labelFor={(x) => [x.soil_no, x.values.soil_moisture !== undefined ? n1(x.values.soil_moisture) + ' %' : '']} selectedId={sel} onFieldClick={(x) => setSel(x.id)}
          onMapClick={() => setSel(null)} featureLabels={false}
          legend={mode === 'status' ? Object.keys(SOIL_COLORS).map((k) => ({ color: SOIL_COLORS[k], label: k }))
            : [{ color: '#c8641f', label: '< 18 %' }, { color: '#f2b28a', label: '18–24 %' }, { color: '#cce3fd', label: '24–32 %' }, { color: '#84b9f3', label: '32–45 %' }, { color: '#257de0', label: '≥ 45 %' }]} />
      </Panel>
      <div className="stack">
        {f ? (
          <Panel title={'Field ' + f.soil_no + ' · ' + f.crop} extra={<HoursSelect value={hours} onChange={setHours} />}>
            <p className="small">{f.sensor_no || 'no probe'} {f.comm_state && <CommPill state={f.comm_state} />} · last report {ago(f.last_seen_at)}</p>
            <Table className="table" size="small"><TableBody>
              {Object.keys(f.values).map((k) => <TableRow key={k}><TableCell>{metricLabel(k)}</TableCell><TableCell className="num">{fmtMetric(k, f.values[k])}</TableCell>
                <TableCell className="small muted">{f.limits[k] && f.limits[k].low !== null ? 'alarm < ' + f.limits[k].low : ''}</TableCell></TableRow>)}
              <TableRow><TableCell>Moisture change 24 h</TableCell><TableCell className="num">{f.moisture_change_24h === null ? '-' : (f.moisture_change_24h > 0 ? '+' : '') + f.moisture_change_24h + ' %'}</TableCell><TableCell /></TableRow>
            </TableBody></Table>
            {f.sensor_id && <Series ids={[f.sensor_id]} metric={f.crop === 'rice' ? 'water_level' : 'soil_moisture'} hours={hours} height={170}
              refs={f.limits[f.crop === 'rice' ? 'water_level' : 'soil_moisture'] && f.limits[f.crop === 'rice' ? 'water_level' : 'soil_moisture'].low !== null
                ? [{ y: f.limits[f.crop === 'rice' ? 'water_level' : 'soil_moisture'].low as number, label: 'alarm limit' }] : []} />}
          </Panel>
        ) : null}
        <Panel title="Fields outside limits">
          <DataTable rows={d.fields.filter((x) => x.status !== 'ok')} rowKey={(x) => x.id} onRowClick={(x) => setSel(x.id)} empty="All fields within limits" columns={[
            { key: 'soil_no', label: 'Field' }, { key: 'crop', label: 'Crop' }, { key: 'status', label: 'State', render: (x) => <StatusPill status={x.status} /> },
            { key: 'm', label: 'Moisture', align: 'right', render: (x) => n1(x.values.soil_moisture, ' %') }, { key: 'w', label: 'Water', align: 'right', render: (x) => n1(x.values.water_level, ' cm') }]} />
        </Panel>
      </div>
    </div>
  );
}

function IrrigationTab() {
  const [d] = useApi<IrrigationResponse>('/cps/env/irrigation');
  const [hours, setHours] = useState(168);
  if (!d) return <Loading />;
  const res = d.gauges.find((g) => g.sensor_no === 'WL-01') || d.gauges.find((g) => g.kind === 'water_level');
  const levels = d.gauges.filter((g) => g.kind === 'water_level');
  const flows = d.gauges.filter((g) => g.kind === 'flow');
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Reservoir level" value={res ? fmtMetric('water_level', res.values.water_level, res.units.water_level) : '-'} />
        <Kpi label="Pumps running" value={d.pumps.filter((p) => p.status === 'running').length + ' / ' + d.pumps.length} sub={d.pumps.filter((p) => p.status === 'fault').length + ' in fault'} />
        <Kpi label="Pumped (24 h)" value={Math.round(d.pumps.reduce((a, p) => a + (p.volume_24h || 0), 0)).toLocaleString()} unit="m³" />
        <Kpi label="Paddy water (mean)" value={n1(d.paddy.avg_level_cm)} unit="cm" sub={d.paddy.below_1cm + ' of ' + d.paddy.fields + ' paddies below 1 cm'} tone={d.paddy.below_1cm ? 'bad' : null} />
      </div>
      <div className="grid g2">
        <Panel title="Water levels" extra={<span className="row"><HoursSelect value={hours} onChange={setHours} /><BasisBadge basis="measured" /></span>}>
          <Series ids={levels.map((g) => g.id)} metric="water_level" hours={hours} />
          <p className="small muted">{levels.map((g) => g.sensor_no + ': ' + g.name).join(' · ')} (metres)</p>
        </Panel>
        <Panel title="Pump flow" extra={<BasisBadge basis="measured" />}>
          <Series ids={flows.map((g) => g.id)} metric="flow" hours={hours} />
          <DataTable rows={d.pumps} rowKey={(p) => p.id} columns={[
            { key: 'name', label: 'Pump' }, { key: 'status', label: 'Status', render: (p) => <StatusPill status={p.status} /> },
            { key: 'flow_m3h', label: 'Rated m³/h', align: 'right' }, { key: 'measured_flow', label: 'Measured m³/h', align: 'right', render: (p) => (p.measured_flow === null ? '-' : Math.round(p.measured_flow)) },
            { key: 'volume_24h', label: 'm³ in 24 h', align: 'right', render: (p) => (p.volume_24h === null || p.volume_24h === undefined ? '-' : p.volume_24h.toLocaleString()) }]} />
        </Panel>
      </div>
    </div>
  );
}

function GreenhouseTab() {
  const [gh] = useApi<Greenhouse[]>('/cps/env/greenhouses');
  const [hours, setHours] = useState(72);
  if (!gh) return <Loading />;
  return (
    <div className="grid g2">
      {gh.map((g) => (
        <Panel key={g.id} title={<span>{g.code} · {g.name} {g.sensor && <SimTag on={g.sensor.simulated} />}</span>} extra={<span className="row"><StatusPill status={g.state} /><HoursSelect value={hours} onChange={setHours} /></span>}>
          <Table className="table" size="small"><TableHead><TableRow><TableCell component="th">Measured</TableCell><TableCell component="th" className="num">now</TableCell><TableCell component="th">target</TableCell><TableCell component="th" className="num">24 h range</TableCell><TableCell component="th" className="num">in target 24 h</TableCell></TableRow></TableHead><TableBody>
            {[['temperature', g.t_min + ' – ' + g.t_max + ' °C'], ['humidity', g.rh_min + ' – ' + g.rh_max + ' %'], ['co2', '≤ ' + g.co2_max + ' ppm'], ['light', '']].map(([m, tgt]) => (
              <TableRow key={m}><TableCell>{metricLabel(m)}</TableCell><TableCell className="num">{fmtMetric(m, g.values[m] === undefined ? null : Number(g.values[m]))}</TableCell><TableCell className="small muted">{tgt}</TableCell>
                <TableCell className="num small">{g.day && g.day[m] ? fmtMetric(m, g.day[m].min) + ' … ' + fmtMetric(m, g.day[m].max) : '-'}</TableCell>
                <TableCell className="num">{g.day && g.day[m] && g.day[m].in_band_pct !== null && tgt ? g.day[m].in_band_pct + ' %' : ''}</TableCell></TableRow>
            ))}
          </TableBody></Table>
          {g.sensor && <Series ids={[g.sensor.id]} metric="temperature" hours={hours} height={170}
            refs={[{ y: g.t_max, label: 'max ' + g.t_max + ' °C' }, { y: g.t_min, label: 'min ' + g.t_min + ' °C', color: '#257de0' }]} />}
          <p className="small muted">{g.use_for} · {n1(g.area_m2)} m² · climate unit {g.sensor ? g.sensor.sensor_no : '-'}. CPS monitors and advises; vents and heating are operated by people.</p>
        </Panel>
      ))}
    </div>
  );
}

export default function EnvironmentPage() {
  const [tab, setTab] = useQueryParam('tab', 'weather');
  return (
    <div>
      <PageTitle>Environmental monitoring</PageTitle>
      <Tabs tabs={[{ key: 'weather', label: 'Meteorology' }, { key: 'micro', label: 'Micro-climate' }, { key: 'soil', label: 'Soil' },
        { key: 'irrigation', label: 'Irrigation' }, { key: 'greenhouses', label: 'Greenhouses' }]} active={tab} onChange={setTab} />
      {tab === 'weather' && <WeatherTab />}
      {tab === 'micro' && <MicroTab />}
      {tab === 'soil' && <SoilTab />}
      {tab === 'irrigation' && <IrrigationTab />}
      {tab === 'greenhouses' && <GreenhouseTab />}
    </div>
  );
}
