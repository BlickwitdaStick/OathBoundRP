-- =============================================================================
-- Migration v73 - Spell tome finds and taught Enchanting
-- Apply after migration-v72-lock-tiers.sql. Safe to run again.
-- Characters who already have Enchanting as one of their skills keep it.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `character_progression`
  ADD COLUMN IF NOT EXISTS `enchanting_unlocked` TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Enchanting taught by staff or a Master Enchanter' AFTER `magic_unlocked_by`,
  ADD COLUMN IF NOT EXISTS `enchanting_unlocked_by` INT DEFAULT NULL COMMENT 'character_id of the teacher, NULL = staff' AFTER `enchanting_unlocked`;

UPDATE `character_progression` p
  JOIN `character_skills` s ON s.`character_id` = p.`character_id` AND s.`skill_code` = 'enchanter' AND (s.`slot` = 'primary' OR s.`legendary` = 1)
  SET p.`enchanting_unlocked` = 1;

CREATE TABLE IF NOT EXISTS `spell_tome_finds` (
  `place`    VARCHAR(120) NOT NULL COMMENT 'Location, cell or stretch of land the tome was found in',
  `tome`     VARCHAR(120) NOT NULL COMMENT 'FormDesc of the tome; a place never gives the same one twice',
  `found_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`place`, `tome`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
