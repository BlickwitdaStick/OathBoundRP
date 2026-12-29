-- =============================================================================
-- Migration v82 - Potions mixed by players, and injuries
-- Safe to run again. One row per blank potion of Oathbound_Misc.esp in use.
-- Never delete a row while someone still has the potion.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `mixed_potions` (
  `blank`   INT UNSIGNED NOT NULL COMMENT 'Id inside Oathbound_Misc.esp',
  `poison`  TINYINT(1) NOT NULL DEFAULT 0,
  `gold`    INT NOT NULL DEFAULT 0,
  `effects` VARCHAR(1500) NOT NULL COMMENT '[[effect, magnitude, area, duration, cost], ...]',
  `made_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`blank`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Injuries a player chose for their character, until someone treats them.
CREATE TABLE IF NOT EXISTS `character_injuries` (
  `id`           INT AUTO_INCREMENT PRIMARY KEY,
  `character_id` INT NOT NULL,
  `place`        VARCHAR(24) NOT NULL,
  `kind`         VARCHAR(24) NOT NULL,
  `created_at`   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY `idx_injuries_character` (`character_id`),
  CONSTRAINT `fk_injuries_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
