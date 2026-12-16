var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var audit = require('../../core/audit');
var settings = require('../../core/settings');
var realtime = require('../../realtime');

// Every attempt is written to am_login_history. After `maxFailedLogins` failures in a row the username is
// locked for `lockoutMinutes` (counted from the last failure); a successful login resets the counter.
// The attempts for one user name are taken one after the other, so attempts sent at the same moment cannot all be checked
// against the same count of failures and get past the limit (the server is one process).
var turns = {};
function inTurn(name, fn) {
  var key = name.toLowerCase();
  var run = (turns[key] || Promise.resolve()).then(fn, fn);
  var mine = turns[key] = run.catch(function () {}).then(function () { if (turns[key] === mine) delete turns[key]; });
  return run;
}

router.post('/login', h.wrap(async function (req, res) {
  var b = req.body || {};
  var username = String(b.username || '').trim();
  if (!username || !b.password) throw h.fail(400, 'Username and password are required');
  res.json(await inTurn(username, function () { return attempt(req, username, b.password); }));
}));

async function attempt(req, username, password) {
  var policy = await settings.security();
  var fails = await audit.recentFailures(username);
  if (fails.count >= policy.maxFailedLogins) {
    await audit.recordLogin(req, username, null, false, 'locked');
    throw h.fail(423, 'Too many failed logins. The account is locked for ' + policy.lockoutMinutes + ' minutes.');
  }
  try {
    var result = await auth.login(username, password);
    await audit.recordLogin(req, username, result.user.id, true, null);
    return result;
  } catch (e) {
    await audit.recordLogin(req, username, null, false, e.message);
    if (fails.count + 1 >= policy.maxFailedLogins) {
      realtime.publish('system.alerts', 'account-locked', { username: username, ip: audit.clientIp(req),
        text: 'Account "' + username + '" locked after ' + policy.maxFailedLogins + ' failed logins' });
    }
    throw e;
  }
}

router.get('/me', auth.authRequired, function (req, res) { res.json({ user: req.user }); });

// Self registration: the account stays locked until the administrator approves the login.
router.post('/register', h.wrap(async function (req, res) {
  // accounts belong to ERP authority management: the account is created through its library
  await require('../../erp/lib/accounts').registerApplicant(req.body || {});
  res.json({ ok: true, message: 'Registration received. Wait for administrator approval.' });
}));

router.get('/departments', h.wrap(async function (req, res) {
  res.json(await db.query('SELECT id, name, level, parent_id FROM departments ORDER BY level, id'));
}));

module.exports = router;
