/**
 * core/tamed-species.js — which animals can be tamed, and how hard it is
 *
 * Pure: no game, no database. beast-tamer-service.js uses it.
 *
 *   tier     Beast Taming tier it takes (0 Novice .. 4 Master)
 *   feed     what it eats; one is used up by every try
 *   lead     a strip of leather is used when it is tamed
 *   bite     share of the tamer's full health lost when it turns on them
 *   fights   follows its owner into a fight
 *   body     what it becomes once tamed, by the animal it was ('*' for any);
 *            without one it keeps its own body
 *   indoors  follows its owner through doors into buildings
 */
'use strict';

const GREENS = ['64b2e:Skyrim.esm', '64b2f:Skyrim.esm', '64b40:Skyrim.esm', '64b3f:Skyrim.esm', '669a5:Skyrim.esm', '64b41:Skyrim.esm', '10d666:Skyrim.esm', '4b0ba:Skyrim.esm'];
const MEAT = ['669a2:Skyrim.esm', '65c99:Skyrim.esm', '65c9e:Skyrim.esm', '65c9a:Skyrim.esm', '65c9c:Skyrim.esm', '65c9b:Skyrim.esm', '669a4:Skyrim.esm', 'f2011:Skyrim.esm', '65c9d:Skyrim.esm', 'edb2e:Skyrim.esm', '65c9f:Skyrim.esm', '3bd14:Dragonborn.esm'];
const LEAD = '800e4:Skyrim.esm';
const GREENS_TEXT = 'an apple, carrot, cabbage, leek, potato, gourd or wheat';
const MEAT_TEXT = 'raw meat or fish';

const eats = (feed) => (feed === MEAT ? MEAT_TEXT : GREENS_TEXT);

const SPECIES = Object.freeze({
  chicken: { name: 'Chicken', tier: 0, feed: GREENS, bite: 0.05, indoors: true, races: ['a919d:Skyrim.esm'] },
  hare: { name: 'Hare', tier: 0, feed: GREENS, bite: 0.05, indoors: true, races: ['6dc99:Skyrim.esm'] },
  goat: { name: 'Goat', tier: 0, feed: GREENS, lead: true, bite: 0.12, races: ['131fa:Skyrim.esm', '6fc4a:Skyrim.esm'] },
  cow: {
    name: 'Cow', tier: 0, feed: GREENS, lead: true, bite: 0.2, milk: true, races: ['4e785:Skyrim.esm', '13e988:Labyrinthian - City of Bromjunaar.esp'],
    body: { '*': 'f802:Oathbound_Misc.esp', 'c39f1:Skyrim.esm': 'f805:Oathbound_Misc.esp' }
  },
  dog: { name: 'Dog', tier: 0, feed: MEAT, bite: 0.12, fights: true, indoors: true, races: ['131ee:Skyrim.esm', 'f1ac4:Skyrim.esm', '18b36:Dawnguard.esm', '18b33:Dawnguard.esm', '3d01:Dawnguard.esm'] },
  horse: { name: 'Horse', tier: 1, feed: GREENS, lead: true, bite: 0.25, mount: true, races: ['131fd:Skyrim.esm'] },
  fox: { name: 'Fox', tier: 1, feed: MEAT, bite: 0.08, indoors: true, races: ['109c7c:Skyrim.esm'] },
  deer: { name: 'Deer', tier: 1, feed: GREENS, lead: true, bite: 0.15, races: ['cf89b:Skyrim.esm'] },
  elk: { name: 'Elk', tier: 2, feed: GREENS, lead: true, bite: 0.25, races: ['131ed:Skyrim.esm'] },
  boar: { name: 'Boar', tier: 2, feed: GREENS, lead: true, bite: 0.25, fights: true, races: ['24038:Dragonborn.esm', '602432:BSAssets.esm'] },
  wolf: { name: 'Wolf', tier: 2, feed: MEAT, lead: true, bite: 0.25, fights: true, indoors: true, races: ['1320a:Skyrim.esm'] },
  rhino: { name: 'Woolly Rhino', tier: 3, feed: GREENS, lead: true, bite: 0.5, races: ['68f188:Skyrim Immersive Creatures Special Edition.esp'], body: { '*': 'f808:Oathbound_Misc.esp' } },
  sabre_cat: { name: 'Sabre Cat', tier: 3, feed: MEAT, lead: true, bite: 0.45, fights: true, races: ['13200:Skyrim.esm', '13202:Skyrim.esm'] },
  bear: { name: 'Bear', tier: 4, feed: MEAT, lead: true, bite: 0.55, fights: true, races: ['131e7:Skyrim.esm', '131e8:Skyrim.esm', '131e9:Skyrim.esm', 'ab1e5:BSHeartland.esm', 'd5665:BSHeartland.esm', 'd5663:BSHeartland.esm'] }
});

