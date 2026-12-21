// Runs every test (run_all.js) against a database and server of its own, so the farm database is never written:
//   node server/tests/run_isolated.js            (npm run test:isolated)
// 1. imports a fresh scratch database (TEST_DB_NAME, default smartfarm_test) from server/database/smartfarm.sql
// 2. starts a SmartFarm server on TEST_PORT (default 4300) on that database, backups in a temporary folder
// 3. runs run_all.js against it, with DB_NAME set so the tests that open the database directly use it too
// 4. stops that server; the scratch database is kept for a look afterwards and replaced by the next run.
// The farm server (port 4000, database smartfarm) keeps running untouched. The desktop and migration tests use their own
// databases (smartfarm_dtest, smartfarm_mtest) as before.
var spawn = require('child_process').spawn;
var spawnSync = require('child_process').spawnSync;
var http = require('http');
var os = require('os');
var path = require('path');
var fs = require('fs');

var root = path.join(__dirname, '..', '..');
var DB = process.env.TEST_DB_NAME || 'smartfarm_test';
var PORT = String(process.env.TEST_PORT || '4300');
var HOST = process.env.APP_HOST || '127.0.0.1';

// the import drops the database it is given: never the farm database
if (DB === 'smartfarm' || !/test/i.test(DB)) {
  console.error('Refused: the test database name must contain "test" (got ' + DB + '); the import drops it.');
  process.exit(2);
}

var backupDir = path.join(os.tmpdir(), 'smartfarm-test-backups');
var env = Object.assign({}, process.env, { DB_NAME: DB, APP_PORT: PORT, APP_HOST: HOST, BACKUP_DIR: backupDir,
  DESKTOP_TEST_PORT: process.env.DESKTOP_TEST_PORT || '4310', DESKTOP_CLIENT_SERVER: HOST + ':' + PORT });
delete env.SMARTFARM_LEASE_DIR; // a test server is not shared with the desktop apps

function health() {
  return new Promise(function (res) {
    var req = http.get({ host: HOST, port: PORT, path: '/api/health', timeout: 2000 }, function (r) { r.resume(); res(r.statusCode === 200); });
    req.on('error', function () { res(false); });
    req.on('timeout', function () { req.destroy(); res(false); });
  });
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

(async function () {
  if (await health()) { console.error('Port ' + PORT + ' is already in use: stop that server or set TEST_PORT.'); process.exit(2); }
  fs.mkdirSync(backupDir, { recursive: true });

  console.log('===== fresh test database ' + DB + ' from server/database/smartfarm.sql');
  // db-setup prints JSON lines and ends with {ok: true|false, ...}; its exit code is 0 either way
  var imp = spawnSync(process.execPath, [path.join(root, 'server', 'backend', 'cli', 'db-setup.js'), 'import'], { cwd: root, env: env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  var lines = String(imp.stdout || '').trim().split(/\r?\n/);
  var last = {};
  try { last = JSON.parse(lines[lines.length - 1]); } catch (e) { last = { ok: false, message: lines[lines.length - 1] || imp.stderr }; }
  if (imp.status !== 0 || !last.ok) { console.error('The import failed: ' + JSON.stringify(last)); process.exit(1); }
  console.log('imported: ' + last.statements + ' statements, ' + last.users + ' users, ' + last.seconds + ' s');

  console.log('===== test server on ' + HOST + ':' + PORT);
  var server = spawn(process.execPath, [path.join(root, 'server', 'backend', 'index.js')], { cwd: root, env: env, stdio: ['ignore', 'inherit', 'inherit'] });
  var up = false;
  for (var i = 0; i < 120 && !up; i++) { await sleep(500); up = await health(); }
  if (!up) { console.error('The test server did not start.'); server.kill(); process.exit(1); }

  var r = spawnSync(process.execPath, [path.join(__dirname, 'run_all.js'), PORT], { cwd: root, env: env, stdio: 'inherit' });

  // stop the test server with its hardware service (on Windows a plain kill would leave that child running)
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  else server.kill('SIGTERM');
  for (var k = 0; k < 20 && await health(); k++) await sleep(500);
  console.log('\nTest database ' + DB + ' kept for inspection; backups of the test in ' + backupDir + '.');
  process.exitCode = r.status === 0 ? 0 : 1;
})().catch(function (e) { console.error(e && e.stack); process.exit(1); });
