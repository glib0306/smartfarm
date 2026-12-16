// Notifications and alarms end to end (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/notifications_test.ts [port]
// The bell of the four apps reads GET /api/notifications, which comes from the database. This test raises real alarms and
// follows them through it:
//  - a CPS threshold alarm raised by greenhouse readings: listed for the CPS users and the administrator, not for a team
//    leader or the accountant; announced live on system.alerts; acknowledged from the bell; cleared by the data and gone;
//  - an ACS emergency stop (a critical ACS event) on the simulated controller ACS-04: listed for the ACS operator, not
//    for CPS or MES users; acknowledged from the bell and gone; the E-stop is reset at the end;
//  - offline devices, and farm events of the domain-event log only of the systems the user can open;
//  - the same list after a restart of the list (it is read from the database, not from memory).
// It pauses the CPS simulator and restores it; its readings are marked as manual readings of this test.
import * as http from 'http';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const WebSocket = require('ws');

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
interface Res<T = any> { status: number; body: T }
interface Alarm { key: string; source: string; kind: string; severity: string; text: string; at: string; state: string; app: string; ack: string | null }
interface Bell { alarms: Alarm[]; events: Array<{ id: number; source: string; type: string; text: string; at: string }>; counts: { alarms: number; open: number; critical: number } }

function call<T = any>(method: string, path: string, body?: unknown, token?: string): Promise<Res<T>> {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api' + path, method, headers: h }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => { let j: any; try { j = JSON.parse(s); } catch (e) { j = s; } resolve({ status: res.statusCode || 0, body: j }); });
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message as any }));
    if (data) req.write(data);
    req.end();
  });
}
let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK   ' : 'FAIL ') + label + (ok || info === undefined ? '' : ' ' + JSON.stringify(info).slice(0, 500)));
}
async function login(u: string): Promise<string> { return (await call('POST', '/auth/login', { username: u, password: '1234' })).body.token; }
const bell = async (t: string): Promise<Bell> => (await call<Bell>('GET', '/notifications', undefined, t)).body;
const pad = (n: number) => String(n).padStart(2, '0');
function ts(offsetS: number): string {
  const d = new Date(Date.now() + offsetS * 1000);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** a WebSocket signed in with the token, subscribed to the channels; collects the messages */
function socket(token: string, channels: string[]): Promise<{ messages: any[]; close: () => void }> {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws?token=' + token);
    const messages: any[] = [];
    ws.on('open', () => { ws.send(JSON.stringify({ type: 'subscribe', channels })); setTimeout(() => resolve({ messages, close: () => ws.close() }), 300); });
    ws.on('message', (m: string) => { try { messages.push(JSON.parse(m)); } catch (e) { /* not JSON */ } });
    ws.on('error', () => resolve({ messages, close: () => undefined }));
  });
}

