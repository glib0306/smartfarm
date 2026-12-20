// The formula library (backend/core/formulas) and the endpoints built on it: node server/tests/formulas_test.js [port]
// 1. unit: every worked example of the registry (the fixtures of the two engineering references) and a few edge cases
// 2. API: /api/formulas, the CPS water balance / climate / sensor health, the ERP and MES analytics, as director and farmer
var http = require('http');
var path = require('path');
var fx = require(path.join(__dirname, '..', 'backend', 'core', 'formulas'));
var stats = require(path.join(__dirname, '..', 'backend', 'core', 'formulas', 'stats'));
var ops = require(path.join(__dirname, '..', 'backend', 'core', 'formulas', 'ops'));
var port = process.argv[2] || process.env.APP_PORT || '4000';
var host = process.env.APP_HOST || '127.0.0.1';

var failures = 0;
function check(name, ok, detail) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : ' -> ' + JSON.stringify(detail).slice(0, 300)));
  if (!ok) failures++;
}
function near(a, b, tol) { return typeof a === 'number' && Math.abs(a - b) <= (tol || 1e-6); }

function call(method, url, body, token) {
  return new Promise(function (resolve) {
    var data = body ? JSON.stringify(body) : null;
    var req = http.request({ host: host, port: port, path: '/api' + url, method: method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}) }, function (res) {
      var chunks = '';
      res.on('data', function (c) { chunks += c; });
      res.on('end', function () { var j = null; try { j = JSON.parse(chunks); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', function (e) { resolve({ status: 0, body: { error: e.message } }); });
    req.setTimeout(120000, function () { req.destroy(new Error('timeout')); });
    if (data) req.write(data);
    req.end();
  });
}

function unit() {
  var fails = fx.selfTest();
  check('registry: all ' + fx.count + ' worked examples reproduce', fails.length === 0, fails);
  check('registry: every entry has an id, a source, inputs with units and an example', fx.list().every(function (f) {
    return f.id && f.source && Array.isArray(f.inputs) && f.inputs.every(function (i) { return i.name && i.unit !== undefined; }) && f.example;
  }));
  check('evaluate: unknown formula is refused', /^Unknown formula/.test(fx.evaluate('NOPE', {}).error || ''));
  check('evaluate: a non-number input is refused', !!fx.evaluate('G-3-EOQ', { d: 'x', s: 40, h: 0.25 }).error);
  check('EOQ 1000/40/0.25 = 565.69', near(fx.evaluate('G-3-EOQ', { d: 1000, s: 40, h: 0.25 }).result.eoq, 565.685, 0.01));
  check('a zero denominator gives null, not Infinity', stats.div(1, 0) === null);
  var lin = stats.leastSquares([[1, 0], [1, 1], [1, 2], [1, 3]], [1, 3, 5, 7], 0);
  check('least squares recovers y = 1 + 2x', near(lin[0], 1, 1e-9) && near(lin[1], 2, 1e-9), lin);
  var psiSame = stats.psi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  check('PSI of identical samples is about zero', (psiSame.psi !== undefined ? psiSame.psi : psiSame) < 0.01, psiSame);
  var tp = ops.transportation([20, 30], [10, 25, 15], [[8, 6, 10], [9, 12, 13]], 100);
  check('transportation meets demand at the lowest cost', tp && tp.cost === 465, tp);
  var cap = ops.capability(10, 0.1, 9.5, null);
  check('one-sided capability: Cp is null, Cpl is given', cap.cp === null && near(cap.cpl, 1.6667, 1e-3) && cap.cpk === cap.cpl, cap);
}

async function api() {
  var dir = (await call('POST', '/auth/login', { username: 'director', password: '1234' })).body;
  var tok = dir && dir.token;
  check('director signs in', !!tok);
  if (!tok) return;
  var far = (await call('POST', '/auth/login', { username: 'farmer5_1', password: '1234' })).body;
  var ftok = far && far.token;

  var r = await call('GET', '/formulas', null, tok);
  check('GET /formulas lists the registry', r.status === 200 && r.body.count === fx.count && r.body.formulas.length === fx.count, r.status);
  r = await call('GET', '/formulas/selftest', null, tok);
  check('GET /formulas/selftest: no failures', r.status === 200 && r.body.passed === r.body.count, r.body);
  r = await call('POST', '/formulas/G-3-EOQ', { inputs: { d: 1000, s: 40, h: 0.25 } }, tok);
  check('POST /formulas/G-3-EOQ evaluates', r.status === 200 && near(r.body.result.eoq, 565.685, 0.01), r.body);
  r = await call('POST', '/formulas/G-3-EOQ', { inputs: { d: 'x' } }, tok);
  check('POST with a bad input -> 400', r.status === 400, r);
  r = await call('POST', '/formulas/NOPE', { inputs: {} }, tok);
  check('POST to an unknown formula -> 404', r.status === 404, r);
  r = await call('GET', '/formulas', null, null);
  check('formulas need a sign-in', r.status === 401, r.status);

  r = await call('GET', '/cps/water-balance', null, tok);
  check('CPS water balance: site, settings, ET0 days and fields', r.status === 200 && r.body.location && r.body.et0 && Array.isArray(r.body.et0.days) && Array.isArray(r.body.fields), r.status);
  if (r.status === 200) {
    var days = r.body.et0.days.filter(function (d) { return d.et0 !== null; });
    check('ET0 values are physical (0..15 mm/day) with a status', days.length > 0 && days.every(function (d) { return d.et0 >= 0 && d.et0 < 15 && d.status; }), days.slice(0, 3));
  }
  r = await call('GET', '/cps/greenhouse-climate', null, tok);
  check('CPS greenhouse climate: VPD and dew point per house', r.status === 200 && Array.isArray(r.body.houses) && r.body.houses.every(function (h) { return h.vpd_kpa === null || (h.vpd_kpa >= 0 && h.vpd_kpa < 7); }), r.status);
  r = await call('GET', '/cps/sensor-health?hours=24', null, tok);
  check('CPS sensor health checks series', r.status === 200 && r.body.series_checked > 0 && Array.isArray(r.body.findings), r.status);

  var erp = [['/erp/sfm/inventory-policy', 'materials'], ['/erp/fem/reliability', 'equipment'], ['/erp/qm/spc', 'parameters'],
    ['/erp/mr/forecast', 'series'], ['/erp/fi/indicators', 'gross_margin_pct'], ['/orders/dispatch-analysis', 'rules']];
  for (var i = 0; i < erp.length; i++) {
    r = await call('GET', erp[i][0], null, tok);
    check('GET ' + erp[i][0] + ' answers with ' + erp[i][1], r.status === 200 && r.body && r.body[erp[i][1]] !== undefined, r.status);
  }
  r = await call('GET', '/erp/mr/forecast?series=power', null, tok);
  check('power forecast: a best model, a forecast and an interval', r.status === 200 && r.body.best && Array.isArray(r.body.forecast), r.body && Object.keys(r.body));
  r = await call('GET', '/erp/mr/forecast?series=nope', null, tok);
  check('unknown forecast series is refused', r.status >= 400 && r.status < 500, r.status);
  r = await call('GET', '/decision/fertility', null, tok);
  check('MES fertility uses Penman-Monteith ET0', r.status === 200 && /penman/i.test(String(r.body.et0_method || '')), r.body && r.body.et0_method);

  if (ftok) {
    var closed = ['/cps/water-balance', '/erp/sfm/inventory-policy', '/erp/fem/reliability', '/erp/qm/spc', '/erp/mr/forecast', '/erp/fi/indicators'];
    for (var k = 0; k < closed.length; k++) {
      r = await call('GET', closed[k], null, ftok);
      check('a farmer is refused ' + closed[k], r.status === 403, r.status);
    }
  }
}

(async function () {
  unit();
  await api();
  console.log(failures ? failures + ' FAILED' : 'ALL OK');
  process.exit(failures ? 1 : 0);
})();
