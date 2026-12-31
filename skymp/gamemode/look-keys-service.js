/**
 * look-keys-service.js — keys that act on what you look at
 *
 * Replaces chat commands with keys shown next to the crosshair:
 *
 *   another player:  E  Trade        I  Introduce yourself   G  Group up
 *                    F  Actions (guards' Cuff, Fine, Jail...; only when the
 *                    interaction menu has something for this viewer)
 *                    (Introduce follows the player's keybind, look.introduce:
 *                    any key or mouse button; I by default)
 *   a door:          E  Open/close   G  Lock/unlock   F  Keys (parcel locks only)
 *   a container:     E  Open         G  Lock/unlock   F  Keys (parcel locks only)
 *                    G  Pick lock, on a lock that is shut for this player, with
 *                    a lockpick in the pack (lockpicking-service.js)
 *   fishing supplies: E  Fish, then Reel in while the line is out
 *                    (fishing-service.js)
 *   anything else E works on (a corpse, plant, item, book, furniture, ore
 *   vein, someone to talk to): its name and E Search / Harvest / Take / Read /
 *   Use / Mine / Talk. Skyrim does the E; the prompt only labels it.
 *
 * The client sends what is under the crosshair and which key was pressed;
 * the server decides everything (who the target is, range, parcel access)
 * and answers with the prompt the CEF draws (`window.handleLookKeys`).
 *
 * Doors and containers open with Skyrim's own E (holdstone-service still
 * blocks locked parcels); this service only labels it and adds G for whoever
 * may lock that lock and F (cut a key, fit a lock) for the parcel's keyholders.
 *
 * Groups (core/groups.js) also feed the compass: every second each grouped
 * player gets the members within COMPASS_RANGE, and the client draws a gold
 * diamond per member on the compass (`window.handleGroupCompass`).
 */

'use strict';

const commands = require('./commands');
const espm = require('./core/espm');
const rangeUtils = require('./core/range-utils');
const { createGroups } = require('./core/groups');

const MODULE_ID = 'look-keys';
const PROMPT_PROPERTY = 'lookKeys';
const COMPASS_PROPERTY = 'groupCompass';
const EVENT_SOURCE = '_lookKeysEvent';

/** DirectInput scan codes. Introduce is the player's look.introduce keybind (I = 23 by default). */
const KEY_CODES = Object.freeze({ E: 18, G: 34, H: 35, F: 33, INTRODUCE_DEFAULT: 23 });

/**
 * Game menus a key can open by itself (I inventory, T wait, J journal, M map,
 * ...). Pressing Introduce while looking at a player closes the one that
 * opened with it.
 */
const KEY_MENUS = Object.freeze(['InventoryMenu', 'Sleep/Wait Menu', 'Journal Menu', 'MapMenu', 'MagicMenu', 'StatsMenu', 'TweenMenu', 'FavoritesMenu']);
/** Players must stand this close (game units, ~4 m) to trade, introduce or group. */
const PLAYER_RANGE = 300;
/** ~100 m: group members farther than this are not on the compass. */
const COMPASS_RANGE = 7000;
const COMPASS_TICK_MS = 1000;

let _groups = createGroups();
let _deps = null;
let _timer = null;
let _unsubscribeRemoved = null;
let _active = false;

