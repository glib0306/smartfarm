// Horizontal resizing of panels: a handle at a panel's right edge moves the boundary between its grid column and the
// next one. The parent grid gets proportional columns (fr), so it still fits the window; in the one-column layout of
// narrow windows nothing is applied. The columns are kept in the browser, per page and grid; double-click restores them.
import React, { useEffect, useState } from 'react';

const KEY = 'sf.ui.gridCols';
const MIN_W = 220;
const WIDE = '(min-width: 1101px)';

function readAll(): { [k: string]: number[] } {
  try { return JSON.parse(window.localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; }
}
function save(id: string, cols: number[] | null): void {
  try {
    const all = readAll();
    if (cols === null) delete all[id]; else all[id] = cols;
    window.localStorage.setItem(KEY, JSON.stringify(all));
  } catch (e) { /* private mode */ }
}
const wide = (): boolean => window.matchMedia(WIDE).matches;

// the computed column widths of a grid (px), or null when it is not a grid of two or more columns
function columns(grid: HTMLElement): number[] | null {
  const cs = window.getComputedStyle(grid);
  if (cs.display !== 'grid') return null;
  const cols = cs.gridTemplateColumns.split(' ').map(parseFloat).filter((v) => isFinite(v));
  return cols.length >= 2 ? cols : null;
}

// the panel, or the wrapper around it, that is a cell of a multi-column grid (a few levels up at most)
function cellOf(el: HTMLElement): { cell: HTMLElement; grid: HTMLElement } | null {
  let c: HTMLElement | null = el;
  for (let i = 0; i < 3 && c && c.parentElement; i++) {
    const g = c.parentElement as HTMLElement;
    if (columns(g)) return { cell: c, grid: g };
    c = g;
  }
  return null;
}

// the column boundary at the cell's right edge: index k means between column k and k + 1 (null: the cell ends the row)
function boundary(cell: HTMLElement, grid: HTMLElement, cols: number[]): number | null {
  const gap = parseFloat(window.getComputedStyle(grid).columnGap) || 0;
  const left = grid.getBoundingClientRect().left + (parseFloat(window.getComputedStyle(grid).paddingLeft) || 0);
  const right = cell.getBoundingClientRect().right;
  let x = left;
  for (let k = 0; k < cols.length - 1; k++) {
    x += cols[k];
    if (Math.abs(x - right) < 4) return k;
    x += gap;
  }
  return null;
}

function gridId(grid: HTMLElement): string {
  const path = window.location.pathname + window.location.search.replace(/[?&](q|from|to)=[^&]*/g, '');
  const all = Array.prototype.filter.call(document.querySelectorAll('.grid'), (g: HTMLElement) => !!columns(g)) as HTMLElement[];
  return path + '|' + all.indexOf(grid) + '|' + (columns(grid) || []).length;
}

function apply(grid: HTMLElement, cols: number[] | null): void {
  grid.style.gridTemplateColumns = cols && wide() ? cols.map((w) => Math.round(w) + 'fr').join(' ') : '';
  window.dispatchEvent(new Event('resize'));
}

/** the right-edge handle of a panel; `off` hides it (full screen) */
export function usePanelWidth(ref: React.RefObject<HTMLElement>, off: boolean): React.ReactNode {
  const [can, setCan] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let ro: ResizeObserver | null = null;
    const check = (): void => {
      const c = cellOf(el);
      if (!c) { setCan(false); return; }
      // restore the columns saved for this grid (once per grid element)
      const g = c.grid as HTMLElement & { sfCols?: boolean };
      if (!g.sfCols) {
        g.sfCols = true;
        const saved = readAll()[gridId(g)];
        if (saved && saved.length === (columns(g) || []).length) apply(g, saved);
      }
      const cols = columns(c.grid);
      setCan(!!cols && wide() && boundary(c.cell, c.grid, cols) !== null);
    };
    const t = window.setTimeout(check, 0);
    if (el.parentElement && 'ResizeObserver' in window) { ro = new ResizeObserver(check); ro.observe(el.parentElement); }
    window.addEventListener('resize', check);
    return () => { window.clearTimeout(t); window.removeEventListener('resize', check); if (ro) ro.disconnect(); };
  }, [ref]);

  if (off || !can) return null;
  const start = (e: React.PointerEvent<HTMLDivElement>): void => {
    const el = ref.current;
    const c = el ? cellOf(el) : null;
    const cols0 = c ? columns(c.grid) : null;
    const k = c && cols0 ? boundary(c.cell, c.grid, cols0) : null;
    if (!el || !c || !cols0 || k === null || e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    let cols = cols0.slice();
    el.classList.add('panel-drag');
    const move = (ev: PointerEvent): void => {
      const pair = cols0[k] + cols0[k + 1];
      const a = Math.max(MIN_W, Math.min(pair - MIN_W, cols0[k] + ev.clientX - x0));
      cols = cols0.slice();
      cols[k] = a;
      cols[k + 1] = pair - a;
      c.grid.style.gridTemplateColumns = cols.map((w) => w + 'px').join(' ');
    };
    const up = (): void => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      el.classList.remove('panel-drag');
      apply(c.grid, cols);
      save(gridId(c.grid), cols);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };
  const reset = (): void => {
    const el = ref.current;
    const c = el ? cellOf(el) : null;
    if (!c) return;
    const id = gridId(c.grid);
    apply(c.grid, null);
    save(id, null);
  };
  const key = (e: React.KeyboardEvent): void => {
    const el = ref.current;
    const c = el ? cellOf(el) : null;
    const cols = c ? columns(c.grid) : null;
    const k = c && cols ? boundary(c.cell, c.grid, cols) : null;
    const d = e.key === 'ArrowRight' ? 32 : e.key === 'ArrowLeft' ? -32 : 0;
    if (!c || !cols || k === null || !d) return;
    e.preventDefault();
    const pair = cols[k] + cols[k + 1];
    cols[k] = Math.max(MIN_W, Math.min(pair - MIN_W, cols[k] + d));
    cols[k + 1] = pair - cols[k];
    const id = gridId(c.grid);
    apply(c.grid, cols);
    save(id, cols);
  };
  return (
    <div className="panel-resize-x" role="separator" aria-orientation="vertical" aria-label="Resize the panel's width (arrow keys; double-click: original width)" tabIndex={0}
      onPointerDown={start} onDoubleClick={reset} onKeyDown={key} title="Drag to change the width · double-click: original width" />
  );
}
