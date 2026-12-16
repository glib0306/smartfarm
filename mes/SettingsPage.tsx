// MES settings (mock-up "Settings"): the setting areas (each opens where it is kept), farm name, working day, plan
// deviation warning and the planning defaults the MES uses, the state of the services and quick actions.
// Everyone with MES access can read the settings; changing them needs authority management (erp_am).
import React, { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import { put } from '../server/frontend/src/api';
import { Link } from 'react-router-dom';
import { Loading, PageTitle, Panel } from '../server/frontend/src/components/ui';
import { allowed } from '../server/frontend/src/components/Shell';
import { Icon } from '../server/frontend/src/components/icons';
import { Field, useApi } from '../server/frontend/src/components/common';
import { useAction } from '../server/frontend/src/components/kit';
import { SettingsView } from './types';

export function SettingsForm({ path, title, className }: { path: string; title: string; className?: string }) {
  const [d, reload] = useApi<SettingsView>(path);
  const [values, setValues] = useState<Record<string, string>>({});
  const [run, busy] = useAction(() => reload());
  useEffect(() => {
    if (d) setValues(Object.fromEntries(d.items.map((i) => [i.key, i.value === null ? '' : String(i.value)])));
  }, [d]);
  if (!d) return <Loading />;
  const changed = d.items.filter((i) => (i.value === null ? '' : String(i.value)) !== values[i.key]);
  return (
    <Panel title={title} className={className} extra={d.editable ? null : <span className="small muted">read only: changing settings needs authority management</span>}>
      <div className="form-grid">
        {d.items.map((i) => (
          <Field key={i.key} label={i.label} hint={i.type === 'num' ? i.min + ' – ' + i.max : undefined}>
            <TextField size="small" fullWidth type={i.type === 'num' ? 'number' : i.type} value={values[i.key] || ''} disabled={!d.editable} inputProps={{ min: i.min, max: i.max, step: 'any' }}
              onChange={(e) => setValues({ ...values, [i.key]: e.target.value })} />
          </Field>
        ))}
      </div>
      {d.editable && <div className="row" style={{ marginTop: 12 }}>
        <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy || !changed.length}
          onClick={() => run(() => put(path, Object.fromEntries(changed.map((i) => [i.key, values[i.key]]))), 'Settings saved')}>Save</Button>
        <Button className="btn" disabled={busy || !changed.length} onClick={() => reload()}>Discard</Button>
      </div>}
    </Panel>
  );
}

interface Category { label: string; sub: string; icon: string; to?: string; href?: string; need: string | string[] | null }
// to: a page of this app; href: a page of another app (ERP, CPS, server console)
const CATEGORIES: Category[] = [
  { label: 'General', sub: 'Farm name, working day and planning defaults (below)', icon: 'settings', need: null },
  { label: 'User & Access', sub: 'Users, roles and permissions', icon: 'users', href: '/erp/am', need: 'erp_am' },
  { label: 'Master Data', sub: 'Crops, varieties and process norms', icon: 'list', href: '/erp/planning?tab=crops', need: ['erp_pl', 'erp_pl_approve'] },
  { label: 'Production Settings', sub: 'Plans, work orders and variety layout', icon: 'sprout', to: '/mes/production', need: ['annual', 'monthly', 'fifteen', 'five', 'orders', 'layout'] },
  { label: 'Irrigation Settings', sub: 'Pumps, valves and schedules', icon: 'droplet', to: '/mes/irrigation?tab=system', need: 'irrigation' },
  { label: 'Power Settings', sub: 'Stations, loads and capacity', icon: 'gauge', to: '/mes/power?tab=system', need: 'power_system' },
  { label: 'Land & Map Settings', sub: 'Fields and boundaries (GeoJSON)', icon: 'map', to: '/mes/map', need: 'home' },
  { label: 'Quality Settings', sub: 'Inspections, growth and pest checks', icon: 'badge', to: '/mes/quality', need: ['growth', 'pest', 'fulfilment'] },
  { label: 'Alerts & Notifications', sub: 'Sensor alarms and thresholds', icon: 'bell', href: '/cps/sensors', need: 'cps' },
  { label: 'Data & Maintenance', sub: 'Backup, restore and database', icon: 'history', href: '/server/backup', need: ['backup', 'restore'] }
];

const ACTIONS: Category[] = [
  { label: 'Back up data', sub: 'Server console', icon: 'box', href: '/server/backup', need: 'backup' },
  { label: 'Restore data', sub: 'Server console', icon: 'history', href: '/server/backup', need: 'restore' },
  { label: 'Export reports', sub: 'CSV of every MES report', icon: 'chart', to: '/mes/reports', need: ['fulfilment', 'orders', 'diary'] },
  { label: 'Ratification requests', sub: 'Edits of ratified records', icon: 'check', to: '/mes/edit-requests', need: null },
  { label: 'System information', sub: 'Services, database and devices', icon: 'info', href: '/server', need: 'system' }
];

function Card({ c, className }: { c: Category; className: string }) {
  const body = <><span className="sc-ico"><Icon name={c.icon} size={20} /></span><span className="sc-txt"><b>{c.label}</b><small>{c.sub}</small></span></>;
  if (c.to) return <Link to={c.to} className={className}>{body}</Link>;
  if (c.href) return <a href={c.href} className={className}>{body}</a>;
  return <div className={className + ' on'}>{body}</div>;
}

interface StatusView { time: string; items: Array<{ key: string; label: string; status: 'ok' | 'warning' | 'error'; detail: string }> }

function SystemStatus() {
  const [s] = useApi<StatusView>('/mes/status');
  return (
    <Panel title="System status" className="erp-card">
      {!s ? <Loading /> : (
        <ul className="mes-status">
          {s.items.map((i) => (
            <li key={i.key}><i className={'dot ' + i.status} aria-label={i.status} /><span>{i.label}</span><b title={i.detail}>{i.detail}</b></li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export default function SettingsPage({ user }: { user: any }) {
  const may = (c: Category) => c.need === null || allowed(user, c.need);
  return (
    <div>
      <PageTitle>Settings</PageTitle>
      <div className="mes-setcards">{CATEGORIES.filter(may).map((c) => <Card key={c.label} c={c} className="mes-setcard" />)}</div>
      <div className="erp-row">
        <SettingsForm path="/mes/settings" title="General settings" className="erp-card span2" />
        <div className="mes-stack">
          <SystemStatus />
          <Panel title="Quick actions" className="erp-card">
            <div className="mes-actions">{ACTIONS.filter(may).map((c) => <Card key={c.label} c={c} className="mes-action" />)}</div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
