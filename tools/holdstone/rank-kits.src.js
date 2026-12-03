/**
 * Rank kits: the gear and perks each rank of each holdstone organization
 * gets. build-rank-kits.js resolves this into skymp/gamemode/data/rank-kits.json.
 *
 * Items are 'P:EditorID' with P a plugin short name below. A leading '!' marks
 * a uniform piece: only members at that rank or higher may wear it (a hold's
 * guard armor, its capes, an order's robes). Unmarked pieces are generic gear
 * anyone may craft and wear; on a rank they only make the look.
 *
 * Every armored rank has a light and a heavy kit, never sharing a body piece
 * with the ranks next to it, so the wearer chooses the weight and the look
 * still shows the rank. `clothes` is a rank without armor (courts, priests).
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
  BSA: 'BSAssets.esm', WAC: 'waccf_armor and clothing extension.esp', BSM: 'BeyondSkyrimMerchant.esp',
  JK: "JKs Skyrim.esp"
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

// Generic sets, one per rank, so ranks differ in look across every hold.
const SET = {
  recruitL: ['SEN:TH_ComGambeson', 'SEN:TH_ComBoots', 'SEN:TH_ComGauntlets'],
  recruitH: ['SEN:TH_ComChainMail', 'SEN:TH_ComBootsA', 'SEN:TH_ComGauntletsA'],
  sergeantL: ['IA:IANordMailLightShirt', 'IA:IANordMailLightBracers', 'IA:IANordMailLightBoots', 'IA:IANordMailLightSpectacleHelmet'],
  sergeantH: ['IA:IANordMailHeavyHauberk', 'IA:IANordMailHeavyBracers', 'IA:IANordMailHeavyBoots', 'IA:IANordMailHeavySpectacleHelmet'],
  qmL: ['IA:IAMercenaryCuirass', 'IA:IAMercenaryBoots', 'IA:IAMercenaryGauntlets'],
  qmH: ['SEN:TH_Steel1Cuirass', 'SEN:TH_Steel1Boots', 'SEN:TH_Steel1Gauntlets'],
  captainL: ['IA:IAEinherjarBrigandineLightCuirass', 'IA:IAEinherjarBrigandineLightBracers', 'IA:IAEinherjarBrigandineLightBoots', 'IA:IAEinherjarBrigandineLightHood'],
  captainH: ['IA:IAEinherjarPlateLightCuirass', 'IA:IAEinherjarPlateLightGauntlets', 'IA:IAEinherjarPlateLightBoots', 'IA:IAEinherjarPlateLightHood'],
  commanderL: ['IA:IAWarchiefLightBulwark', 'IA:IAWarchiefLightGrips', 'IA:IAWarchiefLightStompers', 'IA:IAWarchiefLightBattlecrown'],
  commanderH: ['SEN:TH_Plate3Cuirass', 'SEN:TH_Plate3Gauntlets', 'SEN:TH_Plate3Boots', 'SEN:TH_Plate3Helmet'],
  swornL: ['SK:ArmorScaledCuirassB', 'SK:ArmorScaledGauntlets', 'SK:ArmorScaledBoots', 'SK:ArmorScaledHelmet'],
  swornH: ['SK:ArmorSteelPlateCuirass', 'SK:ArmorSteelPlateGauntlets', 'SK:ArmorSteelPlateBoots', 'SK:ArmorSteelPlateHelmet'],
  housecarlL: ['IA:IADragonKnightCuirassFox', 'IA:IADragonKnightGauntlets0', 'IA:IADragonKnightLBoots', 'IA:IADragonKnightLHelm', 'IA:IADragonKnightLShield'],
  housecarlH: ['IA:IADragonKnightCuirassFull', 'IA:IADragonKnightGauntlets2', 'IA:IADragonKnightHBoots', 'IA:IADragonKnightHHelm', 'IA:IADragonKnightHShield']
};
const LEATHER_FEET = ['SS:0_Boots_Leather', 'SS:0_Gauntlets_Leather'];
const HEAVY_FEET = ['SS:0_Boots_Lamellar_Heavy', 'SS:0_Gauntlets_Lamellar_Heavy'];
const LIGHT_SHIELD = 'SEN:TH_Leather2Shield';

/**
 * One hold's look. g: Sentinel City Guards pieces, s: Sons of Skyrim pieces,
 * c: Cloaks.esp edids. A missing piece falls back to a generic one.
 */
