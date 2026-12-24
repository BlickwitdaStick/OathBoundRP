/**
 * door-break-service.js — warhammers and battleaxes break locked doors open.
 *
 * Every swing a player lands on a locked door with a two-handed blunt weapon
 * or axe (WEAP animation type TwoHandAxe: warhammers and battleaxes) has a
 * chance to break the lock: BREAK_CHANCE on a world door, and on a parcel door
 * the chance of its lock's tier (LOCK_TIERS in core/parcel-locks.js). A broken door stays open for everyone for
 * BROKEN_MS, both sides of a load door, then its lock is back.
 *
 * Two kinds of lock:
 *   - world doors keep Skyrim's lock from the plugin (the reference's XLOC),
 *     which lives in each player's game: a broken one is unlocked in every
 *     game through the obBrokenDoors property, and locked again on expiry;
 *   - parcel doors (player property) are locked by the server at activation
 *     (holdstone-service): a broken one lets anyone through until it expires.
 *
 * The swing comes from the client's hit report (core/hit-events.js), so the
 * server checks it against its own state: the door is locked, the player is
 * near it, the weapon they hold is a warhammer or battleaxe, and swings count
 * at most once per SWING_GAP_MS. Shield bashes and blocked hits do not count.
 * Breaking a door is not a crime yet; every break is in audit_logs.
 */
'use strict';

const MODULE_ID = 'door-break';
const PROPERTY = 'obBrokenDoors';
const BREAK_CHANCE = 0.10;
const BROKEN_MS = 60 * 60 * 1000;
/** Expired doors are locked again in games for this long (players who were there when it expired). */
const RELOCK_MS = 10 * 60 * 1000;
const SWING_GAP_MS = 700;
const MAX_DISTANCE = 300;
const TWO_HAND_AXE_ANIM = 6;
const SWEEP_MS = 30 * 1000;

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
  for (bdI = 0; bdI < (bdV.r || []).length; bdI++) {
    bdR = bdRef(bdV.r[bdI]);
    try { if (bdR && !bdR.isLocked()) bdR.lock(true, false); } catch (e) {}
  }
`;

let _deps = null;
let _seq = 0;
/** doorId -> { until, ids:number[], parcel:boolean } */
const _broken = new Map();
/** doorId -> relock until */
const _relock = new Map();
/** actorId -> last counted swing */
const _lastSwing = new Map();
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
    audit: async (accountId, details) => {
      try {
        await require('./database').query(
          'INSERT INTO audit_logs (action, actor_account_id, target_account_id, details) VALUES (?, ?, ?, ?)',
          ['door:break', accountId || null, null, details]
        );
      } catch (err) { console.error('[door-break] audit failed:', err.message); }
    },
    random: Math.random,
    now: () => Date.now(),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

function bytesOf(data) {
  if (!data) return null;
  if (data instanceof Uint8Array || Array.isArray(data)) return data;
  if (typeof data === 'string') { try { return Buffer.from(data, 'base64'); } catch { return null; } }
  if (typeof data === 'object' && Array.isArray(data.data)) return data.data;
  return null;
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
  return f ? bytesOf(f.data) : null;
}

function baseIdOf(refId) {
  const api = deps().mp();
  try {
    const desc = api.get(refId, 'baseDesc');
    return desc ? api.getIdFromDesc(desc) >>> 0 : null;
  } catch { return null; }
}

/** A door reference: its base object is a DOOR record. */
function isDoor(refId) {
  const base = baseIdOf(refId);
  const rec = base ? recordOf(base) : null;
  return Boolean(rec && rec.type === 'DOOR');
}

/** Skyrim's own lock on a placed door (XLOC on the reference). */
function hasWorldLock(refId) {
  return Boolean(fieldOf(recordOf(refId), 'XLOC'));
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

/** The parcel door under this reference, when it is locked right now. */
function lockedParcelDoor(refId) {
  const hs = deps().holdstones();
  const index = hs && typeof hs.getIndex === 'function' ? hs.getIndex() : null;
  const object = index && index.objectsById ? index.objectsById.get(refId >>> 0) : null;
  if (!object || object.kind !== 'door') return null;
  return object.locks && object.locked ? { object, index } : null;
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

function payload() {
  const u = [];
  for (const b of _broken.values()) if (!b.parcel) u.push(...b.ids);
  const r = [];
  for (const id of _relock.keys()) r.push(id);
  return { seq: _seq, u, r };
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
    if (!b.parcel) for (const id of b.ids) _relock.set(id, now + RELOCK_MS);
    changed = true;
  }
  for (const [id, until] of _relock) {
    if (until <= now) { _relock.delete(id); changed = true; }
  }
  if (changed) { _seq++; pushAll(); }
  return changed;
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
  if (!isDoor(door)) return 'ignored';
  if (isBroken(door)) return 'ignored';
  const parcel = lockedParcelDoor(door);
  if (!parcel && !hasWorldLock(door)) return 'notLocked';
  const far = d.range.assertRange(actorId, door, MAX_DISTANCE);
  if (far && far.ok === false) return 'tooFar';
  if (!holdsHeavyWeapon(actorId)) return 'noWeapon';
  const now = d.now();
  if (now - (_lastSwing.get(actorId) || 0) < SWING_GAP_MS) return 'tooSoon';
  _lastSwing.set(actorId, now);
  const chance = parcel ? d.parcelLocks.lockTierOf(parcel.object).breakChance : BREAK_CHANCE;
  if (d.random() >= chance) return 'held';

  const ids = sidesOf(door, parcel);
  _broken.set(door, { until: now + BROKEN_MS, ids, parcel: Boolean(parcel) });
  for (const id of ids) _relock.delete(id);
  _seq++;
  pushAll();
  d.commands.sendNotification(actorId, 'The lock gives way. The door is open.');
  const where = parcel ? `parcel=${parcel.object.parcelId}` : 'world';
  d.logger.log(`[door-break] character ${character.characterId} broke door 0x${door.toString(16)} (${where}, sides ${ids.map((i) => '0x' + i.toString(16)).join(' ')})`);
  d.audit(character.accountId, `characterId=${character.characterId} door=0x${door.toString(16)} ${where} until=${new Date(now + BROKEN_MS).toISOString()}`);
  return 'broken';
}

function initialize(overrides = {}) {
  configure(overrides);
  const d = deps();
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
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
  d.logger.log(`[door-break] Warhammers and battleaxes break locked doors (${Math.round(BREAK_CHANCE * 100)}% a swing, parcel doors ${d.parcelLocks.LOCK_TIERS.map((t) => `${t.name} ${Math.round(t.breakChance * 100)}%`).join(', ')}, open ${BROKEN_MS / 60000} min).`);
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
  _relock.clear();
  _lastSwing.clear();
}

module.exports = {
  MODULE_ID,
  PROPERTY,
  BREAK_CHANCE,
  BROKEN_MS,
  RELOCK_MS,
  SWING_GAP_MS,
  UPDATE_OWNER_SNIPPET,
  configure,
  initialize,
  shutdown,
  handleHit,
  isBroken,
  expire,
  payload,
  forget,
  _resetForTest
};
