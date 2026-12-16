// ERP labour management: the employee directory, the employee profile (everything the farm keeps about one person:
// photo, personal details, contact and address, emergency contact, employment, background, career, education, family,
// certifications, training, skills, attendance, pay and labour safety) and the profile form for new and existing employees.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Button from '@mui/material/Button';
import { del, post, put } from '../../server/frontend/src/api';
import { Loading, Modal, StatusPill, notify, notifyError } from '../../server/frontend/src/components/ui';
import { money, r1, useApi } from '../../server/frontend/src/components/common';
import { BLUE, MonthBars, RecordForm, RefSelect, d10, useAction } from '../../server/frontend/src/components/kit';
import { Icon } from '../../server/frontend/src/components/icons';
import { Id } from './types';

type Row = Record<string, any>;
interface Meta { registers: Record<string, any>; options: Record<string, Array<{ value: any; label: string; grp?: any }>> }

export interface PersonRow {
  id: Id; employee_no: string; full_name: string; position: string; status: string; employment_type: string; skill_grade: number; gender: string | null;
  birth_date: string | null; hire_date: string | null; phone: string | null; email: string | null; department_id: Id; department_name: string; photo: string | null;
  valid_quals: number; expiring: number; education: string | null;
}

interface Profile extends Row {
  id: Id; employee_no: string; full_name: string; department_id: Id; department_name: string; position: string; status: string; employment_type: string;
  skill_grade: number; gender: string | null; birth_date: string | null; hire_date: string | null; photo: string | null;
  qualifications: Row[]; skills: Row[]; trainings: Row[]; safety: Row[]; family: Row[]; education: Row[]; career: Row[];
  pay: Array<{ period: string; workdays: number; hours: number; work_points: number; amount: number }>;
  attendance: Array<{ month: string; present: number; other: number; hours: number }>;
  year: { days: number; hours: number; attendance_pct: number | null; paid: number };
  household_members: Row[]; settlement: string | null;
}

// ------------------------------------------------------------------ helpers
const DAY = 86400000;
function yearsSince(day: string | null | undefined): number | null {
  if (!day) return null;
  const d = new Date(String(day).slice(0, 10) + 'T00:00:00');
  const now = new Date();
  let y = now.getFullYear() - d.getFullYear();
  if (now.getMonth() < d.getMonth() || (now.getMonth() === d.getMonth() && now.getDate() < d.getDate())) y -= 1;
  return y;
}
function span(from: string | null, to: string | null): string {
  if (!from) return '';
  const a = new Date(String(from).slice(0, 10) + 'T00:00:00').getTime();
  const b = to ? new Date(String(to).slice(0, 10) + 'T00:00:00').getTime() : Date.now();
  const months = Math.max(0, Math.round((b - a) / (DAY * 30.44)));
  const y = Math.floor(months / 12);
  const m = months % 12;
  return (y ? y + ' yr' + (y > 1 ? 's' : '') : '') + (y && m ? ' ' : '') + (m || !y ? m + ' mo' : '');
}
const cap = (s: string | null | undefined): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '-');
const GENDER: Record<string, string> = { M: 'Male', F: 'Female' };
function validity(expires: string | null): { k: string; label: string } {
  if (!expires) return { k: 'ok', label: 'No expiry' };
  const days = Math.round((new Date(String(expires).slice(0, 10) + 'T00:00:00').getTime() - Date.now()) / DAY);
  if (days < 0) return { k: 'bad', label: 'Expired' };
  if (days <= 60) return { k: 'warn', label: 'Expires in ' + days + ' d' };
  return { k: 'ok', label: 'Valid' };
}

