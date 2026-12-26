/**
 * beast-tamer-service.js — tamed animals and milking
 *
 * Look at an animal: E or G tames it (Beast Taming, its feed, and a strip of
 * leather for the bigger ones; core/tamed-species.js has the numbers). A try
 * can fail, and the animal can hurt the tamer. Tamed, it is taken out of the
 * wild and the server makes a body of its own for it, with the name, owner and
 * orders kept in the table tamed_animals: it stays in the world when its owner
 * leaves and after a restart, and a dead one never comes back. The wild one
 * returns after WILD_RETURN_MS.
 *
 * G on an owned animal, or /animals, opens the panel (ui/animal-panel.js):
 * call, follow, stay, feed, name, who may ride, sell or give, let go.
 *
 * Milk: E on any living cow, H on one that can be ridden; once an hour for
 * each cow (core/cow-milking.js). Milking a cow that belongs to someone else
 * is theft, by the rules of world-theft-service.js, and so is taming an animal
 * of a farm.
 *
 * Riding and stables are horse-service.js. The part that runs in the players'
 * games is core/tamed-client.js.
 */
'use strict';

const kinds = require('./core/tamed-species');
const client = require('./core/tamed-client');
const { createMilking } = require('./core/cow-milking');

const MODULE_ID = 'beast-tamer';
const SKILL = 'beast_tamer';
const PROPERTY = 'obTamed';
const EVENT_SOURCE = '_onAnimals';
const MILK = '3534:HearthFires.esm';

const REACH = 350;
/** The owner's game runs the animal while the owner is this near. */
const KEEP_RANGE = 6000;
const TICK_MS = 1000;
/** How often the animal beside each player is looked up, and how near it stands. */
const NEAR_MS = 400;
const NEAR = 280;
const SAVE_MS = 30000;
/** The owner must be elsewhere this long before a following animal is brought along. */
const FOLLOW_MS = 4000;
const WILD_RETURN_MS = 6 * 60 * 60 * 1000;
const BODY_MS = 10 * 60 * 1000;
const RETRY_MS = 5000;
const CALL_EVERY_MS = 30000;
const OFFER_MS = 60000;
const MILK_SECONDS = 5;
const FEED_HEALS = 0.25;
const MILK_EXP = 10;
const FEED_EXP = 2;
const MAX_PRICE = 1000000;
const HURT_CHANCE = 0.5;
/** What a farm's animal counts for as a stolen thing, in gold. */
const STOLEN_VALUE = 200;
const USE_TRAITS = 1;

let _deps = null;
/** animal id -> animal */
const _animals = new Map();
/** body ref id -> animal id */
const _byRef = new Map();
/** wild ref id -> actorId busy taming it */
const _taming = new Map();
/** actorId -> { ref, timer } while taming or milking */
const _busy = new Map();
const _nextTry = new Map();
const _nextCall = new Map();
/** buyer actorId -> { animalId, seller, sellerCharacter, price, until } */
const _offers = new Map();
/** actorId -> ref id under the crosshair */
const _looking = new Map();
/** refId -> is this one of the species? Forgotten every minute: ids are used again. */
let _isAnimal = new Map();
let _isAnimalAt = 0;
let _nearTimer = null;
/** base id -> { species, look } */
const _species = new Map();
const _wild = new Map();
const _panels = new Set();
let _milking = null;
let _timer = null;
let _savedAt = 0;
let _unsubscribe = null;

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: require('./database'),
    commands: require('./commands'),
    deathEvents: require('./core/death-events'),
    activationEvents: require('./core/activation-events'),
    pushModal: (actorId, type, data) => require('./core/browser-modal').pushModal(actorId, type, data),
    tx: require('./core/transaction-service').tx,
    giveItem: (o) => require('./core/transaction-service').giveItem(o),
    skillLevel: (characterId) => require('./skills-service').skillLevel(characterId, SKILL),
    perkBonus: (characterId, key) => require('./skills-service').perkBonus(characterId, SKILL, key),
    report: (a) => require('./core/skill-activity').report(a),
    isDowned: (characterId) => require('./death-service').isDowned(characterId),
    sameGroup: (a, b) => require('./look-keys-service').groups.sameGroup(a, b),
    /** Does this animal of the world belong to someone of the world? */
    isOwnedRef: (refId) => {
      const theft = require('./world-theft-service');
      return refId < 0xff000000 && theft._isOtherOwner(theft._ownerOf(require('./core/espm').fieldsOf(refId)));
    },
    recordTheft: (actorId, character, info) => require('./world-theft-service')._recordTheft(actorId, character, info),
    readNpc: require('./core/npc-classifier')._readNpc,
    riding: () => require('./horse-service'),
    lookingAt: (actorId) => require('./look-keys-service').lookingAt(actorId),
    refreshPrompt: (actorId) => require('./look-keys-service').refresh(actorId),
    random: Math.random,
    now: Date.now,
    setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); if (h.unref) h.unref(); return h; },
    clearTimeout: (h) => clearTimeout(h),
    logger: console,
    ...overrides
  };
  _milking = createMilking({ db: _deps.db, now: () => _deps.now() });
  return _deps;
}

function deps() { return _deps || configure(); }

// ── World ───────────────────────────────────────────────────────────────────

const say = (actorId, text) => deps().commands.sendNotification(actorId, text);
const fail = (what) => (err) => deps().logger.error(`[animals] ${what} failed:`, err.message);
const hex = (id) => `0x${(Number(id) >>> 0).toString(16)}`;

function get(id, key) {
  try { return deps().mp().get(id, key); } catch { return undefined; }
}
function set(id, key, value) {
  try { deps().mp().set(id, key, value); return true; } catch { return false; }
}
function idOf(desc) {
  try { const id = deps().mp().getIdFromDesc(desc); return id ? id >>> 0 : 0; } catch { return 0; }
}
function descOf(id) {
  try { return String(deps().mp().getDescFromId(id) || ''); } catch { return ''; }
}
function lookup(id) {
  try { const r = deps().mp().lookupEspmRecordById(id >>> 0); return r && r.record ? r : null; } catch { return null; }
}
function locationOf(id) {
  const l = get(id, 'locationalData');
  return l && Array.isArray(l.pos) && l.cellOrWorldDesc ? l : null;
}
function isInterior(desc) {
  const r = lookup(idOf(desc));
  return Boolean(r && r.record.type === 'CELL');
}
function apart(a, b) {
  if (!a || !b || a.cellOrWorldDesc !== b.cellOrWorldDesc) return Infinity;
  return Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]);
}
const between = (a, b) => apart(locationOf(a), locationOf(b));
function healthOf(id) {
  const p = get(id, 'percentages');
  return p && Number.isFinite(p.health) ? Math.max(0, Math.min(1, p.health)) : 1;
}
function setHealth(id, health) {
  set(id, 'percentages', { magicka: 1, stamina: 1, ...(get(id, 'percentages') || {}), health });
}

