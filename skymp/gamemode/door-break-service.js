/**
 * door-break-service.js — locked doors and chests that are open for a while.
 *
 * Every swing a player lands on a locked door or container with a two-handed
 * blunt weapon or axe (WEAP animation type TwoHandAxe: warhammers and
 * battleaxes) has a chance to break the lock: BREAK_CHANCE on a world lock,
 * and on a parcel's the chance of the lock's tier (LOCK_TIERS in
 * core/parcel-locks.js). What is broken stays open for everyone for BROKEN_MS,
 * both sides of a load door, then its lock is back. A picked lock
 * (lockpicking-service.js) is kept here too, through openLock.
 *
 * Two kinds of lock, both kept by the server when someone presses E:
 *   - world locks come from the plugins (core/world-locks.js) and are checked
 *     by lockpicking-service. A game may still show the plugin's lock, so an
 *     open one is also unlocked in every game through the obBrokenDoors
 *     property. It is never locked there again: the server says no;
 *   - parcel locks (player property) are checked by holdstone-service.
 *
 * The swing comes from the client's hit report (core/hit-events.js), so the
 * server checks it against its own state: it is locked, the player is
 * near it, the weapon they hold is a warhammer or battleaxe, and swings count
 * at most once per SWING_GAP_MS. Shield bashes and blocked hits do not count.
 * Breaking a lock is not a crime yet; every break is in audit_logs.
 */
'use strict';

const MODULE_ID = 'door-break';
const smashedLoot = require('./core/smashed-loot');

const PROPERTY = 'obBrokenDoors';
const BREAK_CHANCE = 0.10;
const BROKEN_MS = 60 * 60 * 1000;
const SWING_GAP_MS = 700;
const MAX_DISTANCE = 300;
const TWO_HAND_AXE_ANIM = 6;
const SWEEP_MS = 30 * 1000;
/** Blows on a lock are heard this far (about 70 m), on both sides of a load door. */
const NOISE_RANGE = 5000;
/** The same listener is told about blows on the same lock again after this long. */
const NOISE_AGAIN_MS = 20 * 1000;
const NOISE_PROPERTY = 'obSmashNoise';
const NOISE_LASTS_MS = 3000;
const SOUND_BLOW = 0x000193bc; // WPNBashBlunt
const SOUND_BREAK = 0x000ff781; // OBJCWBarricadeDestroyed
/** Far from everyone, in the chest's own cell: where fillChest puts its actor. */
const NOWHERE = Object.freeze([900000, 900000, 0]);

/** The noise in a player's game. The one swinging also alerts the creatures and enemies around. */
const NOISE_SNIPPET = `
  var snV = ctx.value;
  if (!snV || ctx.state.obSmashNoise === snV.seq || !ctx.sp || !ctx.sp.Game) return;
  ctx.state.obSmashNoise = snV.seq;
  try {
    var snP = ctx.sp.Game.getPlayer();
    var snR = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(snV.ref));
    var snS = ctx.sp.Sound.from(ctx.sp.Game.getFormEx(snV.sound));
    if (snS) snS.play(snR && snR.is3DLoaded() ? snR : snP);
    if (snV.mine && snP) snP.createDetectionEvent(snP, 100);
  } catch (e) {}
`;

const UPDATE_OWNER_SNIPPET = `
  var bdV = ctx.value;
  if (!bdV || !ctx.sp || !ctx.sp.Game) return;
  var bdSt = ctx.state.obBrokenDoors = ctx.state.obBrokenDoors || { seq: null, at: 0 };
  var bdNow = Date.now();
  if (bdSt.seq === bdV.seq && bdNow - bdSt.at < 10000) return;
  bdSt.seq = bdV.seq;
  bdSt.at = bdNow;
  if (!ctx.sp.Game.getPlayer()) return;
  var bdRef = function (id) { try { return ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(id)); } catch (e) { return null; } };
  var bdI, bdR;
  for (bdI = 0; bdI < (bdV.u || []).length; bdI++) {
    bdR = bdRef(bdV.u[bdI]);
    try { if (bdR && bdR.isLocked()) bdR.lock(false, false); } catch (e) {}
  }
`;

