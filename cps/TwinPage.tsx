// CPS digital twin (SRS 5.6): React-Leaflet on the bird's-eye photo (CRS.Simple in metres, no tile server, offline)
// with the farm, its fields and plots, greenhouses, the irrigation system, sensors and agricultural equipment, each
// showing its current state; a selected field opens a Three.js view of its plants as last surveyed (SRS: React-Leaflet
// for geographical information, Three.js for 3D). Refreshes every 30 s.
import React, { useEffect, useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import { Link } from 'react-router-dom';
import { CircleMarker, ImageOverlay, LayerGroup, LayersControl, MapContainer, Polygon, Polyline, ScaleControl, Tooltip } from 'react-leaflet';
import L, { LatLngExpression, LatLngBoundsExpression } from 'leaflet';
import 'leaflet/dist/leaflet.css';
import '../server/frontend/src/components/leafletFix';
import CropScene from '../server/frontend/src/components/CropScene';
import { MAP_IMAGE, VIEW_H, VIEW_W, Point, parsePoints } from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill } from '../server/frontend/src/components/ui';
import { useApi, useQueryParam } from '../server/frontend/src/components/common';
import { BasisBadge, COMM_COLORS, CommPill, Dot, LEVEL_COLORS, SimTag, ago, fmtMetric, metricLabel, n1 } from './cpsKit';
import { Greenhouse, Machine, Pump, TwinField, TwinResponse, TwinSensor } from './types';

const MPU = 2; // metres per photo pixel
const ll = (x: number, y: number): LatLngExpression => [(VIEW_H - y) * MPU, x * MPU];
const lls = (pts: Point[]): LatLngExpression[] => pts.map((p) => ll(p[0], p[1]));
const BOUNDS: LatLngBoundsExpression = [[0, 0], [VIEW_H * MPU, VIEW_W * MPU]];
const fieldPts = (f: { boundary: string | null; x: number; y: number; w: number; h: number }): Point[] =>
  parsePoints(f.boundary) || [[f.x, f.y], [f.x + f.w, f.y], [f.x + f.w, f.y + f.h], [f.x, f.y + f.h]];

type View = 'crop' | 'performance' | 'water' | 'risk' | 'yield';
const VIEWS: Array<{ key: View; label: string }> = [
  { key: 'crop', label: 'Crop & variety' }, { key: 'performance', label: 'Growth performance' }, { key: 'water', label: 'Soil water (measured)' },
  { key: 'risk', label: 'Pest & disease risk (predicted)' }, { key: 'yield', label: 'Predicted yield vs plan' }
];
const PERF = { good: '#2f9e44', fair: '#f2c14e', poor: '#d64545', 'no survey': '#c9d1cc' } as Record<string, string>;
const WATER = { ok: '#257de0', dry: '#c8641f', 'low water': '#f2a600', 'no data': '#c9d1cc' } as Record<string, string>;
const YIELD_STEPS: Array<[number, string, string]> = [[-15, '#c8641f', 'more than 15 % below plan'], [-5, '#f2b28a', '5–15 % below'], [5, '#e9eeea', 'within ±5 %'],
  [15, '#9cc3ee', '5–15 % above'], [999, '#257de0', 'more than 15 % above']];
