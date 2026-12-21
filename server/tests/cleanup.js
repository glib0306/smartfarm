// Removes what an API test created in the farm database and the API cannot delete (it only deactivates or withdraws):
// test user accounts, roles, organisation units, varieties and employees. Used by erp_test.js and hr_profile_test.ts;
// node server/tests/cleanup.js removes the leftovers of earlier runs.
// A record that real data still refers to is not deleted: a user is then deactivated, a unit set inactive, and it is reported.
var db = require('../backend/core/db');

// rows that belong to the account itself and go with it
var USER_OWN = ['am_user_roles', 'user_permissions', 'am_login_history', 'audit_log', 'sys_events'];
// everything recorded about an employee
var EMPLOYEE_OWN = ['hr_attendance', 'hr_career', 'hr_education', 'hr_employee_photos', 'hr_family_members', 'hr_qualifications', 'hr_remuneration',
  'hr_safety_records', 'hr_skill_assessments', 'hr_social_insurance', 'hr_training_attendees', 'hr_welfare'];

async function removeUser(id) {
  for (var i = 0; i < USER_OWN.length; i++) await db.query('DELETE FROM ' + USER_OWN[i] + ' WHERE user_id = ?', [id]);
  try { await db.query('DELETE FROM users WHERE id = ?', [id]); return 'deleted'; } catch (e) {
    await db.query('UPDATE users SET active = 0, approved = 0 WHERE id = ?', [id]);
    return 'deactivated (' + e.code + ')';
  }
}
async function removeRole(id) {
  await db.query('DELETE FROM am_role_permissions WHERE role_id = ?', [id]);
  await db.query('DELETE FROM am_user_roles WHERE role_id = ?', [id]);
  try { await db.query('DELETE FROM am_roles WHERE id = ?', [id]); return 'deleted'; } catch (e) { return 'kept (' + e.code + ')'; }
}
async function removeUnit(id) {
  try { await db.query('DELETE FROM departments WHERE id = ?', [id]); return 'deleted'; } catch (e) {
    await db.query("UPDATE departments SET status = 'inactive' WHERE id = ?", [id]);
    return 'set inactive (' + e.code + ')';
  }
}

/** the records of hr_profile_test.ts: employees "Profile Test Person" (position Tester), or the one given */
async function hrProfileTest(id) {
  var rows = id ? [{ id: id }] : await db.query("SELECT id FROM hr_employees WHERE full_name = 'Profile Test Person' AND position = 'Tester'");
  for (var i = 0; i < rows.length; i++) {
    for (var j = 0; j < EMPLOYEE_OWN.length; j++) await db.query('DELETE FROM ' + EMPLOYEE_OWN[j] + ' WHERE employee_id = ?', [rows[i].id]);
    await db.query("DELETE FROM hr_employees WHERE id = ? AND full_name = 'Profile Test Person'", [rows[i].id]);
  }
  return rows.length;
}

/** the records of erp_test.js: users clerk<n>, roles LAND_<n>, units "Test unit <n>", varieties "Test rice <n>" (all runs, or one suffix) */
async function erpTest(suffix) {
  var like = suffix ? String(suffix) : '%';
  var out = [];
  var users = await db.query("SELECT id, username FROM users WHERE username LIKE ? AND full_name IN ('Land Clerk', 'Clerk')", ['clerk' + like]);
  for (var i = 0; i < users.length; i++) out.push(users[i].username + ': ' + await removeUser(users[i].id));
  var roles = await db.query("SELECT id, code FROM am_roles WHERE code LIKE ? AND name = 'Land clerk'", ['LAND\\_' + like]);
  for (var j = 0; j < roles.length; j++) out.push(roles[j].code + ': ' + await removeRole(roles[j].id));
  var units = await db.query("SELECT id, code FROM departments WHERE name LIKE ? AND code LIKE 'T%'", ['Test unit ' + like]);
  for (var k = 0; k < units.length; k++) out.push(units[k].code + ': ' + await removeUnit(units[k].id));
  await db.query("DELETE FROM cultivars WHERE name LIKE ? AND code LIKE 'RT-%'", ['Test rice ' + like]);
  return out;
}

