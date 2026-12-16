// The SmartFarm server console app (built with REACT_APP_SYSTEM=server, served at /) in the layout of the server screens:
// the server dashboard, services, API & WebSocket, database, network, devices, ACS, security, logs, backup and settings;
// the integrated farm dashboard and the farm map (hidden areas, opened from the help menu and the sidebar photo). The
// former addresses open as tabs of their areas.
import { AppDef } from '../appTypes';
import Dashboard from '../pages/Dashboard';
import FarmMapPage from '../pages/FarmMapPage';
import ServerShell from './ServerShell';
import ServerDashboard from './ServerDashboard';
import SystemSettingsPage from './SettingsPage';
import { AcsHub, ApiHub, BackupHub, DatabaseHub, DevicesHub, LogsHub, NetworkHub, SecurityHub, ServicesHub, moved } from './hubs';

const DEV = ['system', 'hw_devices', 'acs'];
const ACS = ['acs', 'acs_control', 'acs_admin'];

const server: AppDef = {
  app: 'server',
  tagline: 'SmartFarm IIMS Server: the local backend of ERP, MES and CPS - services, API and WebSocket, database, network, devices and automatic control, security, logs and backup.',
  shell: ServerShell,
  routes: [
    { path: '/', key: ['system', 'dashboard'], component: ServerDashboard },
    { path: '/overview', key: 'dashboard', component: Dashboard },
    { path: '/map', key: 'dashboard', component: FarmMapPage },
    { path: '/server/services', key: 'system', component: ServicesHub },
    { path: '/server/api', key: 'system', component: ApiHub },
    { path: '/server/database', key: 'system', component: DatabaseHub },
    { path: '/server/network', key: 'system', component: NetworkHub },
    { path: '/server/devices', key: DEV, component: DevicesHub },
    { path: '/server/acs', key: ACS, component: AcsHub },
    { path: '/server/security', key: 'system', component: SecurityHub },
    { path: '/server/logs', key: 'system', component: LogsHub },
    { path: '/server/backup', key: ['backup', 'restore'], component: BackupHub },
    { path: '/server/settings', key: 'system', component: SystemSettingsPage },
    // former addresses
    { path: '/server', key: 'system', component: moved('/server/services') },
    { path: '/server/realtime', key: 'system', component: moved('/server/api?page=websocket') },
    { path: '/server/audit', key: 'system', component: moved('/server/logs?page=operation') },
    { path: '/server/logins', key: 'system', component: moved('/server/logs?page=access') }
  ]
};
export default server;
