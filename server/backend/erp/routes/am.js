// ERP authority management (SRS 3.1, AM-001 .. AM-012): organisations, users, roles, permissions,
// activity history and security settings. Mounted at /api/erp/am, permission `erp_am`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var menus = require('../../core/menus');
var settings = require('../../core/settings');
var realtime = require('../../realtime');
var bus = require('../../core/events');

var ORG_TYPES = ['farm', 'department', 'division', 'unit', 'workteam'];
var LEVELS = ['admin', 'manager', 'operator', 'farmer'];

router.use(auth.requireMenu('erp_am'));

// ------------------------------------------------------------------ overview
router.get('/overview', h.wrap(async function (req, res) {
  var u = await db.one('SELECT COUNT(*) AS total, SUM(active = 1 AND approved = 1) AS active, SUM(active = 0) AS inactive, ' +
    'SUM(approved = 0) AS pending FROM users');
  var o = await db.one("SELECT COUNT(*) AS total, SUM(status = 'active') AS active FROM departments");
  var r = await db.one("SELECT COUNT(*) AS total FROM am_roles WHERE status = 'active'");
  var l = await db.one('SELECT SUM(success = 1) AS ok, SUM(success = 0) AS failed FROM am_login_history WHERE occurred_at >= CURDATE()');
  var changes = await db.one("SELECT COUNT(*) AS n FROM audit_log WHERE occurred_at >= CURDATE()");
  res.json({ users: { total: Number(u.total), active: Number(u.active) || 0, inactive: Number(u.inactive) || 0, pending: Number(u.pending) || 0 },
    organisations: { total: Number(o.total), active: Number(o.active) || 0 }, roles: Number(r.total),
    logins_today: { ok: Number(l.ok) || 0, failed: Number(l.failed) || 0 }, changes_today: Number(changes.n) });
}));

router.get('/menus', function (req, res) { res.json(menus.MENUS); });

// ------------------------------------------------------------------ organisations (AM-001, AM-002)
router.get('/orgs', h.wrap(async function (req, res) {
  var rows = await db.query('SELECT d.*, p.name AS parent_name, m.full_name AS manager_name, ' +
    '(SELECT COUNT(*) FROM users u WHERE u.department_id = d.id) AS members, ' +
    '(SELECT COUNT(*) FROM fields f WHERE f.department_id = d.id) AS fields, ' +
    '(SELECT COALESCE(SUM(f.area_ha), 0) FROM fields f WHERE f.department_id = d.id) AS area_ha ' +
    'FROM departments d LEFT JOIN departments p ON p.id = d.parent_id LEFT JOIN users m ON m.id = d.manager_id ' +
    'ORDER BY d.level, d.sort_order, d.id');
  res.json(db.num(rows, ['members', 'fields', 'area_ha']));
}));

async function validateOrg(b, id) {
  if (!b.name || !String(b.name).trim()) throw h.fail(400, 'Organisation name is required');
  if (!b.code || !/^[A-Za-z0-9_-]{2,20}$/.test(b.code)) throw h.fail(400, 'Organisation code: 2-20 letters, digits, - or _');
  if (b.org_type && ORG_TYPES.indexOf(b.org_type) < 0) throw h.fail(400, 'Unknown organisation type');
  var dup = await db.one('SELECT id FROM departments WHERE code = ? AND id <> ?', [b.code, id || 0]);
  if (dup) throw h.fail(409, 'Organisation code ' + b.code + ' is already used');
  var level = 1;
  if (b.parent_id) {
    var parent = await db.one('SELECT id, level, parent_id FROM departments WHERE id = ?', [b.parent_id]);
    if (!parent) throw h.fail(400, 'Parent organisation not found');
    // a parent may not be the organisation itself or one of its descendants
    for (var p = parent; p; p = p.parent_id ? await db.one('SELECT id, parent_id FROM departments WHERE id = ?', [p.parent_id]) : null) {
      if (id && p.id === Number(id)) throw h.fail(400, 'An organisation cannot be placed under itself or one of its units');
    }
    if (parent.level >= 3) throw h.fail(400, 'The hierarchy has three levels (farm, division / department, work team)');
    level = parent.level + 1;
  } else if (await db.one('SELECT id FROM departments WHERE parent_id IS NULL AND id <> ?', [id || 0])) {
    throw h.fail(400, 'There is already a top-level organisation; choose a parent');
  }
  if (b.manager_id && !(await db.one('SELECT id FROM users WHERE id = ?', [b.manager_id]))) throw h.fail(400, 'Head of organisation not found');
  return level;
}

