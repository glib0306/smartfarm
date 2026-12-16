// Starts the SmartFarm IIMS server: REST + WebSocket on one port, on the database imported from server/database/smartfarm.sql.
//   node server/backend/index.js        (or npm start)
// The desktop apps (server/desktop/) start it as a separate process shared by SmartFarm ERP, MES, CPS and Server; it stops
// by itself when the last of them closes (core/leases.js, SMARTFARM_LEASE_DIR). SIGINT, SIGTERM and the IPC message
// 'shutdown' stop it too. Shutdown waits for a running backup or restore before the process ends.
var httpModule = require('http');
var fs = require('fs');
var config = require('./core/config');
var realtime = require('./realtime');
var createApp = require('./app');
var state = require('./state');
var db = require('./core/db');

async function start() {
  // tables and columns added since the database was imported (an error is logged; the server still starts)
  try {
    var added = await require('./core/schemaUpgrade').upgrade();
    if (added.length) console.log('Database schema upgraded: ' + added.join(', '));
  } catch (e) { console.error('Database schema upgrade failed: ' + e.message); }
  // versioned migrations (server/database/migrations, core/migrations.js); the server does not start on a half-migrated schema
  try {
    var mig = require('./core/migrations');
    var mc = await mig.oneConnection(db.pool); // one connection, so the session settings of a migration hold for all its statements
    var migrated;
    try {
      migrated = await mig.migrate(mc.q, {
        log: function (t) { console.log(t); },
        backup: function (m) { return require('./backup').backup('database', 'migration', null, 'Before migration ' + m.name); }
      });
    } finally { mc.release(); }
    if (migrated.length) console.log('Database migrated: ' + migrated.map(function (m) { return m.name; }).join(', '));
  } catch (e) {
    console.error('Database migration failed: ' + e.message + (e.statement ? ' | statement: ' + e.statement : ''));
    process.exit(3);
  }
  var app = createApp();
  var server;
  var scheme = 'http';
  if (config.tls) {
    // HTTPS (and WSS for /ws) with the farm's certificate; a missing or wrong certificate stops the start instead of falling back
    try {
      var pass = config.tls.passphrase;
      if (pass === null && fs.existsSync(config.tls.pfx + '.pass')) pass = fs.readFileSync(config.tls.pfx + '.pass', 'utf8').trim();
      server = require('https').createServer({ pfx: fs.readFileSync(config.tls.pfx), passphrase: pass || undefined }, app);
      scheme = 'https';
    } catch (e) {
      console.error('HTTPS certificate ' + config.tls.pfx + ' cannot be used: ' + e.message);
      process.exit(4);
    }
  } else {
    server = httpModule.createServer(app);
  }
  realtime.attach(server);
  server.on('error', function (e) {
    console.error(e.code === 'EADDRINUSE' ? 'Port ' + config.port + ' is already in use by another program: choose another port or close it'
      : 'Server error: ' + e.message);
    process.exit(2);
  });
  server.listen(config.port, config.host, function () {
    console.log('SmartFarm IIMS server listening on ' + scheme + '://' + (config.host || 'localhost') + ':' + config.port + ' (REST /api, WebSocket /ws)'
      + (config.host === '127.0.0.1' ? ' - this computer only' : ''));
    realtime.publish('system.alerts', 'server-started', { level: 'info', text: 'Server started on port ' + config.port });
    require('./core/events').start(); // delivers the domain events to their after-commit subscribers (and what a stop left over)
    require('./cps/lib/jobs').start(); // CPS hardware simulator, device watchdog, predictions, recommendations
    // hardware integration (device watchdog, ACS control loop) and the backup scheduler; HW_JOBS=0 / BACKUP_JOBS=0 turn them off
    if (process.env.CPS_JOBS !== '0' && process.env.HW_JOBS !== '0') {
      // device watchdog, ACS control loop, Modbus readings, MQTT: in a process of their own (HW_PROCESS=0 keeps them in this one)
      require('./hardware/client').start();
    }
    if (process.env.BACKUP_JOBS !== '0') require('./backup').start();
    // desktop: stop when no SmartFarm app is open any more
    stopping = require('./core/leases').watch({ port: config.port, version: state.version }, stop);
  });
  var stopping = function () {};
  var stop = installShutdown(server, function () { stopping(); });
  return server;
}

function installShutdown(server, onStop) {
  var stop = function (why) {
    if (state.stopping) return;
    state.stopping = true;
    console.log('Stopping the server (' + why + ')');
    onStop();
    require('./hardware/client').stop();
    var backup = require('./backup');
    var waited = 0;
    var wait = function () {
      // a backup or a restore is never cut off in the middle (at most 10 minutes)
      if (backup.state.busy && waited < 600000) {
        if (waited % 10000 === 0) console.log('Waiting for: ' + backup.state.busy);
        waited += 500;
        return setTimeout(wait, 500);
      }
      server.close();
      db.pool.end(function () { process.exit(0); });
      setTimeout(function () { process.exit(0); }, 3000).unref();
    };
    wait();
  };
  process.on('SIGINT', function () { stop('SIGINT'); });
  process.on('SIGTERM', function () { stop('SIGTERM'); });
  process.on('message', function (m) { if (m === 'shutdown') stop('requested by the desktop app'); });
  process.on('disconnect', function () { stop('the desktop app has closed'); });
  return stop;
}

if (require.main === module) start();
module.exports = { start: start };