function fillOf(view: View, f: TwinField): string {
  if (view === 'crop') return f.color;
  if (view === 'performance') return PERF[f.performance_status] || '#c9d1cc';
  if (view === 'water') return WATER[f.water_status] || '#c9d1cc';
  if (view === 'risk') return f.pest_risk ? LEVEL_COLORS[f.pest_risk.level] : '#c9d1cc';
  const v = f.plan ? f.plan.vs_plan_pct : null;
  if (v === null || v === undefined) return '#c9d1cc';
  return (YIELD_STEPS.find((s) => v < s[0]) || YIELD_STEPS[YIELD_STEPS.length - 1])[1];
}
function legendOf(view: View, fields: TwinField[]): Array<{ color: string; label: string }> {
  if (view === 'crop') {
    const seen: Record<string, string> = {};
    fields.forEach((f) => { seen[f.cultivar_name] = f.color; });
    return Object.keys(seen).sort().map((k) => ({ color: seen[k], label: k }));
  }
  if (view === 'performance') return [{ color: PERF.good, label: 'good (≥ 95 %)' }, { color: PERF.fair, label: 'fair (85–95 %)' }, { color: PERF.poor, label: 'poor (< 85 %)' }, { color: PERF['no survey'], label: 'no survey' }];
  if (view === 'water') return [{ color: WATER.ok, label: 'ok' }, { color: WATER.dry, label: 'dry (below limit)' }, { color: WATER['low water'], label: 'paddy water low' }, { color: WATER['no data'], label: 'no probe data' }];
  if (view === 'risk') return [{ color: LEVEL_COLORS.low, label: 'low' }, { color: LEVEL_COLORS.medium, label: 'medium' }, { color: LEVEL_COLORS.high, label: 'high' }];
  return YIELD_STEPS.map((s) => ({ color: s[1], label: s[2] }));
}
const GH_COLORS: Record<string, string> = { 'in range': '#2f9e44', 'too warm': '#d64545', 'too cold': '#257de0', 'too humid': '#f2a600', 'no data': '#9aa8a0' };
const PUMP_COLORS: Record<string, string> = { running: '#2f9e44', stopped: '#9aa8a0', fault: '#d64545' };
const MACHINE_COLORS: Record<string, string> = { operating: '#8e5cc2', idle: '#c9a7e8', repair: '#d64545' };

type Sel = { kind: 'field'; id: number } | { kind: 'sensor'; id: number } | { kind: 'greenhouse'; id: number } | { kind: 'pump'; id: number } | { kind: 'machine'; id: number } | null;

// the plants of a field as last surveyed, for the 3D view
function sceneState(f: TwinField) {
  const s = f.survey;
  const ripe = Math.max(0, Math.min(1, (f.progress_pct / 100 - 0.7) / 0.3));
  return { leaf: s ? s.leaf : 3, tiller: s ? s.tiller : 1, height_cm: s ? s.height : 10, ripeness: ripe, stage: s ? s.stage : f.stage };
}

function FieldPanel({ f, onClose, on3d }: { f: TwinField; onClose: () => void; on3d: () => void }) {
  return (
    <Panel title={'Field ' + f.soil_no} extra={<IconButton className="btn" onClick={onClose} aria-label="Close">×</IconButton>}>
      <div className="chips" style={{ marginBottom: 8 }}><span className="chip">{f.cultivar_name}</span><span className="chip">{n1(f.area_ha)} ha</span>
        <span className="chip">grade {f.grade}</span><span className="chip">{f.department_name}</span></div>
      <Table className="table" size="small"><TableBody>
        <TableRow><TableCell>Stage</TableCell><TableCell>{f.stage} <span className="small muted">· day {f.das} · {f.progress_pct} %</span> <StatusPill status={f.stage_status} /></TableCell></TableRow>
        <TableRow><TableCell>Last survey <BasisBadge basis="measured" /></TableCell><TableCell>{f.survey ? f.survey.date + ': ' + f.survey.leaf + ' leaves, ' + f.survey.tiller + ' tillers, ' + f.survey.height + ' cm, SPAD ' + f.survey.spad : '-'}</TableCell></TableRow>
        <TableRow><TableCell>Growth performance</TableCell><TableCell>{f.performance === null ? '-' : n1(f.performance) + ' %'} <StatusPill status={f.performance_status} /></TableCell></TableRow>
        <TableRow><TableCell>Nutrition</TableCell><TableCell><StatusPill status={f.nutrition} /></TableCell></TableRow>
        <TableRow><TableCell>Weeds</TableCell><TableCell>{f.weeds_pct === null ? '-' : f.weeds_pct + ' % cover'}</TableCell></TableRow>
        <TableRow><TableCell>Soil probe <BasisBadge basis="measured" /></TableCell><TableCell>{f.soil ? (f.crop === 'rice' ? 'water ' + n1(f.soil.water_level) + ' cm · ' : '') + 'moisture ' + n1(f.soil.moisture) + ' % · ' + n1(f.soil.soil_temp) + ' °C' : '-'}
          {f.probe && <div className="small muted">{f.probe.sensor_no} <CommPill state={f.probe.comm_state} /> {ago(f.probe.last_seen_at)}</div>}</TableCell></TableRow>
        <TableRow><TableCell>Pest risk <BasisBadge basis="predicted" /></TableCell><TableCell>{f.pest_risk ? <><Dot color={LEVEL_COLORS[f.pest_risk.level]}>{f.pest_risk.level}</Dot> {f.pest_risk.pest} · {f.pest_risk.score}</> : '-'}</TableCell></TableRow>
        <TableRow><TableCell>Yield <BasisBadge basis="predicted" /></TableCell><TableCell>{f.yield.value} t/ha ({f.yield.low}–{f.yield.high}) · {n1(f.yield.production_t)} t</TableCell></TableRow>
        <TableRow><TableCell>Plan <BasisBadge basis="planned" /></TableCell><TableCell>{f.plan ? f.plan.target_yield_t_ha + ' t/ha · ' + (f.plan.vs_plan_pct !== null && f.plan.vs_plan_pct > 0 ? '+' : '') + f.plan.vs_plan_pct + ' %' : '-'}</TableCell></TableRow>
        <TableRow><TableCell>Harvest</TableCell><TableCell>{f.harvest_date}</TableCell></TableRow>
        <TableRow><TableCell>Open alarms</TableCell><TableCell>{f.alarms}</TableCell></TableRow>
      </TableBody></Table>
      <div className="row" style={{ marginTop: 8 }}>
        <Button className="btn btn-primary" onClick={on3d} variant="contained" color="primary">3D view</Button>
        <Button className="btn" component={Link} to={'/cps/crops?page=monitoring&field=' + f.id}>Crop analysis</Button>
      </div>
    </Panel>
  );
}

