// The overviews of the CPS areas in the layout of the CPS screens (mock-ups "Crop Growth", "Yield Simulation",
// "Data Sources", "Model Analysis" and "Scenarios"): key-figure tiles, the virtual farm, charts and tables. Everything
// comes from GET /api/cps/summary/:area: the field states of the CPS estimator, growth surveys, sensor readings, the
// data source register, scored predictions and the scenario simulator.
import React, { useState } from 'react';
import Button from '@mui/material/Button';
import Radio from '@mui/material/Radio';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { Link } from 'react-router-dom';
import { Loading, Panel } from '../server/frontend/src/components/ui';
import { money, useApi, useQueryParam } from '../server/frontend/src/components/common';
import { CellBar, KpiTiles } from '../server/frontend/src/components/AreaOverview';
import { MonthBars } from '../server/frontend/src/components/kit';
import { ACTUAL, CAT, Donut, Facts, LineChart, PLAN, ProgressList } from '../server/frontend/src/components/charts';
import { Icon } from '../server/frontend/src/components/icons';
import { GrowthSummary, ModelsSummary, Scenario, ScenariosSummary, SourcesSummary, YieldSummary } from './screenTypes';
import { AiNotes, InputImportance, ModelCards, TrainedModels } from './ModelsAI';
import { CpsFarmMap, FocusCard, InputStatus, STATUS_COLORS, cropName, num, stateTone } from './screenKit';

const sign = (v: number | null | undefined, d = 1): string => (v === null || v === undefined ? '-' : (v >= 0 ? '+' : '') + num(v, d));
const toneClass = (v: number | null | undefined): string => (v === null || v === undefined ? '' : v >= 0 ? 'text-good' : 'text-bad');

// ---------------------------------------------------------------------------------------------------- crop growth

