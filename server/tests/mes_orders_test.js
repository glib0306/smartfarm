// Phase 3 MES production orders test (needs the running SmartFarm server): node server/tests/mes_orders_test.js [port]
// Covers daily order generation from the approved 5-day plans, the ten-status life cycle and its business rules,
// permissions and scope (team leader, division head, assigned farmer), progress reports, automatic delay detection,
// the roll-up of actual quantities into the 5-day plan, monitoring and the report of actual results to ERP.
// Safe to re-run: every test order is new; daily generation uses the next day without orders (or is skipped).
var http = require('http');
var WebSocket = require('ws');
var PORT = process.argv[2] || process.env.APP_PORT || 4000;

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
// a WebSocket client on the given channels; it keeps what it receives
function socket(token, channels) {
  return new Promise(function (resolve) {
    var ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws?token=' + token);
    ws.messages = [];
    ws.on('message', function (m) { ws.messages.push(JSON.parse(m)); });
    ws.on('open', function () { ws.send(JSON.stringify({ type: 'subscribe', channels: channels })); setTimeout(function () { resolve(ws); }, 300); });
    ws.on('error', function () { resolve(ws); });
  });
}
function waitFor(ws, pred, ms) {
  var until = Date.now() + ms;
  return new Promise(function (resolve) {
    (function look() {
      var m = ws.messages.filter(pred)[0];
      if (m || Date.now() > until) return resolve(m || null);
      setTimeout(look, 50);
    })();
  });
}
async function login(u) { var r = await call('POST', '/auth/login', { username: u, password: '1234' }); return r.body.token; }
function pad(n) { return (n < 10 ? '0' : '') + n; }
function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function addDays(n) { var d = new Date(); d.setDate(d.getDate() + n); return ymd(d); }
var TODAY = addDays(0);
var TOMORROW = addDays(1);

