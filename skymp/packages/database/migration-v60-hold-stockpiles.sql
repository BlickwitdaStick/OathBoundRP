-- =============================================================================
-- Migration v60 - Hold stockpiles
-- Apply after migration-v59-parcel-signs.sql. Safe to run again.
-- hold_upkeep.wood_stock / stone_stock: the hold's Wood and Stone. They fall
--   every day and players fill them with building materials; the repair sites
--   follow them. NULL starts from hold_condition (percent of the hold's cap).
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `hold_upkeep`
  ADD COLUMN IF NOT EXISTS `wood_stock` DOUBLE NULL DEFAULT NULL AFTER `hold_condition`,
  ADD COLUMN IF NOT EXISTS `stone_stock` DOUBLE NULL DEFAULT NULL AFTER `wood_stock`;
