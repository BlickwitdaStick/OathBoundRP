'use strict';

/**
 * tutorial-service.js — the Hall of Order, where new characters begin
 *
 * A new character (characters.tutorial_done = 0, migration v69) is put in the
 * Hall of Order (Oathbound_Core.esp, data/tutorial-hall.json) the first time
 * it enters the world, and makes its look there. tutorial_started_at is set
 * then, once: from that point the character logs back in wherever it logged
 * out, like everyone else. Characters made before v69 never go there.
 *
 * The hall teaches the basics at an altar and six stations (E on them shows
 * the text; "Next" goes through all of them). Eleven portals round the dais
 * are the way out, one per place: the nine holds, Bruma and Raven Rock.
 * Walking into one (or E on it) asks to travel there. A place is open unless
 * staff closed it (Repairs tab, hold-repair-service.js isClosed); a closed
 * place's portal is closed: it is hidden in the game of every player in the
 * hall (the 'obTutorialPortals' property) and refuses travel.
 * Travelling marks the character done. A character in the hall found anywhere
 * else (staff moved them) is marked done too, so nobody is ever sent back.
 *
 * Falling off the platform puts the player back at the start of the hall.
 */

const MODULE_ID = 'tutorial';
const ACTIVATION_SUBSCRIBER = 'tutorial';
const PROPERTY = 'obTutorialPortals';
const TICK_MS = 1000;
/** A player who walked out of a portal's reach is asked again next time. */
const REARM_EXTRA = 120;
/** A portal's choice is only accepted this close to it. */
const TRAVEL_RANGE = 300;
const LIFT = 50;

/** The road in front of Whiterun Stables, where characters started before the hall (v65). */
const ARRIVAL_OVERRIDES = Object.freeze({
  whiterun: { name: 'Whiterun Stables', world: '3c:Skyrim.esm', pos: [18313, -10665, -4620], angleZ: 11 }
});

// The player's game: portals of closed places disabled, open ones enabled.
// Applied when the list changes and again every 10 s (a cell reload brings
// disabled references back).
const UPDATE_OWNER_SNIPPET = `
  var tpV = ctx.value;
  if (!tpV || !ctx.sp || !ctx.sp.Game) return;
  ctx.state.obTutPortals = ctx.state.obTutPortals || { seq: null, at: 0 };
  var tpSt = ctx.state.obTutPortals;
  var tpNow = Date.now();
  if (tpSt.seq === tpV.seq && tpNow - tpSt.at < 10000) return;
  if (!ctx.sp.Game.getPlayer()) return;
  tpSt.seq = tpV.seq;
  tpSt.at = tpNow;
  var tpOff = tpV.off || [];
  for (var tpI = 0; tpI < tpOff.length; tpI++) {
    try {
      var tpR = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(tpOff[tpI]));
      if (tpR && !tpR.isDisabled()) tpR.disableNoWait(false);
    } catch (e) {}
  }
  var tpOn = tpV.on || [];
  for (var tpJ = 0; tpJ < tpOn.length; tpJ++) {
    try {
      var tpR2 = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(tpOn[tpJ]));
      if (tpR2 && tpR2.isDisabled()) tpR2.enableNoWait(false);
    } catch (e) {}
  }
`;