/** { species, look } of an animal in the world by its race, templates followed; null for anything else. */
function kindOf(refId) {
  const base = idOf(get(refId, 'baseDesc'));
  if (!base) return null;
  const chain = get(refId, 'templateChain');
  const ids = Array.isArray(chain) && chain.length ? chain.map((x) => x >>> 0) : [base];
  const key = ids.join();
  if (_species.has(key)) return _species.get(key);
  let found = null;
  for (const id of ids) {
    const npc = deps().readNpc(lookup(id));
    if (!npc) break;
    if (npc.template && (npc.templateFlags & USE_TRAITS)) continue;
    const look = descOf(id);
    const species = kinds.speciesOf(descOf(npc.race), look);
    found = species ? { species, look } : null;
    break;
  }
  _species.set(key, found);
  return found;
}

const characterOf = (actorId) => {
  const c = deps().commands.getActiveCharacterData(actorId);
  return c && c.characterId ? c : null;
};
const actorOf = (characterId) => deps().commands.getActiveActorByCharacterId(characterId) || 0;
const isSame = (actorId, characterId) => { const c = characterOf(actorId); return Boolean(c && c.characterId === characterId); };

/** Takes one of the first of these items the player carries. */
function takeOne(actorId, descs) {
  const inv = get(actorId, 'inventory');
  if (!inv || !Array.isArray(inv.entries)) return 0;
  for (const desc of descs) {
    const id = idOf(desc);
    const i = id ? inv.entries.findIndex((e) => (e.baseId >>> 0) === id && Number(e.count) > 0) : -1;
    if (i < 0) continue;
    const entries = inv.entries.map((e, n) => (n === i ? { ...e, count: e.count - 1 } : e)).filter((e) => e.count > 0);
    return set(actorId, 'inventory', { ...inv, entries }) ? id : 0;
  }
  return 0;
}
function carries(actorId, descs) {
  const inv = get(actorId, 'inventory');
  const have = new Set(((inv && inv.entries) || []).filter((e) => Number(e.count) > 0).map((e) => e.baseId >>> 0));
  return descs.some((d) => { const id = idOf(d); return id && have.has(id); });
}

// ── Bodies ──────────────────────────────────────────────────────────────────

/** The record of an animal's body: the one made for tamed ones when the plugin has it. */
function bodyBase(animal) {
  const own = kinds.bodyOf(animal.species, animal.look);
  if (own) {
    const id = idOf(own);
    if (id && lookup(id)) return { id, special: true };
  }
  return { id: idOf(animal.look), special: false };
}

/** Can it carry a rider? Horses, and cows and rhinos once their bodies are in the plugin. */
function canCarry(animal) {
  if (kinds.SPECIES[animal.species].mount) return true;
  return Boolean(kinds.SPECIES[animal.species].body) && bodyBase(animal).special;
}

function stateOf(animal) {
  const owner = actorOf(animal.owner);
  const near = owner && animal.ref && between(owner, animal.ref) <= KEEP_RANGE;
  return {
    id: animal.id, name: animal.name, keeper: animal.rider || (near ? owner : 0),
    mode: animal.mode, rider: animal.rider || 0, fights: Boolean(kinds.SPECIES[animal.species].fights)
  };
}

/** Tells the games around an animal who runs it and what it does, when that changed. */
function show(animal) {
  if (!animal.ref) return;
  const state = stateOf(animal);
  const text = JSON.stringify(state);
  if (animal.shown === text) return;
  if (set(animal.ref, PROPERTY, state)) animal.shown = text;
}

function destroy(ref) {
  try { deps().mp().destroyActor(ref); } catch (err) { deps().logger.error(`[animals] Could not remove ${hex(ref)}:`, err.message); }
}

/** Gives an animal a body at `loc`; the old one goes. */
function place(animal, loc) {
  const m = deps().mp();
  const base = bodyBase(animal).id;
  if (!base) { deps().logger.error(`[animals] ${animal.look} is not in the load order: ${animal.name} (${animal.id}) has no body`); return false; }
  let ref = 0;
  try {
    const made = m.place(base);
    ref = typeof made === 'number' ? made >>> 0 : idOf(made && made.desc);
    if (!ref) throw new Error('place returned no form id');
    m.set(ref, 'locationalData', { pos: loc.pos, rot: loc.rot || [0, 0, 0], cellOrWorldDesc: loc.cellOrWorldDesc });
  } catch (err) {
    deps().logger.error(`[animals] Could not place ${animal.name} (${animal.id}):`, err.message);
    if (ref) destroy(ref);
    return false;
  }
  if (animal.ref) { _byRef.delete(animal.ref); destroy(animal.ref); }
  animal.ref = ref;
  animal.loc = { pos: loc.pos, rot: loc.rot || [0, 0, 0], cellOrWorldDesc: loc.cellOrWorldDesc };
  animal.shown = null;
  animal.dirty = true;
  _byRef.set(ref, animal.id);
  if (animal.health < 1) setHealth(ref, Math.max(0.05, animal.health));
  show(animal);
  // At once: after a restart only the body named in the table is the animal's.
  save(animal).catch(fail('saving'));
  return true;
}

/** Just behind an actor. */
function behind(actorId, distance = 220) {
  const l = locationOf(actorId);
  if (!l) return null;
  const angle = Array.isArray(l.rot) ? Number(l.rot[2]) || 0 : 0;
  const r = (angle * Math.PI) / 180;
  return { pos: [l.pos[0] - Math.sin(r) * distance, l.pos[1] - Math.cos(r) * distance, l.pos[2] + 10], rot: [0, 0, angle], cellOrWorldDesc: l.cellOrWorldDesc };
}

const mayEnter = (animal, cell) => kinds.SPECIES[animal.species].indoors || !isInterior(cell);

// ── Owners ──────────────────────────────────────────────────────────────────

