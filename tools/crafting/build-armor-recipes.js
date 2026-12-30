#!/usr/bin/env node
/**
 * Builds Oathbound_Misc.esp: the material tier perks, every
 * forge/smelter/tanning/tempering recipe in the load order gated by the
 * crafter's profession tier, a recipe for every playable armor piece of the
 * hosted mods that had none, and Eastmarch names for Stormcloak gear. Also
 * writes skymp/gamemode/data/gear-tiers.json for the server's equip gate.
 *
 * SkyMP crafts from COBJ records server-side (CraftService) and treats
 * HasPerk as true there; the client hides a recipe until the tier perk is
 * owned, and skills-service.js grants the tier perks from skill levels.
 *
 * How each recipe is chosen, in order:
 *   1. sibling: another armor with the same name (colour suffix " - X"
 *      dropped), weight class and slot already has a forge/tanning recipe in
 *      some plugin -> same inputs, bench and perk conditions (e.g. every
 *      painted Immersive Armors shield copies the plain one);
 *   2. vanilla: the vanilla forge recipe of the same material keyword, slot
 *      and weight class, closest in armor rating; else the same slot and
 *      weight class at the closest armor rating (comparable tier);
 *   3. design: cloth at the tanning rack (linen wrap, leather, leather
 *      strips), cloaks like Cloaks of Skyrim's own recipes, jewelry at the
 *      forge with a gold ingot and the gem it is named after.
 *
 * Benches follow the profession: Outfitters make light armor at the tanning
 * rack and clothing at the loom (More Craftable Equipment's keyword, when MCE
 * is in the load order), Metal Workers at the forge. Looms from looms.json are
 * placed in the world. The SkyUI TIER and SKILL columns come from the
 * Inventory Injector file written next to the plugin.
 *
 * Ebony is left out unless EBONY_ENABLED=true (core/gear-tiers.js): recipes for
 * ebony items go on a keyword no bench has, and everything else that asked for
 * ebony ingots, or gave them back at the smelter, uses refined malachite.
 *
 * The recipe copies staff rules use (build-free-recipes.js) and the A Tale of
 * Two Moons race changes (tools/mods/build-race-patch.js) are added at the end.
 *
 * Merged mods: the plugins listed in merged.json (kept in merged/, not in the
 * load order) are copied into this plugin: their armor, armor addons,
 * weapons, statics and texture sets get ids of this plugin (kept in
 * merged.json so they never change) and their recipes are gated like any
 * other. merged.json also says which of them bring their loot lists and
 * outfits (`lists`), and by editor id prefix the tier of a piece (`tiers`),
 * what is never made (`neverMade`) and what improves it (`temperWith`).
 * Their meshes and textures go in skymp/client-mods by hand.
 *
 * starting-recipes.json holds plain first recipes for items no plugin makes, for
 * staff to tune in F8, and the plugin recipes (`unlock`) that lose their quest,
 * perk and setting conditions. The ids in it are saved with staff changes: only
 * add at the end.
 *
 * Skipped (never crafted): non-playable records, race/NPC skins, enchanted
 * template variants (TNAM) and other enchanted copies or uniques (craft the
 * plain piece and enchant it), unnamed records, test items, worn "Aged"
 * loot copies of vanilla pieces, child clothing, and quest/rank outfits.
 *
 * Usage: node tools/crafting/build-armor-recipes.js [--no-install]
 *   writes tools/crafting/dist/Oathbound_Misc.esp,
 *   tools/crafting/armor-recipes-report.md, and copies the plugin into
 *   skymp/client-mods unless --no-install.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { scan, VANILLA, CLIENT_MODS, GAME_DATA, SETTINGS, locate } = require('./scan');
const { readPlugin, readFields, zstring: zread } = require('./esp-read');
const { loadStrings } = require('./strings');
const freeRecipes = require('./build-free-recipes');
const { blankPotions } = require('./build-blank-potions');
const { firstAid } = require('./build-first-aid');
const { writtenTexts } = require('./build-written-texts');
const racePatch = require('../mods/build-race-patch');
const starting = require('./starting-recipes.json');

const PLUGIN = 'Oathbound_Misc.esp';
const GEAR_FILE = path.join(__dirname, '..', '..', 'skymp', 'gamemode', 'data', 'gear-tiers.json');
const gearTiers = require('../../skymp/gamemode/core/gear-tiers');
const GATED_BENCHES = new Set(['CraftingSmithingForge', 'CraftingSmithingSkyforge', 'DLC1CraftingDawnguard', 'DLC1LD_CraftingForgeAetherium',
  'CraftingTanningRack', 'CraftingSmelter', 'CraftingSmithingArmorTable', 'CraftingSmithingSharpeningWheel', 'CoSWheelCrafting', 'MCE_CraftingLoom']);
const DIST = path.join(__dirname, 'dist');
const REPORT = path.join(__dirname, 'armor-recipes-report.md');
const FIRST_LOCAL_ID = 0x800;
const LAST_LOCAL_ID = 0xfff;
const FORM_VERSION = 44;

/** More Craftable Equipment loads after this plugin, so it is never a master: its loom keyword lives in Update.esm's range. */
const MCE_PLUGIN = 'MoreCraftableEquipment.esp';
const LOOM_KEYWORD = 'update.esm|6ce000';
/** The loom furniture MCE uses (a tanning rack with MCE's loom model), rebuilt here so looms can be placed from this plugin. */
const LOOM_FURN_LOCAL = 0xff0;
const LOOM_FURN_KEYWORDS = ['skyrim.esm|727a0', 'skyrim.esm|a56d8', 'skyrim.esm|6e9c7', LOOM_KEYWORD];
const LOOM_FURN_KNAM = 'skyrim.esm|13794';
const LOOMS_FILE = path.join(__dirname, 'looms.json');
/** Inventory Injector rules: the TIER and SKILL columns of the SkyUI inventory (Interface/skyui/config.txt). */
const INJECTOR_FILE = path.join(CLIENT_MODS, 'SKSE', 'Plugins', 'InventoryInjector', 'Oathbound_Misc.json');
const SKILL_NAMES = Object.freeze({ heavy_armor: 'Heavy Armor', light_armor: 'Light Armor', one_handed: 'One-Handed', two_handed: 'Two-Handed', archery: 'Archery' });
/** Benches where gear is made; the bench follows the profession that makes it. */
const MAKING_BENCHES = new Set(['CraftingSmithingForge', 'CraftingSmithingSkyforge', 'DLC1CraftingDawnguard', 'CraftingTanningRack', 'CoSWheelCrafting', 'MCE_CraftingLoom']);
const WRLD_FORM_FIELDS = new Set(['XLCN', 'WNAM', 'CNAM', 'NAM2', 'NAM3', 'ZNAM', 'XEZN', 'INAM', 'LTMP']);
const CELL_FORM_FIELDS = new Set(['LTMP', 'XLCN', 'XCWT', 'XOWN', 'XILL', 'XCCM', 'XCAS', 'XEZN', 'XCMO', 'XCIM']);

/** Mods merged into this plugin; their ids count down from just under the looms. */
const MERGE_DIR = path.join(__dirname, 'merged');
const MERGE_FILE = path.join(__dirname, 'merged.json');
const MERGE_LAST_ID = 0xfef;
/** Mods in merged.json `highIds` count up from here, above the recipe copies. */
const MERGE_HIGH_ID = 0x8000;
const LIST_TYPES = new Set(['LVLI', 'OTFT']);
const MERGE_TYPES = new Set(['ARMO', 'ARMA', 'WEAP', 'STAT', 'TXST', 'COBJ', ...LIST_TYPES]);
/** Fields holding one form id, per merged record type (KWDA, alternate textures, CRDT and STAT DNAM are handled apart). */
const MERGE_FORM_FIELDS = {
  ARMO: new Set(['EITM', 'YNAM', 'ZNAM', 'ETYP', 'BIDS', 'BAMT', 'RNAM', 'MODL', 'TNAM']),
  ARMA: new Set(['RNAM', 'MODL', 'SNDD', 'NAM0', 'NAM1', 'NAM2', 'NAM3', 'ONAM']),
  WEAP: new Set(['EITM', 'ETYP', 'BIDS', 'BAMT', 'INAM', 'WNAM', 'SNAM', 'XNAM', 'NAM7', 'TNAM', 'NAM9', 'NAM8', 'UNAM', 'CNAM']),
  STAT: new Set(),
  TXST: new Set(),
  LVLI: new Set(['LVLG'])
};
const ALT_TEXTURES = /^MO[D2-5]S$/;

const FN_HAS_PERK = 448;
/** Oathbound_Core.esp places the Carpentry Bench furniture that carries this keyword. */
const CARPENTRY_KEYWORD = 'OB_CraftingCarpentryBench';
const GOLD_COIN = 'skyrim.esm|f';
const CARPENTRY_KEYWORD_LOCAL = 0x80f;
/** The Innkeeping tier perks came later than the others, so they are up here. */
const INNKEEPING_PERK_LOCAL = 0x22f000;
/** Sorcerer's charcoal is made at the kiln: Oathbound_Core.esp has the recipe. */
const SMELTER_CHARCOAL = 'sorcerer.esp|b7118';
const FN_GET_ITEM_COUNT = 47;
const WOOD_INPUT = /^(Firewood01|BYOHMaterialLog|BYOHMaterialWoodPlanks)$/i;
/** Tools a carpenter makes, whatever they are made of. */
const CARPENTRY_TOOL = /pickaxe|woodcutter|hatchet|log ?splitter|fishing ?rod/i;
const FISHING_ROD = /fishing ?rod/i;
/** The better rods wait for a fishing quest to unlock them (globals); here the Carpentry tier does it. */
const ROD_UNLOCKS = new Set(['aa4', 'ab4', 'ab5'].map((id) => `ccbgssse001-fish.esm|${id}`));
const FN_GET_GLOBAL_VALUE = 74;
const CARPENTRY_STAFF = /quarterstaff|battle ?staff/i;
/** Staffs worn on the back are armor records: Battlemage Staff. */
const CARPENTRY_WORN_STAFF = /battle ?mage ?staff/i;
const METAL_INPUT = /ingot|ore/i;
/** Wooden goods the hosted plugins have no recipe for, and bows a later plugin leaves at the forge. */
const WOODWORK = [
  ['skyrim.esm|e3c16', 'Pickaxe', [['IngotIron', 2], ['Firewood01', 2]]],
  ['skyrim.esm|2f2f4', 'WoodcuttersAxe', [['IngotIron', 1], ['Firewood01', 2]]],
  ['skyrim.esm|3b562', 'LongBow', [['Firewood01', 3], ['LeatherStrips', 1]]],
  ['skyrim.esm|13985', 'HuntingBow', [['Firewood01', 4], ['LeatherStrips', 1]]],
  ['hearthfires.esm|4d91', 'WoodenSword', [['Firewood01', 2]]],
  ['skyrim.esm|be11f', 'StaffDestruction', [['Firewood01', 4], ['ingotSilver', 1], ['LeatherStrips', 1]]],
  ['skyrim.esm|7e647', 'StaffConjuration', [['Firewood01', 4], ['ingotSilver', 1], ['LeatherStrips', 1]]],
  ['skyrim.esm|7e646', 'StaffAlteration', [['Firewood01', 4], ['ingotSilver', 1], ['LeatherStrips', 1]]],
  ['skyrim.esm|7a91b', 'StaffIllusion', [['Firewood01', 4], ['ingotSilver', 1], ['LeatherStrips', 1]]],
  ['skyrim.esm|51b0c', 'StaffRestoration', [['Firewood01', 4], ['ingotSilver', 1], ['LeatherStrips', 1]]],
  ['dragonborn.esm|26232', 'NordicBow', null, 'DLC2NordicBow'],
  ['dragonborn.esm|26231', 'StalhrimBow', null, 'DLC2StalhrimBow'],
  ['skyrim.esm|cc399', 'ForswornBow', [['IngotSteel', 2]], 'ForswornBow'],
  ['skyrim.esm|38340', 'FalmerBow', [['IngotIron', 1], ['ChaurusChitin', 1]], 'FalmerBow']
];
/**
 * Better locks for parcel doors (LOCK_TIERS in skymp/gamemode/core/parcel-locks.js),
 * forged from Hearthfire's Lock. The ids are in players' packs: never change them.
 */
