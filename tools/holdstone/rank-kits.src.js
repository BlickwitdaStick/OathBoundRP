/**
 * Rank kits: the gear and perks each rank of each holdstone organization
 * gets. build-rank-kits.js resolves this into skymp/gamemode/data/rank-kits.json.
 *
 * Items are 'P:EditorID' with P a plugin short name below. A leading '!' marks
 * a uniform piece: only members at that rank or higher may wear it (a hold's
 * guard armor, its cloaks and capes, an order's robes). Unmarked pieces are
 * generic gear anyone may craft and wear; on a rank they only make the look.
 *
 * Every armored rank has a light and a heavy kit, so the wearer chooses the
 * weight and the look still shows the rank. Each hold dresses every rank in
 * its own style and colours: no two holds share a rank's body piece, and no
 * two ranks of one hold share one (build-rank-kits.js checks both). `clothes`
 * is a rank without armor (courts, priests). No dragon-made gear anywhere.
 *
 * Perks are vanilla PERK editor ids. A member gets the perks of every rank of
 * the same track at or below their own, plus the stone's signature perks from
 * the `from` rank up.
 */
'use strict';

const PLUGINS = {
  SK: 'Skyrim.esm', DG: 'Dawnguard.esm', DB: 'Dragonborn.esm',
  SEN: 'Sentinel.esp', CG: 'Sentinel - City Guards.esp', SPA: 'Sentinel - Priests and Acolytes.esp',
  SS: 'NW_Sons_of_Skyrim.esp', IA: 'Hothtrooper44_ArmorCompilation.esp', CL: 'Cloaks.esp',
  BSA: 'BSAssets.esm', BSH: 'BSHeartland.esm', WAC: 'waccf_armor and clothing extension.esp',
  BSM: 'BeyondSkyrimMerchant.esp', JK: "JKs Skyrim.esp",
  NA: 'noble armors.esp', NLA: 'NordicLeatherArmor.esp', NTA: 'Nord Tribal Armor.esp',
  HL: 'HeavyLegion.esp', CCE: '1daem_CommonClothingExpansionExpanded.esp', HG: '_Fuse00_ArmorHelga.esp'
};

// ── Perk tracks shared by the hold ladder ────────────────────────────────────
const HOLD_PERKS = {
  recruit: ['military', ['ShieldWall00']],
  guard: ['military', ['ShieldWall20', 'PowerBashPerk']],
  veteran_guard: ['military', ['ShieldWall40', 'DeflectArrows']],
  sergeant: ['military', ['QuickReflexes']],
  captain: ['military', ['ShieldWall60', 'DisarmingBash']],
  commander: ['military', ['ShieldWall80', 'BlockRunner']],
  sworn_sword: ['military', ['DeadlyBash']],
  housecarl: ['military', ['ShieldCharge']],
  quartermaster: ['civil', ['Haggling00', 'Haggling20']],
  thane: ['civil', ['Allure', 'Persuasion']],
  steward: ['civil', ['Haggling40', 'Haggling60', 'Investor']],
  jarl: ['civil', ['Intimidation', 'Haggling80', 'MasterTrader']],
  court_mage: ['magic', ['ElementalProtection', 'MagicResistance30']]
};

// ── Armor sets (body first) ──────────────────────────────────────────────────
const sen = (n, parts = ['Boots', 'Gauntlets', 'Helmet']) => [`SEN:TH_${n}Cuirass`, ...parts.map((p) => `SEN:TH_${n.replace(/[AB]$/, '').replace(/Banded$/, '')}${p}`)];
const ia = (body, ...parts) => [`IA:${body}`, ...parts.map((p) => `IA:${p}`)];
const sk = (body, ...parts) => [`SK:${body}`, ...parts.map((p) => `SK:${p}`)];
const bsh = (body, ...parts) => [`BSH:${body}`, ...parts.map((p) => `BSH:${p}`)];
const vLeatherParts = ['ArmorLeatherBoots', 'ArmorLeatherGauntlets', 'ArmorLeatherHelmet'];
const vGuard = (hold, helm) => [`SK:ArmorGuardCuirass${hold}`, 'SK:ArmorLeatherBoots', 'SK:ArmorLeatherGauntlets', `SK:ArmorGuardHelmetFull${helm}`];
const noble = (body, ...parts) => [`NA:${body}`, ...parts.map((p) => `SK:${p}`)];

