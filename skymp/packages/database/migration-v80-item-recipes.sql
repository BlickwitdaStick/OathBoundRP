-- =============================================================================
-- Migration v80 - Recipes made or changed by staff
-- Apply after migration-v79-enchanting.sql. Safe to run again.
-- One row per recipe staff made, changed or took out in the F8 panel
-- (Skills & tiers). Forms are kept as FormDescs, e.g. 12eb7:Skyrim.esm.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `item_recipes` (
  `id`          INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `replaces`    VARCHAR(190) DEFAULT NULL COMMENT 'The plugin recipe this stands in for; NULL for a new one',
  `off`         TINYINT NOT NULL DEFAULT 0 COMMENT '1 = the plugin recipe is taken out and nothing stands in for it',
  `item_desc`   VARCHAR(190) NOT NULL COMMENT 'What it makes',
  `item_count`  SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  `bench_desc`  VARCHAR(190) NOT NULL COMMENT 'Keyword of the bench',
  `ingredients` TEXT NOT NULL COMMENT 'JSON: [[FormDesc, count], ...]',
  `skill`       VARCHAR(32) NOT NULL DEFAULT 'none' COMMENT 'none = anyone',
  `tier`        TINYINT NOT NULL DEFAULT 0 COMMENT '0 (Novice) to 5 (Legendary)',
  `updated_by`  INT DEFAULT NULL COMMENT 'Account of the staff member',
  `updated_at`  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_item_recipes_replaces` (`replaces`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