/** the plans of erp_test.js: an annual plan with its seasons in a free year of 2040-2094 (each run takes a new one), their
 *  lines and history, and the MES plans the approval derived from them. year: that run's year; none = every test year.
 *  A MES plan that production orders, daily reports or CPS simulations refer to is kept (and its ERP plan with it). */
var TEST_YEARS = [2040, 2094];
async function testPlans(year) {
  var range = year ? [Number(year), Number(year)] : TEST_YEARS;
  if (!(range[0] >= TEST_YEARS[0] && range[1] <= TEST_YEARS[1])) return 0;
  var ids = (await db.query('SELECT id FROM pl_plans WHERE year BETWEEN ? AND ?', range)).map(function (r) { return r.id; });
  if (!ids.length) return 0;
  var mes = (await db.query('SELECT id FROM production_plans WHERE erp_plan_id IN (?)', [ids])).map(function (r) { return r.id; });
  if (mes.length) {
    var used = await db.query('SELECT plan_id AS id FROM mes_production_orders WHERE plan_id IN (?) UNION SELECT five_plan_id FROM daily_reports WHERE five_plan_id IN (?) ' +
      'UNION SELECT production_plan_id FROM cps_simulations WHERE production_plan_id IN (?)', [mes, mes, mes]);
    if (used.length) return 'kept: MES plan(s) ' + used.map(function (r) { return r.id; }).join(', ') + ' are in use';
    await db.query('DELETE FROM plan_tasks WHERE plan_id IN (?)', [mes]);
    await db.query('DELETE FROM plan_resources WHERE plan_id IN (?)', [mes]);
    await db.query('UPDATE production_plans SET parent_id = NULL WHERE id IN (?)', [mes]);
    await db.query('DELETE FROM production_plans WHERE id IN (?)', [mes]);
  }
  var own = ['pl_crop_lines', 'pl_resource_lines', 'pl_target_lines', 'pl_plan_history'];
  for (var i = 0; i < own.length; i++) await db.query('DELETE FROM ' + own[i] + ' WHERE plan_id IN (?)', [ids]);
  await db.query('UPDATE pl_plans SET parent_id = NULL, previous_id = NULL WHERE id IN (?)', [ids]);
  var r = await db.query('DELETE FROM pl_plans WHERE id IN (?)', [ids]);
  return r.affectedRows;
}

/** the test device of hardware_test.ts (TST-<n>, retired through the API) with its communication log */
async function hardwareTest(deviceId) {
  var rows = deviceId ? [{ id: deviceId }] : await db.query("SELECT id FROM iot_devices WHERE device_no LIKE 'TST-%' AND name = 'Test gateway'");
  for (var i = 0; i < rows.length; i++) {
    await db.query('DELETE FROM iot_comm_log WHERE device_id = ?', [rows[i].id]);
    await db.query("DELETE FROM iot_devices WHERE id = ? AND name = 'Test gateway'", [rows[i].id]);
  }
  return rows.length;
}

/**
 * The production orders the API tests make (mes_orders_test.js "Test pruning <n>", erp_areas_test.ts "ERP hook test <n>",
 * sync_test.ts "Sync test pruning|thinning <n>") with everything they caused: progress, workers, machines, materials, events,
 * the stock their completion issued (the stock comes back), machine log rows, quality deviations raised on them and their
 * domain events. Without this every run left its orders in the farm's dashboards and took material out of real stock.
 */
