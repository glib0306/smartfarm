// ERP land management (SRS 3.5, LM-001 .. LM-015) on the bird's-eye photo: land register of seed fields, parcels and
// facilities, allocation to organisation units, land grading, soil tests, land works and the change history.
import React, { ReactElement, useEffect, useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import { post, put } from '../server/frontend/src/api';
import FarmMap, { LegendItem, Point, centroid, useMapView } from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Option, PageTitle, Panel, StatusPill, Tabs, notify, notifyError } from '../server/frontend/src/components/ui';
import { Choice, Field, Kpi, NumInput, TextInput, orgOptions, r1, r2, money, useApi, useQueryParam } from '../server/frontend/src/components/common';
import AreaOverview from './AreaOverview';

type Row = Record<string, any>;
/** one unit of the land register: a seed field, a parcel or a facility, with its outline on the photo */
interface Unit extends Row { code: string; kind: string; points?: Point[] | null }
interface Org { id: number; parent_id: number | null; name: string }
type Coloring = { color: (u: Row) => string | null | undefined; legend: LegendItem[] };

const CLASS_COLORS: Record<string, string> = { cropland: '#2f9e6f', orchard: '#7b61c9', livestock: '#c9a227', water: '#3fa7b5', facility: '#8a6d4f' };
const GRADE_COLORS: Record<number, string> = { 1: '#0b5d2a', 2: '#2f8a4a', 3: '#6db36f', 4: '#b5d98c', 5: '#e6f2c9' };
const STATUS_COLORS: Record<string, string> = { active: '#2f9e6f', fallow: '#c9a227', reclamation: '#e07b39', retired: '#7b8a80' };
const ORG_COLORS = ['#2a78d6', '#e07b39', '#2f9e6f', '#c94f7c', '#7b61c9', '#c9a227', '#3fa7b5', '#8a6d4f', '#d1495b', '#5c8a2e', '#4d6fa8', '#b8735a'];
const STATUSES = ['active', 'fallow', 'reclamation', 'retired'];
const WORK_TYPES = ['reclamation', 'improvement', 'agroforestry', 'protection', 'consolidation', 'registration'];
const EVENT_LABEL: Record<string, string> = { registration: 'Registration', allocation: 'Allocation', cropping: 'Variety change', grading: 'Grading', land_use: 'Land use',
  status: 'Status', reclamation: 'Reclamation', improvement: 'Soil improvement', agroforestry: 'Agroforestry',
  protection: 'Land protection', consolidation: 'Consolidation' };
const NEUTRAL = '#b8c2bb';

function phColor(ph: number | null | undefined): string | null {
  if (ph === null || ph === undefined) return null;
  if (ph < 5.5) return '#c8641f';
  if (ph < 6.0) return '#e9a46a';
  if (ph <= 7.0) return '#cfd8d2';
  if (ph <= 7.5) return '#8fb8e6';
  return '#2a78d6';
}
const PH_LEGEND = [{ color: '#c8641f', label: 'pH < 5.5 acid' }, { color: '#e9a46a', label: '5.5 - 6.0' }, { color: '#cfd8d2', label: '6.0 - 7.0' },
  { color: '#8fb8e6', label: '7.0 - 7.5' }, { color: '#2a78d6', label: '> 7.5 alkaline' }];

function omColor(om: number | null | undefined): string | null {
  if (om === null || om === undefined) return null;
  if (om < 1.5) return '#e6f2c9';
  if (om < 2.0) return '#b5d98c';
  if (om < 2.5) return '#6db36f';
  if (om < 3.0) return '#2f8a4a';
  return '#0b5d2a';
}
const OM_LEGEND = [['< 1.5 %', '#e6f2c9'], ['1.5 - 2', '#b5d98c'], ['2 - 2.5', '#6db36f'], ['2.5 - 3', '#2f8a4a'], ['≥ 3 %', '#0b5d2a']].map(([l, c]) => ({ color: c, label: l }));

