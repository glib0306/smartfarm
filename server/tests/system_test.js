// Phase 1 foundation test (needs the running SmartFarm server): node server/tests/system_test.js [port]
// Covers: health, photo map, integrated dashboard, permissions, audit trail, login history + lockout,
// WebSocket real-time channel and the server console status.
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
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + (info !== undefined ? ' ' + (typeof info === 'string' ? info : JSON.stringify(info)) : ''));
}

function openSocket(token, channels) {
  return new Promise(function (resolve, reject) {
    var ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws' + (token ? '?token=' + token : ''));
    ws.messages = [];
    ws.on('message', function (m) { ws.messages.push(JSON.parse(m)); });
    ws.on('open', function () {
      if (channels) ws.send(JSON.stringify({ type: 'subscribe', channels: channels }));
      resolve(ws);
    });
    ws.on('close', function (code) { ws.closeCode = code; resolve(ws); });
    ws.on('error', function (e) { if (!ws.closeCode) reject(e); });
  });
}
function waitFor(ws, pred, ms) {
  return new Promise(function (resolve) {
    var t0 = Date.now();
    (function poll() {
      var m = ws.messages.filter(pred)[0];
      if (m || Date.now() - t0 > ms) return resolve(m || null);
      setTimeout(poll, 50);
    })();
  });
}

