// ERP quality management (SRS 3.11, QM-001 .. QM-014): quality standards with their measured limits, inspections of
// seed, soil, materials, machines, work and products evaluated against the standard, deviations with corrective
// actions (also raised by the MES work orders), seed certification and the soil quality map on the bird's-eye photo.
import React, { useState } from 'react';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';
import Button from '@mui/material/Button';
import { post, put } from '../../server/frontend/src/api';
import FarmMap from '../../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../../server/frontend/src/components/ui';
import { Choice, Field, Kpi, NumInput, TextInput, r1, useApi, useQueryParam } from '../../server/frontend/src/components/common';
import { HBars, RefSelect, RegisterTab, Registers, d10, pct, today, useAction, useMeta } from '../../server/frontend/src/components/kit';
import { TraceView } from './SfmPage';
import { AreaMeta, Row } from '../../server/frontend/src/components/kit';
import { AwaitingBatch, Deviation, Id, Inspection, QmOverview, SoilMapData, Standard, User } from './types';
import AreaOverview from '../AreaOverview';
import { Spc } from './Analytics';

const SUBJECTS: Array<[string, string, string, string]> = [['seed', 'batch_id', 'batches', 'Seed batch'], ['soil', 'field_id', 'fields', 'Field'], ['material', 'material_id', 'materials', 'Material'],
  ['equipment', 'equipment_id', 'equipment', 'Machine'], ['process', 'order_id', 'orders', 'Work order'], ['product', 'harvest_id', 'harvests', 'Harvest'],
  ['processing', 'batch_id', 'batches', 'Seed batch'], ['storage', 'warehouse_id', 'warehouses', 'Store']];
const RESULT_COLORS: Record<string, string> = { pass: '#2a78d6', conditional: '#e9a46a', fail: '#c8641f' };

function Overview({ onCertify, onBatch }: { onCertify: (b: AwaitingBatch) => void; onBatch: (id: Id) => void }) {
  const [o] = useApi<QmOverview>('/erp/qm/overview');
  if (!o) return <Loading />;
  const k = o.kpi;
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label="Inspections (12 months)" value={k.inspections} />
        <Kpi label="Passed" value={r1(k.pass_pct)} unit="%" tone={k.pass_pct >= 90 ? 'good' : 'bad'} />
        <Kpi label="Open deviations" value={k.open_deviations} tone={k.open_deviations ? 'bad' : 'good'} />
        <Kpi label="Overdue actions" value={k.overdue_actions} tone={k.overdue_actions ? 'bad' : 'good'} />
        <Kpi label="Valid seed certificates" value={k.valid_certificates} />
        <Kpi label="Seed awaiting certification" value={k.awaiting} />
      </div>
      <div className="grid g2">
        <Panel title="Inspections by subject">
          <DataTable rows={o.by_subject} rowKey={(r) => r.subject_type} columns={[{ key: 'subject_type', label: 'Subject' }, { key: 'n', label: 'Inspections', align: 'right' },
            { key: 'pass', label: 'Pass', align: 'right' }, { key: 'cond', label: 'Conditional', align: 'right' },
            { key: 'fail', label: 'Fail', align: 'right', render: (r) => <span className={r.fail ? 'text-bad' : ''}>{r.fail}</span> },
            { key: 'pct', label: 'Pass rate', align: 'right', render: (r) => pct(r.n ? 100 * r.pass / r.n : null) }]} />
        </Panel>
        <Panel title="Seed awaiting certification">
          <DataTable rows={o.awaiting} rowKey={(r) => r.id} empty="None" onRowClick={(r) => onBatch(r.id)} columns={[{ key: 'batch_no', label: 'Batch' },
            { key: 'cultivar_name', label: 'Variety' }, { key: 'produced_on', label: 'Produced', render: (r) => d10(r.produced_on) },
            { key: 'status', label: '', render: (r) => <StatusPill status={r.status} /> },
            { key: 'c', label: '', render: (r) => <Button className="btn" onClick={(e) => { e.stopPropagation(); onCertify(r); }}>Certify</Button> }]} />
        </Panel>
      </div>
      <div className="grid g3">
        <Panel title="Deviations by severity"><HBars rows={o.deviations} labelKey="severity" valueKey="open" refKey="n" fmtV={(v) => v} />
          <div className="small muted">bar = open, line = all in 12 months</div></Panel>
        <Panel title="Quality of the MES work">
          <HBars rows={o.process} labelKey="quality_result" valueKey="n" fmtV={(v) => v} color={(r) => (r.quality_result === 'ok' || r.quality_result === 'pass' ? '#2a78d6' : '#c8641f')} />
        </Panel>
        <Panel title="Overdue corrective actions">
          <DataTable rows={o.overdue} rowKey={(r) => r.id} empty="None" columns={[{ key: 'action', label: 'Action' }, { key: 'due_date', label: 'Due', render: (r) => d10(r.due_date) }]} />
        </Panel>
      </div>
      <Panel title="Quality history">
        <DataTable rows={o.history} rowKey={(r) => r.kind + r.id} maxHeight={360} columns={[{ key: 'day', label: 'Date', render: (r) => d10(r.day) }, { key: 'no', label: 'No' },
          { key: 'kind', label: 'Record' }, { key: 'subject_type', label: 'Subject' }, { key: 'subject', label: 'What' }, { key: 'state', label: '', render: (r) => <StatusPill status={r.state} /> }]} />
      </Panel>
    </div>
  );
}