const LOCK_FIRST_LOCAL = 0xffb;
const BASE_LOCK = 'hearthfires.esm|3012';
const LOCKS = [
  ['apprentice', 'Apprentice', 50, [['IngotSteel', 2], ['IngotCorundum', 1]]],
  ['adept', 'Adept', 120, [['IngotDwarven', 2], ['ingotSilver', 1]]],
  ['expert', 'Expert', 250, [['IngotQuicksilver', 2], ['IngotOrichalcum', 1]]],
  ['master', 'Master', 500, [['IngotEbony', 2], ['IngotMalachite', 1]]]
];
/** The pile of cut wood woodcutting-service.js leaves at the end of a sawmill. The id is saved in the world: never change it. */
const FIREWOOD_PILE_LOCAL = 0xfff;
const TEMPER_BENCHES = new Set(['CraftingSmithingArmorTable', 'CraftingSmithingSharpeningWheel']);
/** Benches that exist as furniture in the world; mod-only benches are not reused. */
const KNOWN_BENCHES = new Set(['CraftingSmithingForge', 'CraftingTanningRack', 'CraftingSmithingSkyforge', 'DLC1CraftingDawnguard']);
const VANILLA_MASTERS = ['skyrim.esm', 'update.esm', 'dawnguard.esm', 'hearthfires.esm', 'dragonborn.esm'];

/** Quest, rank and joke outfits: no recipe in vanilla either. */
const QUEST_ITEMS = [
  /^CWIMGBootsArchmage$/, /^CWIArchmagesGloves$/, /^ClothesCWIMGRobesArchMageHood$/,
  /^MAG_Emperors/, /HeldJournal/i
];

/** Faction and court pieces no plugin has a recipe for. Holdstone ranks used to be handed them. */
const FACTION_PIECES = new Set([
  ...['36a44', '36a45', '36a46', '36584', '36583', '42be9', '36585', '108540', '10853f', '108541', '108542', 'e9eb5', 'ad5a0', '10cee4'].map((id) => `skyrim.esm|${id}`),
  ...['50c5', '50c6', '50c7', '11baf', '1989e'].map((id) => `dawnguard.esm|${id}`),
  ...['376df', '1cda9', '39d4a'].map((id) => `dragonborn.esm|${id}`),
  ...['17b9b6', '17b9b5', '837d4', '837d3', '143e50', '13ed4e'].map((id) => `waccf_armor and clothing extension.esp|${id}`)
]);

// ── Classification ──────────────────────────────────────────────────────────

function has(a, ...edids) { return edids.some((e) => a.kwEdids.includes(e)); }

/** Worn over the armor: slot 46, or named like one (but "Stormcloak" is a faction). */
function isCloak(a) {
  return (a.slots & 0x10000) !== 0 || /\bcloak\b|\bcape\b|mantle|shroud|tribal wrap/i.test(a.name || '');
}

const MATERIAL_KW = /ArmorMateri[ae]l/;
/** Colour suffixes that make a variant of the same piece ("Bandana - Black"). */
const COLOUR = /^(black|blue|green|red|white|yellow|magenta|brown|grey|gray|orange|purple|pink|crimson)$/i;

function slotClass(a) {
  if (has(a, 'ClothingPouch')) return 'pouch';
  if (has(a, 'ArmorShield') || (a.slots & 0x200)) return 'shield';
  if (has(a, 'ArmorJewelry')) {
    if (has(a, 'ClothingRing') || (a.slots & 0x40)) return 'ring';
    if (has(a, 'ClothingCirclet') || (a.slots & 0x1000)) return 'circlet';
    return 'necklace';
  }
  if (has(a, 'ArmorCuirass', 'ClothingBody')) return 'body';
  if (has(a, 'ArmorHelmet', 'ClothingHead', 'ClothingCirclet')) return 'head';
  if (has(a, 'ArmorGauntlets', 'ClothingHands')) return 'hands';
  if (has(a, 'ArmorBoots', 'ClothingFeet')) return 'feet';
  if (isCloak(a)) return 'cloak';
  if (a.slots & 0x4) return 'body';
  if (a.slots & 0x1003) return 'head';
  if (a.slots & 0x8) return 'hands';
  if (a.slots & 0x80) return 'feet';
  if (has(a, 'ClothingNecklace') || (a.slots & 0x20)) return 'necklace';
  return 'other';
}

function skipReason(a, skins) {
  if (a.recFlags & 0x4 || a.bodyFlags & 0x10) return 'non-playable';
  if (skins.has(a.key)) return 'race/NPC skin';
  if (a.template) return 'enchanted or leveled variant of another armor (TNAM)';
  if (!a.name) return 'no name (not an inventory item)';
  if (/\btest\b|TEMP/i.test(`${a.edid} ${a.name}`)) return 'test item';
  if (QUEST_ITEMS.some((re) => re.test(a.edid))) return 'quest or rank outfit';
  if (/child/i.test(a.edid)) return 'child clothing';
  if (a.enchanted && !has(a, 'ClothingPouch')) return 'enchanted (unique, or an enchanted copy of a plain piece)';
  if (/^Aged /.test(a.name)) return 'worn "Aged" loot copy of a vanilla piece that has a recipe';
  return null;
}

/** Name with a colour suffix dropped; other suffixes ("Cloak - Riften Linen") are different pieces. */
function normName(n) {
  const m = /^(.*?)\s+-\s+(\S+)$/.exec(n);
  return (m && COLOUR.test(m[2]) ? m[1] : n).toLowerCase().trim();
}

const NAME_MATERIALS = [
  [/leather/i, 'ArmorMaterialLeather'], [/\b(hide|fur)\b/i, 'ArmorMaterialHide'],
  [/\bsteel\b/i, 'ArmorMaterialSteel'], [/\biron\b/i, 'ArmorMaterialIron']
];

/** Vanilla pieces a tier fallback may copy: common forge materials, no dragon/daedric/Creation Club. */
const TIER_TEMPLATES = /^Armor(Hide|Leather|Studded|Elven|Scaled|Glass|Iron|IronBanded|Steel|SteelPlate|Dwarven|Orcish|Ebony)(Cuirass|Helmet|Gauntlets|Boots|Shield)$/;

// ── Recipe sources ──────────────────────────────────────────────────────────