const TIER_NAMES = Object.freeze(['Novice', 'Apprentice', 'Adept', 'Expert', 'Master']);
/** Animals one Beast Tamer keeps at a time, by tier. Anyone may own one bought or given. */
const LIMITS = Object.freeze([1, 2, 3, 4, 5]);
const UNSKILLED_LIMIT = 1;

const normal = (desc) => String(desc || '').replace(/^0+(?=[0-9a-f])/i, '').toLowerCase();
const _byRace = new Map();
for (const [code, s] of Object.entries(SPECIES)) for (const r of s.races) _byRace.set(normal(r), code);

/** Dead, summoned or one of a kind: never tamed or milked, whatever their race. */
const NOT_ANIMALS = new Set(['1602c:Dawnguard.esm', '163ce:Dawnguard.esm', 'bdd0:Dawnguard.esm', 'bdcf:Dawnguard.esm', '966d:Dawnguard.esm', '9ccd7:Skyrim.esm', '43bd6a:MysticismMagic.esp'].map(normal));

/** Species code from the FormDescs of the race and of the animal itself, or null. */
function speciesOf(raceDesc, look) { return NOT_ANIMALS.has(normal(look)) ? null : _byRace.get(normal(raceDesc)) || null; }

/** The body a tamed one gets for the animal it was, or null to keep its own. */
function bodyOf(code, look) {
  const body = SPECIES[code] && SPECIES[code].body;
  if (!body) return null;
  const own = Object.keys(body).find((k) => k !== '*' && normal(k) === normal(look));
  return body[own || '*'];
}

/** Tier index of a skill level: 0 (not a Beast Tamer) gives -1. */
function tierOf(level) {
  const n = Number(level) || 0;
  if (n < 1) return -1;
  return Math.min(4, Math.floor(n / 20));
}

function limitFor(level) {
  const t = tierOf(level);
  return t < 0 ? UNSKILLED_LIMIT : LIMITS[t];
}

/**
 * Chance of one try, 0..1.
 * @param {number} level   Beast Taming level
 * @param {number} health  share of its health the animal has left: a worn out one is easier
 * @param {number} bonus   percent from perks
 */
function tameChance(code, level, health = 1, bonus = 0) {
  const need = SPECIES[code].tier;
  if (tierOf(level) < need) return 0;
  const above = Math.min(79, Number(level) - need * 20);
  const worn = 1 - Math.max(0, Math.min(1, Number.isFinite(health) ? health : 1));
  return Math.min(0.95, 0.4 + above * 0.0075 + worn * 0.2 + (Number(bonus) || 0) / 100);
}

/** Seconds a try takes. */
const tameSeconds = (code) => 6 + SPECIES[code].tier * 2;
/** EXP of taming one; a failed try gives a quarter. */
const tameExp = (code) => 40 + SPECIES[code].tier * 30;

/** A name as a player may write it, or null. */
function cleanName(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return /^[\p{L}][\p{L}' -]{1,23}$/u.test(s) ? s : null;
}

module.exports = {
  SPECIES, TIER_NAMES, LIMITS, UNSKILLED_LIMIT, LEAD, GREENS, MEAT, eats, normal,
  speciesOf, bodyOf, tierOf, limitFor, tameChance, tameSeconds, tameExp, cleanName
};