/** a photo file as a square JPEG data URL of at most 400 x 400 (centre crop) */
export function photoFromFile(file: File): Promise<string> {
  return new Promise((ok, ko) => {
    if (!/^image\//.test(file.type)) { ko(new Error('Choose an image file (JPEG, PNG, WebP)')); return; }
    if (file.size > 15 * 1024 * 1024) { ko(new Error('The image is larger than 15 MB')); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.width, img.height);
      const out = Math.min(400, side);
      const c = document.createElement('canvas');
      c.width = out; c.height = out;
      const ctx = c.getContext('2d');
      if (!ctx) { ko(new Error('The image cannot be read')); return; }
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, out, out);
      URL.revokeObjectURL(url);
      ok(c.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => { URL.revokeObjectURL(url); ko(new Error('The image cannot be read')); };
    img.src = url;
  });
}

const HUES = [152, 205, 262, 330, 24, 190, 40, 290];
export function Avatar({ name, photo, size = 44, ring }: { name: string; photo?: string | null; size?: number; ring?: boolean }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join('');
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 997;
  const hue = HUES[h % HUES.length];
  const style: React.CSSProperties = { width: size, height: size, fontSize: Math.round(size * 0.38) };
  if (photo) return <img className={'ep-avatar' + (ring ? ' ring' : '')} src={photo} alt={name} style={style} />;
  return (
    <span className={'ep-avatar ep-initials' + (ring ? ' ring' : '')} aria-label={name} role="img"
      style={{ ...style, background: 'linear-gradient(135deg, hsl(' + hue + ' 62% 52%), hsl(' + ((hue + 40) % 360) + ' 70% 42%))' }}>{initials}</span>
  );
}

function Grade({ n }: { n: number }) {
  return (
    <span className="ep-grade" title={'Skill grade ' + n + ' of 6'} aria-label={'Skill grade ' + n + ' of 6'}>
      {[1, 2, 3, 4, 5, 6].map((i) => <i key={i} className={i <= n ? 'on' : ''} />)}<b>{n}</b>
    </span>
  );
}

// ------------------------------------------------------------------ the profile form (new and existing employees)
const SECTIONS = [
  { key: 'identity', label: 'Identity', icon: 'users' },
  { key: 'personal', label: 'Personal details', icon: 'info' },
  { key: 'contact', label: 'Contact & address', icon: 'map' },
  { key: 'emergency', label: 'Emergency contact', icon: 'alert' },
  { key: 'employment', label: 'Employment', icon: 'badge' },
  { key: 'background', label: 'Background', icon: 'log' }
];
const FORM_KEYS = ['full_name', 'gender', 'birth_date', 'national_id', 'nationality', 'birthplace', 'marital_status', 'blood_type', 'phone', 'email', 'address',
  'household_id', 'emergency_name', 'emergency_relation', 'emergency_phone', 'department_id', 'position', 'employment_type', 'status', 'hire_date', 'skill_grade',
  'user_id', 'background', 'notes'];

interface FormCtxT { v: Row; err: Record<string, string>; cols: Record<string, any>; set: (k: string) => (x: any) => void }
const FormCtx = React.createContext<FormCtxT | null>(null);
/** one field of the profile form: label, input (a text input unless given), hint or error */
function F({ k, label, children, wide, hint }: { k: string; label?: string; children?: React.ReactNode; wide?: boolean; hint?: string }) {
  const ctx = React.useContext(FormCtx) as FormCtxT;
  const c = ctx.cols[k] || {};
  const e = ctx.err[k];
  return (
    <label className={'ep-f' + (wide ? ' wide' : '') + (e ? ' err' : '')}>
      <span>{label || c.label}{c.required ? <em> *</em> : null}</span>
      {children || <TextField size="small" fullWidth type="text" value={ctx.v[k]} onChange={(x) => ctx.set(k)(x.target.value)} inputProps={{ maxLength: c.maxLength }} />}
      {e ? <small className="ep-err">{e}</small> : hint || c.hint ? <small>{hint || c.hint}</small> : null}
    </label>
  );
}

export function EmployeeForm({ meta, row, photo, onClose, onSaved }: { meta: Meta; row?: Row; photo?: string | null; onClose: () => void; onSaved: (id: Id) => void }) {
  const cols: Record<string, any> = {};
  meta.registers.employees.columns.forEach((c: any) => { cols[c.key] = c; });
  const [v, setV] = useState<Row>(() => {
    const o: Row = {};
    FORM_KEYS.forEach((k) => {
      const c = cols[k];
      o[k] = row ? (row[k] === null || row[k] === undefined ? '' : row[k]) : c && c.def !== undefined ? c.def : '';
    });
    if (o.birth_date) o.birth_date = String(o.birth_date).slice(0, 10);
    if (o.hire_date) o.hire_date = String(o.hire_date).slice(0, 10);
    return o;
  });
  const [pic, setPic] = useState<string | null>(photo || null);
  const [err, setErr] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState('identity');
  const body = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const set = (k: string) => (x: any) => { setV((o) => ({ ...o, [k]: x })); setErr((e) => { const n = { ...e }; delete n[k]; return n; }); };
  const opts = (k: string): string[] => (cols[k] && cols[k].options) || [];

  const check = (): Record<string, string> => {
    const e: Record<string, string> = {};
    if (!String(v.full_name).trim()) e.full_name = 'The name is required';
    if (!v.department_id) e.department_id = 'Choose the unit';
    if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) e.email = 'Not a valid e-mail address';
    ['phone', 'emergency_phone'].forEach((k) => { if (v[k] && !/^[+0-9 ()./-]{5,30}$/.test(v[k])) e[k] = 'Digits, spaces and + ( ) - only'; });
    if (v.birth_date && yearsSince(v.birth_date)! < 16) e.birth_date = 'Employees are at least 16 years old';
    if (v.hire_date && v.hire_date > new Date().toISOString().slice(0, 10)) e.hire_date = 'Today or earlier';
    return e;
  };
  const jump = (k: string): void => {
    setAt(k);
    const el = body.current && body.current.querySelector('#ep-sec-' + k);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const onScroll = (): void => {
    const b = body.current;
    if (!b) return;
    const top = b.getBoundingClientRect().top;
    let cur = SECTIONS[0].key;
    SECTIONS.forEach((s) => { const el = b.querySelector('#ep-sec-' + s.key); if (el && el.getBoundingClientRect().top - top < 80) cur = s.key; });
    setAt(cur);
  };
  const save = async (): Promise<void> => {
    const e = check();
    setErr(e);
    if (Object.keys(e).length) {
      const first = FORM_KEYS.find((k) => e[k]);
      const sec = first ? sectionOf(first) : 'identity';
      jump(sec);
      notify('Check the highlighted fields', 'warning');
      return;
    }
    const out: Row = {};
    FORM_KEYS.forEach((k) => { out[k] = v[k] === '' ? null : v[k]; });
    setBusy(true);
    try {
      const saved = (row ? await put('/erp/hr/r/employees/' + row.id, out) : await post('/erp/hr/r/employees', out)) as Row;
      if (pic !== (photo || null)) {
        if (pic) await put('/erp/hr/employees/' + saved.id + '/photo', { image: pic });
        else await del('/erp/hr/employees/' + saved.id + '/photo');
      }
      notify(row ? 'Profile saved' : 'Employee ' + saved.employee_no + ' added');
      onSaved(saved.id);
    } catch (x) { notifyError(x); } finally { setBusy(false); }
  };
  const choose = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) photoFromFile(f).then(setPic).catch(notifyError);
  };

  const sel = (k: string, labels?: Record<string, string>) => (
    <TextField select size="small" fullWidth value={v[k] === null || v[k] === undefined ? '' : v[k]} onChange={(e) => set(k)(e.target.value)} SelectProps={{ displayEmpty: true }}>
      {!(cols[k] && cols[k].required) && <MenuItem value="">-</MenuItem>}
      {opts(k).map((o) => <MenuItem key={o} value={o}>{labels && labels[o] ? labels[o] : cap(o)}</MenuItem>)}
    </TextField>
  );
  const age = yearsSince(v.birth_date);
  return (
    <Modal title={row ? 'Edit profile · ' + row.full_name : 'New employee'} onClose={onClose} wide
      footer={<>
        <span className="ep-foot-note">{row ? row.employee_no + ' · fields marked * are required' : 'The employee number is given when you save · fields marked * are required'}</span>
        <Button className="btn" onClick={onClose}>Cancel</Button>
        <Button className="btn btn-primary" variant="contained" color="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : row ? 'Save profile' : 'Add employee'}</Button>
      </>}>
      <FormCtx.Provider value={{ v, err, cols, set }}>
      <div className="ep-form">
        <aside className="ep-form-side">
          <div className="ep-photo-pick">
            <Avatar name={v.full_name || '?'} photo={pic} size={112} ring />
            <div className="row">
              <Button type="button" className="btn btn-sm" size="small" onClick={() => file.current && file.current.click()}><Icon name="photo" size={15} /> {pic ? 'Change' : 'Add photo'}</Button>
              {pic && <Button type="button" className="btn btn-sm" size="small" onClick={() => setPic(null)} aria-label="Remove the photo">Remove</Button>}
            </div>
            <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={choose} />
            <small>Square crop, 400 × 400 px</small>
          </div>
          <nav className="ep-steps" aria-label="Sections of the form">
            {SECTIONS.map((s) => {
              const bad = FORM_KEYS.some((k) => err[k] && sectionOf(k) === s.key);
              return (
                <button key={s.key} type="button" className={(at === s.key ? 'on' : '') + (bad ? ' bad' : '')} onClick={() => jump(s.key)}>
                  <Icon name={s.icon} size={16} />{s.label}{bad && <i aria-label="has errors">!</i>}
                </button>
              );
            })}
          </nav>
        </aside>
        <div className="ep-form-body" ref={body} onScroll={onScroll}>
          <section id="ep-sec-identity">
            <h4>Identity</h4>
            <div className="ep-grid">
              <F k="full_name" label="Full name" wide />
              <F k="gender">{sel('gender', GENDER)}</F>
              <F k="birth_date" hint={age !== null && age >= 0 ? age + ' years old' : undefined}><TextField size="small" fullWidth type="date" value={v.birth_date} onChange={(e) => set('birth_date')(e.target.value)} /></F>
              <F k="national_id" />
            </div>
          </section>
          <section id="ep-sec-personal">
            <h4>Personal details</h4>
            <div className="ep-grid">
              <F k="nationality" /><F k="birthplace" />
              <F k="marital_status">{sel('marital_status')}</F>
              <F k="blood_type">{sel('blood_type', {})}</F>
            </div>
          </section>
          <section id="ep-sec-contact">
            <h4>Contact &amp; address</h4>
            <div className="ep-grid">
              <F k="phone"><TextField size="small" fullWidth type="tel" value={v.phone} onChange={(e) => set('phone')(e.target.value)} placeholder="e.g. 0312-5283" /></F>
              <F k="email"><TextField size="small" fullWidth type="email" value={v.email} onChange={(e) => set('email')(e.target.value)} placeholder="name@example.org" /></F>
              <F k="address" wide><TextField size="small" fullWidth type="text" value={v.address} onChange={(e) => set('address')(e.target.value)} placeholder="Street, hamlet, district" /></F>
              <F k="household_id" label="Household" wide hint="The farm household the employee lives in">
                <RefSelect options={meta.options.households || []} value={v.household_id} onChange={set('household_id')} />
              </F>
            </div>
          </section>
          <section id="ep-sec-emergency">
            <h4>Emergency contact</h4>
            <div className="ep-grid">
              <F k="emergency_name" label="Name" /><F k="emergency_relation" label="Relation" />
              <F k="emergency_phone" label="Phone"><TextField size="small" fullWidth type="tel" value={v.emergency_phone} onChange={(e) => set('emergency_phone')(e.target.value)} /></F>
            </div>
          </section>
          <section id="ep-sec-employment">
            <h4>Employment</h4>
            <div className="ep-grid">
              <F k="department_id" label="Unit"><RefSelect options={meta.options.departments || []} value={v.department_id} onChange={set('department_id')} required /></F>
              <F k="position" />
              <F k="employment_type">{sel('employment_type')}</F>
              <F k="status">{sel('status')}</F>
              <F k="hire_date" hint={v.hire_date ? span(v.hire_date, null) + ' of service' : undefined}><TextField size="small" fullWidth type="date" value={v.hire_date} onChange={(e) => set('hire_date')(e.target.value)} /></F>
              <F k="skill_grade"><TextField size="small" fullWidth type="number" value={v.skill_grade} onChange={(e) => set('skill_grade')(e.target.value === '' ? '' : Number(e.target.value))} inputProps={{ min: 1, max: 6 }} /></F>
              <F k="user_id" wide><RefSelect options={meta.options.users || []} value={v.user_id} onChange={set('user_id')} /></F>
            </div>
          </section>
          <section id="ep-sec-background">
            <h4>Background</h4>
            <div className="ep-grid">
              <F k="background" wide hint="Personal summary: experience, strengths, languages, interests">
                <TextField size="small" fullWidth multiline minRows={5} value={v.background} inputProps={{ maxLength: 4000 }} onChange={(e) => set('background')(e.target.value)} />
              </F>
              <F k="notes" wide />
            </div>
          </section>
        </div>
      </div>
      </FormCtx.Provider>
    </Modal>
  );
}
function sectionOf(k: string): string {
  if (['full_name', 'gender', 'birth_date', 'national_id'].indexOf(k) >= 0) return 'identity';
  if (['nationality', 'birthplace', 'marital_status', 'blood_type'].indexOf(k) >= 0) return 'personal';
  if (['phone', 'email', 'address', 'household_id'].indexOf(k) >= 0) return 'contact';
  if (k.indexOf('emergency_') === 0) return 'emergency';
  if (['background', 'notes'].indexOf(k) >= 0) return 'background';
  return 'employment';
}

