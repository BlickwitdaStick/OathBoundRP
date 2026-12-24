-- =============================================================================
-- Migration v72 - Lock tiers on parcel doors
-- Apply after migration-v71-misc-plugin.sql. Safe to run again.
-- 0 Novice, 1 Apprentice, 2 Adept, 3 Expert, 4 Master.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `parcel_objects`
  ADD COLUMN IF NOT EXISTS `lock_tier` TINYINT NOT NULL DEFAULT 0 COMMENT '0 Novice to 4 Master; how hard the lock is to break' AFTER `locked`;