function main() {
  const install = !process.argv.includes('--no-install');
  // A master must load before the plugin, so only read what loads before it.
  const order = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).loadOrder;
  const at = order.findIndex((n) => n.toLowerCase() === PLUGIN.toLowerCase());
  const merge = loadMerged();
  const s = scan({ exclude: at >= 0 ? order.slice(at) : [PLUGIN], extra: merge.extra });
  for (const k of merge.skipKeys) { s.armors.delete(k); s.weapons.delete(k); }
  s.cobjs = s.cobjs.filter((c) => !merge.skipKeys.has(c.key) && !merge.skipKeys.has(c.out));
  const selfKey = PLUGIN.toLowerCase();
  const canon = merge.canon;
  // Plugins after this one cannot be its masters, but the server's lists cover them too.
  const all = scan({ exclude: [PLUGIN] });
  const lateItems = (table) => [...all[table]].filter(([k]) => !s[table].has(k)).map(([key, x]) => ({ ...x, key }));
  const kw = (k) => s.keywords.get(k) || '';
  const vanillaMisc = (edid) => {
    const k = s.misc.get(edid);
    if (!k || !VANILLA_MASTERS.includes(k.split('|')[0])) throw new Error(`vanilla item ${edid} not found`);
    return k;
  };
  const vanillaKw = (edid) => {
    const k = s.kwByEdid.get(edid);
    if (!k) throw new Error(`keyword ${edid} not found`);
    return k;
  };
  const M = {
    linen: vanillaMisc('RuinsLinenPile01'),
    leather: vanillaMisc('Leather01'),
    strips: vanillaMisc('LeatherStrips'),
    iron: vanillaMisc('IngotIron'),
    gold: vanillaMisc('IngotGold'),
    silver: vanillaMisc('ingotSilver'),
    dwarven: vanillaMisc('IngotDwarven')
  };
  const GEMS = { ruby: 'GemRuby', sapphire: 'GemSapphire', emerald: 'GemEmerald', diamond: 'GemDiamond', garnet: 'GemGarnet', amethyst: 'GemAmethyst' };
  const FORGE = vanillaKw('CraftingSmithingForge');
  const TANNING = vanillaKw('CraftingTanningRack');
  const loomOn = order.some((n) => n.toLowerCase() === MCE_PLUGIN.toLowerCase());
  const looms = loomOn ? JSON.parse(fs.readFileSync(LOOMS_FILE, 'utf8')).looms : [];

  // ── Ebony ─────────────────────────────────────────────────────────────────
  const ebonyKeys = new Set();
  for (const table of ['armors', 'weapons', 'ammo']) {
    for (const x of [...[...s[table]].map(([key, v]) => ({ ...v, key })), ...lateItems(table)]) if (!s.skins.has(x.key) && gearTiers.isEbonyItem(x)) ebonyKeys.add(x.key);
  }
  for (const [edid, key] of s.misc) if (gearTiers.isEbonyItem({ edid })) ebonyKeys.add(key);
  const EBONY_INGOT = vanillaMisc('IngotEbony');
  const MALACHITE = vanillaMisc('IngotMalachite');
  const ebonyOut = !gearTiers.ebonyEnabled();
  const ebonyCounts = { hidden: 0, swapped: 0, givesMalachite: 0 };
  /** Inputs with malachite for the ebony ingots, one entry per item. */
  function swapEbony(items) {
    if (!ebonyOut || !items.some((i) => i.item === EBONY_INGOT)) return items;
    const out = [];
    for (const { item, count } of items) {
      const want = item === EBONY_INGOT ? MALACHITE : item;
      const same = out.find((i) => i.item === want);
      if (same) same.count += count; else out.push({ item: want, count });
    }
    return out;
  }
  /** The same recipe without ebony: hidden when it makes or takes an ebony item. */
  function withoutEbony(c) {
    const takes = c.items.filter((i) => ebonyKeys.has(i.item));
    const gives = ebonyKeys.has(c.out);
    if (!takes.length && !gives) return c;
    if (takes.some((i) => i.item !== EBONY_INGOT) || (gives && (c.out !== EBONY_INGOT || takes.length))) { ebonyCounts.hidden++; return { ...c, hidden: true }; }
    const items = swapEbony(c.items);
    // Both ingots are Skyrim.esm's, so the plugin's own index of it stays.
    const local = parseInt(MALACHITE.split('|')[1], 16);
    const toMalachite = (d) => { const b = Buffer.from(d); b.writeUInt32LE(((b.readUInt32LE(0) & 0xff000000) | local) >>> 0, 0); return b; };
    const refOf = (id) => { const hi = id >>> 24; return `${(hi < c.masters.length ? c.masters[hi] : c.plugin).toLowerCase()}|${(id & 0xffffff).toString(16)}`; };
    const raw = [];
    const done = new Set();
    for (const f of c.raw) {
      if (f.type === 'COCT') { raw.push({ type: 'COCT', data: u32(items.length) }); continue; }
      if (f.type === 'CNTO') {
        const from = refOf(f.data.readUInt32LE(0));
        const item = from === EBONY_INGOT ? MALACHITE : from;
        if (done.has(item)) continue;
        done.add(item);
        const data = Buffer.from(from === EBONY_INGOT ? toMalachite(f.data) : f.data);
        data.writeInt32LE(items.find((i) => i.item === item).count, 4);
        raw.push({ type: 'CNTO', data });
        continue;
      }
      raw.push(f.type === 'CNAM' && gives ? { type: 'CNAM', data: toMalachite(f.data) } : f);
    }
    if (gives) ebonyCounts.givesMalachite++; else ebonyCounts.swapped++;
    return { ...c, items, raw, out: gives ? MALACHITE : c.out, noEbony: true };
  }
  if (ebonyOut) s.cobjs = s.cobjs.map(withoutEbony);

  // Outputs that already have a (non-temper) recipe somewhere.
  const making = s.cobjs.filter((c) => c.bench && !TEMPER_BENCHES.has(kw(c.bench)));
  const crafted = new Map();
  for (const c of making) if (!crafted.has(c.out)) crafted.set(c.out, c);

  // Sibling index: normalized name + type + slot -> recipe (only benches that exist in the world).
  const siblings = new Map();
  for (const c of making) {
    const a = s.armors.get(c.out);
    if (!a || !a.name || !KNOWN_BENCHES.has(kw(c.bench))) continue;
    const id = `${normName(a.name)}|${a.armorType}|${slotClass(a)}`;
    const list = siblings.get(id) || [];
    list.push({ cobj: c, armor: a });
    siblings.set(id, list);
  }

  // Vanilla forge recipes for vanilla armor, by material keyword and by type/slot.
  const vanillaByMat = new Map();
  const vanillaByType = new Map();
  for (const c of making) {
    if (kw(c.bench) !== 'CraftingSmithingForge') continue;
    const a = s.armors.get(c.out);
    if (!a || !VANILLA.has(a.origin) || !VANILLA.has(c.key.split('|')[0]) || a.armorType === 2) continue;
    const sc = slotClass(a);
    const entry = { cobj: c, armor: a };
    const t = `${a.armorType}|${sc}`;
    if (TIER_TEMPLATES.test(a.edid)) (vanillaByType.get(t) || vanillaByType.set(t, []).get(t)).push(entry);
    for (const k of a.kwEdids) {
      if (!MATERIAL_KW.test(k)) continue;
      const id = `${k}|${a.armorType}|${sc}`;
      (vanillaByMat.get(id) || vanillaByMat.set(id, []).get(id)).push(entry);
    }
  }
  const closest = (list, rating) => list.slice().sort((x, y) => Math.abs(x.armor.rating - rating) - Math.abs(y.armor.rating - rating))[0];

  const perkConds = (c) => c.conds.filter((x) => x.fn === FN_HAS_PERK && !x.useGlobal);

  function designRecipe(a, sc) {
    const text = `${a.name} ${a.edid}`;
    const gem = Object.keys(GEMS).find((g) => new RegExp(g, 'i').test(text));
    const items = [];
    const add = (item, count) => items.push({ item, count });
    if (sc === 'ring' || sc === 'necklace' && has(a, 'ArmorJewelry') || sc === 'circlet') {
      add(/gold/i.test(a.name) ? M.gold : /silver/i.test(a.name) ? M.silver : /dwemer|dwarven|siege|boiler/i.test(text) ? M.dwarven : M.gold, 1);
      if (gem) add(vanillaMisc(GEMS[gem]), 1);
      return { bench: FORGE, items, conds: [], how: 'design: jewelry at the forge' };
    }
    const fur = /hide|fur|pelt|blanket|bear|wolf|leather/i.test(text) && !/linen/i.test(text) || has(a, 'ArmorMaterialHide') && !/linen/i.test(text);
    if (sc === 'cloak') {
      if (/collar|scarf/i.test(text)) {
        add(fur ? M.leather : M.linen, 1); add(M.strips, 1);
        return { bench: TANNING, items, conds: [], how: 'design: collar at the tanning rack' };
      }
      if (fur) { add(M.leather, 4); add(M.strips, 2); }
      else { add(M.linen, 3); add(M.strips, 1); }
      if (/gold/i.test(text)) add(M.gold, 1);
      else if (/silver/i.test(text)) add(M.silver, 1);
      return { bench: TANNING, items, conds: [], how: `design: ${fur ? 'hide' : 'cloth'} cloak at the tanning rack` };
    }
    if (sc === 'pouch') { add(M.leather, 1); add(M.strips, 2); return { bench: TANNING, items, conds: [], how: 'design: leather pouch at the tanning rack' }; }
    const rich = has(a, 'ClothingRich') || /noble|jarl|fine|ornate|embroidered|embellished/i.test(text);
    switch (sc) {
      case 'body': add(M.linen, rich ? 4 : 3); add(M.strips, 1); break;
      case 'feet': add(M.leather, 1); add(M.strips, 1); break;
      case 'head':
      case 'hands':
      case 'necklace':
      default:
        add(fur ? M.leather : M.linen, 1); add(M.strips, 1);
    }
    if (rich) add(M.gold, 1);
    return { bench: TANNING, items, conds: [], how: `design: ${rich ? 'fine ' : ''}clothing at the tanning rack` };
  }

  function chooseRecipe(a) {
    const sc = slotClass(a);
    const sib = siblings.get(`${normName(a.name)}|${a.armorType}|${sc}`);
    if (sib && sib.length) {
      const pick = sib.find((x) => x.armor.origin === a.origin) || sib[0];
      return { bench: pick.cobj.bench, items: pick.cobj.items, conds: perkConds(pick.cobj), count: pick.cobj.count, how: `sibling: ${pick.armor.name} (${pick.cobj.plugin})` };
    }
    if (a.armorType === 0 || a.armorType === 1) {
      for (const k of a.kwEdids) {
        if (!MATERIAL_KW.test(k)) continue;
        const list = vanillaByMat.get(`${k}|${a.armorType}|${sc}`);
        if (list) {
          const v = closest(list, a.rating);
          return { bench: v.cobj.bench, items: v.cobj.items, conds: perkConds(v.cobj), how: `vanilla material: ${v.armor.edid}` };
        }
      }
      // No material keyword with a vanilla recipe: the name often says it ("Corsair Leather Boots").
      const hint = NAME_MATERIALS.find(([re]) => re.test(a.name));
      const hinted = hint && vanillaByMat.get(`${hint[1]}|${a.armorType}|${sc}`);
      if (hinted) {
        const v = closest(hinted, a.rating);
        return { bench: v.cobj.bench, items: v.cobj.items, conds: perkConds(v.cobj), how: `vanilla material (from the name): ${v.armor.edid}` };
      }
      const list = vanillaByType.get(`${a.armorType}|${sc}`);
      if (list) {
        const v = closest(list, a.rating);
        return { bench: v.cobj.bench, items: v.cobj.items, conds: perkConds(v.cobj), how: `vanilla tier: ${v.armor.edid} (rating ${v.armor.rating} vs ${a.rating})` };
      }
    }
    return designRecipe(a, sc);
  }

  // ── Walk the mod armors ───────────────────────────────────────────────────
  const perMod = new Map();
  const added = [];
  const skipped = [];
  for (const a of s.armors.values()) {
    const faction = FACTION_PIECES.has(a.key);
    if (VANILLA.has(a.origin) && !faction) continue;
    const m = perMod.get(a.origin) || { plugin: a.origin, total: 0, had: 0, added: 0, skipped: 0, reasons: {} };
    perMod.set(a.origin, m);
    m.total++;
    if (crafted.has(a.key)) { m.had++; continue; }
    const why = (faction ? null : skipReason(a, s.skins)) || (merge.neverMade(a) ? 'never made (merged.json)' : null);
    if (why) {
      m.skipped++; m.reasons[why] = (m.reasons[why] || 0) + 1;
      skipped.push({ a, why });
      continue;
    }
    const r = chooseRecipe(a);
    if (ebonyOut && ebonyKeys.has(a.key)) { r.hidden = true; ebonyCounts.hidden++; } else r.items = swapEbony(r.items);
    m.added++;
    added.push({ a, r });
  }

  // ── Tiers ─────────────────────────────────────────────────────────────────
  const edidOfKey = new Map([...s.misc].map(([e, k]) => [k, e]));
  const recipeOf = new Map();
  for (const c of making) if (!recipeOf.has(c.out)) recipeOf.set(c.out, c.items);
  for (const { a, r } of added) recipeOf.set(a.key, r.items);
  const ingredientsOf = (key) => (recipeOf.get(key) || []).map((i) => edidOfKey.get(i.item)).filter(Boolean);

  const vanillaArmorTiers = [];
  for (const a of s.armors.values()) {
    if (!VANILLA.has(a.origin) || a.armorType > 1 || !TIER_TEMPLATES.test(a.edid)) continue;
    const t = gearTiers.classify({ keywords: a.kwEdids, name: a.name, edid: a.edid });
    if (t.tier) vanillaArmorTiers.push({ armorType: a.armorType, slot: slotClass(a), rating: a.rating, tier: t.tier });
  }
  const vanillaWeaponTiers = [];
  for (const w of s.weapons.values()) {
    if (!VANILLA.has(w.origin) || w.template || !/^(Iron|Steel|Elven|Dwarven|Orcish|Glass|Ebony|Daedric)/.test(w.edid)) continue;
    const t = gearTiers.classify({ keywords: w.kwEdids, name: w.name, edid: w.edid });
    if (t.tier) vanillaWeaponTiers.push({ anim: w.anim, damage: w.damage, tier: t.tier });
  }
  const nearest = (list, value) => list.slice().sort((x, y) => Math.abs(x.value - value) - Math.abs(y.value - value))[0];

  const tierOf = new Map();
  const tierCounts = {};
  function armorTier(a) {
    if (tierOf.has(a.key)) return tierOf.get(a.key);
    const set = merge.tierOf(a) || (a.template && s.armors.has(a.template) && merge.tierOf(s.armors.get(a.template)));
    if (set) { tierCounts.set = (tierCounts.set || 0) + 1; tierOf.set(a.key, set); return set; }
    tierOf.set(a.key, 'novice');
    let t = gearTiers.classify({ keywords: a.kwEdids, name: a.name, edid: a.edid, ingredients: ingredientsOf(a.key) });
    if (!t.tier && a.template && s.armors.has(a.template)) t = { tier: armorTier(s.armors.get(a.template)), by: 'template' };
    if (!t.tier && a.armorType <= 1) {
      const list = vanillaArmorTiers.filter((v) => v.armorType === a.armorType && v.slot === slotClass(a)).map((v) => ({ ...v, value: v.rating }));
      const v = list.length ? nearest(list, a.rating) : null;
      if (v) t = { tier: v.tier, by: 'rating' };
    }
    if (!t.tier) t = { tier: 'novice', by: 'default' };
    tierCounts[t.by] = (tierCounts[t.by] || 0) + 1;
    tierOf.set(a.key, t.tier);
    return t.tier;
  }
  function weaponTier(w) {
    if (tierOf.has(w.key)) return tierOf.get(w.key);
    tierOf.set(w.key, 'novice');
    let t = gearTiers.classify({ keywords: w.kwEdids, name: w.name, edid: w.edid, ingredients: ingredientsOf(w.key) });
    if (!t.tier && w.template && s.weapons.has(w.template)) t = { tier: weaponTier(s.weapons.get(w.template)), by: 'template' };
    if (!t.tier) {
      const list = vanillaWeaponTiers.filter((v) => v.anim === w.anim).map((v) => ({ ...v, value: v.damage }));
      const v = list.length ? nearest(list, w.damage) : null;
      if (v) t = { tier: v.tier, by: 'rating' };
    }
    if (!t.tier) t = { tier: 'novice', by: 'default' };
    tierCounts[t.by] = (tierCounts[t.by] || 0) + 1;
    tierOf.set(w.key, t.tier);
    return t.tier;
  }

  // Equip gate data for the server.
  const gear = {};
  const descOfKey = (key) => {
    const [owner, local] = canon(key).split('|');
    const plugin = owner === selfKey ? PLUGIN : all.order.find((n) => n.toLowerCase() === owner) || owner;
    return `${local}:${plugin}`;
  };
  for (const a of s.armors.values()) {
    const skill = gearTiers.armorSkill(a.armorType);
    if (!skill || a.recFlags & 0x4 || s.skins.has(a.key) || has(a, 'ArmorJewelry')) continue;
    gear[descOfKey(a.key)] = [skill, gearTiers.tierIndexOf(armorTier(a))];
  }
  for (const w of s.weapons.values()) {
    const skill = gearTiers.WEAPON_SKILL_BY_ANIM[w.anim];
    // A fishing rod is a weapon record, but anyone can hold one.
    if (!skill || w.recFlags & 0x4 || FISHING_ROD.test(`${w.name || ''} ${w.edid}`)) continue;
    gear[descOfKey(w.key)] = [skill, gearTiers.tierIndexOf(weaponTier(w))];
  }

  // Glass and glacial gear of the later plugins (Legionary's spears) is Master as well.
  for (const table of ['armors', 'weapons']) {
    for (const x of lateItems(table)) {
      const skill = table === 'armors' ? gearTiers.armorSkill(x.armorType) : gearTiers.WEAPON_SKILL_BY_ANIM[x.anim];
      const label = `${x.name || ''} ${x.edid} ${x.kwEdids.filter((k) => /material/i.test(k)).join(' ')}`;
      if (!skill || x.recFlags & 0x4 || all.skins.has(x.key) || !/glass|glacial/i.test(label)) continue;
      gear[descOfKey(x.key)] = [skill, gearTiers.tierIndexOf('master')];
    }
  }

  // Gear that is never found, and Daedric gear that is not made either.
  const rare = { dragon: [], daedric: [], ebony: [], saints: [] };
  const rareCache = new Map();
  function rareOf(x, table) {
    if (rareCache.has(x.key)) return rareCache.get(x.key);
    rareCache.set(x.key, null);
    if (merge.tierOf(x)) return null;
    const own = gearTiers.rareMaterial({ keywords: x.kwEdids, name: x.name, edid: x.edid })
      || (x.template && table.has(x.template) && !/bound/i.test(`${x.name} ${x.edid}`) ? rareOf(table.get(x.template), table) : null);
    rareCache.set(x.key, own);
    return own;
  }
  for (const [table, list] of [[s.armors, s.armors.values()], [s.weapons, s.weapons.values()], [new Map(), [...s.ammo].map(([key, a]) => ({ key, ...a }))]]) {
    for (const x of list) {
      const m = s.skins.has(x.key) ? null : rareOf(x, table);
      if (m) rare[m].push(descOfKey(x.key));
    }
  }

  // ── Which recipes are gated, and by what ──────────────────────────────────
  const SMITHING_PERKS = new Set(Object.keys(PERK_NAMES).filter((k) => k !== 'skyrim.esm|5218e'));
  /** Arrows, bows, crossbows, shields, staffs, wooden weapons, wood tools and all-wood goods belong to Carpentry. */
  function carpentryKind(outKey, items, benchEdid) {
    if (/charcoal/i.test(edidOfKey.get(outKey) || '')) return null;
    if (s.ammo.has(outKey)) return 'ammo';
    const w = s.weapons.get(outKey);
    if (w && (w.anim === 7 || w.anim === 9)) return 'bow';
    const a = s.armors.get(outKey);
    if (a && ((a.slots & 0x200) || has(a, 'ArmorShield'))) return 'shield';
    if (a && CARPENTRY_WORN_STAFF.test(`${a.name || ''} ${a.edid}`)) return 'wood';
    const inputs = items.map((i) => edidOfKey.get(i.item));
    if (inputs.length && inputs.every((e) => e && WOOD_INPUT.test(e))) return 'wood';
    if (w && !/Aetherium/i.test(benchEdid || '')) {
      const label = `${w.name || ''} ${w.edid}`;
      if (FISHING_ROD.test(label)) return 'rod';
      if (CARPENTRY_TOOL.test(label)) return 'wood';
      if (w.anim === 8 || CARPENTRY_STAFF.test(label)) return 'staff';
      const sum = (rx) => items.reduce((n, i) => n + (rx.test(edidOfKey.get(i.item) || '') ? i.count : 0), 0);
      if (sum(WOOD_INPUT) > sum(METAL_INPUT)) return 'staff';
    }
    return null;
  }
  function gateOf(outKey, benchEdid, items) {
    const kind = carpentryKind(outKey, items, benchEdid);
    if (kind === 'staff') return { skill: 'carpenter', tier: s.weapons.get(outKey).anim === 8 ? 'novice' : weaponTier(s.weapons.get(outKey)) };
    if (kind === 'bow' || kind === 'wood') return { skill: 'carpenter', tier: s.weapons.has(outKey) && kind === 'bow' ? weaponTier(s.weapons.get(outKey)) : 'novice' };
    if (kind === 'rod') return { skill: 'carpenter', tier: /imperial/i.test(s.weapons.get(outKey).edid) ? 'novice' : weaponTier(s.weapons.get(outKey)) };
    if (kind === 'shield') return { skill: 'carpenter', tier: armorTier(s.armors.get(outKey)) };
    if (kind === 'ammo') {
      const m = s.ammo.get(outKey);
      return { skill: 'carpenter', tier: gearTiers.classify({ name: m.name, edid: m.edid }).tier || 'novice' };
    }
    const a = s.armors.get(outKey);
    if (a) {
      // Clothing has no wear gate, so any Outfitter can make it.
      if (a.armorType === 2 && !has(a, 'ArmorJewelry')) return { skill: 'outfitter', tier: 'novice' };
      const heavy = a.armorType === 1 || (has(a, 'ArmorJewelry') && benchEdid !== 'CraftingTanningRack' && benchEdid !== 'CoSWheelCrafting');
      return { skill: heavy ? 'metal_worker' : 'outfitter', tier: armorTier(a) };
    }
    const w = s.weapons.get(outKey);
    if (w) return { skill: 'metal_worker', tier: weaponTier(w) };
    const inputs = items.map((i) => edidOfKey.get(i.item)).filter(Boolean);
    if (benchEdid === 'CraftingSmelter') return { skill: 'metal_worker', tier: gearTiers.smeltTier(edidOfKey.get(outKey) || '', inputs) };
    if (benchEdid === 'CraftingTanningRack' || benchEdid === 'CoSWheelCrafting') return { skill: 'outfitter', tier: 'novice' };
    const t = gearTiers.classify({ edid: edidOfKey.get(outKey) || '', ingredients: inputs });
    return { skill: 'metal_worker', tier: t.tier || 'novice' };
  }

  const gated = (c) => GATED_BENCHES.has(kw(c.bench));
  // Nobody makes money: Immersive Armors melts an eyepatch into a septim.
  s.cobjs = s.cobjs.map((c) => (c.out === GOLD_COIN || c.key === SMELTER_CHARCOAL ? { ...c, hidden: true } : c));
  const unlock = new Map(starting.unlock.map((u) => [u.recipe, u]));
  const overrides = s.cobjs.filter((c) => c.bench && (gated(c) || c.hidden || c.noEbony || unlock.has(c.key)));
  const gone = starting.unlock.filter((u) => !overrides.some((c) => c.key === u.recipe));
  if (gone.length) throw new Error(`starting-recipes.json unlocks recipes that are not there: ${gone.map((u) => u.name).join(', ')}`);
  for (const [k, m] of merge.records) {
    if (m.type === 'COBJ' && !overrides.some((c) => c.key === k)) throw new Error(`merged recipe ${m.edid} is not at a gated bench`);
  }

  // ── Masters ───────────────────────────────────────────────────────────────
  const perkSpecs = [];
  Object.keys(gearTiers.CRAFT_SKILLS).forEach((skill) => gearTiers.TIER_KEYS.slice(0, gearTiers.PERK_TIERS).forEach((tier) => {
    const edid = gearTiers.tierPerk(skill, tier);
    const local = skill === 'innkeeper' ? INNKEEPING_PERK_LOCAL + gearTiers.tierIndexOf(tier) : FIRST_LOCAL_ID + perkSpecs.length;
    perkSpecs.push({ edid, local, name: `${gearTiers.CRAFT_SKILLS[skill]} ${gearTiers.TIER_NAMES[gearTiers.tierIndexOf(tier)]}` });
  }));
  const firstRecipeLocal = FIRST_LOCAL_ID + 0x10;
  if (perkSpecs.some((p) => p.local >= CARPENTRY_KEYWORD_LOCAL && p.local < INNKEEPING_PERK_LOCAL)) throw new Error('tier perks overlap the carpentry keyword');

  const renames = [...s.armors.values(), ...s.weapons.values()]
    .filter((x) => x.name && /stormcloak/i.test(x.name) && !x.raw.some((f) => f.type === 'VMAD'));

  const woodwork = WOODWORK.map(([key, name, inputs, edid]) => {
    const out = edid ? [...s.weapons.values()].find((w) => w.edid === edid) : s.weapons.get(key);
    if (!out) throw new Error(`carpentry item ${name} not found`);
    const items = inputs
      ? inputs.map(([e, count]) => ({ item: vanillaMisc(e), count }))
      : (making.find((c) => c.out === out.key) || { items: [] }).items;
    if (!items.length) throw new Error(`no inputs for ${name}`);
    return { key: out.key, name, items };
  });

  const locks = LOCKS.map(([tier, name, value, inputs], i) => ({ tier, name, value, local: LOCK_FIRST_LOCAL + i,
    items: swapEbony([{ item: BASE_LOCK, count: 1 }, ...inputs.map(([e, count]) => ({ item: vanillaMisc(e), count }))]) }));

  // A later plugin's version of a recipe wins over the one here. Where it still
  // asks for ebony, the server hides it and this plugin has a recipe of its own.
  const lateNames = new Set(all.order.filter((n) => !s.order.includes(n)));
  const lateRecipes = [];
  const lateLost = [];
  if (ebonyOut) for (const c of all.cobjs) {
    if (!lateNames.has(c.plugin) || !c.bench || !c.items.some((i) => i.item === EBONY_INGOT) || ebonyKeys.has(c.out)) continue;
    const fits = [c.out, c.bench, ...c.items.map((i) => i.item)].every((k) => !lateNames.has(all.order.find((n) => n.toLowerCase() === k.split('|')[0])));
    if (fits && !TEMPER_BENCHES.has(kw(c.bench))) lateRecipes.push({ out: c.out, bench: c.bench, count: c.count, edid: c.edid, items: swapEbony(c.items) });
    else lateLost.push(`${c.edid} (${c.plugin})`);
  }

  const refs = new Set();
  for (const r of lateRecipes) { refs.add(r.out); refs.add(r.bench); r.items.forEach((i) => refs.add(i.item)); }
  for (const r of starting.recipes) { refs.add(r.item); refs.add(r.bench); r.from.forEach(([k]) => refs.add(k)); }
  for (const l of locks) l.items.forEach((x) => refs.add(x.item));
  for (const w of woodwork) { refs.add(w.key); w.items.forEach((i) => refs.add(i.item)); }
  for (const { a, r } of added) { refs.add(a.key); refs.add(r.bench); r.items.forEach((i) => refs.add(i.item)); }
  const keyIn = (mastersOf, self) => {
    const owners = mastersOf.map((m) => m.toLowerCase());
    return (id) => { const hi = id >>> 24; return `${hi < owners.length ? owners[hi] : self.toLowerCase()}|${(id & 0xffffff).toString(16)}`; };
  };
  const FORM_FNS = new Set([47, 59, 71, 72, 74, 182, 359, 448, 543, 560, 629]);
  const isFormParam = (fn, v) => v !== 0 && (FORM_FNS.has(fn) || (v & 0xffffff) >= 0x800);
  for (const c of overrides) {
    const ref = keyIn(c.masters, c.plugin);
    refs.add(c.key);
    for (const f of c.raw) {
      if (f.type === 'CNTO' || f.type === 'CNAM' || f.type === 'BNAM') refs.add(ref(f.data.readUInt32LE(0)));
      if (f.type === 'CTDA') {
        const op = f.data.readUInt8(0); const fn = f.data.readUInt16LE(8);
        if (op & 0x04) refs.add(ref(f.data.readUInt32LE(4)));
        for (const at of [12, 16]) { const v = f.data.readUInt32LE(at); if (isFormParam(fn, v)) refs.add(ref(v)); }
        if (f.data.readUInt32LE(20) === 2) refs.add(ref(f.data.readUInt32LE(24)));
      }
    }
  }
  const ARMO_FORM_FIELDS = new Set(['EITM', 'YNAM', 'ZNAM', 'ETYP', 'BIDS', 'BAMT', 'RNAM', 'MODL', 'TNAM']);
  const WEAP_FORM_FIELDS = new Set(['EITM', 'ETYP', 'BIDS', 'BAMT', 'INAM', 'WNAM', 'SNAM', 'XNAM', 'NAM7', 'TNAM', 'NAM9', 'NAM8', 'UNAM', 'CNAM']);
  const formFieldsOf = (x) => (s.armors.has(x.key) ? ARMO_FORM_FIELDS : WEAP_FORM_FIELDS);
  for (const x of renames) {
    const ref = keyIn(x.masters, x.plugin);
    refs.add(x.key);
    for (const f of x.raw) {
      if (formFieldsOf(x).has(f.type) && f.data.length === 4) refs.add(ref(f.data.readUInt32LE(0)));
      if (f.type === 'KWDA') for (let o = 0; o + 4 <= f.data.length; o += 4) refs.add(ref(f.data.readUInt32LE(o)));
    }
  }
  refs.add(FORGE);
  refs.add(TANNING);
  let worlds = new Map();
  if (loomOn) {
    [LOOM_KEYWORD, LOOM_FURN_KNAM, ...LOOM_FURN_KEYWORDS].forEach((k) => refs.add(k));
    worlds = readWorlds(s.order, [...new Set(looms.map((l) => l.world))]);
    for (const [w, x] of worlds) {
      if (!x.wrld || !x.cell) throw new Error(`worldspace ${w} or its persistent cell was not found`);
      refs.add(w);
      refs.add(x.cell.key);
      recordRefs(x.wrld, WRLD_FORM_FIELDS).forEach((k) => refs.add(k));
      recordRefs(x.cell, CELL_FORM_FIELDS).forEach((k) => refs.add(k));
    }
  }
  for (const m of merge.records.values()) remapFields(m, (k) => { refs.add(k); return 0; });
  const lists = mergeLists(merge.lists, s.order);
  for (const l of lists.merged) listFields(l, (k) => { refs.add(k); return 0; });
  const races = racePatch.races();
  for (const x of races) racePatch.remap(x, (k) => { refs.add(k); return 0; });
  const owners = new Set([...refs].map((k) => canon(k).split('|')[0]).filter((o) => o !== selfKey));
  owners.add('skyrim.esm');
  const masters = s.order.filter((n) => owners.has(n.toLowerCase()));
  const missing = [...owners].filter((o) => !masters.some((m) => m.toLowerCase() === o));
  if (missing.length) throw new Error(`forms from plugins outside the load order: ${missing.join(', ')}`);
  if (masters[0].toLowerCase() !== 'skyrim.esm') throw new Error('Skyrim.esm must be the first master');
  const masterIdx = new Map(masters.map((m, i) => [m.toLowerCase(), i]));
  masterIdx.set(selfKey, masters.length);
  const fid = (key) => {
    const [owner, local] = canon(key).split('|');
    if (!masterIdx.has(owner)) throw new Error(`no master for ${key}`);
    return ((masterIdx.get(owner) << 24) | parseInt(local, 16)) >>> 0;
  };
  const selfId = (local) => ((masters.length << 24) | local) >>> 0;
  const tierCtda = (skill, tier) => {
    const perkLocal = perkSpecs.find((p) => p.edid === gearTiers.tierPerk(skill, tier)).local;
    const b = Buffer.alloc(32);
    b.writeUInt8(0, 0); b.writeFloatLE(1, 4); b.writeUInt16LE(FN_HAS_PERK, 8);
    b.writeUInt32LE(selfId(perkLocal), 12); b.writeInt32LE(-1, 28);
    return field('CTDA', b);
  };

  // Tempering stays at the grindstone and workbench; making moves to the carpentry bench.
  const toCarpentry = (g, bench) => g.skill === 'carpenter' && !TEMPER_BENCHES.has(kw(bench));
  // Outfitters work at the tanning rack (clothing at the loom), Metal Workers at the forge.
  const benchMoves = {};
  function benchFor(g, outKey, bench) {
    const edid = kw(bench) || (bench === LOOM_KEYWORD ? 'MCE_CraftingLoom' : '');
    if (!MAKING_BENCHES.has(edid) || g.skill === 'carpenter') return bench;
    const a = s.armors.get(outKey);
    let want = bench;
    if (g.skill === 'outfitter') {
      const clothing = a && a.armorType === 2 && !has(a, 'ArmorJewelry');
      if (clothing && loomOn) want = LOOM_KEYWORD;
      else if (edid !== 'CraftingTanningRack') want = TANNING;
    } else if (g.skill === 'metal_worker' && (edid === 'CraftingTanningRack' || edid === 'CoSWheelCrafting' || edid === 'MCE_CraftingLoom')) {
      want = FORGE;
    }
    if (want !== bench) {
      const k = `${edid} -> ${want === LOOM_KEYWORD ? 'MCE_CraftingLoom' : kw(want)}`;
      benchMoves[k] = (benchMoves[k] || 0) + 1;
    }
    return want;
  }

  // ── Records ───────────────────────────────────────────────────────────────
  const keywordRecords = [record('KYWD', 0, selfId(CARPENTRY_KEYWORD_LOCAL), [field('EDID', zstring(CARPENTRY_KEYWORD))])];
  const perkRecords = perkSpecs.map((p) => record('PERK', 0, selfId(p.local), [
    field('EDID', zstring(p.edid)), field('FULL', zstring(p.name)), field('DESC', zstring('')), field('DATA', Buffer.from([0, 0, 1, 0, 1]))
  ]));

  const cobjRecords = [];
  const HIDDEN = selfId(freeRecipes.HIDDEN_KEYWORD_LOCAL);
  const gateCounts = {};
  const countGate = (g) => { const k = `${g.skill} ${g.tier}`; gateCounts[k] = (gateCounts[k] || 0) + 1; };
  for (const c of overrides) {
    const ref = keyIn(c.masters, c.plugin);
    const remap = (v) => fid(ref(v));
    const open = unlock.get(c.key);
    const g = open && open.skill ? open : gated(c) ? { ...gateOf(c.out, kw(c.bench), c.items), ...(open && open.tier ? { tier: open.tier } : {}) } : null;
    if (g) countGate(g);
    const outFields = [];
    let inserted = !g;
    let skipCis = false;
    for (const f of c.raw) {
      if (f.type === 'CIS1' || f.type === 'CIS2') { if (!skipCis) outFields.push(field(f.type, f.data)); continue; }
      skipCis = false;
      if (f.type === 'COED') continue;
      if (f.type === 'CTDA') {
        if (!inserted) { outFields.push(tierCtda(g.skill, g.tier)); inserted = true; }
        const d = Buffer.from(f.data);
        const op = d.readUInt8(0); const fn = d.readUInt16LE(8);
        if (open && fn !== FN_GET_ITEM_COUNT) { skipCis = true; continue; }
        if (g && fn === FN_HAS_PERK && SMITHING_PERKS.has(ref(d.readUInt32LE(12)))) { skipCis = true; continue; }
        if (g && fn === FN_GET_GLOBAL_VALUE && ROD_UNLOCKS.has(ref(d.readUInt32LE(12)))) { skipCis = true; continue; }
        if (op & 0x04) d.writeUInt32LE(remap(d.readUInt32LE(4)), 4);
        for (const at of [12, 16]) { const v = d.readUInt32LE(at); if (isFormParam(fn, v)) d.writeUInt32LE(remap(v), at); }
        if (d.readUInt32LE(20) === 2) d.writeUInt32LE(remap(d.readUInt32LE(24)), 24);
        outFields.push(field('CTDA', d));
        continue;
      }
      if (f.type === 'CNAM' && !inserted) { outFields.push(tierCtda(g.skill, g.tier)); inserted = true; }
      if (f.type === 'CNTO') { const d = Buffer.from(f.data); d.writeUInt32LE(remap(d.readUInt32LE(0)), 0); outFields.push(field('CNTO', d)); continue; }
      if (f.type === 'BNAM' && c.hidden) { outFields.push(field('BNAM', u32(HIDDEN))); continue; }
      if (f.type === 'BNAM' && !g) { outFields.push(field('BNAM', u32(fid(c.bench)))); continue; }
      if (f.type === 'BNAM' && toCarpentry(g, c.bench)) { outFields.push(field('BNAM', u32(selfId(CARPENTRY_KEYWORD_LOCAL)))); continue; }
      if (f.type === 'BNAM') { outFields.push(field('BNAM', u32(fid(benchFor(g, c.out, c.bench))))); continue; }
      if (f.type === 'CNAM') { outFields.push(field(f.type, u32(remap(f.data.readUInt32LE(0))))); continue; }
      outFields.push(field(f.type, f.data));
    }
    if (!inserted) outFields.push(tierCtda(g.skill, g.tier));
    cobjRecords.push(record('COBJ', 0, fid(c.key), outFields));
  }

  if (added.length > LAST_LOCAL_ID - firstRecipeLocal + 1) throw new Error(`${added.length} recipes do not fit a light plugin`);
  const usedEdids = new Set();
  added.sort((x, y) => (x.a.origin + x.a.edid).localeCompare(y.a.origin + y.a.edid));
  // Recipes staff changed in F8 are stored by the ids here, so the faction pieces, added later, come after all the others.
  const isFaction = ({ a }) => FACTION_PIECES.has(a.key);
  const plain = added.filter((x) => !isFaction(x));
  const faction = added.filter(isFaction);
  const writeRecipe = ({ a, r }, formId) => {
    let edid = `OBRecipe_${a.edid.replace(/[^A-Za-z0-9_]/g, '')}`;
    while (usedEdids.has(edid)) edid += '_';
    usedEdids.add(edid);
    r.edid = edid;
    r.formId = formId;
    const g = gateOf(a.key, kw(r.bench), r.items);
    r.gate = g;
    countGate(g);
    const fields = [field('EDID', zstring(edid)), field('COCT', u32(r.items.length))];
    for (const it of r.items) {
      const b = Buffer.alloc(8); b.writeUInt32LE(fid(it.item), 0); b.writeInt32LE(it.count, 4);
      fields.push(field('CNTO', b));
    }
    fields.push(tierCtda(g.skill, g.tier));
    fields.push(field('CNAM', u32(fid(a.key))));
    fields.push(field('BNAM', u32(r.hidden ? HIDDEN : toCarpentry(g, r.bench) ? selfId(CARPENTRY_KEYWORD_LOCAL) : fid(benchFor(g, a.key, r.bench)))));
    const n1 = Buffer.alloc(2); n1.writeUInt16LE(r.count || 1, 0);
    fields.push(field('NAM1', n1));
    cobjRecords.push(record('COBJ', 0, formId, fields));
  };
  plain.forEach((x, i) => writeRecipe(x, selfId(firstRecipeLocal + i)));

  const firstWoodworkLocal = firstRecipeLocal + plain.length;
  woodwork.forEach((w, i) => {
    const g = gateOf(w.key, 'CraftingSmithingForge', w.items);
    if (g.skill !== 'carpenter') throw new Error(`${w.name} is not a carpentry item`);
    countGate(g);
    const fields = [field('EDID', zstring(`OBCarpentry_${w.name}`)), field('COCT', u32(w.items.length))];
    for (const it of w.items) {
      const b = Buffer.alloc(8); b.writeUInt32LE(fid(it.item), 0); b.writeInt32LE(it.count, 4);
      fields.push(field('CNTO', b));
    }
    fields.push(tierCtda(g.skill, g.tier), field('CNAM', u32(fid(w.key))), field('BNAM', u32(selfId(CARPENTRY_KEYWORD_LOCAL))), field('NAM1', Buffer.from([1, 0])));
    cobjRecords.push(record('COBJ', 0, selfId(firstWoodworkLocal + i), fields));
  });
  const firstLockLocal = firstWoodworkLocal + woodwork.length;
  const firstLateLocal = firstLockLocal + locks.length;
  lateRecipes.forEach((r, i) => {
    const g = gateOf(r.out, kw(r.bench), r.items);
    countGate(g);
    const fields = [field('EDID', zstring(`OBRecipe_NoEbony_${r.edid}`)), field('COCT', u32(r.items.length))];
    for (const it of r.items) {
      const b = Buffer.alloc(8); b.writeUInt32LE(fid(it.item), 0); b.writeInt32LE(it.count, 4);
      fields.push(field('CNTO', b));
    }
    const n1 = Buffer.alloc(2); n1.writeUInt16LE(r.count || 1, 0);
    fields.push(tierCtda(g.skill, g.tier), field('CNAM', u32(fid(r.out))), field('BNAM', u32(toCarpentry(g, r.bench) ? selfId(CARPENTRY_KEYWORD_LOCAL) : fid(benchFor(g, r.out, r.bench)))), field('NAM1', n1));
    cobjRecords.push(record('COBJ', 0, selfId(firstLateLocal + i), fields));
  });
  const firstFactionLocal = firstLateLocal + lateRecipes.length;
  const lastRecipeLocal = firstFactionLocal + faction.length;
  const miscRecords = locks.map((l, i) => {
    countGate({ skill: 'metal_worker', tier: l.tier });
    const fields = [field('EDID', zstring(`OBRecipe_Lock${l.name}`)), field('COCT', u32(l.items.length))];
    for (const it of l.items) {
      const b = Buffer.alloc(8); b.writeUInt32LE(fid(it.item), 0); b.writeInt32LE(it.count, 4);
      fields.push(field('CNTO', b));
    }
    fields.push(tierCtda('metal_worker', l.tier), field('CNAM', u32(selfId(l.local))), field('BNAM', u32(fid(FORGE))), field('NAM1', Buffer.from([1, 0])));
    cobjRecords.push(record('COBJ', 0, selfId(firstLockLocal + i), fields));
    const data = Buffer.alloc(8); data.writeUInt32LE(l.value, 0); data.writeFloatLE(0.5, 4);
    return record('MISC', 0, selfId(l.local), [
      field('EDID', zstring(`OB_Lock${l.name}`)), field('OBND', Buffer.from('fdfffbff0000030005000900', 'hex')), field('FULL', zstring(`${l.name} Lock`)),
      field('MODL', zstring('_BYOH\\Clutter\\House Crafting\\Lock01.nif')), field('DATA', data)
    ]);
  });
  faction.forEach((x, i) => writeRecipe(x, selfId(firstFactionLocal + i)));
  const activatorRecords = [record('ACTI', 0, selfId(FIREWOOD_PILE_LOCAL), [
    field('EDID', zstring('OB_FirewoodPile')), field('OBND', Buffer.from('d8ffd8fffeff280028001c00', 'hex')), field('FULL', zstring('Firewood')),
    field('MODL', zstring('Clutter\\Firewood\\FirewoodPileMedium01.nif')), field('PNAM', u32(0)), field('RNAM', zstring('Take')), field('FNAM', Buffer.from([0, 0]))
  ])];

  // Looms: MCE's loom furniture rebuilt here, placed where looms.json says (persistent references).
  const furnRecords = [];
  const worldGroups = [];
  if (loomOn) {
    if (lastRecipeLocal > LOOM_FURN_LOCAL) throw new Error('recipes reach the loom form ids');
    if (LOOM_FURN_LOCAL + looms.length >= LOCK_FIRST_LOCAL) throw new Error('too many looms for a light plugin');
    const kwda = Buffer.alloc(4 * LOOM_FURN_KEYWORDS.length);
    LOOM_FURN_KEYWORDS.forEach((k, i) => kwda.writeUInt32LE(fid(k), i * 4));
    furnRecords.push(record('FURN', 0, selfId(LOOM_FURN_LOCAL), [
      field('EDID', zstring('OB_CraftingLoom')), field('OBND', Buffer.from('abfff6ffdeff4100a700a200', 'hex')), field('FULL', zstring('Loom')),
      field('MODL', zstring('MCE\\Furniture\\Loom.nif')), field('MODT', Buffer.alloc(12, 0).fill(2, 0, 1)),
      field('KSIZ', u32(LOOM_FURN_KEYWORDS.length)), field('KWDA', kwda), field('PNAM', u32(0)), field('FNAM', Buffer.from([0, 0])),
      field('KNAM', u32(fid(LOOM_FURN_KNAM))), field('MNAM', Buffer.from('01000040', 'hex')), field('WBDT', Buffer.from([1, 0xff])),
      field('FNPR', Buffer.from('01000200', 'hex'))
    ]));
    for (const [w, x] of worlds) {
      const refrs = [];
      looms.forEach((l, i) => {
        if (l.world !== w) return;
        const d = Buffer.alloc(24);
        l.pos.forEach((v, j) => d.writeFloatLE(v, j * 4));
        d.writeFloatLE(l.rotZ || 0, 20);
        refrs.push(record('REFR', 0x400, selfId(LOOM_FURN_LOCAL + 1 + i), [field('NAME', u32(selfId(LOOM_FURN_LOCAL))), field('DATA', d)]));
      });
      const cellId = fid(x.cell.key);
      worldGroups.push(copyRecord(x.wrld, 'WRLD', fid(w), WRLD_FORM_FIELDS, fid));
      worldGroups.push(groupOf(fid(w), 1, [copyRecord(x.cell, 'CELL', cellId, CELL_FORM_FIELDS, fid), groupOf(cellId, 6, [groupOf(cellId, 8, refrs)])]));
    }
  }

  const armoRecords = [];
  const weapRecords = [];
  for (const x of renames) {
    const ref = keyIn(x.masters, x.plugin);
    const ff = formFieldsOf(x);
    const isArmor = s.armors.has(x.key);
    const outFields = [];
    for (const f of x.raw) {
      if (f.type === 'FULL') { outFields.push(field('FULL', zstring(x.name.replace(/Stormcloak/g, 'Eastmarch').replace(/STORMCLOAK/g, 'EASTMARCH').replace(/stormcloak/g, 'eastmarch')))); continue; }
      if (f.type === 'DESC') continue;
      if (ff.has(f.type) && f.data.length === 4) { outFields.push(field(f.type, u32(fid(ref(f.data.readUInt32LE(0)))))); continue; }
      if (f.type === 'KWDA') { const d = Buffer.from(f.data); for (let o = 0; o + 4 <= d.length; o += 4) d.writeUInt32LE(fid(ref(d.readUInt32LE(o))), o); outFields.push(field('KWDA', d)); continue; }
      outFields.push(field(f.type, f.data));
    }
    (isArmor ? armoRecords : weapRecords).push(record(isArmor ? 'ARMO' : 'WEAP', x.recFlags & ~0x40000, fid(x.key), outFields));
  }

  // Merged mods' records, with this plugin's ids.
  const mergedRecords = { TXST: [], STAT: [], ARMA: [], LVLI: [], OTFT: [] };
  if (merge.lowest <= lastRecipeLocal) throw new Error('recipes reach the merged mods\' form ids');
  for (const [k, m] of merge.records) {
    if (m.type === 'COBJ') continue;
    const rec = record(m.type, m.flags, fid(k), remapFields(m, fid));
    (m.type === 'ARMO' ? armoRecords : m.type === 'WEAP' ? weapRecords : mergedRecords[m.type]).push(rec);
  }

  for (const l of lists.merged) mergedRecords[l.type].push(record(l.type, l.flags, fid(l.key), listFields(l, fid)));

  const raceRecords = races.map((x) => racePatch.remap(x, fid));
  const potions = blankPotions({ record, field, zstring, u32, selfId, fid });
  const medicine = firstAid({ record, field, zstring, u32, selfId, fid });
  miscRecords.push(...medicine.items);
  cobjRecords.push(...medicine.recipes);
  const texts = writtenTexts({ record, field, zstring, u32, selfId, fid, carpentry: CARPENTRY_KEYWORD_LOCAL, tierCtda });
  activatorRecords.push(...texts.boards);
  miscRecords.push(...texts.items);
  cobjRecords.push(...texts.recipes);
  for (const r of starting.recipes) {
    countGate(r);
    const fields = [field('EDID', zstring(`OBStart_${r.id}`)), field('COCT', u32(r.from.length))];
    for (const [k, n] of r.from) fields.push(field('CNTO', Buffer.concat([u32(fid(k)), u32(n)])));
    fields.push(tierCtda(r.skill, r.tier), field('CNAM', u32(fid(r.item))), field('BNAM', u32(fid(r.bench))), field('NAM1', Buffer.from([r.gives, 0])));
    cobjRecords.push(record('COBJ', 0, selfId(parseInt(r.id, 16)), fields));
  }
  const startNextId = Math.max(...starting.recipes.map((r) => parseInt(r.id, 16))) + 1;
  const assemble = (nextId) => {
    const total = potions.records.length + texts.books.length + keywordRecords.length + perkRecords.length + activatorRecords.length + miscRecords.length + furnRecords.length + cobjRecords.length + armoRecords.length + weapRecords.length
      + Object.values(mergedRecords).reduce((n, list) => n + list.length, 0) + raceRecords.length + (loomOn ? worlds.size * 2 + looms.length : 0);
    const hedr = Buffer.alloc(12);
    hedr.writeFloatLE(1.71, 0);
    hedr.writeUInt32LE(total, 4);
    hedr.writeUInt32LE(nextId, 8);
    const head = [field('HEDR', hedr), field('CNAM', zstring('OATHBOUND')),
      field('SNAM', zstring('OATHBOUND armor and weapon tiers, crafting recipes and Eastmarch names.'))];
    for (const m of masters) { head.push(field('MAST', zstring(m))); head.push(field('DATA', Buffer.alloc(8))); }
    const tes4 = record('TES4', 0, 0, head);
    const groups = [group('KYWD', keywordRecords), group('PERK', perkRecords)];
    for (const t of ['TXST', 'STAT', 'ARMA']) if (mergedRecords[t].length) groups.push(group(t, mergedRecords[t]));
    groups.push(group('ACTI', activatorRecords));
    groups.push(group('MISC', miscRecords));
    groups.push(group('ALCH', potions.records));
    groups.push(group('BOOK', texts.books));
    if (furnRecords.length) groups.push(group('FURN', furnRecords));
    groups.push(group('RACE', raceRecords));
    groups.push(group('COBJ', cobjRecords));
    if (armoRecords.length) groups.push(group('ARMO', armoRecords));
    if (weapRecords.length) groups.push(group('WEAP', weapRecords));
    for (const t of LIST_TYPES) if (mergedRecords[t].length) groups.push(group(t, mergedRecords[t]));
    if (worldGroups.length) groups.push(group('WRLD', worldGroups));
    return Buffer.concat([tes4, ...groups]);
  };
  // The copies are read from the finished recipes, then added to the same plugin.
  const free = freeRecipes.copies(assemble(0));
  keywordRecords.push(...free.keywords);
  cobjRecords.push(...free.recipes);
  if (free.nextId > MERGE_HIGH_ID) throw new Error('recipe copies reach the merged mods\' form ids');
  const out = assemble(Math.max(free.nextId, merge.highest + 1, potions.nextId, medicine.nextId, texts.nextId, startNextId));

  fs.mkdirSync(DIST, { recursive: true });
  fs.writeFileSync(path.join(DIST, PLUGIN), out);
  if (install) fs.copyFileSync(path.join(DIST, PLUGIN), path.join(CLIENT_MODS, PLUGIN));
  if (install) writeInjector(gear);
  fs.writeFileSync(GEAR_FILE, `${JSON.stringify({ generatedBy: 'tools/crafting/build-armor-recipes.js', rare, ebony: [...ebonyKeys].map(descOfKey).sort(), items: gear })}\n`);

  merge.save();
  writeReport({ perMod, added, skipped, masters, kw, s, size: out.length });
  console.log(`[armor-recipes] ${perkRecords.length} tier perks, ${overrides.length} recipe overrides, ${added.length} new recipes, ${starting.recipes.length} starting recipes, ${unlock.size} unlocked, ${free.copied} recipe copies, ${free.blanks} blank recipes, ${potions.records.length} blank potions, ${texts.books.length} blank letters and books, ${raceRecords.length} races, ${armoRecords.length + weapRecords.length} renames, ${masters.length} masters, ${out.length} bytes -> ${path.join(DIST, PLUGIN)}${install ? ' (+ client-mods)' : ''}`);
  console.log(`[armor-recipes] ${Object.keys(gear).length} gear tiers -> ${GEAR_FILE}`, tierCounts);
  console.log('[armor-recipes] recipes by gate:', gateCounts);
  console.log('[armor-recipes] recipes moved to the bench of their profession:', benchMoves);
  console.log(`[armor-recipes] ebony is ${ebonyOut ? 'out' : 'in'}: ${ebonyKeys.size} items`, ebonyCounts, `${lateRecipes.length} recipes of later plugins made anew; not possible for: ${lateLost.join(', ') || 'none'}`);
  if (loomOn) console.log(`[armor-recipes] ${looms.length} looms placed in ${worlds.size} worldspaces`);
  if (merge.records.size) console.log(`[armor-recipes] ${merge.records.size} records merged from ${merge.extra.map((x) => x.name).join(', ')}`);
  if (lists.merged.length) console.log(`[armor-recipes] ${lists.merged.length} loot lists and outfits changed, ${lists.kept.length} left as another mod made them: ${lists.kept.join(', ')}`);
}

