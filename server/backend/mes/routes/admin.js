// Authorization overview of the MES prototype (administrator only): read only.
// Users, roles, permissions and organisation units are managed in ERP authority management (/api/erp/am, the screens at
// /erp/am), which applies the password policy, the role rules and the checks before a unit is deleted. The prototype's own
// write routes here are retired (since 15 December 2026, SAD section 6.3): they changed the same tables without those rules
// and were no longer used by any screen. A write answers 410 with the address to use instead.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');

var MENUS = require('../../core/menus').MENUS;

router.use(auth.requireAdmin);

router.use(function (req, res, next) {
  if (req.method === 'GET') return next();
  res.status(410).json({ error: 'Users and organisation units are changed in ERP authority management (/erp/am), not here', moved_to: '/api/erp/am' });
});

router.get('/menus', function (req, res) { res.json(MENUS); });

router.get('/users', h.wrap(async function (req, res) {
  var users = await db.query('SELECT u.id, u.username, u.full_name, u.role, u.approved, u.department_id, u.created_at, ' +
    'd.name AS department_name, d.level AS department_level FROM users u JOIN departments d ON d.id = u.department_id ' +
    'ORDER BY u.approved, d.level, u.department_id, u.id');
  var perms = await db.query('SELECT user_id, menu_key FROM user_permissions');
  var map = {};
  perms.forEach(function (p) { (map[p.user_id] = map[p.user_id] || []).push(p.menu_key); });
  users.forEach(function (u) { u.permissions = map[u.id] || []; });
  res.json(users);
}));

// ---- organisation system (hierarchical structure)
router.get('/departments', h.wrap(async function (req, res) {
  res.json(await db.query('SELECT d.*, (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id) AS members ' +
    'FROM departments d ORDER BY d.level, d.id'));
}));

module.exports = router;
module.exports.MENUS = MENUS;
