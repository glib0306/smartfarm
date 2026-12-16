// Tools of every panel: full screen (the browser's full-screen mode, or the whole window where that is not available) and a
// handle at the bottom edge that makes the panel taller or shorter, and one at the right edge that makes it wider or narrower
// within its grid row (panelWidth). The height is kept in the browser, per page and panel.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { usePanelWidth } from './panelWidth';

const KEY = 'sf.ui.panelH';
const MIN_H = 120;

function readAll(): { [k: string]: number } {
  try { return JSON.parse(window.localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; }
}
function save(id: string, h: number | null): void {
  try {
    const all = readAll();
    if (h === null) delete all[id]; else all[id] = h;
    window.localStorage.setItem(KEY, JSON.stringify(all));
  } catch (e) { /* private mode */ }
}
const fsElement = (): Element | null => document.fullscreenElement || null;

export interface PanelState {
  ref: React.RefObject<HTMLElement>;
  full: boolean;
  height: number | null;
  className: string;
  style: React.CSSProperties | undefined;
  tools: React.ReactNode;
  handle: React.ReactNode;
  widthHandle: React.ReactNode;
}

/** state and controls of one panel; `name` (its title) tells the panels of a page apart */
export function usePanelTools(name: string, baseStyle?: React.CSSProperties): PanelState {
  const ref = useRef<HTMLElement>(null);
  const [id, setId] = useState('');
  const [full, setFull] = useState(false);
  const [max, setMax] = useState(false); // full window, where the full-screen mode is not available
  const [height, setHeight] = useState<number | null>(null);
  const [drag, setDrag] = useState(false);

  useEffect(() => {
    // the id is the page and the panel's place among the panels with the same title
    const el = ref.current;
    const path = window.location.pathname + window.location.search.replace(/[?&](q|from|to)=[^&]*/g, '');
    let n = 0;
    if (el) document.querySelectorAll('section.panel').forEach((p) => { if (p !== el && p.getAttribute('data-pt') === name && (p.compareDocumentPosition(el) & 4)) n += 1; });
    const key = path + '|' + name + '|' + n;
    setId(key);
    const h = readAll()[key];
    setHeight(typeof h === 'number' ? h : null);
  }, [name]);

  useEffect(() => {
    const on = (): void => { setFull(!!ref.current && fsElement() === ref.current); window.dispatchEvent(new Event('resize')); };
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  useEffect(() => {
    if (!max) return undefined;
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') setMax(false); };
    document.addEventListener('keydown', key);
    document.body.classList.add('panel-max-open');
    window.dispatchEvent(new Event('resize'));
    return () => { document.removeEventListener('keydown', key); document.body.classList.remove('panel-max-open'); window.dispatchEvent(new Event('resize')); };
  }, [max]);

  const toggleFull = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    if (full) { if (document.exitFullscreen) document.exitFullscreen().catch(() => undefined); return; }
    if (max) { setMax(false); return; }
    if (el.requestFullscreen && document.fullscreenEnabled) el.requestFullscreen().catch(() => setMax(true));
    else setMax(true);
  }, [full, max]);

  const start = (e: React.PointerEvent<HTMLDivElement>): void => {
    const el = ref.current;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const h0 = el.getBoundingClientRect().height;
    let h = h0;
    setDrag(true);
    const move = (ev: PointerEvent): void => {
      h = Math.max(MIN_H, Math.round(h0 + ev.clientY - y0));
      el.style.height = h + 'px';
    };
    const up = (): void => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      setDrag(false);
      setHeight(h);
      save(id, h);
      window.dispatchEvent(new Event('resize'));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };
  const resetH = (): void => {
    if (ref.current) ref.current.style.height = '';
    setHeight(null); save(id, null);
    window.dispatchEvent(new Event('resize'));
  };
  const key = (e: React.KeyboardEvent): void => {
    const el = ref.current;
    if (!el) return;
    const d = e.key === 'ArrowDown' ? 24 : e.key === 'ArrowUp' ? -24 : 0;
    if (!d) return;
    e.preventDefault();
    const h = Math.max(MIN_H, Math.round(el.getBoundingClientRect().height + d));
    setHeight(h); save(id, h);
    window.dispatchEvent(new Event('resize'));
  };

  const big = full || max;
  const widthHandle = usePanelWidth(ref, big);
  const className = (big ? ' panel-full' : '') + (max ? ' panel-max' : '') + (height !== null && !big ? ' panel-sized' : '') + (drag ? ' panel-drag' : '');
  const style = height !== null && !big ? Object.assign({}, baseStyle, { height }) : baseStyle;
  const tools = (
    <span className="panel-tools">
      {height !== null && !big && (
        <button type="button" onClick={resetH} title="Original height" aria-label="Original height"><Icon name="history" size={15} /></button>
      )}
      <button type="button" onClick={toggleFull} title={big ? 'Exit full screen (Esc)' : 'Full screen'} aria-label={big ? 'Exit full screen' : 'Full screen'} aria-pressed={big}>
        <Icon name={big ? 'shrink' : 'expand'} size={15} />
      </button>
    </span>
  );
  const handle = big ? null : (
    <div className="panel-resize" role="separator" aria-orientation="horizontal" aria-label="Resize the panel (arrow keys; double-click: original height)" tabIndex={0}
      onPointerDown={start} onDoubleClick={resetH} onKeyDown={key} title="Drag to resize · double-click: original height" />
  );
  return { ref, full: big, height, className, style, tools, handle, widthHandle };
}
