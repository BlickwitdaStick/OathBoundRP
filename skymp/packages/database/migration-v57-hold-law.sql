-- =============================================================================
-- Migration v57 - Hold law: laws, banishment, alliances, jails
-- Apply after migration-v56-soul-scars.sql. Safe to run again.
-- hold_laws: each hold's written laws (JSON list of lines), set at its stone.
-- hold_banishments: who a hold has banished, by whom and why.
-- hold_alliances / hold_alliance_members / hold_alliance_invites: named
--   alliances between holds (a hold is in one alliance at most).
-- hold_jails: where a hold jails its prisoners, set in game by staff (/holdjail).
-- hold_death_sentences: who a Jarl sentenced to death (carried out at a
--   chopping block: a CK).
-- prison_records.hold_id: the hold whose jail holds the prisoner; held_x/y/z:
--   where they were jailed (nobody is moved: leaving that spot is an escape).
-- Bounties are criminal_records rows with the hold's id in `hold`.
-- holds rows for Bruma, Raven Rock and the Skaal Village (their treasury takes
--   taxes, fines and paid bounties).
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `hold_laws` (
  `hold_id`     VARCHAR(32) NOT NULL,
  `laws`        TEXT NOT NULL,
  `updated_by`  INT NULL DEFAULT NULL,
  `updated_at`  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`hold_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `hold_banishments` (
  `hold_id`       VARCHAR(32) NOT NULL,
  `character_id`  INT NOT NULL,
  `banished_by`   INT NULL DEFAULT NULL,
  `reason`        VARCHAR(200) NULL DEFAULT NULL,
  `created_at`    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`hold_id`, `character_id`),
  KEY `idx_hold_banishments_character` (`character_id`),
  CONSTRAINT `fk_hold_banish_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `hold_alliances` (
  `id`          INT AUTO_INCREMENT PRIMARY KEY,
  `name`        VARCHAR(64) NOT NULL,
  `created_at`  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `hold_alliance_members` (
  `hold_id`      VARCHAR(32) NOT NULL,
  `alliance_id`  INT NOT NULL,
  `joined_at`    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`hold_id`),
  KEY `idx_alliance_members_alliance` (`alliance_id`),
  CONSTRAINT `fk_alliance_member_alliance` FOREIGN KEY (`alliance_id`) REFERENCES `hold_alliances` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `hold_alliance_invites` (
  `from_hold`   VARCHAR(32) NOT NULL,
  `to_hold`     VARCHAR(32) NOT NULL,
  `name`        VARCHAR(64) NOT NULL,
  `created_at`  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`from_hold`, `to_hold`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `hold_jails` (
  `hold_id`     VARCHAR(32) NOT NULL,
  `cell_desc`   VARCHAR(160) NOT NULL,
  `pos_x`       FLOAT NOT NULL,
  `pos_y`       FLOAT NOT NULL,
  `pos_z`       FLOAT NOT NULL,
  `updated_at`  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`hold_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `hold_death_sentences` (
  `hold_id`       VARCHAR(32) NOT NULL,
  `character_id`  INT NOT NULL,
  `sentenced_by`  INT NULL DEFAULT NULL,
  `reason`        VARCHAR(200) NOT NULL,
  `created_at`    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`hold_id`, `character_id`),
  KEY `idx_death_sentences_character` (`character_id`),
  CONSTRAINT `fk_death_sentence_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `prison_records`
  ADD COLUMN IF NOT EXISTS `hold_id` VARCHAR(32) NULL DEFAULT NULL AFTER `cell_id`,
  ADD COLUMN IF NOT EXISTS `held_x` FLOAT NULL DEFAULT NULL AFTER `hold_id`,
  ADD COLUMN IF NOT EXISTS `held_y` FLOAT NULL DEFAULT NULL AFTER `held_x`,
  ADD COLUMN IF NOT EXISTS `held_z` FLOAT NULL DEFAULT NULL AFTER `held_y`;

CREATE INDEX IF NOT EXISTS `idx_criminal_hold_open` ON `criminal_records` (`character_id`, `hold`, `resolved`);

INSERT IGNORE INTO `holds` (`id`, `name`, `tax_rate`) VALUES
  ('bruma', 'Bruma', 0.05),
  ('raven_rock', 'Raven Rock', 0.05),
  ('skaal_village', 'Skaal Village', 0.05);
