// Application shell of the four SmartFarm apps (ERP, MES, CPS and the server console, each built on its own - see
// src/index.tsx): top bar with the app's name, clock, real-time notifications and user menu (the server console also
// links to the other apps); green side navigation of the app; breadcrumb. The notification list and the user menu are
// Material UI pop-overs.
import React, { MouseEvent, ReactElement, ReactNode, useEffect, useState } from 'react';
import { Link, NavLink, NavLinkProps, useLocation } from 'react-router-dom';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Popover from '@mui/material/Popover';
import { api } from '../api';
import { useRealtime, useRealtimeStatus } from '../realtime';
import type { AppKey } from '../appTypes';

/** a page of an app's navigation. key: the menu permission (one key, or a list of which any one is enough; null =
 * every signed-in user); icon: icons.tsx; subtitle: the page header's description; title: the page header's title
 * when not the label; hidden: not in the side navigation; group: the menu group (set by the page lists) */
export interface NavLeaf {
  key: string | string[] | null;
  label: string;
  path: string;
  icon?: string;
  subtitle?: string;
  title?: string;
  hidden?: boolean;
  area?: string;
  group?: string;
}
/** a group of pages in the side navigation (server console) */
export interface NavGroup { label: string; children: NavLeaf[] }
export type NavEntry = NavLeaf | NavGroup;
/** one app (system) and its navigation */
export interface ShellSystem { key: string; label: string; path: string; icon: string; title?: string; nav: NavEntry[] }
/** the parts of the signed-in user the shell uses */
export interface ShellUser { username: string; role: string; full_name?: string; department_name?: string; permissions?: string[] | null }

// the MES areas in the order of the MES screens (each area a page with tabs); hidden: not in the side navigation.
// icon: icons.tsx; subtitle: the page header's description.
export const MES_NAV: NavLeaf[] = [
  { key: 'home', label: 'Dashboard', path: '/mes', icon: 'grid',
    subtitle: 'Manufacturing Execution System (Agricultural Production)' },
  { key: ['annual', 'monthly', 'fifteen', 'five', 'orders', 'fulfilment', 'layout', 'weather'], label: 'Production Management', path: '/mes/production', icon: 'sprout',
    subtitle: 'Plan, organize, control and monitor agricultural production from planning to harvest.' },
  { key: ['diary', 'orders'], label: 'Production Daily', path: '/mes/diary', icon: 'calendar',
    subtitle: 'Daily production execution, field activities, progress and actual results.' },
  { key: ['orders', 'fulfilment'], label: 'Farming Process', path: '/mes/process', icon: 'leaf',
    subtitle: 'Manage and monitor the complete crop production process from land preparation to harvest.' },
  { key: 'home', label: 'Farm Map (GeoJSON)', path: '/mes/map', icon: 'map',
    subtitle: 'Geospatial management of farm areas, fields and production using GeoJSON data.' },
  { key: ['orders', 'fulfilment'], label: 'Resource Allocation', path: '/mes/resources', icon: 'users',
    subtitle: 'Plan, allocate and monitor key resources (labor, equipment, materials, water and land) for farming production.' },
  { key: ['power_consumption', 'power_system'], label: 'Power Management', path: '/mes/power', icon: 'gauge',
    subtitle: 'Monitor, control and optimize electrical power for farm production, irrigation, facilities and equipment.' },
  { key: ['growth', 'pest', 'fulfilment'], label: 'Quality Control', path: '/mes/quality', icon: 'badge',
    subtitle: 'Control and assure quality of seeds, land & soil, equipment & materials, production process, and storage & processing, with inspection and certification.' },
  { key: ['equipment', 'machinery_map'], label: 'Equipment Management', path: '/mes/equipment', icon: 'tractor',
    subtitle: 'Register, schedule, operate, maintain and monitor farm equipment and machinery.' },
  { key: 'irrigation', label: 'Irrigation System', path: '/mes/irrigation', icon: 'droplet',
    subtitle: 'Plan, control, and monitor farm irrigation (pumps, valves, pipelines, water usage, and scheduling).' },
  { key: ['irrigation', 'layout', 'fulfilment'], label: 'Land Management', path: '/mes/land', icon: 'layers',
    subtitle: 'Register, map, plan and monitor farm land, field boundaries (GeoJSON), land use, soil status and land productivity.' },
  { key: ['fulfilment', 'orders', 'diary'], label: 'Reports', path: '/mes/reports', icon: 'chart',
    subtitle: 'Generate and analyze MES reports for production, resources, quality, equipment, irrigation, land, and overall farm performance.' },
  { key: ['home', 'fulfilment'], label: 'Settings', path: '/mes/settings', icon: 'settings',
    subtitle: 'Configure system, users, data, devices, and operational parameters for SmartFarm IIMS.' },
  { key: null, label: 'Ratification Requests', path: '/mes/edit-requests', icon: 'check', hidden: true,
    subtitle: 'Requests to change ratified production records, for the approver to accept or refuse.' },
  { key: null, label: 'Field Work (offline)', path: '/mes/field', icon: 'wifi', hidden: true,
    subtitle: 'Your orders, progress, pests, growth surveys and attendance on a phone or tablet, also without a connection; sent when the connection is back.' }
];

