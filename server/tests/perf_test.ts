// Performance regression test (SAD section 19, target "common API answers under 500 ms"), needs the running server:
// node server/tests/ts-run.js server/tests/perf_test.ts [port]
// 1. Single requests: each endpoint behind the most opened screens (the READS of server/tools/loadtest.js) answers 200 in
//    under 500 ms, the second time it is asked (the first may fill a cache).
// 2. A short read load with the load tester (4 clients, 8 s, no ingestion: that writes readings): no errors and the 90th
//    percentile of every endpoint under 500 ms.
// 3. The slow-query log (GET /api/system/slow-queries) answers, for the server console only.
import * as http from 'http';
import * as path from 'path';
import { spawnSync } from 'child_process';

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
const TARGET_MS = 500;
const ROOT = path.join(__dirname, '..', '..');
const READS = ['/api/health', '/api/map', '/api/erp/dashboard', '/api/erp/summary/pl', '/api/erp/summary/sfm', '/api/cps-feed',
  '/api/cps/dashboard', '/api/cps/summary/yield', '/api/mes/summary/production', '/api/system/overview', '/api/orders?from=2026-12-01&to=2026-12-31'];

interface Res { status: number; ms: number; body: any }
function call(method: string, p: string, body?: unknown, token?: string): Promise<Res> {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    const t0 = process.hrtime();
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: h }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => { s += d; });
      res.on('end', () => {
        const d = process.hrtime(t0);
        let j: any = null;
        try { j = JSON.parse(s); } catch (e) { j = null; }
        resolve({ status: res.statusCode || 0, ms: d[0] * 1000 + d[1] / 1e6, body: j });
      });
    });
    req.on('error', (e) => { const d = process.hrtime(t0); resolve({ status: 0, ms: d[0] * 1000 + d[1] / 1e6, body: e.message }); });
    if (data) req.write(data);
    req.end();
  });
}
let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + (info !== undefined ? ' ' + JSON.stringify(info).slice(0, 400) : ''));
}

async function main(): Promise<void> {
  const login = await call('POST', '/api/auth/login', { username: 'admin', password: '1234' });
  const admin: string = login.body && login.body.token;
  check('admin signs in', !!admin);
  if (!admin) return;

  // 1. single requests
  for (const p of READS) {
    await call('GET', p, null, admin);
    const r = await call('GET', p, null, admin);
    check('single request ' + p + ' under ' + TARGET_MS + ' ms', r.status === 200 && r.ms < TARGET_MS, { status: r.status, ms: Math.round(r.ms) });
  }

  // 2. a short read load through the load tester
  const lt = spawnSync('node', ['server/tools/loadtest.js', '--port', String(PORT), '--clients', '4', '--seconds', '8', '--ingest-seconds', '0'],
    { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  let report: any = null;
  try { report = JSON.parse(lt.stdout); } catch (e) { report = null; }
  check('load tester ran', lt.status === 0 && report && report.read_load, (lt.stderr || '').slice(-300));
  if (report && report.read_load) {
    const rl = report.read_load;
    check('read load: requests made', rl.requests > 50, { requests: rl.requests, per_s: rl.requests_per_s });
    for (const e of rl.endpoints) {
      check('load ' + e.endpoint + ': no errors, p90 under ' + TARGET_MS + ' ms', e.errors === 0 && e.under_500ms_at_p90,
        { requests: e.requests, errors: e.errors, median_ms: e.median_ms, p90_ms: e.p90_ms });
    }
    console.log('     ' + rl.requests + ' requests in ' + rl.seconds + ' s (' + rl.requests_per_s + '/s) with ' + rl.clients + ' clients');
  }

  // 3. the slow-query log
  const sq = await call('GET', '/api/system/slow-queries', null, admin);
  check('slow-query log answers', sq.status === 200 && typeof sq.body.threshold_ms === 'number' && Array.isArray(sq.body.groups),
    { status: sq.status, threshold_ms: sq.body && sq.body.threshold_ms });
  if (sq.status === 200 && sq.body.groups.length) {
    const worst = sq.body.groups[0];
    console.log('     slowest statement since ' + sq.body.since + ': ' + worst.max_ms + ' ms (' + worst.count + 'x) ' + String(worst.sql).slice(0, 120));
  }
  const farmer = (await call('POST', '/api/auth/login', { username: 'farmer7_1', password: '1234' })).body.token;
  const denied = await call('GET', '/api/system/slow-queries', null, farmer);
  check('slow-query log refused to a farmer', denied.status === 403, denied.status);
}

main().then(() => {
  console.log(fails ? fails + ' FAILED' : 'ALL PERFORMANCE CHECKS PASSED');
  process.exitCode = fails ? 1 : 0;
}, (e) => { console.error(e); process.exitCode = 1; });
