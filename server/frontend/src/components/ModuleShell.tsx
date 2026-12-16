// The frame of the ERP and MES apps in the light theme of their screens: top bar with the SmartFarm IIMS logo, the
// "ERP > area" / "MES > area" breadcrumb (or the dashboard's title and clock), real-time notifications, the page search, the theme menu and the
// user menu; the side navigation of the app's areas with line icons; the page header of the area (title, description,
// banner). erp/ErpShell.tsx and mes/MesShell.tsx give the app's areas, colours and extra links.
import React, { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Notifications, UserMenu, allowed } from './Shell';
import { Icon } from './icons';
import { useRealtimeStatus } from '../realtime';
import IconButton from '@mui/material/IconButton';
import { ThemeProvider } from '@mui/material/styles';
import { appTheme } from '../theme/muiTheme';
import { NAV_W, NavResizer, PageSearch, SchemeToggle, SearchItem, ThemeMenu, UiPrefs, useApplyScheme, useDarkScheme, useMedia, useUiPrefs } from './uiPrefs';

export interface NavItem { key: string | string[]; label: string; path: string; icon: string; subtitle: string; hidden?: boolean; area?: string; /** page title when not the label */ title?: string }

export interface ModuleDef {
  /** the app's name in the breadcrumb (ERP, MES) */
  name: string;
  /** the app's home (its dashboard) */
  home: string;
  /** areas in navigation order; the first is the dashboard */
  areas: NavItem[];
  /** class names of the app frame besides "app theme-erp" */
  theme?: string;
  /** the dashboard has no side navigation (a module bar instead, ERP) */
  dashboardNoNav?: boolean;
  /** title and description in the top bar on the dashboard (MES) */
  dashboardTitle?: { title: string; subtitle: string };
  /** pages outside the side navigation, offered by the page search (Ctrl+K) */
  links?: { label: string; to: string; sub?: string; icon: string; key?: string | string[]; external?: boolean }[];
  /** shown above the pages on the dashboard (ERP module bar) */
  dashboardTop?: (user: any) => ReactNode;
  /** the page header's own look: icon circle (ERP) or plain title (MES) */
  heroIcon?: boolean;
  /** the dashboard has the page header too (CPS) */
  dashboardHero?: boolean;
  /** heading of the side navigation (CPS: the system's name) */
  navHead?: { icon: string; title: string; sub: string };
  /** the top bar shows the app name as a pill and this title on every page (server console) */
  topTitle?: { title: string; subtitle: string };
  /** shown at the right of the top bar (server console: local / offline mode) */
  topBadge?: ReactNode;
  /** the app's own colour theme (uiPrefs ACCENTS: emerald, ocean, violet, teal, sunset, rose); the user may pick another */
  accent?: string;
}

export function areaOf(def: ModuleDef, pathname: string): NavItem | undefined {
  const home = def.areas[0];
  return def.areas.filter((a) => a.path !== def.home).find((a) => pathname === a.path || pathname.indexOf(a.path + '/') === 0)
    || (pathname === def.home || pathname === def.home + '/' ? home : undefined);
}

export function Logo({ to }: { to: string }) {
  return (
    <Link to={to} className="erp-logo" aria-label="SmartFarm IIMS dashboard">
      <span className="mark" aria-hidden="true">
        <svg viewBox="0 0 32 32" width="30" height="30"><rect className="logo-bg" width="32" height="32" rx="9" fill="#1f9d4c" />
          <path d="M16 25v-9" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
          <path d="M16 16c0-4.5 3-7.5 8-7.5 0 5-3 7.5-8 7.5z" fill="#d6f5dc" />
          <path d="M16 18c0-3.8-2.6-6.3-7-6.3 0 4.1 2.6 6.3 7 6.3z" fill="#fff" /></svg>
      </span>
      <span className="txt"><b>SmartFarm IIMS</b><small>Integrated Intelligent Management System</small></span>
    </Link>
  );
}

const two = (n: number): string => (n < 10 ? '0' : '') + n;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** date and time pill of the dashboard's top bar */
export function ClockPill() {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);
  return (
    <span className="erp-clock" aria-live="off"><Icon name="calendar" size={16} />
      {DAYS[now.getDay()]} {now.getFullYear()}-{two(now.getMonth() + 1)}-{two(now.getDate())} {two(now.getHours())}:{two(now.getMinutes())}</span>
  );
}

