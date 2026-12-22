/**
 * core/gear-care.js — wear, repair and improvement of weapons and armor
 *
 * Condition runs from 1000 (new) to 0 (broken) and is kept on each copy of an
 * item by the server. Gear works fully down to half its condition, then loses
 * strength, to a quarter when broken; it is never destroyed (the damage itself
 * is worked out in the server, Inventory::GetConditionShare).
 *
 * Only the craft that makes a piece of gear, at its tier, repairs and improves it.
 */

'use strict';

const MAX = 1000;
const HALF = 500;

/** Hits until a new item is broken, by material tier (Novice to Legendary). */
const WEAPON_HITS = Object.freeze([500, 600, 700, 800, 900, 1100]);
/** Per piece; each hit taken wears one of the worn pieces. */
const ARMOR_HITS = Object.freeze([150, 180, 210, 240, 270, 330]);
/** Only one hit in WEAR_EVERY wears, by that much more: fewer writes. */
const WEAR_EVERY = 5;

const IMPROVEMENTS = Object.freeze([null, 'Fine', 'Superior', 'Exquisite', 'Flawless', 'Epic', 'Legendary']);
/**
 * Smithing the game is given by craft tier (-1 without the craft first), so that
 * its menu offers at least what the tier reaches. The server decides the result.
 */
const SMITHING = Object.freeze([15, 15, 31, 48, 65, 82, 100]);
const MASTER = 4;
const EXPERT = 3;

/** Condition a hit takes: 0 most of the time. */
function wearFor(kind, tier, { power = false, random = Math.random } = {}) {
  if (random() * WEAR_EVERY >= 1) return 0;
  const hits = (kind === 'armor' ? ARMOR_HITS : WEAPON_HITS)[Math.max(0, Math.min(5, tier || 0))];
  return Math.round((MAX / hits) * WEAR_EVERY * (power ? 1.5 : 1));
}

const conditionOf = (entry) => (Number.isInteger(entry && entry.condition) ? Math.max(0, Math.min(MAX, entry.condition)) : MAX);
const improvementOf = (entry) => Math.max(0, Math.min(6, Math.round(((Number(entry && entry.health) || 1) - 1) * 10)));
/** The game's own value for an improvement; none when there is none. */
const healthOf = (improvement) => (improvement > 0 ? Math.round((1 + improvement / 10) * 10) / 10 : undefined);

/** What a player is told when a hit takes gear below a mark, or null. */
function warning(before, after) {
  if (after === 0 && before > 0) return 'broken';
  if (after < 250 && before >= 250) return 'badly worn';
  if (after < HALF && before >= HALF) return 'worn';
  return null;
}

/**
 * One go at the bench repairs and improves together, like the game's own menu.
 * @param {{condition: number, improvement: number, itemTier: number, crafterTier: number, enchanted?: boolean, daedric?: boolean}} o
 *        crafterTier -1 without the craft
 * @returns {{ok: true, condition: number, improvement: number} | {ok: false, why: 'craft'|'tier'|'enchanted'|'daedric'|'max'}}
 */
function workPlan({ condition, improvement, itemTier, crafterTier, enchanted = false, daedric = false }) {
  if (crafterTier < Math.min(itemTier, MASTER)) return { ok: false, why: 'craft' };
  // Novice gets to Fine, Master to Epic, Legendary to Legendary.
  const why = daedric ? 'daedric' : crafterTier < itemTier ? 'tier' : enchanted && crafterTier < EXPERT ? 'enchanted' : 'max';
  const best = why === 'max' ? Math.max(improvement, crafterTier + 1) : improvement;
  if (condition >= MAX && best === improvement) return { ok: false, why };
  return { ok: true, condition: MAX, improvement: best };
}

module.exports = {
  MAX, HALF, WEAPON_HITS, ARMOR_HITS, WEAR_EVERY, IMPROVEMENTS,
  wearFor, conditionOf, improvementOf, healthOf, warning, SMITHING, workPlan
};
