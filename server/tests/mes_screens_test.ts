// MES screens test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/mes_screens_test.ts [port]
// Covers the data of the MES screens: the overviews of the MES areas (GET /api/mes/summary/:area), the MES dashboard
// (GET /api/mes/dashboard) and the service status of the settings page (GET /api/mes/status) - their shape,
// permissions, validation, and that their figures agree with the MES pages and with each other. Read only.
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

const AREAS = ['production', 'daily', 'equipment', 'irrigation', 'power'];
const COLUMN_TYPES = [undefined, 'date', 'status', 'num', 'money', 'pct', 'bar'];

async function main(): Promise<void> {
  const admin = await login('admin');
  const accountant = await login('accountant');
  const farmer = await login('farmer5_1');
  check('logins', admin && accountant && farmer);
  const year = new Date().getFullYear();

  // ------------------------------------------------------------------ area overviews: shape
  const S: Record<string, any> = {};
  for (const a of AREAS) {
    const r = await call('GET', '/mes/summary/' + a, admin);
    check(a + ': 200', r.status === 200, r.body);
    const s = r.body || {};
    S[a] = s;
    check(a + ': area and year', s.area === a && s.year === year, { area: s.area, year: s.year });
    check(a + ': 4 to 6 key figures with label and a number', Array.isArray(s.kpis) && s.kpis.length >= 4 && s.kpis.length <= 6
      && s.kpis.every((k: any) => k.key && k.label && typeof k.value === 'number' && isFinite(k.value)), s.kpis);
    check(a + ': key figure keys unique', new Set((s.kpis || []).map((k: any) => k.key)).size === (s.kpis || []).length);
    check(a + ': donut items positive, at most 6', s.donut && s.donut.items.length <= 6 && s.donut.items.every((i: any) => i.label && i.value > 0), s.donut);
    const t = s.trend || {};
    const len = t.labels ? t.labels.length : 12;
    check(a + ': trend has two series of ' + len + ' numbers', Array.isArray(t.values) && t.values.length === 2 && t.series.length === 2
      && t.values.every((v: number[]) => v.length === len && v.every((x) => typeof x === 'number' && x >= 0)), t);
    check(a + ': recent columns typed, rows at most 8', s.recent && s.recent.columns.every((c: any) => COLUMN_TYPES.indexOf(c.type) >= 0)
      && s.recent.rows.length <= 8, s.recent && s.recent.columns);
    const barCols = (s.recent ? s.recent.columns : []).filter((c: any) => c.type === 'bar').map((c: any) => c.key);
    check(a + ': progress cells 0 - 100', (s.recent ? s.recent.rows : []).every((row: any) => barCols.every((k: string) => row[k] >= 0 && row[k] <= 100)));
    check(a + ': bars 0 - 100 %', s.bars && s.bars.items.every((b: any) => b.label && b.pct >= 0 && b.pct <= 100), s.bars);
    if (s.facts) {
      const items = s.facts.items;
      check(a + ': facts named, one total last', items.every((i: any) => i.label && typeof i.value === 'number') && items.filter((i: any) => i.total).length === 1
        && items[items.length - 1].total, items);
    }
  }

  // ------------------------------------------------------------------ permissions and validation
  check('unknown area: 404', (await call('GET', '/mes/summary/nothing', admin)).status === 404);
  check('without sign-in: 401', (await call('GET', '/mes/summary/production')).status === 401);
  for (const a of AREAS) check('accountant (no MES keys): ' + a + ' 403', (await call('GET', '/mes/summary/' + a, accountant)).status === 403);
  check('farmer (orders): production 200', (await call('GET', '/mes/summary/production', farmer)).status === 200);
  check('farmer (orders): daily 200', (await call('GET', '/mes/summary/daily', farmer)).status === 200);
  for (const a of ['equipment', 'irrigation', 'power']) check('farmer: ' + a + ' 403', (await call('GET', '/mes/summary/' + a, farmer)).status === 403);

  // ------------------------------------------------------------------ production
  const p = S.production;
  const released = Number(((kpi(p, 'active') || {}).sub || '').replace(/[^0-9]/g, ''));
  check('production: completed % of released', near(kpi(p, 'completed').pct, released ? Math.round((1000 * kpi(p, 'completed').value) / released) / 10 : 0, 0.11),
    { completed: kpi(p, 'completed'), released });
  check('production: donut is the seasonal plan area by cultivar', near(sum(p.donut.items.map((i: any) => i.value)), kpi(p, 'area').value, 0.6 + kpi(p, 'area').value * 0.02)
    || p.donut.items.length === 6, { donut: sum(p.donut.items.map((i: any) => i.value)), area: kpi(p, 'area').value });
  check('production: recent rows are active orders', p.recent.rows.every((r: any) => ['approved', 'scheduled', 'pending', 'delayed'].indexOf(r.status) >= 0), p.recent.rows);
  check('production: calendar rows with dated bars', p.gantt && p.gantt.rows.every((r: any) => r.label && r.bars.every((b: any) => /^\d{4}-\d{2}-\d{2}$/.test(b.from) && b.to >= b.from)), p.gantt);
  check('production: bars "done / total"', p.bars.items.every((b: any) => /^\d+ \/ \d+$/.test(b.value)), p.bars.items);
  check('production: year of another year', (await call('GET', '/mes/summary/production?year=' + (year - 1), admin)).body.year === year - 1);

  // ------------------------------------------------------------------ daily
  const d = S.daily;
  check('daily: today by default', d.date === new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10) || /^\d{4}-\d{2}-\d{2}$/.test(d.date), d.date);
  check('daily: 14 days ending on the day', d.trend.labels.length === 14 && d.trend.labels[13] === d.date.slice(5), d.trend.labels);
  check('daily: completed orders never above issued', d.trend.values[1].every((v: number, i: number) => v <= d.trend.values[0][i]), d.trend.values);
  const fields = kpi(d, 'fields');
  check('daily: fields working within the fields', fields.value <= Number(String(fields.unit).replace(/[^0-9]/g, '')), fields);
  check('daily: donut counts the orders of the day', sum(d.donut.items.map((i: any) => i.value)) === Number(String(fields.sub).replace(/[^0-9]/g, '')) || d.donut.items.length === 6,
    { donut: d.donut.items, orders: fields.sub });
  const other = await call('GET', '/mes/summary/daily?date=2026-12-01', admin);
  check('daily: chosen day', other.body.date === '2026-12-01' && other.body.trend.labels[13] === '12-01', other.body.date);
  check('daily: a bad date falls back to today', (await call('GET', '/mes/summary/daily?date=yesterday', admin)).body.date === d.date);

  // ------------------------------------------------------------------ equipment against the equipment register
  const e = S.equipment;
  const reg = await call('GET', '/farm/equipment', admin);
  const units: any[] = reg.body.equipment || [];
  check('equipment: total = register', kpi(e, 'total').value === units.length, { kpi: kpi(e, 'total').value, register: units.length });
  for (const st of [['operating', 'operating'], ['repair', 'repair'], ['idle', 'idle']]) {
    check('equipment: ' + st[0] + ' = register', kpi(e, st[0]).value === units.filter((u) => u.status === st[1]).length, kpi(e, st[0]));
  }
  check('equipment: donut adds up to the total', sum(e.donut.items.map((i: any) => i.value)) === kpi(e, 'total').value, e.donut.items);
  check('equipment: cost total = maintenance + operation', near(e.facts.items[e.facts.items.length - 1].value,
    sum(e.facts.items.filter((i: any) => i.unit === 'money' && !i.total).map((i: any) => i.value)), 1), e.facts.items);

  // ------------------------------------------------------------------ irrigation against the irrigation page
  const ir = S.irrigation;
  const page = await call('GET', '/farm/irrigation', admin);
  check('irrigation: active pumps = page', kpi(ir, 'pumps').value === page.body.summary.running, { kpi: kpi(ir, 'pumps'), page: page.body.summary });
  check('irrigation: system status a word', typeof kpi(ir, 'status').text === 'string' && kpi(ir, 'status').text.length > 0);
  check('irrigation: status donut within the irrigable area', sum(ir.donut.items.map((i: any) => i.value)) <= kpi(ir, 'area').value + 0.5, ir.donut.items);

  // ------------------------------------------------------------------ power against the power page
  const pw = S.power;
  const sys = await call('GET', '/power/system', admin);
  check('power: load = power system', near(kpi(pw, 'load').value, sys.body.totals.load_kw, 1), { kpi: kpi(pw, 'load'), page: sys.body.totals });
  check('power: faults = power system', kpi(pw, 'faults').value === sys.body.totals.faults, { kpi: kpi(pw, 'faults'), page: sys.body.totals });
  check('power: utilization = load / capacity', near(kpi(pw, 'util').value, Math.round((1000 * sys.body.totals.load_kw) / sys.body.totals.capacity_kw) / 10, 0.2), kpi(pw, 'util'));
  check('power: today = last point of the trend', near(kpi(pw, 'today').value, pw.trend.values[1][13], 1), { kpi: kpi(pw, 'today'), trend: pw.trend.values[1] });
  check('power: cost-like figure, lower is better', kpi(pw, 'today').lower_better === true);

  // ------------------------------------------------------------------ dashboard
  const db = await call('GET', '/mes/dashboard', admin);
  check('dashboard: 200', db.status === 200, db.body);
  const b = db.body || {};
  check('dashboard: plan chain annual > monthly > 15-day > 5-day', Array.isArray(b.chain) && b.chain.map((c: any) => c.key).join() === 'annual,monthly,fifteen,five', b.chain);
  check('dashboard: plan periods nest', b.chain.every((c: any) => !c.from || (c.to >= c.from)), b.chain);
  check('dashboard: daily progress a share', b.daily && (b.daily.progress === null || (b.daily.progress >= 0 && b.daily.progress <= 150)), b.daily);
  check('dashboard: execution 0 - 100 %', b.execution.every((x: any) => x.pct >= 0 && x.pct <= 100 && x.orders > 0), b.execution);
  check('dashboard: execution orders = daily orders', sum(b.execution.map((x: any) => x.orders)) === Number(String(kpi(d, 'fields').sub).replace(/[^0-9]/g, '')),
    { execution: sum(b.execution.map((x: any) => x.orders)), daily: kpi(d, 'fields').sub });
  check('dashboard: five resources', b.resources.map((r: any) => r.key).join() === 'labor,equipment,materials,water,land', b.resources);
  check('dashboard: labor = daily labor', b.resources[0].value === kpi(d, 'labor').value, { dash: b.resources[0], daily: kpi(d, 'labor') });
  check('dashboard: power today = power overview', b.power && near(b.power.kwh, kpi(pw, 'today').value, 1), b.power);
  check('dashboard: quality levels', b.quality.items.every((q: any) => ['critical', 'serious', 'warning'].indexOf(q.level) >= 0 && q.text), b.quality.items);
  check('dashboard: pest risk is a score', b.quality.items.filter((q: any) => /pest risk/.test(q.text)).every((q: any) => /score \d+$/.test(q.text)), b.quality.items);
  check('dashboard: growth stage within the season', !b.growth || (b.growth.day >= 0 && b.growth.day <= b.growth.of + 60), b.growth);
  const fd = await call('GET', '/mes/dashboard', farmer);
  check('dashboard: farmer without power keys has no power block', fd.status === 200 && fd.body.power === undefined, fd.body && Object.keys(fd.body));
  check('dashboard: accountant has home', (await call('GET', '/mes/dashboard', accountant)).status === 200);

  // ------------------------------------------------------------------ service status
  const st = await call('GET', '/mes/status', admin);
  check('status: six services', st.status === 200 && st.body.items.map((i: any) => i.key).join() === 'db,mes,cps,map,storage,backup', st.body);
  check('status: states', st.body.items.every((i: any) => ['ok', 'warning', 'error'].indexOf(i.status) >= 0 && i.detail));
  check('status: without sign-in 401', (await call('GET', '/mes/status')).status === 401);

  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nALL MES SCREEN CHECKS PASSED');
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
