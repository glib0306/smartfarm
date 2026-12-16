// The frame of the CPS app (light theme of the CPS screens, components/ModuleShell): top bar with the SmartFarm IIMS
// logo and the "CPS > area" breadcrumb, notifications, page search, theme menu and the user menu; dark green side navigation headed by the
// system's name, with the eight CPS areas; the page header of the area (title, description, banner), the dashboard's too.
import React, { ReactNode } from 'react';
import { CPS_NAV } from '../server/frontend/src/components/Shell';
import ModuleShell, { ModuleDef, NavItem } from '../server/frontend/src/components/ModuleShell';

export const CPS_AREAS: NavItem[] = CPS_NAV as NavItem[];

export const CPS_DEF: ModuleDef = {
  name: 'CPS',
  accent: 'violet',
  home: '/cps',
  areas: CPS_AREAS,
  theme: 'theme-mes theme-cps',
  heroIcon: false,
  dashboardHero: true,
  navHead: { icon: 'activity', title: 'CPS', sub: 'Cyber-Physical System' },
  links: [
    { label: 'Digital twin', to: '/cps/crops?page=twin', sub: 'Virtual farm of the fields', icon: 'map' },
    { label: 'Sensors & alarms', to: '/cps/sources?page=sensors', sub: 'Field sensors and their alarms', icon: 'activity' },
    { label: 'Decision support', to: '/cps/crops?page=decision', sub: 'Alerts and decisions of the crops', icon: 'target' }
  ]
};

export default function CpsShell({ user, onLogout, children }: { user: any; onLogout: () => void; children: ReactNode }) {
  return <ModuleShell def={CPS_DEF} user={user} onLogout={onLogout}>{children}</ModuleShell>;
}