const animalsOf = (characterId) => [..._animals.values()].filter((a) => a.owner === characterId);
const animalAt = (refId) => _animals.get(_byRef.get(refId >>> 0)) || null;
/** Is this the body of a tamed animal? */
const isTamed = (refId) => _byRef.has(Number(refId) >>> 0);
const levelOf = async (characterId) => { try { return Number(await deps().skillLevel(characterId)) || 0; } catch { return 0; } };

/**
 * Writes a new animal of a character, unless they have as many as they can keep.
 * `also(conn)` runs in the same transaction.
 */
async function addAnimal({ characterId, species, look, name, source, loc, health = 1 }, also = null) {
  const d = deps();
  const limit = kinds.limitFor(await levelOf(characterId));
  const conn = await d.db.getConnection();
  let id;
  try {
    await conn.beginTransaction();
    // The owner's row is locked: two animals at once cannot both be the last allowed.
    await conn.query('SELECT id FROM characters WHERE id = ? FOR UPDATE', [characterId]);
    const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM tamed_animals WHERE owner_character_id = ? AND died_at IS NULL', [characterId]);
    if (Number(n) >= limit) { await conn.rollback(); return { ok: false, full: true, limit }; }
    if (also) await also(conn);
    const [res] = await conn.query(
      'INSERT INTO tamed_animals (owner_character_id, species, look, name, source, health, pos_x, pos_y, pos_z, angle, cell_desc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [characterId, species, look, name, source, health, ...loc.pos, (loc.rot || [])[2] || 0, loc.cellOrWorldDesc]
    );
    id = res.insertId;
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    return { ok: false, error: err };
  } finally { conn.release(); }
  const animal = { id, owner: characterId, species, look, name, mode: 'follow', riders: 'owner', ref: 0, rider: 0, health, loc, dirty: true, shown: null, awaySince: 0 };
  _animals.set(id, animal);
  place(animal, loc);
  await save(animal);
  return { ok: true, animal };
}

async function save(animal) {
  const { pos, rot, cellOrWorldDesc } = animal.loc;
  animal.dirty = false;
  const res = await deps().db.query(
    'UPDATE tamed_animals SET name = ?, mode = ?, riders = ?, ref_id = ?, health = ?, pos_x = ?, pos_y = ?, pos_z = ?, angle = ?, cell_desc = ? WHERE id = ? AND died_at IS NULL',
    [animal.name, animal.mode, animal.riders, animal.ref || null, animal.health, pos[0], pos[1], pos[2], (rot && rot[2]) || 0, cellOrWorldDesc, animal.id]
  );
  // Its owner was deleted, and the animal with them.
  if (res && res.affectedRows === 0 && _animals.has(animal.id)) forgetAnimal(animal, true);
}

function forgetAnimal(animal, remove) {
  _animals.delete(animal.id);
  if (animal.rider) deps().riding().endRide(animal.rider, true);
  if (!animal.ref) return;
  _byRef.delete(animal.ref);
  if (remove) destroy(animal.ref);
}

// ── Taming ──────────────────────────────────────────────────────────────────

/** Why this player cannot tame this animal now, or null. */
async function whyNot(actorId, characterId, refId, kind) {
  const s = kinds.SPECIES[kind.species];
  const level = await levelOf(characterId);
  if (level < 1) return 'Only a Beast Tamer can tame animals.';
  if (kinds.tierOf(level) < s.tier) return `Taming a ${s.name.toLowerCase()} takes ${kinds.TIER_NAMES[s.tier]} Beast Taming.`;
  const limit = kinds.limitFor(level);
  if (animalsOf(characterId).length >= limit) return `You cannot keep more than ${limit} animal${limit > 1 ? 's' : ''}.`;
  if (!carries(actorId, s.feed)) return `You need ${kinds.eats(s.feed)} to tame it.`;
  if (s.lead && !carries(actorId, [kinds.LEAD])) return 'You need leather strips to lead it.';
  return null;
}

async function startTaming(actorId, refId) {
  const d = deps();
  const c = characterOf(actorId);
  const kind = kindOf(refId);
  if (!c || !kind || _busy.has(actorId)) return;
  if (_taming.has(refId)) { say(actorId, 'Someone is already taming it.'); return; }
  const wait = (_nextTry.get(actorId) || 0) - d.now();
  if (wait > 0) { say(actorId, 'Give it a moment to settle.'); return; }
  const job = { ref: refId, characterId: c.characterId, timer: null };
  _busy.set(actorId, job);
  _taming.set(refId, actorId);
  try {
    const why = await whyNot(actorId, c.characterId, refId, kind);
    if (_busy.get(actorId) !== job) return;
    if (why) { stopWork(actorId); say(actorId, why); return; }
    if (!isSame(actorId, c.characterId) || get(refId, 'isDead') || between(actorId, refId) > REACH) { stopWork(actorId); say(actorId, 'Get closer first.'); return; }
    if (!takeOne(actorId, kinds.SPECIES[kind.species].feed)) { stopWork(actorId); say(actorId, `You need ${kinds.eats(kinds.SPECIES[kind.species].feed)} to tame it.`); return; }
  } catch (err) { stopWork(actorId); throw err; }
  set(refId, PROPERTY, { calm: true });
  const ms = kinds.tameSeconds(kind.species) * 1000;
  d.pushModal(actorId, 'progress', { label: `Taming the ${kinds.SPECIES[kind.species].name.toLowerCase()}`, ms });
  const step = 500;
  let left = ms;
  const watch = () => {
    if (_busy.get(actorId) !== job) return;
    if (!isSame(actorId, c.characterId) || d.isDowned(c.characterId) || get(refId, 'isDead') || between(actorId, refId) > REACH * 1.5) {
      stopWork(actorId);
      if (isSame(actorId, c.characterId)) say(actorId, 'You lose its trust.');
      return;
    }
    left -= step;
    if (left > 0) { job.timer = d.setTimeout(watch, step); return; }
    finishTaming(actorId, c.characterId, refId, kind).catch(fail('taming')).then(() => { if (_busy.get(actorId) === job) stopWork(actorId); });
  };
  job.timer = d.setTimeout(watch, step);
}

/** Ends whatever a player was doing with an animal. */
function stopWork(actorId) {
  const job = _busy.get(actorId);
  if (!job) return;
  _busy.delete(actorId);
  if (job.timer) deps().clearTimeout(job.timer);
  if (_taming.get(job.ref) !== actorId) return;
  _taming.delete(job.ref);
  if (!isTamed(job.ref)) set(job.ref, PROPERTY, null);
}

