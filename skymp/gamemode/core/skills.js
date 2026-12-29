/**
 * core/skills.js — Skills, levels, tiers, EXP and attributes (domain layer)
 *
 * Pure functions only: no database, no `mp`. skills-service.js persists and
 * applies what this module decides; core/skill-trees.js holds the tree nodes.
 *
 * ─── One level system for everything ────────────────────────────────────────
 * Every skill AND the soul use the same scale:
 *
 *   Novice 1-19 · Apprentice 20-39 · Adept 40-59 · Expert 60-79 · Master 80-99
 *   Legendary 100 — granted ONLY by staff. Earned EXP stops at level 99.
 *
 * ─── Chosen skills ───────────────────────────────────────────────────────────
 * A character has only the skills they choose: up to five, in any category,
 * and each of them can level to 99 (Master). A skill that is not chosen does
 * not exist for that character: it is not shown, earns no EXP, unlocks no
 * recipes or perks, and its Skyrim skill sits at 0. Changing a choice happens
 * at a temple, with a cooldown that grows with every change in 30 days.
 *
 * Magic is apart from the masteries. It stays closed until the character
 * is taught the basics of spellcasting; then every
 * school is open to them, each can level to 99, and none takes a mastery.
 *
 * In the database a chosen skill is a `primary` row. A `secondary` row is a
 * skill set aside (or practised under the old rules): it keeps its EXP, and
 * choosing it again gives the levels back.
 *
 * ─── Attributes ─────────────────────────────────────────────────────────────
 * Eight attributes start from the race/sex table. Each character level above
 * 1 gives ATTRIBUTE_POINTS_PER_LEVEL points (cap 100 per attribute). 50 is
 * neutral; every full 5 points above adds +1 to the skills that attribute
 * governs, every full 5 below subtracts 1 (45 → -1, 55 → +1).
 *
 * The character level rises with the sum of skill levels gained. The soul has
 * its own EXP track; each soul tier above Novice adds one attribute point and
 * every 10 soul levels add +1% to all skill EXP.
 */

'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Tiers and levels
// ─────────────────────────────────────────────────────────────────────────────

const TIERS = Object.freeze([
  Object.freeze({ key: 'novice', name: 'Novice', min: 1, max: 19 }),
  Object.freeze({ key: 'apprentice', name: 'Apprentice', min: 20, max: 39 }),
  Object.freeze({ key: 'adept', name: 'Adept', min: 40, max: 59 }),
  Object.freeze({ key: 'expert', name: 'Expert', min: 60, max: 79 }),
  Object.freeze({ key: 'master', name: 'Master', min: 80, max: 99 }),
  Object.freeze({ key: 'legendary', name: 'Legendary', min: 100, max: 100 })
]);

const MIN_LEVEL = 1;
/** Highest level EXP can reach. */
const MAX_EARNED_LEVEL = 99;
/** Staff only. */
const LEGENDARY_LEVEL = 100;
/** Skills that are not mastered stop at the top of Adept. */
const ADEPT_CAP = 59;
/** Older name of ADEPT_CAP. */
const SECONDARY_CAP = ADEPT_CAP;
const MASTER_LEVEL = 80;
/** Skills a character can master at once. */
const MAX_MASTERIES = 5;

function clampLevel(level) {
  const n = Math.floor(Number(level) || 0);
  return Math.max(MIN_LEVEL, Math.min(LEGENDARY_LEVEL, n));
}

/** @returns {{key: string, name: string, min: number, max: number}} */
function tierOf(level) {
  const l = clampLevel(level);
  for (const t of TIERS) if (l <= t.max) return t;
  return TIERS[TIERS.length - 1];
}

function tierIndex(level) {
  return TIERS.indexOf(tierOf(level));
}

/**
 * EXP needed to go from `level` to `level + 1`.
 * From 40 up: 99 + level² (level 98 → 9,703, slow at the top on purpose).
 * Below 40 it is gentler, 20 + 1.975·level + level³/40, so Apprentice comes
 * within the first few sessions. No level costs more than it did under the
 * old 99 + level² curve, so stored EXP never reads as a lower level.
 */
function expToNext(level) {
  const l = Math.floor(Number(level) || 0);
  if (l < MIN_LEVEL || l >= MAX_EARNED_LEVEL) return 0;
  if (l >= 40) return 99 + l * l;
  return Math.round(20 + 1.975 * l + (l * l * l) / 40);
}

/** Cumulative EXP to reach each level (index = level; 0 and 1 → 0). */
const EXP_TABLE = (() => {
  const t = [0, 0];
  for (let l = 2; l <= 99; l++) t.push(t[l - 1] + expToNext(l - 1));
  return Object.freeze(t);
})();

/** Total EXP needed to reach `level` from level 1. */
function expForLevel(level) {
  const l = Math.max(MIN_LEVEL, Math.min(MAX_EARNED_LEVEL, Math.floor(Number(level) || 0)));
  return EXP_TABLE[l];
}

/**
 * Level reached with `exp` total EXP, never above `cap` (99 by default).
 * Legendary is not reachable through EXP.
 */
