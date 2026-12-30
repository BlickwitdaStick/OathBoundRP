-- =============================================================================
-- Migration v85 - First recipes for items of the plugins that load late
-- Apply after migration-v84-letters-boards.sql. Safe to run again: an item that
-- already has a recipe made in F8 is left alone.
-- The rest of the first recipes are in Oathbound_Misc.esp.
-- =============================================================================
USE `skymp_rp`;

-- Charcoal is made at the kiln in Oathbound_Core.esp now.
DELETE FROM `item_recipes` WHERE `replaces` = 'b7118:Sorcerer.esp';

-- Nord Hero Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c360a:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace5:Skyrim.esm",2],["800e4:Skyrim.esm",2],["2c35f7:Legionary.esp",1]]', 'metal_worker', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c360a:Legionary.esp');
-- Dragonbone Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c35f1:Legionary.esp', 1, '88105:Skyrim.esm', '[["3ada4:Skyrim.esm",1],["5ada1:Skyrim.esm",1],["800e4:Skyrim.esm",2]]', 'metal_worker', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c35f1:Legionary.esp');
-- Nordic Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c35f3:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace5:Skyrim.esm",2],["5ada0:Skyrim.esm",1],["800e4:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c35f3:Legionary.esp');
-- Stalhrim Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c35f5:Legionary.esp', 1, '88105:Skyrim.esm', '[["800e4:Skyrim.esm",2],["2b06b:Dragonborn.esm",2]]', 'metal_worker', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c35f5:Legionary.esp');
-- Nord Hero Longspear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c360b:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace5:Skyrim.esm",3],["800e4:Skyrim.esm",3],["2c35f9:Legionary.esp",1]]', 'metal_worker', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c360b:Legionary.esp');
-- Dragonbone Longspear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c35f2:Legionary.esp', 1, '88105:Skyrim.esm', '[["3ada4:Skyrim.esm",3],["5ada1:Skyrim.esm",2],["800e4:Skyrim.esm",2]]', 'metal_worker', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c35f2:Legionary.esp');
-- Nordic Longspear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c35f4:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace5:Skyrim.esm",5],["5ada0:Skyrim.esm",1],["800e4:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c35f4:Legionary.esp');
-- Stalhrim Longspear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c35f6:Legionary.esp', 1, '88105:Skyrim.esm', '[["800e4:Skyrim.esm",2],["2b06b:Dragonborn.esm",5]]', 'metal_worker', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c35f6:Legionary.esp');
-- Dragonbone Crown
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '818:MoreCraftableEquipment.esp', 1, '88105:Skyrim.esm', '[["3ada3:Skyrim.esm",2],["3ada4:Skyrim.esm",2],["800e4:Skyrim.esm",2]]', 'metal_worker', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '818:MoreCraftableEquipment.esp');
-- Shrouded Short-Sleeved Armor
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '805:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["5ace4:Skyrim.esm",1],["5ad93:Skyrim.esm",2],["800e4:Skyrim.esm",3],["db5d2:Skyrim.esm",4]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '805:MoreCraftableEquipment.esp');
-- Shrouded Masked Cowl
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '802:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",3]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '802:MoreCraftableEquipment.esp');
-- Vampire Royal Armor
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '833:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["5ace5:Skyrim.esm",3],["5ad93:Skyrim.esm",2],["800e4:Skyrim.esm",3],["db5d2:Skyrim.esm",2]]', 'outfitter', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '833:MoreCraftableEquipment.esp');
-- Thieves Guild Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '80f:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",5],["db5d2:Skyrim.esm",3]]', 'outfitter', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '80f:MoreCraftableEquipment.esp');
-- Thieves Guild Armor
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '80e:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["5ace4:Skyrim.esm",1],["5ad93:Skyrim.esm",2],["800e4:Skyrim.esm",3],["db5d2:Skyrim.esm",4]]', 'outfitter', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '80e:MoreCraftableEquipment.esp');
-- Thieves Guild Gloves
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '810:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",4],["db5d2:Skyrim.esm",3]]', 'outfitter', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '810:MoreCraftableEquipment.esp');
-- Thieves Guild Hood
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '811:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",3]]', 'outfitter', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '811:MoreCraftableEquipment.esp');
-- Guild Master's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '814:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["5ace5:Skyrim.esm",2],["800e4:Skyrim.esm",5],["db5d2:Skyrim.esm",3]]', 'outfitter', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '814:MoreCraftableEquipment.esp');
-- Guild Master's Armor
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '813:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["5ace5:Skyrim.esm",3],["5ad93:Skyrim.esm",2],["800e4:Skyrim.esm",3],["db5d2:Skyrim.esm",4]]', 'outfitter', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '813:MoreCraftableEquipment.esp');
-- Guild Master's Gloves
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '815:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["5ace5:Skyrim.esm",1],["800e4:Skyrim.esm",4],["db5d2:Skyrim.esm",3]]', 'outfitter', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '815:MoreCraftableEquipment.esp');
-- Guild Master's Hood
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '816:MoreCraftableEquipment.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",4],["db5d2:Skyrim.esm",4]]', 'outfitter', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '816:MoreCraftableEquipment.esp');
-- Tsun's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '81a:MoreCraftableEquipment.esp', 1, '88105:Skyrim.esm', '[["5ace4:Skyrim.esm",1],["5ace5:Skyrim.esm",3],["800e4:Skyrim.esm",2]]', 'metal_worker', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '81a:MoreCraftableEquipment.esp');
-- Tsun's Armor
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '819:MoreCraftableEquipment.esp', 1, '88105:Skyrim.esm', '[["5ace4:Skyrim.esm",1],["5ace5:Skyrim.esm",4],["800e4:Skyrim.esm",3]]', 'metal_worker', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '819:MoreCraftableEquipment.esp');
-- Tsun's Bracers
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '81b:MoreCraftableEquipment.esp', 1, '88105:Skyrim.esm', '[["5ace4:Skyrim.esm",1],["5ace5:Skyrim.esm",2],["800e4:Skyrim.esm",2]]', 'metal_worker', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '81b:MoreCraftableEquipment.esp');
-- Shrouded Hand Wraps
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '808:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",2]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '808:MoreCraftableEquipment.esp');
-- Shrouded Hood
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '809:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",2]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '809:MoreCraftableEquipment.esp');
-- Jester's Clothes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '80a:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",5]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '80a:MoreCraftableEquipment.esp');
-- Jester's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '80b:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",1],["6ce001:Update.esm",1]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '80b:MoreCraftableEquipment.esp');
-- Jester's Gloves
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '80c:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",2]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '80c:MoreCraftableEquipment.esp');
-- Jester's Hat
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '80d:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",2]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '80d:MoreCraftableEquipment.esp');
-- Shrouded Robes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '806:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",5]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '806:MoreCraftableEquipment.esp');
-- Shrouded Shoes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '807:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",2],["6ce001:Update.esm",1]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '807:MoreCraftableEquipment.esp');
-- Telvanni Robes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '834:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",1],["6ce001:Update.esm",4]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '834:MoreCraftableEquipment.esp');
-- Telvanni Shoes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '835:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",2],["6ce001:Update.esm",1]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '835:MoreCraftableEquipment.esp');
-- Archmage's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '825:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",2],["6ce001:Update.esm",2]]', 'outfitter', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '825:MoreCraftableEquipment.esp');
-- Archmage's Hood
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '828:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",3]]', 'outfitter', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '828:MoreCraftableEquipment.esp');
-- Archmage's Robes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '826:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",5]]', 'outfitter', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '826:MoreCraftableEquipment.esp');
-- Hooded Archmage's Robes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '827:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",5]]', 'outfitter', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '827:MoreCraftableEquipment.esp');
-- Mythic Dawn Hood
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '842:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",2]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '842:MoreCraftableEquipment.esp');
-- Mythic Dawn Hooded Robes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '840:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",4]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '840:MoreCraftableEquipment.esp');
-- Mythic Dawn Robes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '841:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",4]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '841:MoreCraftableEquipment.esp');
-- Greybeard's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '824:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",1],["6ce001:Update.esm",1]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '824:MoreCraftableEquipment.esp');
-- Greybeard's Hood
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '823:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",2]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '823:MoreCraftableEquipment.esp');
-- Greybeard's Robes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '822:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["6ce001:Update.esm",4]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '822:MoreCraftableEquipment.esp');
-- Hooded Thalmor Robes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '820:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",1],["6ce001:Update.esm",4]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '820:MoreCraftableEquipment.esp');
-- Telvanni Robes
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '9f3:MoreCraftableEquipment.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",1],["6ce001:Update.esm",4]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '9f3:MoreCraftableEquipment.esp');
-- Ancient Nord Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c35f7:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace4:Skyrim.esm",2],["800e4:Skyrim.esm",1],["6f993:Skyrim.esm",2]]', 'metal_worker', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c35f7:Legionary.esp');
-- Honed Ancient Nord Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c35f8:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace4:Skyrim.esm",3],["800e4:Skyrim.esm",1],["6f993:Skyrim.esm",2]]', 'metal_worker', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c35f8:Legionary.esp');
-- Ancient Nord Longspear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c35f9:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace4:Skyrim.esm",4],["800e4:Skyrim.esm",2],["6f993:Skyrim.esm",2]]', 'metal_worker', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c35f9:Legionary.esp');
-- Honed Ancient Nord Longspear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c35fa:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace4:Skyrim.esm",4],["800e4:Skyrim.esm",2],["6f993:Skyrim.esm",2]]', 'metal_worker', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c35fa:Legionary.esp');
-- Honed Falmer Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c3600:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace5:Skyrim.esm",2],["5ada0:Skyrim.esm",1],["800e4:Skyrim.esm",1],["6f993:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c3600:Legionary.esp');
-- Falmer Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c3601:Legionary.esp', 1, '88105:Skyrim.esm', '[["3ad57:Skyrim.esm",1],["800e4:Skyrim.esm",1],["6f993:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c3601:Legionary.esp');
-- Forsworn Longspear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c3603:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace4:Skyrim.esm",2],["800e4:Skyrim.esm",3],["5ace5:Skyrim.esm",4],["6f993:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c3603:Legionary.esp');
-- Imperial Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c3606:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace5:Skyrim.esm",2],["800e4:Skyrim.esm",1],["6f993:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c3606:Legionary.esp');
-- Imperial Longspear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c3607:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace4:Skyrim.esm",2],["800e4:Skyrim.esm",3],["5ace5:Skyrim.esm",4],["6f993:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c3607:Legionary.esp');
-- Silver Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c360d:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",3],["800e4:Skyrim.esm",1],["6f993:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c360d:Legionary.esp');
-- Silver Longspear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c360e:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",6],["800e4:Skyrim.esm",3],["6f993:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c360e:Legionary.esp');
-- Forsworn Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c4c37:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace4:Skyrim.esm",1],["5ace5:Skyrim.esm",2],["800e4:Skyrim.esm",1],["6f993:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c4c37:Legionary.esp');
-- Skyforge Steel Spear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2c9d4a:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace5:Skyrim.esm",3],["800e4:Skyrim.esm",1],["6f993:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2c9d4a:Legionary.esp');
-- Skyforge Steel Longspear
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '2ed47b:Legionary.esp', 1, '88105:Skyrim.esm', '[["5ace5:Skyrim.esm",6],["800e4:Skyrim.esm",3],["6f993:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '2ed47b:Legionary.esp');
-- Sandals
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '844:JK''s Blue Palace.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",1],["800e4:Skyrim.esm",1]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '844:JK''s Blue Palace.esp');
-- Dark Leather Gloves
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '902:JK''s Blue Palace.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",1],["800e4:Skyrim.esm",1]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '902:JK''s Blue Palace.esp');
-- Fine Leather Gloves
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '904:JK''s Blue Palace.esp', 1, '6ce000:Update.esm', '[["db5d2:Skyrim.esm",1],["800e4:Skyrim.esm",1]]', 'outfitter', 0 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '904:JK''s Blue Palace.esp');
-- Guard of the Hjaalmarch's Gauntlets
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '80c:Lollygagging Fashions.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",1]]', 'outfitter', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '80c:Lollygagging Fashions.esp');
-- Guard of the Hjaalmarch's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '80d:Lollygagging Fashions.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",2]]', 'outfitter', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '80d:Lollygagging Fashions.esp');
-- Guard of Whiterun's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '80e:Lollygagging Fashions.esp', 1, '88105:Skyrim.esm', '[["800e4:Skyrim.esm",2],["5ace4:Skyrim.esm",3]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '80e:Lollygagging Fashions.esp');
-- Guard of Haafingar's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '80f:Lollygagging Fashions.esp', 1, '88105:Skyrim.esm', '[["800e4:Skyrim.esm",2],["5ace4:Skyrim.esm",3]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '80f:Lollygagging Fashions.esp');
-- Guard of the Rift's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '810:Lollygagging Fashions.esp', 1, '88105:Skyrim.esm', '[["800e4:Skyrim.esm",2],["5ace4:Skyrim.esm",3]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '810:Lollygagging Fashions.esp');
-- Guard of the Reach's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '811:Lollygagging Fashions.esp', 1, '88105:Skyrim.esm', '[["800e4:Skyrim.esm",2],["5ace4:Skyrim.esm",1],["db8a2:Skyrim.esm",2],["5ace5:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '811:Lollygagging Fashions.esp');
-- Guard of Falkreath's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '812:Lollygagging Fashions.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",2]]', 'outfitter', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '812:Lollygagging Fashions.esp');
-- Guard of Whiterun's Gauntlets
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '813:Lollygagging Fashions.esp', 1, '88105:Skyrim.esm', '[["800e4:Skyrim.esm",2],["5ace4:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '813:Lollygagging Fashions.esp');
-- Guard of Haafingar's Gauntlets
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '814:Lollygagging Fashions.esp', 1, '88105:Skyrim.esm', '[["800e4:Skyrim.esm",2],["5ace4:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '814:Lollygagging Fashions.esp');
-- Guard of the Rift's Gauntlets
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '815:Lollygagging Fashions.esp', 1, '88105:Skyrim.esm', '[["800e4:Skyrim.esm",2],["5ace4:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '815:Lollygagging Fashions.esp');
-- Guard of Falkreath's Gauntlets
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '816:Lollygagging Fashions.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",1]]', 'outfitter', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '816:Lollygagging Fashions.esp');
-- Guard of the Reach's Gauntlets
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '817:Lollygagging Fashions.esp', 1, '88105:Skyrim.esm', '[["5ace5:Skyrim.esm",1],["800e4:Skyrim.esm",2],["db8a2:Skyrim.esm",1],["5ace4:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '817:Lollygagging Fashions.esp');
-- Guard of the Pale's Gauntlets
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '818:Lollygagging Fashions.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",1]]', 'outfitter', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '818:Lollygagging Fashions.esp');
-- Guard of the Pale's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '819:Lollygagging Fashions.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",2]]', 'outfitter', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '819:Lollygagging Fashions.esp');
-- Eastmarch Gauntlets
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '81a:Lollygagging Fashions.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",1]]', 'outfitter', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '81a:Lollygagging Fashions.esp');
-- Eastmarch Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '81b:Lollygagging Fashions.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",2]]', 'outfitter', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '81b:Lollygagging Fashions.esp');
-- Guard of Winterhold's Boots
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '81c:Lollygagging Fashions.esp', 1, '88105:Skyrim.esm', '[["800e4:Skyrim.esm",2],["5ace4:Skyrim.esm",3]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '81c:Lollygagging Fashions.esp');
-- Guard of Winterhold's Gauntlets
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '81d:Lollygagging Fashions.esp', 1, '7866a:Skyrim.esm', '[["800e4:Skyrim.esm",2],["db5d2:Skyrim.esm",1]]', 'outfitter', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '81d:Lollygagging Fashions.esp');
-- Glacier Stalhrim Arrow
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT 'fb26:mihailseagiants.esp', 24, '80f:Oathbound_Misc.esp', '[["6f993:Skyrim.esm",1],["5ada0:Skyrim.esm",1]]', 'carpenter', 4 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = 'fb26:mihailseagiants.esp');
-- Silver Dwarven Armor Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38562:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38562:Snazzy Location Resources.esp');
-- Dwemer Goblet
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '5946:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["db8a2:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '5946:Snazzy Location Resources.esp');
-- Dwemer Goblet
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '5947:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["db8a2:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '5947:Snazzy Location Resources.esp');
-- Dwemer Jug
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '5948:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["db8a2:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '5948:Snazzy Location Resources.esp');
-- Dwemer Plate
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '5949:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["db8a2:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '5949:Snazzy Location Resources.esp');
-- Dwemer Cup
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '594c:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["db8a2:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '594c:Snazzy Location Resources.esp');
-- Silver Flagon
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3856e:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3856e:Snazzy Location Resources.esp');
-- Silver Cup
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3856f:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3856f:Snazzy Location Resources.esp');
-- Silver Azura Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38568:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38568:Snazzy Location Resources.esp');
-- Silver Dibella Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38569:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38569:Snazzy Location Resources.esp');
-- Silver Dragon Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38566:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38566:Snazzy Location Resources.esp');
-- Silver Mudcrab Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38567:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38567:Snazzy Location Resources.esp');
-- Silver Amphora
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38570:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38570:Snazzy Location Resources.esp');
-- Silver Fork
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3856c:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3856c:Snazzy Location Resources.esp');
-- Silver Spoon
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3856d:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3856d:Snazzy Location Resources.esp');
-- Large Silver Pot
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38576:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38576:Snazzy Location Resources.esp');
-- Silver Pot
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38581:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38581:Snazzy Location Resources.esp');
-- Silver Mounted Ship in a Bottle
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3856a:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3856a:Snazzy Location Resources.esp');
-- Silver Dragon Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38565:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38565:Snazzy Location Resources.esp');
-- Empty Silver Mead Bottle
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38573:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38573:Snazzy Location Resources.esp');
-- Large Silver Basin
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38574:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38574:Snazzy Location Resources.esp');
-- Empty Silver Wine Bottle
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3857a:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3857a:Snazzy Location Resources.esp');
-- Silver Pot
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38571:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38571:Snazzy Location Resources.esp');
-- Silver Inkwell
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38572:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38572:Snazzy Location Resources.esp');
-- Empty Silver Wine Bottle
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3857b:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3857b:Snazzy Location Resources.esp');
-- Silver Ladle
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3857c:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3857c:Snazzy Location Resources.esp');
-- Silver Knife
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3857d:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3857d:Snazzy Location Resources.esp');
-- Large Silver Pot
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38575:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38575:Snazzy Location Resources.esp');
-- Large Silver Pot
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38577:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38577:Snazzy Location Resources.esp');
-- Empty Silver Wine Bottle
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38578:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38578:Snazzy Location Resources.esp');
-- Silver Drinking Horn
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3857f:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3857f:Snazzy Location Resources.esp');
-- Empty Silver Wine Bottle
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38579:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38579:Snazzy Location Resources.esp');
-- Jeweled Silver Urn
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38580:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1],["63b42:Skyrim.esm",1]]', 'metal_worker', 3 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38580:Snazzy Location Resources.esp');
-- Silver Tankard
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3855c:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",1]]', 'metal_worker', 1 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3855c:Snazzy Location Resources.esp');
-- Silver Bear Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3855d:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3855d:Snazzy Location Resources.esp');
-- Silver Cow Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3855e:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3855e:Snazzy Location Resources.esp');
-- Silver Model Ship
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3857e:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3857e:Snazzy Location Resources.esp');
-- Silver Elk Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '3855f:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '3855f:Snazzy Location Resources.esp');
-- Silver Dog Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38560:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38560:Snazzy Location Resources.esp');
-- Silver Horker Statuette
INSERT INTO `item_recipes` (`item_desc`, `item_count`, `bench_desc`, `ingredients`, `skill`, `tier`)
  SELECT '38561:Snazzy Location Resources.esp', 1, '88105:Skyrim.esm', '[["5ace3:Skyrim.esm",2]]', 'metal_worker', 2 FROM DUAL
  WHERE NOT EXISTS (SELECT 1 FROM `item_recipes` WHERE `item_desc` = '38561:Snazzy Location Resources.esp');
