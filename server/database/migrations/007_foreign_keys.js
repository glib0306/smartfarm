// Migration 007: foreign keys between the tables of the SmartFarm database (SAD section 2.7, roadmap R1).
//
// smartfarm.sql has no foreign keys, so nothing stopped a row from pointing at a record that does not exist. This migration
// adds one constraint per reference column whose target is unambiguous: 231 links in 113 tables (fields, organisation units,
// users, varieties, orders, plans, stock, devices, ...). Left out on purpose: columns that point to different tables row by row
// (ref_id, source_id, record_id, document_id) and person columns that may hold a user or an employee (operator_id, keeper_id,
// manager_id, ...).
//
// It looks at the data first and never changes it. For every link:
// - already there (a rerun after a failure, or a database restored from a later backup): skipped;
// - the column type differs from the target's id: skipped and reported;
// - rows point to a record that does not exist (orphans): skipped and reported with the count; repair them and add the
//   constraint by hand, or in a later migration;
// - otherwise the constraint fk_<table>_<column> is added. Deleting a record that is still used is refused (RESTRICT), except
//   for two optional links that are set to NULL instead: a saved CPS simulation keeps its result when its plan is rebuilt,
//   and a technical measure keeps its field when the pest record behind it is deleted.
// The orphans are counted just before each table is altered, with the server's jobs not yet running, so the constraints are
// added without the table copy that foreign_key_checks = 1 would force.

