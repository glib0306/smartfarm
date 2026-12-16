// OpenAPI description of the SmartFarm REST API (SAD section 2.4, roadmap R1).
//   node server/tools/openapi.js [--check]
// Builds the Express app of the server without starting it, records every route and mount while the routers are made,
// and writes server/api/openapi.json (OpenAPI 3.0): every path and method under /api, its path parameters, how it
// authenticates (none, login token, device key) and the permission keys (menu keys) its route checks. Endpoints are
// described by their place in the API, not by hand-written schemas. --check compares with the file on disk and exits
// with 1 when they differ, so a route added without updating the description is noticed.
var path = require('path');
var fs = require('fs');

var root = path.join(__dirname, '..', '..');
var backend = path.join(root, 'server', 'backend');
var OUT = path.join(root, 'server', 'api', 'openapi.json');

var express = require(path.join(root, 'node_modules', 'express'));
var auth = require(path.join(backend, 'core', 'auth'));

// ---- permission checks carry their keys
function tag(fn, perms) { fn.__perms = perms; return fn; }
var requireMenu = auth.requireMenu, requireAnyMenu = auth.requireAnyMenu;
auth.requireMenu = function (key) { return tag(requireMenu.apply(this, arguments), [key]); };
if (requireAnyMenu) auth.requireAnyMenu = function (keys) { return tag(requireAnyMenu.apply(this, arguments), [].concat(keys).map(function (k) { return k + ' (any)'; })); };
tag(auth.requireAdmin, ['admin']);
tag(auth.authRequired, ['login']);

// ---- routers and the app record what is attached to them
var VERBS = ['get', 'post', 'put', 'patch', 'delete'];
function permsOf(handlers) {
  var out = [];
  handlers.forEach(function (h) { if (typeof h === 'function' && h.__perms) out = out.concat(h.__perms); });
  return out;
}
function instrument(target) {
  target.__entries = [];
  VERBS.forEach(function (v) {
    var orig = target[v];
    target[v] = function (p) {
      var handlers = [].slice.call(arguments, 1);
      if (v === 'get' && arguments.length === 1 && typeof p === 'string') return orig.apply(this, arguments); // app.get('setting')
      [].concat(p).forEach(function (one) { if (typeof one === 'string') target.__entries.push({ kind: 'route', method: v, path: one, perms: permsOf(handlers) }); });
      return orig.apply(this, arguments);
    };
  });
  var use = target.use;
  target.use = function (p) {
    var args = [].slice.call(arguments);
    var mount = typeof p === 'string' || Array.isArray(p) ? args.shift() : '/';
    var subs = args.filter(function (h) { return typeof h === 'function' && h.__entries; });
    [].concat(mount).forEach(function (m) {
      if (subs.length) subs.forEach(function (r) { target.__entries.push({ kind: 'mount', path: m, router: r, perms: permsOf(args) }); });
      else target.__entries.push({ kind: 'middleware', path: m, perms: permsOf(args) });
    });
    return use.apply(this, arguments);
  };
  return target;
}
var Router = express.Router;
express.Router = function () { return instrument(Router.apply(this, arguments)); };
var appProto = express.application;
var createApp = require(path.join(backend, 'app'));
// the app object is made inside createApp: instrument the application prototype for that call
var saved = {};
VERBS.concat(['use']).forEach(function (k) { saved[k] = appProto[k]; });
instrument(appProto);
var app = createApp();
VERBS.concat(['use']).forEach(function (k) { appProto[k] = saved[k]; });
var appEntries = appProto.__entries;

// ---- the routes with their full path and the permissions on the way to them
function join(a, b) { return ((a === '/' ? '' : a) + (b === '/' ? '' : b)) || '/'; }
var routes = [];
function walk(entries, prefix, inherited, ownStart) {
  var prefixPerms = [];
  entries.forEach(function (e) {
    var full = join(prefix, e.path);
    if (e.kind === 'middleware') {
      // middleware like app.use('/api', auth.authRequired) applies to what is attached after it, below its path
      if (e.perms.length) prefixPerms.push({ path: full, perms: e.perms });
      return;
    }
    var before = prefixPerms.filter(function (m) { return full === m.path || full.indexOf(m.path === '/' ? '/' : m.path + '/') === 0 || m.path === prefix || m.path === '/'; })
      .reduce(function (a, m) { return a.concat(m.perms); }, []);
    var perms = inherited.concat(before, e.perms);
    if (e.kind === 'mount') walk(e.router.__entries, full, perms);
    else routes.push({ method: e.method, path: full, perms: perms });
  });
}
walk(appEntries, '', []);

