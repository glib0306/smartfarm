// ERP labour management (SRS 3.3, HR-001 .. HR-015): employees and households, attendance (also derived from the
// MES work orders), labour use by unit / process / crop, utilisation, skills and training, labour safety and the
// monthly remuneration by work points.
import React, { useState } from 'react';
import TextField from '@mui/material/TextField';
import Button from '@mui/material/Button';
import { post } from '../../server/frontend/src/api';
import { useHistory } from 'react-router-dom';
import { DataTable, Loading, PageTitle, Panel, StatusPill, Tabs } from '../../server/frontend/src/components/ui';
import { Kpi, money, r1, useApi, useQueryParam } from '../../server/frontend/src/components/common';
import { BLUE, HBars, MonthBars, Period, Registers, d10, daysAgo, pct, today, useAction, useMeta } from '../../server/frontend/src/components/kit';
import { HrLabour, HrOverview, HrPay, HrUtilisation, Id } from './types';
import AreaOverview from '../AreaOverview';
import { EmployeeForm, EmployeeProfile, PeopleDirectory } from './EmployeeProfile';
import { HrWelfare } from './ErpExtras';

type OnEmployee = { onEmployee: (id: Id) => void };

function lastMonth() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return d.toISOString().slice(0, 7);
}

function Overview({ onEmployee }: OnEmployee) {
  const [o] = useApi<HrOverview>('/erp/hr/overview');
  if (!o) return <Loading />;
  const k = o.kpi;
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label="Employees" value={k.employees} sub={k.households + ' households · ' + k.labour_capable + ' able to work'} />
        <Kpi label="Attendance (30 days)" value={r1(k.attendance_pct)} unit="%" tone={k.attendance_pct >= 90 ? 'good' : 'bad'} />
        <Kpi label="Hours worked (30 days)" value={Math.round(k.hours_30d).toLocaleString()} unit="h" />
        <Kpi label="Qualifications expiring" value={k.expiring} sub="within 60 days" tone={k.expiring ? 'bad' : undefined} />
        <Kpi label="Safety incidents (30 days)" value={k.incidents_30d} tone={k.incidents_30d ? 'bad' : 'good'} />
      </div>
      <div className="grid g2">
        <Panel title="People by unit">
          <HBars rows={o.by_department} labelKey="name" valueKey="active" unit="active" />
        </Panel>
        <Panel title="Skill grades">
          <MonthBars rows={o.grades.map((g) => ({ ...g, label: 'Grade ' + g.grade }))} labelKey="label" series={[{ key: 'n', label: 'Employees', color: BLUE }]} height={170} />
        </Panel>
      </div>
      <div className="grid g3">
        <Panel title="Qualifications expiring">
          <DataTable rows={o.expiring} rowKey={(r) => r.id} onRowClick={(r) => onEmployee(r.employee_id)} empty="None in the next 60 days" columns={[
            { key: 'full_name', label: 'Employee' }, { key: 'qualification', label: 'Qualification' }, { key: 'expires_on', label: 'Expires', render: (r) => d10(r.expires_on) }]} />
        </Panel>
        <Panel title="Training">
          <DataTable rows={o.trainings} rowKey={(r) => r.id} empty="No training planned" columns={[
            { key: 'title', label: 'Course' }, { key: 'start_date', label: 'Starts', render: (r) => d10(r.start_date) },
            { key: 'attendees', label: 'People', align: 'right' }, { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status} /> }]} />
        </Panel>
        <Panel title="Recent safety records">
          <DataTable rows={o.incidents} rowKey={(r) => r.id} empty="No records" columns={[
            { key: 'record_date', label: 'Date', render: (r) => d10(r.record_date) }, { key: 'kind', label: 'Kind' },
            { key: 'full_name', label: 'Employee', render: (r) => r.full_name || '-' }, { key: 'severity', label: 'Severity', render: (r) => <StatusPill status={r.severity} /> }]} />
        </Panel>
      </div>
    </div>
  );
}