let _deps = null;
let _seq = 0;
/** ref id -> { until, ids:number[], parcel:boolean, picked:boolean } */
const _broken = new Map();
/** actorId -> last counted swing */
const _lastSwing = new Map();
/** "listener:lock" -> when they were last told of the blows */
const _heard = new Map();
let _noiseSeq = 0;
let _unsubscribe = null;
let _sweep = null;

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    commands: require('./commands'),
    hitEvents: require('./core/hit-events'),
    range: require('./core/range-utils'),
    holdstones: () => { try { return require('./holdstone-service'); } catch { return null; } },
    parcelLocks: require('./core/parcel-locks'),
    worldLocks: require('./core/world-locks'),
    worldLockTypes: require('./core/world-locks').lockedTypes(),
    fillChest,
    audit: async (accountId, details) => {
      try {
        await require('./database').query(
          'INSERT INTO audit_logs (action, actor_account_id, target_account_id, details) VALUES (?, ?, ?, ?)',
          ['door:break', accountId || null, null, details]
        );
      } catch (err) { console.error('[door-break] audit failed:', err.message); }
    },
    random: Math.random,
    setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); if (h.unref) h.unref(); return h; },
    now: () => Date.now(),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

function recordOf(id) {
  const api = deps().mp();
  if (!api || typeof api.lookupEspmRecordById !== 'function') return null;
  try {
    const r = api.lookupEspmRecordById(id >>> 0);
    return r && r.record ? r.record : null;
  } catch { return null; }
}

function fieldOf(record, type) {
  const f = record && Array.isArray(record.fields) ? record.fields.find((x) => x && x.type === type) : null;
  return f ? deps().worldLocks.bytesOf(f.data) : null;
}

/** Doors and containers have locks. */
const isLockable = (refId) => ['DOOR', 'CONT'].includes(deps().worldLocks.baseTypeOf(deps().mp(), refId));

/** A lock the plugins put on a placed chest (or door) that counts here. */
const hasWorldLock = (refId) => {
  const d = deps();
  return d.worldLockTypes.includes(d.worldLocks.baseTypeOf(d.mp(), refId)) && Boolean(d.worldLocks.worldLock(d.mp(), refId));
};

/** A better lock takes longer to break; no lock of the world is easier than BREAK_CHANCE. */
function worldChance(refId) {
  const d = deps();
  const lock = d.worldLocks.worldLock(d.mp(), refId);
  return Math.min(BREAK_CHANCE, d.parcelLocks.lockTierOf({ lockTier: lock ? lock.tier : 0 }).breakChance);
}

/** Is a warhammer or battleaxe in the player's hands? */
function holdsHeavyWeapon(actorId) {
  const api = deps().mp();
  let eq = null;
  try { eq = api.get(actorId, 'equipment'); } catch { eq = null; }
  const entries = eq && eq.inv && Array.isArray(eq.inv.entries) ? eq.inv.entries : [];
  for (const e of entries) {
    if (!e || !(e.worn || e.wornLeft) || !Number.isInteger(e.baseId)) continue;
    const rec = recordOf(e.baseId);
    if (!rec || rec.type !== 'WEAP') continue;
    const dnam = fieldOf(rec, 'DNAM');
    if (dnam && dnam.length > 0 && dnam[0] === TWO_HAND_AXE_ANIM) return true;
  }
  return false;
}

/** The parcel door or container under this reference (null: not a parcel's). */
function parcelObject(refId) {
  const hs = deps().holdstones();
  const index = hs && typeof hs.getIndex === 'function' ? hs.getIndex() : null;
  const object = index && index.objectsById ? index.objectsById.get(refId >>> 0) : null;
  return object ? { object, index } : null;
}

/** Both sides of a load door. */
function sidesOf(refId, parcel) {
  const ids = [refId >>> 0];
  const api = deps().mp();
  let partner = null;
  if (parcel && parcel.object.partnerObjectId && parcel.index.objectsByDesc) {
    const p = parcel.index.objectsByDesc.get(parcel.object.partnerObjectId);
    if (p && p.formId != null) partner = p.formId >>> 0;
  }
  if (partner == null) {
    const hs = deps().holdstones();
    try {
      const desc = hs && typeof hs.findTeleportPartner === 'function' ? hs.findTeleportPartner(refId) : null;
      if (desc && api) partner = api.getIdFromDesc(desc) >>> 0;
    } catch { partner = null; }
  }
  if (partner && !ids.includes(partner)) ids.push(partner);
  return ids;
}

function isBroken(refId) {
  const id = refId >>> 0;
  const now = deps().now();
  for (const b of _broken.values()) if (b.until > now && b.ids.includes(id)) return true;
  return false;
}

function isPicked(refId) {
  const id = refId >>> 0;
  const now = deps().now();
  return [..._broken.values()].some((b) => b.picked && b.until > now && b.ids.includes(id));
}