function SensorPanel({ s, onClose }: { s: TwinSensor; onClose: () => void }) {
  const keys = Object.keys(s.values).filter((k) => k !== 'at');
  return (
    <Panel title={s.sensor_no} extra={<IconButton className="btn" onClick={onClose} aria-label="Close">×</IconButton>}>
      <p className="small">{s.name} <SimTag on={s.simulated} /></p>
      <p className="small"><CommPill state={s.comm_state} /> last report {ago(s.last_seen_at)}</p>
      <Table className="table" size="small"><TableBody>
        {keys.map((k) => <TableRow key={k}><TableCell>{metricLabel(k)}</TableCell><TableCell className="num">{fmtMetric(k, Number(s.values[k]))}</TableCell></TableRow>)}
      </TableBody></Table>
      {s.values.at && <p className="small muted">measured {String(s.values.at).slice(0, 16)}</p>}
      <Button className="btn" component={Link} to={'/cps/sensors?sensor=' + s.id}>Sensor details</Button>
    </Panel>
  );
}

function GreenhousePanel({ g, onClose }: { g: Greenhouse; onClose: () => void }) {
  const v = g.values;
  const row = (m: string, lo: number | null, hi: number | null) => (
    <tr><td>{metricLabel(m)}</td><td className="num">{fmtMetric(m, v[m] === undefined ? null : Number(v[m]))}</td>
      <td className="small muted">{lo !== null ? lo : ''}{lo !== null && hi !== null ? ' – ' : ''}{hi !== null ? hi : ''}</td></tr>
  );
  return (
    <Panel title={g.code + ' · ' + g.name} extra={<IconButton className="btn" onClick={onClose} aria-label="Close">×</IconButton>}>
      <p className="small">{g.use_for} · {n1(g.area_m2)} m² · <StatusPill status={g.state} /></p>
      <Table className="table" size="small"><TableHead><TableRow><TableCell component="th">Measured</TableCell><TableCell component="th" className="num">now</TableCell><TableCell component="th">target</TableCell></TableRow></TableHead><TableBody>
        {row('temperature', g.t_min, g.t_max)}{row('humidity', g.rh_min, g.rh_max)}{row('co2', null, g.co2_max)}{row('light', null, null)}
      </TableBody></Table>
      <p className="small muted">Climate unit {g.sensor_no}. CPS only advises; vents and heating are switched by the greenhouse operator.</p>
    </Panel>
  );
}

