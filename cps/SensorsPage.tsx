// CPS sensor management (SRS 5.2, CPS-001 .. CPS-010): device status and communication monitoring, the reading
// history with its quality (ok / suspect / rejected and why), alarms, the sensor, metric-limit and greenhouse
// registers, manual readings, and the device intake with the hardware simulator switch.
import React, { useMemo, useState } from 'react';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import { del, post } from '../server/frontend/src/api';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../server/frontend/src/components/ui';
import { Field, NumInput, useApi, useQueryParam } from '../server/frontend/src/components/common';
import { Registers, useAction, useMeta } from '../server/frontend/src/components/kit';
import { CAT, CommPill, SimTag, TimeChart, UserLike, ago, can, fmtMetric, metricLabel, METRICS } from './cpsKit';
import { Alarm, IngestResult, Reading, SensorDetail, SensorStatus, SimulatorState } from './types';

const KIND_LABEL: Record<string, string> = { weather_station: 'Weather station', micro_climate: 'Micro-climate', soil: 'Soil probe', water_level: 'Level gauge',
  flow: 'Flow meter', greenhouse: 'Greenhouse climate' };

// the most telling metrics first (air temperature before humidity, soil moisture before soil temperature ...)
const metricRank = (m: string): number => { const i = Object.keys(METRICS).indexOf(m); return i < 0 ? 99 : i; };

function ManualReading({ s, onClose, onSaved }: { s: SensorDetail; onClose: () => void; onSaved: () => void }) {
  const [metric, setMetric] = useState(s.metrics[0] ? s.metrics[0].metric : '');
  const [value, setValue] = useState<number | ''>('');
  const [at, setAt] = useState('');
  const [res, setRes] = useState<IngestResult | null>(null);
  const [run, busy] = useAction((r: IngestResult) => { setRes(r); onSaved(); });
  return (
    <Modal title={'Manual reading · ' + s.sensor_no} onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Close</Button>
      <Button className="btn btn-primary" disabled={busy || value === '' || !metric} onClick={() => run(() => post<IngestResult>('/cps/readings/manual', {
        sensor_id: s.id, metric, value, measured_at: at ? at.replace('T', ' ') + ':00' : null }))} variant="contained" color="primary">Submit</Button>
    </>}>
      <p className="small muted">The reading goes through the same validation as a device message and is stored with source "manual".</p>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Metric"><TextField select value={metric} onChange={(e) => setMetric(e.target.value)} fullWidth>{s.metrics.map((m) => <MenuItem key={m.metric} value={m.metric}>{metricLabel(m.metric)} ({m.unit})</MenuItem>)}</TextField></Field>
        <Field label="Value"><NumInput value={value} onChange={setValue} /></Field>
        <Field label="Measured at (empty = now)"><TextField type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} fullWidth /></Field>
      </div>
      {res && (
        <div className="small" style={{ marginTop: 8 }}>
          {res.results.map((r, i) => <div key={i}><StatusPill status={r.quality} /> {metricLabel(r.metric)} {r.measured_at} {r.reason ? '· ' + r.reason : ''}</div>)}
        </div>
      )}
    </Modal>
  );
}

