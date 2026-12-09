-- =============================================================================
-- Migration v55 - Repair sites and hold upkeep
-- Apply after migration-v54-map-markers.sql. Safe to run again.
-- repair_sites: one row per repair work point placed in the Creation Kit
--   (FormDesc of the work point reference). Damaged until players bring the
--   materials and put in the work; the hold's condition can break it again.
-- hold_upkeep: each hold's condition (0-100), its lockbox (a container the
--   upkeep is taken from every week) and the last weekly tally.
-- hold_upkeep_log: one line per weekly tally and per staff change.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `repair_sites` (
  `site_desc`   VARCHAR(160) NOT NULL,
  `org_id`      VARCHAR(32) NULL DEFAULT NULL,
  `tier`        TINYINT NOT NULL DEFAULT 1,
  `name`        VARCHAR(80) NULL DEFAULT NULL,
  `repaired`    TINYINT(1) NOT NULL DEFAULT 0,
  `labour`      INT NOT NULL DEFAULT 0,
  `materials`   TEXT NULL,
  `updated_at`  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`site_desc`),
  KEY `idx_repair_sites_org` (`org_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `hold_upkeep` (
  `org_id`         VARCHAR(32) NOT NULL,
  `hold_condition` INT NOT NULL DEFAULT 100,
  `lockbox_desc`   VARCHAR(160) NULL DEFAULT NULL,
  `paused`         TINYINT(1) NOT NULL DEFAULT 0,
  `last_tally_at`  TIMESTAMP NULL DEFAULT NULL,
  `last_result`    VARCHAR(255) NULL DEFAULT NULL,
  PRIMARY KEY (`org_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `hold_upkeep_log` (
  `id`               BIGINT NOT NULL AUTO_INCREMENT,
  `org_id`           VARCHAR(32) NOT NULL,
  `at`               TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `condition_before` INT NOT NULL,
  `condition_after`  INT NOT NULL,
  `detail`           VARCHAR(500) NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_hold_upkeep_log_org` (`org_id`, `at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