/** Opens a lock for everyone for a while: both sides of a load door. @returns {number[]} what is open now */
function openLock(refId, { ms = BROKEN_MS, picked = false } = {}) {
  const id = refId >>> 0;
  const parcel = parcelObject(id);
  const ids = sidesOf(id, parcel);
  _broken.set(id, { until: deps().now() + ms, ids, parcel: Boolean(parcel), picked });
  _seq++;
  pushAll();
  return ids;
}

/** A keyholder locks a picked lock again before its time. A broken one stays broken. */
function closePicked(refId) {
  const id = refId >>> 0;
  let closed = false;
  for (const [key, b] of _broken) if (b.picked && b.ids.includes(id)) { _broken.delete(key); closed = true; }
  if (closed) { _seq++; pushAll(); }
  return closed;
}

function payload() {
  const u = [];
  for (const b of _broken.values()) if (!b.parcel) u.push(...b.ids);
  return { seq: _seq, u };
}

function pushAll() {
  const { commands } = deps();
  const api = deps().mp();
  if (!api || typeof api.set !== 'function') return;
  const value = payload();
  for (const a of commands.listActiveActorIds()) {
    try { api.set(a, PROPERTY, value); } catch { /* gone */ }
  }
}

function expire() {
  const now = deps().now();
  let changed = false;
  for (const [door, b] of _broken) {
    if (b.until > now) continue;
    _broken.delete(door);
    changed = true;
  }
  if (changed) { _seq++; pushAll(); }
  return changed;
}

/** Everyone near either side of the lock hears it; breaking it is always announced. */
function noise(actorId, ids, what, broken) {
  const d = deps();
  const api = d.mp();
  const now = d.now();
  for (const [k, at] of _heard) if (now - at >= NOISE_AGAIN_MS) _heard.delete(k);
  _noiseSeq++;
  for (const a of d.commands.listActiveActorIds()) {
    const mine = a === actorId;
    const ref = mine ? ids[0] : ids.find((id) => {
      const far = d.range.distanceBetween(a, id);
      return far !== null && far <= NOISE_RANGE;
    });
    if (!ref) continue;
    try {
      const value = { seq: _noiseSeq, ref, sound: broken ? SOUND_BREAK : SOUND_BLOW, mine };
      api.set(a, NOISE_PROPERTY, value);
      // Kept with the character: cleared, or it would sound at their next login.
      d.setTimeout(() => {
        try { const v = api.get(a, NOISE_PROPERTY); if (v && v.seq === value.seq) api.set(a, NOISE_PROPERTY, null); } catch { /* gone */ }
      }, NOISE_LASTS_MS);
    } catch { continue; }
    if (mine) continue;
    const key = `${a}:${ids[0]}`;
    if (!broken && _heard.has(key)) continue;
    _heard.set(key, now);
    d.commands.sendNotification(a, broken ? `You hear wood splinter nearby. Someone has smashed a ${what} open.` : `You hear heavy blows against a ${what} nearby.`);
  }
}

/**
 * The server puts the loot in a chest when it is first activated, before it
 * looks at who opens it, as long as they are in its cell. An actor out of
 * everyone's sight does it here, so the damage is done before anyone sees
 * inside. Default processing only: the chest's scripts wait for the real one.
 */
function fillChest(refId) {
  const api = deps().mp();
  const { actorRef } = require('./core/papyrus');
  const cell = api.getIdFromDesc(api.get(refId, 'worldOrCellDesc')) >>> 0;
  const id = api.createActor(0, [...NOWHERE], 0, cell, -1) >>> 0;
  try {
    api.callPapyrusFunction('method', 'ObjectReference', 'Activate', actorRef(refId), [actorRef(id), true]);
  } finally {
    api.destroyActor(id);
  }
}

/** @returns {number} how many things in it were ruined */
function ruinLoot(refId) {
  const d = deps();
  const api = d.mp();
  try {
    d.fillChest(refId);
    const inv = api.get(refId, 'inventory');
    const r = smashedLoot.smash(inv && inv.entries, (id) => { const rec = recordOf(id); return rec ? rec.type : ''; }, d.random);
    if (r.lost) api.set(refId, 'inventory', { ...inv, entries: r.entries });
    return r.lost;
  } catch (err) {
    d.logger.error(`[door-break] could not damage what is in 0x${refId.toString(16)}:`, err.message);
    return 0;
  }
}

