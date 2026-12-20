// Table ownership (SAD 6.3, 7.5): every table the server writes has one owning module. Only the owner writes it,
// except for the links declared below, each with its reason. Reads across modules are limited too: any module reads the
// shared reference data (SHARED); every other read of another module's table is declared in READS with its reason.
// tests/ownership_test.ts scans the server code and fails on an undeclared cross-module write or read, and on a declaration
// that is no longer used, so the coupling between the modules can only shrink or be stated.
// Modules: erp, mes, cps, hardware, backup and platform (core/, the server console, the app itself).

var OWNERS = {
  platform: 'ai_inference_log am_login_history audit_log model_params sys_event_deliveries sys_events sys_schema_migrations sys_settings sys_sync_devices sys_sync_ops',
  erp: 'am_role_permissions am_roles am_user_roles crop_types cultivars departments equipment fem_acquisitions ' +
    'fem_draught_animals fem_inspections fem_machine_log fem_maintenance_plans fem_work_order_parts fem_work_orders ' +
    'fi_budgets fi_funding fi_settlements fi_transactions fields hr_attendance hr_career hr_education hr_employee_photos ' +
    'hr_employees hr_family_members hr_households hr_qualifications hr_remuneration hr_safety_records hr_skill_assessments ' +
    'hr_social_insurance hr_training_attendees hr_trainings hr_welfare lm_land_events lm_map_features lm_soil_tests mr_reviews ' +
    'pl_crop_lines pl_plan_history pl_plans pl_resource_lines pl_target_lines pm_dispatches pm_distributions pm_harvests ' +
    'pm_processing pm_weighings po_operations po_processes prices process_norms qm_actions qm_certificates qm_deviations ' +
    'qm_inspection_values qm_inspections qm_standard_params qm_standards sfm_materials sfm_procurement_lines sfm_procurements ' +
    'sfm_seed_batches sfm_seed_processing sfm_stock_moves sfm_suppliers sfm_warehouses tm_documents tm_plans tm_projects ' +
    'tm_results tm_reviews user_permissions users wm_allocations wm_consumption wm_facilities wm_flood_records wm_maintenance ' +
    'wm_schedules wm_sources ' +
    // imported reference data, not written by the server yet
    'attendance irrigation_canals machine_types pl_crop_seasons pl_water_norms yield_history',
  mes: 'daily_reports edit_requests erp_submissions machine_telemetry mes_order_events mes_order_machines mes_order_materials ' +
    'mes_order_progress mes_order_workers mes_production_orders pests plan_resources plan_tasks production_plans technical_measures ' +
    'pest_catalog power_consumption power_lines power_stations road_edges road_nodes',
  cps: 'ai_notes cps_alarms cps_greenhouses cps_predictions cps_readings cps_recommendations cps_sensor_keys cps_sensor_metrics ' +
    'cps_sensors cps_simulations cps_weed_surveys growth_surveys micro_climate soil_readings weather_daily ' +
    'harvest_conditions nutrient_status weather_forecast weather_sensors',
  hardware: 'acs_commands acs_controllers acs_events acs_points acs_programs acs_schedules iot_comm_log iot_device_groups ' +
    'iot_devices irrigation_pumps',
  backup: 'sys_backup_schedules sys_backups sys_restores'
};

/** Writes by a module other than the owner, each for a stated reason. */
var LINKS = [
  { table: 'users', module: 'platform', reason: 'sign-in stamps last_login_at and re-hashes old passwords (core/auth.js)' },
  { table: 'sys_settings', module: 'backup', reason: 'a restore keeps the settings of the running system' },
  { table: 'am_role_permissions', module: 'backup', reason: 'a restore keeps the access rights of the running system' },
  { table: 'user_permissions', module: 'backup', reason: 'a restore keeps the access rights of the running system' }
];
// Not covered: a database restore (backup) replays the whole dump, so it writes every table by design.

/** Reference (master) data every module reads: the farm's fields, units, people, equipment and crop catalogue. */
var SHARED = ('fields departments equipment cultivars crop_types users machine_types irrigation_pumps process_norms prices ' +
  'pl_crop_seasons irrigation_canals weather_daily').split(' ');