const S = {
  // light
  aketon: ['SEN:TH_ComAketon', 'SEN:TH_ComBoots', 'SEN:TH_ComGauntlets', 'SS:0_Helmet_Nord_Leather'],
  scaled1: sen('Scaled1'), scaled1A: ['SEN:TH_Scaled1CuirassA', 'SEN:TH_Scaled1Boots', 'SEN:TH_Scaled1Gauntlets', 'SEN:TH_Scaled1Helmet'],
  scaled2: sen('Scaled2'), leather1: sen('Leather1'), leather2: [...sen('Leather2'), 'SEN:TH_Leather2Shield'],
  hide1: sen('Hide1'), hideStudded: ['SEN:TH_Hide1CuirassStudded', 'SEN:TH_Hide1Boots', 'SEN:TH_Hide1Gauntlets', 'SEN:TH_Hide1Helmet'],
  hide2: sen('Hide2'), fur1: [...sen('Fur1'), 'SEN:TH_Fur1Shield'],
  fur1A: ['SEN:TH_Fur1CuirassA', 'SEN:TH_Fur1Boots', 'SEN:TH_Fur1Gauntlets', 'SEN:TH_Fur1Helmet'],
  fur1B: ['SEN:TH_Fur1CuirassB', 'SEN:TH_Fur1Boots', 'SEN:TH_Fur1Gauntlets', 'SEN:TH_Fur1Helmet'],
  fur2: [...sen('Fur2'), 'SEN:TH_Fur2Shield'], silverGambeson: ['SEN:TH_SilverHand1Cuirass', 'SEN:TH_SilverHand1Boots', 'SEN:TH_SilverHand1Gloves', 'SEN:TH_SilverHand1Helmet', 'SEN:TH_SilverHand1Shield'],
  orcHide: sen('Orc1'), bosmerSEN: sen('Bos1'),
  sonsHide: ['SEN:TH_SonsCuirassSoldier', 'SEN:TH_SonsBootsSoldierA', 'SEN:TH_SonsGauntletsSoldierA', 'SEN:TH_SonsHelmetSoldierA'],
  sonsBraided: ['SEN:TH_SonsCuirassSoldierB', 'SEN:TH_SonsBootsSoldierA', 'SEN:TH_SonsGauntletsSoldierA', 'SEN:TH_SonsHelmetSoldierC'],
  scBraided: ['SS:0_SC_Armor_Braided', 'SS:0_Boots_Leather', 'SS:0_Gauntlets_Leather', 'SS:0_Helmet_Nord_Leather'],
  vScaled: sk('ArmorScaledCuirass', 'ArmorScaledBoots', 'ArmorScaledGauntlets', 'ArmorScaledHelmet'),
  vStudded: sk('ArmorStuddedCuirass', ...vLeatherParts),
  vStormcloak: sk('ArmorStormcloakCuirass', 'ArmorStormcloakBoots', 'ArmorStormcloakGauntlets', 'ArmorStormcloakHelmetFull'),
  vStormSleeves: sk('ArmorStormcloakCuirassSleeves', 'ArmorStormcloakBoots', 'ArmorStormcloakGauntlets', 'ArmorStormcloakBearHelmet'),
  vStormBear: sk('ArmorStormcloakBearCuirass', 'ArmorStormcloakBearBoots', 'ArmorStormcloakBearGauntlets', 'ArmorStormcloakBearHelmet'),
  vPenitus: sk('ArmorPenitusCuirass', 'ArmorPenitusBoots', 'ArmorPenitusGauntlets', 'ArmorPenitusHelmet'),
  vForsworn: sk('ForswornCuirass', 'ForswornBoots', 'ForswornGauntlets', 'ForswornHelmet'),
  hunter: ia('IAHunterCuirass', 'IAHunterBoots', 'IAHunterBracers', 'IARangerHood'),
  ranger: ia('IARangerCuirass', 'IARangerBoots', 'IARangerBracers', 'IARangerHood'),
  vagLeather: ia('IAVagabondLeatherCuirass', 'IAVagabondLeatherBoots', 'IAVagabondLeatherBracers', 'IAVagabondHelmet'),
  vagDusk: ia('IAVagabondDuskCuirass', 'IAVagabondDuskBoots', 'IAVagabondDuskGauntlets', 'IAVagabondHelmet'),
  vagCrimson: ia('IAVagabondCrimsonCuirass', 'IAVagabondCrimsonBoots', 'IAVagabondCrimsonGauntlets', 'IAVagabondHelmet'),
  highwayman: ['IA:IABrigandHighwayChain', 'IA:IAVagabondLeatherBoots', 'IA:IAVagabondLeatherBracers', 'IA:IAVagabondHelmet'],
  mercenary: ia('IAMercenaryCuirass', 'IAMercenaryBoots', 'IAMercenaryGauntlets', 'IANordMailLightHelmet'),
  seadog: ia('IASeadogCuirass', 'IASeadogBoots', 'IASeadogGauntlets', 'IASeadogTricorne'),
  snowBear: ia('IASnowBearCuirass', 'IASnowBearBoots', 'IASnowBearGauntlets', 'IASnowBearHelmet', 'IASnowBearShield'),
  trollL: ia('IATrollbaneLightCuirass', 'IATrollbaneLightBoots', 'IATrollbaneLightBracers', 'IATrollbaneLightHelmet'),
  redguardL: ia('IARedguardKnightLightCuirass', 'IARedguardKnightLightBoots', 'IARedguardKnightLightGauntlets', 'IARedguardKnightLightCoif'),
  barbarian: ia('IABarbarianCuirass', 'IABarbarianBoots', 'IABarbarianGauntlets', 'IABarbarianHelmet'),
  conan: ia('IAConanCuirass', 'IAConanBoots', 'IAConanBracers', 'IAConanCirclet'),
  primNordL: ia('IAPrimitiveNordLightCuirass', 'IAPrimitiveNordLightBoots', 'IAPrimitiveNordLightGauntlets', 'IAPrimitiveNordLightHelmet'),
  einBrigL: ia('IAEinherjarBrigandineLightCuirass', 'IAEinherjarBrigandineLightBoots', 'IAEinherjarBrigandineLightBracers', 'IAEinherjarBrigandineLightHood'),
  einBrigDark: ia('IAEinherjarBrigandineDarkCuirass', 'IAEinherjarBrigandineDarkBoots', 'IAEinherjarBrigandineDarkGauntlets', 'IAEinherjarBrigandineDarkHood'),
  warchiefL: ia('IAWarchiefLightBulwark', 'IAWarchiefLightStompers', 'IAWarchiefLightGrips', 'IAWarchiefLightBattlecrown'),
  nordMailL: ia('IANordMailLightShirt', 'IANordMailLightBoots', 'IANordMailLightBracers', 'IANordMailLightSpectacleHelmet'),
  bosmerEngraved: ia('IABosmerEngravedCuirass', 'IABosmerEngravedBoots', 'IABosmerEngravedBracers', 'IABosmerEngravedHood'),
  glacialL: ia('IAGlacialCrystalLCuirass', 'IAGlacialCrystalLBoots', 'IAGlacialCrystalLGauntlets', 'IAGlacialCrystalLHelmet', 'IAGlacialCrystalLShield'),
  crimsonArcher: ia('IACrimsonArcherCuirass', 'IACrimsonArcherBoots', 'IACrimsonArcherGloves', 'IARedguardKnightLightCoif'),
  cyrChainmail: bsh('CYRArmorChainmailCuirass', 'CYRArmorChainmailBoots', 'CYRArmorChainmailGauntlets', 'CYRArmorChainmailHelmet'),
  cyrFur1: bsh('CYRArmorFurCuirass01', 'CYRArmorFurBoots01', 'CYRArmorFurGauntlets01', 'CYRArmorFurHelmet01'),
  cyrFur2: bsh('CYRArmorFurCuirass02', 'CYRArmorFurBoots02', 'CYRArmorFurGauntlets02', 'CYRArmorFurHelmet02'),
  patchwork: bsh('CYRArmorPatchworkChainmailCuirass', 'CYRArmorPatchworkChainmailBoots', 'CYRArmorPatchworkChainmailGauntlets', 'CYRArmorPatchworkChainmailHelmet'),
  forester: ['BSA:BSKArmorImperialForesterCuirass', 'BSA:BSKArmorImperialForesterBoots', 'BSA:BSKArmorImperialForesterGauntlets', 'BSA:BSKArmorImperialMediumHelmet'],
  wornStudded: ['BSA:BSKArmorImperialWornStuddedCuirass', 'BSA:BSKArmorImperialWornLightBoots', 'BSA:BSKArmorImperialWornLightGauntlets', 'BSA:BSKArmorImperialWornLightHelmet'],
  nordicLeather: ['NLA:DAR_ArmorNordicLeatherCuirass', 'NLA:DAR_ArmorNordicLeatherBoots', 'NLA:DAR_ArmorNordicLeatherGauntlets', 'NLA:DAR_ArmorNordicLeatherHelmet'],
  helga: ['HG:_Fuse00_ArmorOutfitHelga', 'HG:_Fuse00_BootsOutfitHelga', 'HG:_Fuse00_ArmsOutfitHelga', 'NLA:DAR_ArmorNordicLeatherCirclet'],
  nLeather: noble('ArmorLeatherCuirassFur', ...vLeatherParts),
  nScaled: noble('ArmorScaledCuirassFur', 'ArmorScaledBoots', 'ArmorScaledGauntlets', 'ArmorScaledHelmet'),
  nScaledB: noble('ArmorScaledCuirassBFur', 'ArmorScaledBoots', 'ArmorScaledGauntlets', 'ArmorScaledHelmet'),
  nStudded: noble('ArmorStuddedCuirassFur', ...vLeatherParts),
  // heavy
  comChain: ['SEN:TH_ComChainMail', 'SEN:TH_ComBootsA', 'SEN:TH_ComGauntletsA', 'SS:0_Helmet_Iron'],
  comTunicMail: ['SEN:TH_ComTunicMail', 'SEN:TH_ComBootsB', 'SEN:TH_ComGauntletsA', 'SS:0_Helmet_Iron_Nasal'],
  iron1: [...sen('Iron1'), 'SEN:TH_Iron1Shield'], iron1B: ['SEN:TH_Iron1CuirassBanded', 'SEN:TH_Iron1Boots', 'SEN:TH_Iron1Gauntlets', 'SEN:TH_Iron1Helmet', 'SEN:TH_Iron1ShieldBanded'],
  iron2: [...sen('Iron2'), 'SEN:TH_Iron2Shield'], iron2B: ['SEN:TH_Iron2CuirassBanded', 'SEN:TH_Iron2Boots', 'SEN:TH_Iron2Gauntlets', 'SEN:TH_Iron2Helmet', 'SEN:TH_Iron2ShieldBanded'],
  iron3: sen('Iron3'), iron3B: ['SEN:TH_Iron3CuirassBanded', 'SEN:TH_Iron3Boots', 'SEN:TH_Iron3Gauntlets', 'SEN:TH_Iron3Helmet'],
  iron4: [...sen('Iron4'), 'SEN:TH_Iron4Shield'], iron4B: ['SEN:TH_Iron4CuirassBanded', 'SEN:TH_Iron4Boots', 'SEN:TH_Iron4Gauntlets', 'SEN:TH_Iron4Helmet'],
  steel1: sen('Steel1'), steel2: [...sen('Steel2'), 'SEN:TH_Steel2Shield'],
  steel3: ['SEN:TH_Steel3Cuirass', 'SEN:TH_Steel3Boots', 'SEN:TH_Steel3Gauntlets', 'SK:ArmorSteelHelmetA'],
  plate0: ['SEN:TH_Plate0Cuirass', 'SEN:TH_Plate0Gauntlets', 'SEN:TH_Plate1Boots', 'SEN:TH_Plate1Helmet'],
  plate1: [...sen('Plate1'), 'SEN:TH_Plate1Shield'], plate2: sen('Plate2'), plate3: sen('Plate3'),
  nord1: ['SEN:TH_Nord1Cuirass', 'SEN:TH_Nord1Boots', 'SEN:TH_Nord1Gauntlets', 'SEN:TH_Nord1Shield', 'DB:DLC2ArmorNordicHeavyHelmet'],
  nord2: ['SEN:TH_Nord2Cuirass', 'SEN:TH_Nord2Boots', 'SEN:TH_Nord2Gauntlets', 'SEN:TH_Nord2Shield', 'DB:DLC2ArmorNordicHeavyHelmet'],
  dwarven1: [...sen('Dwarven1'), 'SEN:TH_Dwarven1Shield'], dwarven2: sen('Dwarven2'),
  silverPlate: ['SEN:TH_SilverHand3Cuirass', 'SEN:TH_SilverHand2Boots', 'SEN:TH_SilverHand2Gauntlets', 'SEN:TH_SilverHand3Helmet'],
  sonsLamellar: ['SEN:TH_SonsCuirassSoldierD', 'SEN:TH_SonsBootsSoldierC', 'SEN:TH_SonsGauntletsSoldierC', 'SEN:TH_SonsHelmetSoldierE'],
  sonsHeavyLamellar: ['SEN:TH_SonsCuirassSoldierE', 'SEN:TH_SonsBootsSoldierC', 'SEN:TH_SonsGauntletsSoldierC', 'SEN:TH_SonsHelmetSoldierE'],
  sonsOfficer: ['SEN:TH_SonsCuirassOfficer', 'SEN:TH_SonsBootsOfficer', 'SEN:TH_SonsGauntletsOfficer', 'SEN:TH_SonsHelmetOfficer'],
  sonsHousecarl: ['SEN:TH_SonsCuirassHousecarl', 'SEN:TH_SonsBootsHousecarl', 'SEN:TH_SonsGauntletsHousecarl', 'SEN:TH_SonsHelmetHousecarl'],
  scLamellar: ['SS:0_SC_Armor_Lamellar_Medium', 'SS:0_Boots_Lamellar_Heavy', 'SS:0_Gauntlets_Lamellar_Heavy', 'SS:0_Helmet_Iron'],
  vIron: sk('ArmorIronCuirass', 'ArmorIronBoots', 'ArmorIronGauntlets', 'ArmorIronHelmet', 'ArmorIronShield'),
  vIronBanded: sk('ArmorIronBandedCuirass', 'ArmorIronBoots', 'ArmorIronGauntlets', 'ArmorIronHelmet', 'ArmorIronBandedShield'),
  vSteelA: sk('ArmorSteelCuirassA', 'ArmorSteelBootsA', 'ArmorSteelGauntletsA', 'ArmorSteelHelmetA', 'ArmorSteelShield'),
  vSteelB: sk('ArmorSteelCuirassB', 'ArmorSteelBootsB', 'ArmorSteelGauntletsB', 'ArmorSteelHelmetB'),
  vSteelPlate: sk('ArmorSteelPlateCuirass', 'ArmorSteelPlateBoots', 'ArmorSteelPlateGauntlets', 'ArmorSteelPlateHelmet'),
  vDwarven: sk('ArmorDwarvenCuirass', 'ArmorDwarvenBoots', 'ArmorDwarvenGauntlets', 'ArmorDwarvenHelmet', 'ArmorDwarvenShield'),
  vOrcish: sk('ArmorOrcishCuirass', 'ArmorOrcishBoots', 'ArmorOrcishGauntlets', 'ArmorOrcishHelmet', 'ArmorOrcishShield'),
  trollH: ia('IATrollbaneHeavyCuirass', 'IATrollbaneHeavyBoots', 'IATrollbaneHeavyGauntlets', 'IATrollbaneHeavyHelmet'),
  witchplate: ia('IAWitchplateCuirass', 'IAWitchplateBoots', 'IAWitchplateGauntlets', 'IAWitchplateHood'),
  stormlord: ia('IAStormlordCuirass', 'IAStormlordBoots', 'IAStormlordGauntlets', 'IAStormlordHelmet'),
  heroicImp: ia('IAHeroicImperialCuirass', 'IAHeroicImperialBoots', 'IAHeroicImperialBracers', 'IAHeroicImperialHelmet'),
  heroicEast: ia('IAHeroicStormcloakCuirass', 'IAHeroicStormcloakBoots', 'IAHeroicStormcloakGauntlets', 'IAHeroicStormcloakHelmet'),
  hedgeKnight: ia('IAHedgeKnightCuirass', 'IAHedgeKnightBoots', 'IAHedgeKnightGauntlets', 'IAHedgeKnightHelmet'),
  redguardH: ia('IARedguardKnightHeavyCuirass', 'IARedguardKnightHeavyBoots', 'IARedguardKnightHeavyGauntlets', 'IARedguardKnightHeavyCoif'),
  primNordH: ia('IAPrimitiveNordHeavyCuirass', 'IAPrimitiveNordHeavyBoots', 'IAPrimitiveNordHeavyGauntlets', 'IAPrimitiveNordHeavyHelmet'),
  einPlateL: ia('IAEinherjarPlateLightCuirass', 'IAEinherjarPlateLightBoots', 'IAEinherjarPlateLightGauntlets', 'IAEinherjarPlateLightHood'),
  einPlateDark: ia('IAEinherjarPlateDarkCuirass', 'IAEinherjarPlateDarkBoots', 'IAEinherjarPlateDarkGauntlets', 'IAEinherjarPlateDarkHood'),
  warchiefH: ia('IAWarchiefHeavyBulwark', 'IAWarchiefHeavyStompers', 'IAWarchiefHeavyGrips', 'IAWarchiefHeavyBattlecrown'),
  vanguard: ia('IAVanguardPlateCuirass', 'IAVanguardPlateBoots', 'IAVanguardPlateGauntlets', 'IAVanguardPlateHelmet'),
  nordMailH: ia('IANordMailHeavyHauberk', 'IANordMailHeavyBoots', 'IANordMailHeavyBracers', 'IANordMailHeavySpectacleHelmet'),
  falkreathIA: ia('IAFalkreathCuirass', 'IAFalkreathBoots', 'IAFalkreathGauntlets', 'IAFalkreathHelmet', 'IAFalkreathShield'),
  spellRunic: ia('IASpellbinderRunicCuirass', 'IASpellbinderRunicBoots', 'IASpellbinderRunicGauntlets', 'IASpellbinderRunicHelmet'),
  spellCrimson: ia('IASpellbinderCrimsonCuirass', 'IASpellbinderCrimsonBoots', 'IASpellbinderCrimsonGauntlets', 'IASpellbinderCrimsonHelmet'),
  glacialH: ia('IAGlacialCrystalHCuirass', 'IAGlacialCrystalHBoots', 'IAGlacialCrystalHGauntlets', 'IAGlacialCrystalHHelmet', 'IAGlacialCrystalHShield'),
  ironHide: ['IA:IABrigandIronHide', 'SK:ArmorIronBoots', 'SK:ArmorIronGauntlets', 'SS:0_Helmet_Iron_Nasal'],
  dwemerScrap: ['IA:IABrigandDwemerScrap', 'SEN:TH_Dwarven2Boots', 'SEN:TH_Dwarven2Gauntlets', 'SEN:TH_Dwarven2Helmet'],
  cyrIron: bsh('CYRArmorIronCuirass', 'CYRArmorIronBoots', 'CYRArmorIronGauntlets', 'CYRArmorIronHelmet', 'CYRArmorIronShield'),
  cyrIronHeavy: bsh('CYRArmorIronHeavyCuirass', 'CYRArmorIronBoots', 'CYRArmorIronGauntlets', 'CYRArmorIronHelmet'),
  cyrSteelA: bsh('CYRArmorSteelCuirassA', 'CYRArmorSteelBoots', 'CYRArmorSteelGauntlets', 'CYRArmorSteelHelmet', 'CYRArmorSteelShield'),
  cyrSteelB: bsh('CYRArmorSteelCuirassB', 'CYRArmorSteelPlateBoots', 'CYRArmorSteelGauntlets', 'CYRArmorSteelHelmet'),
  cyrSteelC: bsh('CYRArmorSteelCuirassC', 'CYRArmorSteelPlateBoots', 'CYRArmorSteelGauntlets', 'CYRArmorSteelHelmet', 'CYRArmorSteelShield'),
  legate: ['HL:ArmorLegateCuirass', 'HL:ArmorLegateBoots', 'HL:ArmorLegateGauntlets', 'HL:ArmorLegateHelmet'],
  nIron: noble('ArmorIronCuirassFur', 'ArmorIronBoots', 'ArmorIronGauntlets', 'ArmorIronHelmet'),
  nIronBanded: noble('ArmorIronBandedCuirassFur', 'ArmorIronBoots', 'ArmorIronGauntlets', 'ArmorIronHelmet', 'ArmorIronBandedShield'),
  nSteelA: noble('ArmorSteelCuirassAFur', 'ArmorSteelBootsA', 'ArmorSteelGauntletsA', 'ArmorSteelHelmetA'),
  nSteelB: noble('ArmorSteelCuirassBFur', 'ArmorSteelBootsB', 'ArmorSteelGauntletsB', 'ArmorSteelHelmetB'),
  nSteelPlate: noble('ArmorSteelPlateCuirassFur', 'ArmorSteelPlateBoots', 'ArmorSteelPlateGauntlets', 'ArmorSteelPlateHelmet'),
  nOrcish: noble('ArmorOrcishCuirassFur', 'ArmorOrcishBoots', 'ArmorOrcishGauntlets', 'ArmorOrcishHelmet'),
  nNordic: ['NA:DLC2ArmorNordicHeavyCuirassFur', 'DB:DLC2ArmorNordicHeavyBoots', 'DB:DLC2ArmorNordicHeavyGauntlets', 'DB:DLC2ArmorNordicHeavyHelmet', 'DB:DLC2ArmorNordicShield'],
  nImperial: ['NA:ArmorImperialGeneralCuirassFur', 'HL:GeneralTulliusBoots', 'HL:GeneralTulliusGauntlets', 'HL:GeneralTulliusHelmet'],
  nWolf: noble('ArmorCompanionsCuirassFur', 'ArmorCompanionsBoots', 'ArmorCompanionsGauntlets', 'ArmorCompanionsHelmet')
};

