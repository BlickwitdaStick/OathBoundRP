-- =============================================================================
-- Migration v83 - Classes
-- Apply after migration-v82-potions-injuries.sql. Safe to run again.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `character_progression`
  ADD COLUMN IF NOT EXISTS `class_code` VARCHAR(24) DEFAULT NULL COMMENT 'core/classes.js code, NULL = no class',
  ADD COLUMN IF NOT EXISTS `class_swaps` VARCHAR(400) DEFAULT NULL COMMENT 'Times (ms) of changes after the first class, for the wait; NULL = never had one';