function InspectionForm({ meta, standards, init, onClose, onSaved }: { meta: AreaMeta; standards: Standard[]; init: Row; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Row>({ subject_type: 'seed', inspected_on: today(), result: '', notes: '', ...init });
  const [vals, setVals] = useState<Record<string, number | ''>>({});
  const [run, busy] = useAction(onSaved);
  const subj = SUBJECTS.find((s) => s[0] === v.subject_type) || SUBJECTS[0];
  const st = standards.find((s) => String(s.id) === String(v.standard_id));
  const set = (k: string) => (x: unknown) => setV({ ...v, [k]: x });
  const save = () => run(() => post<Inspection>('/erp/qm/inspections', { ...v, values: st ? st.params.map((p) => ({ param: p.param, unit: p.unit, value: vals[p.param] })) : [] }),
    (r) => 'Inspection ' + r.insp_no + ': ' + r.result + (r.deviations && r.deviations.length ? ', deviation ' + r.deviations.map((d) => d.dev_no).join(', ') + ' raised' : ''));
  return (
    <Modal title="New inspection" onClose={onClose} wide footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button><Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={save}>Record</Button></>}>
      <div className="form-grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        <Field label="Subject"><Choice value={v.subject_type} onChange={(x) => setV({ ...v, subject_type: x, standard_id: '' })} options={SUBJECTS.map((s) => ({ value: s[0], label: s[0] }))} /></Field>
        <Field label={subj[3] + ' *'}><RefSelect required value={v[subj[1]]} onChange={set(subj[1])} options={meta.options[subj[2]] || []} /></Field>
        <Field label="Date"><TextField size="small" fullWidth type="date" value={v.inspected_on} onChange={(e) => set('inspected_on')(e.target.value)} inputProps={{ max: today() }} /></Field>
        <Field label="Standard"><RefSelect value={v.standard_id} onChange={(x) => { setV({ ...v, standard_id: x }); setVals({}); }}
          options={standards.filter((s) => s.subject_type === v.subject_type).map((s) => ({ value: s.id, label: s.code + ' · ' + s.title }))} /></Field>
        {!st && <Field label="Result"><Choice value={v.result} onChange={set('result')} options={[{ value: '', label: 'pending' }, { value: 'pass', label: 'pass' }, { value: 'conditional', label: 'conditional' }]} /></Field>}
        {st && <Field label="Result" hint="from the measured values: any value outside its limits fails"><Choice value={v.result} onChange={set('result')}
          options={[{ value: '', label: 'from the values' }, { value: 'conditional', label: 'conditional (if within limits)' }]} /></Field>}
      </div>
      {st && (
        <Table className="table" size="small">
          <TableHead><TableRow><TableCell>Parameter</TableCell><TableCell className="num">Min</TableCell><TableCell className="num">Max</TableCell><TableCell className="num">Measured</TableCell><TableCell /></TableRow></TableHead>
          <TableBody>{st.params.map((p) => {
            const x = vals[p.param];
            const ok = x === undefined || x === '' ? null : (p.min_value === null || x >= p.min_value) && (p.max_value === null || x <= p.max_value);
            return (
              <TableRow key={p.id}>
                <TableCell>{p.param}{p.unit ? ' (' + p.unit + ')' : ''}</TableCell><TableCell className="num">{p.min_value === null ? '-' : p.min_value}</TableCell><TableCell className="num">{p.max_value === null ? '-' : p.max_value}</TableCell>
                <TableCell className="num"><NumInput value={x} onChange={(y) => setVals({ ...vals, [p.param]: y })} style={{ width: 100 }} aria-label={p.param} /></TableCell>
                <TableCell>{ok === null ? '' : <StatusPill status={ok ? 'pass' : 'fail'} />}</TableCell>
              </TableRow>
            );
          })}</TableBody>
        </Table>
      )}
      {st && !st.params.length && <div className="info-box">This standard has no measured limits yet: add them under Standards.</div>}
      <Field label="Notes"><TextInput value={v.notes} onChange={set('notes')} /></Field>
    </Modal>
  );
}

