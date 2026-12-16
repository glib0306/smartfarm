// The SmartFarm CPS app (built with REACT_APP_SYSTEM=cps, served at /cps) in the layout of the CPS screens: the
// dashboard, crop growth, yield simulation, data sources, model analysis, scenarios, reports and settings. The former
// addresses (digital twin, sensors, environment, decision support) open as tabs of their areas now.
import { AppDef } from '../server/frontend/src/appTypes';
import CpsShell from './CpsShell';
import CpsDashboard from './CpsDashboard';
import { GrowthHub, ModelsHub, ScenariosHub, SourcesHub, YieldHub, moved } from './hubs';
import CpsReportsPage from './ReportsPage';
import CpsSettingsPage from './SettingsPage';

const cps: AppDef = {
  app: 'cps',
  tagline: 'Cyber-physical system of the seed farm: virtual crop growth prediction and yield simulation from weather, micro-weather, soil and MES production plans.',
  shell: CpsShell,
  routes: [
    { path: '/cps', key: 'cps', component: CpsDashboard },
    { path: '/cps/crops', key: 'cps', component: GrowthHub },
    { path: '/cps/simulation', key: 'cps', component: YieldHub },
    { path: '/cps/sources', key: 'cps', component: SourcesHub },
    { path: '/cps/models', key: 'cps', component: ModelsHub },
    { path: '/cps/scenarios', key: 'cps', component: ScenariosHub },
    { path: '/cps/reports', key: 'cps', component: CpsReportsPage },
    { path: '/cps/settings', key: 'cps', component: CpsSettingsPage },
    // former addresses
    { path: '/cps/twin', key: 'cps', component: moved('/cps/crops?page=twin') },
    { path: '/cps/decision', key: 'cps', component: moved('/cps/crops?page=decision') },
    { path: '/cps/sensors', key: 'cps', component: moved('/cps/sources?page=sensors') },
    { path: '/cps/environment', key: 'cps', component: moved('/cps/sources?page=environment') }
  ]
};
export default cps;