async function finishTaming(actorId, characterId, refId, kind) {
  const d = deps();
  const s = kinds.SPECIES[kind.species];
  const level = await levelOf(characterId);
  let more = 0;
  try { more = await d.perkBonus(characterId, 'tame.chance'); } catch { more = 0; }
  if (!isSame(actorId, characterId)) return;
  _nextTry.set(actorId, d.now() + RETRY_MS);
  const health = healthOf(refId);
  const exp = kinds.tameExp(kind.species);
  if (d.random() >= kinds.tameChance(kind.species, level, health, more)) {
    d.report({ characterId, skill: SKILL, amount: Math.round(exp / 4), source: 'taming', what: `Tried to tame a ${s.name}` });
    if (d.random() < HURT_CHANCE) {
      setHealth(actorId, Math.max(0.05, healthOf(actorId) - s.bite));
      say(actorId, `The ${s.name.toLowerCase()} turns on you!`);
    } else say(actorId, `The ${s.name.toLowerCase()} will not have you.`);
    return;
  }
  const loc = locationOf(refId);
  if (!loc || get(refId, 'isDead')) return;
  if (s.lead && !carries(actorId, [kinds.LEAD])) { say(actorId, 'You need leather strips to lead it.'); return; }
  const wildDesc = descOf(refId);
  const stolen = d.isOwnedRef(refId);
  const made = await addAnimal({ characterId, species: kind.species, look: kind.look, name: s.name, source: 'tamed', loc, health: Math.max(0.05, health) });
  if (!made.ok) {
    if (made.error) d.logger.error('[animals] taming failed:', made.error.message);
    say(actorId, made.full ? `You cannot keep more than ${made.limit} animal${made.limit > 1 ? 's' : ''}.` : 'It could not be tamed. Try again.');
    return;
  }
  if (s.lead) takeOne(actorId, [kinds.LEAD]);
  if (stolen) await d.recordTheft(actorId, characterOf(actorId) || { characterId }, { name: `someone's ${s.name.toLowerCase()}`, desc: wildDesc, value: STOLEN_VALUE, holdId: null });
  if (s.milk) await _milking.carry(wildDesc, `tamed:${made.animal.id}`).catch(fail('milk time'));
  await takeFromWild(refId, wildDesc).catch(fail('wild animal'));
  d.report({ characterId, skill: SKILL, amount: exp, source: 'taming', what: `Tamed a ${s.name}` });
  say(actorId, `The ${s.name.toLowerCase()} is yours. Press G on it to give it a name.`);
  d.logger.log(`[animals] character ${characterId} tamed ${kind.species} ${hex(refId)} as animal ${made.animal.id}`);
}

/** The wild animal is gone until WILD_RETURN_MS from now, restarts included. */
async function takeFromWild(refId, desc) {
  if (refId >= 0xff000000) { destroy(refId); return; }
  set(refId, PROPERTY, null);
  set(refId, 'isDisabled', true);
  const at = deps().now() + WILD_RETURN_MS;
  _wild.set(desc, at);
  await deps().db.query('INSERT INTO tamed_wild_refs (ref_desc, return_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE return_at = VALUES(return_at)', [desc, at]);
}

function returnWild() {
  const now = deps().now();
  for (const [desc, at] of _wild) {
    if (at > now) continue;
    _wild.delete(desc);
    const id = idOf(desc);
    if (id) set(id, 'isDisabled', false);
    deps().db.query('DELETE FROM tamed_wild_refs WHERE ref_desc = ?', [desc]).catch(fail('wild animal'));
  }
}

// ── Milk ────────────────────────────────────────────────────────────────────

const cowKey = (refId, animal) => (animal ? `tamed:${animal.id}` : descOf(refId));
const minutes = (ms) => { const n = Math.max(1, Math.ceil(ms / 60000)); return `${n} minute${n > 1 ? 's' : ''}`; };

async function startMilking(actorId, refId) {
  const d = deps();
  const c = characterOf(actorId);
  const kind = animalAt(refId) || kindOf(refId);
  if (!c || !kind || !kinds.SPECIES[kind.species].milk || _busy.has(actorId)) return;
  if (get(refId, 'isDead') || between(actorId, refId) > REACH) { say(actorId, 'Get closer first.'); return; }
  const job = { ref: refId, timer: null };
  _busy.set(actorId, job);
  let wait;
  try { wait = await _milking.waitFor(cowKey(refId, animalAt(refId))); } catch (err) { stopWork(actorId); throw err; }
  if (_busy.get(actorId) !== job) return;
  if (wait > 0) { stopWork(actorId); say(actorId, `This cow has no milk. Come back in ${minutes(wait)}.`); return; }
  d.pushModal(actorId, 'progress', { label: 'Milking the cow', ms: MILK_SECONDS * 1000 });
  job.timer = d.setTimeout(() => {
    if (_busy.get(actorId) !== job) return;
    finishMilking(actorId, c, refId).catch(fail('milking')).then(() => { if (_busy.get(actorId) === job) stopWork(actorId); });
  }, MILK_SECONDS * 1000);
}

async function finishMilking(actorId, c, refId) {
  const d = deps();
  if (!isSame(actorId, c.characterId) || d.isDowned(c.characterId)) return;
  if (get(refId, 'isDead') || between(actorId, refId) > REACH * 1.5) { say(actorId, 'The cow is too far away.'); return; }
  const animal = animalAt(refId);
  const milk = idOf(MILK);
  if (!milk) { say(actorId, 'There is no milk to be had.'); return; }
  const claim = await _milking.claim(cowKey(refId, animal), c.characterId);
  if (!claim.ok) { say(actorId, `This cow has no milk. Come back in ${minutes(claim.wait)}.`); return; }
  let count = 1;
  try { if (d.random() * 100 < await d.perkBonus(c.characterId, 'gather.milk')) count = 2; } catch { count = 1; }
  const ok = await d.giveItem({
    actorId, characterId: c.characterId, baseId: milk, count, reason: 'milking', module: MODULE_ID,
    idempotencyKey: `${MODULE_ID}_milk_${c.characterId}_${d.now()}`
  });
  if (!ok) { await claim.undo(); say(actorId, 'The milk could not be added to your inventory.'); return; }
  say(actorId, count > 1 ? 'You fill two jugs of milk.' : 'You fill a jug of milk.');
  for (const skill of [SKILL, 'farmer']) d.report({ characterId: c.characterId, skill, amount: MILK_EXP, source: 'milking', what: 'Milked a cow' });
  if (animal ? animal.owner !== c.characterId : d.isOwnedRef(refId)) {
    await d.recordTheft(actorId, c, { name: "the milk of someone's cow", desc: hex(refId), value: 0, holdId: null });
  }
}