// colour of a land unit in each map mode, with the matching legend
function useColoring(mode: string, units: Unit[] | null | undefined): Coloring {
  return useMemo((): Coloring => {
    const orgs: string[] = [];
    (units || []).forEach((u) => { if (u.department_name && orgs.indexOf(u.department_name) < 0) orgs.push(u.department_name); });
    orgs.sort();
    const orgColor = (n: string | null | undefined) => (n ? ORG_COLORS[orgs.indexOf(n) % ORG_COLORS.length] : NEUTRAL);
    if (mode === 'grade') return { color: (u: Row) => GRADE_COLORS[u.grade] || null, legend: [1, 2, 3, 4, 5].map((g) => ({ color: GRADE_COLORS[g], label: 'Grade ' + g + (g === 1 ? ' (best)' : '') })) };
    if (mode === 'org') return { color: (u: Row) => (u.land_class === 'cropland' || u.land_class === 'orchard' || u.department_name ? orgColor(u.department_name) : null),
      legend: orgs.map((o) => ({ color: orgColor(o), label: o })).concat([{ color: NEUTRAL, label: 'Not allocated' }]) };
    if (mode === 'ph') return { color: (u: Row) => phColor(u.ph), legend: PH_LEGEND.concat([{ color: NEUTRAL, label: 'not tested' }]) };
    if (mode === 'om') return { color: (u: Row) => omColor(u.organic_matter), legend: OM_LEGEND };
    if (mode === 'status') return { color: (u: Row) => (u.land_class === 'cropland' ? STATUS_COLORS[u.status] : null),
      legend: STATUSES.map((s) => ({ color: STATUS_COLORS[s], label: s })) };
    return { color: (u: Row) => CLASS_COLORS[u.land_class], legend: Object.keys(CLASS_COLORS).map((k) => ({ color: CLASS_COLORS[k], label: k })) };
  }, [mode, units]);
}

