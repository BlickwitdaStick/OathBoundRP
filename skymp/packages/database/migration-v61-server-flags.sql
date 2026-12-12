-- =============================================================================
-- Migration v61 - Server flags
-- Apply after migration-v60-hold-stockpiles.sql. Safe to run again.
-- server_flags: switches staff change in game and that outlive a restart
--   (borders: 'open' or 'closed', see gamemode/borders-service.js).
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `server_flags` (
  `flag_key` VARCHAR(64) NOT NULL,
  `flag_value` VARCHAR(255) NOT NULL,
  `updated_by` INT NULL DEFAULT NULL,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`flag_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