export function GrowthOverview() {
  const [field, setField] = useQueryParam('field', '');
  const [view, setView] = useQueryParam('view', 'growth');
  const [g] = useApi<GrowthSummary>('/cps/summary/growth' + (field ? '?field=' + field : ''));
  if (g === undefined) return null;
  if (!g) return <Loading text="Analysing the crops ..." />;
  return (
    <div className="cps-screen">
      <KpiTiles kpis={g.kpis} icons={['target', 'leaf', 'map', 'trend', 'sprout']} />
      <div className="erp-row">
        <Panel title="Growth Map" className="erp-card span2">
          <CpsFarmMap fields={g.fields} view={view} onView={setView} height={340} selectedId={g.focus ? g.focus.id : null} onField={(f) => setField(String(f.id))} />
          <div className="muted small">Click a field for its growth progress.</div>
        </Panel>
        <Panel title="Growth Stage Distribution" className="erp-card">
          <Donut items={g.stages} centerLabel="Fields" />
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="Growth Trend (SPAD, weekly)" className="erp-card">
          <LineChart labels={g.spad.labels} unit="SPAD" height={190} series={g.spad.series.map((s, i) => ({ label: s.label, color: CAT[i % CAT.length], values: s.values }))} />
          <div className="muted small">Leaf chlorophyll of the growth surveys, average of the crop's fields per week.</div>
        </Panel>
        <Panel title="Growth Status by Crop" className="erp-card span2" extra={<Link className="small" to="/cps/crops?page=monitoring">Fields ›</Link>}>
          <Table className="table erp-table" size="small">
            <TableHead><TableRow><TableCell component="th">Crop</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Fields</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Area (ha)</TableCell><TableCell component="th">Main stage</TableCell>
              <TableCell component="th">Season</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Performance</TableCell><TableCell component="th">On track / ahead / behind</TableCell></TableRow></TableHead>
            <TableBody>
              {g.crops.map((c) => (
                <TableRow key={c.crop}>
                  <TableCell><b>{cropName(c.crop)}</b></TableCell><TableCell style={{ textAlign: 'right' }}>{c.fields}</TableCell><TableCell style={{ textAlign: 'right' }}>{num(c.area_ha)}</TableCell>
                  <TableCell>{c.stage}</TableCell><TableCell><CellBar pct={c.progress_pct} /></TableCell>
                  <TableCell style={{ textAlign: 'right' }}>{c.performance === null ? '-' : num(c.performance) + ' %'}</TableCell>
                  <TableCell><span className="cps-counts">
                    <span style={{ color: STATUS_COLORS['on track'] }}>{c.on_track}</span> / <span style={{ color: STATUS_COLORS.ahead }}>{c.ahead}</span> / <span style={{ color: STATUS_COLORS.behind }}>{c.behind}</span>
                  </span></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="muted small">Performance: the latest survey against fields of the same cultivar at the same age (100 % = peers).</div>
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="Growth Forecast (next 14 days)" className="erp-card">
          {!g.crops.some((c) => c.leaf_now !== null) ? <div className="chart-empty">No growth forecast run yet</div> : (
            <ul className="cps-forecast">
              {g.crops.map((c, i) => (
                <li key={c.crop}>
                  <span className="ek-ico" style={{ color: CAT[i], background: CAT[i] + '1a' }}><Icon name="leaf" size={18} /></span>
                  <span className="t"><b>{cropName(c.crop)}</b><small>leaf count, mean of the fields{c.forecast_date ? ' · to ' + c.forecast_date : ''}</small></span>
                  <b className="v">{num(c.leaf_now)} → {num(c.leaf_forecast)}</b>
                  <span className={toneClass(c.leaf_change_pct)}>{sign(c.leaf_change_pct)} %</span>
                </li>
              ))}
            </ul>
          )}
          <div className="muted small">Thermal-time (phyllochron) model on the weather forecast, from the latest growth forecast run.</div>
        </Panel>
        <FocusCard f={g.focus} title={'Growth Progress' + (g.focus ? ' · ' + g.focus.soil_no : '')} className="erp-card span2" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- yield simulation

function ScenarioList({ list, value, onChange }: { list: Scenario[]; value: string; onChange: (k: string) => void }) {
  return (
    <ul className="cps-scen-list" role="radiogroup" aria-label="Scenario">
      {list.map((s) => (
        <li key={s.key} className={value === s.key ? 'on' : ''}>
          <label>
            <Radio size="small" name="scenario" checked={value === s.key} onChange={() => onChange(s.key)} />
            <span className="t"><b>{s.key} {s.name}</b><small>{s.conditions}</small></span>
            <b className="v">{num(s.production_t.mean)} <small>t</small></b>
            <span className={toneClass(s.vs_base_pct)}>{sign(s.vs_base_pct)} %</span>
          </label>
        </li>
      ))}
    </ul>
  );
}

export function YieldOverview() {
  const [view, setView] = useQueryParam('view', 'yield');
  const [scen, setScen] = useQueryParam('scenario', 'S-01');
  const [y] = useApi<YieldSummary>('/cps/summary/yield');
  if (y === undefined) return null;
  if (!y) return <Loading text="Simulating the yield ..." />;
  const sc = y.scenarios.scenarios.find((s) => s.key === scen) || y.scenarios.scenarios[0];
  const byField = y.by_field.filter((f) => f.simulated_t_ha !== null);
  return (
    <div className="cps-screen">
      <KpiTiles kpis={y.kpis} icons={['chart', 'clipboard', 'trend', 'gauge', 'flask', 'check']} />
      <div className="erp-row">
        <Panel title="Yield Map" className="erp-card span2" extra={<Link className="small" to="/cps/crops?page=twin">Digital twin ›</Link>}>
          <CpsFarmMap fields={y.fields} view={view} onView={setView} height={340} />
        </Panel>
        <Panel title="Yield by Crop" className="erp-card" extra={y.plan_no ? <span className="small muted">plan {y.plan_no}</span> : null}>
          <Table className="table erp-table" size="small">
            <TableHead><TableRow><TableCell component="th">Crop</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Area (ha)</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Plan (t)</TableCell>
              <TableCell component="th" style={{ textAlign: 'right' }}>Simulated (t)</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Diff.</TableCell></TableRow></TableHead>
            <TableBody>
              {y.crops.map((c) => (
                <TableRow key={c.crop}><TableCell><b>{cropName(c.crop)}</b></TableCell><TableCell style={{ textAlign: 'right' }}>{num(c.area_ha)}</TableCell><TableCell style={{ textAlign: 'right' }}>{num(c.plan_t)}</TableCell>
                  <TableCell style={{ textAlign: 'right' }}>{num(c.simulated_t)}</TableCell><TableCell style={{ textAlign: 'right' }} className={toneClass(c.difference_pct)}>{sign(c.difference_pct)} %</TableCell></TableRow>
              ))}
              <TableRow className="total"><TableCell><b>Total</b></TableCell><TableCell style={{ textAlign: 'right' }}>{num(y.total.area_ha)}</TableCell><TableCell style={{ textAlign: 'right' }}>{num(y.total.plan_t)}</TableCell>
                <TableCell style={{ textAlign: 'right' }}>{num(y.total.simulated_t)}</TableCell><TableCell style={{ textAlign: 'right' }} className={toneClass(y.total.difference_pct)}>{sign(y.total.difference_pct)} %</TableCell></TableRow>
            </TableBody>
          </Table>
          <MonthBars rows={y.crops.map((c) => ({ crop: cropName(c.crop), plan: c.plan_t, simulated: c.simulated_t }))} labelKey="crop" unit="t" height={150} width={420}
            series={[{ key: 'plan', label: 'MES plan', color: PLAN }, { key: 'simulated', label: 'Simulated', color: ACTUAL }]} />
          {byField.length < y.fields.length && <div className="muted small">Plan comparison: {y.fields.length - byField.length} field(s) without a plan line are left out.</div>}
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="Plan and Simulated Yield by Field (t/ha)" className="erp-card span2">
          <MonthBars rows={byField.map((f) => ({ field: f.field, plan: f.plan_t_ha || 0, simulated: f.simulated_t_ha || 0 }))} labelKey="field" unit="t/ha" height={200} width={980}
            series={[{ key: 'plan', label: 'MES plan', color: PLAN }, { key: 'simulated', label: 'Simulated', color: ACTUAL }]} />
        </Panel>
        <Panel title="Model Inputs" className="erp-card" extra={<Link className="small" to="/cps/sources">Data sources ›</Link>}>
          <InputStatus groups={y.inputs} />
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="Scenario Simulation" className="erp-card span2" extra={<Link className="small" to="/cps/scenarios">Scenarios ›</Link>}>
          <ScenarioList list={y.scenarios.scenarios} value={sc ? sc.key : ''} onChange={setScen} />
          <div className="muted small">{y.scenarios.runs} Monte-Carlo runs over {y.scenarios.fields} fields ({num(y.scenarios.area_ha)} ha) on the scenario simulator.</div>
        </Panel>
        {sc && (
          <Panel title={'Scenario ' + sc.key + ': ' + sc.name} className="erp-card">
            <Facts fmtMoney={money} items={[
              { label: 'Weather', value: sc.labels.weather }, { label: 'Irrigation', value: sc.labels.irrigation }, { label: 'Pest control', value: sc.labels.pest_control },
              { label: 'Production (mean)', value: num(sc.production_t.mean), unit: 't' },
              { label: 'Range (P10–P90)', value: num(sc.production_t.p10) + ' – ' + num(sc.production_t.p90), unit: 't' },
              { label: 'Yield', value: num(sc.yield_t_ha, 2), unit: 't/ha' },
              { label: 'Margin', value: money(sc.margin), total: true }]} />
          </Panel>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- data sources

const GROUP_ICONS: Record<string, string> = { mes: 'clipboard', weather: 'thermo', micro: 'activity', soil: 'layers', sensors: 'gauge' };
const STATE_WORD: Record<string, string> = { ok: 'Connected', late: 'Late', stale: 'Stale', empty: 'No data' };

function FlowDiagram({ groups }: { groups: SourcesSummary['groups'] }) {
  return (
    <div className="cps-flow" aria-label="Data flow">
      <div className="col">
        <span className="h">Data sources</span>
        {groups.map((g) => <span key={g.key} className={'box tone-' + stateTone(g.status)}><Icon name={GROUP_ICONS[g.key] || 'grid'} size={15} />{g.label}</span>)}
      </div>
      <span className="arrow" aria-hidden="true">›</span>
      <div className="col">
        <span className="h">Integration</span>
        <span className="box core"><Icon name="layers" size={15} />Shared database (ERP · MES · CPS)</span>
        <span className="box core"><Icon name="check" size={15} />Validation & quality flags</span>
      </div>
      <span className="arrow" aria-hidden="true">›</span>
      <div className="col">
        <span className="h">CPS models</span>
        <span className="box model"><Icon name="sprout" size={15} />Crop growth model</span>
        <span className="box model"><Icon name="chart" size={15} />Yield simulation model</span>
        <span className="box model"><Icon name="target" size={15} />Scenario simulator</span>
      </div>
      <span className="arrow" aria-hidden="true">›</span>
      <div className="col">
        <span className="h">Outputs</span>
        <Link className="box out" to="/cps/crops">Growth prediction</Link>
        <Link className="box out" to="/cps/simulation">Yield simulation</Link>
        <Link className="box out" to="/cps/scenarios">Scenarios</Link>
        <Link className="box out" to="/cps/crops?page=decision">Decision support</Link>
      </div>
    </div>
  );
}

const RECENT_TABS = [
  { key: 'environment', label: 'Environment', icon: 'thermo' }, { key: 'soil', label: 'Soil', icon: 'layers' },
  { key: 'survey', label: 'Growth Survey', icon: 'sprout' }, { key: 'sensor', label: 'Sensor', icon: 'gauge' }
];
const RECENT_LABELS: Record<string, [string, string]> = {
  temperature: ['Air temperature', '°C'], humidity: ['Humidity', '%'], rainfall: ['Rainfall', 'mm'], wind_speed: ['Wind speed', 'm/s'], wind_dir: ['Wind direction', '°'],
  pressure: ['Pressure', 'hPa'], solar: ['Solar radiation', 'W/m²'], moisture: ['Soil moisture', '%'], water_level: ['Paddy water level', 'cm'], soil_temp: ['Soil temperature', '°C'],
  leaf: ['Leaf count', ''], tiller: ['Tillers', 'per plant'], height: ['Plant height', 'cm'], spad: ['SPAD (chlorophyll)', ''], stage: ['Stage (surveyed)', '']
};

function RecentData({ r }: { r: SourcesSummary['recent'] }) {
  const [tab, setTab] = useState('environment');
  if (!r) return <div className="chart-empty">No field data yet</div>;
  let rows: Array<[string, string]> = [];
  let at = '';
  const pick = (o: Record<string, any> | null) => (o ? Object.keys(o).filter((k) => RECENT_LABELS[k]).map((k): [string, string] => {
    const [l, u] = RECENT_LABELS[k];
    return [l, typeof o[k] === 'number' ? num(o[k]) + (u ? ' ' + u : '') : String(o[k])];
  }) : []);
  if (tab === 'environment') { rows = pick(r.environment); at = r.environment ? String(r.environment.at || '') : ''; }
  if (tab === 'soil') { rows = pick(r.soil); at = r.soil ? String(r.soil.at || '') : ''; }
  if (tab === 'survey') { rows = pick(r.survey); at = r.survey ? r.survey.date : ''; }
  if (tab === 'sensor' && r.sensor) {
    rows = [['Sensor', r.sensor.sensor_no], ['Communication', r.sensor.comm_state], ['Poll interval', num(r.sensor.poll_s / 60, 0) + ' min']];
    at = r.sensor.last_seen_at || '';
  }
  return (
    <div>
      <div className="cps-mini-tabs" role="tablist">
        {RECENT_TABS.map((t) => <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'active' : ''} onClick={() => setTab(t.key)}><Icon name={t.icon} size={13} />{t.label}</button>)}
      </div>
      {!rows.length ? <div className="chart-empty">No record</div> : <ul className="facts">{rows.map(([l, v]) => <li key={l}><span>{l}</span><b>{v}</b></li>)}</ul>}
      <div className="muted small">Field {r.field} ({cropName(r.crop)}){at ? ' · ' + at : ''}</div>
    </div>
  );
}

export function SourcesOverview() {
  const [s] = useApi<SourcesSummary>('/cps/summary/sources');
  if (s === undefined) return null;
  if (!s) return <Loading />;
  return (
    <div className="cps-screen">
      <div className="cps-srccards">
        {s.groups.map((g, i) => (
          <div key={g.key} className="cps-srccard">
            <span className="ek-ico" style={{ color: CAT[i % CAT.length], background: CAT[i % CAT.length] + '1a' }}><Icon name={GROUP_ICONS[g.key] || 'grid'} size={22} /></span>
            <span className="t"><b>{g.label}</b><small>{g.desc}</small></span>
            <span className={'cps-state tone-' + stateTone(g.status)}>{STATE_WORD[g.status] || g.status}</span>
            <span className="muted small">{num(g.records, 0)} records · {g.last || '-'}</span>
          </div>
        ))}
      </div>
      <div className="erp-row">
        <Panel title="Data Flow" className="erp-card span2"><FlowDiagram groups={s.groups} /></Panel>
        <Panel title="Data Coverage" className="erp-card">
          <ProgressList items={s.coverage.map((c) => ({ label: c.label, pct: c.pct }))} showValue />
          <div className="cps-quality">
            <span className="muted small">Sensor readings (24 h):</span>
            {s.reading_quality.map((q) => <span key={q.quality} className={'cps-state tone-' + (q.quality === 'ok' ? 'good' : 'bad')}>{num(q.readings, 0)} {q.quality}</span>)}
          </div>
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="Data Status" className="erp-card span2" extra={<Link className="small" to="/cps/sources?page=register">Register ›</Link>}>
          <div className="cps-scroll">
            <Table className="table erp-table" size="small">
              <TableHead><TableRow><TableCell component="th">Source</TableCell><TableCell component="th">Group</TableCell><TableCell component="th">Last update</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Last 24 h</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Records</TableCell><TableCell component="th">Status</TableCell></TableRow></TableHead>
              <TableBody>
                {s.list.map((x) => (
                  <TableRow key={x.key}><TableCell><b>{x.name}</b></TableCell><TableCell>{x.group}</TableCell><TableCell>{x.last || '-'}</TableCell><TableCell style={{ textAlign: 'right' }}>{num(x.last_24h, 0)}</TableCell>
                    <TableCell style={{ textAlign: 'right' }}>{num(x.records, 0)}</TableCell><TableCell><span className={'cps-state tone-' + stateTone(x.status)}>{STATE_WORD[x.status] || x.status}</span></TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Panel>
        <Panel title="Recent Field Data" className="erp-card"><RecentData r={s.recent} /></Panel>
      </div>
      <div className="erp-row">
        <Panel title="Field Sensors by Kind" className="erp-card span3" extra={<Link className="small" to="/cps/sources?page=sensors">Sensors ›</Link>}>
          <ProgressList items={s.sensors.map((x) => ({ label: x.kind, pct: x.sensors ? (100 * x.online) / x.sensors : 0, value: x.online + ' / ' + x.sensors + ' online', sub: x.last ? 'last ' + x.last : '' }))} showValue />
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- model analysis

function notesOf(m: ModelsSummary): string[] {
  const out: string[] = [];
  const o = m.overall;
  if (o.n) out.push('Yield model: MAPE ' + num(o.mape) + ' % and R² ' + num(o.r2, 2) + ' on ' + o.n + ' harvests with a prediction.');
  const scored = m.crops.filter((c) => c.mape !== null);
  if (scored.length > 1) {
    const best = scored.reduce((a, c) => ((c.mape as number) < (a.mape as number) ? c : a));
    const worst = scored.reduce((a, c) => ((c.mape as number) > (a.mape as number) ? c : a));
    out.push(cropName(best.crop) + ' is predicted best (MAPE ' + num(best.mape) + ' %), ' + cropName(worst.crop) + ' least well (' + num(worst.mape) + ' %).');
  }
  if (o.bias !== null) out.push('Bias ' + sign(o.bias, 2) + ' t/ha: the model predicts ' + (Math.abs(o.bias) < 0.05 ? 'without a clear lean.' : o.bias > 0 ? 'slightly too high.' : 'slightly too low.'));
  if (o.coverage !== null) out.push(num(o.coverage, 0) + ' % of the measured yields fall inside the predicted range.');
  const f = m.factors.filter((x) => x.mean !== null).sort((a, b) => (a.mean as number) - (b.mean as number))[0];
  if (f) out.push('Strongest yield limit now: ' + f.label.toLowerCase() + ' (mean factor ' + num(f.mean, 3) + ', lowest ' + num(f.min, 3) + ').');
  return out;
}

export function ModelsOverview() {
  const [m] = useApi<ModelsSummary>('/cps/summary/models');
  if (m === undefined) return null;
  if (!m) return <Loading />;
  const rows = m.crops.map((c) => ({ ...c, label: cropName(c.crop) })).concat([{ ...m.overall, crop: 'all', label: 'All crops' }]);
  return (
    <div className="cps-screen">
      <KpiTiles kpis={m.kpis} icons={['sprout', 'chart', 'target', 'trend', 'history', 'clipboard']} />
      <div className="erp-row">
        <Panel title="Yield Model Performance by Crop" className="erp-card span2" extra={<Link className="small" to="/cps/models?page=evaluation">All models ›</Link>}>
          <Table className="table erp-table" size="small">
            <TableHead><TableRow><TableCell component="th">Crop</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Harvests</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>R²</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>RMSE (t/ha)</TableCell>
              <TableCell component="th" style={{ textAlign: 'right' }}>MAE</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>MAPE</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Bias</TableCell><TableCell component="th">In range</TableCell></TableRow></TableHead>
            <TableBody>
              {rows.map((c) => (
                <TableRow key={c.crop} className={c.crop === 'all' ? 'total' : ''}><TableCell><b>{c.label}</b></TableCell><TableCell style={{ textAlign: 'right' }}>{c.n}</TableCell>
                  <TableCell style={{ textAlign: 'right' }}>{num(c.r2, 3)}</TableCell><TableCell style={{ textAlign: 'right' }}>{num(c.rmse, 3)}</TableCell><TableCell style={{ textAlign: 'right' }}>{num(c.mae, 3)}</TableCell>
                  <TableCell style={{ textAlign: 'right' }}>{c.mape === null ? '-' : num(c.mape) + ' %'}</TableCell><TableCell style={{ textAlign: 'right' }}>{sign(c.bias, 3)}</TableCell>
                  <TableCell>{c.coverage === null ? '-' : <CellBar pct={c.coverage} />}</TableCell></TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="muted small">A yield prediction is scored when the harvest is recorded. R² of all crops together is higher than per crop because it also covers the difference between the crops.</div>
        </Panel>
        <Panel title="Model Inputs & Factors" className="erp-card">
          <ul className="facts">
            {m.factors.map((f) => <li key={f.key}><span>{f.label}</span><b>{num(f.mean, 3)} <small>min {num(f.min, 3)}</small></b></li>)}
          </ul>
          <div className="muted small">Yield = cultivar potential × these factors (1 = no limit), mean over the fields.</div>
        </Panel>
      </div>
      <div className="erp-row">
        <TrainedModels />
        <InputImportance />
      </div>
      <div className="erp-row">
        <ModelCards />
      </div>
      <div className="erp-row">
        <Panel title="Predicted and Actual Yield by Month (t/ha)" className="erp-card">
          <LineChart labels={m.monthly.map((x) => x.month)} unit="t/ha" height={190}
            series={[{ label: 'Predicted', color: CAT[1], values: m.monthly.map((x) => x.predicted), dashed: true }, { label: 'Actual', color: ACTUAL, values: m.monthly.map((x) => x.actual) }]} />
        </Panel>
        <Panel title="Latest Harvests: Predicted and Actual (t/ha)" className="erp-card">
          <MonthBars rows={m.points.slice(-10).map((p) => ({ field: p.field, predicted: p.predicted, actual: p.actual }))} labelKey="field" unit="t/ha" height={190} width={460}
            series={[{ key: 'predicted', label: 'Predicted', color: CAT[1] }, { key: 'actual', label: 'Actual', color: ACTUAL }]} />
        </Panel>
        <Panel title="Analysis Notes" className="erp-card">
          <ul className="cps-notes">{notesOf(m).map((t, i) => <li key={i}><Icon name="info" size={15} />{t}</li>)}</ul>
          <AiNotes />
          <div className="cps-links">
            <Button className="btn" component={Link} to="/cps/models?page=evaluation"><Icon name="target" size={15} /> Evaluation</Button>
            <Button className="btn" component={Link} to="/cps/simulation?page=simulation&tab=growth"><Icon name="sprout" size={15} /> Growth simulation</Button>
            <Button className="btn" component={Link} to="/cps/reports?report=predictions"><Icon name="clipboard" size={15} /> Prediction report</Button>
          </div>
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- scenarios

export function ScenariosOverview() {
  const [s] = useApi<ScenariosSummary>('/cps/summary/scenarios');
  const [pick, setPick] = useQueryParam('scenario', '');
  if (s === undefined) return null;
  if (!s) return <Loading text="Running the scenarios ..." />;
  const sc = s.scenarios.find((x) => x.key === (pick || s.recommended)) || s.scenarios[0];
  return (
    <div className="cps-screen">
      <KpiTiles kpis={s.kpis} icons={['layers', 'trend', 'gauge', 'chart', 'check']} />
      <div className="erp-row">
        <Panel title="Scenario Comparison (production, t)" className="erp-card span2">
          <MonthBars rows={s.scenarios.map((x) => ({ key: x.key + ' ' + x.name, p10: x.production_t.p10, mean: x.production_t.mean, p90: x.production_t.p90 }))} labelKey="key" unit="t" height={210} width={900}
            series={[{ key: 'p10', label: 'Dry-side P10', color: PLAN }, { key: 'mean', label: 'Mean', color: ACTUAL }, { key: 'p90', label: 'Good-side P90', color: CAT[1] }]} />
          <div className="muted small">{s.runs} Monte-Carlo runs each over {num(s.area_ha)} ha. P10 / P90: 1 in 10 seasons below / above.</div>
        </Panel>
        {sc && (
          <Panel title={'Parameters: ' + sc.key + ' ' + sc.name} className="erp-card"
            extra={sc.key === s.recommended ? <span className="cps-state tone-good">Recommended</span> : sc.key === s.best ? <span className="cps-state tone-good">Best yield</span> : null}>
            <Facts fmtMoney={money} items={[
              { label: 'Weather', value: sc.labels.weather }, { label: 'Irrigation', value: sc.labels.irrigation }, { label: 'Pest control', value: sc.labels.pest_control },
              { label: 'Water', value: num(sc.water_m3, 0), unit: 'm³' }, { label: 'Input cost', value: money(sc.cost) }, { label: 'Revenue', value: money(sc.revenue) },
              { label: 'Margin', value: money(sc.margin), total: true }]} />
          </Panel>
        )}
      </div>
      <div className="erp-row">
        <Panel title="Scenario Details" className="erp-card span3" extra={<span className="row">
          <Button className="btn btn-primary" component={Link} to="/cps/scenarios?page=create" variant="contained" color="primary"><Icon name="target" size={15} /> Create scenario</Button>
          <Button className="btn" component={Link} to="/cps/scenarios?page=library"><Icon name="history" size={15} /> Library</Button></span>}>
          <Table className="table erp-table cps-pick" size="small">
            <TableHead><TableRow><TableCell component="th" /><TableCell component="th">Scenario</TableCell><TableCell component="th">Conditions</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Yield (t/ha)</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Production (t)</TableCell>
              <TableCell component="th" style={{ textAlign: 'right' }}>Range P10–P90</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Water (m³)</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Margin</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>vs. S-01</TableCell></TableRow></TableHead>
            <TableBody>
              {s.scenarios.map((x) => (
                <TableRow key={x.key} className={sc && sc.key === x.key ? 'on' : ''} onClick={() => setPick(x.key)}>
                  <TableCell><Radio size="small" name="scen" checked={!!sc && sc.key === x.key} onChange={() => setPick(x.key)} inputProps={{ 'aria-label': x.key }} /></TableCell>
                  <TableCell><b>{x.key} {x.name}</b>{x.key === s.recommended && <span className="cps-state tone-good"> recommended</span>}</TableCell>
                  <TableCell className="small">{x.conditions}</TableCell>
                  <TableCell style={{ textAlign: 'right' }}>{num(x.yield_t_ha, 2)}</TableCell><TableCell style={{ textAlign: 'right' }}>{num(x.production_t.mean)}</TableCell>
                  <TableCell style={{ textAlign: 'right' }}>{num(x.production_t.p10, 0)} – {num(x.production_t.p90, 0)}</TableCell>
                  <TableCell style={{ textAlign: 'right' }}>{num(x.water_m3, 0)}</TableCell><TableCell style={{ textAlign: 'right' }}>{money(x.margin)}</TableCell>
                  <TableCell style={{ textAlign: 'right' }} className={toneClass(x.vs_base_pct)}>{sign(x.vs_base_pct)} %</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="Saved Simulations" className="erp-card span3" extra={<Link className="small" to="/cps/scenarios?page=library">All ›</Link>}>
          {!s.saved.length ? <div className="chart-empty">No simulation saved yet: run one under Create scenario and record its result.</div> : (
            <Table className="table erp-table" size="small">
              <TableHead><TableRow><TableCell component="th">No.</TableCell><TableCell component="th">Kind</TableCell><TableCell component="th">Title</TableCell><TableCell component="th">Saved</TableCell><TableCell component="th">By</TableCell></TableRow></TableHead>
              <TableBody>{s.saved.map((x) => <TableRow key={x.id}><TableCell>{x.sim_no}</TableCell><TableCell>{x.kind}</TableCell><TableCell>{x.title}</TableCell><TableCell>{x.created_at}</TableCell><TableCell>{x.created_by || '-'}</TableCell></TableRow>)}</TableBody>
            </Table>
          )}
        </Panel>
      </div>
    </div>
  );
}
