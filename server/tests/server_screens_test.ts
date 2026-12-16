// Server console screens test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/server_screens_test.ts [port]
// Covers the data of the server console screens: the server dashboard (GET /api/system/overview) and the logs & audit
// overview (GET /api/system/logs) - their shape, permissions, filters, and that their figures agree with the other
// server pages (system status, hardware overview, ACS overview) and with each other. Read only.
import * as http from 'http';

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
interface Res<T = any> { status: number; body: T }

function call<T = any>(method: string, path: string, token?: string): Promise<Res<T>> {
  return new Promise((resolve) => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api' + path, method, headers: h }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        let j: any;
        try { j = JSON.parse(s); } catch (e) { j = null; }
        resolve({ status: res.statusCode || 0, body: j });
      });
    });
    req.on('error', () => resolve({ status: 0, body: null as any }));
    req.end();
  });
}
async function login(u: string): Promise<string> {
  return new Promise((resolve) => {
    const data = JSON.stringify({ username: u, password: '1234' });
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/auth/login', method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => { try { resolve(JSON.parse(s).token); } catch (e) { resolve(''); } });
    });
    req.on('error', () => resolve(''));
    req.write(data);
    req.end();
  });
}
let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  const extra = info !== undefined && !ok ? ' ' + (typeof info === 'string' ? info : JSON.stringify(info).slice(0, 400)) : '';
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + extra);
}
const sum = (xs: number[]): number => xs.reduce((a, x) => a + (Number(x) || 0), 0);
const isPct = (v: unknown): boolean => v === null || (typeof v === 'number' && v >= 0 && v <= 100);

const LEVELS = ['info', 'notice', 'warning', 'error', 'critical'];
const SOURCES = ['operation', 'access', 'device', 'acs'];
const SYSTEMS = ['ERP', 'MES', 'CPS', 'System'];
const APPS = ['erp', 'mes', 'cps', 'server', 'other'];

