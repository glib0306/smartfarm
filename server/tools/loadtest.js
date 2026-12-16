// Load test of a running SmartFarm server (SAD section 16, roadmap R1).
//   node server/tools/loadtest.js [--port 4000] [--clients 10] [--seconds 30] [--ingest-seconds 15] [--ingest-clients 4] [--out file.json]
// 1. Read load: N signed-in clients (admin) each request the common screens' endpoints in turn, without pause, for the given
//    time. Per endpoint: requests, errors, median, 90th and 95th percentile and maximum response time; overall requests/s.
// 2. Ingestion: M device clients post batches of sensor readings to POST /api/cps/ingest with the device key, in parallel.
//    Readings accepted per second. It writes readings: run it on a test database (npm run db:import afterwards).
// The targets of the SAD: common API answers under 500 ms; 1,000 sensor events per second.
var http = require('http');
var fs = require('fs');

function arg(name, def) { var i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; }
var PORT = Number(arg('port', process.env.APP_PORT || 4000));
var CLIENTS = Number(arg('clients', 10));
var SECONDS = Number(arg('seconds', 30));
var INGEST_SECONDS = Number(arg('ingest-seconds', 15));
var INGEST_CLIENTS = Number(arg('ingest-clients', 4));
var DEVICE_KEY = arg('device-key', 'sf-device-2026');
var OUT = arg('out', null);

// the endpoints behind the screens that are opened most: dashboards, map, overviews, the CPS feed
var READS = ['/api/health', '/api/map', '/api/erp/dashboard', '/api/erp/summary/pl', '/api/erp/summary/sfm', '/api/cps-feed',
  '/api/cps/dashboard', '/api/cps/summary/yield', '/api/mes/summary/production', '/api/system/overview', '/api/orders?from=2026-12-01&to=2026-12-31'];

var agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
function call(method, path, body, headers) {
  return new Promise(function (resolve) {
    var data = body ? JSON.stringify(body) : null;
    var h = Object.assign({ 'Content-Type': 'application/json' }, headers || {});
    if (data) h['Content-Length'] = Buffer.byteLength(data);
    var t0 = process.hrtime();
    var req = http.request({ host: '127.0.0.1', port: PORT, path: path, method: method, headers: h, agent: agent }, function (res) {
      var s = '';
      res.setEncoding('utf8');
      res.on('data', function (d) { s += d; });
      res.on('end', function () {
        var d = process.hrtime(t0);
        var j = null;
        try { j = JSON.parse(s); } catch (e) { /* not JSON */ }
        resolve({ status: res.statusCode, ms: d[0] * 1000 + d[1] / 1e6, body: j });
      });
    });
    req.on('error', function (e) { var d = process.hrtime(t0); resolve({ status: 0, ms: d[0] * 1000 + d[1] / 1e6, body: { error: e.message } }); });
    if (data) req.write(data);
    req.end();
  });
}
function pct(sorted, p) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)] : null; }
function r1(v) { return v === null ? null : Math.round(v * 10) / 10; }

async function readLoad(token) {
  var stats = {};
  READS.forEach(function (p) { stats[p] = { times: [], errors: 0 }; });
  var end = Date.now() + SECONDS * 1000;
  var total = 0;
  async function client(k) {
    for (var i = k; Date.now() < end; i++) {
      var p = READS[i % READS.length];
      var r = await call('GET', p, null, { Authorization: 'Bearer ' + token });
      stats[p].times.push(r.ms);
      if (r.status !== 200) stats[p].errors++;
      total++;
    }
  }
  var started = Date.now();
  var cs = [];
  for (var k = 0; k < CLIENTS; k++) cs.push(client(k));
  await Promise.all(cs);
  var secs = (Date.now() - started) / 1000;
  var rows = READS.map(function (p) {
    var t = stats[p].times.slice().sort(function (a, b) { return a - b; });
    return { endpoint: p, requests: t.length, errors: stats[p].errors, median_ms: r1(pct(t, 50)), p90_ms: r1(pct(t, 90)), p95_ms: r1(pct(t, 95)), max_ms: r1(t[t.length - 1] || null),
      under_500ms_at_p90: pct(t, 90) !== null && pct(t, 90) < 500 };
  });
  return { clients: CLIENTS, seconds: r1(secs), requests: total, requests_per_s: r1(total / secs), endpoints: rows };
}

