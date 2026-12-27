'use strict';

/**
 * Staff god mode, held by the server.
 *
 * SkyMP works out weapon and creature damage on the server
 * (ActionListener::OnWeaponHit) and kills the actor at 0 health, so the
 * console's `tgm` only protects the local client: creatures and NPCs still
 * take the health down and the player falls. While god mode is on for an
 * actor:
 *   - a fast tick keeps health, magicka and stamina full;
 *   - a hit that still reaches 0 never downs them: death-service asks
 *     `absorbDeath` first, and the body is stood back up. SkyMP refuses
 *     property writes for the dying actor inside the death event, and a
 *     revive that reaches the client while it is still playing the kill
 *     leaves the body ragdolled with full health, so the stand-up waits
 *     STAND_UP_MS, like the downed revive in death-service.
 *   - creatures and NPCs leave them alone: their AI runs on whichever game
 *     hosts them, so every game sees the `obGodMode` flag of the player and
 *     its neighbors, and stops the combat of any actor it hosts (or the
 *     local game's own) that targets someone in god mode.
 * It lasts until it is turned off or the character leaves.
 */

const commands = require('./commands');

const PERMISSION = 'god_mode';
const TICK_MS = 200;
const STAND_UP_MS = 750;
const FULL = Object.freeze({ health: 1, magicka: 1, stamina: 1 });
const PROPERTY = 'obGodMode';
const EVENT_SOURCE = 'obGodModeCalm';

/** The flag's value for god mode itself; `true` is a downed player who is only left alone. */
const GOD = 2;

/** The god mode flag of the player itself. In god mode nothing throws or paralyzes it. */
const UPDATE_OWNER = `
  ctx.sp.storage['obGodSelf'] = !!ctx.value;
  var stays = ctx.value === ${GOD};
  try {
    if (ctx.state.obStaysUp !== stays && typeof ctx.sp.setPlayerKnockdownProtection === 'function') {
      ctx.sp.setPlayerKnockdownProtection(stays);
      ctx.state.obStaysUp = stays;
    }
    if (stays && ctx.refr) {
      var self = ctx.sp.Actor.from(ctx.refr);
      if (self && self.getActorValue('Paralysis') > 0) self.forceActorValue('Paralysis', 0);
    }
  } catch (e) {}
`;

/** The god mode flag of a player nearby, kept by local form id. */
const UPDATE_NEIGHBOR = `
  var gods = ctx.sp.storage['obGodRefs'] || {};
  var id = ctx.refr ? ctx.refr.getFormID() : 0;
  if (!id) return;
  if (ctx.value) gods[id] = true; else delete gods[id];
  ctx.sp.storage['obGodRefs'] = gods;
`;

/**
 * Runs once on every client: an actor this game runs the AI for that goes
 * into combat with someone in god mode drops it, and so does any actor
 * already fighting one (checked every CALM_MS).
 */
const CALM_SNIPPET = `
  var sp = ctx.sp;
  var isGod = function (ref) {
    if (!ref) return false;
    var id = ref.getFormID();
    if (id === 0x14) return !!sp.storage['obGodSelf'];
    var gods = sp.storage['obGodRefs'];
    return !!(gods && gods[id]);
  };
  var calm = function (actor) {
    try { actor.stopCombat(); actor.stopCombatAlarm(); } catch (e) {}
  };
  try {
  sp.on('combatState', function (e) {
    try {
      if (!e.isCombat || !isGod(e.target)) return;
      var a = sp.Actor.from(e.actor);
      if (a && a.getFormID() !== 0x14) calm(a);
    } catch (err) {}
  });
  var last = 0;
  sp.on('update', function () {
    try {
      var now = Date.now();
      if (now - last < 500) return;
      last = now;
      var hosted = sp.storage['hosted'];
      if (!Array.isArray(hosted) || hosted.length === 0) return;
      if (!sp.storage['obGodSelf'] && !Object.keys(sp.storage['obGodRefs'] || {}).length) return;
      for (var i = 0; i < hosted.length; i++) {
        if (typeof hosted[i] !== 'number') continue;
        var a = sp.Actor.from(sp.Game.getFormEx(ctx.getFormIdInClientFormat(hosted[i])));
        if (!a || a.isDead() || !a.isInCombat()) continue;
        if (isGod(a.getCombatTarget())) calm(a);
      }
    } catch (err) {}
  });
  } catch (err) {}
`;

