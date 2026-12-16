// Model analysis with trained models and the local AI (GET/POST /api/cps/models/ml and /api/cps/models/ai):
//  * the trained yield models (baseline, ridge regression, PyTorch neural network, random forest, gradient-boosted trees)
//    with their scores on held-out seasons,
//  * the model cards of every stored model (GET /api/cps/models/cards) with the ONNX download of the network and ridge,
//  * what drives the yield: input importance of the neural network,
//  * analysis notes written by the local language model from the screen's figures; numbers not found in the
//    figures are marked.
import React, { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { getToken, post } from '../server/frontend/src/api';
import { Loading, Panel, notify, notifyError } from '../server/frontend/src/components/ui';
import { useApi } from '../server/frontend/src/components/common';
import { ProgressList } from '../server/frontend/src/components/charts';
import { Icon } from '../server/frontend/src/components/icons';
import { num } from './screenKit';

interface Score { n: number; rmse: number; mae: number; mape: number; bias: number; r2: number | null }
interface ModelScore extends Score { crops: { [crop: string]: Score }; seasons: Array<Score & { year: number }> }
interface MlRun {
  id: number; trained_at: string; samples: number; seasons: number[]; method: string; best: string;
  validation: { [model: string]: ModelScore };
  importance: Array<{ key: string; label: string; rmse_increase: number }>;
  ridge_coefficients: Array<{ key: string; label: string; per_sd: number }>;
}
interface MlResponse { run: MlRun | null; training: boolean; error: string | null; can_train: boolean }
interface Note { text: string; unverified: string[]; issues?: string[] }
interface AiResponse {
  status: { url: string; model: string; reachable: boolean; installed: boolean; message: string | null };
  can_write: boolean;
  latest: { id: number; model: string; ms: number; created_at: string; created_by: string | null; notes: Note[] } | null;
}

const MODELS: Array<[string, string, string]> = [
  ['baseline', 'Field history', 'the field’s mean yield in the other seasons'],
  ['ridge', 'Ridge regression', 'linear, penalty chosen by cross-validation'],
  ['mlp', 'Neural network', 'PyTorch, 2 hidden layers, 3 seeds averaged'],
  ['forest', 'Random forest', '120 regression trees on bootstrap samples'],
  ['boosting', 'Gradient-boosted trees', '250 shallow trees, each on the remaining error'],
];

/** the trained models' scores on held-out seasons, with retraining */
export function TrainedModels() {
  const [d, reload] = useApi<MlResponse>('/cps/models/ml');
  const [busy, setBusy] = useState(false);
  const training = !!d && d.training;
  useEffect(() => {
    if (!training) return undefined;
    const t = window.setInterval(() => { reload(); }, 5000);
    return () => window.clearInterval(t);
  }, [training, reload]);
  if (d === undefined) return null;
  if (!d) return <Loading />;
  const run = d.run;
  const retrain = (): void => {
    setBusy(true);
    post<{ message: string }>('/cps/models/ml/train').then((r) => { notify(r.message); reload(); }).catch(notifyError).finally(() => setBusy(false));
  };
  const extra = (
    <span className="row small">
      {training ? <span className="muted">training…</span> : run ? <span className="muted">trained {run.trained_at.slice(0, 16)}</span> : null}
      {d.can_train && <Button className="btn" disabled={busy || training} onClick={retrain}><Icon name="history" size={15} /> Retrain</Button>}
    </span>
  );
  return (
    <Panel title="Trained Yield Models (held-out seasons)" className="erp-card span2" extra={extra}>
      {d.error && <Alert severity="warning">The last training failed: {d.error}</Alert>}
      {!run ? <Loading text="Training the models on the recorded seasons (about a minute) ..." /> : (
        <>
          <Table className="table erp-table" size="small">
            <TableHead><TableRow><TableCell component="th">Model</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>R²</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>RMSE (t/ha)</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>MAE</TableCell>
              <TableCell component="th" style={{ textAlign: 'right' }}>MAPE</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Rice MAPE</TableCell><TableCell component="th" style={{ textAlign: 'right' }}>Wheat MAPE</TableCell>
              <TableCell component="th" style={{ textAlign: 'right' }}>Worst season RMSE</TableCell></TableRow></TableHead>
            <TableBody>
              {MODELS.filter(([k]) => run.validation[k]).map(([k, label, how]) => {
                const v = run.validation[k];
                const worst = v.seasons.reduce((a, s) => (s.rmse > a.rmse ? s : a), v.seasons[0]);
                return (
                  <TableRow key={k} className={k === run.best ? 'total' : ''}>
                    <TableCell><b>{label}</b>{k === run.best && <span className="pill pill-approved" style={{ marginLeft: 6 }}>best</span>}<div className="small muted">{how}</div></TableCell>
                    <TableCell style={{ textAlign: 'right' }}>{num(v.r2, 3)}</TableCell><TableCell style={{ textAlign: 'right' }}>{num(v.rmse, 3)}</TableCell><TableCell style={{ textAlign: 'right' }}>{num(v.mae, 3)}</TableCell>
                    <TableCell style={{ textAlign: 'right' }}>{num(v.mape, 2)} %</TableCell>
                    <TableCell style={{ textAlign: 'right' }}>{v.crops.rice ? num(v.crops.rice.mape, 2) + ' %' : '-'}</TableCell>
                    <TableCell style={{ textAlign: 'right' }}>{v.crops.wheat ? num(v.crops.wheat.mape, 2) + ' %' : '-'}</TableCell>
                    <TableCell style={{ textAlign: 'right' }}>{num(worst.rmse, 3)} <span className="small muted">({worst.year})</span></TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <div className="muted small">
            Learned from {run.samples} recorded seasons of the fields ({run.seasons[0]}–{run.seasons[run.seasons.length - 1]}). Each season is held out in turn: the
            models are trained on the other seasons and scored on the held-out one, so every figure is on data the model has not seen. The live predictions above
            still come from the factor model: this season’s nitrogen applications are not recorded per field, and the season is not finished, so the trained models
            have no complete inputs for it yet.
          </div>
        </>
      )}
    </Panel>
  );
}

interface Card {
  key: string; name: string; family: string; area: string; purpose: string; intended_use: string; not_for: string[]; version: string;
  run: { run_id: number; trained_at: string; app_version: string | null; samples: number; checksum: string; checksum_of: string };
  method: string; settings: Record<string, unknown> | null; inputs: { key: string; label: string }[]; output: string;
  data: { source: string; records: number; seasons?: number[]; fields?: number; crops?: Record<string, number>;
    ranges?: Record<string, { label: string; min: number; max: number }>; yield_t_ha?: { min: number; max: number }; ranges_from?: string; records_sha256?: string | null };
  evaluation: { method: string; held_out: boolean; rmse: number; mape?: number; r2?: number | null; by_crop?: { crop: string; n: number; rmse: number; mape: number }[] };
  licence: { model: string; libraries: { name: string; version: string; licence: string }[] }; exports: string[]; stale: string | null;
}

/** downloads the ONNX file of a model of the latest run (the server checks it against the stored model first) */
async function downloadOnnx(model: string): Promise<void> {
  const res = await fetch((process.env.REACT_APP_API || '') + '/api/cps/models/ml/onnx?model=' + model, { headers: { Authorization: 'Bearer ' + getToken() } });
  if (!res.ok) { let m = 'Export failed (' + res.status + ')'; try { m = (await res.json()).error || m; } catch (e) { /* keep */ } throw new Error(m); }
  const name = (/filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '') || [])[1] || 'model.onnx';
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify(name + ' downloaded (SHA-256 ' + (res.headers.get('X-Onnx-Sha256') || '').slice(0, 12) + '…)');
}

/** model cards: which parameters are in use, what they learned from, how they were scored, licences, intended use */
export function ModelCards() {
  const [d] = useApi<{ cards: Card[]; can_export: boolean }>('/cps/models/cards');
  const [open, setOpen] = useState<string>('');
  if (!d) return null;
  return (
    <Panel title="Model Cards" className="erp-card span3">
      {/* the table scrolls inside the card on a narrow screen instead of running past its edge */}
      <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
      <Table className="table erp-table" size="small">
        <TableHead><TableRow><TableCell component="th">Model</TableCell><TableCell component="th">Version in use</TableCell><TableCell component="th">Learned from</TableCell>
          <TableCell component="th">Scored</TableCell><TableCell component="th">Parameters SHA-256</TableCell><TableCell component="th" /></TableRow></TableHead>
        <TableBody>
          {d.cards.map((c) => (
            <React.Fragment key={c.key}>
              <TableRow className="clickable" onClick={() => setOpen(open === c.key ? '' : c.key)}>
                <TableCell><b>{c.name}</b><div className="small muted">{c.family} · {c.area}</div></TableCell>
                <TableCell>{c.version}<div className="small muted">{String(c.run.trained_at).slice(0, 16)}{c.run.app_version ? ' · SmartFarm ' + c.run.app_version : ''}</div></TableCell>
                <TableCell>{c.data.records} records{c.data.seasons ? ' · ' + c.data.seasons[0] + '–' + c.data.seasons[c.data.seasons.length - 1] : ''}</TableCell>
                <TableCell>RMSE {num(c.evaluation.rmse, 3)} t/ha<div className="small muted">{c.evaluation.held_out ? 'held-out seasons' : 'on its training data'}</div></TableCell>
                <TableCell><code title={c.run.checksum}>{c.run.checksum.slice(0, 16)}…</code></TableCell>
                <TableCell>{open === c.key ? '▴' : '▾'}</TableCell>
              </TableRow>
              {open === c.key && (
                <TableRow><TableCell colSpan={6}>
                  <div className="model-card">
                    {c.stale && <Alert severity="warning" sx={{ mb: 1 }}>{c.stale}</Alert>}
                    <p><b>Purpose.</b> {c.purpose}</p>
                    <p><b>Intended use.</b> {c.intended_use}</p>
                    <p><b>Not for.</b> {c.not_for.join('; ')}.</p>
                    <p><b>Method.</b> {c.method}</p>
                    {c.settings && <p><b>Settings.</b> <code>{JSON.stringify(c.settings)}</code></p>}
                    <p><b>Inputs.</b> {c.inputs.map((x) => x.label).join(', ')}. <b>Output.</b> {c.output}.</p>
                    <p><b>Data.</b> {c.data.source}{c.data.fields ? '; ' + c.data.fields + ' fields' : ''}{c.data.crops ? ' (' + Object.keys(c.data.crops).map((k) => k + ' ' + (c.data.crops || {})[k]).join(', ') + ')' : ''}.</p>
                    {c.data.ranges && <p><b>Ranges learned from.</b> {Object.keys(c.data.ranges).map((k) => { const r = (c.data.ranges || {})[k]; return r.label + ' ' + num(r.min, 1) + '–' + num(r.max, 1); }).join('; ')}{c.data.ranges_from ? ' (from ' + c.data.ranges_from + ')' : ''}.</p>}
                    <p><b>Evaluation.</b> {c.evaluation.method}: RMSE {num(c.evaluation.rmse, 3)} t/ha{c.evaluation.mape !== undefined ? ', MAPE ' + num(c.evaluation.mape, 2) + ' %' : ''}
                      {c.evaluation.r2 !== undefined && c.evaluation.r2 !== null ? ', R² ' + num(c.evaluation.r2, 3) : ''}
                      {c.evaluation.by_crop ? '; ' + c.evaluation.by_crop.map((x) => x.crop + ' MAPE ' + num(x.mape, 2) + ' %').join(', ') : ''}.</p>
                    <p><b>Checksum.</b> <code>{c.run.checksum}</code> ({c.run.checksum_of}).</p>
                    <p><b>Licence.</b> {c.licence.model}. Libraries: {c.licence.libraries.map((l) => l.name + ' ' + l.version + ' (' + l.licence + ')').join(', ')}.</p>
                    <p><b>Export.</b> {c.exports.join('; ')}.
                      {d.can_export && /ONNX/.test(c.exports.join()) && <Button className="btn" sx={{ ml: 1 }} onClick={() => downloadOnnx(c.key.split('.')[1]).catch(notifyError)}><Icon name="database" size={15} /> Download ONNX</Button>}</p>
                  </div>
                </TableCell></TableRow>
              )}
            </React.Fragment>
          ))}
        </TableBody>
      </Table>
      </div>
      <div className="muted small">The card of each stored model: the run in use and the SHA-256 of its stored parameters (anyone can check them against the database), the
        records it learned from, how it was scored, licences and what it is for. Click a row for the whole card.</div>
    </Panel>
  );
}

/** what drives the yield: how much the held-out error grows when one input is shuffled */
export function InputImportance() {
  const [d] = useApi<MlResponse>('/cps/models/ml');
  if (!d || !d.run) return null;
  const imp = d.run.importance;
  const top = Math.max(0.001, ...imp.map((x) => x.rmse_increase));
  return (
    <Panel title="What Drives Yield (neural network)" className="erp-card">
      <ProgressList showValue items={imp.map((x) => ({ label: x.label, pct: Math.max(0, (100 * x.rmse_increase) / top), value: (x.rmse_increase >= 0 ? '+' : '') + num(x.rmse_increase, 3) + ' t/ha' }))} />
      <div className="muted small">Increase of the held-out RMSE when the input is shuffled: the larger, the more the model relies on it. Near zero: the input adds nothing the
        others do not already say.</div>
    </Panel>
  );
}

/** analysis notes written by the local language model */
export function AiNotes() {
  const [d, reload] = useApi<AiResponse>('/cps/models/ai');
  const [busy, setBusy] = useState(false);
  if (d === undefined) return null;
  if (!d) return <Loading />;
  const write = (): void => {
    setBusy(true);
    post<{ ms: number }>('/cps/models/ai').then((r) => { notify('Notes written by the local AI in ' + Math.round(r.ms / 1000) + ' s.'); reload(); })
      .catch(notifyError).finally(() => setBusy(false));
  };
  const st = d.status;
  return (
    <div className="ai-notes">
      <div className="row small" style={{ justifyContent: 'space-between' }}>
        <b><Icon name="chip" size={15} /> Local AI ({st.model})</b>
        {d.can_write && <Button className="btn" disabled={busy || !st.installed} onClick={write}>{busy ? 'Writing… (up to a minute)' : d.latest ? 'Write again' : 'Write notes'}</Button>}
      </div>
      {!st.installed && <div className="small muted">{st.message}</div>}
      {d.latest ? (
        <>
          <ul className="cps-notes">
            {d.latest.notes.map((n, i) => {
              const problems = (n.unverified.length ? ['not in the figures: ' + n.unverified.join(', ')] : []).concat(n.issues || []);
              return (
                <li key={i} title={problems.length ? problems.join('; ') : 'Checked against the figures'}>
                  <Icon name={problems.length ? 'alert' : 'check'} size={15} />
                  <span>{n.text}{problems.length ? <span className="text-bad small"> (check: {problems.join('; ')})</span> : null}</span>
                </li>
              );
            })}
          </ul>
          <div className="small muted">Written by {d.latest.model} on this computer from the figures of this screen, {d.latest.created_at.slice(0, 16)}
            {d.latest.created_by ? ' for ' + d.latest.created_by : ''} ({Math.round(d.latest.ms / 1000)} s). Each number is checked against the figures and against the model the note names.</div>
        </>
      ) : st.installed ? <div className="small muted">No notes yet.</div> : null}
    </div>
  );
}
