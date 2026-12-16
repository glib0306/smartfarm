// Small shared UI building blocks on Material UI: notifications, panels, tabs, page titles, tables, dialogs, selects
// and status pills. Every app uses them, so they carry the app's MUI theme (theme/muiTheme.ts); the class names of
// the mock-up stylesheet (panel, tabs, table-wrap, pill-*) stay on them, so index.css still adds the mock-up details.
import React, { CSSProperties, ReactElement, ReactNode, useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import AlertTitle from '@mui/material/AlertTitle';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import MuiTab from '@mui/material/Tab';
import MuiTabs from '@mui/material/Tabs';
import Paper from '@mui/material/Paper';
import Slide from '@mui/material/Slide';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Icon, tabIcon } from './icons';
import { usePanelTools } from './panelTools';

export type Row = Record<string, any>;
export interface Column<T = Row> {
  key: string;
  label: ReactNode;
  align?: 'left' | 'right' | 'center';
  render?: (row: T) => ReactNode;
}
export interface TabDef { key: string; label: ReactNode; badge?: ReactNode; /** icon name (icons.tsx); by default from the key */ icon?: string }
export interface Option { value: string | number; label: string; grp?: string | number | null }

// ---------------------------------------------------------------- notifications
type Kind = 'success' | 'warning' | 'error';
interface Note { id: number; text: string; kind: Kind }
const listeners = new Set<(n: Note) => void>();

export function notify(text: string, kind: Kind = 'success'): void {
  const n: Note = { id: Date.now() + Math.random(), text, kind };
  listeners.forEach((l) => l(n));
}
export function notifyError(e: unknown): void {
  const err = e as { message?: string; warning?: boolean } | null;
  notify((err && err.message) || String(e), err && err.warning ? 'warning' : 'error');
}

const NOTE_TITLE: Record<Kind, string> = { success: 'Notice', warning: 'Warning', error: 'Error' };

