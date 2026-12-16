// Automatic control system (SRS 6.5, mockup 3): greenhouse controllers, the irrigation pump station and the seed dryer.
// Every command goes through the server's safety pipeline: permission, validation (output, range), communication,
// emergency stop, local override, program ownership in automatic mode, device status and interlocks; it is then sent and
// confirmed by device feedback, or fails / times out. Everything is kept in the command history. E-STOP is always one
// click away. Controllers of the hardware simulator carry the SIM tag (AC-018).
// Permissions: acs (view), acs_control (commands, E-stop, acknowledge), acs_admin (mode, reset, programs, schedules, simulator).
import React, { useState } from 'react';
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
import { ApiError, post } from '../api';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../components/ui';
import FarmMap, { MapMarker } from '../components/FarmMap';
import { Field, Kpi, NumInput, useApi, useQueryParam } from '../components/common';
import { RegisterTab, useAction, useMeta } from '../components/kit';
import { CAT, COMM_COLORS, CommPill, SimTag, TimeChart, UserLike, ago, can, n1 } from '../../../../cps/cpsKit';
import { DeviceModal } from './DevicesPage';
import { AcsCommand, AcsController, AcsEvent, AcsOverview, AcsPoint, EstopResult, Paged } from './types';

const isOutput = (p: AcsPoint): boolean => p.io === 'DO' || p.io === 'AO';
const val = (p: AcsPoint, v: number | null): string => (v === null ? '-' : p.io === 'DO' || p.io === 'DI' ? (v ? 'ON' : 'OFF') : n1(v) + (p.unit ? ' ' + p.unit : ''));
const COORDS: Record<string, [number, number]> = {};

function interlockText(s: string | null): string {
  if (!s) return '';
  return s.split(';').map((x) => {
    const p = x.trim().split(':');
    if (p[0] === 'reservoir_min') return 'reservoir level must be above the minimum';
    if (p[0] === 'requires') return 'needs ' + p[1] + ' running';
    if (p[0] === 'not_with') return 'not with ' + p[1] + (p[2] ? ' above ' + p[2] : '');
    return x;
  }).join('; ');
}

