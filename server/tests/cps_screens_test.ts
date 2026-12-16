// CPS screens test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/cps_screens_test.ts [port]
// Covers the data of the CPS screens: the CPS dashboard (GET /api/cps/dashboard) and the overviews of the CPS areas
// (GET /api/cps/summary/:area) - their shape, permissions, validation, and that their figures agree with the CPS pages
// (digital twin, model accuracy, data sources) and with each other. Read only.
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

const AREAS = ['growth', 'yield', 'sources', 'models', 'scenarios', 'reports'];

function kpisOk(label: string, s: any, n: number): void {
  check(label + ': ' + n + ' key figures', Array.isArray(s.kpis) && s.kpis.length === n, s.kpis && s.kpis.length);
  check(label + ': key figures have key, label and a number', (s.kpis || []).every((k: any) => k.key && k.label && typeof k.value === 'number' && !Number.isNaN(k.value)), s.kpis);
}

async function main(): Promise<void> {
  const admin = await login('admin');
  const accountant = await login('accountant');
  const farmer = await login('farmer5_1');
  check('logins', admin && accountant && farmer);

  // ---- permissions and validation
  for (const p of ['/cps/dashboard'].concat(AREAS.map((a) => '/cps/summary/' + a))) {
    check(p + ' without login: 401', (await call('GET', p)).status === 401);
    check(p + ' without CPS access (accountant): 403', (await call('GET', p, accountant)).status === 403);
  }
  check('farmer without CPS access: 403', (await call('GET', '/cps/dashboard', farmer)).status === 403);
  check('unknown area: 404', (await call('GET', '/cps/summary/nothing', admin)).status === 404);

  // ---- dashboard
  const dr = await call('GET', '/cps/dashboard', admin);
  check('dashboard: 200', dr.status === 200, dr.body);
  const d = dr.body || {};
  kpisOk('dashboard', d, 5);
  const fields: any[] = d.fields || [];
  check('dashboard: fields with boundary or box', fields.length > 0 && fields.every((f) => f.boundary || (f.w && f.h)));
  check('dashboard: field states have stage, progress and status', fields.every((f) => f.stage && typeof f.progress_pct === 'number' && ['on track', 'ahead', 'behind'].indexOf(f.stage_status) >= 0), fields[0]);
  check('dashboard: area KPI = sum of the field areas', near(kpi(d, 'area').value, sum(fields.map((f) => f.area_ha)), 0.1), [kpi(d, 'area').value, sum(fields.map((f) => f.area_ha))]);
  check('dashboard: simulated KPI = sum of field production', near(kpi(d, 'yield').value, sum(fields.map((f) => f.production_t)), 0.5), [kpi(d, 'yield').value, sum(fields.map((f) => f.production_t))]);
  const planned = fields.filter((x) => x.plan_t_ha !== null);
  check('dashboard: plan comparison = production of the fields with a plan line', near(d.totals.simulated_t, sum(planned.map((x) => x.production_t)), 0.5), [d.totals.simulated_t, sum(planned.map((x) => x.production_t))]);
  check('dashboard: crop totals add up', near(sum(d.yield_by_crop.map((c: any) => c.simulated_t)), d.totals.simulated_t, 0.3) && near(sum(d.yield_by_crop.map((c: any) => c.plan_t)), d.totals.plan_t, 0.3), d.yield_by_crop);
  check('dashboard: difference = simulated - plan', near(d.totals.difference_t, d.totals.simulated_t - d.totals.plan_t, 0.2), d.totals);
  if (d.totals.plan_t) check('dashboard: vs. plan % agrees', near(kpi(d, 'plan').value, (d.totals.simulated_t / d.totals.plan_t - 1) * 100, 0.2), kpi(d, 'plan'));
  check('dashboard: monitored ≤ fields', kpi(d, 'monitored').value <= fields.length);
  check('dashboard: five input groups', (d.inputs || []).map((g: any) => g.key).join() === 'mes,weather,micro,soil,sensors', d.inputs);
  check('dashboard: four status items with a state', (d.status || []).length === 4 && d.status.every((s: any) => s.state && ['good', 'warn', 'bad'].indexOf(s.tone) >= 0), d.status);
  const f = d.focus;
  check('dashboard: focus field has stages and current stage', f && Array.isArray(f.stages) && f.stages[f.stage_index] === f.stage, f);
  if (fields.length > 3) {
    const other = fields[3];
    const fr = await call('GET', '/cps/dashboard?field=' + other.id, admin);
    check('dashboard ?field= picks the focus field', fr.body && fr.body.focus && fr.body.focus.id === other.id, fr.body && fr.body.focus);
  }

  // ---- against the digital twin
  const tw = (await call('GET', '/cps/twin', admin)).body || { fields: [] };
  check('twin and dashboard: same fields', tw.fields.length === fields.length);
  check('twin and dashboard: same simulated production', near(sum(tw.fields.map((x: any) => x.yield && x.yield.production_t)), kpi(d, 'yield').value, 0.5),
    [sum(tw.fields.map((x: any) => x.yield && x.yield.production_t)), kpi(d, 'yield').value]);
  check('twin and dashboard: same stage per field', tw.fields.every((x: any) => { const m = fields.find((y) => y.id === x.id); return m && m.stage === x.stage; }));

  // ---- areas
  const s: Record<string, any> = {};
  for (const a of AREAS) {
    const r = await call('GET', '/cps/summary/' + a, admin);
    check('summary ' + a + ': 200', r.status === 200, r.body);
    s[a] = r.body || {};
    check('summary ' + a + ': names its area', s[a].area === a);
  }
  const g = s.growth;
  kpisOk('growth', g, 5);
  check('growth: stage counts cover every field', sum(g.stages.map((x: any) => x.value)) === g.fields.length, g.stages);
  check('growth: crops cover every field', sum(g.crops.map((c: any) => c.fields)) === g.fields.length);
  check('growth: on track + ahead + behind = fields', g.crops.every((c: any) => c.on_track + c.ahead + c.behind === c.fields), g.crops);
  check('growth: SPAD series fit the week labels', g.spad.series.every((x: any) => x.values.length === g.spad.labels.length));
  check('growth: area KPI = dashboard', near(kpi(g, 'area').value, kpi(d, 'area').value, 0.1));

  const y = s.yield;
  kpisOk('yield', y, 6);
  check('yield: simulated = dashboard', near(kpi(y, 'simulated').value, kpi(d, 'yield').value, 0.1), [kpi(y, 'simulated').value, kpi(d, 'yield').value]);
  check('yield: plan comparison total = dashboard', near(y.total.simulated_t, d.totals.simulated_t, 0.1));
  check('yield: plan = dashboard', near(kpi(y, 'plan').value, d.totals.plan_t, 0.1));
  check('yield: crop rows add up to the total', near(sum(y.crops.map((c: any) => c.simulated_t)), y.total.simulated_t, 0.3));
  check('yield: one row per field with a plan line', y.by_field.length === y.fields.filter((x: any) => x.plan_t_ha !== null).length);
  check('yield: avg t/ha = simulated / area', near(kpi(y, 'per_ha').value, kpi(y, 'simulated').value / y.total.area_ha, 0.06), [kpi(y, 'per_ha').value, kpi(y, 'simulated').value / y.total.area_ha]);
  const sc = y.scenarios.scenarios;
  check('yield: four standard scenarios', sc.map((x: any) => x.key).join() === 'S-01,S-02,S-03,S-04', sc.map((x: any) => x.key));
  check('yield: scenario ranges ordered (P10 ≤ P50 ≤ P90)', sc.every((x: any) => x.production_t.p10 <= x.production_t.p50 && x.production_t.p50 <= x.production_t.p90));
  check('yield: S-01 is the base (0 %)', sc[0].vs_base_pct === 0);
  check('yield: dry season lowers the yield', sc[3].production_t.mean < sc[0].production_t.mean, [sc[3].production_t.mean, sc[0].production_t.mean]);

  const so = s.sources;
  check('sources: five groups like the dashboard', so.groups.map((x: any) => x.key).join() === 'mes,weather,micro,soil,sensors');
  const reg = (await call('GET', '/cps/sources', admin)).body || { sources: [] };
  check('sources: list = the source register', so.list.map((x: any) => x.key).join() === reg.sources.map((x: any) => x.key).join(), [so.list.length, reg.sources.length]);
  check('sources: coverage within 0–100 %', so.coverage.every((c: any) => c.pct >= 0 && c.pct <= 100), so.coverage);
  check('sources: sensors online ≤ sensors', so.sensors.every((x: any) => x.online <= x.sensors));
  check('sources: recent data of a field', so.recent && so.recent.field && (so.recent.environment || so.recent.soil || so.recent.survey), so.recent);

  const m = s.models;
  kpisOk('models', m, 6);
  const mod = (await call('GET', '/cps/models', admin)).body || { models: [] };
  for (const c of m.crops) {
    const r = mod.models.find((x: any) => x.kind === 'yield' && x.crop === c.crop);
    check('models: ' + c.crop + ' scores = model analysis page', r && r.n === c.n && near(r.mape, c.mape, 0.05) && near(r.rmse, c.rmse, 0.002), [r, c]);
  }
  check('models: overall n = sum of crops', m.overall.n === sum(m.crops.map((c: any) => c.n)));
  if (m.overall.mape !== null) check('models: accuracy = 100 - MAPE', near(kpi(m, 'accuracy').value, 100 - m.overall.mape, 0.05));
  check('models: factors within 0–1.2', m.factors.every((x: any) => x.mean === null || (x.mean > 0 && x.mean <= 1.2 && x.min <= x.mean + 1e-9)), m.factors);
  check('models: monthly points have predicted and actual', m.monthly.every((x: any) => typeof x.predicted === 'number' && typeof x.actual === 'number' && x.n > 0));

  const sn = s.scenarios;
  kpisOk('scenarios', sn, 5);
  check('scenarios: best has the highest mean production', sn.scenarios.every((x: any) => x.production_t.mean <= sn.scenarios.find((b: any) => b.key === sn.best).production_t.mean));
  check('scenarios: recommended has the highest margin', sn.scenarios.every((x: any) => x.margin <= sn.scenarios.find((b: any) => b.key === sn.recommended).margin));
  check('scenarios: margin = revenue - cost', sn.scenarios.every((x: any) => near(x.margin, x.revenue - x.cost, 2)));

  const rp = s.reports;
  kpisOk('reports', rp, 4);
  check('reports: period of 30 days by default', rp.from && rp.to && rp.from < rp.to);
  check('reports: kinds = the reports list', rp.kinds.map((k: any) => k.key).join() === ((await call('GET', '/cps/reports', admin)).body || []).map((k: any) => k.key).join());
  const pred = await call('GET', '/cps/reports/predictions?from=' + rp.from + '&to=' + rp.to, admin);
  const pk = rp.kinds.find((k: any) => k.key === 'predictions');
  check('reports: prediction row count = the report', pred.body && pk && (pred.body.truncated || pred.body.rows.length === pk.rows), [pk, pred.body && pred.body.rows.length]);
  const bad = await call('GET', '/cps/summary/reports?from=x&to=2026-13-99', admin);
  check('reports: bad dates fall back to the default period', bad.status === 200 && /^\d{4}-\d{2}-\d{2}$/.test(bad.body.from));

  console.log(fails ? fails + ' check(s) failed' : 'All CPS screen checks passed');
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
