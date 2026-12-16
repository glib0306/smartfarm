// Builds the installers of the four desktop apps (SRS 14.1, 14.2, NFR-008):
//   server/dist/SmartFarm-ERP-Setup-<version>.exe, -MES-, -CPS-, -Server-
//   node server/tools/build-desktop.js [--app=erp,mes] [--skip-frontend] [--no-installer]
// Offline: uses only this repository and the pinned binaries in server/vendor/ (node server/tools/fetch-vendor.js).
// One desktop source (server/desktop) makes the four apps; "smartfarmApp" in each app's package.json says which it is.
// Every installer carries the farm server, so any one of them can set up the farm server computer.
// Output:
//   server/dist/stage/<app>    "SmartFarm ERP.exe" (Electron 22) + resources/app      -> installed for both types
//   server/dist/stage/farm-server  resources/server (server/backend, the built front end, analytics, assets,  -> "Farm server" type only
//                       smartfarm.sql), resources/runtime/node.exe, resources/python
//   server/dist/SmartFarm-<App>-Setup-<version>.exe
'use strict';
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var cp = require('child_process');

var root = path.join(__dirname, '..', '..'); // the project folder (erp/, mes/, cps/, server/, node_modules/)
var srv = path.join(root, 'server');
var vendor = path.join(srv, 'vendor');
var dist = path.join(srv, 'dist');
var stage = path.join(dist, 'stage');
var tools = path.join(dist, 'tools');
var args = process.argv.slice(2);
var pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
var VERSION = pkg.version;
var PRODUCT = 'SmartFarm IIMS';
// the four apps (server/desktop/src/appKind.ts)
var APPS = {
  erp: { name: 'SmartFarm ERP', file: 'ERP', what: 'seed farm resource planning' },
  mes: { name: 'SmartFarm MES', file: 'MES', what: 'seed production execution' },
  cps: { name: 'SmartFarm CPS', file: 'CPS', what: 'cyber-physical farm monitoring' },
  server: { name: 'SmartFarm Server', file: 'Server', what: 'farm server console' }
};
var only = (args.filter(function (a) { return a.indexOf('--app=') === 0; })[0] || '').slice(6);
var KINDS = only ? only.split(',').filter(function (k) { return APPS[k]; }) : Object.keys(APPS);
var t0 = Date.now();

function step(msg) { console.log('\n[' + Math.round((Date.now() - t0) / 1000) + ' s] ' + msg); }
function run(cmd, argv, opts) {
  var r = cp.spawnSync(cmd, argv, Object.assign({ cwd: root, stdio: 'inherit', windowsHide: true }, opts || {}));
  if (r.status !== 0) throw new Error(cmd + ' ' + argv.join(' ') + ' failed (' + (r.error ? r.error.message : 'exit code ' + r.status) + ')');
}
function rm(p) { if (fs.existsSync(p)) fs.rmdirSync(p, { recursive: true }); }
function mkdirp(p) { fs.mkdirSync(p, { recursive: true }); }
/** copies a file or folder; skip(relativePath, isDir) leaves parts out */
function copy(src, dest, skip, rel) {
  rel = rel || '';
  var st = fs.statSync(src);
  if (st.isDirectory()) {
    if (skip && rel && skip(rel, true)) return;
    mkdirp(dest);
    fs.readdirSync(src).forEach(function (n) { copy(path.join(src, n), path.join(dest, n), skip, rel ? rel + '/' + n : n); });
  } else {
    if (skip && skip(rel, false)) return;
    fs.copyFileSync(src, dest);
  }
}
function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function extract(archive, dest) {
  mkdirp(dest);
  // Windows 10 1803+ has tar.exe (bsdtar: zip and 7z); older Windows: PowerShell for zip files
  var tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (fs.existsSync(tar)) return run(tar, ['-xf', archive, '-C', dest]);
  if (/\.zip$/i.test(archive)) return run('powershell', ['-NoProfile', '-Command', "Add-Type -A System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory('" + archive + "','" + dest + "')"]);
  throw new Error('Extracting ' + path.basename(archive) + ' needs tar.exe (Windows 10 or later)');
}
function dirSize(p) {
  var st = fs.statSync(p);
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce(function (s, n) { return s + dirSize(path.join(p, n)); }, 0);
}
function mb(n) { return (n / 1048576).toFixed(1) + ' MB'; }

