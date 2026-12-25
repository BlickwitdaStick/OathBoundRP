-- =============================================================================
-- Migration v74 - Characters that never finished their first race menu
-- Apply after migration-v73-tomes-enchanting.sql. Safe to run again.
--
-- characters.look_state: 0 = never been in the race menu, 1 = first race menu
--   open, 2 = finished, 3 = being removed. A character left at 1 by its player
--   is removed (core/unfinished-characters.js). Characters made before this
--   migration are finished, except those that never entered the world.
-- accounts.login_notice: a message for the player, shown once in the game.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `characters`
  ADD COLUMN IF NOT EXISTS `look_state` TINYINT NOT NULL DEFAULT 2 COMMENT '0 new, 1 in the first race menu, 2 finished, 3 being removed';

UPDATE `characters`
   SET `look_state` = 0
 WHERE `look_state` = 2 AND `actor_id` IS NULL AND `tutorial_done` = 0 AND `tutorial_started_at` IS NULL;

ALTER TABLE `characters`
  ALTER COLUMN `look_state` SET DEFAULT 0;

ALTER TABLE `accounts`
  ADD COLUMN IF NOT EXISTS `login_notice` VARCHAR(255) DEFAULT NULL COMMENT 'shown once at the next login';
