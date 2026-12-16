-- =============================================================================
-- Migration v65 - New characters start outside Whiterun Stables
-- Apply after migration-v64-parcel-taxes.sql. Safe to run again.
--
-- The start moves from the Sleeping Giant Inn, Riverwood (CELL 0x133c6) to
-- the road in front of Whiterun Stables (Tamriel, at the WhiterunStablesMapMarker),
-- facing the city gate. Same spot as server-settings.json startPoints.
-- Characters still on the old default never played (a position on the start
-- point is never saved), so they start at the new one too.
-- =============================================================================
USE `skymp_rp`;

UPDATE `characters`
   SET `cell_id` = '3c:Skyrim.esm', `pos_x` = 18313, `pos_y` = -10665, `pos_z` = -4570, `angle_z` = 11
 WHERE LOWER(`cell_id`) = '133c6:skyrim.esm' AND `pos_x` = -977 AND `pos_y` = 9 AND `pos_z` = 5;

ALTER TABLE `characters`
  ALTER COLUMN `cell_id` SET DEFAULT '3c:Skyrim.esm',
  ALTER COLUMN `pos_x` SET DEFAULT 18313,
  ALTER COLUMN `pos_y` SET DEFAULT -10665,
  ALTER COLUMN `pos_z` SET DEFAULT -4570,
  ALTER COLUMN `angle_z` SET DEFAULT 11;