// npm packages the server needs at run time: the dependency closure of these, from the (flat) node_modules
var SERVER_PACKAGES = ['express', 'cors', 'mysql', 'ws'];
function closure(names) {
  var seen = {};
  (function add(list) {
    list.forEach(function (n) {
      if (seen[n]) return;
      var pj = path.join(root, 'node_modules', n, 'package.json');
      if (!fs.existsSync(pj)) throw new Error('node_modules/' + n + ' is missing: run npm install first');
      seen[n] = true;
      add(Object.keys(JSON.parse(fs.readFileSync(pj, 'utf8')).dependencies || {}));
    });
  })(names);
  return Object.keys(seen).sort();
}

function checkVendor() {
  var manifest = JSON.parse(fs.readFileSync(path.join(srv, 'desktop', 'vendor.json'), 'utf8'));
  var files = {};
  manifest.files.forEach(function (f) {
    var p = path.join(vendor, f.name);
    if (!fs.existsSync(p) || f.sha256.indexOf(sha256(p)) < 0) throw new Error('server/vendor/' + f.name + ' is missing or changed: run node server/tools/fetch-vendor.js');
    files[f.name] = p;
  });
  return files;
}

// numpy, PyTorch (CPU) and typing_extensions for the trained yield models (analytics/ml.py), unpacked from their pinned
// wheels into the embeddable Python's Lib/site-packages. What PyTorch needs only for building extensions (link libraries,
// headers, test programs) is left out. The Microsoft C++ runtime DLLs PyTorch is linked against (msvcp140, vcruntime140_1)
// are not part of the embeddable Python: they are copied next to PyTorch's DLLs from this computer's System32
// (app-local deployment of the Visual C++ runtime), so the farm server computer needs no Visual C++ redistributable.
var PY_WHEELS = ['numpy-1.21.6-cp37-cp37m-win_amd64.whl', 'torch-1.13.1+cpu-cp37-cp37m-win_amd64.whl', 'typing_extensions-4.7.1-py3-none-any.whl'];
var CRT = ['msvcp140.dll', 'vcruntime140_1.dll'];
function pythonPackages(v, py) {
  var site = path.join(py, 'Lib', 'site-packages');
  mkdirp(site);
  PY_WHEELS.forEach(function (w) { extract(v[w], site); });
  var torch = path.join(site, 'torch');
  ['include', 'bin', 'share'].forEach(function (d) { rm(path.join(torch, d)); });
  fs.readdirSync(path.join(torch, 'lib')).forEach(function (n) { if (/\.lib$/i.test(n)) fs.unlinkSync(path.join(torch, 'lib', n)); });
  var sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  CRT.forEach(function (d) {
    if (!fs.existsSync(path.join(sys32, d))) throw new Error(d + ' is missing in ' + sys32 + ': install the Visual C++ 2015-2022 redistributable (x64) on the build computer');
    fs.copyFileSync(path.join(sys32, d), path.join(torch, 'lib', d));
  });
  // the embeddable Python reads only the paths in python37._pth
  var pth = path.join(py, 'python37._pth');
  fs.writeFileSync(pth, fs.readFileSync(pth, 'utf8').replace(/^\.\s*$/m, '.\r\nLib\\site-packages'));
  console.log('Python packages: numpy 1.21.6, torch 1.13.1+cpu, typing_extensions 4.7.1 (' + mb(dirSize(site)) + '); C++ runtime: ' + CRT.join(', '));
}