// ------------------------------------------------------------------ command dialog
function CommandDialog({ c, p, onClose, onDone }: { c: AcsController; p: AcsPoint; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState<number | ''>(p.io === 'DO' ? (p.value ? 0 : 1) : p.value === null ? '' : p.value);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; text: string; cmd?: AcsCommand } | null>(null);
  const send = async () => {
    setBusy(true);
    setRes(null);
    try {
      const r = await post<AcsCommand>('/hw/acs/command', { controller_id: c.id, point_id: p.id, action: 'set', value, reason });
      setRes({ ok: true, text: r.cmd_no + ' confirmed by the device in ' + r.latency_ms + ' ms (feedback ' + val(p, r.feedback) + ')', cmd: r });
      onDone();
    } catch (e) {
      const err = e as ApiError;
      const cmd = err.data && (err.data.command as AcsCommand | undefined);
      setRes({ ok: false, text: (cmd ? cmd.cmd_no + ' ' + cmd.status + ': ' : '') + err.message, cmd });
      onDone();
    } finally { setBusy(false); }
  };
  const range = p.io === 'AO' ? (p.min_value !== null ? p.min_value : '') + ' … ' + (p.max_value !== null ? p.max_value : '') + (p.unit ? ' ' + p.unit : '') : 'ON / OFF';
  return (
    <Modal title={'Command · ' + c.code + '.' + p.tag} onClose={onClose} footer={<>
      <Button className="btn" onClick={onClose}>Close</Button>
      <Button className="btn btn-primary" disabled={busy || value === ''} onClick={send} variant="contained" color="primary">{busy ? 'Waiting for feedback ...' : 'Send command'}</Button>
    </>}>
      <Table className="table" size="small"><TableBody>
        <TableRow><TableCell>Output</TableCell><TableCell>{p.name} ({p.io}){p.device_no ? ' · device ' + p.device_no : ''}</TableCell></TableRow>
        <TableRow><TableCell>Now</TableCell><TableCell>{val(p, p.value)} · feedback {val(p, p.feedback)}</TableCell></TableRow>
        <TableRow><TableCell>Allowed</TableCell><TableCell>{range}{p.safe_value !== null ? ' · safe state ' + val(p, p.safe_value) : ''}</TableCell></TableRow>
        {p.interlock ? <TableRow><TableCell>Interlock</TableCell><TableCell>{interlockText(p.interlock)}</TableCell></TableRow> : null}
        <TableRow><TableCell>Controller</TableCell><TableCell>{c.mode} mode · <CommPill state={c.comm_state} />{c.simulated ? ' · hardware simulator (' + c.sim_profile + ')' : ''}</TableCell></TableRow>
      </TableBody></Table>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 8 }}>
        <Field label="New value">{p.io === 'DO'
          ? <div className="row"><Button className={'btn' + (value === 1 ? ' btn-primary' : '')} variant={value === 1 ? 'contained' : undefined} color={value === 1 ? 'primary' : undefined} onClick={() => setValue(1)}>ON</Button><Button className={'btn' + (value === 0 ? ' btn-primary' : '')} variant={value === 0 ? 'contained' : undefined} color={value === 0 ? 'primary' : undefined} onClick={() => setValue(0)}>OFF</Button></div>
          : <NumInput value={value} onChange={setValue} min={p.min_value === null ? undefined : p.min_value} max={p.max_value === null ? undefined : p.max_value} />}</Field>
        <Field label="Reason (kept in the history)"><TextField type="text" value={reason} onChange={(e) => setReason(e.target.value)} inputProps={{ maxLength: 200 }} fullWidth /></Field>
      </div>
      {c.mode === 'auto' && <p className="small muted">In automatic mode an output that a running program drives is refused: switch the controller to manual or disable the program first.</p>}
      {res && <div className={res.ok ? 'reg-note' : 'warning-box small'} style={{ marginTop: 8 }}><b>{res.ok ? 'Done' : res.cmd && res.cmd.status === 'rejected' ? 'Refused' : 'Not confirmed'}</b> · {res.text}</div>}
    </Modal>
  );
}

// ------------------------------------------------------------------ E-stop
function EstopButton({ c, all, user, onDone }: { c?: AcsController; all?: boolean; user: UserLike; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [res, setRes] = useState<EstopResult | null>(null);
  const [run, busy] = useAction((r: EstopResult) => { setRes(r); onDone(); });
  if (!can(user, 'acs_control')) return null;
  return (
    <>
      <Button className="btn estop" onClick={() => { setRes(null); setReason(''); setOpen(true); }} title="Emergency stop: every output to its safe state, programs held">
        E-STOP{all ? ' ALL' : ''}
      </Button>
      {open && (
        <Modal title={'Emergency stop · ' + (all ? 'all controllers' : c ? c.code : '')} onClose={() => setOpen(false)} footer={<>
          <Button className="btn" onClick={() => setOpen(false)}>{res ? 'Close' : 'Cancel'}</Button>
          {!res && <Button className="btn estop" disabled={busy} onClick={() => run(() => post<EstopResult>('/hw/acs/estop', { controller_id: all ? null : c && c.id, reason: reason || 'emergency stop' }), 'Emergency stop executed')}>STOP NOW</Button>}
        </>}>
          {!res ? <>
            <p>Every output goes to its safe state (pumps and heaters off, vents to their safe opening), programs and schedules are held, and operator commands are refused until an administrator resets the stop.</p>
            <Field label="Reason"><TextField type="text" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} inputProps={{ maxLength: 200 }} fullWidth /></Field>
          </> : (
            <div className="small">{res.stopped.map((s) => (
              <div key={s.controller} style={{ marginBottom: 6 }}><b>{s.controller}</b>: {s.unreachable ? <span className="text-bad">unreachable - its own fail-safe applies; check on site</span>
                : s.outputs.length ? s.outputs.map((o) => o.cmd_no + ' ' + o.status).join(', ') : 'all outputs were already safe'}</div>
            ))}</div>
          )}
        </Modal>
      )}
    </>
  );
}