/**
 * One hold. g: Sentinel City Guards pieces (guards), s: Sons of Skyrim pieces
 * (veterans), c: Cloaks.esp edids. `ranks` gives every other armored rank a
 * [light, heavy] pair of set names from S; `court` the clothes ranks.
 */
const HOLDS = {
  whiterun: {
    g: { L: ['TH_WhiterunCuirass', 'TH_WhiterunHelmet'], H: ['TH_WhiterunCuirassHeavy', 'TH_WhiterunHelmetHeavy', 'TH_WhiterunBootsHeavy', 'TH_WhiterunGauntletsHeavy'], lShield: 'TH_WhiterunShield', hShield: 'TH_WhiterunShieldHeavy', cloak: 'TH_WhiterunCloak' },
    s: { L: ['0_Whiterun_Armor_Light', '0_Whiterun_Helmet_Light'], H: ['0_Whiterun_Armor_Heavy', '0_Whiterun_Helmet_Heavy', '0_Whiterun_Boots_Heavy', '0_Whiterun_Gauntlets_Heavy'], lShield: '0_Whiterun_Shield_Light', hShield: '0_Whiterun_Shield', cloak: '0_Whiterun_Cloak', lHelm: '0_Whiterun_Helmet_Light', hHelm: '0_Whiterun_Helmet_Medium' },
    c: { hide: 'CloakWhiterun', linen: 'CloakWhiterunLinen', cape: 'CloakShortWhiterun' },
    // Plains steel and gold; the Companions' city.
    ranks: {
      recruit: ['WR', 'vIron'], sergeant: ['scaled1', 'vSteelA'], quartermaster: ['vStudded', 'vSteelB'],
      captain: ['nScaled', 'nSteelA'], commander: ['einBrigL', 'plate3'], sworn_sword: ['nScaledB', 'vSteelPlate'], housecarl: ['warchiefL', 'nWolf']
    },
    court: {
      citizen: ['CCE:1daemCCEE_1_2'],
      court_mage: ['BSA:CYRClothesMageRobesTier1TanLongScarf', 'SK:ClothesFineBoots01'],
      thane: ['SK:ClothesRadiantRaimentFineClothes01', 'SK:ClothesFineBoots01'],
      steward: ['SK:ClothesFineClothes02', 'SK:ClothesFineBoots02'],
      jarl: ['WAC:ClothesJarl02_Whiterun', 'SK:ClothesJarlShoes', 'SK:ClothesJarlGloves']
    },
    extra: { captain: { H: ['!CG:TH_WhiterunHelmetCeremonial', '!CG:TH_WhiterunCloakCeremonial'] } },
    signature: ['BlockRunner']
  },
  solitude: {
    g: { L: ['TH_SolitudeCuirass', 'TH_SolitudeHelmet', 'TH_SolitudeBoots', 'TH_SolitudeGauntlets'], H: ['TH_SolitudeCuirassHeavy', 'TH_SolitudeHelmetHeavy', 'TH_SolitudeBootsHeavy', 'TH_SolitudeGauntletsHeavy'], hShield: 'TH_SolitudeShield', cloak: 'TH_SolitudeCloak' },
    s: { L: ['0_Solitude_Armor_Light', '0_Solitude_Helmet_Light', '0_Solitude_Boots_Light', '0_Solitude_Gauntlets_Light'], H: ['0_Solitude_Armor_Heavy', '0_Solitude_Helmet_Heavy', '0_Solitude_Boots_Heavy', '0_Solitude_Gauntlets_Heavy'], hShield: '0_Solitude_Shield', cloak: '0_Solitude_Cloak', lHelm: '0_Solitude_Helmet_Light', hHelm: '0_Solitude_Helmet_Heavy' },
    c: { hide: 'CloakSolitude', linen: 'CloakSolitudeLinen', cape: 'CloakShortSolitude' },
    // Imperial red and black: Colovian steel, Penitus, the Legate's plate.
    ranks: {
      recruit: ['SO', 'cyrIron'], sergeant: ['wornStudded', 'cyrSteelA'], quartermaster: ['forester', 'cyrSteelB'],
      captain: ['vPenitus', 'heroicImp'], commander: ['crimsonArcher', 'legate'], sworn_sword: ['cyrChainmail', 'vanguard'], housecarl: ['einBrigDark', 'nImperial']
    },
    court: {
      citizen: ['CCE:1daemCCEE_1_3'],
      court_mage: ['BSA:CYRClothesMageRobesTier1RedLongScarf', 'SK:ClothesFineBoots02'],
      thane: ['BSA:CYRClothesColovianNobleBlue', 'SK:ClothesFineBoots01'],
      steward: ['SK:ClothesJarl_var2', 'SK:ClothesJarlShoes02'],
      jarl: ['WAC:ClothesJarl_wSleeves', 'SK:ClothesJarlShoes', 'SK:ClothesJarlGloves']
    },
    signature: ['Persuasion']
  },
  windhelm: {
    g: { L: ['TH_WindhelmCuirass', 'TH_WindhelmHelmet', 'SEN:TH_SonsBootsSoldierA', 'SEN:TH_SonsGauntletsSoldierA'], H: ['TH_WindhelmCuirassHeavy', 'TH_WindhelmHelmetClosed', 'SEN:TH_SonsBootsSoldierB', 'SEN:TH_SonsGauntletsSoldierB'], lShield: 'TH_WindhelmShield2', hShield: 'TH_WindhelmShield1', cloak: 'TH_WindhelmCloak', hCloak: 'TH_WindhelmCloakP' },
    s: { L: ['0_Windhelm_Armor_Light', '0_Windhelm_Helmet_Ligth'], H: ['0_Windhelm_Armor_Heavy', '0_Windhelm_Helmet'], lShield: '0_SC_Shield_Light_1', hShield: '0_Windhelm_Shield_1', cloak: '0_Windhelm_Cloak', lHelm: '0_Windhelm_Helmet_Ligth', hHelm: '0_Windhelm_Helmet' },
    c: { hide: 'CloakStormcloak', linen: 'CloakStormcloakLinen', cape: 'CloakShortStormcloak' },
    // Stormcloak blue, bear pelts, old Nord lamellar.
    ranks: {
      recruit: ['WI', 'vIronBanded'], sergeant: ['sonsBraided', 'sonsLamellar'], quartermaster: ['leather1', 'scLamellar'],
      captain: ['vStormBear', 'sonsOfficer'], commander: ['vStormSleeves', 'heroicEast'], sworn_sword: ['sonsHide', 'sonsHeavyLamellar'], housecarl: ['snowBear', 'sonsHousecarl']
    },
    court: {
      citizen: ['CCE:1daemCCEE_1_4'],
      court_mage: ['BSA:CYRClothesMageRobesTier1BlueLongScarf', 'SK:ClothesFineBoots02'],
      thane: ['NTA:NordTribalArmorBlue', 'NTA:NordTribalLoweredHoodBlue', 'NTA:NordTribalBoots', 'NTA:NordTribalGloves'],
      steward: ['SK:ClothesMerchantClothes', 'SK:ClothesMerchantBoots'],
      jarl: ['SK:ClothesJarl02', 'SK:ClothesJarlShoes02', 'SK:ClothesJarlGloves02']
    },
    extra: { commander: { H: ['!SS:0_Officer_Cloak'] } },
    signature: ['Intimidation']
  },
  riften: {
    g: { L: ['TH_RiftenCuirass', 'TH_RiftenHelmet'], H: ['TH_RiftenCuirassHeavy', 'TH_RiftenHelmetHeavy', 'TH_RiftenBoots', 'TH_RiftenGauntlets'], hShield: 'TH_RiftenShield', cloak: 'TH_RiftenCloak' },
    s: { L: ['0_Riften_Armor_Light', 'SS:0_Helmet_Iron_Nasal'], H: ['0_Riften_Armor_Heavy', '0_Riften_Helmet_Heavy', '0_Riften_Boots', '0_Riften_Gauntlets'], hShield: '0_Riften_Shield', cloak: '0_Riften_Cloak', lHelm: null, hHelm: '0_Riften_Helmet' },
    c: { hide: 'CloakRiften', linen: 'CloakRiftenLinen', cape: 'CloakShortRiften' },
    // Rift browns and purples: rugged leathers, sellswords, hedge knights.
    ranks: {
      recruit: ['RI', 'iron2'], sergeant: ['vagLeather', 'steel2'], quartermaster: ['mercenary', 'ironHide'],
      captain: ['vagDusk', 'hedgeKnight'], commander: ['highwayman', 'nIronBanded'], sworn_sword: ['scaled2', 'einPlateDark'], housecarl: ['vagCrimson', 'nSteelB']
    },
    court: {
      citizen: ['CCE:1daemCCEE_2_1'],
      court_mage: ['BSA:CYRClothesMageRobesTier1BlackLongScarf', 'SK:ClothesFineBoots02'],
      thane: ['BSA:CYRClothesColovianNoblePurple', 'SK:ClothesFineBoots01'],
      steward: ['SK:ClothesMerchantClothesVariant', 'SK:ClothesMerchantBoots'],
      jarl: ['WAC:ClothesJarl02_Riften', 'SK:ClothesJarlShoes03', 'SK:ClothesJarlGloves02']
    },
    signature: ['Bribery']
  },
  markarth: {
    g: { L: ['TH_MarkarthCuirass', 'TH_MarkarthHelmet', 'TH_MarkarthBoots', 'TH_MarkarthGauntlets'], H: ['TH_MarkarthCuirassHeavy', 'TH_MarkarthHelmetHeavy', 'TH_MarkarthBootsHeavy', 'TH_MarkarthGauntletsHeavy'], hShield: 'TH_MarkarthShield', cloak: 'TH_MarkarthCloak' },
    s: { L: ['0_Markarth_Armor_Light', '0_Markarth_Helmet_Light', '0_Markarth_Boots_Light', '0_Markarth_Gauntlets_Light'], H: ['0_Markarth_Armor_Heavy', '0_Markarth_Helmet_Heavy', '0_Markarth_Boots_Heavy', '0_Markarth_Gauntlets_Heavy'], hShield: '0_Markarth_Shield', cloak: '0_Markarth_Cloak', lHelm: '0_Markarth_Helmet_Light', hHelm: '0_Markarth_Helmet_Heavy' },
    c: { hide: 'CloakMarkarth', linen: 'CloakMarkarthLinen', cape: 'CloakShortMarkarth' },
    // The Reach: Dwemer bronze, silver, hill-tribe hides.
    ranks: {
      recruit: ['MA', 'comChain'], sergeant: ['barbarian', 'dwarven1'], quartermaster: ['leather2', 'dwemerScrap'],
      captain: ['redguardL', 'dwarven2'], commander: ['silverGambeson', 'redguardH'], sworn_sword: ['orcHide', 'vDwarven'], housecarl: ['conan', 'nOrcish']
    },
    court: {
      citizen: ['CCE:1daemCCEE_2_3'],
      court_mage: ['WAC:TemplateClothesRobesMageSchConjuration_CCF', 'SK:ClothesFineBoots02'],
      thane: ['SK:ClothesJarl03_var1', 'SK:ClothesJarlShoes03'],
      steward: ['SK:ClothesJarl03', 'SK:ClothesJarlShoes02'],
      jarl: ['WAC:ClothesJarl02_Markarth', 'SK:ClothesJarlShoes', 'SK:ClothesJarlGloves']
    },
    signature: ['DeflectArrows']
  },
  falkreath: {
    g: { L: ['TH_FalkreathCuirass', 'TH_FalkreathHelmet', 'TH_FalkreathBoots', 'TH_FalkreathGauntlets'], H: ['TH_FalkreathCuirassHeavy', 'TH_FalkreathHelmetHeavy'], lShield: 'TH_FalkreathShield', hShield: 'TH_FalkreathShieldHeavy', cloak: 'TH_FalkreathCloak' },
    s: { L: ['0_Falkreath_Armor', '0_Falkreath_Helmet', '0_Falkreath_Boots', '0_Falkreath_Gauntlets'], H: ['IA:IAPrimitiveNordHeavyCuirass', 'IA:IAPrimitiveNordHeavyBoots', 'IA:IAPrimitiveNordHeavyGauntlets', 'IA:IAPrimitiveNordHeavyHelmet'], lShield: '0_Falkreath_Shield', cloak: '0_Falkreath_Cloak', lHelm: '0_Falkreath_Helmet_Light', hHelm: null },
    c: { hide: 'CloakFalkreath', linen: 'CloakFalkreathLinen', cape: 'CloakShortFalkreath' },
    // Forest green: hunters, rangers, carved Nordic heirlooms.
    ranks: {
      recruit: ['FA', 'iron4'], sergeant: ['hunter', 'warchiefH'], quartermaster: ['ranger', 'iron1B'],
      captain: ['nordicLeather', 'falkreathIA'], commander: ['bosmerEngraved', 'nord2'], sworn_sword: ['cyrFur1', 'cyrSteelC'], housecarl: ['bosmerSEN', 'stormlord']
    },
    court: {
      citizen: ['CCE:1daemCCEE_2_4'],
      court_mage: ['BSA:CYRClothesMageRobesTier1GreenLongScarf', 'SK:ClothesFineBoots02'],
      thane: ['BSH:CYRClothesColovianFineGreen', 'SK:ClothesFineBoots01'],
      steward: ['BSA:CYRClothesColovianMerchantGreen', 'SK:ClothesMerchantBoots'],
      jarl: ['BSA:CYRClothesColovianNobleGreen', 'SK:ClothesJarlShoes02', 'SK:ClothesJarlGloves']
    },
    signature: ['LightFoot']
  },
  morthal: {
    g: { L: ['TH_MorthalCuirass', 'TH_MorthalHelmet', 'TH_MorthalBoots', 'TH_MorthalGauntlets'], H: ['TH_MorthalCuirassHeavy', 'TH_MorthalHelmetHeavy'], hShield: 'TH_MorthalShield', cloak: 'TH_MorthalCloak' },
    s: { L: ['0_Morthal_Armor', '0_Morthal_Helmet', '0_Morthal_Boots', '0_Morthal_Gauntlets'], H: ['SK:ArmorIronBandedCuirass', 'SK:ArmorIronBoots', 'SK:ArmorIronGauntlets', '0_Morthal_Helmet_Heavy'], lShield: '0_Morthal_Shield', cloak: '0_Morthal_Cloak', lHelm: '0_Morthal_Helmet', hHelm: '0_Morthal_Helmet_Heavy' },
    c: { hide: 'CloakHjaalmarch', linen: 'CloakHjaalmarchLinen', cape: 'CloakShortHjaalmarch' },
    // Swamp grey-green: rogue hides, wrought iron, witchplate.
    ranks: {
      recruit: ['MO', 'comTunicMail'], sergeant: ['hide2', 'iron4B'], quartermaster: ['patchwork', 'iron2B'],
      captain: ['nLeather', 'witchplate'], commander: ['fur1B', 'plate2'], sworn_sword: ['primNordL', 'nIron'], housecarl: ['hide1', 'einPlateL']
    },
    court: {
      citizen: ['CCE:1daemCCEE_3_1'],
      court_mage: ['BSA:CYRClothesMageRobesTier3Green', 'SK:ClothesFineBoots02'],
      thane: ['NTA:NordTribalArmorGreen', 'NTA:NordTribalLoweredHoodGreen', 'NTA:NordTribalBoots', 'NTA:NordTribalGloves'],
      steward: ['BSA:CYRClothesColovianMerchantBrown', 'SK:ClothesMerchantBoots'],
      jarl: ['SK:ClothesFineClothes01', 'SK:ClothesFineBoots01', 'SK:ClothesJarlGloves02']
    },
    signature: ['MuffledMovement']
  },
  dawnstar: {
    g: { L: ['TH_DawnstarCuirass', 'TH_DawnstarHelmet', 'TH_DawnstarBoots', 'TH_DawnstarGauntlets'], H: ['TH_DawnstarCuirassHeavy', 'TH_DawnstarHelmetHeavy', 'TH_DawnstarBootsHeavy', 'TH_DawnstarGauntletsHeavy'], hShield: 'TH_DawnstarShield', cloak: 'TH_DawnstarCloak' },
    s: { L: ['0_Dawnstar_Armor_Light', '0_Dawnstar_Helmet_Light', '0_Dawnstar_Boots_Leather', '0_Dawnstar_Gauntlets_Leather'], H: ['0_Dawnstar_Armor_Heavy', '0_Dawnstar_Helmet_Heavy', '0_Dawnstar_Boots_Iron', '0_Dawnstar_Gauntlets_Iron'], hShield: '0_Dawnstar_Shield', cloak: '0_Dawnstar_Cloak', lHelm: '0_Dawnstar_Helmet_Light', hHelm: '0_Dawnstar_Helmet_Heavy' },
    c: { hide: 'CloakDawnstar', linen: 'CloakDawnstarLinen', cape: 'CloakShortDawnstar' },
    // The Pale: sea-grey furs, sailors and miners, northern steel.
    ranks: {
      recruit: ['DA', 'cyrIronHeavy'], sergeant: ['fur1', 'steel1'], quartermaster: ['seadog', 'steel3'],
      captain: ['scaled1A', 'plate1'], commander: ['cyrFur2', 'nNordic'], sworn_sword: ['fur1A', 'nord1'], housecarl: ['nStudded', 'nSteelPlate']
    },
    court: {
      citizen: ['CCE:1daemCCEE_3_2'],
      court_mage: ['BSA:CYRClothesMageRobesTier3Blue', 'SK:ClothesFineBoots02'],
      thane: ['BSH:CYRClothesColovianFineBlue', 'SK:ClothesFineBoots01'],
      steward: ['BSH:CYRClothesColovianCraftsmanGray', 'SK:ClothesMerchantBoots'],
      jarl: ['SK:ClothesJarl03_var1', 'SK:ClothesJarlShoes', 'SK:ClothesJarlGloves02']
    },
    signature: ['ElementalProtection']
  },
  winterhold: {
    g: { L: ['TH_WinterholdCuirass', 'TH_WinterholdHelmet'], H: ['SEN:TH_Iron1CuirassBanded', 'SEN:TH_Iron1Boots', 'SEN:TH_Iron1Gauntlets', 'SS:0_Winterhold_Helmet'], hShield: 'TH_WinterholdShield', cloak: 'TH_WinterholdCloak' },
    s: { L: ['0_Winterhold_Armor', 'SS:0_Helmet_Hide', 'SS:0_Boots_Nord_Hide', 'SS:0_Gauntlets_Nord_Hide'], H: ['IA:IANordMailHeavyHauberk', 'IA:IANordMailHeavyBoots', 'IA:IANordMailHeavyBracers', '0_Winterhold_Helmet'], hShield: '0_Winterhold_Shield', cloak: '0_Winterhold_Cloak', lHelm: null, hHelm: '0_Winterhold_Helmet' },
    c: { hide: 'CloakWinterhold', linen: 'CloakWinterholdLinen', cape: 'CloakShortWinterhold' },
    // Frost and rune: troll-hunters, runic iron, spellbound and crystal plate.
    ranks: {
      recruit: ['WH', 'iron3'], sergeant: ['nordMailL', 'iron3B'], quartermaster: ['fur2', 'iron1'],
      captain: ['helga', 'spellRunic'], commander: ['trollL', 'trollH'], sworn_sword: ['glacialL', 'glacialH'], housecarl: ['nLeather', 'plate0']
    },
    court: {
      citizen: ['CCE:1daemCCEE_3_4'],
      court_mage: ['SK:TemplateClothesRobesMageExpert', 'WAC:TemplateClothesRobesMageExpertHood_CCF', 'WAC:TemplateClothesRobesMageExpertBoots_CCF', '!CL:CloakShortCollege'],
      thane: ['SK:ClothesFineClothes01Variant', 'SK:ClothesFineBoots01'],
      steward: ['SK:ClothesFineClothes02Variant', 'SK:ClothesFineBoots02'],
      jarl: ['NTA:NordTribalArmorBlack', 'NTA:NordTribalLoweredHoodBlack', 'NTA:NordTribalBoots', 'NTA:NordTribalGloves']
    },
    signature: ['MagicResistance30']
  }
};