function Areas({ units, color, selected, onSelect }: {
  units: Unit[]; color: Coloring['color']; selected: string | null; onSelect: (code: string | null) => void;
}): ReactElement {
  const { k } = useMapView();
  return <>{units.map((u) => {
    const c = color(u);
    if (!c || !u.points || u.points.length < 3) return null;
    const sel = selected === u.code;
    const [cx, cy] = centroid(u.points);
    return (
      <g key={u.code} onClick={(e) => { e.stopPropagation(); onSelect(u.code); }} style={{ cursor: 'pointer' }}>
        <polygon points={u.points.map((q) => q.join(',')).join(' ')} fill={c} fillOpacity={sel ? 0.8 : 0.55}
          stroke={sel ? '#ffe066' : '#fff'} strokeWidth={(sel ? 3 : 1) * k}>
          <title>{u.code} · {u.name} · {u.area_ha} ha</title>
        </polygon>
        {u.kind === 'parcel' && <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" className="lbl" style={{ fontSize: 10 * k }}>{u.code}</text>}
      </g>
    );
  })}</>;
}

function LandMap({ units, mode, selected, onSelect, height }: {
  units: Unit[]; mode: string; selected: string | null; onSelect: (code: string | null) => void; height?: number;
}): ReactElement {
  const { color, legend } = useColoring(mode, units);
  const fields = units.filter((u) => u.kind === 'field').map((u) => ({ ...u, id: u.field_id, soil_no: u.code }));
  const other = units.filter((u) => u.kind !== 'field');
  const selField = fields.find((f) => f.code === selected);
  return (
    <FarmMap<Row & { id: number }> fields={fields} height={height} selectedId={selField ? selField.id : null} onFieldClick={(f) => onSelect(f.code)} onMapClick={() => onSelect(null)}
      fillFor={(f) => color(f) || NEUTRAL} fieldOpacity={0.6} labelFor={(f) => [f.code]} showFeatures featureLabels={false} legend={legend}>
      <Areas units={other} color={color} selected={selected} onSelect={onSelect} />
    </FarmMap>
  );
}

const MODES: Option[] = [{ value: 'class', label: 'Land class' }, { value: 'org', label: 'Allocation' }, { value: 'grade', label: 'Land grade' },
  { value: 'status', label: 'Status' }, { value: 'ph', label: 'Soil pH' }, { value: 'om', label: 'Organic matter' }];

// ---------------------------------------------------------------- unit card (LM-014)
function UnitCard({ code, orgs, onChanged }: { code: string | null; orgs: Org[] | null | undefined; onChanged: () => void }): ReactElement {
  const [u, reload] = useApi<Row>(code ? '/erp/lm/units/' + encodeURIComponent(code) : null);
  const [f, setF] = useState<Row | null>(null);
  useEffect(() => { if (u) setF({ status: u.status, grade: u.grade, land_use: u.kind === 'field' ? null : u.land_use, department_id: u.department_id, reason: '' }); }, [u]);
  if (!code) return <div className="info-box">Click a field or parcel on the photo to open its land record.</div>;
  if (!u || !f) return <Loading />;
  const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  const editable = u.kind === 'field' || u.kind === 'parcel' || u.kind === 'orchard' || u.kind === 'livestock' || u.kind === 'greenhouse';
  async function save() {
    if (!u || !f) return;
    const body: Row = { status: f.status, grade: f.grade ? Number(f.grade) : null, department_id: f.department_id ? Number(f.department_id) : (u.kind === 'field' ? '' : null), reason: f.reason };
    if (u.kind !== 'field') body.land_use = f.land_use;
    try {
      const r = await put<{ events?: number }>(u.kind === 'field' ? '/erp/lm/fields/' + u.field_id : '/erp/lm/parcels/' + encodeURIComponent(u.code), body);
      notify(r.events ? r.events + ' change(s) recorded in the register history' : 'Nothing changed');
      reload(); onChanged();
    } catch (e) { notifyError(e); }
  }
  const soil = u.soil_tests[0];
  return (
    <div className="stack">
      <Panel title={u.code + ' · ' + u.name} extra={<StatusPill status={u.status} />}>
        <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <div className="kpi"><span className="l">Area</span><span className="v" style={{ fontSize: 18 }}>{r2(u.area_ha)} ha</span></div>
          <div className="kpi"><span className="l">Land use</span><span style={{ fontWeight: 600 }}>{u.land_use}</span></div>
          {u.kind === 'field' && <div className="kpi"><span className="l">Variety</span><span>{u.cultivar_name}</span></div>}
          {u.kind === 'field' && <div className="kpi"><span className="l">Water regime</span><span>{u.paddy ? 'Bunded paddy' : 'Dry land'}</span></div>}
          <div className="kpi"><span className="l">Soil (latest)</span><span>{soil ? `pH ${soil.ph} · OM ${soil.organic_matter} % · ${soil.texture || ''}` : 'not tested'}</span></div>
          <div className="kpi"><span className="l">Tested</span><span>{soil ? soil.sample_date : '-'}</span></div>
        </div>
        {editable && (
          <>
            <h4 style={{ margin: '12px 0 6px' }}>Change the record</h4>
            <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <Field label="Status"><Choice value={f.status} onChange={(v) => set('status', v)} options={STATUSES.map((s) => ({ value: s, label: s }))} /></Field>
              <Field label="Land grade"><Choice value={f.grade || ''} onChange={(v) => set('grade', v)} options={([{ value: '', label: '-' }] as Option[]).concat([1, 2, 3, 4, 5].map((g) => ({ value: g, label: 'Grade ' + g })))} /></Field>
              <Field label="Allocated to"><Choice value={f.department_id || ''} onChange={(v) => set('department_id', v)} options={orgOptions(orgs || [], u.kind === 'field' ? undefined : 'Not allocated')} /></Field>
              {u.kind !== 'field' && <Field label="Land use"><TextInput value={f.land_use} onChange={(v) => set('land_use', v)} /></Field>}
              <Field label="Reason / reference" wide><TextInput value={f.reason} onChange={(v) => set('reason', v)} /></Field>
            </div>
            <div className="actions"><Button className="btn btn-primary" variant="contained" color="primary" onClick={save}>Save change</Button></div>
          </>
        )}
      </Panel>
      {u.crop_history && u.crop_history.length > 0 && (
        <Panel title="Crop history">
          <DataTable rows={u.crop_history} maxHeight={180} columns={[{ key: 'year', label: 'Year', render: (r: Row) => String(r.year) }, { key: 'cultivar_name', label: 'Variety' },
            { key: 'yield_t_ha', label: 't/ha', align: 'right' }]} />
        </Panel>
      )}
      {u.planned && u.planned.length > 0 && (
        <Panel title="In production plans">
          <DataTable rows={u.planned} maxHeight={160} columns={[{ key: 'plan_no', label: 'Plan', render: (p: Row) => p.plan_no + ' v' + p.version },
            { key: 'status', label: 'Status', render: (p: Row) => <StatusPill status={p.status} /> }, { key: 'cultivar_name', label: 'Variety' },
            { key: 'target_yield_t_ha', label: 't/ha', align: 'right' }]} />
        </Panel>
      )}
      <Panel title={`History (${u.events.length})`}>
        <ul className="timeline">
          {u.events.map((e: Row) => (
            <li key={e.id}><b>{e.event_date}</b> · {EVENT_LABEL[e.event_type] || e.event_type}: {e.title}
              {(e.old_value || e.new_value) && <span className="muted"> ({e.old_value || '-'} → {e.new_value || '-'})</span>}
              {e.state !== 'done' && <> <StatusPill status={e.state} /></>}
              <div className="small muted">{e.recorded_by_name}{e.notes ? ' · ' + e.notes : ''}</div></li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- overview (LM-015)
// a small bar chart laid out as a table (left as a plain table: it is a chart, not a register)
function Bars({ rows, labelKey, total, colorFor }: {
  rows: Row[]; labelKey: string; total: number; colorFor?: (r: Row) => string;
}): ReactElement {
  return (
    <table className="table"><tbody>
      {rows.map((r) => (
        <tr key={r[labelKey]}>
          <td>{colorFor && <span className="swatch" style={{ background: colorFor(r) }} />}{r[labelKey]}</td>
          <td style={{ width: '45%' }}><div className="bar"><span style={{ width: (100 * r.ha / total) + '%', background: colorFor ? colorFor(r) : undefined }} /></div></td>
          <td style={{ textAlign: 'right' }}>{r1(r.ha)} ha</td>
          <td style={{ textAlign: 'right' }} className="muted">{Math.round(100 * r.ha / total)} %</td>
        </tr>
      ))}
    </tbody></table>
  );
}

function Overview({ units, onOpen }: { units: Unit[]; onOpen: (code: string) => void }): ReactElement {
  const [o] = useApi<Row>('/erp/lm/overview');
  const [mode, setMode] = useState('class');
  if (!o || !units) return <Loading />;
  const crop = o.by_status.reduce((a: number, r: Row) => a + r.ha, 0);
  const active = (o.by_status.find((s: Row) => s.status === 'active') || { ha: 0 }).ha;
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label="Land in the register" value={r1(o.total_ha)} unit="ha" sub={`${o.counts.fields} seed fields · ${o.counts.parcels} parcels · ${o.counts.other} other`} />
        <Kpi label="Cultivated land" value={r1(crop)} unit="ha" sub={`${r1(active)} ha in use`} />
        <Kpi label="Seed fields" value={o.counts.fields} sub={r1((o.by_class.find((c: Row) => c.land_class === 'cropland') || {}).ha) + ' ha cropland in all'} />
        <Kpi label="Soil tests" value={o.soil.tests} sub={'latest ' + (o.soil.last || '-')} />
        <Kpi label="Acid units (pH < 5.5)" value={o.soil.acidic_units} tone={o.soil.acidic_units ? 'bad' : 'good'} />
      </div>
      <div className="grid g-side-r">
        <Panel title="Land on the photo" extra={<Choice value={mode} onChange={setMode} options={MODES} />}>
          <LandMap units={units} mode={mode} selected={null} onSelect={(c) => c && onOpen(c)} />
        </Panel>
        <div className="stack">
          <Panel title="By land class"><Bars rows={o.by_class} labelKey="land_class" total={o.total_ha} colorFor={(r: Row) => CLASS_COLORS[r.land_class]} /></Panel>
          <Panel title="Cultivated land by grade"><Bars rows={o.by_grade.map((g: Row) => ({ ...g, label: 'Grade ' + g.grade }))} labelKey="label" total={crop} colorFor={(r: Row) => GRADE_COLORS[r.grade]} /></Panel>
          <Panel title="Cultivated land by unit"><Bars rows={o.by_org.sort((a: Row, b: Row) => b.ha - a.ha)} labelKey="organisation" total={crop} /></Panel>
        </div>
      </div>
      <Panel title="Recent land works">
        <DataTable rows={o.recent_works} rowKey={(e: Row) => e.id} columns={[{ key: 'event_date', label: 'Date' },
          { key: 'event_type', label: 'Type', render: (e: Row) => EVENT_LABEL[e.event_type] }, { key: 'code', label: 'Unit', render: (e: Row) => e.soil_no || e.feature_code },
          { key: 'title', label: 'Work' }, { key: 'area_ha', label: 'ha', align: 'right' }, { key: 'cost', label: 'Cost', align: 'right', render: (e: Row) => money(e.cost) },
          { key: 'state', label: 'State', render: (e: Row) => <StatusPill status={e.state} /> }]} />
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- register and allocation (LM-001 .. LM-005, LM-010)
function Register({ units, orgs, reload, mode: fixedMode, sel, setSel }: {
  units: Unit[]; orgs: Org[] | null | undefined; reload: () => void; mode?: string; sel: string | null; setSel: (code: string | null) => void;
}): ReactElement {
  const [mode, setMode] = useState(fixedMode || 'class');
  const [kind, setKind] = useState('');
  const [org, setOrg] = useState('');
  const rows = units.filter((u) => (!kind || (kind === 'other' ? u.kind !== 'field' && u.kind !== 'parcel' : u.kind === kind)) &&
    (!org || String(u.department_id) === org));
  const total = rows.reduce((a: number, u) => a + (u.area_ha || 0), 0);
  return (
    <div className="grid g-side-r">
      <div className="stack">
        <Panel title={fixedMode === 'org' ? 'Allocation of land to organisation units' : 'Land register on the photo'}
          extra={!fixedMode && <Choice value={mode} onChange={setMode} options={MODES} />}>
          <LandMap units={units} mode={mode} selected={sel} onSelect={setSel} />
        </Panel>
        <Panel title={`Register (${rows.length} units, ${r1(total)} ha)`} extra={
          <>
            <Choice value={kind} onChange={setKind} options={[{ value: '', label: 'All units' }, { value: 'field', label: 'Seed fields' },
              { value: 'parcel', label: 'Parcels' }, { value: 'other', label: 'Facilities & other' }]} />
            <Choice value={org} onChange={setOrg} options={orgOptions(orgs || [], 'Any organisation')} />
          </>}>
          <DataTable rows={rows} rowKey={(u) => u.code} selectedKey={sel === null ? undefined : sel} onRowClick={(u) => setSel(u.code)} maxHeight={420} columns={[
            { key: 'code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'land_use', label: 'Land use' },
            { key: 'area_ha', label: 'ha', align: 'right' }, { key: 'grade', label: 'Grade', align: 'right' },
            { key: 'department_name', label: 'Allocated to' }, { key: 'ph', label: 'pH', align: 'right' },
            { key: 'status', label: 'Status', render: (u: Row) => <StatusPill status={u.status} /> }]} />
        </Panel>
      </div>
      <UnitCard code={sel} orgs={orgs} onChanged={reload} />
    </div>
  );
}

// ---------------------------------------------------------------- soil (LM-006 .. LM-009)
function Soil({ units, reload }: { units: Unit[]; reload: () => void }): ReactElement {
  const [tests, reloadTests] = useApi<Row[]>('/erp/lm/soil');
  const [mode, setMode] = useState('ph');
  const [sel, setSel] = useState<string | null>(null);
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState<Row>({ sample_date: today, depth_cm: 20 });
  const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  const unit = units.find((u) => u.code === sel);
  async function save() {
    if (!unit) { notify('Choose the sampled field or parcel on the map', 'warning'); return; }
    try {
      const body: Row = { ...f };
      if (unit.kind === 'field') body.field_id = unit.field_id; else body.feature_code = unit.code;
      const r = await post<{ texture?: string }>('/erp/lm/soil', body);
      notify('Soil test recorded' + (r.texture ? ' (' + r.texture + ')' : ''));
      setF({ sample_date: today, depth_cm: 20 }); reloadTests(); reload();
    } catch (e) { notifyError(e); }
  }
  return (
    <div className="grid g-side-r">
      <div className="stack">
        <Panel title="Soil on the photo (latest test of each unit)" extra={<Choice value={mode} onChange={setMode} options={MODES.filter((m) => m.value === 'ph' || m.value === 'om')} />}>
          <LandMap units={units} mode={mode} selected={sel} onSelect={setSel} />
        </Panel>
        <Panel title="Soil tests">
          {!tests ? <Loading /> : <DataTable rows={tests} rowKey={(t) => t.id} maxHeight={400} onRowClick={(t: Row) => setSel(t.soil_no || t.feature_code)} columns={[
            { key: 'sample_date', label: 'Date' }, { key: 'unit', label: 'Unit', render: (t: Row) => t.soil_no || t.feature_code },
            { key: 'ph', label: 'pH', align: 'right' }, { key: 'organic_matter', label: 'OM %', align: 'right' },
            { key: 'n_mg_kg', label: 'N', align: 'right' }, { key: 'p_mg_kg', label: 'P', align: 'right' }, { key: 'k_mg_kg', label: 'K', align: 'right' },
            { key: 'moisture_pct', label: 'Moist. %', align: 'right' }, { key: 'ec_ds_m', label: 'EC', align: 'right' },
            { key: 'texture', label: 'Texture' }, { key: 'recorded_by_name', label: 'By' }]} />}
        </Panel>
      </div>
      <Panel title={unit ? 'New soil test: ' + unit.code + ' · ' + unit.name : 'New soil test'}>
        {!unit && <div className="info-box">Click the sampled field or parcel on the map.</div>}
        <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <Field label="Sample date"><TextField size="small" fullWidth type="date" value={f.sample_date} inputProps={{ max: today }} onChange={(e) => set('sample_date', e.target.value)} /></Field>
          <Field label="Depth (cm)"><NumInput value={f.depth_cm} onChange={(v) => set('depth_cm', v)} /></Field>
          <Field label="pH"><NumInput step="0.1" value={f.ph} onChange={(v) => set('ph', v)} /></Field>
          <Field label="Organic matter %"><NumInput step="0.01" value={f.organic_matter} onChange={(v) => set('organic_matter', v)} /></Field>
          <Field label="N mg/kg"><NumInput value={f.n_mg_kg} onChange={(v) => set('n_mg_kg', v)} /></Field>
          <Field label="P mg/kg"><NumInput value={f.p_mg_kg} onChange={(v) => set('p_mg_kg', v)} /></Field>
          <Field label="K mg/kg"><NumInput value={f.k_mg_kg} onChange={(v) => set('k_mg_kg', v)} /></Field>
          <Field label="Moisture %"><NumInput value={f.moisture_pct} onChange={(v) => set('moisture_pct', v)} /></Field>
          <Field label="EC dS/m (salinity)"><NumInput step="0.01" value={f.ec_ds_m} onChange={(v) => set('ec_ds_m', v)} /></Field>
          <Field label="Sand %"><NumInput value={f.sand_pct} onChange={(v) => set('sand_pct', v)} /></Field>
          <Field label="Silt %"><NumInput value={f.silt_pct} onChange={(v) => set('silt_pct', v)} /></Field>
          <Field label="Clay %" hint="sand + silt + clay = 100"><NumInput value={f.clay_pct} onChange={(v) => set('clay_pct', v)} /></Field>
          <Field label="Laboratory" wide><TextInput value={f.lab} onChange={(v) => set('lab', v)} /></Field>
        </div>
        <div className="actions"><Button className="btn btn-primary" variant="contained" color="primary" onClick={save} disabled={!unit}>Record test</Button></div>
        <div className="small muted">The newest test of a seed field updates its pH, organic matter and texture, which MES uses for fertility analysis.</div>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- land works and history (LM-011 .. LM-014)
function Works({ units, history }: { units: Unit[]; history?: boolean }): ReactElement {
  const [type, setType] = useState('');
  const [rows, reload] = useApi<Row[]>('/erp/lm/events' + (type ? '?type=' + type : ''));
  const [f, setF] = useState<Row | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  const types = history ? Object.keys(EVENT_LABEL) : WORK_TYPES;
  const shown = (rows || []).filter((e) => history || WORK_TYPES.indexOf(e.event_type) >= 0);
  const unit = units.find((u) => u.code === sel);
  async function save() {
    if (!unit) { notify('Choose the field or parcel on the map', 'warning'); return; }
    try {
      const body: Row = { ...f };
      if (unit.kind === 'field') body.field_id = unit.field_id; else body.feature_code = unit.code;
      await post('/erp/lm/events', body); notify('Land work recorded'); setF(null); reload();
    } catch (e) { notifyError(e); }
  }
  async function setState(e: Row, state: string) { try { await put('/erp/lm/events/' + e.id, { state }); reload(); } catch (err) { notifyError(err); } }
  return (
    <div className={history ? '' : 'grid g-side-r'}>
      <Panel title={history ? 'Land register history' : 'Land construction: reclamation, consolidation, protection, improvement, agroforestry'} extra={
        <>
          <Choice value={type} onChange={setType} options={([{ value: '', label: 'All types' }] as Option[]).concat(types.map((t) => ({ value: t, label: EVENT_LABEL[t] })))} />
          {!history && <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setF({ event_type: 'improvement', event_date: new Date().toISOString().slice(0, 10), state: 'planned', title: '' })}>+ New work</Button>}
        </>}>
        {!rows ? <Loading /> : <DataTable rows={shown} rowKey={(e: Row) => e.id} maxHeight={history ? 640 : 520} columns={[
          { key: 'event_date', label: 'Date' }, { key: 'event_type', label: 'Type', render: (e: Row) => EVENT_LABEL[e.event_type] || e.event_type },
          { key: 'code', label: 'Unit' }, { key: 'title', label: history ? 'Change' : 'Work' },
          history ? { key: 'values', label: 'From → to', render: (e: Row) => (e.old_value || e.new_value ? (e.old_value || '-') + ' → ' + (e.new_value || '-') : '') }
            : { key: 'cost', label: 'Cost', align: 'right', render: (e: Row) => money(e.cost) },
          { key: 'area_ha', label: 'ha', align: 'right' }, { key: 'recorded_by_name', label: 'By' },
          { key: 'state', label: 'State', render: (e: Row) => (!history && e.state !== 'done' ? (
            <Choice value={e.state} onChange={(v) => setState(e, v)} options={['planned', 'in_progress', 'done'].map((s) => ({ value: s, label: s.replace('_', ' ') }))} />)
            : <StatusPill status={e.state} />) },
          { key: 'notes', label: 'Notes', render: (e: Row) => <span className="small muted">{e.notes}</span> }]} />}
      </Panel>
      {!history && (
        <div className="stack">
          <Panel title="Where">
            <LandMap units={units} mode="class" selected={sel} onSelect={setSel} height={300} />
          </Panel>
          {f && (
            <Panel title={'New land work' + (unit ? ': ' + unit.code : '')}>
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <Field label="Type"><Choice value={f.event_type} onChange={(v) => set('event_type', v)} options={WORK_TYPES.map((t) => ({ value: t, label: EVENT_LABEL[t] }))} /></Field>
                <Field label="Date"><TextField size="small" fullWidth type="date" value={f.event_date} onChange={(e) => set('event_date', e.target.value)} /></Field>
                <Field label="Work" wide><TextInput value={f.title} onChange={(v) => set('title', v)} /></Field>
                <Field label="Area ha"><NumInput value={f.area_ha} onChange={(v) => set('area_ha', v)} /></Field>
                <Field label="Cost"><NumInput value={f.cost} onChange={(v) => set('cost', v)} /></Field>
                <Field label="State"><Choice value={f.state} onChange={(v) => set('state', v)} options={['planned', 'in_progress', 'done'].map((s) => ({ value: s, label: s.replace('_', ' ') }))} /></Field>
                <Field label="Notes" wide><TextInput value={f.notes} onChange={(v) => set('notes', v)} /></Field>
              </div>
              <div className="actions"><Button className="btn" onClick={() => setF(null)}>Cancel</Button><Button className="btn btn-primary" variant="contained" color="primary" onClick={save} disabled={!unit}>Save</Button></div>
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}

export default function LandPage(): ReactElement {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [sel, setSel] = useQueryParam('unit', '');
  const [units, reload] = useApi<Unit[]>('/erp/lm/register');
  const [orgs] = useApi<Org[]>('/erp/lm/orgs');
  const open = (code: string) => { setSel(code); setTab('register'); };
  return (
    <div>
      <PageTitle>Land management</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Overview' }, { key: 'register', label: 'Land register' }, { key: 'allocation', label: 'Allocation' },
        { key: 'soil', label: 'Soil' }, { key: 'works', label: 'Land works' }, { key: 'history', label: 'History' }]} active={tab} onChange={setTab} />
      {!units ? <Loading text="Loading the land register..." /> : (
        <>
          {tab === 'overview' && <><AreaOverview area="lm" /><div className="area-details"><Overview units={units} onOpen={open} /></div></>}
          {tab === 'register' && <Register units={units} orgs={orgs} reload={reload} sel={sel || null} setSel={setSel} />}
          {tab === 'allocation' && <Register units={units} orgs={orgs} reload={reload} mode="org" sel={sel || null} setSel={setSel} />}
          {tab === 'soil' && <Soil units={units} reload={reload} />}
          {tab === 'works' && <Works units={units} />}
          {tab === 'history' && <Works units={units} history />}
        </>
      )}
    </div>
  );
}