function ResetButton({ c, user, onDone }: { c: AcsController; user: UserLike; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [run, busy] = useAction(() => { setOpen(false); onDone(); });
  if (!c.estop || !can(user, 'acs_admin')) return null;
  return (
    <>
      <Button className="btn" onClick={() => setOpen(true)}>Reset E-stop</Button>
      {open && (
        <Modal title={'Reset emergency stop · ' + c.code} onClose={() => setOpen(false)} footer={<>
          <Button className="btn" onClick={() => setOpen(false)}>Cancel</Button>
          <Button className="btn btn-primary" disabled={busy || !reason.trim()} onClick={() => run(() => post('/hw/acs/controllers/' + c.id + '/reset', { reason }), c.code + ' released')} variant="contained" color="primary">Reset</Button>
        </>}>
          <p className="small">Stopped {c.estop_at}{c.estop_by_name ? ' by ' + c.estop_by_name : ''}{c.estop_reason ? ': ' + c.estop_reason : ''}.</p>
          <p className="small muted">Outputs stay in their safe state until commanded; in automatic mode the programs take over again.</p>
          <Field label="Why it is safe to release"><TextField type="text" value={reason} onChange={(e) => setReason(e.target.value)} inputProps={{ maxLength: 200 }} fullWidth /></Field>
        </Modal>
      )}
    </>
  );
}

// ------------------------------------------------------------------ overview
function ControllerCard({ c, onOpen }: { c: AcsController; onOpen: () => void }) {
  const ai = c.points.filter((p) => p.io === 'AI').slice(0, 3);
  const on = c.points.filter((p) => p.io === 'DO' && p.value);
  return (
    <div className={'acs-card' + (c.estop ? ' is-estop' : '')} onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}>
      <div className="row"><b>{c.code}</b><SimTag on={c.simulated} /><span style={{ flex: 1 }} /><CommPill state={c.comm_state} /></div>
      <div className="small">{c.name}</div>
      <div className="row small" style={{ marginTop: 4 }}>
        <span className={'mode-tag mode-' + c.mode}>{c.mode}</span>
        {c.estop ? <span className="mode-tag mode-estop">E-STOP</span> : null}
        {c.local_override ? <span className="mode-tag mode-manual">local override</span> : null}
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>{ai.map((p) => p.name + ' ' + val(p, p.value)).join(' · ') || '-'}</div>
      <div className="small" style={{ marginTop: 2 }}>Running: {on.length ? on.map((p) => p.tag).join(', ') : 'nothing'}</div>
    </div>
  );
}