const TOPICS = Object.freeze([
  {
    key: 'altar',
    name: 'Altar of Jyggalag',
    text: 'This hall belongs to Jyggalag, Prince of Order. Make your character here and read the stones around you. When you are ready, walk into a portal round his statue. Each one leads to one place and stays closed while that place is closed. You cannot come back.'
  },
  {
    key: 'skills',
    name: 'Skills and Tiers',
    text: 'Every skill starts at Novice and grows by doing it: fight to train combat, craft to train crafting. The tiers are Novice, Apprentice, Adept, Expert and Master. Three skills can be mastered, the rest stop at Adept. Press K for your skills, attributes and profession.'
  },
  {
    key: 'crafting',
    name: 'Crafting and Gear',
    text: 'Weapons and armor have a tier and a skill. You can wear and make gear up to your tier in that skill; your inventory shows it green when you can and red when you cannot. Novice gear is for everyone. Forges, smelters, tanning racks, looms and cooking pots all train their skill.'
  },
  {
    key: 'looting',
    name: 'Looting and Theft',
    text: 'Anything in a house, shop, farm or inn belongs to someone. You can take it, but it is theft and the people around you see it. Free items and plants can be gathered by anyone. Harvesting trains Farming or Alchemy.'
  },
  {
    key: 'holds',
    name: 'Holds and Parcels',
    text: 'Each hold is run by its Jarl and their people. Buildings are parcels owned by a hold, a town or a player, and a locked parcel only opens for its owner and members of high enough rank. Holdstones are where you join a hold and see its ranks. Holds need wood and stone to stay repaired.'
  },
  {
    key: 'roleplay',
    name: 'Roleplay',
    text: 'This is a heavy roleplay server: stay in character. Use /me and /do for actions, /ooc or /b for out of character, /whisper and /shout to change how far you are heard. Press T while looking at someone to introduce yourself. Nobody knows your name until you tell them.'
  },
  {
    key: 'voice',
    name: 'Voice and Keys',
    text: 'Hold V to talk; you are silent while it is released. F11 changes between whisper, normal and shout. Enter opens the chat. F1 opens your status menu, where every key can be changed.'
  }
]);

let _deps = null;
function deps() {
  if (_deps) return _deps;
  _deps = {
    db: { query: (...args) => require('./database').query(...args) },
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    hall: () => require('./data/tutorial-hall.json'),
    markers: () => require('./data/map-markers.json').markers,
    isClosed: (holdId) => require('./hold-repair-service').isClosed(holdId),
    activeActors: () => require('./commands').listActiveActorIds(),
    activeCharacter: (actorId) => require('./commands').getActiveCharacterData(actorId),
    notify: (actorId, text) => require('./commands').sendNotification(actorId, text),
    sendChoice: (actorId, payload) => require('./commands').sendChoice(actorId, payload),
    subscribe: (name, fn) => require('./core/activation-events').subscribe(name, fn),
    unsubscribe: (name) => require('./core/activation-events').unsubscribe(name),
    onCharacterRemoved: (fn) => {
      const commands = require('./commands');
      if (typeof commands.onCharacterRemoved === 'function') commands.onCharacterRemoved(fn);
    },
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (handle) => clearInterval(handle),
    now: () => Date.now(),
    logger: console
  };
  return _deps;
}

/** Tests swap the database, the SkyMP API and the rest here. */
function _setDeps(overrides) {
  _deps = { ...deps(), ...overrides };
}

let _ready = false;
let _timer = null;
let _subscribed = false;
let _propertyMade = false;
/** runtime form id -> { kind: 'portal', hold } | { kind: 'topic', index } */
const _targets = new Map();
/** hold -> runtime form id of its portal */
const _portalIds = new Map();
/** actorId -> characterId of characters seen in the hall and not done */
const _inHall = new Map();
/** actorId -> hold whose portal they were last asked at (cleared when they walk away) */
const _asked = new Map();
/** actorIds that have a choice of ours open (the cursor is theirs) */
const _focused = new Set();
/** actorId -> the closed list last sent to their game */
const _sentPortals = new Map();
let _portalSeq = 0;
let _lastClosedKey = null;

const lower = (s) => String(s || '').trim().toLowerCase();
function cellOf(loc) { return lower(loc && (loc.cellOrWorldDesc || loc.worldOrCellDesc)); }
function hallCell() { return lower(deps().hall().cell); }
function inHall(loc) { return Boolean(loc) && cellOf(loc) === hallCell(); }

// ── places ──────────────────────────────────────────────────────────────────

function portals() { return deps().hall().portals; }
function portalOf(holdId) { return portals().find((p) => p.hold === holdId) || null; }
function placeName(holdId) {
  const p = portalOf(holdId);
  return p ? p.name : String(holdId);
}

function arrivalOf(holdId) {
  if (ARRIVAL_OVERRIDES[holdId]) return ARRIVAL_OVERRIDES[holdId];
  const p = portalOf(holdId);
  return (p && deps().markers().find((m) => m.name === p.name)) || null;
}

function isOpen(holdId) {
  try { return !deps().isClosed(holdId) && Boolean(arrivalOf(holdId)); } catch { return false; }
}

