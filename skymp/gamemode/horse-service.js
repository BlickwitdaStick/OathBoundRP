/**
 * horse-service.js — riding tamed animals, and horses sold at the stables
 *
 * An owner rides their own horse, cow or rhino; others when the owner lets
 * their group or everyone. One rider at a time. The server answers E: it makes
 * the rider the one whose game runs the mount (obTamed.rider) and tells that
 * game to get on (obRiding); the game reports when the player is really up and
 * when they are down again. Until it does, the mount is only held for
 * MOUNT_MS, and nobody else is shown a rider (obRiding.up).
 *
 * Stables: E on one of the horses that stand for sale at the five city
 * stables, or /stable next to one, sells a saddled horse for
 * animals.horsePrice gold. The gold leaves the game, as it did with the
 * stablemasters.
 *
 * beast-tamer-service.js keeps the animals and starts this.
 */
'use strict';

const client = require('./core/tamed-client');

const PROPERTY = 'obRiding';
const MOUNT_MS = 10000;
const STABLE_RANGE = 2500;

/** The horses for sale at Whiterun, Windhelm, Riften, Markarth and Solitude. */
const STABLES = Object.freeze({
  Whiterun: ['68d74:Skyrim.esm'],
  Windhelm: ['9848c:Skyrim.esm', '98491:Skyrim.esm'],
  Riften: ['984ab:Skyrim.esm', '984a1:Skyrim.esm'],
  Markarth: ['3f351:Skyrim.esm', '98493:Skyrim.esm'],
  Solitude: ['ce66f:Skyrim.esm', '9b7a2:Skyrim.esm']
});
const HORSES = Object.freeze([
  { code: 'brown', name: 'Brown', look: '23ab2:Skyrim.esm' },
  { code: 'black', name: 'Black', look: '68cfa:Skyrim.esm' },
  { code: 'grey', name: 'Grey', look: '68d03:Skyrim.esm' },
  { code: 'palomino', name: 'Palomino', look: '68d04:Skyrim.esm' },
  { code: 'pinto', name: 'Black and white', look: '68d02:Skyrim.esm' }
]);

let _deps = null;
/** rider actorId -> { animal, up, timer } */
const _rides = new Map();
/** ref id -> stable name */
const _stables = new Map();
const _buying = new Set();

function configure(overrides = {}) {
  _deps = {
    animals: () => require('./beast-tamer-service'),
    pushModal: (actorId, type, data) => require('./core/browser-modal').pushModal(actorId, type, data),
    tx: require('./core/transaction-service').tx,
    getGold: (characterId) => require('./core/transaction-service').getGold(characterId),
    sameGroup: (a, b) => require('./look-keys-service').groups.sameGroup(a, b),
    actorOf: (characterId) => require('./commands').getActiveActorByCharacterId(characterId) || 0,
    price: () => require('./core/server-options').get('animals.horsePrice'),
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    now: Date.now,
    setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); if (h.unref) h.unref(); return h; },
    clearTimeout: (h) => clearTimeout(h),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

// ── Riding ──────────────────────────────────────────────────────────────────

function mayRide(actorId, animal) {
  const c = deps().animals().characterOf(actorId);
  if (!c) return false;
  if (animal.owner === c.characterId || animal.riders === 'everyone') return true;
  const owner = animal.riders === 'group' ? deps().actorOf(animal.owner) : 0;
  return Boolean(owner && deps().sameGroup(owner, actorId));
}

function ride(actorId, animal) {
  const d = deps();
  const a = d.animals();
  if (!animal || !animal.ref || _rides.has(actorId)) return;
  if (!a.canCarry(animal) || !mayRide(actorId, animal)) { a.say(actorId, 'You may not ride it.'); return; }
  if (animal.rider) { a.say(actorId, `Someone is riding ${animal.name}.`); return; }
  const ride = { animal, up: false, at: d.now(), timer: null };
  _rides.set(actorId, ride);
  animal.rider = actorId;
  a.setMode(animal, 'stay');
  a.set(actorId, PROPERTY, { mount: animal.ref, at: ride.at, up: false });
  ride.timer = d.setTimeout(() => {
    if (_rides.get(actorId) !== ride || ride.up) return;
    endRide(actorId, false);
    a.say(actorId, `You could not get on ${animal.name}. Try again.`);
    d.logger.log(`[horses] 0x${actorId.toString(16)} never got on animal ${animal.id}`);
  }, MOUNT_MS);
}