function OverviewTab({ o, user, reload, open }: { o: AcsOverview; user: UserLike; reload: () => void; open: (id: number) => void }) {
  const gh = o.controllers.filter((c) => c.kind === 'greenhouse');
  const [gid, setGid] = useState(gh.length ? gh[0].id : 0);
  const [trend] = useApi<{ points: Array<{ tag: string; name: string; unit: string }>; rows: Array<Record<string, any>> }>(gid ? '/hw/acs/trend?controller_id=' + gid + '&hours=48' : null);
  const [dev] = useApi<Array<{ id: number; device_no: string; x: number | null; y: number | null; controller_id: number | null }>>('/hw/devices?category=plc');
  const [gc] = useApi<Array<{ id: number; device_no: string; x: number | null; y: number | null; controller_id: number | null }>>('/hw/devices?category=greenhouse_controller');
  const devs = (dev || []).concat(gc || []);
  o.controllers.forEach((c) => { const d = devs.find((x) => x.id === c.device_id); if (d && d.x !== null && d.y !== null) COORDS[c.code] = [d.x, d.y]; });
  const cmds = o.commands_24h;
  const trendPoints = trend ? trend.points.filter((p) => p.tag === 'TEMP' || p.tag === 'RH') : [];
  return (
    <>
      <div className="kpi-row">
        <Kpi label="Controllers" value={o.controllers.length} sub={o.controllers.filter((c) => c.comm_state === 'online').length + ' online'} />
        <Kpi label="I/O channels" value={o.io_channels} />
        <Kpi label="Programs running" value={o.programs_running + ' / ' + o.programs} />
        <Kpi label="Schedules enabled" value={o.schedules} />
        <Kpi label="Commands 24 h" value={(cmds.confirmed || 0) + ' ok'} sub={(cmds.rejected || 0) + ' refused · ' + ((cmds.failed || 0) + (cmds.timeout || 0)) + ' failed'}
          tone={(cmds.failed || 0) + (cmds.timeout || 0) ? 'bad' : null} />
        <Kpi label="Open alarms today" value={o.alarms_today} tone={o.alarms_today ? 'bad' : null} />
      </div>
      {o.controllers.some((c) => c.estop) && <Alert severity="warning"><b>Emergency stop active</b> on {o.controllers.filter((c) => c.estop).map((c) => c.code + ' (' + (c.estop_reason || 'no reason') + ')').join(', ')}.</Alert>}
      {!o.simulator && <Alert className="small" severity="warning">The controller simulator is switched off: simulated controllers stop sending heartbeats and go offline (communication-failure test).</Alert>}
      <div className="acs-cards">{o.controllers.map((c) => <ControllerCard key={c.id} c={c} onOpen={() => open(c.id)} />)}</div>
      <div className="grid g2">
        <Panel title="Controllers on the farm">
          <FarmMap featureLabels={false} height={340} legend={[{ color: COMM_COLORS.online, label: 'Online', shape: 'circle' }, { color: COMM_COLORS.offline, label: 'Offline', shape: 'circle' },
            { color: '#7a1f1f', label: 'E-stop', shape: 'circle' }]}>
            {o.controllers.filter((c) => COORDS[c.code]).map((c) => (
              <MapMarker key={c.id} x={COORDS[c.code][0]} y={COORDS[c.code][1]} r={9} color={c.estop ? '#7a1f1f' : COMM_COLORS[c.comm_state]} label={c.code}
                title={c.code + ' · ' + c.name + ' · ' + c.mode + ' · ' + c.comm_state + (c.simulated ? ' · hardware simulator' : '')} onClick={() => open(c.id)} />
            ))}
          </FarmMap>
        </Panel>
        <Panel title="Greenhouse climate, 48 h (measured)" extra={gh.length > 1 ? <TextField select value={String(gid)} onChange={(e) => setGid(Number(e.target.value))} inputProps={{ 'aria-label': 'Greenhouse' }}>
          {gh.map((c) => <MenuItem key={c.id} value={String(c.id)}>{c.code} · {c.name}</MenuItem>)}</TextField> : null}>
          {!trend ? <Loading /> : trendPoints.map((p, i) => (
            <div key={p.tag}>
              <div className="small"><b>{p.name}</b>{p.unit ? ' (' + p.unit + ')' : ''}</div>
              <TimeChart rows={trend.rows} height={130} unit={p.unit} series={[{ key: p.tag, label: p.name, color: CAT[i] }]} />
            </div>
          ))}
          {(() => {
            const c = gh.find((x) => x.id === gid);
            return c ? <p className="small muted">Programs: {c.programs.map((p) => p.code + ' ' + p.input_tag + (p.direction === 'heat' ? ' < ' : ' > ') + p.setpoint + ' ±' + p.band + ' → ' + p.output_tag + ' (' + p.status + ')').join(' · ')}</p> : null;
          })()}
        </Panel>
      </div>
      <p className="small muted">Control loop: every 15 s ({o.loop.ticks} cycles, last {o.loop.last_tick || 'not yet'}). A controller is offline after 70 s without a heartbeat; then its
        fail-safe applies and its programs are held. Commands time out after {o.command_timeout_s} s without device feedback. Pumps P1 and B1/B2 need the reservoir above {o.reservoir_min_m} m.
        {can(user, 'acs_admin') && <SimSwitch on={o.simulator} onDone={reload} />}</p>
    </>
  );
}