// ── What E, G and H do ──────────────────────────────────────────────────────

/** [{ key, label, act }] for a player looking at an animal, and the name above it. */
function actionsFor(actorId, refId) {
  const c = characterOf(actorId);
  if (!c || !refId || get(refId, 'isDead')) return null;
  const animal = animalAt(refId);
  if (animal) {
    const mine = animal.owner === c.characterId;
    const milk = Boolean(kinds.SPECIES[animal.species].milk);
    const rides = canCarry(animal) && deps().riding().mayRide(actorId, animal);
    const list = [];
    if (rides) list.push({ key: 'E', label: 'Ride', act: 'ride' });
    else if (milk) list.push({ key: 'E', label: 'Milk', act: 'milk' });
    if (mine) list.push({ key: 'G', label: 'Orders', act: 'menu' });
    if (rides && milk) list.push({ key: 'H', label: 'Milk', act: 'milk' });
    return { name: animal.name, keys: list };
  }
  const kind = kindOf(refId);
  if (!kind) return null;
  const s = kinds.SPECIES[kind.species];
  if (kind.species === 'horse' && deps().riding().stableAt(refId)) return { name: 'Stable', keys: [{ key: 'E', label: 'Buy a horse', act: 'stable' }] };
  const keys = [];
  if (s.milk) keys.push({ key: 'E', label: 'Milk', act: 'milk' });
  keys.push({ key: s.milk ? 'G' : 'E', label: deps().isOwnedRef(refId) ? 'Tame (steal)' : 'Tame', act: 'tame' });
  return { name: s.name, keys };
}

/**
 * The animal the player stands at: the one under the crosshair, else the
 * nearest one in front. The game's crosshair skips most living animals.
 */
function animalNear(actorId) {
  const me = locationOf(actorId);
  if (!me || deps().riding().isRiding(actorId)) return 0;
  const now = deps().now();
  if (now - _isAnimalAt > 60000) { _isAnimal = new Map(); _isAnimalAt = now; }
  const facing = me.rot ? Number(me.rot[2]) || 0 : 0;
  const before = _looking.get(actorId) || 0;
  const pointed = deps().lookingAt(actorId);
  let best = 0;
  let least = Infinity;
  for (const ref of new Set([..._byRef.keys(), ...(get(actorId, 'actorNeighbors') || [])])) {
    if (ref === actorId) continue;
    if (!_byRef.has(ref)) {
      if (!_isAnimal.has(ref)) _isAnimal.set(ref, Boolean(kindOf(ref)));
      if (!_isAnimal.get(ref) || characterOf(ref)) continue;
    }
    const at = locationOf(ref);
    const away = apart(me, at);
    if (!(away <= NEAR) || get(ref, 'isDead') || get(ref, 'isDisabled')) continue;
    const bearing = Math.atan2(at.pos[0] - me.pos[0], at.pos[1] - me.pos[1]) * 180 / Math.PI;
    const off = Math.abs((((bearing - facing) % 360) + 540) % 360 - 180);
    if (off > 100 && away > 150 && ref !== pointed) continue;
    const score = ref === pointed ? -1 : away + off - (ref === before ? 40 : 0);
    if (score < least) { least = score; best = ref; }
  }
  return best;
}
/** What look-keys-service.js draws for the animal beside them, or null. */
function promptNear(actorId) {
  const refId = _looking.get(actorId) || 0;
  const a = refId ? actionsFor(actorId, refId) : null;
  return a && a.keys.length ? { kind: 'animal', targetId: refId, name: a.name, keys: a.keys.map(({ key, label }) => ({ key, label })) } : null;
}
function pressNear(actorId, key) {
  const refId = _looking.get(actorId) || 0;
  if (refId && !deps().riding().isRiding(actorId)) press(actorId, key, refId);
}
/** The animal beside every player; their prompt again when it or its keys changed. */
function lookAround() {
  for (const actorId of deps().commands.listActiveActorIds()) {
    const refId = animalNear(actorId);
    if (refId) _looking.set(actorId, refId); else _looking.delete(actorId);
    const text = JSON.stringify(promptNear(actorId));
    if ((_prompted.get(actorId) || 'null') === text) continue;
    _prompted.set(actorId, text);
    deps().refreshPrompt(actorId);
  }
}

function press(actorId, key, refId) {
  const a = actionsFor(actorId, refId);
  const what = a && a.keys.find((k) => k.key === key);
  if (!what) return;
  const c = characterOf(actorId);
  if (deps().isDowned(c.characterId)) return;
  if (between(actorId, refId) > REACH) { say(actorId, 'Get closer first.'); return; }
  switch (what.act) {
    case 'ride': deps().riding().ride(actorId, animalAt(refId)); break;
    case 'milk': startMilking(actorId, refId).catch(fail('milking')); break;
    case 'tame': startTaming(actorId, refId).catch(fail('taming')); break;
    case 'menu': openPanel(actorId, animalAt(refId).id).catch(fail('panel')); break;
    case 'stable': deps().riding().openStable(actorId).catch(fail('stable')); break;
    default:
  }
}

function onClientEvent(actorId, e) {
  if (!e || typeof e !== 'object') return;
  if (e.kind === 'hello') { deps().riding().endRide(actorId, false); return; }
  if (e.kind === 'mount') deps().riding().onMount(actorId, e.on === true);
  if (e.kind === 'stuck') deps().riding().onStuck(actorId, e.why);
}

/** The game's own E on these does nothing: the keys above do. */
function onActivate(targetId, casterId) {
  if (_byRef.has(targetId >>> 0)) return get(targetId, 'isDead') ? undefined : false;
  if (!characterOf(casterId)) return undefined;
  const base = lookup(idOf(get(targetId, 'baseDesc')));
  if (!base || base.record.type !== 'NPC_' || get(targetId, 'isDead')) return undefined;
  return kindOf(targetId) ? false : undefined;
}

// ── Orders ──────────────────────────────────────────────────────────────────

function ownAnimal(actorId, id) {
  const c = characterOf(actorId);
  const a = _animals.get(Number(id));
  return c && a && a.owner === c.characterId ? a : null;
}

