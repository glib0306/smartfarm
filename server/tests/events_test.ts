// Internal domain events (server/backend/core/events.js): node server/tests/ts-run.js server/tests/events_test.ts
// Works on the farm database without a server, with event types of its own (platform.test.*) that it deletes at the end.
// Checks the outbox in the emitter's transaction, rollback, the after-commit delivery (once only, retry, giving up),
// the subscribers ERP has for the MES events, and that MES code no longer calls ERP code.
/* eslint-disable @typescript-eslint/no-var-requires */
const fs = require('fs');
const path = require('path');
type Q = (sql: string, p?: unknown[]) => Promise<any>;
interface Ev { id: number; type: string; payload: any; user_id: number | null; ref_id: number | null }
const db: { query: Q; transaction<T>(fn: (q: Q) => Promise<T>): Promise<T>; pool: { end(cb: () => void): void } } = require('../backend/core/db');
const events: {
  on(t: string, n: string, fn: (q: Q, e: Ev) => unknown): void; after(t: string, n: string, fn: (e: Ev) => unknown): void;
  emit(q: Q, t: string, p: unknown, m?: { ref_id?: number; user_id?: number }): Promise<{ id: number; results: unknown[] }>;
  warnings(r: { results: unknown[] }): string[]; dispatch(): Promise<number>; status(): Promise<any>; MAX_TRIES: number; live(fn: (e: Ev) => void): void;
} = require('../backend/core/events');
/* eslint-enable @typescript-eslint/no-var-requires */

let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK   ' : 'FAIL ') + label + (ok || info === undefined ? '' : ' ' + JSON.stringify(info).slice(0, 400)));
}
async function rejects(fn: () => unknown): Promise<string | null> {
  try { await fn(); return null; } catch (e) { return (e as Error).message; }
}
const count = async (type: string): Promise<number> => Number((await db.query('SELECT COUNT(*) AS n FROM sys_events WHERE type = ?', [type]))[0].n);