const HOLDS = {
  whiterun: {
    g: { L: ['TH_WhiterunCuirass', 'TH_WhiterunHelmet'], H: ['TH_WhiterunCuirassHeavy', 'TH_WhiterunHelmetHeavy', 'TH_WhiterunBootsHeavy', 'TH_WhiterunGauntletsHeavy'], lShield: 'TH_WhiterunShield', hShield: 'TH_WhiterunShieldHeavy', cloak: 'TH_WhiterunCloak' },
    s: { L: ['0_Whiterun_Armor_Light', '0_Whiterun_Helmet_Light'], H: ['0_Whiterun_Armor_Heavy', '0_Whiterun_Helmet_Heavy', '0_Whiterun_Boots_Heavy', '0_Whiterun_Gauntlets_Heavy'], lShield: '0_Whiterun_Shield_Light', hShield: '0_Whiterun_Shield', cloak: '0_Whiterun_Cloak', lHelm: '0_Whiterun_Helmet_Light', hHelm: '0_Whiterun_Helmet_Medium' },
    c: { hide: 'CloakWhiterun', linen: 'CloakWhiterunLinen', cape: 'CloakShortWhiterun' },
    jarl: 'ClothesJarl02',
    over: {
      captain: { H: [...SET.captainH.filter((x) => !/Hood$/.test(x)), '!CG:TH_WhiterunHelmetCeremonial', '!CG:TH_WhiterunCloakCeremonial'] }
    },
    signature: ['BlockRunner']
  },
  solitude: {
    g: { L: ['TH_SolitudeCuirass', 'TH_SolitudeHelmet', 'TH_SolitudeBoots', 'TH_SolitudeGauntlets'], H: ['TH_SolitudeCuirassHeavy', 'TH_SolitudeHelmetHeavy', 'TH_SolitudeBootsHeavy', 'TH_SolitudeGauntletsHeavy'], hShield: 'TH_SolitudeShield', cloak: 'TH_SolitudeCloak' },
    s: { L: ['0_Solitude_Armor_Light', '0_Solitude_Helmet_Light', '0_Solitude_Boots_Light', '0_Solitude_Gauntlets_Light'], H: ['0_Solitude_Armor_Heavy', '0_Solitude_Helmet_Heavy', '0_Solitude_Boots_Heavy', '0_Solitude_Gauntlets_Heavy'], hShield: '0_Solitude_Shield', cloak: '0_Solitude_Cloak', lHelm: '0_Solitude_Helmet_Light', hHelm: '0_Solitude_Helmet_Heavy' },
    c: { hide: 'CloakSolitude', linen: 'CloakSolitudeLinen', cape: 'CloakShortSolitude' },
    jarl: 'ClothesJarl',
    signature: ['Persuasion']
  },
  windhelm: {
    g: { L: ['TH_WindhelmCuirass', 'TH_WindhelmHelmet', 'SEN:TH_SonsBootsSoldierA', 'SEN:TH_SonsGauntletsSoldierA'], H: ['TH_WindhelmCuirassHeavy', 'TH_WindhelmHelmetClosed', 'SEN:TH_SonsBootsSoldierB', 'SEN:TH_SonsGauntletsSoldierB'], lShield: 'TH_WindhelmShield2', hShield: 'TH_WindhelmShield1', cloak: 'TH_WindhelmCloak', hCloak: 'TH_WindhelmCloakP' },
    s: { L: ['0_Windhelm_Armor_Light', '0_Windhelm_Helmet_Ligth'], H: ['0_Windhelm_Armor_Heavy', '0_Windhelm_Helmet'], lShield: '0_SC_Shield_Light_1', hShield: '0_Windhelm_Shield_1', cloak: '0_Windhelm_Cloak', lHelm: '0_Windhelm_Helmet_Ligth', hHelm: '0_Windhelm_Helmet' },
    c: { hide: 'CloakStormcloak', linen: 'CloakStormcloakLinen', cape: 'CloakShortStormcloak' },
    jarl: 'ClothesJarl02',
    over: {
      sergeant: {
        L: ['SEN:TH_SonsCuirassSoldierB', 'SEN:TH_SonsBootsSoldierA', 'SEN:TH_SonsGauntletsSoldierA', 'SEN:TH_SonsHelmetSoldierC', '!SEN:TH_SonsCloak'],
        H: ['SEN:TH_SonsCuirassSoldierD', 'SEN:TH_SonsBootsSoldierC', 'SEN:TH_SonsGauntletsSoldierC', 'SEN:TH_SonsHelmetSoldierE', '!SEN:TH_SonsCloak']
      },
      captain: {
        L: ['!SK:ArmorStormcloakBearCuirass', 'SK:ArmorStormcloakBearBoots', 'SK:ArmorStormcloakBearGauntlets', '!SK:ArmorStormcloakBearHelmet', '!CL:CloakShortStormcloak'],
        H: ['!SEN:TH_SonsCuirassOfficer', 'SEN:TH_SonsBootsOfficer', 'SEN:TH_SonsGauntletsOfficer', '!SEN:TH_SonsHelmetOfficer', '!SEN:TH_SonsCloakOfficer']
      },
      commander: { H: [...SET.commanderH, '!SS:0_Officer_Cloak'] },
      housecarl: { H: ['!SEN:TH_SonsCuirassHousecarl', 'SEN:TH_SonsBootsHousecarl', 'SEN:TH_SonsGauntletsHousecarl', '!SEN:TH_SonsHelmetHousecarl', '!CL:CloakShortStormcloak'] }
    },
    signature: ['Intimidation']
  },
  riften: {
    g: { L: ['TH_RiftenCuirass', 'TH_RiftenHelmet'], H: ['TH_RiftenCuirassHeavy', 'TH_RiftenHelmetHeavy', 'TH_RiftenBoots', 'TH_RiftenGauntlets'], hShield: 'TH_RiftenShield', cloak: 'TH_RiftenCloak' },
    s: { L: ['0_Riften_Armor_Light', 'SS:0_Helmet_Iron_Nasal'], H: ['0_Riften_Armor_Heavy', '0_Riften_Helmet_Heavy', '0_Riften_Boots', '0_Riften_Gauntlets'], hShield: '0_Riften_Shield', cloak: '0_Riften_Cloak', lHelm: null, hHelm: '0_Riften_Helmet' },
    c: { hide: 'CloakRiften', linen: 'CloakRiftenLinen', cape: 'CloakShortRiften' },
    jarl: 'ClothesJarl03',
    signature: ['Bribery']
  },
  markarth: {
    g: { L: ['TH_MarkarthCuirass', 'TH_MarkarthHelmet', 'TH_MarkarthBoots', 'TH_MarkarthGauntlets'], H: ['TH_MarkarthCuirassHeavy', 'TH_MarkarthHelmetHeavy', 'TH_MarkarthBootsHeavy', 'TH_MarkarthGauntletsHeavy'], hShield: 'TH_MarkarthShield', cloak: 'TH_MarkarthCloak' },
    s: { L: ['0_Markarth_Armor_Light', '0_Markarth_Helmet_Light', '0_Markarth_Boots_Light', '0_Markarth_Gauntlets_Light'], H: ['0_Markarth_Armor_Heavy', '0_Markarth_Helmet_Heavy', '0_Markarth_Boots_Heavy', '0_Markarth_Gauntlets_Heavy'], hShield: '0_Markarth_Shield', cloak: '0_Markarth_Cloak', lHelm: '0_Markarth_Helmet_Light', hHelm: '0_Markarth_Helmet_Heavy' },
    c: { hide: 'CloakMarkarth', linen: 'CloakMarkarthLinen', cape: 'CloakShortMarkarth' },
    jarl: 'ClothesJarl03',
    signature: ['DeflectArrows']
  },
  falkreath: {
    g: { L: ['TH_FalkreathCuirass', 'TH_FalkreathHelmet', 'TH_FalkreathBoots', 'TH_FalkreathGauntlets'], H: ['TH_FalkreathCuirassHeavy', 'TH_FalkreathHelmetHeavy'], lShield: 'TH_FalkreathShield', hShield: 'TH_FalkreathShieldHeavy', cloak: 'TH_FalkreathCloak' },
    s: { L: ['0_Falkreath_Armor', '0_Falkreath_Helmet', '0_Falkreath_Boots', '0_Falkreath_Gauntlets'], H: ['IA:IAPrimitiveNordHeavyCuirass', 'IA:IAPrimitiveNordHeavyBoots', 'IA:IAPrimitiveNordHeavyGauntlets', 'IA:IAPrimitiveNordHeavyHelmet'], lShield: '0_Falkreath_Shield', cloak: '0_Falkreath_Cloak', lHelm: '0_Falkreath_Helmet_Light', hHelm: null },
    c: { hide: 'CloakFalkreath', linen: 'CloakFalkreathLinen', cape: 'CloakShortFalkreath' },
    jarl: 'ClothesJarl02',
    over: {
      captain: { H: ['!IA:IAFalkreathCuirass', 'IA:IAFalkreathGauntlets', 'IA:IAFalkreathBoots', '!IA:IAFalkreathHelmet', 'IA:IAFalkreathShield', '!CL:CloakShortFalkreath'] }
    },
    signature: ['LightFoot']
  },
  morthal: {
    g: { L: ['TH_MorthalCuirass', 'TH_MorthalHelmet', 'TH_MorthalBoots', 'TH_MorthalGauntlets'], H: ['TH_MorthalCuirassHeavy', 'TH_MorthalHelmetHeavy'], hShield: 'TH_MorthalShield', cloak: 'TH_MorthalCloak' },
    s: { L: ['0_Morthal_Armor', '0_Morthal_Helmet', '0_Morthal_Boots', '0_Morthal_Gauntlets'], H: ['IA:IAPrimitiveNordHeavyCuirass', 'IA:IAPrimitiveNordHeavyBoots', 'IA:IAPrimitiveNordHeavyGauntlets', '0_Morthal_Helmet_Heavy'], lShield: '0_Morthal_Shield', cloak: '0_Morthal_Cloak', lHelm: '0_Morthal_Helmet', hHelm: '0_Morthal_Helmet_Heavy' },
    c: { hide: 'CloakHjaalmarch', linen: 'CloakHjaalmarchLinen', cape: 'CloakShortHjaalmarch' },
    jarl: 'ClothesFineClothes01',
    signature: ['MuffledMovement']
  },
  dawnstar: {
    g: { L: ['TH_DawnstarCuirass', 'TH_DawnstarHelmet', 'TH_DawnstarBoots', 'TH_DawnstarGauntlets'], H: ['TH_DawnstarCuirassHeavy', 'TH_DawnstarHelmetHeavy', 'TH_DawnstarBootsHeavy', 'TH_DawnstarGauntletsHeavy'], hShield: 'TH_DawnstarShield', cloak: 'TH_DawnstarCloak' },
    s: { L: ['0_Dawnstar_Armor_Light', '0_Dawnstar_Helmet_Light', '0_Dawnstar_Boots_Leather', '0_Dawnstar_Gauntlets_Leather'], H: ['0_Dawnstar_Armor_Heavy', '0_Dawnstar_Helmet_Heavy', '0_Dawnstar_Boots_Iron', '0_Dawnstar_Gauntlets_Iron'], hShield: '0_Dawnstar_Shield', cloak: '0_Dawnstar_Cloak', lHelm: '0_Dawnstar_Helmet_Light', hHelm: '0_Dawnstar_Helmet_Heavy' },
    c: { hide: 'CloakDawnstar', linen: 'CloakDawnstarLinen', cape: 'CloakShortDawnstar' },
    jarl: 'ClothesFineClothes01',
    signature: ['ElementalProtection']
  },
  winterhold: {
    g: { L: ['TH_WinterholdCuirass', 'TH_WinterholdHelmet'], H: ['SEN:TH_Iron1CuirassBanded', 'SEN:TH_Iron1Boots', 'SEN:TH_Iron1Gauntlets', 'SS:0_Winterhold_Helmet'], hShield: 'TH_WinterholdShield', cloak: 'TH_WinterholdCloak' },
    s: { L: ['0_Winterhold_Armor', 'SS:0_Helmet_Hide', 'SS:0_Boots_Nord_Hide', 'SS:0_Gauntlets_Nord_Hide'], H: ['IA:IAPrimitiveNordHeavyCuirass', 'IA:IAPrimitiveNordHeavyBoots', 'IA:IAPrimitiveNordHeavyGauntlets', '0_Winterhold_Helmet'], hShield: '0_Winterhold_Shield', cloak: '0_Winterhold_Cloak', lHelm: null, hHelm: '0_Winterhold_Helmet' },
    c: { hide: 'CloakWinterhold', linen: 'CloakWinterholdLinen', cape: 'CloakShortWinterhold' },
    jarl: 'ClothesFineClothes01',
    over: {
      court_mage: { clothes: ['SK:TemplateClothesRobesMageExpert', 'WAC:TemplateClothesRobesMageExpertHood_CCF', 'WAC:TemplateClothesRobesMageExpertBoots_CCF', '!CL:CloakShortCollege'] }
    },
    signature: ['MagicResistance30']
  }
};