// ------------------------------------------------------------------ directory
export function PeopleDirectory({ onOpen, onNew, reloadKey }: { onOpen: (id: Id) => void; onNew: () => void; reloadKey?: unknown }) {
  const [rows, reload] = useApi<PersonRow[]>('/erp/hr/people');
  const [q, setQ] = useState('');
  const [unit, setUnit] = useState('');
  const [status, setStatus] = useState('active');
  const [kind, setKind] = useState('');
  const [view, setView] = useState<'cards' | 'list'>(() => (window.localStorage.getItem('sf.hr.peopleView') === 'list' ? 'list' : 'cards'));
  useEffect(() => { if (reloadKey) reload(); }, [reloadKey, reload]);
  useEffect(() => { try { window.localStorage.setItem('sf.hr.peopleView', view); } catch (e) { /* private mode */ } }, [view]);
  const units = useMemo(() => {
    const m: Record<string, string> = {};
    (rows || []).forEach((r) => { m[String(r.department_id)] = r.department_name; });
    return Object.keys(m).map((k) => ({ k, label: m[k] }));
  }, [rows]);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (rows || []).filter((r) => (!unit || String(r.department_id) === unit) && (!status || r.status === status) && (!kind || r.employment_type === kind)
      && words.every((w) => (r.full_name + ' ' + r.employee_no + ' ' + r.position + ' ' + r.department_name + ' ' + (r.phone || '') + ' ' + (r.email || '')).toLowerCase().indexOf(w) >= 0));
  }, [rows, q, unit, status, kind]);
  if (!rows) return <Loading />;
  const count = (st: string) => rows.filter((r) => r.status === st).length;
  return (
    <div className="ep-dir">
      <div className="ep-dir-bar">
        <div className="ep-search"><Icon name="search" size={16} /><TextField variant="standard" size="small" type="search" placeholder="Search name, number, position, phone…" value={q} onChange={(e) => setQ(e.target.value)}
          InputProps={{ disableUnderline: true }} inputProps={{ 'aria-label': 'Search employees' }} sx={{ flex: 1, minWidth: 0 }} /></div>
        <TextField select size="small" value={unit} onChange={(e) => setUnit(e.target.value)} SelectProps={{ displayEmpty: true }} inputProps={{ 'aria-label': 'Unit' }} sx={{ minWidth: 150 }}>
          <MenuItem value="">All units</MenuItem>{units.map((u) => <MenuItem key={u.k} value={u.k}>{u.label}</MenuItem>)}</TextField>
        <TextField select size="small" value={kind} onChange={(e) => setKind(e.target.value)} SelectProps={{ displayEmpty: true }} inputProps={{ 'aria-label': 'Employment' }} sx={{ minWidth: 150 }}>
          <MenuItem value="">Any employment</MenuItem>{['permanent', 'seasonal', 'contract', 'intern'].map((k) => <MenuItem key={k} value={k}>{cap(k)}</MenuItem>)}</TextField>
        <div className="ep-chips" role="radiogroup" aria-label="Status">
          {[['active', 'Active'], ['leave', 'On leave'], ['left', 'Left'], ['', 'All']].map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={status === k} className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>
              {l}<b>{k ? count(k) : rows.length}</b></button>
          ))}
        </div>
        <span className="ep-flex" />
        <div className="ep-view" role="radiogroup" aria-label="View">
          <button type="button" role="radio" aria-checked={view === 'cards'} className={view === 'cards' ? 'on' : ''} onClick={() => setView('cards')} title="Cards"><Icon name="grid" size={16} /></button>
          <button type="button" role="radio" aria-checked={view === 'list'} className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} title="List"><Icon name="list" size={16} /></button>
        </div>
        <Button className="btn btn-primary" variant="contained" color="primary" onClick={onNew}>+ New employee</Button>
      </div>
      <div className="ep-dir-count">{shown.length} of {rows.length} employees</div>
      {shown.length === 0 && <div className="ep-empty">No employee matches the filters.</div>}
      {view === 'cards' ? (
        <div className="ep-cards">
          {shown.map((r) => {
            const age = yearsSince(r.birth_date);
            return (
              <button key={r.id} type="button" className={'ep-card st-' + r.status} onClick={() => onOpen(r.id)}>
                <span className="ep-card-top">
                  <Avatar name={r.full_name} photo={r.photo} size={64} ring />
                  <StatusPill status={r.status} />
                </span>
                <b className="ep-card-name">{r.full_name}</b>
                <span className="ep-card-pos">{r.position}</span>
                <span className="ep-card-unit"><Icon name="org" size={13} />{r.department_name}</span>
                <span className="ep-card-facts">
                  <span title="Employee number">{r.employee_no}</span>
                  {age !== null && <span>{age} yrs</span>}
                  {r.hire_date && <span title={'Hired ' + r.hire_date}>{span(r.hire_date, null)}</span>}
                </span>
                <span className="ep-card-foot">
                  <Grade n={r.skill_grade} />
                  <span className={'ep-cert' + (r.expiring ? ' warn' : '')} title={r.valid_quals + ' valid certifications' + (r.expiring ? ', ' + r.expiring + ' expiring' : '')}>
                    <Icon name="badge" size={13} />{r.valid_quals}</span>
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="table-wrap">
          <Table className="table ep-list" size="small">
            <TableHead><TableRow><TableCell>Employee</TableCell><TableCell>Unit</TableCell><TableCell>Position</TableCell><TableCell>Employment</TableCell><TableCell>Age</TableCell><TableCell>Service</TableCell><TableCell>Grade</TableCell><TableCell>Contact</TableCell><TableCell>Status</TableCell></TableRow></TableHead>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r.id} onClick={() => onOpen(r.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(r.id); }}>
                  <TableCell><span className="ep-who"><Avatar name={r.full_name} photo={r.photo} size={34} /><span><b>{r.full_name}</b><small>{r.employee_no}</small></span></span></TableCell>
                  <TableCell>{r.department_name}</TableCell><TableCell>{r.position}</TableCell><TableCell>{cap(r.employment_type)}</TableCell>
                  <TableCell>{yearsSince(r.birth_date) === null ? '-' : yearsSince(r.birth_date)}</TableCell><TableCell>{r.hire_date ? span(r.hire_date, null) : '-'}</TableCell>
                  <TableCell><Grade n={r.skill_grade} /></TableCell><TableCell className="small">{r.phone || r.email || '-'}</TableCell><TableCell><StatusPill status={r.status} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ profile
const NAV = [
  { key: 'about', label: 'Overview' }, { key: 'career', label: 'Career' }, { key: 'education', label: 'Education' }, { key: 'family', label: 'Family' },
  { key: 'certs', label: 'Certifications' }, { key: 'skills', label: 'Skills & training' }, { key: 'work', label: 'Attendance & pay' }, { key: 'safety', label: 'Safety' }
];

function Facts({ items }: { items: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="ep-facts">
      {items.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v === null || v === undefined || v === '' ? <span className="muted">-</span> : v}</dd></React.Fragment>)}
    </dl>
  );
}

function Section({ id, title, icon, count, onAdd, addLabel, children }: { id: string; title: string; icon: string; count?: number; onAdd?: () => void; addLabel?: string; children: React.ReactNode }) {
  return (
    <section className="ep-sec" id={'ep-' + id}>
      <header>
        <span className="ep-sec-ico"><Icon name={icon} size={17} /></span>
        <h3>{title}</h3>{count !== undefined && <span className="ep-count">{count}</span>}
        <span className="ep-flex" />
        {onAdd && <Button type="button" className="btn btn-sm" size="small" onClick={onAdd}>+ {addLabel || 'Add'}</Button>}
      </header>
      <div className="ep-sec-body">{children}</div>
    </section>
  );
}

export function EmployeeProfile({ id, meta, onBack, onOpen }: { id: Id; meta: Meta | null; onBack: () => void; onOpen: (id: Id) => void }) {
  const [p, reload] = useApi<Profile>('/erp/hr/employees/' + id + '/card');
  const [form, setForm] = useState(false);
  const [rec, setRec] = useState<{ reg: string; row?: Row; label: string } | null>(null);
  const [run, busy] = useAction(reload);
  const [at, setAt] = useState('about');
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const on = (): void => {
      let cur = NAV[0].key;
      NAV.forEach((n) => { const el = document.getElementById('ep-' + n.key); if (el && el.getBoundingClientRect().top < 170) cur = n.key; });
      setAt(cur);
    };
    const main = document.querySelector('.main');
    const target: any = main && main.scrollHeight > main.clientHeight ? main : window;
    target.addEventListener('scroll', on, { passive: true });
    window.addEventListener('scroll', on, { passive: true });
    return () => { target.removeEventListener('scroll', on); window.removeEventListener('scroll', on); };
  }, [p]);
  if (p === undefined) return <div className="ep-empty">This employee could not be loaded. <Button className="btn btn-sm" size="small" onClick={onBack}>Back to the directory</Button></div>;
  if (!p || !meta) return <Loading />;

  const age = yearsSince(p.birth_date);
  const service = p.hire_date ? span(p.hire_date, null) : null;
  const add = (reg: string, label: string) => () => setRec({ reg, label });
  const open = (reg: string, label: string) => (row: Row) => setRec({ reg, row, label });
  const validQuals = p.qualifications.filter((q) => validity(q.expires_on).k !== 'bad').length;
  const upload = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) photoFromFile(f).then((img) => run(() => put('/erp/hr/employees/' + p.id + '/photo', { image: img }), 'Photo saved')).catch(notifyError);
  };
  const go = (k: string): void => {
    const el = document.getElementById('ep-' + k);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const career = p.career;
  const current = { id: 'now', organisation: 'SmartFarm Seed Farm', position: p.position, unit: p.department_name, from_date: p.hire_date, to_date: null, kind: 'internal', current: true };
  const hasCurrent = career.some((c) => c.kind === 'internal' && !c.to_date);
  const timeline: Row[] = hasCurrent || !p.hire_date ? career : [current as Row].concat(career);

  return (
    <div className="ep-page">
      <div className="ep-crumbs">
        <button type="button" className="ep-back" onClick={onBack}><span aria-hidden="true">‹</span> Employees</button>
        <span className="ep-flex" />
        <Button type="button" className="btn btn-sm" size="small" onClick={() => window.print()}><Icon name="log" size={15} /> Print profile</Button>
        <Button type="button" className="btn btn-sm btn-primary" variant="contained" color="primary" size="small" onClick={() => setForm(true)}><Icon name="settings" size={15} /> Edit profile</Button>
      </div>

      <header className="ep-hero">
        <div className="ep-hero-photo">
          <Avatar name={p.full_name} photo={p.photo} size={132} ring />
          <div className="ep-photo-acts">
            <button type="button" onClick={() => file.current && file.current.click()} disabled={busy} title={p.photo ? 'Change the photo' : 'Add a photo'}><Icon name="photo" size={15} /></button>
            {p.photo && <button type="button" disabled={busy} title="Remove the photo" onClick={() => { if (window.confirm('Remove the photo?')) run(() => del('/erp/hr/employees/' + p.id + '/photo'), 'Photo removed'); }}><Icon name="close" size={15} /></button>}
          </div>
          <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={upload} />
        </div>
        <div className="ep-hero-main">
          <div className="ep-hero-name">
            <h1>{p.full_name}</h1>
            <StatusPill status={p.status} />
            <span className="ep-tag">{cap(p.employment_type)}</span>
          </div>
          <div className="ep-hero-role">{p.position} · {p.department_name}</div>
          <div className="ep-hero-meta">
            <span><Icon name="key" size={14} />{p.employee_no}</span>
            {p.phone && <a href={'tel:' + p.phone}><Icon name="network" size={14} />{p.phone}</a>}
            {p.email && <a href={'mailto:' + p.email}><Icon name="link" size={14} />{p.email}</a>}
            {(p.address || p.settlement) && <span><Icon name="map" size={14} />{p.address || p.settlement}</span>}
          </div>
          <Grade n={p.skill_grade} />
        </div>
        <div className="ep-hero-stats">
          <div><b>{service || '-'}</b><span>Service{p.hire_date ? ' · since ' + d10(p.hire_date) : ''}</span></div>
          <div><b>{age === null ? '-' : age}</b><span>Age{p.birth_date ? ' · born ' + d10(p.birth_date) : ''}</span></div>
          <div><b>{p.year.attendance_pct === null ? '-' : r1(p.year.attendance_pct) + ' %'}</b><span>Attendance · 12 months</span></div>
          <div><b>{Math.round(p.year.hours).toLocaleString()} h</b><span>Worked · 12 months</span></div>
          <div><b>{money(p.year.paid)}</b><span>Paid · 12 months</span></div>
          <div><b>{validQuals}</b><span>Valid certifications</span></div>
        </div>
      </header>

      <nav className="ep-nav" aria-label="Sections of the profile">
        {NAV.map((n) => <button key={n.key} type="button" className={at === n.key ? 'on' : ''} onClick={() => go(n.key)}>{n.label}</button>)}
      </nav>

      <div className="ep-body">
        <aside className="ep-side">
          <Section id="about" title="Personal" icon="users">
            <Facts items={[
              ['Full name', p.full_name], ['Gender', p.gender ? GENDER[p.gender] || p.gender : null],
              ['Date of birth', p.birth_date ? d10(p.birth_date) + (age !== null ? ' (' + age + ')' : '') : null], ['Place of birth', p.birthplace],
              ['Nationality', p.nationality], ['National ID', p.national_id], ['Marital status', p.marital_status ? cap(p.marital_status) : null], ['Blood type', p.blood_type]
            ]} />
          </Section>
          <Section id="contact" title="Contact" icon="map">
            <Facts items={[
              ['Phone', p.phone ? <a href={'tel:' + p.phone}>{p.phone}</a> : null], ['E-mail', p.email ? <a href={'mailto:' + p.email}>{p.email}</a> : null],
              ['Address', p.address], ['Settlement', p.settlement],
              ['Household', p.household_no ? p.household_no + (p.head_name ? ' · head ' + p.head_name : '') : null]
            ]} />
          </Section>
          <Section id="emergency" title="Emergency contact" icon="alert">
            {p.emergency_name || p.emergency_phone ? (
              <div className="ep-emerg">
                <b>{p.emergency_name || '-'}</b>{p.emergency_relation && <span>{p.emergency_relation}</span>}
                {p.emergency_phone && <a href={'tel:' + p.emergency_phone}>{p.emergency_phone}</a>}
              </div>
            ) : <p className="ep-none">No emergency contact. <button type="button" className="ep-link" onClick={() => setForm(true)}>Add one</button></p>}
          </Section>
          <Section id="employment" title="Employment" icon="badge">
            <Facts items={[
              ['Number', p.employee_no], ['Unit', p.department_name], ['Position', p.position], ['Employment', cap(p.employment_type)],
              ['Hired', p.hire_date ? d10(p.hire_date) : null], ['Service', service], ['Skill grade', p.skill_grade + ' of 6'],
              ['Login account', p.username], ['Status', <StatusPill key="s" status={p.status} />]
            ]} />
          </Section>
        </aside>

        <div className="ep-main">
          <Section id="background" title="Background" icon="log">
            {p.background ? <p className="ep-bg">{p.background}</p> : <p className="ep-none">No background written yet. <button type="button" className="ep-link" onClick={() => setForm(true)}>Write it</button></p>}
            {p.notes && <p className="ep-notes"><b>Notes</b> {p.notes}</p>}
          </Section>

          <Section id="career" title="Career" icon="trend" count={timeline.length} onAdd={add('career', 'Career')} addLabel="Position">
            {timeline.length === 0 ? <p className="ep-none">No positions recorded.</p> : (
              <ol className="ep-time">
                {timeline.map((c) => (
                  <li key={c.id} className={c.kind === 'internal' ? 'in' : 'ex'}>
                    <button type="button" className="ep-time-card" onClick={c.current ? () => setForm(true) : () => open('career', 'Career')(c)}>
                      <span className="ep-time-when">{d10(c.from_date)} – {c.to_date ? d10(c.to_date) : 'now'}<small>{span(c.from_date, c.to_date)}</small></span>
                      <b>{c.position}</b>
                      <span>{c.organisation}{c.unit ? ' · ' + c.unit : ''}</span>
                      {c.duties && <p>{c.duties}</p>}
                      {c.leaving_reason && <small className="muted">Left: {c.leaving_reason}</small>}
                      <span className={'ep-kind ' + c.kind}>{c.current ? 'Current position' : c.kind === 'internal' ? 'This farm' : 'Previous employer'}</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </Section>

          <Section id="education" title="Education" icon="flask" count={p.education.length} onAdd={add('education', 'Education')} addLabel="Education">
            {p.education.length === 0 ? <p className="ep-none">No education recorded.</p> : (
              <div className="ep-edu">
                {p.education.map((e) => (
                  <button type="button" key={e.id} className="ep-edu-card" onClick={() => open('education', 'Education')(e)}>
                    <span className="ep-level">{cap(e.level)}</span>
                    <b>{e.institution}</b>
                    <span>{[e.field_of_study, e.award].filter(Boolean).join(' · ') || '-'}</span>
                    <small>{e.from_year || '?'} – {e.to_year || 'now'}{e.result ? ' · ' + e.result : ''}</small>
                  </button>
                ))}
              </div>
            )}
          </Section>

          <Section id="family" title="Family" icon="users" count={p.family.length} onAdd={add('family', 'Family member')} addLabel="Family member">
            {p.family.length === 0 ? <p className="ep-none">No family members recorded.</p> : (
              <div className="ep-fam">
                {p.family.map((f) => {
                  const a = yearsSince(f.birth_date);
                  return (
                    <button type="button" key={f.id} className="ep-fam-card" onClick={() => open('family', 'Family member')(f)}>
                      <Avatar name={f.full_name} size={40} />
                      <span className="ep-fam-txt">
                        <b>{f.full_name}</b>
                        <span>{cap(f.relation)}{a !== null ? ' · ' + a + ' yrs' : ''}{f.occupation ? ' · ' + f.occupation : ''}</span>
                        {(f.workplace || f.phone) && <small>{[f.workplace, f.phone].filter(Boolean).join(' · ')}</small>}
                      </span>
                      <span className="ep-fam-tags">
                        {Number(f.same_household) ? <i>Household</i> : null}{Number(f.dependent) ? <i className="dep">Dependent</i> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {p.household_members.length > 0 && (
              <div className="ep-hh">
                <span className="muted small">Also employed, same household:</span>
                {p.household_members.map((m) => (
                  <button key={m.id} type="button" className="ep-hh-chip" onClick={() => onOpen(m.id)}><Avatar name={m.full_name} size={22} />{m.full_name}<small>{m.position}</small></button>
                ))}
              </div>
            )}
          </Section>

          <Section id="certs" title="Certifications & qualifications" icon="badge" count={p.qualifications.length} onAdd={add('qualifications', 'Qualification')} addLabel="Certification">
            {p.qualifications.length === 0 ? <p className="ep-none">No certifications recorded.</p> : (
              <div className="ep-certs">
                {p.qualifications.map((q) => {
                  const st = validity(q.expires_on);
                  return (
                    <button type="button" key={q.id} className={'ep-cert-card ' + st.k} onClick={() => open('qualifications', 'Qualification')(q)}>
                      <span className="ep-cert-ico"><Icon name="badge" size={20} /></span>
                      <span className="ep-cert-txt">
                        <b>{q.qualification}</b>
                        <span>{cap(q.category)}{q.issuer ? ' · ' + q.issuer : ''}</span>
                        <small>{q.cert_no ? 'No. ' + q.cert_no + ' · ' : ''}Issued {d10(q.issued_on)}{q.expires_on ? ' · expires ' + d10(q.expires_on) : ''}</small>
                      </span>
                      <span className={'ep-valid ' + st.k}>{st.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </Section>

          <Section id="skills" title="Skills & training" icon="target" count={p.skills.length + p.trainings.length}>
            <div className="ep-two">
              <div>
                <div className="ep-sub"><b>Skill assessments</b><button type="button" className="ep-link" onClick={add('skills', 'Skill assessment')}>+ Assessment</button></div>
                {p.skills.length === 0 ? <p className="ep-none">No assessments.</p> : (
                  <ul className="ep-skills">
                    {p.skills.map((s) => (
                      <li key={s.id} onClick={() => open('skills', 'Skill assessment')(s)}>
                        <span><b>{s.skill}</b><small>{d10(s.assessed_on)}{s.assessor_name ? ' · ' + s.assessor_name : ''}</small></span>
                        <span className="ep-bar"><i style={{ width: Math.max(0, Math.min(100, Number(s.score))) + '%' }} /></span>
                        <span className="ep-score">{r1(s.score)}<small>grade {s.grade}</small></span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <div className="ep-sub"><b>Training</b><button type="button" className="ep-link" onClick={add('attendees', 'Training enrolment')}>+ Enrol</button></div>
                {p.trainings.length === 0 ? <p className="ep-none">No training.</p> : (
                  <ul className="ep-train">
                    {p.trainings.map((t) => (
                      <li key={t.code + t.start_date}>
                        <span><b>{t.title}</b><small>{t.code} · {d10(t.start_date)}{t.hours ? ' · ' + r1(t.hours) + ' h' : ''}</small></span>
                        <StatusPill status={t.result || t.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </Section>

          <Section id="work" title="Attendance & pay" icon="calendar">
            <div className="ep-two">
              <div>
                <div className="ep-sub"><b>Remuneration, last 12 months</b></div>
                {p.pay.length === 0 ? <p className="ep-none">No settled pay.</p> : (
                  <MonthBars rows={p.pay.slice().reverse().map((x) => ({ ...x, label: x.period.slice(2) }))} labelKey="label" height={170}
                    series={[{ key: 'amount', label: 'Amount', color: BLUE }]} />
                )}
              </div>
              <div>
                <div className="ep-sub"><b>Attendance by month</b></div>
                {p.attendance.length === 0 ? <p className="ep-none">No attendance recorded.</p> : (
                  <table className="table ep-att">
                    <thead><tr><th>Month</th><th className="num">Present</th><th className="num">Other</th><th className="num">Hours</th><th /></tr></thead>
                    <tbody>{p.attendance.map((a) => {
                      const share = a.present + a.other ? a.present / (a.present + a.other) : 0;
                      return <tr key={a.month}><td>{a.month}</td><td className="num">{a.present}</td><td className="num">{a.other}</td><td className="num">{r1(a.hours)}</td>
                        <td><span className="ep-bar sm"><i style={{ width: share * 100 + '%' }} /></span></td></tr>;
                    })}</tbody>
                  </table>
                )}
              </div>
            </div>
          </Section>

          <Section id="safety" title="Labour safety" icon="shield" count={p.safety.length} onAdd={add('safety', 'Safety record')} addLabel="Record">
            {p.safety.length === 0 ? <p className="ep-none">No safety records.</p> : (
              <ul className="ep-safety">
                {p.safety.map((s) => (
                  <li key={s.id} onClick={() => open('safety', 'Safety record')(s)}>
                    <span className="ep-time-when">{d10(s.record_date)}</span>
                    <span><b>{cap(s.kind)}</b> {s.description}{s.action_taken && <small>Action: {s.action_taken}</small>}</span>
                    {s.severity && s.severity !== 'none' && <StatusPill status={s.severity} />}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </div>

      {form && <EmployeeForm meta={meta} row={p} photo={p.photo} onClose={() => setForm(false)} onSaved={() => { setForm(false); reload(); }} />}
      {rec && (
        <RecordForm area="hr" reg={rec.reg} meta={meta as any} row={rec.row} label={rec.label + ' · ' + p.full_name}
          defaults={{ employee_id: p.id, department_id: p.department_id, record_date: new Date().toISOString().slice(0, 10) }} fixed={['employee_id']}
          onClose={() => setRec(null)} onSaved={() => { setRec(null); reload(); }} />
      )}
    </div>
  );
}
