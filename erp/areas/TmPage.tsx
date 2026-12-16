// ERP technology management (SRS 3.4, TM-001 .. TM-012): science & technology plans, research projects with their
// progress against time and budget, technical documents with versions, research results and the review of how the
// technologies work in production (trial fields against the farm average).
import React, { useState } from 'react';
import Button from '@mui/material/Button';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../../server/frontend/src/components/ui';
import { Kpi, money, r1, useApi, useQueryParam } from '../../server/frontend/src/components/common';
import { BLUE, HBars, ORANGE, Registers, d10, pct, useMeta } from '../../server/frontend/src/components/kit';
import { TmDocVersion, TmImplementation, TmOverview } from './types';
import AreaOverview from '../AreaOverview';

function Progress({ value, mark, bad }: { value: number; mark: number; bad: boolean }) {
  return (
    <div className="bar" style={{ position: 'relative', height: 10, minWidth: 120 }} title={'Progress ' + r1(value) + ' % · time used ' + r1(mark) + ' %'}>
      <span style={{ width: Math.min(100, value) + '%', background: bad ? ORANGE : BLUE }} />
      <i style={{ position: 'absolute', top: -2, bottom: -2, width: 2, background: '#1d2a22', left: Math.min(100, mark) + '%' }} />
    </div>
  );
}

function Overview() {
  const [o] = useApi<TmOverview>('/erp/tm/overview');
  if (!o) return <Loading />;
  const k = o.kpi;
  return (
    <div className="stack">
      <div className="kpi-row">
        <Kpi label="S&T plans" value={k.plans} />
        <Kpi label="Active projects" value={k.active_projects} sub={k.behind + ' behind schedule'} tone={k.behind ? 'bad' : 'good'} />
        <Kpi label="Research budget" value={money(k.budget)} sub={money(k.spent) + ' spent'} />
        <Kpi label="Technical documents" value={k.documents} />
        <Kpi label="Technologies adopted on" value={r1(k.adopted_ha)} unit="ha" />
      </div>
      <Panel title="Research projects" extra={<span className="small muted">bar = progress, line = share of the project time used</span>}>
        <DataTable rows={o.projects} rowKey={(r) => r.id} columns={[
          { key: 'code', label: 'Code' }, { key: 'title', label: 'Project' }, { key: 'leader_name', label: 'Leader' },
          { key: 'end_date', label: 'Ends', render: (r) => d10(r.end_date) },
          { key: 'progress_pct', label: 'Progress', render: (r) => <Progress value={r.progress_pct} mark={r.time_pct} bad={r.behind} /> },
          { key: 'pp', label: '', align: 'right', render: (r) => pct(r.progress_pct) },
          { key: 'spent', label: 'Spent / budget', align: 'right', render: (r) => <span className={r.over_budget ? 'text-bad' : ''}>{money(r.spent)} / {money(r.budget)}</span> },
          { key: 'status', label: 'Status', render: (r) => <>{r.behind && <StatusPill status="behind" />} <StatusPill status={r.status} /></> }]} />
      </Panel>
      <div className="grid g3">
        <Panel title="Plans">
          <DataTable rows={o.plans} rowKey={(r) => r.id} columns={[{ key: 'plan_no', label: 'Plan' }, { key: 'title', label: 'Title' },
            { key: 'projects', label: 'Projects', align: 'right' }, { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status} /> }]} />
        </Panel>
        <Panel title="Documents by type">
          <HBars rows={o.documents} labelKey="doc_type" valueKey="current" refKey="n" fmtV={(v) => v} />
          <div className="small muted">bar = current versions, line = all versions</div>
        </Panel>
        <Panel title="Research results">
          <DataTable rows={o.results} rowKey={(r) => r.result_type} columns={[{ key: 'result_type', label: 'Type' }, { key: 'n', label: 'Results', align: 'right' },
            { key: 'adopted', label: 'Adopted', align: 'right' }, { key: 'area', label: 'Area ha', align: 'right', render: (r) => r1(r.area) }]} />
        </Panel>
      </div>
    </div>
  );
}

