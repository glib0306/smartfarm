// The SmartFarm MES app (built with REACT_APP_SYSTEM=mes, served at /mes) in the layout of the MES screens: the 13 areas
// of MesShell's side navigation, each opening on its overview with the area's pages under tabs (hubs.tsx). The former
// addresses of the pages now in tabs redirect to their tab.
import { AppDef } from '../server/frontend/src/appTypes';
import FarmMapPage from '../server/frontend/src/pages/FarmMapPage';
import MesShell from './MesShell';
import MesDashboard from './MesDashboard';
import { DailyHub, EquipmentHub, IrrigationHub, PowerHub, ProductionHub, QualityHub, moved } from './hubs';
import EditRequests from './EditRequests';
import ProcessPage from './ProcessPage';
import ResourcesPage from './ResourcesPage';
import MesLandPage from './LandPage';
import MesReportsPage from './ReportsPage';
import MesSettingsPage from './SettingsPage';
import FieldWork from './FieldWork';
import { registerServiceWorker } from './field/fieldSync';

// keeps the MES app on the device, so that field work opens without a connection (HTTPS or localhost only)
registerServiceWorker();

const PRODUCTION = ['annual', 'monthly', 'fifteen', 'five', 'orders', 'fulfilment', 'layout', 'weather'];

const mes: AppDef = {
  app: 'mes',
  tagline: 'Manufacturing execution for the seed farm: production plans and orders, daily execution, power, quality, equipment, irrigation and land.',
  shell: MesShell,
  offline: FieldWork,
  routes: [
    { path: '/mes', key: 'home', component: MesDashboard },
    { path: '/mes/production', key: PRODUCTION, component: ProductionHub },
    { path: '/mes/diary', key: ['diary', 'orders'], component: DailyHub },
    { path: '/mes/process', key: ['orders', 'fulfilment'], component: ProcessPage },
    { path: '/mes/map', key: 'home', component: FarmMapPage },
    { path: '/mes/resources', key: ['orders', 'fulfilment'], component: ResourcesPage },
    { path: '/mes/power', key: ['power_consumption', 'power_system'], component: PowerHub },
    { path: '/mes/quality', key: ['growth', 'pest', 'fulfilment'], component: QualityHub },
    { path: '/mes/equipment', key: ['equipment', 'machinery_map'], component: EquipmentHub },
    { path: '/mes/irrigation', key: 'irrigation', component: IrrigationHub },
    { path: '/mes/land', key: ['irrigation', 'layout', 'fulfilment'], component: MesLandPage },
    { path: '/mes/reports', key: ['fulfilment', 'orders', 'diary'], component: MesReportsPage },
    { path: '/mes/settings', key: ['home', 'fulfilment'], component: MesSettingsPage },
    { path: '/mes/edit-requests', key: null, component: EditRequests },
    { path: '/mes/field', key: null, component: FieldWork },
    // former addresses
    { path: '/mes/layout', key: null, component: moved('/mes/production?tab=crops') },
    { path: '/mes/plans/annual', key: null, component: moved('/mes/production?tab=plans&level=annual') },
    { path: '/mes/plans/monthly', key: null, component: moved('/mes/production?tab=plans&level=monthly') },
    { path: '/mes/plans/fifteen', key: null, component: moved('/mes/production?tab=plans&level=fifteen') },
    { path: '/mes/plans/five', key: null, component: moved('/mes/production?tab=plans&level=five') },
    { path: '/mes/orders', key: null, component: moved('/mes/production?tab=orders') },
    { path: '/mes/fulfilment', key: null, component: moved('/mes/production?tab=control') },
    { path: '/mes/weather', key: null, component: moved('/mes/production?tab=weather') },
    { path: '/mes/quality/growth', key: null, component: moved('/mes/quality?tab=growth') },
    { path: '/mes/quality/pests', key: null, component: moved('/mes/quality?tab=pests') },
    { path: '/mes/power/consumption', key: null, component: moved('/mes/power?tab=consumption') },
    { path: '/mes/power/system', key: null, component: moved('/mes/power?tab=system') },
    { path: '/mes/machinery-map', key: null, component: moved('/mes/equipment?tab=operation') }
  ]
};
export default mes;