function writeReport({ perMod, added, skipped, masters, kw, s, size }) {
  const nameOf = (k) => { const a = s.armors.get(k); if (a) return a.name || a.edid; for (const [e, key] of s.misc) if (key === k) return e; return k.replace('|', ':'); };
  const lines = [];
  lines.push('# Armor recipes (generated)', '');
  lines.push(`Generated by \`tools/crafting/build-armor-recipes.js\` into \`Oathbound_Misc.esp\` (${added.length} COBJ records, ${size} bytes, ${masters.length} masters). Re-run it after changing the hosted armor mods.`, '');
  lines.push('| Plugin | Armors | Had a recipe | Added | Skipped |', '|---|---:|---:|---:|---:|');
  const tot = { total: 0, had: 0, added: 0, skipped: 0 };
  for (const m of perMod.values()) {
    lines.push(`| ${m.plugin} | ${m.total} | ${m.had} | ${m.added} | ${m.skipped} |`);
    for (const k of Object.keys(tot)) tot[k] += m[k];
  }
  lines.push(`| **Total** | ${tot.total} | ${tot.had} | ${tot.added} | ${tot.skipped} |`, '');
  lines.push('## Why pieces were skipped', '');
  for (const m of perMod.values()) {
    const r = Object.entries(m.reasons);
    if (!r.length) continue;
    lines.push(`- **${m.plugin}**: ${r.map(([why, n]) => `${n} ${why}`).join('; ')}`);
  }
  lines.push('', '## Recipes added', '', '| Plugin | Item | Bench | Inputs | Perk | Based on |', '|---|---|---|---|---|---|');
  for (const { a, r } of added) {
    const perks = r.conds.map((c) => nameOfPerk(c.param1, s)).join(', ');
    lines.push(`| ${a.origin} | ${a.name} (\`${a.edid}\`) | ${kw(r.bench)} | ${r.items.map((i) => `${nameOf(i.item)} x${i.count}`).join(', ')} | ${perks} | ${r.how} |`);
  }
  lines.push('', '## Skipped pieces', '', '| Plugin | Item | Reason |', '|---|---|---|');
  for (const { a, why } of skipped.sort((x, y) => (x.a.origin + x.why).localeCompare(y.a.origin + y.why))) {
    lines.push(`| ${a.origin} | ${a.name || '(no name)'} (\`${a.edid}\`) | ${why} |`);
  }
  fs.writeFileSync(REPORT, `${lines.join('\n')}\n`);
}

