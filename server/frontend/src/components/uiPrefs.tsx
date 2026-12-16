// Look-and-feel preferences of the light-theme apps (ERP, MES, CPS, server console), kept in the browser: the colour
// theme of each app, the density, and the side navigation (width, icons only). Also the controls that change them: the
// theme menu of the top bar, the page search (Ctrl+K) and the drag handle that resizes the side navigation. The
// top-bar icon buttons and the small text buttons are Material UI buttons with the mock-up classes.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHistory } from 'react-router-dom';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import { Icon } from './icons';

export interface Accent { key: string; label: string; color: string; second: string }
/** colour themes: the main colour and the second colour of the gradients */
export const ACCENTS: Accent[] = [
  { key: 'emerald', label: 'Emerald', color: '#1f9d4c', second: '#14b8a6' },
  { key: 'ocean', label: 'Ocean', color: '#2563eb', second: '#06b6d4' },
  { key: 'violet', label: 'Violet', color: '#7c3aed', second: '#ec4899' },
  { key: 'teal', label: 'Teal', color: '#0d9488', second: '#22c55e' },
  { key: 'sunset', label: 'Sunset', color: '#ea580c', second: '#e11d48' },
  { key: 'rose', label: 'Rose', color: '#db2777', second: '#f59e0b' }
];

export type Density = 'comfortable' | 'compact';
export type Scheme = 'light' | 'dark' | 'system';
export interface Layout { density: Density; navW: number; collapsed: boolean; motion: boolean; syncAccent: boolean; scheme: Scheme }
export const NAV_W = { min: 200, max: 420, def: 272, icons: 76 };
const LAYOUT_KEY = 'sf.ui.layout';
const accentKey = (app: string): string => 'sf.ui.accent.' + app.toLowerCase();
const DEFAULT_LAYOUT: Layout = { density: 'comfortable', navW: NAV_W.def, collapsed: false, motion: true, syncAccent: false, scheme: 'light' };
/** the apps that keep a colour theme of their own */
export const THEMED_APPS = ['ERP', 'MES', 'CPS', 'Server'];

function readJson<T>(key: string, fallback: T): T {
  try {
    const s = window.localStorage.getItem(key);
    return s ? Object.assign({}, fallback, JSON.parse(s)) : fallback;
  } catch (e) { return fallback; }
}
function write(key: string, v: unknown): void {
  try { if (v === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, typeof v === 'string' ? v : JSON.stringify(v)); } catch (e) { /* private mode */ }
}
export const clampW = (w: number): number => Math.max(NAV_W.min, Math.min(NAV_W.max, Math.round(w)));

export interface UiPrefs {
  /** the colour theme shown (a previewed one while the pointer rests on a swatch) */
  accent: string;
  /** the colour theme saved for this app (or its default) */
  saved: string;
  accentChosen: boolean; layout: Layout; changed: boolean;
  setAccent: (key: string | null) => void; preview: (key: string | null) => void;
  setLayout: (patch: Partial<Layout>) => void; reset: () => void;
}

/** preferences of one app: its colour theme (default: the app's own) and the layout, shared by the apps */
export function useUiPrefs(app: string, defAccent: string): UiPrefs {
  const [chosen, setChosen] = useState<string | null>(() => {
    try { return window.localStorage.getItem(accentKey(app)); } catch (e) { return null; }
  });
  const [layout, setLayoutState] = useState<Layout>(() => readJson(LAYOUT_KEY, DEFAULT_LAYOUT));
  const [previewed, setPreviewed] = useState<string | null>(null);
  const sync = layout.syncAccent;
  const setAccent = useCallback((key: string | null) => {
    setChosen(key);
    setPreviewed(null);
    // with "same colour in every app" the choice is written for all apps (reset to defaults: each app its own)
    (sync ? THEMED_APPS : [app]).forEach((a) => write(accentKey(a), key));
  }, [app, sync]);
  const setLayout = useCallback((patch: Partial<Layout>) => {
    setLayoutState((old) => {
      const next = Object.assign({}, old, patch);
      next.navW = clampW(next.navW);
      write(LAYOUT_KEY, next);
      return next;
    });
  }, []);
  const reset = useCallback(() => {
    THEMED_APPS.forEach((a) => write(accentKey(a), null));
    setChosen(null); setPreviewed(null); setLayoutState(DEFAULT_LAYOUT); write(LAYOUT_KEY, null);
  }, []);
  const known = (k: string | null): string | null => (k && ACCENTS.some((a) => a.key === k) ? k : null);
  const valid = known(chosen);
  const saved = valid || defAccent;
  const changed = !!valid || (Object.keys(DEFAULT_LAYOUT) as (keyof Layout)[]).some((k) => layout[k] !== DEFAULT_LAYOUT[k]);
  return { accent: known(previewed) || saved, saved, accentChosen: !!valid, layout, changed, setAccent, preview: setPreviewed, setLayout, reset };
}

