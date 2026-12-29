/**
 * lockpicking-service.js — locked doors and chests, and picking them (Stealth)
 *
 * What is locked:
 *   - parcel doors and containers, for whoever has no key (holdstone-service);
 *   - chests the plugins lock (core/world-locks.js). SkyMP takes those locks
 *     off in every game, so this service says no to E. The lock's own key
 *     opens them. The world's doors are open, unless WORLD_LOCKS=all in .env;
 *     the way out of a building never locks. WORLD_LOCKS=0 opens the chests too.
 *
 * Picking. G on a locked door or chest (look-keys-service) with a lockpick in
 * the pack opens the picking panel (ui/lockpicking-panel.js). The rules are in
 * core/lockpicking-rules.js; the spot stays here, so a player's game cannot
 * give it away. Each broken pick is taken from the pack. An opened lock is
 * open for everyone: PARCEL_OPEN_MS for a parcel's, WORLD_OPEN_MS for the
 * world's (kept by door-break-service). Being hit, downed or moving away ends
 * it. One player at a lock at a time. Every opened lock is in audit_logs.
 */
'use strict';

const rules = require('./core/lockpicking-rules');

const MODULE_ID = 'lockpicking';
const SUBSCRIBER = 'lockpicking';
const SKILL = 'stealth';
const LOCKPICK = 0x0000000a;
const PARCEL_OPEN_MS = 10 * 60 * 1000;
const WORLD_OPEN_MS = 60 * 60 * 1000;
/** The same lock teaches the same character again after this long. */
const EXP_AGAIN_MS = 60 * 60 * 1000;
const REACH = 300;
const MIN_TURN_MS = 400;
const SESSION_MS = 3 * 60 * 1000;
const SHOWN_TIMEOUT_MS = 3000;
const IDLE = 'IdleLockPick';
const STOP_IDLE = 'IdleForceDefaultState';

let _deps = null;
let _active = false;
let _unsubscribeHits = null;
/** actorId -> the lock being picked */
const _sessions = new Map();
/** "characterId:refId" -> when it last gave EXP */
const _taught = new Map();
/** ref id -> is it a way out of a building (placed doors never move) */
const _wayOut = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    commands: require('./commands'),
    activationEvents: require('./core/activation-events'),
    hitEvents: require('./core/hit-events'),
    range: require('./core/range-utils'),
    worldLocks: require('./core/world-locks'),
    parcelLocks: require('./core/parcel-locks'),
    holdstones: () => require('./holdstone-service'),
    openLocks: () => require('./door-break-service'),
    lookKeys: () => require('./look-keys-service'),
    sparesPick: (actorId) => require('./class-service').sparesPick(actorId),
    pushModal: (actorId, type, data) => require('./core/browser-modal').pushModal(actorId, type, data),
    skillLevel: (characterId) => require('./skills-service').skillLevel(characterId, SKILL),
    stealthTier: (level) => (level >= 1 ? require('./core/skills').tierIndex(level) : -1),
    hasPerk: (characterId, code) => require('./skills-service').hasUnlock(characterId, SKILL, code),
    report: (a) => require('./core/skill-activity').report(a),
    isDowned: (characterId) => require('./death-service').isDowned(characterId),
    isStaff: (actorId) => { try { return Boolean(require('./admin-service').getRole(actorId)); } catch { return false; } },
    animate: (actorId, event) => {
      const { actorRef } = require('./core/papyrus');
      mp.callPapyrusFunction('global', 'Debug', 'SendAnimationEvent', null, [actorRef(actorId), event]);
    },
    audit: async (accountId, details) => {
      try {
        await require('./database').query(
          'INSERT INTO audit_logs (action, actor_account_id, target_account_id, details) VALUES (?, ?, ?, ?)',
          ['lock:pick', accountId || null, null, details]
        );
      } catch (err) { console.error('[lockpicking] audit failed:', err.message); }
    },
    worldLockTypes: require('./core/world-locks').lockedTypes(),
    random: Math.random,
    now: () => Date.now(),
    setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); if (h.unref) h.unref(); return h; },
    clearTimeout: (h) => clearTimeout(h),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

const say = (actorId, text) => deps().commands.sendNotification(actorId, text);
const article = (name) => (/^[AE]/.test(name) ? 'an' : 'a');

function isDowned(characterId) {
  try { return deps().isDowned(characterId); } catch { return false; }
}

// ── What is locked ──────────────────────────────────────────────────────────

