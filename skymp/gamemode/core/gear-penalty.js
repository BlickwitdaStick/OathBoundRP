/**
 * core/gear-penalty.js — gear above a character's tier works badly
 *
 * Anyone can wear or wield anything. Armor above the wearer's tier gives a
 * quarter of its protection (a tenth two or more tiers above), and a weapon
 * above the wielder's tier hits for a quarter (a tenth).
 *
 * Done the way core/weapon-damage.js does weapon skills: hidden tokens the
 * server's conditional damage stage counts.
 *  - CLUMSY_TOKEN on the attacker: 1 = weapon one tier too high, 2 = more.
 *  - ARMOR_TOKEN on the target: STEP^count, the damage the missing
 *    protection lets through (SkyMP's TES5 armor formula, base ratings).
 */

'use strict';

/** Skyrim.esm creature skins: non-playable, weightless, never worn, not overridden in the load order. */
const CLUMSY_TOKEN = 0x6dc9b; // SkinHare
const ARMOR_TOKEN = 0xa919c; // SkinChicken

const ONE_TIER = 0.25;
const MORE_TIERS = 0.1;

const ARMOR_STEP = 1.05;
/** 1.05^34 = 5.25: from 80% protection down to none. */
const MAX_ARMOR_STEPS = 34;

/** SkyMP TES5DamageFormula: fArmorScalingFactor and fMaxArmorRating. */
const ARMOR_SCALING = 0.12;
const MAX_ARMOR_PERCENT = 80;

/** Share of an item's worth that is left, by how many tiers it is above the character. */
function shareFor(tiersAbove) {
  if (!(tiersAbove > 0)) return 1;
  return tiersAbove === 1 ? ONE_TIER : MORE_TIERS;
}

function damageTaken(rating) {
  return 1 - Math.min(Math.max(0, rating) * ARMOR_SCALING, MAX_ARMOR_PERCENT) / 100;
}

/**
 * Token count for the wearer's armor.
 * @param {{rating: number, share: number}[]} pieces worn armor, base rating and share left
 */
function armorSteps(pieces) {
  let full = 0;
  let worn = 0;
  for (const p of pieces || []) {
    const r = Math.max(0, Number(p.rating) || 0);
    full += r;
    worn += r * (p.share === undefined ? 1 : p.share);
  }
  const ratio = damageTaken(worn) / damageTaken(full);
  if (!(ratio > 1)) return 0;
  return Math.min(MAX_ARMOR_STEPS, Math.round(Math.log(ratio) / Math.log(ARMOR_STEP)));
}

/** Token count for the wielder's weapons: the worst one held. */
function clumsySteps(tiersAboveList) {
  const worst = Math.max(0, ...(tiersAboveList || []).map((n) => Number(n) || 0));
  return worst <= 0 ? 0 : worst === 1 ? 1 : 2;
}

function hex(n) {
  return `0x${(n >>> 0).toString(16)}`;
}

function condition(fn, param, comparison, value, logicalOperator, runsOn = 'Subject') {
  return { function: fn, runsOn, comparison, value, parameter1: param, parameter2: '', logicalOperator };
}

/**
 * Entries for `damageMultConditionalFormulaSettings`, merged in by
 * core/weapon-damage.js formulaSettings.
 * @param {number[]} weaponKeywords every WeapType keyword
 */
function formulaSettings(prefix, weaponKeywords) {
  const out = {};
  const weapon = weaponKeywords.map((kw, i) => condition('SkympGetDamageSourceHasKeyword', hex(kw), '==', 1, i === weaponKeywords.length - 1 ? 'AND' : 'OR'));
  out[`${prefix}clumsy_1`] = {
    physicalDamageMultiplier: ONE_TIER,
    conditions: [condition('GetItemCount', hex(CLUMSY_TOKEN), '>=', 1, 'AND'), ...weapon]
  };
  out[`${prefix}clumsy_2`] = {
    physicalDamageMultiplier: MORE_TIERS / ONE_TIER,
    conditions: [condition('GetItemCount', hex(CLUMSY_TOKEN), '>=', 2, 'AND'), ...weapon]
  };
  for (let k = 1; k <= MAX_ARMOR_STEPS; k++) {
    out[`${prefix}armor_${String(k).padStart(2, '0')}`] = {
      physicalDamageMultiplier: ARMOR_STEP,
      conditions: [condition('GetItemCount', hex(ARMOR_TOKEN), '>=', k, 'AND', 'Target')]
    };
  }
  return out;
}

module.exports = {
  CLUMSY_TOKEN,
  ARMOR_TOKEN,
  ONE_TIER,
  MORE_TIERS,
  ARMOR_STEP,
  MAX_ARMOR_STEPS,
  shareFor,
  damageTaken,
  armorSteps,
  clumsySteps,
  formulaSettings
};
