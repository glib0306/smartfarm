// CPS data sources (mock-up "Data Sources"): everything the CPS models read - MES production data, weather and
// micro-climate, field measurements and laboratory tests, the IoT sensors - with the record count, the latest record and
// whether it is up to date. Permissions: cps.
import React from 'react';
import { DataTable, Loading, PageTitle, Panel, StatusPill } from '../server/frontend/src/components/ui';
import { Kpi, useApi } from '../server/frontend/src/components/common';
import { ago, n1 } from './cpsKit';
import { SourceRow, SourcesView } from './adminTypes';

const STATUS_TEXT: Record<SourceRow['status'], string> = { ok: 'ok', late: 'late', stale: 'stale', empty: 'empty' };

export default function DataSourcesPage() {
  const [d] = useApi<SourcesView>('/cps/sources');
  if (!d) return <div><PageTitle>Data sources</PageTitle><Loading /></div>;
  const live = d.sources.filter((s) => s.expected_h !== null);
  const fresh = live.filter((s) => s.status === 'ok').length;
  const total = d.sensors.reduce((a, s) => a + s.sensors, 0);
  const online = d.sensors.reduce((a, s) => a + s.online, 0);
  const records = d.sources.reduce((a, s) => a + s.records, 0);
  return (
    <div>
      <PageTitle right={<span className="small muted">sensor simulator {d.simulator ? 'on' : 'off'}</span>}>Data sources</PageTitle>
      <div className="kpi-row">
        <Kpi label="Sources" value={d.sources.length} sub={records.toLocaleString() + ' records'} />
        <Kpi label="Live feeds up to date" value={fresh + ' / ' + live.length} tone={fresh === live.length ? 'good' : 'bad'} />
        <Kpi label="Sensors online" value={online + ' / ' + total} tone={online === total ? 'good' : 'bad'} />
        <Kpi label="Readings (24 h)" value={d.reading_quality.reduce((a, q) => a + q.readings, 0).toLocaleString()}
          sub={d.reading_quality.map((q) => q.readings + ' ' + q.quality).join(' · ')} />
      </div>
      <div className="grid g-side-r">
        <Panel title="Data feeds">
          <DataTable rows={d.sources} rowKey={(s) => s.key} maxHeight={720} columns={[
            { key: 'group', label: 'From' },
            { key: 'name', label: 'Data' },
            { key: 'records', label: 'Records', align: 'right', render: (s) => s.records.toLocaleString() },
            { key: 'last_24h', label: 'Last 24 h', align: 'right', render: (s) => (s.last_24h === null ? '-' : s.last_24h.toLocaleString()) },
            { key: 'last', label: 'Latest', render: (s) => (s.last ? s.last + ' (' + ago(s.last) + ')' : '-') },
            { key: 'expected_h', label: 'Expected every', align: 'right', render: (s) => (s.expected_h === null ? 'on change' : n1(s.expected_h, ' h')) },
            { key: 'status', label: 'Status', render: (s) => <StatusPill status={STATUS_TEXT[s.status]} /> }]} />
        </Panel>
        <Panel title="Sensors by kind">
          <DataTable rows={d.sensors} rowKey={(s) => s.kind} columns={[
            { key: 'kind', label: 'Kind', render: (s) => s.kind.replace(/_/g, ' ') },
            { key: 'sensors', label: 'Sensors', align: 'right' },
            { key: 'online', label: 'Online', align: 'right', render: (s) => <span className={s.online < s.sensors ? 'text-bad' : ''}>{s.online}</span> },
            { key: 'last', label: 'Last seen', render: (s) => ago(s.last) }]} />
          <p className="small muted">{d.sensors.reduce((a, s) => a + s.simulated, 0)} of them are simulated: they are fed by the built-in simulator until real devices send to /api/cps/ingest.</p>
        </Panel>
      </div>
    </div>
  );
}
