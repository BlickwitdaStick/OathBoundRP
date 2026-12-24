'use strict';

/**
 * Staff disguise: /staffdisguise (or /sd) <creature>, e.g. "/sd wolf" or "/sd brown bear".
 *
 * A player's own body cannot turn into an animal in Skyrim, so the disguise
 * is made of two parts, both held by the server:
 *   - the staff member's body is hidden (the `obStaffDisguise` property; a loop
 *     on every client keeps the actor's alpha at 0 on the staff member's own
 *     game and on every game that streams them);
 *   - a real creature (an NPC_ record found by name) is placed in the world
 *     and it is kept on the staff member: the server copies their position and
 *     cell, and every client sets the heading each frame, so everyone sees the
 *     animal where the staff is. The
 *     creature is locked down (`obDisguiseShell`): its own AI cannot move it,
 *     fight, or count as hostile.
 * While it lasts, the staff member's nametag shows the creature's name instead
 * of their character (see `nameFor`, used by nametag-service).
 *
 * `/sd` with no argument (or `/sd off`) takes the disguise off. It also ends by
 * itself when the staff member leaves, or when the creature dies.
 *
 * Every use is audited (staff:disguiseOn / staff:disguiseOff). The creature is
 * a new actor in a shared world, so the disguise needs its own permission,
 * `staff_disguise` (see admin-service).
 */

const commands = require('./commands');

const PERMISSION = 'staff_disguise';
const PROPERTY = 'obStaffDisguise';
const TICK_MS = 250;
/** Suggestions listed when a name matches no creature. */
const MAX_SUGGESTIONS = 5;
const MAX_NAME_LENGTH = 40;

/**
 * Client side. Three properties feed one loop that runs on every game:
 * (the creature's property holds the server id of the player it stands in for,
 * and every client moves the creature onto that player each frame: a creature
 * is simulated by one client, so a position set by the server would be
 * overwritten by that client)
 *   obStaffDisguise  the staff member's body is hidden (own game and neighbors)
 *   obDisguiseShell  the creature standing in for them is locked down: no AI
 *                    movement, no combat, never aggressive, not hostile to anyone
 * Writing the flags into storage and re-applying them every few hundred ms
 * (instead of once, when the value changes) keeps the game from undoing them:
 * the engine resets alpha and combat state on its own.
 *
 * These scripts run every frame, but only for a body that has the property at
 * all. A switch to a character that never had it (every new one) says nothing,
 * so an "on" kept in storage hid the new body too. Each one therefore only
 * lasts LIVES passes of the loop unless the script renews it.
 */
const LIVES = 3;
const UPDATE_OWNER = `
  ctx.sp.storage['obDisguiseSelf'] = ctx.value === true ? ${LIVES} : 0;
`;

const UPDATE_NEIGHBOR = `
  var refs = ctx.sp.storage['obDisguiseRefs'] || {};
  var id = ctx.refr ? ctx.refr.getFormID() : 0;
  if (!id) return;
  if (ctx.value === true) refs[id] = ${LIVES}; else if (refs[id]) refs[id] = 0;
  ctx.sp.storage['obDisguiseRefs'] = refs;
`;

/** The creature's flag: applies to whoever streams it, host included. */
const UPDATE_SHELL = `
  var refs = ctx.sp.storage['obShellRefs'] || {};
  var id = ctx.refr ? ctx.refr.getFormID() : 0;
  if (!id) return;
  var owner = Number(ctx.value) || 0;
  if (owner) refs[id] = { owner: owner, lives: ${LIVES} }; else delete refs[id];
  ctx.sp.storage['obShellRefs'] = refs;
`;

