// ERP gap test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/erp_gap_test.ts [port]
// Covers the registers added from the SRS review: social insurance and welfare (HR), draught animals and the inspection
// committee (equipment), the harvest distribution (product) and the land protection / consolidation works: permissions,
// validation, the summaries computed from them, and that the summaries follow what was written. Everything it writes is
// removed again at the end.
import * as http from 'http';

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
interface Res<T = any> { status: number; body: T }

function call<T = any>(method: string, path: string, token?: string, body?: unknown): Promise<Res<T>> {
  return new Promise((resolve) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    if (data) h['Content-Length'] = String(Buffer.byteLength(data));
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
    if (data) req.write(data);
    req.end();
  });
}
async function login(u: string): Promise<string> {
  const r = await call('POST', '/auth/login', undefined, { username: u, password: '1234' });
  return r.body && r.body.token ? r.body.token : '';
}
let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  const extra = info !== undefined && !ok ? ' ' + (typeof info === 'string' ? info : JSON.stringify(info).slice(0, 400)) : '';
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + extra);
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
// the local date, as the server sees it (toISOString would give the UTC date, a day ahead in the evening west of UTC)
const ymd = (d: Date): string => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = ymd(new Date());
const year = new Date().getFullYear();
const created: Array<[string, number]> = [];
async function add(path: string, token: string, body: unknown): Promise<Res> {
  const r = await call('POST', path, token, body);
  if (r.status === 200 && r.body && r.body.id) created.push([path, r.body.id]);
  return r;
}