router.post('/orgs', h.wrap(async function (req, res) {
  var b = req.body || {};
  var level = await validateOrg(b, null);
  var r = await db.transaction(async function (q) {
    var ins = await q('INSERT INTO departments (code, name, parent_id, level, crop, org_type, status, manager_id, sort_order, notes) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [b.code, String(b.name).trim(), b.parent_id || null, level, b.crop || null,
      b.org_type || (level === 3 ? 'workteam' : 'department'), b.status === 'inactive' ? 'inactive' : 'active', b.manager_id || null,
      Number(b.sort_order) || 0, b.notes || null]);
    await bus.emit(q, 'erp.organisation.created', { id: ins.insertId, code: b.code, name: b.name, parent_id: b.parent_id || null, level: level, by: req.user.username,
      text: 'Organisation ' + b.code + ' ' + String(b.name).trim() + ' created' }, { ref_id: ins.insertId, user_id: req.user.id });
    return ins;
  });
  res.json({ id: r.insertId });
}));

router.put('/orgs/:id', h.wrap(async function (req, res) {
  var org = await db.one('SELECT * FROM departments WHERE id = ?', [req.params.id]);
  if (!org) throw h.fail(404, 'Organisation not found');
  var b = Object.assign({}, org, req.body || {});
  var level = await validateOrg(b, org.id);
  if (level !== org.level && (await db.one('SELECT id FROM departments WHERE parent_id = ?', [org.id]))) {
    throw h.fail(409, 'Move the sub-units first: this organisation has units below it, so its level cannot change');
  }
  await db.query('UPDATE departments SET code = ?, name = ?, parent_id = ?, level = ?, crop = ?, org_type = ?, status = ?, manager_id = ?, ' +
    'sort_order = ?, notes = ? WHERE id = ?', [b.code, String(b.name).trim(), b.parent_id || null, level, b.crop || null, b.org_type,
    b.status === 'inactive' ? 'inactive' : 'active', b.manager_id || null, Number(b.sort_order) || 0, b.notes || null, org.id]);
  res.json({ ok: true });
}));

