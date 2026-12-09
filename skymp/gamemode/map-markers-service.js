/**
 * map-markers-service.js — discovered map markers stay with the character
 *
 * SkyMP saves inventory, equipment and position, not which places a character
 * has found: after a relog the world map is blank again. This keeps them.
 *
 * Client: every few seconds (and right after a "location discovered"), the
 * nearest map marker is checked. One the player can fast travel to is
 * discovered; the first time per session it is reported to the server.
 * Server: stores it per character (character_map_markers, migration v54) and
 * at login sends the character's list back in the 'oathboundMapMarkers'
 * property; the client adds each one to the map again (fast travel allowed,
 * as a discovered marker is), and keeps doing so after every game load.
 */
'use strict';

const MODULE_ID = 'map-markers';
const PROPERTY = 'oathboundMapMarkers';
const EVENT_SOURCE = '_oathboundMapMarker';
const LOGIN_SWEEP_MS = 3000;
const MAX_PER_CHARACTER = 2000;

// Base object of every map marker reference (MapMarker STAT, Skyrim.esm).
const MAP_MARKER_BASE = 0x10;

// The map markers of the world (all plugins, read at boot) reach the client in
// the property; the event source walks them a slice at a time and reports the
// ones the player can now fast travel to. Map markers are persistent
// references, so they can be checked from anywhere (a search around the
// player only sees loaded cells and never found them).
const STORE = "((ctx.sp && ctx.sp.storage) ? ctx.sp.storage : globalThis)";

const SOURCE_SNIPPET = `
  ctx.state.obMarkers = ctx.state.obMarkers || { sent: {}, next: 0 };
  var obSt = ctx.state.obMarkers;
  var obScan = function (obCount) {
    var obStore = ${STORE};
    var obAll = obStore.oathboundMapMarkers;
    if (!obAll || !obAll.all || !obAll.all.length || !ctx.sp.Game.getPlayer()) return;
    for (var obN = 0; obN < obCount && obN < obAll.all.length; obN++) {
      var obId = obAll.all[obSt.next % obAll.all.length];
      obSt.next++;
      if (obSt.sent[obId] || obAll.known[obId]) continue;
      try {
        var obRef = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(obId));
        if (obRef && obRef.canFastTravelToMarker()) {
          obSt.sent[obId] = true;
          ctx.sendEvent({ kind: 'discovered', markerId: obId });
        }
      } catch (e) {}
    }
  };
  ctx.sp.on('locationDiscovery', function () { ctx.sp.Utility.wait(1).then(function () { obScan(100000); }); });
  var obLast = 0;
  ctx.sp.on('update', function () {
    var obNow = Date.now();
    if (obNow - obLast < 2000) return;
    obLast = obNow;
    obScan(60);
  });
`;

// Runs on every property update; re-adds the markers every few seconds so a
// game load (login, character switch) cannot leave the map blank.
const UPDATE_OWNER_SNIPPET = `
  var obV = ctx.value;
  if (!obV || !obV.ids || !ctx.sp || !ctx.sp.Game) return;
  ctx.state.obMapMarkers = ctx.state.obMapMarkers || { at: 0, sentAt: null };
  if (ctx.state.obMapMarkers.sentAt !== obV.sentAt) {
    ctx.state.obMapMarkers.sentAt = obV.sentAt;
    var obKnown = {};
    for (var obK = 0; obK < obV.ids.length; obK++) obKnown[obV.ids[obK]] = true;
    ${STORE}.oathboundMapMarkers = { all: obV.all || [], known: obKnown };
  }
  var obNow = Date.now();
  if (obNow - ctx.state.obMapMarkers.at < 5000) return;
  ctx.state.obMapMarkers.at = obNow;
  if (!ctx.sp.Game.getPlayer()) return;
  for (var obI = 0; obI < obV.ids.length; obI++) {
    try {
      var obRef = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(obV.ids[obI]));
      if (obRef && !obRef.canFastTravelToMarker()) obRef.addToMap(true);
    } catch (e) {}
  }
`;

let _deps = null;
let _sweep = null;
/** Global ids of every map marker in the loaded plugins. */
let _all = [];
/** actorId -> characterId whose list was sent */
const _sent = new Map();
/** characterId -> Set<marker desc> */
const _known = new Map();