// the ERP areas in the order of the ERP screens; hidden: not in the side navigation (the dashboard is the ERP home,
// decision support is opened from the dashboard). icon: icons.tsx; subtitle: the page header's description.
export const ERP_NAV: NavLeaf[] = [
  { key: 'dashboard', label: 'ERP Dashboard', path: '/erp', icon: 'grid', hidden: true,
    subtitle: 'Enterprise resource management and agricultural planning at a glance.' },
  { key: 'erp_am', label: 'Authority Management', path: '/erp/am', icon: 'shield', area: 'am',
    subtitle: 'Organization, users, roles, permissions and system access control.' },
  { key: ['erp_pl', 'erp_pl_approve'], label: 'Project/Planning Management', path: '/erp/planning', icon: 'clipboard', area: 'pl',
    subtitle: 'Agricultural production planning, resource planning and plan implementation control.' },
  { key: 'erp_hr', label: 'Labor Management', path: '/erp/hr', icon: 'users', area: 'hr',
    subtitle: 'Workforce, attendance, allocation, training and performance management.' },
  { key: 'erp_tm', label: 'R&D Management', path: '/erp/tm', icon: 'flask', area: 'tm',
    subtitle: 'Agricultural science and technology research, technology application and innovation management.' },
  { key: 'erp_lm', label: 'Land Management', path: '/erp/land', icon: 'map', area: 'lm',
    subtitle: 'Registration, allocation, utilization and maintenance of agricultural land.' },
  { key: 'erp_wm', label: 'Water Management', path: '/erp/water', icon: 'droplet', area: 'wm',
    subtitle: 'Water resource planning, allocation, utilization, monitoring and maintenance.' },
  { key: 'erp_sfm', label: 'Materials Management', path: '/erp/sfm', icon: 'box', area: 'sfm',
    subtitle: 'Procurement, inventory, storage, issuance and utilization of agricultural materials (seed, fertilizer, pesticide, feed, etc.).' },
  { key: 'erp_fem', label: 'Equipment Management', path: '/erp/equipment', icon: 'tractor', area: 'fem',
    subtitle: 'Registration, allocation, utilization, maintenance and lifecycle management of agricultural equipment and facilities.' },
  { key: 'erp_po', label: 'Production Organization', path: '/erp/production', icon: 'sprout', area: 'po',
    subtitle: 'Organization, scheduling, execution and monitoring of agricultural production (crops, seeds, livestock, fruit, sericulture, etc.).' },
  { key: 'erp_pm', label: 'Product Management', path: '/erp/products', icon: 'package', area: 'pm',
    subtitle: 'Registration, classification, processing, inventory, quality, packaging and sales of agricultural products.' },
  { key: 'erp_qm', label: 'Quality Control', path: '/erp/quality', icon: 'badge', area: 'qm',
    subtitle: 'Quality planning, inspection, testing, grading and traceability of agricultural materials, production and products.' },
  { key: 'erp_fi', label: 'Financial Management', path: '/erp/finance', icon: 'coins', area: 'fi',
    subtitle: 'Budgeting, accounting, cost control, revenue, payments and financial reporting for agricultural operations.' },
  { key: 'erp_mr', label: 'Management Review', path: '/erp/review', icon: 'chart', area: 'mr',
    subtitle: 'Comprehensive review and evaluation of organizational performance, compliance, risks, and improvement actions.' },
  { key: 'decision', label: 'Decision Support', path: '/erp/decision', icon: 'target', hidden: true,
    subtitle: 'Recommendations for crop allocation, resources and risks from the farm records and the models.' }
];

