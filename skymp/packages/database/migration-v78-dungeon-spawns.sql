-- =============================================================================
-- Migration v78 - Dungeon creatures placed by the server
-- Safe to run again.
-- dungeon_spawn_deaths: which of the enemies dungeon-spawns-service.js places
--   are dead, and when (ms) each may come back. `ref` is the plugin's own
--   reference ("<hex>:<plugin>").
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `dungeon_spawn_deaths` (
  `ref`     VARCHAR(96) NOT NULL,
  `back_at` BIGINT NOT NULL,
  PRIMARY KEY (`ref`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