async function ingestLoad(sensors) {
  // each batch: up to 200 records, one reading each, of sensors that report temperature; time stamps in the past, all distinct
  var temp = sensors.filter(function (s) { return s.metrics.indexOf('temperature') >= 0; }).map(function (s) { return s.sensor_no; });
  if (!temp.length) return { error: 'no sensor with the metric temperature' };
  var seq = 0;
  var base = Date.now() - 20 * 86400 * 1000; // 20 days ago: inside the 30-day window, away from the simulator's readings
  function stamp(n) { var d = new Date(base + n * 1000); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2) + ' ' + d.toTimeString().slice(0, 8); }
  var end = Date.now() + INGEST_SECONDS * 1000;
  var accepted = 0, sent = 0, errors = 0, times = [];
  async function client() {
    while (Date.now() < end) {
      var records = [];
      for (var i = 0; i < 200; i++) {
        var n = seq++;
        records.push({ sensor_no: temp[n % temp.length], readings: [{ metric: 'temperature', value: 15 + (n % 10) / 10, measured_at: stamp(Math.floor(n / temp.length)) }] });
      }
      var r = await call('POST', '/api/cps/ingest', { records: records }, { 'X-Device-Key': DEVICE_KEY });
      times.push(r.ms);
      sent += records.length;
      if (r.status !== 200) { errors++; continue; }
      (r.body.results || []).forEach(function (x) { accepted += (x.accepted || 0) + (x.suspect || 0); });
    }
  }
  var started = Date.now();
  var cs = [];
  for (var k = 0; k < INGEST_CLIENTS; k++) cs.push(client());
  await Promise.all(cs);
  var secs = (Date.now() - started) / 1000;
  times.sort(function (a, b) { return a - b; });
  return { clients: INGEST_CLIENTS, seconds: r1(secs), readings_sent: sent, readings_stored: accepted, failed_batches: errors,
    readings_per_s: r1(accepted / secs), batch_median_ms: r1(pct(times, 50)), batch_p90_ms: r1(pct(times, 90)), target_1000_per_s: accepted / secs >= 1000 };
}

(async function () {
  var login = await call('POST', '/api/auth/login', { username: 'admin', password: process.env.LOAD_PASSWORD || '1234' });
  if (!login.body || !login.body.token) { console.error('Sign-in failed: ' + JSON.stringify(login.body)); process.exit(1); }
  var token = login.body.token;
  console.error('read load: ' + CLIENTS + ' clients for ' + SECONDS + ' s ...');
  var reads = await readLoad(token);
  var report = { server: 'http://127.0.0.1:' + PORT, at: new Date().toISOString(), read_load: reads };
  if (INGEST_SECONDS > 0) {
    var st = await call('GET', '/api/cps/sensors/status', null, { Authorization: 'Bearer ' + token });
    var sensors = (st.body.sensors || []).map(function (s) { return { sensor_no: s.sensor_no, metrics: Object.keys(s.latest || {}) }; });
    // the status lists each sensor's latest readings; a weather or micro-climate station reports temperature
    sensors.forEach(function (s) { if (!s.metrics.length && /^(MS|WS)-/.test(s.sensor_no)) s.metrics = ['temperature']; });
    console.error('ingestion: ' + INGEST_CLIENTS + ' device clients for ' + INGEST_SECONDS + ' s ...');
    report.ingestion = await ingestLoad(sensors);
  }
  var text = JSON.stringify(report, null, 1);
  if (OUT) fs.writeFileSync(OUT, text + '\n');
  console.log(text);
  agent.destroy();
})();
