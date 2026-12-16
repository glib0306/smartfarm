// The frame of the ERP app (light theme, components/ModuleShell): top bar with the SmartFarm IIMS logo, the
// "ERP > area" breadcrumb, real-time notifications, page search, theme menu and the user menu; white side navigation of the 13 ERP areas
// with line icons; the page header of the area (icon, title, description, banner). The ERP dashboard has no side
// navigation: a module bar instead.
import React, { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { ERP_NAV, allowed } from '../server/frontend/src/components/Shell';
import { Icon } from '../server/frontend/src/components/icons';
import ModuleShell, { ModuleDef, NavItem, areaOf as areaIn } from '../server/frontend/src/components/ModuleShell';

export type { NavItem };
export { PageHero } from '../server/frontend/src/components/ModuleShell';
export const AREAS: NavItem[] = ERP_NAV as NavItem[];

const SHORT: Record<string, string> = { '/erp/am': 'Authority', '/erp/planning': 'Planning', '/erp/hr': 'Labor', '/erp/tm': 'R&D', '/erp/land': 'Land',
  '/erp/water': 'Water', '/erp/sfm': 'Materials', '/erp/equipment': 'Equipment', '/erp/production': 'Production', '/erp/products': 'Product',
  '/erp/quality': 'Quality', '/erp/finance': 'Finance', '/erp/review': 'Review', '/erp/decision': 'Decision support' };

// the module bar of the dashboard: every area the user may open
export function ModuleBar({ user }: { user: any }) {
  return (
    <nav className="erp-modbar" aria-label="ERP modules">
      <NavLink to="/erp" exact activeClassName="active"><Icon name="grid" size={18} /><span>Dashboard</span></NavLink>
      {AREAS.filter((a) => a.path !== '/erp' && allowed(user, a.key)).map((a) => (
        <NavLink key={a.path} to={a.path} activeClassName="active"><Icon name={a.icon} size={18} /><span>{SHORT[a.path] || a.label}</span></NavLink>
      ))}
    </nav>
  );
}

export const ERP_DEF: ModuleDef = {
  name: 'ERP',
  accent: 'ocean',
  home: '/erp',
  areas: AREAS,
  dashboardNoNav: true,
  dashboardTop: (user) => <ModuleBar user={user} />,
  links: [
    { label: 'Decision support', to: '/erp/decision', sub: 'Recommendations for planning and resources', icon: 'target', key: 'decision' }
  ]
};

export function areaOf(pathname: string): NavItem | undefined { return areaIn(ERP_DEF, pathname); }

export default function ErpShell({ user, onLogout, children }: { user: any; onLogout: () => void; children: ReactNode }) {
  return <ModuleShell def={ERP_DEF} user={user} onLogout={onLogout}>{children}</ModuleShell>;
}