function configure(overrides = {}) {
  _deps = {
    db: require('./database'),
    commands: require('./commands'),
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    findMarkers: (api) => require('./core/stone-refs').findRefsOfBase(api, new Set([MAP_MARKER_BASE])),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

async function knownOf(characterId) {
  if (_known.has(characterId)) return _known.get(characterId);
  const rows = await deps().db.query('SELECT marker_desc FROM character_map_markers WHERE character_id = ?', [characterId]);
  const set = new Set((rows || []).map((r) => r.marker_desc));
  _known.set(characterId, set);
  return set;
}

/** Sends the character's discovered markers to their client. */
async function pushMarkers(actorId, characterId) {
  const api = deps().mp();
  if (!api || typeof api.set !== 'function') return;
  const ids = [];
  for (const desc of await knownOf(characterId)) {
    let id = null;
    try { id = api.getIdFromDesc(desc); } catch { id = null; }
    if (id) ids.push(id >>> 0);
  }
  api.set(actorId, PROPERTY, { sentAt: Date.now(), ids, all: _all });
  _sent.set(actorId, characterId);
}

/** A client reported a marker it can fast travel to. */
async function onDiscovered(actorId, markerId) {
  const d = deps();
  const ch = d.commands.getActiveCharacterData(actorId);
  if (!ch || !ch.characterId) return false;
  const id = Number(markerId) >>> 0;
  if (!id || id >= 0xff000000) return false; // placed at runtime: not a map marker
  const api = d.mp();
  let desc = null;
  try { desc = api.getDescFromId(id); } catch { desc = null; }
  if (!desc) return false;
  const known = await knownOf(ch.characterId);
  if (known.has(desc)) return false;
  if (known.size >= MAX_PER_CHARACTER) return false;
  await d.db.query('INSERT IGNORE INTO character_map_markers (character_id, marker_desc) VALUES (?, ?)', [ch.characterId, desc]);
  known.add(desc);
  // The property list grows too, so the next load restores this one as well.
  await pushMarkers(actorId, ch.characterId);
  return true;
}

/** Sends the list to everyone who logged in (or switched character) since the last sweep. */
async function sweepLogins() {
  const { commands } = deps();
  const active = new Set(commands.listActiveActorIds());
  for (const actorId of [..._sent.keys()]) if (!active.has(actorId)) _sent.delete(actorId);
  for (const actorId of active) {
    const ch = commands.getActiveCharacterData(actorId);
    if (!ch || !ch.characterId || _sent.get(actorId) === ch.characterId) continue;
    _known.delete(ch.characterId); // fresh from the database at each login
    await pushMarkers(actorId, ch.characterId);
  }
}

function initialize(overrides = {}) {
  configure(overrides);
  const d = deps();
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
    api.makeEventSource(EVENT_SOURCE, SOURCE_SNIPPET);
    api[EVENT_SOURCE] = (actorId, payload) => {
      if (!payload || payload.kind !== 'discovered') return;
      onDiscovered(actorId, payload.markerId).catch((err) => d.logger.error('[map-markers] could not save a marker:', err.message));
    };
  }
  // Read in the background; players already in get the list on the next push.
  Promise.resolve()
    .then(() => d.findMarkers(api))
    .then((ids) => {
      _all = (ids || []).map((id) => id >>> 0);
      d.logger.log(`[map-markers] ${_all.length} map markers found in the plugins.`);
      _sent.clear(); // resend with the list
    })
    .catch((err) => d.logger.error('[map-markers] could not read the map markers from the plugins:', err.message));
  if (_sweep) clearInterval(_sweep);
  _sweep = setInterval(() => { sweepLogins().catch((err) => d.logger.error('[map-markers] login sweep failed:', err.message)); }, LOGIN_SWEEP_MS);
  if (_sweep.unref) _sweep.unref();
  d.logger.log('[map-markers] discovered map markers are saved per character.');
}

function shutdown() {
  if (_sweep) clearInterval(_sweep);
  _sweep = null;
  const api = deps().mp();
  if (api) api[EVENT_SOURCE] = () => {};
}

function _resetForTest() {
  if (_sweep) clearInterval(_sweep);
  _sweep = null;
  _sent.clear();
  _known.clear();
  _all = [];
  _deps = null;
}

module.exports = {
  MODULE_ID, PROPERTY, EVENT_SOURCE, SOURCE_SNIPPET, UPDATE_OWNER_SNIPPET,
  configure, initialize, shutdown, onDiscovered, pushMarkers, sweepLogins, _resetForTest
};
