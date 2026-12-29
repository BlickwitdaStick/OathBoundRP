-- =============================================================================
-- Migration v84 - Letters, books, ravens and notice boards
-- Apply after migration-v83-classes.sql. Safe to run again.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `written_texts` (
  `blank` INT UNSIGNED NOT NULL PRIMARY KEY COMMENT 'Local form id of the blank letter or book in Oathbound_Misc.esp',
  `title` VARCHAR(80) NOT NULL,
  `pages` MEDIUMTEXT NOT NULL COMMENT 'JSON list of pages',
  `author_character_id` INT DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `fk_written_author` FOREIGN KEY (`author_character_id`) REFERENCES `characters` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `raven_mail` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `blank` INT UNSIGNED NOT NULL,
  `from_character_id` INT DEFAULT NULL,
  `to_character_id` INT NOT NULL,
  `arrives_at` BIGINT NOT NULL COMMENT 'ms',
  `delivered` TINYINT(1) NOT NULL DEFAULT 0,
  KEY `idx_raven_waiting` (`delivered`, `to_character_id`),
  CONSTRAINT `fk_raven_from` FOREIGN KEY (`from_character_id`) REFERENCES `characters` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_raven_to` FOREIGN KEY (`to_character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `notice_boards` (
  `form_id` INT UNSIGNED NOT NULL PRIMARY KEY,
  `cell_desc` VARCHAR(80) NOT NULL,
  `pos_x` DOUBLE NOT NULL,
  `pos_y` DOUBLE NOT NULL,
  `pos_z` DOUBLE NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE `contracts`
  ADD COLUMN IF NOT EXISTS `signed_name` VARCHAR(64) DEFAULT NULL COMMENT 'Name written under the notice, NULL = unsigned',
  ADD COLUMN IF NOT EXISTS `hold_id` VARCHAR(32) DEFAULT NULL COMMENT 'Hold whose board it hangs on',
  ADD KEY IF NOT EXISTS `idx_contracts_hold` (`hold_id`, `status`);
