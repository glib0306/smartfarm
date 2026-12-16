// ERP production planning (SRS 3.2, PL-001 .. PL-046): plan tree of annual and seasonal plans, crop allocation per
// field on the bird's-eye photo with suitability and variety optimisation, production targets of the other
// enterprises, resource requirements by month with the water balance, approval with versions and history,
// plan review against MES execution and results, and the crop & variety master data.
import React, { ReactElement, useEffect, useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, del, post, put } from '../server/frontend/src/api';
import FarmMap from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Modal, Option, PageTitle, Panel, StatusPill, TabDef, Tabs, notify, notifyError } from '../server/frontend/src/components/ui';
import { Choice, Field, Kpi, MONTHS, NumInput, TextInput, dt, money, r1, r2, useApi, useQueryParam } from '../server/frontend/src/components/common';
import { allowed } from '../server/frontend/src/components/Shell';
import { FifteenPlan, FivePlan } from '../mes/PlanPages';
import Orders from '../mes/Orders';
import { AreaKpis } from './AreaOverview';

type Row = Record<string, any>;
/** a plan as /erp/pl/plans/:id returns it (lines, targets, resources, summary, history, ...) */
type Plan = Row;
/** /erp/pl/meta: cultivars, departments and what the user may do */
type Meta = Row;

const SECTIONS: Record<string, string> = { crops: 'Other crops', vegetables: 'Vegetables', fruit: 'Fruit', livestock: 'Livestock', sericulture: 'Sericulture', procurement: 'Procurement' };
const RES_LABEL: Record<string, string> = { labor: 'Labour', machinery: 'Machinery', material: 'Materials', water: 'Irrigation water', funding: 'Funding' };
const BLUE = '#2a78d6';
const ORANGE = '#c8641f';
const ACTION_LABEL: Record<string, string> = { created: 'Created', edited: 'Edited', submitted: 'Submitted for approval', approved: 'Approved', rejected: 'Rejected',
  withdrawn: 'Withdrawn', revised: 'New version', superseded: 'Superseded', closed: 'Closed', applied: 'Applied to land register',
  mes_submitted: 'MES schedule ratified' };

