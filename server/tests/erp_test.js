// Phase 2 ERP core test (needs the running SmartFarm server): node server/tests/erp_test.js [port]
// Covers authority management (organisations, users, roles, activation, security settings), land management
// (register, soil tests, land events, allocation history) and planning (plan tree, crop allocation, suitability,
// optimisation, approval workflow with versions, seasonal plans, review, crops & varieties) and the link to the
// MES annual production schedule. Safe to re-run: test objects get unique names and a free future plan year.
var http = require('http');
var PORT = process.argv[2] || process.env.APP_PORT || 4000;
var SUFFIX = String(Date.now()).slice(-6);

function call(method, path, body, token) {
  return new Promise(function (resolve) {
    var data = body ? JSON.stringify(body) : null;
    var req = http.request({ host: '127.0.0.1', port: PORT, path: '/api' + path, method: method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}) }, function (res) {
      var s = '';
      res.on('data', function (d) { s += d; });
      res.on('end', function () { var j; try { j = JSON.parse(s); } catch (e) { j = s; } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', function (e) { resolve({ status: 0, body: e.message }); });
    if (data) req.write(data);
    req.end();
  });
}

var fails = 0;
function check(label, ok, info) {
  if (!ok) fails++;
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + (info !== undefined && !ok ? ' ' + (typeof info === 'string' ? info : JSON.stringify(info).slice(0, 300)) : ''));
}
async function login(u, p) { var r = await call('POST', '/auth/login', { username: u, password: p || '1234' }); return r.body.token; }

async function main() {
  var admin = await login('admin');
  var director = await login('director');
  var planner = await login('planner');
  var security = await login('security');
  var farmer = await login('farmer5_1');
  check('logins', admin && director && planner && security && farmer);

  // ================================================================ AM
  console.log('-- authority management');
  check('planner has no authority management', (await call('GET', '/erp/am/overview', null, planner)).status === 403);
  check('security officer opens users', (await call('GET', '/erp/am/users', null, security)).status === 200);
  var me = (await call('GET', '/auth/me', null, planner)).body.user;
  check('planner permissions come from the PLANNER role', me && me.permissions && me.permissions.indexOf('erp_pl') >= 0 &&
    me.permissions.indexOf('erp_pl_approve') < 0, me && me.permissions);

  var orgs = (await call('GET', '/erp/am/orgs', null, admin)).body;
  check('12 organisations with codes', Array.isArray(orgs) && orgs.length >= 12 && orgs.every(function (o) { return o.code; }));
  var team = orgs.filter(function (o) { return o.level === 3; })[0];
  check('fourth level refused', (await call('POST', '/erp/am/orgs', { code: 'X' + SUFFIX, name: 'Too deep', parent_id: team.id }, admin)).status === 400);
  check('duplicate org code refused', (await call('POST', '/erp/am/orgs', { code: 'HQ', name: 'Dup', parent_id: 1 }, admin)).status === 409);
  var org = await call('POST', '/erp/am/orgs', { code: 'T' + SUFFIX, name: 'Test unit ' + SUFFIX, parent_id: 1, org_type: 'department' }, admin);
  check('organisation created', org.status === 200 && org.body.id, org.body);
  check('org cannot be its own parent', (await call('PUT', '/erp/am/orgs/' + org.body.id, { code: 'T' + SUFFIX, name: 'x', parent_id: org.body.id }, admin)).status === 400);

  var role = await call('POST', '/erp/am/roles', { code: 'LAND_' + SUFFIX, name: 'Land clerk', permissions: ['dashboard', 'erp_lm', 'no_such_key'] }, admin);
  check('role created', role.status === 200, role.body);
  var roles = (await call('GET', '/erp/am/roles', null, admin)).body;
  var landRole = roles.filter(function (r) { return r.id === role.body.id; })[0];
  check('unknown menu keys are dropped', landRole && landRole.permissions.join() === 'dashboard,erp_lm', landRole);
  check('builtin role cannot be deleted', (await call('DELETE', '/erp/am/roles/' + roles[0].id, null, admin)).status === 409);
  check('ADMIN role cannot be deactivated', (await call('PUT', '/erp/am/roles/' + roles.filter(function (r) { return r.code === 'ADMIN'; })[0].id,
    { status: 'inactive' }, admin)).status === 400);

  var uname = 'clerk' + SUFFIX;
  check('weak password refused', (await call('POST', '/erp/am/users', { username: uname, full_name: 'Clerk', department_id: org.body.id, password: '1' }, admin)).status === 400);
  var user = await call('POST', '/erp/am/users', { username: uname, full_name: 'Land Clerk', department_id: org.body.id, password: 'clerk1234',
    role: 'operator', role_ids: [role.body.id], direct_permissions: ['weather'] }, admin);
  check('user created with a role and a direct grant', user.status === 200, user.body);
  var clerk = await login(uname, 'clerk1234');
  var clerkMe = (await call('GET', '/auth/me', null, clerk)).body.user;
  check('effective permissions = role + direct', clerkMe.permissions && ['dashboard', 'erp_lm', 'weather'].every(function (k) { return clerkMe.permissions.indexOf(k) >= 0; }), clerkMe.permissions);
  check('clerk opens land management', (await call('GET', '/erp/lm/overview', null, clerk)).status === 200);
  check('clerk cannot open planning', (await call('GET', '/erp/pl/meta', null, clerk)).status === 403);
  check('org with members cannot be deleted', (await call('DELETE', '/erp/am/orgs/' + org.body.id, null, admin)).status === 409);

  // version-based user profiles (SAD 8.3): two people open the same user; the second save is refused instead of overwriting
  var uPath = '/erp/am/users/' + user.body.id;
  var v0 = (await call('GET', uPath, null, admin)).body.version;
  var saveA = await call('PUT', uPath, { phone: '010-1111', version: v0 }, admin);
  var saveB = await call('PUT', uPath, { phone: '010-2222', version: v0 }, security);
  var afterB = (await call('GET', uPath, null, admin)).body;
  check('user versions: the first save is taken and raises the version', saveA.status === 200 && saveA.body.version === v0 + 1, saveA.body);
  check('user versions: a save made on the older version is refused (409) and names the current one, nothing overwritten',
    saveB.status === 409 && /after you opened it/.test(saveB.body.error) && saveB.body.version === v0 + 1 && afterB.phone === '010-1111', { saveB: saveB.body, phone: afterB.phone });
  check('user versions: made again on the current version, it is taken',
    (await call('PUT', uPath, { phone: '010-2222', version: afterB.version }, security)).status === 200 && (await call('GET', uPath, null, admin)).body.phone === '010-2222');
  var vNow = (await call('GET', uPath, null, admin)).body.version;
  var both = await Promise.all([call('PUT', uPath, { email: 'a' + SUFFIX + '@farm.test', version: vNow }, admin), call('PUT', uPath, { email: 'b' + SUFFIX + '@farm.test', version: vNow }, admin)]);
  check('user versions: two saves on the same version at once, exactly one taken', both.map(function (x) { return x.status; }).sort().join() === '200,409', both.map(function (x) { return [x.status, x.body]; }));
  await login(uname, 'clerk1234');
  check('user versions: signing in does not count as a change', (await call('GET', uPath, null, admin)).body.version === vNow + 1);

  check('deactivation needs a reason', (await call('POST', '/erp/am/users/' + user.body.id + '/active', { active: false }, admin)).status === 400);
  check('no self-deactivation', (await call('POST', '/erp/am/users/1/active', { active: false, reason: 'x' }, admin)).status === 400);
  check('user deactivated', (await call('POST', '/erp/am/users/' + user.body.id + '/active', { active: false, reason: 'Left the farm' }, admin)).status === 200);
  check('deactivated token rejected', (await call('GET', '/erp/lm/overview', null, clerk)).status === 401);
  check('deactivated login refused', (await call('POST', '/auth/login', { username: uname, password: 'clerk1234' })).status === 403);
  await call('POST', '/erp/am/users/' + user.body.id + '/active', { active: true }, admin);
  check('reactivated login works', !!(await login(uname, 'clerk1234')));
  var act = (await call('GET', '/erp/am/users/' + user.body.id + '/activity', null, admin)).body;
  check('user activity has logins', act && act.logins && act.logins.length >= 2, act);

  // ---- account management is no way to more rights (review: security officer holds erp_am, backup, dashboard, system)
  var secMe = (await call('GET', '/auth/me', null, security)).body.user;
  check('rights: nobody changes their own permissions', (await call('PUT', '/erp/am/users/' + secMe.id, { direct_permissions: ['restore'] }, security)).status === 403);
  check('rights: a non-admin grants only permissions it holds', (await call('PUT', uPath, { direct_permissions: ['weather', 'restore'] }, security)).status === 403 &&
    (await call('PUT', uPath, { direct_permissions: ['weather', 'system'] }, security)).status === 200 &&
    (await call('PUT', uPath, { direct_permissions: ['weather'] }, security)).status === 200);
  var adminRole = ((await call('GET', '/erp/am/roles', null, admin)).body || []).find(function (r) { return r.code === 'ADMIN'; });
  check('rights: only an administrator assigns the administrator role', adminRole && (await call('PUT', uPath, { role_ids: [role.body.id, adminRole.id] }, security)).status === 403);
  var landKeys = ((await call('GET', '/erp/am/roles', null, admin)).body || []).find(function (r) { return r.id === role.body.id; }).permissions;
  check('rights: a non-admin adds to a role only permissions it holds', (await call('PUT', '/erp/am/roles/' + role.body.id, { permissions: landKeys.concat(['restore']) }, security)).status === 403);
  check('rights: a non-admin cannot reset an administrator\'s password or edit the account',
    (await call('POST', '/erp/am/users/1/password', { password: '1234' }, security)).status === 403 && (await call('PUT', '/erp/am/users/1', { phone: '000' }, security)).status === 403);
  // a password change ends the sessions opened before it
  var before = await login(uname, 'clerk1234');
  check('sessions: the token works before the password change', (await call('GET', '/auth/me', null, before)).status === 200);
  await call('POST', uPath + '/password', { password: 'clerk1234' }, admin);
  check('sessions: a token from before a password change is refused, a new sign-in works', (await call('GET', '/auth/me', null, before)).status === 401 && !!(await login(uname, 'clerk1234')));
  var wsClose = await new Promise(function (resolve) {
    var WS = require('ws');
    var sock = new WS('ws://127.0.0.1:' + PORT + '/ws?token=' + encodeURIComponent(before));
    var t = setTimeout(function () { sock.terminate(); resolve({ code: 'still open' }); }, 3000);
    sock.on('close', function (code, reason) { clearTimeout(t); resolve({ code: code, reason: String(reason) }); });
    sock.on('error', function () { /* the close follows */ });
  });
  check('sessions: the live connection (WebSocket) refuses it too', wsClose.code === 4401 && /password/.test(wsClose.reason), wsClose);
  // sign-in attempts sent at once cannot get past the lockout
  var maxFails = (await call('GET', '/erp/am/security', null, admin)).body.maxFailedLogins;
  var burst = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(function () { return call('POST', '/auth/login', { username: 'tst_nouser_' + SUFFIX, password: 'wrong-' + SUFFIX }); }));
  var c401 = burst.filter(function (x) { return x.status === 401; }).length;
  check('lockout: of 8 attempts at once at most ' + maxFails + ' are tried, the rest are locked out', c401 <= maxFails && burst.filter(function (x) { return x.status === 423; }).length === 8 - c401,
    burst.map(function (x) { return x.status; }));
  // backups: where they go is an administrator's choice, and never a folder the server publishes
  check('backups: a non-admin cannot move the backup folder', (await call('PUT', '/backup/settings', { dir: require('os').tmpdir() }, security)).status === 403);
  var bkDir = (await call('GET', '/backup/settings', null, admin)).body.dir;
  var pub = await call('PUT', '/backup/settings', { dir: require('path').join(__dirname, '..', 'assets', 'tst-backups') }, admin);
  if (pub.status === 200) await call('PUT', '/backup/settings', { dir: bkDir }, admin); // put it back if the check ever fails
  check('backups: not into a folder the server publishes', pub.status === 400 && /publishes/.test(pub.body.error), pub.body);

  check('security range checked', (await call('PUT', '/erp/am/security', { lockoutMinutes: 0 }, admin)).status === 400);
  check('security settings saved', (await call('PUT', '/erp/am/security', { lockoutMinutes: 30 }, admin)).status === 200);

  // ================================================================ LM
  console.log('-- land management');
  var reg = (await call('GET', '/erp/lm/register', null, planner)).body;
  var fieldsReg = reg.filter(function (r) { return r.kind === 'field'; });
  check('register: 48 fields and parcels with outlines', fieldsReg.length === 48 && reg.length > 48 && reg.every(function (r) { return r.points; }));
  var lmo = (await call('GET', '/erp/lm/overview', null, planner)).body;
  check('land overview totals', lmo.total_ha > 0 && lmo.by_class.length && lmo.by_grade.length);
  var unit = (await call('GET', '/erp/lm/units/F-01', null, planner)).body;
  check('unit card: soil tests, history, plans', unit.soil_tests.length >= 3 && unit.crop_history.length >= 1 && unit.planned.length >= 1, unit);
  var latest = unit.soil_tests[0];
  check('latest soil test matches field record', latest && Number(latest.ph) === Number(unit.ph), [latest && latest.ph, unit.ph]);

  var today = new Date();
  var ymd = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  check('soil: sand+silt+clay must be 100', (await call('POST', '/erp/lm/soil', { field_id: 2, sample_date: ymd, sand_pct: 50, silt_pct: 50, clay_pct: 50 }, planner)).status === 400);
  check('soil: future date refused', (await call('POST', '/erp/lm/soil', { field_id: 2, sample_date: '2099-01-01', ph: 6 }, planner)).status === 400);
  var soil = await call('POST', '/erp/lm/soil', { field_id: 2, sample_date: ymd, ph: 6.4, organic_matter: 2.5, sand_pct: 30, silt_pct: 38, clay_pct: 32 }, planner);
  check('soil test recorded, texture derived', soil.status === 200 && soil.body.texture === 'clay loam', soil.body);
  var f2 = (await call('GET', '/erp/lm/units/F-02', null, planner)).body;
  check('field record follows the newest test', Number(f2.ph) === 6.4 && Number(f2.organic_matter) === 2.5, [f2.ph, f2.organic_matter]);

  var g = f2.grade;
  var ch = await call('PUT', '/erp/lm/fields/2', { grade: g === 5 ? 4 : g + 1, reason: 'test regrading' }, planner);
  check('grading change logged', ch.status === 200 && ch.body.events === 1, ch.body);
  await call('PUT', '/erp/lm/fields/2', { grade: g }, planner);
  check('seed field must stay allocated', (await call('PUT', '/erp/lm/fields/2', { department_id: '' }, planner)).status === 400);
  var ev = await call('POST', '/erp/lm/events', { feature_code: 'P-01', event_date: ymd, event_type: 'improvement', title: 'Test drainage', cost: 100, state: 'planned' }, planner);
  check('land work recorded', ev.status === 200, ev.body);
  check('recorded change cannot be edited', (await call('GET', '/erp/lm/events?type=grading', null, planner)).body.length > 0 &&
    (await call('PUT', '/erp/lm/events/' + (await call('GET', '/erp/lm/events?type=grading', null, planner)).body[0].id, { state: 'done' }, planner)).status === 409);

  // ================================================================ PL
  console.log('-- planning');
  var meta = (await call('GET', '/erp/pl/meta', null, planner)).body;
  check('planning meta', meta.cultivars.length >= 6 && meta.seasons.length === 2 && meta.can.edit && !meta.can.approve, meta.can);
  var year = new Date().getFullYear();
  var tree = (await call('GET', '/erp/pl/tree?year=' + year, null, planner)).body;
  var cur = tree.current;
  check('current year: approved v2 with 2 seasonal plans', cur && cur.version === 2 && cur.status === 'approved' && cur.children.length === 2, cur);
  check('v1 is superseded', tree.plans.some(function (p) { return p.version === 1 && p.status === 'superseded'; }));
  var plan = (await call('GET', '/erp/pl/plans/' + cur.id, null, planner)).body;
  check('plan detail: lines, targets, summary', plan.lines.length === 48 && plan.targets.length > 10 && plan.summary.crops.length === 2, plan.summary && plan.summary.totals);
  var res = plan.resource_totals.map(function (r) { return r.resource_type; }).sort().join();
  check('resources: labour, machinery, materials, water, funding', res === 'funding,labor,machinery,material,water', res);
  check('water balance by month', plan.water.length === 12 && plan.water.some(function (m) { return m.required_m3 > 0; }));
  check('approved plan is read-only', (await call('PUT', '/erp/pl/plans/' + cur.id + '/lines', { lines: [] }, planner)).status === 409);
  check('MES schedules linked to the plan', plan.mes_plans.length >= 1);

  var suit = (await call('GET', '/erp/pl/suitability', null, planner)).body;
  var riceField = suit.filter(function (s) { return s.crop === 'rice'; })[0];
  check('rice impossible on a dry field, wheat penalised on paddy', riceField.options.filter(function (o) { return o.crop === 'wheat'; })[0].score < 1 &&
    suit.filter(function (s) { return s.crop === 'wheat'; })[0].options.filter(function (o) { return o.crop === 'rice'; }).every(function (o) { return o.score === 0; }));

  // a fresh future year: no ERP plan -> MES waits
  var tyear = 2040 + Number(SUFFIX) % 55;
  for (var k = 0; k < 55; k++) {
    var t = (await call('GET', '/erp/pl/tree?year=' + tyear, null, planner)).body;
    if (!t.plans.length) break;
    tyear = 2040 + ((tyear - 2040 + 1) % 55);
  }
  var mesWait = (await call('GET', '/plans/annual?year=' + tyear, null, director)).body;
  check('MES waits for the ERP annual plan', mesWait.waiting_for_erp === true && mesWait.plans.length === 0, mesWait);

  var created = await call('POST', '/erp/pl/plans', { year: tyear, notes: 'test plan' }, planner);
  check('annual plan created', created.status === 200, created.body);
  var pid = created.body.id;
  check('second plan for the year refused', (await call('POST', '/erp/pl/plans', { year: tyear }, planner)).status === 409);
  var p = (await call('GET', '/erp/pl/plans/' + pid, null, planner)).body;
  check('draft from current allocation', p.status === 'draft' && p.lines.length === 48 && p.can.edit && p.can.submit, p.can);

  var lines = p.lines.map(function (l) { return { field_id: l.field_id, cultivar_id: l.cultivar_id, area_ha: l.area_ha, department_id: l.department_id }; });
  var bad = lines.slice();
  bad[0] = Object.assign({}, bad[0], { area_ha: 999 });
  check('area above field refused', (await call('PUT', '/erp/pl/plans/' + pid + '/lines', { lines: bad }, planner)).status === 400);
  var wheatLine = p.lines.filter(function (l) { return l.crop === 'wheat'; })[0];
  var bad2 = lines.map(function (l) { return l.field_id === wheatLine.field_id ? Object.assign({}, l, { cultivar_id: 1 }) : l; });
  check('rice on a dry wheat field refused', (await call('PUT', '/erp/pl/plans/' + pid + '/lines', { lines: bad2 }, planner)).status === 400);
  check('duplicate field refused', (await call('PUT', '/erp/pl/plans/' + pid + '/lines', { lines: lines.concat([lines[0]]) }, planner)).status === 400);
  var saved = await call('PUT', '/erp/pl/plans/' + pid + '/lines', { lines: lines.slice(0, 47) }, planner);
  check('crop allocation saved', saved.status === 200 && saved.body.lines.length === 47, saved.body.error);

  var sug = (await call('POST', '/erp/pl/plans/' + pid + '/suggest', { max_share: 0.5 }, planner)).body;
  var shares = {};
  sug.lines.forEach(function (l) { shares[l.cultivar_id] = (shares[l.cultivar_id] || 0) + l.area_ha; });
  var cropArea = {};
  sug.lines.forEach(function (l) { cropArea[l.crop] = (cropArea[l.crop] || 0) + l.area_ha; });
  var capOk = sug.lines.every(function (l) { return shares[l.cultivar_id] <= cropArea[l.crop] * 0.5 + 0.01; });
  check('optimised varieties respect the 50 % share', capOk && !sug.applied, shares);
  check('optimisation does not lower revenue', sug.after.revenue >= sug.before.revenue * 0.98, [sug.before.revenue, sug.after.revenue]);
  check('suggestion applied', (await call('POST', '/erp/pl/plans/' + pid + '/suggest', { max_share: 0.5, apply: true }, planner)).body.applied === true);

  var tg = await call('PUT', '/erp/pl/plans/' + pid + '/targets', { targets: [
    { section: 'vegetables', item: 'Cabbage', area_ha: 2, quantity: 70, unit: 't' },
    { section: 'livestock', item: 'Milk', quantity: 150, unit: 't' }] }, planner);
  check('production targets saved', tg.status === 200 && tg.body.targets.length === 2, tg.body.error);
  check('unknown target section refused', (await call('PUT', '/erp/pl/plans/' + pid + '/targets', { targets: [{ section: 'mining', item: 'x', quantity: 1, unit: 't' }] }, planner)).status === 400);

  check('planner cannot approve', (await call('POST', '/erp/pl/plans/' + pid + '/decide', { decision: 'approve' }, planner)).status === 403);
  var sub = await call('POST', '/erp/pl/plans/' + pid + '/submit', {}, planner);
  check('submitted for approval', sub.status === 200, sub.body);
  var queue = (await call('GET', '/erp/pl/approvals', null, director)).body;
  check('in the director\'s approval queue', queue.pending.some(function (q) { return q.id === pid && q.can_decide && q.funding > 0; }));
  check('pending plan is read-only', (await call('PUT', '/erp/pl/plans/' + pid, { name: 'x' }, planner)).status === 409);
  check('rejection needs a reason', (await call('POST', '/erp/pl/plans/' + pid + '/decide', { decision: 'reject' }, director)).status === 400);
  check('rejected', (await call('POST', '/erp/pl/plans/' + pid + '/decide', { decision: 'reject', comment: 'Too little wheat' }, director)).body.status === 'rejected');
  check('rejected plan editable again', (await call('PUT', '/erp/pl/plans/' + pid, { name: 'Annual plan ' + tyear + ' (corrected)' }, planner)).status === 200);
  await call('POST', '/erp/pl/plans/' + pid + '/submit', {}, planner);
  var appr = await call('POST', '/erp/pl/plans/' + pid + '/decide', { decision: 'approve', comment: 'OK' }, director);
  check('approved', appr.body.status === 'approved', appr.body);

  var mes = (await call('GET', '/plans/annual?year=' + tyear, null, director)).body;
  check('MES annual variants built from the ERP plan', mes.plans.length >= 2 && mes.plans.every(function (m) { return m.erp_plan_id === pid; }) && !mes.erp_outdated, mes.erp_plan);
  var mesArea = mes.plans[0].tasks.filter(function (t) { return t.process === 'Harvesting'; }).reduce(function (a, t) { return a + t.planned_qty; }, 0);
  var erpRice = (await call('GET', '/erp/pl/plans/' + pid, null, planner)).body.summary.crops.filter(function (c) { return c.crop === 'rice'; })[0].area_ha;
  check('MES rice area = ERP rice area', Math.abs(mesArea - erpRice) < 0.05, [mesArea, erpRice]);

  var sea = await call('POST', '/erp/pl/plans/' + pid + '/seasonal', {}, planner);
  check('seasonal plans created', sea.status === 200 && sea.body.created.length === 2, sea.body);
  check('seasonal plans not duplicated', (await call('POST', '/erp/pl/plans/' + pid + '/seasonal', {}, planner)).body.created.length === 0);
  var wheatPlan = (await call('GET', '/erp/pl/plans/' + sea.body.created.filter(function (c) { return c.crop === 'wheat'; })[0].id, null, planner)).body;
  check('wheat season starts the autumn before', wheatPlan.period_start === (tyear - 1) + '-09-01' && wheatPlan.lines.every(function (l) { return l.crop === 'wheat' && l.sowing_date; }), wheatPlan.period_start);

  check('revision needs a reason', (await call('POST', '/erp/pl/plans/' + pid + '/revise', {}, planner)).status === 400);
  var rev = await call('POST', '/erp/pl/plans/' + pid + '/revise', { comment: 'More maize' }, planner);
  check('revision v2 created', rev.status === 200, rev.body);
  check('only one open revision', (await call('POST', '/erp/pl/plans/' + pid + '/revise', { comment: 'again' }, planner)).status === 409);
  await call('POST', '/erp/pl/plans/' + rev.body.id + '/submit', {}, planner);
  check('revision approved', (await call('POST', '/erp/pl/plans/' + rev.body.id + '/decide', { decision: 'approve', comment: 'v2 OK' }, director)).status === 200);
  var v1 = (await call('GET', '/erp/pl/plans/' + pid, null, planner)).body;
  check('old version superseded', v1.status === 'superseded' && v1.newer_version && v1.newer_version.version === 2, v1.status);
  var mes2 = (await call('GET', '/plans/annual?year=' + tyear, null, director)).body;
  check('MES flags its variants as outdated', mes2.erp_outdated === true && mes2.can_regenerate === true);
  var regen = await call('POST', '/plans/annual/regenerate', { year: tyear }, director);
  check('MES variants rebuilt from v2', regen.status === 200 && (await call('GET', '/plans/annual?year=' + tyear, null, director)).body.erp_outdated === false, regen.body);
  var hist = (await call('GET', '/erp/pl/history?plan_no=PL-' + tyear + '-A', null, planner)).body;
  var actions = hist.map(function (x) { return x.action; });
  check('history: created, rejected, approved, revised, superseded', ['created', 'rejected', 'approved', 'revised', 'superseded'].every(function (a) { return actions.indexOf(a) >= 0; }), actions);

  // self-approval: a planner-director (here: director prepares and submits) may not decide on their own plan
  var dir2 = await call('POST', '/erp/pl/plans/' + rev.body.id + '/revise', { comment: 'director revision' }, director);
  if (dir2.status === 200) {
    await call('POST', '/erp/pl/plans/' + dir2.body.id + '/submit', {}, director);
    check('no approval of one\'s own submission', (await call('POST', '/erp/pl/plans/' + dir2.body.id + '/decide', { decision: 'approve' }, director)).status === 403);
    check('withdrawn by the submitter', (await call('POST', '/erp/pl/plans/' + dir2.body.id + '/withdraw', {}, director)).status === 200);
  } else {
    check('director revision', false, dir2.body);
  }

  var review = (await call('GET', '/erp/pl/review?year=' + (year - 1), null, planner)).body;
  check('review of last year: recorded yields vs plan', review.plan && review.crops.length === 2 && review.fields.every(function (f) { return f.actual_t_ha !== null; }), review.message);
  var reviewNow = (await call('GET', '/erp/pl/review?year=' + year, null, planner)).body;
  check('review of this year: MES execution', reviewNow.execution.length > 0 && reviewNow.mes_plan, reviewNow.mes_plan);

  var crops = (await call('GET', '/erp/pl/crops', null, planner)).body;
  check('crops and varieties', crops.crops.length >= 2 && crops.cultivars.every(function (c) { return c.code && c.ph_min < c.ph_max; }));
  var newVar = await call('POST', '/erp/pl/varieties', { crop: 'rice', code: 'RT-' + SUFFIX, name: 'Test rice ' + SUFFIX, color: '#336699', maturity_days: 130,
    potential_yield: 7.5, seed_price: 1380, ph_min: 5.2, ph_max: 7.0 }, planner);
  check('variety added', newVar.status === 200, newVar.body);
  check('bad pH range refused', (await call('PUT', '/erp/pl/varieties/' + newVar.body.id, { ph_min: 8, ph_max: 6 }, planner)).status === 400);
  check('variety withdrawn', (await call('PUT', '/erp/pl/varieties/' + newVar.body.id, { status: 'inactive' }, planner)).status === 200);
  check('variety in use cannot be withdrawn', (await call('PUT', '/erp/pl/varieties/2', { status: 'inactive' }, planner)).status === 409);
  check('farmer has no planning access', (await call('GET', '/erp/pl/tree', null, farmer)).status === 403);

  // the test user, role, unit and variety are not kept in the farm database (the API only deactivates or withdraws them)
  var cleanup = require('./cleanup');
  var removed = await cleanup.erpTest(SUFFIX);
  var plansGone = await cleanup.testPlans(tyear);
  check('the test plans of ' + tyear + ' are removed afterwards', typeof plansGone === 'number' && plansGone > 0, plansGone);
  cleanup.end();
  check('test records removed from the farm database', removed.length >= 3 && removed.every(function (r) { return /deleted/.test(r); }), removed);

  console.log(fails ? '\n' + fails + ' CHECK(S) FAILED' : '\nALL PASSED');
  process.exitCode = fails ? 1 : 0;
}

main().catch(function (e) { console.error(e); process.exitCode = 1; });
