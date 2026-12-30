/**
 * core/gear-tiers.js — material tiers for armor and weapons
 *
 * One table drives both sides: tools/crafting/build-armor-recipes.js uses it to
 * gate every crafting recipe in Oathbound_Misc.esp behind the crafter's
 * profession tier, and the server uses the generated data/gear-tiers.json to
 * keep players from equipping gear above their tier in the matching skill.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const TIER_KEYS = Object.freeze(['novice', 'apprentice', 'adept', 'expert', 'master', 'legendary']);
const TIER_NAMES = Object.freeze(['Novice', 'Apprentice', 'Adept', 'Expert', 'Master', 'Legendary']);
/** Tiers with a recipe perk of their own; Legendary is checked by the server (item-rules-service.js). */
const PERK_TIERS = 5;

/** First match wins, so the more specific materials come first. */
const MATERIAL_RULES = Object.freeze([
  [/guard(?!ian)/i, 'apprentice'],
  [/stormcloak|eastmarch/i, 'apprentice'],
  [/steel\s*plate|steelplate/i, 'expert'],
  [/dragon\s*(plate|scale|bone)/i, 'legendary'],
  [/daedric|daedra|ebony|glass|glacial|stalhrim|malachite/i, 'master'],
  [/orcish|orichalcum|quicksilver|elven\s*gilded|elvengilded|mithril|meteoric|ayleid/i, 'expert'],
  [/elven|moonstone|dwarven|dwemer|chitin|falmer|nordic|silver|gold|vampire|nightingale|thievesguild|thieves guild|darkbrotherhood|dark brotherhood|blades|moragtong|morag tong|altmer|thalmor|dunmer|bosmer|minotaur/i, 'adept'],
  [/steel|corundum|bonemold|scaled|scalemail|imperial|dawnguard|hunter|penitus|khajii?t|wolf/i, 'apprentice'],
  [/iron|hide|leather|studded|fur\b|forsworn|draugr|ancient\s*nord|\bwood|bone|bronze|copper|brass|chainmail|common/i, 'novice']
]);

/** Crafting materials by editor id. */
const INGREDIENT_RULES = Object.freeze([
  [/^(DragonBone|DragonScales)$/i, 'legendary'],
  [/^(IngotEbony|ingotMalachite|IAMIIngotGlacialCrystal|DaedraHeart|DLC2OreStalhrim)$/i, 'master'],
  [/^(IngotQuicksilver|IngotOrichalcum|BSKIngotMeteoricIron|BSKOreMeteoricIron|BSKOreMithril|BSKIngotMithril)$/i, 'expert'],
  [/^(ingotSilver|IngotGold|IngotIMoonstone|IngotDwarven|DLC2ChitinPlate|ChaurusChitin|BSKMinotaurHide)$/i, 'adept'],
  [/^(IngotSteel|IngotCorundum|DLC2NetchLeather|DLC2BoneMold.*)$/i, 'apprentice'],
  [/^(IngotIron|Leather01|LeatherStrips|Hide.*|Pelt.*|Firewood01|BSKIngot(Copper|Brass|Bronze|Tin)|BSKOre(Copper|Tin))$/i, 'novice']
]);

/** Ore and the ingot it smelts into share a tier (same as core/skills.js ORE_TIERS). */
const ORE_RULES = Object.freeze([
  [/ebony|malachite|glacial|stalhrim/i, 'master'],
  [/quicksilver|orichalcum|mithril|meteoric/i, 'expert'],
  [/moonstone|silver|gold|dwarven|dwemer/i, 'adept'],
  [/corundum|steel/i, 'apprentice'],
  [/iron|copper|tin\b|bronze|brass/i, 'novice']
]);

function tierIndexOf(key) {
  return TIER_KEYS.indexOf(key);
}

function firstMatch(rules, text) {
  if (!text) return null;
  for (const [re, tier] of rules) if (re.test(text)) return tier;
  return null;
}

function highest(tiers) {
  let best = -1;
  for (const t of tiers) best = Math.max(best, tierIndexOf(t));
  return best >= 0 ? TIER_KEYS[best] : null;
}

/**
 * Tier of a piece of gear.
 * @param {{keywords?: string[], name?: string, edid?: string, ingredients?: string[]}} item
 * @returns {{tier: string|null, by: string}}
 */