function setMode(animal, mode) {
  animal.mode = mode === 'follow' ? 'follow' : 'stay';
  animal.awaySince = 0;
  animal.dirty = true;
  show(animal);
}

function call(actorId, animal) {
  const d = deps();
  if (animal.rider) return say(actorId, `Someone is riding ${animal.name}.`);
  const here = locationOf(actorId);
  if (!here) return undefined;
  if (!mayEnter(animal, here.cellOrWorldDesc)) return say(actorId, `${animal.name} cannot come in here.`);
  const away = animal.ref ? between(actorId, animal.ref) : Infinity;
  if (away < KEEP_RANGE / 2) { setMode(animal, 'follow'); return say(actorId, `${animal.name} comes to you.`); }
  const wait = (_nextCall.get(animal.id) || 0) - d.now();
  if (wait > 0) return say(actorId, `${animal.name} is on the way or resting. Try again in ${Math.ceil(wait / 1000)} seconds.`);
  _nextCall.set(animal.id, d.now() + CALL_EVERY_MS);
  const ms = Math.round(Math.max(4000, Math.min(20000, away / 1.5)));
  say(actorId, `${animal.name} heard you and is on the way.`);
  d.setTimeout(() => {
    if (_animals.get(animal.id) !== animal || animal.rider || !isSame(actorId, animal.owner)) return;
    const loc = behind(actorId, 500);
    if (!loc) return;
    if (!mayEnter(animal, loc.cellOrWorldDesc)) { say(actorId, `${animal.name} cannot come in here.`); return; }
    if (place(animal, loc)) setMode(animal, 'follow');
  }, ms);
  return undefined;
}

function feed(actorId, animal) {
  const s = kinds.SPECIES[animal.species];
  if (!animal.ref || between(actorId, animal.ref) > REACH) return say(actorId, 'Get closer first.');
  const health = healthOf(animal.ref);
  if (health >= 1) return say(actorId, `${animal.name} is well and not hungry.`);
  if (!takeOne(actorId, s.feed)) return say(actorId, `It eats ${kinds.eats(s.feed)}.`);
  animal.health = Math.min(1, health + FEED_HEALS);
  animal.dirty = true;
  setHealth(animal.ref, animal.health);
  deps().report({ characterId: animal.owner, skill: SKILL, amount: FEED_EXP, source: 'feeding', what: `Fed ${animal.name}` });
  return say(actorId, `${animal.name} eats out of your hand.`);
}

async function release(actorId, animal) {
  if (animal.rider) return say(actorId, `Someone is riding ${animal.name}.`);
  await deps().db.query('DELETE FROM tamed_animals WHERE id = ? AND owner_character_id = ?', [animal.id, animal.owner]);
  forgetAnimal(animal, true);
  return say(actorId, `You let ${animal.name} go.`);
}

function offer(actorId, animal, data) {
  const d = deps();
  const buyer = Number(data.buyer) >>> 0;
  const price = Number(data.price);
  const b = characterOf(buyer);
  if (!b || buyer === actorId || between(actorId, buyer) > REACH * 2) return say(actorId, 'They are not close enough.');
  if (!Number.isInteger(price) || price < 0 || price > MAX_PRICE) return say(actorId, 'That is not a price.');
  if (animal.rider) return say(actorId, `Someone is riding ${animal.name}.`);
  const o = _offers.get(buyer);
  if (o && o.until > d.now()) return say(actorId, 'They are thinking about another offer.');
  const id = `${d.now()}-${animal.id}`;
  _offers.set(buyer, { id, animalId: animal.id, seller: actorId, sellerCharacter: animal.owner, price, until: d.now() + OFFER_MS });
  d.pushModal(buyer, 'animals:offer', { id, name: animal.name, kind: kinds.SPECIES[animal.species].name, price, from: d.commands.getDisplayNameForObserver(actorId, buyer) });
  return say(actorId, 'You make the offer.');
}

/** The buyer's answer: gold and animal change hands in one transaction. */
async function answer(buyer, data) {
  const d = deps();
  const o = _offers.get(buyer);
  if (!o || !data || data.id !== o.id) return;
  _offers.delete(buyer);
  focus(buyer, false);
  const b = characterOf(buyer);
  const animal = _animals.get(o.animalId);
  const sellerHere = isSame(o.seller, o.sellerCharacter);
  if (data.yes !== true) { if (sellerHere) say(o.seller, 'They do not want it.'); return; }
  if (!b || !sellerHere || !animal || animal.owner !== o.sellerCharacter || animal.rider || o.until < d.now()) { say(buyer, 'The offer no longer stands.'); return; }
  if (between(buyer, o.seller) > REACH * 3) { say(buyer, 'They are not close enough.'); return; }
  const limit = kinds.limitFor(await levelOf(b.characterId));
  const conn = await d.db.getConnection();
  let why = null;
  try {
    await conn.beginTransaction();
    // Characters in one order, so two sales across each other cannot lock up.
    for (const id of [b.characterId, o.sellerCharacter].sort((x, y) => x - y)) await conn.query('SELECT id FROM characters WHERE id = ? FOR UPDATE', [id]);
    const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM tamed_animals WHERE owner_character_id = ? AND died_at IS NULL', [b.characterId]);
    if (Number(n) >= limit) why = `You cannot keep more than ${limit} animal${limit > 1 ? 's' : ''}.`;
    if (!why && o.price > 0) {
      const [[row]] = await conn.query('SELECT gold FROM characters WHERE id = ?', [b.characterId]);
      if (!row || Number(row.gold) < o.price) why = 'You do not have enough gold.';
    }
    if (!why) {
      const [res] = await conn.query("UPDATE tamed_animals SET owner_character_id = ?, mode = 'follow', riders = 'owner' WHERE id = ? AND owner_character_id = ? AND died_at IS NULL", [b.characterId, animal.id, o.sellerCharacter]);
      if (!res.affectedRows) why = 'The offer no longer stands.';
    }
    if (!why && o.price > 0) {
      for (const [from, to, delta] of [[b.characterId, o.sellerCharacter, -o.price], [o.sellerCharacter, b.characterId, o.price]]) {
        await d.tx.applyGoldDelta(conn, from, delta);
        await d.tx.recordGoldLedger(conn, { characterId: from, delta, reason: 'animal_sale', module: MODULE_ID, transferId: o.id, counterpartyType: 'character', counterpartyRef: to });
      }
    }
    if (why) await conn.rollback(); else await conn.commit();
  } catch (err) {
    await conn.rollback();
    d.logger.error('[animals] sale failed:', err.message);
    why = 'The sale did not go through.';
  } finally { conn.release(); }
  if (why) { say(buyer, why); say(o.seller, 'The sale did not go through.'); return; }
  animal.owner = b.characterId;
  animal.riders = 'owner';
  setMode(animal, 'follow');
  say(buyer, `${animal.name} is yours now.`);
  say(o.seller, o.price > 0 ? `You sold ${animal.name} for ${o.price} gold.` : `You gave ${animal.name} away.`);
}

