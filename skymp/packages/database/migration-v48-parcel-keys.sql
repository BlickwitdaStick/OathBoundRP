-- =============================================================================
-- Migration v48 - Parcel keyholders and a lock per door and container
-- Apply after migration-v47-main-menu-pick.sql. Safe to run again.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `parcel_keyholders` (
  `parcel_id`    INT NOT NULL,
  `character_id` INT NOT NULL,
  `added_at`     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`parcel_id`, `character_id`),
  KEY `idx_parcel_keyholders_character` (`character_id`),
  CONSTRAINT `fk_keyholder_parcel`    FOREIGN KEY (`parcel_id`)    REFERENCES `parcels` (`id`)    ON DELETE CASCADE,
  CONSTRAINT `fk_keyholder_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `parcel_keyholders` (`parcel_id`, `character_id`)
  SELECT `id`, `owner_character_id` FROM `parcels` WHERE `owner_character_id` IS NOT NULL;

CREATE TABLE IF NOT EXISTS `parcel_lock_keys` (
  `key_index`  INT NOT NULL PRIMARY KEY COMMENT 'OBParcelKey record in Oathbound_Holdstone.esp (900 + index); never reused',
  `object_id`  VARCHAR(64) NOT NULL COMMENT 'Door or container the lock was fitted on',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `parcel_objects`
  ADD COLUMN IF NOT EXISTS `key_index` INT NULL DEFAULT NULL COMMENT 'Current lock; both sides of a load door share it' AFTER `kind`,
  ADD COLUMN IF NOT EXISTS `locked` TINYINT(1) NOT NULL DEFAULT 1 AFTER `key_index`;

UPDATE `parcel_objects` po JOIN `parcels` p ON p.`id` = po.`parcel_id`
  SET po.`locked` = p.`locked`
  WHERE p.`locked` = 0;

INSERT INTO `crafting_recipes` (`id`, `name`, `station_type`, `result_base_id`, `result_count`, `requires_perk`, `required_profession`, `required_rank`)
VALUES (1101, 'Lock', 'forge', 50343954, 1, NULL, 'blacksmith', NULL)
ON DUPLICATE KEY UPDATE `name` = VALUES(`name`), `result_base_id` = VALUES(`result_base_id`), `required_profession` = VALUES(`required_profession`);

INSERT INTO `crafting_ingredients` (`recipe_id`, `base_id`, `count`)
SELECT 1101, 371940, 1 FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `crafting_ingredients` WHERE `recipe_id` = 1101);