const PERK_NAMES = { 'skyrim.esm|cb40d': 'Steel Smithing', 'skyrim.esm|cb40e': 'Dwarven Smithing', 'skyrim.esm|cb40f': 'Elven Smithing',
  'skyrim.esm|cb410': 'Orcish Smithing', 'skyrim.esm|cb411': 'Glass Smithing', 'skyrim.esm|cb412': 'Ebony Smithing',
  'skyrim.esm|cb413': 'Daedric Smithing', 'skyrim.esm|cb414': 'Advanced Armors', 'skyrim.esm|52190': 'Dragon Armor', 'skyrim.esm|5218e': 'Arcane Blacksmith' };
function nameOfPerk(k) { return PERK_NAMES[k] || k.replace('|', ':'); }

/** One rule per armor or weapon skill and tier: the item's tier and the skill it needs, as the server's gear gate reads them. */
function writeInjector(gear) {
  const byGroup = new Map();
  for (const [desc, [skill, tier]] of Object.entries(gear)) {
    if (!SKILL_NAMES[skill]) continue;
    const [local, plugin] = desc.split(':');
    const k = `${skill}|${tier}`;
    (byGroup.get(k) || byGroup.set(k, []).get(k)).push(`${plugin}|${local.toUpperCase()}`);
  }
  const rules = [...byGroup].sort().map(([k, ids]) => {
    const [skill, tier] = k.split('|');
    return {
      match: { formType: /armor$/.test(skill) ? 'Armor' : 'Weapon', formId: { anyOf: ids.sort() } },
      assign: { infoCastLevel: gearTiers.TIER_NAMES[Number(tier)], infoSchoolName: SKILL_NAMES[skill] }
    };
  });
  const doc = { $schema: 'https://raw.githubusercontent.com/Exit-9B/InventoryInjector/main/docs/InventoryInjector.schema.json', rules };
  fs.mkdirSync(path.dirname(INJECTOR_FILE), { recursive: true });
  fs.writeFileSync(INJECTOR_FILE, `${JSON.stringify(doc, null, 1)}\n`);
}

