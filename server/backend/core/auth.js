// Authentication (PBKDF2-SHA256 password hashes, 600,000 rounds + HMAC-signed tokens) and authority checks. No external services needed.
var crypto = require('crypto');
var db = require('./db');
var config = require('./config');
var settings = require('./settings');

// Passwords: PBKDF2-HMAC-SHA256 with a 16-byte random salt and config.passwordIterations rounds (600,000 by default), stored as
// 'pbkdf2-sha256$<rounds>$<hex>'. A bare hex hash is the earlier form (10,000 rounds); it still verifies and is replaced by the
// current form at the user's next successful login. Hashing runs on the thread pool, so a login never blocks the server.
var LEGACY_ROUNDS = 10000;
function pbkdf2(password, salt, rounds) {
  return new Promise(function (resolve, reject) {
    crypto.pbkdf2(String(password), String(salt), rounds, 32, 'sha256', function (e, key) { if (e) reject(e); else resolve(key.toString('hex')); });
  });
}
function parseHash(stored) {
  var p = String(stored || '').split('$');
  if (p.length === 3 && p[0] === 'pbkdf2-sha256') return { rounds: Number(p[1]), hex: p[2] };
  return { rounds: LEGACY_ROUNDS, hex: String(stored || '') };
}
function sameHex(a, b) {
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
/** a new hash and salt for a password: { hash, salt } (both go into users.password_hash and users.salt) */
async function makePassword(password) {
  var salt = crypto.randomBytes(16).toString('hex');
  var rounds = config.passwordIterations;
  return { hash: 'pbkdf2-sha256$' + rounds + '$' + (await pbkdf2(password, salt, rounds)), salt: salt };
}
/** whether the password matches; rehash: true when the stored hash is weaker than the current setting */
async function checkPassword(password, stored, salt) {
  var h = parseHash(stored);
  if (!(h.rounds > 0)) return { ok: false, rehash: false };
  var ok = sameHex(await pbkdf2(password, salt, h.rounds), h.hex);
  return { ok: ok, rehash: ok && (h.rounds < config.passwordIterations || String(stored).indexOf('$') < 0 || String(salt).length < 32) };
}

function b64(s) { return Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); }
function unb64(s) { return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(); }
function sign(data) { return crypto.createHmac('sha256', config.tokenSecret).update(data).digest('hex'); }

function issueToken(userId, hours) {
  // iat: a token issued before the user's password was last changed is no longer accepted (authRequired)
  var body = b64(JSON.stringify({ uid: userId, iat: Date.now(), exp: Date.now() + (hours || config.tokenHours) * 3600000 }));
  return body + '.' + sign(body);
}

function verifyToken(token) {
  if (!token || token.indexOf('.') < 0) return null;
  var parts = token.split('.');
  var expected = sign(parts[0]);
  if (parts[1].length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(parts[1]), Buffer.from(expected))) return null;
  try {
    var p = JSON.parse(unb64(parts[0]));
    return p.exp > Date.now() ? p : null;
  } catch (e) { return null; }
}

function loadUser(userId) {
  return db.one(
    'SELECT u.id, u.username, u.full_name, u.role, u.approved, u.active, u.department_id, d.name AS department_name, d.code AS department_code, ' +
    'd.level AS department_level, d.parent_id AS department_parent_id, d.crop AS department_crop, u.password_changed_at ' +
    'FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = ?', [userId]
  ).then(function (u) {
    if (!u) return null;
    // effective permissions = direct grants + permissions of the user's active roles (AM-005)
    return db.query('SELECT menu_key FROM user_permissions WHERE user_id = ? UNION SELECT rp.menu_key FROM am_user_roles ur ' +
      "JOIN am_roles r ON r.id = ur.role_id AND r.status = 'active' JOIN am_role_permissions rp ON rp.role_id = r.id WHERE ur.user_id = ?",
    [userId, userId]).then(function (rows) {
      u.permissions = rows.map(function (r) { return r.menu_key; });
      return db.query('SELECT r.code, r.name FROM am_user_roles ur JOIN am_roles r ON r.id = ur.role_id WHERE ur.user_id = ? ORDER BY r.id', [userId]);
    }).then(function (roles) {
      u.roles = roles;
      return u;
    });
  });
}

