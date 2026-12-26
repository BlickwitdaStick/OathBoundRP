-- =============================================================================
-- Migration v79 - Enchantments a character has learned
-- Safe to run again. One row per enchantment learned by breaking an item down
-- at an enchanting table.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `character_enchantments` (
  `character_id` INT NOT NULL,
  `enchantment`  VARCHAR(96) NOT NULL COMMENT 'The base enchantment, e.g. 10fb95:Skyrim.esm',
  `learned_at`   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`character_id`, `enchantment`),
  CONSTRAINT `fk_enchantments_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
