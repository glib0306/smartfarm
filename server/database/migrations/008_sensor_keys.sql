-- Migration 008: a key of its own for each CPS sensor (SAD section 10.2, roadmap R1).
-- Until now every device posted readings with the one shared key cps.device_key, so a key read from one device let anyone post
-- readings as any sensor. A sensor may now have its own key; it is kept only as a SHA-256 hash, in a table of its own so that
-- no query of the sensor register can return it. A sensor's key posts readings for that sensor only.
-- cps.shared_device_key = 1 keeps the shared key working for devices and gateways that have none yet; set it to 0 once every
-- device reports with its own key. Both statements are safe to run again.

CREATE TABLE IF NOT EXISTS `cps_sensor_keys` (
  `sensor_id` INT NOT NULL,
  `key_hash` CHAR(64) NOT NULL COMMENT 'SHA-256 of the key; the key itself is shown once when it is issued',
  `created_at` DATETIME NOT NULL,
  `created_by` INT NULL,
  PRIMARY KEY (`sensor_id`),
  UNIQUE KEY `key_hash` (`key_hash`),
  CONSTRAINT `fk_cps_sensor_keys_sensor_id` FOREIGN KEY (`sensor_id`) REFERENCES `cps_sensors` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_cps_sensor_keys_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB;

INSERT IGNORE INTO `sys_settings` (`setting_key`, `setting_value`, `description`) VALUES
  ('cps.shared_device_key', '1', 'Devices may post readings with the shared key cps.device_key (1) or only with their own key (0)');