// [table, column, target table (its id), on delete (default RESTRICT)]
var LINKS = [
  ['acs_commands', 'controller_id', 'acs_controllers'], ['acs_commands', 'point_id', 'acs_points'], ['acs_commands', 'requested_by', 'users'],
  ['acs_controllers', 'device_id', 'iot_devices'], ['acs_controllers', 'greenhouse_id', 'cps_greenhouses'], ['acs_controllers', 'estop_by', 'users'],
  ['acs_events', 'controller_id', 'acs_controllers'], ['acs_events', 'point_id', 'acs_points'], ['acs_events', 'user_id', 'users'], ['acs_events', 'ack_by', 'users'],
  ['acs_points', 'controller_id', 'acs_controllers'], ['acs_points', 'device_id', 'iot_devices'], ['acs_points', 'pump_id', 'irrigation_pumps'], ['acs_points', 'source_sensor_id', 'cps_sensors'],
  ['acs_programs', 'controller_id', 'acs_controllers'],
  ['acs_schedules', 'controller_id', 'acs_controllers'],
  ['ai_notes', 'created_by', 'users'],
  ['am_login_history', 'user_id', 'users'],
  ['am_role_permissions', 'role_id', 'am_roles'],
  ['am_user_roles', 'user_id', 'users'], ['am_user_roles', 'role_id', 'am_roles'],
  ['attendance', 'user_id', 'users'], ['attendance', 'field_id', 'fields'],
  ['audit_log', 'user_id', 'users'],
  ['cps_alarms', 'sensor_id', 'cps_sensors'], ['cps_alarms', 'field_id', 'fields'], ['cps_alarms', 'greenhouse_id', 'cps_greenhouses'], ['cps_alarms', 'ack_by', 'users'],
  ['cps_predictions', 'field_id', 'fields'], ['cps_predictions', 'created_by', 'users'],
  ['cps_readings', 'sensor_id', 'cps_sensors'],
  ['cps_recommendations', 'field_id', 'fields'], ['cps_recommendations', 'greenhouse_id', 'cps_greenhouses'], ['cps_recommendations', 'sensor_id', 'cps_sensors'], ['cps_recommendations', 'decided_by', 'users'],
  ['cps_sensor_metrics', 'sensor_id', 'cps_sensors'],
  ['cps_sensors', 'field_id', 'fields'], ['cps_sensors', 'greenhouse_id', 'cps_greenhouses'], ['cps_sensors', 'pump_id', 'irrigation_pumps'],
  ['cps_simulations', 'production_plan_id', 'production_plans', 'SET NULL'], ['cps_simulations', 'created_by', 'users'],
  ['cps_weed_surveys', 'field_id', 'fields'],
  ['daily_reports', 'department_id', 'departments'], ['daily_reports', 'five_plan_id', 'production_plans'], ['daily_reports', 'created_by', 'users'],
  ['departments', 'parent_id', 'departments'],
  ['edit_requests', 'requested_by', 'users'],
  ['equipment', 'department_id', 'departments'],
  ['erp_submissions', 'submitted_by', 'users'],
  ['fem_acquisitions', 'requested_by', 'users'], ['fem_acquisitions', 'decided_by', 'users'],
  ['fem_draught_animals', 'department_id', 'departments'],
  ['fem_inspections', 'equipment_id', 'equipment'], ['fem_inspections', 'animal_id', 'fem_draught_animals'],
  ['fem_machine_log', 'equipment_id', 'equipment'], ['fem_machine_log', 'department_id', 'departments'], ['fem_machine_log', 'order_id', 'mes_production_orders'],
  ['fem_maintenance_plans', 'equipment_id', 'equipment'],
  ['fem_work_order_parts', 'work_order_id', 'fem_work_orders'], ['fem_work_order_parts', 'material_id', 'sfm_materials'], ['fem_work_order_parts', 'warehouse_id', 'sfm_warehouses'],
  ['fem_work_orders', 'equipment_id', 'equipment'], ['fem_work_orders', 'plan_id', 'fem_maintenance_plans'],
  ['fi_budgets', 'department_id', 'departments'],
  ['fi_settlements', 'closed_by', 'users'],
  ['fi_transactions', 'department_id', 'departments'], ['fi_transactions', 'created_by', 'users'],
  ['fields', 'cultivar_id', 'cultivars'], ['fields', 'department_id', 'departments'],
  ['growth_surveys', 'field_id', 'fields'],
  ['harvest_conditions', 'field_id', 'fields'],
  ['hr_attendance', 'employee_id', 'hr_employees'],
  ['hr_career', 'employee_id', 'hr_employees'],
  ['hr_education', 'employee_id', 'hr_employees'],
  ['hr_employee_photos', 'employee_id', 'hr_employees'],
  ['hr_employees', 'user_id', 'users'], ['hr_employees', 'department_id', 'departments'], ['hr_employees', 'household_id', 'hr_households'],
  ['hr_family_members', 'employee_id', 'hr_employees'],
  ['hr_qualifications', 'employee_id', 'hr_employees'],
  ['hr_remuneration', 'employee_id', 'hr_employees'],
  ['hr_safety_records', 'employee_id', 'hr_employees'], ['hr_safety_records', 'department_id', 'departments'],
  ['hr_skill_assessments', 'employee_id', 'hr_employees'],
  ['hr_social_insurance', 'employee_id', 'hr_employees'],
  ['hr_training_attendees', 'training_id', 'hr_trainings'], ['hr_training_attendees', 'employee_id', 'hr_employees'],
  ['hr_welfare', 'employee_id', 'hr_employees'], ['hr_welfare', 'household_id', 'hr_households'], ['hr_welfare', 'department_id', 'departments'],
  ['iot_comm_log', 'device_id', 'iot_devices'], ['iot_comm_log', 'user_id', 'users'],
  ['iot_devices', 'group_id', 'iot_device_groups'], ['iot_devices', 'field_id', 'fields'], ['iot_devices', 'greenhouse_id', 'cps_greenhouses'], ['iot_devices', 'sensor_id', 'cps_sensors'], ['iot_devices', 'pump_id', 'irrigation_pumps'], ['iot_devices', 'equipment_id', 'equipment'], ['iot_devices', 'warehouse_id', 'sfm_warehouses'], ['iot_devices', 'controller_id', 'acs_controllers'],
  ['irrigation_canals', 'pump_id', 'irrigation_pumps'],
  ['lm_land_events', 'field_id', 'fields'], ['lm_land_events', 'recorded_by', 'users'],
  ['lm_map_features', 'department_id', 'departments'],
  ['lm_soil_tests', 'field_id', 'fields'], ['lm_soil_tests', 'recorded_by', 'users'],
  ['machine_telemetry', 'equipment_id', 'equipment'], ['machine_telemetry', 'field_id', 'fields'],
  ['mes_order_events', 'order_id', 'mes_production_orders'], ['mes_order_events', 'user_id', 'users'],
  ['mes_order_machines', 'order_id', 'mes_production_orders'], ['mes_order_machines', 'equipment_id', 'equipment'],
  ['mes_order_materials', 'order_id', 'mes_production_orders'],
  ['mes_order_progress', 'order_id', 'mes_production_orders'], ['mes_order_progress', 'user_id', 'users'],
  ['mes_order_workers', 'order_id', 'mes_production_orders'], ['mes_order_workers', 'user_id', 'users'],
  ['mes_production_orders', 'plan_id', 'production_plans'], ['mes_production_orders', 'plan_task_id', 'plan_tasks'], ['mes_production_orders', 'cultivar_id', 'cultivars'], ['mes_production_orders', 'field_id', 'fields'], ['mes_production_orders', 'department_id', 'departments'], ['mes_production_orders', 'created_by', 'users'], ['mes_production_orders', 'approved_by', 'users'],
  ['micro_climate', 'sensor_id', 'weather_sensors'],
  ['model_params', 'cultivar_id', 'cultivars'],
  ['nutrient_status', 'field_id', 'fields'],
  ['pests', 'field_id', 'fields'], ['pests', 'created_by', 'users'],
  ['pl_crop_lines', 'plan_id', 'pl_plans'], ['pl_crop_lines', 'field_id', 'fields'], ['pl_crop_lines', 'cultivar_id', 'cultivars'], ['pl_crop_lines', 'department_id', 'departments'],
  ['pl_plan_history', 'plan_id', 'pl_plans'], ['pl_plan_history', 'user_id', 'users'],
  ['pl_plans', 'parent_id', 'pl_plans'], ['pl_plans', 'previous_id', 'pl_plans'], ['pl_plans', 'department_id', 'departments'], ['pl_plans', 'created_by', 'users'], ['pl_plans', 'updated_by', 'users'], ['pl_plans', 'submitted_by', 'users'], ['pl_plans', 'decided_by', 'users'],
  ['pl_resource_lines', 'plan_id', 'pl_plans'],
  ['pl_target_lines', 'plan_id', 'pl_plans'], ['pl_target_lines', 'department_id', 'departments'],
  ['plan_resources', 'plan_id', 'production_plans'],
  ['plan_tasks', 'plan_id', 'production_plans'], ['plan_tasks', 'department_id', 'departments'],
  ['pm_dispatches', 'material_id', 'sfm_materials'], ['pm_dispatches', 'batch_id', 'sfm_seed_batches'], ['pm_dispatches', 'warehouse_id', 'sfm_warehouses'], ['pm_dispatches', 'user_id', 'users'],
  ['pm_distributions', 'department_id', 'departments'], ['pm_distributions', 'household_id', 'hr_households'],
  ['pm_harvests', 'field_id', 'fields'], ['pm_harvests', 'cultivar_id', 'cultivars'], ['pm_harvests', 'warehouse_id', 'sfm_warehouses'], ['pm_harvests', 'batch_id', 'sfm_seed_batches'],
  ['pm_processing', 'input_material_id', 'sfm_materials'], ['pm_processing', 'input_batch_id', 'sfm_seed_batches'], ['pm_processing', 'output_material_id', 'sfm_materials'], ['pm_processing', 'warehouse_id', 'sfm_warehouses'], ['pm_processing', 'user_id', 'users'],
  ['pm_weighings', 'harvest_id', 'pm_harvests'], ['pm_weighings', 'user_id', 'users'],
  ['po_operations', 'process_id', 'po_processes'], ['po_operations', 'material_id', 'sfm_materials'],
  ['po_processes', 'department_id', 'departments'],
  ['power_consumption', 'station_id', 'power_stations'], ['power_consumption', 'department_id', 'departments'],
  ['power_stations', 'department_id', 'departments'],
  ['process_norms', 'material_id', 'sfm_materials'],
  ['production_plans', 'parent_id', 'production_plans'], ['production_plans', 'department_id', 'departments'], ['production_plans', 'erp_plan_id', 'pl_plans'],
  ['qm_actions', 'deviation_id', 'qm_deviations'],
  ['qm_certificates', 'batch_id', 'sfm_seed_batches'], ['qm_certificates', 'inspection_id', 'qm_inspections'],
  ['qm_deviations', 'inspection_id', 'qm_inspections'], ['qm_deviations', 'order_id', 'mes_production_orders'], ['qm_deviations', 'batch_id', 'sfm_seed_batches'],
  ['qm_inspection_values', 'inspection_id', 'qm_inspections'],
  ['qm_inspections', 'standard_id', 'qm_standards'], ['qm_inspections', 'batch_id', 'sfm_seed_batches'], ['qm_inspections', 'field_id', 'fields'], ['qm_inspections', 'material_id', 'sfm_materials'], ['qm_inspections', 'equipment_id', 'equipment'], ['qm_inspections', 'order_id', 'mes_production_orders'], ['qm_inspections', 'harvest_id', 'pm_harvests'], ['qm_inspections', 'warehouse_id', 'sfm_warehouses'],
  ['qm_standard_params', 'standard_id', 'qm_standards'],
  ['sfm_materials', 'cultivar_id', 'cultivars'],
  ['sfm_procurement_lines', 'procurement_id', 'sfm_procurements'], ['sfm_procurement_lines', 'material_id', 'sfm_materials'],
  ['sfm_procurements', 'supplier_id', 'sfm_suppliers'], ['sfm_procurements', 'warehouse_id', 'sfm_warehouses'], ['sfm_procurements', 'created_by', 'users'],
  ['sfm_seed_batches', 'cultivar_id', 'cultivars'], ['sfm_seed_batches', 'material_id', 'sfm_materials'], ['sfm_seed_batches', 'field_id', 'fields'], ['sfm_seed_batches', 'parent_batch_id', 'sfm_seed_batches'], ['sfm_seed_batches', 'harvest_id', 'pm_harvests'], ['sfm_seed_batches', 'supplier_id', 'sfm_suppliers'], ['sfm_seed_batches', 'warehouse_id', 'sfm_warehouses'],
  ['sfm_seed_processing', 'batch_id', 'sfm_seed_batches'], ['sfm_seed_processing', 'equipment_id', 'equipment'],
  ['sfm_stock_moves', 'material_id', 'sfm_materials'], ['sfm_stock_moves', 'batch_id', 'sfm_seed_batches'], ['sfm_stock_moves', 'warehouse_id', 'sfm_warehouses'], ['sfm_stock_moves', 'department_id', 'departments'], ['sfm_stock_moves', 'user_id', 'users'],
  ['soil_readings', 'field_id', 'fields'],
  ['sys_backups', 'created_by', 'users'],
  ['sys_restores', 'backup_id', 'sys_backups'], ['sys_restores', 'safety_backup_id', 'sys_backups'],
  ['sys_settings', 'updated_by', 'users'],
  ['technical_measures', 'pest_id', 'pests', 'SET NULL'], ['technical_measures', 'field_id', 'fields'],
  ['tm_projects', 'plan_id', 'tm_plans'], ['tm_projects', 'field_id', 'fields'],
  ['tm_results', 'project_id', 'tm_projects'],
  ['tm_reviews', 'project_id', 'tm_projects'],
  ['user_permissions', 'user_id', 'users'],
  ['users', 'department_id', 'departments'],
  ['wm_allocations', 'department_id', 'departments'], ['wm_allocations', 'field_id', 'fields'],
  ['wm_consumption', 'pump_id', 'irrigation_pumps'],
  ['wm_facilities', 'canal_id', 'irrigation_canals'],
  ['wm_schedules', 'field_id', 'fields'],
  ['yield_history', 'field_id', 'fields'], ['yield_history', 'cultivar_id', 'cultivars'],];