function InspectionDetail({ id, onClose }: { id: Id; onClose: () => void }) {
  const [i] = useApi<Inspection>('/erp/qm/inspections/' + id);
  return (
    <Modal title={i ? 'Inspection ' + i.insp_no : 'Inspection'} onClose={onClose} footer={<Button className="btn" onClick={onClose}>Close</Button>}>
      {!i ? <Loading /> : (
        <div className="stack">
          <div className="chips"><span className="chip">{i.subject_type}</span>
            <span className="chip">{i.batch_no || i.soil_no || i.designation || i.material_name || i.warehouse_code || i.order_no || i.harvest_no || '-'}</span>
            <span className="chip">{d10(i.inspected_on)}</span><span className="chip">{i.standard_code ? i.standard_code + ' · ' + i.standard_title : 'no standard'}</span>
            <span className="chip">{i.inspector_name}</span><StatusPill status={i.result} /></div>
          <DataTable rows={i.values} rowKey={(r) => r.id} empty="No measured values" columns={[{ key: 'param', label: 'Parameter' },
            { key: 'value', label: 'Value', align: 'right', render: (r) => r1(r.value) + (r.unit ? ' ' + r.unit : '') },
            { key: 'ok', label: '', render: (r) => (r.ok === null ? '-' : <StatusPill status={Number(r.ok) ? 'pass' : 'fail'} />) }]} />
          {i.notes && <p>{i.notes}</p>}
          {i.deviations.length > 0 && <div className="info-box">Deviations: {i.deviations.map((d) => d.dev_no).join(', ')}</div>}
        </div>
      )}
    </Modal>
  );
}

function DeviationDetail({ id, meta, onClose, onChanged }: { id: Id; meta: AreaMeta; onClose: () => void; onChanged: () => void }) {
  const [d, reload] = useApi<Deviation>('/erp/qm/deviations/' + id);
  const [cause, setCause] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [run, busy] = useAction(async () => { await reload(); onChanged(); });
  if (!d) return <Modal title="Deviation" onClose={onClose}><Loading /></Modal>;
  return (
    <Modal title={'Deviation ' + d.dev_no} onClose={onClose} wide footer={<>
      {d.status !== 'closed' && <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} style={{ marginRight: 'auto' }}
        onClick={() => run(() => post('/erp/qm/deviations/' + d.id + '/close', { root_cause: cause === null ? d.root_cause : cause }), 'Deviation closed')}>Close deviation</Button>}
      <Button className="btn" onClick={onClose}>Close</Button></>}>
      <div className="stack">
        <div className="chips"><span className="chip">{d.subject_type}</span><span className="chip">found {d.found_on ? d10(d.found_on) : '-'}</span>
          {d.insp_no && <span className="chip">{d.insp_no}</span>}{d.order_no && <span className="chip">order {d.order_no}</span>}{d.batch_no && <span className="chip">batch {d.batch_no}</span>}
          <span className="chip">raised by {d.raised_by_name || '-'}</span><StatusPill status={d.severity} /><StatusPill status={d.status} /></div>
        <p>{d.description}</p>
        <Field label="Root cause"><TextInput value={cause === null ? d.root_cause || '' : cause} onChange={setCause} disabled={d.status === 'closed'} /></Field>
        <RegisterTab area="qm" reg="actions" meta={meta} title="Corrective actions" filters={{ deviation_id: d.id }} defaults={{ deviation_id: d.id }} hide={['deviation_id']}
          reloadKey={key} onChanged={() => { setKey(key + 1); reload(); }} maxHeight={260} />
      </div>
    </Modal>
  );
}

function CertifyForm({ batch, onClose, onSaved }: { batch: AwaitingBatch; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Row>({ batch_id: batch.id, cert_class: '', valid_months: 12 });
  const [run, busy] = useAction(onSaved);
  return (
    <Modal title={'Certify ' + batch.batch_no} onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => post<{ cert_no: string; valid_until: string }>('/erp/qm/certify', v), (r) => 'Certificate ' + r.cert_no + ' valid until ' + r.valid_until)}>Issue certificate</Button></>}>
      <p className="small muted">The latest laboratory inspection of the batch must have passed against a seed standard.</p>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Class"><Choice value={v.cert_class} onChange={(x) => setV({ ...v, cert_class: x })} options={[{ value: '', label: 'from the generation' },
          { value: 'foundation', label: 'foundation' }, { value: 'registered', label: 'registered' }, { value: 'certified', label: 'certified' }]} /></Field>
        <Field label="Valid (months)"><NumInput value={v.valid_months} onChange={(x) => setV({ ...v, valid_months: x })} min={1} max={24} /></Field>
      </div>
    </Modal>
  );
}