// ---------------------------------------------------------------- plan tree (PL-041)
function PlanTree({ tree, selected, onSelect }: { tree: Row | null | undefined; selected: string; onSelect: (id: number) => void }): ReactElement {
  if (!tree) return <Loading />;
  if (!tree.plans.length) return <div className="small muted">No plans for {tree.year}.</div>;
  return (
    <ul className="plan-tree">
      {tree.plans.map((p: Row) => (
        <li key={p.id}>
          <button className={String(selected) === String(p.id) ? 'on' : ''} onClick={() => onSelect(p.id)}>
            <span><b>{p.plan_no}</b> v{p.version} <StatusPill status={p.status} /></span>
            <span className="small muted">{p.name} · {r1(p.area_ha)} ha</span>
          </button>
          {p.children.length > 0 && (
            <ul className="plan-tree sub">
              {p.children.map((c: Row) => (
                <li key={c.id}>
                  <button className={String(selected) === String(c.id) ? 'on' : ''} onClick={() => onSelect(c.id)}>
                    <span>{c.crop === 'rice' ? 'Rice season' : 'Wheat season'} v{c.version} <StatusPill status={c.status} /></span>
                    <span className="small muted">{c.period_start} .. {c.period_end}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function NewPlan({ year, onClose, onCreated }: { year: number; onClose: () => void; onCreated: (id: number, year: number) => void }): ReactElement {
  const [f, setF] = useState<Row>({ year: year + 1, optimise: false, max_share: 0.5 });
  async function save() {
    try { const r = await post<Row>('/erp/pl/plans', f); notify(r.message); onCreated(r.id, f.year); } catch (e) { notifyError(e); }
  }
  return (
    <Modal title="New annual plan" onClose={onClose} footer={<><Button className="btn" onClick={onClose}>Cancel</Button><Button className="btn btn-primary" variant="contained" color="primary" onClick={save}>Create</Button></>}>
      <div className="form-grid">
        <Field label="Year"><NumInput value={f.year} onChange={(v) => setF({ ...f, year: v })} /></Field>
        <Field label="Name"><TextInput value={f.name} placeholder={'Annual production plan ' + f.year} onChange={(v) => setF({ ...f, name: v })} /></Field>
        <Field label="Mechanisation ratio" hint="0 = manual, 1 = fully mechanised"><NumInput step="0.05" value={f.mech_ratio} onChange={(v) => setF({ ...f, mech_ratio: v })} /></Field>
        <Field label="Varieties" wide>
          <FormControlLabel control={<Checkbox size="small" checked={f.optimise} onChange={(e) => setF({ ...f, optimise: e.target.checked })} />} label="Start from the optimised variety choice instead of the current one" />
        </Field>
      </div>
      <div className="small muted">The plan starts with every active seed field, its present work team and the planned yield the field's grade and soil allow.</div>
    </Modal>
  );
}

// ---------------------------------------------------------------- crop allocation on the photo (PL-002 .. PL-014)
function Allocation({ plan, meta, suit, onSaved }: { plan: Plan; meta: Meta; suit: Row[] | null | undefined; onSaved: () => void }): ReactElement {
  const [lines, setLines] = useState<Row[]>(plan.lines);
  const [sel, setSel] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [suggest, setSuggest] = useState<Row | null>(null);
  useEffect(() => { setLines(plan.lines); setDirty(false); }, [plan]);
  const editable = plan.can.edit;
  const cv = useMemo(() => { const m: Record<number, Row> = {}; meta.cultivars.forEach((c: Row) => { m[c.id] = c; }); return m; }, [meta]);
  const suitBy = useMemo(() => { const m: Record<number, Row> = {}; (suit || []).forEach((s) => { m[s.field_id] = s; }); return m; }, [suit]);
  const byField: Record<number, Row> = {};
  lines.forEach((l) => { byField[l.field_id] = l; });
  const mapFields = (suit || []).map((s) => ({ id: s.field_id, soil_no: s.soil_no, crop: s.crop }));
  const line = sel ? byField[sel] : null;
  const fs = sel ? suitBy[sel] : null;
  const usedVarieties = meta.cultivars.filter((c: Row) => lines.some((l) => l.cultivar_id === c.id));
  function change(fid: number, patch: Row) {
    setLines(lines.map((l) => (l.field_id === fid ? { ...l, ...patch } : l)));
    setDirty(true);
  }
  function setVariety(fid: number, cid: string) {
    const opt = suitBy[fid].options.find((o: Row) => o.cultivar_id === Number(cid));
    change(fid, { cultivar_id: Number(cid), crop: cv[Number(cid)].crop, cultivar_name: cv[Number(cid)].name, cultivar_color: cv[Number(cid)].color, target_yield_t_ha: opt ? opt.target_yield_t_ha : null, suitability: opt ? opt.score : null });
  }
  function addField(fid: number) {
    const s = suitBy[fid];
    const best = s.options.find((o: Row) => o.crop === s.crop && o.score > 0);
    setLines(lines.concat([{ field_id: fid, soil_no: s.soil_no, crop: best.crop, cultivar_id: best.cultivar_id, cultivar_name: best.cultivar_name,
      cultivar_color: cv[best.cultivar_id].color, area_ha: s.area_ha, target_yield_t_ha: best.target_yield_t_ha, suitability: best.score }]));
    setDirty(true);
  }
  async function save() {
    try {
      const body = lines.map((l) => ({ field_id: l.field_id, cultivar_id: l.cultivar_id, area_ha: l.area_ha, target_yield_t_ha: l.target_yield_t_ha,
        department_id: l.department_id, sowing_date: l.sowing_date, harvest_date: l.harvest_date, notes: l.notes }));
      await put('/erp/pl/plans/' + plan.id + '/lines', { lines: body });
      notify('Crop allocation saved'); onSaved();
    } catch (e) { notifyError(e); }
  }
  async function runSuggest(apply: boolean) {
    try {
      const r = await post<Row>('/erp/pl/plans/' + plan.id + '/suggest', { max_share: suggest ? suggest.max_share : 0.5, apply });
      if (apply) { notify('Optimised varieties applied'); setSuggest(null); onSaved(); } else setSuggest(r);
    } catch (e) { notifyError(e); }
  }
  return (
    <div className="grid g-side-r">
      <Panel title="Crop allocation on the photo" extra={
        <>
          {dirty && <span className="small" style={{ color: ORANGE }}>Unsaved changes</span>}
          {editable && <Button className="btn" onClick={() => runSuggest(false)}>Optimise varieties…</Button>}
          {editable && <Button className="btn btn-primary" variant="contained" color="primary" disabled={!dirty} onClick={save}>Save allocation</Button>}
        </>}>
        <FarmMap<Row & { id: number }> fields={mapFields} selectedId={sel} onFieldClick={(f) => setSel(f.id)} onMapClick={() => setSel(null)} fieldOpacity={0.65}
          fillFor={(f) => (byField[f.id] ? byField[f.id].cultivar_color : '#b8c2bb')}
          labelFor={(f) => (byField[f.id] ? [f.soil_no, cv[byField[f.id].cultivar_id].code + ' · ' + r1(byField[f.id].target_yield_t_ha) + ' t/ha'] : [f.soil_no, 'not planned'])}
          legend={usedVarieties.map((c: Row) => ({ color: c.color, label: c.name })).concat([{ color: '#b8c2bb', label: 'Not in the plan' }])} />
      </Panel>
      <div className="stack">
        {!fs && <div className="info-box">Click a field to see its suitability for every variety{editable ? ' and change the allocation' : ''}.</div>}
        {fs && (
          <Panel title={fs.soil_no + (line ? ' · ' + line.cultivar_name : ' · not in the plan')} extra={<span className="small muted">{r2(fs.area_ha)} ha · grade {fs.grade} · pH {fs.ph} · {fs.paddy ? 'paddy' : 'dry land'}</span>}>
            {line && (
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <Field label="Variety"><Choice value={line.cultivar_id} disabled={!editable} onChange={(v) => sel !== null && setVariety(sel, v)}
                  options={fs.options.filter((o: Row) => o.score > 0).map((o: Row) => ({ value: o.cultivar_id, label: o.cultivar_name + ' (' + Math.round(o.score * 100) + ' %)' }))} /></Field>
                <Field label="Area ha"><NumInput step="0.01" value={line.area_ha} disabled={!editable} onChange={(v) => sel !== null && change(sel, { area_ha: v })} /></Field>
                <Field label="Planned yield t/ha" hint={line.hist_yield_t_ha ? 'history ' + line.hist_yield_t_ha + ' t/ha' : null}>
                  <NumInput step="0.01" value={line.target_yield_t_ha} disabled={!editable} onChange={(v) => sel !== null && change(sel, { target_yield_t_ha: v })} /></Field>
                <Field label="Work team"><Choice value={line.department_id} disabled={!editable} onChange={(v) => sel !== null && change(sel, { department_id: Number(v) })}
                  options={meta.departments.filter((d: Row) => d.level === 3).map((d: Row) => ({ value: d.id, label: d.name }))} /></Field>
              </div>
            )}
            {editable && (line ? <div className="actions"><Button className="btn btn-danger" color="error" onClick={() => { setLines(lines.filter((l) => l.field_id !== sel)); setDirty(true); }}>Leave out of the plan</Button></div>
              : <div className="actions"><Button className="btn btn-primary" variant="contained" color="primary" onClick={() => sel !== null && addField(sel)}>Add to the plan</Button></div>)}
            <h4 style={{ margin: '10px 0 4px' }}>Suitability</h4>
            <DataTable rows={fs.options} rowKey={(o: Row) => o.cultivar_id} columns={[
              { key: 'cultivar_name', label: 'Variety', render: (o: Row) => <><span className="swatch" style={{ background: cv[o.cultivar_id].color }} />{o.cultivar_name}</> },
              { key: 'score', label: 'Fit', render: (o: Row) => <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }}><div className="bar"><span style={{ width: o.score * 100 + '%' }} /></div>{Math.round(o.score * 100)} %</div> },
              { key: 'target_yield_t_ha', label: 't/ha', align: 'right' },
              { key: 'reasons', label: 'Limits', render: (o: Row) => <span className="small muted">{o.reasons.join('; ')}</span> }]} />
          </Panel>
        )}
        <Panel title="Varieties in the plan">
          <DataTable rows={planSummary(lines, cv).varieties} rowKey={(v: Row) => v.cultivar_id} columns={[
            { key: 'cultivar_name', label: 'Variety', render: (v: Row) => <><span className="swatch" style={{ background: v.color }} />{v.cultivar_name}</> },
            { key: 'fields', label: 'Fields', align: 'right' }, { key: 'area_ha', label: 'ha', align: 'right', render: (v: Row) => r2(v.area_ha) },
            { key: 'share', label: 'Share of crop', align: 'right', render: (v: Row) => v.share + ' %' }]} />
        </Panel>
      </div>
      {suggest && (
        <Modal wide title="Optimised variety choice" onClose={() => setSuggest(null)} footer={
          <><Button className="btn" onClick={() => setSuggest(null)}>Close</Button>
            {editable && suggest.changes.length > 0 && <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => runSuggest(true)}>Apply {suggest.changes.length} changes</Button>}</>}>
          <div className="row" style={{ marginBottom: 10 }}>
            <Field label="Largest share of one variety in its crop">
              <Choice value={suggest.max_share} onChange={(v) => setSuggest({ ...suggest, max_share: Number(v) })}
                options={[0.34, 0.4, 0.5, 0.6, 0.75, 1].map((x) => ({ value: x, label: Math.round(x * 100) + ' %' }))} />
            </Field>
            <Button className="btn" onClick={() => runSuggest(false)}>Recalculate</Button>
          </div>
          <div className="kpi-row">
            <Kpi label="Seed output now" value={r1(suggest.before.seed_output_t)} unit="t" />
            <Kpi label="Seed output optimised" value={r1(suggest.after.seed_output_t)} unit="t" />
            <Kpi label="Seed revenue now" value={money(suggest.before.revenue)} />
            <Kpi label="Seed revenue optimised" value={money(suggest.after.revenue)} tone={suggest.after.revenue > suggest.before.revenue ? 'good' : null}
              sub={(suggest.after.revenue >= suggest.before.revenue ? '+' : '') + money(suggest.after.revenue - suggest.before.revenue)} />
          </div>
          <div className="small muted" style={{ marginBottom: 8 }}>Each field keeps its crop (water regime and rotation); the variety with the highest expected seed value is chosen within the share limit, which keeps the seed programme diverse.</div>
          <DataTable rows={suggest.changes} rowKey={(c: Row) => c.field_id} empty="The current choice is already the best within the share limit" maxHeight={340} columns={[
            { key: 'soil_no', label: 'Field' }, { key: 'from', label: 'From' }, { key: 'to', label: 'To' },
            { key: 'from_yield', label: 't/ha before', align: 'right' }, { key: 'to_yield', label: 't/ha after', align: 'right' }]} />
        </Modal>
      )}
    </div>
  );
}

function planSummary(lines: Row[], cv: Record<number, Row>): { varieties: Row[] } {
  const crop: Record<string, number> = {};
  const v: Record<number, Row> = {};
  lines.forEach((l) => {
    crop[l.crop] = (crop[l.crop] || 0) + Number(l.area_ha);
    const x = v[l.cultivar_id] = v[l.cultivar_id] || { cultivar_id: l.cultivar_id, cultivar_name: cv[l.cultivar_id].name, color: cv[l.cultivar_id].color, crop: l.crop, fields: 0, area_ha: 0 };
    x.fields++; x.area_ha += Number(l.area_ha);
  });
  return { varieties: Object.keys(v).map((k) => ({ ...v[Number(k)], share: Math.round(100 * v[Number(k)].area_ha / crop[v[Number(k)].crop]) })) };
}

// ---------------------------------------------------------------- production targets (PL-015 .. PL-032)
function Targets({ plan, meta, onSaved }: { plan: Plan; meta: Meta; onSaved: () => void }): ReactElement {
  const [rows, setRows] = useState<Row[]>(plan.targets);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setRows(plan.targets); setDirty(false); }, [plan]);
  const editable = plan.can.edit;
  const set = (i: number, k: string, v: unknown) => { setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r))); setDirty(true); };
  async function save() {
    try { await put('/erp/pl/plans/' + plan.id + '/targets', { targets: rows }); notify('Production targets saved'); onSaved(); } catch (e) { notifyError(e); }
  }
  const depts = ([{ value: '', label: '-' }] as Option[]).concat(meta.departments.map((d: Row) => ({ value: d.id, label: d.name })));
  return (
    <Panel title="Production targets of the other enterprises" extra={editable && (
      <>
        <Button className="btn" onClick={() => { setRows(rows.concat([{ section: 'vegetables', item: '', quantity: 0, unit: 't' }])); setDirty(true); }}>+ Add line</Button>
        <Button className="btn btn-primary" variant="contained" color="primary" disabled={!dirty} onClick={save}>Save targets</Button>
      </>)}>
      <TableContainer className="table-wrap" style={{ maxHeight: 560 }}>
        <Table className="table" size="small" stickyHeader>
          <TableHead><TableRow><TableCell>Section</TableCell><TableCell>Item</TableCell><TableCell align="right">Area ha</TableCell><TableCell align="right">Quantity</TableCell><TableCell>Unit</TableCell><TableCell>Responsible</TableCell><TableCell>Notes</TableCell>{editable && <TableCell />}</TableRow></TableHead>
          <TableBody>
            {rows.length === 0 && <TableRow><TableCell colSpan={8} className="empty">No targets</TableCell></TableRow>}
            {rows.map((r, i) => (editable ? (
              <TableRow key={i}>
                <TableCell><Choice value={r.section} onChange={(v) => set(i, 'section', v)} options={Object.keys(SECTIONS).map((s) => ({ value: s, label: SECTIONS[s] }))} /></TableCell>
                <TableCell><TextInput value={r.item} onChange={(v) => set(i, 'item', v)} /></TableCell>
                <TableCell><NumInput className="cell" value={r.area_ha} onChange={(v) => set(i, 'area_ha', v)} /></TableCell>
                <TableCell><NumInput className="cell" value={r.quantity} onChange={(v) => set(i, 'quantity', v)} /></TableCell>
                <TableCell><TextInput className="cell" style={{ width: 70 }} value={r.unit} onChange={(v) => set(i, 'unit', v)} /></TableCell>
                <TableCell><Choice value={r.department_id || ''} onChange={(v) => set(i, 'department_id', v ? Number(v) : null)} options={depts} /></TableCell>
                <TableCell><TextInput value={r.notes} onChange={(v) => set(i, 'notes', v)} /></TableCell>
                <TableCell><IconButton className="btn-icon" size="small" title="Remove" aria-label="Remove" onClick={() => { setRows(rows.filter((x, j) => j !== i)); setDirty(true); }}>×</IconButton></TableCell>
              </TableRow>
            ) : (
              <TableRow key={i}>
                <TableCell>{SECTIONS[r.section]}</TableCell><TableCell>{r.item}</TableCell><TableCell align="right">{r.area_ha === null ? '-' : r2(r.area_ha)}</TableCell>
                <TableCell align="right">{r1(r.quantity)}</TableCell><TableCell>{r.unit}</TableCell><TableCell>{r.department_name}</TableCell><TableCell className="small muted">{r.notes}</TableCell>
              </TableRow>
            )))}
          </TableBody>
        </Table>
      </TableContainer>
    </Panel>
  );
}

// ---------------------------------------------------------------- resources by month (PL-033 .. PL-040)
function Resources({ plan }: { plan: Plan }): ReactElement {
  const [type, setType] = useState('labor');
  const months = MONTHS.map((m, i) => {
    const o: Row = { month: m };
    plan.resources.filter((r: Row) => r.month === i + 1 && r.resource_type === type).forEach((r: Row) => { o.qty = (o.qty || 0) + r.quantity; o.cost = (o.cost || 0) + r.cost; });
    return o;
  });
  const items = (plan.resource_totals.find((t: Row) => t.resource_type === type) || { items: [] }).items;
  const unit = (plan.resources.find((r: Row) => r.resource_type === type) || {}).unit;
  const water = plan.water.map((w: Row) => ({ month: MONTHS[w.month - 1], required: w.required_m3, available: w.available_m3, util: w.utilisation_pct }));
  const short = plan.water.filter((w: Row) => w.balance_m3 < 0);
  const stored = plan.status !== 'draft' && plan.status !== 'rejected';
  return (
    <div className="stack">
      <div className="kpi-row">
        {plan.resource_totals.map((t: Row) => (
          <Kpi key={t.resource_type} label={RES_LABEL[t.resource_type]} value={t.resource_type === 'material' ? t.items.length + ' items' : r1(t.quantity)}
            unit={t.resource_type === 'material' ? null : t.resource_type === 'funding' ? null : t.unit} sub={'cost ' + money(t.cost)} />
        ))}
      </div>
      <div className="small muted">{stored ? 'Figures as calculated when the plan was submitted.' : 'Calculated live from the crop allocation, the process norms (mechanisation ratio ' + plan.mech_ratio + ') and the irrigation norms.'}</div>
      <div className="grid g2">
        <Panel title={(type === 'material' ? 'Material cost' : RES_LABEL[type]) + ' by month'} extra={
          <Choice value={type} onChange={setType} options={Object.keys(RES_LABEL).map((k) => ({ value: k, label: RES_LABEL[k] }))} />}>
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={months} margin={{ top: 6, right: 8, left: 8, bottom: 0 }}>
              <CartesianGrid stroke="#e6ece8" vertical={false} />
              <XAxis dataKey="month" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} width={64} tickFormatter={(v: number) => v.toLocaleString()} />
              <Tooltip<string | number, string> formatter={(v: string | number) => [Math.round(Number(v)).toLocaleString(), type === 'material' ? 'cost' : unit]} />
              <Bar dataKey={type === 'material' ? 'cost' : 'qty'} name={type === 'material' ? 'cost' : unit} fill={BLUE} radius={[4, 4, 0, 0]} maxBarSize={28} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>
        <Panel title="Irrigation water: required against pump capacity" extra={<span className="small muted">{r1(plan.water_supply.pump_flow_m3h)} m³/h · {plan.water_supply.hours_per_day} h/day</span>}>
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={water} margin={{ top: 6, right: 8, left: 8, bottom: 0 }} barGap={2}>
              <CartesianGrid stroke="#e6ece8" vertical={false} />
              <XAxis dataKey="month" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} width={72} tickFormatter={(v: number) => (v / 1000).toLocaleString() + 'k'} />
              <Tooltip<string | number, string> formatter={(v: string | number, n: string) => [Math.round(Number(v)).toLocaleString() + ' m³', n]} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="required" name="Required" fill={BLUE} radius={[4, 4, 0, 0]} maxBarSize={18} />
              <Bar dataKey="available" name="Pumps can deliver" fill={ORANGE} radius={[4, 4, 0, 0]} maxBarSize={18} />
            </BarChart>
          </ResponsiveContainer>
          {short.length > 0 ? <Alert severity="warning" className="warning-box" style={{ marginTop: 8 }}>Water shortage in {short.map((w: Row) => MONTHS[w.month - 1]).join(', ')}: plan extra pumping hours, storage or a smaller rice area.</Alert>
            : <div className="small muted" style={{ marginTop: 6 }}>The pumping stations cover the irrigation requirement in every month.</div>}
        </Panel>
      </div>
      <Panel title={RES_LABEL[type] + ' by item'}>
        <DataTable rows={items} rowKey={(r: Row) => r.item} columns={[{ key: 'item', label: 'Item' }, { key: 'quantity', label: 'Quantity', align: 'right', render: (r: Row) => r1(r.quantity) },
          { key: 'unit', label: 'Unit' }, { key: 'cost', label: 'Cost', align: 'right', render: (r: Row) => money(r.cost) }]} />
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- crops summary
function Summary({ plan }: { plan: Plan }): ReactElement {
  const s = plan.summary;
  return (
    <div className="stack">
      <div className="grid g2">
        <Panel title="Seed crops">
          <DataTable rows={s.crops} rowKey={(c: Row) => c.crop} columns={[
            { key: 'crop', label: 'Crop' }, { key: 'fields', label: 'Fields', align: 'right' }, { key: 'area_ha', label: 'ha', align: 'right', render: (c: Row) => r2(c.area_ha) },
            { key: 'target_yield_t_ha', label: 'Planned t/ha', align: 'right' }, { key: 'hist_yield_t_ha', label: 'History t/ha', align: 'right' },
            { key: 'expected_t', label: 'Harvest t', align: 'right', render: (c: Row) => r1(c.expected_t) },
            { key: 'seed_output_t', label: 'Seed output t', align: 'right', render: (c: Row) => r1(c.seed_output_t) },
            { key: 'seed_required_t', label: 'Seed needed t', align: 'right', render: (c: Row) => r1(c.seed_required_t) }]} />
        </Panel>
        <Panel title="By production unit">
          <DataTable rows={s.units} rowKey={(u: Row) => u.department_id} columns={[{ key: 'department_name', label: 'Unit' }, { key: 'fields', label: 'Fields', align: 'right' },
            { key: 'area_ha', label: 'ha', align: 'right' }, { key: 'expected_t', label: 'Harvest t', align: 'right', render: (u: Row) => r1(u.expected_t) }]} />
        </Panel>
      </div>
      <Panel title={`Fields (${plan.lines.length})`}>
        <DataTable rows={plan.lines} rowKey={(l: Row) => l.field_id} maxHeight={420} columns={[
          { key: 'soil_no', label: 'Field' }, { key: 'cultivar_name', label: 'Variety', render: (l: Row) => <><span className="swatch" style={{ background: l.cultivar_color }} />{l.cultivar_name}</> },
          { key: 'department_name', label: 'Team' }, { key: 'area_ha', label: 'ha', align: 'right' },
          { key: 'suitability', label: 'Fit', align: 'right', render: (l: Row) => (l.suitability === null ? '-' : Math.round(l.suitability * 100) + ' %') },
          { key: 'target_yield_t_ha', label: 'Planned t/ha', align: 'right' }, { key: 'hist_yield_t_ha', label: 'History', align: 'right' },
          { key: 'yield_vs_hist_pct', label: 'vs history', align: 'right', render: (l: Row) => (l.yield_vs_hist_pct === null ? '-' : (l.yield_vs_hist_pct > 0 ? '+' : '') + l.yield_vs_hist_pct + ' %') },
          { key: 'seed_output_t', label: 'Seed t', align: 'right' }, { key: 'seed_required_t', label: 'Seed needed t', align: 'right' },
          { key: 'sowing_date', label: 'Sowing' }, { key: 'harvest_date', label: 'Harvest' }]} />
      </Panel>
    </div>
  );
}

function HistoryView({ plan, onOpen }: { plan: Plan; onOpen: (id: number | null) => void }): ReactElement {
  return (
    <div className="grid g2">
      <Panel title="History">
        <ul className="timeline">
          {plan.history.map((h: Row) => (
            <li key={h.id}><b>{dt(h.at)}</b> · v{h.version} · {ACTION_LABEL[h.action] || h.action}
              {h.to_status && h.from_status !== h.to_status && <> → <StatusPill status={h.to_status} /></>}
              <div className="small muted">{h.user_name}{h.comment ? ' · ' + h.comment : ''}</div></li>
          ))}
        </ul>
      </Panel>
      <div className="stack">
        <Panel title="Versions">
          <DataTable rows={plan.versions} rowKey={(v: Row) => v.id} selectedKey={plan.id} onRowClick={(v: Row) => onOpen(v.id)} columns={[
            { key: 'version', label: 'Version' }, { key: 'status', label: 'Status', render: (v: Row) => <StatusPill status={v.status} /> }, { key: 'decided_at', label: 'Decided', render: (v: Row) => dt(v.decided_at) }]} />
        </Panel>
        {plan.children.length > 0 && (
          <Panel title="Seasonal plans">
            <DataTable rows={plan.children} rowKey={(c: Row) => c.id} onRowClick={(c: Row) => onOpen(c.id)} columns={[{ key: 'name', label: 'Plan' }, { key: 'version', label: 'v' },
              { key: 'period', label: 'Period', render: (c: Row) => c.period_start + ' .. ' + c.period_end }, { key: 'status', label: 'Status', render: (c: Row) => <StatusPill status={c.status} /> }]} />
          </Panel>
        )}
        {plan.mes_plans && (
          <Panel title="MES annual production schedule">
            {plan.mes_plans.length ? <DataTable rows={plan.mes_plans} rowKey={(m: Row) => m.id} columns={[{ key: 'variant_name', label: 'Variant' },
              { key: 'status', label: 'Status', render: (m: Row) => <StatusPill status={m.status} /> }, { key: 'expected_yield_t', label: 'Yield t', align: 'right' },
              { key: 'expected_cost', label: 'Cost', align: 'right', render: (m: Row) => money(m.expected_cost) }]} />
              : <div className="small muted">{plan.status === 'approved' ? 'MES builds the schedule when its annual plan page is opened.' : 'Built in MES once this plan is approved.'}</div>}
            <div className="actions"><Link to={'/mes/plans/annual?year=' + plan.year}>Open the MES annual plan ›</Link></div>
          </Panel>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- one plan with its workflow actions (PL-043 .. PL-046)
function Decide({ plan, onClose, onDone }: { plan: Plan; onClose: () => void; onDone: () => void }): ReactElement {
  const [f, setF] = useState<Row>({ decision: 'approve', comment: '', apply_to_fields: false });
  async function save() {
    try { const r = await post<Row>('/erp/pl/plans/' + plan.id + '/decide', f); notify(r.message); onDone(); } catch (e) { notifyError(e); }
  }
  return (
    <Modal title={'Decision: ' + plan.plan_no + ' v' + plan.version} onClose={onClose}
      footer={<><Button className="btn" onClick={onClose}>Cancel</Button><Button className={'btn ' + (f.decision === 'approve' ? 'btn-primary' : 'btn-danger')} variant={f.decision === 'approve' ? 'contained' : undefined} color={f.decision === 'approve' ? 'primary' : 'error'} onClick={save}>{f.decision === 'approve' ? 'Approve' : 'Reject'}</Button></>}>
      <div className="form-grid">
        <Field label="Decision"><Choice value={f.decision} onChange={(v) => setF({ ...f, decision: v })} options={[{ value: 'approve', label: 'Approve' }, { value: 'reject', label: 'Reject' }]} /></Field>
        <Field label={f.decision === 'reject' ? 'Reason (required)' : 'Comment'} wide><TextInput value={f.comment} onChange={(v) => setF({ ...f, comment: v })} /></Field>
        {f.decision === 'approve' && plan.plan_level === 'annual' && (
          <Field label="Land register" wide><FormControlLabel control={<Checkbox size="small" checked={f.apply_to_fields} onChange={(e) => setF({ ...f, apply_to_fields: e.target.checked })} />} label="Write the plan's varieties and work teams to the fields (recorded in the land history)" /></Field>
        )}
      </div>
      {plan.previous_id && f.decision === 'approve' && <div className="small muted">Approving replaces the earlier approved version, which becomes superseded.</div>}
    </Modal>
  );
}

function PlanView({ id, meta, suit, onTree, onOpen }: {
  id: string; meta: Meta; suit: Row[] | null | undefined; onTree: () => void; onOpen: (id: number | null) => void;
}): ReactElement {
  const [plan, reload] = useApi<Plan>('/erp/pl/plans/' + id);
  const [sub, setSub] = useQueryParam('view', 'summary');
  const [deciding, setDeciding] = useState(false);
  const [header, setHeader] = useState<Row | null>(null);
  if (plan === undefined) return <Alert severity="warning" className="warning-box">Plan not found.</Alert>;
  if (!plan) return <Loading text="Loading the plan..." />;
  const refresh = () => { reload(); onTree(); };
  const act = (path: string, body?: Row, confirmText?: string) => async () => {
    if (confirmText && !window.confirm(confirmText)) return;
    try { const r = await post<Row>('/erp/pl/plans/' + plan.id + path, body || {}); notify(r.message || 'Done'); if (r.id) onOpen(r.id); else refresh(); } catch (e) { notifyError(e); }
  };
  const revise = async () => {
    const reason = window.prompt('Reason for the new version:');
    if (!reason) return;
    act('/revise', { comment: reason })();
  };
  const remove = async () => {
    if (!window.confirm('Delete this draft plan?')) return;
    try { await del('/erp/pl/plans/' + plan.id); notify('Plan deleted'); onOpen(null); } catch (e) { notifyError(e); }
  };
  const saveHeader = async () => { try { await put('/erp/pl/plans/' + plan.id, header); setHeader(null); notify('Plan saved'); refresh(); } catch (e) { notifyError(e); } };
  const t = plan.summary.totals;
  const funding = (plan.resource_totals.find((r: Row) => r.resource_type === 'funding') || { cost: 0 }).cost;
  return (
    <div className="stack">
      <Panel title={<>{plan.plan_no} v{plan.version} · {plan.name} <StatusPill status={plan.status} /></>} extra={
        <>
          {plan.can.edit && <Button className="btn" onClick={() => setHeader({ name: plan.name, notes: plan.notes, mech_ratio: plan.mech_ratio })}>Edit</Button>}
          {plan.can.submit && <Button className="btn btn-primary" variant="contained" color="primary" onClick={act('/submit', {}, 'Submit ' + plan.plan_no + ' v' + plan.version + ' for approval?')}>Submit for approval</Button>}
          {plan.can.withdraw && <Button className="btn" onClick={act('/withdraw')}>Withdraw</Button>}
          {plan.can.decide && <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setDeciding(true)}>Approve / reject…</Button>}
          {plan.can.revise && <Button className="btn" onClick={revise}>New version…</Button>}
          {plan.can.seasonal && <Button className="btn" onClick={act('/seasonal')}>Prepare seasonal plans</Button>}
          {plan.can.close && <Button className="btn" onClick={act('/close', {}, 'Close the plan of ' + plan.year + '?')}>Close year</Button>}
          {plan.can.remove && <Button className="btn btn-danger" color="error" onClick={remove}>Delete</Button>}
        </>}>
        <div className="small muted">
          {plan.period_start} .. {plan.period_end} · prepared by {plan.created_by_name}{plan.submitted_at ? ' · submitted ' + dt(plan.submitted_at) + ' by ' + plan.submitted_by_name : ''}
          {plan.decided_at ? ' · ' + plan.status + ' ' + dt(plan.decided_at) + ' by ' + plan.decided_by_name + (plan.decision_comment ? ' (“' + plan.decision_comment + '”)' : '') : ''}
          {plan.parent_no ? ' · part of ' + plan.parent_no : ''}
        </div>
        {plan.notes && <div className="small" style={{ marginTop: 4 }}>{plan.notes}</div>}
        {plan.newer_version && <div className="info-box" style={{ marginTop: 8, marginBottom: 0 }}>Version {plan.newer_version.version} ({plan.newer_version.status}) exists. <Button className="btn" onClick={() => onOpen(plan.newer_version.id)}>Open it</Button></div>}
        {plan.status === 'rejected' && <Alert severity="warning" className="warning-box" style={{ marginTop: 8, marginBottom: 0 }}>Rejected: {plan.decision_comment}. Correct the plan and submit it again.</Alert>}
      </Panel>
      <div className="kpi-row">
        <Kpi label="Seed crop area" value={r1(t.seed_area_ha)} unit="ha" sub={plan.lines.length + ' fields'} />
        <Kpi label="Other enterprises" value={r1(t.other_area_ha)} unit="ha" sub={plan.targets.length + ' targets'} />
        <Kpi label="Expected harvest" value={r1(t.expected_t)} unit="t" />
        <Kpi label="Certified seed output" value={r1(t.seed_output_t)} unit="t" />
        <Kpi label="Seed revenue" value={money(t.revenue)} />
        <Kpi label="Funding needed" value={money(funding)} sub={'mechanisation ' + Math.round(plan.mech_ratio * 100) + ' %'} />
      </div>
      <Tabs small tabs={[{ key: 'summary', label: 'Crops & fields' }, { key: 'allocation', label: 'Allocation on the map' }, { key: 'targets', label: 'Production targets' },
        { key: 'resources', label: 'Resources by month' }, { key: 'history', label: 'History & versions' }]} active={sub} onChange={setSub} />
      {sub === 'summary' && <Summary plan={plan} />}
      {sub === 'allocation' && <Allocation plan={plan} meta={meta} suit={suit} onSaved={refresh} />}
      {sub === 'targets' && <Targets plan={plan} meta={meta} onSaved={refresh} />}
      {sub === 'resources' && <Resources plan={plan} />}
      {sub === 'history' && <HistoryView plan={plan} onOpen={onOpen} />}
      {deciding && <Decide plan={plan} onClose={() => setDeciding(false)} onDone={() => { setDeciding(false); refresh(); }} />}
      {header && (
        <Modal title="Plan header" onClose={() => setHeader(null)} footer={<><Button className="btn" onClick={() => setHeader(null)}>Cancel</Button><Button className="btn btn-primary" variant="contained" color="primary" onClick={saveHeader}>Save</Button></>}>
          <div className="form-grid">
            <Field label="Name" wide><TextInput value={header.name} onChange={(v) => setHeader({ ...header, name: v })} /></Field>
            <Field label="Mechanisation ratio" hint="0 - 1: share of mechanised work in the labour and machine norms"><NumInput step="0.05" value={header.mech_ratio} onChange={(v) => setHeader({ ...header, mech_ratio: v })} /></Field>
            <Field label="Notes" wide><TextField size="small" fullWidth multiline minRows={3} value={header.notes || ''} onChange={(e) => setHeader({ ...header, notes: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Plans({ meta, suit, year, setYear, level }: {
  meta: Meta; suit: Row[] | null | undefined; year: string; setYear: (y: string) => void; level: 'annual' | 'seasonal';
}): ReactElement {
  const [tree, reloadTree] = useApi<Row>('/erp/pl/tree?year=' + year);
  const [pid, setPid] = useQueryParam('plan', '');
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (tree && !pid) {
      const seasonal = level === 'seasonal' && tree.current && tree.current.children && tree.current.children[0];
      const p = seasonal || tree.current || tree.plans[tree.plans.length - 1];
      if (p) setPid(String(p.id));
    }
  }, [tree, pid, setPid, level]);
  const years: Option[] = [];
  for (let y = new Date().getFullYear() - 3; y <= new Date().getFullYear() + 2; y++) years.push({ value: y, label: String(y) });
  return (
    <div className="grid g-side" style={{ gridTemplateColumns: '280px 1fr' }}>
      <Panel title="Plan tree" extra={<Choice value={year} onChange={(v) => { setPid(''); setYear(v); }} options={years} />}>
        <PlanTree tree={tree} selected={pid} onSelect={(id) => setPid(String(id))} />
        {meta.can.edit && <div className="actions"><Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setCreating(true)}>+ New annual plan</Button></div>}
      </Panel>
      {pid ? <PlanView key={pid} id={pid} meta={meta} suit={suit} onTree={reloadTree} onOpen={(id) => { setPid(id ? String(id) : ''); reloadTree(); }} />
        : <div className="info-box">There is no plan for {year} yet.{meta.can.edit ? ' Create the annual plan to start.' : ''}</div>}
      {creating && <NewPlan year={Number(year)} onClose={() => setCreating(false)} onCreated={(id, y) => { setCreating(false); setYear(String(y)); setPid(String(id)); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- monthly breakdown of the approved annual plan
function Monthly({ year }: { year: string }): ReactElement {
  const [tree] = useApi<Row>('/erp/pl/tree?year=' + year);
  const cur = tree && tree.current;
  const [plan] = useApi<Plan>(cur ? '/erp/pl/plans/' + cur.id : null);
  if (!tree) return <Loading />;
  if (!cur) return <div className="info-box">There is no approved annual plan for {year}.</div>;
  if (!plan) return <Loading />;
  const types = ['labor', 'machinery', 'water', 'funding'];
  const rows = MONTHS.map((m, i) => {
    const o: Row = { month: m, n: i + 1 };
    types.forEach((t) => { o[t] = plan.resources.filter((r: Row) => r.month === i + 1 && r.resource_type === t).reduce((a: number, r: Row) => a + r.quantity, 0); });
    o.material = plan.resources.filter((r: Row) => r.month === i + 1 && r.resource_type === 'material').reduce((a: number, r: Row) => a + r.cost, 0);
    return o;
  });
  return (
    <div className="stack">
      <div className="info-box">Monthly requirements of the approved plan {cur.plan_no} v{cur.version}. MES turns the plan into monthly, 15-day and 5-day production orders: <Link to="/mes/plans/monthly">open the MES monthly plan ›</Link></div>
      <Panel title={'Requirements by month, ' + year}>
        <DataTable rows={rows} rowKey={(r: Row) => r.n} columns={[{ key: 'month', label: 'Month' },
          { key: 'labor', label: 'Labour man-days', align: 'right', render: (r: Row) => r1(r.labor) }, { key: 'machinery', label: 'Machine hours', align: 'right', render: (r: Row) => r1(r.machinery) },
          { key: 'material', label: 'Material cost', align: 'right', render: (r: Row) => money(r.material) }, { key: 'water', label: 'Irrigation m³', align: 'right', render: (r: Row) => money(r.water) },
          { key: 'funding', label: 'Funding', align: 'right', render: (r: Row) => money(r.funding) }]} />
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- approval queue
function Approvals({ onOpen }: { onOpen: (p: Row) => void }): ReactElement {
  const [data] = useApi<Row>('/erp/pl/approvals');
  const [log, setLog] = useState<Row[] | null>(null);
  useEffect(() => { api<Row[]>('/erp/submissions').then(setLog).catch(() => setLog(null)); }, []);
  if (!data) return <Loading />;
  return (
    <div className="stack">
      <Panel title={`Waiting for approval (${data.pending.length})`}>
        <DataTable rows={data.pending} rowKey={(p: Row) => p.id} onRowClick={(p: Row) => onOpen(p)} empty="Nothing is waiting for approval" columns={[
          { key: 'plan_no', label: 'Plan', render: (p: Row) => p.plan_no + ' v' + p.version }, { key: 'name', label: 'Name' },
          { key: 'submitted_at', label: 'Submitted', render: (p: Row) => dt(p.submitted_at) }, { key: 'submitted_by_name', label: 'By' },
          { key: 'area_ha', label: 'Seed ha', align: 'right', render: (p: Row) => r1(p.area_ha) }, { key: 'targets', label: 'Targets', align: 'right' },
          { key: 'funding', label: 'Funding', align: 'right', render: (p: Row) => money(p.funding) },
          { key: 'can_decide', label: '', render: (p: Row) => (p.can_decide ? <span className="pill pill-pending">your decision</span> : '') }]} />
      </Panel>
      <Panel title="Recent decisions">
        <DataTable rows={data.decided} rowKey={(h: Row) => h.id} columns={[{ key: 'at', label: 'Time', render: (h: Row) => dt(h.at) }, { key: 'plan_no', label: 'Plan', render: (h: Row) => h.plan_no + ' v' + h.version },
          { key: 'action', label: 'Decision', render: (h: Row) => <StatusPill status={h.action} /> }, { key: 'user_name', label: 'By' }, { key: 'comment', label: 'Comment' }]} />
      </Panel>
      {log && (
        <Panel title="MES → ERP interface log">
          <DataTable rows={log} rowKey={(r: Row) => r.id} maxHeight={260} columns={[{ key: 'submitted_at', label: 'Submitted', render: (r: Row) => dt(r.submitted_at) }, { key: 'ref_type', label: 'Type' },
            { key: 'ref_id', label: 'Ref' }, { key: 'status', label: 'Status', render: (r: Row) => <StatusPill status={r.status === 'submitted' ? 'submitted' : 'draft'} /> },
            { key: 'submitted_by_name', label: 'By' }, { key: 'preview', label: 'Payload', render: (r: Row) => <span className="small muted">{String(r.preview || '').slice(0, 80)}</span> }]} />
        </Panel>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- plan review (PL-046)
function varColor(pct: number | null | undefined): string {
  if (pct === null || pct === undefined) return '#b8c2bb';
  if (pct <= -10) return ORANGE;
  if (pct < -3) return '#e9a46a';
  if (pct <= 3) return '#cfd8d2';
  if (pct < 10) return '#8fb8e6';
  return BLUE;
}

function Review({ year, setYear }: { year: string; setYear: (y: string) => void }): ReactElement {
  const [r] = useApi<Row>('/erp/pl/review?year=' + year);
  const years: Option[] = [];
  for (let y = new Date().getFullYear() - 3; y <= new Date().getFullYear(); y++) years.push({ value: y, label: String(y) });
  const picker = <Choice value={year} onChange={setYear} options={years} />;
  if (!r) return <Loading />;
  if (!r.plan) return <div className="stack"><div className="row">{picker}</div><div className="info-box">{r.message}</div></div>;
  const byField: Record<number, Row> = {};
  r.fields.forEach((f: Row) => { byField[f.field_id] = f; });
  const mapFields = r.fields.map((f: Row) => ({ id: f.field_id, soil_no: f.soil_no, crop: f.crop }));
  return (
    <div className="stack">
      <div className="kpi-row">
        {r.crops.map((c: Row) => (
          <Kpi key={c.crop} label={c.crop + ': planned / result t/ha'} value={r2(c.planned_t_ha) + ' / ' + (c.actual_t_ha === null ? '-' : r2(c.actual_t_ha))}
            sub={c.with_result + ' of ' + c.fields + ' fields with a result'} tone={c.actual_t_ha !== null && c.actual_t_ha < c.planned_t_ha * 0.95 ? 'bad' : null} />
        ))}
        <Kpi label="MES work done" value={r.execution.length ? Math.round(100 * r.execution.reduce((a: number, e: Row) => a + e.executed_ha, 0) / Math.max(1, r.execution.reduce((a: number, e: Row) => a + e.planned_ha, 0))) + ' %' : '-'}
          sub={r.execution.filter((e: Row) => e.state === 'late').length + ' operations late'} />
      </div>
      <div className="grid g-side-r">
        <Panel title={'Yield against plan: ' + r.plan.plan_no + ' v' + r.plan.version} extra={picker}>
          <FarmMap<Row & { id: number }> fields={mapFields} fieldOpacity={0.7} fillFor={(f) => varColor(byField[f.id].variance_pct)}
            labelFor={(f) => [f.soil_no, byField[f.id].variance_pct === null ? 'no result' : (byField[f.id].variance_pct > 0 ? '+' : '') + byField[f.id].variance_pct + ' %']}
            legend={[{ color: ORANGE, label: '≥ 10 % below plan' }, { color: '#e9a46a', label: '3 - 10 % below' }, { color: '#cfd8d2', label: 'on plan ± 3 %' },
              { color: '#8fb8e6', label: '3 - 10 % above' }, { color: BLUE, label: '≥ 10 % above' }, { color: '#b8c2bb', label: 'no result yet' }]} />
        </Panel>
        <Panel title="Fields">
          <DataTable rows={r.fields} rowKey={(f: Row) => f.field_id} maxHeight={560} columns={[{ key: 'soil_no', label: 'Field' }, { key: 'cultivar_name', label: 'Variety' },
            { key: 'planned_t_ha', label: 'Plan', align: 'right' }, { key: 'actual_t_ha', label: 'Result', align: 'right' },
            { key: 'variance_pct', label: 'Δ %', align: 'right', render: (f: Row) => (f.variance_pct === null ? '-' : (f.variance_pct > 0 ? '+' : '') + f.variance_pct) },
            { key: 'source', label: 'Source', render: (f: Row) => <span className="small muted">{f.source === 'assessed' ? 'harvest assessment' : f.source || ''}</span> }]} />
        </Panel>
      </div>
      {r.execution.length > 0 && (
        <Panel title={'Execution in MES: ' + r.mes_plan.variant_name}>
          <DataTable rows={r.execution} rowKey={(e: Row) => e.crop + e.process} maxHeight={420} columns={[{ key: 'crop', label: 'Crop' }, { key: 'process', label: 'Operation' },
            { key: 'start_date', label: 'From' }, { key: 'end_date', label: 'To' }, { key: 'planned_ha', label: 'Planned ha', align: 'right', render: (e: Row) => r1(e.planned_ha) },
            { key: 'executed_ha', label: 'Done ha', align: 'right', render: (e: Row) => r1(e.executed_ha) },
            { key: 'progress_pct', label: 'Progress', render: (e: Row) => <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }}><div className="bar"><span style={{ width: Math.min(100, e.progress_pct) + '%' }} /></div>{e.progress_pct} %</div> },
            { key: 'state', label: 'State', render: (e: Row) => <StatusPill status={e.state === 'not started' ? 'draft' : e.state === 'in progress' ? 'pending' : e.state} /> }]} />
        </Panel>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- crops and varieties (PL-002, PL-003)
const VARIETY_DEFAULT: Row = { crop: 'rice', code: '', name: '', color: '#2a78d6', maturity_days: 130, potential_yield: 7, seed_price: 1300, ph_min: 5.5, ph_max: 7.5, seed_rate_kg_ha: '', seed_recovery: 0.85, status: 'active', description: '' };

function CropsVarieties({ canEdit, onChanged }: { canEdit: boolean; onChanged: () => void }): ReactElement {
  const [data, reload] = useApi<Row>('/erp/pl/crops');
  const [v, setV] = useState<Row | null>(null);
  const [c, setC] = useState<Row | null>(null);
  if (!data) return <Loading />;
  async function saveVariety() {
    if (!v) return;
    try { if (v.id) await put('/erp/pl/varieties/' + v.id, v); else await post('/erp/pl/varieties', v); notify('Variety saved'); setV(null); reload(); onChanged(); } catch (e) { notifyError(e); }
  }
  async function saveCrop() {
    if (!c) return;
    try { if (c.isNew) await post('/erp/pl/crops', c); else await put('/erp/pl/crops/' + c.code, c); notify('Crop saved'); setC(null); reload(); onChanged(); } catch (e) { notifyError(e); }
  }
  const sv = (k: string, x: unknown) => setV({ ...v, [k]: x });
  const sc = (k: string, x: unknown) => setC({ ...c, [k]: x });
  return (
    <div className="stack">
      <Panel title="Varieties" extra={canEdit && <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setV({ ...VARIETY_DEFAULT })}>+ New variety</Button>}>
        <DataTable rows={data.cultivars} rowKey={(x: Row) => x.id} onRowClick={canEdit ? (x: Row) => setV({ ...x, seed_rate_kg_ha: x.seed_rate_kg_ha === null ? '' : x.seed_rate_kg_ha }) : undefined} columns={[
          { key: 'code', label: 'Code' }, { key: 'name', label: 'Variety', render: (x: Row) => <><span className="swatch" style={{ background: x.color }} />{x.name}</> },
          { key: 'crop', label: 'Crop' }, { key: 'maturity_days', label: 'Days', align: 'right' }, { key: 'potential_yield', label: 'Potential t/ha', align: 'right' },
          { key: 'hist_yield_t_ha', label: 'Farm avg t/ha', align: 'right' }, { key: 'ph', label: 'pH range', render: (x: Row) => x.ph_min + ' - ' + x.ph_max },
          { key: 'seed_rate_kg_ha', label: 'Seed kg/ha', align: 'right', render: (x: Row) => (x.seed_rate_kg_ha === null ? 'norm' : x.seed_rate_kg_ha) },
          { key: 'seed_price', label: 'Seed price /t', align: 'right' }, { key: 'area_ha', label: 'Sown ha', align: 'right', render: (x: Row) => r1(x.area_ha) },
          { key: 'status', label: 'Status', render: (x: Row) => <StatusPill status={x.status} /> }, { key: 'description', label: 'Notes', render: (x: Row) => <span className="small muted">{x.description}</span> }]} />
      </Panel>
      <Panel title="Crops" extra={canEdit && <Button className="btn" onClick={() => setC({ isNew: true, code: '', name: '', family: '', color: '#2f9e6f', typical_yield_t_ha: 3, harvest_moisture_max: 22, harvest_moisture_min: 14, storage_moisture: 13, harvest_machine_type: 'Combine harvester', planted: 0 })}>+ New crop</Button>}>
        <DataTable rows={data.crops} rowKey={(x: Row) => x.code} onRowClick={canEdit ? (x: Row) => setC({ ...x }) : undefined} columns={[
          { key: 'name', label: 'Crop', render: (x: Row) => <><span className="swatch" style={{ background: x.color }} />{x.name}</> }, { key: 'family', label: 'Family' },
          { key: 'varieties', label: 'Varieties', align: 'right' }, { key: 'typical_yield_t_ha', label: 'Typical t/ha', align: 'right' },
          { key: 'harvest', label: 'Harvest moisture %', render: (x: Row) => x.harvest_moisture_min + ' - ' + x.harvest_moisture_max },
          { key: 'harvest_machine_type', label: 'Harvested with' }, { key: 'area_ha', label: 'Seed fields ha', align: 'right', render: (x: Row) => r1(x.area_ha) },
          { key: 'planted', label: 'On this farm', render: (x: Row) => (x.planted ? 'yes' : 'no') }]} />
      </Panel>
      {v && (
        <Modal wide title={v.id ? 'Variety ' + v.name : 'New variety'} onClose={() => setV(null)} footer={<><Button className="btn" onClick={() => setV(null)}>Cancel</Button><Button className="btn btn-primary" variant="contained" color="primary" onClick={saveVariety}>Save</Button></>}>
          <div className="form-grid">
            <Field label="Crop"><Choice value={v.crop} disabled={!!v.id} onChange={(x) => sv('crop', x)} options={data.crops.map((x: Row) => ({ value: x.code, label: x.name }))} /></Field>
            <Field label="Code"><TextInput value={v.code} onChange={(x) => sv('code', x)} /></Field>
            <Field label="Name"><TextInput value={v.name} onChange={(x) => sv('name', x)} /></Field>
            <Field label="Map colour"><input type="color" value={v.color} onChange={(e) => sv('color', e.target.value)} /></Field>
            <Field label="Maturity days"><NumInput value={v.maturity_days} onChange={(x) => sv('maturity_days', x)} /></Field>
            <Field label="Potential yield t/ha"><NumInput step="0.1" value={v.potential_yield} onChange={(x) => sv('potential_yield', x)} /></Field>
            <Field label="Seed price per t"><NumInput value={v.seed_price} onChange={(x) => sv('seed_price', x)} /></Field>
            <Field label="Seed recovery" hint="share of the harvest certified as seed"><NumInput step="0.01" value={v.seed_recovery} onChange={(x) => sv('seed_recovery', x)} /></Field>
            <Field label="pH min"><NumInput step="0.1" value={v.ph_min} onChange={(x) => sv('ph_min', x)} /></Field>
            <Field label="pH max"><NumInput step="0.1" value={v.ph_max} onChange={(x) => sv('ph_max', x)} /></Field>
            <Field label="Sowing rate kg/ha" hint="empty: the crop's process norm"><NumInput value={v.seed_rate_kg_ha} onChange={(x) => sv('seed_rate_kg_ha', x)} /></Field>
            <Field label="Status"><Choice value={v.status} onChange={(x) => sv('status', x)} options={[{ value: 'active', label: 'active' }, { value: 'inactive', label: 'withdrawn' }]} /></Field>
            <Field label="Description" wide><TextInput value={v.description} onChange={(x) => sv('description', x)} /></Field>
          </div>
        </Modal>
      )}
      {c && (
        <Modal title={c.isNew ? 'New crop' : 'Crop ' + c.name} onClose={() => setC(null)} footer={<><Button className="btn" onClick={() => setC(null)}>Cancel</Button><Button className="btn btn-primary" variant="contained" color="primary" onClick={saveCrop}>Save</Button></>}>
          <div className="form-grid">
            {c.isNew && <Field label="Code"><TextInput value={c.code} onChange={(x) => sc('code', x.toLowerCase())} /></Field>}
            <Field label="Name"><TextInput value={c.name} onChange={(x) => sc('name', x)} /></Field>
            <Field label="Family"><TextInput value={c.family} onChange={(x) => sc('family', x)} /></Field>
            <Field label="Colour"><input type="color" value={c.color} onChange={(e) => sc('color', e.target.value)} /></Field>
            <Field label="Typical yield t/ha"><NumInput step="0.1" value={c.typical_yield_t_ha} onChange={(x) => sc('typical_yield_t_ha', x)} /></Field>
            <Field label="Harvest moisture min %"><NumInput step="0.5" value={c.harvest_moisture_min} onChange={(x) => sc('harvest_moisture_min', x)} /></Field>
            <Field label="Harvest moisture max %"><NumInput step="0.5" value={c.harvest_moisture_max} onChange={(x) => sc('harvest_moisture_max', x)} /></Field>
            <Field label="Storage moisture %"><NumInput step="0.5" value={c.storage_moisture} onChange={(x) => sc('storage_moisture', x)} /></Field>
            <Field label="Harvest machine"><TextInput value={c.harvest_machine_type} onChange={(x) => sc('harvest_machine_type', x)} /></Field>
            <Field label="Grown on this farm"><Choice value={c.planted ? 1 : 0} onChange={(x) => sc('planted', Number(x))} options={[{ value: 1, label: 'yes' }, { value: 0, label: 'no' }]} /></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default function PlanningPage({ user }: { user: Row }): ReactElement {
  const [tab, setTab] = useQueryParam('tab', 'plans');
  const [year, setYear] = useQueryParam('year', String(new Date().getFullYear()));
  const [, setPid] = useQueryParam('plan', '');
  const [meta, reloadMeta] = useApi<Meta>('/erp/pl/meta');
  const [suit, reloadSuit] = useApi<Row[]>('/erp/pl/suitability');
  const [pending] = useApi<Row>('/erp/pl/approvals');
  if (!meta) return <Loading text="Loading planning..." />;
  const openPlan = (p: Row) => { setYear(String(p.year)); setPid(String(p.id)); setTab(p.plan_level === 'seasonal' ? 'seasonal' : 'plans'); };
  // the annual and the seasonal tab each open their own plan
  const pick = (t: string) => { if ((t === 'plans' || t === 'seasonal') && t !== tab) setPid(''); setTab(t); };
  return (
    <div>
      <PageTitle>Production planning</PageTitle>
      <AreaKpis area="pl" />
      <Tabs tabs={([{ key: 'plans', label: 'Annual Plan', icon: 'calendar' }, { key: 'seasonal', label: 'Seasonal Plan' }, { key: 'monthly', label: 'Monthly Plan' }] as TabDef[])
        .concat(allowed(user, 'fifteen') ? [{ key: 'fifteen', label: '15-Day Plan' }] : [])
        .concat(allowed(user, 'five') ? [{ key: 'five', label: '5-Day Plan' }] : [])
        .concat(allowed(user, 'orders') ? [{ key: 'orders', label: 'Daily Order' }] : [])
        .concat([{ key: 'approval', label: 'Plan Approval', badge: pending && pending.pending.length }, { key: 'review', label: 'Plan Review' },
          { key: 'crops', label: 'Crops & Varieties' }])} active={tab} onChange={pick} />
      {tab === 'plans' && <Plans meta={meta} suit={suit} year={year} setYear={setYear} level="annual" />}
      {tab === 'seasonal' && <Plans meta={meta} suit={suit} year={year} setYear={setYear} level="seasonal" />}
      {tab === 'fifteen' && allowed(user, 'fifteen') && <FifteenPlan />}
      {tab === 'five' && allowed(user, 'five') && <FivePlan />}
      {tab === 'orders' && allowed(user, 'orders') && <Orders user={user} />}
      {tab === 'monthly' && <Monthly year={year} />}
      {tab === 'approval' && <Approvals onOpen={openPlan} />}
      {tab === 'review' && <Review year={year} setYear={setYear} />}
      {tab === 'crops' && <CropsVarieties canEdit={meta.can.edit} onChanged={() => { reloadMeta(); reloadSuit(); }} />}
    </div>
  );
}