/** whether the media query matches, following changes of the window size */
export function useMedia(query: string): boolean {
  const get = (): boolean => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false);
  const [m, setM] = useState(get);
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(query);
    const on = (): void => setM(mq.matches);
    on();
    if (mq.addEventListener) mq.addEventListener('change', on); else mq.addListener(on);
    return () => { if (mq.removeEventListener) mq.removeEventListener('change', on); else mq.removeListener(on); };
  }, [query]);
  return m;
}

/** closes a pop-up when the user clicks outside it or presses Escape */
function useDismiss(open: boolean, close: () => void): React.RefObject<HTMLDivElement> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const click = (e: MouseEvent): void => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', click);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', click); document.removeEventListener('keydown', key); };
  }, [open, close]);
  return ref;
}

function Segmented<T extends string>({ value, options, onChange, label, disabled }: { value: T; options: { v: T; label: string; icon?: string }[]; onChange: (v: T) => void; label: string; disabled?: boolean }) {
  const at = Math.max(0, options.findIndex((o) => o.v === value));
  const key = (e: React.KeyboardEvent): void => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = options[(at + d + options.length) % options.length];
    onChange(next.v);
    const btn = (e.currentTarget as HTMLElement).querySelectorAll('button')[options.indexOf(next)];
    if (btn) (btn as HTMLButtonElement).focus();
  };
  return (
    <div className={'ui-seg' + (disabled ? ' off' : '')} role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} onKeyDown={key}
      style={{ '--n': options.length, '--at': at } as React.CSSProperties}>
      <span className="ui-seg-thumb" aria-hidden="true" />
      {options.map((o) => (
        <button key={o.v} type="button" role="radio" aria-checked={value === o.v} tabIndex={value === o.v ? 0 : -1} disabled={disabled}
          className={value === o.v ? 'on' : ''} onClick={() => onChange(o.v)}>{o.icon && <Icon name={o.icon} size={15} />}{o.label}</button>
      ))}
    </div>
  );
}

function Switch({ on, onChange, label, sub }: { on: boolean; onChange: (v: boolean) => void; label: string; sub?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} className={'ui-switch' + (on ? ' on' : '')} onClick={() => onChange(!on)}>
      <span className="ui-switch-txt"><b>{label}</b>{sub && <small>{sub}</small>}</span>
      <span className="ui-switch-track" aria-hidden="true"><i /></span>
    </button>
  );
}

/** a small picture of an app in the theme shown, the density and the side navigation chosen */
function Preview({ accent, layout }: { accent: Accent; layout: Layout }) {
  const g = 'linear-gradient(135deg, ' + accent.color + ', ' + accent.second + ')';
  return (
    <div className={'ui-prev' + (layout.density === 'compact' ? ' compact' : '') + (layout.collapsed ? ' icons' : '')} aria-hidden="true">
      <div className="ui-prev-top" style={{ background: g }}><i /><i /><i /></div>
      <div className="ui-prev-body">
        <div className="ui-prev-nav">{[0, 1, 2, 3].map((i) => <span key={i} style={i === 0 ? { background: accent.color } : undefined}><em /></span>)}</div>
        <div className="ui-prev-main">
          <div className="ui-prev-hero" style={{ background: g }} />
          <div className="ui-prev-cards">{[0, 1, 2].map((i) => <span key={i}><em style={{ background: accent.color }} /></span>)}</div>
          <div className="ui-prev-rows">{[0, 1, 2].map((i) => <span key={i} />)}</div>
        </div>
      </div>
    </div>
  );
}

/** the colour scheme in force: light, dark, or the system's when the user chose "system" */
export function useDarkScheme(layout: Layout): boolean {
  const sysDark = useMedia('(prefers-color-scheme: dark)');
  return layout.scheme === 'dark' || (layout.scheme === 'system' && sysDark);
}