async function main(): Promise<void> {
  const admin = await login('admin');
  const accountant = await login('accountant');
  check('admin signs in', !!admin);
  check('accountant signs in', !!accountant);

  // ---- permissions
  for (const p of ['/system/overview', '/system/logs']) {
    check(p + ': 401 without sign-in', (await call('GET', p)).status === 401);
    check(p + ': 403 without the system menu (accountant)', (await call('GET', p, accountant)).status === 403);
  }

  // ---- overview
  const ov = await call('GET', '/system/overview', admin);
  check('overview: 200', ov.status === 200, ov.status);
  const o = ov.body || {};
  for (const k of ['time', 'mode', 'host', 'process', 'services', 'database', 'clients', 'devices', 'api', 'events', 'today']) check('overview: has ' + k, o[k] !== undefined);
  const host = o.host || {};
  check('overview: CPU, memory and disk are percentages', isPct(host.cpu_pct) && isPct(host.mem_pct) && (!host.disk || isPct(host.disk.used_pct)), host);
  check('overview: memory used is within the total', host.mem_used >= 0 && host.mem_used <= host.mem_total, host);
  check('overview: the port is the one the test talks to', Number(host.port) === PORT, host.port);
  check('overview: LAN addresses are IPv4 with a netmask', Array.isArray(host.lan) && host.lan.every((a: any) => /^\d+\.\d+\.\d+\.\d+$/.test(a.address) && a.netmask), host.lan);
  check('overview: process uptime is positive', o.process && o.process.uptime_s > 0, o.process);

  // services agree with /system/status
  const st = await call('GET', '/system/status', admin);
  check('status: 200', st.status === 200);
  const sKeys = ((st.body || {}).services || []).map((s: any) => s.key + ':' + s.status).join(',');
  const oKeys = (o.services || []).map((s: any) => s.key + ':' + s.status).join(',');
  check('overview: services are those of the status page', !!oKeys && oKeys === sKeys, { o: oKeys, s: sKeys });
  for (const k of ['api', 'ws', 'db', 'python', 'hardware', 'cps_jobs', 'backup']) check('overview: service ' + k + ' listed', (o.services || []).some((s: any) => s.key === k));
  check('overview: API, WebSocket and database are running', ['api', 'ws', 'db'].every((k) => (o.services || []).some((s: any) => s.key === k && s.status === 'running')));
  check('overview: the CPS scheduler runs (jobs started)', (o.services || []).some((s: any) => s.key === 'cps_jobs' && s.status === 'running'), o.services);

  // database
  const d = o.database || {};
  check('overview: database pool open within the limit', d.pool && d.pool.open <= d.pool.limit && d.pool.free <= d.pool.open, d.pool);
  check('overview: database size and tables agree with status', st.body && d.tables === st.body.database.tables && d.bytes > 0, { o: d.tables, s: st.body && st.body.database.tables });

  // clients: totals by app add up to the list
  const c = o.clients || {};
  check('overview: clients by app cover the known apps', APPS.every((a) => typeof (c.by_app || {})[a] === 'number'), c.by_app);
  check('overview: clients by app add up to the total', sum(APPS.map((a) => (c.by_app || {})[a])) === c.total, c);
  check('overview: client list has the total', Array.isArray(c.list) && c.list.length === c.total, c);

  // devices agree with the hardware and ACS overviews
  const hw = await call('GET', '/hw/overview', admin);
  check('hw overview: 200', hw.status === 200);
  const dv = o.devices || {};
  if (hw.body) {
    check('overview: devices total = hardware overview', dv.total === hw.body.total, { o: dv.total, hw: hw.body.total });
    check('overview: devices online = hardware overview', dv.online === hw.body.online, { o: dv.online, hw: hw.body.online });
    check('overview: devices offline = hardware overview', dv.offline === hw.body.offline, { o: dv.offline, hw: hw.body.offline });
  }
  check('overview: online + offline within the total', dv.online + dv.offline <= dv.total, dv);
  const acs = await call('GET', '/hw/acs/overview', admin);
  if (acs.status === 200 && acs.body) {
    const ctl = acs.body.controllers || [];
    check('overview: controllers = ACS overview', dv.controllers === ctl.length, { o: dv.controllers, acs: ctl.length });
    check('overview: controllers online = ACS overview', dv.controllers_online === ctl.filter((x: any) => x.comm_state === 'online').length, dv);
  }

  // API statistics
  const api = o.api || {};
  check('overview: API systems are ERP, MES, CPS, System', (api.systems || []).map((x: any) => x.system).join(',') === SYSTEMS.join(','), api.systems);
  const sysReq = sum((api.systems || []).map((x: any) => x.requests));
  check('overview: requests of the systems add up to the total', sysReq === api.requests, { sum: sysReq, total: api.requests });
  check('overview: server errors of the systems add up', sum((api.systems || []).map((x: any) => x.server_errors)) === api.server_errors, api);
  check('overview: methods add up to the requests of each system', (api.systems || []).every((x: any) => sum(Object.keys(x.methods || {}).map((m) => x.methods[m])) === x.requests), api.systems);
  check('overview: 30 minutes of requests per minute', Array.isArray(api.per_minute) && api.per_minute.length === 30
    && api.per_minute.every((m: any) => /^\d\d:\d\d$/.test(m.t) && SYSTEMS.every((k) => typeof m[k] === 'number')), api.per_minute && api.per_minute[0]);
  check('overview: per-minute counts within the total', sum((api.per_minute || []).map((m: any) => sum(SYSTEMS.map((k) => m[k])))) <= api.requests, api.requests);

  // events
  check('overview: at most 8 recent events, newest first', Array.isArray(o.events) && o.events.length <= 8
    && o.events.every((e: any, i: number) => i === 0 || o.events[i - 1].at >= e.at), o.events);
  check('overview: events have known source and level', (o.events || []).every((e: any) => SOURCES.indexOf(e.source) >= 0 && LEVELS.indexOf(e.level) >= 0 && e.message), o.events);
  check('overview: today counts are numbers', ['errors', 'warnings', 'info'].every((k) => typeof (o.today || {})[k] === 'number' && o.today[k] >= 0), o.today);

  // ---- logs
  const lg = await call('GET', '/system/logs?hours=24', admin);
  check('logs: 200', lg.status === 200, lg.status);
  const l = lg.body || {};
  check('logs: hours 24', l.hours === 24);
  check('logs: the four sources', (l.sources || []).map((s: any) => s.key).join(',') === SOURCES.join(','), l.sources);
  check('logs: total = sum of the sources', l.total === sum((l.sources || []).map((s: any) => s.records)), l);
  check('logs: the five levels', (l.levels || []).map((x: any) => x.level).join(',') === LEVELS.join(','), l.levels);
  check('logs: levels add up to the period', sum((l.levels || []).map((x: any) => x.records)) === l.in_period, l);
  check('logs: level shares add up to 100 %', l.in_period === 0 || Math.abs(sum((l.levels || []).map((x: any) => x.pct)) - 100) <= 0.6, l.levels);
  check('logs: period within all time', l.in_period <= l.total, l);
  check('logs: 24 hourly trend buckets', l.trend && l.trend.labels.length === 24 && l.trend.labels.every((x: string) => /^\d\d:00$/.test(x)), l.trend && l.trend.labels);
  check('logs: a trend series per source', l.trend && l.trend.series.length === 4 && l.trend.series.every((s: any) => s.values.length === 24));
  const trendSum = l.trend ? sum(l.trend.series.map((s: any) => sum(s.values))) : -1;
  check('logs: trend within the period', trendSum >= 0 && trendSum <= l.in_period, { trend: trendSum, period: l.in_period });
  check('logs: at most 100 records, newest first', Array.isArray(l.records) && l.records.length <= 100 && l.records.length === Math.min(100, l.in_period)
    && l.records.every((e: any, i: number) => i === 0 || l.records[i - 1].at >= e.at), l.records && l.records.length);
  check('logs: records have known source and level', (l.records || []).every((e: any) => SOURCES.indexOf(e.source) >= 0 && LEVELS.indexOf(e.level) >= 0), l.records && l.records[0]);
  check('logs: admin is among the users', (l.users || []).indexOf('admin') >= 0, l.users);
  check('logs: own sign-in is logged (access, admin)', (l.records || []).some((e: any) => e.source === 'access' && e.user === 'admin'));
  check('overview: today counts within the day', o.today && o.today.errors + o.today.warnings + o.today.info <= l.in_period + 20, { today: o.today, last24h: l.in_period });

  // periods
  const week = (await call('GET', '/system/logs?hours=168', admin)).body || {};
  check('logs: 7 days = 7 daily buckets', week.hours === 168 && week.trend && week.trend.labels.length === 7 && week.trend.labels.every((x: string) => /^\d\d-\d\d$/.test(x)), week.trend && week.trend.labels);
  check('logs: 7 days hold at least 24 hours', week.in_period >= l.in_period, { week: week.in_period, day: l.in_period });
  const month = (await call('GET', '/system/logs?hours=720', admin)).body || {};
  check('logs: 30 days = 30 daily buckets', month.hours === 720 && month.trend && month.trend.labels.length === 30);
  check('logs: 30 days hold at least 7 days', month.in_period >= week.in_period, { month: month.in_period, week: week.in_period });
  for (const bad of ['5', 'abc', '-24', '100000']) {
    const b = (await call('GET', '/system/logs?hours=' + bad, admin)).body || {};
    check('logs: hours=' + bad + ' falls back to 24', b.hours === 24, b.hours);
  }

  // filters
  for (const src of SOURCES) {
    const f = (await call('GET', '/system/logs?hours=720&source=' + src, admin)).body || {};
    check('logs: source ' + src + ' only', (f.records || []).every((e: any) => e.source === src), f.records && f.records[0]);
    const tr = f.trend ? f.trend.series.filter((s: any) => s.key !== src).every((s: any) => sum(s.values) === 0) : false;
    check('logs: source ' + src + ' trend has no other source', tr);
  }
  // the running server keeps logging (device watchdog, ACS): the level's count is read between two overviews and must lie
  // between their counts (equal when nothing was logged meanwhile)
  const levelCount = async (lev: string): Promise<number> => {
    const m = (await call('GET', '/system/logs?hours=720', admin)).body || {};
    return ((m.levels || []).find((x: any) => x.level === lev) || {}).records;
  };
  for (const lev of LEVELS) {
    const before = await levelCount(lev);
    const f = (await call('GET', '/system/logs?hours=720&level=' + lev, admin)).body || {};
    const after = await levelCount(lev);
    check('logs: level ' + lev + ' only', (f.records || []).every((e: any) => e.level === lev));
    check('logs: level ' + lev + ' count = the 30-day level count', f.in_period >= before && f.in_period <= after, { got: f.in_period, before, after });
  }
  const fu = (await call('GET', '/system/logs?hours=720&user=admin', admin)).body || {};
  check('logs: user admin only', (fu.records || []).length > 0 && fu.records.every((e: any) => e.user === 'admin'));
  const nobody = (await call('GET', '/system/logs?hours=720&user=' + encodeURIComponent("nobody' OR '1'='1"), admin)).body || {};
  check('logs: unknown user gives no records (no injection)', nobody.in_period === 0 && (nobody.records || []).length === 0, nobody.in_period);
  const junk = (await call('GET', '/system/logs?hours=720&level=bogus&source=bogus', admin)).body || {};
  check('logs: unknown level and source are ignored', junk.in_period === month.in_period || Math.abs(junk.in_period - month.in_period) <= 5, { junk: junk.in_period, month: month.in_period });

  console.log(fails ? '\n' + fails + ' check(s) failed' : '\nAll server screen checks passed');
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
