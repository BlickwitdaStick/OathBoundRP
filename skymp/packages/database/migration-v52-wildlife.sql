-- =============================================================================
-- Migration v52 - Wildlife pressure (the hunting heat map)
-- Apply after migration-v51-stone-admin.sql. Safe to run again.
-- wildlife_pressure: how hunted each zone of the world is, per kind of
--   creature (prey, predator, outlaw) plus hours players spent there
--   ('players'). Zones are 4 x 4 exterior cells ("<world>@gx,gy") or one
--   interior cell ("cell:<desc>"). `value` was measured at `at` (ms) and fades
--   by half every few days; wildlife-service.js rewrites the table.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `wildlife_pressure` (
  `zone_key` VARCHAR(96) NOT NULL,
  `kind`     VARCHAR(16) NOT NULL,
  `value`    FLOAT NOT NULL,
  `at`       BIGINT NOT NULL,
  `world`    VARCHAR(64) NULL DEFAULT NULL,
  `gx`       INT NULL DEFAULT NULL,
  `gy`       INT NULL DEFAULT NULL,
  `label`    VARCHAR(96) NULL DEFAULT NULL,
  `pos`      VARCHAR(64) NULL DEFAULT NULL,
  PRIMARY KEY (`zone_key`, `kind`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