/** applies the scheme to the whole document (pages, dialogs and menus rendered outside the app frame) */
export function useApplyScheme(dark: boolean): void {
  React.useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('sf-dark', dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
    return () => { root.classList.remove('sf-dark'); root.style.colorScheme = ''; };
  }, [dark]);
}

/** the moon / sun button of the top bar: switches between the light and the dark scheme (Ctrl+Shift+L) */
export function SchemeToggle({ prefs, dark }: { prefs: UiPrefs; dark: boolean }) {
  const flip = useCallback(() => prefs.setLayout({ scheme: dark ? 'light' : 'dark' }), [prefs, dark]);
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'l' || e.key === 'L')) { e.preventDefault(); flip(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [flip]);
  const label = dark ? 'Switch to the light scheme' : 'Switch to the dark scheme';
  return (
    <IconButton className={'icon-btn ui-scheme-btn' + (dark ? ' is-dark' : '')} onClick={flip} title={label + ' (Ctrl+Shift+L)'} aria-label={label} aria-pressed={dark}>
      <span className="ui-scheme-ico ui-scheme-moon"><Icon name="moon" size={19} /></span>
      <span className="ui-scheme-ico ui-scheme-sun"><Icon name="sun" size={19} /></span>
    </IconButton>
  );
}

/** the theme menu of the top bar: colour theme (live preview on hover), density, side navigation, motion */
export function ThemeMenu({ prefs, appDefault, app, navNote }: { prefs: UiPrefs; appDefault: string; app: string; navNote?: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); prefs.preview(null); if (trigger.current) trigger.current.focus(); }, [prefs]);
  const ref = useDismiss(open, close);
  const swatches = useRef<HTMLDivElement>(null);
  const def = ACCENTS.find((a) => a.key === appDefault) || ACCENTS[0];
  const shown = ACCENTS.find((a) => a.key === prefs.accent) || def;
  const { layout } = prefs;
  useEffect(() => {
    if (!open) return;
    window.setTimeout(() => {
      const on = swatches.current && swatches.current.querySelector<HTMLButtonElement>('.ui-swatch.on');
      if (on) on.focus();
    }, 0);
  }, [open]);
  const swatchKey = (e: React.KeyboardEvent): void => {
    const cols = 3;
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols } as { [k: string]: number };
    if (!(e.key in d)) return;
    e.preventDefault();
    const i = ACCENTS.findIndex((a) => a.key === prefs.saved);
    const next = ACCENTS[(i + d[e.key] + ACCENTS.length) % ACCENTS.length];
    prefs.setAccent(next.key === def.key && !layout.syncAccent ? null : next.key);
    const btn = swatches.current && swatches.current.querySelector<HTMLButtonElement>('[data-k="' + next.key + '"]');
    if (btn) btn.focus();
  };
  return (
    <div className="bell" ref={ref}>
      <IconButton ref={trigger} className={'icon-btn ui-theme-btn' + (open ? ' open' : '')} onClick={() => (open ? close() : setOpen(true))}
        aria-label="Appearance" aria-expanded={open} aria-haspopup="dialog" title="Appearance">
        <Icon name="palette" size={20} /><i className="ui-theme-dot" aria-hidden="true" />
      </IconButton>
      {open && (
        <div className="dropdown ui-theme-menu" role="dialog" aria-label="Appearance">
          <div className="ui-tm-head">
            <div><b>Appearance</b><span>{app} · saved in this browser</span></div>
            <IconButton className="ui-tm-x" onClick={close} aria-label="Close"><Icon name="close" size={16} /></IconButton>
          </div>
          <Preview accent={shown} layout={layout} />

          <section className="ui-tm-sec">
            <div className="ui-menu-h"><span>Colour theme</span><em>{shown.label}{shown.key === def.key ? ' · default' : ''}</em></div>
            <div className="ui-swatches" ref={swatches} role="radiogroup" aria-label="Colour theme" onKeyDown={swatchKey} onMouseLeave={() => prefs.preview(null)}>
              {ACCENTS.map((a) => {
                const on = prefs.saved === a.key;
                return (
                  <button key={a.key} data-k={a.key} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1}
                    className={'ui-swatch' + (on ? ' on' : '')} onMouseEnter={() => prefs.preview(a.key)} onFocus={() => prefs.preview(null)}
                    onClick={() => prefs.setAccent(a.key === def.key && !layout.syncAccent ? null : a.key)} title={a.label + (a.key === def.key ? ' (default of ' + app + ')' : '')}>
                    <i style={{ background: 'linear-gradient(135deg, ' + a.color + ', ' + a.second + ')' }}>{on && <Icon name="check" size={18} />}</i>
                    <span>{a.label}</span>
                    {a.key === def.key && <small className="ui-def">Default</small>}
                  </button>
                );
              })}
            </div>
            <Switch on={layout.syncAccent} label="Same colour in every app" sub={layout.syncAccent ? 'ERP, MES, CPS and Server follow your choice' : 'Each app keeps its own colour'}
              onChange={(v) => { prefs.setLayout({ syncAccent: v }); if (v) THEMED_APPS.forEach((x) => write(accentKey(x), prefs.saved)); }} />
          </section>

          <section className="ui-tm-sec">
            <div className="ui-menu-h"><span>Appearance</span><em>{layout.scheme === 'system' ? 'Follows the system' : layout.scheme === 'dark' ? 'Dark' : 'Light'}</em></div>
            <Segmented label="Appearance" value={layout.scheme} onChange={(v) => prefs.setLayout({ scheme: v })}
              options={[{ v: 'light', label: 'Light', icon: 'sun' }, { v: 'dark', label: 'Dark', icon: 'moon' }, { v: 'system', label: 'System', icon: 'monitor' }]} />
          </section>

          <section className="ui-tm-sec">
            <div className="ui-menu-h"><span>Density</span><em>{layout.density === 'compact' ? 'More on screen' : 'Roomy'}</em></div>
            <Segmented label="Density" value={layout.density} onChange={(v) => prefs.setLayout({ density: v })}
              options={[{ v: 'comfortable', label: 'Comfortable', icon: 'layers' }, { v: 'compact', label: 'Compact', icon: 'menu' }]} />
          </section>

          <section className="ui-tm-sec">
            <div className="ui-menu-h"><span>Side navigation</span><em>{navNote ? 'not here' : layout.collapsed ? NAV_W.icons + ' px' : layout.navW + ' px'}</em></div>
            <Segmented label="Side navigation" value={layout.collapsed ? 'icons' : 'full'} onChange={(v) => prefs.setLayout({ collapsed: v === 'icons' })} disabled={!!navNote}
              options={[{ v: 'full', label: 'Full', icon: 'sidebar' }, { v: 'icons', label: 'Icons only', icon: 'menu' }]} />
            {!navNote ? (
              <label className={'ui-range' + (layout.collapsed ? ' off' : '')}>
                <span>Width</span>
                <input type="range" min={NAV_W.min} max={NAV_W.max} step={4} value={layout.navW} disabled={layout.collapsed}
                  onChange={(e) => prefs.setLayout({ navW: Number(e.target.value) })} aria-label="Width of the side navigation"
                  style={{ '--p': ((layout.navW - NAV_W.min) / (NAV_W.max - NAV_W.min)) * 100 + '%' } as React.CSSProperties} />
                <Button size="small" className="ui-mini" disabled={layout.collapsed || layout.navW === NAV_W.def} onClick={() => prefs.setLayout({ navW: NAV_W.def })}>Default</Button>
              </label>
            ) : <p className="ui-note">{navNote}</p>}
          </section>

          <section className="ui-tm-sec">
            <Switch on={layout.motion} onChange={(v) => prefs.setLayout({ motion: v })} label="Animations" sub={layout.motion ? 'Page transitions and hover effects' : 'Off: pages change instantly'} />
          </section>

          <ul className="ui-keys" aria-label="Keyboard shortcuts">
            <li><span>Search pages</span><kbd>Ctrl</kbd><kbd>K</kbd></li>
            <li><span>Navigation labels</span><kbd>Ctrl</kbd><kbd>B</kbd></li>
            <li><span>Resize navigation</span><em>drag its edge</em></li>
          </ul>

          <div className="ui-tm-foot">
            <span className={'ui-saved' + (prefs.changed ? ' on' : '')}><Icon name="check" size={14} />{prefs.changed ? 'Your changes are saved' : 'Default look'}</span>
            <Button size="small" className="ui-mini" disabled={!prefs.changed} onClick={() => prefs.reset()}>Reset all</Button>
          </div>
        </div>
      )}
    </div>
  );
}

