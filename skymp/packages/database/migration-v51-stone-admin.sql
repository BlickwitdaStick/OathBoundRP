-- =============================================================================
-- Migration v51 - Holdstones in the admin panel
-- Apply after migration-v50-character-titles.sql. Safe to run again.
-- stone_placements: every holdstone in the world and where it stands. Stones
--   placed from the F8 panel are 'panel'; stones placed in the Creation Kit are
--   recorded as 'world' the first time someone uses them.
-- stone_rank_perks: the perks a rank grants when staff changed them in the
--   panel (JSON array of perk editor ids); overrides data/rank-kits.json.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `stone_placements` (
  `form_id`    INT UNSIGNED NOT NULL PRIMARY KEY,
  `org_id`     VARCHAR(32) NOT NULL,
  `cell_desc`  VARCHAR(96) NOT NULL,
  `pos_x`      FLOAT NOT NULL,
  `pos_y`      FLOAT NOT NULL,
  `pos_z`      FLOAT NOT NULL,
  `angle_z`    FLOAT NOT NULL DEFAULT 0,
  `source`     ENUM('panel', 'world') NOT NULL DEFAULT 'panel',
  `placed_by_account_id` INT NULL DEFAULT NULL,
  `placed_at`  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY `idx_stone_placements_org` (`org_id`),
  CONSTRAINT `fk_stone_placement_org` FOREIGN KEY (`org_id`) REFERENCES `stone_orgs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `stone_rank_perks` (
  `org_id`     VARCHAR(32) NOT NULL,
  `rank_key`   VARCHAR(32) NOT NULL,
  `perks`      TEXT NOT NULL,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`org_id`, `rank_key`),
  CONSTRAINT `fk_stone_rank_perks_org` FOREIGN KEY (`org_id`) REFERENCES `stone_orgs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
