/**
 * core/lockpicking-rules.js — how a lock is picked
 *
 * As in Skyrim: somewhere on the pick's half circle (0 to 1) is the spot that
 * opens the lock. The player holds the pick at a place and turns. On the spot
 * it opens; near it the lock turns part of the way, further the closer it is;
 * elsewhere it does not move. Every failed turn wears the pick down until it
 * breaks. The spot stays where it is when a pick breaks.
 *
 * The server draws the spot and answers each turn; a player's game is never
 * told where it is.
 *
 * Stealth widens the spot and makes picks last longer, and so does the
 * Stealth perk for that tier of lock (PERKS). A tier needs the same tier of
 * Stealth; anyone may try a Novice lock.
 */
'use strict';

const LOCKS = Object.freeze([
  { name: 'Novice', spot: 0.12, near: 0.14, exp: 15 },
  { name: 'Apprentice', spot: 0.075, near: 0.09, exp: 25 },
  { name: 'Adept', spot: 0.045, near: 0.055, exp: 40 },
  { name: 'Expert', spot: 0.026, near: 0.035, exp: 60 },
  { name: 'Master', spot: 0.015, near: 0.022, exp: 90 }
]);
const PERKS = Object.freeze(['novice_locks', 'apprentice_locks', 'adept_locks', 'expert_locks', 'master_locks']);
const PERK_FACTOR = 1.5;
/** Failed turns, far from the spot, a pick survives at Stealth 0 and 99. */
const TURNS_MIN = 2.5;
const TURNS_MAX = 5;
/** The lock's turn is told in steps, so one answer does not give the spot away. */
const STEPS = 4;

function makeLock({ tier, level = 0, perk = false, random = Math.random }) {
  const skill = Math.max(0, Math.min(99, Number(level) || 0)) / 99;
  const factor = perk ? PERK_FACTOR : 1;
  const half = (LOCKS[tier].spot * (1 + skill) * factor) / 2;
  return {
    at: half + random() * (1 - 2 * half),
    half,
    near: LOCKS[tier].near,
    turns: (TURNS_MIN + (TURNS_MAX - TURNS_MIN) * skill) * factor,
    wear: 0
  };
}

/** One turn of the lock at `pos`; wears the pick. @returns {{turn: number, opened: boolean, broke: boolean}} */
function turnLock(lock, pos) {
  const p = typeof pos === 'number' && pos >= 0 && pos <= 1 ? pos : 0;
  const off = Math.abs(p - lock.at) - lock.half;
  if (off <= 0) return { turn: 1, opened: true, broke: false };
  const close = Math.max(0, 1 - off / lock.near);
  const turn = Math.min(STEPS - 1, Math.ceil(close * (STEPS - 1))) / STEPS;
  lock.wear += (1 - turn / 2) / lock.turns;
  const broke = lock.wear >= 0.999;
  if (broke) lock.wear = 0;
  return { turn, opened: false, broke };
}

const canTry = (tier, stealthTier) => tier === 0 || stealthTier >= tier;

module.exports = { LOCKS, PERKS, PERK_FACTOR, STEPS, makeLock, turnLock, canTry };