// the CPS areas in the order of the CPS screens (all under the 'cps' menu key); the old addresses (digital twin,
// sensors, environment, decision support) are tabs of these areas now. icon: icons.tsx; subtitle: the page header's
// description; title: the page header's title when not the label.
export const CPS_NAV: NavLeaf[] = [
  { key: 'cps', label: 'Dashboard', title: 'CPS Dashboard', path: '/cps', icon: 'grid',
    subtitle: 'Virtual crop growth prediction and yield simulation based on weather, micro-weather, soil and MES production plans.' },
  { key: 'cps', label: 'Crop Growth', path: '/cps/crops', icon: 'sprout',
    subtitle: 'Monitor, analyze, and predict crop growth based on weather, micro-weather, soil, and MES production plans.' },
  { key: 'cps', label: 'Yield Simulation', path: '/cps/simulation', icon: 'chart',
    subtitle: 'Simulate and predict crop yield based on MES production plans, crop growth models, weather, and soil data.' },
  { key: 'cps', label: 'Data Sources', path: '/cps/sources', icon: 'layers',
    subtitle: 'Manage and monitor all data inputs for crop growth modeling and yield simulation from MES, weather, micro-weather, soil, and field sensors.' },
  { key: 'cps', label: 'Model Analysis', path: '/cps/models', icon: 'flask',
    subtitle: 'Analyze and evaluate crop growth and yield simulation models using MES plans and multi-source farm data.' },
  { key: 'cps', label: 'Scenarios', path: '/cps/scenarios', icon: 'target',
    subtitle: 'Create and compare production scenarios to analyze crop growth and yield under different management and environmental conditions.' },
  { key: 'cps', label: 'Reports', path: '/cps/reports', icon: 'clipboard',
    subtitle: 'Generate and view analysis reports on crop growth, yield simulation, data sources, models, and scenarios.' },
  { key: 'cps', label: 'Settings', path: '/cps/settings', icon: 'settings',
    subtitle: 'Configure CPS system, models, data integration, parameters, and operational preferences.' }
];

// the server console areas in the order of the server screens; hidden: not in the side navigation (the integrated
// dashboard of the farm and the farm map, opened from the dashboard and the sidebar photo). The dashboard shows the
// server's state to users with the 'system' menu and the integrated dashboard to the others.
export const SERVER_NAV: NavLeaf[] = [
  { key: ['system', 'dashboard'], label: 'Dashboard', title: 'Server Dashboard', path: '/', icon: 'grid',
    subtitle: 'Monitor and manage the SmartFarm IIMS backend server for ERP, MES and CPS (Local / Offline).' },
  { key: 'system', label: 'Services', path: '/server/services', icon: 'layers',
    subtitle: 'Manage backend services for ERP, MES, CPS and related system components.' },
  { key: 'system', label: 'API & WebSocket', path: '/server/api', icon: 'code',
    subtitle: 'Monitor and configure backend APIs and real-time WebSocket communication for ERP, MES and CPS.' },
  { key: 'system', label: 'Database', path: '/server/database', icon: 'database',
    subtitle: 'Manage the SmartFarm IIMS shared database, tables, data, and maintenance operations.' },
  { key: 'system', label: 'Network & Devices', path: '/server/network', icon: 'network',
    subtitle: 'Monitor LAN network, connected clients, field devices, and communication status for ERP, MES, CPS and ACS.' },
  { key: ['system', 'hw_devices', 'acs'], label: 'Devices', path: '/server/devices', icon: 'chip',
    subtitle: 'Manage field devices, sensors, actuators and other hardware used by ERP, MES, CPS and ACS.' },
  { key: ['acs', 'acs_control', 'acs_admin'], label: 'ACS Integration', path: '/server/acs', icon: 'settings',
    subtitle: 'Integrate and monitor the Automatic Control System (ACS) for field operations and environmental control.' },
  { key: 'system', label: 'Security & Users', path: '/server/security', icon: 'shield',
    subtitle: 'Manage user accounts, roles, access permissions, and system security for SmartFarm IIMS Server.' },
  { key: 'system', label: 'Logs & Audit', path: '/server/logs', icon: 'log',
    subtitle: 'View system logs, operation records, and audit trails for ERP, MES, CPS, services and devices.' },
  { key: ['backup', 'restore'], label: 'Backup & Restore', path: '/server/backup', icon: 'history',
    subtitle: 'Manage database and system backups, restore data, and set automatic backup schedules for ERP, MES, CPS and server services.' },
  { key: 'system', label: 'System Settings', path: '/server/settings', icon: 'settings',
    subtitle: 'Configure system parameters, preferences and advanced options for SmartFarm IIMS Server.' },
  { key: 'dashboard', label: 'Integrated Dashboard', path: '/overview', icon: 'overview', hidden: true,
    subtitle: 'The farm at a glance: ERP, MES and CPS figures of today.' },
  { key: 'dashboard', label: 'Farm Map', path: '/map', icon: 'map', hidden: true,
    subtitle: 'Fields, buildings and facilities on the bird\'s-eye photo of the farm.' }
];