/** 'TH_X' → 'CG:TH_X' unless it already names a plugin. */
const q = (p, e) => (e.includes(':') ? e : `${p}:${e}`);
const u = (item) => `!${item}`;

function holdKits(h) {
  const g = (e) => q('CG', e);
  const s = (e) => q('SS', e);
  const cl = (e) => `CL:${e}`;
  const cape = u(cl(h.c.cape));
  const guardCloak = u(g(h.g.cloak));
  const sonsCloak = u(s(h.s.cloak));
  const lShield = h.g.lShield ? g(h.g.lShield) : LIGHT_SHIELD;
  const kits = {
    citizen: { clothes: [u(cl(h.c.linen))] },
    recruit: {
      L: [...SET.recruitL, h.s.lHelm ? s(h.s.lHelm) : 'SS:0_Helmet_Nord_Leather', u(cl(h.c.hide))],
      H: [...SET.recruitH, h.s.hHelm ? s(h.s.hHelm) : 'SS:0_Helmet_Iron', u(cl(h.c.hide))]
    },
    guard: {
      L: [u(g(h.g.L[0])), u(g(h.g.L[1])), ...(h.g.L.length > 2 ? h.g.L.slice(2).map(g) : LEATHER_FEET), lShield, guardCloak],
      H: [u(g(h.g.H[0])), u(g(h.g.H[1])), ...(h.g.H.length > 2 ? h.g.H.slice(2).map(g) : HEAVY_FEET), g(h.g.hShield), u(g(h.g.hCloak || h.g.cloak))]
    },
    veteran_guard: {
      L: [u(s(h.s.L[0])), ...h.s.L.slice(1).map(s), ...(h.s.L.length > 2 ? [] : LEATHER_FEET), h.s.lShield ? s(h.s.lShield) : LIGHT_SHIELD, sonsCloak],
      H: [h.s.H[0].startsWith('IA:') ? h.s.H[0] : u(s(h.s.H[0])), ...h.s.H.slice(1).map(s), ...(h.s.H.length > 2 ? [] : HEAVY_FEET), h.s.hShield ? s(h.s.hShield) : g(h.g.hShield), sonsCloak]
    },
    sergeant: { L: [...SET.sergeantL, guardCloak], H: [...SET.sergeantH, guardCloak] },
    quartermaster: { L: [...SET.qmL, u(cl(h.c.linen))], H: [...SET.qmH, u(cl(h.c.linen))] },
    court_mage: { clothes: ['SK:TemplateClothesRobesMageAdept', 'SK:TemplateClothesRobesMageAdeptHood', 'WAC:TemplateClothesRobesMageAdeptBoots_CCF', cape] },
    captain: { L: [...SET.captainL, cape], H: [...SET.captainH, cape] },
    commander: { L: [...SET.commanderL, cape], H: [...SET.commanderH, cape] },
    thane: { clothes: ['SK:ClothesFineClothes01Variant', 'SK:ClothesJarlShoes03', cape] },
    sworn_sword: { L: [...SET.swornL, cape], H: [...SET.swornH, cape] },
    housecarl: { L: [...SET.housecarlL, cape], H: [...SET.housecarlH, cape] },
    steward: { clothes: ['SK:ClothesMerchantClothesVariant', 'SK:ClothesJarlShoes02', 'SK:ClothesJarlGloves02'] },
    jarl: { clothes: [`SK:${h.jarl}`, 'SK:ClothesJarlShoes', 'SK:ClothesJarlGloves', cape] }
  };
  for (const [rank, o] of Object.entries(h.over || {})) Object.assign(kits[rank], o);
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
    recruit: { L: ['DB:DLC2ArmorChitinLightCuirass', 'DB:DLC2ArmorChitinLightBoots', 'DB:DLC2ArmorChitinLightGauntlets'], H: ['DB:DLC2ArmorBonemoldCuirassVariant02', 'DB:DLC2ArmorBonemoldBoots', 'DB:DLC2ArmorBonemoldGauntlets'] },
    guard: {
      L: ['DB:DLC2ArmorChitinLightCuirass', 'DB:DLC2ArmorChitinLightBoots', 'DB:DLC2ArmorChitinLightGauntlets', 'DB:DLC2ArmorChitinLightHelmet', 'DB:DLC2ArmorChitinShield', '!CL:CloakCrimson'],
      H: ['!DB:DLC2ArmorBonemoldCuirassGuard', 'DB:DLC2ArmorBonemoldHelmet', 'DB:DLC2ArmorBonemoldBoots', 'DB:DLC2ArmorBonemoldGauntlets', 'DB:DLC2ArmorBonemoldShield', '!CL:CloakCrimson']
    },
    veteran_guard: {
      L: ['IA:IABoiledChitinLCuirass', 'IA:IABoiledChitinLBoots', 'IA:IABoiledChitinLGauntlets', 'IA:IABoiledChitinLHelmet', 'IA:IABoiledChitinLShield', '!CL:CloakCrimson'],
      H: ['DB:DLC2ArmorBonemoldCuirassVariant01', 'DB:DLC2ArmorBonemoldHelmet', 'DB:DLC2ArmorBonemoldBoots', 'DB:DLC2ArmorBonemoldGauntlets', 'DB:DLC2ArmorBonemoldShield', '!CL:CloakCrimson']
    },
    sergeant: {
      L: ['DB:DLC2ArmorChitinLightCuirass', 'DB:DLC2ArmorChitinLightBoots', 'DB:DLC2ArmorChitinLightGauntlets', 'BSM:BSMChitinHelmet', '!CL:CloakCrimsonLinen'],
      H: ['DB:DLC2ArmorBonemoldImprovedCuirass', 'DB:DLC2ArmorBonemoldImprovedHelmet', 'DB:DLC2ArmorBonemoldImprovedBoots', 'DB:DLC2ArmorBonemoldImprovedGauntlets', 'DB:DLC2ArmorBonemoldImprovedShield', '!CL:CloakCrimsonLinen']
    },
    quartermaster: { L: ['IA:IABoiledChitinLCuirass', 'IA:IABoiledChitinLBoots', 'IA:IABoiledChitinLGauntlets', 'CL:CloakBrownLinen'], H: ['DB:DLC2ArmorBonemoldCuirassVariant02', 'DB:DLC2ArmorBonemoldBoots', 'DB:DLC2ArmorBonemoldGauntlets', 'CL:CloakBrownLinen'] },
    court_mage: { clothes: trib('Unarmored', 'Red', false) },
    captain: { L: [...trib('Light', 'Red', true)], H: ['DB:DLC2ArmorChitinHeavyCuirass', 'DB:DLC2ArmorChitinHeavyHelmet', 'DB:DLC2ArmorChitinHeavyBoots', 'DB:DLC2ArmorChitinHeavyGauntlets', '!CL:CloakCrimsonLinen'] },
    commander: { L: [...trib('Light', 'Black', true)], H: ['IA:IABoiledChitinHCuirass', 'IA:IABoiledChitinHHelmet', 'IA:IABoiledChitinHBoots', 'IA:IABoiledChitinHGauntlets', 'IA:IABoiledChitinHShield', '!CL:CloakCrimsonLinen'] },
    thane: { clothes: ['DB:DLC2ClothesFineClothes02', '!CL:CloakCrimsonLinen'] },
    sworn_sword: { L: [...trib('Light', 'White', true)], H: [...trib('Heavy', 'Red', true)] },
    housecarl: { L: [...trib('Light', 'Blue', true)], H: [...trib('Heavy', 'Black', true)] },
    steward: { clothes: ['SK:ClothesFineClothes02', 'SK:ClothesFineBoots02'] },
    jarl: { clothes: [...trib('Unarmored', 'Black', false), '!CL:CloakCrimsonLinen'] }
  }, HOLD_PERKS),
  signature: { from: 'guard', perks: ['Haggling00'] }
};