function SimSwitch({ on, onDone }: { on: boolean; onDone: () => void }) {
  const [run, busy] = useAction(onDone);
  return <> <Button className="btn btn-sm" disabled={busy} onClick={() => run(() => post('/hw/acs/simulator', { enabled: !on }), on ? 'Controller simulator off' : 'Controller simulator on')} size="small">
    {on ? 'Switch the controller simulator off' : 'Switch the controller simulator on'}</Button></>;
}

// ------------------------------------------------------------------ controller detail (I/O)
function ControllersTab({ o, user, reload, sel, setSel }: { o: AcsOverview; user: UserLike; reload: () => void; sel: number; setSel: (id: number) => void }) {
  const c = o.controllers.find((x) => x.id === sel) || o.controllers[0];
  const [cmd, setCmd] = useState<AcsPoint | null>(null);
  const [dev, setDev] = useState<number | null>(null);
  const [run, busy] = useAction(reload);
  const control = can(user, 'acs_control');
  const admin = can(user, 'acs_admin');
  if (!c) return <Loading />;
  return (
    <>
      <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
        {o.controllers.map((x) => <Button key={x.id} className={'btn' + (x.id === c.id ? ' btn-primary' : '')} variant={x.id === c.id ? 'contained' : undefined} color={x.id === c.id ? 'primary' : undefined} onClick={() => setSel(x.id)}>{x.code} {x.estop ? '⛔' : ''}</Button>)}
        <span style={{ flex: 1 }} />
        <EstopButton c={c} user={user} onDone={reload} />
        <ResetButton c={c} user={user} onDone={reload} />
      </div>
      <div className="grid g-side">
        <Panel title={<span>{c.code} · {c.name} <SimTag on={c.simulated} /></span>}>
          <Table className="table" size="small"><TableBody>
            <TableRow><TableCell>Communication</TableCell><TableCell><CommPill state={c.comm_state} /> {ago(c.last_seen_at)}</TableCell></TableRow>
            <TableRow><TableCell>Mode</TableCell><TableCell><span className={'mode-tag mode-' + c.mode}>{c.mode}</span>
              {admin && <Button className="btn btn-sm" style={{ marginLeft: 8 }} disabled={busy} onClick={() => run(() => post('/hw/acs/controllers/' + c.id + '/mode', { mode: c.mode === 'auto' ? 'manual' : 'auto' }),
                c.code + ' switched to ' + (c.mode === 'auto' ? 'manual' : 'automatic'))} size="small">Switch to {c.mode === 'auto' ? 'manual' : 'automatic'}</Button>}</TableCell></TableRow>
            <TableRow><TableCell>Emergency stop</TableCell><TableCell>{c.estop ? <span className="text-bad">active since {c.estop_at}{c.estop_reason ? ' · ' + c.estop_reason : ''}</span> : 'no'}</TableCell></TableRow>
            <TableRow><TableCell>Local override</TableCell><TableCell>{c.local_override ? <span className="text-bad">on site - remote commands refused</span> : 'off'}
              {admin && c.simulated ? <Button className="btn btn-sm" style={{ marginLeft: 8 }} disabled={busy} onClick={() => run(() => post('/hw/acs/controllers/' + c.id + '/override', { on: !c.local_override }),
                'Local override ' + (c.local_override ? 'released' : 'set') + ' (simulated)')} size="small">{c.local_override ? 'Release (sim)' : 'Simulate'}</Button> : null}</TableCell></TableRow>
            <TableRow><TableCell>Fail-safe</TableCell><TableCell className="small">{c.fail_safe || 'outputs to their safe values'}</TableCell></TableRow>
            {c.simulated ? <TableRow><TableCell>Simulator</TableCell><TableCell>
              {admin ? <TextField select value={c.sim_profile} disabled={busy} onChange={(e) => run(() => post('/hw/acs/controllers/' + c.id + '/profile', { profile: e.target.value }), 'Simulator profile changed')} inputProps={{ 'aria-label': 'Simulator profile' }}>
                <MenuItem value="normal">normal</MenuItem><MenuItem value="flaky">flaky (every 3rd command fails)</MenuItem><MenuItem value="offline">offline (no answer)</MenuItem></TextField> : c.sim_profile}
            </TableCell></TableRow> : null}
            {c.device_id ? <TableRow><TableCell>Device</TableCell><TableCell><Button className="btn btn-sm" onClick={() => setDev(c.device_id)} size="small">Open device</Button></TableCell></TableRow> : null}
          </TableBody></Table>
        </Panel>
        <Panel title="I/O points">
          <DataTable rows={c.points} rowKey={(p) => p.id} columns={[
            { key: 'tag', label: 'Tag', render: (p) => <b>{p.tag}</b> }, { key: 'name', label: 'Point' }, { key: 'io', label: 'I/O' },
            { key: 'value', label: 'Value', align: 'right', render: (p) => <span className={isOutput(p) && p.value ? 'on-val' : ''}>{val(p, p.value)}</span> },
            { key: 'feedback', label: 'Feedback', align: 'right', render: (p) => (isOutput(p) ? <span className={p.feedback !== p.value ? 'text-bad' : 'muted'}>{val(p, p.feedback)}</span> : '') },
            { key: 'safe', label: 'Safe', align: 'right', render: (p) => <span className="small muted">{p.safe_value !== null ? val(p, p.safe_value) : ''}</span> },
            { key: 'interlock', label: 'Interlock', render: (p) => <span className="small">{[interlockText(p.interlock), p.device_status === 'maintenance' ? 'device in maintenance' : ''].filter(Boolean).join(' · ')}</span> },
            { key: 'updated', label: 'Updated', render: (p) => <span className="small muted">{p.updated_at ? ago(p.updated_at) : '-'}</span> },
            { key: 'act', label: '', render: (p) => (control && isOutput(p) ? <Button className="btn btn-sm" onClick={() => setCmd(p)} size="small">Command</Button> : null) }]} />
          {!control && <p className="small muted">Sending commands needs the "ACS control" permission.</p>}
        </Panel>
      </div>
      {cmd && <CommandDialog c={c} p={cmd} onClose={() => setCmd(null)} onDone={reload} />}
      {dev !== null && <DeviceModal id={dev} user={user} onClose={() => setDev(null)} />}
    </>
  );
}