router.delete('/orgs/:id', h.wrap(async function (req, res) {
  var id = req.params.id;
  var used = await db.one('SELECT (SELECT COUNT(*) FROM users WHERE department_id = ?) AS users, ' +
    '(SELECT COUNT(*) FROM departments WHERE parent_id = ?) AS units, (SELECT COUNT(*) FROM fields WHERE department_id = ?) AS fields, ' +
    '(SELECT COUNT(*) FROM production_plans WHERE department_id = ?) AS plans', [id, id, id, id]);
  if (Number(used.users) + Number(used.units) + Number(used.fields) + Number(used.plans) > 0) {
    throw h.fail(409, 'The organisation still has ' + [used.users + ' users', used.units + ' units', used.fields + ' fields', used.plans + ' plans']
      .filter(function (t) { return t[0] !== '0'; }).join(', ') + '. Set it inactive instead, or move them first.');
  }
  await db.query('DELETE FROM departments WHERE id = ?', [id]);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ users (AM-003, AM-009)
router.get('/users', h.wrap(async function (req, res) {
  var users = await db.query('SELECT u.id, u.username, u.full_name, u.role, u.approved, u.active, u.department_id, u.employee_no, u.phone, ' +
    'u.email, u.version, u.created_at, u.last_login_at, u.deactivated_at, u.deactivated_reason, d.name AS department_name, d.code AS department_code ' +
    'FROM users u JOIN departments d ON d.id = u.department_id ORDER BY u.approved, d.level, d.id, u.id');
  var roles = await db.query('SELECT ur.user_id, r.id, r.code, r.name FROM am_user_roles ur JOIN am_roles r ON r.id = ur.role_id ORDER BY r.id');
  var direct = await db.query('SELECT user_id, menu_key FROM user_permissions');
  var rm = {};
  var dm = {};
  roles.forEach(function (r) { (rm[r.user_id] = rm[r.user_id] || []).push({ id: r.id, code: r.code, name: r.name }); });
  direct.forEach(function (p) { (dm[p.user_id] = dm[p.user_id] || []).push(p.menu_key); });
  users.forEach(function (u) { u.roles = rm[u.id] || []; u.direct_permissions = dm[u.id] || []; });
  res.json(users);
}));

router.get('/users/:id', h.wrap(async function (req, res) {
  var u = await auth.loadUser(req.params.id);
  if (!u) throw h.fail(404, 'User not found');
  var extra = await db.one('SELECT employee_no, phone, email, version, created_at, last_login_at, deactivated_at, deactivated_reason FROM users WHERE id = ?', [u.id]);
  u.direct_permissions = (await db.query('SELECT menu_key FROM user_permissions WHERE user_id = ?', [u.id])).map(function (r) { return r.menu_key; });
  res.json(Object.assign(u, extra));
}));

async function setRoles(userId, roleIds, by) {
  await db.query('DELETE FROM am_user_roles WHERE user_id = ?', [userId]);
  var ids = (roleIds || []).map(Number).filter(Boolean);
  if (!ids.length) return;
  var found = await db.query('SELECT id FROM am_roles WHERE id IN (?)', [ids]);
  if (found.length !== ids.length) throw h.fail(400, 'Unknown role');
  await db.query('INSERT INTO am_user_roles (user_id, role_id, assigned_by, assigned_at) VALUES ?',
    [ids.map(function (r) { return [userId, r, by, new Date()]; })]);
}

async function setDirect(userId, keys) {
  await db.query('DELETE FROM user_permissions WHERE user_id = ?', [userId]);
  var rows = (keys || []).filter(menus.valid).map(function (k) { return [userId, k]; });
  if (rows.length) await db.query('INSERT INTO user_permissions (user_id, menu_key) VALUES ?', [rows]);
}

var checkPassword = require('../lib/accounts').checkPassword;

// ---- who may grant what (AM-005, AM-006): account management must not be a way to more rights than one holds
function isAdmin(user) { return user.role === 'admin'; }
// a non-administrator may not touch an administrator's account (profile, roles, password, status)
function guardAdminTarget(req, target) {
  if (target && target.role === 'admin' && !isAdmin(req.user)) throw h.fail(403, 'Only an administrator can change an administrator account');
}
// direct permissions: a non-administrator grants only permissions it holds itself
function guardKeys(req, keys, before) {
  if (isAdmin(req.user)) return;
  var had = before || [];
  var extra = (keys || []).filter(function (k) { return had.indexOf(k) < 0 && req.user.permissions.indexOf(k) < 0; });
  if (extra.length) throw h.fail(403, 'You can only grant permissions you hold yourself (not ' + extra.join(', ') + ')');
}
// roles: a non-administrator assigns only roles whose permissions it holds itself, and never the ADMIN role
async function guardRoles(req, roleIds, before) {
  if (isAdmin(req.user)) return;
  var had = (before || []).map(Number);
  var added = (roleIds || []).map(Number).filter(function (id) { return id && had.indexOf(id) < 0; });
  if (!added.length) return;
  var roles = await db.query('SELECT r.id, r.code, r.name, GROUP_CONCAT(p.menu_key) AS keys_ FROM am_roles r LEFT JOIN am_role_permissions p ON p.role_id = r.id ' +
    'WHERE r.id IN (?) GROUP BY r.id', [added]);
  roles.forEach(function (r) {
    if (r.code === 'ADMIN') throw h.fail(403, 'Only an administrator can assign the administrator role');
    var missing = String(r.keys_ || '').split(',').filter(function (k) { return k && req.user.permissions.indexOf(k) < 0; });
    if (missing.length) throw h.fail(403, 'You can only assign roles whose permissions you hold yourself (' + r.name + ' also gives ' + missing.join(', ') + ')');
  });
}
async function currentGrants(userId) {
  return {
    roles: (await db.query('SELECT role_id FROM am_user_roles WHERE user_id = ?', [userId])).map(function (r) { return Number(r.role_id); }),
    keys: (await db.query('SELECT menu_key FROM user_permissions WHERE user_id = ?', [userId])).map(function (r) { return r.menu_key; })
  };
}
function sameSet(a, b) {
  var x = (a || []).map(String).sort();
  var y = (b || []).map(String).sort();
  return x.length === y.length && x.every(function (v, i) { return v === y[i]; });
}
// the farm always keeps an administrator who can sign in
async function keepAnAdmin(target) {
  var n = await db.one("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND approved = 1 AND id <> ?", [target.id]);
  if (!Number(n.n)) throw h.fail(409, 'This is the last active administrator');
}

function changedSince(u) {
  var e = h.fail(409, 'Someone else changed ' + u.full_name + ' (' + u.username + ') after you opened it. Reload, check the change and make yours again.');
  e.extra = { version: Number(u.version) };
  return e;
}

router.post('/users', h.wrap(async function (req, res) {
  var b = req.body || {};
  if (!b.username || !/^[A-Za-z0-9_.-]{3,50}$/.test(b.username)) throw h.fail(400, 'User name: 3-50 letters, digits, . - or _');
  if (!b.full_name || !b.department_id) throw h.fail(400, 'Full name and organisation are required');
  await checkPassword(b.password);
  if (b.role && LEVELS.indexOf(b.role) < 0) throw h.fail(400, 'Unknown authority level');
  if (b.role === 'admin' && req.user.role !== 'admin') throw h.fail(403, 'Only an administrator can create administrators');
  guardKeys(req, (b.direct_permissions || []).filter(menus.valid));
  await guardRoles(req, b.role_ids);
  if (await db.one('SELECT id FROM users WHERE username = ?', [b.username])) throw h.fail(409, 'User name already exists');
  if (!(await db.one('SELECT id FROM departments WHERE id = ?', [b.department_id]))) throw h.fail(400, 'Organisation not found');
  var pw = await auth.makePassword(b.password);
  var salt = pw.salt;
  var r = await db.query('INSERT INTO users (username, password_hash, salt, full_name, department_id, role, approved, active, employee_no, phone, ' +
    'email, created_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, NOW(), NOW(3))', [b.username, pw.hash,
    salt, b.full_name, b.department_id, b.role || 'operator', b.approved === false ? 0 : 1, b.employee_no || null, b.phone || null, b.email || null]);
  await setRoles(r.insertId, b.role_ids, req.user.id);
  await setDirect(r.insertId, b.direct_permissions);
  res.json({ id: r.insertId });
}));

router.put('/users/:id', h.wrap(async function (req, res) {
  var b = req.body || {};
  var u = await db.one('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw h.fail(404, 'User not found');
  if (b.role && LEVELS.indexOf(b.role) < 0) throw h.fail(400, 'Unknown authority level');
  if ((b.role === 'admin' || u.role === 'admin') && b.role !== u.role && req.user.role !== 'admin') throw h.fail(403, 'Only an administrator can change administrator rights');
  if (u.id === req.user.id && b.role && b.role !== u.role) throw h.fail(400, 'You cannot change your own authority level');
  guardAdminTarget(req, u);
  var grants = await currentGrants(u.id);
  var newRoles = Array.isArray(b.role_ids) ? b.role_ids.map(Number).filter(Boolean) : null;
  var newKeys = Array.isArray(b.direct_permissions) ? b.direct_permissions.filter(menus.valid) : null;
  if (u.id === req.user.id && ((newRoles && !sameSet(newRoles, grants.roles)) || (newKeys && !sameSet(newKeys, grants.keys)))) {
    throw h.fail(403, 'You cannot change your own roles or permissions; another administrator does that');
  }
  if (newKeys) guardKeys(req, newKeys, grants.keys);
  if (newRoles) await guardRoles(req, newRoles, grants.roles);
  if (u.role === 'admin' && ((b.approved !== undefined && !b.approved) || (b.role && b.role !== 'admin'))) await keepAnAdmin(u);
  // version-based (SAD 8.3): a save that names the version it was made on is refused if the user changed since
  var given = b.version === undefined || b.version === null ? null : Number(b.version);
  if (given !== null && !(given >= 1)) throw h.fail(400, 'version: the version of the user the change was made on');
  if (given !== null && given !== Number(u.version)) throw changedSince(u);
  var up = await db.query('UPDATE users SET full_name = ?, department_id = ?, role = ?, approved = ?, employee_no = ?, phone = ?, email = ?, ' +
    'version = version + 1 WHERE id = ? AND version = ?',
    [b.full_name || u.full_name, b.department_id || u.department_id, b.role || u.role, b.approved === undefined ? u.approved : (b.approved ? 1 : 0),
      b.employee_no === undefined ? u.employee_no : b.employee_no || null, b.phone === undefined ? u.phone : b.phone || null,
      b.email === undefined ? u.email : b.email || null, u.id, u.version]);
  if (!up.affectedRows) throw changedSince(await db.one('SELECT * FROM users WHERE id = ?', [u.id])); // changed while this request ran
  if (Array.isArray(b.role_ids)) await setRoles(u.id, b.role_ids, req.user.id);
  if (Array.isArray(b.direct_permissions)) await setDirect(u.id, b.direct_permissions);
  res.json({ ok: true, version: Number(u.version) + 1 });
}));

router.post('/users/:id/active', h.wrap(async function (req, res) {
  var b = req.body || {};
  var u = await db.one('SELECT id, username, role, active FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw h.fail(404, 'User not found');
  guardAdminTarget(req, u);
  var active = b.active !== false;
  if (!active) {
    if (u.id === req.user.id) throw h.fail(400, 'You cannot deactivate your own account');
    if (u.role === 'admin') {
      var admins = await db.one("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND approved = 1 AND id <> ?", [u.id]);
      if (!Number(admins.n)) throw h.fail(409, 'This is the last active administrator');
    }
    if (!b.reason || !String(b.reason).trim()) throw h.fail(400, 'Give a reason for the deactivation');
  }
  await db.query('UPDATE users SET active = ?, deactivated_at = ?, deactivated_reason = ?, version = version + 1 WHERE id = ?',
    [active ? 1 : 0, active ? null : new Date(), active ? null : String(b.reason).slice(0, 120), u.id]);
  realtime.publish('system.alerts', active ? 'account-activated' : 'account-deactivated',
    { username: u.username, by: req.user.username, text: 'Account "' + u.username + '" ' + (active ? 'activated' : 'deactivated') + ' by ' + req.user.full_name });
  res.json({ ok: true });
}));

router.post('/users/:id/approve', h.wrap(async function (req, res) {
  var target = await db.one('SELECT id, role FROM users WHERE id = ?', [req.params.id]);
  if (!target) throw h.fail(404, 'User not found');
  if (target.role === 'admin' && !isAdmin(req.user)) throw h.fail(403, 'Only an administrator can approve an administrator');
  await db.query('UPDATE users SET approved = 1, version = version + 1 WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

router.post('/users/:id/password', h.wrap(async function (req, res) {
  var b = req.body || {};
  guardAdminTarget(req, await db.one('SELECT id, role FROM users WHERE id = ?', [req.params.id]));
  await checkPassword(b.password);
  var pw = await auth.makePassword(b.password);
  var salt = pw.salt;
  var r = await db.query('UPDATE users SET password_hash = ?, salt = ?, password_changed_at = NOW(3), version = version + 1 WHERE id = ?',
    [pw.hash, salt, req.params.id]);
  if (!r.affectedRows) throw h.fail(404, 'User not found');
  res.json({ ok: true });
}));

// AM-007 / AM-008: what a user did and when the user logged in
router.get('/users/:id/activity', h.wrap(async function (req, res) {
  var u = await db.one('SELECT id, username FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw h.fail(404, 'User not found');
  var actions = await db.query('SELECT id, occurred_at, system_code, action, path, status_code, duration_ms, ip FROM audit_log ' +
    'WHERE user_id = ? ORDER BY id DESC LIMIT 100', [u.id]);
  var logins = await db.query('SELECT id, occurred_at, success, reason, ip, user_agent FROM am_login_history WHERE username = ? ' +
    'ORDER BY id DESC LIMIT 50', [u.username]);
  var bySystem = await db.query('SELECT system_code, COUNT(*) AS n FROM audit_log WHERE user_id = ? AND occurred_at > NOW() - INTERVAL 30 DAY ' +
    'GROUP BY system_code', [u.id]);
  res.json({ actions: actions, logins: logins, last_30_days: db.num(bySystem, ['n']) });
}));

// ------------------------------------------------------------------ roles and permissions (AM-004, AM-005, AM-010)
router.get('/roles', h.wrap(async function (req, res) {
  var roles = await db.query('SELECT r.*, (SELECT COUNT(*) FROM am_user_roles ur WHERE ur.role_id = r.id) AS users FROM am_roles r ORDER BY r.id');
  var perms = await db.query('SELECT role_id, menu_key FROM am_role_permissions');
  roles.forEach(function (r) {
    r.users = Number(r.users);
    r.permissions = perms.filter(function (p) { return p.role_id === r.id; }).map(function (p) { return p.menu_key; });
  });
  res.json(roles);
}));

async function validateRole(b, id) {
  if (!b.name || !String(b.name).trim()) throw h.fail(400, 'Role name is required');
  if (!b.code || !/^[A-Z0-9_]{2,30}$/.test(b.code)) throw h.fail(400, 'Role code: 2-30 capital letters, digits or _');
  if (await db.one('SELECT id FROM am_roles WHERE code = ? AND id <> ?', [b.code, id || 0])) throw h.fail(409, 'Role code already exists');
}

async function setRolePermissions(roleId, keys) {
  await db.query('DELETE FROM am_role_permissions WHERE role_id = ?', [roleId]);
  var rows = (keys || []).filter(menus.valid).map(function (k) { return [roleId, k]; });
  if (rows.length) await db.query('INSERT INTO am_role_permissions (role_id, menu_key) VALUES ?', [rows]);
}

router.post('/roles', h.wrap(async function (req, res) {
  var b = req.body || {};
  await validateRole(b, null);
  guardKeys(req, (b.permissions || []).filter(menus.valid));
  var r = await db.query("INSERT INTO am_roles (code, name, description, builtin, status, created_at) VALUES (?, ?, ?, 0, 'active', NOW())",
    [b.code, b.name, b.description || null]);
  await setRolePermissions(r.insertId, b.permissions);
  res.json({ id: r.insertId });
}));

router.put('/roles/:id', h.wrap(async function (req, res) {
  var role = await db.one('SELECT * FROM am_roles WHERE id = ?', [req.params.id]);
  if (!role) throw h.fail(404, 'Role not found');
  var b = Object.assign({}, role, req.body || {});
  if (role.builtin) b.code = role.code; // shipped roles keep their code
  if (role.code === 'ADMIN' && !isAdmin(req.user)) throw h.fail(403, 'Only an administrator can change the administrator role');
  if (Array.isArray((req.body || {}).permissions)) {
    guardKeys(req, req.body.permissions.filter(menus.valid), (await db.query('SELECT menu_key FROM am_role_permissions WHERE role_id = ?', [role.id])).map(function (r) { return r.menu_key; }));
  }
  await validateRole(b, role.id);
  if (role.code === 'ADMIN' && b.status === 'inactive') throw h.fail(400, 'The administrator role cannot be deactivated');
  await db.query('UPDATE am_roles SET code = ?, name = ?, description = ?, status = ? WHERE id = ?',
    [b.code, b.name, b.description || null, b.status === 'inactive' ? 'inactive' : 'active', role.id]);
  if (Array.isArray((req.body || {}).permissions)) await setRolePermissions(role.id, req.body.permissions);
  res.json({ ok: true });
}));

router.delete('/roles/:id', h.wrap(async function (req, res) {
  var role = await db.one('SELECT * FROM am_roles WHERE id = ?', [req.params.id]);
  if (!role) throw h.fail(404, 'Role not found');
  if (role.builtin) throw h.fail(409, 'Roles shipped with the system cannot be deleted; set them inactive instead');
  var n = await db.one('SELECT COUNT(*) AS n FROM am_user_roles WHERE role_id = ?', [role.id]);
  if (Number(n.n)) throw h.fail(409, 'The role is still assigned to ' + n.n + ' users');
  await db.query('DELETE FROM am_role_permissions WHERE role_id = ?', [role.id]);
  await db.query('DELETE FROM am_roles WHERE id = ?', [role.id]);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ security settings (AM-011, AM-012)
router.get('/security', h.wrap(async function (req, res) {
  res.json(await settings.security());
}));

router.put('/security', h.wrap(async function (req, res) {
  var b = req.body || {};
  var rules = { maxFailedLogins: [3, 20, 'security.max_failed_logins'], lockoutMinutes: [1, 1440, 'security.lockout_minutes'],
    sessionHours: [1, 72, 'security.session_hours'], passwordMinLength: [4, 32, 'security.password_min_length'] };
  var out = {};
  Object.keys(rules).forEach(function (k) {
    if (b[k] === undefined) return;
    var v = Number(b[k]);
    if (!isFinite(v) || v !== Math.round(v) || v < rules[k][0] || v > rules[k][1]) throw h.fail(400, k + ' must be a whole number from ' + rules[k][0] + ' to ' + rules[k][1]);
    out[rules[k][2]] = v;
  });
  if (req.user.role !== 'admin') throw h.fail(403, 'Only an administrator can change security settings');
  await settings.set(out);
  res.json(await settings.security());
}));

module.exports = router;