function configure(deps = {}) {
  _deps = {
    trade: deps.trade || require('./trade-service'),
    holdstones: deps.holdstones || null,
    isStaff: deps.isStaff || (() => false),
    /** (observerActorId, targetActorId) → what the observer sees, e.g. "(Jarl of Whiterun) Ingrid". */
    nameOf: deps.nameOf || null,
    /** (targetActorId) → scars the target shows, as sentences (soul-service.js). */
    scarsOf: deps.scarsOf || null,
    /** { count(actorId, targetId) -> Promise<number>, open(actorId, targetId) -> Promise } — the player interaction menu (law, records). */
    playerActions: deps.playerActions || null,
    /** Downed players and /rescue (death-service.js). */
    death: deps.death || null,
    /** Picking locks and picked locks (lockpicking-service.js, door-break-service.js). */
    locks: deps.locks || {
      pickLabel: (actorId, targetId) => require('./lockpicking-service').pickLabel(actorId, targetId),
      start: (actorId, targetId) => require('./lockpicking-service').start(actorId, targetId),
      isPicked: (targetId) => require('./door-break-service').isPicked(targetId),
      closePicked: (targetId) => require('./door-break-service').closePicked(targetId)
    },
    /** Animals beside the player (beast-tamer-service.js): { promptFor(actorId), press(actorId, key) }. */
    animals: deps.animals || {
      promptFor: (actorId) => require('./beast-tamer-service').promptNear(actorId),
      press: (actorId, key) => require('./beast-tamer-service').pressNear(actorId, key)
    },
    /** The line in the water (fishing-service.js): { promptFor(actorId, targetId), takesKey(actorId, key, targetId) }. */
    fishing: deps.fishing || {
      promptFor: (actorId, targetId) => require('./fishing-service').promptFor(actorId, targetId),
      takesKey: (actorId, key, targetId) => require('./fishing-service').takesKey(actorId, key, targetId)
    },
    logger: deps.logger || console
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

// ─────────────────────────────────────────────────────────────────────────────
// Client snippets
// ─────────────────────────────────────────────────────────────────────────────

/** The game's crosshair text (verb, name, value line), hidden while our prompt shows. */
const VANILLA_ROLLOVER = Object.freeze(['RolloverName_mc', 'RolloverInfo_mc', 'ActivateButton', 'RolloverGrayBar_mc']);

/** Event source: crosshair target + E/I/G/K presses while looking at something. */
const SOURCE_SNIPPET = `
  ctx.state.lookKeys = ctx.state.lookKeys || { target: 0, closeMenuUntil: 0 };
  var st = ctx.state.lookKeys;
  var menus = ['BarterMenu','Book Menu','Console','ContainerMenu','Crafting Menu','Dialogue Menu',
    'FavoritesMenu','GiftMenu','InventoryMenu','Journal Menu','Loading Menu','Lockpicking Menu',
    'MagicMenu','MapMenu','RaceSex Menu','Sleep/Wait Menu','StatsMenu','Training Menu','TweenMenu'];
  var blocked = function () {
    try { if (ctx.sp.Ui.isTextInputEnabled()) return true; } catch (e) {}
    for (var i = 0; i < menus.length; i++) { try { if (ctx.sp.Ui.isMenuOpen(menus[i])) return true; } catch (e) {} }
    try { var br = ctx.sp.browser; if (br && typeof br.isFocused === 'function' && br.isFocused()) return true; } catch (e) {}
    return false;
  };
  var npcKeyword = null;
  var describe = function (r) {
    // Name and whether a living actor talks: only shown, the server decides the rest.
    var out = { name: '', talks: false };
    try { out.name = String(r.getDisplayName() || '') || String((r.getBaseObject() && r.getBaseObject().getName()) || ''); } catch (e) {}
    try {
      var a = ctx.sp.Actor.from(r);
      if (a && !a.isDead()) {
        if (!npcKeyword) npcKeyword = ctx.sp.Keyword.getKeyword('ActorTypeNPC');
        out.talks = !!(npcKeyword && a.hasKeyword(npcKeyword));
      }
    } catch (e) {}
    return out;
  };
  var send = function (r) {
    var id = 0;
    try { id = r ? (ctx.getFormIdInServerFormat(r.getFormID()) || 0) : 0; } catch (e) { id = 0; }
    if (id === st.target) return;
    st.target = id;
    st.showing = false;
    var d = id ? describe(r) : { name: '', talks: false };
    ctx.sendEvent({ kind: 'target', targetFormId: id, name: d.name.slice(0, 60), talks: d.talks });
  };
  var current = function () {
    try { return ctx.sp.Game.getCurrentCrosshairRef() || null; } catch (e) { return null; }
  };
  // The server shows animals by where the player stands, so it has to know when a menu is open.
  var busy = function () {
    var b = blocked();
    if (b !== st.busy) { st.busy = b; ctx.sendEvent({ kind: 'busy', on: b }); }
    return b;
  };
  ctx.sp.once('update', function () { send(blocked() ? 0 : current()); });
  ctx.sp.on('crosshairRefChanged', function () { send(blocked() ? 0 : current()); });
  // Safety net: crosshair events can be lost around load doors and loading
  // screens, which left the keys dead until the next look change. A cheap
  // re-check 4 times a second (send() ignores an unchanged target).
  ctx.sp.on('update', function () {
    var now = Date.now();
    if (now - (st.lastPoll || 0) < 250) return;
    st.lastPoll = now;
    send(busy() ? 0 : current());
    // The game's own rollover text (name, info, activate button) is always
    // hidden: players only see our prompt. Set again here in case the HUD
    // redraws it.
    var parts = ${JSON.stringify(VANILLA_ROLLOVER)};
    for (var vi = 0; vi < parts.length; vi++) {
      try { ctx.sp.Ui.setBool('HUD Menu', '_root.HUDMovieBaseInstance.' + parts[vi] + '._visible', false); } catch (e) {}
    }
  });
  var keyMenus = ${JSON.stringify(KEY_MENUS)};
  var introCode = function () {
    try {
      var b = ctx.sp.storage && ctx.sp.storage.oathboundBindings;
      if (b && Object.prototype.hasOwnProperty.call(b, 'look.introduce')) return b['look.introduce'];
    } catch (e) {}
    return ${KEY_CODES.INTRODUCE_DEFAULT};
  };
  ctx.sp.on('menuOpen', function (e) {
    // The Introduce key may also be a game key (T waits, I opens the
    // inventory); while looking at a player it means Introduce only.
    if (e && keyMenus.indexOf(e.name) !== -1 && Date.now() < st.closeMenuUntil) {
      st.closeMenuUntil = 0;
      try { ctx.sp.Input.tapKey(1); } catch (err) {}
      return;
    }
    send(0);
  });
  ctx.sp.on('menuClose', function () { ctx.sp.once('update', function () { send(blocked() ? 0 : current()); }); });
  ctx.sp.on('buttonEvent', function (e) {
    if (!e || !e.isDown) return;
    var code = e.device === 0 ? e.code : e.device === 1 ? 256 + e.code : -1;
    if (code < 0) return;
    var key = code === introCode() ? 'I'
      : e.device !== 0 ? null
      : code === ${KEY_CODES.E} ? 'E' : code === ${KEY_CODES.G} ? 'G' : code === ${KEY_CODES.H} ? 'H' : code === ${KEY_CODES.F} ? 'F' : null;
    if (!key) return;
    // Nothing under the crosshair: the key may be for an animal beside the player.
    if (!st.target && key !== 'E' && key !== 'G' && key !== 'H') return;
    if (key === 'I' && st.isPlayer) st.closeMenuUntil = Date.now() + 1500;
    if (blocked() && key !== 'I') return;
    ctx.sendEvent({ kind: 'key', key: key, targetFormId: st.target });
  });
`;

/** Prompt property: hands the server's prompt to the CEF, once per change. */
const PROMPT_UPDATE_OWNER = `
  ctx.state.lookKeysSentAt = ctx.state.lookKeysSentAt || null;
  if (ctx.value && ctx.value.sentAt !== ctx.state.lookKeysSentAt) {
    ctx.state.lookKeysSentAt = ctx.value.sentAt;
    if (ctx.state.lookKeys) {
      ctx.state.lookKeys.isPlayer = ctx.value.kind === 'player';
      ctx.state.lookKeys.showing = Array.isArray(ctx.value.keys) && ctx.value.keys.length > 0;
    }
    if (ctx.sp && ctx.sp.browser && ctx.sp.browser.executeJavaScript) {
      ctx.sp.browser.executeJavaScript('window.handleLookKeys && window.handleLookKeys(' + JSON.stringify(ctx.value) + ')');
    }
  }
`;

/**
 * Compass property: the server sends member positions about once a second;
 * here, ~10 times a second, each member becomes a bearing relative to where
 * the player faces (Skyrim angleZ: 0 = north/+Y, clockwise, degrees).
 */
const COMPASS_UPDATE_OWNER = `
  var cs = ctx.state.groupCompass = ctx.state.groupCompass || { at: 0, empty: true };
  var now = Date.now();
  if (now - cs.at < 100) return;
  cs.at = now;
  var br = ctx.sp && ctx.sp.browser;
  if (!br || !br.executeJavaScript) return;
  var list = (ctx.value && ctx.value.members) || [];
  if (!list.length) {
    if (!cs.empty) { cs.empty = true; br.executeJavaScript('window.handleGroupCompass && window.handleGroupCompass([])'); }
    return;
  }
  var pl = ctx.sp.Game.getPlayer();
  if (!pl) return;
  var px = pl.getPositionX(), py = pl.getPositionY();
  var heading = pl.getAngleZ();
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    var dx = m.x - px, dy = m.y - py;
    var bearing = Math.atan2(dx, dy) * 180 / Math.PI;
    var rel = bearing - heading;
    while (rel > 180) rel -= 360;
    while (rel < -180) rel += 360;
    out.push({ name: m.name, rel: Math.round(rel * 10) / 10, dist: Math.round(Math.sqrt(dx * dx + dy * dy)) });
  }
  cs.empty = false;
  br.executeJavaScript('window.handleGroupCompass && window.handleGroupCompass(' + JSON.stringify(out) + ')');
`;

// ─────────────────────────────────────────────────────────────────────────────
// Targets
// ─────────────────────────────────────────────────────────────────────────────

function _baseType(targetId) {
  if (typeof mp === 'undefined') return null;
  try {
    const baseDesc = mp.get(targetId, 'baseDesc');
    if (!baseDesc) return null;
    return espm.lookup(mp.getIdFromDesc(baseDesc)).type || null;
  } catch (_) {
    return null;
  }
}

function _actor(actorId) {
  const ch = commands.getActiveCharacterData(actorId);
  return { actorId, characterId: ch ? ch.characterId : null, isStaff: Boolean(deps().isStaff(actorId)) };
}

/** The parcel lock on a door/container, and what `actorId` may do with it. */
function lockAccess(actorId, targetId) {
  const hs = deps().holdstones;
  if (!hs || typeof hs.getIndex !== 'function') return null;
  const index = hs.getIndex();
  const object = index && index.objectsById && index.objectsById.get(targetId);
  if (!object || !object.locks) return null;
  const parcel = index.parcels.get(object.parcelId);
  if (!parcel) return null;
  const parcelLocks = require('./core/parcel-locks');
  const actor = {
    ..._actor(actorId),
    hasKey: (keyFormId) => (typeof hs.carries === 'function' ? hs.carries(actorId, keyFormId) : false)
  };
  return {
    object,
    parcel,
    sign: parcelLocks.signOf(index, object),
    access: parcelLocks.canLockObject(index, object, actor),
    keys: parcelLocks.canKeyObject(index, object, actor)
  };
}

/** The prompt for `actorId` looking at `targetId`, or null for nothing. */
function promptFor(actorId, targetId, info = null) {
  if (!targetId || targetId === actorId) return null;

  if (commands.getActiveCharacterData(targetId)) {
    const grouped = _groups.sameGroup(actorId, targetId);
    const invitedMe = _groups.hasInvite(actorId, targetId);
    let name = null;
    try { name = deps().nameOf ? deps().nameOf(actorId, targetId) : null; } catch (_) { name = null; }
    let scars = [];
    try { scars = deps().scarsOf ? deps().scarsOf(targetId) || [] : []; } catch (_) { scars = []; }
    const downed = isDowned(targetId);
    return {
      kind: 'player',
      targetId,
      name,
      scars,
      keys: [
        ...(downed ? [{ key: 'H', label: 'Help up' }] : []),
        { key: 'E', label: 'Trade' },
        { key: 'I', action: 'look.introduce', label: 'Introduce yourself' },
        { key: 'G', label: grouped ? 'In your group' : invitedMe ? 'Join group' : 'Group up' },
        ...(_actionCount.get(`${actorId}:${targetId}`) > 0 ? [{ key: 'F', label: 'Actions' }] : [])
      ]
    };
  }

  const type = _baseType(targetId);
  if (type === 'DOOR' || type === 'CONT') {
    const lock = lockAccess(actorId, targetId);
    const pick = lock && lock.access ? null : _pickLabel(actorId, targetId);
    if (type === 'CONT' && !lock && !pick) {
      const name = info && typeof info.name === 'string' ? info.name.trim().slice(0, 60) : '';
      return name ? { kind: 'use', targetId, name, keys: [{ key: 'E', label: 'Open' }] } : { kind: 'use', targetId, keys: [{ key: 'E', label: 'Open' }] };
    }
    const keys = [{ key: 'E', label: type === 'DOOR' ? 'Open / close' : 'Open' }];
    if (lock && lock.access) keys.push({ key: 'G', label: lock.object.locked && !deps().locks.isPicked(targetId) ? 'Unlock' : 'Lock' });
    if (pick) keys.push({ key: 'G', label: pick });
    if (lock && lock.keys) keys.push({ key: 'F', label: 'Keys' });
    const sign = type === 'DOOR' && lock ? lock.sign : null;
    return sign ? { kind: 'lock', targetId, name: sign, keys } : { kind: 'lock', targetId, keys };
  }

  return usePrompt(targetId, type, info);
}

function _pickLabel(actorId, targetId) {
  try { return deps().locks.pickLabel(actorId, targetId); } catch (err) {
    deps().logger.error('[look-keys] lock check failed:', err.message);
    return null;
  }
}

/** Base types picked up with E. */
const TAKE_TYPES = new Set(['MISC', 'WEAP', 'ARMO', 'AMMO', 'ALCH', 'INGR', 'SCRL', 'SLGM', 'KEYM']);

function deathService() { return deps().death || require('./death-service'); }

/** A player lying downed, whom H helps up. */
function isDowned(targetId) {
  try {
    const c = commands.getActiveCharacterData(targetId);
    return Boolean(c && deathService().isDowned(c.characterId));
  } catch (_) {
    return false;
  }
}

/** E as Skyrim itself does it: the prompt only labels it. */
function eLabel(targetId, type, info) {
  if (type === 'NPC_') {
    let dead = false;
    try { dead = typeof mp !== 'undefined' && Boolean(mp.get(targetId, 'isDead')); } catch (_) { dead = false; }
    if (dead) return 'Search';
    return info && info.talks ? 'Talk' : null;
  }
  if (type === 'FLOR' || type === 'TREE') return 'Harvest';
  if (type === 'BOOK') return require('./book-reading-service').isReadable(targetId) ? 'Read' : 'Take';
  if (TAKE_TYPES.has(type)) return 'Take';
  if (type === 'FURN') return require('./furniture-service').labelFor(targetId) || 'Use';
  if (type === 'ACTI') {
    let editorId = '';
    try {
      const baseDesc = mp.get(targetId, 'baseDesc');
      editorId = String(espm.lookup(mp.getIdFromDesc(baseDesc)).editorId || '');
    } catch (_) { editorId = ''; }
    if (/FishingFurniture/i.test(editorId)) return 'Fish';
    return /^Mine|OreVein|Vein$/i.test(editorId) ? 'Mine' : 'Use';
  }
  return null;
}

/** Corpses, plants, items, furniture, activators: the name and E. */
function usePrompt(targetId, type, info) {
  if (!type) return null;
  try {
    if (require('./core/physical-anchor-registry').has(targetId)) return null; // interaction-prompt's
  } catch (_) { /* registry missing in tests */ }
  const label = eLabel(targetId, type, info);
  if (!label) return null;
  const name = info && typeof info.name === 'string' ? info.name.trim().slice(0, 60) : '';
  return name
    ? { kind: 'use', targetId, name, keys: [{ key: 'E', label }] }
    : { kind: 'use', targetId, keys: [{ key: 'E', label }] };
}

// ─────────────────────────────────────────────────────────────────────────────
// Actions
// ─────────────────────────────────────────────────────────────────────────────

function say(actorId, message) {
  commands.sendNotification(actorId, message);
}

function nameFor(observerId, actorId) {
  try { return commands.getDisplayNameForObserver(actorId, observerId) || 'someone'; } catch (_) { return 'someone'; }
}

async function pressPlayerKey(actorId, targetId, key) {
  // The menu checks each action's own range.
  if (key === 'F') {
    const pa = deps().playerActions;
    if (pa && typeof pa.open === 'function') await pa.open(actorId, targetId);
    return;
  }

  const range = rangeUtils.assertRange(actorId, targetId, PLAYER_RANGE);
  if (!range.ok) return say(actorId, 'Get closer first.');

  if (key === 'E') {
    const trade = deps().trade;
    const s = trade._sessionOf ? trade._sessionOf(actorId) : null;
    if (s && s.state === trade.STATES.REQUESTED && s.b.actorId === actorId && s.a.actorId === targetId) {
      return trade.acceptTrade(actorId);
    }
    return trade.requestTrade(actorId, targetId);
  }

  if (key === 'H') {
    return deathService().rescueTarget(actorId, targetId);
  }

  if (key === 'I') {
    return commands.handleIntroduceCommand(actorId, `0x${targetId.toString(16)}`);
  }

  if (key === 'G') {
    const r = _groups.pressGroup(actorId, targetId);
    if (r.result === 'already') return say(actorId, `You are already in a group with ${nameFor(actorId, targetId)}. /group leave to leave.`);
    if (r.result === 'full') return say(actorId, 'That group is full.');
    if (r.result === 'invited') {
      say(actorId, `You asked ${nameFor(actorId, targetId)} to group up.`);
      say(targetId, `${nameFor(targetId, actorId)} wants to group up. Look at them and press G to join.`);
      return;
    }
    say(actorId, `You joined ${nameFor(actorId, targetId)}'s group.`);
    for (const m of r.members) if (m !== actorId) say(m, `${nameFor(m, actorId)} joined your group.`);
    pushCompassNow();
  }
}

async function pressLockKey(actorId, targetId, key) {
  const lock = lockAccess(actorId, targetId);
  if (key === 'G' && !(lock && lock.access)) return deps().locks.start(actorId, targetId);
  if (!lock) return;
  if (key === 'F') {
    if (lock.keys) deps().holdstones.openKeyMenu(actorId, targetId);
    return;
  }
  if (key !== 'G') return;
  // Picked by someone: the keyholder's G locks it again.
  if (lock.object.locked && deps().locks.closePicked(targetId)) {
    say(actorId, 'Locked.');
    publishPrompt(actorId, targetId);
    return;
  }
  const result = await deps().holdstones.setObjectLocked(lock.object.objectId, !lock.object.locked);
  say(actorId, result && result.message ? result.message : 'Done.');
  publishPrompt(actorId, targetId);
}

async function handleKey(actorId, key, rawTarget) {
  const targetId = Number(rawTarget) >>> 0;
  if (!['E', 'I', 'G', 'H', 'F'].includes(key)) return;
  if (deps().fishing.takesKey(actorId, key, targetId)) return;
  const prompt = promptFor(actorId, targetId, _lastInfo.get(actorId) || null);
  if (!prompt) { if (!_menuOpen.has(actorId)) deps().animals.press(actorId, key); return; }
  // Introduce arrives as 'I' whatever key it is bound to; the prompt shows
  // it under its action.
  if (!prompt || !prompt.keys.some((k) => k.key === key || (key === 'I' && k.action === 'look.introduce'))) return;
  if (prompt.kind === 'use') return; // Skyrim's own E
  if (prompt.kind === 'player') await pressPlayerKey(actorId, targetId, key);
  else await pressLockKey(actorId, targetId, key);
  if (prompt.kind === 'player') publishPrompt(actorId, targetId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Publishing
// ─────────────────────────────────────────────────────────────────────────────

const _lastTarget = new Map();
/** "actorId:targetId" -> how many player actions (Cuff, Fine...) the menu has for them. */
const _actionCount = new Map();
/** actorId -> { name, talks } the client sent with its last target. */
const _lastInfo = new Map();

/** What `actorId` last had under the crosshair (0 = nothing). */
function lookingAt(actorId) {
  return _lastTarget.get(actorId) || 0;
}

/** Players with a menu or the chat open. */
const _menuOpen = new Set();
/** The animal beside the player, when nothing they look at has keys of its own. */
function animalPrompt(actorId) {
  if (_menuOpen.has(actorId)) return null;
  try { return deps().animals.promptFor(actorId); } catch (err) { deps().logger.error('[look-keys] animals:', err.message); return null; }
}
/** What stands beside them changed: draws the prompt again. */
function refresh(actorId) { publishPrompt(actorId, lookingAt(actorId)); }

function publishPrompt(actorId, targetId, info) {
  if (info !== undefined) _lastInfo.set(actorId, info);
  else if (_lastTarget.get(actorId) !== (targetId || 0)) _lastInfo.delete(actorId);
  _lastTarget.set(actorId, targetId || 0);
  const prompt = deps().fishing.promptFor(actorId, targetId || 0)
    || promptFor(actorId, targetId, _lastInfo.get(actorId) || null) || animalPrompt(actorId) || { kind: null, keys: [] };
  if (typeof mp === 'undefined') return prompt;
  try { mp.set(actorId, PROMPT_PROPERTY, { ...prompt, sentAt: Date.now() }); } catch (_) {}
  if (prompt.kind === 'player') refreshActionCount(actorId, targetId);
  return prompt;
}

/** Looks up (async) whether the player menu has actions for this pair and redraws the prompt if that changed. */
function refreshActionCount(actorId, targetId) {
  const pa = deps().playerActions;
  if (!pa || typeof pa.count !== 'function') return;
  const k = `${actorId}:${targetId}`;
  Promise.resolve(pa.count(actorId, targetId)).then((n) => {
    const before = _actionCount.get(k) || 0;
    const now = Number(n) || 0;
    if (now) _actionCount.set(k, now); else _actionCount.delete(k);
    if ((before > 0) !== (now > 0) && _lastTarget.get(actorId) === targetId) {
      const prompt = promptFor(actorId, targetId, _lastInfo.get(actorId) || null) || { kind: null, keys: [] };
      try { mp.set(actorId, PROMPT_PROPERTY, { ...prompt, sentAt: Date.now() }); } catch (_) {}
    }
  }).catch(() => {});
}

function compassFor(actorId) {
  const members = _groups.membersOf(actorId).filter((m) => m !== actorId);
  const out = [];
  for (const m of members) {
    const d = rangeUtils.distanceBetween(actorId, m);
    if (d === null || d > COMPASS_RANGE) continue;
    const pos = rangeUtils.getPos(rangeUtils.getLoc(m));
    if (!pos) continue;
    out.push({ name: nameFor(actorId, m), x: Math.round(pos[0]), y: Math.round(pos[1]) });
  }
  return out;
}

const _lastCompass = new Map();

function pushCompassNow() {
  if (typeof mp === 'undefined') return;
  const grouped = new Set(_groups.allGrouped());
  for (const actorId of new Set([...grouped, ..._lastCompass.keys()])) {
    const members = grouped.has(actorId) ? compassFor(actorId) : [];
    const key = JSON.stringify(members);
    if (_lastCompass.get(actorId) === key) continue;
    _lastCompass.set(actorId, key);
    if (!members.length && !grouped.has(actorId)) _lastCompass.delete(actorId);
    try { mp.set(actorId, COMPASS_PROPERTY, { members }); } catch (_) {}
  }
}

function leaveGroup(actorId) {
  const rest = _groups.leave(actorId);
  for (const m of rest) say(m, `${nameFor(m, actorId)} left your group.`);
  pushCompassNow();
  return rest;
}

function commandDefs() {
  return [{
    name: '/group',
    description: 'Your group: /group lists members, /group leave leaves it. Invite by looking at someone and pressing G.',
    usage: '/group [leave]',
    handler: (actorId, args) => {
      if (String(args || '').trim().toLowerCase() === 'leave') {
        if (!_groups.membersOf(actorId).length) return say(actorId, 'You are not in a group.');
        leaveGroup(actorId);
        return say(actorId, 'You left your group.');
      }
      const members = _groups.membersOf(actorId).filter((m) => m !== actorId);
      if (!members.length) return say(actorId, 'You are not in a group. Look at someone and press G to group up.');
      say(actorId, `Your group: ${members.map((m) => nameFor(actorId, m)).join(', ')}.`);
    }
  }];
}

// ─────────────────────────────────────────────────────────────────────────────
// Lifecycle
// ─────────────────────────────────────────────────────────────────────────────

function initialize() {
  if (typeof mp === 'undefined') return;
  mp.makeProperty(PROMPT_PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: PROMPT_UPDATE_OWNER, updateNeighbor: '' });
  mp.makeProperty(COMPASS_PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: COMPASS_UPDATE_OWNER, updateNeighbor: '' });
  mp.makeEventSource(EVENT_SOURCE, SOURCE_SNIPPET);
  mp[EVENT_SOURCE] = (actorId, payload) => {
    if (!payload || typeof payload !== 'object') return;
    if (payload.kind === 'target') {
      const info = { name: typeof payload.name === 'string' ? payload.name.slice(0, 60) : '', talks: payload.talks === true };
      publishPrompt(actorId, Number(payload.targetFormId) >>> 0, info);
      return;
    }
    if (payload.kind === 'busy') {
      if (payload.on === true) _menuOpen.add(actorId); else _menuOpen.delete(actorId);
      refresh(actorId);
      return;
    }
    if (payload.kind === 'key') {
      handleKey(actorId, payload.key, payload.targetFormId).catch((err) => deps().logger.error('[look-keys] key failed:', err.message));
    }
  };
  if (typeof commands.onCharacterRemoved === 'function') {
    _unsubscribeRemoved = commands.onCharacterRemoved((actorId) => {
      const rest = _groups.forget(actorId);
      for (const m of rest) say(m, 'A member of your group left.');
      _lastTarget.delete(actorId);
      _menuOpen.delete(actorId);
      _lastInfo.delete(actorId);
      for (const k of [..._actionCount.keys()]) if (k.startsWith(`${actorId}:`)) _actionCount.delete(k);
      _lastCompass.delete(actorId);
    });
  }
  _timer = setInterval(() => { try { pushCompassNow(); } catch (err) { deps().logger.error('[look-keys] compass:', err.message); } }, COMPASS_TICK_MS);
  if (_timer.unref) _timer.unref();
  _active = true;
  deps().logger.log('[look-keys] E/I/G on players, E/G/K on doors and parcel containers, E on corpses, plants, items and furniture, group compass active.');
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _active = false;
  if (_unsubscribeRemoved) _unsubscribeRemoved();
  _unsubscribeRemoved = null;
  if (typeof mp !== 'undefined') mp[EVENT_SOURCE] = () => {};
}

/** True while this module runs: interaction-prompt then leaves players to it. */
function isActive() { return _active; }
function setActive(v) { _active = Boolean(v); }

function _resetForTest() {
  _groups = createGroups();
  _lastTarget.clear();
  _lastInfo.clear();
  _actionCount.clear();
  _lastCompass.clear();
}

module.exports = {
  MODULE_ID, PROMPT_PROPERTY, COMPASS_PROPERTY, EVENT_SOURCE, KEY_CODES, PLAYER_RANGE, COMPASS_RANGE,
  SOURCE_SNIPPET, PROMPT_UPDATE_OWNER, COMPASS_UPDATE_OWNER,
  lookingAt,
  configure, promptFor, lockAccess, handleKey, publishPrompt, refresh, compassFor, pushCompassNow, leaveGroup,
  commandDefs, initialize, shutdown, isActive, setActive,
  get groups() { return _groups; },
  _resetForTest
};