/** Their game says they got on or off a mount. */
function onMount(actorId, on) {
  const d = deps();
  const ride = _rides.get(actorId);
  if (on) {
    if (ride) {
      if (!ride.up) d.animals().set(actorId, PROPERTY, { mount: ride.animal.ref, at: ride.at, up: true });
      ride.up = true;
      return;
    }
    // On an animal nobody gave them: off again.
    d.animals().set(actorId, PROPERTY, { off: true, at: d.now() });
    return;
  }
  if (ride && ride.up) endRide(actorId, false);
}

/** Why their game could not get them on, for the log. */
function onStuck(actorId, why) {
  deps().logger.log(`[horses] 0x${actorId.toString(16)} cannot get on: ${String(why).slice(0, 80)}`);
}

/** The ride is over. `off` also takes the player down. */
function endRide(actorId, off) {
  const d = deps();
  const ride = _rides.get(actorId);
  if (ride) {
    _rides.delete(actorId);
    if (ride.timer) d.clearTimeout(ride.timer);
    if (ride.animal.rider === actorId) {
      ride.animal.rider = 0;
      ride.animal.dirty = true;
      d.animals().show(ride.animal);
    }
  }
  d.animals().set(actorId, PROPERTY, off ? { off: true, at: d.now() } : null);
}

const isRiding = (actorId) => { const r = _rides.get(actorId); return Boolean(r && r.up); };

// ── Stables ─────────────────────────────────────────────────────────────────

const stableAt = (refId) => _stables.get(refId >>> 0) || null;

/** The stable a player stands at, or null. */
function stableNear(actorId) {
  for (const [ref, name] of _stables) if (deps().animals().between(actorId, ref) <= STABLE_RANGE) return name;
  return null;
}

async function openStable(actorId) {
  const d = deps();
  const a = d.animals();
  const c = a.characterOf(actorId);
  if (!c) return;
  const stable = stableNear(actorId);
  if (!stable) { a.say(actorId, 'There is no stable here.'); return; }
  d.pushModal(actorId, 'animals:stable', {
    stable, price: d.price(), gold: await d.getGold(c.characterId), horses: HORSES.map(({ code, name }) => ({ code, name }))
  });
}

async function buyHorse(actorId, data) {
  const d = deps();
  const a = d.animals();
  const c = a.characterOf(actorId);
  const horse = HORSES.find((h) => h.code === (data && data.horse));
  if (!c || !horse || _buying.has(actorId)) return;
  if (!stableNear(actorId)) { a.say(actorId, 'There is no stable here.'); return; }
  const loc = a.behind(actorId, 250);
  if (!loc) return;
  _buying.add(actorId);
  try {
    const price = d.price();
    // Paid and written down in one transaction: never one without the other.
    const made = await a.addAnimal(
      { characterId: c.characterId, species: 'horse', look: horse.look, name: `${horse.name} horse`, source: 'stable', loc },
      price > 0 ? async (conn) => {
        await d.tx.applyGoldDelta(conn, c.characterId, -price);
        await d.tx.recordGoldLedger(conn, { characterId: c.characterId, delta: -price, reason: 'horse_purchase', module: 'horse' });
      } : null
    );
    if (!made.ok) {
      if (made.error && !/insufficient gold/i.test(made.error.message)) d.logger.error('[horses] purchase failed:', made.error.message);
      a.say(actorId, made.full ? `You cannot keep more than ${made.limit} animal${made.limit > 1 ? 's' : ''}.`
        : made.error && /insufficient gold/i.test(made.error.message) ? `A horse costs ${price} gold.` : 'The horse could not be bought.');
      return;
    }
    a.say(actorId, 'The horse is yours. Press E to ride it and G to give it a name.');
    d.pushModal(actorId, 'animals:closed', {});
    a.focus(actorId, false);
  } finally { _buying.delete(actorId); }
}

function commandDefs() {
  return [{
    name: '/stable', description: 'Buy a horse, next to a city stable', usage: '/stable',
    handler: (actorId) => openStable(actorId).catch((err) => deps().logger.error('[horses] /stable failed:', err.message))
  }];
}

function initialize(overrides) {
  const d = overrides ? configure(overrides) : deps();
  const m = d.mp();
  if (!m) return;
  m.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: true, updateOwner: client.RIDE_UPDATE, updateNeighbor: '' });
  _stables.clear();
  for (const [name, refs] of Object.entries(STABLES)) for (const desc of refs) { const id = d.animals().idOf(desc); if (id) _stables.set(id, name); }
}

function _resetForTest() { _rides.clear(); _stables.clear(); _buying.clear(); _deps = null; }

module.exports = {
  PROPERTY, STABLES, HORSES, MOUNT_MS,
  configure, initialize, mayRide, ride, onMount, onStuck, endRide, isRiding, stableAt, stableNear, openStable, buyHorse, commandDefs, _resetForTest
};
