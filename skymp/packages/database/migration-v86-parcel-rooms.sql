-- =============================================================================
-- Migration v86 - Parcel interiors and rooms
-- Apply after migration-v85-starting-recipes.sql. Safe to run again.
-- parcels.interior_sign_name: the name on a parcel's interior doors.
-- parcel_objects.area: set by hand; NULL = read from where the door stands.
-- parcel_rooms: named rooms of a parcel, with their doors and containers.
-- parcel_room_guests: who may use a room without holding the whole parcel.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `parcels`
  ADD COLUMN IF NOT EXISTS `interior_sign_name` VARCHAR(48) NULL DEFAULT NULL
    COMMENT 'Name on the interior doors; NULL = none' AFTER `sign_name`;

CREATE TABLE IF NOT EXISTS `parcel_rooms` (
  `id`         INT AUTO_INCREMENT PRIMARY KEY,
  `parcel_id`  INT NOT NULL,
  `name`       VARCHAR(48) NOT NULL COMMENT 'Also the name on its doors',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_parcel_rooms_name` (`parcel_id`, `name`),
  CONSTRAINT `fk_parcel_room_parcel` FOREIGN KEY (`parcel_id`) REFERENCES `parcels` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `parcel_room_guests` (
  `room_id`      INT NOT NULL,
  `character_id` INT NOT NULL,
  `added_at`     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`room_id`, `character_id`),
  CONSTRAINT `fk_room_guest_room`      FOREIGN KEY (`room_id`)      REFERENCES `parcel_rooms` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_guest_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`)   ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `parcel_objects`
  ADD COLUMN IF NOT EXISTS `area` ENUM('exterior', 'interior') NULL DEFAULT NULL
    COMMENT 'Doors: set by hand; NULL = from where it stands' AFTER `kind`,
  ADD COLUMN IF NOT EXISTS `room_id` INT NULL DEFAULT NULL AFTER `area`,
  ADD INDEX IF NOT EXISTS `idx_parcel_objects_room` (`room_id`);

-- Some plugin names are longer than 64 characters.
ALTER TABLE `parcel_objects`
  MODIFY COLUMN `object_id` VARCHAR(160) NOT NULL COMMENT 'FormDesc of the door/container reference; one parcel per object',
  MODIFY COLUMN `partner_object_id` VARCHAR(160) NULL DEFAULT NULL COMMENT 'Other side of a load door (teleport pair), when known';

ALTER TABLE `parcel_lock_keys`
  MODIFY COLUMN `object_id` VARCHAR(160) NOT NULL;
