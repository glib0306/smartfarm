// SmartFarm IIMS server: one Express application for the ERP (backend/erp), MES (backend/mes) and CPS (backend/cps) APIs and the
// server console, on the shared smartfarm database. The ERP, MES and CPS screens live in the top-level erp/, mes/, cps/ folders.
//   /api/auth/*        login, registration (public)
//   /api/*             MES API (production plans, execution, monitoring) - the original prototype paths
//   /api/cps/*         CPS API (simulation, prediction)
//   /api/erp/am|lm|pl  ERP authority, land and planning management
//   /api/system/*      server console (administrators)
//   /api/hw/*          hardware integration: device register and status, ACS controllers, commands, E-stop
//   /api/backup/*      backup, verification, restore
//   /api/map, /api/dashboard, /api/events   shared farm map, integrated dashboard, recent real-time events
//   /ws                WebSocket channels (server/backend/realtime.js)
// In production the four built front-end apps (server/frontend/build/<app>) are served from the same port.
var express = require('express');
var cors = require('cors');
var path = require('path');
var fs = require('fs');
var auth = require('./core/auth');
var http = require('./core/http');
var audit = require('./core/audit');
var realtime = require('./realtime');
var maintenance = require('./core/maintenance');
var config = require('./core/config');

var MES = './mes/routes/';

function create() {
  var app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(cors());
  app.use(express.json({ limit: '5mb' }));
  app.use('/api', require('./core/apiStats').middleware);
  app.use('/api', audit.middleware(realtime.publish));
  // while a database restore runs the data is being replaced: only health and the backup console answer
  app.use('/api', function (req, res, next) {
    if (!maintenance.on || req.path === '/health' || req.path.indexOf('/backup') === 0 || req.path === '/auth/login') return next();
    res.status(503).json({ error: 'The server is in maintenance: ' + (maintenance.reason || 'restore in progress') + '. Try again in a minute.', maintenance: true });
  });

  // public: the desktop app and LAN clients check the server with it (no details beyond error codes)
  app.get('/api/health', function (req, res) {
    var state = require('./state');
    var out = { ok: true, system: 'SmartFarm IIMS', version: state.version, time: new Date().toISOString(), started_at: state.started_at,
      maintenance: maintenance.on, db: 'ok' };
    var t = setTimeout(function () { out.db = 'timeout'; out.ok = false; res.json(out); t = null; }, 3000);
    require('./core/db').query('SELECT 1').then(function () { if (t) { clearTimeout(t); out.ok = true; res.json(out); } })
      .catch(function (e) { if (t) { clearTimeout(t); out.ok = false; out.db = 'error'; out.db_error = e.code || 'ERROR'; res.json(out); } });
  });
  app.get('/api/time', function (req, res) { res.json({ now: new Date().toISOString() }); });
  app.use('/api/auth', require(MES + 'auth'));
  // CPS device intake: field devices authenticate with the device key (X-Device-Key), users with their token
  app.use('/api/cps/ingest', require('./cps/routes/sensors').device);
  app.use('/api', auth.authRequired);
  // offline field clients: device registration, pull and push of offline work (core/sync.js)
  app.use('/api/sync', require('./routes/sync')(app));

  // shared
  app.use('/api/system', require('./routes/system'));
  app.use('/api/hw', require('./routes/hardware'));
  app.use('/api/backup', require('./routes/backup'));
  app.use('/api/formulas', require('./routes/formulas'));
  app.use('/api', require('./routes/dashboard'));
  // ERP
  app.use('/api/erp/am', require('./erp/routes/am'));
  app.use('/api/erp/lm', require('./erp/routes/lm'));
  app.use('/api/erp/pl', require('./erp/routes/pl'));
  app.use('/api/erp/hr', require('./erp/routes/hr'));
  app.use('/api/erp/tm', require('./erp/routes/tm'));
  app.use('/api/erp/wm', require('./erp/routes/wm'));
  app.use('/api/erp/sfm', require('./erp/routes/sfm'));
  app.use('/api/erp/fem', require('./erp/routes/fem'));
  app.use('/api/erp/po', require('./erp/routes/po'));
  app.use('/api/erp/pm', require('./erp/routes/pm'));
  app.use('/api/erp/qm', require('./erp/routes/qm'));
  app.use('/api/erp/fi', require('./erp/routes/fi'));
  app.use('/api/erp/mr', require('./erp/routes/mr'));
  app.use('/api/erp', require('./erp/routes/summary'));
  require('./erp/events'); // what ERP does when MES reports an order, a plan or actual results (core/events.js)
  require('./mes/events'); // what MES does when CPS reports something
  require('./core/eventsLive').start(); // committed domain events go out on the WebSocket channels
  // CPS
  app.use('/api/cps', auth.requireMenu('cps'), require('./cps/router'));
  app.use('/api/cps-feed', require('./cps/feed'));
  // MES (and the ERP interface log of the prototype)
  app.use('/api/admin', require(MES + 'admin'));
  app.use('/api/edit-requests', require(MES + 'editRequests'));
  app.use('/api/plans', require(MES + 'plans'));
  app.use('/api/fulfilment', require(MES + 'fulfilment'));
  app.use('/api/diary', require(MES + 'diary'));
  app.use('/api/orders', require(MES + 'orders'));
  app.use('/api/farm', require(MES + 'farm'));
  app.use('/api/machinery', require(MES + 'machinery'));
  app.use('/api/quality', require(MES + 'quality'));
  app.use('/api/power', require(MES + 'power'));
  app.use('/api/decision', require(MES + 'decision'));
  app.use('/api/mes', require(MES + 'views'));
  app.use('/api/mes', require(MES + 'screens'));
  app.use('/api/erp', require(MES + 'erp'));
  app.use('/api', function (req, res) { res.status(404).json({ error: 'Unknown API endpoint' }); });

  app.use('/assets', express.static(path.join(config.serverDir, 'assets'), { maxAge: '7d' }));
  // the farm photos, shared by the four apps
  app.use('/images', express.static(path.join(config.serverDir, 'frontend', 'public', 'images'), { maxAge: '7d' }));
  // the four front-end apps (server/frontend/run.js build): ERP at /erp, MES at /mes, CPS at /cps, the server console at /
  var build = path.join(config.serverDir, 'frontend', 'build');
  ['erp', 'mes', 'cps'].forEach(function (name) {
    var dir = path.join(build, name);
    if (!fs.existsSync(path.join(dir, 'index.html'))) return;
    app.use('/' + name, express.static(dir, { index: false, redirect: false }));
    app.get(['/' + name, '/' + name + '/*'], function (req, res) { res.sendFile(path.join(dir, 'index.html')); });
  });
  var console_ = path.join(build, 'server');
  if (fs.existsSync(path.join(console_, 'index.html'))) {
    app.use(express.static(console_, { index: false }));
    app.get('*', function (req, res) { res.sendFile(path.join(console_, 'index.html')); });
  }
  app.use(http.errorHandler);
  return app;
}

module.exports = create;