stones.skaal_village = {
  ranks: withPerks({
    citizen: { clothes: ['DB:DLC2SkaalVillagerOutfit', 'DB:DLC2ClothesSkaalBoots'] },
    recruit: { L: ['SEN:TH_Fur2Cuirass', 'SEN:TH_Fur2Boots', 'SEN:TH_Fur2Gauntlets', 'SEN:TH_Fur2Helmet'], H: ['SEN:TH_Iron1Cuirass', 'SEN:TH_Iron1Boots', 'SEN:TH_Iron1Gauntlets', 'SEN:TH_Iron1Helmet'] },
    guard: { L: ['SEN:TH_Fur1Cuirass', 'SEN:TH_Fur1Boots', 'SEN:TH_Fur1Gauntlets', 'SEN:TH_Fur1Helmet', 'SEN:TH_Fur1Shield'], H: ['SEN:TH_Iron2Cuirass', 'SEN:TH_Iron2Boots', 'SEN:TH_Iron2Gauntlets', 'SEN:TH_Iron2Helmet', 'SEN:TH_Iron2Shield'] },
    veteran_guard: { L: ['SEN:TH_Hide1Cuirass', 'SEN:TH_Hide1Boots', 'SEN:TH_Hide1Gauntlets', 'SEN:TH_Hide1Helmet'], H: ['IA:IAPrimitiveNordHeavyCuirass', 'IA:IAPrimitiveNordHeavyBoots', 'IA:IAPrimitiveNordHeavyGauntlets', 'IA:IAPrimitiveNordHeavyHelmet'] },
    sergeant: { L: ['SEN:TH_Hide1CuirassStudded', 'SEN:TH_Hide1Boots', 'SEN:TH_Hide1Gauntlets', 'SEN:TH_Hide1Helmet', 'SEN:TH_ComFur'], H: ['SEN:TH_Iron3Cuirass', 'SEN:TH_Iron3Boots', 'SEN:TH_Iron3Gauntlets', 'SEN:TH_Iron3Helmet'] },
    quartermaster: { L: ['IA:IAPrimitiveNordLightCuirass', 'IA:IAPrimitiveNordLightBoots', 'IA:IAPrimitiveNordLightGauntlets', 'IA:IAPrimitiveNordLightHelmet'], H: ['SEN:TH_Iron4Cuirass', 'SEN:TH_Iron4Boots', 'SEN:TH_Iron4Gauntlets', 'SEN:TH_Iron4Helmet'] },
    court_mage: { clothes: ['!IA:IAShamanURobe', 'IA:IAShamanUHelm', 'IA:IAShamanUBoots', 'IA:IAShamanUGloves'] },
    captain: { L: ['IA:IASnowBearCuirass', 'IA:IASnowBearBoots', 'IA:IASnowBearGauntlets', 'IA:IASnowBearHelmet', 'IA:IASnowBearShield'], H: ['SEN:TH_Nord1Cuirass', 'SEN:TH_Nord1Boots', 'SEN:TH_Nord1Gauntlets', 'SEN:TH_Nord1Shield'] },
    commander: { L: ['IA:IAHunterCuirass', 'IA:IAHunterBoots', 'IA:IAHunterBracers', 'IA:IASnowBearHelmet', 'SEN:TH_ComFurA'], H: ['DB:DLC2ArmorNordicHeavyCuirass', 'DB:DLC2ArmorNordicHeavyBoots', 'DB:DLC2ArmorNordicHeavyGauntlets', 'DB:DLC2ArmorNordicHeavyHelmet', 'DB:DLC2ArmorNordicShield'] },
    thane: { clothes: ['DB:DLC2ClothesSkaalCoat', 'DB:DLC2ClothesSkaalHat', 'DB:DLC2ClothesSkaalBoots', 'DB:DLC2ClothesSkaalGloves'] },
    sworn_sword: { L: ['SEN:TH_Leather1Cuirass', 'SEN:TH_Leather1Boots', 'SEN:TH_Leather1Gauntlets', 'SEN:TH_Leather1Helmet', 'SEN:TH_ComFurA'], H: ['SEN:TH_Nord2Cuirass', 'SEN:TH_Nord2Boots', 'SEN:TH_Nord2Gauntlets', 'SEN:TH_Nord2Shield'] },
    housecarl: { L: ['DB:DLC2ArmorStalhrimLightCuirass', 'DB:DLC2ArmorStalhrimLightBoots', 'DB:DLC2ArmorStalhrimLightGauntlets', 'DB:DLC2ArmorStalhrimLightHelmet', 'DB:DLC2ArmorStalhrimShield'], H: ['DB:DLC2ArmorStalhrimHeavyCuirass', 'DB:DLC2ArmorStalhrimHeavyBoots', 'DB:DLC2ArmorStalhrimHeavyGauntlets', 'DB:DLC2ArmorStalhrimHeavyHelmet'] },
    steward: { clothes: ['DB:DLC2ClothesSkaalCoat', 'DB:DLC2ClothesSkaalBoots', 'DB:DLC2ClothesSkaalGloves', 'DB:DLC2SkaalAmulet'] },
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