function classify(item) {
  const label = `${item.name || ''} ${item.edid || ''}`;
  if (/guard(?!ian)/i.test(label)) return { tier: 'apprentice', by: 'guard' };
  if (/stormcloak|eastmarch/i.test(label)) return { tier: 'apprentice', by: 'name' };
  if (/steel\s*plate|steelplate/i.test(label)) return { tier: 'expert', by: 'name' };
  // Plain wooden bows carry no material keyword and were tiered by damage.
  if (/\b(long|hunting)\s*bow\b/i.test(label)) return { tier: 'novice', by: 'name' };
  const materials = (item.keywords || []).filter((k) => /material/i.test(k));
  const own = materials.filter((k) => !/^WAF_/i.test(k));
  const byKeyword = highest((own.length ? own : materials).map((k) => firstMatch(MATERIAL_RULES, k)).filter(Boolean));
  if (byKeyword) return { tier: byKeyword, by: 'keyword' };
  const byName = firstMatch(MATERIAL_RULES, label);
  if (byName) return { tier: byName, by: 'name' };
  const byIngredient = highest((item.ingredients || []).map((e) => firstMatch(INGREDIENT_RULES, e)).filter(Boolean));
  if (byIngredient) return { tier: byIngredient, by: 'ingredients' };
  return { tier: null, by: 'unknown' };
}

const DRAGON_RE = /dragon\s*(plate|scale|bone)/i;
/** Gear of the Golden Saints and Dark Seducers. */
const SAINTS_RE = /golden\s*saint|dark\s*seducer/i;

/**
 * Material that is never found: 'dragon', 'ebony' and 'saints' are only made, 'daedric'
 * is not made either. Many uniques (Dawnbreaker, Nightingale Blade) borrow the
 * Daedric or ebony keyword, so those two go by the name. Bound weapons, staffs and
 * jewelry do not count.
 * @param {{keywords?: string[], name?: string, edid?: string}} item
 */
function rareMaterial(item) {
  const label = `${item.name || ''} ${item.edid || ''}`;
  const keywords = item.keywords || [];
  if (/bound|\bstaff\b/i.test(label) || /^steel/i.test(item.name || '') || keywords.includes('ArmorJewelry')) return null;
  if (/daedric|dremora/i.test(label)) return 'daedric';
  if (DRAGON_RE.test(label) || keywords.some((k) => /material/i.test(k) && !/^WAF_/i.test(k) && DRAGON_RE.test(k))) return 'dragon';
  if (SAINTS_RE.test(label)) return 'saints';
  return /ebony/i.test(label) ? 'ebony' : null;
}

/**
 * Ebony is out of the game unless EBONY_ENABLED=true (skymp/gamemode/.env, the
 * mining's switch, core/ore-veins.js). The recipes are inside Oathbound_Misc.esp, so after
 * changing it build that plugin again with the same setting.
 */
function ebonyEnabled() {
  return require('./ore-veins').ebonyEnabled();
}

/**
 * Is this item ebony: gear, jewelry, the ore or the ingot? Goes by the name.
 * Boethiah's Ebony Mail, Mephala's Ebony Blade, a dragon priest's mask and the
 * quest claw are not.
 */
function isEbonyItem(item) {
  if (/^DA\d\d|DragonPriest|DragonClaw/i.test(item.edid || '')) return false;
  return /ebony/i.test(`${item.name || ''} ${item.edid || ''}`);
}

/** Tier of an ingot or other smelter output, from its own name or its ore. */
function smeltTier(outputEdid, inputEdids = []) {
  return firstMatch(ORE_RULES, outputEdid) || highest(inputEdids.map((e) => firstMatch(ORE_RULES, e)).filter(Boolean)) || 'novice';
}

/** Skill a weapon trains, from its DNAM animation type. */
const WEAPON_SKILL_BY_ANIM = Object.freeze({ 1: 'one_handed', 2: 'one_handed', 3: 'one_handed', 4: 'one_handed', 5: 'two_handed', 6: 'two_handed', 7: 'archery', 9: 'archery' });

