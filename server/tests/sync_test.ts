// Offline field clients (SAD 8, roadmap R4; server/backend/core/sync.js, routes/sync.js), needs the running server:
// node server/tests/ts-run.js server/tests/sync_test.ts [port]
// A farmer's tablet is registered, pulls its work and pushes what was recorded offline: starting an order and reporting
// progress (with the time they were recorded), a repeat of the same operations (applied once only), operations the farm's
// rules refuse (bad quantity, progress after completion, too old, unknown kind), a pest report, a growth survey and an
// attendance record (first one wins), a device that is not registered, revoked or uses another device's operation ID, and
// the synchronisation log. It deletes its devices and observations at the end; the test order stays like the other MES tests'.
import * as http from 'http';
import * as crypto from 'crypto';

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
interface Res<T = any> { status: number; body: T }
function call<T = any>(method: string, path: string, body?: unknown, token?: string, headers?: Record<string, string>): Promise<Res<T>> {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const h: Record<string, string> = { 'Content-Type': 'application/json', ...(headers || {}) };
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
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + (info !== undefined && !ok ? ' ' + JSON.stringify(info).slice(0, 500) : ''));
}
async function login(u: string): Promise<{ token: string; id: number }> {
  const r = (await call('POST', '/auth/login', { username: u, password: '1234' })).body;
  return { token: r.token, id: r.user && r.user.id };
}
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const local = (d: Date) => ymd(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
const ago = (min: number) => new Date(Date.now() - min * 60000);
const days = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
function uuid(): string {
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const x = b.toString('hex');
  return x.slice(0, 8) + '-' + x.slice(8, 12) + '-' + x.slice(12, 16) + '-' + x.slice(16, 20) + '-' + x.slice(20);
}

async function main(): Promise<void> {
  const admin = await login('admin');
  const leader = await login('leader7');
  const division = await login('wheat_div');
  const farmer = await login('farmer7_1');
  const made = { pests: [] as number[], surveys: [] as number[], attendance: [] as number[] };

  // ---------------------------------------------------------------- device registration
  check('a device needs a name', (await call('POST', '/sync/devices', { name: 'x' }, farmer.token)).status === 400);
  const reg = await call('POST', '/sync/devices', { name: 'TST-SYNC tablet team 7', platform: 'test' }, farmer.token);
  check('a farmer registers the tablet and gets its key once', reg.status === 200 && /^[0-9a-f-]{36}$/.test(reg.body.device_id) && reg.body.key.length >= 40, reg.body);
  const dev = { 'X-Sync-Device': reg.body.device_id, 'X-Sync-Key': reg.body.key };
  const push = (ops: any[], token = farmer.token, h = dev) => call('POST', '/sync/push', { ops }, token, h);
  check('without a device: refused', (await call('GET', '/sync/pull', null, farmer.token)).status === 401);
  check('with a wrong key: refused', (await call('GET', '/sync/pull', null, farmer.token, { ...dev, 'X-Sync-Key': 'x'.repeat(48) })).status === 401);
  check('without a sign-in: refused', (await call('GET', '/sync/pull', null, undefined, dev)).status === 401);
  check('the device list is for the server console only', (await call('GET', '/sync/devices', null, farmer.token)).status === 403);
  const kinds = (await call('GET', '/sync/kinds', null, farmer.token)).body;
  check('the operation kinds with their conflict policy', ['order.progress', 'order.action', 'pest.report', 'growth.survey', 'attendance'].every((k) => kinds[k] && kinds[k].policy), kinds);

  // ---------------------------------------------------------------- an order for the farmer, released to the field
  const c = await call('POST', '/orders', { category: 'fruit', process: 'Sync test pruning ' + Date.now(), department_id: 7, order_date: days(1), planned_qty: 2, unit: 'ha',
    feature_code: 'ORCH', workers: [{ user_id: farmer.id, planned_hours: 8 }] }, leader.token);
  const o = c.body;
  await call('POST', '/orders/' + o.id + '/submit', {}, leader.token);
  await call('POST', '/orders/' + o.id + '/approve', { comment: 'ok' }, division.token);
  await call('POST', '/orders/' + o.id + '/schedule', {}, leader.token);
  const rel = await call('POST', '/orders/' + o.id + '/release', {}, leader.token);
  check('test order ready in the field', c.status === 200 && rel.body.status === 'ready', rel.body);
  // a second order, started online now (by the farmer at the office)
  const o2 = (await call('POST', '/orders', { category: 'fruit', process: 'Sync test thinning ' + Date.now(), department_id: 7, order_date: days(1), planned_qty: 2, unit: 'ha',
    feature_code: 'ORCH', workers: [{ user_id: farmer.id, planned_hours: 8 }] }, leader.token)).body;
  for (const [act, who] of [['submit', leader], ['approve', division], ['schedule', leader], ['release', leader], ['start', farmer]] as Array<[string, { token: string }]>) {
    await call('POST', '/orders/' + o2.id + '/' + act, act === 'approve' ? { comment: 'ok' } : {}, who.token);
  }

  // ---------------------------------------------------------------- pull
  const pull = (await call('GET', '/sync/pull', null, farmer.token, dev)).body;
  const mine = Array.isArray(pull.orders) && pull.orders.find((x: any) => x.id === o.id);
  check('pull: the farmer\'s order with the actions they may take', mine && mine.actions.indexOf('start') >= 0 && pull.user.id === farmer.id && pull.max_age_days > 0, pull.orders);
  check('pull: fields for the forms', Array.isArray(pull.fields) && pull.fields.length > 10);
  check('pull: only what the user may do (no attendance form for a farmer)', pull.attendance && pull.attendance.unavailable === 'not permitted', pull.attendance);

  // ---------------------------------------------------------------- offline work, pushed later
  const start = { op_id: uuid(), kind: 'order.action', recorded_at: ago(40).toISOString(), data: { order_id: o.id, action: 'start' } };
  const prog = { op_id: uuid(), kind: 'order.progress', recorded_at: ago(25).toISOString(), data: { order_id: o.id, qty: 0.8, hours: 3, notes: 'offline rows' } };
  const zero = { op_id: uuid(), kind: 'order.progress', recorded_at: ago(24).toISOString(), data: { order_id: o.id, qty: 0 } };
  const p1 = await push([start, prog, zero]);
  const r = p1.body.results || [];
  check('the operations are applied in order', p1.status === 200 && r[0].status === 'applied' && r[1].status === 'applied' && p1.body.applied === 2, p1.body);
  check('a refused operation is reported with the reason, the others still applied', r[2].status === 'rejected' && r[2].http_status === 400 && /quantity/i.test(r[2].error), r[2]);
  const od = (await call('GET', '/orders/' + o.id, null, leader.token)).body;
  const startedAt = new Date(od.actual_start.replace(' ', 'T')).getTime();
  check('the order started at the time it was recorded on the device, not at sync', Math.abs(startedAt - new Date(start.recorded_at).getTime()) < 2000, [od.actual_start, local(new Date(start.recorded_at))]);
  check('the progress carries its recorded time', od.progress.length === 1 && od.progress[0].qty === 0.8 &&
    Math.abs(new Date(od.progress[0].reported_at.replace(' ', 'T')).getTime() - new Date(prog.recorded_at).getTime()) < 2000, od.progress);

  const again = await push([start, prog]);
  check('sending the same operations again changes nothing and returns the stored answers', again.body.results.every((x: any) => x.duplicate && x.status === 'applied') &&
    (await call('GET', '/orders/' + o.id, null, leader.token)).body.progress.length === 1, again.body);

  const done = { op_id: uuid(), kind: 'order.action', recorded_at: ago(10).toISOString(), data: { order_id: o.id, action: 'complete', actual_qty: 2, comment: 'done offline' } };
  const late = { op_id: uuid(), kind: 'order.progress', recorded_at: ago(5).toISOString(), data: { order_id: o.id, qty: 0.2 } };
  // the team leader completes the order from their own tablet; the farmer's later progress then meets a completed order
  const reg3 = await call('POST', '/sync/devices', { name: 'TST-SYNC leader tablet' }, leader.token);
  const dev3 = { 'X-Sync-Device': reg3.body.device_id, 'X-Sync-Key': reg3.body.key };
  const fd = (await push([done], farmer.token)).body.results[0];
  check('a farmer may not complete an order, offline neither', fd.status === 'rejected' && fd.http_status === 409, fd);
  const done2 = Object.assign({}, done, { op_id: uuid() });
  const ld = (await push([done2], leader.token, dev3)).body.results[0];
  check('the completion the leader recorded offline is applied', ld.status === 'applied', ld);
  const p2 = await push([late]);
  check('conflict: progress after completion is refused by the order life cycle', p2.body.results[0].status === 'rejected' && p2.body.results[0].http_status === 409, p2.body.results[0]);
  const od2 = (await call('GET', '/orders/' + o.id, null, leader.token)).body;
  check('the order completed at the recorded time', od2.status === 'completed' && Math.abs(new Date(od2.actual_end.replace(' ', 'T')).getTime() - new Date(done2.recorded_at).getTime()) < 2000, od2.actual_end);

  // form checks
  const old = { op_id: uuid(), kind: 'order.progress', recorded_at: new Date(Date.now() - 30 * 86400000).toISOString(), data: { order_id: o.id, qty: 1 } };
  const future = { op_id: uuid(), kind: 'order.progress', recorded_at: new Date(Date.now() + 86400000).toISOString(), data: { order_id: o.id, qty: 1 } };
  const odd = { op_id: uuid(), kind: 'order.delete', recorded_at: ago(1).toISOString(), data: {} };
  const noId = { op_id: 'not-a-uuid', kind: 'order.progress', recorded_at: ago(1).toISOString(), data: { order_id: o.id, qty: 1 } };
  const p3 = (await push([old, future, odd, noId])).body.results;
  check('work recorded too long ago is refused (to be entered in the office)', p3[0].status === 'rejected' && /days ago/.test(p3[0].error), p3[0]);
  check('a time in the future is refused (device clock)', p3[1].status === 'rejected' && /future/.test(p3[1].error), p3[1]);
  check('an unknown kind is refused', p3[2].status === 'rejected' && /unknown kind/.test(p3[2].error), p3[2]);
  check('an operation without a UUID is refused', p3[3].status === 'rejected' && p3[3].op_id === 'not-a-uuid', p3[3]);
  check('at most 100 operations at a time', (await push(Array.from({ length: 101 }, () => odd))).status === 400);

  // observations as an agronomist / administrator on their own device
  const reg2 = await call('POST', '/sync/devices', { name: 'TST-SYNC office tablet' }, admin.token);
  const dev2 = { 'X-Sync-Device': reg2.body.device_id, 'X-Sync-Key': reg2.body.key };
  const pull2 = (await call('GET', '/sync/pull', null, admin.token, dev2)).body;
  check('pull: survey and attendance forms from the registers\' own definitions', pull2.survey.columns.some((x: any) => x.key === 'growth_stage') &&
    pull2.attendance.columns.some((x: any) => x.key === 'status') && pull2.attendance.options.employees.length > 0 && pull2.pest_catalog.length > 0, [pull2.survey, pull2.attendance && pull2.attendance.columns]);
  const field = pull2.fields.find((f: any) => f.crop === 'rice') || pull2.fields[0];
  const atts = (await call('GET', '/erp/hr/r/attendance?employee_id=1', null, admin.token)).body as any[];
  const taken = (atts || []).map((x: any) => String(x.work_date).slice(0, 10));
  const freeDay = [-2, -3, -4, -5, -6].map(days).find((d) => taken.indexOf(d) < 0) as string;
  const obs = [
    { op_id: uuid(), kind: 'pest.report', recorded_at: ago(30).toISOString(), data: { field_id: field.id, pest_name: pull2.pest_catalog[0].name, occurred_on: days(0), individuals: 12, location_desc: 'sync test' } },
    { op_id: uuid(), kind: 'growth.survey', recorded_at: ago(20).toISOString(), data: { field_id: field.id, survey_date: days(0), growth_stage: pull2.survey.columns.find((x: any) => x.key === 'growth_stage').options[0],
      leaf_number: 5, tiller_number: 3, plant_height: 20, spad: 35, notes: 'sync test' } },
    { op_id: uuid(), kind: 'attendance', recorded_at: ago(15).toISOString(), data: { employee_id: 1, work_date: freeDay, status: 'present', hours: 8 } },
    { op_id: uuid(), kind: 'attendance', recorded_at: ago(14).toISOString(), data: { employee_id: 1, work_date: freeDay, status: 'absent', hours: 0 } }
  ];
  const p4 = (await push(obs, admin.token, dev2)).body.results;
  if (p4[0].result && p4[0].result.id) made.pests.push(p4[0].result.id);
  if (p4[1].result && p4[1].result.id) made.surveys.push(p4[1].result.id);
  if (p4[2].result && p4[2].result.id) made.attendance.push(p4[2].result.id);
  check('a pest report recorded offline is applied', p4[0].status === 'applied' && p4[0].result.id > 0, p4[0]);
  check('a growth survey recorded offline is applied (history)', p4[1].status === 'applied' && p4[1].result.id > 0, p4[1]);
  check('attendance: the first record of the day is applied', p4[2].status === 'applied', p4[2]);
  check('attendance: a second one for the same day is refused for the office', p4[3].status === 'rejected' && p4[3].http_status === 409, p4[3]);
  check('an operation ID of another device is refused', (await push([start], admin.token, dev2)).body.results[0].error === 'This operation ID was sent by another device');
  check('an operation ID of another user on the same (shared) device is refused, without its stored answer', (await push([start], admin.token)).body.results[0].error === 'This operation ID was sent by another user');

  // ---------------------------------------------------------------- operations that did not finish cleanly
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const db: { query(sql: string, p?: unknown[]): Promise<any> } = require('../backend/core/db');
  const pestOp = () => ({ op_id: uuid(), kind: 'pest.report', recorded_at: ago(3).toISOString(),
    data: { field_id: field.id, pest_name: pull2.pest_catalog[0].name, occurred_on: days(0), individuals: 3, location_desc: 'sync test' } });
  const mark = (op: any, status: string, minutesAgo: number) => db.query('INSERT INTO sys_sync_ops (op_id, device_id, user_id, kind, target, recorded_at, received_at, status) ' +
    'VALUES (?, ?, ?, ?, NULL, NOW(), NOW(3) - INTERVAL ? MINUTE, ?)', [op.op_id, reg2.body.device_id, admin.id, op.kind, minutesAgo, status]);
  const failedOp = pestOp();
  await mark(failedOp, 'failed', 1);
  const both = await Promise.all([push([failedOp], admin.token, dev2), push([failedOp], admin.token, dev2)]);
  check('two pushes at once are both answered (no lock error)', both.every((x) => x.status === 200 && x.body.results), both.map((x) => [x.status, x.body]));
  const outcomes = both.map((x) => (x.body.results || [])[0] || {});
  outcomes.forEach((x: any) => { if (x.result && x.result.id && made.pests.indexOf(x.result.id) < 0) made.pests.push(x.result.id); });
  // the second answer is "still being applied", or, if the first had finished, the stored answer of that one application
  const firstApply = outcomes.filter((x: any) => x.status === 'applied' && !x.duplicate);
  const other = outcomes.find((x: any) => x !== firstApply[0]);
  check('a failed operation sent twice at once is applied once (the other answer: still being applied, or the same result)',
    firstApply.length === 1 && other && (other.status === 'pending' || (other.status === 'applied' && other.duplicate && other.result.id === firstApply[0].result.id)), outcomes);
  const stuck = pestOp();
  await mark(stuck, 'applying', 11);
  const st = (await push([stuck], admin.token, dev2)).body.results[0];
  check('an operation left half-way for over 10 minutes is settled as unknown, not applied again', st.status === 'unknown' && !st.result && /check in the office/.test(st.error), st);
  const fresh = pestOp();
  await mark(fresh, 'applying', 1);
  check('one being applied right now is still answered as pending', (await push([fresh], admin.token, dev2)).body.results[0].status === 'pending');
  await db.query("UPDATE sys_sync_ops SET status = 'unknown' WHERE op_id = ?", [fresh.op_id]);

  // a report recorded before the order started (another person started it later online) is not dated before the start
  const early = { op_id: uuid(), kind: 'order.progress', recorded_at: ago(45).toISOString(), data: { order_id: o2.id, qty: 0.1 } };
  const ep = (await push([early], farmer.token)).body.results[0];
  const od3 = (await call('GET', '/orders/' + o2.id, null, leader.token)).body;
  const startMs = new Date(od3.actual_start.replace(' ', 'T')).getTime();
  check('progress recorded before the order\'s start is dated at the start, not before it', ep.status === 'applied' &&
    od3.progress.length === 1 && new Date(od3.progress[0].reported_at.replace(' ', 'T')).getTime() === startMs, { ep, start: od3.actual_start, progress: od3.progress });

  // ---------------------------------------------------------------- log, audit and withdrawal
  const log = (await call('GET', '/sync/ops?device_id=' + reg.body.device_id, null, admin.token)).body as any[];
  check('the synchronisation log has each operation once, with its user and recorded time', log.filter((x) => x.op_id === start.op_id).length === 1 &&
    log.find((x) => x.op_id === prog.op_id).user_id === farmer.id && log.find((x) => x.op_id === prog.op_id).recorded_at === local(new Date(prog.recorded_at)), log.slice(0, 3));
  const devices = (await call('GET', '/sync/devices', null, admin.token)).body as any[];
  check('the device list shows the last sync and refused operations', devices.some((d) => d.id === reg.body.device_id && d.last_sync_at && d.rejected >= 5), devices.slice(0, 2));
  check('a device can be withdrawn', (await call('POST', '/sync/devices/' + reg.body.device_id + '/revoke', {}, admin.token)).status === 200);
  const after = await push([late]);
  check('a withdrawn device cannot synchronise', after.status === 403 && /withdrawn/.test(after.body.error), after.body);

  const closed = await call('POST', '/orders/' + o2.id + '/complete', { actual_qty: 2, comment: 'sync test order' }, leader.token);
  check('the second test order is completed again (not left running)', closed.status === 200 && closed.body.status === 'completed', closed.body);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const cleanup = require('./cleanup');
  check('test devices and observations removed', (await cleanup.syncTest(made)) >= 3);
  check('test orders removed with their records', (await cleanup.testOrders()) > 0);
  cleanup.end();
  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nAll offline sync checks passed');
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });

export {}; // a module of its own, so its names do not clash with the other tests
