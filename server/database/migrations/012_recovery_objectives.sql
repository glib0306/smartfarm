-- Migration 012: recovery objectives per deployment (SAD section 15, roadmap R1).
-- RPO: how much recent data the farm accepts to lose; RTO: how long it accepts to be without the system.
-- The targets are set per deployment in the server console (Backup & Restore); the server compares them with what the
-- schedules give (planned RPO), the age of the last good database backup (current exposure) and the time recovery
-- tests and restores really took (measured RTO). sys_backups.verify_seconds records how long a check took.
-- Safe to run again.

ALTER TABLE `sys_backups` ADD COLUMN IF NOT EXISTS `verify_seconds` INT NULL AFTER `verify_note`;

INSERT IGNORE INTO `sys_settings` (`setting_key`, `setting_value`, `description`) VALUES
  ('backup.rpo_target_h', '24', 'Recovery point objective: hours of recent data the farm accepts to lose (database)'),
  ('backup.rto_target_min', '120', 'Recovery time objective: minutes the farm accepts to be without the system after a database loss'),
  ('backup.rto_allowance_min', '30', 'Minutes needed before a restore can start (server computer, MariaDB, the backup drive); part of the RTO');