// ------------------------------------------------------------------ programs, schedules, history, events
function ProgramsTab({ o, user, reload }: { o: AcsOverview; user: UserLike; reload: () => void }) {
  const [meta] = useMeta('/hw/a');
  const [run, busy] = useAction(reload);
  const admin = can(user, 'acs_admin');
  const code = (id: number) => (o.controllers.find((c) => c.id === id) || { code: '' }).code;
  const progs = o.controllers.reduce((a, c) => a.concat(c.programs), [] as AcsOverview['controllers'][0]['programs']);
  return (
    <>
      <Panel title="Control programs">
        <DataTable rows={progs} rowKey={(p) => p.id} columns={[
          { key: 'code', label: 'Program', render: (p) => <b>{p.code}</b> }, { key: 'ctl', label: 'Controller', render: (p) => code(p.controller_id) }, { key: 'name', label: 'Name' },
          { key: 'rule', label: 'Rule', render: (p) => <span className="small">{p.input_tag} {p.direction === 'heat' ? '<' : p.direction === 'guard' ? 'below' : '>'} {p.setpoint}{p.direction !== 'guard' ? ' ±' + p.band : ''} → {p.output_tag}</span> },
          { key: 'status', label: 'Status', render: (p) => <StatusPill status={p.enabled ? p.status : 'disabled'} /> },
          { key: 'last', label: 'Last action', render: (p) => <span className="small">{p.last_action || '-'}{p.last_run_at ? ' · ' + ago(p.last_run_at) : ''}</span> },
          { key: 'act', label: '', render: (p) => (admin ? <Button className="btn btn-sm" disabled={busy} onClick={() => run(() => post('/hw/acs/programs/' + p.id + '/enable', { enabled: !p.enabled }),
            p.code + (p.enabled ? ' disabled' : ' enabled'))} size="small">{p.enabled ? 'Disable' : 'Enable'}</Button> : null) }]} />
      </Panel>
      {admin && <Panel title="Edit programs"><RegisterTab area="/hw/a" reg="programs" meta={meta} onChanged={reload} maxHeight={320} /></Panel>}
    </>
  );
}

