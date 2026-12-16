// Brings a database imported from an older smartfarm.sql up to the current schema when the server starts: adds the
// tables and columns introduced later (employee profile: personal details, photo, family, education, career). Each step
// is idempotent; the statements match the ones in server/database/smartfarm.sql.
var db = require('./db');

var TABLES = [
  "CREATE TABLE IF NOT EXISTS `ai_notes` (\n" +
  "  `id` INT NOT NULL AUTO_INCREMENT,\n" +
  "  `page` VARCHAR(40) NOT NULL COMMENT 'screen the notes belong to, e.g. cps.models',\n" +
  "  `model` VARCHAR(60) NOT NULL COMMENT 'local language model that wrote them',\n" +
  "  `facts` MEDIUMTEXT NOT NULL COMMENT 'the figures given to the model (JSON)',\n" +
  "  `notes` MEDIUMTEXT NOT NULL COMMENT 'the notes, one JSON object per note with the numbers checked against the facts',\n" +
  "  `ms` INT NOT NULL DEFAULT 0 COMMENT 'generation time',\n" +
  "  `created_by` INT NULL,\n" +
  "  `created_at` DATETIME NOT NULL,\n" +
  "  PRIMARY KEY (`id`), KEY (`page`, `created_at`)\n" +
  ") ENGINE=InnoDB",
  "CREATE TABLE IF NOT EXISTS `hr_employee_photos` (\n" +
  "  `employee_id` INT NOT NULL,\n" +
  "  `image` MEDIUMTEXT NOT NULL COMMENT 'JPEG or PNG data URL, at most 512 x 512',\n" +
  "  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,\n" +
  "  PRIMARY KEY (`employee_id`)\n" +
  ") ENGINE=InnoDB",
  "CREATE TABLE IF NOT EXISTS `hr_family_members` (\n" +
  "  `id` INT NOT NULL AUTO_INCREMENT,\n" +
  "  `employee_id` INT NOT NULL,\n" +
  "  `full_name` VARCHAR(100) NOT NULL,\n" +
  "  `relation` VARCHAR(12) NOT NULL COMMENT 'spouse / child / father / mother / sibling / grandparent / other',\n" +
  "  `birth_date` DATE NULL,\n" +
  "  `occupation` VARCHAR(80) NULL,\n" +
  "  `workplace` VARCHAR(100) NULL,\n" +
  "  `phone` VARCHAR(30) NULL,\n" +
  "  `same_household` TINYINT NOT NULL DEFAULT 1,\n" +
  "  `dependent` TINYINT NOT NULL DEFAULT 0,\n" +
  "  `notes` VARCHAR(255) NULL,\n" +
  "  PRIMARY KEY (`id`), KEY (`employee_id`)\n" +
  ") ENGINE=InnoDB",
  "CREATE TABLE IF NOT EXISTS `hr_education` (\n" +
  "  `id` INT NOT NULL AUTO_INCREMENT,\n" +
  "  `employee_id` INT NOT NULL,\n" +
  "  `level` VARCHAR(12) NOT NULL COMMENT 'primary / secondary / high school / vocational / college / bachelor / master / doctorate',\n" +
  "  `institution` VARCHAR(120) NOT NULL,\n" +
  "  `field_of_study` VARCHAR(100) NULL,\n" +
  "  `from_year` SMALLINT NULL,\n" +
  "  `to_year` SMALLINT NULL,\n" +
  "  `award` VARCHAR(100) NULL COMMENT 'diploma or degree earned',\n" +
  "  `result` VARCHAR(40) NULL,\n" +
  "  `notes` VARCHAR(255) NULL,\n" +
  "  PRIMARY KEY (`id`), KEY (`employee_id`)\n" +
  ") ENGINE=InnoDB",
  "CREATE TABLE IF NOT EXISTS `hr_career` (\n" +
  "  `id` INT NOT NULL AUTO_INCREMENT,\n" +
  "  `employee_id` INT NOT NULL,\n" +
  "  `kind` VARCHAR(8) NOT NULL DEFAULT 'external' COMMENT 'internal (this farm) / external (before)',\n" +
  "  `from_date` DATE NOT NULL,\n" +
  "  `to_date` DATE NULL COMMENT 'empty: until now',\n" +
  "  `organisation` VARCHAR(120) NOT NULL,\n" +
  "  `position` VARCHAR(80) NOT NULL,\n" +
  "  `unit` VARCHAR(80) NULL,\n" +
  "  `duties` VARCHAR(255) NULL,\n" +
  "  `leaving_reason` VARCHAR(120) NULL,\n" +
  "  PRIMARY KEY (`id`), KEY (`employee_id`, `from_date`)\n" +
  ") ENGINE=InnoDB",
  "CREATE TABLE IF NOT EXISTS `hr_social_insurance` (\n" +
  "  `id` INT NOT NULL AUTO_INCREMENT,\n" +
  "  `employee_id` INT NOT NULL,\n" +
  "  `scheme` VARCHAR(12) NOT NULL COMMENT 'pension / health / accident / unemployment / maternity',\n" +
  "  `policy_no` VARCHAR(40) NULL,\n" +
  "  `start_date` DATE NOT NULL,\n" +
  "  `end_date` DATE NULL COMMENT 'empty: still covered',\n" +
  "  `employee_share` DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT 'monthly contribution of the employee',\n" +
  "  `farm_share` DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT 'monthly contribution of the farm',\n" +
  "  `status` VARCHAR(10) NOT NULL DEFAULT 'active' COMMENT 'active / suspended / ended',\n" +
  "  `notes` VARCHAR(255) NULL,\n" +
  "  PRIMARY KEY (`id`), KEY (`employee_id`, `scheme`)\n" +
  ") ENGINE=InnoDB",
  "CREATE TABLE IF NOT EXISTS `hr_welfare` (\n" +
  "  `id` INT NOT NULL AUTO_INCREMENT,\n" +
  "  `record_date` DATE NOT NULL,\n" +
  "  `category` VARCHAR(12) NOT NULL COMMENT 'housing / canteen / childcare / medical / culture / hardship / holiday / other',\n" +
  "  `employee_id` INT NULL,\n" +
  "  `household_id` INT NULL,\n" +
  "  `department_id` INT NULL,\n" +
  "  `description` VARCHAR(255) NOT NULL,\n" +
  "  `beneficiaries` INT NOT NULL DEFAULT 1,\n" +
  "  `amount` DECIMAL(12,2) NOT NULL DEFAULT 0,\n" +
  "  `status` VARCHAR(10) NOT NULL DEFAULT 'planned' COMMENT 'planned / provided / cancelled',\n" +
  "  PRIMARY KEY (`id`), KEY (`record_date`), KEY (`employee_id`), KEY (`household_id`)\n" +
  ") ENGINE=InnoDB",
  "CREATE TABLE IF NOT EXISTS `fem_draught_animals` (\n" +
  "  `id` INT NOT NULL AUTO_INCREMENT,\n" +
  "  `tag_no` VARCHAR(20) NOT NULL,\n" +
  "  `name` VARCHAR(40) NULL,\n" +
  "  `species` VARCHAR(10) NOT NULL COMMENT 'ox / cow / horse / donkey / mule',\n" +
  "  `born_year` SMALLINT NULL,\n" +
  "  `department_id` INT NULL,\n" +
  "  `keeper_id` INT NULL COMMENT 'employee caring for the animal',\n" +
  "  `work_ha_day` DECIMAL(5,2) NULL COMMENT 'ploughing capacity',\n" +
  "  `condition` VARCHAR(10) NOT NULL DEFAULT 'good' COMMENT 'good / fair / poor / sick / retired',\n" +
  "  `notes` VARCHAR(255) NULL,\n" +
  "  PRIMARY KEY (`id`), UNIQUE KEY (`tag_no`)\n" +
  ") ENGINE=InnoDB",
  "CREATE TABLE IF NOT EXISTS `fem_inspections` (\n" +
  "  `id` INT NOT NULL AUTO_INCREMENT,\n" +
  "  `insp_no` VARCHAR(20) NOT NULL,\n" +
  "  `insp_date` DATE NOT NULL,\n" +
  "  `scope` VARCHAR(12) NOT NULL COMMENT 'machine / implement / animal / storage / usage',\n" +
  "  `equipment_id` INT NULL,\n" +
  "  `animal_id` INT NULL,\n" +
  "  `chair_id` INT NULL COMMENT 'employee chairing the inspection committee',\n" +
  "  `members` VARCHAR(255) NULL COMMENT 'committee members',\n" +
  "  `result` VARCHAR(12) NOT NULL COMMENT 'pass / conditional / fail',\n" +
  "  `findings` VARCHAR(255) NULL,\n" +
  "  `actions` VARCHAR(255) NULL,\n" +
  "  `next_due` DATE NULL,\n" +
  "  PRIMARY KEY (`id`), UNIQUE KEY (`insp_no`), KEY (`insp_date`), KEY (`equipment_id`)\n" +
  ") ENGINE=InnoDB",
  "CREATE TABLE IF NOT EXISTS `pm_distributions` (\n" +
  "  `id` INT NOT NULL AUTO_INCREMENT,\n" +
  "  `dist_no` VARCHAR(20) NOT NULL,\n" +
  "  `dist_date` DATE NOT NULL,\n" +
  "  `crop` VARCHAR(20) NOT NULL,\n" +
  "  `harvest_year` SMALLINT NOT NULL,\n" +
  "  `category` VARCHAR(14) NOT NULL COMMENT 'state_delivery / seed_reserve / feed / members_share / reproduction / reserve / other',\n" +
  "  `department_id` INT NULL,\n" +
  "  `household_id` INT NULL,\n" +
  "  `qty_t` DECIMAL(10,3) NOT NULL,\n" +
  "  `value` DECIMAL(14,2) NOT NULL DEFAULT 0,\n" +
  "  `notes` VARCHAR(255) NULL,\n" +
  "  PRIMARY KEY (`id`), UNIQUE KEY (`dist_no`), KEY (`crop`, `harvest_year`)\n" +
  ") ENGINE=InnoDB"
];

