// Production diary: daily plan and performance per farmer. Third-level departments (work teams) write it; first- and
// second-level users pick one of their teams and see its diary read-only.
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, post } from '../server/frontend/src/api';
import { DataTable, Loading, PageTitle, Panel, Warning, notify, notifyError, SERIES } from '../server/frontend/src/components/ui';

interface DiaryRow { farmer_id: number; full_name: string; plan_qty: number | string; exec_qty: number | string; saved: boolean | number; [k: string]: any }
interface DiaryTeam { id: number; name: string; has_plan: boolean; written: boolean }
interface DiaryView {
  approved: boolean; writable: boolean; message?: string; department: string; date: string; team_id: number | null;
  teams?: DiaryTeam[]; rows?: DiaryRow[]; executed_by_orders?: boolean;
  plan: { variant_name: string; period_start: string; period_end: string; total_planned: number; tasks: Array<{ process: string; planned_qty: number; executed_qty: number }> };
  history: Array<{ report_date: string; plan_qty: number; exec_qty: number }>;
}

export default function Diary() {
  const [d, setD] = useState<DiaryView | null>(null);
  const [rows, setRows] = useState<DiaryRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [team, setTeam] = useState('');
  const load = useCallback(() => api<DiaryView>('/diary' + (team ? '?team=' + team : '')).then((r) => { setD(r); setRows(r.rows || []); }).catch(notifyError), [team]);
  useEffect(() => { load(); }, [load]);
  if (!d) return <Loading />;
  const teams = d.teams && d.teams.length ? (
    <label className="field-inline">Work team
      <TextField select size="small" value={String(d.team_id)} onChange={(e) => setTeam(e.target.value)} inputProps={{ 'aria-label': 'Work team' }}>
        {d.teams.map((t) => <MenuItem key={t.id} value={String(t.id)}>{t.name}{t.has_plan ? (t.written ? ' · written today' : ' · not written today') : ' · no approved 5-day plan'}</MenuItem>)}
      </TextField>
    </label>
  ) : null;
  if (!d.approved) {
    return (<div><PageTitle right={teams}>Production diary</PageTitle><Warning>{d.message}</Warning></div>);
  }
  const ro = !d.writable;
  const set = (i: number, k: 'plan_qty' | 'exec_qty', v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  async function save() {
    setBusy(true);
    try { const r = await post<{ message: string }>('/diary', { rows }); notify(r.message); load(); } catch (e) { notifyError(e); } finally { setBusy(false); }
  }
  const totalPlan = rows.reduce((a, r) => a + (Number(r.plan_qty) || 0), 0);
  const totalExec = rows.reduce((a, r) => a + (Number(r.exec_qty) || 0), 0);
  return (
    <div>
      <PageTitle right={ro ? teams : <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy} onClick={save}>Save daily report</Button>}>Production diary</PageTitle>
      {ro && <div className="info-box">Read-only: the diary is written by the work team itself. You see the team's entries for today.</div>}
      <div className="info-box">
        {d.department} · {d.date} · approved 5-day plan “{d.plan.variant_name}” ({d.plan.period_start} .. {d.plan.period_end}),
        total {d.plan.total_planned.toFixed(2)} ha. The date is taken from the server automatically.
      </div>
      {d.executed_by_orders && (
        <div className="info-box">This 5-day plan is executed through <Link to="/mes/production?tab=orders">production orders</Link>: the plan's progress comes from the
          orders' actual quantities. The diary keeps each farmer's daily record.</div>
      )}
      <div className="grid g2">
        <Panel title={`Daily plan and performance — ${d.date}`}>
          <DataTable<DiaryRow> rowKey={(r) => r.farmer_id} rows={rows} columns={[
            { key: 'full_name', label: 'Farmer' },
            { key: 'plan_qty', label: 'Plan (ha)', render: (r) => ro ? (r.saved ? r.plan_qty : '—') : <TextField size="small" type="number" className="cell" sx={{ width: 90 }} value={r.plan_qty}
              inputProps={{ step: '0.01', min: '0', 'aria-label': 'Plan of ' + r.full_name }} onChange={(e) => set(rows.indexOf(r), 'plan_qty', e.target.value)} /> },
            { key: 'exec_qty', label: 'Performance (ha)', render: (r) => ro ? (r.saved ? r.exec_qty : '—') : <TextField size="small" type="number" className="cell" sx={{ width: 90 }} value={r.exec_qty}
              inputProps={{ step: '0.01', min: '0', 'aria-label': 'Performance of ' + r.full_name }} onChange={(e) => set(rows.indexOf(r), 'exec_qty', e.target.value)} /> },
            { key: 'saved', label: '', render: (r) => (r.saved ? <span className="small muted">saved</span> : ro ? <span className="small muted">not written</span> : '') }]} />
          <div className="row small" style={{ marginTop: 8 }}>
            <b>Total</b> plan {totalPlan.toFixed(2)} ha · performance {totalExec.toFixed(2)} ha
            ({totalPlan ? Math.round(100 * totalExec / totalPlan) : 0}%)
          </div>
        </Panel>
        <Panel title="5-day plan execution">
          <DataTable rowKey={(t) => t.process} rows={d.plan.tasks} columns={[
            { key: 'process', label: 'Process' }, { key: 'planned_qty', label: 'Planned ha', align: 'right' },
            { key: 'executed_qty', label: 'Executed ha', align: 'right' }]} />
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={d.history} margin={{ top: 12, right: 8, left: -10, bottom: 0 }}>
              <CartesianGrid stroke="#e3e8e4" vertical={false} />
              <XAxis dataKey="report_date" tick={{ fontSize: 11 }} />
              <YAxis />
              <Tooltip />
              <Legend />
              <Bar dataKey="plan_qty" name="Plan" fill={SERIES[0]} />
              <Bar dataKey="exec_qty" name="Performance" fill={SERIES[2]} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>
      </div>
    </div>
  );
}