/** Light recruit kit: the hold's old guard armor. */
const RECRUIT_LIGHT = {
  WR: vGuard('Whiterun', 'Whiterun'), SO: vGuard('Solitude', 'Haafingar'), WI: S.vStormcloak,
  RI: vGuard('Riften', 'Rift'), MA: vGuard('Markarth', 'Reach'), FA: vGuard('Falkreath', 'Falkreath'),
  MO: vGuard('Hjaalmarch', 'Hjaalmarch'), DA: vGuard('ThePale', 'Pale'), WH: vGuard('Winterhold', 'Winterhold')
};

/** 'TH_X' → 'CG:TH_X' unless it already names a plugin. */
const q = (p, e) => (e.includes(':') ? e : `${p}:${e}`);
const u = (item) => `!${item}`;
const setOf = (name) => {
  const set = RECRUIT_LIGHT[name] || S[name];
  if (!set) throw new Error(`rank-kits.src: no armor set "${name}"`);
  return set;
};

function holdKits(h) {
  const g = (e) => q('CG', e);
  const s = (e) => q('SS', e);
  const cl = (e) => `CL:${e}`;
  const cape = u(cl(h.c.cape));
  const guardCloak = u(g(h.g.cloak));
  const sonsCloak = u(s(h.s.cloak));
  const linen = u(cl(h.c.linen));
  const LEATHER_FEET = ['SS:0_Boots_Leather', 'SS:0_Gauntlets_Leather'];
  const HEAVY_FEET = ['SS:0_Boots_Lamellar_Heavy', 'SS:0_Gauntlets_Lamellar_Heavy'];
  const lShield = h.g.lShield ? g(h.g.lShield) : 'SEN:TH_Leather2Shield';
  // Which cloak marks each armored rank: hide for recruits, the guard cloak
  // for sergeants, linen for the quartermaster, the hold's cape from captain up.
  const mark = { recruit: u(cl(h.c.hide)), sergeant: guardCloak, quartermaster: linen };
  const kits = {
    citizen: { clothes: [...h.court.citizen, linen] },
    guard: {
      L: [u(g(h.g.L[0])), u(g(h.g.L[1])), ...(h.g.L.length > 2 ? h.g.L.slice(2).map(g) : LEATHER_FEET), lShield, guardCloak],
      H: [u(g(h.g.H[0])), u(g(h.g.H[1])), ...(h.g.H.length > 2 ? h.g.H.slice(2).map(g) : HEAVY_FEET), g(h.g.hShield), u(g(h.g.hCloak || h.g.cloak))]
    },
    veteran_guard: {
      L: [u(s(h.s.L[0])), ...h.s.L.slice(1).map(s), ...(h.s.L.length > 2 ? [] : LEATHER_FEET), h.s.lShield ? s(h.s.lShield) : 'SEN:TH_Leather2Shield', sonsCloak],
      H: [h.s.H[0].includes(':') ? h.s.H[0] : u(s(h.s.H[0])), ...h.s.H.slice(1).map(s), ...(h.s.H.length > 2 ? [] : HEAVY_FEET), h.s.hShield ? s(h.s.hShield) : g(h.g.hShield), sonsCloak]
    },
    court_mage: { clothes: [...h.court.court_mage, ...(h.court.court_mage.some((x) => /Cloak/.test(x)) ? [] : [cape])] },
    thane: { clothes: [...h.court.thane, cape] },
    steward: { clothes: [...h.court.steward, linen] },
    jarl: { clothes: [...h.court.jarl, cape] }
  };
  for (const [rank, [light, heavy]] of Object.entries(h.ranks)) {
    const cloak = mark[rank] || cape;
    kits[rank] = { L: [...setOf(light), cloak], H: [...setOf(heavy), cloak] };
  }
  for (const [rank, more] of Object.entries(h.extra || {})) {
    for (const [style, items] of Object.entries(more)) {
      // A ceremonial helmet or an officer's cloak replaces the set's own.
      const replaces = (x) => (items.some((i) => /Helmet/.test(i)) && /Helm|Hood|Coif/.test(x)) || (items.some((i) => /Cloak/.test(i)) && /Cloak/.test(x));
      kits[rank][style] = [...kits[rank][style].filter((x) => !replaces(x)), ...items];
    }
  }
  return kits;
}

