-- =============================================================================
-- Migration v58 - Closed holds
-- Apply after migration-v57-hold-law.sql. Safe to run again.
-- hold_upkeep.closed: staff closed (1) or opened (0) a hold's repair sites and
--   upkeep. NULL follows data/hold-upkeep.json (holds.<id>.closed).
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `hold_upkeep`
  ADD COLUMN IF NOT EXISTS `closed` TINYINT(1) NULL DEFAULT NULL AFTER `paused`;