async function order(actorId, data) {
  const animal = ownAnimal(actorId, data && data.id);
  if (!animal) return;
  switch (data.what) {
    case 'call': call(actorId, animal); break;
    case 'follow': case 'stay': if (!animal.rider) setMode(animal, data.what); break;
    case 'feed': feed(actorId, animal); break;
    case 'name': {
      const name = kinds.cleanName(data.name);
      if (!name) { say(actorId, 'A name has 2 to 24 letters.'); break; }
      animal.name = name; animal.dirty = true; show(animal);
      break;
    }
    case 'riders':
      if (!['owner', 'group', 'everyone'].includes(data.riders)) return;
      animal.riders = data.riders; animal.dirty = true;
      if (animal.rider && !deps().riding().mayRide(animal.rider, animal)) deps().riding().endRide(animal.rider, true);
      break;
    case 'sell': offer(actorId, animal, data); break;
    case 'release': await release(actorId, animal); break;
    default: return;
  }
  if (animal.dirty) await save(animal);
  if (_panels.has(actorId)) deps().pushModal(actorId, 'animals:update', await panelData(actorId, null));
}

// ── Panel ───────────────────────────────────────────────────────────────────

function focus(actorId, on) {
  if (on) set(actorId, 'browserVisible', true);
  set(actorId, 'browserFocused', Boolean(on));
}

async function panelData(actorId, selected) {
  const d = deps();
  const c = characterOf(actorId);
  const list = [];
  for (const a of c ? animalsOf(c.characterId) : []) {
    const s = kinds.SPECIES[a.species];
    const away = a.ref ? between(actorId, a.ref) : Infinity;
    list.push({
      id: a.id, name: a.name, kind: s.name, health: Math.round((a.ref ? healthOf(a.ref) : a.health) * 100), mode: a.mode, riders: a.riders,
      carries: canCarry(a), eats: kinds.eats(s.feed), near: away <= REACH, far: away > KEEP_RANGE, ridden: Boolean(a.rider),
      milk: s.milk ? Math.ceil(await _milking.waitFor(`tamed:${a.id}`) / 60000) : null
    });
  }
  const people = d.commands.listActiveActorIds()
    .filter((id) => id !== actorId && between(actorId, id) <= REACH * 2)
    .map((id) => ({ id, name: d.commands.getDisplayNameForObserver(id, actorId) }));
  return { animals: list, limit: kinds.limitFor(c ? await levelOf(c.characterId) : 0), people, selected };
}

async function openPanel(actorId, selected = null) {
  const data = await panelData(actorId, selected);
  if (!data.animals.length) { say(actorId, 'You have no animals.'); return; }
  deps().pushModal(actorId, 'animals:open', data);
}

function handleUiEvent(actorId, uiEvent) {
  const data = (uiEvent && uiEvent.data) || {};
  switch (uiEvent && uiEvent.type) {
    case 'animals:shown': if (characterOf(actorId)) { _panels.add(actorId); focus(actorId, true); } return true;
    case 'animals:close': _panels.delete(actorId); focus(actorId, false); return true;
    case 'animals:order': order(actorId, data).catch(fail('order')); return true;
    case 'animals:answer': answer(actorId, data).catch(fail('sale')); return true;
    case 'animals:buy': deps().riding().buyHorse(actorId, data).catch(fail('stable')); return true;
    default: return false;
  }
}

function commandDefs() {
  return [
    { name: '/animals', handler: (actorId) => openPanel(actorId).catch(fail('panel')), description: 'Your animals: call them, give orders, sell or let them go', usage: '/animals' },
    {
      name: '/call', description: 'Call one of your animals to you', usage: '/call [name]',
      handler: (actorId, args) => {
        const c = characterOf(actorId);
        const name = String(args || '').trim().toLowerCase();
        const own = c ? animalsOf(c.characterId) : [];
        const animal = name ? own.find((a) => a.name.toLowerCase().startsWith(name)) : own[0];
        if (!animal) return say(actorId, own.length ? 'You have no animal of that name.' : 'You have no animals.');
        return call(actorId, animal);
      }
    }
  ];
}

// ── Time ────────────────────────────────────────────────────────────────────

/** A following animal whose owner went through a door or far away comes after them. */
function keepUp(animal, now) {
  if (animal.mode !== 'follow' || animal.rider) { animal.awaySince = 0; return; }
  const owner = actorOf(animal.owner);
  const at = owner ? locationOf(owner) : null;
  if (!at || apart(at, animal.loc) <= KEEP_RANGE || !mayEnter(animal, at.cellOrWorldDesc)) { animal.awaySince = 0; return; }
  if (!animal.awaySince) { animal.awaySince = now; return; }
  if (now - animal.awaySince < FOLLOW_MS) return;
  animal.awaySince = 0;
  const loc = behind(owner);
  if (loc) place(animal, loc);
}

function tick() {
  const now = deps().now();
  for (const animal of [..._animals.values()]) {
    const loc = animal.ref ? locationOf(animal.ref) : null;
    if (!loc) {
      // Its body is gone: a new one where it last stood.
      if (now - (animal.placedAt || 0) < 60000) continue;
      animal.placedAt = now;
      if (animal.ref) { _byRef.delete(animal.ref); animal.ref = 0; }
      place(animal, animal.loc);
      continue;
    }
    const health = healthOf(animal.ref);
    if (apart(loc, animal.loc) > 50 || Math.abs(health - animal.health) > 0.02) animal.dirty = true;
    animal.loc = loc;
    animal.health = health;
    keepUp(animal, now);
    show(animal);
  }
  returnWild();
  if (now - _savedAt >= SAVE_MS) { _savedAt = now; saveAll().catch(fail('saving')); }
}

/** actorId -> the prompt they have now. */
const _prompted = new Map();

async function saveAll() {
  for (const animal of [..._animals.values()]) if (animal.dirty) await save(animal);
}