export interface SearchItem { key: string; label: string; sub?: string; icon: string; to: string; external?: boolean; group: string }

/** the page search: Ctrl+K (or the search field of the top bar) lists the pages of the app and the other apps */
export function PageSearch({ items }: { items: SearchItem[] }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const history = useHistory();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); setOpen(true); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => { if (open) { setQ(''); setSel(0); window.setTimeout(() => { if (input.current) input.current.focus(); }, 0); } }, [open]);
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((it) => {
      const hay = (it.label + ' ' + (it.sub || '') + ' ' + it.group).toLowerCase();
      return words.every((w) => hay.indexOf(w) >= 0);
    }).slice(0, 30);
  }, [items, q]);
  const go = (it: SearchItem | undefined): void => {
    if (!it) return;
    setOpen(false);
    if (it.external) window.location.href = it.to; else history.push(it.to);
  };
  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(found.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); go(found[sel]); }
    else if (e.key === 'Escape') setOpen(false);
  };
  let lastGroup = '';
  return (
    <>
      <button type="button" className="ui-search-btn" onClick={() => setOpen(true)} aria-label="Search pages (Ctrl+K)">
        <Icon name="search" size={17} /><span>Search pages…</span><kbd>Ctrl K</kbd>
      </button>
      {open && (
        <div className="ui-palette-back" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="ui-palette" role="dialog" aria-label="Search pages">
            <div className="ui-palette-in"><Icon name="search" size={19} />
              <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={onKey} placeholder="Go to a page or another app…"
                aria-label="Search pages" aria-controls="ui-palette-list" aria-activedescendant={found[sel] ? 'ui-pal-' + found[sel].key : undefined} />
              <kbd>Esc</kbd></div>
            <ul id="ui-palette-list" role="listbox">
              {found.length === 0 && <li className="ui-pal-none">No page matches “{q}”</li>}
              {found.map((it, i) => {
                const head = it.group !== lastGroup ? it.group : '';
                lastGroup = it.group;
                return (
                  <React.Fragment key={it.key}>
                    {head && <li className="ui-pal-group" role="presentation">{head}</li>}
                    <li id={'ui-pal-' + it.key} role="option" aria-selected={i === sel} className={i === sel ? 'on' : ''}
                      onMouseEnter={() => setSel(i)} onMouseDown={(e) => { e.preventDefault(); go(it); }}>
                      <span className="ui-pal-ico"><Icon name={it.icon} size={18} /></span>
                      <span className="ui-pal-txt"><b>{it.label}</b>{it.sub && <small>{it.sub}</small>}</span>
                      {it.external && <span className="ui-pal-tag">opens app</span>}
                    </li>
                  </React.Fragment>
                );
              })}
            </ul>
            <div className="ui-palette-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> choose</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>
          </div>
        </div>
      )}
    </>
  );
}

