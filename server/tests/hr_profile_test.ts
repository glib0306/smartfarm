// Employee profile test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/hr_profile_test.ts [port]
// Covers the employee directory (GET /api/erp/hr/people), the profile (GET /api/erp/hr/employees/:id/card), the personal
// details of the employees register, the family / education / career registers, the certificate number of qualifications
// and the photo (PUT / DELETE /api/erp/hr/employees/:id/photo): shape, permissions, validation, and that the profile shows
// what was written. Everything it writes is removed again at the end.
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
const B = '/erp/hr';

async function main(): Promise<void> {
  const admin = await login('admin');
  const planner = await login('planner');
  check('admin signs in', !!admin);
  check('planner signs in', !!planner);

  // permissions
  check('no token: directory 401', (await call('GET', B + '/people')).status === 401);
  check('without erp_hr: directory 403', (await call('GET', B + '/people', planner)).status === 403);
  check('without erp_hr: photo 403', (await call('PUT', B + '/employees/1/photo', planner, { image: PNG })).status === 403);

  // directory
  const dir = await call<any[]>('GET', B + '/people', admin);
  check('directory 200', dir.status === 200 && Array.isArray(dir.body), dir.status);
  const people = dir.body || [];
  check('directory lists employees', people.length > 0);
  const p0 = people[0] || {};
  ['id', 'employee_no', 'full_name', 'position', 'status', 'employment_type', 'skill_grade', 'department_name', 'photo', 'valid_quals', 'expiring', 'education']
    .forEach((k) => check('directory row has ' + k, k in p0));
  const meta = await call('GET', B + '/meta', admin);
  const regs = meta.body && meta.body.registers ? meta.body.registers : {};
  check('registers family, education, career', !!(regs.family && regs.education && regs.career));
  const empCols = (regs.employees ? regs.employees.columns : []).map((c: any) => c.key);
  ['email', 'national_id', 'address', 'marital_status', 'blood_type', 'emergency_name', 'emergency_phone', 'background', 'employment_type']
    .forEach((k) => check('employee field ' + k, empCols.indexOf(k) >= 0));

  // a new employee with the full profile
  const units = meta.body && meta.body.options ? meta.body.options.departments : [];
  const made = await call('POST', B + '/r/employees', admin, {
    full_name: 'Profile Test Person', department_id: units[0].value, position: 'Tester', gender: 'F', birth_date: '1990-05-06', hire_date: '2020-03-01',
    employment_type: 'contract', email: 'tester@example.org', national_id: 'T-123', nationality: 'Testland', birthplace: 'Test town', marital_status: 'married',
    blood_type: 'O+', address: '1 Test road', emergency_name: 'Emergency Person', emergency_relation: 'sister', emergency_phone: '+1 555 0100', background: 'Background text'
  });
  check('new employee with profile 200', made.status === 200 && made.body && made.body.id, made.body);
  const id = made.body && made.body.id;
  check('employee number given', /^EMP-/.test(made.body && made.body.employee_no));
  check('bad e-mail refused', (await call('PUT', B + '/r/employees/' + id, admin, { email: 'not-an-address' })).status === 400);
  check('bad phone refused', (await call('PUT', B + '/r/employees/' + id, admin, { emergency_phone: 'call me' })).status === 400);
  check('unknown blood type refused', (await call('PUT', B + '/r/employees/' + id, admin, { blood_type: 'C+' })).status === 400);
  check('too young refused', (await call('PUT', B + '/r/employees/' + id, admin, { birth_date: new Date().toISOString().slice(0, 10) })).status === 400);
  const partial = await call('PUT', B + '/r/employees/' + id, admin, { address: '2 Test road' });
  check('partial update keeps the other fields', partial.status === 200 && partial.body.email === 'tester@example.org' && partial.body.address === '2 Test road', partial.body);

  // family
  const spouse = await call('POST', B + '/r/family', admin, { employee_id: id, full_name: 'Test Spouse', relation: 'spouse', birth_date: '1989-01-01', dependent: 0 });
  check('family member added', spouse.status === 200, spouse.body);
  check('second spouse refused', (await call('POST', B + '/r/family', admin, { employee_id: id, full_name: 'Other', relation: 'spouse' })).status === 400);
  check('unknown relation refused', (await call('POST', B + '/r/family', admin, { employee_id: id, full_name: 'X', relation: 'friend' })).status === 400);
  check('family member born in the future refused', (await call('POST', B + '/r/family', admin, { employee_id: id, full_name: 'X', relation: 'child', birth_date: '2999-01-01' })).status === 400);
  const child = await call('POST', B + '/r/family', admin, { employee_id: id, full_name: 'Test Child', relation: 'child', birth_date: '2015-06-01', dependent: 1 });
  check('child added', child.status === 200);

  // education
  check('studies ending before they start refused', (await call('POST', B + '/r/education', admin, { employee_id: id, level: 'bachelor', institution: 'U', from_year: 2010, to_year: 2005 })).status === 400);
  check('unknown level refused', (await call('POST', B + '/r/education', admin, { employee_id: id, level: 'kindergarten', institution: 'U' })).status === 400);
  const edu1 = await call('POST', B + '/r/education', admin, { employee_id: id, level: 'high school', institution: 'Test High', from_year: 2005, to_year: 2008 });
  const edu2 = await call('POST', B + '/r/education', admin, { employee_id: id, level: 'bachelor', institution: 'Test University', field_of_study: 'Agronomy', from_year: 2008, to_year: 2012, award: 'BSc' });
  check('education added', edu1.status === 200 && edu2.status === 200);

  // career
  check('career ending before it starts refused', (await call('POST', B + '/r/career', admin, { employee_id: id, from_date: '2015-01-01', to_date: '2014-01-01', organisation: 'O', position: 'P' })).status === 400);
  check('career starting in the future refused', (await call('POST', B + '/r/career', admin, { employee_id: id, from_date: '2999-01-01', organisation: 'O', position: 'P' })).status === 400);
  const job = await call('POST', B + '/r/career', admin, { employee_id: id, kind: 'external', from_date: '2012-09-01', to_date: '2020-02-28', organisation: 'Test Coop', position: 'Field technician', duties: 'Soil sampling' });
  check('career added', job.status === 200, job.body);

  // certification with number
  const qual = await call('POST', B + '/r/qualifications', admin, { employee_id: id, qualification: 'Test licence', cert_no: 'TL-0001', category: 'machine licence', issued_on: '2021-01-01', expires_on: '2031-01-01' });
  check('certification with number added', qual.status === 200 && qual.body.cert_no === 'TL-0001', qual.body);

  // photo
  check('non-image photo refused', (await call('PUT', B + '/employees/' + id + '/photo', admin, { image: 'data:text/html;base64,PGI+' })).status === 400);
  check('photo of an unknown employee 404', (await call('PUT', B + '/employees/99999999/photo', admin, { image: PNG })).status === 404);
  check('photo saved', (await call('PUT', B + '/employees/' + id + '/photo', admin, { image: PNG })).status === 200);

  // the profile shows it all
  const card = await call('GET', B + '/employees/' + id + '/card', admin);
  const c = card.body || {};
  check('profile 200', card.status === 200, card.body);
  check('profile personal details', c.email === 'tester@example.org' && c.marital_status === 'married' && c.blood_type === 'O+' && c.emergency_phone === '+1 555 0100', c);
  check('profile photo', c.photo === PNG);
  check('profile family: spouse first', Array.isArray(c.family) && c.family.length === 2 && c.family[0].relation === 'spouse', c.family);
  check('profile education: latest first', Array.isArray(c.education) && c.education.length === 2 && c.education[0].level === 'bachelor', c.education);
  check('profile career', Array.isArray(c.career) && c.career.length === 1 && c.career[0].organisation === 'Test Coop');
  check('profile certification', Array.isArray(c.qualifications) && c.qualifications.some((q: any) => q.cert_no === 'TL-0001'));
  check('profile 12-month figures', c.year && typeof c.year.hours === 'number' && typeof c.year.paid === 'number', c.year);
  check('profile options', c.options && c.options.relations.indexOf('spouse') >= 0 && c.options.education_levels.indexOf('doctorate') >= 0);
  check('unknown employee 404', (await call('GET', B + '/employees/99999999/card', admin)).status === 404);
  const again = await call<any[]>('GET', B + '/people', admin);
  const row = (again.body || []).find((r) => r.id === id);
  check('directory: highest education and photo', row && row.education === 'bachelor' && row.photo === PNG, row);
  check('directory: valid certifications counted', row && row.valid_quals === 1, row);

  // ---- review of the HR rules: dates, grades, attendance, bounds, list parameters
  const bad = await call('POST', B + '/r/employees', admin, { full_name: 'Profile Test Person', department_id: units[0].value, position: 'Tester', birth_date: '1990-02-30' });
  check('an impossible date (30 February) is refused, not stored as 0000-00-00', bad.status === 400, bad.body);
  check('an impossible attendance day is refused', (await call('POST', B + '/r/attendance', admin, { employee_id: id, work_date: '2026-11-31', status: 'present', hours: 8 })).status === 400);
  const sk = await call('POST', B + '/r/skills', admin, { employee_id: id, assessed_on: '2026-01-10', skill: 'Pruning', score: 95 });
  const gradeOf = async (): Promise<number> => Number((await call('GET', B + '/employees/' + id + '/card', admin)).body.skill_grade);
  check('an assessment of 95 sets grade 6', sk.status === 200 && (await gradeOf()) === 6, sk.body);
  check('deleting the assessment takes the grade back', (await call('DELETE', B + '/r/skills/' + sk.body.id, admin)).status === 200 && (await gradeOf()) === 1);
  await call('PUT', B + '/r/employees/' + id, admin, { skill_grade: 6 });
  check('the grade cannot be set by hand (assessments set it)', (await gradeOf()) === 1);
  const att = await call('POST', B + '/r/attendance', admin, { employee_id: id, work_date: '2026-01-12', status: 'present', hours: 8 });
  check('a present day with hours', att.status === 200, att.body);
  const abs = await call('PUT', B + '/r/attendance/' + att.body.id, admin, { status: 'absent' });
  check('changed to absent, the day loses its worked hours', abs.status === 200 && Number(abs.body.hours) === 0, abs.body);
  check('back to present without hours is refused', (await call('PUT', B + '/r/attendance/' + att.body.id, admin, { status: 'present' })).status === 400);
  check('no attendance before the hire date', (await call('POST', B + '/r/attendance', admin, { employee_id: id, work_date: '2019-06-03', status: 'present', hours: 8 })).status === 400);
  check('welfare cost above the bound refused', (await call('POST', B + '/r/welfare', admin, { employee_id: id, amount: 1e20, beneficiaries: 1 })).status === 400);
  check('a list with limit -1 answers, not a database error', (await call('GET', B + '/r/attendance?limit=-1', admin)).status === 200);
  check('a list with a date that is not a date refused', (await call('GET', B + '/r/attendance?from=yesterday', admin)).status === 400);
  const t0 = Date.now();
  check('utilisation over 9000 years refused at once', (await call('GET', B + '/utilisation?from=1000-01-01&to=9999-12-31', admin)).status === 400 && Date.now() - t0 < 3000);
  check('labour with a from after to refused', (await call('GET', B + '/labour?from=2026-05-01&to=2026-04-01', admin)).status === 400);

  // clean up: the sub-records, the photo, then the employee itself (employees are not deleted through the register)
  for (const x of [['family', spouse], ['family', child], ['education', edu1], ['education', edu2], ['career', job], ['qualifications', qual]] as Array<[string, Res]>) {
    if (x[1].body && x[1].body.id) check('remove ' + x[0] + ' ' + x[1].body.id, (await call('DELETE', B + '/r/' + x[0] + '/' + x[1].body.id, admin)).status === 200);
  }
  check('photo removed', (await call('DELETE', B + '/employees/' + id + '/photo', admin)).status === 200);
  const gone = await call('GET', B + '/employees/' + id + '/card', admin);
  check('profile empty again', gone.body && !gone.body.photo && gone.body.family.length === 0 && gone.body.education.length === 0 && gone.body.career.length === 0);
  check('employees are kept as history (no delete)', (await call('DELETE', B + '/r/employees/' + id, admin)).status === 405);
  check('test employee marked as left', (await call('PUT', B + '/r/employees/' + id, admin, { status: 'left', notes: 'hr_profile_test' })).status === 200);
  // the API keeps employees as history; the test one is not kept in the farm database
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const cleanup = require('./cleanup');
  check('test employee removed from the farm database', (await cleanup.hrProfileTest(id)) === 1);
  cleanup.end();

  console.log(fails ? fails + ' check(s) FAILED' : 'ALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
