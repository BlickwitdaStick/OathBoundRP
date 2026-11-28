-- =============================================================================
-- Migration v43 - FormID columns are unsigned
-- Apply after migration-v42-council-advisors-shouts.sql. Safe to run again.
--
-- Every FormID column was a signed INT, which stops at 0x7FFFFFFF. Light
-- plugins (ESL-flagged, e.g. Oathbound_Armor.esp, Oathbound_Holdstone.esp,
-- the Sentinel plugins) put their forms at 0xFE000000 and up, and spawned
-- references live at 0xFF000000 and up, so in strict mode every write of such
-- an item failed: staff could not give it, and it could not be crafted,
-- traded, stored or logged. INT UNSIGNED holds the whole 32-bit range.
--
-- Each column first widens to BIGINT so any id that was saved as a negative
-- 32-bit number can be turned back into the real one, then becomes
-- INT UNSIGNED. Indexes on these columns are kept by MODIFY COLUMN.
--
-- MODIFY COLUMN is not recognized by scripts/check-schema-drift.js. Check by
-- hand after applying:
--     SHOW COLUMNS FROM character_inventory LIKE 'base_id';   -- int(10) unsigned
-- =============================================================================
USE `skymp_rp`;

-- character_inventory.base_id
ALTER TABLE IF EXISTS `character_inventory` MODIFY COLUMN `base_id` BIGINT NOT NULL COMMENT 'Native Skyrim FormID (decimal)';
UPDATE `character_inventory` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `character_inventory` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL COMMENT 'Native Skyrim FormID (decimal)';

-- character_inventory_pending.base_id
ALTER TABLE IF EXISTS `character_inventory_pending` MODIFY COLUMN `base_id` BIGINT NOT NULL COMMENT 'Native Skyrim FormID (decimal)';
UPDATE `character_inventory_pending` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `character_inventory_pending` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL COMMENT 'Native Skyrim FormID (decimal)';

-- container_inventory.base_id
ALTER TABLE IF EXISTS `container_inventory` MODIFY COLUMN `base_id` BIGINT NOT NULL COMMENT 'Native Skyrim FormID (decimal)';
UPDATE `container_inventory` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `container_inventory` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL COMMENT 'Native Skyrim FormID (decimal)';

-- depot_inventory.base_id
ALTER TABLE IF EXISTS `depot_inventory` MODIFY COLUMN `base_id` BIGINT NOT NULL COMMENT 'Native Skyrim FormID (decimal)';
UPDATE `depot_inventory` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `depot_inventory` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL COMMENT 'Native Skyrim FormID (decimal)';

-- inventory_transactions.base_id
ALTER TABLE IF EXISTS `inventory_transactions` MODIFY COLUMN `base_id` BIGINT NOT NULL COMMENT 'Native Skyrim FormID';
UPDATE `inventory_transactions` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `inventory_transactions` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL COMMENT 'Native Skyrim FormID';

-- item_instances.base_id
ALTER TABLE IF EXISTS `item_instances` MODIFY COLUMN `base_id` BIGINT NOT NULL COMMENT 'Native Skyrim FormID (decimal), same convention as character_inventory.base_id';
UPDATE `item_instances` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `item_instances` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL COMMENT 'Native Skyrim FormID (decimal), same convention as character_inventory.base_id';

-- crafted_item_signatures.base_id
ALTER TABLE IF EXISTS `crafted_item_signatures` MODIFY COLUMN `base_id` BIGINT NOT NULL COMMENT 'Native Skyrim FormID (decimal), same convention as character_inventory.base_id';
UPDATE `crafted_item_signatures` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `crafted_item_signatures` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL COMMENT 'Native Skyrim FormID (decimal), same convention as character_inventory.base_id';

-- crafting_ingredients.base_id
ALTER TABLE IF EXISTS `crafting_ingredients` MODIFY COLUMN `base_id` BIGINT NOT NULL COMMENT 'Ingredient FormID';
UPDATE `crafting_ingredients` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `crafting_ingredients` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL COMMENT 'Ingredient FormID';

