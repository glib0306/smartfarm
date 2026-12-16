// Preloaded by run.js (NODE_OPTIONS --require) into create-react-app's processes. Two adjustments:
//
// 1. Caches. find-cache-dir looks for the nearest package.json from the working directory, which is frontend/, and so
//    would create frontend/node_modules/.cache. Resolving from the project root instead keeps the babel-loader and terser
//    caches in the shared <root>/node_modules/.cache, so frontend/ never gets a node_modules folder.
//
// 2. Module front ends. The ERP, MES and CPS screens are in the project's erp/, mes/ and cps/ folders.
//    server/frontend/src is the app shell (App.js, api, realtime, components, login, dashboard) plus the server console
//    (src/console), and imports them. create-react-app only compiles frontend/src, so its webpack configuration is widened here:
//    Babel also compiles the module folders, the "only inside src/" import guard admits them, and the TypeScript checker
//    reports their errors too. Nothing else in the configuration changes.
var Module = require('module');
var path = require('path');
var ROOT = path.join(__dirname, '..', '..'); // the project folder (server/frontend -> project root)
var MODULE_UIS = ['erp', 'mes', 'cps'].map(function (m) { return path.join(ROOT, m); });
var load = Module._load;

function widen(config) {
  var src = path.join(__dirname, 'src');
  // the import guard (ModuleScopePlugin) allows frontend/src only: allow the module front ends as well
  config.resolve.plugins = (config.resolve.plugins || []).filter(function (p) { return !(p && p.constructor && p.constructor.name === 'ModuleScopePlugin'); });
  // Babel (JSX, TypeScript) for the app's own code: frontend/src and the module front ends
  (config.module.rules || []).forEach(function (rule) {
    (rule.oneOf || []).forEach(function (r) {
      if (typeof r.include === 'string' && path.resolve(r.include) === src) r.include = [src].concat(MODULE_UIS);
    });
  });
  // type errors in the module front ends are reported like those in src (paths relative to server/frontend/)
  (config.plugins || []).forEach(function (p) {
    if (p && p.constructor && p.constructor.name === 'ForkTsCheckerWebpackPlugin' && Array.isArray(p.reportFiles)) {
      p.reportFiles = p.reportFiles.concat(['../../erp/**/*.{ts,tsx}', '../../mes/**/*.{ts,tsx}', '../../cps/**/*.{ts,tsx}']);
    }
  });
  return config;
}

Module._load = function (request) {
  var m = load.apply(this, arguments);
  if (request === 'find-cache-dir' && typeof m === 'function' && !m.sfRoot) {
    var wrapped = function (options) {
      var o = Object.assign({}, options || {});
      if (!o.files) o.cwd = ROOT;
      return m(o);
    };
    wrapped.sfRoot = true;
    return wrapped;
  }
  if (/config[\\/]webpack\.config(\.js)?$/.test(request) && typeof m === 'function' && !m.sfModules) {
    var factory = function (env) { return widen(m(env)); };
    factory.sfModules = true;
    return factory;
  }
  return m;
};
