/**
 * core/smashed-loot.js — what is left in a chest that was broken open
 *
 * The blow that takes the lock off also hits what is inside: bottles, herbs
 * and scrolls mostly, the rest now and then, and some of the coins are lost
 * in the splinters. Keys always survive. A picked chest keeps everything.
 */
'use strict';

const GOLD = 0x0000000f;
const GOLD_LOST = 0.3;
const FRAGILE = new Set(['ALCH', 'INGR', 'SCRL']);
const FRAGILE_LOST = 0.6;
const OTHER_LOST = 0.35;
/** Each piece of a stack up to this size is rolled for; a bigger one loses its share. */
const ROLL_UP_TO = 50;

function lostOf(count, chance, random) {
  if (count > ROLL_UP_TO) return Math.round(count * chance);
  let lost = 0;
  for (let i = 0; i < count; i++) if (random() < chance) lost++;
  return lost;
}

/**
 * @param {{baseId: number, count: number}[]} entries
 * @param {(baseId: number) => string} typeOf base record type; '' when unknown (kept)
 * @returns {{entries: object[], lost: number}}
 */
function smash(entries, typeOf, random = Math.random) {
  let lost = 0;
  const left = [];
  for (const e of entries || []) {
    const count = Number(e.count) || 0;
    const type = typeOf(e.baseId >>> 0);
    let gone = 0;
    if ((e.baseId >>> 0) === GOLD) gone = Math.floor(count * GOLD_LOST);
    else if (type && type !== 'KEYM') gone = lostOf(count, FRAGILE.has(type) ? FRAGILE_LOST : OTHER_LOST, random);
    lost += gone;
    if (count - gone > 0) left.push(gone ? { ...e, count: count - gone } : e);
  }
  return { entries: left, lost };
}

module.exports = { GOLD, GOLD_LOST, FRAGILE_LOST, OTHER_LOST, ROLL_UP_TO, smash };
