-- =============================================================================
-- Migration v49 - A character is pledged to one stone at a time
-- Apply after migration-v48-parcel-keys.sql. Safe to run again.
-- Anyone pledged to several stones keeps only the most recent pledge.
-- =============================================================================
USE `skymp_rp`;

DELETE m FROM `stone_members` m
  JOIN `stone_members` n
    ON n.`character_id` = m.`character_id`
   AND (n.`updated_at` > m.`updated_at` OR (n.`updated_at` = m.`updated_at` AND n.`org_id` > m.`org_id`));

ALTER TABLE `stone_members`
  ADD UNIQUE INDEX IF NOT EXISTS `uq_stone_members_character` (`character_id`);