export const SYSTEMS: ShellSystem[] = [
  { key: 'dashboard', label: 'Dashboard', path: '/', icon: '▦', nav: [
    { key: 'dashboard', label: 'Integrated dashboard', path: '/' },
    { key: 'dashboard', label: 'Farm map', path: '/map' }
  ] },
  { key: 'erp', label: 'ERP', path: '/erp', icon: '◧', title: 'Enterprise resource planning', nav: ERP_NAV },
  { key: 'mes', label: 'MES', path: '/mes', icon: '⚙', title: 'Manufacturing execution', nav: MES_NAV },
  { key: 'cps', label: 'CPS', path: '/cps', icon: '◎', title: 'Cyber-physical system', nav: CPS_NAV },
  { key: 'server', label: 'Server', path: '/server', icon: '▤', title: 'Server console', nav: [
    { key: 'system', label: 'Status & services', path: '/server' },
    { key: 'system', label: 'API & WebSocket', path: '/server/api' },
    { label: 'Hardware', children: [
      { key: ['system', 'hw_devices', 'acs'], label: 'Devices', path: '/server/devices' },
      { key: ['acs', 'acs_control', 'acs_admin'], label: 'Automatic control (ACS)', path: '/server/acs' }
    ] },
    { key: ['backup', 'restore'], label: 'Backup & restore', path: '/server/backup' },
    { key: 'system', label: 'Database', path: '/server/database' },
    { key: 'system', label: 'Real-time (WebSocket)', path: '/server/realtime' },
    { key: 'system', label: 'Audit trail', path: '/server/audit' },
    { key: 'system', label: 'Login history', path: '/server/logins' },
    { key: 'system', label: 'Security & users', path: '/server/security' },
    { key: 'system', label: 'System settings', path: '/server/settings' }
  ] }
];


// the side navigation of each app; the server console app also has the integrated dashboard and the farm map
const SERVER_APP: ShellSystem = { key: 'server', label: 'Server console', path: '/', icon: '▤', title: 'Server console', nav: SERVER_NAV };
export function appSystem(app: AppKey | string): ShellSystem {
  if (app === 'erp') return SYSTEMS[1];
  if (app === 'mes') return SYSTEMS[2];
  if (app === 'cps') return SYSTEMS[3];
  return SERVER_APP;
}
// which app an address belongs to
export function appOf(pathname: string): AppKey {
  const seg = pathname.split('/')[1];
  return seg === 'erp' || seg === 'mes' || seg === 'cps' ? seg : 'server';
}
export const APP_TITLES: Record<AppKey, string> = { erp: 'ERP', mes: 'MES', cps: 'CPS', server: 'Server' };

/** the user as the pages hold it (any of the apps' user types): role and menu permissions decide */
type PermUser = { id?: number | string; username?: string; full_name?: string; role?: string; permissions?: string[] | null } | null | undefined;