/** Skill an armor piece needs, from its armor type (0 light, 1 heavy, 2 clothing). */
function armorSkill(armorType) {
  if (armorType === 1) return 'heavy_armor';
  if (armorType === 0) return 'light_armor';
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Tier perks (Oathbound_Misc.esp): crafting recipes require them
// ─────────────────────────────────────────────────────────────────────────────

const CRAFT_SKILLS = Object.freeze({ metal_worker: 'Metalworking', outfitter: 'Outfitting', carpenter: 'Carpentry', innkeeper: 'Innkeeping' });

function tierPerk(skill, tierKey) {
  return `OB_${CRAFT_SKILLS[skill]}_${TIER_NAMES[Math.min(tierIndexOf(tierKey), PERK_TIERS - 1)]}`;
}

/** Perks a crafter owns: one per tier up to their own. */
function tierPerksFor(skill, tierIdx) {
  if (!CRAFT_SKILLS[skill] || !(tierIdx >= 0)) return [];
  return TIER_KEYS.slice(0, Math.min(tierIdx + 1, PERK_TIERS)).map((t) => tierPerk(skill, t));
}

function allTierPerks() {
  return Object.keys(CRAFT_SKILLS).flatMap((s) => TIER_KEYS.slice(0, PERK_TIERS).map((t) => tierPerk(s, t)));
}

// ─────────────────────────────────────────────────────────────────────────────
// Runtime lookup (server)
// ─────────────────────────────────────────────────────────────────────────────

const DATA_FILE = path.join(__dirname, '..', 'data', 'gear-tiers.json');
let _table = null;
let _rare = new Map();
/** The ebony items (isEbonyItem), out of the game while ebonyEnabled() is false. */
let _ebony = new Set();

function normalizeDesc(desc) {
  const m = /^(?:0x)?0*([0-9a-f]+):(.+)$/i.exec(String(desc || '').trim());
  return m ? `${m[1].toLowerCase()}:${m[2].toLowerCase()}` : null;
}

function load(file = DATA_FILE) {
  _table = new Map();
  _rare = new Map();
  _ebony = new Set();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [desc, entry] of Object.entries(raw.items || {})) {
      const key = normalizeDesc(desc);
      if (key && Array.isArray(entry)) _table.set(key, { skill: entry[0], tier: entry[1] });
    }
    for (const [material, list] of Object.entries(raw.rare || {})) for (const desc of list) _rare.set(normalizeDesc(desc), material);
    _ebony = new Set((raw.ebony || []).map(normalizeDesc));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[gear-tiers] Could not read', file, err.message);
  }
  return _table.size;
}

function setTable(entries, rare = {}, ebony = []) {
  _table = new Map();
  _rare = new Map(Object.entries(rare).map(([desc, m]) => [normalizeDesc(desc), m]));
  _ebony = new Set(ebony.map(normalizeDesc));
  for (const [desc, entry] of Object.entries(entries)) _table.set(normalizeDesc(desc), entry);
}

/** @returns {{skill: string, tier: number}|null} tier is an index into TIER_KEYS */
function lookup(desc) {
  if (!_table) load();
  return _table.get(normalizeDesc(desc)) || null;
}

/** 'dragon', 'daedric', 'ebony', 'saints' or null. */
function rareOf(desc) {
  if (!_table) load();
  return _rare.get(normalizeDesc(desc)) || null;
}

/** Every item that is never found: FormDescs, lower case. */
function rareItems() {
  if (!_table) load();
  return [...new Set([..._rare.keys(), ...(ebonyEnabled() ? [] : _ebony)])];
}

/** Out of the game for now: never found, made, smelted or improved. */
function isOut(desc) {
  if (ebonyEnabled()) return false;
  if (!_table) load();
  return _ebony.has(normalizeDesc(desc));
}

/**
 * Can a character with these skill levels use the item?
 * @param {{skill: string, tier: number}} entry
 * @param {(skill: string) => number} levelOf effective level, 0 when the skill is not owned
 * @param {(level: number) => number} tierIndexOfLevel core/skills.js tierIndex
 */
function canUse(entry, levelOf, tierIndexOfLevel) {
  if (!entry) return { ok: true };
  // Novice gear (iron, hide, leather...) is for anyone; the skill opens the tiers above it.
  if (entry.tier === 0) return { ok: true };
  const level = Number(levelOf(entry.skill)) || 0;
  if (level <= 0) return { ok: false, skill: entry.skill, required: TIER_NAMES[entry.tier], have: null };
  const have = tierIndexOfLevel(level);
  return { ok: have >= entry.tier, skill: entry.skill, required: TIER_NAMES[entry.tier], have: TIER_NAMES[have] };
}

module.exports = {
  TIER_KEYS,
  TIER_NAMES,
  PERK_TIERS,
  rareMaterial,
  rareOf,
  rareItems,
  ebonyEnabled,
  isEbonyItem,
  isOut,
  MATERIAL_RULES,
  INGREDIENT_RULES,
  WEAPON_SKILL_BY_ANIM,
  CRAFT_SKILLS,
  tierPerk,
  tierPerksFor,
  allTierPerks,
  DATA_FILE,
  tierIndexOf,
  classify,
  smeltTier,
  armorSkill,
  normalizeDesc,
  load,
  setTable,
  lookup,
  canUse
};
