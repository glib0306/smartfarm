// Quality control by production factor (mock-up "Quality Control"): seed, land and soil, equipment and materials, the
// production process and storage, each with its checks against the standards, and the latest inspections from ERP
// quality management. Permissions: growth, pest or fulfilment.
import React from 'react';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import { DataTable, Loading, PageTitle, Panel, StatusPill } from '../server/frontend/src/components/ui';
import { Kpi, useApi } from '../server/frontend/src/components/common';
import { QualityFactor, QualityView } from './types';

function Mark({ ok }: { ok: boolean | null }) {
  if (ok === null) return <span className="muted">·</span>;
  return ok ? <span className="text-good" aria-label="meets the standard">✓</span> : <span className="text-bad" aria-label="below the standard">✗</span>;
}

function FactorPanel({ f }: { f: QualityFactor }) {
  return (
    <Panel title={f.title} extra={f.pass_rate === null ? null : <span className="small">{f.pass_rate} % of inspections passed</span>}>
      <Table size="small" className="table"><TableBody>
        {f.checks.map((c) => (
          <TableRow key={c.label}><TableCell style={{ width: 20 }}><Mark ok={c.ok} /></TableCell><TableCell>{c.label}</TableCell><TableCell align="right">{c.value}</TableCell></TableRow>
        ))}
      </TableBody></Table>
    </Panel>
  );
}

export default function QualityPage() {
  const [d] = useApi<QualityView>('/mes/quality');
  return (
    <div>
      <PageTitle>Quality control</PageTitle>
      {!d ? <Loading /> : <>
        <div className="kpi-row">
          <Kpi label="Inspections" value={d.totals.inspections} />
          <Kpi label="Passed" value={d.totals.pass_rate === null ? '-' : d.totals.pass_rate} unit="%" tone={d.totals.pass_rate !== null && d.totals.pass_rate >= 95 ? 'good' : 'bad'} />
          <Kpi label="Failed" value={d.totals.fail} tone={d.totals.fail ? 'bad' : 'good'} />
          <Kpi label="Open deviations" value={d.totals.open_deviations} tone={d.totals.open_deviations ? 'bad' : 'good'} />
        </div>
        <div className="grid g3">{d.factors.map((f) => <FactorPanel key={f.key} f={f} />)}</div>
        <Panel title="Latest inspections">
          <DataTable rows={d.inspections} maxHeight={420} columns={[
            { key: 'inspected_on', label: 'Date' },
            { key: 'insp_no', label: 'No.' },
            { key: 'subject_type', label: 'Factor' },
            { key: 'subject', label: 'Subject' },
            { key: 'standard', label: 'Standard', render: (i) => i.standard || '-' },
            { key: 'result', label: 'Result', render: (i) => <StatusPill status={i.result} /> },
            { key: 'notes', label: 'Notes', render: (i) => i.notes || '' }]} />
        </Panel>
      </>}
    </div>
  );
}