// key: one menu key, or a list of which any one is enough
export function allowed(user: PermUser, key: string | string[] | null | undefined): boolean {
  if (Array.isArray(key)) return key.some((k) => allowed(user, k));
  return !!user && (user.role === 'admin' || (user.permissions || []).indexOf(key as string) >= 0);
}

function flat(nav: NavEntry[]): NavLeaf[] {
  const out: NavLeaf[] = [];
  nav.forEach((n) => { if ('children' in n) n.children.forEach((c) => out.push({ ...c, group: n.label })); else out.push(n); });
  return out;
}

// pages a user may open in a system, in menu order
export function systemPages(user: PermUser, sys: ShellSystem): NavLeaf[] { return flat(sys.nav).filter((n) => allowed(user, n.key)); }

export function currentSystem(pathname: string): ShellSystem { return appSystem(appOf(pathname)); }

export function pageOf(sys: ShellSystem, pathname: string, search?: string): NavLeaf | undefined {
  const pages = flat(sys.nav);
  const tab = tabOf(search || '');
  return pages.find((p) => p.path === pathname) || (tab && pages.find((p) => p.path === pathname + '?tab=' + tab)) || pages.find((p) => p.path.split('?')[0] === pathname) || pages.filter((p) => pathname.indexOf(p.path + '/') === 0).sort((a, b) => b.path.length - a.path.length)[0];
}

function pad(n: number): string { return (n < 10 ? '0' : '') + n; }

function Clock(): ReactElement {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return (
    <div className="clock" aria-live="off">
      <span className="time">{pad(now.getHours())}:{pad(now.getMinutes())}:{pad(now.getSeconds())}</span>
      <span className="date">{days[now.getDay()]} {now.getFullYear()}-{pad(now.getMonth() + 1)}-{pad(now.getDate())}</span>
    </div>
  );
}

// The bell: alarms that still need someone and the latest farm events, read from the database (GET /api/notifications), so it
// is the same in the four apps and after a restart. A live message only says that something changed: the list is read again.
const LIVE_CHANNELS = ['system.alerts', 'erp.events', 'mes.events', 'cps.events', 'acs.devices'];
const QUIET = ['readings', 'change', 'acs-command', 'sensor-readings', 'machine-telemetry', 'controller-state'];
interface BellAlarm { key: string; source: string; kind: string; severity: string; text: string; at: string | null; state: string; count?: number; app: string; ack: string | null }
interface BellEvent { id: number; source: string; type: string; text: string; at: string; by: string | null }
interface BellData { alarms: BellAlarm[]; events: BellEvent[]; counts: { alarms: number; open: number; critical: number } }
function when(at: string | null): string {
  if (!at) return '';
  const d = new Date(String(at).replace(' ', 'T'));
  if (isNaN(d.getTime())) return String(at).slice(0, 16);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString() : String(at).slice(0, 16).replace('T', ' ');
}

// the drop-down look of the mock-up (index.css .dropdown) on the MUI pop-over paper
const DROPDOWN_PAPER = { mt: 0.5, borderRadius: '8px', boxShadow: '0 8px 30px rgba(0,0,0,.25)', minWidth: 200 };

