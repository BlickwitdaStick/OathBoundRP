-- =============================================================================
-- Migration v49 - One home stone and one faction stone per character
-- Apply after migration-v48-parcel-keys.sql. Safe to run again.
-- A hold, town or thanedom is a home; a faction or council is a faction.
-- Anyone sworn to two homes or two factions keeps only the most recent one.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `stone_members`
  ADD COLUMN IF NOT EXISTS `pledge` ENUM('home', 'faction') NOT NULL DEFAULT 'home' AFTER `rank_id`;

UPDATE `stone_members` m JOIN `stone_orgs` o ON o.`id` = m.`org_id`
  SET m.`pledge` = IF(o.`kind` IN ('faction', 'council'), 'faction', 'home'), m.`updated_at` = m.`updated_at`
  WHERE o.`kind` <> 'clan';

DELETE m FROM `stone_members` m
  JOIN `stone_members` n
    ON n.`character_id` = m.`character_id`
   AND n.`pledge` = m.`pledge`
   AND (n.`updated_at` > m.`updated_at` OR (n.`updated_at` = m.`updated_at` AND n.`org_id` > m.`org_id`));

ALTER TABLE `stone_members`
  ADD UNIQUE INDEX IF NOT EXISTS `uq_stone_members_pledge` (`character_id`, `pledge`);
