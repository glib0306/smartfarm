// The frame of the MES app (light theme of the MES screens, components/ModuleShell): top bar with the SmartFarm IIMS
// logo and the "MES > area" breadcrumb (on the dashboard its title and the date and time), notifications, page search, theme menu and the
// user menu; dark green side navigation of the 13 MES areas; the page header of the area (title, description, banner).
import React, { ReactNode } from 'react';
import { MES_NAV } from '../server/frontend/src/components/Shell';
import ModuleShell, { ModuleDef, NavItem } from '../server/frontend/src/components/ModuleShell';

export const MES_AREAS: NavItem[] = MES_NAV as NavItem[];

export const MES_DEF: ModuleDef = {
  name: 'MES',
  accent: 'emerald',
  home: '/mes',
  areas: MES_AREAS,
  theme: 'theme-mes',
  heroIcon: false,
  dashboardTitle: { title: 'MES Dashboard', subtitle: 'Manufacturing Execution System (Agricultural Production)' },
  links: [
    { label: 'Ratification requests', to: '/mes/edit-requests', sub: 'Requests to change ratified records', icon: 'clipboard' },
    { label: 'Field work (offline)', to: '/mes/field', sub: 'Orders, progress, pests, surveys and attendance on a phone without a connection', icon: 'wifi' },
    { label: 'Fulfilment of plan', to: '/mes/production?tab=control', sub: 'Plan against executed work', icon: 'target', key: 'fulfilment' }
  ]
};

export default function MesShell({ user, onLogout, children }: { user: any; onLogout: () => void; children: ReactNode }) {
  return <ModuleShell def={MES_DEF} user={user} onLogout={onLogout}>{children}</ModuleShell>;
}
