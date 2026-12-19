/**
 * world-theft-service.js
 *
 * Items the plugins place in the world, and the plants players gather.
 *
 * Theft. An item (or a plant) whose reference has an owner, or that stands in
 * a cell with an owner, belongs to someone: a house, a shop, an inn, a farm.
 * Taking it is allowed, as in Skyrim, but it is theft: the thief is told and
 * the people nearby see it. No bounty comes from it: only the Jarl, the
 * Steward or the Guard Commander set bounties (hold-law-service.js). Items
 * owned by the player or the player faction, and anything a player dropped
 * (0xff.. references), are free to take.
 *
 * Plants. Anyone can harvest a plant (FLOR, or a TREE that gives an
 * ingredient). What it gives decides the skill: crops (potatoes, wheat...)
 * are Farming, salt is Innkeeping or Prospecting, the rest is Alchemy.
 * Without that skill mastered some of it is ruined; with it, the higher the
 * tier the better the chance of taking more.
 *
 * Pace. One pickup per PICKUP_COOLDOWN_MS, and nothing else for
 * PLANT_COOLDOWN_MS after a harvest: the pickup animation (Immersive
 * Interactions, third person) could be skipped by grabbing the next item at
 * once, and first person had no wait at all. The wait shows as a small bar.
 * Coins, gems, keys, lockpicks, soul gems and arrows are taken at once.
 *
 * CLIENT_HARVEST_BAR: the bar shown by the player's game on the key press
 * (core/harvest-bar.js) instead of from here once the harvest arrives. Off:
 * players lost the harvest animation once it was on, and until that is
 * understood the server's bar stays.
 */
'use strict';

const commands = require('./commands');
const activationEvents = require('./core/activation-events');
const espm = require('./core/espm');
const placeNames = require('./core/place-names');
const formNames = require('./core/form-names');

const SUBSCRIBER = 'world-theft';
const PLANT_SKILL = 'alchemist';
/** Harvests that are farm produce, by the item's editor id. */
const CROP_RE = /potato|cabbage|leek|gourd|carrot|tomato|garlic|wheat|corn|onion|lettuce|barley|hops|\brye\b|oats?\b|flax|cotton|beet|turnip|pumpkin|squash|cucumber|radish|saltrice|ash ?yam|apple|pear\b|grape|chicken|birdegg03|rice|strawberr|watermelon|blackberr|mammothcheese|milk(?!thistle)/i;
/** Drink and dairy made on a farmstead: Innkeeping. */
const INN_RE = /butter(?!fly)|mead(?!ow)|wine/i;
/** Meat, fish and shellfish: Hunting. */
const HUNT_RE = /rabbit|pheasant|skeever|ratmeat|charredrat|horker|salmon|trout|pondfish|oarfish|bucketfish|tripodfish|spiderfish|mudcrab|clam|pearl/i;
const SALT_RE = /salt/i;
const NOT_SALT_RE = /(fire|frost|void)\s*salt/i;
/** Alchemy plants, never a crop even where a crop word is in the name. */
const ALCHEMY_RE = /nightshade|tundra ?cotton/i;
const MIN_BOUNTY = 5;
const MAX_BOUNTY = 1000;
const EMOTE_RANGE = 600;
const PICKUP_COOLDOWN_MS = 1200;
const PLANT_COOLDOWN_MS = 3000;
const CLIENT_HARVEST_BAR = false;
/** Loose small things (coins, gems, keys, lockpicks, soul gems, arrows) are taken at once. */
const NO_COOLDOWN_TYPES = new Set(['KEYM', 'SLGM', 'AMMO']);
const NO_COOLDOWN_MISC_RE = /gold0|coin|septim|drake|^gem|gem$|lockpick|ruby|sapphire|emerald|diamond|amethyst|garnet/i;

function pickedAtOnce(rec) {
  if (!rec) return false;
  if (NO_COOLDOWN_TYPES.has(rec.type)) return true;
  return rec.type === 'MISC' && NO_COOLDOWN_MISC_RE.test(String(rec.editorId || ''));
}
/** Time for the harvested ingredient to reach the inventory. */
const HARVEST_SETTLE_MS = 600;
/** EXP for each item a harvest gives, to each skill that knows the plant. */
const HARVEST_EXP = 4;

/** Without Alchemy, the chance a harvest is ruined. */
const UNSKILLED_RUIN_CHANCE = 0.4;
/** With Alchemy, the chance of one more, by tier (Novice..Master). */
const EXTRA_CHANCE = Object.freeze([0.2, 0.35, 0.5, 0.7, 0.9]);
/** Master only: the chance of a second extra. */
const MASTER_SECOND_CHANCE = 0.3;

/** actorId -> when it can pick up again. */
const _lastPickup = new Map();

