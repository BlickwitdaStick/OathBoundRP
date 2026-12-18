-- =============================================================================
-- Migration v69 - The Hall of Order (new characters start there)
-- Apply after migration-v68-business-ledgers.sql. Safe to run again.
--
-- characters.tutorial_done: 0 = the character starts in the Hall of Order
--   (Oathbound_Core.esp) and leaves through its portal; 1 = never goes there.
--   Characters made before this migration are done, except those that never
--   played (still on the start point, see v65): they go through the hall too.
-- characters.tutorial_started_at: when the character was first put in the
--   hall. Set once, so a character that left any other way is not sent back.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `characters`
  ADD COLUMN IF NOT EXISTS `tutorial_done` TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS `tutorial_started_at` DATETIME NULL DEFAULT NULL;

UPDATE `characters`
   SET `tutorial_done` = 0
 WHERE `tutorial_started_at` IS NULL
   AND LOWER(`cell_id`) = '3c:skyrim.esm' AND `pos_x` = 18313 AND `pos_y` = -10665 AND `pos_z` = -4570;

ALTER TABLE `characters`
  ALTER COLUMN `tutorial_done` SET DEFAULT 0;