const DISGUISE_LOOP_SNIPPET = `
  var sp = ctx.sp;
  var last = 0;
  var wasSelf = false;
  var said = {};
  // Prints each distinct problem once, so the Skyrim console shows what fails without flooding.
  var say = function (key, text, extra) {
    if (said[key]) return;
    said[key] = true;
    try { sp.printConsole('[staff-disguise] ' + text, extra === undefined ? '' : String(extra)); } catch (e) {}
  };
  var tryCall = function (key, fn) {
    try { fn(); } catch (e) { say(key, key + ' failed:', e && e.message ? e.message : e); }
  };
  var actorOf = function (id) {
    try { return sp.Actor.from(sp.Game.getFormEx(id)); } catch (e) { say('actorOf', 'cannot get an actor:', e && e.message); return null; }
  };
  // Only actors this loop hid are ever touched again: setting alpha on everybody
  // else (even to 1) is what could make ordinary players vanish.
  var hidden = {};
  var hide = function (a) {
    if (!a) return;
    tryCall('setAlpha', function () { a.setAlpha(0, false); });
    var id = a.getFormID();
    if (!hidden[id]) { hidden[id] = true; say('hid' + id, 'hiding actor, form', id); }
  };
  var show = function (a) {
    if (!a) return;
    var id = a.getFormID();
    if (!hidden[id]) return;
    delete hidden[id];
    tryCall('setAlpha', function () { a.setAlpha(1, false); });
  };
  var lock = function (a) {
    tryCall('stopCombat', function () { a.stopCombat(); });
    tryCall('stopCombatAlarm', function () { a.stopCombatAlarm(); });
    tryCall('setActorValue', function () { a.setActorValue('Aggression', 0); });
    tryCall('setAttackActorOnSight', function () { a.setAttackActorOnSight(false); });
    tryCall('setRestrained', function () { a.setRestrained(true); });
    tryCall('setDontMove', function () { a.setDontMove(true); });
    tryCall('setPlayerTeammate', function () { a.setPlayerTeammate(true, false); });
  };
  var warned = 0;
  var follow = function (s, ownerServerId) {
    try {
      var oid = ctx.getFormIdInClientFormat(ownerServerId);
      var o = oid ? sp.ObjectReference.from(sp.Game.getFormEx(oid)) : null;
      if (!o) {
        if (Date.now() - warned > 5000) { warned = Date.now(); sp.printConsole('[staff-disguise] cannot find the disguised player to follow, server id', ownerServerId); }
        return;
      }
      var sc = s.getParentCell();
      var oc = o.getParentCell();
      if (sc && oc && sc.getFormID() !== oc.getFormID()) { s.moveTo(o, 0, 0, 0, true); return; }
      s.setPosition(o.getPositionX(), o.getPositionY(), o.getPositionZ());
      // Heading only: the player's pitch and roll would tilt the animal.
      s.setAngle(0, 0, o.getAngleZ());
      say('following', 'the creature is following the player, creature form', s.getFormID());
    } catch (e) { say('follow', 'following failed:', e && e.message ? e.message : e); }
  };
  try {
    sp.printConsole('[staff-disguise] client loop started');
    sp.on('update', function () {
      try {
        var shells = sp.storage['obShellRefs'] || {};
        for (var fid in shells) {
          if (!shells[fid]) continue;
          var sh = actorOf(Number(fid));
          if (sh) follow(sh, shells[fid].owner);
        }
        var now = Date.now();
        if (now - last < 300) return;
        last = now;
        var self = sp.storage['obDisguiseSelf'] > 0;
        if (self) sp.storage['obDisguiseSelf']--;
        if (self) hide(sp.Game.getPlayer());
        else if (wasSelf) show(sp.Game.getPlayer());
        wasSelf = self;
        var refs = sp.storage['obDisguiseRefs'] || {};
        for (var id in refs) {
          var a = actorOf(Number(id));
          if (refs[id] > 0) { refs[id]--; hide(a); } else { show(a); delete refs[id]; }
        }
        for (var sid in shells) {
          if (!(shells[sid].lives-- > 0)) { delete shells[sid]; continue; }
          var s = actorOf(Number(sid));
          if (s) { lock(s); say('locked', 'creature locked down, form', s.getFormID()); }
        }
      } catch (err) { say('loop', 'the loop hit an error:', err && err.message ? err.message : err); }
    });
  } catch (err) { say('start', 'the loop could not start:', err && err.message ? err.message : err); }
`;

const SHELL_PROPERTY = 'obDisguiseShell';
const LOOP_SOURCE = 'obDisguiseLoop';

/** actorId -> { characterId, creatureId, baseId, name, lastLoc } */
const _active = new Map();
/** Staff hidden with /staffinvis (invisible-service). */
const _hidden = new Set();
let _timer = null;
let _removalHooked = false;
let _index = null;
/** Test seam: (query) => Promise<{baseId, name, editorId}[]|null> */
let _resolver = null;

function admin() { return require('./admin-service'); }
function api() { return typeof mp === 'undefined' ? null : mp; }

let _ready = false;

/**
 * Creates the two properties and the client loop. Safe to call more than once:
 * it runs from the module's initialize() and again, if needed, from /sd, so the
 * disguise works even when the module wiring in phase0-basic.js was not added.
 * @returns {string|null} an error message, or null when everything exists
 */