// ── Merged mods ─────────────────────────────────────────────────────────────

/**
 * Reads the merged plugins (in merged.json order, so a patch overrides its
 * mod) and gives every record a lasting id of this plugin.
 */
function loadMerged() {
  const cfg = JSON.parse(fs.readFileSync(MERGE_FILE, 'utf8'));
  const names = new Set(cfg.plugins.map((n) => n.toLowerCase()));
  const skip = new Set(cfg.skip || []);
  const records = new Map();
  const skipKeys = new Set();
  const lists = [];
  const listMods = new Set(cfg.lists || []);
  const byPrefix = (table, edid) => { const k = Object.keys(table || {}).find((p) => edid.startsWith(p)); return k ? table[k] : null; };
  const neverMade = (edid) => (cfg.neverMade || []).some((p) => edid.startsWith(p));
  const edidIds = new Map();
  for (const name of cfg.plugins) {
    const edids = new Map();
    edidIds.set(name, edids);
    readPlugin(path.join(MERGE_DIR, name), name, MERGE_TYPES, (rec, hdr) => {
      const e = rec.fields.find((f) => f.type === 'EDID');
      const edid = e ? zread(e.data) : '';
      if (hdr.localized) throw new Error(`${name} is localized`);
      if (LIST_TYPES.has(rec.type)) {
        if (!listMods.has(name)) return;
        if (!names.has(rec.key.split('|')[0])) { lists.push({ type: rec.type, edid, key: rec.key, fields: rec.fields, ref: rec.ref }); return; }
      }
      if (!names.has(rec.key.split('|')[0])) throw new Error(`${name} changes ${edid || rec.key}, which is not from a merged mod`);
      if (rec.deleted) throw new Error(`${name} deletes ${edid || rec.key}`);
      if (skip.has(edid) || (rec.type === 'COBJ' && neverMade(edid) && !isTemper(rec))) { skipKeys.add(rec.key); return; }
      if (rec.fields.some((f) => f.type === 'VMAD')) throw new Error(`${edid} in ${name} has scripts`);
      edids.set(edid, rec.formId);
      records.set(rec.key, { type: rec.type, edid, plugin: name, flags: rec.flags & ~0x40000, fields: rec.fields, ref: rec.ref });
    });
  }
  // Some recipes lost their item (no CNAM); their names say which it is ("TemperWeaponaaa_sickle01").
  const fixFor = (name) => (rec) => {
    if (rec.type === 'COBJ') {
      const e = rec.fields.find((f) => f.type === 'EDID');
      const material = byPrefix(cfg.temperWith, e ? zread(e.data) : '');
      if (material && isTemper(rec)) {
        const [owner, local] = material.split('|');
        if (owner !== 'skyrim.esm' || rec.ref(parseInt(local, 16)) !== material) throw new Error(`${name}: ${material} must come from Skyrim.esm`);
        for (const f of rec.fields) if (f.type === 'CNTO') { f.data = Buffer.from(f.data); f.data.writeUInt32LE(parseInt(local, 16), 0); }
      }
    }
    if (rec.type !== 'COBJ' || rec.fields.some((f) => f.type === 'CNAM')) return;
    const e = rec.fields.find((f) => f.type === 'EDID');
    const m = e && /^(?:Recipe|Temper)(?:Weapon|Armor)?(.+)$/.exec(zread(e.data));
    const id = m && edidIds.get(name).get(m[1]);
    if (id === undefined || id === null) return;
    const at = rec.fields.findIndex((f) => f.type === 'BNAM');
    rec.fields.splice(at < 0 ? rec.fields.length : at, 0, { type: 'CNAM', data: u32(id) });
  };

  const ids = new Map(Object.entries(cfg.ids || {}).map(([k, v]) => [k, parseInt(v, 16)]));
  const used = new Set(ids.values());
  const high = new Set((cfg.highIds || []).map((n) => n.toLowerCase()));
  let next = MERGE_LAST_ID;
  let nextHigh = MERGE_HIGH_ID;
  for (const k of [...records.keys()].sort()) {
    if (ids.has(k)) continue;
    const up = high.has(k.split('|')[0]);
    while (used.has(up ? nextHigh : next)) if (up) nextHigh++; else next--;
    ids.set(k, up ? nextHigh : next);
    used.add(ids.get(k));
  }
  const low = [...used].filter((id) => id < MERGE_HIGH_ID);
  const selfKey = PLUGIN.toLowerCase();
  return {
    records,
    skipKeys,
    extra: cfg.plugins.map((name) => ({ name, file: path.join(MERGE_DIR, name), fix: fixFor(name) })),
    canon: (key) => (records.has(key) ? `${selfKey}|${ids.get(key).toString(16)}` : key),
    lists,
    neverMade: (a) => names.has(a.origin) && neverMade(a.edid),
    tierOf: (a) => (names.has(a.key.split('|')[0]) ? byPrefix(cfg.tiers, a.edid) : null),
    lowest: low.length ? Math.min(...low) : MERGE_LAST_ID + 1,
    highest: used.size ? Math.max(...used) : 0,
    save() {
      const out = {};
      for (const k of [...ids.keys()].sort()) out[k] = ids.get(k).toString(16);
      const text = `${JSON.stringify({ ...cfg, ids: out }, null, 2)}\n`;
      if (text !== fs.readFileSync(MERGE_FILE, 'utf8')) fs.writeFileSync(MERGE_FILE, text);
    }
  };
}