(async function () {
  var r = await call('GET', '/health');
  check('health', r.status === 200 && r.body.ok, r.body.system);

  var admin = (await call('POST', '/auth/login', { username: 'admin', password: '1234' })).body.token;
  var farmer = (await call('POST', '/auth/login', { username: 'farmer5_1', password: '1234' })).body.token;
  check('logins', !!admin && !!farmer);

  // ---- photo base map
  r = await call('GET', '/map', null, admin);
  check('map', r.status === 200 && r.body.width === 1658 && r.body.height === 949 && /farm-aerial/.test(r.body.image),
    { image: r.body.image, features: r.body.features && r.body.features.length });
  check('map features have polygons', (r.body.features || []).every(function (f) { return f.points.length >= 2; }));
  r = await call('GET', '/farm/fields', null, admin);
  var fields = Array.isArray(r.body) ? r.body : (r.body.fields || []);
  check('fields carry photo boundaries', fields.length === 48 && fields.every(function (f) { return f.boundary && f.boundary.split(';').length === 4; }),
    { fields: fields.length });

  // ---- integrated dashboard
  r = await call('GET', '/dashboard', null, admin);
  var d = r.body;
  check('dashboard', r.status === 200 && d.land && d.plans && d.execution && d.sensors && Array.isArray(d.alarms),
    r.status === 200 ? { cultivated_ha: d.land.cultivated_ha, sensors: d.sensors.online + '/' + d.sensors.total, alarms: d.alarms.length } : d);
  r = await call('GET', '/dashboard', null, farmer);
  check('dashboard allowed for farmer', r.status === 200);

  // ---- permissions on the server console
  r = await call('GET', '/system/status', null, farmer);
  check('system console denied for farmer', r.status === 403, r.status);
  r = await call('GET', '/system/status', null, admin);
  var st = r.body;
  check('system status', r.status === 200 && st.services.some(function (s) { return s.key === 'db' && s.status === 'running'; }),
    r.status === 200 ? st.services.map(function (s) { return s.key + ':' + s.status; }).join(' ') : st);
  check('database grouped by system', r.status === 200 && !!st.database, r.status === 200 ? Object.keys(st.database) : null);


  // ---- WebSocket: bad token rejected, good token receives events
  var bad = await openSocket('nope', null);
  await new Promise(function (res) { setTimeout(res, 300); });
  check('ws rejects bad token', bad.closeCode === 4401, bad.closeCode);
  var ws = await openSocket(admin, ['cps.events', 'system.alerts']);
  var sub = await waitFor(ws, function (m) { return m.event === 'subscribed'; }, 2000);
  check('ws subscribed', !!sub, sub && sub.data);

  // ---- audit trail: a CPS POST is logged and published
  var before = (await call('GET', '/system/audit?system=CPS&limit=1', null, admin)).body.total;
  r = await call('POST', '/cps/response', { crop: 'rice', measures: ['irrigation'] }, admin);
  check('cps mutation', r.status === 200, r.status);
  var ev = await waitFor(ws, function (m) { return m.channel === 'cps.events' && m.event === 'change'; }, 3000);
  check('ws received cps.events change', !!ev, ev && ev.data);
  await new Promise(function (res) { setTimeout(res, 200); });
  r = await call('GET', '/system/audit?system=CPS&limit=1', null, admin);
  var row = r.body.rows && r.body.rows[0];
  check('audit row written', r.body.total === before + 1 && row && row.username === 'admin' && row.path === '/api/cps/response',
    row && { action: row.action, path: row.path, status: row.status_code });

  // ---- login history + lockout (fake user name, so no real account is locked)
  var who = 'lockout_test_' + Date.now();
  for (var i = 0; i < 5; i++) await call('POST', '/auth/login', { username: who, password: 'wrong' });
  r = await call('POST', '/auth/login', { username: who, password: 'wrong' });
  check('lockout after 5 failures', r.status === 423, r.status);
  var alert = await waitFor(ws, function (m) { return m.channel === 'system.alerts' && m.event === 'account-locked' && m.data.username === who; }, 3000);
  check('ws received account-locked alert', !!alert);
  r = await call('GET', '/system/logins?username=' + who, null, admin);
  check('login history', r.body.total === 6 && r.body.locked.some(function (l) { return l.username === who; }), { total: r.body.total });

  // ---- password hashes: PBKDF2-SHA256 at the configured rounds; the earlier 10,000-round form still verifies and is marked for upgrade
  var auth = require('../backend/core/auth');
  var cfg = require('../backend/core/config');
  var pw = await auth.makePassword('s3cret-pass');
  check('new hash: rounds and 16-byte salt', pw.hash.indexOf('pbkdf2-sha256$' + cfg.passwordIterations + '$') === 0 && pw.salt.length === 32, pw.hash.slice(0, 24));
  var good = await auth.checkPassword('s3cret-pass', pw.hash, pw.salt);
  var bad = await auth.checkPassword('wrong', pw.hash, pw.salt);
  check('new hash verifies, needs no upgrade', good.ok && !good.rehash && !bad.ok);
  var legacy = require('crypto').pbkdf2Sync('1234', 'ab12cd34', 10000, 32, 'sha256').toString('hex');
  var old = await auth.checkPassword('1234', legacy, 'ab12cd34');
  check('earlier hash verifies and is marked for upgrade', old.ok && old.rehash && !(await auth.checkPassword('4321', legacy, 'ab12cd34')).ok);

  // ---- notification feed keeps recent events
  r = await call('GET', '/events', null, admin);
  check('events feed', r.status === 200 && r.body.some(function (e) { return e.event === 'account-locked'; }), r.body.length);

  r = await call('GET', '/system/realtime', null, admin);
  check('realtime stats', r.status === 200 && r.body.active_connections >= 1, { connections: r.body.active_connections, sent: r.body.messages_sent });

  // internal domain events and table ownership (server console)
  r = await call('GET', '/system/events', null, farmer);
  check('domain events denied for farmer', r.status === 403, r.status);
  r = await call('GET', '/system/events', null, admin);
  check('domain events: the ERP subscribers to the MES events are listed with their mode', r.status === 200 &&
    r.body.subscribers.some(function (s) { return s.type === 'mes.order.completed' && s.name === 'erp.order-actuals' && s.mode === 'transaction'; }) &&
    r.body.subscribers.some(function (s) { return s.name === 'erp.notify' && s.mode === 'after commit'; }) && Array.isArray(r.body.recent) && typeof r.body.pending === 'number',
  r.body);
  r = await call('GET', '/system/ownership', null, admin);
  check('table ownership: every module and the declared links with reasons', r.status === 200 &&
    ['erp', 'mes', 'cps', 'hardware', 'backup', 'platform'].every(function (m) { return r.body.owners.some(function (o) { return o.module === m && o.tables.length; }); }) &&
    r.body.links.every(function (l) { return l.reason; }), r.body.links && r.body.links.length);

  ws.close();
  console.log(fails ? fails + ' FAILURES' : 'ALL PASSED');
  process.exitCode = fails ? 1 : 0;
})();