// icon: the button face (the ERP top bar uses a line icon)
export function Notifications({ icon }: { icon?: ReactNode } = {}): ReactElement {
  const [data, setData] = useState<BellData | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [seen, setSeen] = useState(() => Number(localStorage.getItem('sf_seen') || 0));
  const [busy, setBusy] = useState('');
  const timer = React.useRef<number | null>(null);
  const open = !!anchor;
  const load = (): void => { api<BellData>('/notifications').then(setData).catch(() => {}); };
  useEffect(() => { load(); const t = window.setInterval(load, 60000); return () => window.clearInterval(t); }, []);
  // several messages in a burst read the list once
  useRealtime(LIVE_CHANNELS, (m) => {
    if (QUIET.indexOf(String(m.event)) >= 0) return;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(load, 1500);
  });
  const alarms = data ? data.alarms : [];
  const events = data ? data.events : [];
  const openAlarms = alarms.filter((a) => a.state === 'open').length;
  const unread = events.filter((e) => new Date(String(e.at).replace(' ', 'T')).getTime() > seen).length;
  const badge = openAlarms || unread;
  const toggle = (e: MouseEvent<HTMLElement>) => {
    if (!open) { const t = Date.now(); setSeen(t); try { localStorage.setItem('sf_seen', String(t)); } catch (x) { /* ignore */ } load(); }
    setAnchor(open ? null : e.currentTarget);
  };
  const ack = (a: BellAlarm): void => {
    if (!a.ack) return;
    setBusy(a.key);
    api(a.ack, { method: 'POST', body: { note: 'acknowledged from the notifications' } }).then(load).catch(() => load()).finally(() => setBusy(''));
  };
  return (
    <div className="bell">
      <IconButton className="icon-btn" onClick={toggle} aria-expanded={open}
        aria-label={openAlarms ? `Notifications (${openAlarms} open alarm${openAlarms > 1 ? 's' : ''})` : `Notifications (${unread} new)`}>
        {icon || <span aria-hidden="true">🔔</span>}{badge > 0 && <span className={'dot' + (openAlarms ? ' dot-alarm' : '')}>{badge > 9 ? '9+' : badge}</span>}
      </IconButton>
      <Popover open={open} anchorEl={anchor} onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        PaperProps={{ sx: { ...DROPDOWN_PAPER, width: 420, maxWidth: 'calc(100vw - 24px)', maxHeight: '70vh', overflowY: 'auto' } }}>
        <div className="dropdown-head">Alarms{alarms.length ? ' (' + openAlarms + ' open' + (alarms.length > openAlarms ? ', ' + (alarms.length - openAlarms) + ' acknowledged' : '') + ')' : ''}</div>
        {data && alarms.length === 0 && <div className="muted small" style={{ padding: '8px 12px' }}>No active alarms.</div>}
        {alarms.map((a) => (
          <div key={a.key} className={'notif-item notif-alarm sev-' + a.severity + (a.state !== 'open' ? ' is-acked' : '')}>
            <span className="tag">{a.source}</span>
            <span className="txt">{a.text}{a.count && a.count > 1 ? <span className="muted"> ×{a.count}</span> : null}
              {a.state !== 'open' && <span className="muted"> · acknowledged</span>}
              {a.ack && <button type="button" className="notif-ack" disabled={busy === a.key} onClick={() => ack(a)}>{busy === a.key ? '…' : 'Acknowledge'}</button>}</span>
            <span className="when">{when(a.at)}</span>
          </div>
        ))}
        <div className="dropdown-head">Farm events</div>
        {!data && <div className="muted small" style={{ padding: 12 }}>Loading…</div>}
        {data && events.length === 0 && <div className="muted small" style={{ padding: 12 }}>No events yet.</div>}
        {events.map((e) => (
          <div key={e.id} className={'notif-item lvl-' + e.source.toLowerCase()}>
            <span className="tag">{e.source}</span>
            <span className="txt">{e.text}{e.by ? <span className="muted"> · {e.by}</span> : null}</span>
            <span className="when">{when(e.at)}</span>
          </div>
        ))}
      </Popover>
    </div>
  );
}

export function UserMenu({ user, onLogout }: { user: ShellUser; onLogout: () => void }): ReactElement {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = !!anchor;
  const initials = (user.full_name || user.username).split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  return (
    <div className="user-menu">
      <button className="user-btn" onClick={(e) => setAnchor(open ? null : e.currentTarget)} aria-expanded={open} aria-haspopup="menu">
        <span className="avatar">{initials}</span>
        <span className="who"><b>{user.full_name}</b><small>{user.department_name || user.role}</small></span><span className="caret" aria-hidden="true">▾</span>
      </button>
      <Menu open={open} anchorEl={anchor} onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        PaperProps={{ sx: DROPDOWN_PAPER }} MenuListProps={{ dense: true, sx: { py: 0 } }}>
        <div className="dropdown-head">{user.username} · {user.role}</div>
        <MenuItem component={Link} to="/mes/edit-requests" onClick={() => setAnchor(null)}>Ratification requests</MenuItem>
        <MenuItem onClick={onLogout}>Log out</MenuItem>
      </Menu>
    </div>
  );
}