/**
 * One reported hit. Returns what happened, for tests and logs:
 * 'ignored' | 'notLocked' | 'tooFar' | 'noWeapon' | 'tooSoon' | 'held' | 'broken'
 */
function handleHit(hit) {
  const d = deps();
  if (!hit || hit.isBashAttack || hit.isHitBlocked) return 'ignored';
  const actorId = hit.aggressor >>> 0;
  const door = hit.target >>> 0;
  const character = d.commands.getActiveCharacterData(actorId);
  if (!character || !character.characterId) return 'ignored';
  if (!isLockable(door)) return 'ignored';
  if (isBroken(door)) return 'ignored';
  const parcel = parcelObject(door);
  if (parcel ? !(parcel.object.locks && parcel.object.locked) : !hasWorldLock(door)) return 'notLocked';
  const far = d.range.assertRange(actorId, door, MAX_DISTANCE);
  if (far && far.ok === false) return 'tooFar';
  if (!holdsHeavyWeapon(actorId)) return 'noWeapon';
  const now = d.now();
  if (now - (_lastSwing.get(actorId) || 0) < SWING_GAP_MS) return 'tooSoon';
  _lastSwing.set(actorId, now);
  const what = d.worldLocks.baseTypeOf(d.mp(), door) === 'CONT' ? 'chest' : 'door';
  const chance = parcel ? d.parcelLocks.lockTierOf(parcel.object).breakChance : worldChance(door);
  if (d.random() >= chance) {
    noise(actorId, sidesOf(door, parcel), what, false);
    return 'held';
  }

  const ids = openLock(door);
  noise(actorId, ids, what, true);
  // What people keep in their own chests is spared: smashing one is theft, not a way to destroy it.
  const lost = what === 'chest' && !parcel ? ruinLoot(door) : 0;
  d.commands.sendNotification(actorId, lost ? 'The lock gives way. Some of what was inside is ruined.' : 'The lock gives way.');
  const where = parcel ? `parcel=${parcel.object.parcelId}` : 'world';
  d.logger.log(`[door-break] character ${character.characterId} broke lock 0x${door.toString(16)} (${where}, ruined=${lost}, sides ${ids.map((i) => '0x' + i.toString(16)).join(' ')})`);
  d.audit(character.accountId, `characterId=${character.characterId} door=0x${door.toString(16)} ${where} until=${new Date(now + BROKEN_MS).toISOString()}`);
  return 'broken';
}

function initialize(overrides = {}) {
  configure(overrides);
  const d = deps();
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
    api.makeProperty(NOISE_PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: NOISE_SNIPPET, updateNeighbor: '' });
  }
  if (_unsubscribe) _unsubscribe();
  _unsubscribe = d.hitEvents.onEachHit((hit) => {
    try { handleHit(hit); } catch (err) { d.logger.error('[door-break] hit failed:', err.message); }
  });
  if (_sweep) clearInterval(_sweep);
  _sweep = setInterval(() => {
    try { expire(); pushAll(); } catch (err) { d.logger.error('[door-break] sweep failed:', err.message); }
  }, SWEEP_MS);
  if (_sweep.unref) _sweep.unref();
  d.logger.log(`[door-break] Warhammers and battleaxes break locked doors and chests (up to ${Math.round(BREAK_CHANCE * 100)}% a swing, parcel locks ${d.parcelLocks.LOCK_TIERS.map((t) => `${t.name} ${Math.round(t.breakChance * 100)}%`).join(', ')}, open ${BROKEN_MS / 60000} min).`);
}

function shutdown() {
  if (_unsubscribe) _unsubscribe();
  _unsubscribe = null;
  if (_sweep) clearInterval(_sweep);
  _sweep = null;
}

function forget(actorId) {
  _lastSwing.delete(actorId >>> 0);
}

function _resetForTest() {
  shutdown();
  _deps = null;
  _seq = 0;
  _broken.clear();
  _heard.clear();
  _lastSwing.clear();
}

module.exports = {
  MODULE_ID,
  PROPERTY,
  BREAK_CHANCE,
  BROKEN_MS,
  SWING_GAP_MS,
  UPDATE_OWNER_SNIPPET,
  NOISE_PROPERTY,
  NOISE_SNIPPET,
  NOISE_AGAIN_MS,
  configure,
  fillChest,
  ruinLoot,
  initialize,
  shutdown,
  handleHit,
  isBroken,
  isPicked,
  openLock,
  closePicked,
  expire,
  payload,
  forget,
  _resetForTest
};
