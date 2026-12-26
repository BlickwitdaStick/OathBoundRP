-- =============================================================================
-- Migration v76 - Ore veins
-- Safe to run again. One row per vein that was mined; a vein without a row, or
-- past its refill_at, is full.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `ore_veins` (
  `form_desc` VARCHAR(160) NOT NULL COMMENT 'The placed vein, e.g. 10e09b:Skyrim.esm',
  `ore_left`  INT UNSIGNED NOT NULL COMMENT 'What it still holds until refill_at',
  `refill_at` BIGINT UNSIGNED NOT NULL COMMENT 'Milliseconds since 1970; full again from then on',
  PRIMARY KEY (`form_desc`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