var api = routes.filter(function (r) { return r.path.indexOf('/api/') === 0 && r.path.indexOf('*') < 0; });
var paths = {};
api.forEach(function (r) {
  var p = r.path.replace(/:([A-Za-z0-9_]+)\??/g, '{$1}');
  var params = (r.path.match(/:([A-Za-z0-9_]+)/g) || []).map(function (n) {
    return { name: n.slice(1), in: 'path', required: true, schema: { type: 'string' } };
  });
  var parts = r.path.split('/').filter(Boolean); // api, system, ...
  var system = parts[1] === 'erp' ? 'ERP' + (parts[2] && parts[2].indexOf(':') < 0 ? ' ' + parts[2] : '') :
    parts[1] === 'cps' || parts[1] === 'cps-feed' ? 'CPS' : ['system', 'hw', 'backup', 'auth', 'health', 'time', 'map', 'dashboard', 'events', 'overview'].indexOf(parts[1]) >= 0 ? 'Server' : 'MES';
  var perms = r.perms.filter(function (x, i, a) { return a.indexOf(x) === i; });
  var open = /^\/api\/(health|time|auth\/(login|register|request))/.test(r.path) || (perms.indexOf('login') < 0 && r.path.indexOf('/api/auth') === 0);
  var device = r.path === '/api/cps/ingest' || r.path === '/api/cps/ingest/';
  var op = {
    tags: [system],
    summary: r.method.toUpperCase() + ' ' + p,
    operationId: (r.method + p.replace(/[{}]/g, '').replace(/[^A-Za-z0-9]+/g, '_')).replace(/_+$/, ''),
    parameters: params.length ? params : undefined,
    security: device ? [{ deviceKey: [] }, { bearer: [] }] : open ? [] : [{ bearer: [] }],
    'x-permissions': perms.filter(function (x) { return x !== 'login'; }),
    responses: {
      200: { description: 'OK (JSON)' },
      400: { description: 'Invalid input or a reference to a record that does not exist' },
      401: { description: 'Not signed in, or a wrong device key' },
      403: { description: 'The account lacks the permission' },
      404: { description: 'Not found' },
      409: { description: 'Refused by a business rule, or the record is still used' }
    }
  };
  if (open) delete op.responses[401];
  if (['post', 'put', 'patch'].indexOf(r.method) >= 0) op.requestBody = { required: false, content: { 'application/json': { schema: { type: 'object' } } } };
  paths[p] = paths[p] || {};
  if (!paths[p][r.method]) paths[p][r.method] = JSON.parse(JSON.stringify(op));
});

var state = require(path.join(backend, 'state'));
var doc = {
  openapi: '3.0.3',
  info: {
    title: 'SmartFarm IIMS API', version: state.version,
    description: 'REST API of the SmartFarm farm server (ERP, MES, CPS and the server console), port 4000. Generated from the routes by ' +
      'server/tools/openapi.js. x-permissions lists the menu keys a route checks; an administrator holds all. The WebSocket at /ws ' +
      'publishes the channels erp.events, mes.events, cps.events, acs.devices and system.alerts.'
  },
  servers: [{ url: 'http://localhost:4000' }],
  tags: ['Server', 'ERP', 'MES', 'CPS'].map(function (t) { return { name: t }; }),
  components: {
    securitySchemes: {
      bearer: { type: 'http', scheme: 'bearer', description: 'Token from POST /api/auth/login (valid 12 h)' },
      deviceKey: { type: 'apiKey', in: 'header', name: 'X-Device-Key', description: "The device's own key or the shared key cps.device_key" }
    }
  },
  paths: Object.keys(paths).sort().reduce(function (o, k) { o[k] = paths[k]; return o; }, {})
};
var text = JSON.stringify(doc, null, 1) + '\n';
var count = Object.keys(paths).reduce(function (n, k) { return n + Object.keys(paths[k]).length; }, 0);
if (process.argv.indexOf('--check') >= 0) {
  var same = fs.existsSync(OUT) && fs.readFileSync(OUT, 'utf8') === text;
  console.log(JSON.stringify({ ok: same, operations: count, paths: Object.keys(paths).length, file: path.relative(root, OUT) + (same ? ' is up to date' : ' differs: run node server/tools/openapi.js') }));
  process.exitCode = same ? 0 : 1;
} else {
  if (!fs.existsSync(path.dirname(OUT))) fs.mkdirSync(path.dirname(OUT));
  fs.writeFileSync(OUT, text);
  console.log(JSON.stringify({ ok: true, operations: count, paths: Object.keys(paths).length, file: path.relative(root, OUT) }));
}
setTimeout(function () { process.exit(process.exitCode || 0); }, 50); // the database pool and timers of required modules keep node alive
void app;