(async () => {
  try {
    await db.query("DELETE FROM sys_events WHERE type LIKE 'platform.test.%'");
    // naming
    check('a bad event type is refused', /bad event type/.test(String(await rejects(() => events.on('Test', 'platform.x', () => undefined)))));
    check('an unknown module is refused', /bad event type/.test(String(await rejects(() => events.on('farm.test.ping', 'platform.x', () => undefined)))));
    check('a subscriber needs a name', /needs a name/.test(String(await rejects(() => events.on('platform.test.ping', '', () => undefined)))));

    // transactional subscribers
    const seen: number[] = [];
    events.on('platform.test.ping', 'platform.test-one', (q, e) => { seen.push(e.id); return ['first warning']; });
    events.on('platform.test.ping', 'platform.test-two', async (q, e) => {
      const r = await q('SELECT COUNT(*) AS n FROM sys_events WHERE id = ?', [e.id]);
      return Number(r[0].n) === 1 ? ['second sees the event in its transaction'] : ['second does not see it'];
    });
    check('the same subscriber cannot subscribe twice', /already subscribes/.test(String(await rejects(() => events.on('platform.test.ping', 'platform.test-one', () => undefined)))));
    const res = await db.transaction((q) => events.emit(q, 'platform.test.ping', { n: 1 }, { ref_id: 7 }));
    const row = (await db.query('SELECT * FROM sys_events WHERE id = ?', [res.id]))[0];
    check('the event is recorded in the outbox with its source and reference', row && row.source === 'platform' && row.ref_id === 7 && JSON.parse(row.payload).n === 1, row);
    check('transactional subscribers run in order inside the transaction', seen[0] === res.id &&
      JSON.stringify(events.warnings(res)) === JSON.stringify(['first warning', 'second sees the event in its transaction']), res);

    events.on('platform.test.fail', 'platform.test-thrower', async (q) => {
      await q("INSERT INTO sys_settings (setting_key, setting_value, description) VALUES ('test.events_rollback', '1', 'events test')");
      throw new Error('subscriber refuses');
    });
    const msg = await rejects(() => db.transaction((q) => events.emit(q, 'platform.test.fail', {})));
    const kept = await db.query("SELECT * FROM sys_settings WHERE setting_key = 'test.events_rollback'");
    check('a subscriber that throws rolls back the change, the event and its own writes', msg === 'subscriber refuses' &&
      (await count('platform.test.fail')) === 0 && kept.length === 0, { msg, kept });

    // after-commit subscribers
    const got: number[] = [];
    let failTimes = 1;
    events.after('platform.test.later', 'platform.test-after', (e) => { got.push(e.id); });
    events.after('platform.test.later', 'platform.test-flaky', () => { if (failTimes-- > 0) throw new Error('not yet'); });
    const rolled = await rejects(() => db.transaction(async (q) => { await events.emit(q, 'platform.test.later', { x: 1 }); throw new Error('abort'); }));
    const a = await db.transaction((q) => events.emit(q, 'platform.test.later', { x: 2 }));
    await events.dispatch();
    check('an after-commit subscriber gets a committed event, not a rolled-back one', rolled === 'abort' && got.length === 1 && got[0] === a.id, got);
    await events.dispatch();
    check('it is delivered once only', got.length === 1, got);
    let d = await db.query("SELECT subscriber, attempts, delivered_at, last_error FROM sys_event_deliveries WHERE event_id = ? ORDER BY subscriber", [a.id]);
    const flaky = d.find((x: any) => x.subscriber === 'platform.test-flaky');
    check('a failed delivery is recorded with its error and not yet retried', flaky && flaky.attempts === 1 && !flaky.delivered_at && flaky.last_error === 'not yet', d);
    await db.query("UPDATE sys_event_deliveries SET next_at = NOW() - INTERVAL 1 SECOND WHERE event_id = ?", [a.id]);
    await events.dispatch();
    d = await db.query("SELECT subscriber, attempts, delivered_at FROM sys_event_deliveries WHERE event_id = ? AND subscriber = 'platform.test-flaky'", [a.id]);
    check('it is retried after the back-off and then delivered', d[0] && d[0].attempts === 2 && d[0].delivered_at, d);

    events.after('platform.test.dead', 'platform.test-dead', () => { throw new Error('always'); });
    const dead = await events.emit(db.query, 'platform.test.dead', {});
    for (let i = 0; i < events.MAX_TRIES + 1; i++) {
      await db.query("UPDATE sys_event_deliveries SET next_at = NOW() - INTERVAL 1 SECOND WHERE event_id = ?", [dead.id]);
      await events.dispatch();
    }
    d = await db.query('SELECT attempts, delivered_at FROM sys_event_deliveries WHERE event_id = ?', [dead.id]);
    const st = await events.status();
    check('after ' + events.MAX_TRIES + ' tries the delivery is given up and listed', d[0] && d[0].attempts === events.MAX_TRIES && !d[0].delivered_at &&
      st.given_up.some((g: any) => g.event_id === dead.id), { d, given_up: st.given_up });
    check('the status lists the subscribers with their mode', st.subscribers.some((s: any) => s.name === 'platform.test-after' && s.mode === 'after commit') &&
      st.subscribers.some((s: any) => s.name === 'platform.test-one' && s.mode === 'transaction'));

    // the ERP subscribers for MES events
    require('../backend/erp/events');
    const st2 = await events.status();
    const subs = st2.subscribers.map((s: any) => s.type + ' ' + s.name);
    check('ERP subscribes to the MES order, plan and actuals events', ['mes.order.completed erp.order-actuals', 'mes.plan.submitted erp.plan-history',
      'mes.actuals.reported erp.plan-history', 'mes.actuals.reported erp.notify'].every((s) => subs.indexOf(s) >= 0), subs);
    const plan = (await db.query('SELECT id, version, status FROM pl_plans ORDER BY id LIMIT 1'))[0];
    const user = (await db.query("SELECT id FROM users WHERE username = 'admin'"))[0];
    if (plan && user) {
      let hist: any[] = [];
      await rejects(() => db.transaction(async (q) => {
        await events.emit(q, 'mes.plan.submitted', { erp_plan_id: plan.id, variant: 'Test variant' }, { user_id: user.id });
        hist = await q("SELECT * FROM pl_plan_history WHERE plan_id = ? AND action = 'mes_submitted' AND comment LIKE '%Test variant%'", [plan.id]);
        throw new Error('roll back the test');
      }));
      check('mes.plan.submitted is noted in the ERP plan history (rolled back here)', hist.length === 1 && hist[0].version === plan.version && hist[0].user_id === user.id, hist);
      await rejects(() => db.transaction(async (q) => {
        await events.emit(q, 'mes.actuals.reported', { erp_plan_id: plan.id, from: '2026-01-01', to: '2026-01-31', kpi: { actual_ha: 5, planned_ha: 10, fulfilment_pct: 50, completed: 3 } },
          { user_id: user.id, ref_id: 1 });
        hist = await q("SELECT * FROM pl_plan_history WHERE plan_id = ? AND action = 'mes_actuals' AND comment LIKE 'MES actual results 2026-01-01 .. 2026-01-31: 5 of 10 ha (50 %), 3 orders completed'", [plan.id]);
        throw new Error('roll back the test');
      }));
      check('mes.actuals.reported is noted in the ERP plan history with its figures (rolled back here)', hist.length === 1 && hist[0].to_status === plan.status, hist);
    } else console.log('SKIP no ERP plan or admin user in this database');

    // live watchers and the WebSocket bridge (core/eventsLive.js)
    const liveSeen: string[] = [];
    events.live((e) => { if (/^platform\.test\.live/.test(e.type)) liveSeen.push(e.type + ':' + (e.payload && e.payload.n)); });
    let midTx = -1;
    await db.transaction(async (q) => { await events.emit(q, 'platform.test.live', { n: 1 }); midTx = liveSeen.length; });
    await rejects(() => db.transaction(async (q) => { await events.emit(q, 'platform.test.live', { n: 2 }); throw new Error('abort'); }));
    await events.emit(db.query, 'platform.test.live', { n: 3 });
    check('a live watcher sees an event once, after its commit, and never a rolled-back one', midTx === 0 &&
      JSON.stringify(liveSeen) === JSON.stringify(['platform.test.live:1', 'platform.test.live:3']), { midTx, liveSeen });
    const bridge: { start(): void; route(t: string): { channel: string; event: string } } = require('../backend/core/eventsLive');
    const r1 = bridge.route('mes.order.progress');
    const r2 = bridge.route('erp.work_order.done');
    const r3 = bridge.route('hardware.device.found');
    check('bus types map to the module channel and the names the screens use', r1.channel === 'mes.events' && r1.event === 'order-progress' &&
      r2.channel === 'erp.events' && r2.event === 'work-order-done' && r3.channel === 'acs.devices', [r1, r2, r3]);
    const realtime: { recentEvents(ch?: string[], n?: number): any[] } = require('../backend/realtime');
    bridge.start();
    bridge.start(); // a second start does not publish twice
    const sent = await events.emit(db.query, 'platform.test.live_ws', { n: 4, text: 'live test' });
    const out = realtime.recentEvents(['system.alerts'], 100).filter((m) => m.data && m.data.event_id === sent.id);
    check('a committed event goes out once on its WebSocket channel with its id and type', out.length === 1 && out[0].event === 'test-live-ws' &&
      out[0].data.type === 'platform.test.live_ws' && out[0].data.text === 'live test', out);
    let ws2: any[] = [];
    await rejects(() => db.transaction(async (q) => {
      const ev = await events.emit(q, 'platform.test.live_ws', { n: 5 });
      ws2 = realtime.recentEvents(undefined, 100).filter((m) => m.data && m.data.event_id === ev.id);
      throw new Error('abort');
    }));
    check('nothing goes out for an event before its commit or after a rollback', ws2.length === 0 &&
      !realtime.recentEvents(undefined, 100).some((m) => m.data && m.data.n === 5 && m.data.type === 'platform.test.live_ws'));
    require('../backend/mes/events');
    const st3 = await events.status();
    check('MES subscribes to decided CPS recommendations', st3.subscribers.some((s: any) => s.type === 'cps.recommendation.decided' && s.name === 'mes.recommendation-notice'));

    // business events of ERP, MES and CPS reach the screens through the bus, not by publishing on the channels directly
    const backend = path.join(__dirname, '..', 'backend');
    const direct: string[] = [];
    ['erp/routes', 'mes/routes', 'mes/lib', 'cps/routes', 'cps/lib'].forEach((d) => {
      fs.readdirSync(path.join(backend, d)).filter((f: string) => /\.js$/.test(f)).forEach((f: string) => {
        const src: string = fs.readFileSync(path.join(backend, d, f), 'utf8');
        const re = /realtime\.publish\('(erp|mes|cps)\.events',\s*'([^']+)'/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(src))) if (m[2] !== 'register-changed' && !(d === 'cps/lib' && /^(alarm|alarm-cleared|readings)$/.test(m[2]))) direct.push(d + '/' + f + ' ' + m[2]);
      });
    });
    check('ERP, MES and CPS business events are emitted on the bus (only register refreshes and CPS telemetry publish directly)', direct.length === 0, direct);

    // MES no longer calls ERP code or writes ERP plan history
    const mesDir = path.join(__dirname, '..', 'backend', 'mes');
    const mesFiles: string[] = [];
    (function walk(dir: string): void { fs.readdirSync(dir).forEach((f: string) => { const p = path.join(dir, f); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.js$/.test(f)) mesFiles.push(p); }); })(mesDir);
    const calls = mesFiles.filter((f) => /require\('\.\.\/\.\.\/erp\/lib\/erpHooks'\)|pl_plan_history/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.basename(f));
    check('MES code neither requires erpHooks nor writes the ERP plan history', calls.length === 0, calls);
  } finally {
    await db.query("DELETE FROM sys_events WHERE type LIKE 'platform.test.%'");
    await db.query("DELETE FROM sys_settings WHERE setting_key = 'test.events_rollback'");
    db.pool.end(() => undefined);
  }
  console.log(fails ? '\n' + fails + ' FAILED' : '\nall event checks passed');
  process.exitCode = fails ? 1 : 0;
})();

export {}; // a module of its own, so its names do not clash with the other tests
