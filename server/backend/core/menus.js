// Menu (function) permissions, grouped by the system they belong to (AM-005, AM-010).
// Roles and direct user grants refer to these keys; the frontend navigation uses the same keys.
var MENUS = [
  { key: 'dashboard', system: 'SYS', label: 'Integrated dashboard & farm map' },
  // ERP
  { key: 'erp_am', system: 'ERP', label: 'Authority management (organisations, users, roles)' },
  { key: 'erp_pl', system: 'ERP', label: 'Planning management (prepare plans, crops & varieties)' },
  { key: 'erp_pl_approve', system: 'ERP', label: 'Approve or reject ERP plans' },
  { key: 'erp_lm', system: 'ERP', label: 'Land management (register, soil, land events)' },
  { key: 'erp_hr', system: 'ERP', label: 'Labour management (employees, attendance, skills, training, safety, pay)' },
  { key: 'erp_tm', system: 'ERP', label: 'Science and technology (research plans, projects, techniques, results)' },
  { key: 'erp_wm', system: 'ERP', label: 'Water management (sources, distribution, schedules, consumption)' },
  { key: 'erp_sfm', system: 'ERP', label: 'Seed and farming materials (seed batches, warehouses, stock, procurement)' },
  { key: 'erp_fem', system: 'ERP', label: 'Farming equipment (register, operators, maintenance, repairs, utilisation)' },
  { key: 'erp_po', system: 'ERP', label: 'Production organisation (units, processes, operations, material supply)' },
  { key: 'erp_pm', system: 'ERP', label: 'Product management (yield, harvest weighing, acceptance, storage, dispatch)' },
  { key: 'erp_qm', system: 'ERP', label: 'Quality control (standards, inspections, deviations, certificates)' },
  { key: 'erp_fi', system: 'ERP', label: 'Financial management (budgets, transactions, costs, settlement)' },
  { key: 'erp_mr', system: 'ERP', label: 'Management review (plan vs actual, performance, annual report)' },
  { key: 'decision', system: 'ERP', label: 'Decision support (optimisation)' },
  // MES
  { key: 'home', system: 'MES', label: 'MES home screen' },
  { key: 'layout', system: 'MES', label: 'Variety layout' },
  { key: 'annual', system: 'MES', label: 'Annual production plan' },
  { key: 'monthly', system: 'MES', label: 'Monthly production plan' },
  { key: 'fifteen', system: 'MES', label: '15-day production plan' },
  { key: 'five', system: 'MES', label: '5-day production plan' },
  { key: 'weather', system: 'MES', label: 'Weather' },
  { key: 'fulfilment', system: 'MES', label: 'Fulfilment of plan' },
  { key: 'power_consumption', system: 'MES', label: 'Power consumption' },
  { key: 'power_system', system: 'MES', label: 'Power system status' },
  { key: 'growth', system: 'MES', label: 'Growth forecast' },
  { key: 'pest', system: 'MES', label: 'Pest monitoring' },
  { key: 'equipment', system: 'MES', label: 'Equipment management' },
  { key: 'machinery_map', system: 'MES', label: 'Harvest & machinery map' },
  { key: 'irrigation', system: 'MES', label: 'Irrigation system' },
  { key: 'diary', system: 'MES', label: 'Production daily information' },
  { key: 'orders', system: 'MES', label: 'Production orders (view, execute; managers create and schedule)' },
  { key: 'orders_approve', system: 'MES', label: 'Approve or cancel production orders' },
  // CPS
  { key: 'cps', system: 'CPS', label: 'CPS monitoring, digital twin, prediction & simulation (view, run, record)' },
  { key: 'cps_sensors', system: 'CPS', label: 'CPS sensor management (register, configure, alarms, hardware simulator)' },
  { key: 'cps_survey', system: 'CPS', label: 'CPS crop surveys (growth and weed surveys)' },
  { key: 'cps_advice', system: 'CPS', label: 'CPS decision support (accept or dismiss recommendations, forward to MES)' },
  // server console
  { key: 'system', system: 'SYS', label: 'Server console (services, audit, database)' },
  { key: 'hw_devices', system: 'SYS', label: 'Device management (register, configure, test connection, maintenance, calibration)' },
  { key: 'acs', system: 'SYS', label: 'Automatic control systems: view controllers, programs, commands and events' },
  { key: 'acs_control', system: 'SYS', label: 'ACS commands: operate pumps, gates and greenhouse outputs, emergency stop' },
  { key: 'acs_admin', system: 'SYS', label: 'ACS administration: mode, programs, schedules, E-stop reset, overrides' },
  { key: 'backup', system: 'SYS', label: 'Backup: run, verify and schedule backups, backup settings' },
  { key: 'restore', system: 'SYS', label: 'Restore the database or configuration from a backup' }
];

var KEYS = MENUS.map(function (m) { return m.key; });
function valid(key) { return KEYS.indexOf(key) >= 0; }

module.exports = { MENUS: MENUS, KEYS: KEYS, valid: valid };