function CommandsTab({ o }: { o: AcsOverview }) {
  const [ctl, setCtl] = useState('');
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [offset, setOffset] = useState(0);
  const qs = '?limit=100&offset=' + offset + (ctl ? '&controller_id=' + ctl : '') + (status ? '&status=' + status : '') + (source ? '&source=' + source : '');
  const [page] = useApi<Paged<AcsCommand>>('/hw/acs/commands' + qs);
  return (
    <Panel title="Command history" extra={<span className="row">
      <TextField select value={ctl} onChange={(e) => { setCtl(e.target.value); setOffset(0); }} inputProps={{ 'aria-label': 'Controller' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All controllers</MenuItem>{o.controllers.map((c) => <MenuItem key={c.id} value={String(c.id)}>{c.code}</MenuItem>)}</TextField>
      <TextField select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }} inputProps={{ 'aria-label': 'Status' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All results</MenuItem>
        {['confirmed', 'rejected', 'failed', 'timeout'].map((s) => <MenuItem key={s} value={s}>{s}</MenuItem>)}</TextField>
      <TextField select value={source} onChange={(e) => { setSource(e.target.value); setOffset(0); }} inputProps={{ 'aria-label': 'Source' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">All sources</MenuItem>
        {['operator', 'program', 'schedule', 'estop', 'failsafe', 'interlock'].map((s) => <MenuItem key={s} value={s}>{s}</MenuItem>)}</TextField>
    </span>}>
      {!page ? <Loading /> : <>
        <DataTable rows={page.rows} rowKey={(m) => m.id} maxHeight={600} empty="No commands" columns={[
          { key: 'cmd_no', label: 'Command', render: (m) => <span className="small mono">{m.cmd_no}</span> },
          { key: 'requested_at', label: 'Time', render: (m) => <span className="small">{m.requested_at.slice(5, 19)}</span> },
          { key: 'point', label: 'Output', render: (m) => m.controller_code + '.' + (m.tag || '?') },
          { key: 'value', label: 'Value', align: 'right', render: (m) => <span>{m.prev_value !== null ? m.prev_value + ' → ' : ''}{m.value === null ? '-' : m.value}</span> },
          { key: 'source', label: 'Source', render: (m) => <span className="small">{m.source}{m.requested_by_name ? ' · ' + m.requested_by_name : ''}</span> },
          { key: 'status', label: 'Result', render: (m) => <StatusPill status={m.status} /> },
          { key: 'fb', label: 'Feedback', align: 'right', render: (m) => <span className="small">{[m.feedback !== null ? String(m.feedback) : '', m.latency_ms !== null ? m.latency_ms + ' ms' : ''].filter(Boolean).join(' · ')}</span> },
          { key: 'why', label: 'Reason / refusal', render: (m) => <span className={'small' + (m.status !== 'confirmed' ? ' text-bad' : '')}>{m.reject_reason || m.error || m.reason || ''}</span> }]} />
        <div className="row small" style={{ marginTop: 8 }}>
          <span className="muted">{page.total ? (offset + 1) + ' - ' + Math.min(page.total, offset + page.rows.length) + ' of ' + page.total : ''}</span>
          <span style={{ flex: 1 }} />
          <Button className="btn btn-sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))} size="small">Newer</Button>
          <Button className="btn btn-sm" disabled={offset + 100 >= page.total} onClick={() => setOffset(offset + 100)} size="small">Older</Button>
        </div>
      </>}
    </Panel>
  );
}

function EventsTab({ user }: { user: UserLike }) {
  const [unacked, setUnacked] = useState(false);
  const [rows, reload] = useApi<AcsEvent[]>('/hw/acs/events' + (unacked ? '?unacked=1' : ''));
  const [run, busy] = useAction(reload);
  const may = can(user, 'acs_control');
  return (
    <Panel title="Events and alarms" extra={<FormControlLabel className="small" label="only unacknowledged" control={<Checkbox size="small" checked={unacked} onChange={(e) => setUnacked(e.target.checked)} />} />}>
      {!rows ? <Loading /> : (
        <DataTable rows={rows} rowKey={(e) => e.id} maxHeight={620} empty="No events" columns={[
          { key: 'severity', label: '', render: (e) => <StatusPill status={e.severity} /> },
          { key: 'at', label: 'Time', render: (e) => <span className="small">{e.at.slice(5, 19)}</span> },
          { key: 'ctl', label: 'Where', render: (e) => (e.controller_code || '-') + (e.tag ? '.' + e.tag : '') },
          { key: 'category', label: 'Category', render: (e) => e.category.replace(/_/g, ' ') },
          { key: 'message', label: 'Event', render: (e) => <span className="small">{e.message}{e.user_name ? ' · ' + e.user_name : ''}</span> },
          { key: 'ack', label: 'Acknowledged', render: (e) => (e.ack_at ? <span className="small muted">{e.ack_name} {e.ack_at.slice(5, 16)}</span>
            : e.severity !== 'info' && may ? <Button className="btn btn-sm" disabled={busy} onClick={() => run(() => post('/hw/acs/events/' + e.id + '/ack', {}), 'Acknowledged')} size="small">Ack</Button> : '') }]} />
      )}
    </Panel>
  );
}

export default function AcsPage({ user }: { user: UserLike }) {
  const [tab, setTab] = useQueryParam('tab', 'overview');
  const [sel, setSel] = useQueryParam('ctl', '');
  const [o, reload] = useApi<AcsOverview>('/hw/acs/overview');
  const [meta] = useMeta('/hw/a');
  const open = (id: number) => { setSel(String(id)); setTab('controllers'); };
  React.useEffect(() => { const t = setInterval(() => { if (!document.hidden) reload(); }, 15000); return () => clearInterval(t); }, [reload]);
  return (
    <div>
      <PageTitle right={o ? <EstopButton all user={user} onDone={reload} /> : null}>Automatic control system</PageTitle>
      <Tabs active={tab} onChange={setTab} tabs={[{ key: 'overview', label: 'Overview' }, { key: 'controllers', label: 'Controllers & I/O' }, { key: 'programs', label: 'Programs' },
        { key: 'schedules', label: 'Schedules' }, { key: 'commands', label: 'Command history' }, { key: 'events', label: 'Events' }]} />
      {!o ? <Loading /> : <>
        {tab === 'overview' && <OverviewTab o={o} user={user} reload={reload} open={open} />}
        {tab === 'controllers' && <ControllersTab o={o} user={user} reload={reload} sel={Number(sel) || o.controllers[0].id} setSel={(id) => setSel(String(id))} />}
        {tab === 'programs' && <ProgramsTab o={o} user={user} reload={reload} />}
        {tab === 'schedules' && <Panel title="Schedules"><RegisterTab area="/hw/a" reg="schedules" meta={meta} onChanged={reload} /></Panel>}
        {tab === 'commands' && <CommandsTab o={o} />}
        {tab === 'events' && <EventsTab user={user} />}
      </>}
    </div>
  );
}