/** Platform (core/, the server console, the search and summaries) and backup (it copies every table) read any table. */
var READ_ANY = ['platform', 'backup'];

/** Declared reads of another module's tables, by reader and owner, each for a stated reason. Prefer an owner's read
 *  function (core/models.latest, backup.lastGood, sfm.recall ...) to a new entry here. */
var READS = [
  { module: 'erp', owner: 'mes', tables: 'mes_production_orders mes_order_workers mes_order_machines mes_order_materials daily_reports production_plans plan_tasks power_consumption',
    reason: 'ERP costs, pays, reports and closes what MES executed (labour and machine hours, material use, plan fulfilment) and forecasts the metered power use' },
  { module: 'erp', owner: 'cps', tables: 'harvest_conditions soil_readings',
    reason: 'planning and harvest use the measured harvest conditions; water management shows the soil moisture' },
  { module: 'erp', owner: 'platform', tables: 'am_login_history audit_log',
    reason: 'authority management (AM) is the screen of the sign-in history and the audit log' },
  { module: 'mes', owner: 'erp', tables: 'pl_plans pl_crop_lines pl_water_norms yield_history attendance hr_employees user_permissions ' +
    'lm_map_features lm_soil_tests sfm_seed_batches qm_inspections qm_standards qm_deviations pm_harvests ' +
    'wm_allocations wm_consumption wm_schedules wm_sources fem_machine_log fem_maintenance_plans fem_work_orders',
    reason: 'MES executes the ERP plan (SRS: the MES plan basis is the ERP plan) and shows the resources it works with' },
  { module: 'mes', owner: 'cps', tables: 'cps_predictions growth_surveys soil_readings nutrient_status micro_climate weather_forecast weather_sensors harvest_conditions',
    reason: 'MES decisions and screens use the field measurements and forecasts CPS collects' },
  { module: 'mes', owner: 'hardware', tables: 'acs_points',
    reason: 'the irrigation screen names the control point of a pump before sending a command through the ACS' },
  { module: 'cps', owner: 'erp', tables: 'pl_plans pl_crop_lines pm_harvests lm_map_features wm_facilities wm_schedules',
    reason: 'estimates compare with the plan and the recorded harvests; the twin draws the mapped features; the water balance counts the irrigations done' },
  { module: 'cps', owner: 'mes', tables: 'pests pest_catalog production_plans machine_telemetry',
    reason: 'pest and yield estimates use the pests MES records; the twin shows the machines at work' },
  { module: 'hardware', owner: 'cps', tables: 'cps_sensors cps_readings cps_greenhouses',
    reason: 'the device layer delivers readings to the sensors CPS defines and the ACS rules read them' },
  { module: 'hardware', owner: 'erp', tables: 'sfm_warehouses wm_facilities',
    reason: 'devices are placed in warehouses and water facilities' }
];

/** true when the module may read the table */
function mayRead(module, table) {
  if (!owner[table] || owner[table] === module || SHARED.indexOf(table) >= 0 || READ_ANY.indexOf(module) >= 0) return true;
  return READS.some(function (r) { return r.module === module && r.owner === owner[table] && r.tables.split(' ').indexOf(table) >= 0; });
}

var owner = {};
Object.keys(OWNERS).forEach(function (m) {
  OWNERS[m].split(/\s+/).forEach(function (t) {
    if (owner[t]) throw new Error('ownership: ' + t + ' has two owners (' + owner[t] + ', ' + m + ')');
    owner[t] = m;
  });
});

/** The module that owns a table, or null */
function ownerOf(table) { return owner[table] || null; }
/** true when the module may write the table */
function mayWrite(module, table) {
  if (owner[table] === module) return true;
  return LINKS.some(function (l) { return l.table === table && l.module === module; });
}

module.exports = { OWNERS: OWNERS, LINKS: LINKS, SHARED: SHARED, READ_ANY: READ_ANY, READS: READS, mayRead: mayRead, ownerOf: ownerOf, mayWrite: mayWrite, tables: function () { return Object.keys(owner); } };
