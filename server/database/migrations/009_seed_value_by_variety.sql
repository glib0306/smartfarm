-- Migration 009: one basis for the value of the harvest.
-- The ERP plan and the MES plans valued production by variety (seed price x seed recovery, from cultivars). The CPS models
-- used one seed price per crop from the prices table (rice_seed_t, wheat_seed_t) and counted every harvested tonne as seed,
-- so CPS revenues came out about 15 % higher; the plan simulation even fell back to 1,000 per tonne when a crop had no price.
-- Since this version CPS uses the variety values too (core/prices.js seedValues), and nothing reads the two crop prices, which
-- are removed so that the price list does not offer figures without effect. Safe to run again.

DELETE FROM `prices` WHERE `item` IN ('rice_seed_t', 'wheat_seed_t');