/** Owners that make an item the player's own: the player and PlayerFaction. */
const PLAYER_OWNERS = new Set([0x7, 0xdb1]);

/** Map holds from place-data.json to hold stones. */
const HOLD_STONES = Object.freeze({
  'whiterun hold': 'whiterun',
  'the rift': 'riften',
  'eastmarch': 'windhelm',
  'the reach': 'markarth',
  'the pale': 'dawnstar',
  'haafingar': 'solitude',
  'hjaalmarch': 'morthal',
  'falkreath hold': 'falkreath',
  'winterhold hold': 'winterhold'
});

/** Records whose DATA starts with the item's value (int32). */
const VALUE_IN_DATA = new Set(['MISC', 'INGR', 'WEAP', 'ARMO', 'SLGM', 'KEYM']);

let _deps = null;

function configure(overrides = {}) {
  _deps = {
    mp: overrides.mp || (typeof mp !== 'undefined' ? mp : null),
    espm: overrides.espm || espm,
    holdAt: overrides.holdAt || placeNames.holdAt,
    addBounty: overrides.addBounty || ((...a) => require('./hold-law-service').addBounty(...a)),
    hasMastered: overrides.hasMastered || ((c, s) => require('./skills-service').hasMasteredNow(c, s)),
    skillTier: overrides.skillTier || (async (c, s) => {
      const level = await require('./skills-service').skillLevel(c, s);
      return level > 0 ? require('./core/skills').tierIndex(level) : -1;
    }),
    changeItem: overrides.changeItem || ((actorId, baseId, delta) => {
      const { actorRef, baseRef } = require('./core/papyrus');
      if (delta > 0) deps().mp.callPapyrusFunction('method', 'ObjectReference', 'AddItem', actorRef(actorId), [baseRef(baseId), delta, true]);
      else deps().mp.callPapyrusFunction('method', 'ObjectReference', 'RemoveItem', actorRef(actorId), [baseRef(baseId), -delta, true, null]);
    }),
    setTimeout: overrides.setTimeout || ((fn, ms) => setTimeout(fn, ms)),
    random: overrides.random || Math.random,
    reportActivity: overrides.reportActivity || ((a) => require('./core/skill-activity').report(a)),
    showProgress: overrides.showProgress || ((actorId, data) => require('./core/browser-modal').pushModal(actorId, 'progress', data)),
    commands: overrides.commands || commands,
    logger: overrides.logger || console,
    isHarvested: overrides.isHarvested || ((refId) => {
      const { actorRef } = require('./core/papyrus');
      return deps().mp.callPapyrusFunction('method', 'ObjectReference', 'IsHarvested', actorRef(refId), []);
    }),
    now: overrides.now || (() => Date.now())
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

function field(fields, type) {
  return fields ? fields.find((f) => f && f.type === type) || null : null;
}

function u32(f, at = 0) {
  if (!f || !f.data || f.data.length < at + 4) return null;
  const d = f.data;
  return (d[at] | (d[at + 1] << 8) | (d[at + 2] << 16) | (d[at + 3] << 24)) >>> 0;
}

/** The owner a record names (XOWN), or 0. */
function ownerOf(fields) {
  return u32(field(fields, 'XOWN')) || 0;
}

/** Is this owner someone else (not the player, not PlayerFaction)? */
function isOtherOwner(owner) {
  if (!owner) return false;
  // Plugin-local ids: the top byte 0 is the first master, Skyrim.esm.
  return !((owner >>> 24) === 0 && PLAYER_OWNERS.has(owner & 0xffffff));
}

function baseOf(refId) {
  const m = deps().mp;
  try {
    const desc = m.get(refId, 'baseDesc');
    return desc ? m.getIdFromDesc(desc) : 0;
  } catch (_) {
    return 0;
  }
}

function placeOf(refId) {
  const m = deps().mp;
  try {
    const loc = m.get(refId, 'locationalData');
    return loc && loc.cellOrWorldDesc ? loc : null;
  } catch (_) {
    return null;
  }
}

/** The cell (or worldspace) desc's id, to read its record. */
function cellIdOf(desc) {
  try {
    return deps().mp.getIdFromDesc(desc);
  } catch (_) {
    return 0;
  }
}

/** Who owns a placed reference: its own owner, else its cell's. 0 = nobody. */
function referenceOwner(refId, place) {
  const own = ownerOf(deps().espm.fieldsOf(refId));
  if (own) return own;
  if (!place) return 0;
  const cellId = cellIdOf(place.cellOrWorldDesc);
  return cellId ? ownerOf(deps().espm.fieldsOf(cellId)) : 0;
}

function itemValue(baseId, type) {
  if (!VALUE_IN_DATA.has(type)) return 0;
  const v = u32(field(deps().espm.fieldsOf(baseId), 'DATA'));
  return v === null || v > 0x7fffffff ? 0 : v;
}

function bountyFor(value) {
  return Math.min(MAX_BOUNTY, Math.max(MIN_BOUNTY, Math.round(value)));
}

function isPlant(type, baseId) {
  if (type === 'FLOR') return true;
  return type === 'TREE' && Boolean(field(deps().espm.fieldsOf(baseId), 'PFIG'));
}

/**
 * How a harvest changes: -1 ruined, 0 as the plant gives, 1 or 2 more.
 * @param {boolean} mastered Alchemy is one of the character's mastered skills
 * @param {number} tier Alchemy tier index (0 Novice .. 4 Master)
 * @param {() => number} roll
 */
function plantYield(mastered, tier, roll) {
  if (!mastered) return roll() < UNSKILLED_RUIN_CHANCE ? -1 : 0;
  const t = Math.max(0, Math.min(EXTRA_CHANCE.length - 1, Number(tier) || 0));
  if (roll() >= EXTRA_CHANCE[t]) return 0;
  return t === EXTRA_CHANCE.length - 1 && roll() < MASTER_SECOND_CHANCE ? 2 : 1;
}

function itemCounts(actorId) {
  const counts = new Map();
  try {
    const inv = deps().mp.get(actorId, 'inventory');
    for (const e of (inv && inv.entries) || []) {
      if (e && Number.isInteger(e.baseId)) counts.set(e.baseId >>> 0, (counts.get(e.baseId >>> 0) || 0) + (Number(e.count) || 0));
    }
  } catch (_) { /* no inventory */ }
  return counts;
}

/** Skills that know how to take a harvest, from the item (or the plant) editor id. */
function harvestSkills(editorId) {
  const id = String(editorId || '');
  if (ALCHEMY_RE.test(id)) return [PLANT_SKILL];
  if (HUNT_RE.test(id)) return ['hunter'];
  if (INN_RE.test(id)) return ['innkeeper'];
  if (CROP_RE.test(id)) return ['farmer'];
  if (SALT_RE.test(id) && !NOT_SALT_RE.test(id)) return ['innkeeper', 'prospector'];
  return [PLANT_SKILL];
}

/** After the game hands over the harvest, take some back or add more. */
async function settleHarvest(casterId, characterId, plantBaseId, before) {
  const d = deps();
  let gained = null;
  let count = 0;
  for (const [baseId, n] of itemCounts(casterId)) {
    if (n > (before.get(baseId) || 0)) { gained = baseId; count = n - (before.get(baseId) || 0); break; }
  }
  if (gained === null) return 0;
  const lookupId = (id) => { try { return d.espm.lookup(id).editorId || ''; } catch (_) { return ''; } };
  const skillCodes = harvestSkills(`${lookupId(gained)} ${lookupId(plantBaseId)}`);
  const name = formNames.nameOf(gained);
  const verb = skillCodes[0] === 'farmer' ? 'Harvested' : skillCodes[0] === PLANT_SKILL ? 'Picked' : 'Gathered';
  // Practice for each item taken, whatever comes of it (a ruined harvest
  // counts as one); only a skill the character has earns it.
  const practice = (items) => {
    const n = Math.max(1, items);
    const what = name ? `${verb} ${n > 1 ? n + ' ' : ''}${name}` : `${verb} a plant`;
    for (const skill of skillCodes) d.reportActivity({ characterId, skill, amount: HARVEST_EXP * n, source: 'harvest', what });
  };
  const states = skillCodes.map((code) => d.hasMastered(characterId, code));
  // Skills not loaded yet: the harvest goes as the plant gives.
  if (states.every((m) => m === null)) { practice(count); return 0; }
  const mastered = states.some((m) => m === true);
  let tier = 0;
  if (mastered) {
    for (const code of skillCodes) {
      try { tier = Math.max(tier, await d.skillTier(characterId, code)); } catch (_) { /* keep */ }
    }
  }
  const delta = plantYield(mastered, tier, d.random);
  if (!delta) { practice(count); return 0; }
  try {
    d.changeItem(casterId, gained, delta);
  } catch (err) {
    d.logger.error(`[world-theft] harvest change for ${casterId.toString(16)} failed:`, err.message);
    practice(count);
    return 0;
  }
  practice(count + delta);
  d.commands.sendNotification(casterId, delta < 0
    ? 'You do not know how to harvest this properly, and ruin what you picked.'
    : 'You know just how to harvest this, and take more than most would.');
  return delta;
}

function holdStoneAt(place) {
  if (!place) return null;
  const pos = Array.isArray(place.pos) ? place.pos : [];
  const name = deps().holdAt(place.cellOrWorldDesc, Number(pos[0]), Number(pos[1]));
  return name ? HOLD_STONES[String(name).toLowerCase()] || null : null;
}

async function recordTheft(actorId, character, info) {
  const d = deps();
  const what = info.name || 'something';
  d.commands.sendNotification(actorId, `That belonged to someone. You stole ${what}.`);
  try {
    d.commands.broadcastProximityMessage(actorId, '* pockets something that is not theirs.', EMOTE_RANGE);
  } catch (_) { /* no one to see it */ }
  d.logger.log(`[world-theft] char=${character.characterId} took owned ${info.desc} (${what}, ${info.value}g) in ${info.holdId || 'no hold'}.`);
}

/**
 * The activation hook. Returns false to block (a plant without Alchemy);
 * anything else lets the game go on.
 */
function onActivate(targetId, casterId) {
  if (!targetId) return undefined;
  const character = commands.getActiveCharacterData(casterId);
  if (!character || !character.characterId) return undefined;

  const baseId = baseOf(targetId);
  if (!baseId) return undefined;
  const rec = deps().espm.lookup(baseId);
  const type = rec && rec.type;
  if (!type) return undefined;

  const plant = isPlant(type, baseId);
  if (!plant && !espm.TIPOS_DE_INVENTARIO.has(type)) return undefined;

  if (plant) {
    let harvested = false;
    try { harvested = Boolean(deps().isHarvested(targetId)); } catch (_) { /* unknown: let it go */ }
    if (harvested) {
      deps().commands.sendNotification(casterId, 'Already gathered. It grows back in time.');
      return false;
    }
  }

  const now = deps().now();
  if (plant || !pickedAtOnce(rec)) {
    if (now < (_lastPickup.get(casterId) || 0)) {
      if (plant) deps().commands.sendNotification(casterId, 'You are still gathering. Wait for the bar to finish.');
      return false;
    }
    _lastPickup.set(casterId, now + (plant ? PLANT_COOLDOWN_MS : PICKUP_COOLDOWN_MS));
  }

  if (plant) {
    if (!CLIENT_HARVEST_BAR) {
      // The wait before the next harvest, as a small bar.
      const plantName = formNames.nameOf(baseId);
      const skill = harvestSkills(rec.editorId)[0];
      try {
        deps().showProgress(casterId, { ms: PLANT_COOLDOWN_MS, label: `${skill === PLANT_SKILL ? 'Picking' : 'Harvesting'}${plantName ? ' ' + plantName : ''}` });
      } catch (_) { /* no UI */ }
    }
    const before = itemCounts(casterId);
    deps().setTimeout(() => {
      settleHarvest(casterId, character.characterId, baseId, before).catch(() => {});
    }, HARVEST_SETTLE_MS);
  }
  // Dropped by a player: nobody's but whoever picks it up.
  if (targetId >= 0xff000000) return undefined;

  const place = placeOf(targetId);
  const owner = referenceOwner(targetId, place);
  if (!isOtherOwner(owner)) return undefined;

  const info = {
    name: null,
    desc: `0x${targetId.toString(16)}`,
    value: itemValue(baseId, type),
    holdId: holdStoneAt(place)
  };
  try {
    const n = deps().mp.get(targetId, 'displayName') || deps().mp.get(targetId, 'name');
    if (typeof n === 'string' && n.trim()) info.name = n.trim();
  } catch (_) { /* nameless */ }
  recordTheft(casterId, character, info).catch(() => {});
  return undefined;
}

function initialize() {
  activationEvents.subscribe(SUBSCRIBER, onActivate);
  const m = deps().mp;
  // Bees, moths and pond fish: spawned by each game, caught there.
  if (m && typeof m.makeEventSource === 'function') require('./core/critter-catch').install(m, deps().logger);
  if (CLIENT_HARVEST_BAR && m && typeof m.makeEventSource === 'function') require('./core/harvest-bar').install(m, new RegExp([CROP_RE, INN_RE, HUNT_RE].map((r) => r.source).join('|'), 'i'), deps().logger, ALCHEMY_RE);
}

function shutdown() {
  activationEvents.unsubscribe(SUBSCRIBER);
  _lastPickup.clear();
}

function forget(actorId) {
  _lastPickup.delete(actorId);
  require('./core/critter-catch').forget(actorId);
}

module.exports = {
  SUBSCRIBER, PLANT_SKILL, HARVEST_EXP, PICKUP_COOLDOWN_MS, pickedAtOnce, PLANT_COOLDOWN_MS, forget, plantYield, harvestSkills, _settleHarvest: settleHarvest, HOLD_STONES, MIN_BOUNTY, MAX_BOUNTY,
  configure, onActivate, initialize, shutdown,
  _ownerOf: ownerOf, _isOtherOwner: isOtherOwner, _bountyFor: bountyFor, _recordTheft: recordTheft
};