var TEST_ORDER = '^(Test pruning|ERP hook test|Sync test (pruning|thinning)) [0-9]+$';
async function testOrders() {
  var ids = (await db.query('SELECT id FROM mes_production_orders WHERE process REGEXP ?', [TEST_ORDER])).map(function (r) { return r.id; });
  if (!ids.length) return 0;
  var dev = (await db.query('SELECT id FROM qm_deviations WHERE order_id IN (?)', [ids])).map(function (r) { return r.id; });
  if (dev.length) {
    await db.query('DELETE FROM qm_actions WHERE deviation_id IN (?)', [dev]);
    await db.query('DELETE FROM qm_deviations WHERE id IN (?)', [dev]);
  }
  await db.query("DELETE FROM sfm_stock_moves WHERE ref_type = 'order' AND ref_id IN (?)", [ids]);
  await db.query("DELETE FROM sys_events WHERE type LIKE 'mes.order.%' AND ref_id IN (?)", [ids]);
  var own = ['fem_machine_log', 'qm_inspections', 'mes_order_events', 'mes_order_machines', 'mes_order_materials', 'mes_order_progress', 'mes_order_workers'];
  for (var i = 0; i < own.length; i++) await db.query('DELETE FROM ' + own[i] + ' WHERE order_id IN (?)', [ids]);
  await db.query('DELETE FROM mes_production_orders WHERE id IN (?) AND process REGEXP ?', [ids, TEST_ORDER]);
  return ids.length;
}

/** the records of sync_test.ts: its devices ("TST-SYNC ...", their log goes with them) and the observations its operations made */
async function syncTest(made) {
  made = made || {};
  if ((made.pests || []).length) await db.query("DELETE FROM pests WHERE id IN (?) AND location_desc = 'sync test'", [made.pests]);
  if ((made.surveys || []).length) await db.query("DELETE FROM growth_surveys WHERE id IN (?) AND notes = 'sync test'", [made.surveys]);
  if ((made.attendance || []).length) await db.query('DELETE FROM hr_attendance WHERE id IN (?)', [made.attendance]);
  var r = await db.query("DELETE FROM sys_sync_devices WHERE name LIKE 'TST-SYNC%'");
  return r.affectedRows;
}

/** the CPS recommendations cps_test.ts decided (by id), or, run on its own, those it left (notes starting with cps_test, and the
 *  decisions of the runs before the notes: dismissed 'field inspected, not needed' / 'test of parallel decisions', done without a
 *  note, all by the agronomist test login). A decided recommendation is not raised again for 3 days, so they would use up the
 *  open ones the test needs; the next refresh raises them again from the data. */
async function cpsTestDecisions(ids) {
  var r = ids ? (ids.length ? await db.query('DELETE FROM cps_recommendations WHERE id IN (?)', [ids]) : { affectedRows: 0 })
    : await db.query("DELETE r FROM cps_recommendations r JOIN users u ON u.id = r.decided_by WHERE u.username = 'agronomist' AND (r.decision_note LIKE 'cps_test%' OR " +
      "(r.status = 'dismissed' AND r.decision_note IN ('field inspected, not needed', 'test of parallel decisions')) OR (r.status = 'done' AND r.decision_note IS NULL))");
  return r.affectedRows;
}

module.exports = { testPlans: testPlans, cpsTestDecisions: cpsTestDecisions, testOrders: testOrders, erpTest: erpTest, hardwareTest: hardwareTest, syncTest: syncTest, hrProfileTest: hrProfileTest, removeUser: removeUser, end: function () { db.pool.end(function () {}); } };

if (require.main === module) {
  (async function () {
    var n = await hrProfileTest(); // first: an employee can hold a test unit
    var out = await erpTest();
    if (n) out.push(n + ' test employee(s) deleted');
    var d = await hardwareTest();
    if (d) out.push(d + ' test device(s) deleted');
    var s = await syncTest();
    if (s) out.push(s + ' test offline device(s) deleted');
    var cr = await cpsTestDecisions();
    if (cr) out.push(cr + ' CPS test decision(s) deleted');
    var o = await testOrders();
    var tp = await testPlans();
    if (tp) out.push(typeof tp === 'number' ? tp + ' test ERP plan(s) of 2040-2094 deleted, with their lines and MES plans' : 'test plans ' + tp);
    if (o) out.push(o + ' test production order(s) deleted, with their stock issues and records');
    console.log(out.length ? out.join('\n') : 'nothing to remove');
  })().catch(function (e) { console.error(e.message); process.exitCode = 1; }).then(function () { db.pool.end(function () {}); });
}
