-- =============================================================================
-- Migration v50 - Character titles
-- Apply after migration-v49-one-pledge.sql. Safe to run again.
-- The title a character shows to others (title-service.js): a reference such
-- as "stone:12" (their rank in that organization) or "skill:one_handed" (their
-- tier in that skill), resolved to text when shown. NULL = no title.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `characters`
  ADD COLUMN IF NOT EXISTS `title` VARCHAR(64) NULL DEFAULT NULL;
