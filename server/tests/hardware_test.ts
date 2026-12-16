// Phase 6 hardware integration test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/hardware_test.ts [port]
// Covers SRS 6.4 device management (register and its validation, status, connection test through the real Modbus TCP
// driver against tools/modbus-sim.js, restart, maintenance and calibration with the CPS sensor sync, communication
// log) and 6.5 control safety (authorised commands, validation, device feedback, interlocks with cascade stop,
// program ownership in automatic mode, devices in maintenance, communication failure and timeout, manual override,
// emergency stop and its reset, command history and events), the permissions of the new menu keys and AC-018
// (hardware simulator devices identified). Uses the seed dryer controller ACS-04 for commands and puts it back as it was.
import * as http from 'http';

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
interface Res<T = any> { status: number; body: T }

function call<T = any>(method: string, path: string, body?: unknown, token?: string): Promise<Res<T>> {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api' + path, method, headers: h }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        let j: any;
        try { j = JSON.parse(s); } catch (e) { j = s; }
        resolve({ status: res.statusCode || 0, body: j });
      });
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message as any }));
    if (data) req.write(data);
    req.end();
  });
}
let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  const extra = info !== undefined && !ok ? ' ' + (typeof info === 'string' ? info : JSON.stringify(info).slice(0, 400)) : '';
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + extra);
}
async function login(u: string): Promise<string> { return (await call('POST', '/auth/login', { username: u, password: '1234' })).body.token; }
const today = (): string => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const admin = await login('admin');
  const op = await login('acs_operator');
  const director = await login('director');
  const accountant = await login('accountant');
  const tech = await login('tech_div');
  check('logins', admin && op && director && accountant && tech);

  // ------------------------------------------------------------------ permissions
  check('accountant cannot see devices', (await call('GET', '/hw/devices', null, accountant)).status === 403);
  check('accountant cannot see the ACS', (await call('GET', '/hw/acs/overview', null, accountant)).status === 403);
  check('ACS operator sees the ACS', (await call('GET', '/hw/acs/overview', null, op)).status === 200);
  check('director sees the ACS', (await call('GET', '/hw/acs/overview', null, director)).status === 200);
  check('director cannot command', (await call('POST', '/hw/acs/command', { controller_id: 4, tag: 'CONVEYOR', action: 'on' }, director)).status === 403);
  check('ACS operator cannot change the mode', (await call('POST', '/hw/acs/controllers/4/mode', { mode: 'auto' }, op)).status === 403);
  check('ACS operator cannot add a device', (await call('POST', '/hw/d/r/devices', { device_no: 'X-1', name: 'x', category: 'gateway', interface: 'tcp' }, op)).status === 403);
  check('technical head may change devices', (await call('GET', '/hw/d/meta', null, tech)).status === 200);

  // ------------------------------------------------------------------ device overview, AC-018
  const ov = (await call('GET', '/hw/overview', null, admin)).body;
  check('overview counts', ov.total > 100 && ov.controllers === 4 && ov.groups.length >= 5, ov);
  check('overview counts simulated devices (AC-018)', ov.simulated === ov.total, ov.simulated + ' / ' + ov.total);
  const list = (await call('GET', '/hw/devices', null, admin)).body as any[];
  check('device list', list.length === ov.total && list.every((d) => d.simulated === 1 && d.device_no && d.category && d.interface));
  check('devices on the farm photo', list.filter((d) => d.x !== null).length > 50);
  const pumps = (await call('GET', '/hw/devices?category=irrigation_pump', null, admin)).body as any[];
  check('filter by type', pumps.length === 4 && pumps.every((d) => d.category === 'irrigation_pump'));

  // ------------------------------------------------------------------ device register (6.4) and validation
  const no = 'TST-' + (Date.now() % 100000);
  check('bad device ID refused', (await call('POST', '/hw/d/r/devices', { device_no: 'a b', name: 'x', category: 'gateway', interface: 'tcp' }, admin)).status === 400);
  check('too short interval refused', (await call('POST', '/hw/d/r/devices', { device_no: no, name: 'x', category: 'gateway', interface: 'tcp', poll_s: 1 }, admin)).status === 400);
  check('bad Modbus address refused', (await call('POST', '/hw/d/r/devices', { device_no: no, name: 'x', category: 'plc', interface: 'modbus_tcp', address: 'nohost' }, admin)).status === 400);
  const cr = await call('POST', '/hw/d/r/devices', { device_no: no, name: 'Test gateway', category: 'gateway', interface: 'tcp', address: '127.0.0.1:' + PORT,
    manufacturer: 'Test', model: 'T1', location: 'Test bench', simulated: 0, conn_config: 'timeout_ms=1000', next_maintenance: '2030-01-01' }, admin);
  check('device created', cr.status === 200 && cr.body.id, cr.body);
  const tid = cr.body.id;
  check('duplicate device ID refused', (await call('POST', '/hw/d/r/devices', { device_no: no, name: 'x', category: 'gateway', interface: 'tcp' }, admin)).status >= 400);
  const ed = await call('PUT', '/hw/d/r/devices/' + tid, { location: 'Office rack' }, admin);
  check('device edited', ed.status === 200, ed.body);
  const t1 = (await call('POST', '/hw/devices/' + tid + '/test', {}, admin)).body;
  check('TCP connection test of a real device', t1.ok === true && t1.latency_ms !== null, t1);
  const det = (await call('GET', '/hw/devices/' + tid, null, admin)).body;
  check('detail: location, state, real driver, log', det.location === 'Office rack' && det.comm_state === 'online' && det.real_driver === true &&
    det.log.some((l: any) => l.event === 'test_ok'), det);
  check('device with communication history is not deleted', (await call('DELETE', '/hw/d/r/devices/' + tid, null, admin)).status >= 400);
  check('device retired instead', (await call('PUT', '/hw/d/r/devices/' + tid, { status: 'retired' }, admin)).status === 200);
  check('retired device left the list', !((await call('GET', '/hw/devices', null, admin)).body as any[]).some((d) => d.id === tid));
  // the test device is not kept in the farm database (a device with history can only be retired through the API)
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const cleanup = require('./cleanup');
  check('test device removed from the farm database', (await cleanup.hardwareTest(tid)) === 1);
  cleanup.end();

  // ------------------------------------------------------------------ Modbus TCP driver against the test unit (simulator)
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const modbus = require('../tools/modbus-sim');
  let unit: any = null;
  try { unit = await modbus.start(1502); } catch (e) { /* a test unit is already listening on 1502 */ }
  const mb = list.find((d) => d.device_no === 'MB-LAB');
  const t2 = (await call('POST', '/hw/devices/' + mb.id + '/test', {}, admin)).body;
  check('Modbus TCP read through the real driver', t2.ok === true && /holding register 0 = \d+/.test(t2.detail), t2);
  const rs = await call('POST', '/hw/devices/' + mb.id + '/restart', {}, admin);
  check('remote restart refused for a Modbus device', rs.status === 409 && /restart/i.test(rs.body.error), rs.body);
  const gw = list.find((d) => d.device_no === 'GW-01');
  const rs2 = (await call('POST', '/hw/devices/' + gw.id + '/restart', {}, admin)).body;
  check('simulated device restarts', rs2.ok === true, rs2);
  if (unit) {
    unit.server.close();
    await sleep(200);
    const t3 = (await call('POST', '/hw/devices/' + mb.id + '/test', {}, admin)).body;
    check('connection failure detected and logged', t3.ok === false, t3);
    const lg = (await call('GET', '/hw/comm-log?device_id=' + mb.id + '&failures=1', null, admin)).body;
    check('failure in the communication log', lg.rows.some((l: any) => l.event === 'test_failed'), lg.rows.slice(0, 3));
  }

  // ------------------------------------------------------------------ maintenance and calibration
  const sensorDev = list.find((d) => d.sensor_id);
  check('maintenance date in the future refused', (await call('POST', '/hw/devices/' + sensorDev.id + '/maintenance', { kind: 'maintenance', done_on: '2099-01-01', next_due: '2099-06-01' }, admin)).status === 400);
  check('next due before done refused', (await call('POST', '/hw/devices/' + sensorDev.id + '/maintenance', { kind: 'maintenance', done_on: today(), next_due: '2000-01-01' }, admin)).status === 400);
  check('operator cannot record maintenance', (await call('POST', '/hw/devices/' + sensorDev.id + '/maintenance', { kind: 'maintenance', done_on: today(), next_due: '2099-01-01' }, op)).status === 403);
  const cal = await call('POST', '/hw/devices/' + sensorDev.id + '/maintenance', { kind: 'calibration', done_on: today(), next_due: '2030-03-01', note: 'test' }, admin);
  check('calibration recorded', cal.status === 200 && cal.body.calibration_due === '2030-03-01', cal.body);
  const cs = (await call('GET', '/cps/sensors/' + sensorDev.sensor_id, null, admin)).body;
  check('calibration copied to the CPS sensor', cs.calibration_due === '2030-03-01' && cs.calibrated_on === today(), cs.calibration_due);
  const due = (await call('GET', '/hw/maintenance', null, admin)).body as any[];
  check('maintenance plan', Array.isArray(due) && due.every((d) => d.next_maintenance || d.calibration_due));

  // ------------------------------------------------------------------ ACS state
  const ao = (await call('GET', '/hw/acs/overview', null, admin)).body;
  const c4 = ao.controllers.find((c: any) => c.code === 'ACS-04');
  const c1 = ao.controllers.find((c: any) => c.code === 'ACS-01');
  // the newest ACS-04 event before the test: the alarms this test raises on purpose (timeouts, E-stop) are acknowledged at the end
  const evBefore = (await call('GET', '/hw/acs/events?limit=1&controller_id=' + (c4 ? c4.id : 0), null, admin)).body as any[];
  const lastEventBefore = evBefore.length ? evBefore[0].id : 0;
  check('controllers with I/O, programs, schedules', ao.controllers.length === 4 && ao.io_channels === 35 && c1.programs.length >= 4, ao.io_channels);
  check('controllers are simulator devices (AC-018)', ao.controllers.every((c: any) => c.simulated === 1));
  check('control loop running', ao.loop.running && ao.loop.ticks > 0, ao.loop);
  const before = { mode: c4.mode, profile: c4.sim_profile };
  if (c4.estop) await call('POST', '/hw/acs/controllers/' + c4.id + '/reset', { reason: 'test start' }, admin);
  if (c4.mode !== 'manual') await call('POST', '/hw/acs/controllers/' + c4.id + '/mode', { mode: 'manual' }, admin);
  check('simulator profile set', (await call('POST', '/hw/acs/controllers/' + c4.id + '/profile', { profile: 'normal' }, admin)).status === 200);
  const pt = async (tag: string) => ((await call('GET', '/hw/acs/overview', null, admin)).body.controllers.find((c: any) => c.id === c4.id).points as any[]).find((p) => p.tag === tag);
  const cmd = (tag: string, body: Record<string, unknown>, token = op) => call('POST', '/hw/acs/command', { controller_id: c4.id, tag, ...body }, token);
  for (const tag of ['BURNER', 'CONVEYOR', 'FAN_RUN']) { if ((await pt(tag)).value) await cmd(tag, { action: 'off' }, admin); }

  // ------------------------------------------------------------------ validation
  const v1 = await cmd('AIR_TEMP', { action: 'set', value: 10 });
  check('input cannot be written', v1.status === 409 && v1.body.command.status === 'rejected', v1.body);
  const v2 = await cmd('AIR_SET', { action: 'set', value: 500 });
  check('value out of range refused', v2.status === 409 && /accepts/.test(v2.body.error), v2.body);
  const v3 = await cmd('CONVEYOR', { action: 'set', value: 7 });
  check('digital output only 0 / 1', v3.status === 409, v3.body);
  check('unknown point', (await cmd('NOPE', { action: 'on' })).status === 404);
  const v4 = await cmd('CONVEYOR', { action: 'off' });
  check('no-change command refused', v4.status === 409 && v4.body.refusal === 'no_change', v4.body);

  // ------------------------------------------------------------------ interlock and feedback
  const i1 = await cmd('BURNER', { action: 'on', reason: 'test' });
  check('burner without fan refused by interlock', i1.status === 409 && i1.body.refusal === 'interlock' && i1.body.command.status === 'rejected', i1.body);
  const f1 = await cmd('FAN_RUN', { action: 'on', reason: 'test' });
  check('fan on: confirmed by device feedback', f1.status === 200 && f1.body.status === 'confirmed' && f1.body.feedback === 1 && f1.body.latency_ms > 0, f1.body);
  const b1 = await cmd('BURNER', { action: 'on', reason: 'test' });
  check('burner on with the fan running', b1.status === 200 && b1.body.status === 'confirmed', b1.body);
  const a1 = await cmd('AIR_SET', { action: 'set', value: 42, reason: 'test' });
  check('analog set point written', a1.status === 200 && a1.body.feedback === 42, a1.body);
  const f2 = await cmd('FAN_RUN', { action: 'off', reason: 'test' });
  check('fan off', f2.status === 200, f2.body);
  check('burner stopped first (cascade interlock)', (await pt('BURNER')).value === 0);
  // a dependent output that does not confirm its stop blocks the command: the fan is not stopped under a running burner
  await cmd('FAN_RUN', { action: 'on', reason: 'test' });
  await cmd('BURNER', { action: 'on', reason: 'test' });
  await call('POST', '/hw/acs/controllers/' + c4.id + '/profile', { profile: 'offline' }, admin);
  const blocked = await cmd('FAN_RUN', { action: 'off', reason: 'test: burner stop gets no feedback' });
  check('fan stop refused when the burner did not confirm its stop', blocked.status === 409 && blocked.body.refusal === 'interlock' && /did not confirm/.test(blocked.body.error), blocked.body);
  await call('POST', '/hw/acs/controllers/' + c4.id + '/profile', { profile: 'normal' }, admin);
  await cmd('BURNER', { action: 'off' }, admin);
  await cmd('FAN_RUN', { action: 'off' }, admin);
  check('fan and burner off again', (await pt('BURNER')).value === 0 && (await pt('FAN_RUN')).value === 0);

  // ------------------------------------------------------------------ a pump switched from the MES irrigation screen is an ACS command
  const leader = await login('leader7');
  const irr = await call('GET', '/farm/irrigation', null, leader);
  check('MES irrigation screen tells a user without ACS control that pumps cannot be switched', irr.status === 200 && irr.body.can_control === false, irr.body && irr.body.can_control);
  const pump0 = (irr.body.pumps || [])[0];
  if (pump0) check('switching a pump without the ACS control right refused', (await call('POST', '/farm/irrigation/pumps/' + pump0.id + '/toggle', {}, leader)).status === 403);
  check('an operator with ACS control sees the switch', (await call('GET', '/farm/irrigation', null, op)).body.can_control === true);

  // ------------------------------------------------------------------ program ownership, device in maintenance
  const h1 = await call('POST', '/hw/acs/command', { controller_id: c1.id, tag: 'HEATER', action: c1.points.find((p: any) => p.tag === 'HEATER').value ? 'off' : 'on' }, op);
  check('output owned by a program refused in automatic mode', h1.status === 409 && h1.body.refusal === 'mode', h1.body);
  const c3 = ao.controllers.find((c: any) => c.code === 'ACS-03');
  const m1 = await call('POST', '/hw/acs/command', { controller_id: c3.id, tag: 'B2_RUN', action: 'on' }, admin);
  check('device in maintenance cannot start', m1.status === 409 && /maintenance/.test(m1.body.error), m1.body);

  // ------------------------------------------------------------------ communication failure: flaky and offline controller
  await call('POST', '/hw/acs/controllers/' + c4.id + '/profile', { profile: 'flaky' }, admin);
  const results: number[] = [];
  for (let i = 0; i < 3; i++) {
    const on = (await pt('CONVEYOR')).value ? 'off' : 'on';
    results.push((await cmd('CONVEYOR', { action: on, reason: 'flaky test' })).status);
  }
  check('flaky link: a command without feedback times out', results.indexOf(504) >= 0 && results.indexOf(200) >= 0, results);
  await call('POST', '/hw/acs/controllers/' + c4.id + '/profile', { profile: 'offline' }, admin);
  const o1 = await cmd('CONVEYOR', { action: (await pt('CONVEYOR')).value ? 'off' : 'on', reason: 'offline test' });
  check('no answer: timeout reported', o1.status === 504 && o1.body.command.status === 'timeout', o1.body);
  const ev = (await call('GET', '/hw/acs/events?controller_id=' + c4.id, null, admin)).body as any[];
  check('timeout raised an event', ev.some((e) => e.category === 'command_failed' && /no feedback/.test(e.message)), ev.slice(0, 3));
  await call('POST', '/hw/acs/controllers/' + c4.id + '/profile', { profile: 'normal' }, admin);
  if ((await pt('CONVEYOR')).value) await cmd('CONVEYOR', { action: 'off' }, admin);

  // ------------------------------------------------------------------ manual (local) override
  check('override needs ACS administration', (await call('POST', '/hw/acs/controllers/' + c4.id + '/override', { on: true }, op)).status === 403);
  check('local override set (simulated hand switch)', (await call('POST', '/hw/acs/controllers/' + c4.id + '/override', { on: true }, admin)).status === 200);
  const lo = await cmd('CONVEYOR', { action: 'on' });
  check('remote command refused under local override', lo.status === 409 && lo.body.refusal === 'override', lo.body);
  await call('POST', '/hw/acs/controllers/' + c4.id + '/override', { on: false }, admin);

  // ------------------------------------------------------------------ emergency stop
  await cmd('FAN_RUN', { action: 'on', reason: 'before E-stop' });
  await cmd('CONVEYOR', { action: 'on', reason: 'before E-stop' });
  const es = await call('POST', '/hw/acs/estop', { controller_id: c4.id, reason: 'test E-stop' }, op);
  check('E-stop by the operator', es.status === 200 && es.body.stopped[0].controller === 'ACS-04' && es.body.stopped[0].outputs.every((o: any) => o.status === 'confirmed'), es.body);
  check('outputs in their safe state: conveyor and burner off', (await pt('CONVEYOR')).value === 0 && (await pt('BURNER')).value === 0);
  check('dryer fail-safe: the fan runs on for cooling', (await pt('FAN_RUN')).value === 1);
  const e1 = await cmd('CONVEYOR', { action: 'on' });
  check('commands refused during E-stop', e1.status === 409 && e1.body.refusal === 'estop' && !/null/.test(e1.body.error), e1.body);
  check('operator cannot reset the E-stop', (await call('POST', '/hw/acs/controllers/' + c4.id + '/reset', { reason: 'x' }, op)).status === 403);
  check('reset needs a reason', (await call('POST', '/hw/acs/controllers/' + c4.id + '/reset', {}, admin)).status === 400);
  const rr = await call('POST', '/hw/acs/controllers/' + c4.id + '/reset', { reason: 'test finished, area checked' }, admin);
  check('E-stop reset', rr.status === 200 && rr.body.estop === 0, rr.body);
  const evs = (await call('GET', '/hw/acs/events?controller_id=' + c4.id + '&unacked=1', null, op)).body as any[];
  const estopEv = evs.find((e) => e.category === 'estop');
  check('E-stop event recorded', !!estopEv, evs.slice(0, 3));
  if (estopEv) {
    check('event acknowledged', (await call('POST', '/hw/acs/events/' + estopEv.id + '/ack', {}, op)).status === 200);
    check('second acknowledge refused', (await call('POST', '/hw/acs/events/' + estopEv.id + '/ack', {}, op)).status === 409);
  }

  // ------------------------------------------------------------------ command history
  const hist = (await call('GET', '/hw/acs/commands?controller_id=' + c4.id + '&limit=50', null, op)).body;
  check('history: every outcome kept', ['confirmed', 'rejected', 'timeout'].every((s) => hist.rows.some((r: any) => r.status === s)), hist.rows.map((r: any) => r.status));
  check('history: E-stop commands by source', hist.rows.some((r: any) => r.source === 'estop'));
  check('history: who and why', hist.rows.some((r: any) => r.requested_by_name && r.reason));
  const rej = (await call('GET', '/hw/acs/commands?status=rejected&limit=5', null, op)).body;
  check('history filter and paging', rej.rows.every((r: any) => r.status === 'rejected') && rej.total >= rej.rows.length && rej.limit === 5);

  // ------------------------------------------------------------------ mode, programs, schedules
  const md = await call('POST', '/hw/acs/controllers/' + c4.id + '/mode', { mode: 'auto' }, admin);
  check('mode switched to automatic', md.status === 200, md.body);
  await call('POST', '/hw/acs/controllers/' + c4.id + '/mode', { mode: before.mode }, admin);
  const prog = c1.programs.find((p: any) => p.code === 'GHA-RH');
  const pd = await call('POST', '/hw/acs/programs/' + prog.id + '/enable', { enabled: false }, admin);
  check('program disabled', pd.status === 200 && pd.body.enabled === 0 && pd.body.status === 'stopped', pd.body);
  const pe = await call('POST', '/hw/acs/programs/' + prog.id + '/enable', { enabled: true }, admin);
  check('program enabled again', pe.status === 200 && pe.body.enabled === 1);
  check('program on an input refused', (await call('PUT', '/hw/a/r/programs/' + prog.id, { output_tag: 'TEMP' }, admin)).status === 400);
  check('schedule with a bad time refused', (await call('POST', '/hw/a/r/schedules', { controller_id: c1.id, name: 'x', point_tag: 'LAMPS', at_time: '25:00' }, admin)).status === 400);
  check('schedule with bad days refused', (await call('POST', '/hw/a/r/schedules', { controller_id: c1.id, name: 'x', point_tag: 'LAMPS', at_time: '05:00', days: 'Mon,Xyz' }, admin)).status === 400);
  check('schedules: operator cannot edit', (await call('POST', '/hw/a/r/schedules', { controller_id: c1.id, name: 'x', point_tag: 'LAMPS', at_time: '05:00' }, op)).status === 403);
  const tr = (await call('GET', '/hw/acs/trend?controller_id=' + c1.id + '&hours=24', null, op)).body;
  check('greenhouse trend from measured readings', tr.basis === 'measured' && tr.rows.length > 5 && tr.points.some((p: any) => p.tag === 'TEMP'), tr.points);

  // ------------------------------------------------------------------ server console
  const st = (await call('GET', '/system/status', null, admin)).body;
  const hw = st.services.find((s: any) => s.key === 'hardware');
  check('hardware service running', hw && hw.status === 'running', hw);

  // drivers (roadmap R3): what each interface can do, Modbus reading and MQTT status; MQTT settings without the password
  const drv = await call('GET', '/hw/drivers', null, admin);
  const byIface: Record<string, any> = {};
  (drv.body.interfaces || []).forEach((x: any) => { byIface[x.interface] = x; });
  check('drivers: Modbus TCP and RTU have a driver, RS-485 on its own and LoRa say what is missing', drv.status === 200 &&
    byIface.modbus_tcp && byIface.modbus_tcp.driver === 'Modbus TCP' && byIface.modbus_rtu && /gateway/.test(byIface.modbus_rtu.driver) &&
    byIface.rs485 && byIface.rs485.missing && /gateway/.test(byIface.rs485.advice) && byIface.lora && byIface.lora.missing && drv.body.modbus_reading.running === true && drv.body.mqtt, drv.body);
  const mq = await call('GET', '/hw/mqtt', null, admin);
  check('MQTT settings are listed without the password', mq.status === 200 && 'hw.mqtt_url' in mq.body.settings && typeof mq.body.settings.password_set === 'boolean' &&
    !('hw.mqtt_password' in mq.body.settings), mq.body);
  let bad = await call('PUT', '/hw/mqtt', { 'hw.mqtt_url': 'http://broker' }, admin);
  check('a broker address that is not mqtt://host:port is refused', bad.status === 400 && /mqtt:\/\/host/.test(bad.body.error), bad.body);
  bad = await call('PUT', '/hw/mqtt', { 'hw.mqtt_url': 'mqtt://user:secret@broker:1883' }, admin);
  check('credentials inside the broker address are refused', bad.status === 400, bad.body);
  bad = await call('PUT', '/hw/mqtt', { 'hw.mqtt_broker_port': 70000 }, admin);
  check('a broker port outside 1 .. 65535 is refused', bad.status === 400, bad.body);
  bad = await call('PUT', '/hw/mqtt', { 'hw.mqtt_broker': '0' }, accountant);
  check('MQTT settings cannot be changed without the devices permission', bad.status === 403, bad.status);
  bad = await call('POST', '/hw/discover', { kind: 'bluetooth' }, admin);
  check('discovery: an unknown kind is refused', bad.status === 400 && /modbus_tcp, modbus_rtu or mqtt/.test(bad.body.error), bad.body);
  bad = await call('POST', '/hw/discover', { kind: 'modbus_tcp', hosts: '10.0.0.0/16' }, admin);
  check('discovery: more than 256 addresses are refused', bad.status === 400, bad.body);
  bad = await call('POST', '/hw/discover', { kind: 'mqtt' }, accountant);
  check('discovery needs the devices permission', bad.status === 403, bad.status);
  const disc = await call('POST', '/hw/discover', { kind: 'mqtt' }, admin);
  check('discovery on the MQTT broker answers (empty without a broker)', disc.status === 200 && Array.isArray(disc.body.found), disc.body);
  const regMeta = await call('GET', '/hw/d/meta', null, admin);
  const ifaceCol = regMeta.status === 200 ? JSON.stringify(regMeta.body).indexOf('"mqtt"') >= 0 : null;
  check('the device register offers the mqtt interface', ifaceCol === true, regMeta.status);

  // put ACS-04 back as it was, and acknowledge the alarms this test raised on purpose so they do not stay in the bell
  await call('POST', '/hw/acs/controllers/' + c4.id + '/profile', { profile: before.profile }, admin);
  const raisedHere = ((await call('GET', '/hw/acs/events?unacked=1&limit=500&controller_id=' + c4.id, null, admin)).body as any[]).filter((e) => e.id > lastEventBefore);
  for (const e of raisedHere) await call('POST', '/hw/acs/events/' + e.id + '/ack', {}, admin);
  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nAll hardware checks passed');
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
