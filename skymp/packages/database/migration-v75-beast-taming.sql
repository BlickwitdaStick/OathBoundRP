-- =============================================================================
-- Migration v75 - Tamed animals and milked cows
-- Apply after migration-v74-unfinished-characters.sql. Safe to run again.
-- The old `horses` table is no longer read; it is left as it is.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `tamed_animals` (
  `id`                 INT NOT NULL AUTO_INCREMENT,
  `owner_character_id` INT NOT NULL,
  `species`            VARCHAR(32) NOT NULL COMMENT 'core/tamed-species.js',
  `look`               VARCHAR(80) NOT NULL COMMENT 'FormDesc of the animal it was, for its coat',
  `name`               VARCHAR(32) NOT NULL,
  `source`             ENUM('tamed','stable') NOT NULL DEFAULT 'tamed',
  `mode`               ENUM('follow','stay') NOT NULL DEFAULT 'follow',
  `riders`             ENUM('owner','group','everyone') NOT NULL DEFAULT 'owner',
  `ref_id`             INT UNSIGNED DEFAULT NULL COMMENT 'Its body in the world, NULL when it has none',
  `health`             FLOAT NOT NULL DEFAULT 1 COMMENT 'Share of its full health, 0 to 1',
  `pos_x`              FLOAT NOT NULL DEFAULT 0,
  `pos_y`              FLOAT NOT NULL DEFAULT 0,
  `pos_z`              FLOAT NOT NULL DEFAULT 0,
  `angle`              FLOAT NOT NULL DEFAULT 0,
  `cell_desc`          VARCHAR(80) NOT NULL,
  `tamed_at`           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `died_at`            TIMESTAMP NULL DEFAULT NULL COMMENT 'Set when it dies; a dead animal never comes back',
  PRIMARY KEY (`id`),
  KEY `idx_tamed_owner` (`owner_character_id`, `died_at`),
  CONSTRAINT `fk_tamed_owner` FOREIGN KEY (`owner_character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `tamed_wild_refs` (
  `ref_desc`  VARCHAR(80) NOT NULL COMMENT 'Animal of the world that was tamed and is gone until return_at',
  `return_at` BIGINT NOT NULL COMMENT 'Milliseconds since 1970',
  PRIMARY KEY (`ref_desc`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `cow_milkings` (
  `cow`       VARCHAR(80) NOT NULL COMMENT 'FormDesc of a cow of the world, or tamed:<id>',
  `milked_at` BIGINT NOT NULL COMMENT 'Milliseconds since 1970',
  `milked_by` INT DEFAULT NULL COMMENT 'character_id',
  PRIMARY KEY (`cow`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