function levelFromExp(exp, cap = MAX_EARNED_LEVEL) {
  const e = Math.max(0, Math.floor(Number(exp) || 0));
  const top = Math.max(MIN_LEVEL, Math.min(MAX_EARNED_LEVEL, cap));
  let lo = MIN_LEVEL;
  let hi = top;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (expForLevel(mid) <= e) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/**
 * Progress inside the current level, for display.
 * @returns {{level, tier, exp, into, needed}}
 */
function progressOf(exp, { cap = MAX_EARNED_LEVEL, legendary = false } = {}) {
  if (legendary) {
    return { level: LEGENDARY_LEVEL, tier: tierOf(LEGENDARY_LEVEL).name, exp: Number(exp) || 0, into: 0, needed: 0 };
  }
  const level = levelFromExp(exp, cap);
  const atCap = level >= cap;
  return {
    level,
    tier: tierOf(level).name,
    exp: Math.max(0, Math.floor(Number(exp) || 0)),
    into: atCap ? 0 : Math.max(0, Math.floor(Number(exp) || 0) - expForLevel(level)),
    needed: atCap ? 0 : expToNext(level)
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Attributes
// ─────────────────────────────────────────────────────────────────────────────

const ATTRIBUTES = Object.freeze([
  'agility', 'endurance', 'intelligence', 'luck', 'personality', 'speed', 'strength', 'willpower'
]);

const ATTRIBUTE_NAMES = Object.freeze({
  agility: 'Agility',
  endurance: 'Endurance',
  intelligence: 'Intelligence',
  luck: 'Luck',
  personality: 'Personality',
  speed: 'Speed',
  strength: 'Strength',
  willpower: 'Willpower'
});

const ATTRIBUTE_CAP = 100;
const ATTRIBUTE_NEUTRAL = 50;
const ATTRIBUTE_POINTS_PER_LEVEL = 3;

/** [agility, endurance, intelligence, luck, personality, speed, strength, willpower] */
function attrs(values) {
  const out = {};
  ATTRIBUTES.forEach((key, i) => { out[key] = values[i]; });
  return Object.freeze(out);
}

/**
 * Base attributes by race and sex (owner's table, 2026-11-21).
 * `raceIds` are the vanilla Skyrim.esm RACE records, playable and vampire.
 */
const RACES = Object.freeze({
  argonian: Object.freeze({
    name: 'Argonian', raceIds: Object.freeze([0x13740, 0x8883a]),
    male: attrs([50, 30, 40, 50, 30, 50, 40, 30]), female: attrs([40, 30, 50, 50, 30, 40, 40, 40])
  }),
  breton: Object.freeze({
    name: 'Breton', raceIds: Object.freeze([0x13741, 0x8883c]),
    male: attrs([30, 30, 50, 50, 40, 40, 40, 50]), female: attrs([30, 30, 50, 50, 40, 40, 30, 50])
  }),
  dark_elf: Object.freeze({
    name: 'Dark Elf', raceIds: Object.freeze([0x13742, 0x8883d]),
    male: attrs([40, 40, 40, 50, 30, 50, 40, 30]), female: attrs([40, 30, 40, 50, 40, 50, 40, 30])
  }),
  high_elf: Object.freeze({
    name: 'High Elf', raceIds: Object.freeze([0x13743, 0x88840]),
    male: attrs([40, 40, 50, 50, 40, 30, 30, 40]), female: attrs([40, 30, 50, 50, 40, 40, 30, 40])
  }),
  imperial: Object.freeze({
    name: 'Imperial', raceIds: Object.freeze([0x13744, 0x88844]),
    male: attrs([30, 40, 40, 50, 50, 40, 40, 30]), female: attrs([30, 40, 40, 50, 50, 30, 40, 40])
  }),
  khajiit: Object.freeze({
    name: 'Khajiit', raceIds: Object.freeze([0x13745, 0x88845]),
    male: attrs([50, 30, 40, 50, 40, 40, 40, 30]), female: attrs([50, 40, 40, 50, 40, 40, 30, 30])
  }),
  nord: Object.freeze({
    name: 'Nord', raceIds: Object.freeze([0x13746, 0x88794]),
    male: attrs([40, 50, 30, 50, 30, 40, 50, 30]), female: attrs([40, 40, 30, 50, 40, 40, 50, 30])
  }),
  orc: Object.freeze({
    name: 'Orc', raceIds: Object.freeze([0x13747, 0xa82b9]),
    male: attrs([35, 50, 30, 50, 30, 30, 45, 50]), female: attrs([35, 50, 40, 50, 25, 30, 45, 45])
  }),
  redguard: Object.freeze({
    name: 'Redguard', raceIds: Object.freeze([0x13748, 0x88846]),
    male: attrs([40, 50, 30, 50, 30, 40, 50, 30]), female: attrs([40, 50, 30, 50, 40, 40, 40, 30])
  }),
  wood_elf: Object.freeze({
    name: 'Wood Elf', raceIds: Object.freeze([0x13749, 0x88884]),
    male: attrs([50, 30, 40, 50, 40, 50, 30, 30]), female: attrs([50, 30, 40, 50, 40, 50, 30, 30])
  })
});

/** RACE form id → race key, or null for a race not in the table. */
const RACE_EDITOR_IDS = Object.freeze([
  ['khajiit', /khajiit|raht|ohmes|pahmar|dagi|suthay|cathay|alfiq|senche/i],
  ['argonian', /argonian/i],
  ['high_elf', /highelf|altmer/i],
  ['dark_elf', /darkelf|dunmer/i],
  ['wood_elf', /woodelf|bosmer/i],
  ['breton', /breton/i],
  ['imperial', /imperial/i],
  ['redguard', /redguard/i],
  ['orc', /orc/i],
  ['nord', /nord/i]
]);

function raceKeyFromRaceId(raceId) {
  const id = Number(raceId) >>> 0;
  for (const [key, race] of Object.entries(RACES)) {
    if (race.raceIds.includes(id)) return key;
  }
  let editorId = null;
  try { editorId = require('./espm').editorIdOf(id); } catch { editorId = null; }
  if (!editorId) return null;
  const hit = RACE_EDITOR_IDS.find(([key, re]) => RACES[key] && re.test(editorId));
  return hit ? hit[0] : null;
}

function baseAttributes(raceKey, isFemale) {
  const race = RACES[raceKey];
  if (!race) throw new Error(`skills: unknown race '${raceKey}'`);
  return { ...(isFemale ? race.female : race.male) };
}

/** Sanitises an attribute object: every key present, integers. */
function normalizeAttributes(obj) {
  const out = {};
  for (const key of ATTRIBUTES) out[key] = Math.trunc(Number(obj && obj[key]) || 0);
  return out;
}

/** base + added, each clamped to 0..100. */
function totalAttributes(base, added) {
  const b = normalizeAttributes(base);
  const a = normalizeAttributes(added);
  const out = {};
  for (const key of ATTRIBUTES) out[key] = Math.max(0, Math.min(ATTRIBUTE_CAP, b[key] + a[key]));
  return out;
}

/**
 * 50 → 0; each full 5 above → +1; each full 5 below → -1.
 * 45 → -1, 41 → -1, 40 → -2, 55 → +1, 59 → +1, 100 → +10.
 */
function attributeModifier(value) {
  const v = Math.max(0, Math.min(ATTRIBUTE_CAP, Math.trunc(Number(value) || 0)));
  const d = v - ATTRIBUTE_NEUTRAL;
  return d >= 0 ? Math.floor(d / 5) : (-Math.floor(-d / 5) || 0);
}

// ─────────────────────────────────────────────────────────────────────────────
// Skill catalog
// ─────────────────────────────────────────────────────────────────────────────

const CATEGORIES = Object.freeze(['profession', 'combat', 'armor', 'movement', 'magic']);

const CATEGORY_NAMES = Object.freeze({
  profession: 'Profession',
  combat: 'Combat',
  armor: 'Armor',
  movement: 'Movement',
  magic: 'Magic'
});

/**
 * `attribute` — which attribute's modifier applies (null = none; Luck has no
 *               skill, it only nudges drop/yield chances).
 * `vanillaAv` — the Skyrim actor value(s) this skill drives on the player's
 *               client, or null when Skyrim has no matching skill.
 * `earns`     — what gives EXP, shown in the F3 menu. Keep it in step with
 *               skills-service.js handleReport and the activity reporters.
 */
const SKILLS = Object.freeze([
  // Professions
  { code: 'outfitter', name: 'Outfitting', practitioner: 'Outfitter', category: 'profession', attribute: 'agility', vanillaAv: 'Smithing',
    description: 'Light armor, clothes, leather goods, backpacks, boxes and bandoliers.',
    earns: 'Crafting tanner recipes at a station.' },
  { code: 'metal_worker', name: 'Metalworking', practitioner: 'Metal Worker', category: 'profession', attribute: 'endurance', vanillaAv: 'Smithing',
    description: 'Smelting with charcoal, heavy armor and weapons.',
    earns: 'Smelting and smithing recipes at a station.' },
  { code: 'carpenter', name: 'Carpentry', practitioner: 'Carpenter', category: 'profession', attribute: 'strength', vanillaAv: null,
    description: 'Bows, crossbows, practice weapons, arrows and wood goods at a carpentry bench; turns wood into charcoal.',
    earns: 'Chopping wood.' },
  { code: 'alchemist', name: 'Alchemy', practitioner: 'Alchemist', category: 'profession', attribute: 'intelligence', vanillaAv: 'Alchemy',
    description: 'Picking flowers and making potions.',
    earns: 'Mixing potions and poisons.' },
  { code: 'enchanter', name: 'Enchanting', practitioner: 'Enchanter', category: 'profession', attribute: 'intelligence', vanillaAv: 'Enchanting',
    description: 'Enchanting items.',
    earns: 'Crafting enchanter recipes at a station.' },
  { code: 'farmer', name: 'Farming', practitioner: 'Farmer', category: 'profession', attribute: 'endurance', vanillaAv: null,
    description: 'Farming and turning crops into goods such as flour.',
    earns: 'Crafting farmer recipes at a station.' },
  { code: 'innkeeper', name: 'Innkeeping', practitioner: 'InnKeeper', category: 'profession', attribute: 'personality', vanillaAv: 'Speechcraft',
    description: 'Cooking and brewing food and drink.',
    earns: 'Cooking and brewing recipes at a station.' },
  { code: 'hunter', name: 'Hunting', practitioner: 'Hunter', category: 'profession', attribute: 'agility', vanillaAv: null,
    description: 'Pelts and goods from animals by harvesting, and fishing.',
    earns: 'Fishing, and hunter recipes at a station.' },
  { code: 'prospector', name: 'Prospecting', practitioner: 'Prospector', category: 'profession', attribute: 'strength', vanillaAv: null,
    description: 'Mining ore veins.',
    earns: 'Mining ore.' },
  { code: 'beast_tamer', name: 'Beast Taming', practitioner: 'Beast Tamer', category: 'profession', attribute: 'personality', vanillaAv: null,
    description: 'Taming animals, from goats and cows to horses, wolves, rhinos and bears.',
    earns: 'Taming animals, milking cows and feeding your own animals.' },
  // Combat
  { code: 'one_handed', name: 'One-Handed', category: 'combat', attribute: 'strength', vanillaAv: 'OneHanded',
    description: 'All one-handed weapons.',
    earns: 'Landing hits with a one-handed weapon; power attacks give more.' },
  { code: 'two_handed', name: 'Two-Handed', category: 'combat', attribute: 'strength', vanillaAv: 'TwoHanded',
    description: 'All two-handed weapons.',
    earns: 'Landing hits with a two-handed weapon; power attacks give more.' },
  { code: 'archery', name: 'Archery', category: 'combat', attribute: 'agility', vanillaAv: 'Marksman',
    description: 'Bows and crossbows.',
    earns: 'Hitting with arrows and bolts.' },
  { code: 'block', name: 'Block', category: 'combat', attribute: 'endurance', vanillaAv: 'Block',
    description: 'Catching blows on a shield or a raised weapon.',
    earns: 'Blocking hits that would have struck you.' },
  { code: 'dual_wielding', name: 'Dual Wielding', category: 'combat', attribute: 'agility', vanillaAv: null,
    description: 'Fighting with a one-handed weapon in each hand.',
    earns: 'Landing hits with a one-handed weapon in each hand.' },
  { code: 'unarmed', name: 'Unarmed', category: 'combat', attribute: 'speed', vanillaAv: null,
    description: 'Fighting with fists only.',
    earns: 'Landing punches with empty hands.' },
  // Armor
  { code: 'heavy_armor', name: 'Heavy Armor', category: 'armor', attribute: 'endurance', vanillaAv: 'HeavyArmor',
    description: 'Fighting in heavy armor.',
    earns: 'Being struck while wearing heavy body armor.' },
  { code: 'light_armor', name: 'Light Armor', category: 'armor', attribute: 'speed', vanillaAv: 'LightArmor',
    description: 'Fighting in light armor.',
    earns: 'Being struck while wearing light body armor.' },
  { code: 'mage_armor', name: 'Mage Armor', category: 'armor', attribute: 'willpower', vanillaAv: null,
    description: 'Robes and clothing: no penalties, very light protection, enough to survive.',
    earns: 'Being struck while wearing robes or clothes.' },
  // Movement
  { code: 'stealth', name: 'Stealth', category: 'movement', attribute: 'agility', vanillaAv: Object.freeze(['Sneak', 'Lockpicking', 'Pickpocket']),
    description: 'Sneaking, picking locks and picking pockets.',
    earns: 'Moving while sneaking, sneak attacks, picking locks and picking pockets.' },
  { code: 'athletics', name: 'Athletics', category: 'movement', attribute: 'endurance', vanillaAv: null,
    description: 'Sprinting.',
    earns: 'Distance covered sprinting.' },
  { code: 'acrobatics', name: 'Acrobatics', category: 'movement', attribute: 'speed', vanillaAv: null,
    description: 'Jumping, climbing and landing well.',
    earns: 'Jumping.' },
  // Magic
  { code: 'alteration', name: 'Alteration', category: 'magic', attribute: 'willpower', vanillaAv: 'Alteration', description: 'Alteration spells.',
    earns: 'Casting Alteration spells.' },
  { code: 'restoration', name: 'Restoration', category: 'magic', attribute: 'willpower', vanillaAv: 'Restoration', description: 'Restoration spells.',
    earns: 'Casting Restoration spells.' },
  { code: 'destruction', name: 'Destruction', category: 'magic', attribute: 'willpower', vanillaAv: 'Destruction', description: 'Destruction spells.',
    earns: 'Casting Destruction spells.' },
  { code: 'illusion', name: 'Illusion', category: 'magic', attribute: 'personality', vanillaAv: 'Illusion', description: 'Illusion spells.',
    earns: 'Casting Illusion spells.' },
  { code: 'conjuration', name: 'Conjuration', category: 'magic', attribute: 'intelligence', vanillaAv: 'Conjuration', description: 'Conjuration spells.',
    earns: 'Casting Conjuration spells.' },
  // Open like the schools above: Triumvirate's Druid spells (core/nature-magic.js).
  { code: 'nature', name: 'Nature', practitioner: 'Druid', category: 'magic', attribute: 'willpower',
    vanillaAv: ['Alteration', 'Conjuration', 'Restoration'], description: 'Magic of the wild: beasts, growth and the land.',
    earns: 'Casting Nature spells.' },
  // Skaal only: the Skaal Village stone sets the cap, never a mastery.
  { code: 'shamanism', name: 'Shamanism', practitioner: 'Shaman', category: 'magic', attribute: 'willpower', restricted: true,
    vanillaAv: ['Alteration', 'Conjuration', 'Restoration'], description: 'The old magic of the Skaal, the gifts of the All-Maker.',
    earns: 'Casting Skaal spells.' }
].map(s => Object.freeze(s)));

const SKILLS_BY_CODE = Object.freeze(Object.fromEntries(SKILLS.map(s => [s.code, s])));

/** The soul uses the same levels but is not a skill (no slot, no tree). */
const SOUL_CODE = 'soul';

function getSkill(code) {
  return SKILLS_BY_CODE[String(code || '').toLowerCase()] || null;
}

function skillsInCategory(category) {
  return SKILLS.filter(s => s.category === category);
}

/**
 * Finds a skill by code, name or practitioner ("Prospector", "one-handed",
 * "Metal Worker", "metal_worker"), for commands typed in chat.
 */
function findSkill(text) {
  const q = String(text || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!q) return null;
  if (SKILLS_BY_CODE[q]) return SKILLS_BY_CODE[q];
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s-]+/g, '_');
  return SKILLS.find(s => norm(s.name) === q || norm(s.practitioner) === q) || null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Owned skills, caps and EXP
// ─────────────────────────────────────────────────────────────────────────────

/** 'primary' = mastered (to 99); anything else stops at Adept. */
function capForSlot(slot) {
  return slot === 'primary' ? MAX_EARNED_LEVEL : ADEPT_CAP;
}

/** Cap of an owned row: its slot's, or the one the service set on it (Shamanism). */
function capOfRow(row) {
  if (row && row.legendary) return LEGENDARY_LEVEL;
  if (row && Number.isInteger(row.capOverride)) return Math.max(MIN_LEVEL, Math.min(MAX_EARNED_LEVEL, row.capOverride));
  return capForSlot(row && row.slot);
}

/**
 * Level of an owned skill row `{exp, slot, legendary}`.
 * Legendary always reads 100, whatever the slot.
 */
function levelOfRow(row) {
  if (!row) return 0;
  if (row.legendary) return LEGENDARY_LEVEL;
  return levelFromExp(row.exp, capOfRow(row));
}

/**
 * Adds EXP to an owned skill row, stopping at its slot cap.
 * @param {{exp: number, slot: string, legendary?: boolean}} row
 * @param {number} amount positive EXP
 * @param {{bonusPct?: number}} [opts] soul bonus in percent
 * @returns {{exp, gained, levelBefore, levelAfter, tierBefore, tierAfter, capped}}
 */
function addExp(row, amount, { bonusPct = 0 } = {}) {
  const current = Math.max(0, Math.floor(Number(row && row.exp) || 0));
  const levelBefore = levelOfRow(row);
  const capExp = expForLevel(row && row.legendary ? capForSlot(row.slot) : capOfRow(row));
  const raw = Math.max(0, Number(amount) || 0) * (1 + Math.max(0, Number(bonusPct) || 0) / 100);
  const add = Math.floor(raw);
  // Legendary rows keep counting EXP for the record but stay at 100.
  // A released mastery keeps EXP above its cap: never lower it.
  const next = row && row.legendary ? current + add : (current >= capExp ? current : Math.min(capExp, current + add));
  const after = { ...row, exp: next };
  const levelAfter = levelOfRow(after);
  return {
    exp: next,
    gained: next - current,
    levelBefore,
    levelAfter,
    tierBefore: tierOf(levelBefore).name,
    tierAfter: tierOf(levelAfter).name,
    capped: !(row && row.legendary) && next >= capExp
  };
}

/**
 * Skill level with the governing attribute's modifier applied, 1..99; only a
 * Legendary skill, given by staff, counts as 100.
 * This is the level gates and the vanilla actor value use.
 */
function effectiveLevel(skillCode, row, attributes) {
  const skill = getSkill(skillCode);
  const level = levelOfRow(row);
  if (!skill || level <= 0) return 0;
  const mod = skill.attribute ? attributeModifier((attributes || {})[skill.attribute] ?? ATTRIBUTE_NEUTRAL) : 0;
  return level >= LEGENDARY_LEVEL ? LEGENDARY_LEVEL : Math.max(MIN_LEVEL, Math.min(MAX_EARNED_LEVEL, level + mod));
}

// ─────────────────────────────────────────────────────────────────────────────
// Masteries
// ─────────────────────────────────────────────────────────────────────────────

/** Hidden until a Master of it teaches it; then it is chosen like any other skill. */
const TAUGHT_SKILL = 'enchanter';
const ENCHANTING_LOCKED_MESSAGE = 'A Master Enchanter has to teach you first.';
const lockedMessage = (code) => (code === TAUGHT_SKILL ? ENCHANTING_LOCKED_MESSAGE : MAGIC_LOCKED_MESSAGE);

/** Magic needs the basics of spellcasting, Enchanting a teacher; every other skill is open to all. */
function isOpenTo(skillCode, { magicUnlocked = false, enchantingUnlocked = false, shamanism = false } = {}) {
  const skill = getSkill(skillCode);
  if (!skill) return false;
  if (skill.restricted) return Boolean(shamanism);
  if (skill.code === TAUGHT_SKILL) return Boolean(enchantingUnlocked);
  return skill.category !== 'magic' || Boolean(magicUnlocked);
}

/** Schools of magic open with spellcasting, never as a mastery. */
function isMagicSchool(skillCode) {
  const skill = getSkill(skillCode);
  return Boolean(skill && skill.category === 'magic' && !skill.restricted);
}

function isChoosable(skillCode) {
  const skill = getSkill(skillCode);
  return Boolean(skill && !skill.restricted && skill.category !== 'magic');
}

const NOT_CHOOSABLE_MESSAGE = 'Shamanism is not chosen: the Skaal teach it.';
const MAGIC_NOT_MASTERY_MESSAGE = 'Magic is not a mastery: once a teacher shows you the basics, every school is open to you.';

function notChoosableMessage(skillCode) {
  return isMagicSchool(skillCode) ? MAGIC_NOT_MASTERY_MESSAGE : NOT_CHOOSABLE_MESSAGE;
}

/** The row a character has in a skill they never practised: Novice 1, not mastered. */
function implicitRow(skillCode) {
  return { skill_code: skillCode, slot: 'secondary', exp: 0, legendary: false, legendaryBonus: null, implicit: true };
}

/** A row the character actually has: chosen (primary), or made Legendary by staff. */
/** Extra Magicka for a character's best magic skill, by its rank. */
const MAGICKA_BY_TIER = Object.freeze({ novice: 50, apprentice: 100, adept: 200, expert: 300, master: 400, legendary: 400 });

/**
 * The Magicka a character gets from magic: the bonus of their highest-ranked
 * magic skill (they do not add up), nothing before magic is learned.
 * @param {Object<string, object>} rows  skill code → row
 */
function magickaBonus(rows, { magicUnlocked } = {}) {
  if (!magicUnlocked) return 0;
  let best = 0;
  for (const [code, row] of Object.entries(rows || {})) {
    const def = SKILLS.find((sk) => sk.code === code);
    if (!def || def.category !== 'magic' || !isActiveRow(row)) continue;
    best = Math.max(best, MAGICKA_BY_TIER[tierOf(levelOfRow(row)).key] || 0);
  }
  return best;
}

function isActiveRow(row) {
  return Boolean(row && (row.slot === 'primary' || row.legendary || row.extra));
}

/** @param {Array<{skill_code: string, slot: string}>} owned */
function masteredCodes(owned) {
  return (Array.isArray(owned) ? owned : []).filter(r => r && r.slot === 'primary' && !isMagicSchool(r.skill_code)).map(r => r.skill_code);
}

const MAGIC_LOCKED_MESSAGE = 'A teacher has to show you the basics of spellcasting.';

/**
 * Can a character master `skillCode` now, in a free slot (no temple needed)?
 * @returns {{ok: true} | {ok: false, code: string, message: string}}
 */
function canMaster(owned, skillCode, open = {}) {
  const skill = getSkill(skillCode);
  if (!skill) return { ok: false, code: 'unknown_skill', message: `Unknown skill '${skillCode}'.` };
  if (!isChoosable(skill.code)) return { ok: false, code: 'not_choosable', message: notChoosableMessage(skill.code) };
  if (!isOpenTo(skill.code, open)) return { ok: false, code: 'magic_locked', message: lockedMessage(skill.code) };
  const mastered = masteredCodes(owned);
  if (mastered.includes(skill.code)) return { ok: false, code: 'already_mastered', message: `You already have ${skill.name}.` };
  if (mastered.length >= MAX_MASTERIES) {
    return { ok: false, code: 'no_free_slot', message: `You already have ${mastered.length} skills. Change one at a temple.` };
  }
  return { ok: true };
}

/**
 * First masteries, picked in the F3 menu: 1 to 3 different open skills.
 * @returns {{ok: true, skills: string[]} | {ok: false, code, message}}
 */
function validateMasteryPicks(codes, open = {}) {
  const list = [...new Set((Array.isArray(codes) ? codes : []).map(c => String(c || '').toLowerCase()).filter(Boolean))];
  if (list.length < 1 || list.length > MAX_MASTERIES) {
    return { ok: false, code: 'bad_choice', message: `Choose 1 to ${MAX_MASTERIES} skills.` };
  }
  for (const code of list) {
    const skill = getSkill(code);
    if (!skill) return { ok: false, code: 'bad_choice', message: `Unknown skill '${code}'.` };
    if (!isChoosable(code)) return { ok: false, code: 'not_choosable', message: notChoosableMessage(code) };
    if (!isOpenTo(code, open)) return { ok: false, code: 'magic_locked', message: lockedMessage(code) };
  }
  return { ok: true, skills: list };
}

// ─── Temple swaps ─────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
const SWAP_WINDOW_MS = 30 * DAY_MS;
/** Wait after the 1st, 2nd, 3rd and 4th+ change inside 30 days. */
const SWAP_COOLDOWN_DAYS = Object.freeze([1, 3, 7, 30]);

/**
 * When may the character change masteries again?
 * After a change at time T, the wait depends on how many changes fell in the
 * 30 days up to T (that one included): 1 day, 3 days, 7 days, then 30.
 * @param {number[]} swapTimes ms timestamps of past changes
 * @returns {{ok: boolean, nextAt: number|null, waitMs: number}}
 */
function swapCooldown(swapTimes, now) {
  const times = (Array.isArray(swapTimes) ? swapTimes : []).map(Number).filter(Number.isFinite).sort((x, y) => x - y);
  if (!times.length) return { ok: true, nextAt: null, waitMs: 0 };
  const last = times[times.length - 1];
  const inWindow = times.filter(t => t > last - SWAP_WINDOW_MS).length;
  const days = SWAP_COOLDOWN_DAYS[Math.min(inWindow, SWAP_COOLDOWN_DAYS.length) - 1];
  const nextAt = last + days * DAY_MS;
  return { ok: now >= nextAt, nextAt, waitMs: Math.max(0, nextAt - now) };
}

/**
 * A change at a temple: release one or more masteries and, optionally, master
 * another skill in the same visit. Ends with at most MAX_MASTERIES. Someone
 * who kept more than three from before this rule must come down to three.
 * @param {{release: string[], master?: string|null}} change
 * @returns {{ok: true, release: string[], master: string|null} | {ok: false, code, message}}
 */
function checkSwap(owned, change, open = {}) {
  const mastered = masteredCodes(owned);
  const release = [...new Set((change && Array.isArray(change.release) ? change.release : []).map(c => String(c || '').toLowerCase()))];
  const master = change && change.master ? String(change.master).toLowerCase() : null;
  if (!release.length) return { ok: false, code: 'nothing', message: 'Choose a mastery to give up.' };
  for (const code of release) {
    if (!mastered.includes(code)) {
      const skill = getSkill(code);
      return { ok: false, code: 'not_mastered', message: `You do not have ${skill ? skill.name : code}.` };
    }
  }
  if (master) {
    const skill = getSkill(master);
    if (!skill) return { ok: false, code: 'unknown_skill', message: `Unknown skill '${master}'.` };
    if (release.includes(master)) return { ok: false, code: 'same', message: `You cannot give up and take ${skill.name} at once.` };
    if (mastered.includes(master)) return { ok: false, code: 'already_mastered', message: `You already have ${skill.name}.` };
    if (!isChoosable(master)) return { ok: false, code: 'not_choosable', message: notChoosableMessage(master) };
    if (!isOpenTo(master, open)) return { ok: false, code: 'magic_locked', message: lockedMessage(master) };
  }
  const after = mastered.length - release.length + (master ? 1 : 0);
  if (after > MAX_MASTERIES) {
    return { ok: false, code: 'too_many', message: `You may have ${MAX_MASTERIES} skills. Give up ${after - MAX_MASTERIES} more.` };
  }
  return { ok: true, release, master };
}

// ─────────────────────────────────────────────────────────────────────────────
// Character level, attribute points and the soul
// ─────────────────────────────────────────────────────────────────────────────

/** Every 5 skill levels gained (across all skills) is one character level. */
const SKILL_LEVELS_PER_CHARACTER_LEVEL = 5;
const MAX_CHARACTER_LEVEL = 99;

/** @param {number[]} skillLevels levels of every owned skill */
function characterLevel(skillLevels) {
  const gained = (skillLevels || []).reduce((sum, l) => sum + Math.max(0, Math.min(MAX_EARNED_LEVEL, Number(l) || 0) - 1), 0);
  return Math.min(MAX_CHARACTER_LEVEL, 1 + Math.floor(gained / SKILL_LEVELS_PER_CHARACTER_LEVEL));
}

/** Soul tiers above Novice each add an attribute point (Legendary = 5). */
function soulAttributeBonus(soulLevel) {
  return tierIndex(soulLevel);
}

/** +1% EXP on every skill per 10 soul levels (Legendary = +10%). */
function soulExpBonusPct(soulLevel) {
  return Math.floor(clampLevel(soulLevel) / 10);
}

/** Points available to spend = level points + soul bonus − points already spent. */
function attributePointsAvailable({ characterLevel: level, soulLevel = 1, spent = 0 }) {
  const earned = (Math.max(1, Number(level) || 1) - 1) * ATTRIBUTE_POINTS_PER_LEVEL + soulAttributeBonus(soulLevel);
  return Math.max(0, earned - Math.max(0, Number(spent) || 0));
}

/**
 * Spends attribute points.
 * @param {{base: object, added: object, available: number, spend: object}} p
 *        `spend` = {strength: 2, agility: 1}; only positive integers.
 * @returns {{ok: true, added: object, used: number} | {ok: false, code, message}}
 */
function spendAttributePoints({ base, added, available, spend }) {
  const s = normalizeAttributes(spend);
  let used = 0;
  for (const key of ATTRIBUTES) {
    if (s[key] < 0) return { ok: false, code: 'negative', message: 'Points can only be added.' };
    used += s[key];
  }
  if (used === 0) return { ok: false, code: 'nothing', message: 'Choose at least one point to spend.' };
  if (used > available) return { ok: false, code: 'not_enough', message: `You only have ${available} point(s) to spend.` };
  const b = normalizeAttributes(base);
  const a = normalizeAttributes(added);
  const out = {};
  for (const key of ATTRIBUTES) {
    out[key] = a[key] + s[key];
    if (b[key] + out[key] > ATTRIBUTE_CAP) {
      return { ok: false, code: 'over_cap', message: `${ATTRIBUTE_NAMES[key]} cannot go above ${ATTRIBUTE_CAP}.` };
    }
  }
  return { ok: true, added: out, used };
}

/**
 * Points the player spent (staff edits are tracked in the same `added` object,
 * so the service passes its own count; this helper is the plain sum).
 */
function sumAdded(added) {
  const a = normalizeAttributes(added);
  return ATTRIBUTES.reduce((sum, key) => sum + Math.max(0, a[key]), 0);
}

// ─────────────────────────────────────────────────────────────────────────────
// Vanilla stats driven by attributes (applied on the player's client)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Health, magicka and stamina start at 100 and every attribute point above
 * POOL_FLOOR_ATTRIBUTE (the lowest any race starts with) adds to them.
 */
const MIN_POOL = 100;
const POOL_FLOOR_ATTRIBUTE = 30;

/**
 * Attribute → Skyrim actor values. Carry weight and speed are vanilla at
 * 50 everywhere (carry 300, speed 100).
 */
function derivedStats(attributes) {
  const a = normalizeAttributes(attributes);
  const d = (key) => a[key] - ATTRIBUTE_NEUTRAL;
  const up = (key) => Math.max(0, a[key] - POOL_FLOOR_ATTRIBUTE);
  return {
    Health: Math.max(MIN_POOL, Math.round(MIN_POOL + 2 * up('endurance') + 0.5 * up('strength'))),
    Magicka: Math.max(MIN_POOL, Math.round(MIN_POOL + 2 * up('intelligence') + up('willpower'))),
    Stamina: Math.max(MIN_POOL, Math.round(MIN_POOL + up('agility') + up('endurance'))),
    CarryWeight: Math.max(100, Math.round(300 + 4 * d('strength'))),
    SpeedMult: Math.max(80, Math.min(130, Math.round(100 + 0.5 * d('speed'))))
  };
}

/** The chance of one more when gathering: +0.2% per point of Luck above 50, never negative. */
function luckBonusChance(luck) {
  return Math.max(0, (Math.min(ATTRIBUTE_CAP, Number(luck) || 0) - ATTRIBUTE_NEUTRAL) * 0.002);
}

/**
 * Vanilla skill AVs. Two skills may drive the same AV (Outfitting and
 * Metalworking both drive Smithing): the higher one wins. A skill the
 * character never practised counts as Novice 1; a school of magic not yet
 * opened is 0, so a vanilla trainer or book on the client cannot give a head
 * start the server never saw.
 * @param {Object<string, {exp, slot, legendary}>} rowsByCode
 * @param {object} attributes
 * @param {{magicUnlocked?: boolean, enchantingUnlocked?: boolean}} [open]
 */
function vanillaSkillValues(rowsByCode, attributes, openFlags = {}) {
  const out = {};
  for (const skill of SKILLS) {
    if (!skill.vanillaAv) continue;
    const row = rowsByCode && rowsByCode[skill.code];
    const open = skill.restricted ? Boolean(row && row.extra) : isOpenTo(skill.code, openFlags);
    const value = isActiveRow(row) && open ? effectiveLevel(skill.code, row, attributes) : 0;
    for (const av of [].concat(skill.vanillaAv)) out[av] = Math.max(out[av] || 0, value);
  }
  return out;
}

/** Skills an attribute governs (for "Strength 55: +1 One-Handed"). */
function governedSkills(attributeKey) {
  return SKILLS.filter(s => s.attribute === attributeKey).map(s => s.code);
}

// ─────────────────────────────────────────────────────────────────────────────
// Profession gates (tier-based)
// ─────────────────────────────────────────────────────────────────────────────

/** Minimum tier to mine each ore. Anything not listed needs Master. */
const ORE_TIERS = Object.freeze({
  iron: 'novice',
  copper: 'novice',
  tin: 'novice',
  clay: 'novice',
  stone: 'novice',
  salt: 'novice',
  corundum: 'apprentice',
  silver: 'adept',
  gold: 'adept',
  moonstone: 'adept',
  chitin: 'adept',
  gem: 'adept',
  geode: 'adept',
  quicksilver: 'expert',
  orichalcum: 'expert',
  heartstone: 'expert',
  diamond: 'expert',
  malachite: 'master',
  stalhrim: 'master',
  ebony: 'master'
});

/**
 * Minimum tier to harvest a creature. Anything not listed needs Adept: a
 * novice hunter can skin a deer, not a troll.
 */
const CREATURE_TIERS = Object.freeze({
  rabbit: 'novice', fox: 'novice', deer: 'novice', elk: 'novice', goat: 'novice', fish: 'novice', mudcrab: 'novice', skeever: 'novice',
  wolf: 'apprentice', horker: 'apprentice', slaughterfish: 'apprentice', spider: 'apprentice', sabre_cat: 'apprentice',
  bear: 'adept', troll: 'adept', chaurus: 'adept', ice_wolf: 'adept', snow_sabre_cat: 'adept',
  frost_troll: 'expert', mammoth: 'expert', cave_bear: 'expert', snow_bear: 'expert', spriggan: 'expert',
  dragon: 'master', giant: 'master'
});

function tierMinLevel(tierKey) {
  const t = TIERS.find(x => x.key === tierKey);
  return t ? t.min : TIERS[4].min;
}

/** @returns {{ok: boolean, required: string, requiredLevel: number}} */
function checkTierGate(table, key, fallbackTier, level) {
  const tierKey = table[String(key || '').toLowerCase()] || fallbackTier;
  const requiredLevel = tierMinLevel(tierKey);
  return { ok: clampLevel(level) >= requiredLevel, required: TIERS.find(x => x.key === tierKey).name, requiredLevel };
}

function canMine(ore, prospectorLevel) {
  return checkTierGate(ORE_TIERS, ore, 'master', prospectorLevel);
}

function canHarvestCreature(creature, hunterLevel) {
  return checkTierGate(CREATURE_TIERS, creature, 'adept', hunterLevel);
}

module.exports = {
  TAUGHT_SKILL,
  MAGICKA_BY_TIER,
  magickaBonus,
  isActiveRow,
  TIERS,
  MIN_LEVEL,
  MAX_EARNED_LEVEL,
  LEGENDARY_LEVEL,
  SECONDARY_CAP,
  ADEPT_CAP,
  MASTER_LEVEL,
  MAX_MASTERIES,
  ATTRIBUTES,
  ATTRIBUTE_NAMES,
  ATTRIBUTE_CAP,
  ATTRIBUTE_NEUTRAL,
  ATTRIBUTE_POINTS_PER_LEVEL,
  RACES,
  CATEGORIES,
  CATEGORY_NAMES,
  SKILLS,
  SOUL_CODE,
  SKILL_LEVELS_PER_CHARACTER_LEVEL,
  MAX_CHARACTER_LEVEL,
  ORE_TIERS,
  CREATURE_TIERS,
  clampLevel,
  tierOf,
  tierIndex,
  expToNext,
  expForLevel,
  levelFromExp,
  progressOf,
  raceKeyFromRaceId,
  baseAttributes,
  normalizeAttributes,
  totalAttributes,
  attributeModifier,
  getSkill,
  skillsInCategory,
  findSkill,
  capForSlot,
  capOfRow,
  levelOfRow,
  addExp,
  effectiveLevel,
  isOpenTo,
  isChoosable,
  isMagicSchool,
  notChoosableMessage,
  MAGIC_NOT_MASTERY_MESSAGE,
  MAGIC_LOCKED_MESSAGE,
  implicitRow,
  masteredCodes,
  canMaster,
  validateMasteryPicks,
  swapCooldown,
  checkSwap,
  governedSkills,
  SWAP_COOLDOWN_DAYS,
  SWAP_WINDOW_MS,
  DAY_MS,
  characterLevel,
  soulAttributeBonus,
  soulExpBonusPct,
  attributePointsAvailable,
  spendAttributePoints,
  sumAdded,
  derivedStats,
  luckBonusChance,
  vanillaSkillValues,
  tierMinLevel,
  canMine,
  canHarvestCreature
};