const withPerks = (kits, perks) => Object.fromEntries(Object.entries(kits).map(([k, v]) => {
  const p = perks[k];
  return [k, p ? { ...v, track: p[0], perks: p[1] } : v];
}));

const stones = {};
for (const [id, h] of Object.entries(HOLDS)) {
  stones[id] = { ranks: withPerks(holdKits(h), HOLD_PERKS), signature: { from: 'guard', perks: h.signature } };
}

// ── Solstheim ────────────────────────────────────────────────────────────────
const trib = (weight, color, cloak) => [`IA:IATribunal${weight}Robe${color}${weight === 'Unarmored' ? '' : cloak ? 'Cloak' : 'NoCloak'}`, `IA:IATribunal${weight}Hood${color}`, `IA:IATribunal${weight}Boots${color}`, `IA:IATribunal${weight}Gloves${color}`];
stones.raven_rock = {
  ranks: withPerks({
    citizen: { clothes: ['CL:CloakBrown'] },
    recruit: { L: ['SEN:TH_ComTunicPadded', 'SEN:TH_ComBoots', 'SEN:TH_ComGauntlets', 'BSM:BSMChitinHelmet'], H: ['DB:DLC2ArmorBonemoldCuirassVariant02', 'DB:DLC2ArmorBonemoldBoots', 'DB:DLC2ArmorBonemoldGauntlets'] },
    guard: {
      L: ['DB:DLC2ArmorChitinLightCuirass', 'DB:DLC2ArmorChitinLightBoots', 'DB:DLC2ArmorChitinLightGauntlets', 'DB:DLC2ArmorChitinLightHelmet', 'DB:DLC2ArmorChitinShield', '!CL:CloakCrimson'],
      H: ['!DB:DLC2ArmorBonemoldCuirassGuard', 'DB:DLC2ArmorBonemoldHelmet', 'DB:DLC2ArmorBonemoldBoots', 'DB:DLC2ArmorBonemoldGauntlets', 'DB:DLC2ArmorBonemoldShield', '!CL:CloakCrimson']
    },
    veteran_guard: {
      L: ['IA:IABoiledChitinLCuirass', 'IA:IABoiledChitinLBoots', 'IA:IABoiledChitinLGauntlets', 'IA:IABoiledChitinLHelmet', 'IA:IABoiledChitinLShield', '!CL:CloakCrimson'],
      H: ['DB:DLC2ArmorBonemoldCuirassVariant01', 'DB:DLC2ArmorBonemoldHelmet', 'DB:DLC2ArmorBonemoldBoots', 'DB:DLC2ArmorBonemoldGauntlets', 'DB:DLC2ArmorBonemoldShield', '!CL:CloakCrimson']
    },
    sergeant: {
      L: ['DB:DLC2MoragTongCuirass', 'DB:DLC2MoragTongBoots', 'DB:DLC2MoragTongGauntlets', 'BSM:BSMChitinHelmet', '!CL:CloakCrimsonLinen'],
      H: ['DB:DLC2ArmorBonemoldImprovedCuirass', 'DB:DLC2ArmorBonemoldImprovedHelmet', 'DB:DLC2ArmorBonemoldImprovedBoots', 'DB:DLC2ArmorBonemoldImprovedGauntlets', 'DB:DLC2ArmorBonemoldImprovedShield', '!CL:CloakCrimsonLinen']
    },
    quartermaster: { L: [...trib('Light', 'Green', false), 'CL:CloakBrownLinen'], H: ['SEN:TH_ComTunicMail', 'DB:DLC2ArmorBonemoldBoots', 'DB:DLC2ArmorBonemoldGauntlets', 'CL:CloakBrownLinen'] },
    court_mage: { clothes: trib('Unarmored', 'Red', false) },
    captain: { L: [...trib('Light', 'Red', true)], H: ['DB:DLC2ArmorChitinHeavyCuirass', 'DB:DLC2ArmorChitinHeavyHelmet', 'DB:DLC2ArmorChitinHeavyBoots', 'DB:DLC2ArmorChitinHeavyGauntlets', '!CL:CloakCrimsonLinen'] },
    commander: { L: [...trib('Light', 'Black', true)], H: ['IA:IABoiledChitinHCuirass', 'IA:IABoiledChitinHHelmet', 'IA:IABoiledChitinHBoots', 'IA:IABoiledChitinHGauntlets', 'IA:IABoiledChitinHShield', '!CL:CloakCrimsonLinen'] },
    thane: { clothes: ['DB:DLC2ClothesFineClothes02', '!CL:CloakCrimsonLinen'] },
    sworn_sword: { L: [...trib('Light', 'White', true)], H: [...trib('Heavy', 'Red', true)] },
    housecarl: { L: [...trib('Light', 'Blue', true)], H: [...trib('Heavy', 'Black', true)] },
    steward: { clothes: trib('Unarmored', 'White', false) },
    jarl: { clothes: [...trib('Unarmored', 'Black', false), '!CL:CloakCrimsonLinen'] }
  }, HOLD_PERKS),
  signature: { from: 'guard', perks: ['Haggling00'] }
};

