// Security & users (server console mock-up "Security & Users"): the sign-in policy, users and open sessions, failed
// sign-ins and locked accounts, and the permission matrix of the roles. Users, roles and the policy are changed in ERP
// authority management. Permission: system.
import React, { useState } from 'react';
import Button from '@mui/material/Button';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import { Link } from 'react-router-dom';
import { DataTable, Loading, PageTitle, Panel, StatusPill, Tabs } from '../components/ui';
import { Kpi, useApi } from '../components/common';
import { SecurityRole, SecurityView } from './types';

const has = (r: SecurityRole, key: string): boolean => r.permissions[0] === '*' || r.permissions.indexOf(key) >= 0;

function Matrix({ d }: { d: SecurityView }) {
  const systems = Array.from(new Set(d.menus.map((m) => m.system)));
  const [sys, setSys] = useState(systems[0] || 'SYS');
  const roles = d.roles.filter((r) => r.status !== 'inactive');
  const menus = d.menus.filter((m) => m.system === sys);
  return (
    <>
      <Tabs small tabs={systems.map((s) => ({ key: s, label: s, badge: d.menus.filter((m) => m.system === s).length }))} active={sys} onChange={setSys} />
      <div style={{ overflowX: 'auto' }}>
        <table className="table matrix">
          <thead><tr><th>Function</th>{roles.map((r) => <th key={r.id} title={r.name + ' · ' + r.users + ' users'} className="vert"><span>{r.code}</span></th>)}</tr></thead>
          <tbody>
            {menus.map((m) => (
              <tr key={m.key}><td title={m.key}>{m.label}</td>
                {roles.map((r) => <td key={r.id} style={{ textAlign: 'center' }}>{has(r, m.key) ? <span className="text-good" aria-label="granted">●</span> : <span className="muted" aria-label="not granted">·</span>}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">ADMIN has every function. Change grants in <Link to="/erp/am?tab=roles">authority management</Link>.</p>
    </>
  );
}

export default function SecurityPage() {
  const [d] = useApi<SecurityView>('/system/security');
  if (!d) return <div><PageTitle>Security & users</PageTitle><Loading /></div>;
  const locked = d.failures.filter((f) => f.locked).length;
  return (
    <div>
      <PageTitle right={<Button className="btn" component={Link} to="/erp/am">Manage users and roles</Button>}>Security & users</PageTitle>
      <div className="kpi-row">
        <Kpi label="Active users" value={d.users.active} sub={d.users.total + ' accounts · ' + d.users.recent + ' signed in within 30 days'} />
        <Kpi label="Awaiting approval" value={d.users.unapproved} tone={d.users.unapproved ? 'bad' : 'good'} />
        <Kpi label="Open sessions (est.)" value={d.sessions.length} sub={'signed in within ' + d.policy.sessionHours + ' h'} />
        <Kpi label="Sign-ins (24 h)" value={d.logins_24h.ok} sub={d.logins_24h.failed + ' failed'} tone={d.logins_24h.failed ? 'bad' : 'good'} />
        <Kpi label="Locked accounts" value={locked} tone={locked ? 'bad' : 'good'} />
      </div>
      <div className="grid g3">
        <Panel title="Sign-in policy">
          <Table className="table" size="small"><TableBody>
            <TableRow><TableCell>Session lifetime</TableCell><TableCell style={{ textAlign: 'right' }}>{d.policy.sessionHours} h</TableCell></TableRow>
            <TableRow><TableCell>Lock after failed sign-ins</TableCell><TableCell style={{ textAlign: 'right' }}>{d.policy.maxFailedLogins}</TableCell></TableRow>
            <TableRow><TableCell>Lockout</TableCell><TableCell style={{ textAlign: 'right' }}>{d.policy.lockoutMinutes} min</TableCell></TableRow>
            <TableRow><TableCell>Minimum password length</TableCell><TableCell style={{ textAlign: 'right' }}>{d.policy.passwordMinLength}</TableCell></TableRow>
            <TableRow><TableCell>Passwords</TableCell><TableCell style={{ textAlign: 'right' }}>PBKDF2 hashed, salted</TableCell></TableRow>
            <TableRow><TableCell>Tokens</TableCell><TableCell style={{ textAlign: 'right' }}>HMAC-signed, expire</TableCell></TableRow>
          </TableBody></Table>
          <p className="small muted">Change the policy in <Link to="/server/settings">system settings</Link>.</p>
        </Panel>
        <Panel title="Open sessions (estimated)">
          <DataTable rows={d.sessions} rowKey={(s) => s.username} maxHeight={300} empty="Nobody signed in" columns={[
            { key: 'username', label: 'User', render: (s) => <span title={s.full_name}>{s.username}</span> },
            { key: 'role', label: 'Role' },
            { key: 'signed_in', label: 'Signed in', render: (s) => String(s.signed_in).slice(5, 16) },
            { key: 'ip', label: 'Address', render: (s) => s.ip || '-' }]} />
        </Panel>
        <Panel title="Failed sign-ins (7 days)" extra={<Link className="small" to="/server/logins">login history</Link>}>
          <DataTable rows={d.failures} rowKey={(f) => f.username} maxHeight={300} empty="No failed sign-ins" columns={[
            { key: 'username', label: 'User name' },
            { key: 'failures', label: 'Failures', align: 'right' },
            { key: 'last_failure', label: 'Last', render: (f) => String(f.last_failure).slice(5, 16) },
            { key: 'locked', label: '', render: (f) => (f.locked ? <StatusPill status="locked" /> : null) }]} />
        </Panel>
      </div>
      <Panel title="Roles" style={{ marginTop: 12 }}>
        <DataTable rows={d.roles} rowKey={(r) => r.id} columns={[
          { key: 'code', label: 'Code' }, { key: 'name', label: 'Role' }, { key: 'users', label: 'Users', align: 'right' },
          { key: 'permissions', label: 'Functions', align: 'right', render: (r) => (r.permissions[0] === '*' ? 'all' : r.permissions.length) },
          { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status} /> }]} />
      </Panel>
      <Panel title="Permission matrix" style={{ marginTop: 12 }}><Matrix d={d} /></Panel>
    </div>
  );
}
