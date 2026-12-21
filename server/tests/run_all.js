// Runs every test in order: node server/tests/run_all.js [port]
// The API tests need the SmartFarm server running (npm start) on a freshly imported database (npm run db:import).
// They write records (plans, orders, users ...): on the farm computer use run_isolated.js (npm run test:isolated), which
// runs this file against a scratch database and a server of its own, so the farm database is never touched.
var spawnSync = require('child_process').spawnSync;
var path = require('path');
var port = process.argv[2] || process.env.APP_PORT || '4000';
var root = path.join(__dirname, '..', '..'); // the project folder

var suites = [
  ['routing (unit)', 'node', ['server/tests/routing_test.js']],
  // the OpenAPI description (server/api/openapi.json) matches the routes; no server needed
  ['OpenAPI description up to date', 'node', ['server/tools/openapi.js', '--check']],
  // HTTPS with a certificate made for the test: a second server on port 4150 (skipped where Windows cannot make it)
  ['HTTPS on the LAN (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/https_test.ts']],
  // its own scratch database smartfarm_mtest; no server needed
  ['schema migrations (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/migrations_test.ts']],
  // which module may write which table (core/ownership.js); reads the code and the database schema, no server needed
  ['table ownership (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/ownership_test.ts']],
  // the internal domain events (core/events.js): outbox, rollback, after-commit delivery and retry, the ERP subscribers; no server needed
  ['domain events (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/events_test.ts']],
  // the daily weather job on the farm database; no server needed
  ['daily weather from the station (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/weather_daily_test.ts']],
  // Modbus RTU through a gateway, Modbus reading into CPS, MQTT broker and client (roadmap R3); test units of its own, no server needed
  ['hardware drivers: Modbus RTU, MQTT (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/drivers_test.ts']],
  ['analytics (python)', 'python', ['server/analytics/selftest.py']],
  ['system foundation', 'node', ['server/tests/system_test.js', port]],
  ['ERP core', 'node', ['server/tests/erp_test.js', port]],
  ['MES API', 'node', ['server/tests/mes_api_test.js', port]],
  ['MES production orders', 'node', ['server/tests/mes_orders_test.js', port]],
  // offline field clients (roadmap R4): device registration, pull, push with its conflict rules
  ['Offline synchronisation (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/sync_test.ts', port]],
  ['ERP areas (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/erp_areas_test.ts', port]],
  ['CPS API', 'node', ['server/tests/cps_api_test.js', port]],
  // the formula library of the two engineering references and the endpoints built on it (water balance, SPC, forecasts ...)
  ['Formula library and analytics', 'node', ['server/tests/formulas_test.js', port]],
  ['CPS phase 5 (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/cps_test.ts', port]],
  // model cards and ONNX export (roadmap R6); trains a run when the latest has no tree models
  ['Model cards and ONNX (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/models_test.ts', port]],
  ['Hardware and ACS (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/hardware_test.ts', port]],
  // the bell of the four apps: alarms and events read from the database, per user rights; a CPS alarm and an ACS E-stop end to end
  ['Alarms and notifications (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/notifications_test.ts', port]],
  ['Hardware service process (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/hwprocess_test.ts', port]],
  ['Phase 8 screens (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/phase8_test.ts', port]],
  ['ERP screens (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/erp_screens_test.ts', port]],
  ['MES screens (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/mes_screens_test.ts', port]],
  ['CPS screens (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/cps_screens_test.ts', port]],
  ['Server screens (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/server_screens_test.ts', port]],
  ['Employee profile (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/hr_profile_test.ts', port]],
  ['ERP gap registers (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/erp_gap_test.ts', port]],
  // security sweep: every operation of the OpenAPI description without a token, with bad tokens and as a farmer
  ['Security sweep of the API (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/security_test.ts', port]],
  // performance regression: single requests and a short read load against the 500 ms target, the slow-query log
  ['Performance (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/perf_test.ts', port]],
  // end-to-end UI: every area and tab of the four apps in Electron, as admin, a team leader and a farmer (needs the built apps)
  ['UI walk of the four apps (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/ui_test.ts', port], 'node_modules/electron/dist/electron.exe'],
  // the desktop app (Electron): its own database smartfarm_dtest and port 4100; skipped when Electron is not installed
  ['Desktop app (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/desktop_test.ts'], 'node_modules/electron/dist/electron.exe'],
  // last: it restores the database from its own backup
  ['Backup and recovery (TypeScript)', 'node', ['server/tests/ts-run.js', 'server/tests/backup_test.ts', port]]
];

var failed = [];
suites.forEach(function (s) {
  console.log('\n===== ' + s[0]);
  if (s[3] && !require('fs').existsSync(path.join(root, s[3]))) { console.log('skipped: ' + s[3] + ' not installed'); return; }
  var r = spawnSync(s[1], s[2], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) failed.push(s[0]);
});
console.log('\n' + (failed.length ? 'FAILED: ' + failed.join(', ') : 'ALL SUITES PASSED'));
process.exitCode = failed.length ? 1 : 0;