function placeType(refId) {
  const api = deps().mp();
  try {
    const at = api.get(refId, 'locationalData');
    const r = api.lookupEspmRecordById(api.getIdFromDesc(at.cellOrWorldDesc));
    return r && r.record ? r.record.type : '';
  } catch { return ''; }
}

/** A load door inside a building or cave that leads outdoors: nobody is locked in. */
function isWayOut(refId) {
  if (_wayOut.has(refId)) return _wayOut.get(refId);
  let out = false;
  try {
    const desc = deps().holdstones().findTeleportPartner(refId);
    out = Boolean(desc) && placeType(refId) === 'CELL' && placeType(deps().mp().getIdFromDesc(desc) >>> 0) === 'WRLD';
  } catch { out = false; }
  _wayOut.set(refId, out);
  return out;
}

/** @returns {{tier: number, parcelId: number|null, keyId: number} | null} the lock that is shut on this reference now */
function lockOn(refId) {
  const d = deps();
  const id = refId >>> 0;
  const index = d.holdstones().getIndex();
  const object = index && index.objectsById ? index.objectsById.get(id) : null;
  let lock = null;
  if (object) {
    if (object.locks && object.locked) lock = { tier: d.parcelLocks.LOCK_TIERS.indexOf(d.parcelLocks.lockTierOf(object)), parcelId: object.parcelId, keyId: 0 };
  } else if (d.worldLockTypes.length && id < 0xff000000) {
    const world = d.worldLocks.worldLock(d.mp(), id);
    if (world && d.worldLockTypes.includes(d.worldLocks.baseTypeOf(d.mp(), id)) && !isWayOut(id)) lock = { ...world, parcelId: null };
  }
  return lock && !d.openLocks().isBroken(id) ? lock : null;
}

const hasPick = (actorId) => deps().holdstones().carries(actorId, LOCKPICK);
const hasKey = (actorId, lock) => Boolean(lock.keyId) && deps().holdstones().carries(actorId, lock.keyId);

/** What G does on this lock for someone without access to it: "Pick lock (Adept)", or null for nothing. */
function pickLabel(actorId, refId) {
  if (!_active) return null;
  const lock = lockOn(refId);
  if (!lock || hasKey(actorId, lock)) return null;
  if (hasPick(actorId)) return `Pick lock (${rules.LOCKS[lock.tier].name})`;
  return lock.parcelId === null && deps().isStaff(actorId) ? 'Unlock (staff)' : null;
}

/**
 * The panel has the keyboard while a lock is picked, so a key that arrives here
 * means it lost it (Esc, F6) without a word: that attempt is over.
 * @returns {boolean} false while an attempt is still starting
 */
function endLostSession(actorId) {
  const s = _sessions.get(actorId);
  if (!s) return true;
  if (!s.focused) return false;
  end(actorId, s);
  return true;
}

/** Synchronous activation hook: E on a world lock that is shut. Parcel locks answer in holdstone-service. */
function handleActivation(targetId, casterId) {
  const target = Number(targetId) >>> 0;
  const caster = Number(casterId) >>> 0;
  const d = deps();
  const character = d.commands.getActiveCharacterData(caster);
  if (!character || !character.characterId) return undefined; // levers, NPCs
  if (!endLostSession(caster)) return false;
  const lock = lockOn(target);
  if (!lock || lock.parcelId !== null || hasKey(caster, lock)) return undefined;
  // Left open when its lock came back: anyone may still close it.
  if (d.worldLocks.baseTypeOf(d.mp(), target) === 'DOOR' && !d.holdstones().findTeleportPartner(target)) {
    let open = false;
    try { open = d.mp().get(target, 'isOpen') === true; } catch { open = false; }
    if (open) return undefined;
  }
  say(caster, `It's locked (${rules.LOCKS[lock.tier].name}). ${hasPick(caster) ? 'Press G to pick it.' : 'You need a lockpick.'}`);
  return false;
}

// ── Picking ─────────────────────────────────────────────────────────────────

function focus(actorId, on) {
  const api = deps().mp();
  try {
    if (on) api.set(actorId, 'browserVisible', true);
    api.set(actorId, 'browserFocused', Boolean(on));
  } catch { /* the player left */ }
}

function animate(actorId, event) {
  try { deps().animate(actorId, event); } catch { /* the player left */ }
}

const picksLeft = (actorId) => {
  try {
    const inv = deps().mp().get(actorId, 'inventory');
    return ((inv && inv.entries) || []).filter((e) => (e.baseId >>> 0) === LOCKPICK).reduce((n, e) => n + (Number(e.count) || 0), 0);
  } catch { return 0; }
};

