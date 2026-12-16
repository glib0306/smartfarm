// CPS model analysis (mock-up "Model Analysis"): how good the CPS predictions were once the actual value was known -
// R², RMSE, MAE, MAPE, bias and interval coverage per model and crop, and predicted against actual for each field.
// Permissions: cps.
import React, { useState } from 'react';
import { DataTable, Loading, PageTitle, Panel } from '../server/frontend/src/components/ui';
import { Kpi, useApi } from '../server/frontend/src/components/common';
import { CAT, n1 } from './cpsKit';
import { ModelPoint, ModelsView } from './adminTypes';

// predicted (x) against actual (y) with the 1:1 line; one colour per crop, a ring of the surface colour around each dot
function Scatter({ points, unit }: { points: ModelPoint[]; unit: string }) {
  const [hover, setHover] = useState<ModelPoint | null>(null);
  const crops = Array.from(new Set(points.map((p) => p.crop)));
  const W = 420, H = 320, pad = { l: 46, r: 12, t: 12, b: 36 };
  const vals = points.flatMap((p) => [p.predicted, p.actual]);
  const lo = Math.floor(Math.min(...vals) * 0.95), hi = Math.ceil(Math.max(...vals) * 1.05);
  const x = (v: number) => pad.l + (W - pad.l - pad.r) * (v - lo) / (hi - lo);
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / (hi - lo));
  const ticks = [lo, (lo + hi) / 2, hi];
  return (
    <div>
      <div className="chart-legend">{crops.map((c, i) => <span key={c}><i style={{ background: CAT[i] }} />{c}</span>)}<span><i style={{ background: '#9aa8a0' }} />1 : 1</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Predicted against actual">
        {ticks.map((t) => <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#e3e9e5" />
          <text x={pad.l - 6} y={y(t) + 4} textAnchor="end">{n1(t)}</text>
          <text x={x(t)} y={H - pad.b + 14} textAnchor="middle">{n1(t)}</text>
        </g>)}
        <line x1={x(lo)} y1={y(lo)} x2={x(hi)} y2={y(hi)} stroke="#9aa8a0" strokeDasharray="4 4" strokeWidth={1.5} />
        <text x={(pad.l + W - pad.r) / 2} y={H - 4} textAnchor="middle">predicted {unit}</text>
        <text x={12} y={(pad.t + H - pad.b) / 2} textAnchor="middle" transform={`rotate(-90 12 ${(pad.t + H - pad.b) / 2})`}>actual {unit}</text>
        {points.map((p) => (
          <circle key={p.id} cx={x(p.predicted)} cy={y(p.actual)} r={hover === p ? 7 : 5} fill={CAT[crops.indexOf(p.crop)]} stroke="#fff" strokeWidth={2}
            onMouseEnter={() => setHover(p)} onMouseLeave={() => setHover(null)}>
            <title>{(p.field || '') + ' ' + p.crop + ': predicted ' + n1(p.predicted) + ', actual ' + n1(p.actual) + ' ' + unit}</title>
          </circle>
        ))}
      </svg>
      <div className="small" style={{ minHeight: 18, textAlign: 'center' }}>{hover ? <>
        <b>{hover.field} {hover.crop}</b> · predicted {n1(hover.predicted)} ({n1(hover.low)} – {n1(hover.high)}) · actual {n1(hover.actual)} {unit} · {hover.source}</> : 'Hover a dot for the field'}</div>
    </div>
  );
}

export default function ModelsPage() {
  const [d] = useApi<ModelsView>('/cps/models');
  if (!d) return <div><PageTitle>Model analysis</PageTitle><Loading /></div>;
  const best = d.models.length ? d.models.reduce((a, m) => ((m.mape || 999) < (a.mape || 999) ? m : a)) : null;
  const scored = d.models.reduce((a, m) => a + m.n, 0);
  const pending = d.pending.reduce((a, p) => a + p.predictions, 0);
  const unit = d.models[0] ? d.models[0].unit || '' : '';
  return (
    <div>
      <PageTitle>Model analysis</PageTitle>
      <div className="kpi-row">
        <Kpi label="Predictions scored" value={scored} sub={pending + ' still waiting for the actual value'} />
        <Kpi label="Best MAPE" value={best && best.mape !== null ? n1(best.mape) : '-'} unit="%" sub={best ? best.kind + ' · ' + best.crop + ' · ' + best.model : ''} tone={best && best.mape !== null && best.mape <= 10 ? 'good' : null} />
        <Kpi label="Interval coverage" value={best && best.coverage !== null ? best.coverage : '-'} unit="%" sub="actual inside the predicted range" />
      </div>
      <div className="grid g-side-r">
        <Panel title="Accuracy by model and crop">
          <DataTable rows={d.models} rowKey={(m) => m.kind + m.model + m.crop} empty="No prediction has an actual value yet" columns={[
            { key: 'kind', label: 'Prediction', render: (m) => m.kind.replace(/_/g, ' ') },
            { key: 'model', label: 'Model' },
            { key: 'crop', label: 'Crop' },
            { key: 'n', label: 'n', align: 'right' },
            { key: 'r2', label: 'R²', align: 'right', render: (m) => (m.r2 === null ? '-' : m.r2.toFixed(2)) },
            { key: 'rmse', label: 'RMSE', align: 'right', render: (m) => n1(m.rmse) + ' ' + (m.unit || '') },
            { key: 'mae', label: 'MAE', align: 'right', render: (m) => n1(m.mae) },
            { key: 'mape', label: 'MAPE', align: 'right', render: (m) => (m.mape === null ? '-' : n1(m.mape) + ' %') },
            { key: 'bias', label: 'Bias', align: 'right', render: (m) => (m.bias > 0 ? '+' : '') + n1(m.bias) },
            { key: 'coverage', label: 'In range', align: 'right', render: (m) => (m.coverage === null ? '-' : m.coverage + ' %') }]} />
          <p className="small muted">A prediction is scored when the actual value arrives (for yield: the harvest record). Bias above zero means the model
            predicts too high. Pending: {d.pending.map((p) => p.predictions + ' ' + p.kind.replace(/_/g, ' ')).join(', ') || 'none'}.</p>
        </Panel>
        <Panel title="Predicted against actual">
          {d.points.length ? <Scatter points={d.points} unit={unit} /> : <p className="muted">Nothing to compare yet.</p>}
        </Panel>
      </div>
    </div>
  );
}