function onDeath(refId) {
  const animal = animalAt(refId);
  if (!animal) return undefined;
  const d = deps();
  forgetAnimal(animal, false);
  d.db.query('UPDATE tamed_animals SET died_at = CURRENT_TIMESTAMP, ref_id = NULL WHERE id = ?', [animal.id]).catch(fail('death'));
  const owner = actorOf(animal.owner);
  if (owner) say(owner, `${animal.name} has died.`);
  d.logger.log(`[animals] ${animal.name} (${animal.id}) of character ${animal.owner} died`);
  d.setTimeout(() => destroy(animal.ref), BODY_MS);
  return false;
}

function onLeave(actorId, character) {
  stopWork(actorId);
  deps().riding().endRide(actorId, false);
  for (const map of [_looking, _prompted, _nextTry, _offers]) map.delete(actorId);
  _panels.delete(actorId);
  const id = character && character.characterId;
  // They wait where they are; on the way back in they are not pulled along.
  for (const a of _animals.values()) if (a.owner === id) { if (a.mode === 'follow') setMode(a, 'stay'); }
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

/** Bodies left in the world find their animal again; the rest of both is put right. */
async function restore() {
  const d = deps();
  const m = d.mp();
  const rows = await d.db.query('SELECT * FROM tamed_animals WHERE died_at IS NULL');
  const body = new Map(rows.map((r) => [r.id, Number(r.ref_id) >>> 0]));
  for (const r of rows) {
    if (!kinds.SPECIES[r.species]) { d.logger.error(`[animals] unknown species ${r.species} of animal ${r.id}`); continue; }
    _animals.set(r.id, {
      id: r.id, owner: r.owner_character_id, species: r.species, look: r.look, name: r.name, mode: r.mode, riders: r.riders, ref: 0, rider: 0,
      health: Number(r.health), loc: { pos: [Number(r.pos_x), Number(r.pos_y), Number(r.pos_z)], rot: [0, 0, Number(r.angle)], cellOrWorldDesc: r.cell_desc },
      dirty: false, shown: null, awaySince: 0
    });
  }
  let ids = [];
  try { ids = Array.from(m.getAllForms(0xff) || []); } catch { ids = []; }
  for (const raw of ids) {
    const ref = raw >>> 0;
    const v = get(ref, PROPERTY);
    if (!v || !v.id) continue;
    const animal = _animals.get(v.id);
    const loc = locationOf(ref);
    // A body that was replaced can come back out of the world save.
    if (!animal || ref !== body.get(animal.id) || !loc || get(ref, 'isDead') || idOf(get(ref, 'baseDesc')) !== bodyBase(animal).id) { destroy(ref); continue; }
    animal.ref = ref;
    animal.loc = loc;
    animal.dirty = true;
    _byRef.set(ref, animal.id);
  }
  let made = 0;
  for (const animal of _animals.values()) {
    if (animal.mode === 'follow') { animal.mode = 'stay'; animal.dirty = true; }
    if (animal.ref) show(animal); else if (place(animal, animal.loc)) made += 1;
  }
  for (const r of await d.db.query('SELECT ref_desc, return_at FROM tamed_wild_refs')) {
    _wild.set(r.ref_desc, Number(r.return_at));
    if (Number(r.return_at) > d.now()) { const id = idOf(r.ref_desc); if (id) set(id, 'isDisabled', true); }
  }
  await _milking.prune();
  await saveAll();
  d.logger.log(`[animals] ${_animals.size} tamed animal(s), ${made} placed again. Rhinos and cows ${idOf(kinds.bodyOf('cow', '')) && lookup(idOf(kinds.bodyOf('cow', ''))) ? 'can be ridden' : 'cannot be ridden yet: their bodies are not in Oathbound_Misc.esp'}.`);
}

async function initialize(overrides = {}) {
  const d = configure(overrides);
  const m = d.mp();
  if (!m) return;
  m.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: true, updateOwner: '', updateNeighbor: client.TAMED_UPDATE });
  d.riding().initialize();
  await restore();
  m.makeEventSource(EVENT_SOURCE, client.SOURCE);
  m[EVENT_SOURCE] = (actorId, e) => { try { onClientEvent(actorId >>> 0, e); } catch (err) { fail('event')(err); } };
  d.deathEvents.subscribe(MODULE_ID, (id) => onDeath(id >>> 0));
  d.activationEvents.subscribe(MODULE_ID, onActivate);
  _unsubscribe = d.commands.onCharacterRemoved((actorId, character) => onLeave(actorId >>> 0, character));
  _savedAt = d.now();
  _timer = setInterval(() => { try { tick(); } catch (err) { fail('tick')(err); } }, TICK_MS);
  if (_timer.unref) _timer.unref();
  _nearTimer = setInterval(() => { try { lookAround(); } catch (err) { fail('prompt')(err); } }, NEAR_MS);
  if (_nearTimer.unref) _nearTimer.unref();
}

async function shutdown() {
  if (_nearTimer) { clearInterval(_nearTimer); _nearTimer = null; }
  if (_timer) { clearInterval(_timer); _timer = null; }
  const d = deps();
  d.deathEvents.unsubscribe(MODULE_ID);
  d.activationEvents.unsubscribe(MODULE_ID);
  if (_unsubscribe) { _unsubscribe(); _unsubscribe = null; }
  for (const actorId of [..._busy.keys()]) stopWork(actorId);
  await saveAll().catch(fail('saving'));
}

function _resetForTest() {
  if (_nearTimer) { clearInterval(_nearTimer); _nearTimer = null; }
  _isAnimal = new Map();
  if (_timer) { clearInterval(_timer); _timer = null; }
  for (const m of [_animals, _byRef, _taming, _busy, _nextTry, _nextCall, _offers, _looking, _species, _wild, _prompted, _panels]) m.clear();
  _deps = null;
  _savedAt = 0;
}

module.exports = {
  MODULE_ID, SKILL, PROPERTY, EVENT_SOURCE, REACH, WILD_RETURN_MS, OFFER_MS, BODY_MS,
  configure, initialize, shutdown, tick, handleUiEvent, onClientEvent, onActivate, commandDefs,
  isTamed, animalAt, animalsOf, addAnimal, actionsFor, canCarry, show, setMode, behind, openPanel, characterOf, between, locationOf, idOf, set, say, focus,
  promptNear, pressNear, lookAround, press,
  _animals, _resetForTest
};