function open(actorId, character, refId, lock, how) {
  const d = deps();
  d.openLocks().openLock(refId, { ms: lock.parcelId === null ? WORLD_OPEN_MS : PARCEL_OPEN_MS, picked: true });
  const where = lock.parcelId === null ? 'world' : `parcel=${lock.parcelId}`;
  d.logger.log(`[lockpicking] character ${character.characterId} ${how} lock 0x${refId.toString(16)} (${where}, ${rules.LOCKS[lock.tier].name})`);
  d.audit(character.accountId, `characterId=${character.characterId} ${how} lock=0x${refId.toString(16)} ${where} tier=${rules.LOCKS[lock.tier].name}`);
}

/** G on a lock. */
async function start(actorId, refId) {
  const d = deps();
  const target = refId >>> 0;
  const character = d.commands.getActiveCharacterData(actorId);
  if (!_active || !character || !character.characterId || !endLostSession(actorId)) return;
  const { characterId } = character;
  const lock = lockOn(target);
  if (!lock || isDowned(characterId)) return;
  if (!d.range.assertRange(actorId, target, REACH).ok) return say(actorId, 'Get closer first.');
  if (!hasPick(actorId)) {
    if (lock.parcelId !== null || !d.isStaff(actorId)) return say(actorId, 'You need a lockpick.');
    open(actorId, character, target, lock, 'opened as staff');
    refreshPrompt(actorId, target);
    return say(actorId, 'Unlocked.');
  }
  if ([..._sessions.values()].some((s) => s.target === target)) return say(actorId, 'Someone is already at this lock.');
  const s = { characterId, character, target, lock, state: null, busy: false, lastAt: 0, focused: false, timer: null, shownTimer: null };
  _sessions.set(actorId, s);
  let level = 0;
  let perk = false;
  try {
    level = await d.skillLevel(characterId);
    perk = await d.hasPerk(characterId, rules.PERKS[lock.tier]);
  } catch (err) { d.logger.error('[lockpicking] could not read Stealth:', err.message); }
  if (_sessions.get(actorId) !== s) return;
  const { name } = rules.LOCKS[lock.tier];
  if (!rules.canTry(lock.tier, d.stealthTier(level))) {
    _sessions.delete(actorId);
    d.logger.log(`[lockpicking] character ${characterId} needs ${name} Stealth for lock 0x${target.toString(16)} (has level ${level})`);
    return say(actorId, `This is ${article(name)} ${name} lock. You need ${name} Stealth to pick it.`);
  }
  s.state = rules.makeLock({ tier: lock.tier, level, perk, random: d.random });
  s.timer = d.setTimeout(() => end(actorId, s, 'You give up on the lock.'), SESSION_MS);
  d.logger.log(`[lockpicking] character ${characterId} tries lock 0x${target.toString(16)} (${name}, Stealth ${level}, ${picksLeft(actorId)} picks)`);
  animate(actorId, IDLE);
  focus(actorId, false);
  d.pushModal(actorId, 'lockpicking:open', { lock: name, picks: picksLeft(actorId) });
  s.shownTimer = d.setTimeout(() => focusSession(actorId, s), SHOWN_TIMEOUT_MS);
}

function focusSession(actorId, s, shown) {
  if (_sessions.get(actorId) !== s || s.focused) return;
  if (!shown) deps().logger.error(`[lockpicking] the panel did not answer for character ${s.characterId}: is their game up to date?`);
  s.focused = true;
  deps().clearTimeout(s.shownTimer);
  focus(actorId, true);
}

function end(actorId, s, text, opened = false) {
  const d = deps();
  if (_sessions.get(actorId) !== s) return;
  _sessions.delete(actorId);
  d.clearTimeout(s.timer);
  d.clearTimeout(s.shownTimer);
  const now = d.commands.getActiveCharacterData(actorId);
  if (!now || now.characterId !== s.characterId) return;
  focus(actorId, false);
  if (!isDowned(s.characterId)) animate(actorId, STOP_IDLE);
  d.pushModal(actorId, 'lockpicking:done', { opened });
  if (text) say(actorId, text);
  refreshPrompt(actorId, s.target);
}

function refreshPrompt(actorId, target) {
  try {
    const look = deps().lookKeys();
    if (look.lookingAt(actorId) === target) look.publishPrompt(actorId, target);
  } catch { /* look keys are off */ }
}

