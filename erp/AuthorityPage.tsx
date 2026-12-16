// ERP authority management (SRS 3.1, AM-001 .. AM-012): organisations, users, roles, the permission matrix,
// user activity and security settings.
import React, { ReactElement, useEffect, useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import TextField from '@mui/material/TextField';
import { api, del, post, put } from '../server/frontend/src/api';
import { DataTable, Loading, Modal, Option, PageTitle, Panel, StatusPill, Tabs, notify, notifyError } from '../server/frontend/src/components/ui';
import { Choice, Field, Kpi, NumInput, TextInput, dt, orgOptions, useApi, useQueryParam } from '../server/frontend/src/components/common';
import { AreaKpis } from './AreaOverview';

type Row = Record<string, any>;
interface Menu { key: string; label: string; system: string }
interface Org extends Row { id: number; parent_id: number | null; name: string }
interface Role extends Row { id: number; name: string; status: string; permissions: string[] }
interface User extends Row { id: number; roles: Role[]; direct_permissions: string[]; version: number }

const ORG_TYPES = ['farm', 'department', 'division', 'unit', 'workteam'].map((t) => ({ value: t, label: t }));
const LEVELS = [{ value: 'admin', label: 'admin (full access)' }, { value: 'manager', label: 'manager' },
  { value: 'operator', label: 'operator' }, { value: 'farmer', label: 'farmer' }];
const SYS_LABEL: Record<string, string> = { SYS: 'Shared', ERP: 'ERP', MES: 'MES', CPS: 'CPS' };

function groupMenus(menus: Menu[]): Array<{ system: string; items: Menu[] }> {
  const g: Record<string, Menu[]> = {};
  menus.forEach((m) => { (g[m.system] = g[m.system] || []).push(m); });
  return Object.keys(g).map((k) => ({ system: k, items: g[k] }));
}

function PermPicker({ menus, value, onChange, locked }: {
  menus: Menu[]; value: string[]; onChange: (v: string[]) => void; locked?: string[];
}): ReactElement {
  const toggle = (k: string) => onChange(value.indexOf(k) >= 0 ? value.filter((x) => x !== k) : value.concat(k));
  return <>{groupMenus(menus).map((g) => (
    <div className="perm-group" key={g.system}>
      <h4>{SYS_LABEL[g.system] || g.system}</h4>
      <div className="perm-list">
        {g.items.map((m) => (
          <FormControlLabel key={m.key} title={m.key} label={m.label} control={
            <Checkbox size="small" checked={value.indexOf(m.key) >= 0 || (locked || []).indexOf(m.key) >= 0}
              disabled={(locked || []).indexOf(m.key) >= 0} onChange={() => toggle(m.key)} />} />
        ))}
      </div>
    </div>
  ))}</>;
}

// ---------------------------------------------------------------- organisations (AM-001, AM-002)
function OrgTree({ orgs, selected, onSelect }: { orgs: Org[]; selected: number | null | undefined; onSelect: (id: number) => void }): ReactElement {
  const byParent: Record<number, Org[]> = {};
  orgs.forEach((o) => { (byParent[o.parent_id || 0] = byParent[o.parent_id || 0] || []).push(o); });
  const render = (pid: number): ReactElement[] => (byParent[pid] || []).map((o) => (
    <li key={o.id}>
      <button className={selected === o.id ? 'on' : ''} onClick={() => onSelect(o.id)}>
        <span>{o.name}</span>{o.status !== 'active' && <StatusPill status="inactive" />}
        <span className="meta">{o.code} · {o.members}</span>
      </button>
      {byParent[o.id] && <ul>{render(o.id)}</ul>}
    </li>
  ));
  return <ul className="tree">{render(0)}</ul>;
}

function Organisations({ users }: { users: User[] | null | undefined }): ReactElement {
  const [orgs, reload] = useApi<Org[]>('/erp/am/orgs');
  const [sel, setSel] = useQueryParam('org', '');
  const [f, setF] = useState<Row | null>(null);
  const current = orgs && orgs.find((o) => String(o.id) === String(sel));
  useEffect(() => { if (current) setF({ ...current }); }, [current]);
  // open on the top organization, as the information form shows one
  useEffect(() => { if (orgs && orgs.length && !sel && !f) setSel(String(orgs[0].id)); }, [orgs, sel, f, setSel]);
  if (!orgs) return <Loading />;
  const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  const startNew = () => { setSel(''); setF({ code: '', name: '', parent_id: current ? current.id : orgs[0].id, org_type: 'unit', status: 'active', sort_order: 0 }); };
  async function save() {
    if (!f) return;
    try {
      const body = { ...f, parent_id: f.parent_id || null, manager_id: f.manager_id || null };
      if (f.id) await put('/erp/am/orgs/' + f.id, body);
      else { const r = await post<{ id: number }>('/erp/am/orgs', body); setSel(String(r.id)); }
      notify('Organisation saved'); reload();
    } catch (e) { notifyError(e); }
  }
  async function remove() {
    if (!f) return;
    if (!window.confirm('Delete ' + f.name + '?')) return;
    try { await del('/erp/am/orgs/' + f.id); notify('Organisation deleted'); setSel(''); setF(null); reload(); } catch (e) { notifyError(e); }
  }
  const members = f && f.id ? (users || []).filter((u) => u.department_id === f.id) : [];
  return (
    <div className="grid g-side">
      <Panel title={`Organization structure (${orgs.length})`} extra={<Button className="btn btn-primary" variant="contained" color="primary" onClick={startNew}>+ New</Button>}>
        <OrgTree orgs={orgs} selected={current ? current.id : null} onSelect={(id) => setSel(String(id))} />
        <div className="small muted" style={{ marginTop: 8 }}>Code · members. Three levels: farm, division or department, work team.</div>
      </Panel>
      <div className="stack">
        {!f && <div className="info-box">Select an organisation in the tree, or add a new one.</div>}
        {f && (
          <Panel title="Organization Information" extra={f.id ? <span className="small muted">{f.name} · level {f.level} · {f.fields} fields · {f.area_ha} ha</span> : <span className="small muted">new organization</span>}>
            <div className="org-form">
            <figure className="org-photo"><img src="/images/farm-aerial-small.jpg?v=20261214" alt="Bird's-eye view of the farm" /><figcaption>{f.id ? f.name : 'New organization'}</figcaption></figure>
            <div className="form-grid">
              <Field label="Code"><TextInput value={f.code} onChange={(v) => set('code', v)} /></Field>
              <Field label="Name"><TextInput value={f.name} onChange={(v) => set('name', v)} /></Field>
              <Field label="Type"><Choice value={f.org_type} onChange={(v) => set('org_type', v)} options={ORG_TYPES} /></Field>
              <Field label="Parent"><Choice value={f.parent_id} onChange={(v) => set('parent_id', v ? Number(v) : null)} options={orgOptions(orgs, '(top level)')} /></Field>
              <Field label="Head"><Choice value={f.manager_id} onChange={(v) => set('manager_id', v ? Number(v) : null)}
                options={([{ value: '', label: '-' }] as Option[]).concat((users || []).filter((u) => u.active && u.approved).map((u) => ({ value: u.id, label: u.full_name + ' (' + u.username + ')' })))} /></Field>
              <Field label="Status"><Choice value={f.status} onChange={(v) => set('status', v)} options={[{ value: 'active', label: 'active' }, { value: 'inactive', label: 'inactive' }]} /></Field>
              <Field label="Order"><NumInput value={f.sort_order} onChange={(v) => set('sort_order', v)} /></Field>
              <Field label="Crop (production units)"><Choice value={f.crop} onChange={(v) => set('crop', v || null)}
                options={[{ value: '', label: '-' }, { value: 'rice', label: 'rice' }, { value: 'wheat', label: 'wheat' }]} /></Field>
              <Field label="Notes" wide><TextInput value={f.notes} onChange={(v) => set('notes', v)} /></Field>
            </div>
            </div>
            <div className="actions">
              <Button className="btn" onClick={startNew}>+ Add</Button>
              {f.id && <Button className="btn btn-danger" color="error" onClick={remove}>Delete</Button>}
              <Button className="btn btn-primary" variant="contained" color="primary" onClick={save}>{f.id ? 'Save changes' : 'Add organization'}</Button>
            </div>
          </Panel>
        )}
        {f && f.id && (
          <Panel title={`Members (${members.length})`}>
            <DataTable rows={members} rowKey={(u: Row) => u.id} maxHeight={300} columns={[
              { key: 'employee_no', label: 'Emp. no' }, { key: 'full_name', label: 'Name' }, { key: 'username', label: 'User' },
              { key: 'roles', label: 'Roles', render: (u: Row) => u.roles.map((r: Role) => r.name).join(', ') },
              { key: 'active', label: 'Status', render: (u: Row) => <StatusPill status={!u.approved ? 'pending' : u.active ? 'active' : 'inactive'} /> }]} />
          </Panel>
        )}
        <Panel title="Organization List">
          <DataTable rows={orgs} rowKey={(o: Row) => o.id} maxHeight={320} onRowClick={(o: Row) => setSel(String(o.id))} selectedKey={current ? current.id : undefined} columns={[
            { key: 'code', label: 'Code' }, { key: 'name', label: 'Name', render: (o: Row) => <span style={{ paddingLeft: (o.level - 1) * 16 }}>{o.name}</span> },
            { key: 'org_type', label: 'Type' }, { key: 'parent_name', label: 'Parent' }, { key: 'manager_name', label: 'Head' },
            { key: 'members', label: 'Members', align: 'right' }, { key: 'area_ha', label: 'Land ha', align: 'right' },
            { key: 'status', label: 'Status', render: (o: Row) => <StatusPill status={o.status} /> }]} />
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- users (AM-003, AM-006, AM-009)
function UserEditor({ user, orgs, roles, menus, onClose, onSaved }: {
  user: Row; orgs: Org[]; roles: Role[]; menus: Menu[]; onClose: () => void; onSaved: () => void;
}): ReactElement {
  const isNew = !user.id;
  const [f, setF] = useState<Row>({ ...user, role_ids: (user.roles || []).map((r: Role) => r.id), direct_permissions: user.direct_permissions || [], password: '' });
  const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  const fromRoles = useMemo(() => {
    const keys: Record<string, boolean> = {};
    roles.filter((r) => f.role_ids.indexOf(r.id) >= 0 && r.status === 'active').forEach((r) => r.permissions.forEach((k) => { keys[k] = true; }));
    return Object.keys(keys);
  }, [roles, f.role_ids]);
  const toggleRole = (id: number) => set('role_ids', f.role_ids.indexOf(id) >= 0 ? f.role_ids.filter((x: number) => x !== id) : f.role_ids.concat(id));
  async function save() {
    try {
      if (isNew) await post('/erp/am/users', f); else await put('/erp/am/users/' + f.id, f);
      if (!isNew && f.password) await post('/erp/am/users/' + f.id + '/password', { password: f.password });
      notify('User saved'); onSaved();
    } catch (e) { notifyError(e); }
  }
  return (
    <Modal wide title={isNew ? 'New user' : f.full_name + ' (' + f.username + ')'} onClose={onClose}
      footer={<><Button className="btn" onClick={onClose}>Cancel</Button><Button className="btn btn-primary" variant="contained" color="primary" onClick={save}>Save</Button></>}>
      <div className="form-grid">
        <Field label="User name"><TextInput value={f.username} disabled={!isNew} onChange={(v) => set('username', v)} /></Field>
        <Field label="Full name"><TextInput value={f.full_name} onChange={(v) => set('full_name', v)} /></Field>
        <Field label="Employee no"><TextInput value={f.employee_no} onChange={(v) => set('employee_no', v)} /></Field>
        <Field label="Organisation"><Choice value={f.department_id} onChange={(v) => set('department_id', Number(v))} options={orgOptions(orgs)} /></Field>
        <Field label="Authority level"><Choice value={f.role} onChange={(v) => set('role', v)} options={LEVELS} /></Field>
        <Field label="Phone"><TextInput value={f.phone} onChange={(v) => set('phone', v)} /></Field>
        <Field label="E-mail"><TextInput value={f.email} onChange={(v) => set('email', v)} /></Field>
        <Field label={isNew ? 'Password' : 'New password'} hint={isNew ? null : 'leave empty to keep'}>
          <TextField size="small" fullWidth type="password" value={f.password} onChange={(e) => set('password', e.target.value)} />
        </Field>
      </div>
      <h4 style={{ margin: '14px 0 6px' }}>Roles</h4>
      <div className="perm-list">
        {roles.map((r) => (
          <FormControlLabel key={r.id} control={<Checkbox size="small" checked={f.role_ids.indexOf(r.id) >= 0} onChange={() => toggleRole(r.id)} />}
            label={<>{r.name}{r.status !== 'active' && <span className="small muted"> (inactive)</span>}</>} />
        ))}
      </div>
      <h4 style={{ margin: '14px 0 6px' }}>Direct permissions <span className="small muted">(greyed: already given by a role)</span></h4>
      <PermPicker menus={menus} value={f.direct_permissions} locked={fromRoles} onChange={(v) => set('direct_permissions', v)} />
    </Modal>
  );
}

function Users({ users, reload, orgs, roles, menus, me }: {
  users: User[] | null | undefined; reload: () => void; orgs: Org[] | null | undefined; roles: Role[] | null | undefined; menus: Menu[]; me: Row;
}): ReactElement {
  const [edit, setEdit] = useState<Row | null>(null);
  const [q, setQ] = useState('');
  const [org, setOrg] = useState('');
  const [state, setState] = useState('');
  if (!users || !orgs || !roles) return <Loading />;
  const rows = users.filter((u) => (!q || (u.full_name + ' ' + u.username + ' ' + (u.employee_no || '')).toLowerCase().indexOf(q.toLowerCase()) >= 0) &&
    (!org || String(u.department_id) === org) &&
    (!state || (state === 'pending' ? !u.approved : state === 'inactive' ? !u.active : u.active && u.approved)));
  async function setActive(u: Row, active: boolean) {
    let reason: string | null = null;
    if (!active) { reason = window.prompt('Reason for deactivating ' + u.username + ':'); if (reason === null) return; }
    try { await post('/erp/am/users/' + u.id + '/active', { active, reason }); notify(active ? 'Account activated' : 'Account deactivated'); reload(); } catch (e) { notifyError(e); }
  }
  async function approve(u: Row) { try { await post('/erp/am/users/' + u.id + '/approve'); notify('Registration approved'); reload(); } catch (e) { notifyError(e); } }
  return (
    <Panel title={`Users (${rows.length} of ${users.length})`} extra={
      <>
        <TextField size="small" type="text" placeholder="Search name, user, emp. no" value={q} onChange={(e) => setQ(e.target.value)} />
        <Choice value={org} onChange={setOrg} options={orgOptions(orgs, 'All organisations')} />
        <Choice value={state} onChange={setState} options={[{ value: '', label: 'Any status' }, { value: 'active', label: 'Active' },
          { value: 'pending', label: 'Waiting for approval' }, { value: 'inactive', label: 'Deactivated' }]} />
        <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setEdit({ username: '', full_name: '', department_id: orgs[0].id, role: 'operator', roles: [], direct_permissions: [] })}>+ New user</Button>
      </>}>
      <DataTable rows={rows} rowKey={(u: Row) => u.id} maxHeight={560} columns={[
        { key: 'employee_no', label: 'Emp. no' }, { key: 'full_name', label: 'Name' }, { key: 'username', label: 'User' },
        { key: 'department_name', label: 'Organisation' }, { key: 'role', label: 'Level' },
        { key: 'roles', label: 'Roles', render: (u: Row) => <div className="chips">{u.roles.map((r: Role) => <span className="chip" key={r.id}>{r.name}</span>)}
          {u.direct_permissions.length > 0 && <span className="chip" title={u.direct_permissions.join(', ')}>+{u.direct_permissions.length} direct</span>}</div> },
        { key: 'last_login_at', label: 'Last login', render: (u: Row) => dt(u.last_login_at) },
        { key: 'status', label: 'Status', render: (u: Row) => <span title={u.deactivated_reason || ''}><StatusPill status={!u.approved ? 'pending' : u.active ? 'active' : 'inactive'} /></span> },
        { key: 'a', label: '', render: (u: Row) => (
          <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
            <Button className="btn" onClick={() => setEdit(u)}>Edit</Button>
            {!u.approved && <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => approve(u)}>Approve</Button>}
            {u.id !== me.id && (u.active ? <Button className="btn btn-danger" color="error" onClick={() => setActive(u, false)}>Deactivate</Button>
              : <Button className="btn" onClick={() => setActive(u, true)}>Activate</Button>)}
          </div>) }]} />
      {edit && <UserEditor user={edit} orgs={orgs} roles={roles} menus={menus} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </Panel>
  );
}

// ---------------------------------------------------------------- roles and the permission matrix (AM-004, AM-005, AM-010)
function Roles({ roles, reload, menus }: { roles: Role[] | null | undefined; reload: () => void; menus: Menu[] }): ReactElement {
  const [sel, setSel] = useState<number | null>(null);
  const [f, setF] = useState<Row | null>(null);
  useEffect(() => { if (roles && sel) { const r = roles.find((x) => x.id === sel); if (r) setF({ ...r }); } }, [roles, sel]);
  if (!roles) return <Loading />;
  const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  async function save() {
    if (!f) return;
    try {
      if (f.id) await put('/erp/am/roles/' + f.id, f);
      else { const r = await post<{ id: number }>('/erp/am/roles', f); setSel(r.id); }
      notify('Role saved'); reload();
    } catch (e) { notifyError(e); }
  }
  async function remove() {
    if (!f) return;
    if (!window.confirm('Delete role ' + f.name + '?')) return;
    try { await del('/erp/am/roles/' + f.id); notify('Role deleted'); setSel(null); setF(null); reload(); } catch (e) { notifyError(e); }
  }
  return (
    <div className="grid g-side">
      <Panel title={`Roles (${roles.length})`} extra={<Button className="btn btn-primary" variant="contained" color="primary" onClick={() => { setSel(null); setF({ code: '', name: '', description: '', status: 'active', permissions: [] }); }}>+ New</Button>}>
        <DataTable rows={roles} rowKey={(r: Row) => r.id} selectedKey={sel === null ? undefined : sel} onRowClick={(r: Row) => setSel(r.id)} columns={[
          { key: 'name', label: 'Role' }, { key: 'users', label: 'Users', align: 'right' },
          { key: 'permissions', label: 'Menus', align: 'right', render: (r: Row) => r.permissions.length },
          { key: 'status', label: '', render: (r: Row) => <StatusPill status={r.status} /> }]} />
      </Panel>
      {f ? (
        <Panel title={f.id ? f.name : 'New role'} extra={f.builtin ? <span className="small muted">Shipped with the system: the code is fixed</span> : null}>
          <div className="form-grid">
            <Field label="Code"><TextInput value={f.code} disabled={!!f.builtin} onChange={(v) => set('code', v.toUpperCase())} /></Field>
            <Field label="Name"><TextInput value={f.name} onChange={(v) => set('name', v)} /></Field>
            <Field label="Status"><Choice value={f.status} onChange={(v) => set('status', v)} options={[{ value: 'active', label: 'active' }, { value: 'inactive', label: 'inactive' }]} /></Field>
            <Field label="Description" wide><TextInput value={f.description} onChange={(v) => set('description', v)} /></Field>
          </div>
          <h4 style={{ margin: '14px 0 6px' }}>Menu permissions</h4>
          <PermPicker menus={menus} value={f.permissions} onChange={(v) => set('permissions', v)} />
          <div className="actions">
            {f.id && !f.builtin && <Button className="btn btn-danger" color="error" onClick={remove}>Delete</Button>}
            <Button className="btn btn-primary" variant="contained" color="primary" onClick={save}>Save</Button>
          </div>
        </Panel>
      ) : <div className="info-box">Select a role to see and change its permissions.</div>}
    </div>
  );
}

function Matrix({ roles, reload, menus }: { roles: Role[] | null | undefined; reload: () => void; menus: Menu[] }): ReactElement {
  if (!roles) return <Loading />;
  async function toggle(r: Role, key: string) {
    const has = r.permissions.indexOf(key) >= 0;
    try { await put('/erp/am/roles/' + r.id, { permissions: has ? r.permissions.filter((k) => k !== key) : r.permissions.concat(key) }); reload(); } catch (e) { notifyError(e); }
  }
  return (
    <Panel title="Permission matrix" extra={<span className="small muted">Click a cell to grant or withdraw a menu for a role. Users also keep their direct grants.</span>}>
      <div className="table-wrap" style={{ maxHeight: 640 }}>
        <table className="table matrix">
          <thead><tr><th>System</th><th>Menu</th>{roles.map((r) => <th key={r.id} style={{ textAlign: 'center' }} title={r.description}>{r.name}</th>)}</tr></thead>
          <tbody>
            {menus.map((m) => (
              <tr key={m.key}>
                <td className="muted">{SYS_LABEL[m.system] || m.system}</td><td>{m.label}</td>
                {roles.map((r) => {
                  const on = r.permissions.indexOf(m.key) >= 0;
                  return <td key={r.id} className={'mx' + (on ? ' on' : '')} onClick={() => toggle(r, m.key)}>{on ? '✓' : '·'}</td>;
                })}
              </tr>
            ))}
            <tr><td /><td className="muted">Users with the role</td>{roles.map((r) => <td key={r.id} style={{ textAlign: 'center' }}>{r.users}</td>)}</tr>
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- user-role assignment (AM-006)
function Assignment({ users, roles, reload }: { users: User[] | null | undefined; roles: Role[] | null | undefined; reload: () => void }): ReactElement {
  const [q, setQ] = useState('');
  if (!users || !roles) return <Loading />;
  const active = roles.filter((r) => r.status === 'active');
  const shown = users.filter((u) => u.active && (!q || (u.full_name + ' ' + u.username + ' ' + (u.department_name || '')).toLowerCase().indexOf(q.toLowerCase()) >= 0));
  async function toggle(u: User, r: Role) {
    const ids = u.roles.map((x) => x.id);
    const next = ids.indexOf(r.id) >= 0 ? ids.filter((x) => x !== r.id) : ids.concat(r.id);
    try { await put('/erp/am/users/' + u.id, { role_ids: next, version: u.version }); notify((ids.indexOf(r.id) >= 0 ? 'Removed ' : 'Assigned ') + r.name + (ids.indexOf(r.id) >= 0 ? ' from ' : ' to ') + u.full_name); reload(); } catch (e) { notifyError(e); }
  }
  return (
    <Panel title={'User-role assignment (' + shown.length + ' users)'} extra={<TextField size="small" type="text" placeholder="Find a user or organization" value={q} onChange={(e) => setQ(e.target.value)} />}>
      <div className="small muted" style={{ marginBottom: 8 }}>Click a cell to assign a role to a user or take it away. A user has the permissions of every role assigned.</div>
      <div className="table-wrap" style={{ maxHeight: 620 }}>
        <table className="table matrix">
          <thead><tr><th>User</th><th>Organization</th>{active.map((r) => <th key={r.id} style={{ textAlign: 'center' }} title={r.description}>{r.name}</th>)}</tr></thead>
          <tbody>
            {shown.map((u) => (
              <tr key={u.id}>
                <td><b>{u.full_name}</b> <span className="muted small">{u.username}</span></td><td className="muted">{u.department_name || '-'}</td>
                {active.map((r) => {
                  const on = u.roles.some((x) => x.id === r.id);
                  return <td key={r.id} className={'mx' + (on ? ' on' : '')} onClick={() => toggle(u, r)} title={(on ? 'Remove ' : 'Assign ') + r.name}>{on ? '✓' : '·'}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- activity (AM-007, AM-008)
function Activity({ users }: { users: User[] | null | undefined }): ReactElement {
  const [uid, setUid] = useQueryParam('user', '');
  const [data] = useApi<Row>(uid ? '/erp/am/users/' + uid + '/activity' : null);
  if (!users) return <Loading />;
  const u = users.find((x) => String(x.id) === String(uid));
  return (
    <div className="stack">
      <div className="row">
        <Field label="User"><Choice value={uid} onChange={setUid} options={([{ value: '', label: 'Choose a user...' }] as Option[]).concat(users.map((x) => ({ value: x.id, label: x.full_name + ' (' + x.username + ')' })))} /></Field>
        {u && <span className="small muted">{u.department_name} · last login {dt(u.last_login_at)}</span>}
      </div>
      {data && (
        <>
          <div className="kpi-row">
            {['ERP', 'MES', 'CPS', 'SYS'].map((s) => {
              const r = data.last_30_days.find((x: Row) => x.system_code === s);
              return <Kpi key={s} label={s + ' changes, 30 days'} value={r ? r.n : 0} />;
            })}
            <Kpi label="Failed logins (last 50)" value={data.logins.filter((l: Row) => !l.success).length} tone={data.logins.some((l: Row) => !l.success) ? 'bad' : null} />
          </div>
          <div className="grid g2">
            <Panel title="Changes made (latest 100)">
              <DataTable rows={data.actions} rowKey={(a: Row) => a.id} maxHeight={480} empty="No changes recorded" columns={[
                { key: 'occurred_at', label: 'Time', render: (a: Row) => dt(a.occurred_at) }, { key: 'system_code', label: 'System' },
                { key: 'action', label: 'Action' }, { key: 'path', label: 'Path', render: (a: Row) => <span className="small">{a.path}</span> },
                { key: 'status_code', label: 'Result', align: 'right' }]} />
            </Panel>
            <Panel title="Login history">
              <DataTable rows={data.logins} rowKey={(l: Row) => l.id} maxHeight={480} empty="No logins" columns={[
                { key: 'occurred_at', label: 'Time', render: (l: Row) => dt(l.occurred_at) },
                { key: 'success', label: 'Result', render: (l: Row) => <StatusPill status={l.success ? 'approved' : 'rejected'} /> },
                { key: 'reason', label: 'Reason' }, { key: 'ip', label: 'Address' }]} />
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- security settings (AM-011, AM-012)
function Security({ me }: { me: Row }): ReactElement {
  const [s, reload] = useApi<Row>('/erp/am/security');
  const [f, setF] = useState<Row | null>(null);
  useEffect(() => { if (s) setF({ ...s }); }, [s]);
  if (!f) return <Loading />;
  const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  async function save() { try { await put('/erp/am/security', f); notify('Security settings saved'); reload(); } catch (e) { notifyError(e); } }
  return (
    <Panel title="Security settings" style={{ maxWidth: 720 }}>
      <div className="form-grid">
        <Field label="Failed logins before lockout" hint="3 - 20"><NumInput value={f.maxFailedLogins} onChange={(v) => set('maxFailedLogins', v)} /></Field>
        <Field label="Lockout duration (minutes)" hint="1 - 1440"><NumInput value={f.lockoutMinutes} onChange={(v) => set('lockoutMinutes', v)} /></Field>
        <Field label="Session length (hours)" hint="1 - 72; applies to new logins"><NumInput value={f.sessionHours} onChange={(v) => set('sessionHours', v)} /></Field>
        <Field label="Minimum password length" hint="4 - 32"><NumInput value={f.passwordMinLength} onChange={(v) => set('passwordMinLength', v)} /></Field>
      </div>
      <div className="actions">
        {me.role === 'admin' ? <Button className="btn btn-primary" variant="contained" color="primary" onClick={save}>Save</Button> : <span className="small muted">Only an administrator can change these settings.</span>}
      </div>
    </Panel>
  );
}

export default function AuthorityPage({ user }: { user: Row }): ReactElement {
  const [tab, setTab] = useQueryParam('tab', 'orgs');
  const [overview, reloadOverview] = useApi<Row>('/erp/am/overview');
  const [users, reloadUsers] = useApi<User[]>('/erp/am/users');
  const [orgs] = useApi<Org[]>('/erp/am/orgs');
  const [roles, reloadRoles] = useApi<Role[]>('/erp/am/roles');
  const [menus, setMenus] = useState<Menu[]>([]);
  useEffect(() => { api<Menu[]>('/erp/am/menus').then(setMenus).catch(notifyError); }, []);
  const reloadAll = () => { reloadUsers(); reloadOverview(); reloadRoles(); };
  return (
    <div>
      <PageTitle>Authority management</PageTitle>
      <AreaKpis area="am" />
      <Tabs tabs={[{ key: 'orgs', label: 'Organizations' }, { key: 'users', label: 'Users', badge: overview && overview.users.pending },
        { key: 'roles', label: 'Roles' }, { key: 'matrix', label: 'Permissions' }, { key: 'assign', label: 'User-Role Assignment' },
        { key: 'activity', label: 'Audit Log' }, { key: 'security', label: 'Security Settings' }]} active={tab} onChange={setTab} />
      {tab === 'orgs' && <Organisations users={users} />}
      {tab === 'users' && <Users users={users} reload={reloadAll} orgs={orgs} roles={roles} menus={menus} me={user} />}
      {tab === 'roles' && <Roles roles={roles} reload={reloadRoles} menus={menus} />}
      {tab === 'matrix' && <Matrix roles={roles} reload={reloadRoles} menus={menus} />}
      {tab === 'assign' && <Assignment users={users} roles={roles} reload={reloadAll} />}
      {tab === 'activity' && <Activity users={users} />}
      {tab === 'security' && <Security me={user} />}
    </div>
  );
}