/** the stack of notifications in the top right corner; each closes by itself or when clicked */
export function Notifier(): ReactElement {
  const [items, setItems] = useState<Note[]>([]);
  useEffect(() => {
    const l = (n: Note) => {
      setItems((s) => [...s, n]);
      setTimeout(() => setItems((s) => s.filter((x) => x.id !== n.id)), n.kind === 'success' ? 4000 : 7000);
    };
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  const close = (id: number) => setItems((s) => s.filter((x) => x.id !== id));
  return (
    <Box className="notifier" sx={{ zIndex: 1400 }} aria-live="polite">
      {items.map((n) => (
        <Slide key={n.id} direction="left" in mountOnEnter>
          <Alert className={'toast toast-' + n.kind} severity={n.kind} variant="outlined" onClick={() => close(n.id)}
            sx={{ bgcolor: 'background.paper', boxShadow: '0 6px 20px rgba(0,0,0,.16)', cursor: 'pointer' }}>
            <AlertTitle sx={{ mb: 0.25, fontWeight: 700 }}>{NOTE_TITLE[n.kind]}</AlertTitle>
            {n.text}
          </Alert>
        </Slide>
      ))}
    </Box>
  );
}

// ---------------------------------------------------------------- layout primitives
/** a titled card; every panel can be shown full screen, made taller or shorter and wider or narrower (panelTools) */
export function Panel({ title, extra, children, className = '', style }: {
  title?: ReactNode; extra?: ReactNode; children?: ReactNode; className?: string; style?: CSSProperties;
}): ReactElement {
  const name = typeof title === 'string' ? title : (className.trim() || 'panel');
  const pt = usePanelTools(name, style);
  return (
    <Paper component="section" ref={pt.ref} className={'panel ' + className + pt.className} style={pt.style} data-pt={name}>
      {(title || extra) ? (
        <header className="panel-head">
          <Typography variant="h3" component="h3">{title}</Typography>
          <div className="panel-extra">{extra}{pt.tools}</div>
        </header>
      ) : <div className="panel-float">{pt.tools}</div>}
      <div className="panel-body">{children}</div>
      {pt.handle}
      {pt.widthHandle}
    </Paper>
  );
}

/** a row of tabs with an icon each and an optional count badge */
export function Tabs({ tabs, active, onChange, small }: {
  tabs: TabDef[]; active: string; onChange: (key: string) => void; small?: boolean;
}): ReactElement {
  const known = tabs.some((t) => t.key === active);
  return (
    <MuiTabs className={'tabs' + (small ? ' tabs-small' : '')} value={known ? active : false} onChange={(_e, v: string) => onChange(v)}
      variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile sx={small ? { minHeight: 34 } : undefined}>
      {tabs.map((t) => (
        <MuiTab key={t.key} value={t.key} disableRipple className={'tab' + (active === t.key ? ' active' : '')}
          iconPosition="start" icon={<span className="tab-ico"><Icon name={t.icon || tabIcon(t.key)} size={16} /></span>}
          sx={small ? { minHeight: 34, py: 0.5, px: 1.25, fontSize: 13 } : undefined}
          label={<span>{t.label}{t.badge ? <span className="badge">{t.badge}</span> : null}</span>} />
      ))}
    </MuiTabs>
  );
}

export function PageTitle({ children, right }: { children?: ReactNode; right?: ReactNode }): ReactElement {
  return (
    <div className="page-title">
      <Typography variant="h2" component="h2">{children}</Typography>
      <div>{right}</div>
    </div>
  );
}

export function Warning({ children }: { children?: ReactNode }): ReactElement {
  return <Alert severity="warning" className="sf-warning" sx={{ mb: 1.5 }}>{children}</Alert>;
}

export function Loading({ text = 'Loading...' }: { text?: string }): ReactElement {
  return (
    <Box className="loading" sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
      <CircularProgress size={18} thickness={5} />
      <span>{text}</span>
    </Box>
  );
}

/** a sortable-looking compact table with a sticky head; rows may be clicked and one may be selected */
export function DataTable<T = Row>({ columns, rows, empty = 'No data', rowKey, onRowClick, selectedKey, maxHeight }: {
  columns: Column<T>[]; rows: T[]; empty?: ReactNode; rowKey?: (row: T) => string | number; onRowClick?: (row: T) => void;
  selectedKey?: string | number; maxHeight?: number | string;
}): ReactElement {
  return (
    <TableContainer className="table-wrap" style={maxHeight ? { maxHeight } : undefined}>
      <Table className="table" size="small" stickyHeader>
        <TableHead>
          <TableRow>{columns.map((c) => <TableCell key={c.key} align={c.align || 'left'}>{c.label}</TableCell>)}</TableRow>
        </TableHead>
        <TableBody>
          {rows.length === 0 && <TableRow><TableCell colSpan={columns.length} className="empty">{empty}</TableCell></TableRow>}
          {rows.map((r, i) => {
            const k = rowKey ? rowKey(r) : i;
            const selected = selectedKey !== undefined && selectedKey === k;
            return (
              <TableRow key={k} hover={!!onRowClick} selected={selected} onClick={onRowClick ? () => onRowClick(r) : undefined}
                className={(onRowClick ? 'clickable ' : '') + (selected ? 'selected' : '')}>
                {columns.map((c) => (
                  <TableCell key={c.key} align={c.align || 'left'}>{c.render ? c.render(r) : fmt((r as unknown as Row)[c.key])}</TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

export function fmt(v: unknown, digits = 2): string {
  if (v === null || v === undefined || v === '') return '-';
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, { maximumFractionDigits: digits });
  return String(v);
}

/** a dialog with a title, a close button and an optional row of buttons; Escape and a click outside close it */
export function Modal({ title, onClose, children, footer, wide }: {
  title: ReactNode; onClose: () => void; children?: ReactNode; footer?: ReactNode; wide?: boolean;
}): ReactElement {
  return (
    <Dialog open onClose={onClose} maxWidth={wide ? 'lg' : 'sm'} fullWidth scroll="paper"
      PaperProps={{ className: 'modal' + (wide ? ' modal-wide' : '') }}>
      <DialogTitle className="modal-head" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <span>{title}</span>
        <IconButton onClick={onClose} aria-label="Close" className="btn-icon">×</IconButton>
      </DialogTitle>
      <DialogContent className="modal-body" dividers>{children}</DialogContent>
      {footer && <DialogActions className="modal-foot">{footer}</DialogActions>}
    </Dialog>
  );
}

/** a labelled drop-down list; the value is passed on as text, as a native select would */
export function Select({ label, value, onChange, options, style }: {
  label?: ReactNode; value: unknown; onChange: (v: string) => void; options: Option[]; style?: CSSProperties;
}): ReactElement {
  const v = value === null || value === undefined ? '' : String(value);
  const known = v === '' || options.some((o) => String(o.value) === v);
  return (
    <label className="field-inline" style={style}>
      {label && <span>{label}</span>}
      <TextField select size="small" value={known ? v : ''} onChange={(e) => onChange(String(e.target.value))}
        SelectProps={{ displayEmpty: true, MenuProps: { PaperProps: { sx: { maxHeight: 360 } } } }} sx={{ minWidth: 120 }}>
        {options.map((o) => <MenuItem key={o.value} value={String(o.value)}>{o.label}</MenuItem>)}
      </TextField>
    </label>
  );
}

/** a coloured state label (index.css colours it per state: pill-approved, pill-fault, ...) */
export function StatusPill({ status }: { status: string | null | undefined }): ReactElement {
  return <Chip className={'pill pill-' + String(status).replace(/\s+/g, '_')} label={String(status).replace(/_/g, ' ')} size="small" />;
}

// Series palette (validated categorical order) shared by all charts.
export const SERIES = ['#2a78d6', '#e07b39', '#2f9e6f', '#c94f7c', '#7b61c9', '#c9a227', '#3fa7b5', '#8a6d4f',
  '#d1495b', '#5c8a2e', '#4d6fa8', '#b8735a'];
export const color = (i: number): string => SERIES[i % SERIES.length];
