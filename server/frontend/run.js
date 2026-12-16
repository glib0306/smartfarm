// Runs create-react-app (start / build) for this folder with the packages of the project root: the server and the
// React app share one node_modules folder there, and nothing is written to a frontend/node_modules folder.
//  - the babel-loader and terser caches go to <root>/node_modules/.cache (cache-hook.js, preloaded into every
//    create-react-app process);
//  - lint runs from the root (npm run lint) instead of inside the build, since CRA keeps the ESLint cache in
//    frontend/node_modules.
// The project holds four apps, built separately from the same sources (src/index.js picks one by REACT_APP_SYSTEM):
//   server -> build/server, served at /      (server console, integrated dashboard, farm map)
//   erp    -> build/erp,    served at /erp
//   mes    -> build/mes,    served at /mes
//   cps    -> build/cps,    served at /cps
// The farm photos (public/images) are served once by the server at /images, so the builds do not keep copies.
// Usage: node run.js build [server|erp|mes|cps ...]   (default: all four)
//        node run.js start [server|erp|mes|cps]       (development server for one app, default server)
var fs = require('fs');
var path = require('path');
var spawn = require('child_process').spawn;
var root = path.join(__dirname, '..', '..'); // the project folder, with the one shared node_modules
var APPS = ['server', 'erp', 'mes', 'cps'];
var cmd = process.argv[2] || 'build';
var picked = process.argv.slice(3).filter(function (a) { return APPS.indexOf(a) >= 0; });
var extra = process.argv.slice(3).filter(function (a) { return APPS.indexOf(a) < 0; });

var hook = '--require "' + path.join(__dirname, 'cache-hook.js').split(path.sep).join('/') + '"'; // NODE_OPTIONS treats backslashes as escapes
process.env.NODE_OPTIONS = process.env.NODE_OPTIONS ? process.env.NODE_OPTIONS + ' ' + hook : hook;
process.env.DISABLE_ESLINT_PLUGIN = process.env.DISABLE_ESLINT_PLUGIN || 'true';
// no source maps in a build (35 MB of the 48 MB, shipped in the installers and readable by anyone on the farm network);
// set GENERATE_SOURCEMAP=true for a build that is to be debugged
if (cmd === 'build') process.env.GENERATE_SOURCEMAP = process.env.GENERATE_SOURCEMAP || 'false';

// The build caches only grow: terser keeps an entry for every chunk it has ever minified (1.4 GB after a few weeks of builds).
// A cache folder over its limit is emptied before a build; the build then fills it again with what it still needs.
var CACHE_LIMITS = { 'terser-webpack-plugin': 400, 'babel-loader': 300 }; // MB
function bytes(p) {
  var st;
  try { st = fs.statSync(p); } catch (e) { return 0; }
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce(function (n, f) { return n + bytes(path.join(p, f)); }, 0);
}
function trimCaches() {
  Object.keys(CACHE_LIMITS).forEach(function (name) {
    var dir = path.join(root, 'node_modules', '.cache', name);
    var mb = bytes(dir) / 1048576;
    if (mb > CACHE_LIMITS[name]) { fs.rmdirSync(dir, { recursive: true }); console.log('emptied the ' + name + ' cache (' + Math.round(mb) + ' MB, limit ' + CACHE_LIMITS[name] + ' MB)'); }
  });
}

function cra(app, done) {
  var env = Object.assign({}, process.env, {
    REACT_APP_SYSTEM: app,
    PUBLIC_URL: app === 'server' ? '/' : '/' + app,
    BUILD_PATH: path.join('build', app)
  });
  if (cmd === 'build') console.log('\n=== building the ' + app + ' app -> server/frontend/build/' + app);
  var child = spawn(process.execPath, [path.join(root, 'node_modules', 'react-scripts', 'bin', 'react-scripts.js'), cmd].concat(extra),
    { cwd: __dirname, stdio: 'inherit', env: env });
  child.on('exit', function (code) { done(code === null ? 1 : code); });
}

if (cmd !== 'build') {
  cra(picked[0] || 'server', function (code) { process.exit(code); });
} else {
  trimCaches();
  var apps = picked.length ? picked : APPS;
  var build = path.join(__dirname, 'build');
  // a full build starts clean (also removes the single-app build of earlier versions)
  if (!picked.length && fs.existsSync(build)) fs.rmdirSync(build, { recursive: true });
  (function next(i) {
    if (i >= apps.length) { console.log('\nBuilt: ' + apps.join(', ')); return; }
    cra(apps[i], function (code) {
      if (code) process.exit(code);
      var images = path.join(build, apps[i], 'images');
      if (fs.existsSync(images)) fs.rmdirSync(images, { recursive: true });
      next(i + 1);
    });
  })(0);
}