// [table, column, definition]
// reference rows a newer version needs (INSERT IGNORE: a value already set is kept); the same rows are in smartfarm.sql
var ROWS = [
  "INSERT IGNORE INTO `sys_settings` (`setting_key`, `setting_value`, `description`, `updated_at`) VALUES " +
    "('ai.url', 'http://127.0.0.1:11434', 'Address of the local AI server (Ollama)', NOW()), " +
    "('ai.model', 'qwen2.5:3b', 'Local language model that writes the analysis notes', NOW())"
];

var COLUMNS = [
  // prices: a numeric key (for the register screen) in place of the item code, which stays unique
  ['prices', 'id', 'INT NOT NULL AUTO_INCREMENT FIRST, DROP PRIMARY KEY, ADD PRIMARY KEY (`id`), ADD UNIQUE KEY `item` (`item`)'],
  ['prices', 'description', "VARCHAR(160) NULL COMMENT 'what the price is used for' AFTER `unit`"],
  ['hr_employees', 'employment_type', "VARCHAR(10) NOT NULL DEFAULT 'permanent' COMMENT 'permanent / seasonal / contract / intern' AFTER `status`"],
  ['hr_employees', 'email', 'VARCHAR(120) NULL AFTER `phone`'],
  ['hr_employees', 'national_id', 'VARCHAR(30) NULL AFTER `email`'],
  ['hr_employees', 'nationality', 'VARCHAR(40) NULL AFTER `national_id`'],
  ['hr_employees', 'birthplace', 'VARCHAR(100) NULL AFTER `nationality`'],
  ['hr_employees', 'marital_status', "VARCHAR(10) NULL COMMENT 'single / married / divorced / widowed' AFTER `birthplace`"],
  ['hr_employees', 'blood_type', 'VARCHAR(3) NULL AFTER `marital_status`'],
  ['hr_employees', 'address', 'VARCHAR(255) NULL AFTER `blood_type`'],
  ['hr_employees', 'emergency_name', 'VARCHAR(100) NULL AFTER `address`'],
  ['hr_employees', 'emergency_relation', 'VARCHAR(30) NULL AFTER `emergency_name`'],
  ['hr_employees', 'emergency_phone', 'VARCHAR(30) NULL AFTER `emergency_relation`'],
  ['hr_employees', 'background', 'TEXT NULL COMMENT \'personal background and summary\' AFTER `emergency_phone`'],
  ['hr_qualifications', 'cert_no', 'VARCHAR(40) NULL AFTER `qualification`']
];

async function upgrade() {
  for (var i = 0; i < TABLES.length; i++) await db.query(TABLES[i]);
  for (var r = 0; r < ROWS.length; r++) await db.query(ROWS[r]);
  var have = await db.query('SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()');
  var set = {};
  have.forEach(function (r) { set[r.t + '.' + r.c] = true; });
  var added = [];
  for (var j = 0; j < COLUMNS.length; j++) {
    var c = COLUMNS[j];
    if (!set[c[0] + '.' + c[1]]) {
      await db.query('ALTER TABLE `' + c[0] + '` ADD COLUMN `' + c[1] + '` ' + c[2]);
      added.push(c[0] + '.' + c[1]);
    }
  }
  return added;
}

module.exports = { upgrade: upgrade, TABLES: TABLES, ROWS: ROWS, COLUMNS: COLUMNS };