function Versions({ code, onClose }: { code: string; onClose: () => void }) {
  const [rows] = useApi<TmDocVersion[]>('/erp/tm/documents/' + encodeURIComponent(code) + '/versions');
  return (
    <Modal title={'Versions of ' + code} onClose={onClose} footer={<Button className="btn" onClick={onClose}>Close</Button>}>
      {!rows ? <Loading /> : (
        <DataTable rows={rows} rowKey={(r) => r.id} columns={[{ key: 'version', label: 'Version' }, { key: 'title', label: 'Title' },
          { key: 'issued_on', label: 'Issued', render: (r) => d10(r.issued_on) }, { key: 'owner_name', label: 'Owner' },
          { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status} /> }]} />
      )}
    </Modal>
  );
}

function Implementation() {
  const [d] = useApi<TmImplementation>('/erp/tm/implementation');
  if (!d) return <Loading />;
  return (
    <div className="stack">
      <Panel title="Technologies in production">
        <DataTable rows={d.technologies} rowKey={(r) => r.id} columns={[
          { key: 'code', label: 'Code', render: (r) => r.code + ' v' + r.version }, { key: 'title', label: 'Technology' }, { key: 'crop', label: 'Crop' },
          { key: 'reviews', label: 'Reviews', align: 'right' }, { key: 'area_ha', label: 'Area ha', align: 'right', render: (r) => r1(r.area_ha) },
          { key: 'yield_effect_pct', label: 'Yield effect', align: 'right', render: (r) => (r.reviews ? (r.yield_effect_pct > 0 ? '+' : '') + pct(r.yield_effect_pct) : '-') },
          { key: 'cost_effect_total', label: 'Cost effect', align: 'right', render: (r) => (r.reviews ? money(r.cost_effect_total) : '-') },
          { key: 'ass', label: 'Assessment', render: (r) => (r.reviews ? `${r.effective} effective · ${r.partly} partly · ${r.ineffective} not` : '-') }]} />
      </Panel>
      <div className="grid g2">
        <Panel title="Trial fields against the farm average">
          <HBars rows={d.trials.map((t) => ({ ...t, label: t.code + ' · ' + t.soil_no + ' ' + t.year }))} labelKey="label" valueKey="t_ha" refKey="farm_t_ha" unit="t/ha"
            color={(r) => (r.effect_pct >= 0 ? BLUE : ORANGE)} />
          <div className="small muted">bar = trial yield, line = farm average of the crop in that year</div>
        </Panel>
        <Panel title="Implementation reviews">
          <DataTable rows={d.reviews} rowKey={(r) => r.id} maxHeight={360} columns={[{ key: 'review_date', label: 'Date', render: (r) => d10(r.review_date) },
            { key: 'doc_code', label: 'Technology' }, { key: 'area_ha', label: 'ha', align: 'right', render: (r) => r1(r.area_ha) },
            { key: 'yield_effect_pct', label: 'Yield', align: 'right', render: (r) => pct(r.yield_effect_pct) },
            { key: 'assessment', label: 'Assessment', render: (r) => <StatusPill status={r.assessment} /> }]} />
        </Panel>
      </div>
    </div>
  );
}

export default function TmPage() {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [meta] = useMeta('tm');
  const [ver, setVer] = useState<string | null>(null);
  return (
    <div>
      <PageTitle>Technology management</PageTitle>
      <Tabs tabs={[{ key: 'overview', label: 'Overview' }, { key: 'implementation', label: 'Implementation' }, { key: 'registers', label: 'Registers' }]}
        active={tab} onChange={setTab} />
      {tab === 'overview' && <><AreaOverview area="tm" /><div className="area-details"><Overview /></div></>}
      {tab === 'implementation' && <Implementation />}
      {tab === 'registers' && (
        <Registers area="tm" meta={meta} regs={['plans', 'projects', 'documents', 'results', 'reviews']}
          extra={{ documents: { actions: (r) => <Button className="btn" onClick={() => setVer(r.code)}>Versions</Button> } }} />
      )}
      {ver && <Versions code={ver} onClose={() => setVer(null)} />}
    </div>
  );
}