/** Open places, west to east as their portals stand: [{ id, name }]. */
function openHolds() {
  return portals().filter((p) => isOpen(p.hold)).map((p) => ({ id: p.hold, name: p.name }));
}

// ── login ───────────────────────────────────────────────────────────────────

function hallLocation() {
  const h = deps().hall();
  return { cell_id: h.cell, pos_x: h.spawn.pos[0], pos_y: h.spawn.pos[1], pos_z: h.spawn.pos[2], angle_z: h.spawn.angleZ };
}

/**
 * The character about to enter the world, moved to the hall when it is new.
 * A character already sent there once is returned as it is; one that left
 * the hall without a portal is marked done.
 * @returns {Promise<object>} the character to place
 */
async function prepareLogin(character) {
  if (!_ready || !character || character.id == null) return character;
  // No column (migration v69 not run) counts as done.
  if (character.tutorial_done === undefined || character.tutorial_done === null || Number(character.tutorial_done) === 1) return character;
  if (character.tutorial_started_at) {
    if (lower(character.cell_id) !== hallCell()) await markDone(character.id, 'left the hall another way');
    return character;
  }
  const loc = hallLocation();
  try {
    await deps().db.query(
      'UPDATE characters SET tutorial_started_at = NOW(), cell_id = ?, pos_x = ?, pos_y = ?, pos_z = ?, angle_z = ? WHERE id = ? AND tutorial_started_at IS NULL',
      [loc.cell_id, loc.pos_x, loc.pos_y, loc.pos_z, loc.angle_z, character.id]
    );
  } catch (err) {
    deps().logger.error(`[tutorial] Could not send character ${character.id} to the hall:`, err.message);
    return character;
  }
  deps().logger.log(`[tutorial] Character ${character.id} starts in the Hall of Order`);
  return { ...character, ...loc, tutorial_started_at: new Date(deps().now()) };
}

async function markDone(characterId, why) {
  try {
    await deps().db.query('UPDATE characters SET tutorial_done = 1 WHERE id = ?', [characterId]);
    deps().logger.log(`[tutorial] Character ${characterId} is done with the hall (${why})`);
  } catch (err) {
    deps().logger.error(`[tutorial] Could not mark character ${characterId} done:`, err.message);
  }
}

// ── choices ─────────────────────────────────────────────────────────────────

function setFocus(actorId, focused) {
  const m = deps().mp();
  if (focused) _focused.add(actorId); else _focused.delete(actorId);
  if (!m) return;
  try {
    if (focused) m.set(actorId, 'browserVisible', true);
    m.set(actorId, 'browserFocused', Boolean(focused));
  } catch { /* the player left */ }
}

function showTopic(actorId, index) {
  const i = ((Number(index) || 0) % TOPICS.length + TOPICS.length) % TOPICS.length;
  const topic = TOPICS[i];
  const next = TOPICS[(i + 1) % TOPICS.length];
  deps().sendChoice(actorId, {
    title: topic.name,
    message: topic.text,
    acceptLabel: 'Got it',
    denyLabel: `Next: ${next.name}`,
    acceptEvent: 'tutorial:close',
    denyEvent: 'tutorial:topic',
    eventData: { index: (i + 1) % TOPICS.length }
  });
  setFocus(actorId, true);
  return true;
}

/** A portal's offer: travel to its place, or that it is closed. */
function showPortal(actorId, holdId) {
  const p = portalOf(holdId);
  if (!p) return false;
  if (!isOpen(holdId)) {
    deps().notify(actorId, `The portal to ${p.name} is closed. ${p.name} is not open yet.`);
    return false;
  }
  deps().sendChoice(actorId, {
    title: `Portal to ${p.name}`,
    message: `Travel to ${p.name}? You cannot come back to this hall.`,
    acceptLabel: 'Travel',
    denyLabel: 'Stay',
    acceptEvent: 'tutorial:travel',
    denyEvent: 'tutorial:close',
    eventData: { hold: p.hold }
  });
  setFocus(actorId, true);
  return true;
}

function locationOf(actorId) {
  const m = deps().mp();
  if (!m) return null;
  try { return m.get(actorId, 'locationalData'); } catch { return null; }
}

function nearPortal(loc, portal, range) {
  if (!loc || !loc.pos || !portal) return false;
  return Math.hypot(loc.pos[0] - portal.center[0], loc.pos[1] - portal.center[1]) <= range && Math.abs(loc.pos[2] - portal.center[2]) <= 400;
}