stones.skaal_village = {
  ranks: withPerks({
    citizen: { clothes: ['DB:DLC2SkaalVillagerOutfit', 'DB:DLC2ClothesSkaalBoots'] },
    recruit: { L: ['SEN:TH_Fur2Cuirass', 'SEN:TH_Fur2Boots', 'SEN:TH_Fur2Gauntlets', 'SEN:TH_Fur2Helmet'], H: ['SEN:TH_Iron1Cuirass', 'SEN:TH_Iron1Boots', 'SEN:TH_Iron1Gauntlets', 'SEN:TH_Iron1Helmet'] },
    guard: { L: ['SEN:TH_Fur1Cuirass', 'SEN:TH_Fur1Boots', 'SEN:TH_Fur1Gauntlets', 'SEN:TH_Fur1Helmet', 'SEN:TH_Fur1Shield'], H: ['SEN:TH_Iron2Cuirass', 'SEN:TH_Iron2Boots', 'SEN:TH_Iron2Gauntlets', 'SEN:TH_Iron2Helmet', 'SEN:TH_Iron2Shield'] },
    veteran_guard: { L: ['SEN:TH_Hide1Cuirass', 'SEN:TH_Hide1Boots', 'SEN:TH_Hide1Gauntlets', 'SEN:TH_Hide1Helmet'], H: ['SEN:TH_Iron2CuirassBanded', 'SEN:TH_Iron2Boots', 'SEN:TH_Iron2Gauntlets', 'SEN:TH_Iron2Helmet'] },
    sergeant: { L: ['SEN:TH_Hide1CuirassStudded', 'SEN:TH_Hide1Boots', 'SEN:TH_Hide1Gauntlets', 'SEN:TH_Hide1Helmet', 'SEN:TH_ComFur'], H: ['SEN:TH_Iron3Cuirass', 'SEN:TH_Iron3Boots', 'SEN:TH_Iron3Gauntlets', 'SEN:TH_Iron3Helmet'] },
    quartermaster: { L: ['IA:IAPrimitiveNordLightCuirass', 'IA:IAPrimitiveNordLightBoots', 'IA:IAPrimitiveNordLightGauntlets', 'IA:IAPrimitiveNordLightHelmet'], H: ['SEN:TH_Iron4Cuirass', 'SEN:TH_Iron4Boots', 'SEN:TH_Iron4Gauntlets', 'SEN:TH_Iron4Helmet'] },
    court_mage: { clothes: ['!IA:IAShamanURobe', 'IA:IAShamanUHelm', 'IA:IAShamanUBoots', 'IA:IAShamanUGloves'] },
    captain: { L: ['IA:IASnowBearCuirass', 'IA:IASnowBearBoots', 'IA:IASnowBearGauntlets', 'IA:IASnowBearHelmet', 'IA:IASnowBearShield'], H: ['SEN:TH_Nord1Cuirass', 'SEN:TH_Nord1Boots', 'SEN:TH_Nord1Gauntlets', 'SEN:TH_Nord1Shield'] },
    commander: { L: ['IA:IAHunterCuirass', 'IA:IAHunterBoots', 'IA:IAHunterBracers', 'IA:IASnowBearHelmet', 'SEN:TH_ComFurA'], H: ['DB:DLC2ArmorNordicHeavyCuirass', 'DB:DLC2ArmorNordicHeavyBoots', 'DB:DLC2ArmorNordicHeavyGauntlets', 'DB:DLC2ArmorNordicHeavyHelmet', 'DB:DLC2ArmorNordicShield'] },
    thane: { clothes: ['DB:DLC2ClothesSkaalCoat', 'DB:DLC2ClothesSkaalHat', 'DB:DLC2ClothesSkaalBoots', 'DB:DLC2ClothesSkaalGloves'] },
    sworn_sword: { L: ['SEN:TH_Leather1Cuirass', 'SEN:TH_Leather1Boots', 'SEN:TH_Leather1Gauntlets', 'SEN:TH_Leather1Helmet', 'SEN:TH_ComFurA'], H: ['SEN:TH_Nord2Cuirass', 'SEN:TH_Nord2Boots', 'SEN:TH_Nord2Gauntlets', 'SEN:TH_Nord2Shield'] },
    housecarl: { L: ['DB:DLC2ArmorStalhrimLightCuirass', 'DB:DLC2ArmorStalhrimLightBoots', 'DB:DLC2ArmorStalhrimLightGauntlets', 'DB:DLC2ArmorStalhrimLightHelmet', 'DB:DLC2ArmorStalhrimShield'], H: ['DB:DLC2ArmorStalhrimHeavyCuirass', 'DB:DLC2ArmorStalhrimHeavyBoots', 'DB:DLC2ArmorStalhrimHeavyGauntlets', 'DB:DLC2ArmorStalhrimHeavyHelmet'] },
    steward: { clothes: ['NTA:NordTribalArmorBrown', 'NTA:NordTribalLoweredHoodBrown', 'NTA:NordTribalBoots', 'NTA:NordTribalGloves', 'DB:DLC2SkaalAmulet'] },
    jarl: { clothes: ['!IA:IAShamanLRobe', 'IA:IAShamanLHelm', 'IA:IAShamanLBoots', 'IA:IAShamanLGloves', 'DB:DLC2SkaalAmulet'] }
  }, HOLD_PERKS),
  signature: { from: 'guard', perks: ['Stealth00', 'HuntersDiscipline'] }
};

// ── Factions ─────────────────────────────────────────────────────────────────
const impL = ['SK:ArmorImperialLightBoots', 'SK:ArmorImperialLightGauntlets'];
const impH = ['SK:ArmorImperialBoots', 'SK:ArmorImperialGauntlets'];
stones.imperial_legion = {
  ranks: {
    auxiliary: { track: 'military', perks: ['ShieldWall00'], L: ['BSA:BSKArmorImperialWornLightCuirass', 'BSA:BSKArmorImperialWornLightBoots', 'BSA:BSKArmorImperialWornLightGauntlets', 'BSA:BSKArmorImperialWornLightHelmet', 'BSA:BSKArmorImperialWornLightShield'], H: ['BSA:CYRArmor3rdEraLegionCuirassRusted', 'BSA:CYRArmor3rdEraLegionBootsRusted', 'BSA:CYRArmor3rdEraLegionGauntletsRusted', 'BSA:CYRArmor3rdEraLegionHelmRusted', 'BSA:CYRArmor3rdEraLegionShieldRusted'] },
    recruit: { track: 'military', perks: ['ShieldWall20'], L: ['!SK:ArmorImperialLightCuirass', ...impL, 'SK:ArmorImperialLightHelmet', 'SK:ArmorImperialLightShield'], H: ['!SK:ArmorImperialCuirass', ...impH, 'SK:ArmorImperialHelmet', 'SK:ArmorImperialShield'] },
    member: { track: 'military', perks: ['PowerBashPerk', 'ShieldWall40'], L: ['!SK:ArmorImperialStuddedCuirass', ...impL, 'SK:ArmorImperialLightHelmet', 'SK:ArmorImperialLightShield'], H: ['!IA:IAHeroicImperialCuirass', 'IA:IAHeroicImperialBoots', 'IA:IAHeroicImperialBracers', 'IA:IAHeroicImperialHelmet', 'IA:IABucklerImperial'] },
    battlemage: { track: 'magic', perks: ['ElementalProtection', 'MagicResistance30'], L: ['WAC:TemplateClothesRobesMageChainmail_CCF', 'WAC:TemplateClothesRobesMageChainmailHood_CCF', ...impL], H: ['!SEN:TH_ImpMageCuirass', '!SEN:TH_ImpMageHelmet', ...impH] },
    decurion: { track: 'military', perks: ['QuickReflexes', 'DeflectArrows'], L: ['!BSA:BSKArmorImperialWornStuddedCuirass', 'BSA:BSKArmorImperialMediumHelmet', 'BSA:BSKArmorImperialForesterBoots', 'BSA:BSKArmorImperialForesterGauntlets', 'IA:IABucklerImperial'], H: ['IA:IAVanguardPlateCuirass', 'IA:IAVanguardPlateBoots', 'IA:IAVanguardPlateGauntlets', 'IA:IAVanguardPlateHelmet', 'SK:ArmorImperialShield'] },
    officer: { track: 'military', perks: ['ShieldWall60', 'DisarmingBash'], L: ['!SK:ArmorImperialLightCuirass', ...impL, '!SK:ArmorImperialHelmetOfficer', '!CL:CloakImperialSilver'], H: ['!SK:ArmorImperialCuirass', ...impH, '!SK:ArmorImperialHelmetOfficer', '!CL:CloakImperialSilver'] },
    quaestor: { track: 'civil', perks: ['Haggling00', 'Haggling20', 'Haggling40'], L: ['!BSA:BSKArmorImperialForesterCuirass', 'BSA:BSKArmorImperialForesterBoots', 'BSA:BSKArmorImperialForesterGauntlets', 'BSA:BSKArmorImperialMediumHelmet', 'CL:CloakGreyLinen'], H: ['!SK:ArmorImperialCuirass', ...impH, 'BSA:BSKArmorImperialMediumHelmet', 'CL:CloakGreyLinen'] },
    tribune: { track: 'military', perks: ['ShieldWall80', 'BlockRunner'], L: ['!SK:ArmorImperialStuddedCuirass', ...impL, '!SK:ArmorImperialHelmetFull', '!CL:CloakShortImperial'], H: ['!SK:ArmorImperialCuirass', ...impH, '!SK:ArmorImperialHelmetFull', '!CL:CloakShortImperial'] },
    leader: { track: 'military', perks: ['ShieldCharge', 'Intimidation'], L: ['!SK:GeneralTulliusArmor', ...impL, '!SK:ArmorImperialHelmetFull', '!IA:IAImperialKnightCape'], H: ['!IA:IAImperialKnightCuirass', 'IA:IAImperialKnightGreaves', 'IA:IAImperialKnightVambraces', '!IA:IAImperialKnightHelmet', '!IA:IAImperialKnightCape'] },
    general: { track: 'military', perks: ['DeadlyBash', 'Persuasion'], L: ['!SK:GeneralTulliusArmor', ...impL, '!SK:ArmorImperialHelmetFull', '!CL:CloakImperialGold'], H: ['!IA:IAImperialKnightCuirass', 'IA:IAImperialKnightGreaves', 'IA:IAImperialKnightVambraces', '!IA:IAImperialKnightHelmet', '!CL:CloakImperialGold'] }
  }
};

