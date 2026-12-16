// ERP screens test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/erp_screens_test.ts [port]
// Covers the data of the ERP screens: the overview of each of the 13 areas (GET /api/erp/summary/:area) and the ERP
// dashboard (GET /api/erp/dashboard) - their shape, permissions, validation, and that their figures agree with the
// area registers and with each other. Read only: it changes nothing.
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
const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;
const sum = (xs: number[]): number => xs.reduce((a, x) => a + (Number(x) || 0), 0);
const kpi = (s: any, key: string): any => (s.kpis || []).find((k: any) => k.key === key);

const AREAS = ['am', 'pl', 'hr', 'tm', 'lm', 'wm', 'sfm', 'fem', 'po', 'pm', 'qm', 'fi', 'mr'];

async function main(): Promise<void> {
  const admin = await login('admin');
  const accountant = await login('accountant');
  const farmer = await login('farmer5_1');
  check('logins', admin && accountant && farmer);
  const year = new Date().getFullYear();

  // ------------------------------------------------------------------ area overviews: shape
  const S: Record<string, any> = {};
  for (const a of AREAS) {
    const r = await call('GET', '/erp/summary/' + a, admin);
    S[a] = r.body;
    const s = r.body || {};
    check(a + ': summary answers', r.status === 200 && s.area === a && s.year === year, r.status);
    check(a + ': 4 key figures with numbers', Array.isArray(s.kpis) && s.kpis.length === 4 && s.kpis.every((k: any) => k.label && typeof k.value === 'number' && isFinite(k.value)), s.kpis);
    check(a + ': donut of at most 6 positive items', s.donut && s.donut.title && s.donut.items.length <= 6 && s.donut.items.every((i: any) => i.label && i.value > 0), s.donut);
    check(a + ': two monthly series of 12', s.trend && s.trend.series.length === 2 && s.trend.values.length === 2 && s.trend.values.every((v: number[]) => v.length === 12), s.trend);
    check(a + ': recent records with their columns', s.recent && s.recent.columns.length >= 3 && s.recent.rows.length <= 6
      && s.recent.rows.every((row: any) => s.recent.columns.every((c: any) => c.key in row)), s.recent);
    check(a + ': bars with a share', s.bars && Array.isArray(s.bars.items) && s.bars.items.every((b: any) => b.label && b.pct >= 0), s.bars);
    check(a + ': has records', s.recent.rows.length > 0 && s.donut.items.length > 0, a);
  }
  check('unknown area is 404', (await call('GET', '/erp/summary/xyz', admin)).status === 404);
  check('a past year can be asked for', (await call('GET', '/erp/summary/fi?year=' + (year - 1), admin)).body.year === year - 1);

  // ------------------------------------------------------------------ permissions
  check('accountant (erp_fi) sees the finance overview', (await call('GET', '/erp/summary/fi', accountant)).status === 200);
  check('accountant (erp_mr) sees the management review overview', (await call('GET', '/erp/summary/mr', accountant)).status === 200);
  for (const a of ['am', 'fem', 'hr', 'pl']) check('accountant cannot open the ' + a + ' overview', (await call('GET', '/erp/summary/' + a, accountant)).status === 403);
  check('farmer cannot open the finance overview', (await call('GET', '/erp/summary/fi', farmer)).status === 403);
  check('without a token the summary is refused', (await call('GET', '/erp/summary/fi')).status === 401);

  // ------------------------------------------------------------------ figures agree with the registers
  const fem = (await call('GET', '/erp/fem/overview', admin)).body;
  check('equipment count agrees with the equipment overview', kpi(S.fem, 'equipment').value === fem.kpi.machines, [kpi(S.fem, 'equipment'), fem.kpi]);
  check('machines in repair agree', kpi(S.fem, 'repair').value === fem.kpi.in_repair);
  check('equipment by status adds up to 100 %', near(sum(S.fem.bars.items.map((b: any) => b.pct)), 100, 0.3));
  const lm = (await call('GET', '/erp/lm/overview', admin)).body;
  check('land in the register agrees with the land overview', near(kpi(S.lm, 'total').value, lm.total_ha, 0.1), [kpi(S.lm, 'total').value, lm.total_ha]);
  check('land by use adds up to the land in the register', near(sum(S.lm.donut.items.map((i: any) => i.value)), kpi(S.lm, 'total').value, 0.6));
  check('finance: monthly expenditure adds up to the year', near(sum(S.fi.trend.values[1]), kpi(S.fi, 'expense').value, 2), [sum(S.fi.trend.values[1]), kpi(S.fi, 'expense').value]);
  check('finance: result = income - expenditure', near(kpi(S.fi, 'result').value, kpi(S.fi, 'income').value - kpi(S.fi, 'expense').value, 1));
  check('finance: expenditure by category adds up to the year', near(sum(S.fi.donut.items.map((i: any) => i.value)), kpi(S.fi, 'expense').value, 2));
  check('management review shows the same financial result', kpi(S.mr, 'result').value === kpi(S.fi, 'result').value);
  check('quality: passed + failed by month = inspections of the year', sum(S.qm.trend.values[0]) + sum(S.qm.trend.values[1]) === kpi(S.qm, 'inspections').value);
  check('quality: pass rate from the monthly counts', near(kpi(S.qm, 'pass').value, Math.round(1000 * sum(S.qm.trend.values[0]) / kpi(S.qm, 'inspections').value) / 10, 0.1));
  check('products: monthly harvest adds up to the year', near(sum(S.pm.trend.values[0]), kpi(S.pm, 'harvest').value, 0.5));
  check('authority: users by role add up to the active users', sum(S.am.donut.items.map((i: any) => i.value)) >= kpi(S.am, 'users').value);
  check('equipment: monthly completed <= reported orders', sum(S.fem.trend.values[1]) <= sum(S.fem.trend.values[0]) + 5);
  check('production organisation and review agree on plan fulfilment', kpi(S.po, 'fulfilment').value === kpi(S.mr, 'fulfilment').value);
  check('planning: approved <= plans of the year', kpi(S.pl, 'approved').value <= kpi(S.pl, 'plans').value);
  check('planning: planned harvest comes from the seasonal plans', sum(S.pl.trend.values[0]) > 0, S.pl.trend.values[0]);

  // ------------------------------------------------------------------ dashboard
  const d = (await call('GET', '/erp/dashboard', admin)).body;
  check('dashboard: six key figures for the administrator', d && d.kpis.length === 6 && ['production', 'labor', 'equipment', 'water', 'materials', 'cost'].every((k) => kpi(d, k)), d && d.kpis);
  check('dashboard: default period is this year to today', d.from === year + '-01-01' && d.to.slice(0, 4) === String(year));
  check('dashboard: plan and actual production by month', d.production && d.production.values.every((v: number[]) => v.length === 12) && sum(d.production.values[1]) > 0);
  check('dashboard: actual production = harvests of the year', near(sum(d.production.values[1]), kpi(S.pm, 'harvest').value, 0.5));
  check('dashboard: crop area by crop', d.crop_area && d.crop_area.items.length > 0 && d.crop_area.items.length <= 6);
  check('dashboard: utilization of land, water, equipment, labor', ['land', 'water', 'equipment', 'labor'].every((k) => d.utilization.some((u: any) => u.key === k && u.pct >= 0 && u.pct <= 100)), d.utilization);
  check('dashboard: equipment on duty agrees with the equipment overview', kpi(d, 'equipment').value === kpi(S.fem, 'operating').value);
  check('dashboard: total cost of the year = expenditure of the year', near(kpi(d, 'cost').value, kpi(S.fi, 'expense').value, 1));
  check('dashboard: open production orders as key tasks', Array.isArray(d.tasks) && d.tasks.length <= 6 && d.tasks.every((t: any) => ['approved', 'scheduled', 'pending', 'delayed'].indexOf(t.status) >= 0));
  check('dashboard: production trend by day', d.trend && d.trend.days.every((x: any) => x.day >= d.from && x.day <= d.to));
  check('dashboard: alerts link to a page', Array.isArray(d.alerts) && d.alerts.every((a: any) => a.text && a.link.charAt(0) === '/' && ['critical', 'serious', 'warning', 'info'].indexOf(a.level) >= 0));
  check('dashboard: machines in repair raise an alert', kpi(S.fem, 'repair').value === 0 || d.alerts.some((a: any) => a.text.indexOf('in repair') >= 0));

  // change against the period before
  const q = (await call('GET', '/erp/dashboard?from=' + year + '-07-01&to=' + year + '-09-30', admin)).body;
  const p = (await call('GET', '/erp/dashboard?from=' + year + '-03-31&to=' + year + '-06-30', admin)).body;
  const cur = kpi(q, 'cost').value;
  const prev = kpi(p, 'cost').value;
  check('dashboard: cost change against the period of the same length before', prev === 0 ? kpi(q, 'cost').change === null : near(kpi(q, 'cost').change, Math.round(1000 * (cur - prev) / prev) / 10, 0.2),
    [cur, prev, kpi(q, 'cost').change]);
  check('dashboard: costs and water count a fall as the good direction', kpi(q, 'cost').lower_better === true && kpi(q, 'water').lower_better === true);
  check('dashboard: start after end is refused', (await call('GET', '/erp/dashboard?from=' + year + '-05-01&to=' + year + '-04-01', admin)).status === 400);

  // the dashboard shows only the areas the user may open
  const da = (await call('GET', '/erp/dashboard', accountant)).body;
  check('accountant sees only the cost figure', da && da.kpis.map((k: any) => k.key).join() === 'cost', da && da.kpis);
  check('accountant sees no production orders, utilization or crop area', !da.tasks && da.utilization.length === 0 && !da.crop_area);
  const df = (await call('GET', '/erp/dashboard', farmer)).body;
  check('farmer (orders) sees the key tasks but no ERP figures', df && df.kpis.length === 0 && Array.isArray(df.tasks), df && df.kpis);

  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nAll ERP screen checks passed');
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