function Labour() {
  const [p, setP] = useState({ from: daysAgo(29), to: today() });
  const [d, reload] = useApi<HrLabour>('/erp/hr/labour?from=' + p.from + '&to=' + p.to);
  const [run, busy] = useAction(reload);
  const derive = () => run(() => post<{ derived: number; kept_manual: number }>('/erp/hr/attendance/derive', p), (r) => 'Attendance derived from the work orders: ' + r.derived + ' records' + (r.kept_manual ? ', ' + r.kept_manual + ' manual records kept' : ''));
  return (
    <div className="stack">
      <div className="reg-toolbar">
        <Period from={p.from} to={p.to} onChange={(from, to) => setP({ from, to })} />
        <span style={{ flex: 1 }} />
        <Button className="btn" onClick={derive} disabled={busy} title="Write attendance from the completed MES work orders of the period">Derive attendance from work orders</Button>
      </div>
      {!d ? <Loading /> : (
        <>
          <div className="kpi-row"><Kpi label="Hours worked" value={Math.round(d.total_hours).toLocaleString()} unit="h" sub={d.from + ' – ' + d.to} /></div>
          <Panel title="Hours by day">
            <MonthBars rows={d.by_day.map((x) => ({ ...x, label: x.date.slice(5) }))} labelKey="label" series={[{ key: 'hours', label: 'Hours', color: BLUE }]} unit="h" height={170} />
          </Panel>
          <div className="grid g3">
            <Panel title="By unit"><HBars rows={d.by_department} labelKey="label" valueKey="hours" unit="h" /></Panel>
            <Panel title="By process"><HBars rows={d.by_process} labelKey="label" valueKey="hours" unit="h" /></Panel>
            <Panel title="By crop"><HBars rows={d.by_crop} labelKey="label" valueKey="hours" unit="h" /></Panel>
          </div>
        </>
      )}
    </div>
  );
}

function Utilisation({ onEmployee }: OnEmployee) {
  const [p, setP] = useState({ from: daysAgo(29), to: today() });
  const [d] = useApi<HrUtilisation>('/erp/hr/utilisation?from=' + p.from + '&to=' + p.to);
  return (
    <div className="stack">
      <div className="reg-toolbar"><Period from={p.from} to={p.to} onChange={(from, to) => setP({ from, to })} />
        {d && <span className="small muted">{d.workdays} working days × {d.hours_per_day} h available per person</span>}</div>
      {!d ? <Loading /> : (
        <div className="grid g-side">
          <Panel title="Utilisation by unit">
            <HBars rows={d.by_department} labelKey="department_name" valueKey="utilisation_pct" max={100} unit="%" />
          </Panel>
          <Panel title="Employees">
            <DataTable rows={d.employees} rowKey={(r) => r.id} maxHeight={560} onRowClick={(r) => onEmployee(r.id)} columns={[
              { key: 'full_name', label: 'Employee' }, { key: 'department_name', label: 'Unit' }, { key: 'skill_grade', label: 'Grade', align: 'right' },
              { key: 'present', label: 'Present', align: 'right' }, { key: 'absent', label: 'Absent', align: 'right' },
              { key: 'hours', label: 'Hours', align: 'right', render: (r) => r1(r.hours) },
              { key: 'utilisation_pct', label: 'Utilisation', align: 'right', render: (r) => pct(r.utilisation_pct) }]} />
          </Panel>
        </div>
      )}
    </div>
  );
}