-- crafting_recipes.result_base_id
ALTER TABLE IF EXISTS `crafting_recipes` MODIFY COLUMN `result_base_id` BIGINT NOT NULL COMMENT 'FormID of the resulting item';
UPDATE `crafting_recipes` SET `result_base_id` = `result_base_id` + 4294967296 WHERE `result_base_id` < 0;
ALTER TABLE IF EXISTS `crafting_recipes` MODIFY COLUMN `result_base_id` INT UNSIGNED NOT NULL COMMENT 'FormID of the resulting item';

-- confiscations.base_id
ALTER TABLE IF EXISTS `confiscations` MODIFY COLUMN `base_id` BIGINT NOT NULL;
UPDATE `confiscations` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `confiscations` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL;

-- market_prices.base_id
ALTER TABLE IF EXISTS `market_prices` MODIFY COLUMN `base_id` BIGINT NOT NULL COMMENT 'Item FormID';
UPDATE `market_prices` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `market_prices` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL COMMENT 'Item FormID';

-- market_stall_items.base_id
ALTER TABLE IF EXISTS `market_stall_items` MODIFY COLUMN `base_id` BIGINT NOT NULL;
UPDATE `market_stall_items` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `market_stall_items` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL;

-- market_stall_sales.base_id
ALTER TABLE IF EXISTS `market_stall_sales` MODIFY COLUMN `base_id` BIGINT NOT NULL;
UPDATE `market_stall_sales` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `market_stall_sales` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL;

-- regional_market_transactions.base_id
ALTER TABLE IF EXISTS `regional_market_transactions` MODIFY COLUMN `base_id` BIGINT NOT NULL;
UPDATE `regional_market_transactions` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `regional_market_transactions` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL;

-- resource_nodes.resource_base_id
ALTER TABLE IF EXISTS `resource_nodes` MODIFY COLUMN `resource_base_id` BIGINT NOT NULL COMMENT 'Native Skyrim FormID delivered via transaction-service.tx';
UPDATE `resource_nodes` SET `resource_base_id` = `resource_base_id` + 4294967296 WHERE `resource_base_id` < 0;
ALTER TABLE IF EXISTS `resource_nodes` MODIFY COLUMN `resource_base_id` INT UNSIGNED NOT NULL COMMENT 'Native Skyrim FormID delivered via transaction-service.tx';

-- horses.base_id
ALTER TABLE IF EXISTS `horses` MODIFY COLUMN `base_id` BIGINT NOT NULL COMMENT 'Race FormID (e.g. 0x00067C43)';
UPDATE `horses` SET `base_id` = `base_id` + 4294967296 WHERE `base_id` < 0;
ALTER TABLE IF EXISTS `horses` MODIFY COLUMN `base_id` INT UNSIGNED NOT NULL COMMENT 'Race FormID (e.g. 0x00067C43)';

-- magic_licenses.spell_base_id
ALTER TABLE IF EXISTS `magic_licenses` MODIFY COLUMN `spell_base_id` BIGINT NOT NULL COMMENT 'Spell FormID';
UPDATE `magic_licenses` SET `spell_base_id` = `spell_base_id` + 4294967296 WHERE `spell_base_id` < 0;
ALTER TABLE IF EXISTS `magic_licenses` MODIFY COLUMN `spell_base_id` INT UNSIGNED NOT NULL COMMENT 'Spell FormID';

-- magic_violations.spell_base_id
ALTER TABLE IF EXISTS `magic_violations` MODIFY COLUMN `spell_base_id` BIGINT NOT NULL;
UPDATE `magic_violations` SET `spell_base_id` = `spell_base_id` + 4294967296 WHERE `spell_base_id` < 0;
ALTER TABLE IF EXISTS `magic_violations` MODIFY COLUMN `spell_base_id` INT UNSIGNED NOT NULL;

-- market_stalls.visual_ref_id
ALTER TABLE IF EXISTS `market_stalls` MODIFY COLUMN `visual_ref_id` BIGINT DEFAULT NULL COMMENT 'MpObjectReference created to represent the stall in the world';
UPDATE `market_stalls` SET `visual_ref_id` = `visual_ref_id` + 4294967296 WHERE `visual_ref_id` < 0;
ALTER TABLE IF EXISTS `market_stalls` MODIFY COLUMN `visual_ref_id` INT UNSIGNED DEFAULT NULL COMMENT 'MpObjectReference created to represent the stall in the world';
