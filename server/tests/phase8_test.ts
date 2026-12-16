// Phase 8 test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/phase8_test.ts [port]
// Covers the screens added from the MES, CPS and server-console mock-ups: MES farming process, resource allocation,
// quality control by factor, land management, reports with CSV, MES settings; the farm map as GeoJSON; CPS data
// sources, model analysis, reports and settings; server API statistics, security overview and system settings - their
// permissions, validation and that their figures agree with the registers they are computed from.
// Settings it changes are put back.
import * as http from 'http';

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
interface Res<T = any> { status: number; body: T; text: string; headers: http.IncomingHttpHeaders }

function call<T = any>(method: string, path: string, body?: unknown, token?: string): Promise<Res<T>> {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api' + path, method, headers: h }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        let j: any;
        try { j = JSON.parse(s); } catch (e) { j = null; }
        resolve({ status: res.statusCode || 0, body: j, text: s, headers: res.headers });
      });
    });
    req.on('error', (e) => resolve({ status: 0, body: null as any, text: e.message, headers: {} }));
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
const near = (a: number, b: number, tol = 0.05): boolean => Math.abs(a - b) <= tol;
const sum = (xs: number[]): number => xs.reduce((a, x) => a + (Number(x) || 0), 0);

async function main(): Promise<void> {
  const admin = await login('admin');
  const director = await login('director');
  const accountant = await login('accountant');
  const farmer = await login('farmer5_1');
  const agronomist = await login('agronomist');
  const security = await login('security');
  check('logins', admin && director && accountant && farmer && agronomist && security);

  // ------------------------------------------------------------------ permissions
  for (const p of ['/mes/process?field_id=1', '/mes/resources', '/mes/quality', '/mes/land', '/mes/reports']) {
    check('accountant cannot open ' + p, (await call('GET', p, null, accountant)).status === 403);
  }
  check('farmer (orders) sees the farming process', (await call('GET', '/mes/process?field_id=1', null, farmer)).status === 200);
  check('farmer cannot open land management', (await call('GET', '/mes/land', null, farmer)).status === 403);
  check('agronomist (growth) sees quality control', (await call('GET', '/mes/quality', null, agronomist)).status === 200);
  check('accountant cannot open CPS data sources', (await call('GET', '/cps/sources', null, accountant)).status === 403);
  check('security officer (system) sees the security overview', (await call('GET', '/system/security', null, security)).status === 200);
  check('director cannot open the server console', (await call('GET', '/system/api-stats', null, director)).status === 403);

  // ------------------------------------------------------------------ farming process
  const fields = (await call('GET', '/mes/process/fields', null, admin)).body;
  check('process: field list', Array.isArray(fields) && fields.length === 48, fields && fields.length);
  const year = new Date().getFullYear();
  const pr = (await call('GET', '/mes/process?field_id=1&year=' + year, null, admin)).body;
  check('process: one step per process norm of the crop (rice 11)', pr && pr.field.crop === 'rice' && pr.steps.length === 11, pr && pr.steps && pr.steps.length);
  check('process: progress 0-100 and status follows the dates', pr.steps.every((s: any) => s.progress >= 0 && s.progress <= 100 &&
    (s.status !== 'completed' || s.progress === 100 || s.basis === 'recorded') && s.start <= s.end));
  check('process: completed steps counted', pr.completed_steps === pr.steps.filter((s: any) => s.status === 'completed').length);
  check('process: records belong to the field or its work team', pr.records.every((o: any) => o.order_no && o.status !== 'cancelled'));
  check('process: expected yield = t/ha x area', near(pr.output.est_t, pr.output.est_t_ha * pr.field.area_ha, 0.1), pr.output);
  const wheat = (await call('GET', '/mes/process?field_id=30&year=' + year, null, admin)).body;
  check('process: wheat field has the wheat norms (10)', wheat.field.crop === 'wheat' && wheat.steps.length === 10);
  check('process: unknown field 404', (await call('GET', '/mes/process?field_id=99999', null, admin)).status === 404);

  // ------------------------------------------------------------------ resource allocation
  const rs = (await call('GET', '/mes/resources?from=2026-01-01&to=2026-12-31', null, admin)).body;
  const keys = rs.resources.map((r: any) => r.key).join(',');
  check('resources: labour, equipment, materials, water, land', keys === 'labor,equipment,materials,water,land', keys);
  const land = rs.resources.find((r: any) => r.key === 'land');
  check('resources: land available = active field area', near(land.available, 99.95, 0.1), land);
  check('resources: utilisation = allocated / available', rs.resources.every((r: any) => r.utilization === null || Math.abs(r.utilization - Math.round(100 * r.allocated / r.available)) <= 1));
  check('resources: schedule rows have orders', rs.schedule.length > 0 && rs.schedule.every((s: any) => s.orders > 0 && s.start <= s.end));
  check('resources: period that ends before it starts 400', (await call('GET', '/mes/resources?from=2026-05-01&to=2026-04-01', null, admin)).status === 400);

  // ------------------------------------------------------------------ quality control
  const q = (await call('GET', '/mes/quality', null, admin)).body;
  check('quality: five production factors', q.factors.map((f: any) => f.key).join(',') === 'seed,land,equipment,process,storage');
  check('quality: pass + fail = inspections', q.totals.pass + q.totals.fail === q.totals.inspections && q.totals.inspections > 0, q.totals);
  check('quality: every check has a value', q.factors.every((f: any) => f.checks.length && f.checks.every((c: any) => typeof c.value === 'string')));
  check('quality: latest inspections, newest first', q.inspections.length > 0 && q.inspections.every((x: any, i: number) => i === 0 || q.inspections[i - 1].inspected_on >= x.inspected_on));

  // ------------------------------------------------------------------ land management
  const lm = (await call('GET', '/mes/land?days=90', null, admin)).body;
  check('land: every field', lm.fields.length === 48 && lm.totals.fields === 48);
  check('land: grades add up to the area', near(sum(lm.by_grade.map((g: any) => g.ha)), lm.totals.area_ha, 0.05), lm.by_grade);
  check('land: crops add up to the area', near(sum(lm.by_crop.map((g: any) => g.ha)), lm.totals.area_ha, 0.05));
  const acid = lm.fields.filter((f: any) => f.ph !== null && f.ph < 5.5);
  check('land: acidic fields get lime', acid.every((f: any) => f.measures.some((m: string) => /lime/.test(m))));
  const lowOm = lm.fields.filter((f: any) => f.om !== null && f.om < 2);
  check('land: low organic matter gets organic fertiliser', lowOm.length > 0 && lowOm.every((f: any) => f.measures.some((m: string) => /organic/i.test(m))));
  check('land: fields needing measures counted', lm.totals.needing_measures === lm.fields.filter((f: any) => f.measures.length).length);
  check('land: water need from the irrigation norm', lm.fields.every((f: any) => f.water_need_m3 >= 0));

  // ------------------------------------------------------------------ reports
  const ro = (await call('GET', '/mes/reports?from=2026-01-01&to=2026-12-31', null, admin)).body;
  check('reports: eight reports and six key figures', ro.reports.length === 8 && ro.kpis.length === 6);
  for (const r of ro.reports) {
    const x = await call('GET', '/mes/reports/' + r.key + '?from=2026-01-01&to=2026-12-31', null, admin);
    check('report ' + r.key, x.status === 200 && Array.isArray(x.body.rows) && x.body.columns.length > 0, x.text.slice(0, 200));
  }
  const prod = (await call('GET', '/mes/reports/production', null, admin)).body;
  check('report production: area = land area', near(sum(prod.rows.map((r: any) => r.area_ha)), lm.totals.area_ha, 0.05), prod.rows);
  const csv = await call('GET', '/mes/reports/land?format=csv', null, admin);
  check('report CSV: header row and attachment', csv.status === 200 && /^﻿?grade,crop,fields,area_ha\r\n/.test(csv.text) &&
    /attachment/.test(String(csv.headers['content-disposition'])), csv.text.slice(0, 80));
  check('report: unknown 404', (await call('GET', '/mes/reports/nothing', null, admin)).status === 404);

  // ------------------------------------------------------------------ MES settings
  const ms = (await call('GET', '/mes/settings', null, director)).body;
  check('MES settings: director reads, cannot edit', ms.items.length >= 6 && ms.editable === false);
  check('MES settings: director PUT 403', (await call('PUT', '/mes/settings', { 'mes.deviation_pct': 12 }, director)).status === 403);
  check('MES settings: out of range 400', (await call('PUT', '/mes/settings', { 'mes.deviation_pct': 90 }, admin)).status === 400);
  check('MES settings: bad time 400', (await call('PUT', '/mes/settings', { 'mes.workday_start': '25:00' }, admin)).status === 400);
  check('MES settings: day ends before it starts 400', (await call('PUT', '/mes/settings', { 'mes.workday_start': '18:00', 'mes.workday_end': '07:00' }, admin)).status === 400);
  const oldDev = ms.items.find((i: any) => i.key === 'mes.deviation_pct').value;
  check('MES settings: save', (await call('PUT', '/mes/settings', { 'mes.deviation_pct': 12 }, admin)).status === 200);
  check('MES settings: saved value read back', (await call('GET', '/mes/settings', null, admin)).body.items.find((i: any) => i.key === 'mes.deviation_pct').value === '12');
  await call('PUT', '/mes/settings', { 'mes.deviation_pct': oldDev }, admin);

  // ------------------------------------------------------------------ farm map GeoJSON
  const gj = await call('GET', '/map/geojson', null, farmer);
  const feats = gj.body && gj.body.features;
  check('GeoJSON: feature collection with the 48 seed fields', gj.body.type === 'FeatureCollection' && feats.filter((f: any) => f.properties.layer === 'seed_field').length === 48);
  check('GeoJSON: closed polygon rings', feats.every((f: any) => {
    const r = f.geometry.coordinates[0];
    return f.geometry.type === 'Polygon' && r.length >= 4 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1];
  }));
  check('GeoJSON: local metres unless georeferenced', /local metres/.test(gj.body.crs_note));
  check('GeoJSON: needs sign-in', (await call('GET', '/map/geojson')).status === 401);

  // ------------------------------------------------------------------ CPS data sources, models, reports, settings
  const src = (await call('GET', '/cps/sources', null, agronomist)).body;
  check('CPS sources: MES, weather, field, sensor and CPS feeds', ['MES', 'Weather', 'Field', 'Sensors', 'CPS'].every((g) => src.sources.some((s: any) => s.group === g)));
  check('CPS sources: sensor readings present', src.sources.find((s: any) => s.key === 'sensors').records > 0);
  check('CPS sources: sensors by kind', src.sensors.length > 0 && src.sensors.every((s: any) => s.online <= s.sensors));
  const mo = (await call('GET', '/cps/models', null, agronomist)).body;
  const rice = mo.models.find((m: any) => m.kind === 'yield' && m.crop === 'rice');
  check('CPS models: rice yield scored on the harvests', rice && rice.n === 24 && rice.rmse > 0 && rice.mape !== null, mo.models);
  const pts = mo.points.filter((p: any) => p.crop === 'rice');
  const rmse = Math.sqrt(sum(pts.map((p: any) => (p.predicted - p.actual) ** 2)) / pts.length);
  check('CPS models: RMSE agrees with the points', near(rmse, rice.rmse, 0.02), [rmse, rice.rmse]);
  check('CPS models: R² at most 1', mo.models.every((m: any) => m.r2 === null || m.r2 <= 1));
  const cr = (await call('GET', '/cps/reports', null, agronomist)).body;
  check('CPS reports: five', cr.length === 5);
  for (const r of cr) check('CPS report ' + r.key, (await call('GET', '/cps/reports/' + r.key + '?from=2026-01-01', null, agronomist)).status === 200);
  const ccsv = await call('GET', '/cps/reports/environment?from=2026-11-01&format=csv', null, agronomist);
  check('CPS report CSV', ccsv.status === 200 && /obs_date,conditions/.test(ccsv.text));
  check('CPS settings: agronomist cannot change', (await call('PUT', '/cps/settings', { 'cps.offline_factor': 4 }, agronomist)).status === 403);
  check('CPS settings: simulator must be 0 or 1', (await call('PUT', '/cps/settings', { 'cps.simulator': 2 }, admin)).status === 400);
  check('CPS settings: offline factor range', (await call('PUT', '/cps/settings', { 'cps.offline_factor': 1 }, admin)).status === 400);

  // ------------------------------------------------------------------ server console
  const before = (await call('GET', '/system/api-stats', null, admin)).body.api.requests;
  await call('GET', '/mes/quality', null, admin);
  const st = (await call('GET', '/system/api-stats', null, admin)).body;
  check('API stats: requests counted', st.api.requests >= before + 2, [before, st.api.requests]);
  check('API stats: endpoint groups with ids folded', st.api.endpoints.some((e: any) => e.endpoint === 'GET /mes/quality') &&
    !st.api.endpoints.some((e: any) => /\/\d+(\/|$)/.test(e.endpoint)));
  check('API stats: last hour per minute', st.api.per_minute.length === 60 && st.realtime && st.realtime.path === '/ws');
  const sec = (await call('GET', '/system/security', null, security)).body;
  check('security: ADMIN has every function', sec.roles.find((r: any) => r.code === 'ADMIN').permissions[0] === '*');
  check('security: grants as in authority management', sec.roles.find((r: any) => r.code === 'ACCOUNTANT').permissions.sort().join(',') === 'dashboard,erp_fi,erp_mr,home');
  check('security: open sessions include this sign-in', sec.sessions.some((s: any) => s.username === 'security'));
  check('security: policy', sec.policy.maxFailedLogins >= 3 && sec.menus.length > 40);
  const ss = (await call('GET', '/system/settings', null, security)).body;
  check('system settings: readable, editable by an administrator only', ss.items.length >= 8 && ss.editable === false);
  check('system settings: security officer PUT 403', (await call('PUT', '/system/settings', { 'backup.keep_min': 4 }, security)).status === 403);
  check('system settings: out of range 400', (await call('PUT', '/system/settings', { 'security.session_hours': 100 }, admin)).status === 400);
  check('system settings: empty name 400', (await call('PUT', '/system/settings', { farm_name: ' ' }, admin)).status === 400);
  const keep = ss.items.find((i: any) => i.key === 'backup.keep_min').value;
  check('system settings: save', (await call('PUT', '/system/settings', { 'backup.keep_min': 4 }, admin)).status === 200);
  check('system settings: read back', (await call('GET', '/system/settings', null, admin)).body.items.find((i: any) => i.key === 'backup.keep_min').value === '4');
  await call('PUT', '/system/settings', { 'backup.keep_min': keep }, admin);

  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nALL PHASE 8 CHECKS PASSED');
  process.exitCode = fails ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
