-- =============================================================================
-- Migration v59 - Parcel owners and door signs
-- Apply after migration-v58-hold-closed.sql. Safe to run again.
-- parcels.owner_character_id: the primary keyholder (the owner). Filled with
--   the first keyholder where it is empty or no longer holds a key.
-- parcels.sign_name: the name on the parcel's doors, set by the owner or
--   staff. NULL shows none.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `parcels`
  ADD COLUMN IF NOT EXISTS `sign_name` VARCHAR(48) NULL DEFAULT NULL
    COMMENT 'Name on the doors (home or business); NULL = none' AFTER `name`;

UPDATE `parcels` p
  SET p.`owner_character_id` = (
    SELECT k.`character_id` FROM `parcel_keyholders` k
    WHERE k.`parcel_id` = p.`id`
    ORDER BY k.`added_at`, k.`character_id`
    LIMIT 1
  )
  WHERE p.`owner_character_id` IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM `parcel_keyholders` k2
       WHERE k2.`parcel_id` = p.`id` AND k2.`character_id` = p.`owner_character_id`
     );
