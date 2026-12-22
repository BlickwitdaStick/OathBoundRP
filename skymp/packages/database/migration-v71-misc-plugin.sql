-- =============================================================================
-- Migration v71 - Oathbound_Armor.esp is Oathbound_Misc.esp
-- Apply after migration-v70-item-rules.sql. Safe to run again.
-- Saved item rules and skill perks name the plugin their form comes from.
-- =============================================================================
USE `skymp_rp`;

UPDATE IGNORE `item_rules`
   SET `item_desc` = REPLACE(`item_desc`, ':Oathbound_Armor.esp', ':Oathbound_Misc.esp')
 WHERE `item_desc` LIKE '%:Oathbound\_Armor.esp';

UPDATE IGNORE `character_mod_forms`
   SET `form_desc` = REPLACE(`form_desc`, ':Oathbound_Armor.esp', ':Oathbound_Misc.esp')
 WHERE `form_desc` LIKE '%:Oathbound\_Armor.esp';
