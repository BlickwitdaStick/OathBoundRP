-- =============================================================================
-- Migration v54 - Discovered map markers
-- Apply after migration-v53-skaal-magic.sql. Safe to run again.
-- character_map_markers: the map markers each character has discovered
--   (FormDesc of the marker reference, e.g. 1c3a6:Skyrim.esm), re-added to the
--   world map at login (map-markers-service.js).
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `character_map_markers` (
  `character_id`  INT NOT NULL,
  `marker_desc`   VARCHAR(160) NOT NULL,
  `discovered_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`character_id`, `marker_desc`),
  CONSTRAINT `fk_character_map_markers_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
