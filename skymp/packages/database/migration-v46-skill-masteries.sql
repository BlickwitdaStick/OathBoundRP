-- =============================================================================
-- Migration v46 - Skill masteries
-- Apply after migration-v45-rank-kits.sql. Safe to run again.
--
-- Rules: gamemode/core/skills.js. Every skill is known at Novice and grows by
-- practice; a character masters up to 3 skills (to 99), every other skill
-- stops at Adept 59. A mastered skill is a `primary` row, any other a
-- `secondary` one, so no level changes here:
--   - former primary skills (the start choice, the school of magic) become
--     masteries;
--   - former secondary skills (trained by a Master) stay at most Adept, as
--     before.
-- A character left with more than 3 masteries: the lowest ones at or below
-- Adept (EXP under 69182, level 60 on the new curve) become regular skills,
-- which loses nothing because a regular skill reaches 59. Masteries above
-- Adept are never touched, so a character with 4 of them keeps all 4 until
-- their first change at a temple, which must bring them down to 3.
--
-- character_mastery_swaps: one row per change at a temple; the cooldown
-- (1, 3, 7, then 30 days within 30 days) is read from it.
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `character_skills`
  MODIFY COLUMN `slot` ENUM('primary','secondary') NOT NULL COMMENT 'primary = mastered (to 99); secondary = stops at Adept 59';

CREATE TABLE IF NOT EXISTS `character_mastery_swaps` (
  `id`               BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `character_id`     INT NOT NULL,
  `released`         VARCHAR(200) NOT NULL COMMENT 'skill codes set aside, comma separated',
  `mastered`         VARCHAR(32) DEFAULT NULL COMMENT 'skill code taken up in the same visit, if any',
  `temple_key`       VARCHAR(32) DEFAULT NULL COMMENT 'data/temple-data.json key',
  `swapped_at`       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY `idx_mastery_swaps_character` (`character_id`, `swapped_at`),
  CONSTRAINT `fk_mastery_swaps_character` FOREIGN KEY (`character_id`) REFERENCES `characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

UPDATE `character_skills` cs
  JOIN (
    SELECT `character_id`, `skill_code`,
           ROW_NUMBER() OVER (PARTITION BY `character_id` ORDER BY `legendary` DESC, `exp` DESC, `skill_code`) AS `rn`
      FROM `character_skills`
     WHERE `slot` = 'primary'
  ) r ON r.`character_id` = cs.`character_id` AND r.`skill_code` = cs.`skill_code`
   SET cs.`slot` = 'secondary'
 WHERE r.`rn` > 3 AND cs.`legendary` = 0 AND cs.`exp` < 69182;
