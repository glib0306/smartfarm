// The server console areas that gather several pages under tabs, in the layout of the server screens: the area
// overview first, then the registers, logs and tools. ?page= keeps the open tab in the address (the pages keep their
// own ?tab=). A tab shows only for users with one of its menu keys.
import React from 'react';
import Hub from '../components/Hub';
import { AcsOverview, ApiOverview, BackupOverview, DatabaseOverview, DevicesOverview, LogsOverview, NetworkOverview, SecurityOverview, ServicesOverview } from './ServerScreens';
import { ServerAiRuns, ServerAudit, ServerDatabase, ServerLogins, ServerRealtime, ServerStatus } from './ServerPages';
import ApiPage from './ApiPage';
import DevicesPage from './DevicesPage';
import AcsPage from './AcsPage';
import BackupPage from './BackupPage';
import SecurityPage from './SecurityPage';
import SyncDevicesPage from './SyncDevicesPage';

type U = { user: any };
const DEV = ['system', 'hw_devices', 'acs'];
const ACS = ['acs', 'acs_control', 'acs_admin'];

export function ServicesHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Service Overview', icon: 'overview', need: 'system', render: () => <ServicesOverview /> },
    { key: 'status', label: 'Host & Process', icon: 'server', need: 'system', render: () => <ServerStatus /> }
  ]} />;
}

export function ApiHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: 'system', render: () => <ApiOverview /> },
    { key: 'endpoints', label: 'API Endpoints', icon: 'code', need: 'system', render: () => <ApiPage /> },
    { key: 'websocket', label: 'WebSocket', icon: 'wifi', need: 'system', render: () => <ServerRealtime /> }
  ]} />;
}

export function DatabaseHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: 'system', render: () => <DatabaseOverview user={user} /> },
    { key: 'tables', label: 'Tables', icon: 'grid', need: 'system', render: () => <ServerDatabase /> }
  ]} />;
}

export function NetworkHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: 'system', render: () => <NetworkOverview /> },
    { key: 'clients', label: 'Clients & Connections', icon: 'monitor', need: 'system', render: () => <ServerRealtime /> }
  ]} />;
}

export function DevicesHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: DEV, render: () => <DevicesOverview /> },
    { key: 'devices', label: 'Device Management', icon: 'chip', need: DEV, render: () => <DevicesPage user={user} /> }
  ]} />;
}

export function AcsHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: ACS, render: () => <AcsOverview /> },
    { key: 'control', label: 'Control & Programs', icon: 'settings', need: ACS, render: () => <AcsPage user={user} /> }
  ]} />;
}

export function SecurityHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: 'system', render: () => <SecurityOverview /> },
    { key: 'roles', label: 'Roles & Permissions', icon: 'key', need: 'system', render: () => <SecurityPage /> },
    { key: 'offline', label: 'Offline Devices', icon: 'wifi', need: 'system', render: () => <SyncDevicesPage /> }
  ]} />;
}

export function LogsHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: 'system', render: () => <LogsOverview /> },
    { key: 'operation', label: 'Operation Audit', icon: 'clipboard', need: 'system', render: () => <ServerAudit /> },
    { key: 'access', label: 'Access Audit', icon: 'users', need: 'system', render: () => <ServerLogins /> },
    { key: 'ai', label: 'AI Runs', icon: 'clipboard', need: 'system', render: () => <ServerAiRuns /> }
  ]} />;
}

export function BackupHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: ['backup', 'restore'], render: () => <BackupOverview user={user} /> },
    { key: 'manage', label: 'Backups, Restore & Schedules', icon: 'history', need: ['backup', 'restore'], render: () => <BackupPage user={user} /> }
  ]} />;
}

export { moved } from '../components/Hub';