function SensorModal({ id, user, onClose, onChanged }: { id: number; user: UserLike; onClose: () => void; onChanged: () => void }) {
  const [s, reload] = useApi<SensorDetail>('/cps/sensors/' + id);
  const [metric, setMetric] = useState('');
  const [manual, setManual] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const m = s ? (s.metrics.find((x) => x.metric === metric) || s.metrics[0]) : null;
  const [series] = useApi<{ rows: Array<Record<string, number | string>>; unit: string }>(m ? '/cps/env/series?sensor_ids=' + id + '&metric=' + m.metric + '&hours=72' : null);
  const [run, busy] = useAction(() => { reload(); onChanged(); });
  const may = can(user, 'cps_sensors');
  if (!s || !m) return <Modal title="Sensor" onClose={onClose}><Loading /></Modal>;
  const refs = [m.alarm_low !== null ? { y: m.alarm_low, label: 'alarm below ' + m.alarm_low } : null, m.alarm_high !== null ? { y: m.alarm_high, label: 'alarm above ' + m.alarm_high } : null]
    .filter(Boolean) as Array<{ y: number; label: string }>;
  return (
    <Modal wide title={<span>{s.sensor_no} · {s.name} <SimTag on={s.simulated} /></span>} onClose={onClose} footer={<>
      {may && <Button className="btn" onClick={() => setManual(true)}>Manual reading</Button>}
      {may && <Button className="btn" disabled={busy} onClick={() => run(() => post<IngestResult>('/cps/sensors/' + s.id + '/poll', {}), (r: IngestResult) => 'Polled: ' + r.accepted + ' accepted, ' + r.rejected + ' rejected')}>Poll now</Button>}
      {may && <Button className="btn" disabled={busy} title="A key for this device only; an earlier key of the device stops working"
        onClick={() => run(() => post<{ key: string; message: string }>('/cps/sensors/' + s.id + '/key', {})).then((r) => { if (r) setNewKey(r.key); })}>
        {s.has_key ? 'Replace device key' : 'Issue device key'}</Button>}
      {may && !!s.has_key && <Button className="btn btn-danger" color="error" disabled={busy}
        onClick={() => run(() => del('/cps/sensors/' + s.id + '/key'), 'The device key of ' + s.sensor_no + ' was revoked')}>Revoke key</Button>}
      <Button className="btn btn-primary" onClick={onClose} variant="contained" color="primary">Close</Button>
    </>}>
      <p className="small muted" style={{ marginTop: 0 }}>Device key: {s.has_key ? 'this device has a key of its own; it posts readings for ' + s.sensor_no + ' only' : 'none of its own; the device posts with the shared key (setting cps.device_key)'}.</p>
      {newKey && (
        <Modal title={'Device key · ' + s.sensor_no} onClose={() => setNewKey(null)} footer={<Button className="btn btn-primary" variant="contained" color="primary" onClick={() => setNewKey(null)}>Done</Button>}>
          <p>Enter this key in the device as its <code>X-Device-Key</code>. It is shown only now: the server keeps only a fingerprint of it.</p>
          <pre className="code" style={{ userSelect: 'all' }}>{newKey}</pre>
          <p className="small muted">The key posts readings for {s.sensor_no} only. An earlier key of this device no longer works.</p>
        </Modal>
      )}
      <div className="grid g2">
        <Table className="table" size="small"><TableBody>
          <TableRow><TableCell>Kind</TableCell><TableCell>{KIND_LABEL[s.kind] || s.kind} · {s.model || '-'}{s.serial_no ? ' · ' + s.serial_no : ''}</TableCell></TableRow>
          <TableRow><TableCell>Communication</TableCell><TableCell>{s.protocol} · {s.address || '-'} · every {Math.round(s.poll_s / 60)} min</TableCell></TableRow>
          <TableRow><TableCell>State</TableCell><TableCell><StatusPill status={s.status} /> <CommPill state={s.comm_state} /> last report {ago(s.last_seen_at)}</TableCell></TableRow>
          <TableRow><TableCell>Location</TableCell><TableCell>{s.soil_no ? 'field ' + s.soil_no : s.greenhouse_code ? 'greenhouse ' + s.greenhouse_code : '-'}</TableCell></TableRow>
          <TableRow><TableCell>Calibration</TableCell><TableCell>{s.calibrated_on || '-'} · due {s.calibration_due || '-'}</TableCell></TableRow>
          {s.simulated ? <TableRow><TableCell>Simulator</TableCell><TableCell>profile "{s.sim_profile}" - readings come from the hardware simulator, not from a physical device</TableCell></TableRow> : null}
        </TableBody></Table>
        <DataTable rows={s.metrics} rowKey={(x) => x.metric} onRowClick={(x) => setMetric(x.metric)} selectedKey={m.metric} columns={[
          { key: 'metric', label: 'Metric', render: (x) => metricLabel(x.metric) },
          { key: 'latest', label: 'Latest', align: 'right', render: (x) => (x.latest ? fmtMetric(x.metric, x.latest.value, x.unit) : '-') },
          { key: 'range', label: 'Valid', render: (x) => <span className="small muted">{x.valid_min} … {x.valid_max}</span> },
          { key: 'alarm', label: 'Alarm', render: (x) => <span className="small">{x.alarm_low !== null ? '< ' + x.alarm_low : ''}{x.alarm_low !== null && x.alarm_high !== null ? ' · ' : ''}{x.alarm_high !== null ? '> ' + x.alarm_high : ''}</span> },
          { key: 'q', label: '24 h ok / bad', align: 'right', render: (x) => (x.stats_24h ? x.stats_24h.ok + ' / ' + (x.stats_24h.suspect + x.stats_24h.rejected) : '-') }]} />
      </div>
      <h4>{metricLabel(m.metric)} · last 72 h (hourly mean of accepted readings)</h4>
      {series ? <TimeChart rows={series.rows} series={[{ key: s.sensor_no, label: s.sensor_no, color: CAT[0] }]} unit={m.unit} refs={refs} bars={m.metric === 'rainfall'} height={200} /> : <Loading />}
      <div className="grid g2">
        <div>
          <h4>Rejected and suspect readings</h4>
          <DataTable rows={s.rejected} maxHeight={200} empty="None" columns={[
            { key: 'measured_at', label: 'Time', render: (x) => <span className="small">{x.measured_at.slice(5, 16)}</span> },
            { key: 'metric', label: 'Metric', render: (x) => metricLabel(x.metric) }, { key: 'raw_value', label: 'Sent' },
            { key: 'quality', label: '', render: (x) => <StatusPill status={x.quality} /> }, { key: 'reason', label: 'Why', render: (x) => <span className="small">{x.reason}</span> }]} />
        </div>
        <div>
          <h4>Alarms of this sensor</h4>
          <DataTable rows={s.alarms} maxHeight={200} empty="None" columns={[
            { key: 'raised_at', label: 'Raised', render: (x) => <span className="small">{x.raised_at.slice(5, 16)}</span> },
            { key: 'message', label: 'Alarm', render: (x) => <span className="small">{x.message}</span> }, { key: 'status', label: '', render: (x) => <StatusPill status={x.status} /> }]} />
        </div>
      </div>
      {manual && <ManualReading s={s} onClose={() => setManual(false)} onSaved={() => { reload(); onChanged(); }} />}
    </Modal>
  );
}