function ensureInitialized() {
  if (_ready) return null;
  const m = api();
  if (!m) return 'the server API is not available';
  try {
    if (typeof m.makeProperty !== 'function') throw new Error('mp.makeProperty is missing');
    m.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: true, updateOwner: UPDATE_OWNER, updateNeighbor: UPDATE_NEIGHBOR });
    m.makeProperty(SHELL_PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: true, updateOwner: UPDATE_SHELL, updateNeighbor: UPDATE_SHELL });
    if (typeof m.makeEventSource === 'function') m.makeEventSource(LOOP_SOURCE, DISGUISE_LOOP_SNIPPET);
  } catch (err) {
    console.error('[staff-disguise] Could not create its properties:', err.message);
    return err.message;
  }
  _ready = true;
  console.log('[staff-disguise] Properties and client loop created. Players who were already connected must reconnect to receive them.');
  return null;
}

/**
 * Creatures still in the world from before a restart: the server was stopped
 * while someone was disguised, so nobody took them away.
 */
function removeLeftovers() {
  const m = api();
  if (!m || typeof m.getAllForms !== 'function') return 0;
  const live = new Set([..._active.values()].map((d) => d.creatureId));
  let ids = [];
  try { ids = Array.from(m.getAllForms(0xff) || []); } catch { ids = []; }
  let removed = 0;
  for (const raw of ids) {
    const id = raw >>> 0;
    if (live.has(id)) continue;
    try {
      if (!m.get(id, SHELL_PROPERTY)) continue;
      m.destroyActor(id);
      removed += 1;
    } catch { /* not an actor, or already gone */ }
  }
  return removed;
}

function initialize() {
  if (ensureInitialized()) return;
  const removed = removeLeftovers();
  if (removed) console.log(`[staff-disguise] Removed ${removed} creature(s) left from before the restart`);
}

/** Hides or shows a staff member's body, apart from any disguise. */
function setHidden(actorId, on) {
  const error = ensureInitialized();
  if (error) throw new Error(error);
  hookRemoval();
  if (on) _hidden.add(actorId); else _hidden.delete(actorId);
  api().set(actorId, PROPERTY, on || _active.has(actorId));
}

function isHidden(actorId) {
  return _hidden.has(actorId);
}

/**
 * The hide flag is saved with the character, so a staff member who was disguised
 * when the server stopped (or who left without turning it off) would come back
 * invisible to everyone, with no creature. Called at login: a character with no
 * live disguise gets the flag cleared.
 */
function clearStale(actorId) {
  if (_active.has(actorId) || _hidden.has(actorId)) return false;
  const m = api();
  if (!m) return false;
  try {
    if (m.get(actorId, PROPERTY) !== true) return false;
    m.set(actorId, PROPERTY, false);
    console.log(`[staff-disguise] Cleared a stale hide flag on actor ${actorId.toString(16)}`);
    return true;
  } catch {
    return false; // the property does not exist yet: nothing can be stale
  }
}

function isDisguised(actorId) {
  return _active.has(actorId);
}

/** The creature name a disguised staff member shows, or null when not disguised. */
function nameFor(actorId) {
  const d = _active.get(actorId);
  return d ? d.name : null;
}

