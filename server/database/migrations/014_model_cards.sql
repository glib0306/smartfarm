-- Migration 014: model cards (SAD section 9.4, roadmap R6).
-- Every stored training run gets the SHA-256 of its parameters (as stored) and the SmartFarm version that trained it, so a
-- model card can name exactly which parameters are in use and anyone can check them. Earlier runs get their checksum here.
-- Safe to run again.

ALTER TABLE `model_params` ADD COLUMN IF NOT EXISTS `checksum` CHAR(64) NULL AFTER `rmse`;
ALTER TABLE `model_params` ADD COLUMN IF NOT EXISTS `app_version` VARCHAR(20) NULL AFTER `checksum`;

UPDATE `model_params` SET `checksum` = SHA2(`params`, 256) WHERE `checksum` IS NULL;