async function travel(actorId, holdId) {
  const c = deps().activeCharacter(actorId);
  const loc = locationOf(actorId);
  if (!c || !inHall(loc)) return false;
  const id = lower(holdId);
  const portal = portalOf(id);
  if (!portal) return false;
  if (!nearPortal(loc, portal, TRAVEL_RANGE)) {
    deps().notify(actorId, `Walk into the portal to ${portal.name} to travel.`);
    return false;
  }
  if (!isOpen(id)) {
    deps().notify(actorId, `The portal to ${portal.name} closed. ${portal.name} is not open now.`);
    return false;
  }
  const arrival = arrivalOf(id);
  await markDone(c.characterId, `travelled to ${id}`);
  _inHall.delete(actorId);
  _asked.delete(actorId);
  const m = deps().mp();
  try {
    m.set(actorId, 'locationalData', { cellOrWorldDesc: arrival.world, pos: [arrival.pos[0], arrival.pos[1], arrival.pos[2] + LIFT], rot: [0, 0, arrival.angleZ || 0] });
  } catch (err) {
    deps().logger.error(`[tutorial] Could not send ${actorId.toString(16)} to ${id}:`, err.message);
    return false;
  }
  deps().notify(actorId, `Welcome to ${portal.name}.`);
  return true;
}

/** Router handler for 'tutorial:*'. */
async function handleUiEvent(actorId, uiEvent) {
  if (!uiEvent || typeof uiEvent.type !== 'string' || !uiEvent.type.startsWith('tutorial:')) return false;
  const data = uiEvent.data && typeof uiEvent.data === 'object' ? uiEvent.data : {};
  switch (uiEvent.type) {
    case 'tutorial:close':
      setFocus(actorId, false);
      return true;
    case 'tutorial:topic':
      if (!inHall(locationOf(actorId))) { setFocus(actorId, false); return false; }
      return showTopic(actorId, data.index);
    case 'tutorial:travel':
      setFocus(actorId, false);
      return travel(actorId, data.hold);
    default:
      return false;
  }
}

// ── world ───────────────────────────────────────────────────────────────────

/** E on a portal, the altar or a station. */
function onActivate(targetId, casterId) {
  const t = _targets.get(targetId >>> 0);
  if (!t) return undefined;
  if (!inHall(locationOf(casterId))) return false;
  if (t.kind === 'portal') showPortal(casterId, t.hold);
  else showTopic(casterId, t.index);
  return false;
}

/** Tells a player's game which portals are closed, when that changed. */
function pushPortals(actorId, closedKey) {
  if (_sentPortals.get(actorId) === closedKey) return;
  const m = deps().mp();
  if (!m || !_propertyMade) return;
  const off = [];
  const on = [];
  for (const p of portals()) {
    const formId = _portalIds.get(p.hold);
    if (formId === undefined) continue;
    (isOpen(p.hold) ? on : off).push(formId);
  }
  try {
    m.set(actorId, PROPERTY, { seq: _portalSeq, off, on });
    _sentPortals.set(actorId, closedKey);
  } catch { /* the player left */ }
}

/** Portals by walking in, falls, closed portals, and characters that left the hall. */
function tick() {
  const h = deps().hall();
  const closedKey = portals().filter((p) => !isOpen(p.hold)).map((p) => p.hold).join(',');
  if (closedKey !== _lastClosedKey) { _lastClosedKey = closedKey; _portalSeq += 1; }
  for (const actorId of deps().activeActors()) {
    const loc = locationOf(actorId);
    if (!loc) continue;
    if (!inHall(loc)) {
      if (_inHall.has(actorId)) {
        const characterId = _inHall.get(actorId);
        _inHall.delete(actorId);
        _asked.delete(actorId);
        markDone(characterId, 'left the hall another way').catch(() => {});
      }
      continue;
    }
    const c = deps().activeCharacter(actorId);
    if (c && c.characterId != null && !_inHall.has(actorId)) _inHall.set(actorId, c.characterId);
    pushPortals(actorId, `${_portalSeq}:${closedKey}`);
    const m = deps().mp();
    if (loc.pos && loc.pos[2] < h.fallBelow) {
      try { m.set(actorId, 'locationalData', { cellOrWorldDesc: h.cell, pos: h.spawn.pos.slice(), rot: [0, 0, h.spawn.angleZ] }); } catch { /* left */ }
      continue;
    }
    const at = portals().find((p) => nearPortal(loc, p, p.radius));
    if (at) {
      if (_asked.get(actorId) !== at.hold) {
        _asked.set(actorId, at.hold);
        showPortal(actorId, at.hold);
      }
    } else if (_asked.has(actorId) && !nearPortal(loc, portalOf(_asked.get(actorId)), portalOf(_asked.get(actorId)).radius + REARM_EXTRA)) {
      _asked.delete(actorId);
    }
  }
}