async function main(): Promise<void> {
  const admin = await login('admin');
  const planner = await login('planner');
  check('admin signs in', !!admin);

  // ---------------------------------------------------------------- HR: insurance and welfare
  check('no token: welfare 401', (await call('GET', '/erp/hr/welfare')).status === 401);
  check('without erp_hr: welfare 403', (await call('GET', '/erp/hr/welfare', planner)).status === 403);
  const w0 = await call('GET', '/erp/hr/welfare?year=' + year, admin);
  check('welfare 200', w0.status === 200 && Array.isArray(w0.body.schemes) && w0.body.schemes.length === 5, w0.body);
  const people = (await call<any[]>('GET', '/erp/hr/people', admin)).body.filter((p) => p.status === 'active');
  const emp = people[0];
  check('an active employee exists', !!emp);
  const pension0 = w0.body.schemes.find((s: any) => s.scheme === 'pension');
  const ins = await add('/erp/hr/r/insurance', admin, { employee_id: emp.id, scheme: 'pension', start_date: today, employee_share: 12.5, farm_share: 25 });
  check('insurance created', ins.status === 200, ins.body);
  const dup = await call('POST', '/erp/hr/r/insurance', admin, { employee_id: emp.id, scheme: 'pension', start_date: today });
  check('second active pension refused 409', dup.status === 409, dup.body);
  check('end before start refused', (await call('POST', '/erp/hr/r/insurance', admin, { employee_id: emp.id, scheme: 'health', start_date: today, end_date: '2000-01-01' })).status === 400);
  const w1 = await call('GET', '/erp/hr/welfare?year=' + year, admin);
  const pension1 = w1.body.schemes.find((s: any) => s.scheme === 'pension');
  check('coverage follows the register', pension1.covered === pension0.covered + 1 || pension0.covered === w0.body.active, [pension0, pension1]);
  check('contributions follow the register', Math.abs(w1.body.monthly.farm - w0.body.monthly.farm - 25) < 0.01, [w0.body.monthly, w1.body.monthly]);
  check('insured employee not listed as uninsured', !w1.body.uninsured.some((u: any) => u.id === emp.id));
  check('welfare without beneficiary refused', (await call('POST', '/erp/hr/r/welfare', admin, { record_date: today, category: 'canteen', description: 'x' })).status === 400);
  const wf = await add('/erp/hr/r/welfare', admin, { record_date: today, category: 'housing', description: 'Roof repair (test)', employee_id: emp.id, amount: 340, beneficiaries: 4, status: 'provided' });
  check('welfare created', wf.status === 200, wf.body);
  const w2 = await call('GET', '/erp/hr/welfare?year=' + year, admin);
  const h1 = w1.body.welfare.find((x: any) => x.category === 'housing'), h2 = w2.body.welfare.find((x: any) => x.category === 'housing');
  check('welfare totals follow the register', Math.abs(h2.amount - h1.amount - 340) < 0.01 && h2.people - h1.people === 4, [h1, h2]);

  // ---------------------------------------------------------------- equipment: animals and inspections
  const an = await add('/erp/fem/r/animals', admin, { tag_no: 'T-TEST-1', species: 'ox', born_year: year - 4, work_ha_day: 0.3, condition: 'good' });
  check('draught animal created', an.status === 200, an.body);
  check('duplicate tag refused 409', (await call('POST', '/erp/fem/r/animals', admin, { tag_no: 'T-TEST-1', species: 'ox' })).status === 409);
  check('animal inspection needs the animal', (await call('POST', '/erp/fem/r/inspections', admin, { insp_date: today, scope: 'animal', result: 'pass' })).status === 400);
  check('future inspection refused', (await call('POST', '/erp/fem/r/inspections', admin, { insp_date: year + 1 + '-01-01', scope: 'storage', result: 'pass' })).status === 400);
  check('next date before inspection refused', (await call('POST', '/erp/fem/r/inspections', admin, { insp_date: today, scope: 'storage', result: 'pass', next_due: '2000-01-01' })).status === 400);
  const soon = ymd(new Date(Date.now() + 10 * 86400000));
  const ip = await add('/erp/fem/r/inspections', admin, { insp_date: today, scope: 'animal', animal_id: an.body.id, result: 'conditional', findings: 'Hoof care', next_due: soon });
  check('inspection created with number', ip.status === 200 && /^EI-/.test((await call('GET', '/erp/fem/r/inspections/' + ip.body.id, admin)).body.insp_no), ip.body);
  const due = await call<any[]>('GET', '/erp/fem/inspections-due', admin);
  check('inspection due within 30 days listed', due.status === 200 && due.body.some((d) => d.id === ip.body.id && d.tag_no === 'T-TEST-1'), due.body);
  check('animal in use cannot be deleted', (await call('DELETE', '/erp/fem/r/animals/' + an.body.id, admin)).status === 409);

  // ---------------------------------------------------------------- product: distribution
  const d0 = await call('GET', '/erp/pm/distribution?year=' + year, admin);
  check('distribution 200', d0.status === 200 && Array.isArray(d0.body.crops) && d0.body.categories.indexOf('members_share') >= 0, d0.body);
  const crop = (d0.body.crops || []).find((c: any) => c.remaining_t > 1);
  check('a harvest with grain left exists', !!crop, d0.body.crops);
  if (crop) {
    check('more than the harvest refused 409', (await call('POST', '/erp/pm/r/distributions', admin, { dist_date: today, crop: crop.crop, harvest_year: year, category: 'state_delivery', qty_t: crop.remaining_t + 1 })).status === 409);
    check("members' share needs the household", (await call('POST', '/erp/pm/r/distributions', admin, { dist_date: today, crop: crop.crop, harvest_year: year, category: 'members_share', qty_t: 0.5 })).status === 400);
    check('distribution before the harvest year refused', (await call('POST', '/erp/pm/r/distributions', admin, { dist_date: (year - 1) + '-12-01', crop: crop.crop, harvest_year: year, category: 'feed', qty_t: 0.5 })).status === 400);
    const hh = (await call<any[]>('GET', '/erp/hr/r/households', admin)).body[0];
    const ds = await add('/erp/pm/r/distributions', admin, { dist_date: today, crop: crop.crop, harvest_year: year, category: 'members_share', household_id: hh.id, qty_t: 0.75 });
    check('distribution created', ds.status === 200, ds.body);
    const d1 = await call('GET', '/erp/pm/distribution?year=' + year, admin);
    const c1 = d1.body.crops.find((c: any) => c.crop === crop.crop);
    check('balance follows the register', Math.abs(c1.remaining_t - (crop.remaining_t - 0.75)) < 0.0005 && Math.abs(c1.by.members_share - crop.by.members_share - 0.75) < 0.0005, [crop, c1]);
    check('household share listed', d1.body.households.some((x: any) => x.household_id === hh.id && x.qty_t >= 0.75));
  }

  // ---------------------------------------------------------------- land: protection and consolidation works
  // land works are register history (never deleted), so only the type check is exercised: a known type reaches the next check
  const prot = await call('POST', '/erp/lm/events', admin, { event_date: today, event_type: 'protection' });
  check('land protection accepted as a work type', prot.status === 400 && /Describe the work/.test(prot.body.error), prot.body);
  const cons = await call('POST', '/erp/lm/events', admin, { event_date: today, event_type: 'consolidation' });
  check('land consolidation accepted as a work type', cons.status === 400 && /Describe the work/.test(cons.body.error), cons.body);
  const bad = await call('POST', '/erp/lm/events', admin, { event_date: today, event_type: 'teleport', title: 'x' });
  check('unknown land work refused', bad.status === 400 && /Event type/.test(bad.body.error), bad.body);

  // ---------------------------------------------------------------- clean up
  for (const x of created.slice().reverse()) {
    check('remove ' + x[0] + '/' + x[1], (await call('DELETE', x[0] + '/' + x[1], admin)).status === 200);
  }
  console.log(fails ? fails + ' check(s) FAILED' : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
