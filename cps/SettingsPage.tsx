// CPS settings (mock-up "Settings"): the setting areas (each opens where it is kept), the sensor simulator and when a
// sensor counts as offline, the state of the data integration and of the models. Readable with CPS access; changing
// the settings needs authority management (erp_am).
import React from 'react';
import { Link } from 'react-router-dom';
import { Loading, Panel } from '../server/frontend/src/components/ui';
import { useApi } from '../server/frontend/src/components/common';
import { allowed } from '../server/frontend/src/components/Shell';
import { Icon } from '../server/frontend/src/components/icons';
import { SettingsForm } from '../mes/SettingsPage';
import { CpsDashboard } from './screenTypes';
import { InputStatus, ModelStatus } from './screenKit';

interface Category { label: string; sub: string; icon: string; to?: string; href?: string; need: string | string[] | null }
// to: a page of this app; href: a page of another app (ERP, server console)
const CATEGORIES: Category[] = [
  { label: 'System', sub: 'Sensor simulator and offline rule (below)', icon: 'settings', need: null },
  { label: 'Models', sub: 'Growth and yield model accuracy', icon: 'flask', to: '/cps/models?page=evaluation', need: null },
  { label: 'Data Integration', sub: 'Sources, feeds and freshness', icon: 'layers', to: '/cps/sources?page=register', need: null },
  { label: 'Simulation', sub: 'Plan, growth, response and pest runs', icon: 'chart', to: '/cps/simulation?page=simulation', need: null },
  { label: 'Parameters', sub: 'Scenario inputs and settings', icon: 'target', to: '/cps/scenarios?page=create', need: null },
  { label: 'Alerts', sub: 'Sensor alarms and thresholds', icon: 'bell', to: '/cps/sources?page=sensors', need: null },
  { label: 'User & Access', sub: 'Users, roles and permissions', icon: 'users', href: '/erp/am', need: 'erp_am' },
  { label: 'Backup', sub: 'Backup, restore and database', icon: 'history', href: '/server/backup', need: ['backup', 'restore'] }
];

function Card({ c }: { c: Category }) {
  const body = <><span className="sc-ico"><Icon name={c.icon} size={20} /></span><span className="sc-txt"><b>{c.label}</b><small>{c.sub}</small></span></>;
  if (c.to) return <Link to={c.to} className="mes-setcard">{body}</Link>;
  if (c.href) return <a href={c.href} className="mes-setcard">{body}</a>;
  return <div className="mes-setcard on">{body}</div>;
}

export default function CpsSettingsPage({ user }: { user: any }) {
  const [d] = useApi<CpsDashboard>('/cps/dashboard');
  return (
    <div className="cps-screen">
      <div className="cps-setcards">{CATEGORIES.filter((c) => c.need === null || allowed(user, c.need)).map((c) => <Card key={c.label} c={c} />)}</div>
      <div className="erp-row">
        <SettingsForm path="/cps/settings" title="System settings" className="erp-card span2" />
        <Panel title="Models" className="erp-card">{!d ? <Loading /> : <ModelStatus items={d.status} />}</Panel>
      </div>
      <div className="erp-row">
        <Panel title="Data Integration" className="erp-card span3" extra={<Link className="small" to="/cps/sources">Data sources ›</Link>}>
          {!d ? <Loading /> : <InputStatus groups={d.inputs} />}
        </Panel>
      </div>
    </div>
  );
}
