/**
 * core/fishing-rules.js — the odds and timings of Skyrim's own fishing
 *
 * The numbers are those of the game's fishing quest script
 * (ccbgssse001-fish.esm). Pure functions: no game, no database.
 *
 * A catch: { id, items: [form ids], list, rod, once, small, sequence, node, fish }.
 * Fish lists are [common, uncommon, rare] of [small, large]; junk lists are
 * [common, uncommon, rare].
 */
'use strict';

const RODS = Object.freeze({ standard: 0, alikri: 1, argonian: 2, dwarven: 3 });
const BIOMES = Object.freeze({ stream: 0, lake: 1, arctic: 2, cave: 3 });
const RARITY = Object.freeze({ common: 0, uncommon: 1, rare: 2 });

const CAST_MS = 3000;
const JUNK_MS = 3500;
/** Time to reel in once something is on the hook. */
const HOOKED_MS = 5000;
const BITE_MS = 350;
/** Fish are back at a spot at this hour. */
const MORNING = 6;

const between = (min, max, random) => min + Math.floor(random() * (max - min + 1));
const pick = (list, random) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];

/** Dawn and dusk: more fish, and better ones. */
const isMorningEvening = (hour) => (hour >= 6 && hour < 9) || (hour >= 18 && hour < 21);

const firstWaitMs = (random) => Math.round((3 + random() * 4) * 1000);

const basePopulation = (random) => 4 + between(1, 2, random);
const morningEveningBonus = (random) => between(2, 3, random);
/** What the water looks like: 1 calm, 2 a few ripples, 3 many. */
const populationLook = (left) => (left >= 4 ? 3 : left > 0 ? 2 : 1);

function rarityOf(roll, common, uncommon) {
  if (roll >= common) return RARITY.common;
  return roll >= uncommon ? RARITY.uncommon : RARITY.rare;
}

function bitesFish({ rod, left, firstEver, random }) {
  if (firstEver) return true;
  const chance = 0.1 * (rod === RODS.dwarven ? 4 : 1) * (left >= 4 ? 1 : left > 0 ? 2 : 100);
  return 1 - random() >= chance;
}

function pickJunk(junk, { rod, isCaught, random }) {
  const dwarven = rod === RODS.dwarven;
  const rarity = rarityOf(random(), 0.35 + (dwarven ? 0.3 : 0), 0.03 + (dwarven ? 0.06 : 0));
  const list = (junk[rarity] || []).filter((c) => !c.once || !isCaught(c));
  return list.length ? { ...pick(list, random), rarity } : null;
}

function pickFish(fish, { rod, hour, random }) {
  const special = rod === RODS.alikri || rod === RODS.argonian;
  const prime = isMorningEvening(hour);
  const rarity = rarityOf(random(), 0.25 + (special ? 0.2 : 0) + (prime ? 0.1 : 0), 0.03 + (special ? 0.07 : 0) + (prime ? 0.05 : 0));
  const smallAt = 0.5 * (rod === RODS.alikri ? 0.4 : rod === RODS.argonian ? 1.6 : 1);
  const list = ((fish[rarity] || [])[random() >= smallAt ? 0 : 1]) || [];
  return list.length ? { ...pick(list, random), rarity } : null;
}

/** What bites next, or null for nothing. */
function nextCatch({ fish, junk, rod, left, hour, firstEver = false, isCaught = () => false, random = Math.random }) {
  const hit = bitesFish({ rod, left, firstEver, random }) ? pickFish(fish, { rod, hour, random }) : null;
  return hit || pickJunk(junk, { rod, isCaught, random });
}

/**
 * The bites of a catch: how long to wait before each nibble, and before the
 * hook. The game waits the first time twice: before the first nibble and after it.
 */
function biteTimes(hit) {
  if (!hit.fish) return { nibbles: [], hookMs: JUNK_MS };
  const end = hit.sequence.findIndex((s) => !(s > 0));
  const times = (end < 0 ? hit.sequence : hit.sequence.slice(0, end)).map((s) => Math.round(s * 1000));
  if (!times.length) return { nibbles: [], hookMs: JUNK_MS };
  return { nibbles: [times[0], ...times.slice(0, -1)], hookMs: times[times.length - 1] };
}

/** Game hours until the fish are back. */
const hoursToMorning = (hour) => ((MORNING - hour + 24) % 24) || 24;

module.exports = {
  RODS, BIOMES, RARITY, CAST_MS, HOOKED_MS, BITE_MS,
  isMorningEvening, firstWaitMs, basePopulation, morningEveningBonus, populationLook, nextCatch, biteTimes, hoursToMorning
};