function ParamsEditor({ standard, onClose, onSaved }: { standard: Standard; onClose: () => void; onSaved: () => void }) {
  const [rows, setRows] = useState<Array<{ param: string; unit: string; min_value: number | ''; max_value: number | '' }>>(standard.params.map((p) => ({ param: p.param, unit: p.unit || '', min_value: p.min_value === null ? '' : p.min_value, max_value: p.max_value === null ? '' : p.max_value })));
  const [run, busy] = useAction(onSaved);
  const set = (i: number, k: string, x: string | number) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: x } : r)));
  return (
    <Modal title={'Limits · ' + standard.code} onClose={onClose} wide footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={() => run(() => put('/erp/qm/standards/' + standard.id + '/params', { params: rows }), 'Limits saved')}>Save</Button></>}>
      <Table className="table" size="small">
        <TableHead><TableRow><TableCell>Parameter</TableCell><TableCell>Unit</TableCell><TableCell>Minimum</TableCell><TableCell>Maximum</TableCell><TableCell /></TableRow></TableHead>
        <TableBody>{rows.map((r, i) => (
          <TableRow key={i}>
            <TableCell><TextInput value={r.param} onChange={(x) => set(i, 'param', x)} aria-label="Parameter" /></TableCell>
            <TableCell><TextInput value={r.unit} onChange={(x) => set(i, 'unit', x)} style={{ width: 70 }} aria-label="Unit" /></TableCell>
            <TableCell><NumInput value={r.min_value} onChange={(x) => set(i, 'min_value', x)} style={{ width: 90 }} aria-label="Minimum" /></TableCell>
            <TableCell><NumInput value={r.max_value} onChange={(x) => set(i, 'max_value', x)} style={{ width: 90 }} aria-label="Maximum" /></TableCell>
            <TableCell><IconButton className="btn" size="small" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove">×</IconButton></TableCell>
          </TableRow>
        ))}</TableBody>
      </Table>
      <Button className="btn" onClick={() => setRows(rows.concat([{ param: '', unit: '', min_value: '', max_value: '' }]))}>+ Parameter</Button>
    </Modal>
  );
}

function SoilMap() {
  const [d] = useApi<SoilMapData>('/erp/qm/soil');
  const [sel, setSel] = useState<Id | null>(null);
  if (!d) return <Loading />;
  const fields = d.fields.map((f) => ({ ...f, id: f.field_id }));
  const f = sel && fields.find((x) => x.id === sel);
  const fails = fields.filter((x) => x.failed.length).length;
  return (
    <div className="grid g-side-r">
      <Panel title={'Soil quality against ' + (d.standard ? d.standard.code : 'the soil standard')} extra={<span className="small muted">{fails} of {fields.length} fields outside a limit</span>}>
        <FarmMap fields={fields} fieldOpacity={0.6} selectedId={sel} onFieldClick={(x) => setSel(x.id)} onMapClick={() => setSel(null)} featureLabels={false}
          fillFor={(x) => (x.sample_date ? (x.ok ? RESULT_COLORS.pass : RESULT_COLORS.fail) : '#cfd8d2')} labelFor={(x) => [x.soil_no, x.ph ? 'pH ' + r1(x.ph) : '']}
          legend={[{ color: RESULT_COLORS.pass, label: 'Within the limits' }, { color: RESULT_COLORS.fail, label: 'Outside a limit' }, { color: '#cfd8d2', label: 'No sample' }]} />
      </Panel>
      <div className="stack">
        {f ? (
          <Panel title={'Field ' + f.soil_no} extra={<IconButton className="btn" size="small" aria-label="Close" onClick={() => setSel(null)}>×</IconButton>}>
            <p className="small muted">sampled {d10(f.sample_date)}</p>
            <table className="table"><tbody>{(['ph', 'organic_matter', 'n', 'p', 'k'] as const).map((k) => (
              <tr key={k} className={f.failed.indexOf(k) >= 0 ? 'text-bad' : ''}><td>{k === 'ph' ? 'pH' : k.replace('_', ' ')}</td><td className="num">{r1(f[k])}</td>
                <td>{f.failed.indexOf(k) >= 0 ? <StatusPill status="fail" /> : ''}</td></tr>
            ))}</tbody></table>
          </Panel>
        ) : <div className="info-box">Click a field for its latest soil test.</div>}
        {d.standard && (
          <Panel title="Limits">
            <DataTable rows={d.standard.params} rowKey={(r) => r.id} columns={[{ key: 'param', label: 'Parameter' }, { key: 'min_value', label: 'Min', align: 'right', render: (r) => (r.min_value === null ? '-' : r.min_value) },
              { key: 'max_value', label: 'Max', align: 'right', render: (r) => (r.max_value === null ? '-' : r.max_value) }]} />
          </Panel>
        )}
      </div>
    </div>
  );
}

