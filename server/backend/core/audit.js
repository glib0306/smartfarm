// Audit trail (AM-008, AM-012, NFR-019) and login history with account lockout (AM-007, NFR-021).
// Audit rows are only inserted, never updated or deleted by the application.
var db = require('./db');
var settings = require('./settings');
var config = require('./config');

// Paths with high-volume machine data: not written to the audit log, published to the device channel instead.
var DEVICE_PATHS = [/^\/api\/machinery\/telemetry/, /^\/api\/farm\/sensors\/ingest/];
var SKIP_PATHS = [/^\/api\/auth\/login/];
var SECRET_KEYS = /pass(word)?|token|secret/i;

function systemOf(path) {
  if (/^\/api\/cps(\/|$)/.test(path)) return 'CPS';
  if (/^\/api\/(system|map|admin|hw|backup)(\/|$)/.test(path)) return 'SYS';
  if (/^\/api\/erp(\/|$)/.test(path)) return 'ERP';
  return 'MES';
}

function clientIp(req) {
  return (req.ip || (req.connection && req.connection.remoteAddress) || '').replace(/^::ffff:/, '').slice(0, 45);
}

// Request body summary with secrets removed, at most 2000 characters.
function summarize(body) {
  if (!body || typeof body !== 'object' || !Object.keys(body).length) return null;
  var s = JSON.stringify(body, function (k, v) { return SECRET_KEYS.test(k) ? '***' : v; });
  return s.length > 2000 ? s.slice(0, 2000) + '...' : s;
}

function write(entry) {
  return db.query('INSERT INTO audit_log (occurred_at, user_id, username, system_code, action, path, status_code, ip, duration_ms, detail) ' +
    'VALUES (NOW(), ?, ?, ?, ?, ?, ?, ?, ?, ?)', [entry.user_id || null, entry.username || null, entry.system_code || 'SYS',
    String(entry.action).slice(0, 10), String(entry.path).slice(0, 255), entry.status_code || 0, entry.ip || null,
    entry.duration_ms === undefined ? null : entry.duration_ms, entry.detail || null]);
}

// Modules that keep short-lived copies of farm data (the CPS field analysis) register here: they are told about every change
// a user makes, when the request arrives and again when it is answered, so no screen shows a copy older than the change.
var changeListeners = [];
function onChange(fn) { changeListeners.push(fn); }
function changed() { changeListeners.forEach(function (fn) { try { fn(); } catch (e) { /* a listener never stops the request */ } }); }

// Express middleware: records every changing request (POST / PUT / PATCH / DELETE) once the response is sent,
// and hands it to `publish(channel, event, data)` for the WebSocket clients.
function middleware(publish) {
  return function (req, res, next) {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].indexOf(req.method) < 0) return next();
    var path = req.originalUrl.split('?')[0];
    if (SKIP_PATHS.some(function (re) { return re.test(path); })) return next();
    var t0 = Date.now();
    var device = DEVICE_PATHS.some(function (re) { return re.test(path); });
    changed(); // device readings too: a screen read right after a reading shows it
    res.on('finish', function () {
      var user = req.user || {};
      changed();
      var sys = systemOf(path);
      if (publish && res.statusCode < 400) {
        if (device) {
          publish('acs.devices', path.indexOf('telemetry') >= 0 ? 'machine-telemetry' : 'sensor-readings',
            { path: path, by: user.username || null });
        } else {
          publish(sys.toLowerCase() + '.events', 'change', { method: req.method, path: path, by: user.username || null,
            name: user.full_name || null });
        }
      }
      if (device && res.statusCode < 400) return;
      write({ user_id: user.id, username: user.username, system_code: sys, action: req.method, path: path, status_code: res.statusCode,
        ip: clientIp(req), duration_ms: Date.now() - t0, detail: summarize(req.body) })
        .catch(function (e) { console.error('audit write failed: ' + e.message); });
    });
    next();
  };
}

// ------------------------------------------------------------------ login history and lockout
function recordLogin(req, username, userId, success, reason) {
  return db.query('INSERT INTO am_login_history (occurred_at, username, user_id, success, reason, ip, user_agent) VALUES (NOW(), ?, ?, ?, ?, ?, ?)',
    [String(username || '').slice(0, 50), userId || null, success ? 1 : 0, reason ? String(reason).slice(0, 120) : null, clientIp(req),
      String(req.headers['user-agent'] || '').slice(0, 255)]);
}

// Failed attempts for the username since its last successful login, inside the lockout window.
async function recentFailures(username) {
  var policy = await settings.security();
  // attempts refused because the account was already locked are not failures: they would keep the lock going for ever
  var r = await db.one("SELECT COUNT(*) AS n, MAX(occurred_at) AS last_at FROM am_login_history WHERE username = ? AND success = 0 AND COALESCE(reason, '') <> 'locked' " +
    'AND occurred_at > NOW() - INTERVAL ? MINUTE AND occurred_at > COALESCE((SELECT MAX(occurred_at) FROM am_login_history ' +
    'WHERE username = ? AND success = 1), \'1970-01-01\')', [username, policy.lockoutMinutes, username]);
  return { count: Number(r.n), last_at: r.last_at };
}

module.exports = { middleware: middleware, write: write, recordLogin: recordLogin, recentFailures: recentFailures,
  systemOf: systemOf, clientIp: clientIp, onChange: onChange, changed: changed };