function main() {
  step('SmartFarm IIMS ' + VERSION + ': checking the pinned binaries in server/vendor/');
  var v = checkVendor();

  // ------------------------------------------------ front end and desktop code
  if (args.indexOf('--skip-frontend') < 0) { step('building the four front-end apps (server/frontend/build/server, erp, mes, cps from server/frontend/src, erp/, mes/, cps/)'); run(process.execPath, ['server/frontend/run.js', 'build']); }
  ['server', 'erp', 'mes', 'cps'].forEach(function (a) { if (!fs.existsSync(path.join(srv, 'frontend', 'build', a, 'index.html'))) throw new Error('server/frontend/build/' + a + ' is missing'); });
  step('compiling the desktop app (server/desktop/build)');
  var dpj = path.join(srv, 'desktop', 'package.json');
  var desk = JSON.parse(fs.readFileSync(dpj, 'utf8'));
  if (desk.version !== VERSION) { desk.version = VERSION; fs.writeFileSync(dpj, JSON.stringify(desk, null, 2) + '\n'); console.log('desktop/package.json version set to ' + VERSION); }
  rm(path.join(srv, 'desktop', 'build'));
  run(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'server/desktop']);

  rm(stage);
  mkdirp(tools);
  var srvDir = path.join(stage, 'farm-server'); // not stage/server: that is the SmartFarm Server app
  var electronDir = path.join(stage, 'electron');
  step('Electron 22.3.27');
  extract(v['electron-v22.3.27-win32-x64.zip'], electronDir);
  fs.unlinkSync(path.join(electronDir, 'resources', 'default_app.asar'));
  fs.renameSync(path.join(electronDir, 'LICENSE'), path.join(electronDir, 'LICENSE.electron.txt'));
  var build = { product: PRODUCT, version: VERSION, built: new Date().toISOString(), electron: '22.3.27', node: '12.22.12', python: '3.7.9', vendor: {} };
  Object.keys(v).forEach(function (n) { build.vendor[n] = sha256(v[n]); });

  // ------------------------------------------------ the four apps: Electron as "SmartFarm ERP.exe" ...
  KINDS.forEach(function (k) {
    var a = APPS[k];
    var exe = a.name + '.exe';
    var appDir = path.join(stage, k);
    step(a.name + ': Electron -> ' + exe + ', desktop app -> resources/app');
    copy(electronDir, appDir);
    fs.renameSync(path.join(appDir, 'electron.exe'), path.join(appDir, exe));
    run(v['rcedit-x64.exe'], [path.join(appDir, exe),
      '--set-icon', path.join(srv, 'desktop', 'static', 'icons', k + '.ico'),
      '--set-file-version', VERSION, '--set-product-version', VERSION,
      '--set-version-string', 'ProductName', a.name,
      '--set-version-string', 'FileDescription', a.name + ' (' + a.what + ')',
      '--set-version-string', 'CompanyName', PRODUCT,
      '--set-version-string', 'LegalCopyright', PRODUCT,
      '--set-version-string', 'OriginalFilename', exe,
      '--set-version-string', 'InternalName', a.name.replace(/ /g, '')]);
    var resApp = path.join(appDir, 'resources', 'app');
    mkdirp(resApp);
    fs.writeFileSync(path.join(resApp, 'package.json'), JSON.stringify(Object.assign({}, desk, {
      name: 'smartfarm-' + k, productName: a.name, smartfarmApp: k, description: a.name + ': ' + a.what + ' (SmartFarm IIMS desktop app, Electron 22)' }), null, 2) + '\n');
    copy(path.join(srv, 'desktop', 'build'), path.join(resApp, 'build'));
    copy(path.join(srv, 'desktop', 'static'), path.join(resApp, 'static'), function (rel) { return /\.svg$/.test(rel); });
    fs.writeFileSync(path.join(resApp, 'build.json'), JSON.stringify(Object.assign({ app: k }, build), null, 2) + '\n');
  });
  rm(electronDir);

  // ------------------------------------------------ the farm server
  step('farm server -> resources/server');
  var res = path.join(srvDir, 'resources');
  var server = path.join(res, 'server');
  var noCache = function (rel) { return /(^|\/)__pycache__$|\.pyc$/.test(rel); };
  // the server folder without its sources of the front end (built into server/frontend/build), desktop app, tests and tools
  ['server/backend', 'server/analytics', 'server/frontend/build', 'server/frontend/public/images', 'server/assets', 'server/database/migrations']
    .forEach(function (d) { copy(path.join(root, d), path.join(server, d), noCache); });
  ['server/database/smartfarm.sql', 'server/tools/modbus-sim.js', 'server/tools/make-cert.js'].forEach(function (f) {
    mkdirp(path.dirname(path.join(server, f)));
    fs.copyFileSync(path.join(root, f), path.join(server, f));
  });
  var mods = closure(SERVER_PACKAGES);
  mods.forEach(function (n) {
    copy(path.join(root, 'node_modules', n), path.join(server, 'node_modules', n), function (rel) { return /^(test|tests|example|examples|\.github)$/i.test(rel) || /\.(md|markdown|ts|map)$/i.test(rel) && !/license/i.test(rel); });
  });
  var deps = {};
  SERVER_PACKAGES.forEach(function (n) { deps[n] = pkg.dependencies[n]; });
  fs.writeFileSync(path.join(server, 'package.json'), JSON.stringify({ name: pkg.name, version: VERSION, private: true, description: pkg.description, main: 'server/backend/index.js', dependencies: deps }, null, 2) + '\n');
  console.log(mods.length + ' npm packages: ' + mods.join(', '));

  step('Node.js 12.22.12 -> resources/runtime, Python 3.7.9 -> resources/python');
  mkdirp(path.join(res, 'runtime'));
  fs.copyFileSync(v['node-v12.22.12-win-x64.exe'], path.join(res, 'runtime', 'node.exe'));
  extract(v['python-3.7.9-embed-amd64.zip'], path.join(res, 'python'));
  pythonPackages(v, path.join(res, 'python'));

  // check: the copied server loads with the bundled Node (all modules found)
  run(path.join(res, 'runtime', 'node.exe'), ['-e', "require('./server/backend/index'); require('./server/backend/cli/db-setup'); console.log('server modules load')"], { cwd: server });
  run(path.join(res, 'python', 'python.exe'), ['-c', "import sys; sys.path.insert(0, r'" + path.join(server, 'server', 'analytics') + "'); import models; print('analytics loads with the bundled Python', sys.version.split()[0])"]);
  // the trained yield models: numpy and PyTorch load, and a network trains, with the bundled Python alone
  run(path.join(res, 'python', 'python.exe'), ['-c', "import sys; sys.path.insert(0, r'" + path.join(server, 'server', 'analytics') + "'); import numpy, torch, ml; " +
    "X = numpy.random.RandomState(1).rand(40, 8); y = X.sum(1); m = ml._mlp_fit(X, y, 11, epochs=50); " +
    "print('trained models load with the bundled Python: numpy', numpy.__version__, 'torch', torch.__version__, 'MLP loss', m['loss'][-1])"],
    { env: Object.assign({}, process.env, { PATH: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), PYTHONPATH: '', PYTHONHOME: '' }) });

  // licence inventory of everything shipped (server/tools/licenses.js), next to every app and in the farm server
  step('licence inventory -> THIRD-PARTY-NOTICES.txt and licenses.json in every app and in the farm server');
  run(process.execPath, [path.join(srv, 'tools', 'licenses.js')]);
  var notices = path.join(srv, 'licenses', 'THIRD-PARTY-NOTICES.txt');
  var inventory = path.join(srv, 'licenses', 'inventory.json');
  KINDS.map(function (k) { return path.join(stage, k); }).concat([res]).forEach(function (d) {
    fs.copyFileSync(notices, path.join(d, 'THIRD-PARTY-NOTICES.txt'));
    fs.copyFileSync(inventory, path.join(d, 'licenses.json'));
  });

  console.log(KINDS.map(function (k) { return k + ' app ' + mb(dirSize(path.join(stage, k))); }).join(', ') + ', server ' + mb(dirSize(srvDir)));

  if (args.indexOf('--no-installer') >= 0) { step('done (no installer): ' + stage); return; }

  // ------------------------------------------------ installers
  var nsis = path.join(tools, 'nsis-3.0.4.1');
  if (!fs.existsSync(path.join(nsis, 'Bin', 'makensis.exe'))) { rm(nsis); extract(v['nsis-3.0.4.1.7z'], nsis); }
  var outs = KINDS.map(function (k) {
    var a = APPS[k];
    step(a.name + ' installer (NSIS 3.04)');
    var out = path.join(dist, 'SmartFarm-' + a.file + '-Setup-' + VERSION + '.exe');
    if (fs.existsSync(out)) fs.unlinkSync(out);
    run(path.join(nsis, 'Bin', 'makensis.exe'), ['-V2', '-INPUTCHARSET', 'UTF8',
      '-DVERSION=' + VERSION, '-DAPP=' + k, '-DAPPNAME=' + a.name, '-DAPPFILE=' + a.file, '-DWHAT=' + a.what,
      '-DSTAGE=' + stage, '-DOUTFILE=' + out, '-DICON=' + path.join(srv, 'desktop', 'static', 'icons', k + '.ico'),
      path.join(srv, 'installer', 'smartfarm.nsi')]);
    fs.writeFileSync(out + '.sha256', sha256(out) + ' *' + path.basename(out) + '\n');
    return out;
  });
  step('done:\n' + outs.map(function (o) { return '  ' + path.relative(root, o) + ' (' + mb(fs.statSync(o).size) + ')'; }).join('\n'));
}

try { main(); } catch (e) { console.error('\nBUILD FAILED: ' + e.message); process.exit(1); }
