// Hardware service process (roadmap R3; server/backend/hardware/service.js and client.js), needs the running server:
// node server/tests/ts-run.js server/tests/hwprocess_test.ts [port]
// Checks that the device watchdog and the ACS control loop run in a process of their own, that commands go there and
// their events come back to WebSocket clients, and that a crashed service is started again while the API stays up and
// refuses hardware commands meanwhile (503). Changes nothing on the farm: the only command is a refused one.
/* eslint-disable @typescript-eslint/no-var-requires */
import * as http from 'http';
const WebSocket = require('ws');
/* eslint-enable @typescript-eslint/no-var-requires */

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
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + (info !== undefined && !ok ? ' ' + JSON.stringify(info).slice(0, 400) : ''));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function login(u: string): Promise<string> { return (await call('POST', '/auth/login', { username: u, password: '1234' })).body.token; }
function socket(token: string, channels: string[]): Promise<any> {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws?token=' + token);
    ws.messages = [];
    ws.on('message', (m: string) => ws.messages.push(JSON.parse(m)));
    ws.on('open', () => { ws.send(JSON.stringify({ type: 'subscribe', channels })); setTimeout(() => resolve(ws), 300); });
    ws.on('error', () => resolve(ws));
  });
}
async function waitFor<T>(fn: () => Promise<T | null> | T | null, ms: number, step = 200): Promise<T | null> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > until) return v || null;
    await sleep(step);
  }
}

async function main(): Promise<void> {
  const admin = await login('admin');
  const op = await login('acs_operator');
  const status = async () => (await call('GET', '/system/status', null, admin)).body;
  const hwOf = (s: any) => s.services.find((x: any) => x.key === 'hardware');
  const s0 = await status();
  const hw0 = hwOf(s0);
  if (!hw0 || !hw0.process || hw0.process.mode !== 'process') {
    console.log('SKIP the server runs the hardware in its own process only when started with the background jobs (not HW_PROCESS=0, HW_JOBS=0)');
    process.exit(0);
  }
  check('the hardware runs in a process of its own', hw0.process.pid && hw0.process.pid !== s0.process.pid && hw0.process.ready && hw0.status === 'running', hw0);
  const ov = (await call('GET', '/hw/acs/overview', null, op)).body;
  check('the control loop state comes from the service', ov.loop && ov.loop.running === true && ov.loop.ticks >= 0, ov.loop);
  const c4 = ov.controllers.find((c: any) => c.code === 'ACS-04') || ov.controllers[ov.controllers.length - 1];

  const ws = await socket(admin, ['acs.devices', 'system.alerts']);
  const refused = async () => call('POST', '/hw/acs/command', { controller_id: c4.id, tag: 'AIR_TEMP', action: 'set', value: 10 }, op);
  const r1 = await refused();
  check('a command goes to the service and its refusal comes back', r1.status === 409 && r1.body.command && r1.body.command.status === 'rejected', r1.body);
  const ev = await waitFor(() => ws.messages.find((m: any) => m.channel === 'acs.devices' && m.event === 'acs-command' && m.data.cmd_no === r1.body.command.cmd_no), 3000);
  check('its event reaches WebSocket clients of the server', !!ev, ws.messages.slice(-3));
  const nf = await call('POST', '/hw/acs/controllers/99999/mode', { mode: 'manual', reason: 'test' }, admin);
  check('an ACS refusal keeps its kind across the process boundary', nf.status === 404 && nf.body.refusal === 'not_found', nf.body);

  // a crash: the service is started again, the API stays up and refuses hardware commands meanwhile
  process.kill(hw0.process.pid);
  const down = await waitFor(async () => { const h = hwOf(await status()); return h && !h.process.ready ? h : null; }, 3000, 100);
  check('the console shows the service restarting', down && down.status === 'restarting', down);
  const r2 = await refused();
  check('hardware commands are refused with 503 meanwhile', r2.status === 503 && /hardware service/.test(r2.body.error), r2);
  check('the rest of the API answers', (await call('GET', '/hw/devices', null, admin)).status === 200);
  const alert = await waitFor(() => ws.messages.find((m: any) => m.channel === 'system.alerts' && m.event === 'hardware-service'), 3000);
  check('an alert says the service stopped', alert && alert.data.level === 'alarm', alert);
  const up = await waitFor(async () => { const h = hwOf(await status()); return h && h.process.ready && h.process.pid !== hw0.process.pid ? h : null; }, 30000, 500);
  check('it runs again in a new process, the restart counted', up && up.process.restarts === hw0.process.restarts + 1 && up.status !== 'restarting', up);
  const r3 = await refused();
  check('commands go through again', r3.status === 409 && r3.body.command && r3.body.command.status === 'rejected', r3.body);
  const loop = await waitFor(async () => { const o = (await call('GET', '/hw/acs/overview', null, op)).body; return o.loop && o.loop.running ? o.loop : null; }, 20000, 500);
  check('the control loop runs again', !!loop, loop);
  ws.close();

  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nAll hardware service checks passed');
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });

export {}; // a module of its own, so its names do not clash with the other tests
