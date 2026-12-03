-- =============================================================================
-- Migration v47 - Character picked on Skyrim's main menu
-- Apply after migration-v46-skill-masteries.sql. Safe to run again.
--
-- The character select now runs on the main menu, before Connect: the page
-- asks the panel (apps/web/gameCharacters.js) for the account's characters
-- and records the pick here; the game server plays that character on the
-- next Connect (core/character-roster.js takeMenuPick) and clears it. A pick
-- older than 15 minutes is ignored and the in-game select opens instead.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `accounts`
  ADD COLUMN IF NOT EXISTS `next_character_id` INT DEFAULT NULL COMMENT 'character picked on the main menu for the next Connect',
  ADD COLUMN IF NOT EXISTS `next_character_at` TIMESTAMP NULL DEFAULT NULL COMMENT 'when it was picked';
