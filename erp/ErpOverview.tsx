// Pieces of the ERP dashboard (ErpDashboard.tsx) from the production plans: this year's approved crop allocation on
// the farm photo, and the latest planning decisions.
import React, { ReactElement } from 'react';
import { Link } from 'react-router-dom';
import FarmMap from '../server/frontend/src/components/FarmMap';
import { Panel, StatusPill } from '../server/frontend/src/components/ui';
import { useApi } from '../server/frontend/src/components/common';

type Row = Record<string, any>;
interface PlanLine { field_id: number; soil_no: string; crop: string; cultivar_id: number; cultivar_color: string; cultivar_name: string }
interface Plan { id: number; plan_no: string; version: number; lines: PlanLine[] }
interface MapRow { id: number; soil_no: string; crop: string }

export function AllocationMap({ year }: { year: number | string }): ReactElement | null {
  const [tree] = useApi<{ current?: { id: number } | null }>('/erp/pl/tree?year=' + year);
  const cur = tree && tree.current;
  const [plan] = useApi<Plan>(cur ? '/erp/pl/plans/' + cur.id : null);
  if (!plan) return null;
  const by: Record<number, PlanLine> = {};
  plan.lines.forEach((l) => { by[l.field_id] = l; });
  const used: Record<number, { color: string; label: string }> = {};
  plan.lines.forEach((l) => { used[l.cultivar_id] = { color: l.cultivar_color, label: l.cultivar_name }; });
  return (
    <Panel title={'Crop allocation ' + year + ' · ' + plan.plan_no + ' v' + plan.version} extra={<Link className="small" to={'/erp/planning?plan=' + plan.id + '&view=allocation'}>Open in planning ›</Link>}>
      <FarmMap<MapRow> fields={plan.lines.map((l) => ({ id: l.field_id, soil_no: l.soil_no, crop: l.crop }))} height={420} fieldOpacity={0.65}
        fillFor={(f) => by[f.id].cultivar_color} labelFor={(f) => [f.soil_no, by[f.id].cultivar_name]}
        legend={Object.keys(used).map((k) => used[Number(k)])} />
    </Panel>
  );
}

export function RecentDecisions(): ReactElement | null {
  const [a] = useApi<{ pending: Row[]; decided: Row[] }>('/erp/pl/approvals');
  if (!a) return null;
  return (
    <Panel title="Planning decisions">
      <ul className="timeline">
        {a.pending.map((p) => <li key={'p' + p.id}><Link to={'/erp/planning?plan=' + p.id}>{p.plan_no} v{p.version}</Link> <StatusPill status="pending" />
          <div className="small muted">submitted {String(p.submitted_at).slice(0, 16)} by {p.submitted_by_name}</div></li>)}
        {a.decided.slice(0, 6).map((h) => <li key={h.id}>{h.plan_no} v{h.version} <StatusPill status={h.action} />
          <div className="small muted">{String(h.at).slice(0, 16)} · {h.user_name}{h.comment ? ' · ' + h.comment : ''}</div></li>)}
      </ul>
    </Panel>
  );
}