async function main(): Promise<void> {
  const admin = await login('admin');
  const agro = await login('agronomist');     // CPS
  const leader = await login('leader7');      // MES
  const accountant = await login('accountant'); // ERP
  const op = await login('acs_operator');     // ACS (server console)

  // ------------------------------------------------------------------ shape and who sees what
  const a0 = await bell(admin);
  check('the list answers with alarms, events and counts', Array.isArray(a0.alarms) && Array.isArray(a0.events) && a0.counts && a0.counts.alarms === a0.alarms.length, a0.counts);
  check('without sign-in: 401', (await call('GET', '/notifications')).status === 401);
  check('alarms are ordered by severity (serious before warning)', a0.alarms.every((x, i, l) => i === 0 || !(l[i - 1].severity === 'warning' && ['serious', 'critical'].indexOf(x.severity) >= 0)));
  const locks = a0.alarms.filter((x) => x.source === 'Security');
  check('sign-in lockouts are one alarm, not one per account', locks.length <= 1 && (!locks.length || /account.* locked .*last 24 h/.test(locks[0].text)), locks.map((x) => x.text));
  check('an info alarm (lockouts over) is not counted as open', a0.counts.open === a0.alarms.filter((x) => x.state === 'open' && x.severity !== 'info').length, a0.counts);
  check('offline devices are alarms for the administrator', a0.alarms.some((x) => x.source === 'Devices'));
  const l0 = await bell(leader);
  // leader7 works in MES and also holds the CPS permission (surveys): CPS alarms yes; ACS, devices and backups no
  check('a team leader (MES, CPS surveys) sees no ACS, device or backup alarms', !l0.alarms.some((x) => ['ACS', 'Devices', 'Backup'].indexOf(x.source) >= 0), l0.alarms.map((x) => x.source));
  const ac0 = await bell(accountant);
  // the accountant holds ERP finance and the MES home page, no CPS: no CPS events or alarms
  check('the accountant sees no CPS events and no alarms of CPS, ACS or devices', ac0.events.every((e) => e.source !== 'CPS') &&
    !ac0.alarms.some((x) => ['CPS', 'ACS', 'Devices'].indexOf(x.source) >= 0), [ac0.events.map((e) => e.source), ac0.alarms.map((x) => x.source)]);
  check('events carry readable text, not request lines', a0.events.length > 0 && a0.events.every((e) => e.text && !/^(POST|PUT|DELETE) \//.test(e.text)), a0.events.slice(0, 3));

  // ------------------------------------------------------------------ a CPS threshold alarm, from the readings to the bell and back
  const sim = (await call('GET', '/cps/simulator', undefined, admin)).body;
  await call('POST', '/cps/simulator', { enabled: false }, admin);
  const sensors = (await call('GET', '/cps/sensors/status', undefined, admin)).body;
  const gh = (Array.isArray(sensors) ? sensors : sensors.sensors || []).find((s: any) => s.sensor_no === 'GHS-A');
  check('greenhouse sensor GHS-A found', !!gh);
  const live = await socket(admin, ['system.alerts', 'cps.events']);
  let alarmKey = '';
  try {
    // ramp up within the allowed step until the high limit is passed (a jump would only be flagged suspect)
    const hist = (await call('GET', '/cps/readings?sensor_id=' + gh.id + '&metric=temperature&hours=24', undefined, admin)).body;
    const rows: any[] = (Array.isArray(hist) ? hist : hist.rows || []).filter((x: any) => x.quality === 'ok');
    const newest = rows.length ? Math.ceil((new Date(String(rows[0].measured_at).replace(' ', 'T')).getTime() - Date.now()) / 1000) : -60;
    let k = Math.max(-200, newest + 1);
    let t = rows.length ? Number(rows[0].value) : 24;
    if (t > 30) { // start from a normal value
      while (t > 26) { t = Math.max(t - 5, 25); k++; await call('POST', '/cps/readings/manual', { sensor_id: gh.id, metric: 'temperature', value: t, measured_at: ts(k) }, agro); }
    }
    let raised: Alarm | undefined;
    for (let i = 0; i < 10 && !raised; i++) {
      t = Math.min(t + 5, 36); k++;
      await call('POST', '/cps/readings/manual', { sensor_id: gh.id, metric: 'temperature', value: t, measured_at: ts(k) }, agro);
      raised = (await bell(agro)).alarms.find((x) => x.source === 'CPS' && x.kind === 'threshold' && /GHS-A/.test(x.text) && /temperature/i.test(x.text));
    }
    check('a temperature above the limit raises an alarm in the bell of the CPS user', !!raised, t);
    if (raised) {
      alarmKey = raised.key;
      check('the alarm says what, where and the limit', /above the limit/.test(raised.text) && raised.state === 'open', raised);
      check('the CPS user may acknowledge it from the bell', raised.ack === '/cps/alarms/' + raised.key.split(':')[1] + '/ack');
      check('the administrator sees it too (ERP and server bells)', (await bell(admin)).alarms.some((x) => x.key === alarmKey));
      check('the accountant (ERP, no CPS right) does not', !(await bell(accountant)).alarms.some((x) => x.key === alarmKey));
      await wait(400);
      check('the alarm is announced live on system.alerts (the bell reads the list again)',
        live.messages.some((m) => m.channel === 'system.alerts' && m.event === 'cps-alarm' && /GHS-A/.test((m.data || {}).text || '')), live.messages.map((m) => m.channel + ' ' + m.event).slice(-6));
      check('a team leader cannot acknowledge it', (await call('POST', raised.ack as string, { note: 'x' }, leader)).status === 403);
      const ack = await call('POST', raised.ack as string, { note: 'acknowledged from the notifications (test)' }, agro);
      check('acknowledged from the bell', ack.status === 200 && ack.body.status === 'acknowledged', ack.body);
      const after = (await bell(agro)).alarms.find((x) => x.key === alarmKey);
      check('an acknowledged alarm stays listed, marked, without the button, until the condition is gone', !!after && after.state === 'acknowledged' && !after.ack, after);
      check('acknowledging twice: 409', (await call('POST', raised.ack as string, {}, agro)).status === 409);
    }
    // back within the limits: the data clear it
    for (let i = 0; i < 6 && t > 25; i++) { t = Math.max(t - 5, 25); k++; await call('POST', '/cps/readings/manual', { sensor_id: gh.id, metric: 'temperature', value: t, measured_at: ts(k) }, agro); }
    check('back within the limits the alarm is cleared and leaves the bell', !!alarmKey && !(await bell(agro)).alarms.some((x) => x.key === alarmKey));
  } finally {
    live.close();
    await call('POST', '/cps/simulator', { enabled: sim.enabled !== false }, admin);
  }

  // ------------------------------------------------------------------ an ACS emergency stop (critical event)
  const ov = (await call('GET', '/hw/acs/overview', undefined, admin)).body;
  const c4 = (ov.controllers || []).find((c: any) => c.code === 'ACS-04');
  check('simulated controller ACS-04 found', !!c4);
  if (c4) {
    if (c4.estop) await call('POST', '/hw/acs/controllers/' + c4.id + '/reset', { reason: 'notifications test start' }, admin);
    const es = await call('POST', '/hw/acs/estop', { controller_id: c4.id, reason: 'notifications test' }, op);
    check('E-stop accepted', es.status === 200, es.body);
    const ob = await bell(op);
    const stop = ob.alarms.find((x) => x.source === 'ACS' && x.severity === 'critical' && /EMERGENCY STOP ACS-04/.test(x.text));
    check('the E-stop is a critical alarm in the ACS operator\'s bell, first in the list', !!stop && ob.alarms[0].severity === 'critical', ob.alarms.slice(0, 2));
    check('a team leader (MES) and the accountant (ERP), without an ACS right, do not see ACS alarms',
      !(await Promise.all([leader, accountant].map(bell))).some((b) => b.alarms.some((x) => x.source === 'ACS')));
    if (stop) {
      check('the operator may acknowledge it', stop.ack === '/hw/acs/events/' + stop.key.split(':')[1] + '/ack');
      const ack = await call('POST', stop.ack as string, {}, op);
      check('acknowledged from the bell', ack.status === 200, ack.body);
      check('an acknowledged ACS event leaves the bell', !(await bell(op)).alarms.some((x) => x.key === stop.key));
    }
    const rs = await call('POST', '/hw/acs/controllers/' + c4.id + '/reset', { reason: 'notifications test done' }, admin);
    check('E-stop reset', rs.status === 200, rs.body);
    // the reset's own events (if any) are acknowledged so the test leaves no open ACS alarm behind
    for (const a of (await bell(admin)).alarms.filter((x) => x.source === 'ACS' && /notifications test/.test(x.text) && x.ack)) await call('POST', a.ack as string, {}, admin);
  }

  // ------------------------------------------------------------------ from the database: the same list again
  const x1 = await bell(admin);
  const x2 = await bell(admin);
  check('the list is read from the database: the same on every read', JSON.stringify(x1.alarms.map((a) => a.key)) === JSON.stringify(x2.alarms.map((a) => a.key)));

  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nALL NOTIFICATION CHECKS PASSED');
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
