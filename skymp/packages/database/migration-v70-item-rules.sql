-- =============================================================================
-- Migration v70 - Item skills and tiers changed by staff
-- Apply after migration-v69-tutorial-hall.sql. Safe to run again.
-- One row per item staff changed in the F8 panel (Skills & tiers). A NULL
-- skill means that side keeps its default; 'none' means anyone. Tiers go from
-- 0 (Novice) to 4 (Master).
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `item_rules` (
  `item_desc`  VARCHAR(190) NOT NULL PRIMARY KEY COMMENT 'FormDesc of the item',
  `use_skill`  VARCHAR(32) DEFAULT NULL,
  `use_tier`   TINYINT DEFAULT NULL,
  `make_skill` VARCHAR(32) DEFAULT NULL,
  `make_tier`  TINYINT DEFAULT NULL,
  `updated_by` INT DEFAULT NULL COMMENT 'Account of the staff member',
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;