function normalize(text) {
  return String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Looks creatures up in the plugin record index (built once, on first use). */
async function searchCreatures(query) {
  if (_resolver) return _resolver(query);
  if (!_index) _index = require('./core/plugin-record-index').createRecordIndex();
  const page = await _index.searchPage({ query, types: ['NPC_'], limit: 50 });
  return page ? page.results : null;
}

/**
 * Finds the creature for a typed name: an exact name or editor id wins,
 * otherwise nothing is chosen and the closest names are returned to suggest.
 * @returns {Promise<{ok: true, baseId: number, name: string} | {ok: false, error: string}>}
 */
async function resolveCreature(typed) {
  const query = normalize(typed);
  if (!query || query.length > MAX_NAME_LENGTH || !/^[a-z0-9 _'-]+$/.test(query)) {
    return { ok: false, error: 'Usage: /sd <creature>, for example /sd wolf or /sd brown bear. Use /sd with nothing after it to end the disguise.' };
  }
  let results;
  try {
    results = await searchCreatures(query);
  } catch (err) {
    console.error('[staff-disguise] Creature lookup failed:', err.message);
    return { ok: false, error: 'Could not look up creatures right now.' };
  }
  if (!results) return { ok: false, error: 'The creature list is not available on this server.' };
  const exact = results.filter((r) => normalize(r.name) === query || normalize(r.editorId) === query);
  if (exact.length) return { ok: true, baseId: exact[0].baseId, name: exact[0].name || exact[0].editorId };
  const names = [...new Set(results.map((r) => r.name).filter(Boolean))].slice(0, MAX_SUGGESTIONS);
  return { ok: false, error: names.length ? `No creature named "${query}". Did you mean: ${names.join(', ')}?` : `No creature named "${query}".` };
}

function hookRemoval() {
  if (_removalHooked || typeof commands.onCharacterRemoved !== 'function') return;
  _removalHooked = true;
  commands.onCharacterRemoved((actorId) => {
    // The flag is saved with the body: left on, they came back invisible.
    if (_hidden.delete(actorId)) {
      try { api().set(actorId, PROPERTY, false); } catch { /* actor gone */ }
    }
    endDisguise(actorId);
    stopTickIfIdle();
  });
}

/**
 * Keeps the creature valid and on the staff member's spot: ends the disguise when
 * the creature died or the staff member has no position, otherwise copies
 * their position and cell. Rotation is never written here: every client sets the
 * heading each frame, and two writers on the rotation made the creature spin.
 */
function follow(actorId, d) {
  const m = api();
  if (!m) return false;
  try {
    if (m.get(d.creatureId, 'isDead')) return false;
    const loc = m.get(actorId, 'locationalData');
    if (!loc || !Array.isArray(loc.pos)) return false;
    const key = JSON.stringify([loc.pos, loc.cellOrWorldDesc]);
    if (key === d.lastLoc) return true;
    d.lastLoc = key;
    const current = m.get(d.creatureId, 'locationalData') || {};
    m.set(d.creatureId, 'locationalData', { pos: loc.pos, rot: current.rot || loc.rot, cellOrWorldDesc: loc.cellOrWorldDesc });
    return true;
  } catch {
    return false;
  }
}

function tick() {
  for (const [actorId, d] of [..._active.entries()]) {
    if (follow(actorId, d)) continue;
    endDisguise(actorId);
    try { commands.sendNotification(actorId, 'Your disguise ended (the creature is gone).'); } catch { /* actor gone */ }
  }
  stopTickIfIdle();
}

function startTick() {
  if (_timer) return;
  _timer = setInterval(tick, TICK_MS);
  if (typeof _timer.unref === 'function') _timer.unref();
}

function stopTickIfIdle() {
  if (_active.size || !_timer) return;
  clearInterval(_timer);
  _timer = null;
}

/** Removes the creature and shows the body again. Safe to call when not disguised. */
function endDisguise(actorId) {
  const d = _active.get(actorId);
  if (!d) return false;
  _active.delete(actorId);
  const m = api();
  if (m) {
    try { m.destroyActor(d.creatureId); } catch { /* already gone */ }
    try { m.set(actorId, PROPERTY, _hidden.has(actorId)); } catch { /* actor gone */ }
  }
  return true;
}

/**
 * Puts a creature disguise on a staff member, or takes it off.
 * @param {number} actorId who asks, and who is disguised (needs staff_disguise)
 * @param {string} [creature] name of the creature; empty or "off" ends the disguise
 * @returns {Promise<{ok: true, on: boolean, name?: string} | {ok: false, error: string}>}
 */
async function setDisguise(actorId, creature) {
  if (!admin().hasPermission(actorId, PERMISSION)) return { ok: false, error: 'Permission denied: the staff disguise needs staff rank.' };
  const me = commands.getActiveCharacterData(actorId);
  if (!me) return { ok: false, error: 'Your character is not loaded yet.' };

  const typed = normalize(creature);
  if (!typed || typed === 'off') {
    const name = nameFor(actorId);
    if (!endDisguise(actorId)) return { ok: false, error: 'You are not disguised. Usage: /sd <creature>, for example /sd wolf.' };
    stopTickIfIdle();
    await admin().auditLog(me.accountId, null, 'staff:disguiseOff', `role=${admin().getRole(actorId)} char=${me.characterId} was=${name}`);
    return { ok: true, on: false };
  }

  const found = await resolveCreature(typed);
  if (!found.ok) return found;
  const setupError = ensureInitialized();
  if (setupError) return { ok: false, error: `The disguise could not start (${setupError}). See the server log.` };
  const m = api();
  if (!m) return { ok: false, error: 'The server is not ready.' };
  const loc = m.get(actorId, 'locationalData');
  if (!loc || !Array.isArray(loc.pos)) return { ok: false, error: 'Could not read your position.' };

  // Changing creature: drop the old one first.
  endDisguise(actorId);
  let creatureId;
  try {
    const placed = m.place(found.baseId);
    creatureId = typeof placed === 'number' ? placed : (placed && placed.desc && typeof m.getIdFromDesc === 'function' ? m.getIdFromDesc(placed.desc) : null);
    if (!Number.isInteger(creatureId)) throw new Error('mp.place returned no form id');
    m.set(creatureId, 'locationalData', { pos: loc.pos, rot: loc.rot, cellOrWorldDesc: loc.cellOrWorldDesc });
  } catch (err) {
    console.error(`[staff-disguise] Could not place 0x${found.baseId.toString(16)}:`, err.message);
    if (Number.isInteger(creatureId)) { try { m.destroyActor(creatureId); } catch { /* ignore */ } }
    return { ok: false, error: 'Could not create the creature.' };
  }

  hookRemoval();
  _active.set(actorId, { characterId: me.characterId, creatureId, baseId: found.baseId, name: found.name, lastLoc: null });
  // Neither flag is worth losing the creature over, but a failure must be loud:
  // the usual cause is a server that was not fully restarted after an upload
  // (the reload guard keeps the old code and old properties running).
  const warnings = [];
  // The creature's flag carries who it stands in for, so every client can make it follow them.
  for (const [id, prop, label, value] of [[actorId, PROPERTY, 'hide flag', true], [creatureId, SHELL_PROPERTY, 'creature lock flag', actorId]]) {
    try {
      m.set(id, prop, value);
      if (m.get(id, prop) !== value) throw new Error('the value did not stick');
    } catch (err) {
      console.error(`[staff-disguise] Could not set the ${label} (${prop}):`, err.message);
      warnings.push(`the ${label} could not be set (${err.message}). Restart the server fully so ${prop} exists`);
    }
  }
  console.log(`[staff-disguise] ${actorId.toString(16)} is now ${found.name}: creature formId 0x${creatureId.toString(16)}, base 0x${found.baseId.toString(16)}`);
  startTick();
  await admin().auditLog(me.accountId, null, 'staff:disguiseOn',
    `role=${admin().getRole(actorId)} char=${me.characterId} as=${found.name} baseId=0x${found.baseId.toString(16)} formId=0x${creatureId.toString(16)}`);
  return { ok: true, on: true, name: found.name, warnings };
}

function commandDefs() {
  return [{
    name: ['/staffdisguise', '/sd'],
    description: '[Staff] Disguise yourself as a creature (wolf, brown bear...); /sd alone takes it off',
    usage: '/sd <creature>',
    handler: async (actorId, args) => {
      let r;
      try {
        r = await setDisguise(actorId, args);
      } catch (err) {
        console.error('[staff-disguise] /sd failed:', err.message);
        return commands.sendNotification(actorId, '[Staff] The disguise failed; see the server log.');
      }
      if (!r.ok) return commands.sendNotification(actorId, r.error);
      commands.sendNotification(actorId, r.on ? `You are disguised as ${r.name}. Use /sd to take it off.` : 'You took your disguise off.');
      for (const w of r.warnings || []) commands.sendNotification(actorId, `[Staff] Disguise warning: ${w}.`);
    }
  }];
}

function shutdown() {
  // The properties stay: the server cannot remove them, and making them twice fails.
  for (const actorId of [..._active.keys()]) endDisguise(actorId);
  for (const actorId of _hidden) { try { api().set(actorId, PROPERTY, false); } catch { /* actor gone */ } }
  _hidden.clear();
  _active.clear();
  stopTickIfIdle();
}

/** Test seam: replace the creature lookup, or pass null to restore it. */
function _setResolver(fn) { _resolver = fn; }

/** Test seam: forget that the properties were made. */
function _resetReady() { _ready = false; }

module.exports = { setHidden, isHidden, removeLeftovers, clearStale, ensureInitialized, PERMISSION, PROPERTY, SHELL_PROPERTY, TICK_MS, UPDATE_OWNER, UPDATE_NEIGHBOR, UPDATE_SHELL, DISGUISE_LOOP_SNIPPET, initialize, isDisguised, nameFor, resolveCreature, setDisguise, commandDefs, shutdown, _tick: tick, _setResolver, _resetReady };
