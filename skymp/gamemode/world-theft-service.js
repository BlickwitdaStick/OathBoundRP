/**
 * world-theft-service.js
 *
 * Items the plugins place in the world, and the plants players gather.
 *
 * Theft. An item (or a plant) whose reference has an owner, or that stands in
 * a cell with an owner, belongs to someone: a house, a shop, an inn, a farm.
 * Taking it is allowed, as in Skyrim, but it is theft: the thief is told, the
 * people nearby see it, and the hold the item was in puts a bounty on the
 * thief worth the item (at least MIN_BOUNTY). Items owned by the player or
 * the player faction, and anything a player dropped (0xff.. references),
 * are free to take.
 *
 * Plants. Harvesting a plant (FLOR, or a TREE that gives an ingredient) needs
 * Alchemy as one of the character's mastered skills.
 *
 * Pace. One pickup or harvest per PICKUP_COOLDOWN_MS: the pickup animation
 * (Immersive Interactions, third person) could be skipped by grabbing the
 * next item at once, and first person had no wait at all.
 */
'use strict';

const commands = require('./commands');
const activationEvents = require('./core/activation-events');
const espm = require('./core/espm');
const placeNames = require('./core/place-names');

const SUBSCRIBER = 'world-theft';
const PLANT_SKILL = 'alchemist';
const MIN_BOUNTY = 5;
const MAX_BOUNTY = 1000;
const EMOTE_RANGE = 600;
const PICKUP_COOLDOWN_MS = 1200;

/** actorId -> when its last pickup went through. */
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
    commands: overrides.commands || commands,
    logger: overrides.logger || console,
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
  if (!info.holdId) {
    d.logger.log(`[world-theft] char=${character.characterId} took owned ${info.desc} outside any hold; no bounty.`);
    return;
  }
  try {
    await d.addBounty(info.holdId, character.characterId, bountyFor(info.value), `Theft (${what})`);
  } catch (err) {
    d.logger.error(`[world-theft] bounty for char=${character.characterId} failed:`, err.message);
  }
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

  const now = deps().now();
  if (now - (_lastPickup.get(casterId) || 0) < PICKUP_COOLDOWN_MS) return false;

  if (plant && deps().hasMastered(character.characterId, PLANT_SKILL) === false) {
    deps().commands.sendNotification(casterId, 'You do not know which parts of this plant are worth taking. Gathering plants needs Alchemy.');
    return false;
  }

  _lastPickup.set(casterId, now);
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
}

function shutdown() {
  activationEvents.unsubscribe(SUBSCRIBER);
  _lastPickup.clear();
}

function forget(actorId) {
  _lastPickup.delete(actorId);
}

module.exports = {
  SUBSCRIBER, PLANT_SKILL, PICKUP_COOLDOWN_MS, forget, HOLD_STONES, MIN_BOUNTY, MAX_BOUNTY,
  configure, onActivate, initialize, shutdown,
  _ownerOf: ownerOf, _isOtherOwner: isOtherOwner, _bountyFor: bountyFor, _recordTheft: recordTheft
};