function teach(s) {
  const d = deps();
  const now = d.now();
  for (const [k, at] of _taught) if (now - at >= EXP_AGAIN_MS) _taught.delete(k);
  const key = `${s.characterId}:${s.target}`;
  if (_taught.has(key)) return;
  _taught.set(key, now);
  const { name, exp } = rules.LOCKS[s.lock.tier];
  d.report({ characterId: s.characterId, skill: SKILL, amount: exp, source: 'lockpicking', what: `Picked ${article(name)} ${name} lock` });
}

/** The player turns the lock with the pick at `pos`. */
async function turn(actorId, pos) {
  const d = deps();
  const s = _sessions.get(actorId);
  const now = d.now();
  if (!s || !s.state || s.busy || now - s.lastAt < MIN_TURN_MS) return;
  s.lastAt = now;
  if (isDowned(s.characterId)) return end(actorId, s);
  if (!d.range.assertRange(actorId, s.target, REACH).ok) return end(actorId, s, 'You moved away from the lock.');
  if (!lockOn(s.target)) return end(actorId, s, 'It is open.', true);
  if (!hasPick(actorId)) return end(actorId, s, 'You have no lockpicks left.');
  const r = rules.turnLock(s.state, pos);
  if (r.opened) {
    open(actorId, s.character, s.target, s.lock, 'picked');
    teach(s);
    return end(actorId, s, 'The lock opens.', true);
  }
  if (r.broke && d.sparesPick(actorId)) {
    r.broke = false;
    say(actorId, 'Your lockpick bends, but holds.');
  }
  if (r.broke) {
    s.busy = true;
    let taken = false;
    try {
      taken = await d.holdstones().takeLockItem(actorId, s.characterId, LOCKPICK, 'lockpick_broken');
    } catch (err) { d.logger.error('[lockpicking] could not take the broken pick:', err.message); }
    s.busy = false;
    if (_sessions.get(actorId) !== s) return;
    if (!taken) return end(actorId, s, 'Your lockpick could not be used. Try again.');
  }
  const picks = picksLeft(actorId);
  d.pushModal(actorId, 'lockpicking:turned', { turn: r.turn, broke: r.broke, picks });
  if (!picks) end(actorId, s, 'Your last lockpick breaks.');
}

/** A blow ends it. */
function handleHit(hit) {
  const s = _sessions.get(hit.target);
  if (s) end(hit.target, s, 'You are hit and lose the lock.');
}

function handleUiEvent(actorId, uiEvent) {
  const s = _sessions.get(actorId);
  switch (uiEvent && uiEvent.type) {
    case 'lockpicking:shown': if (s) focusSession(actorId, s, true); return true;
    case 'lockpicking:turn':
      turn(actorId, uiEvent.data && uiEvent.data.pos).catch((err) => deps().logger.error('[lockpicking] turn failed:', err.message));
      return true;
    case 'lockpicking:close': if (s) end(actorId, s); return true;
    default: return false;
  }
}

function forget(actorId) {
  const s = _sessions.get(actorId);
  if (!s) return;
  _sessions.delete(actorId);
  deps().clearTimeout(s.timer);
  deps().clearTimeout(s.shownTimer);
}

function initialize(overrides = {}) {
  const d = configure(overrides);
  d.activationEvents.subscribe(SUBSCRIBER, handleActivation);
  _unsubscribeHits = d.hitEvents.onEachHit(handleHit);
  _active = true;
  d.logger.log(`[lockpicking] Locks can be picked with Stealth; locked in the world: ${d.worldLockTypes.map((x) => (x === 'DOOR' ? 'doors' : 'chests')).join(' and ') || 'nothing'}.`);
}

function shutdown() {
  const d = deps();
  for (const [actorId, s] of [..._sessions]) end(actorId, s);
  if (_unsubscribeHits) _unsubscribeHits();
  _unsubscribeHits = null;
  try { d.activationEvents.unsubscribe(SUBSCRIBER); } catch { /* never subscribed */ }
  _active = false;
}

function _resetForTest() {
  _sessions.clear(); _taught.clear(); _wayOut.clear();
  _active = false; _unsubscribeHits = null; _deps = null;
}

module.exports = {
  MODULE_ID, LOCKPICK, PARCEL_OPEN_MS, WORLD_OPEN_MS, EXP_AGAIN_MS, MIN_TURN_MS,
  configure, initialize, shutdown, lockOn, pickLabel, handleActivation, start, turn, handleHit, handleUiEvent, forget, _sessions, _resetForTest
};
