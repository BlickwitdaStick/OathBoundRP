-- =============================================================================
-- Migration v56 - Scars
-- Apply after migration-v55-hold-repairs.sql. Safe to run again.
-- character_scars: scars a player chose for their character (soul-service.js).
--   place / kind are codes from core/scars.js, never player text; shown = 1
--   when other players see it in the look prompt.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `character_scars` (
  `id`           INT AUTO_INCREMENT PRIMARY KEY,
  `character_id` INT NOT NULL,
  `place`        VARCHAR(24) NOT NULL,
  `kind`         VARCHAR(24) NOT NULL,
  `shown`        TINYINT(1) NOT NULL DEFAULT 1,
  `created_at`   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY `idx_scars_character` (`character_id`),
  CONSTRAINT `fk_scars_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