/** A recipe at the grindstone or the armor workbench. */
function isTemper(rec) {
  const b = rec.fields.find((f) => f.type === 'BNAM');
  return Boolean(b) && ['skyrim.esm|88108', 'skyrim.esm|adb78'].includes(rec.ref(b.data.readUInt32LE(0)));
}

/** What a leveled list or outfit holds: each entry with its own fields and a key to compare it by. */
function listEntries(r) {
  const out = [];
  for (const f of r.fields) {
    if (f.type === 'LVLO') out.push({ ref: r.ref, fields: [f], level: f.data.readUInt16LE(0), id: `${f.data.readUInt16LE(0)}/${r.ref(f.data.readUInt32LE(4))}/${f.data.readUInt16LE(8)}` });
    else if (f.type === 'COED') out[out.length - 1].fields.push(f);
    else if (f.type === 'INAM' && r.type === 'OTFT') for (let o = 0; o + 4 <= f.data.length; o += 4) out.push({ ref: r.ref, form: f.data.readUInt32LE(o), id: r.ref(f.data.readUInt32LE(o)) });
  }
  return out;
}

/** Entries of a that b does not have, counting repeats. */
function without(a, b) {
  const left = new Map();
  for (const e of b) left.set(e.id, (left.get(e.id) || 0) + 1);
  return a.filter((e) => { const n = left.get(e.id) || 0; if (n) left.set(e.id, n - 1); return !n; });
}

