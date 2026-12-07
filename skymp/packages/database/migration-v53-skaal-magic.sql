-- =============================================================================
-- Migration v53 - Skaal magic
-- Apply after migration-v52-wildlife.sql. Safe to run again.
-- skaal_spells: the Skaal spells (Triumvirate shaman spells, core/skaal-magic.js
--   codes) each character was taught, by whom (NULL = staff). The Shaman of
--   Skaal Village holds all of them by rank and needs no rows.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `skaal_spells` (
  `character_id` INT NOT NULL,
  `spell_code`   VARCHAR(32) NOT NULL,
  `taught_by`    INT NULL DEFAULT NULL COMMENT 'character_id of the teacher; NULL = staff',
  `learned_at`   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`character_id`, `spell_code`),
  KEY `idx_skaal_spells_teacher` (`taught_by`, `learned_at`),
  CONSTRAINT `fk_skaal_spells_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
