// The frame of the server console (light theme of the server screens, components/ModuleShell): top bar with the
// SmartFarm IIMS logo, the "Server" pill, the console's title, the local / offline badge, notifications, page search, theme menu and the
// user menu; dark green side navigation of the 11 server areas; the page header of the area.
import React, { ReactNode } from 'react';
import { SERVER_NAV } from '../components/Shell';
import ModuleShell, { ModuleDef, NavItem } from '../components/ModuleShell';
import { Icon } from '../components/icons';

export const SERVER_AREAS: NavItem[] = SERVER_NAV as NavItem[];

function OfflineBadge() {
  return (
    <span className="srv-offline" title="The server runs on the farm LAN; ERP, MES and CPS need no internet connection">
      <Icon name="monitor" size={22} />
      <span><b>Local server (offline)</b><small>LAN only · no internet required</small></span>
    </span>
  );
}

export const SERVER_DEF: ModuleDef = {
  name: 'Server',
  accent: 'teal',
  home: '/',
  areas: SERVER_AREAS,
  theme: 'theme-mes theme-server',
  heroIcon: false,
  dashboardHero: true,
  topTitle: { title: 'SmartFarm IIMS Server', subtitle: 'Backend server for ERP · MES · CPS (local / offline)' },
  topBadge: <OfflineBadge />,
};

export default function ServerShell({ user, onLogout, children }: { user: any; onLogout: () => void; children: ReactNode }) {
  return <ModuleShell def={SERVER_DEF} user={user} onLogout={onLogout}>{children}</ModuleShell>;
}