export default function QmPage({ user }: { user: User }) {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [batch, setBatch] = useQueryParam('batch', '');
  const [meta] = useMeta('qm');
  const [standards, reloadStd] = useApi<Standard[]>('/erp/qm/standards-full');
  const [form, setForm] = useState<Row | null>(null);
  const [insp, setInsp] = useState<Id | null>(null);
  const [dev, setDev] = useState<Id | null>(null);
  const [cert, setCert] = useState<AwaitingBatch | null>(null);
  const [params, setParams] = useState<Standard | null>(null);
  const [key, setKey] = useState(0);
  const bump = () => setKey(key + 1);
  const [run, busy] = useAction(bump);
  const canTrace = user.role === 'admin' || (user.permissions || []).indexOf('erp_sfm') >= 0;
  const openBatch = (id: Id) => { if (canTrace) setBatch(String(id)); };
  return (
    <div>
      <PageTitle>Quality management</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Overview' }, { key: 'inspections', label: 'Inspections' }, { key: 'deviations', label: 'Deviations' }, { key: 'spc', label: 'Process control' },
        { key: 'certificates', label: 'Seed certificates' }, { key: 'standards', label: 'Standards' }, { key: 'soil', label: 'Soil map' }]} active={tab} onChange={setTab} />
      {tab === 'overview' && <><AreaOverview area="qm" /><div className="area-details"><Overview key={key} onCertify={setCert} onBatch={openBatch} /></div></>}
      {tab === 'soil' && <SoilMap />}
      {tab === 'spc' && <Spc />}
      {!meta && ['inspections', 'deviations', 'certificates', 'standards'].indexOf(tab) >= 0 && <Loading />}
      {meta && tab === 'inspections' && (
        <Panel title="Inspections" extra={<Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setForm({})}>+ Inspection</Button>}>
          <RegisterTab area="qm" reg="inspections" meta={meta} reloadKey={key} onOpen={(r) => setInsp(r.id)} />
        </Panel>
      )}
      {meta && tab === 'deviations' && <Registers area="qm" meta={meta} regs={['deviations', 'actions']} param="dreg"
        extra={{ deviations: { onOpen: (r) => setDev(r.id), reloadKey: key } }} />}
      {meta && tab === 'certificates' && (
        <Panel title="Seed certificates">
          <RegisterTab area="qm" reg="certificates" meta={meta} reloadKey={key} onOpen={(r) => openBatch(r.batch_id)} actions={(r) => (r.status === 'valid' ? (
            <Button className="btn" disabled={busy} onClick={() => {
              const reason = window.prompt('Why is certificate ' + r.cert_no + ' revoked? The batch is blocked and a critical deviation is raised.');
              if (reason) run(() => post('/erp/qm/certificates/' + r.id + '/revoke', { reason }), 'Certificate revoked');
            }}>Revoke</Button>) : null)} />
        </Panel>
      )}
      {meta && tab === 'standards' && (
        <Panel title="Quality standards">
          <RegisterTab area="qm" reg="standards" meta={meta} reloadKey={key} onChanged={reloadStd} actions={(r) => {
            const s = (standards || []).find((x) => x.id === r.id);
            return s ? <Button className="btn" onClick={() => setParams(s)}>Limits ({s.params.length})</Button> : null;
          }} />
        </Panel>
      )}
      {form && meta && standards && <InspectionForm meta={meta} standards={standards} init={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); bump(); }} />}
      {insp && <InspectionDetail id={insp} onClose={() => setInsp(null)} />}
      {dev && meta && <DeviationDetail id={dev} meta={meta} onClose={() => setDev(null)} onChanged={bump} />}
      {cert && <CertifyForm batch={cert} onClose={() => setCert(null)} onSaved={() => { setCert(null); bump(); }} />}
      {params && <ParamsEditor standard={params} onClose={() => setParams(null)} onSaved={() => { setParams(null); reloadStd(); bump(); }} />}
      {batch && <TraceView key={batch} id={batch} onClose={() => setBatch('')} onBatch={openBatch} />}
    </div>
  );
}
