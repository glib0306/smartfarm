-- Migration 018: the write scale of an ACS analogue output.
-- An analogue output written to a Modbus holding register holds raw = engineering value x write_scale (a register in
-- tenths has 10). Limits stay in engineering units; the read-back is divided by the scale before it is compared with the
-- command (hardware/drivers.js writePoint, hardware/acs.js run). Safe to run again.

ALTER TABLE `acs_points` ADD COLUMN IF NOT EXISTS `write_scale` DOUBLE NOT NULL DEFAULT 1 AFTER `register_no`;
