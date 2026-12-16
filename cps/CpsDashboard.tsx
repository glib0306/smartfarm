// The CPS dashboard (mock-up "CPS Dashboard"): fields monitored, cultivated area, growth performance, simulated total
// yield and the gap to the MES plan; the virtual farm on the bird's-eye photo in three views (crop, growth stage and
// simulated yield); the growth prediction of a field; the weekly SPAD trend by crop; simulated yield against the plan
// by crop; the state of the input data and of the models. Everything comes from GET /api/cps/dashboard and
// GET /api/cps/summary/growth (field states of the CPS estimator, growth surveys, sensors, MES plan targets).
import React from 'react';
import Button from '@mui/material/Button';
import { Link } from 'react-router-dom';
import { Loading, Panel } from '../server/frontend/src/components/ui';
import { useApi, useQueryParam } from '../server/frontend/src/components/common';
import { KpiTiles } from '../server/frontend/src/components/AreaOverview';
import { MonthBars } from '../server/frontend/src/components/kit';
import { ACTUAL, CAT, LineChart, PLAN } from '../server/frontend/src/components/charts';
import { Icon } from '../server/frontend/src/components/icons';
import { CpsDashboard as Dash, GrowthSummary } from './screenTypes';
import { CpsFarmMap, FocusCard, InputStatus, ModelStatus, cropName, num } from './screenKit';

export default function CpsDashboard() {
  const [field, setField] = useQueryParam('field', '');
  const [d] = useApi<Dash>('/cps/dashboard' + (field ? '?field=' + field : ''));
  const [g] = useApi<GrowthSummary>('/cps/summary/growth');
  const [view, setView] = useQueryParam('view', 'farm');
  if (d === undefined) return null;
  if (!d) return <Loading />;
  const t = d.totals;
  const unplanned = d.fields.filter((x) => x.plan_t_ha === null).length;
  return (
    <div className="cps-dash">
      <KpiTiles kpis={d.kpis} icons={['target', 'map', 'sprout', 'chart', 'trend']} />
      <div className="erp-row">
        <Panel title="Virtual Farm" className="erp-card span2" extra={<Link className="small" to="/cps/crops?page=twin">Digital twin ›</Link>}>
          <CpsFarmMap fields={d.fields} view={view} onView={setView} height={360} selectedId={d.focus ? d.focus.id : null} onField={(f) => setField(String(f.id))} />
          <div className="muted small">Click a field for its growth prediction.</div>
        </Panel>
        <FocusCard f={d.focus} title="Crop Growth Prediction" />
      </div>
      <div className="erp-row">
        <Panel title="Growth Trend (SPAD, weekly)" className="erp-card" extra={<Link className="small" to="/cps/crops">Crop growth ›</Link>}>
          {!g ? <Loading /> : (
            <LineChart labels={g.spad.labels} unit="SPAD" height={190}
              series={g.spad.series.map((s, i) => ({ label: s.label, color: CAT[i % CAT.length], values: s.values }))} />
          )}
          <div className="muted small">Leaf chlorophyll (SPAD) of the growth surveys, average of the crop's fields per week.</div>
        </Panel>
        <Panel title="Yield Simulation" className="erp-card" extra={<Link className="small" to="/cps/simulation">Details ›</Link>}>
          <div className="cps-yield-head">
            <div><span>Planned (MES)</span><b>{num(t.plan_t)} <small>t</small></b></div>
            <div><span>Simulated</span><b>{num(t.simulated_t)} <small>t</small></b></div>
            <div><span>Difference</span><b className={t.difference_t >= 0 ? 'text-good' : 'text-bad'}>{t.difference_t >= 0 ? '+' : ''}{num(t.difference_t)} <small>t{t.difference_pct !== null ? ' (' + (t.difference_pct >= 0 ? '+' : '') + t.difference_pct + ' %)' : ''}</small></b></div>
          </div>
          <MonthBars rows={d.yield_by_crop.map((c) => ({ crop: cropName(c.crop), plan: c.plan_t, simulated: c.simulated_t }))} labelKey="crop" unit="t" height={150} width={420}
            series={[{ key: 'plan', label: 'MES plan', color: PLAN }, { key: 'simulated', label: 'Simulated', color: ACTUAL }]} />
          {d.plan_no && <div className="muted small">Plan {d.plan_no}{unplanned ? ' · ' + unplanned + ' field' + (unplanned === 1 ? '' : 's') + ' without a plan line left out' : ''}</div>}
        </Panel>
        <Panel title="Input Data Status" className="erp-card" extra={<Link className="small" to="/cps/sources">Data sources ›</Link>}>
          <InputStatus groups={d.inputs} />
        </Panel>
      </div>
      <div className="erp-row">
        <Panel title="System & Model Status" className="erp-card span3">
          <ModelStatus items={d.status} />
          <div className="cps-links">
            <Button className="btn" component={Link} to="/cps/crops"><Icon name="sprout" size={15} /> Crop growth</Button>
            <Button className="btn" component={Link} to="/cps/simulation"><Icon name="chart" size={15} /> Yield simulation</Button>
            <Button className="btn" component={Link} to="/cps/scenarios"><Icon name="target" size={15} /> Scenarios</Button>
            <Button className="btn" component={Link} to="/cps/models"><Icon name="flask" size={15} /> Model analysis</Button>
            <Button className="btn" component={Link} to="/cps/reports"><Icon name="clipboard" size={15} /> Reports</Button>
          </div>
        </Panel>
      </div>
    </div>
  );
}
