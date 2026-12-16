-- =============================================================================
-- Migration v67 - Scenes, and the new default keys
-- Apply after migration-v66-trade-log.sql. Safe to run again.
-- world_scenes: a scene a player set at a spot in the world (F3). Others near
--   it see its title over the spot and read it in the scenes menu. It ends at
--   expires_at, or when its author or staff take it down (removed = 1).
-- account_keybinds: the status menu moves from F2 to F1 and the skills menu
--   from F3 to K, for everyone still on the old keys. F3 opens the scenes and
--   F4 the emotes; a saved F3 or F4 elsewhere keeps it and leaves them unbound.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `world_scenes` (
  `id`           INT AUTO_INCREMENT PRIMARY KEY,
  `character_id` INT NOT NULL,
  `account_id`   INT NOT NULL,
  `author_name`  VARCHAR(96) NOT NULL DEFAULT '',
  `cell_desc`    VARCHAR(64) NOT NULL,
  `pos_x`        FLOAT NOT NULL,
  `pos_y`        FLOAT NOT NULL,
  `pos_z`        FLOAT NOT NULL,
  `title`        VARCHAR(60) NOT NULL,
  `body`         TEXT NOT NULL,
  `created_at`   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `expires_at`   DATETIME NOT NULL,
  `removed`      TINYINT(1) NOT NULL DEFAULT 0,
  KEY `idx_scenes_active` (`removed`, `expires_at`),
  KEY `idx_scenes_character` (`character_id`, `removed`)
) ENGINE=InnoDB;

UPDATE `account_keybinds`
   SET `bindings_json` = JSON_SET(`bindings_json`, '$."panel.open"', 59)
 WHERE JSON_VALID(`bindings_json`) AND JSON_EXTRACT(`bindings_json`, '$."panel.open"') = 60;

UPDATE `account_keybinds`
   SET `bindings_json` = JSON_SET(`bindings_json`, '$."skills.open"', 37)
 WHERE JSON_VALID(`bindings_json`) AND JSON_EXTRACT(`bindings_json`, '$."skills.open"') = 61;
