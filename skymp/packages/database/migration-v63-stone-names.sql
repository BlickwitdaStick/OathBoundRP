-- =============================================================================
-- Migration v63 - Organization names from the staff panel
-- Apply after migration-v62-staff-ranks.sql. Safe to run again.
-- stone_orgs.name_from_staff: 1 = the name was given in the F8 panel (a new
--   organization, or a rename) and boot no longer takes it from
--   data/holdstones.json.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `stone_orgs`
  ADD COLUMN IF NOT EXISTS `name_from_staff` TINYINT(1) NOT NULL DEFAULT 0 AFTER `name`;
