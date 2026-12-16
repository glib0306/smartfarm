-- Migration 015: AI inference log (SAD section 17).
-- One row for every run of the Python analytics engine (predictions, optimisation, training, ONNX export) and every answer
-- of the local language model: what ran, how long it took, whether it failed and why, how much went in and came out.
-- The inputs themselves are not kept (they can hold personal data); the rows are kept 90 days (core/inferenceLog.js).
-- Safe to run again.

CREATE TABLE IF NOT EXISTS `ai_inference_log` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `finished_at` DATETIME(3) NOT NULL,
  `engine` VARCHAR(10) NOT NULL COMMENT 'python or llm',
  `task` VARCHAR(80) NOT NULL COMMENT 'the analytics command, or the language model',
  `ms` INT UNSIGNED NOT NULL,
  `ok` TINYINT(1) NOT NULL,
  `error` VARCHAR(300) NULL,
  `in_bytes` INT UNSIGNED NOT NULL DEFAULT 0,
  `out_bytes` INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `ix_ai_inference_log_time` (`finished_at`),
  KEY `ix_ai_inference_log_task` (`engine`, `task`, `finished_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
