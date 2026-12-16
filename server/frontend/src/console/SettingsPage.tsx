// System settings (mock-up "System Settings"): general settings (farm name, map scale and georeference), security
// (sign-in policy), backup and maintenance (retention), each panel saved on its own; the database connection and the
// server as read-only information (they are set in the desktop app's settings or the environment and take effect when
// the server restarts); the module settings pages. Readable with the system permission; only an administrator changes
// them (PUT /api/system/settings).
import React, { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import { Link } from 'react-router-dom';
import { put } from '../api';
import { Loading, Panel } from '../components/ui';
import { Field, useApi } from '../components/common';
import { useAction } from '../components/kit';
import { Icon } from '../components/icons';
import { SettingsView } from '../../../../mes/types';
import { ServerOverview } from './screenTypes';
import { SvcPill, lanOf, uptime } from './serverKit';

const GROUPS = [
  { title: 'General Settings', icon: 'settings', keys: ['farm_name', 'meters_per_unit', 'map_origin_lat', 'map_origin_lon'] },
  { title: 'Security Settings', icon: 'shield', keys: ['security.password_min_length', 'security.max_failed_logins', 'security.lockout_minutes', 'security.session_hours'] },
  { title: 'Backup & Maintenance', icon: 'wrench', keys: ['backup.retention_days', 'backup.keep_min'] }
];

function GroupForm({ d, keys, title, icon, onSaved }: { d: SettingsView; keys: string[]; title: string; icon: string; onSaved: () => void }) {
  const items = d.items.filter((i) => keys.indexOf(i.key) >= 0);
  const initial = (): Record<string, string> => Object.fromEntries(items.map((i) => [i.key, i.value === null ? '' : String(i.value)]));
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [run, busy] = useAction(onSaved);
  useEffect(() => { setValues(initial()); }, [d]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = items.filter((i) => (i.value === null ? '' : String(i.value)) !== values[i.key]);
  return (
    <Panel title={<span className="srv-name"><Icon name={icon} size={18} />{title}</span>} className="erp-card">
      <div className="srv-form">
        {items.map((i) => (
          <Field key={i.key} label={i.label} hint={i.type === 'num' ? i.min + ' – ' + i.max : undefined}>
            <TextField type={i.type === 'num' ? 'number' : 'text'} value={values[i.key] || ''} disabled={!d.editable} inputProps={{ min: i.min, max: i.max, step: 'any' }} fullWidth
              onChange={(e) => setValues({ ...values, [i.key]: e.target.value })} />
          </Field>
        ))}
      </div>
      {d.editable && <div className="row srv-save">
        <Button className="btn" disabled={busy || !changed.length} onClick={() => setValues(initial())}>Discard</Button>
        <Button className="btn btn-primary" disabled={busy || !changed.length} onClick={() => run(() => put('/system/settings', Object.fromEntries(changed.map((i) => [i.key, values[i.key]]))), title + ' saved')} variant="contained" color="primary"><Icon name="check" size={14} /> Save settings</Button>
      </div>}
    </Panel>
  );
}

export default function SystemSettingsPage() {
  const [d, reload] = useApi<SettingsView>('/system/settings');
  const [o] = useApi<ServerOverview>('/system/overview');
  if (!d) return <Loading />;
  const lan = o ? lanOf(o.host.lan) : null;
  return (
    <div className="srv-screen">
      {!d.editable && <Alert severity="warning">Read only: only an administrator changes the system settings.</Alert>}
      <div className="erp-row">
        {GROUPS.map((g) => <GroupForm key={g.title} d={d} keys={g.keys} title={g.title} icon={g.icon} onSaved={reload} />)}
      </div>
      <div className="erp-row">
        <Panel title={<span className="srv-name"><Icon name="database" size={18} />Database Settings</span>} className="erp-card">
          {!o ? <Loading /> : <ul className="facts">
            <li><span>Database host</span><b>{o.database.host}</b></li>
            <li><span>Database port</span><b>{o.database.port}</b></li>
            <li><span>Database name</span><b>{o.database.name}</b></li>
            <li><span>DBMS</span><b>{o.database.version || '-'}</b></li>
            <li><span>Connection</span><b><SvcPill status={o.database.ok ? 'running' : 'error'} text={o.database.ok ? 'Connected' : 'Error'} /></b></li>
          </ul>}
          <div className="muted small">Set in the desktop app's settings (or DB_HOST, DB_PORT, DB_NAME); a change takes effect when the server restarts.</div>
        </Panel>
        <Panel title={<span className="srv-name"><Icon name="server" size={18} />Server</span>} className="erp-card">
          {!o ? <Loading /> : <ul className="facts">
            <li><span>Server mode</span><b>Local server (LAN, offline)</b></li>
            <li><span>API and WebSocket port</span><b>{o.host.port}</b></li>
            <li><span>Server address</span><b>{lan ? lan.address : o.host.hostname}</b></li>
            <li><span>Node.js</span><b>{o.process.node}</b></li>
            <li><span>Uptime</span><b>{uptime(o.process.uptime_s)}</b></li>
          </ul>}
          <div className="muted small">The port is set in the desktop app's settings (or APP_PORT).</div>
        </Panel>
        <Panel title={<span className="srv-name"><Icon name="layers" size={18} />Applications</span>} className="erp-card">
          <div className="mes-actions">
            <a className="mes-action" href="/mes/settings"><span className="sc-ico"><Icon name="sprout" size={18} /></span><span className="sc-txt"><b>MES settings</b><small>Working day, planning</small></span></a>
            <a className="mes-action" href="/cps/settings"><span className="sc-ico"><Icon name="activity" size={18} /></span><span className="sc-txt"><b>CPS settings</b><small>Sensor simulator</small></span></a>
            <a className="mes-action" href="/erp/am"><span className="sc-ico"><Icon name="users" size={18} /></span><span className="sc-txt"><b>Users & roles</b><small>ERP authority</small></span></a>
            <Link className="mes-action" to="/server/backup?page=manage&tab=settings"><span className="sc-ico"><Icon name="history" size={18} /></span><span className="sc-txt"><b>Backup storage</b><small>Folders, schedules</small></span></Link>
            <Link className="mes-action" to="/server/acs?page=control&tab=overview"><span className="sc-ico"><Icon name="settings" size={18} /></span><span className="sc-txt"><b>ACS simulator</b><small>Control loop</small></span></Link>
            <Link className="mes-action" to="/server/services"><span className="sc-ico"><Icon name="check" size={18} /></span><span className="sc-txt"><b>System check</b><small>Services status</small></span></Link>
          </div>
        </Panel>
      </div>
    </div>
  );
}