/**
 * A merged mod's changes to loot lists and outfits, put on top of the version
 * that wins among the plugins before this one, so what other mods added stays.
 * Where the mod swaps an entry another mod has already taken out, that mod's
 * version is kept.
 */
function mergeLists(changes, order) {
  const want = new Set(changes.map((c) => c.key));
  const first = new Map();
  const last = new Map();
  if (want.size) for (const name of order) {
    const file = locate(name);
    if (file) readPlugin(file, name, LIST_TYPES, (rec) => {
      if (!want.has(rec.key)) return;
      const r = { type: rec.type, key: rec.key, plugin: name, flags: rec.flags & ~0x40000, fields: rec.fields, ref: rec.ref };
      if (!first.has(rec.key)) first.set(rec.key, r);
      last.set(rec.key, r);
    });
  }
  const merged = [];
  const kept = [];
  for (const c of changes) {
    const base = first.get(c.key);
    const now = last.get(c.key);
    if (!base) throw new Error(`${c.edid} (${c.key}) is not in the load order`);
    const added = without(listEntries(c), listEntries(base));
    const gone = without(listEntries(base), listEntries(c));
    const have = listEntries(now);
    if (!added.length && !gone.length) continue;
    if (without(gone, have).length) { kept.push(`${c.edid} (${now.plugin})`); continue; }
    const entries = [...without(have, gone), ...added];
    if (now.type === 'LVLI') entries.sort((a, b) => a.level - b.level);
    if (now.type === 'LVLI' && entries.length > 255) throw new Error(`${c.edid} has ${entries.length} entries`);
    merged.push({ ...now, entries });
  }
  return { merged, kept };
}

/** The fields of a merged list or outfit, every form id passed through map(key) -> new id. */
function listFields(l, map) {
  const out = [];
  for (const f of l.fields) {
    if (['LVLO', 'COED', 'LLCT', 'INAM'].includes(f.type)) continue;
    if (!['EDID', 'OBND', 'LVLD', 'LVLM', 'LVLF', 'LVLG', 'MODL', 'MODT'].includes(f.type)) throw new Error(`${l.key} has a ${f.type} field this build cannot copy`);
    const v = f.type === 'LVLG' ? f.data.readUInt32LE(0) : 0;
    out.push(field(f.type, v ? u32(map(l.ref(v))) : f.data));
  }
  if (l.type === 'OTFT') return [...out, field('INAM', Buffer.concat(l.entries.map((e) => u32(map(e.ref(e.form))))))];
  const entries = [field('LLCT', Buffer.from([l.entries.length]))];
  for (const e of l.entries) for (const f of e.fields) {
    const d = Buffer.from(f.data);
    if (f.type === 'COED') throw new Error(`${l.key} has an owned entry this build cannot copy`);
    d.writeUInt32LE(map(e.ref(d.readUInt32LE(4))), 4);
    entries.push(field('LVLO', d));
  }
  // A model comes after the entries.
  const at = out.findIndex((f) => f.toString('latin1', 0, 4) === 'MODL');
  return at < 0 ? [...out, ...entries] : [...out.slice(0, at), ...entries, ...out.slice(at)];
}

/** A merged record's fields with every form id passed through map(key) -> new id. */
function remapFields(m, map) {
  const forms = MERGE_FORM_FIELDS[m.type];
  if (!forms) return [];
  const id = (v) => (v ? map(m.ref(v)) : 0);
  return m.fields.map((f) => {
    let d = f.data;
    if (forms.has(f.type) && d.length === 4) d = u32(id(d.readUInt32LE(0)));
    else if (f.type === 'KWDA') {
      d = Buffer.from(d);
      for (let o = 0; o + 4 <= d.length; o += 4) d.writeUInt32LE(id(d.readUInt32LE(o)), o);
    } else if (m.type === 'LVLI' && f.type === 'LVLO') {
      d = Buffer.from(d); d.writeUInt32LE(id(d.readUInt32LE(4)), 4);
    } else if (ALT_TEXTURES.test(f.type)) {
      // count, then per texture: name length, name, texture set, index
      d = Buffer.from(d);
      let p = 4;
      for (let i = 0, n = d.readUInt32LE(0); i < n; i++) {
        p += 4 + d.readUInt32LE(p);
        d.writeUInt32LE(id(d.readUInt32LE(p)), p);
        p += 8;
      }
    } else if (m.type === 'WEAP' && f.type === 'CRDT' && d.length === 24) {
      d = Buffer.from(d); d.writeUInt32LE(id(d.readUInt32LE(16)), 16);
    } else if (m.type === 'STAT' && f.type === 'DNAM' && d.length >= 8) {
      d = Buffer.from(d); d.writeUInt32LE(id(d.readUInt32LE(4)), 4);
    }
    return field(f.type, d);
  });
}

// ── Worldspaces (for placed looms) ──────────────────────────────────────────

/**
 * Last WRLD record and persistent CELL of each wanted worldspace among the
 * plugins (in order). Placed references go in the persistent cell, so no
 * exterior cell record has to be copied.
 */
function readWorlds(plugins, worldKeys) {
  const want = new Set(worldKeys);
  const out = new Map();
  for (const name of plugins) {
    const file = locate(name);
    if (!file) continue;
    const buf = fs.readFileSync(file);
    const hsize = buf.readUInt32LE(4);
    const hflags = buf.readUInt32LE(8);
    const masters = readFields(buf.subarray(24, 24 + hsize)).filter((f) => f.type === 'MAST').map((f) => zread(f.data));
    const owners = masters.map((m) => m.toLowerCase());
    const ref = (id) => { const hi = id >>> 24; return `${hi < owners.length ? owners[hi] : name.toLowerCase()}|${(id & 0xffffff).toString(16)}`; };
    const rec = (at) => {
      const flags = buf.readUInt32LE(at + 8);
      let data = buf.subarray(at + 24, at + 24 + buf.readUInt32LE(at + 4));
      if (flags & 0x40000) data = zlib.inflateSync(data.subarray(4));
      return { plugin: name, localized: Boolean(hflags & 0x80), masters, ref, flags: flags & ~0x40000, fields: readFields(data) };
    };
    let off = 24 + hsize;
    while (off + 24 <= buf.length) {
      const size = buf.readUInt32LE(off + 4);
      if (buf.toString('latin1', off, off + 4) !== 'GRUP') break;
      if (buf.toString('latin1', off + 8, off + 12) === 'WRLD') {
        const end = off + size;
        let p = off + 24;
        let world = null;
        while (p + 24 <= end) {
          const t = buf.toString('latin1', p, p + 4);
          const sz = buf.readUInt32LE(p + 4);
          if (t === 'WRLD') {
            world = ref(buf.readUInt32LE(p + 12));
            if (want.has(world)) (out.get(world) || out.set(world, {}).get(world)).wrld = rec(p);
            p += 24 + sz;
            continue;
          }
          if (t === 'GRUP' && buf.readInt32LE(p + 12) === 1 && want.has(ref(buf.readUInt32LE(p + 8)))) {
            // World children: the persistent cell is the CELL record that comes first.
            const w = ref(buf.readUInt32LE(p + 8));
            if (buf.toString('latin1', p + 24, p + 28) === 'CELL' && (buf.readUInt32LE(p + 32) & 0x400)) {
              const c = rec(p + 24);
              c.key = ref(buf.readUInt32LE(p + 36));
              (out.get(w) || out.set(w, {}).get(w)).cell = c;
            }
          }
          p += t === 'GRUP' ? sz : 24 + sz;
        }
      }
      off += size;
    }
  }
  return out;
}

/** Form keys a copied WRLD or CELL record points at. */
function recordRefs(r, formFields) {
  const keys = [];
  for (const f of r.fields) {
    if (formFields.has(f.type) && f.data.length === 4 && f.data.readUInt32LE(0)) keys.push(r.ref(f.data.readUInt32LE(0)));
    if (f.type === 'XCLR') for (let o = 0; o + 4 <= f.data.length; o += 4) keys.push(r.ref(f.data.readUInt32LE(o)));
  }
  return keys;
}

/** The copied record with its forms remapped to this plugin's masters (and FULL written out as text). */
function copyRecord(r, type, formId, formFields, fid) {
  const out = [];
  for (const f of r.fields) {
    if (f.type === 'OFST' || f.type === 'CLSZ') continue;
    if (f.type === 'RNAM') throw new Error(`${type} from ${r.plugin} has region map data this build cannot copy`);
    if (f.type === 'FULL' && r.localized) {
      const text = loadStrings(GAME_DATA, r.plugin).get(f.data.readUInt32LE(0)) || '';
      out.push(field('FULL', zstring(text)));
      continue;
    }
    if (formFields.has(f.type) && f.data.length === 4) { const v = f.data.readUInt32LE(0); out.push(field(f.type, u32(v ? fid(r.ref(v)) : 0))); continue; }
    if (f.type === 'XCLR') { const d = Buffer.from(f.data); for (let o = 0; o + 4 <= d.length; o += 4) d.writeUInt32LE(fid(r.ref(d.readUInt32LE(o))), o); out.push(field('XCLR', d)); continue; }
    out.push(field(f.type, f.data));
  }
  return record(type, r.flags, formId, out);
}

// ── Binary helpers ──────────────────────────────────────────────────────────

function zstring(str) { return Buffer.concat([Buffer.from(str, 'latin1'), Buffer.from([0])]); }
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function field(type, data) {
  const h = Buffer.alloc(6); h.write(type, 0, 'latin1'); h.writeUInt16LE(data.length, 4);
  return Buffer.concat([h, data]);
}
function record(type, flags, formId, fields) {
  const data = Buffer.concat(fields);
  const h = Buffer.alloc(24);
  h.write(type, 0, 'latin1'); h.writeUInt32LE(data.length, 4); h.writeUInt32LE(flags, 8);
  h.writeUInt32LE(formId >>> 0, 12); h.writeUInt16LE(FORM_VERSION, 20);
  return Buffer.concat([h, data]);
}
/** A group under a record: label is a form id, type 1 world children, 6 cell children, 8 persistent. */
function groupOf(label, type, recs) {
  const data = Buffer.concat(recs);
  const h = Buffer.alloc(24);
  h.write('GRUP', 0, 'latin1'); h.writeUInt32LE(24 + data.length, 4); h.writeUInt32LE(label >>> 0, 8); h.writeInt32LE(type, 12);
  return Buffer.concat([h, data]);
}
function group(label, recs) {
  const data = Buffer.concat(recs);
  const h = Buffer.alloc(24);
  h.write('GRUP', 0, 'latin1'); h.writeUInt32LE(24 + data.length, 4); h.write(label, 8, 'latin1');
  return Buffer.concat([h, data]);
}
/** CTDA with the comparison and function kept; perk form remapped to this plugin's masters. */
function ctda(c, fid) {
  const b = Buffer.alloc(32);
  b.writeUInt8(c.op & ~0x04, 0);
  b.writeFloatLE(typeof c.comp === 'number' ? c.comp : 1, 4);
  b.writeUInt16LE(c.fn, 8);
  b.writeUInt32LE(typeof c.param1 === 'string' ? fid(c.param1) : c.param1, 12);
  b.writeUInt32LE(c.param2, 16);
  b.writeUInt32LE(c.runOn, 20);
  b.writeUInt32LE(0, 24);
  b.writeInt32LE(-1, 28);
  return b;
}

main();
