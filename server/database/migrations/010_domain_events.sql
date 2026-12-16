-- Migration 010: the outbox of the internal domain events (SAD sections 6.3 and 12, roadmap R2).
-- A module records what has happened in sys_events inside its own transaction (server/backend/core/events.js), so an event
-- exists only when the change it reports is committed. Subscribers that run after the commit record each delivery in
-- sys_event_deliveries, so a failed delivery is retried, also after a restart, and none is made twice.
-- Events older than 30 days are deleted by the daily housekeeping. Both statements are safe to run again.

CREATE TABLE IF NOT EXISTS `sys_events` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `type` VARCHAR(60) NOT NULL COMMENT '<module>.<thing>.<what happened>, e.g. mes.order.completed',
  `source` VARCHAR(20) NOT NULL COMMENT 'the module that emitted it',
  `ref_id` INT NULL COMMENT 'the record it is about, in the source module',
  `payload` MEDIUMTEXT NULL COMMENT 'JSON',
  `user_id` INT NULL,
  `created_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `type_time` (`type`, `created_at`),
  CONSTRAINT `fk_sys_events_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `sys_event_deliveries` (
  `event_id` BIGINT NOT NULL,
  `subscriber` VARCHAR(60) NOT NULL,
  `attempts` INT NOT NULL DEFAULT 0,
  `delivered_at` DATETIME(3) NULL,
  `last_error` VARCHAR(255) NULL,
  `next_at` DATETIME NULL COMMENT 'earliest retry after a failure',
  PRIMARY KEY (`event_id`, `subscriber`),
  CONSTRAINT `fk_sys_event_deliveries_event_id` FOREIGN KEY (`event_id`) REFERENCES `sys_events` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;
