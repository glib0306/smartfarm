// ERP authority management (AM) as a library: user accounts created from outside the AM screens.
var db = require('../../core/db');
var h = require('../../core/http');
var auth = require('../../core/auth');
var settings = require('../../core/settings');

/** the password policy of ERP AM (security.password_min_length) */
async function checkPassword(pw) {
  var policy = await settings.security();
  if (!pw || String(pw).length < policy.passwordMinLength) throw h.fail(400, 'The password needs at least ' + policy.passwordMinLength + ' characters');
}

/**
 * A self-registration (MES sign-in page): an unapproved farmer account with the home menu only, which an administrator
 * approves in ERP AM. Returns the new user's id.
 */
async function registerApplicant(b) {
  if (!b.username || !b.password || !b.full_name || !b.department_id) throw h.fail(400, 'All fields are required');
  if (!/^[A-Za-z0-9_.-]{3,50}$/.test(b.username)) throw h.fail(400, 'User name: 3-50 letters, digits, . - or _');
  await checkPassword(b.password);
  if (await db.one('SELECT id FROM users WHERE username = ?', [b.username])) throw h.fail(409, 'Username already exists');
  if (!(await db.one('SELECT id FROM departments WHERE id = ?', [b.department_id]))) throw h.fail(400, 'Unknown department');
  var pw = await auth.makePassword(b.password);
  return db.transaction(async function (q) {
    var r = await q('INSERT INTO users (username, password_hash, salt, full_name, department_id, role, approved, created_at) ' +
      "VALUES (?, ?, ?, ?, ?, 'farmer', 0, NOW())", [b.username, pw.hash, pw.salt, b.full_name, b.department_id]);
    await q("INSERT INTO user_permissions (user_id, menu_key) VALUES (?, 'home')", [r.insertId]);
    return r.insertId;
  });
}

module.exports = { registerApplicant: registerApplicant, checkPassword: checkPassword };
