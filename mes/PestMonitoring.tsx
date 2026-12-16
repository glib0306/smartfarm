// Insect (pest) monitoring: editable pest history, cultivation technical measures reported to ERP,
// damage spread prediction and pest / disease map.
import React, { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { Area, CartesianGrid, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, ComposedChart } from 'recharts';
import { api, del, post, put } from '../server/frontend/src/api';
import FarmMap, { MapField, STATUS_COLORS } from '../server/frontend/src/components/FarmMap';
import { Column, DataTable, Loading, Modal, PageTitle, Panel, Row, StatusPill, notify, notifyError, color } from '../server/frontend/src/components/ui';

interface PestRecord {
  id: number; field_id: number; soil_no: string; pest_name: string; occurred_on: string; location_desc: string | null; image_url: string | null;
  individuals: number | string; damaged_area_m2: number | string; editable_today: number | string | boolean; category?: string; [k: string]: any;
}
interface CatalogPest { id: number; name: string; crop: string }
interface PestField { id: number; soil_no: string; crop: string }
type PestEdit = Partial<Record<'pest_name' | 'occurred_on' | 'location_desc' | 'individuals' | 'damaged_area_m2', string>>;
interface NewPest { field_id: string; pest_name: string; occurred_on: string; location_desc: string; individuals: string; damaged_area_m2: string; image_url?: string }
interface PestMapField extends MapField { soil_no: string; state: string; pests: PestRecord[] }
interface MeasuresView { submitted: boolean; measures: Row[]; labor: Row[]; equipment: Row[]; materials: Row[] }
interface Prediction { daily: Row[] }

function today(): string { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

function ResourceTables({ s }: { s: MeasuresView }) {
  const cols: Column[] = [{ key: 'name', label: 'Item' }, { key: 'quantity', label: 'Quantity', align: 'right' }, { key: 'unit', label: 'Unit' }];
  return (
    <div className="grid g3">
      <div><h4>Labour</h4><DataTable rows={s.labor} columns={cols} /></div>
      <div><h4>Equipment</h4><DataTable rows={s.equipment} columns={cols} /></div>
      <div><h4>Materials</h4><DataTable rows={s.materials} columns={cols} /></div>
    </div>
  );
}

function PestHistory({ rows, catalog, fields, onChanged }: { rows: PestRecord[]; catalog: CatalogPest[]; fields: PestField[]; onChanged: () => void }) {
  const [edit, setEdit] = useState<Record<number, PestEdit | undefined>>({});
  const [adding, setAdding] = useState<NewPest | null>(null);
  const setCell = (id: number, k: keyof PestEdit, v: string) => setEdit({ ...edit, [id]: { ...(edit[id] || {}), [k]: v } });
  const val = (r: PestRecord, k: keyof PestEdit) => { const e = edit[r.id]; return e && e[k] !== undefined ? e[k] : r[k]; };
  async function save(r: PestRecord) {
    try {
      const res = await put<{ message: string; applied: boolean }>('/quality/pests/' + r.id, edit[r.id] || {});
      notify(res.message, res.applied ? 'success' : 'warning');
      setEdit({ ...edit, [r.id]: undefined });
      onChanged();
    } catch (e) { notifyError(e); }
  }
  async function remove(r: PestRecord) {
    try { await del('/quality/pests/' + r.id); notify('Record deleted'); onChanged(); } catch (e) { notifyError(e); }
  }
  async function add() {
    if (!adding) return;
    try {
      const c = catalog.find((x) => x.name === adding.pest_name);
      await post('/quality/pests', { ...adding, image_url: adding.image_url || (c ? '/images/pests/' + c.name.toLowerCase().replace(/ /g, '_') + '.svg' : '') });
      notify('Pest record added');
      setAdding(null);
      onChanged();
    } catch (e) { notifyError(e); }
  }
  const pestOpts = (fieldId: number | string) => {
    const f = fields.find((x) => String(x.id) === String(fieldId));
    return catalog.filter((c) => !f || c.crop === f.crop);
  };
  return (
    <>
      <DataTable<PestRecord> maxHeight={330} rowKey={(r) => r.id} rows={rows} columns={[
        { key: 'soil_no', label: 'Field no.' },
        { key: 'pest_name', label: 'Pest name', render: (r) => (
          <TextField select size="small" value={val(r, 'pest_name')} onChange={(e) => setCell(r.id, 'pest_name', e.target.value)}>
            {pestOpts(r.field_id).map((c) => <MenuItem key={c.id} value={c.name}>{c.name}</MenuItem>)}
          </TextField>) },
        { key: 'occurred_on', label: 'Date', render: (r) => <TextField size="small" type="date" value={String(val(r, 'occurred_on')).slice(0, 10)} onChange={(e) => setCell(r.id, 'occurred_on', e.target.value)} /> },
        { key: 'location_desc', label: 'Location', render: (r) => <TextField size="small" type="text" className="cell" sx={{ width: 90 }} value={val(r, 'location_desc') || ''} onChange={(e) => setCell(r.id, 'location_desc', e.target.value)} /> },
        { key: 'image_url', label: 'Image', render: (r) => (r.image_url ? <img src={r.image_url} alt={r.pest_name} width="28" height="28" /> : '-') },
        { key: 'individuals', label: 'Individuals', render: (r) => <TextField size="small" type="number" className="cell" sx={{ width: 90 }} value={val(r, 'individuals')} onChange={(e) => setCell(r.id, 'individuals', e.target.value)} /> },
        { key: 'damaged_area_m2', label: 'Damaged m²', render: (r) => <TextField size="small" type="number" className="cell" sx={{ width: 90 }} value={val(r, 'damaged_area_m2')} onChange={(e) => setCell(r.id, 'damaged_area_m2', e.target.value)} /> },
        { key: 'a', label: '', render: (r) => (
          <span className="row" style={{ flexWrap: 'nowrap' }}>
            <Button className="btn" disabled={!edit[r.id]} onClick={() => save(r)} title={Number(r.editable_today) ? 'Save' : 'Earlier date: requires joint ratification'}>
              {Number(r.editable_today) ? 'Save' : 'Request edit'}</Button>
            {Number(r.editable_today) ? <Button className="btn btn-danger" color="error" onClick={() => remove(r)}>Delete</Button> : null}
          </span>) }
      ]} />
      {adding ? (
        <div className="row" style={{ marginTop: 8 }}>
          <TextField select size="small" value={adding.field_id} onChange={(e) => setAdding({ ...adding, field_id: e.target.value, pest_name: '' })}
            SelectProps={{ displayEmpty: true }}>
            <MenuItem value="">Field…</MenuItem>{fields.map((f) => <MenuItem key={f.id} value={String(f.id)}>{f.soil_no} ({f.crop})</MenuItem>)}
          </TextField>
          <TextField select size="small" value={adding.pest_name} onChange={(e) => setAdding({ ...adding, pest_name: e.target.value })}
            SelectProps={{ displayEmpty: true }}>
            <MenuItem value="">Pest…</MenuItem>{pestOpts(adding.field_id).map((c) => <MenuItem key={c.id} value={c.name}>{c.name}</MenuItem>)}
          </TextField>
          <TextField size="small" type="date" value={adding.occurred_on} onChange={(e) => setAdding({ ...adding, occurred_on: e.target.value })} />
          <TextField size="small" type="text" placeholder="Location" className="cell" sx={{ width: 90 }} value={adding.location_desc} onChange={(e) => setAdding({ ...adding, location_desc: e.target.value })} />
          <TextField size="small" type="number" placeholder="Individuals" className="cell" sx={{ width: 90 }} value={adding.individuals} onChange={(e) => setAdding({ ...adding, individuals: e.target.value })} />
          <TextField size="small" type="number" placeholder="Damaged m²" className="cell" sx={{ width: 90 }} value={adding.damaged_area_m2} onChange={(e) => setAdding({ ...adding, damaged_area_m2: e.target.value })} />
          <Button className="btn btn-primary" variant="contained" color="primary" disabled={!adding.field_id || !adding.pest_name} onClick={add}>Add</Button>
          <Button className="btn" onClick={() => setAdding(null)}>Cancel</Button>
        </div>
      ) : (
        <Button className="btn" style={{ marginTop: 8 }} onClick={() => setAdding({ field_id: '', pest_name: '', occurred_on: today(), location_desc: '', individuals: '', damaged_area_m2: '' })}>
          + Add record</Button>
      )}
      <div className="small muted" style={{ marginTop: 4 }}>Only records stored today are edited directly; older records need joint ratification by the person who entered them and a manager.</div>
    </>
  );
}

export default function PestMonitoring() {
  const [data, setData] = useState<{ rows: PestRecord[]; catalog: CatalogPest[] } | null>(null);
  const [map, setMap] = useState<PestMapField[] | null>(null);
  const [fields, setFields] = useState<PestField[]>([]);
  const [pred, setPred] = useState<Prediction | null>(null);
  const [measures, setMeasures] = useState<MeasuresView | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => {
    api<{ rows: PestRecord[]; catalog: CatalogPest[] }>('/quality/pests').then(setData).catch(notifyError);
    api<PestMapField[]>('/quality/pest-map').then(setMap).catch(notifyError);
  };
  useEffect(() => { load(); api<PestField[]>('/farm/fields').then(setFields).catch(notifyError); }, []);

  async function prepare() {
    setBusy(true);
    try {
      const existing = await api<MeasuresView>('/quality/measures');
      setMeasures(existing.submitted ? existing : await post<MeasuresView>('/quality/measures/prepare'));
    } catch (e) { notifyError(e); } finally { setBusy(false); }
  }
  async function submit(cancel: boolean) {
    try {
      const r = await post<{ message: string }>(cancel ? '/quality/measures/cancel' : '/quality/measures/submit');
      notify(r.message);
      setMeasures(await api<MeasuresView>('/quality/measures'));
    } catch (e) { notifyError(e); }
  }
  async function predict() {
    setBusy(true);
    try { setPred(await post<Prediction>('/quality/pests/predict', { days: 21 })); } catch (e) { notifyError(e); } finally { setBusy(false); }
  }

  if (!data || !map) return <Loading />;
  const f = map.find((x) => x.id === sel);
  const chartData: Row[] = pred ? pred.daily : Array.from({ length: 21 }, (_, i) => ({ day: i + 1 }));
  return (
    <div>
      <PageTitle right={
        <div className="row">
          <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={prepare}>Establish cultivation technical measures</Button>
          <Button className="btn" disabled={busy} onClick={predict}>Damage prediction</Button>
        </div>}>Insect monitoring</PageTitle>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.45fr) minmax(0, 1fr)' }}>
        <div className="grid" style={{ alignContent: 'start' }}>
          <Panel title="Pest History">
            <PestHistory rows={data.rows} catalog={data.catalog} fields={fields} onChanged={load} />
          </Panel>
          <Panel title="Predicted spread of damage (21 days)">
            <ResponsiveContainer width="100%" height={240}>
              <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: -10, bottom: 0 }}>
                <CartesianGrid stroke="#e3e8e4" />
                <XAxis dataKey="day" label={{ value: 'day', position: 'insideBottomRight', offset: -2, fontSize: 11 }} />
                <YAxis yAxisId="a" />
                <YAxis yAxisId="b" orientation="right" unit=" ha" />
                <Tooltip />
                <Legend />
                <Area yAxisId="a" dataKey="disease_fields" name="Fields with disease" stackId="1" fill="#d64545" stroke="#d64545" fillOpacity={0.35} />
                <Area yAxisId="a" dataKey="pest_fields" name="Fields with pests" stackId="1" fill="#f2c230" stroke="#c9a227" fillOpacity={0.45} />
                <Line yAxisId="b" dataKey="damaged_area_ha" name="Damaged area" stroke={color(4)} dot={false} strokeWidth={2} />
              </ComposedChart>
            </ResponsiveContainer>
            {!pred && <div className="small muted">Press “Damage prediction” to simulate the spread.</div>}
          </Panel>
        </div>
        <Panel title="Pest and disease map">
          <FarmMap fields={map} selectedId={sel} onFieldClick={(x) => setSel(x.id)}
            fillFor={(x) => STATUS_COLORS[x.state]}
            labelFor={(x) => [x.soil_no].concat(x.pests.slice(0, 2).map((p) => p.pest_name))}
            legend={[{ color: STATUS_COLORS.normal, label: 'Normal' }, { color: STATUS_COLORS.disease, label: 'Disease' }, { color: STATUS_COLORS.pest, label: 'Pests' }]} />
          {f ? (f.pests.length ? (
            <DataTable<PestRecord> rows={f.pests} rowKey={(p) => p.id} columns={[
              { key: 'pest_name', label: `${f.soil_no} · pest name` },
              { key: 'category', label: 'Type', render: (p) => <StatusPill status={p.category === 'disease' ? 'fault' : 'idle'} /> },
              { key: 'image_url', label: 'Damage image', render: (p) => (p.image_url ? <img src={p.image_url} alt={p.pest_name} width="56" height="56" /> : '-') },
              { key: 'individuals', label: 'Individuals', align: 'right' },
              { key: 'damaged_area_m2', label: 'Damaged area m²', align: 'right' },
              { key: 'occurred_on', label: 'Date' }]} />
          ) : <div className="small muted">{f.soil_no}: no pests or diseases in the last 30 days.</div>)
            : <div className="small muted">Click a field to see pest name, damage image, individuals and damaged area.</div>}
        </Panel>
      </div>
      {measures && (
        <Modal wide title="Cultivation technical measures" onClose={() => setMeasures(null)} footer={
          <>
            {measures.submitted
              ? <Button className="btn btn-danger" color="error" onClick={() => submit(true)}>Cancel submission</Button>
              : <Button className="btn btn-primary" variant="contained" color="primary" onClick={() => submit(false)}>Submit to ERP</Button>}
            <Button className="btn" onClick={() => setMeasures(null)}>Close</Button>
          </>}>
          {measures.submitted && <div className="info-box">Submitted to ERP.</div>}
          <DataTable maxHeight={260} rowKey={(m) => m.id} rows={measures.measures} columns={[
            { key: 'measure', label: 'Measure' }, { key: 'labor_md', label: 'Labour md', align: 'right' },
            { key: 'equipment', label: 'Equipment' }, { key: 'equipment_h', label: 'h', align: 'right' },
            { key: 'material', label: 'Material' }, { key: 'material_qty', label: 'Qty', align: 'right' }, { key: 'material_unit', label: 'Unit' }]} />
          <div style={{ height: 12 }} />
          <ResourceTables s={measures} />
        </Modal>
      )}
    </div>
  );
}
