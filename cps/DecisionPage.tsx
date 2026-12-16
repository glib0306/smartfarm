// CPS decision support (SRS 5.7): recommendations for irrigation, fertiliser, pest and weed control, harvest timing,
// frost, yield gaps, greenhouses and sensor upkeep, each with its rationale, data basis and method. A recommendation
// never operates equipment: accepting it only forwards it to MES, where people plan and do the work (SRS 5.7, 12.4).
import React, { useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import { post } from '../server/frontend/src/api';
import FarmMap from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../server/frontend/src/components/ui';
import { Field, useApi, useQueryParam } from '../server/frontend/src/components/common';
import { useAction } from '../server/frontend/src/components/kit';
import { BasisBadge, Dot, PRIORITY_COLORS, UserLike, can, hhmm } from './cpsKit';
import { GrowthResponse, Recommendation } from './types';

const CATEGORY_LABEL: Record<string, string> = { irrigation: 'Irrigation', fertilization: 'Fertilisation', pest_control: 'Pest & disease control', weeding: 'Weeding', harvest: 'Harvest', frost: 'Frost',
  yield_gap: 'Yield gap', greenhouse: 'Greenhouse', sensor: 'Sensors' };
const where = (r: Recommendation): string => r.soil_no ? 'Field ' + r.soil_no : r.greenhouse_code ? 'Greenhouse ' + r.greenhouse_code : r.sensor_no ? 'Sensor ' + r.sensor_no : 'Farm';

function RecModal({ rec, user, onClose, onDone }: { rec: Recommendation; user: UserLike; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [run, busy] = useAction(() => { onDone(); onClose(); });
  const may = can(user, 'cps_advice');
  const decide = (decision: string, ok: string) => run(() => post('/cps/recommendations/' + rec.id + '/decide', { decision, note }), ok);
  return (
    <Modal title={rec.rec_no + ' · ' + rec.title} onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Close</Button>
      {may && (rec.status === 'open' || rec.status === 'accepted') && <Button className="btn" disabled={busy || !note.trim()} title={note.trim() ? '' : 'Give the reason in the note'} onClick={() => decide('dismiss', 'Dismissed')}>Dismiss</Button>}
      {may && rec.status === 'open' && <Button className="btn btn-primary" disabled={busy} onClick={() => decide('accept', 'Accepted and forwarded to MES')} variant="contained" color="primary">Accept</Button>}
      {may && rec.status === 'accepted' && <Button className="btn btn-primary" disabled={busy} onClick={() => decide('done', 'Marked as done')} variant="contained" color="primary">Mark done</Button>}
    </>}>
      <p><Dot color={PRIORITY_COLORS[rec.priority]}>{rec.priority} priority</Dot> · {CATEGORY_LABEL[rec.category] || rec.category} · {where(rec)} · <StatusPill status={rec.status} /></p>
      <h4>Recommended action</h4>
      <p><b>{rec.action}</b>{rec.quantity !== null && <> · {rec.quantity} {rec.unit}</>}</p>
      {rec.expected_gain && <p className="small">Expected effect: {rec.expected_gain}</p>}
      <h4>Why</h4><p>{rec.rationale}</p>
      <p className="small">Data basis: <BasisBadge basis={rec.basis} /> · method: {rec.method}</p>
      <p className="small muted">Raised {hhmm(rec.created_at)}, last confirmed {hhmm(rec.refreshed_at)}{rec.valid_until ? ', valid until ' + hhmm(rec.valid_until) : ''}.
        {rec.decided_at && <> Decided {hhmm(rec.decided_at)} by {rec.decided_by_name || '-'}{rec.decision_note ? ': ' + rec.decision_note : ''}.</>}</p>
      <Alert className="small" severity="warning">CPS does not switch pumps, valves or machines. Accepting sends the recommendation to MES, where the work is planned and carried out by people.</Alert>
      {may && (rec.status === 'open' || rec.status === 'accepted') && <Field label="Note (required to dismiss)"><TextField type="text" value={note} onChange={(e) => setNote(e.target.value)} inputProps={{ maxLength: 255 }} fullWidth /></Field>}
      {!may && <p className="small muted">Deciding on recommendations needs the "CPS decision support" permission.</p>}
    </Modal>
  );
}

export default function DecisionPage({ user }: { user: UserLike }) {
  const [status, setStatus] = useQueryParam('status', 'live');
  const [recId, setRecId] = useQueryParam('rec', '');
  const [cat, setCat] = useState('');
  const [rows, reload] = useApi<Recommendation[]>('/cps/recommendations?status=' + status);
  const [g] = useApi<GrowthResponse>('/cps/growth/fields');
  const [run, busy] = useAction(() => reload());
  const list = (rows || []).filter((r) => !cat || r.category === cat);
  const rec = rows && recId ? rows.find((r) => String(r.id) === recId) : undefined;
  const byField: Record<number, Recommendation> = {};
  list.forEach((r) => { if (r.field_id && (r.status === 'open' || r.status === 'accepted') && !byField[Number(r.field_id)]) byField[Number(r.field_id)] = r; });
  const counts: Record<string, number> = {};
  (rows || []).forEach((r) => { counts[r.category] = (counts[r.category] || 0) + 1; });
  return (
    <div>
      <PageTitle right={<Button className="btn" disabled={busy} onClick={() => run(() => post<{ created: number; updated: number; expired: number }>('/cps/recommendations/refresh', {}),
        (r) => r.created + ' new, ' + r.updated + ' confirmed, ' + r.expired + ' expired')}>Re-evaluate now</Button>}>Decision support</PageTitle>
      <Tabs tabs={[{ key: 'live', label: 'Open & accepted' }, { key: 'done', label: 'Done' }, { key: 'dismissed', label: 'Dismissed' }, { key: 'expired', label: 'Expired' }, { key: 'all', label: 'All' }]}
        active={status} onChange={setStatus} />
      <div className="grid g-side-r">
        <Panel title="Where action is recommended" extra={<span className="small muted">highest priority per field · click to open</span>}>
          {!g ? <Loading /> : (
            <FarmMap fields={g.fields} fieldOpacity={0.6} featureLabels={false}
              fillFor={(f) => (byField[f.id] ? PRIORITY_COLORS[byField[f.id].priority] : '#e9eeea')}
              labelFor={(f) => [f.soil_no, byField[f.id] ? CATEGORY_LABEL[byField[f.id].category] || byField[f.id].category : '']}
              onFieldClick={(f) => { if (byField[f.id]) setRecId(String(byField[f.id].id)); }}
              legend={[{ color: PRIORITY_COLORS.high, label: 'high' }, { color: PRIORITY_COLORS.medium, label: 'medium' }, { color: PRIORITY_COLORS.low, label: 'low' }, { color: '#e9eeea', label: 'nothing' }]} />
          )}
        </Panel>
        <Panel title="By category">
          <Table className="table" size="small"><TableBody>
            <TableRow className={!cat ? 'selected' : ''} onClick={() => setCat('')} style={{ cursor: 'pointer' }}><TableCell>All</TableCell><TableCell className="num">{(rows || []).length}</TableCell></TableRow>
            {Object.keys(counts).sort().map((k) => (
              <TableRow key={k} className={cat === k ? 'selected' : ''} onClick={() => setCat(cat === k ? '' : k)} style={{ cursor: 'pointer' }}><TableCell>{CATEGORY_LABEL[k] || k}</TableCell><TableCell className="num">{counts[k]}</TableCell></TableRow>
            ))}
          </TableBody></Table>
          <p className="small muted">Recommendations are re-evaluated every 15 minutes from the latest measurements, analyses and forecasts. One whose condition has gone expires by itself.</p>
        </Panel>
      </div>
      <Panel title="Recommendations">
        {!rows ? <Loading /> : (
          <DataTable rows={list} rowKey={(r) => r.id} maxHeight={560} empty="No recommendation" onRowClick={(r) => setRecId(String(r.id))} columns={[
            { key: 'priority', label: '', render: (r) => <Dot color={PRIORITY_COLORS[r.priority]}>{r.priority}</Dot> },
            { key: 'rec_no', label: 'No.' }, { key: 'category', label: 'Category', render: (r) => CATEGORY_LABEL[r.category] || r.category },
            { key: 'where', label: 'Where', render: where }, { key: 'title', label: 'Recommendation' },
            { key: 'action', label: 'Action', render: (r) => <span className="small">{r.action}{r.quantity !== null ? ' · ' + r.quantity + ' ' + (r.unit || '') : ''}</span> },
            { key: 'basis', label: 'Basis', render: (r) => <BasisBadge basis={r.basis} /> },
            { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status} /> },
            { key: 'refreshed_at', label: 'Updated', render: (r) => hhmm(r.refreshed_at) }]} />
        )}
      </Panel>
      {rec && <RecModal rec={rec} user={user} onClose={() => setRecId(null)} onDone={reload} />}
    </div>
  );
}