stones.high_hrothgar = {
  ranks: {
    recruit: { clothes: ['SK:ClothesMonkRobesHooded'] },
    member: { clothes: ['SK:ClothesMonkRobes', 'SK:ClothesRobesGreybeardBoots'] },
    officer: { clothes: ['!SK:ClothesRobesGreybeardTunic', '!SK:ClothesRobesGreybeardHood', 'SK:ClothesRobesGreybeardBoots'] },
    leader: { clothes: ['!SK:ClothesRobesGreybeardTunic', '!SK:ClothesRobesGreybeardHood', 'SK:ClothesRobesGreybeardBoots'] }
  }
};

stones.companions = {
  ranks: {
    whelp: { track: 'military', perks: ['ShieldWall00'], L: ['SEN:TH_Leather1Cuirass', 'SEN:TH_Leather1Boots', 'SEN:TH_Leather1Gauntlets', 'SEN:TH_Leather1Helmet'], H: ['SEN:TH_Iron1CuirassBanded', 'SEN:TH_Iron1Boots', 'SEN:TH_Iron1Gauntlets', 'SEN:TH_Iron1Helmet', 'SEN:TH_Iron1ShieldBanded'] },
    shield_sibling: { track: 'military', perks: ['ShieldWall20', 'PowerBashPerk'], L: ['SEN:TH_Scaled2Cuirass', 'SEN:TH_Scaled2Boots', 'SEN:TH_Scaled2Gauntlets', 'SEN:TH_Scaled2Helmet', '!CL:CloakShortComp'], H: ['!SEN:TH_Wolf1Cuirass', 'SEN:TH_Wolf1Boots', 'SEN:TH_Wolf1Gauntlets', 'SEN:TH_Wolf1Helmet', 'SEN:TH_Wolf1Shield', '!CL:CloakShortComp'] },
    veteran: { track: 'military', perks: ['ShieldWall40', 'QuickReflexes'], L: ['SEN:TH_Scaled1Cuirass', 'SEN:TH_Scaled1Boots', 'SEN:TH_Scaled1Gauntlets', 'SEN:TH_Scaled1Helmet', '!CL:CloakShortComp'], H: ['!SEN:TH_Wolf2Cuirass', 'SEN:TH_Wolf2Boots', 'SEN:TH_Wolf2Gauntlets', 'SK:ArmorCompanionsHelmet', 'SEN:TH_Wolf0Shield', '!CL:CloakShortComp'] },
    circle: { track: 'military', perks: ['ShieldWall60', 'DeadlyBash'], L: ['IA:IAEinherjarBrigandineDarkCuirass', 'IA:IAEinherjarBrigandineDarkBoots', 'IA:IAEinherjarBrigandineDarkGauntlets', 'IA:IAEinherjarBrigandineDarkHood', '!CL:CloakShortComp'], H: ['!SK:ArmorCompanionsCuirass', 'SK:ArmorCompanionsBoots', 'SK:ArmorCompanionsGauntlets', 'SK:ArmorCompanionsHelmet', 'IA:IAShieldWolf', '!CL:CloakShortComp'] },
    harbinger: { track: 'military', perks: ['ShieldWall80', 'ShieldCharge'], L: ['IA:IAWarchiefLightBulwark', 'IA:IAWarchiefLightGrips', 'IA:IAWarchiefLightStompers', 'IA:IAWarchiefLightHeaddress', '!CL:CloakShortComp'], H: ['!SEN:TH_Wolf1CuirassA', 'SEN:TH_Wolf1Boots', 'SEN:TH_Wolf1Gauntlets', 'SEN:TH_Wolf1Helmet', 'SEN:TH_Wolf1Shield', '!CL:CloakShortComp'] }
  }
};

const robe = (tier, hood, boots) => ['SK:TemplateClothesRobesMage' + tier, hood, boots].filter(Boolean);
stones.college_of_winterhold = {
  ranks: {
    novice: { track: 'magic', perks: ['MagicResistance30'], clothes: robe('Novice', 'SK:TemplateClothesRobesMageNoviceHood', 'SK:TemplateClothesRobesMageNoviceBoots') },
    apprentice: { track: 'magic', perks: ['ElementalProtection'], clothes: robe('Apprentice', 'SK:TemplateClothesRobesMageApprenticeHood', 'SK:TemplateClothesRobesMageApprenticeBoots') },
    scholar: { track: 'magic', perks: ['MagicResistance50'], clothes: [...robe('Adept', 'SK:TemplateClothesRobesMageAdeptHood', 'WAC:TemplateClothesRobesMageAdeptBoots_CCF'), '!CL:CloakShortCollege'], L: ['WAC:TemplateClothesRobesMageChainmail_CCF', 'WAC:TemplateClothesRobesMageChainmailHood_CCF', 'WAC:TemplateClothesRobesMageAdeptBoots_CCF', '!CL:CloakShortCollege'] },
    wizard: { track: 'magic', perks: ['MagicResistance70'], clothes: [...robe('Expert', 'WAC:TemplateClothesRobesMageExpertHood_CCF', 'WAC:TemplateClothesRobesMageExpertBoots_CCF'), '!CL:CloakShortCollege'], L: ['WAC:TemplateClothesRobesMageChainmail_CCF', 'WAC:TemplateClothesRobesMageChainmailHoodFur_CCF', 'WAC:TemplateClothesRobesMageExpertBoots_CCF', '!CL:CloakShortCollege'], H: ['SEN:TH_Plate0Cuirass', 'SEN:TH_Plate0Gauntlets', 'WAC:TemplateClothesRobesMageExpertBoots_CCF', '!CL:CloakShortCollege'] },
    master_wizard: { track: 'magic', perks: [], clothes: [...robe('Master', 'WAC:TemplateClothesRobesMageMasterHood_CCF', 'SK:TemplateClothesRobesMageMasterBoots'), '!CL:CloakShortCollege'], L: ['WAC:TemplateClothesRobesMageChainmail_CCF', 'WAC:TemplateClothesRobesMageMasterHood_CCF', 'SK:TemplateClothesRobesMageMasterBoots', '!CL:CloakShortCollege'], H: ['SEN:TH_Plate0Cuirass', 'SEN:TH_Plate0Gauntlets', 'SK:TemplateClothesRobesMageMasterBoots', '!CL:CloakShortCollege'] },
    arch_mage: { track: 'magic', perks: [], clothes: ['WAC:TemplateClothesRobesMageSchAlteration_CCF', 'WAC:TemplateClothesRobesMageMasterHood_CCF', 'SK:TemplateClothesRobesMageMasterBoots', '!CL:CloakShortCollege'] }
  }
};

stones.thieves_guild = {
  // Thieves wear light armor: no heavy kits.
  ranks: {
    footpad: { track: 'thief', perks: ['NoviceLocks00', 'LightFingers00', 'Stealth00'], L: ['SEN:TH_Hide2Cuirass', 'SEN:TH_Hide2Boots', 'SEN:TH_Hide2Gauntlets', 'SEN:TH_Hide2HelmetA'] },
    prowler: { track: 'thief', perks: ['ApprenticeLocks25', 'LightFingers20', 'MuffledMovement'], L: ['!SK:ArmorThievesGuildVariantCuirass', 'SK:ArmorThievesGuildVariantBoots', 'SK:ArmorThievesGuildVariantGauntlets', 'SK:ArmorThievesGuildVariantHelmet'] },
    bandit: { track: 'thief', perks: ['QuickHands', 'NightThief', 'Stealth20'], L: ['!SK:ArmorThievesGuildCuirass', 'SK:ArmorThievesGuildBoots', 'SK:ArmorThievesGuildGauntlets', 'SK:ArmorThievesGuildVariant02Helmet'] },
    operative: { track: 'thief', perks: ['AdeptLocks50', 'Cutpurse', 'fence'], L: ['!SK:ArmorThievesGuildCuirass', 'SK:ArmorThievesGuildBoots', 'SK:ArmorThievesGuildGauntlets', 'SK:ArmorThievesGuildHelmet', 'CL:CloakBlackLinen'] },
    shadowfoot: { track: 'thief', perks: ['WaxKey', 'LightFingers40', 'Stealth40', 'KeyMaster'], L: ['!SK:ArmorSummersetShadowsGuildCuirass', 'SK:ArmorSummersetShadowsGuildBoots', 'SK:ArmorSummersetShadowsGuildGauntlets', 'SK:ArmorSummersetShadowsGuildHelmet'] },
    master_thief: { track: 'thief', perks: ['ExpertLocks75', 'Misdirection', 'LightFingers60', 'SilentRoll'], L: ['!JK:XJKArmorThievesGuildLeaderCuirass', 'JK:XJKArmorThievesGuildLeaderBoots', 'JK:XJKArmorThievesGuildLeaderGauntlets', 'SK:ArmorThievesGuildHelmet'] },
    guild_master: { track: 'thief', perks: ['MasterLocks100', 'GoldenTouch', 'TreasureHunter', 'PerfectTouch'], L: ['!JK:XJKArmorThievesGuildLeaderCuirass', 'JK:XJKArmorThievesGuildLeaderBoots', 'JK:XJKArmorThievesGuildLeaderGauntlets', 'SK:ArmorThievesGuildHelmet', '!CL:CloakShortBlack'] }
  }
};

