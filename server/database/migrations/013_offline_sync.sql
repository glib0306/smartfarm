-- Migration 013: offline field clients and their synchronisation (SAD section 8, roadmap R4).
-- A phone or tablet records field work while it has no connection to the farm server and sends it later as operations.
--   sys_sync_devices  the devices allowed to synchronise: each has a key of its own (kept as a SHA-256 hash, shown once)
--   sys_sync_ops      every operation received, by its operation ID (made on the device): applied once only, a repeat
--                     gets the stored answer; with the user, the device, the time the work was recorded and the outcome
--                     (the sync audit trail)
-- Safe to run again.

CREATE TABLE IF NOT EXISTS `sys_sync_devices` (
  `id` CHAR(36) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `platform` VARCHAR(160) NULL,
  `key_hash` CHAR(64) NOT NULL,
  `registered_by` INT(11) NULL,
  `registered_at` DATETIME NOT NULL,
  `last_sync_at` DATETIME NULL,
  `last_user_id` INT(11) NULL,
  `revoked_at` DATETIME NULL,
  `revoked_by` INT(11) NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_sync_devices_registered_by` FOREIGN KEY (`registered_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_sync_devices_last_user` FOREIGN KEY (`last_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_sync_devices_revoked_by` FOREIGN KEY (`revoked_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `sys_sync_ops` (
  `op_id` CHAR(36) NOT NULL,
  `device_id` CHAR(36) NOT NULL,
  `user_id` INT(11) NULL,
  `kind` VARCHAR(40) NOT NULL,
  `target` VARCHAR(160) NULL,
  `recorded_at` DATETIME NOT NULL,
  `received_at` DATETIME(3) NOT NULL,
  `finished_at` DATETIME(3) NULL,
  `status` VARCHAR(10) NOT NULL,
  `http_status` SMALLINT NULL,
  `attempts` INT NOT NULL DEFAULT 1,
  `result` MEDIUMTEXT NULL,
  `error` VARCHAR(255) NULL,
  PRIMARY KEY (`op_id`),
  KEY `device_time` (`device_id`, `received_at`),
  KEY `status_time` (`status`, `received_at`),
  CONSTRAINT `fk_sync_ops_device` FOREIGN KEY (`device_id`) REFERENCES `sys_sync_devices` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_sync_ops_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO `sys_settings` (`setting_key`, `setting_value`, `description`) VALUES
  ('sync.max_age_days', '7', 'Offline work recorded more than this many days ago is refused at synchronisation (enter it in the office)'),
  ('sync.keep_days', '180', 'Days the synchronisation log (sys_sync_ops) is kept');
