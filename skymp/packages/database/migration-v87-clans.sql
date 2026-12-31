-- =============================================================================
-- Migration v87 - Clans
-- Apply after migration-v86-parcel-rooms.sql. Safe to run again.
-- A clan is a third kind of pledge: a character can have one home, one faction
-- and one clan at the same time.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `stone_orgs`
  MODIFY COLUMN `kind` ENUM('hold', 'town', 'faction', 'thanedom', 'council', 'clan') NOT NULL DEFAULT 'faction';

ALTER TABLE `stone_members`
  MODIFY COLUMN `pledge` ENUM('home', 'faction', 'clan') NOT NULL DEFAULT 'home';
