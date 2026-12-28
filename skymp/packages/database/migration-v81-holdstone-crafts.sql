-- =============================================================================
-- Migration v81 - Ranks that may make a piece, and deleted holdstones
-- Apply after migration-v80-item-recipes.sql. Safe to run again.
-- stone_rank_crafts: a piece listed here is made only by the ranks it is listed
--   for. A piece with no row can be made by anyone with the skill. The rows go
--   with the rank or the organization.
-- stone_orgs_deleted: built-in organizations staff deleted in the F8 panel, so
--   holdstones.json does not bring them back at the next start.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `stone_rank_crafts` (
  `item_desc`  VARCHAR(160) NOT NULL COMMENT 'FormDesc, e.g. 12eb7:skyrim.esm',
  `org_id`     VARCHAR(32) NOT NULL,
  `rank_key`   VARCHAR(32) NOT NULL,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`item_desc`, `org_id`, `rank_key`),
  KEY `idx_stone_rank_crafts_rank` (`org_id`, `rank_key`),
  CONSTRAINT `fk_stone_rank_crafts_rank` FOREIGN KEY (`org_id`, `rank_key`) REFERENCES `stone_ranks` (`org_id`, `rank_key`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `stone_orgs_deleted` (
  `id`         VARCHAR(32) NOT NULL PRIMARY KEY,
  `deleted_by` INT DEFAULT NULL COMMENT 'Account of the staff member',
  `deleted_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
