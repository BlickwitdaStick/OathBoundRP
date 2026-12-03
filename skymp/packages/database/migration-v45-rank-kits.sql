-- =============================================================================
-- Migration v45 - Rank kits and fuller ladders
-- Apply after migration-v44-character-slots.sql. Safe to run again.
--
-- stone_orgs.ladder_version: the default-ladder version an organization has
-- been brought up to (core/parcel-locks.js LADDER_VERSION). At boot an
-- organization below it gets the new ranks of its ladder once; ranks staff
-- delete afterwards are not added back.
--
-- rank_kit_issues: a member draws their rank's kit (light, heavy or clothes,
-- data/rank-kits.json) at the stone once per rank, ever: the row stays through
-- demotions and leaving, so a second kit is never handed out.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `stone_orgs`
  ADD COLUMN IF NOT EXISTS `ladder_version` INT NOT NULL DEFAULT 0 COMMENT 'default ladder version applied (core/parcel-locks.js LADDER_VERSION)';

CREATE TABLE IF NOT EXISTS `rank_kit_issues` (
  `id`                     INT AUTO_INCREMENT PRIMARY KEY,
  `org_id`                 VARCHAR(32) NOT NULL,
  `character_id`           INT NOT NULL,
  `rank_key`               VARCHAR(32) NOT NULL,
  `style`                  VARCHAR(16) NOT NULL COMMENT 'light, heavy or clothes',
  `issued_at`              TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_rank_kit` (`org_id`, `character_id`, `rank_key`),
  KEY `idx_rank_kit_character` (`character_id`),
  CONSTRAINT `fk_rank_kit_org` FOREIGN KEY (`org_id`) REFERENCES `stone_orgs` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_rank_kit_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