function authRequired(req, res, next) {
  var h = req.headers.authorization || '';
  var token = h.indexOf('Bearer ') === 0 ? h.slice(7) : (req.query.token || '');
  userFromToken(token).then(function (r) {
    if (r.error) return res.status(401).json({ error: r.error });
    req.user = r.user;
    next();
  }).catch(next);
}

// The user a token stands for, with every check a request gets: signature and expiry, approved, active, and issued after
// the last password change (a change ends the sessions opened before it).
// Used by the API (authRequired) and the WebSocket (realtime.js). Resolves { user } or { error }.
function userFromToken(token) {
  var p = verifyToken(token);
  if (!p) return Promise.resolve({ error: 'Login required' });
  return loadUser(p.uid).then(function (u) {
    if (!u || !u.approved) return { error: 'User not approved' };
    if (!u.active) return { error: 'This account has been deactivated' };
    var changed = u.password_changed_at ? new Date(String(u.password_changed_at).replace(' ', 'T')).getTime() : 0;
    if (changed && (p.iat || 0) < changed) return { error: 'The password was changed: sign in again' }; // both to the ms (migration 017)
    delete u.password_changed_at;
    return { user: u };
  });
}

// Only users whose identifier carries the menu permission (or admins) may use the endpoint.
function requireMenu(key) {
  return function (req, res, next) {
    if (req.user.role === 'admin' || req.user.permissions.indexOf(key) >= 0) return next();
    res.status(403).json({ error: 'You do not have permission for this function (' + key + ')' });
  };
}

// any one of several menu keys is enough
function requireAnyMenu(keys) {
  return function (req, res, next) {
    if (req.user.role === 'admin' || keys.some(function (k) { return req.user.permissions.indexOf(k) >= 0; })) return next();
    res.status(403).json({ error: 'You do not have permission for this function (' + keys.join(' or ') + ')' });
  };
}

function requireAdmin(req, res, next) {
  if (req.user.role === 'admin') return next();
  res.status(403).json({ error: 'Administrator only' });
}

async function login(username, password) {
  var u = await db.one('SELECT id, password_hash, salt, approved, active FROM users WHERE username = ?', [username]);
  // an unknown user name costs the same hashing time, so the answer time does not tell which names exist
  var check = u ? await checkPassword(password, u.password_hash, u.salt) : (await pbkdf2(password, 'no-such-user', config.passwordIterations), { ok: false });
  if (!check.ok) {
    // an account still on an older, cheaper hash gets the rest of the current cost on a wrong password, so its answer is
    // not faster than one for an unknown name (it is re-hashed at its next successful sign-in)
    var used = u ? parseHash(u.password_hash).rounds : config.passwordIterations;
    if (used < config.passwordIterations) await pbkdf2(password, 'padding', config.passwordIterations - used);
    var e = new Error('Wrong username or password'); e.status = 401; throw e;
  }
  if (check.rehash) {
    var pw = await makePassword(password);
    await db.query('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?', [pw.hash, pw.salt, u.id]);
  }
  if (!u.approved) { var e2 = new Error('Your login has not been approved by the administrator yet'); e2.status = 403; throw e2; }
  if (!u.active) { var e3 = new Error('This account has been deactivated. Contact the administrator.'); e3.status = 403; throw e3; }
  var policy = await settings.security();
  await db.query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [u.id]);
  var user = await loadUser(u.id);
  return { token: issueToken(u.id, policy.sessionHours), user: user };
}

// true when the user holds the permission (administrators hold every permission)
function can(user, key) { return !!user && (user.role === 'admin' || (user.permissions || []).indexOf(key) >= 0); }

module.exports = { userFromToken: userFromToken, requireAnyMenu: requireAnyMenu, makePassword: makePassword, checkPassword: checkPassword, issueToken: issueToken, verifyToken: verifyToken,
  authRequired: authRequired, requireMenu: requireMenu, requireAdmin: requireAdmin, login: login, loadUser: loadUser, can: can };