function Pay({ onEmployee }: OnEmployee) {
  const [period, setPeriod] = useState(lastMonth());
  const [d, reload] = useApi<HrPay>('/erp/hr/pay?period=' + period);
  const [bonus, setBonus] = useState<Record<string, string>>({});
  const [run, busy] = useAction(reload);
  const ended = period < today().slice(0, 7);
  const open = d ? d.lines.filter((l) => !l.settled) : [];
  const settle = () => {
    if (!window.confirm('Settle the remuneration of ' + period + ' for ' + open.length + ' employees? The amounts are posted to finance and cannot be changed.')) return;
    run(() => post('/erp/hr/pay/settle', { period, bonuses: bonus }), 'Remuneration settled and posted to finance').then(() => setBonus({}));
  };
  return (
    <div className="stack">
      <div className="reg-toolbar">
        <label className="small muted">Month <TextField size="small" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></label>
        {d && <span className="small muted">point value {d.point_value} · grade factors {d.grade_factors.join(' / ')}</span>}
        <span style={{ flex: 1 }} />
        {d && (d.settled ? <StatusPill status="settled" /> : (
          <Button className="btn btn-primary" variant="contained" color="primary" disabled={busy || !ended || !open.length} onClick={settle}
            title={ended ? '' : 'A month is settled after it has ended'}>Settle {period}</Button>
        ))}
      </div>
      {!d ? <Loading /> : (
        <>
          <div className="kpi-row">
            <Kpi label="Employees paid" value={d.lines.length} />
            <Kpi label="Hours" value={Math.round(d.hours).toLocaleString()} unit="h" />
            <Kpi label="Total remuneration" value={money(d.total)} />
          </div>
          <Panel title={'Remuneration ' + period + (d.settled ? ' (settled)' : ' (preview)')}>
            <DataTable rows={d.lines} rowKey={(r) => r.employee_id} maxHeight={560} onRowClick={(r) => onEmployee(r.employee_id)} columns={[
              { key: 'full_name', label: 'Employee' }, { key: 'department_name', label: 'Unit' }, { key: 'skill_grade', label: 'Grade', align: 'right' },
              { key: 'workdays', label: 'Days', align: 'right' }, { key: 'hours', label: 'Hours', align: 'right', render: (r) => r1(r.hours) },
              { key: 'work_points', label: 'Work points', align: 'right', render: (r) => r1(r.work_points) },
              { key: 'base_amount', label: 'Base', align: 'right', render: (r) => money(r.base_amount) },
              { key: 'bonus', label: 'Bonus', align: 'right', render: (r) => (r.settled ? money(r.bonus) : (
                <TextField size="small" type="number" style={{ width: 80 }} value={bonus[r.employee_id] || ''} onClick={(e) => e.stopPropagation()} onChange={(e) => setBonus({ ...bonus, [r.employee_id]: e.target.value })} inputProps={{ min: 0, 'aria-label': 'Bonus for ' + r.full_name }} />)) },
              { key: 'amount', label: 'Amount', align: 'right', render: (r) => money(r.settled ? r.amount : r.base_amount + (Number(bonus[r.employee_id]) || 0)) }]} />
          </Panel>
        </>
      )}
    </div>
  );
}

export default function HrPage() {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [emp] = useQueryParam('emp', '');
  const history = useHistory();
  const [meta] = useMeta('hr');
  const [form, setForm] = useState(false);
  const [bump, setBump] = useState(0);
  // an employee's profile is a page of its own (?emp=ID): the browser's back button returns to where it was opened
  const openEmp = (id: Id) => {
    const q = new URLSearchParams(window.location.search);
    q.set('emp', String(id));
    history.push({ pathname: window.location.pathname, search: '?' + q.toString() });
    window.scrollTo(0, 0);
  };
  const back = () => {
    const q = new URLSearchParams(window.location.search);
    q.delete('emp');
    if (!q.get('tab')) q.set('tab', 'people');
    history.push({ pathname: window.location.pathname, search: '?' + q.toString() });
  };
  const newForm = form && meta && (
    <EmployeeForm meta={meta as any} onClose={() => setForm(false)} onSaved={(id) => { setForm(false); setBump((x) => x + 1); openEmp(id); }} />
  );
  if (emp) return <div><EmployeeProfile key={emp} id={Number(emp)} meta={meta as any} onBack={back} onOpen={openEmp} />{newForm}</div>;
  return (
    <div>
      <PageTitle>Labour management</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Overview' }, { key: 'people', label: 'Employees' }, { key: 'labour', label: 'Labour use' }, { key: 'utilisation', label: 'Utilisation' },
        { key: 'pay', label: 'Remuneration' }, { key: 'welfare', label: 'Insurance & welfare' }, { key: 'registers', label: 'Registers' }]} active={tab} onChange={setTab} />
      {tab === 'overview' && <><AreaOverview area="hr" /><div className="area-details"><Overview onEmployee={openEmp} /></div></>}
      {tab === 'people' && <PeopleDirectory onOpen={openEmp} onNew={() => setForm(true)} reloadKey={bump} />}
      {tab === 'labour' && <Labour />}
      {tab === 'utilisation' && <Utilisation onEmployee={openEmp} />}
      {tab === 'pay' && <Pay onEmployee={openEmp} />}
      {tab === 'welfare' && <HrWelfare meta={meta} onEmployee={openEmp} />}
      {tab === 'registers' && (
        <Registers area="hr" meta={meta} regs={['employees', 'households', 'family', 'education', 'career', 'attendance', 'qualifications', 'skills', 'trainings', 'attendees', 'safety', 'insurance', 'welfare']}
          extra={{ employees: { onOpen: (r) => openEmp(r.id), onNew: () => { setForm(true); return undefined; }, reloadKey: bump,
            actions: (r) => <Button className="btn" onClick={() => openEmp(r.id)}>Profile</Button> } }} />
      )}
      {newForm}
    </div>
  );
}