stones.bards_college = {
  ranks: {
    student: { track: 'civil', perks: ['Haggling00'], clothes: ['SK:ClothesFineClothes02', 'SK:ClothesFineBoots02'] },
    bard: { track: 'civil', perks: ['Allure'], clothes: ['SK:ClothesMerchantClothes', 'SK:ClothesMerchantHat', 'SK:ClothesMerchantBoots'] },
    master_bard: { track: 'civil', perks: ['Persuasion'], clothes: ['SK:ClothesFineClothes01Variant', 'SK:ClothesFineHat02', 'SK:ClothesFineBoots01'] },
    headmaster: { track: 'civil', perks: ['Bribery', 'Intimidation'], clothes: ['SK:ClothesJarl03_var1', 'SK:ClothesJarlShoes03', 'SK:ClothesJarlGloves02'] }
  }
};

stones.vigil_of_stendarr = {
  ranks: {
    initiate: { track: 'military', perks: ['ShieldWall00'], clothes: ['!SEN:TH_Vigilant1Robe', '!SEN:TH_Vigilant1RobeHood', 'SEN:TH_Leather1Boots'], H: ['!SEN:TH_PaladinCuirass', 'SEN:TH_PaladinBoots', 'SEN:TH_PaladinHelmet', 'SEN:TH_Leather1Gauntlets'] },
    vigilant: { track: 'military', perks: ['ShieldWall20', 'ElementalProtection'], L: ['!SEN:TH_Vigilant1Robe', '!SEN:TH_Vigilant1RobeHood', 'IA:IARingmailCuirass', 'IA:IARingmailBoots', 'IA:IARingmailBracers'], H: ['!SEN:TH_PaladinCuirassA', 'SEN:TH_PaladinBootsA', 'SEN:TH_PaladinGauntlets', '!SEN:TH_PaladinHelmetA', 'SEN:TH_PaladinShield'] },
    vigil_sentinel: { track: 'military', perks: ['ShieldWall40', 'DeflectArrows'], L: ['IA:IARingmailCuirass', 'IA:IARingmailBoots', 'IA:IARingmailBracers', 'IA:IARingmailHood', 'CL:CloakWhiteLinen'], H: ['!SEN:TH_Vigilant1Cuirass', '!SEN:TH_Vigilant1Helmet', 'SEN:TH_PaladinBootsA', 'SEN:TH_PaladinGauntlets', 'SEN:TH_PaladinShield'] },
    keeper: { track: 'military', perks: ['ShieldWall60', 'BlockRunner'], L: ['!SEN:TH_Vigilant1Robe', '!SEN:TH_Vigilant1RobeHood', 'IA:IARingmailBoots', 'IA:IARingmailBracers', '!CL:CloakShortWhite'], H: ['!SEN:TH_PaladinCuirassB', '!SEN:TH_PaladinHelmetA', 'SEN:TH_PaladinBootsA', 'SEN:TH_PaladinGauntlets', 'SEN:TH_PaladinShield', '!CL:CloakShortWhite'] }
  }
};

stones.dawnguard = {
  ranks: {
    recruit: { track: 'military', perks: ['ShieldWall00'], L: ['!DG:DLC1ArmorDawnguardCuirassLight1', 'DG:DLC1ArmorDawnguardBootsLight', 'DG:DLC1ArmorDawnguardGauntletsLight'], H: ['!DG:DLC1ArmorHunterCuirass', 'DG:DLC1ArmorHunterBoots', 'DG:DLC1ArmorHunterGauntlets'] },
    member: { track: 'military', perks: ['ShieldWall20', 'PowerBashPerk'], L: ['!DG:DLC1ArmorDawnguardCuirassLight2', 'DG:DLC1ArmorDawnguardBootsLight', 'DG:DLC1ArmorDawnguardGauntletsLight', 'DG:DLC1ArmorDawnguardHelmetLight', 'DG:DLC1ArmorDawnguardShield'], H: ['!DG:DLC1ArmorDawnguardCuirassHeavy1', 'DG:DLC1ArmorDawnguardBootsHeavy', 'DG:DLC1ArmorDawnguardGauntletsHeavy', 'DG:DLC1ArmorDawnguardHelmetHeavy', 'DG:DLC1ArmorDawnguardShield'] },
    veteran: { track: 'military', perks: ['ShieldWall40', 'DeflectArrows'], L: ['!DG:DLC1ArmorDawnguardCuirassLight3', 'DG:DLC1ArmorDawnguardBootsLight', 'DG:DLC1ArmorDawnguardGauntletsLight', 'DG:DLC1ArmorDawnguardHelmetLight', 'DG:DLC1ArmorDawnguardShield'], H: ['!DG:DLC1ArmorDawnguardCuirassHeavy2', 'DG:DLC1ArmorDawnguardBootsHeavy', 'DG:DLC1ArmorDawnguardGauntletsHeavy', 'DG:DLC1ArmorDawnguardHelmetHeavy', 'DG:DLC1ArmorDawnguardShield'] },
    officer: { track: 'military', perks: ['ShieldWall60', 'QuickReflexes'], L: ['!DG:DLC1ArmorDawnguardCuirassLight3', 'DG:DLC1ArmorDawnguardBootsLight', 'DG:DLC1ArmorDawnguardGauntletsLight', 'DG:DLC1ArmorDawnguardHelmetLight', '!DG:DLC1DawnguardRuneShield', 'CL:CloakBlackLinen'], H: ['!DG:DLC1ArmorDawnguardCuirassHeavy2', 'DG:DLC1ArmorDawnguardBootsHeavy', 'DG:DLC1ArmorDawnguardGauntletsHeavy', 'DG:DLC1ArmorDawnguardHelmetHeavy', '!DG:DLC1DawnguardRuneShield', 'CL:CloakBlackLinen'] },
    leader: { track: 'military', perks: ['ShieldWall80', 'ShieldCharge'], L: ['!DG:DLC1ArmorDawnguardCuirassLight3', 'DG:DLC1ArmorDawnguardBootsLight', 'DG:DLC1ArmorDawnguardGauntletsLight', '!DG:DLC1DawnguardRuneShield', '!CL:CloakShortBlack'], H: ['!DG:DLC1ArmorDawnguardCuirassHeavy2', 'DG:DLC1ArmorDawnguardBootsHeavy', 'DG:DLC1ArmorDawnguardGauntletsHeavy', 'DG:DLC1ArmorDawnguardHelmetHeavy', '!DG:DLC1DawnguardRuneShield', '!CL:CloakShortBlack'] }
  }
};

const bosH = ['SEN:TH_Bos2Cuirass', 'SEN:TH_Bos2Boots', 'SEN:TH_Bos2Gauntlets', 'SEN:TH_Bos2Helmet'];
stones.thalmor_embassy = {
  ranks: {
    agent: { track: 'civil', perks: ['Persuasion'], L: ['!SEN:TH_Thalmor2Cuirass', 'SEN:TH_Thalmor2Boots', 'SEN:TH_Thalmor2Gauntlets', '!SEN:TH_Thalmor2Helmet'], H: [...bosH] },
    soldier: { track: 'military', perks: ['ShieldWall20', 'PowerBashPerk'], L: ['!SEN:TH_Thalmor1Cuirass', 'SEN:TH_Thalmor1Boots', 'SEN:TH_Thalmor1Gauntlets', '!SEN:TH_Thalmor1Helmet', 'SEN:TH_Thalmor1Shield'], H: [...bosH, 'SK:ArmorElvenShield'] },
    justiciar: { track: 'civil', perks: ['Intimidation'], L: ['!SEN:TH_Thalmor1CuirassGilded', 'SEN:TH_Thalmor1Boots', 'SEN:TH_Thalmor1Gauntlets', '!SEN:TH_Thalmor1Helmet', 'SEN:TH_Thalmor1Shield'], H: ['SEN:TH_Bos2Cuirass', 'SEN:TH_Bos2Boots', 'SEN:TH_Bos2Gauntlets', '!SEN:TH_Thalmor1Helmet', 'SEN:TH_Thalmor1Shield', 'CL:CloakBlackLinen'] },
    first_emissary: { track: 'civil', perks: ['Bribery', 'MasterTrader'], L: ['!SEN:TH_Thalmor3Cuirass', 'SEN:TH_Thalmor3Boots', 'SEN:TH_Thalmor3Gauntlets', '!SEN:TH_Thalmor3Helmet', 'SEN:TH_Thalmor3Shield', '!CL:CloakThalmor'], H: ['SEN:TH_Bos2Cuirass', 'SEN:TH_Bos2Boots', 'SEN:TH_Bos2Gauntlets', '!SEN:TH_Thalmor3Helmet', 'SEN:TH_Thalmor3Shield', '!CL:CloakThalmor'] }
  }
};

stones.temple_of_the_divines = {
  ranks: {
    acolyte: { track: 'civil', perks: ['Allure'], clothes: ['SPA:TH_MonkTunic', 'SPA:TH_MonkTunicHooded'] },
    priest: { track: 'civil', perks: ['Persuasion'], clothes: ['!SPA:TH_PriestRobesDivines', 'SPA:TH_MonkTunicHooded'] },
    high_priest: { track: 'civil', perks: ['Bribery'], clothes: ['!SPA:TH_PriestRobesDivinesHooded', '!SPA:TH_PriestRobesDivines'] }
  }
};

stones.east_empire_company = {
  ranks: {
    clerk: { track: 'civil', perks: ['Haggling00', 'Haggling20'], clothes: ['SK:ClothesMerchantClothesVariant', 'SK:ClothesFineBoots02'] },
    factor: { track: 'civil', perks: ['Haggling40', 'Merchant'], clothes: ['SK:ClothesFineClothes02', 'SK:ClothesFineHat02', 'SK:ClothesFineBoots02'] },
    agent: { track: 'civil', perks: ['Haggling60', 'Investor'], clothes: ['SK:ClothesJarl_var1', 'SK:ClothesJarlShoes02'] },
    commissioner: { track: 'civil', perks: ['Haggling80', 'MasterTrader'], clothes: ['SK:ClothesJarl', 'SK:ClothesJarlShoes', 'SK:ClothesJarlGloves'] }
  }
};

/** Thanedoms wear their hold's kits: thanedom rank → hold rank. */
const THANEDOM_FROM = { citizen: 'citizen', retainer: 'recruit', guard: 'guard', reeve: 'quartermaster', sworn_sword: 'sworn_sword', housecarl: 'housecarl', thane: 'thane' };

module.exports = { PLUGINS, stones, THANEDOM_FROM };