function name(table, column) { return ('fk_' + table + '_' + column).slice(0, 64); }
function baseType(t) { return String(t).toLowerCase().replace(/\(\d+\)/, '').trim(); }

async function up(q, log) {
  var cols = await q('SELECT table_name AS t, column_name AS c, column_type AS ty FROM information_schema.columns WHERE table_schema = DATABASE()');
  var type = {};
  cols.forEach(function (r) { type[r.t + '.' + r.c] = r.ty; });
  var existing = {};
  (await q('SELECT table_name AS t, column_name AS c FROM information_schema.key_column_usage ' +
    'WHERE table_schema = DATABASE() AND referenced_table_name IS NOT NULL')).forEach(function (r) { existing[r.t + '.' + r.c] = true; });
  var byTable = {};
  LINKS.forEach(function (l) { (byTable[l[0]] = byTable[l[0]] || []).push(l); });
  var added = 0, kept = 0, skipped = [];
  var tables = Object.keys(byTable).sort();
  await q('SET foreign_key_checks = 0');
  try {
    for (var i = 0; i < tables.length; i++) {
      var parts = [];
      var links = byTable[tables[i]];
      for (var k = 0; k < links.length; k++) {
        var t = links[k][0], c = links[k][1], ref = links[k][2], del = links[k][3] || 'RESTRICT';
        if (existing[t + '.' + c]) { kept++; continue; }
        if (!type[t + '.' + c] || !type[ref + '.id']) { skipped.push(t + '.' + c + ': table or column missing'); continue; }
        if (baseType(type[t + '.' + c]) !== baseType(type[ref + '.id'])) {
          skipped.push(t + '.' + c + ': type ' + type[t + '.' + c] + ' differs from ' + ref + '.id ' + type[ref + '.id']); continue;
        }
        var orphans = (await q('SELECT COUNT(*) AS n FROM `' + t + '` c LEFT JOIN `' + ref + '` p ON p.id = c.`' + c + '` ' +
          'WHERE c.`' + c + '` IS NOT NULL AND p.id IS NULL'))[0].n;
        if (Number(orphans)) { skipped.push(t + '.' + c + ': ' + orphans + ' rows point to no ' + ref + ' record'); continue; }
        parts.push('ADD CONSTRAINT `' + name(t, c) + '` FOREIGN KEY (`' + c + '`) REFERENCES `' + ref + '` (`id`) ON DELETE ' + del + ' ON UPDATE RESTRICT');
      }
      if (parts.length) {
        await q('ALTER TABLE `' + tables[i] + '` ' + parts.join(', '));
        added += parts.length;
      }
    }
  } finally {
    await q('SET foreign_key_checks = 1');
  }
  log('Foreign keys: ' + added + ' added, ' + kept + ' already there, ' + skipped.length + ' left out' +
    (skipped.length ? ':\n  ' + skipped.join('\n  ') : ''));
}

module.exports = { up: up, LINKS: LINKS };
