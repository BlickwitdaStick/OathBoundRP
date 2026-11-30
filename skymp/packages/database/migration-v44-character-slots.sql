-- =============================================================================
-- Migration v44 - Character slots and the character select screen
-- Apply after migration-v43-unsigned-form-ids.sql. Safe to run again.
--
-- characters.actor_id: the SkyMP actor that is this character in the world.
-- An account may now hold several characters (core/character-slots.js), and
-- each one is its own actor with its own look, inventory and position. NULL
-- until the character is first played; existing characters claim the
-- account's existing actor then (character-select-service.js).
--
-- account_member_roles: roles that are not staff but still change what an
-- account gets: councilor and tester (more character slots). Founder, staff
-- and moderator stay in staff_roles (owner, admin, moderator). Rows with
-- notes = 'discord-role' are kept in step with Discord by the panel
-- (apps/web/discordAccess.js); rows set by hand are never touched.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `characters`
  ADD COLUMN IF NOT EXISTS `actor_id` INT UNSIGNED DEFAULT NULL COMMENT 'SkyMP actor form id of this character',
  ADD UNIQUE INDEX IF NOT EXISTS `uq_characters_actor_id` (`actor_id`);

CREATE TABLE IF NOT EXISTS `account_member_roles` (
  `account_id`            INT NOT NULL PRIMARY KEY,
  `role`                  VARCHAR(32) NOT NULL COMMENT 'councilor, tester',
  `granted_by_account_id` INT DEFAULT NULL,
  `notes`                 VARCHAR(256) DEFAULT NULL,
  `granted_at`            TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `fk_member_role_account` FOREIGN KEY (`account_id`) REFERENCES `accounts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_member_role_grantor` FOREIGN KEY (`granted_by_account_id`) REFERENCES `accounts` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;