/** Resolves the hall's cell and references on this server. */
function resolveHall() {
  const m = deps().mp();
  _targets.clear();
  _portalIds.clear();
  if (!m || typeof m.getIdFromDesc !== 'function') return false;
  const h = deps().hall();
  try {
    if (typeof m.lookupEspmRecordById === 'function') {
      const r = m.lookupEspmRecordById(m.getIdFromDesc(h.cell));
      const type = r && r.record ? r.record.type : null;
      if (type !== 'CELL') {
        deps().logger.error(`[tutorial] ${h.cell} is not a CELL on this server (got ${type || 'nothing'}): new characters start where they always did`);
        return false;
      }
    }
    for (const p of h.portals) {
      const formId = m.getIdFromDesc(p.ref) >>> 0;
      _portalIds.set(p.hold, formId);
      _targets.set(formId, { kind: 'portal', hold: p.hold });
    }
    _targets.set(m.getIdFromDesc(h.altar.ref) >>> 0, { kind: 'topic', index: 0 });
    h.stations.forEach((s) => {
      const index = TOPICS.findIndex((t) => t.key === s.key);
      if (index >= 0) _targets.set(m.getIdFromDesc(s.ref) >>> 0, { kind: 'topic', index });
    });
  } catch (err) {
    deps().logger.error('[tutorial] Could not find the Hall of Order:', err.message);
    _targets.clear();
    _portalIds.clear();
    return false;
  }
  return true;
}

function initialize() {
  _ready = resolveHall();
  if (!_ready) return false;
  const m = deps().mp();
  if (!_propertyMade && m && typeof m.makeProperty === 'function') {
    m.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
    _propertyMade = true;
  }
  if (!_subscribed) {
    deps().subscribe(ACTIVATION_SUBSCRIBER, onActivate);
    _subscribed = true;
    // actorIds are reused: forget a player who logged out.
    deps().onCharacterRemoved((actorId) => { _inHall.delete(actorId); _asked.delete(actorId); _focused.delete(actorId); _sentPortals.delete(actorId); });
  }
  if (!_timer) {
    _timer = deps().setInterval(() => {
      try { tick(); } catch (err) { deps().logger.error('[tutorial] tick failed:', err.message); }
    }, TICK_MS);
    if (_timer && typeof _timer.unref === 'function') _timer.unref();
  }
  const open = openHolds().map((o) => o.name);
  deps().logger.log(`[tutorial] Hall of Order ready (${deps().hall().cell}); open portals: ${open.length ? open.join(', ') : 'none, every place is closed'}`);
  return true;
}

function shutdown() {
  if (_timer) deps().clearInterval(_timer);
  _timer = null;
  if (_subscribed) { deps().unsubscribe(ACTIVATION_SUBSCRIBER); _subscribed = false; }
  _ready = false;
}

function isReady() { return _ready; }

function _resetForTest() {
  shutdown();
  _deps = null;
  _propertyMade = false;
  _targets.clear();
  _portalIds.clear();
  _inHall.clear();
  _asked.clear();
  _focused.clear();
  _sentPortals.clear();
  _lastClosedKey = null;
}

module.exports = {
  MODULE_ID,
  PROPERTY,
  TOPICS,
  UPDATE_OWNER_SNIPPET,
  initialize,
  shutdown,
  isReady,
  prepareLogin,
  openHolds,
  arrivalOf,
  showPortal,
  showTopic,
  travel,
  handleUiEvent,
  onActivate,
  tick,
  _setDeps,
  _resetForTest
};
