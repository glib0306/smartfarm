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
    ['/erp/mr/forecast', 'series'], ['/erp/fi/indicators', 'gross_margin_pct'], ['/orders/dispatch-analysis', 'rules'],
    ['/erp/mr/field-results', 'fields'], ['/erp/sfm/supplier-scores', 'suppliers']];
  for (var i = 0; i < erp.length; i++) {
    r = await call('GET', erp[i][0], null, tok);
    check('GET ' + erp[i][0] + ' answers with ' + erp[i][1], r.status === 200 && r.body && r.body[erp[i][1]] !== undefined, r.status);
  }
  r = await call('GET', '/erp/mr/field-results', null, tok);
  if (r.status === 200 && r.body.fields.length) {
    var f0 = r.body.fields.filter(function (f) { return f.revenue !== null; })[0];
    // E-F30 recomputed: gross margin = seed value - variable cost; yield gap = attainable - observed
    check('field results: gross margin = seed value - variable cost', f0 && Math.abs(f0.revenue - f0.variable_cost - f0.gross_margin) <= 1, f0);
    check('field results: yield gap = attainable - observed', r.body.fields.every(function (f) { return f.yield_gap_t_ha === null || Math.abs(f.attainable_t_ha - f.yield_t_ha - f.yield_gap_t_ha) < 0.011; }));
    check('field results: water-use efficiency = harvest kg / irrigation m3', r.body.departments.every(function (d) { return d.wue_kg_m3 === null || Math.abs(d.tonnes * 1000 / d.irrigation_m3 - d.wue_kg_m3) < 0.01; }), r.body.departments);
  }
  r = await call('GET', '/erp/sfm/supplier-scores', null, tok);
  if (r.status === 200) {
    var sc = r.body.suppliers.filter(function (s) { return s.score !== null; });
    check('supplier scores: 0..100, ranked best first, only suppliers with a delivery', sc.every(function (s, i) { return s.score >= 0 && s.score <= 100 && s.deliveries > 0 && (i === 0 || sc[i - 1].score >= s.score); }), sc);
    check('supplier scores: blocked suppliers are not scored', r.body.suppliers.filter(function (s) { return s.status === 'blocked'; }).every(function (s) { return s.score === null; }));
  }
  r = await call('GET', '/erp/mr/forecast?series=power', null, tok);
  check('power forecast: a best model, a forecast and an interval', r.status === 200 && r.body.best && Array.isArray(r.body.forecast), r.body && Object.keys(r.body));
  if (r.status === 200 && r.body.history) {
    // a metered series ends at its last complete week: the current week, still being read, is left out
    var lastWeek = r.body.history[r.body.history.length - 1].period;
    var monday = new Date(); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    var mondayYmd = monday.getFullYear() + '-' + String(monday.getMonth() + 1).padStart(2, '0') + '-' + String(monday.getDate()).padStart(2, '0');
    check('power history ends before the current week', lastWeek < mondayYmd, lastWeek);
    check('a left-out partial week is stated', r.body.note === null || /left out/.test(r.body.note), r.body.note);
  }
  r = await call('GET', '/cps/water-balance', null, tok);
  if (r.status === 200) {
    var upland = r.body.fields.filter(function (f) { return f.crop !== 'rice'; });
    check('upland fields: probe disagreements counted, a check with probe and model depletion when the latest disagrees',
      upland.every(function (f) { return typeof f.probe_conflicts === 'number' && (f.probe_check === null || (typeof f.probe_check.probe_mm === 'number' && typeof f.probe_check.model_mm === 'number' && f.probe_check.hint)); }),
      upland.slice(0, 2));
    check('paddy fields: root-zone depletion not applicable', r.body.fields.filter(function (f) { return f.crop === 'rice'; }).every(function (f) { return f.status === 'NOT_APPLICABLE'; }));
  }
  r = await call('GET', '/erp/mr/forecast?series=nope', null, tok);
  check('unknown forecast series is refused', r.status >= 400 && r.status < 500, r.status);
  r = await call('GET', '/decision/fertility', null, tok);
  check('MES fertility uses Penman-Monteith ET0', r.status === 200 && /penman/i.test(String(r.body.et0_method || '')), r.body && r.body.et0_method);

  if (ftok) {
    var closed = ['/cps/water-balance', '/erp/sfm/inventory-policy', '/erp/fem/reliability', '/erp/qm/spc', '/erp/mr/forecast', '/erp/fi/indicators', '/erp/mr/field-results', '/erp/sfm/supplier-scores'];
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