async function main() {
  var admin = await login('admin');
  var director = await login('director');
  var wheatDiv = await login('wheat_div');
  var riceDiv = await login('rice_div');
  var leader7 = await login('leader7');
  var leader5 = await login('leader5');
  var farmer = await login('farmer7_1');
  var farmer2 = await login('farmer7_2');
  var security = await login('security');
  check('logins', admin && director && wheatDiv && riceDiv && leader7 && leader5 && farmer && farmer2 && security);

  // ================================================================ access and scope
  console.log('-- access and scope');
  check('no orders permission: 403', (await call('GET', '/orders', null, security)).status === 403);
  var opt = (await call('GET', '/orders/options?department_id=7', null, leader7)).body;
  check('leader options: own team only, may manage, may not approve', opt.departments && opt.departments.length === 1 && opt.departments[0].id === 7 &&
    opt.can.manage && !opt.can.approve, opt.can);
  check('ten statuses', opt.statuses.length === 10 && opt.statuses[0] === 'draft' && opt.statuses[9] === 'cancelled');
  var wopt = (await call('GET', '/orders/options', null, wheatDiv)).body;
  check('division head sees its two wheat teams and may approve', wopt.departments.map(function (d) { return d.id; }).sort().join() === '7,8' && wopt.can.approve, wopt.departments);
  var farmerId = (await call('GET', '/auth/me', null, farmer)).body.user.id;
  check('team workers offered', opt.workers.some(function (w) { return w.id === farmerId; }));

  var list = (await call('GET', '/orders?from=' + addDays(-14) + '&to=' + TOMORROW, null, leader7)).body;
  check('leader lists orders of team 7 only', list.orders.length > 0 && list.orders.every(function (o) { return o.department_id === 7; }), list.orders.length);
  var all = (await call('GET', '/orders?from=' + addDays(-14) + '&to=' + TOMORROW, null, director)).body;
  check('director sees every team', all.orders.length > list.orders.length && all.orders.some(function (o) { return o.department_id === 5; }));
  check('status counts add up', Object.keys(all.counts).reduce(function (a, k) { return a + all.counts[k]; }, 0) === all.orders.length);
  var foreign = all.orders.filter(function (o) { return o.department_id === 7; })[0];
  check('leader of another team cannot open the order', (await call('GET', '/orders/' + foreign.id, null, leader5)).status === 403);
  var fl = (await call('GET', '/orders?from=' + addDays(-14) + '&to=' + TOMORROW, null, farmer)).body;
  check('farmer lists only orders assigned to them', fl.orders.length > 0 && fl.orders.length < list.orders.length && fl.orders.every(function (o) { return o.assigned_to_me; }));
  var notMine = list.orders.filter(function (o) { return !fl.orders.some(function (x) { return x.id === o.id; }); })[0];
  if (notMine) check('farmer cannot open an order not assigned to them', (await call('GET', '/orders/' + notMine.id, null, farmer)).status === 403);

  var d = (await call('GET', '/orders/' + foreign.id, null, director)).body;
  check('order detail carries the 16 order items', ['order_no', 'origin', 'order_date', 'department_name', 'category', 'process', 'crop', 'field_id', 'planned_qty',
    'planned_start', 'planned_end', 'priority', 'instructions', 'quality_requirements', 'status', 'created_by'].every(function (k) { return k in d; }), Object.keys(d));
  check('daily order linked to its 5-day plan task', d.origin !== 'daily' || (d.plan_id && d.task && d.task.planned_qty > 0), d.task);
  check('order history recorded', Array.isArray(d.events) && d.events.length > 0 && d.events[0].action === 'created');

  // ================================================================ daily order generation
  console.log('-- daily order generation');
  check('no orders for past days', (await call('POST', '/orders/generate', { date: addDays(-1), department_id: 7 }, leader7)).status === 400);
  check('farmer cannot issue orders', (await call('POST', '/orders/generate', { date: TOMORROW, department_id: 7 }, farmer)).status === 403);
  check('leader cannot issue for another team', (await call('POST', '/orders/generate', { date: TOMORROW, department_id: 5 }, leader7)).status === 403);
  // today is issued first (the seed data may not reach today), so the second issue must create nothing
  await call('POST', '/orders/generate', { date: TODAY, department_id: 7 }, leader7);
  var again = await call('POST', '/orders/generate', { date: TODAY, department_id: 7 }, leader7);
  check('issuing an issued day creates nothing', again.status === 200 && again.body.created === 0, again.body);
  var gen = null;
  for (var off = 2; off <= 5 && !gen; off++) {
    var r = await call('POST', '/orders/generate', { date: addDays(off), department_id: 7 }, leader7);
    if (r.status === 200 && r.body.created > 0) gen = { day: addDays(off), r: r.body };
  }
  if (!gen) console.log('SKIP generation of a new day (no approved 5-day plan covers the next days without orders)');
  else {
    var go = (await call('GET', '/orders?date=' + gen.day + '&department_id=7', null, leader7)).body.orders.filter(function (o) { return o.origin === 'daily'; });
    check('generated orders are approved (5-day plan approval)', go.length === gen.r.created && go.every(function (o) { return o.status === 'approved' && o.plan_task_id; }), go);
    check('generated orders have employees', go.every(function (o) { return o.workers > 0; }));
    check('order numbers PO-YYYYMMDD-NNN', go.every(function (o) { return o.order_no.indexOf('PO-' + gen.day.replace(/-/g, '') + '-') === 0; }));
    var gd = (await call('GET', '/orders/' + go[0].id, null, leader7)).body;
    check('generated order has quality requirements and instructions', gd.quality_requirements && gd.instructions);
    check('second issue of the same day refused quietly', (await call('POST', '/orders/generate', { date: gen.day, department_id: 7 }, leader7)).body.created === 0);
  }

  // ================================================================ ad-hoc order life cycle
  console.log('-- ad-hoc order life cycle');
  var base = { category: 'fruit', process: 'Test pruning ' + Date.now(), department_id: 7, order_date: TOMORROW, planned_qty: 2, unit: 'ha',
    feature_code: 'ORCH', workers: [{ user_id: farmerId, planned_hours: 8 }] };
  check('farmer cannot create orders', (await call('POST', '/orders', base, farmer)).status === 403);
  check('unknown category refused', (await call('POST', '/orders', Object.assign({}, base, { category: 'magic' }), leader7)).status === 400);
  check('quantity above the field area refused', (await call('POST', '/orders', Object.assign({}, base, { category: 'weeding', field_id: 30, planned_qty: 500 }), leader7)).status === 400);
  check('order for another team refused', (await call('POST', '/orders', Object.assign({}, base, { department_id: 5 }), leader7)).status === 403);
  check('completion before start refused', (await call('POST', '/orders', Object.assign({}, base, { planned_start: TOMORROW + ' 12:00:00', planned_end: TOMORROW + ' 09:00:00' }), leader7)).status === 400);
  var repair = wopt.equipment.filter(function (e) { return e.status === 'repair'; })[0];
  if (repair) check('machine under repair cannot be assigned', (await call('POST', '/orders', Object.assign({}, base, { machines: [{ equipment_id: repair.id, planned_hours: 2 }] }), leader7)).status === 400);
  var c = await call('POST', '/orders', base, leader7);
  check('ad-hoc order created as draft', c.status === 200 && c.body.status === 'draft' && c.body.origin === 'adhoc', c.body);
  var o = c.body;
  check('standard quality requirement filled in', /pruning|fruit/i.test(o.quality_requirements));
  check('creator cannot approve a draft', o.actions.indexOf('approve') < 0 && (await call('POST', '/orders/' + o.id + '/approve', {}, leader7)).status === 409);
  var e = await call('PUT', '/orders/' + o.id, { planned_qty: 2.5, comment: 'More rows' }, leader7);
  check('draft revised', e.status === 200 && e.body.planned_qty === 2.5 && e.body.events.some(function (x) { return x.action === 'revised'; }), e.body);
  check('submit', (await call('POST', '/orders/' + o.id + '/submit', {}, leader7)).body.status === 'pending');
  check('team leader cannot approve (no orders_approve)', (await call('POST', '/orders/' + o.id + '/approve', {}, leader7)).status === 409);
  check('rice division head cannot approve a wheat order', (await call('POST', '/orders/' + o.id + '/approve', {}, riceDiv)).status === 403);
  check('rejection needs a reason', (await call('POST', '/orders/' + o.id + '/reject', {}, wheatDiv)).status === 400);
  var rj = await call('POST', '/orders/' + o.id + '/reject', { comment: 'Add the second row' }, wheatDiv);
  check('rejected back to draft', rj.body.status === 'draft', rj.body);
  await call('POST', '/orders/' + o.id + '/submit', {}, leader7);
  var ap = await call('POST', '/orders/' + o.id + '/approve', { comment: 'ok' }, wheatDiv);
  check('division head approves', ap.body.status === 'approved' && ap.body.approved_by_name, ap.body);
  check('pending -> running not allowed (start before release)', (await call('POST', '/orders/' + o.id + '/start', {}, farmer)).status === 409);
  check('schedule', (await call('POST', '/orders/' + o.id + '/schedule', {}, leader7)).body.status === 'scheduled');
  check('release to the field', (await call('POST', '/orders/' + o.id + '/release', {}, leader7)).body.status === 'ready');
  check('unassigned farmer cannot start', [403, 409].indexOf((await call('POST', '/orders/' + o.id + '/start', {}, farmer2)).status) >= 0);
  var ws = await socket(admin, ['mes.events']);
  var st = await call('POST', '/orders/' + o.id + '/start', {}, farmer);
  check('assigned farmer starts the work', st.body.status === 'running' && st.body.actual_start, st.body);
  var started = await waitFor(ws, function (m) { return m.event === 'order-status-changed' && m.data.id === o.id && m.data.status === 'running'; }, 3000);
  check('the start goes out on mes.events from the event bus', started && started.data.type === 'mes.order.status_changed' && started.data.event_id > 0 && started.data.from === 'ready', started);
  check('progress must be positive', (await call('POST', '/orders/' + o.id + '/progress', { qty: 0 }, farmer)).status === 400);
  var pr = await call('POST', '/orders/' + o.id + '/progress', { qty: 1.2, hours: 4, notes: 'first rows' }, farmer);
  check('farmer reports progress', pr.status === 200 && pr.body.actual_qty === 1.2 && pr.body.progress.length === 1, pr.body);
  var prog = await waitFor(ws, function (m) { return m.event === 'order-progress' && m.data.id === o.id; }, 3000);
  check('the progress goes out on mes.events once, with its bus event', prog && prog.data.qty === 1.2 && prog.data.type === 'mes.order.progress' &&
    ws.messages.filter(function (m) { return m.event === 'order-progress' && m.data.id === o.id; }).length === 1, prog);
  check('a refused report sends nothing', (await call('POST', '/orders/' + o.id + '/progress', { qty: 0 }, farmer)).status === 400 &&
    ws.messages.filter(function (m) { return m.event === 'order-progress' && m.data.id === o.id; }).length === 1);
  ws.close();
  check('progress above 150 % refused', (await call('POST', '/orders/' + o.id + '/progress', { qty: 5 }, farmer)).status === 400);
  check('pause needs a reason', (await call('POST', '/orders/' + o.id + '/pause', {}, farmer)).status === 400);
  check('pause', (await call('POST', '/orders/' + o.id + '/pause', { comment: 'Rain' }, farmer)).body.status === 'paused');
  check('progress not reported while paused', (await call('POST', '/orders/' + o.id + '/progress', { qty: 0.5 }, farmer)).status === 409);
  check('resume', (await call('POST', '/orders/' + o.id + '/resume', {}, farmer)).body.status === 'running');
  check('farmer cannot complete (team leader does)', (await call('POST', '/orders/' + o.id + '/complete', { actual_qty: 2.5 }, farmer)).status === 409);
  var dev = await call('POST', '/orders/' + o.id + '/complete', { actual_qty: 1.9 }, leader7);
  check('deviation beyond tolerance needs an explanation', dev.status === 400 && dev.body.deviation, dev.body);
  var done = await call('POST', '/orders/' + o.id + '/complete', { actual_qty: 1.9, quality_result: 'rework', comment: 'Two rows left for next week' }, leader7);
  check('completed with actuals', done.body.status === 'completed' && done.body.actual_qty === 1.9 && done.body.quality_result === 'rework' && done.body.actual_end, done.body);
  check('worked hours recorded', done.body.worker_list.every(function (w) { return w.actual_hours > 0; }), done.body.worker_list);
  check('completed is final', done.body.actions.length === 0 && (await call('POST', '/orders/' + o.id + '/cancel', { comment: 'x' }, director)).status === 409);
  var acts = done.body.events.map(function (x) { return x.action; });
  check('full history kept', ['created', 'revised', 'submit', 'reject', 'approve', 'schedule', 'release', 'start', 'pause', 'resume', 'complete']
    .every(function (a) { return acts.indexOf(a) >= 0; }), acts);
  check('completed order cannot be edited', (await call('PUT', '/orders/' + o.id, { planned_qty: 3 }, leader7)).status === 409);

  // schedule rules and cancellation
  var n2 = (await call('POST', '/orders', Object.assign({}, base, { workers: [] }), leader7)).body;
  await call('POST', '/orders/' + n2.id + '/submit', {}, leader7);
  await call('POST', '/orders/' + n2.id + '/approve', {}, director);
  var noW = await call('POST', '/orders/' + n2.id + '/schedule', {}, leader7);
  check('no scheduling without employees', noW.status === 409, noW.body);
  check('team leader cannot cancel an approved order', (await call('POST', '/orders/' + n2.id + '/cancel', { comment: 'x' }, leader7)).status === 409);
  check('cancel needs a reason', (await call('POST', '/orders/' + n2.id + '/cancel', {}, director)).status === 400);
  var cn = await call('POST', '/orders/' + n2.id + '/cancel', { comment: 'Not needed this week' }, director);
  check('approver cancels an approved order', cn.body.status === 'cancelled' && cn.body.cancel_reason === 'Not needed this week', cn.body);

  // ================================================================ parallel requests and bounds (review of the order chain)
  console.log('-- parallel requests and bounds');
  async function runningOrder() {
    var x = (await call('POST', '/orders', base, leader7)).body;
    await call('POST', '/orders/' + x.id + '/submit', {}, leader7);
    await call('POST', '/orders/' + x.id + '/approve', {}, director);
    await call('POST', '/orders/' + x.id + '/schedule', {}, leader7);
    await call('POST', '/orders/' + x.id + '/release', {}, leader7);
    return (await call('POST', '/orders/' + x.id + '/start', {}, farmer)).body;
  }
  var r1 = await runningOrder();
  check('a running order for the parallel checks', r1.status === 'running', r1.status);
  var two = await Promise.all([1, 2].map(function () { return call('POST', '/orders/' + r1.id + '/complete', { actual_qty: 2 }, leader7); }));
  var codes = two.map(function (x) { return x.status; }).sort();
  var evs = (await call('GET', '/orders/' + r1.id, null, leader7)).body.events.filter(function (x) { return x.action === 'complete'; });
  check('two completions at once: one is done, the other gets 409, and the order is completed once', codes[0] === 200 && codes[1] === 409 && evs.length === 1, [codes, evs.length]);
  var r2 = await runningOrder();
  var six = await Promise.all([1, 2, 3, 4, 5, 6].map(function () { return call('POST', '/orders/' + r2.id + '/progress', { qty: 1.4 }, farmer); }));
  var after2 = (await call('GET', '/orders/' + r2.id, null, leader7)).body;
  check('six parallel reports: none fails with a server error and the total stays within 150 %',
    six.every(function (x) { return x.status === 200 || x.status === 400; }) && after2.actual_qty <= after2.planned_qty * 1.5 + 1e-9 &&
    six.filter(function (x) { return x.status === 200; }).length === after2.progress.length, [six.map(function (x) { return x.status; }), after2.actual_qty]);
  check('completion above 150 % of plan refused', (await call('POST', '/orders/' + r2.id + '/complete', { actual_qty: 5000, comment: 'x' }, leader7)).status === 400);
  var wh = {}; wh[farmerId] = -40;
  check('negative worked hours refused', (await call('POST', '/orders/' + r2.id + '/complete', { actual_qty: 2, worker_hours: wh }, leader7)).status === 400);
  wh[farmerId] = 'x';
  check('worked hours that are not a number refused', (await call('POST', '/orders/' + r2.id + '/complete', { actual_qty: 2, worker_hours: wh }, leader7)).status === 400);
  check('a progress report with impossible hours refused', (await call('POST', '/orders/' + r2.id + '/progress', { qty: 0.01, hours: 99 }, farmer)).status === 400);
  await call('POST', '/orders/' + r2.id + '/complete', { actual_qty: 2 }, leader7);
  var r3 = (await call('POST', '/orders', base, leader7)).body;
  await call('POST', '/orders/' + r3.id + '/submit', {}, leader7);
  await call('POST', '/orders/' + r3.id + '/approve', {}, director);
  await call('POST', '/orders/' + r3.id + '/schedule', {}, leader7);
  await call('POST', '/orders/' + r3.id + '/release', {}, leader7);
  var race = await Promise.all([call('POST', '/orders/' + r3.id + '/start', {}, farmer), call('POST', '/orders/' + r3.id + '/cancel', { comment: 'Not needed' }, director)]);
  var r3d = (await call('GET', '/orders/' + r3.id, null, leader7)).body;
  check('start and cancel at once: exactly one wins and the order is consistent', race.filter(function (x) { return x.status === 200; }).length === 1 &&
    (r3d.status === 'cancelled' ? !r3d.actual_start : r3d.status === 'running'), [race.map(function (x) { return x.status; }), r3d.status, r3d.actual_start]);
  if (r3d.status === 'running') await call('POST', '/orders/' + r3.id + '/complete', { actual_qty: 2 }, leader7);
  var otherTeam = (await call('GET', '/auth/me', null, leader5)).body.user.id;
  check('an employee of another team cannot be assigned', (await call('POST', '/orders', Object.assign({}, base, { workers: [{ user_id: otherTeam, planned_hours: 8 }] }), leader7)).status === 400);
  check('an order date that does not exist refused', (await call('POST', '/orders', Object.assign({}, base, { order_date: '2026-02-30' }), leader7)).status === 400);
  check('an order date in the past refused', (await call('POST', '/orders', Object.assign({}, base, { order_date: addDays(-5) }), leader7)).status === 400);

  // ================================================================ delay detection
  console.log('-- delay detection');
  var hour = new Date().getHours();
  if (hour < 3) console.log('SKIP delay detection before 03:00');
  else {
    var late = (await call('POST', '/orders', Object.assign({}, base, { order_date: TODAY, planned_start: TODAY + ' 00:00:00', planned_end: TODAY + ' 00:30:00' }), leader7)).body;
    await call('POST', '/orders/' + late.id + '/submit', {}, leader7);
    await call('POST', '/orders/' + late.id + '/approve', {}, director);
    await call('GET', '/orders?date=' + TODAY, null, leader7); // runs the delay check
    var ld = (await call('GET', '/orders/' + late.id, null, leader7)).body;
    check('not started 2 h after the planned start: delayed', ld.status === 'delayed' && ld.status_before_delay === 'approved' && /not started/i.test(ld.delay_reason), ld.status);
    check('delayed order can be rescheduled', ld.actions.indexOf('reschedule') >= 0);
    check('reschedule into the past refused', (await call('POST', '/orders/' + late.id + '/reschedule', { planned_start: addDays(-1) + ' 08:00:00', planned_end: addDays(-1) + ' 12:00:00' }, leader7)).status === 400);
    var rs = await call('POST', '/orders/' + late.id + '/reschedule', { planned_start: TOMORROW + ' 08:00:00', planned_end: TOMORROW + ' 12:00:00', comment: 'Tractor busy' }, leader7);
    check('rescheduled', rs.body.status === 'scheduled' && String(rs.body.order_date).slice(0, 10) === TOMORROW, rs.body);
    check('system delay event recorded', rs.body.events.some(function (x) { return x.action === 'delayed' && !x.user_id; }));
  }

  // ================================================================ roll-up into the 5-day plan
  console.log('-- execution roll-up');
  var run = (await call('GET', '/orders?date=' + TODAY + '&department_id=7', null, leader7)).body.orders
    .filter(function (x) { return x.origin === 'daily' && ['running', 'delayed'].indexOf(x.status) >= 0 && x.actions.indexOf('progress') >= 0; })[0];
  if (!run) console.log('SKIP roll-up (no running daily order today)');
  else {
    var before = (await call('GET', '/orders/' + run.id, null, leader7)).body;
    var p2 = (await call('POST', '/orders/' + run.id + '/progress', { qty: 0.05 }, leader7)).body;
    check('progress adds to the task executed quantity', Math.abs(p2.task.executed_qty - before.task.executed_qty - 0.05) < 0.011, [before.task.executed_qty, p2.task.executed_qty]);
    var span = (await call('GET', '/orders?from=' + before.plan_start + '&to=' + before.plan_end + '&department_id=7', null, leader7)).body.orders
      .filter(function (x) { return x.plan_task_id === before.plan_task_id; });
    var sum = span.reduce(function (a, x) { return a + x.actual_qty; }, 0);
    check('task executed = sum of its orders', Math.abs(sum - p2.task.executed_qty) < 0.011, [sum, p2.task.executed_qty]);
  }
  var diary = (await call('GET', '/diary', null, leader7)).body;
  check('diary knows execution comes from orders', diary.executed_by_orders === true || diary.approved === false, diary);

  // ================================================================ monitoring and ERP report
  console.log('-- monitoring and ERP report');
  var mon = (await call('GET', '/orders/monitor?from=' + addDays(-13) + '&to=' + TODAY, null, director)).body;
  check('monitor KPIs', mon.kpi && mon.kpi.completed > 0 && mon.kpi.planned_ha > 0 && mon.kpi.fulfilment_pct > 0, mon.kpi);
  check('monitor sections', ['by_category', 'labour', 'equipment', 'materials', 'daily', 'irrigation', 'deviations', 'delays'].every(function (k) { return Array.isArray(mon[k]); }));
  check('deviations beyond tolerance only', mon.deviations.every(function (x) { return Math.abs(x.deviation_pct) > mon.tolerance_pct; }));
  var monT = (await call('GET', '/orders/monitor', null, leader7)).body;
  check('leader monitor limited to the team', monT.labour.every(function (x) { return x.department === 'Wheat Work Team 1'; }), monT.labour);
  check('team leader cannot report to ERP', (await call('POST', '/orders/erp-report', { from: addDays(-13), to: TODAY }, leader7)).status === 403);
  check('future period refused', (await call('POST', '/orders/erp-report', { from: TODAY, to: addDays(3) }, director)).status === 400);
  var rep = await call('POST', '/orders/erp-report', { from: addDays(-13), to: TODAY, comment: 'test' }, director);
  check('actual results reported to ERP', rep.status === 200 && rep.body.id && rep.body.erp_plan_no, rep.body);
  var reps = (await call('GET', '/orders/erp-reports', null, director)).body;
  check('report listed', reps.some(function (x) { return x.id === rep.body.id && x.kpi && x.kpi.completed > 0; }));
  var sub = (await call('GET', '/erp/submissions/' + rep.body.id, null, admin)).body;
  check('ERP interface log carries the actuals', sub.ref_type === 'actuals' && sub.payload && Array.isArray(sub.payload.annual_progress), sub.ref_type);

  // the test orders go, with the stock their completion issued and what they caused (cleanup.testOrders)
  var cleanup = require('./cleanup');
  check('test orders removed with their records', (await cleanup.testOrders()) > 0);
  cleanup.end();
  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nALL OK');
  process.exitCode = fails ? 1 : 0;
}

main().catch(function (e) { console.error(e); process.exitCode = 1; });