/** actorId -> characterId of characters in god mode */
const _on = new Map();
/** Players lying downed: creatures and NPCs leave them alone too (death-service). */
const _shielded = new Set();
/** actorId -> pending stand-up timer */
const _standing = new Map();
let _timer = null;
let _removalHooked = false;

function admin() { return require('./admin-service'); }
function api() { return typeof mp === 'undefined' ? null : mp; }

/** Sends the flag to the player's game and to the games around them. */
function publish(actorId, on) {
  const m = api();
  if (!m) return;
  try { m.set(actorId, PROPERTY, on); } catch { /* actor gone */ }
}

/** Registers the flag and the client hook; call once at boot. */
function initialize() {
  const m = api();
  if (!m) return;
  if (typeof m.makeProperty === 'function') {
    m.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: true, updateOwner: UPDATE_OWNER, updateNeighbor: UPDATE_NEIGHBOR });
  }
  if (typeof m.makeEventSource === 'function') m.makeEventSource(EVENT_SOURCE, CALM_SNIPPET);
}

function isOn(actorId) {
  return _on.has(actorId);
}

/** Alive and full, STAND_UP_MS from now (once per fall). */
function scheduleStandUp(actorId) {
  if (_standing.has(actorId)) return;
  const t = setTimeout(() => {
    _standing.delete(actorId);
    const m = api();
    if (!m || !isOn(actorId)) return;
    try {
      m.set(actorId, 'isDead', false);
      m.set(actorId, 'percentages', { ...FULL });
    } catch { /* actor gone */ }
  }, STAND_UP_MS);
  if (typeof t.unref === 'function') t.unref();
  _standing.set(actorId, t);
}

function cancelStandUp(actorId) {
  const t = _standing.get(actorId);
  if (t) clearTimeout(t);
  _standing.delete(actorId);
}

/**
 * Full health, magicka and stamina; a dead body gets a delayed stand-up.
 * Returns false when the actor is gone.
 */
function refill(actorId) {
  const m = api();
  if (!m) return false;
  try {
    if (m.get(actorId, 'isDead')) {
      //scheduleStandUp(actorId);
	 // _standing.set(actorId);
      return true;
    }
    const p = m.get(actorId, 'percentages') || {};
    if (!(p.health >= 1 && p.magicka >= 1 && p.stamina >= 1)) m.set(actorId, 'percentages', { ...FULL });
    return true;
  } catch {
    return false;
  }
}

function tick() {
  for (const actorId of [..._on.keys()]) {
    if (!refill(actorId)) {
      _on.delete(actorId);
      cancelStandUp(actorId);
    }
  }
}

function startTick() {
  if (_timer) return;
  _timer = setInterval(tick, TICK_MS);
  if (typeof _timer.unref === 'function') _timer.unref();
}

function stopTickIfIdle() {
  if (_on.size || !_timer) return;
  clearInterval(_timer);
  _timer = null;
}

function hookRemoval() {
  if (_removalHooked || typeof commands.onCharacterRemoved !== 'function') return;
  _removalHooked = true;
  commands.onCharacterRemoved((actorId) => { if (_on.has(actorId) || _shielded.has(actorId)) publish(actorId, false); _on.delete(actorId); _shielded.delete(actorId); cancelStandUp(actorId); stopTickIfIdle(); });
}

/**
 * Called by death-service before it downs a player. In god mode the fall is
 * undone: the body stands back up STAND_UP_MS later.
 * @returns {boolean} true when the death was absorbed
 */
function absorbDeath(actorId) {
  if (!isOn(actorId)) return false;
  scheduleStandUp(actorId);
  return true;
}