// app: 'erp' | 'mes' | 'cps' | 'server'. Only the server console links to the other apps (each opens in its own tab).
export function Header({ user, onLogout, app }: { user: ShellUser; onLogout: () => void; app: AppKey }): ReactElement {
  const sys = appSystem(app);
  const ws = useRealtimeStatus();
  const others = app === 'server' ? [SYSTEMS[1], SYSTEMS[2], SYSTEMS[3]].filter((s) => systemPages(user, s).length) : [];
  return (
    <header className="header">
      <Link to={sys.path} className="brand" aria-label={'SmartFarm ' + APP_TITLES[app] + ' home'}>
        <span className="logo" aria-hidden="true">❦</span>
        <span><b>SmartFarm</b> {APP_TITLES[app]}</span>
      </Link>
      <nav className="systems" aria-label="Application">
        <span className="sys active" title={sys.title}><span aria-hidden="true">{sys.icon}</span>{sys.title}</span>
        {others.map((s) => (
          <a key={s.key} href={s.path} target={'smartfarm-' + s.key} rel="noopener" className="sys" title={'Open the ' + s.title + ' app'}>
            <span aria-hidden="true">{s.icon}</span>{s.label} ↗
          </a>
        ))}
      </nav>
      <div className="tools">
        <span className={'ws-dot ' + ws} title={'Real-time connection: ' + ws} aria-label={'Real-time connection ' + ws} />
        <Clock />
        <Notifications />
        <UserMenu user={user} onLogout={onLogout} />
      </div>
    </header>
  );
}

function tabOf(search: string): string | null { return new URLSearchParams(search).get('tab'); }
function activeFor(path: string, siblings: string[]): NavLinkProps['isActive'] {
  const q = path.indexOf('?');
  if (q >= 0) return (m, l) => l.pathname === path.slice(0, q) && tabOf(l.search) === tabOf(path.slice(q));
  const queried = siblings.filter((s) => s.indexOf(path + '?') === 0);
  if (!queried.length) return undefined;
  return (m, l) => !!m && !queried.some((s) => tabOf(l.search) === tabOf(s.slice(s.indexOf('?'))));
}

const MAP_PAGE: Record<AppKey, string> = { erp: '/erp/land', mes: '/mes/map', cps: '/cps/crops?page=twin', server: '/map' };

export function Nav({ user, app }: { user: PermUser; app: AppKey }): ReactElement {
  const sys = appSystem(app);
  const paths = flat(sys.nav).map((n) => n.path);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  return (
    <nav className="nav" aria-label={sys.label + ' navigation'}>
      <div className="nav-title">{sys.title || 'Integrated overview'}</div>
      {sys.nav.map((n, i) => {
        if (!('children' in n)) {
          return allowed(user, n.key) ? <NavLink key={n.path} to={n.path} exact isActive={activeFor(n.path, paths)}>{n.label}</NavLink> : null;
        }
        const kids = n.children.filter((c) => allowed(user, c.key));
        if (!kids.length) return null;
        const isOpen = open[i] !== undefined ? open[i] : true;
        return (
          <div key={n.label}>
            <button className="group" onClick={() => setOpen({ ...open, [i]: !isOpen })} aria-expanded={isOpen}>
              {n.label}<span>{isOpen ? '▾' : '▸'}</span>
            </button>
            {isOpen && <div className="children">{kids.map((c) => <NavLink key={c.path} to={c.path} isActive={activeFor(c.path, paths)}>{c.label}</NavLink>)}</div>}
          </div>
        );
      })}
      <Link to={MAP_PAGE[app]} className="nav-photo" title="Open the farm map">
        <img src="/images/farm-aerial-small.jpg?v=20261214" alt="Bird's-eye view of the farm" />
        <span>Farm map</span>
      </Link>
    </nav>
  );
}

export function Breadcrumb({ app }: { app: AppKey }): ReactElement {
  const loc = useLocation();
  const sys = appSystem(app);
  const page = pageOf(sys, loc.pathname, loc.search);
  return (
    <div className="crumbs" aria-label="Breadcrumb">
      <Link to={sys.path}>{sys.label}</Link>
      {page && page.group && <><span>›</span><span>{page.group}</span></>}
      {page && page.path !== sys.path && <><span>›</span><span className="here">{page.label}</span></>}
      {!page && loc.pathname.indexOf('edit-requests') >= 0 && <><span>›</span><span className="here">Ratification requests</span></>}
    </div>
  );
}