const APPS: { name: string; to: string; sub: string }[] = [
  { name: 'ERP', to: '/erp', sub: 'Enterprise resource planning' },
  { name: 'MES', to: '/mes', sub: 'Manufacturing execution' },
  { name: 'CPS', to: '/cps', sub: 'Cyber-physical system' },
  { name: 'Server', to: '/', sub: 'Server console and integrated dashboard' }
];

function searchItems(def: ModuleDef, user: any): SearchItem[] {
  const own: SearchItem[] = def.areas.filter((a) => allowed(user, a.key)).map((a, i) => ({
    key: 'a' + i, label: i === 0 ? (a.title || 'Dashboard') : (a.title || a.label), sub: a.subtitle, icon: a.icon, to: a.path, group: def.name + ' pages'
  }));
  const other: SearchItem[] = APPS.filter((a) => a.name !== def.name).map((a) => ({
    key: 'app-' + a.name, label: a.name, sub: a.sub, icon: 'monitor', to: a.to, external: true, group: 'Other apps'
  }));
  const links: SearchItem[] = (def.links || []).filter((l) => !l.key || allowed(user, l.key)).map((l, i) => ({
    key: 'l' + i, label: l.label, sub: l.sub, icon: l.icon, to: l.to, external: l.external, group: def.name + ' pages'
  }));
  return own.concat(links, other);
}

function TopBar({ def, user, onLogout, here, prefs, onMenu, navOpen, navNote, dark }: { def: ModuleDef; user: any; onLogout: () => void; here?: NavItem; prefs: UiPrefs; onMenu?: () => void; navOpen: boolean; navNote?: string; dark: boolean }) {
  const items = useMemo(() => searchItems(def, user), [def, user]);
  const ws = useRealtimeStatus();
  const onHome = here === def.areas[0];
  return (
    <header className="erp-top">
      <Logo to={def.home} />
      {onMenu && <IconButton className="icon-btn erp-menu-btn" onClick={onMenu} aria-label="Show or hide the navigation (Ctrl+B)" aria-expanded={navOpen} title="Navigation (Ctrl+B)"><Icon name="sidebar" size={20} /></IconButton>}
      {def.topTitle ? (
        <><span className="erp-sys-pill">{def.name}</span>
          <div className="erp-top-title"><h1>{def.topTitle.title}</h1><span>{def.topTitle.subtitle}</span></div></>
      ) : onHome && def.dashboardTitle ? (
        <div className="erp-top-title"><h1>{def.dashboardTitle.title}</h1><span>{def.dashboardTitle.subtitle}</span></div>
      ) : (
        <nav className="erp-crumb" aria-label="Breadcrumb">
          <Link to={def.home}>{def.name}</Link>
          {here && <><span aria-hidden="true">›</span><span className="here">{onHome ? 'Dashboard' : here.label}</span></>}
        </nav>
      )}
      <div className="erp-tools">
        <PageSearch items={items} />
        {def.topBadge}
        {onHome && def.dashboardTitle && <ClockPill />}
        <span className={'ws-dot ' + ws} title={'Real-time connection: ' + ws} aria-label={'Real-time connection ' + ws} />
        <Notifications icon={<Icon name="bell" size={20} />} />
        <SchemeToggle prefs={prefs} dark={dark} />
        <ThemeMenu prefs={prefs} appDefault={def.accent || 'emerald'} app={def.name} navNote={navNote} />
        <UserMenu user={user} onLogout={onLogout} />
      </div>
    </header>
  );
}

function SideNav({ def, user }: { def: ModuleDef; user: any }) {
  return (
    <nav className="erp-nav" id="erp-nav" aria-label={def.name + ' navigation'}>
      {def.navHead && <div className="erp-nav-head"><Icon name={def.navHead.icon} size={22} /><span><b>{def.navHead.title}</b><small>{def.navHead.sub}</small></span></div>}
      {def.areas.filter((a) => !a.hidden && allowed(user, a.key)).map((a) => (
        <NavLink key={a.path} to={a.path} exact={a.path === def.home} activeClassName="active" title={a.label}><Icon name={a.icon} size={19} /><span>{a.label}</span></NavLink>
      ))}
    </nav>
  );
}

