// Device management (SRS 6.4): every connected device on the farm photo with its communication state, the device
// register (ID, type, manufacturer, model, interface and connection configuration, location, status, maintenance and
// calibration), the communication log and the maintenance / calibration plan. Hardware simulator devices carry the
// SIM tag everywhere (AC-018). Changing devices needs the "Device management" permission (hw_devices).
import React, { useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import { apiBlob, post, put } from '../api';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../components/ui';
import FarmMap, { MapMarker } from '../components/FarmMap';
import { Field, Kpi, useApi, useQueryParam } from '../components/common';
import { Registers, today, useAction, useMeta } from '../components/kit';
import { COMM_COLORS, CommPill, SimTag, UserLike, ago, can } from '../../../../cps/cpsKit';
import { CommLogRow, DeviceDetail, DeviceOverview, DeviceRow, DiscoveryResult, DriversView, MaintenanceRow, MqttSettingsView, Paged, TestResult } from './types';

export const CATEGORY_LABEL: Record<string, string> = {
  env_sensor: 'Environment sensor', soil_sensor: 'Soil sensor', weather_station: 'Weather station', greenhouse_controller: 'Greenhouse controller',
  actuator: 'Actuator', irrigation_pump: 'Irrigation pump', irrigation_valve: 'Valve / gate', drainage: 'Drainage', machinery: 'Machine terminal',
  seed_processing: 'Seed processing', seed_dryer: 'Seed dryer', storage_sensor: 'Storage sensor', weighing: 'Weighing scale', camera: 'Camera',
  plc: 'PLC', gateway: 'Gateway'
};
const catLabel = (c: string): string => CATEGORY_LABEL[c] || c.replace(/_/g, ' ');
const FAIL_EVENTS = ['offline', 'late', 'timeout', 'test_failed', 'error'];
const addDays = (d: string, n: number): string => new Date(new Date(d).getTime() + n * 86400000).toISOString().slice(0, 10);

function MaintenanceForm({ d, onClose, onSaved }: { d: DeviceDetail; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<'maintenance' | 'calibration'>('maintenance');
  const [done, setDone] = useState(today());
  const [next, setNext] = useState(addDays(today(), 180));
  const [note, setNote] = useState('');
  const [run, busy] = useAction(() => { onSaved(); onClose(); });
  return (
    <Modal title={'Record maintenance · ' + d.device_no} onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Cancel</Button>
      <Button className="btn btn-primary" disabled={busy || !done || !next} onClick={() => run(() => post('/hw/devices/' + d.id + '/maintenance', { kind, done_on: done, next_due: next, note }),
        kind === 'calibration' ? 'Calibration recorded' : 'Maintenance recorded')} variant="contained" color="primary">Record</Button>
    </>}>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Work"><TextField select value={kind} onChange={(e) => setKind(e.target.value as 'maintenance' | 'calibration')} fullWidth>
          <MenuItem value="maintenance">Maintenance</MenuItem><MenuItem value="calibration">Calibration</MenuItem></TextField></Field>
        <Field label="Done on"><TextField type="date" value={done} onChange={(e) => setDone(e.target.value)} inputProps={{ max: today() }} fullWidth /></Field>
        <Field label="Next due"><TextField type="date" value={next} onChange={(e) => setNext(e.target.value)} inputProps={{ min: done }} fullWidth /></Field>
        <Field label="Note"><TextField type="text" value={note} onChange={(e) => setNote(e.target.value)} inputProps={{ maxLength: 200 }} fullWidth /></Field>
      </div>
      {kind === 'calibration' && d.sensor_id ? <p className="small muted">The calibration is also written to CPS sensor {d.sensor_no}; its overdue-calibration alarm clears on the next check.</p> : null}
    </Modal>
  );
}

export function DeviceModal({ id, user, onClose, onChanged }: { id: number; user: UserLike; onClose: () => void; onChanged?: () => void }) {
  const [d, reload] = useApi<DeviceDetail>('/hw/devices/' + id);
  const [test, setTest] = useState<TestResult | null>(null);
  const [maint, setMaint] = useState(false);
  const [shot, setShot] = useState<{ url: string; size: string } | null>(null);
  const changed = () => { reload(); if (onChanged) onChanged(); };
  const [run, busy] = useAction(changed);
  const may = can(user, 'hw_devices');
  if (!d) return <Modal title="Device" onClose={onClose}><Loading /></Modal>;
  const conf = (d.conn_config || '').split(/\r?\n/).filter(Boolean);
  const linked = [d.sensor_no && 'CPS sensor ' + d.sensor_no, d.soil_no && 'field ' + d.soil_no, d.greenhouse_code && 'greenhouse ' + d.greenhouse_code,
    d.pump_name && 'pump ' + d.pump_name + (d.pump_status ? ' (' + d.pump_status + ')' : ''), d.machine && 'machine ' + d.machine, d.warehouse_code && 'warehouse ' + d.warehouse_code,
    d.facility_code && 'water facility ' + d.facility_code, d.controller_code && 'ACS controller ' + d.controller_code].filter(Boolean).join(' · ');
  return (
    <Modal wide title={<span>{d.device_no} · {d.name} <SimTag on={d.simulated} /></span>} onClose={onClose} footer={<>
      {may && <Button className="btn" disabled={busy} onClick={() => run(async () => { const r = await post<TestResult>('/hw/devices/' + d.id + '/test', {}); setTest(r); return r; })}>Test connection</Button>}
      {may && <Button className="btn" disabled={busy} onClick={() => run(() => post<TestResult>('/hw/devices/' + d.id + '/restart', {}), (r: TestResult) => r.detail)}>Restart</Button>}
      {d.interface === 'camera' && d.real_driver && /^snapshot(_url)?=/m.test(d.conn_config || '') &&
        <Button className="btn" disabled={busy} onClick={() => run(async () => {
          const r = await apiBlob('/hw/devices/' + d.id + '/snapshot');
          if (shot) URL.revokeObjectURL(shot.url);
          setShot({ url: URL.createObjectURL(await r.blob()), size: r.headers.get('X-Image-Size') || '' });
        })}>Snapshot</Button>}
      {may && <Button className="btn" onClick={() => setMaint(true)}>Record maintenance</Button>}
      <Button className="btn btn-primary" onClick={onClose} variant="contained" color="primary">Close</Button>
    </>}>
      {d.simulated ? <Alert className="small" severity="warning">Hardware simulator device: its state and values come from the simulator on the server, not from physical equipment.
        {d.real_driver ? ' The connection itself is real: the server talks to ' + d.address + ' with the ' + d.interface + ' driver.' : ''}</Alert> : null}
      {shot && <div style={{ marginBottom: 8 }}><img src={shot.url} alt={'Snapshot of ' + d.device_no} style={{ maxWidth: '100%', maxHeight: 360, display: 'block' }} />
        <span className="small muted">Snapshot {shot.size.replace('x', ' × ')}, taken now</span></div>}
      {test && <div className={test.ok ? 'reg-note' : 'warning-box small'}><b>{test.ok ? 'Connection OK' : 'Connection failed'}</b>{test.latency_ms !== null ? ' · ' + test.latency_ms + ' ms' : ''} · {test.detail}</div>}
      <div className="grid g2">
        <Table className="table" size="small"><TableBody>
          <TableRow><TableCell>Type</TableCell><TableCell>{catLabel(d.category)}{d.group_name ? ' · group ' + d.group_name : ''}</TableCell></TableRow>
          <TableRow><TableCell>Make</TableCell><TableCell>{[d.manufacturer, d.model].filter(Boolean).join(' ') || '-'}{d.serial_no ? ' · S/N ' + d.serial_no : ''}{d.firmware ? ' · firmware ' + d.firmware : ''}</TableCell></TableRow>
          <TableRow><TableCell>Interface</TableCell><TableCell>{d.interface} · {d.address || '-'} · every {d.poll_s} s</TableCell></TableRow>
          {conf.length ? <TableRow><TableCell>Configuration</TableCell><TableCell><span className="small mono">{conf.join(' · ')}</span></TableCell></TableRow> : null}
          <TableRow><TableCell>State</TableCell><TableCell><StatusPill status={d.status} /> <CommPill state={d.comm_state} /> last communication {ago(d.last_seen_at)}{d.last_seen_at ? ' (' + d.last_seen_at + ')' : ''}</TableCell></TableRow>
          <TableRow><TableCell>Location</TableCell><TableCell>{d.location || '-'}{d.x !== null ? <span className="small muted"> · map {d.x}, {d.y}</span> : null}</TableCell></TableRow>
          {linked ? <TableRow><TableCell>Linked to</TableCell><TableCell>{linked}</TableCell></TableRow> : null}
          <TableRow><TableCell>Installed</TableCell><TableCell>{d.installed_on || '-'}</TableCell></TableRow>
          <TableRow><TableCell>Maintenance</TableCell><TableCell>last {d.last_maintenance || '-'} · next {d.next_maintenance || '-'}{d.maintenance_note ? ' · ' + d.maintenance_note : ''}</TableCell></TableRow>
          <TableRow><TableCell>Calibration</TableCell><TableCell>last {d.last_calibrated || '-'} · due {d.calibration_due || '-'}</TableCell></TableRow>
          {d.notes ? <TableRow><TableCell>Notes</TableCell><TableCell>{d.notes}</TableCell></TableRow> : null}
        </TableBody></Table>
        <div>
          {d.points.length ? <>
            <h4 style={{ marginTop: 0 }}>Controller I/O of this device</h4>
            <DataTable rows={d.points} rowKey={(p) => p.id} columns={[
              { key: 'tag', label: 'Tag', render: (p) => p.controller_code + '.' + p.tag }, { key: 'name', label: 'Point' }, { key: 'io', label: 'I/O' },
              { key: 'value', label: 'Value', align: 'right', render: (p) => (p.value === null ? '-' : p.value + (p.unit ? ' ' + p.unit : '')) },
              { key: 'feedback', label: 'Feedback', align: 'right', render: (p) => (p.feedback === null ? '-' : String(p.feedback)) }]} />
          </> : null}
          <h4 style={{ marginTop: d.points.length ? 12 : 0 }}>Communication log</h4>
          <DataTable rows={d.log} rowKey={(l) => l.id} maxHeight={300} empty="No entries" columns={[
            { key: 'at', label: 'Time', render: (l) => <span className="small">{l.at.slice(5, 19)}</span> },
            { key: 'event', label: 'Event', render: (l) => <span className={FAIL_EVENTS.indexOf(l.event) >= 0 ? 'text-bad' : ''}>{l.event.replace(/_/g, ' ')}</span> },
            { key: 'detail', label: 'Detail', render: (l) => <span className="small">{l.detail}{l.latency_ms !== null ? ' · ' + l.latency_ms + ' ms' : ''}</span> },
            { key: 'user', label: 'By', render: (l) => <span className="small muted">{l.user_name || ''}</span> }]} />
        </div>
      </div>
      {maint && <MaintenanceForm d={d} onClose={() => setMaint(false)} onSaved={changed} />}
    </Modal>
  );
}

function FailureBars({ rows }: { rows: DeviceOverview['events_24h'] }) {
  if (!rows.length) return <p className="small muted">No communication failures or recoveries in the last 24 hours.</p>;
  const max = Math.max(1, ...rows.map((r) => Math.max(r.failures, r.recoveries)));
  return (
    <div>
      <div className="chart-legend"><span><i style={{ background: COMM_COLORS.offline }} />Failures</span><span><i style={{ background: COMM_COLORS.online }} />Recoveries</span></div>
      <div className="hour-bars">
        {rows.map((r) => (
          <div key={r.hour} className="hour-bar" title={r.hour + ': ' + r.failures + ' failures, ' + r.recoveries + ' recoveries'}>
            <i style={{ height: (r.failures / max) * 60, background: COMM_COLORS.offline }} />
            <i style={{ height: (r.recoveries / max) * 60, background: COMM_COLORS.online }} />
            <span>{r.hour.slice(11, 13)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function OverviewTab({ open }: { open: (id: number) => void }) {
  const [o] = useApi<DeviceOverview>('/hw/overview');
  const [list] = useApi<DeviceRow[]>('/hw/devices');
  const [layer, setLayer] = useState('field');
  if (!o || !list) return <Loading />;
  const placed = list.filter((d) => d.x !== null && d.y !== null);
  const soil = placed.filter((d) => d.category === 'soil_sensor');
  const other = placed.filter((d) => d.category !== 'soil_sensor');
  const shown = layer === 'all' ? other.concat(soil) : layer === 'problems' ? placed.filter((d) => d.comm_state !== 'online' || d.status !== 'active') : other;
  return (
    <>
      <div className="kpi-row">
        <Kpi label="Devices" value={o.total} sub={o.simulated + ' hardware simulator'} />
        <Kpi label="Online" value={o.online} sub={Math.round((o.online / Math.max(1, o.total)) * 100) + ' % of devices'} tone={o.online === o.total ? 'good' : null} />
        <Kpi label="Late / offline" value={o.late + ' / ' + o.offline} tone={o.offline ? 'bad' : null} sub={o.unknown ? o.unknown + ' never reported' : 'all have reported'} />
        <Kpi label="In maintenance" value={o.maintenance} />
        <Kpi label="ACS controllers" value={o.controllers} />
        <Kpi label="Maintenance due (14 d)" value={o.maintenance_due} tone={o.maintenance_due ? 'bad' : null} />
      </div>
      <div className="grid g-side-r">
        <Panel title="Devices on the farm" extra={<span className="row">
          <TextField select value={layer} onChange={(e) => setLayer(e.target.value)} inputProps={{ 'aria-label': 'Layer' }}>
            <MenuItem value="field">Controllers, pumps, gates, stations</MenuItem><MenuItem value="all">Everything incl. soil probes</MenuItem><MenuItem value="problems">Only devices needing attention</MenuItem>
          </TextField></span>}>
          <FarmMap featureLabels={false} legend={[{ color: COMM_COLORS.online, label: 'Online', shape: 'circle' }, { color: COMM_COLORS.late, label: 'Late', shape: 'circle' },
            { color: COMM_COLORS.offline, label: 'Offline', shape: 'circle' }, { color: COMM_COLORS.unknown, label: 'Not reported / maintenance', shape: 'circle' }]}>
            {shown.map((d) => (
              <MapMarker key={d.id} x={d.x as number} y={d.y as number} r={d.category === 'soil_sensor' ? 3.5 : 7}
                color={d.status === 'maintenance' ? COMM_COLORS.unknown : COMM_COLORS[d.comm_state]}
                label={d.category === 'soil_sensor' || layer === 'all' ? undefined : d.device_no} onClick={() => open(d.id)}
                title={d.device_no + ' · ' + d.name + ' · ' + catLabel(d.category) + ' · ' + d.comm_state + (d.status !== 'active' ? ' · ' + d.status : '') + (d.simulated ? ' · hardware simulator' : '')} />
            ))}
          </FarmMap>
          <p className="small muted">{placed.length} of {list.length} devices have a map position; machine terminals move with their machine (see MES machinery map). Click a dot for the device.</p>
        </Panel>
        <div className="stack">
          <Panel title="Device groups">
            <DataTable rows={o.groups} rowKey={(g) => g.id} columns={[
              { key: 'name', label: 'Group' }, { key: 'n', label: 'Devices', align: 'right' },
              { key: 'online', label: 'Online', align: 'right', render: (g) => <span className={g.online < g.n ? 'text-bad' : ''}>{g.online}</span> }]} />
          </Panel>
          <Panel title="Communication, last 24 h"><FailureBars rows={o.events_24h} /></Panel>
          <Panel title="Watchdog">
            <p className="small">The server checks every device each minute: simulator devices report by heartbeat, devices with a real driver are polled
              (last check {o.watchdog.last_run || 'not yet'}, {o.watchdog.polled} polls since start). A device is late after 1.5 intervals and offline after 3.</p>
          </Panel>
        </div>
      </div>
    </>
  );
}

function ListTab({ open }: { open: (id: number) => void }) {
  const [cat, setCat] = useQueryParam('cat', '');
  const [state, setState] = useState('');
  const [q, setQ] = useState('');
  const [rows] = useApi<DeviceRow[]>('/hw/devices' + (cat ? '?category=' + cat : ''));
  const shown = useMemo(() => (rows || []).filter((d) => (!state || (state === 'problem' ? d.comm_state !== 'online' || d.status !== 'active' : d.comm_state === state))
    && (!q || (d.device_no + ' ' + d.name + ' ' + (d.location || '') + ' ' + (d.model || '')).toLowerCase().indexOf(q.toLowerCase()) >= 0)), [rows, state, q]);
  if (!rows) return <Loading />;
  return (
    <Panel title="Device list" extra={<span className="row">
      <TextField type="search" placeholder="Search ..." value={q} onChange={(e) => setQ(e.target.value)} inputProps={{ 'aria-label': 'Search devices' }} />
      <TextField select value={cat} onChange={(e) => setCat(e.target.value)} inputProps={{ 'aria-label': 'Type' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All types</MenuItem>
        {Object.keys(CATEGORY_LABEL).map((k) => <MenuItem key={k} value={k}>{CATEGORY_LABEL[k]}</MenuItem>)}</TextField>
      <TextField select value={state} onChange={(e) => setState(e.target.value)} inputProps={{ 'aria-label': 'State' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All states</MenuItem><MenuItem value="problem">Needs attention</MenuItem>
        <MenuItem value="online">online</MenuItem><MenuItem value="late">late</MenuItem><MenuItem value="offline">offline</MenuItem><MenuItem value="unknown">never reported</MenuItem></TextField>
    </span>}>
      <p className="small muted">{shown.length} of {rows.length} devices. Click a row for details, connection test, restart, maintenance and the communication log.</p>
      <DataTable rows={shown} rowKey={(d) => d.id} maxHeight={620} onRowClick={(d) => open(d.id)} columns={[
        { key: 'device_no', label: 'Device ID', render: (d) => <span>{d.device_no} <SimTag on={d.simulated} /></span> },
        { key: 'name', label: 'Name' }, { key: 'category', label: 'Type', render: (d) => catLabel(d.category) },
        { key: 'make', label: 'Make / model', render: (d) => <span className="small">{[d.manufacturer, d.model].filter(Boolean).join(' ') || '-'}</span> },
        { key: 'interface', label: 'Interface', render: (d) => <span className="small">{d.interface}{d.address ? ' · ' + d.address : ''}</span> },
        { key: 'location', label: 'Location', render: (d) => <span className="small">{d.location || '-'}</span> },
        { key: 'state', label: 'State', render: (d) => (d.status === 'active' ? <CommPill state={d.comm_state} /> : <StatusPill status={d.status} />) },
        { key: 'last', label: 'Last communication', render: (d) => <span className="small">{ago(d.last_seen_at)}</span> },
        { key: 'next', label: 'Next maintenance', render: (d) => <span className={'small' + (d.next_maintenance && d.next_maintenance < today() ? ' text-bad' : '')}>{d.next_maintenance || '-'}</span> }]} />
    </Panel>
  );
}

function LogTab() {
  const [failures, setFailures] = useState(false);
  const [hours, setHours] = useState(72);
  const [offset, setOffset] = useState(0);
  const [page] = useApi<Paged<CommLogRow>>('/hw/comm-log?hours=' + hours + '&limit=200&offset=' + offset + (failures ? '&failures=1' : ''));
  return (
    <Panel title="Communication log" extra={<span className="row">
      <FormControlLabel className="small" label="failures only" control={<Checkbox size="small" checked={failures} onChange={(e) => { setFailures(e.target.checked); setOffset(0); }} />} />
      <TextField select value={String(hours)} onChange={(e) => { setHours(Number(e.target.value)); setOffset(0); }} inputProps={{ 'aria-label': 'Period' }}>{[24, 72, 168, 720].map((h) => <MenuItem key={h} value={String(h)}>{h < 48 ? h + ' h' : h / 24 + ' days'}</MenuItem>)}</TextField>
    </span>}>
      <p className="small muted">State changes, connection tests, restarts, command timeouts, maintenance and calibration of every device. Kept for 90 days.</p>
      {!page ? <Loading /> : <>
        <DataTable rows={page.rows} rowKey={(l) => l.id} maxHeight={600} empty="No entries" columns={[
          { key: 'at', label: 'Time', render: (l) => <span className="small">{l.at}</span> },
          { key: 'device', label: 'Device', render: (l) => <span>{l.device_no} <SimTag on={l.simulated} /></span> },
          { key: 'event', label: 'Event', render: (l) => <span className={FAIL_EVENTS.indexOf(l.event) >= 0 ? 'text-bad' : ''}>{l.event.replace(/_/g, ' ')}</span> },
          { key: 'detail', label: 'Detail', render: (l) => <span className="small">{l.detail}{l.latency_ms !== null ? ' · ' + l.latency_ms + ' ms' : ''}</span> },
          { key: 'user', label: 'By', render: (l) => <span className="small muted">{l.user_name || 'system'}</span> }]} />
        <div className="row small" style={{ marginTop: 8 }}>
          <span className="muted">{page.total ? (offset + 1) + ' - ' + Math.min(page.total, offset + page.rows.length) + ' of ' + page.total : ''}</span>
          <span style={{ flex: 1 }} />
          <Button className="btn btn-sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 200))} size="small">Newer</Button>
          <Button className="btn btn-sm" disabled={offset + 200 >= page.total} onClick={() => setOffset(offset + 200)} size="small">Older</Button>
        </div>
      </>}
    </Panel>
  );
}

function MaintenanceTab({ open }: { open: (id: number) => void }) {
  const [rows] = useApi<MaintenanceRow[]>('/hw/maintenance');
  if (!rows) return <Loading />;
  return (
    <Panel title="Maintenance and calibration due in 30 days">
      <DataTable rows={rows} rowKey={(d) => d.id} onRowClick={(d) => open(d.id)} empty="Nothing is due" columns={[
        { key: 'device_no', label: 'Device', render: (d) => <span>{d.device_no} <SimTag on={d.simulated} /></span> }, { key: 'name', label: 'Name' },
        { key: 'category', label: 'Type', render: (d) => catLabel(d.category) }, { key: 'location', label: 'Location', render: (d) => <span className="small">{d.location || '-'}</span> },
        { key: 'next_maintenance', label: 'Maintenance due', render: (d) => <span className={d.maintenance_overdue ? 'text-bad' : ''}>{d.next_maintenance || '-'}{d.maintenance_overdue ? ' · overdue' : ''}</span> },
        { key: 'calibration_due', label: 'Calibration due', render: (d) => <span className={d.calibration_overdue ? 'text-bad' : ''}>{d.calibration_due || '-'}{d.calibration_overdue ? ' · overdue' : ''}</span> },
        { key: 'status', label: 'Status', render: (d) => <StatusPill status={d.status} /> }]} />
      <p className="small muted">Open a device and use "Record maintenance" to enter the work done and the next date.</p>
    </Panel>
  );
}

// Drivers (roadmap R3): what each interface of the register can really do, the Modbus reading and the MQTT connection
// Device discovery: what answers on the LAN, behind an RS-485 gateway or on the MQTT broker and is not registered yet
function DiscoveryPanel({ user }: { user: UserLike }) {
  const [kind, setKind] = useState('modbus_tcp');
  const [hosts, setHosts] = useState('10.20.1.1-60');
  const [port, setPort] = useState('502');
  const [gateway, setGateway] = useState('');
  const [units, setUnits] = useState('1-32');
  const [result, setResult] = useState<DiscoveryResult | null>(null);
  const [run, busy] = useAction();
  const allowed = can(user, 'hw_devices');
  const search = (): void => {
    const body = kind === 'modbus_tcp' ? { kind, hosts, port: Number(port) } : kind === 'modbus_rtu' ? { kind, gateway, units } : { kind };
    void run(() => post<DiscoveryResult>('/hw/discover', body)).then((r) => { if (r) setResult(r); });
  };
  return (
    <Panel title="Find devices">
      <p className="small muted">Lists devices that answer but are not in the register yet. Nothing is registered automatically: add a device under Register
        with the address shown.</p>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
        <Field label="Where">
          <TextField select value={kind} onChange={(e) => { setKind(e.target.value); setResult(null); }}>
            <MenuItem value="modbus_tcp">Modbus TCP on the LAN</MenuItem>
            <MenuItem value="modbus_rtu">Modbus RTU behind a gateway</MenuItem>
            <MenuItem value="mqtt">MQTT broker</MenuItem>
          </TextField>
        </Field>
        {kind === 'modbus_tcp' && <>
          <Field label="Hosts" hint="10.20.1.1-60 or 10.20.1.0/24 (at most 256)"><TextField value={hosts} onChange={(e) => setHosts(e.target.value)} /></Field>
          <Field label="Port"><TextField value={port} onChange={(e) => setPort(e.target.value)} /></Field>
        </>}
        {kind === 'modbus_rtu' && <>
          <Field label="Gateway" hint="host:port of the serial-to-Ethernet gateway"><TextField value={gateway} onChange={(e) => setGateway(e.target.value)} placeholder="10.20.1.50:4001" /></Field>
          <Field label="Units" hint="1-32 or 1,2,5"><TextField value={units} onChange={(e) => setUnits(e.target.value)} /></Field>
        </>}
        {kind === 'mqtt' && <p className="small muted" style={{ gridColumn: 'span 2' }}>Devices that published to smartfarm/&lt;device ID&gt;/readings since the server connected to the broker.</p>}
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <Button variant="contained" size="small" disabled={busy || !allowed} onClick={search}>{busy ? 'Searching ...' : 'Search'}</Button>
        {!allowed && <span className="small muted">needs the Device management permission</span>}
        {result && <span className="small muted">{result.scanned} in {result.seconds} s: {result.found.length} answered, {result.new_devices} not registered</span>}
      </div>
      {result && <DataTable rows={result.found} rowKey={(f) => (f.address || '') + '|' + (f.unit_id || '') + '|' + (f.device_id || '')} empty="Nothing answered" columns={[
        { key: 'where', label: kind === 'mqtt' ? 'Device ID' : 'Address', render: (f) => <span className="mono">{f.device_id || f.address}{f.unit_id && kind === 'modbus_rtu' ? ' unit ' + f.unit_id : ''}</span> },
        { key: 'answer', label: kind === 'mqtt' ? 'Last message' : 'Answer', render: (f) => <span className="small">{f.answer || f.sample}{f.latency_ms !== undefined ? ' · ' + f.latency_ms + ' ms' : ''}{f.messages ? ' · ' + f.messages + ' messages' : ''}</span> },
        { key: 'registered', label: 'Register', render: (f) => f.registered ? <span className="small">{f.registered}</span> : <span className="text-bad small">not registered</span> }]} />}
    </Panel>
  );
}

function DriversTab({ user }: { user: UserLike }) {
  const [view, reload] = useApi<DriversView>('/hw/drivers');
  const [cfg, reloadCfg] = useApi<MqttSettingsView>('/hw/mqtt');
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [run, busy] = useAction(async () => { setForm(null); await reloadCfg(); await reload(); });
  const admin = user.role === 'admin';
  if (!view || !cfg) return <Loading />;
  const m = view.mqtt;
  const r = view.modbus_reading;
  const f = form || { 'hw.mqtt_url': cfg.settings['hw.mqtt_url'] || '', 'hw.mqtt_user': cfg.settings['hw.mqtt_user'] || '', 'hw.mqtt_password': '',
    'hw.mqtt_broker': cfg.settings['hw.mqtt_broker'] || '0', 'hw.mqtt_broker_port': cfg.settings['hw.mqtt_broker_port'] || '1883',
    'hw.mqtt_broker_tls': cfg.settings['hw.mqtt_broker_tls'] || '0', 'hw.mqtt_fingerprint': cfg.settings['hw.mqtt_fingerprint'] || '' };
  const set = (k: string, v: string): void => setForm(Object.assign({}, f, { [k]: v }));
  const save = (): void => {
    const body: Record<string, string> = Object.assign({}, f);
    if (!body['hw.mqtt_password']) delete body['hw.mqtt_password']; // empty: keep the stored password
    void run(() => put('/hw/mqtt', body), 'MQTT settings saved');
  };
  return (
    <div>
      <div className="kpi-row">
        <Kpi label="Modbus devices read" value={r.devices} sub={r.readings + ' readings since the start'} tone={r.errors ? 'bad' : null} />
        <Kpi label="MQTT" value={m.url ? (m.connected ? 'connected' : 'not connected') : 'off'} tone={m.url ? (m.connected ? 'good' : 'bad') : null}
          sub={m.url ? m.url + (m.tls ? ' · TLS, ' + m.tls : '') : 'no broker set'} />
        <Kpi label="MQTT readings" value={m.readings} sub={m.rejected + ' rejected messages'} tone={m.rejected ? 'bad' : null} />
        <Kpi label="WebSocket devices" value={view.websocket.open + ' / ' + view.websocket.devices} sub={view.websocket.readings + ' readings, ' + view.websocket.rejected + ' rejected'}
          tone={view.websocket.open < view.websocket.devices ? 'bad' : null} />
        <Kpi label="Built-in broker" value={m.broker ? (m.broker.error ? 'failed' : 'port ' + m.broker.port + (m.broker.tls ? ' (TLS)' : '')) : 'off'} tone={m.broker && m.broker.error ? 'bad' : null}
          sub={m.broker ? (m.broker.error || (m.broker.clients || 0) + ' clients connected') : 'external broker or none'} />
      </div>
      <div className="grid g2">
        <Panel title="Interfaces in the device register">
          <DataTable rows={view.interfaces} rowKey={(i) => i.interface} columns={[
            { key: 'interface', label: 'Interface' }, { key: 'n', label: 'Devices', render: (i) => i.n + (i.real_n ? ' (' + i.real_n + ' real)' : '') },
            { key: 'driver', label: 'Driver', render: (i) => i.driver ? <span>{i.driver}</span>
              : <span style={{ whiteSpace: 'normal' }}><span className="text-bad small">{i.missing}</span>{i.advice ? <span className="small muted">: {i.advice}</span> : null}</span> }]} />
          <p className="small muted">Modbus devices whose connection configuration maps metrics to registers (point.temperature=input:0:s16*0.1) are read
            at their interval into their CPS sensor. Modbus RTU devices are reached through a serial-to-Ethernet gateway (gateway=host:port).</p>
          {r.last_error && <Alert severity="warning">Last Modbus read error: {r.last_error}</Alert>}
        </Panel>
        <Panel title="MQTT">
          {m.last_error && <Alert severity="warning">{m.last_error}</Alert>}
          {m.last_reject && <Alert severity="info">Last rejected message: {m.last_reject.device_no} on {m.last_reject.topic}: {m.last_reject.error}</Alert>}
          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Field label="Broker address" wide hint="mqtt://host:1883 or mqtts://host:8883 (TLS); empty switches MQTT off">
              <TextField value={f['hw.mqtt_url']} disabled={!admin} onChange={(e) => set('hw.mqtt_url', e.target.value)} placeholder="mqtt://127.0.0.1:1883" />
            </Field>
            <Field label="User name"><TextField value={f['hw.mqtt_user']} disabled={!admin} onChange={(e) => set('hw.mqtt_user', e.target.value)} /></Field>
            <Field label="Password" hint={cfg.settings.password_set ? 'set; leave empty to keep it' : 'not set'}>
              <TextField type="password" value={f['hw.mqtt_password']} disabled={!admin} onChange={(e) => set('hw.mqtt_password', e.target.value)} />
            </Field>
            <Field label="Built-in broker" hint="runs in the server; devices sign in with the user name and password above">
              <TextField select value={f['hw.mqtt_broker']} disabled={!admin} onChange={(e) => set('hw.mqtt_broker', e.target.value)}>
                <MenuItem value="0">off</MenuItem><MenuItem value="1">on</MenuItem>
              </TextField>
            </Field>
            <Field label="Broker port"><TextField value={f['hw.mqtt_broker_port']} disabled={!admin} onChange={(e) => set('hw.mqtt_broker_port', e.target.value)} /></Field>
            <Field label="Built-in broker TLS" hint={cfg.settings.farm_certificate ? 'with the farm certificate of HTTPS; usual port 8883' : 'needs the farm certificate (HTTPS_PFX)'}>
              <TextField select value={f['hw.mqtt_broker_tls']} disabled={!admin} onChange={(e) => set('hw.mqtt_broker_tls', e.target.value)}>
                <MenuItem value="0">off (plain MQTT)</MenuItem><MenuItem value="1" disabled={!cfg.settings.farm_certificate}>on (MQTT over TLS only)</MenuItem>
              </TextField>
            </Field>
            <Field label="Trusted broker fingerprint" hint="SHA-256, for an mqtts:// broker with its own certificate; empty for the built-in broker">
              <TextField value={f['hw.mqtt_fingerprint']} disabled={!admin} onChange={(e) => set('hw.mqtt_fingerprint', e.target.value)} />
            </Field>
          </div>
          {admin ? <div className="row" style={{ marginTop: 8 }}>
            <Button variant="contained" size="small" disabled={busy || !form} onClick={save}>Save and reconnect</Button>
          </div> : <p className="small muted">Only an administrator can change the MQTT connection.</p>}
          <p className="small muted">Devices with interface mqtt publish JSON readings to smartfarm/&lt;device ID&gt;/readings (or their topic=). Controllers get commands on
            smartfarm/&lt;device ID&gt;/cmd/&lt;point&gt; and confirm on smartfarm/&lt;device ID&gt;/state/&lt;point&gt;.</p>
          {m.broker && m.broker.tls_fingerprint ? <p className="small">Built-in broker certificate, SHA-256 (devices trust this): <span className="mono">{m.broker.tls_fingerprint}</span></p> : null}
          {m.subscriptions.length ? <p className="small">Subscribed: <span className="mono">{m.subscriptions.join(', ')}</span></p> : null}
        </Panel>
      </div>
      <DiscoveryPanel user={user} />
    </div>
  );
}

export default function DevicesPage({ user }: { user: UserLike }) {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [sel, setSel] = useState<number | null>(null);
  const [meta] = useMeta('/hw/d');
  const [key, setKey] = useState(0);
  return (
    <div>
      <PageTitle>Devices</PageTitle>
      <Tabs active={tab} onChange={setTab} tabs={[{ key: 'overview', label: 'Overview' }, { key: 'list', label: 'Device list' }, { key: 'log', label: 'Communication log' },
        { key: 'maintenance', label: 'Maintenance' }, { key: 'drivers', label: 'Drivers & MQTT' }, { key: 'register', label: 'Register' }]} />
      <div key={key}>
        {tab === 'overview' && <OverviewTab open={setSel} />}
        {tab === 'list' && <ListTab open={setSel} />}
        {tab === 'log' && <LogTab />}
        {tab === 'maintenance' && <MaintenanceTab open={setSel} />}
        {tab === 'drivers' && <DriversTab user={user} />}
        {tab === 'register' && <Registers area="/hw/d" meta={meta} regs={['devices', 'groups']} />}
      </div>
      {sel !== null && <DeviceModal id={sel} user={user} onClose={() => setSel(null)} onChanged={() => setKey((k) => k + 1)} />}
    </div>
  );
}