export default function TwinPage() {
  const [t, reload] = useApi<TwinResponse>('/cps/twin');
  const [view, setView] = useQueryParam('view', 'crop');
  const [fieldParam, setFieldParam] = useQueryParam('field', '');
  const [sel, setSel] = useState<Sel>(fieldParam ? { kind: 'field', id: Number(fieldParam) } : null);
  const [three, setThree] = useState<TwinField | null>(null);
  useEffect(() => { const i = setInterval(reload, 30000); return () => clearInterval(i); }, [reload]);
  const choose = (s: Sel) => { setSel(s); setFieldParam(s && s.kind === 'field' ? String(s.id) : null); };
  const v = (VIEWS.some((x) => x.key === view) ? view : 'crop') as View;
  const ghPts = useMemo(() => (t ? t.greenhouses.map((g) => parsePoints(g.boundary)) : []), [t]);
  if (!t) return <Loading text="Building the digital twin ..." />;
  const field = sel && sel.kind === 'field' ? t.fields.find((x) => x.id === sel.id) : null;
  const sensor = sel && sel.kind === 'sensor' ? t.sensors.find((x) => x.id === sel.id) : null;
  const gh = sel && sel.kind === 'greenhouse' ? t.greenhouses.find((x) => x.id === sel.id) : null;
  const pump: Pump | null | undefined = sel && sel.kind === 'pump' ? t.pumps.find((x) => x.id === sel.id) : null;
  const machine: Machine | null | undefined = sel && sel.kind === 'machine' ? t.equipment.find((x) => x.id === sel.id) : null;
  const online = t.sensors.filter((s) => s.comm_state === 'online').length;
  return (
    <div>
      <PageTitle right={<span className="small muted">{t.fields.length} fields · {t.greenhouses.length} greenhouses · {t.sensors.length} sensors ({online} online) · {t.equipment.length} {t.equipment.length === 1 ? 'machine' : 'machines'} on the map · refreshes every 30 s</span>}>
        Digital twin
      </PageTitle>
      <div className="grid g-side-r">
        <Panel title={<span className="row">Fields show <TextField select value={v} onChange={(e) => setView(e.target.value)} inputProps={{ 'aria-label': 'Field colouring' }}>
          {VIEWS.map((x) => <MenuItem key={x.key} value={x.key}>{x.label}</MenuItem>)}</TextField></span>}
          extra={<span className="small muted">layers: top right · click any asset</span>}>
          <div className="twin-map">
            <MapContainer crs={L.CRS.Simple} bounds={BOUNDS} minZoom={-3} maxZoom={3} zoomSnap={0.25} style={{ height: 600 }} attributionControl={false}>
              <ImageOverlay url={MAP_IMAGE} bounds={BOUNDS} />
              <ScaleControl imperial={false} />
              <LayersControl position="topright">
                <LayersControl.Overlay checked name="Fields and plots">
                  <LayerGroup>
                    {t.fields.map((f) => (
                      <Polygon key={f.id} positions={lls(fieldPts(f))} eventHandlers={{ click: () => choose({ kind: 'field', id: f.id }) }}
                        pathOptions={{ color: field && field.id === f.id ? '#ffffff' : '#1d2a22', weight: field && field.id === f.id ? 3 : 1, fillColor: fillOf(v, f), fillOpacity: 0.62 }}>
                        <Tooltip sticky>{f.soil_no} · {f.cultivar_name} · {f.stage}{f.alarms ? ' · ' + f.alarms + ' alarm(s)' : ''}</Tooltip>
                      </Polygon>
                    ))}
                  </LayerGroup>
                </LayersControl.Overlay>
                <LayersControl.Overlay checked name="Greenhouses">
                  <LayerGroup>
                    {t.greenhouses.map((g, i) => (ghPts[i] ? (
                      <Polygon key={g.id} positions={lls(ghPts[i] as Point[])} eventHandlers={{ click: () => choose({ kind: 'greenhouse', id: g.id }) }}
                        pathOptions={{ color: '#ffffff', weight: 2, fillColor: GH_COLORS[g.state] || '#9aa8a0', fillOpacity: 0.6 }}>
                        <Tooltip sticky>{g.code} · {g.state} · {fmtMetric('temperature', g.values.temperature === undefined ? null : Number(g.values.temperature))}</Tooltip>
                      </Polygon>) : null))}
                  </LayerGroup>
                </LayersControl.Overlay>
                <LayersControl.Overlay checked name="Irrigation system">
                  <LayerGroup>
                    {t.canals.map((c) => {
                      const pts = parsePoints(c.points);
                      return pts ? <Polyline key={c.id} positions={lls(pts)} pathOptions={{ color: '#7fd3ff', weight: c.canal_type === 'main' ? 5 : 3, opacity: 0.95 }}>
                        <Tooltip sticky>{c.name} · {c.capacity_m3h} m³/h</Tooltip></Polyline> : null;
                    })}
                    {t.pumps.map((p) => (
                      <CircleMarker key={p.id} center={ll(p.x, p.y)} radius={9} eventHandlers={{ click: () => choose({ kind: 'pump', id: p.id }) }}
                        pathOptions={{ color: '#ffffff', weight: 2, fillColor: PUMP_COLORS[p.status] || '#9aa8a0', fillOpacity: 1 }}>
                        <Tooltip>{p.name} · {p.status}{p.measured_flow !== null ? ' · ' + Math.round(p.measured_flow) + ' m³/h measured' : ''}</Tooltip>
                      </CircleMarker>
                    ))}
                  </LayerGroup>
                </LayersControl.Overlay>
                <LayersControl.Overlay checked name="Sensors">
                  <LayerGroup>
                    {t.sensors.filter((s) => s.x !== null && s.y !== null).map((s) => (
                      <CircleMarker key={s.id} center={ll(s.x as number, s.y as number)} radius={s.kind === 'soil' ? 4 : 7}
                        eventHandlers={{ click: () => choose({ kind: 'sensor', id: s.id }) }}
                        pathOptions={{ color: '#1d2a22', weight: 1, fillColor: COMM_COLORS[s.comm_state], fillOpacity: 1 }}>
                        <Tooltip>{s.sensor_no} · {s.comm_state}{s.simulated ? ' · simulator' : ''}</Tooltip>
                      </CircleMarker>
                    ))}
                  </LayerGroup>
                </LayersControl.Overlay>
                <LayersControl.Overlay checked name="Equipment">
                  <LayerGroup>
                    {t.equipment.map((m) => (
                      <CircleMarker key={m.id} center={ll(m.x, m.y)} radius={6} eventHandlers={{ click: () => choose({ kind: 'machine', id: m.id }) }}
                        pathOptions={{ color: '#ffffff', weight: 1.5, fillColor: MACHINE_COLORS[m.status] || '#8e5cc2', fillOpacity: 1 }}>
                        <Tooltip>{m.designation} · {m.status}{m.task ? ' · ' + m.task : ''}</Tooltip>
                      </CircleMarker>
                    ))}
                  </LayerGroup>
                </LayersControl.Overlay>
              </LayersControl>
            </MapContainer>
          </div>
          <div className="chart-legend" style={{ marginTop: 8 }}>
            {legendOf(v, t.fields).map((x) => <span key={x.label}><i style={{ background: x.color }} />{x.label}</span>)}
            <span><i style={{ background: COMM_COLORS.online, borderRadius: 6 }} />sensor online</span>
            <span><i style={{ background: COMM_COLORS.offline, borderRadius: 6 }} />sensor offline</span>
            <span><i style={{ background: MACHINE_COLORS.operating, borderRadius: 6 }} />machine</span>
          </div>
        </Panel>
        <div className="stack">
          {field && <FieldPanel f={field} onClose={() => choose(null)} on3d={() => setThree(field)} />}
          {sensor && <SensorPanel s={sensor} onClose={() => choose(null)} />}
          {gh && <GreenhousePanel g={gh} onClose={() => choose(null)} />}
          {pump && (
            <Panel title={pump.name} extra={<IconButton className="btn" onClick={() => choose(null)} aria-label="Close">×</IconButton>}>
              <Table className="table" size="small"><TableBody>
                <TableRow><TableCell>Status</TableCell><TableCell><StatusPill status={pump.status} /></TableCell></TableRow>
                <TableRow><TableCell>Rated flow</TableCell><TableCell className="num">{pump.flow_m3h} m³/h</TableCell></TableRow>
                <TableRow><TableCell>Measured flow <BasisBadge basis="measured" /></TableCell><TableCell className="num">{pump.measured_flow === null ? '-' : Math.round(pump.measured_flow) + ' m³/h'}</TableCell></TableRow>
                <TableRow><TableCell>Flow meter</TableCell><TableCell>{pump.sensor_no || '-'}</TableCell></TableRow>
              </TableBody></Table>
            </Panel>
          )}
          {machine && (
            <Panel title={machine.designation} extra={<IconButton className="btn" onClick={() => choose(null)} aria-label="Close">×</IconButton>}>
              <Table className="table" size="small"><TableBody>
                <TableRow><TableCell>Number</TableCell><TableCell>{machine.equipment_no}</TableCell></TableRow>
                <TableRow><TableCell>Status</TableCell><TableCell><StatusPill status={machine.status} /></TableCell></TableRow>
                <TableRow><TableCell>Task</TableCell><TableCell>{machine.task || '-'}</TableCell></TableRow>
                <TableRow><TableCell>Speed</TableCell><TableCell>{n1(machine.speed_kmh)} km/h</TableCell></TableRow>
                <TableRow><TableCell>Last position</TableCell><TableCell>{ago(machine.recorded_at)}</TableCell></TableRow>
              </TableBody></Table>
              <Button className="btn" component={Link} to="/mes/machinery-map">Machinery map</Button>
            </Panel>
          )}
          {!sel && (
            <Panel title="Farm">
              <Table className="table" size="small"><TableBody>
                <TableRow><TableCell>Fields</TableCell><TableCell className="num">{t.fields.length} · {n1(t.fields.reduce((a, f) => a + f.area_ha, 0))} ha</TableCell></TableRow>
                <TableRow><TableCell>Predicted seed <BasisBadge basis="predicted" /></TableCell><TableCell className="num">{n1(t.fields.reduce((a, f) => a + f.yield.production_t, 0))} t</TableCell></TableRow>
                <TableRow><TableCell>Reservoir level <BasisBadge basis="measured" /></TableCell><TableCell className="num">{t.reservoir && t.reservoir.level_m !== null ? n1(t.reservoir.level_m) + ' m' : '-'}</TableCell></TableRow>
                <TableRow><TableCell>Pumps running</TableCell><TableCell className="num">{t.pumps.filter((p) => p.status === 'running').length} of {t.pumps.length}</TableCell></TableRow>
                <TableRow><TableCell>Machines operating</TableCell><TableCell className="num">{t.equipment.filter((m) => m.status === 'operating').length} of {t.counts.machines}</TableCell></TableRow>
                <TableRow><TableCell>Open alarms</TableCell><TableCell className="num"><Link to="/cps/sensors?tab=alarms">{t.counts.alarms}</Link></TableCell></TableRow>
                <TableRow><TableCell>Open recommendations</TableCell><TableCell className="num"><Link to="/cps/decision">{t.counts.recommendations}</Link></TableCell></TableRow>
              </TableBody></Table>
              <p className="small muted">Click a field, greenhouse, pump, sensor or machine for its state.</p>
            </Panel>
          )}
          <Panel title="Fields needing attention">
            <DataTable maxHeight={260} rows={t.fields.filter((f) => f.alarms || (f.pest_risk && f.pest_risk.level === 'high') || f.water_status === 'dry' || f.performance_status === 'poor')}
              rowKey={(f) => f.id} onRowClick={(f) => choose({ kind: 'field', id: f.id })} empty="None" columns={[
                { key: 'soil_no', label: 'Field' },
                { key: 'why', label: 'Why', render: (f) => <span className="small">{[f.alarms ? f.alarms + ' alarm(s)' : '', f.pest_risk && f.pest_risk.level === 'high' ? f.pest_risk.pest : '',
                  f.water_status === 'dry' ? 'dry soil' : '', f.performance_status === 'poor' ? 'poor growth' : ''].filter(Boolean).join(' · ')}</span> }]} />
          </Panel>
        </div>
      </div>
      {three && (
        <Modal wide title={'3D · ' + three.soil_no + ' · ' + three.cultivar_name + ' · ' + three.stage} onClose={() => setThree(null)}>
          <CropScene crop={three.crop} state={sceneState(three)} />
          <p className="small muted">Plants generated from the last growth survey{three.survey ? ' (' + three.survey.date + ')' : ''}: leaves, tillers, height; ripening from the season progress. Drag to rotate.</p>
        </Modal>
      )}
    </div>
  );
}