/** the drag handle at the right edge of the side navigation (also arrow keys; double-click: default width) */
export function NavResizer({ width, onResize, frame }: { width: number; onResize: (w: number) => void; frame: React.RefObject<HTMLDivElement> }) {
  const [drag, setDrag] = useState(false);
  const live = useRef(width);
  const start = (e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setDrag(true);
    const left = frame.current ? frame.current.getBoundingClientRect().left : 0;
    const move = (ev: PointerEvent): void => {
      live.current = clampW(ev.clientX - left);
      if (frame.current) frame.current.style.setProperty('--nav-w', live.current + 'px');
    };
    const up = (): void => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      setDrag(false);
      onResize(live.current);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const key = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); onResize(width - 16); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); onResize(width + 16); }
    else if (e.key === 'Home') { e.preventDefault(); onResize(NAV_W.min); }
    else if (e.key === 'End') { e.preventDefault(); onResize(NAV_W.max); }
  };
  return (
    <div className={'erp-nav-resize' + (drag ? ' drag' : '')} role="separator" aria-orientation="vertical" aria-label="Resize the side navigation"
      aria-valuemin={NAV_W.min} aria-valuemax={NAV_W.max} aria-valuenow={width} tabIndex={0}
      onPointerDown={start} onDoubleClick={() => onResize(NAV_W.def)} onKeyDown={key} title="Drag to resize · double-click: default width" />
  );
}