/**
 * Turns god mode on or off for an online character.
 * @param {number} staffActorId who asks (needs the god_mode permission)
 * @param {number} targetActorId whose god mode changes
 * @param {boolean} [wanted] on/off; omitted = toggle
 * @returns {Promise<{ok: true, on: boolean} | {ok: false, error: string}>}
 */
async function setGodMode(staffActorId, targetActorId, wanted) {
  if (!admin().hasPermission(staffActorId, PERMISSION)) return { ok: false, error: 'Permission denied: god mode needs admin.' };
  const target = commands.getActiveCharacterData(targetActorId);
  if (!target) return { ok: false, error: 'That character is not online.' };
  const on = typeof wanted === 'boolean' ? wanted : !isOn(targetActorId);
  hookRemoval();
  if (on) {
    _on.set(targetActorId, target.characterId);
    refill(targetActorId);
    publish(targetActorId, GOD);
    startTick();
  } else {
    _on.delete(targetActorId);
    cancelStandUp(targetActorId);
    stopTickIfIdle();
    publish(targetActorId, _shielded.has(targetActorId));
  }
  const me = commands.getActiveCharacterData(staffActorId);
  await admin().auditLog(me?.accountId, target.accountId ?? null, on ? 'staff:godOn' : 'staff:godOff',
    `role=${admin().getRole(staffActorId)} target=#${target.charNumber ?? '?'} char=${target.characterId}`);
  if (targetActorId !== staffActorId) {
    commands.sendNotification(targetActorId, on ? 'A member of staff made you invulnerable.' : 'You are no longer invulnerable.');
  }
  return { ok: true, on };
}

/**
 * Creatures and NPCs stop fighting a player while it lies downed, the same
 * way they leave someone in god mode alone. No refill: the player keeps its
 * downed health.
 */
function shield(actorId, on) {
  hookRemoval();
  if (on) _shielded.add(actorId); else _shielded.delete(actorId);
  publish(actorId, isOn(actorId) ? GOD : Boolean(on));
}

/**
 * At login: SkyMP saves the flag with the character, so a crash or restart
 * while god mode or a downed shield was on left it on for good (creatures
 * left the player alone and hits did nothing). Put it back to what the
 * server actually has.
 */
function syncFlag(actorId) {
  publish(actorId, isOn(actorId) ? GOD : _shielded.has(actorId));
}

function commandDefs() {
  return [{
    name: ['/god'],
    description: '[Staff] Toggle server-side god mode (no damage from creatures, NPCs or players)',
    usage: '/god [player#]',
    handler: async (actorId, args) => {
      const arg = String(args || '').trim();
      let target = actorId;
      if (arg) {
        // The chat already turns a player number into "0x<actorId>".
        const hex = /^0x[0-9a-f]+$/i.test(arg) ? Number.parseInt(arg.slice(2), 16) : null;
        const n = hex === null ? require('./core/character-numbers').parseCharacterNumber(arg) : null;
        const found = hex !== null ? (commands.getActiveCharacterData(hex) ? hex : null) : (n === null ? null : commands.getActorByCharacterNumber(n));
        if (!found) return commands.sendNotification(actorId, `Usage: /god [player#]. No one with number ${arg} is online.`);
        target = found;
      }
      const r = await setGodMode(actorId, target, undefined);
      if (!r.ok) return commands.sendNotification(actorId, r.error);
      const who = target === actorId ? 'You are' : `#${commands.getActiveCharacterData(target)?.charNumber ?? '?'} is`;
      commands.sendNotification(actorId, `${who} ${r.on ? 'now invulnerable (god mode on)' : 'no longer invulnerable (god mode off)'}.`);
    }
  }];
}

function shutdown() {
  _on.clear();
  _shielded.clear();
  for (const t of _standing.values()) clearTimeout(t);
  _standing.clear();
  stopTickIfIdle();
}

module.exports = {
  syncFlag, GOD, PERMISSION, TICK_MS, STAND_UP_MS, PROPERTY, UPDATE_OWNER, UPDATE_NEIGHBOR, CALM_SNIPPET, initialize, isOn, absorbDeath, shield, setGodMode, commandDefs, shutdown, _tick: tick };
