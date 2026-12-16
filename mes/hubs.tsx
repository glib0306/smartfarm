// The MES areas that gather several pages under tabs, in the layout of the MES screens: the area overview first (tiles
// and charts from GET /api/mes/summary/:area), then the registers and records of the area. A tab shows only for users
// with one of its menu keys; ?tab= keeps the open tab in the address.
import React from 'react';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';
import Hub from '../server/frontend/src/components/Hub';
import { useQueryParam } from '../server/frontend/src/components/common';
import { allowed } from '../server/frontend/src/components/Shell';
import SummaryOverview from '../server/frontend/src/components/AreaOverview';
import { Icon } from '../server/frontend/src/components/icons';
import VarietyLayout from './VarietyLayout';
import { AnnualPlan, MonthlyPlan, FifteenPlan, FivePlan } from './PlanPages';
import Weather from './Weather';
import Fulfilment from './Fulfilment';
import GrowthForecast from './GrowthForecast';
import PestMonitoring from './PestMonitoring';
import { PowerConsumption, PowerSystem } from './Power';
import Equipment from './Equipment';
import MachineryMap from './MachineryMap';
import Irrigation from './Irrigation';
import Diary from './Diary';
import Orders from './Orders';
import FieldWork from './FieldWork';
import QualityPage from './QualityPage';

const PLAN_LEVELS = [
  { key: 'annual', label: 'Annual plan', need: 'annual', el: <AnnualPlan /> },
  { key: 'monthly', label: 'Monthly directive', need: 'monthly', el: <MonthlyPlan /> },
  { key: 'fifteen', label: '15-day plan', need: 'fifteen', el: <FifteenPlan /> },
  { key: 'five', label: '5-day directive', need: 'five', el: <FivePlan /> }
];

function Plans({ user }: { user: any }) {
  const mine = PLAN_LEVELS.filter((l) => allowed(user, l.need));
  const [level, setLevel] = useQueryParam('level', mine.length ? mine[0].key : '');
  const open = mine.find((l) => l.key === level) || mine[0];
  if (!open) return null;
  return (
    <div>
      <div className="mes-chain-tabs" role="tablist" aria-label="Plan level">
        {mine.map((l, i) => (
          <React.Fragment key={l.key}>
            {i > 0 && <span className="arrow" aria-hidden="true">›</span>}
            <button role="tab" aria-selected={open.key === l.key} className={open.key === l.key ? 'active' : ''} onClick={() => setLevel(l.key)}>
              <Icon name="calendar" size={15} />{l.label}</button>
          </React.Fragment>
        ))}
      </div>
      {open.el}
    </div>
  );
}

const PRODUCTION_ICONS = ['map', 'clipboard', 'alert', 'check', 'trend', 'sprout'];

export function ProductionHub({ user }: { user: any }) {
  return <Hub user={user} tabs={[
    { key: 'overview', label: 'Overview', icon: 'grid', need: ['annual', 'monthly', 'fifteen', 'five', 'orders', 'fulfilment', 'layout', 'weather'],
      render: () => <SummaryOverview path="/mes/summary/production" icons={PRODUCTION_ICONS} /> },
    { key: 'plans', label: 'Production Plan', icon: 'calendar', need: ['annual', 'monthly', 'fifteen', 'five'], render: () => <Plans user={user} /> },
    { key: 'orders', label: 'Work Orders', icon: 'clipboard', need: 'orders', render: () => <Orders user={user} /> },
    { key: 'control', label: 'Process Control', icon: 'target', need: 'fulfilment', render: () => <Fulfilment /> },
    { key: 'crops', label: 'Crop Management', icon: 'sprout', need: 'layout', render: () => <VarietyLayout /> },
    { key: 'weather', label: 'Weather', icon: 'thermo', need: 'weather', render: () => <Weather /> }
  ]} />;
}

function DailyOverview() {
  const [date, setDate] = useQueryParam('date', new Date().toISOString().slice(0, 10));
  const shift = (days: number) => {
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    setDate(d.toISOString().slice(0, 10));
  };
  return (
    <div>
      <div className="mes-datebar">
        <IconButton className="icon-btn" onClick={() => shift(-1)} aria-label="Day before">‹</IconButton>
        <label><Icon name="calendar" size={16} /><TextField size="small" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} inputProps={{ 'aria-label': 'Day' }} /></label>
        <IconButton className="icon-btn" onClick={() => shift(1)} aria-label="Day after">›</IconButton>
      </div>
      <SummaryOverview path={'/mes/summary/daily?date=' + date} icons={['map', 'users', 'tractor', 'box', 'droplet', 'package']} year={false} />
    </div>
  );
}

export function DailyHub({ user }: { user: any }) {
  return <Hub user={user} tabs={[
    { key: 'overview', label: 'Daily Overview', icon: 'grid', need: ['diary', 'orders'], render: () => <DailyOverview /> },
    { key: 'records', label: 'Daily Report', icon: 'log', need: 'diary', render: () => <Diary /> },
    { key: 'orders', label: 'Work Records', icon: 'clipboard', need: 'orders', render: () => <Orders user={user} /> },
    { key: 'field', label: 'Field Work (offline)', icon: 'wifi', need: ['orders', 'diary', 'growth', 'pest'], render: () => <FieldWork user={user} /> }
  ]} />;
}

export function PowerHub({ user }: { user: any }) {
  return <Hub user={user} tabs={[
    { key: 'overview', label: 'Overview', icon: 'grid', need: ['power_consumption', 'power_system'],
      render: () => <SummaryOverview path="/mes/summary/power" icons={['gauge', 'trend', 'gauge', 'chart', 'alert']} year={false} /> },
    { key: 'consumption', label: 'Consumption', icon: 'chart', need: 'power_consumption', render: () => <PowerConsumption /> },
    { key: 'system', label: 'Equipment & Stations', icon: 'settings', need: 'power_system', render: () => <PowerSystem /> }
  ]} />;
}

export function QualityHub({ user }: { user: any }) {
  return <Hub user={user} tabs={[
    { key: 'overview', label: 'Overview', icon: 'grid', need: ['growth', 'pest', 'fulfilment'], render: () => <QualityPage /> },
    { key: 'growth', label: 'Growth Forecast', icon: 'sprout', need: 'growth', render: () => <GrowthForecast /> },
    { key: 'pests', label: 'Pest Monitoring', icon: 'alert', need: 'pest', render: () => <PestMonitoring /> }
  ]} />;
}

export function EquipmentHub({ user }: { user: any }) {
  return <Hub user={user} tabs={[
    { key: 'overview', label: 'Overview', icon: 'grid', need: ['equipment', 'machinery_map'],
      render: () => <SummaryOverview path="/mes/summary/equipment" icons={['tractor', 'check', 'wrench', 'clipboard', 'calendar']} /> },
    { key: 'list', label: 'Equipment List', icon: 'list', need: 'equipment', render: () => <Equipment /> },
    { key: 'operation', label: 'Operation Map', icon: 'map', need: 'machinery_map', render: () => <MachineryMap /> }
  ]} />;
}

export function IrrigationHub({ user }: { user: any }) {
  return <Hub user={user} tabs={[
    { key: 'overview', label: 'Overview', icon: 'grid', need: 'irrigation',
      render: () => <SummaryOverview path="/mes/summary/irrigation" icons={['layers', 'droplet', 'trend', 'gauge', 'box', 'check']} /> },
    { key: 'system', label: 'Zones, Pumps & Valves', icon: 'settings', need: 'irrigation', render: () => <Irrigation /> }
  ]} />;
}

export { moved } from '../server/frontend/src/components/Hub';