function StatusTab({ user, open }: { user: UserLike; open: (id: number) => void }) {
  const [d] = useApi<{ summary: Record<string, number>; sensors: SensorStatus[] }>('/cps/sensors/status');
  const [kind, setKind] = useState('');
  const [state, setState] = useState('');
  if (!d) return <Loading />;
  const rows = d.sensors.filter((s) => (!kind || s.kind === kind) && (!state || (state === 'problem' ? s.comm_state !== 'online' || s.alarms > 0 : s.comm_state === state)));
  const sum = d.summary;
  return (
    <Panel title="Device status" extra={<span className="row">
      <TextField select value={kind} onChange={(e) => setKind(e.target.value)} inputProps={{ 'aria-label': 'Kind' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All kinds</MenuItem>{Object.keys(KIND_LABEL).map((k) => <MenuItem key={k} value={k}>{KIND_LABEL[k]}</MenuItem>)}</TextField>
      <TextField select value={state} onChange={(e) => setState(e.target.value)} inputProps={{ 'aria-label': 'State' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All states</MenuItem><MenuItem value="problem">Needs attention</MenuItem>
        <MenuItem value="online">online</MenuItem><MenuItem value="late">late</MenuItem><MenuItem value="offline">offline</MenuItem></TextField>
    </span>}>
      <p className="small muted">{sum.total} sensors: {sum.online || 0} online, {sum.late || 0} late, {sum.offline || 0} offline{sum.maintenance ? ', ' + sum.maintenance + ' in maintenance' : ''}.
        A sensor is late after 1.5 reporting intervals and offline after 3 (at least 10 min); offline raises a communication alarm. {sum.simulated} are hardware simulator devices.</p>
      <DataTable rows={rows} rowKey={(s) => s.id} maxHeight={560} onRowClick={(s) => open(s.id)} columns={[
        { key: 'sensor_no', label: 'Device', render: (s) => <span>{s.sensor_no} <SimTag on={s.simulated} /></span> },
        { key: 'kind', label: 'Kind', render: (s) => KIND_LABEL[s.kind] || s.kind },
        { key: 'where', label: 'Where', render: (s) => s.soil_no || s.greenhouse_code || '-' },
        { key: 'comm', label: 'Communication', render: (s) => (s.status === 'active' ? <CommPill state={s.comm_state} /> : <StatusPill status={s.status} />) },
        { key: 'last', label: 'Last report', render: (s) => <span className="small">{ago(s.last_seen_at)}</span> },
        { key: 'latest', label: 'Latest values', render: (s) => <span className="small">{Object.keys(s.latest).sort((a, b) => metricRank(a) - metricRank(b)).slice(0, 4).map((k) => metricLabel(k) + ' ' + fmtMetric(k, s.latest[k].value, s.latest[k].unit)).join(' · ')}</span> },
        { key: 'q', label: '24 h ok / rejected', align: 'right', render: (s) => s.readings_24h.ok + ' / ' + (s.readings_24h.rejected + s.readings_24h.suspect) },
        { key: 'alarms', label: 'Alarms', align: 'right', render: (s) => (s.alarms ? <b className="text-bad">{s.alarms}</b> : '') },
        { key: 'cal', label: 'Calibration', render: (s) => (s.calibration_overdue ? <span className="text-bad small">overdue</span> : <span className="small muted">{s.calibration_due || '-'}</span>) }]} />
      {!can(user, 'cps_sensors') && <p className="small muted">Changing sensors needs the "CPS sensor management" permission.</p>}
    </Panel>
  );
}

function ReadingsTab() {
  const [st] = useApi<{ sensors: SensorStatus[] }>('/cps/sensors/status');
  const [sid, setSid] = useQueryParam('rsensor', '');
  const [metric, setMetric] = useState('');
  const [hours, setHours] = useState(48);
  const [quality, setQuality] = useState('');
  const [detail] = useApi<SensorDetail>(sid ? '/cps/sensors/' + sid : null);
  const m = detail ? (detail.metrics.find((x) => x.metric === metric) || detail.metrics[0]) : null;
  const [rd] = useApi<{ rows: Reading[] }>(sid && m ? '/cps/readings?sensor_id=' + sid + '&metric=' + m.metric + '&hours=' + hours + (quality ? '&quality=' + quality : '') : null);
  const chartRows = useMemo(() => (rd ? rd.rows.slice().reverse().map((r) => ({ t: r.measured_at.slice(0, 16), ok: r.quality === 'ok' ? r.value : null,
    flagged: r.quality !== 'ok' ? r.value : null })) : []), [rd]);
  if (!st) return <Loading />;
  return (
    <Panel title="Reading history" extra={<span className="row">
      <TextField select value={sid} onChange={(e) => { setSid(e.target.value); setMetric(''); }} inputProps={{ 'aria-label': 'Sensor' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">Choose a sensor ...</MenuItem>
        {st.sensors.map((s) => <MenuItem key={s.id} value={String(s.id)}>{s.sensor_no} · {s.name}</MenuItem>)}</TextField>
      {detail && <TextField select value={m ? m.metric : ''} onChange={(e) => setMetric(e.target.value)} inputProps={{ 'aria-label': 'Metric' }}>{detail.metrics.map((x) => <MenuItem key={x.metric} value={x.metric}>{metricLabel(x.metric)}</MenuItem>)}</TextField>}
      <TextField select value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} inputProps={{ 'aria-label': 'Period' }}>{[6, 24, 48, 168, 336].map((h) => <MenuItem key={h} value={String(h)}>{h < 48 ? h + ' h' : h / 24 + ' days'}</MenuItem>)}</TextField>
      <TextField select value={quality} onChange={(e) => setQuality(e.target.value)} inputProps={{ 'aria-label': 'Quality' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All qualities</MenuItem><MenuItem value="ok">ok</MenuItem><MenuItem value="suspect">suspect</MenuItem><MenuItem value="rejected">rejected</MenuItem></TextField>
    </span>}>
      {!sid ? <p className="muted">Choose a sensor. Every reading is kept with its device time, server time, quality and source (device, simulator or manual).</p> : !rd || !m ? <Loading /> : (
        <>
          <TimeChart rows={chartRows} series={[{ key: 'ok', label: 'Accepted', color: CAT[0] }, { key: 'flagged', label: 'Suspect / rejected', color: CAT[1] }]} unit={m.unit} height={200}
            xFmt={(x) => x.slice(5, 13).replace('-', '/')} />
          <DataTable rows={rd.rows} rowKey={(r) => r.id} maxHeight={380} columns={[
            { key: 'measured_at', label: 'Measured (device)' }, { key: 'received_at', label: 'Received (server)', render: (r) => <span className="small muted">{r.received_at}</span> },
            { key: 'value', label: 'Value', align: 'right', render: (r) => (r.value === null ? r.raw_value : fmtMetric(m.metric, r.value, m.unit)) },
            { key: 'quality', label: 'Quality', render: (r) => <StatusPill status={r.quality} /> }, { key: 'reason', label: 'Reason', render: (r) => <span className="small">{r.reason || ''}</span> },
            { key: 'source', label: 'Source' }]} />
        </>
      )}
    </Panel>
  );
}

function AlarmsTab({ user }: { user: UserLike }) {
  const [status, setStatus] = useState('active');
  const [cat, setCat] = useState('');
  const [rows, reload] = useApi<Alarm[]>('/cps/alarms?status=' + status + (cat ? '&category=' + cat : ''));
  const [clear, setClear] = useState<Alarm | null>(null);
  const [note, setNote] = useState('');
  const [run, busy] = useAction(() => { setClear(null); reload(); });
  const may = can(user, 'cps_sensors');
  return (
    <Panel title="Alarms" extra={<span className="row">
      <TextField select value={status} onChange={(e) => setStatus(e.target.value)} inputProps={{ 'aria-label': 'Status' }}><MenuItem value="active">Open and acknowledged</MenuItem><MenuItem value="cleared">Cleared</MenuItem><MenuItem value="all">All</MenuItem></TextField>
      <TextField select value={cat} onChange={(e) => setCat(e.target.value)} inputProps={{ 'aria-label': 'Category' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All categories</MenuItem>
        {['threshold', 'comm_failure', 'invalid_data', 'calibration'].map((c) => <MenuItem key={c} value={c}>{c.replace('_', ' ')}</MenuItem>)}</TextField>
    </span>}>
      <p className="small muted">Threshold and communication alarms clear themselves when the value is back within limits or the sensor reports again. Invalid-data and calibration alarms are cleared by a person.</p>
      {!rows ? <Loading /> : (
        <DataTable rows={rows} rowKey={(a) => a.id} maxHeight={560} empty="No alarms" columns={[
          { key: 'severity', label: '', render: (a) => <StatusPill status={a.severity} /> },
          { key: 'category', label: 'Category', render: (a) => a.category.replace('_', ' ') },
          { key: 'message', label: 'Alarm', render: (a) => <span className="small">{a.message}</span> },
          { key: 'raised_at', label: 'Raised', render: (a) => <span className="small">{a.raised_at.slice(5, 16)}</span> },
          { key: 'occurrences', label: '×', align: 'right' },
          { key: 'status', label: 'Status', render: (a) => <span><StatusPill status={a.status} />{a.ack_name ? <span className="small muted"> {a.ack_name}</span> : null}</span> },
          { key: 'note', label: 'Note', render: (a) => <span className="small">{a.note || ''}</span> },
          { key: 'act', label: '', render: (a) => (may && a.status !== 'cleared' ? <span className="row" onClick={(e) => e.stopPropagation()}>
            {a.status === 'open' && <Button className="btn btn-sm" disabled={busy} onClick={() => run(() => post('/cps/alarms/' + a.id + '/ack', {}), 'Acknowledged')} size="small">Ack</Button>}
            <Button className="btn btn-sm" onClick={() => { setNote(''); setClear(a); }} size="small">Clear</Button></span> : null) }]} />
      )}
      {clear && (
        <Modal title="Clear alarm" onClose={() => setClear(null)} footer={<>
          <Button className="btn" onClick={() => setClear(null)}>Cancel</Button>
          <Button className="btn btn-primary" disabled={busy} onClick={() => run(() => post('/cps/alarms/' + clear.id + '/clear', { note }), 'Cleared')} variant="contained" color="primary">Clear</Button>
        </>}>
          <p className="small">{clear.message}</p>
          <Field label="What was done"><TextField type="text" value={note} onChange={(e) => setNote(e.target.value)} inputProps={{ maxLength: 255 }} fullWidth /></Field>
          {(clear.category === 'threshold' || clear.category === 'comm_failure') && <p className="small muted">If the condition persists, the alarm is raised again with the next reading or watchdog check.</p>}
        </Modal>
      )}
    </Panel>
  );
}

function IntakeTab({ user }: { user: UserLike }) {
  const [sim, reload] = useApi<SimulatorState>('/cps/simulator');
  const [run, busy] = useAction(reload);
  if (!sim) return <Loading />;
  const origin = window.location.protocol + '//' + window.location.hostname + ':4000';
  return (
    <div className="grid g2">
      <Panel title="Device intake (CPS-003, CPS-004)">
        <p className="small">Field devices and gateways on the farm network send their readings to the server. Each reading is validated (registered device, configured metric,
          numeric value, physical range, time stamp not in the future and not older than 30 days, jumps larger than the metric's max step are marked suspect), stored with both time stamps,
          checked against the alarm limits and mirrored into the MES micro-climate and soil tables.</p>
        <pre className="code">{`POST ${origin}/api/cps/ingest
X-Device-Key: <the device's own key, or the shared key cps.device_key>
Content-Type: application/json

{ "sensor_no": "SM-07",
  "readings": [ { "metric": "soil_moisture", "value": 23.4,
                  "measured_at": "2026-12-13 10:20:00" } ] }`}</pre>
        <p className="small muted">Each device may have a key of its own (issued in the sensor's window; it posts for that sensor only). Shared device key {sim.device_key_set ? 'is set' : 'is NOT set'} (setting <code>cps.device_key</code>; accepted while <code>cps.shared_device_key</code> is 1). Several devices per message: <code>{'{ "records": [ { "sensor_no": ..., "readings": [...] } ] }'}</code>.</p>
      </Panel>
      <Panel title="Hardware simulator">
        <p className="small">There is no physical sensor hardware in this installation. The {sim.devices} devices marked <SimTag on={1} /> are produced by the hardware simulator:
          it sends a reading for each of them on its reporting interval through the same intake as a real device, and marks every such reading with source "simulator".
          Profiles: <b>noisy</b> sends occasional garbage (rejected by validation), <b>dropout</b> never reports (communication alarm). Register a real device with "Hardware simulator" off.</p>
        <Table className="table" size="small"><TableBody>
          <TableRow><TableCell>State</TableCell><TableCell><StatusPill status={sim.enabled ? 'running' : 'stopped'} /></TableCell></TableRow>
          <TableRow><TableCell>Readings generated since start</TableCell><TableCell className="num">{sim.generated.toLocaleString()} (+ {sim.backfilled.toLocaleString()} back-filled)</TableCell></TableRow>
          <TableRow><TableCell>Last cycle</TableCell><TableCell className="num">{sim.last_tick ? ago(sim.last_tick) : '-'}</TableCell></TableRow>
        </TableBody></Table>
        {can(user, 'cps_sensors') && (
          <Button className="btn" disabled={busy} onClick={() => run(() => post('/cps/simulator', { enabled: !sim.enabled }), sim.enabled ? 'Simulator stopped' : 'Simulator started')}>
            {sim.enabled ? 'Stop the simulator' : 'Start the simulator'}</Button>
        )}
      </Panel>
    </div>
  );
}

export default function SensorsPage({ user }: { user: UserLike }) {
  const [tab, setTab] = useQueryParam('tab', 'status');
  const [sensor, setSensor] = useQueryParam('sensor', '');
  const [meta] = useMeta('/cps/s');
  const [key, setKey] = useState(0);
  return (
    <div>
      <PageTitle>Sensor management</PageTitle>
      <Tabs tabs={[{ key: 'status', label: 'Device status' }, { key: 'readings', label: 'Readings' }, { key: 'alarms', label: 'Alarms' },
        { key: 'registers', label: 'Registers' }, { key: 'intake', label: 'Device intake & simulator' }]} active={tab} onChange={setTab} />
      <div key={key}>
        {tab === 'status' && <StatusTab user={user} open={(id) => setSensor(String(id))} />}
        {tab === 'readings' && <ReadingsTab />}
        {tab === 'alarms' && <AlarmsTab user={user} />}
        {tab === 'registers' && <Registers area="/cps/s" meta={meta} regs={['sensors', 'metrics', 'greenhouses']} />}
        {tab === 'intake' && <IntakeTab user={user} />}
      </div>
      {sensor && <SensorModal id={Number(sensor)} user={user} onClose={() => setSensor(null)} onChanged={() => setKey(key + 1)} />}
    </div>
  );
}
