// CPS API smoke test (needs the running SmartFarm server): node server/tests/cps_api_test.js [port]
var http = require('http');
var PORT = process.argv[2] || process.env.APP_PORT || 4000;
function call(method, path, body, token) {
  return new Promise(function (resolve) {
    var data = body ? JSON.stringify(body) : null;
    var req = http.request({ host: '127.0.0.1', port: PORT, path: (path.indexOf('/auth/') === 0 ? '/api' : '/api/cps') + path, method: method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}) }, function (res) {
      var s = '';
      res.on('data', function (d) { s += d; });
      res.on('end', function () { var j; try { j = JSON.parse(s); } catch (e) { j = s; } resolve({ status: res.statusCode, body: j }); });
    });
    if (data) req.write(data);
    req.end();
  });
}
function short(b) { var s = JSON.stringify(b); return s.length > 300 ? s.slice(0, 300) + '...' : s; }
(async function () {
  var fails = 0;
  async function t(label, method, path, body, token, expect) {
    var t0 = Date.now();
    var r = await call(method, path, body, token);
    var ok = (expect || [200]).indexOf(r.status) >= 0;
    if (!ok) fails++;
    console.log((ok ? 'OK  ' : 'FAIL') + ' ' + r.status + ' ' + label + ' (' + (Date.now() - t0) + 'ms) ' + short(r.body));
    return r.body;
  }
  await t('unauth', 'GET', '/plans', null, null, [401]);
  var tok = (await call('POST', '/auth/login', { username: 'director', password: '1234' })).body.token;
  var plans = await t('plans', 'GET', '/plans', null, tok);
  var monthly = plans.filter(function (p) { return p.plan_type === 'monthly' && p.status === 'approved'; })[0];
  var annual = plans.filter(function (p) { return p.plan_type === 'annual'; })[0];
  var five = plans.filter(function (p) { return p.plan_type === 'five'; })[0];
  await t('plan sim annual', 'GET', '/plan-sim/' + annual.id, null, tok);
  await t('plan sim monthly', 'GET', '/plan-sim/' + monthly.id, null, tok);
  await t('plan sim five', 'GET', '/plan-sim/' + five.id, null, tok);
  var g = await t('growth sim', 'GET', '/growth-sim?weeks=8', null, tok);
  console.log('   rice weeks:', JSON.stringify(g.crops.rice.map(function (w) { return [w.week, w.leaf, w.tiller, w.height_cm, w.stage, w.ripeness]; })));
  console.log('   wheat weeks:', JSON.stringify(g.crops.wheat.map(function (w) { return [w.week, w.leaf, w.tiller, w.height_cm, w.stage]; })));
  var gf = await t('growth sim field', 'GET', '/growth-sim/field/1?weeks=4', null, tok);
  if (!gf.series || gf.series.length !== 5 || !gf.conditions || gf.compare !== null) { fails++; console.log('FAIL growth sim field shape'); }
  var gc = await t('growth sim field with measures', 'GET', '/growth-sim/field/30?weeks=4&measures=n_topdress,irrigation', null, tok);
  if (!gc.compare || gc.compare.base.length !== 5 || gc.compare.measure.length !== 5 || !(gc.compare.yield_measure >= gc.compare.yield_base)) { fails++; console.log('FAIL growth sim compare', JSON.stringify(gc.compare && [gc.compare.yield_base, gc.compare.yield_measure])); }
  var ml = await t('trained models', 'GET', '/models/ml', null, tok);
  if (typeof ml.training !== 'boolean' || !('run' in ml)) { fails++; console.log('FAIL trained models shape'); }
  if (ml.run && !(ml.run.validation && ml.run.validation.ridge && ml.run.validation.mlp && ml.run.importance.length === 8)) { fails++; console.log('FAIL trained models run'); }
  var ai = await t('local AI status', 'GET', '/models/ai', null, tok);
  if (!ai.status || typeof ai.status.reachable !== 'boolean') { fails++; console.log('FAIL local AI status shape'); }
  await t('response rice', 'POST', '/response', { crop: 'rice', measures: ['n_topdress', 'pest_control'] }, tok);
  await t('response wheat', 'POST', '/response', { crop: 'wheat', cultivar_id: 4, measures: ['irrigation'] }, tok);
  await t('pest sim', 'GET', '/pest-sim?days=21', null, tok);
  console.log(fails ? fails + ' FAILURES' : 'ALL PASSED');
  process.exitCode = fails ? 1 : 0;
})();