export function Hills() {
  return (
    <svg className="erp-hills" viewBox="0 0 420 110" preserveAspectRatio="xMaxYMax slice" aria-hidden="true">
      <circle cx="350" cy="30" r="16" fill="#fff3c4" />
      <path d="M0 110 C70 60 140 58 210 82 S340 40 420 62 V110z" fill="#cdebd3" />
      <path d="M60 110 C130 74 210 70 280 90 S380 70 420 84 V110z" fill="#9fd6ab" />
      <path d="M150 110 C220 88 300 86 420 100 V110z" fill="#6cbf7f" />
      <g stroke="#4ea463" strokeWidth="1.4" opacity=".7">
        <path d="M230 104 l40 -10 M250 108 l46 -12 M276 110 l50 -13 M306 110 l52 -12" />
      </g>
      <g fill="#3f8f53"><circle cx="118" cy="80" r="7" /><rect x="117" y="84" width="2" height="9" />
        <circle cx="384" cy="70" r="8" /><rect x="383" y="75" width="2" height="10" /></g>
    </svg>
  );
}

export function PageHero({ item, right, icon = true }: { item: NavItem; right?: ReactNode; icon?: boolean }) {
  return (
    <div className={'erp-hero' + (icon ? '' : ' plain')}>
      {icon && <span className="erp-hero-ico"><Icon name={item.icon} size={26} /></span>}
      <div className="erp-hero-txt">
        <h1>{item.title || item.label}</h1>
        <p>{item.subtitle}</p>
      </div>
      {right && <div className="erp-hero-right">{right}</div>}
      <Hills />
    </div>
  );
}

export default function ModuleShell({ def, user, onLogout, children }: { def: ModuleDef; user: any; onLogout: () => void; children: ReactNode }) {
  const loc = useLocation();
  const here = areaOf(def, loc.pathname);
  const dashboard = here === def.areas[0];
  const noNav = dashboard && !!def.dashboardNoNav;
  const prefs = useUiPrefs(def.name, def.accent || 'emerald');
  const narrow = useMedia('(max-width: 1100px)');
  const [drawer, setDrawer] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const { layout, setLayout } = prefs;
  const dark = useDarkScheme(layout);
  useApplyScheme(dark);
  useEffect(() => { document.body.classList.add('erp-body'); return () => document.body.classList.remove('erp-body'); }, []);
  useEffect(() => { setDrawer(false); }, [loc.pathname, narrow]);
  const toggleNav = useCallback(() => {
    if (narrow) setDrawer((d) => !d); else setLayout({ collapsed: !layout.collapsed });
  }, [narrow, layout.collapsed, setLayout]);
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'b' || e.key === 'B') && !noNav) { e.preventDefault(); toggleNav(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [toggleNav, noNav]);
  const collapsed = layout.collapsed && !narrow;
  const cls = 'app theme-erp' + (def.theme ? ' ' + def.theme : '') + (noNav ? ' no-nav' : '') + (collapsed ? ' nav-collapsed' : '')
    + (drawer ? ' nav-open' : '') + (layout.density === 'compact' ? ' density-compact' : '') + (layout.motion ? '' : ' motion-off') + (dark ? ' scheme-dark' : '');
  // the app's Material UI theme follows the accent, scheme and density chosen under Appearance
  const muiTheme = useMemo(() => appTheme({ accent: prefs.accent, dark, compact: layout.density === 'compact' }), [prefs.accent, dark, layout.density]);
  const style = { '--nav-w': (collapsed ? NAV_W.icons : layout.navW) + 'px' } as React.CSSProperties;
  return (
    <ThemeProvider theme={muiTheme}>
    <div className={cls} data-accent={prefs.accent} style={style} ref={frame}>
      <TopBar def={def} user={user} onLogout={onLogout} here={here} prefs={prefs} dark={dark} onMenu={noNav ? undefined : toggleNav} navOpen={narrow ? drawer : !collapsed} navNote={noNav ? 'This page has no side navigation: its pages are the tabs above.' : narrow ? 'The window is narrow: the navigation opens from the menu button of the top bar.' : undefined} />
      {!noNav && <SideNav def={def} user={user} />}
      {!noNav && !collapsed && !narrow && <NavResizer width={layout.navW} onResize={(w) => setLayout({ navW: w })} frame={frame} />}
      {drawer && <div className="erp-nav-back" onClick={() => setDrawer(false)} aria-hidden="true" />}
      <main className="main">
        <div className="erp-page" key={here ? here.path : loc.pathname}>
          {dashboard && def.dashboardTop && def.dashboardTop(user)}
          {here && (!dashboard || def.dashboardHero) && <PageHero item={here} icon={def.heroIcon !== false} />}
          {children}
        </div>
      </main>
    </div>
    </ThemeProvider>
  );
}
