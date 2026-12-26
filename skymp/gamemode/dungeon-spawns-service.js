/**
 * dungeon-spawns-service.js — the dungeon enemies the server module leaves out
 *
 * SkyMP never loads vampires, named bosses, actors placed "initially disabled"
 * (woken by a quest or a trap) or people without a known hostile faction.
 * data/dungeon-spawns.json lists the ones that belong to their dungeon
 * (tools/places/build-dungeon-spawns.js). This service puts a copy of each at
 * its own spot when a player walks into the room:
 *
 *   - copies exist only while somebody is around: EMPTY_MS after the last
 *     player left a room they are taken away again, and none is ever kept over
 *     a restart, so there can be no duplicates;
 *   - a killed one stays dead as long as any other NPC (core/npc-respawn-delay,
 *     stretched by wildlife-service in a place cleared too often), also over a
 *     restart (dungeon_spawn_deaths, migration v78);
 *   - it comes back only when no player is close to its spot;
 *   - one the owner has since deleted or disabled in a plugin is not placed.
 */
'use strict';

const MODULE_ID = 'dungeon-spawns';
const PROPERTY = 'obDungeonSpawn';
const TICK_MS = 2000;
const EMPTY_MS = 10 * 60 * 1000;
/** Copies made per tick: each costs the server some milliseconds. */
const PER_TICK = 6;
/** Walking in, everything may appear at once for this long. */
const ARRIVAL_MS = 30 * 1000;
/** Later, only with no player this close. */
const CLEAR_DISTANCE = 3000;
const F_DELETED = 0x20;
const F_DISABLED = 0x800;

let _deps = null;
/** cell desc → its entries */
const _byCell = new Map();
/** cell desc → { since, last } of the players in it */
const _rooms = new Map();
/** ref → { id, dead } */
const _live = new Map();
/** actor id → entry */
const _entryOf = new Map();
/** ref → when it may come back (ms) */
const _deadUntil = new Map();
/** refs that can not be placed in this run */
const _skipped = new Set();
let _timer = null;
let _tableOk = true;

function deps() {
  return _deps || configure();
}

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: overrides.db || require('./database'),
    place: () => require('./npc-spawn-filter').dungeonSpawns().place,
    deathEvents: require('./core/death-events'),
    respawnSeconds: () => require('./core/npc-respawn-delay').respawnSeconds(),
    adjust: (id, killer, s) => require('./wildlife-service').adjustRespawn(id, killer, s),
    isTamed: (id) => require('./core/tamed-animals').isTamed(id),
    now: () => Date.now(),
    logger: console,
    ...overrides
  };
  return _deps;
}

function _get(id, prop) {
  try { return deps().mp().get(id, prop); } catch { return undefined; }
}

/** Still in the plugins as it was when the list was made? */
function _stillPlaced(entry) {
  const m = deps().mp();
  try {
    const r = m.lookupEspmRecordById(m.getIdFromDesc(entry.ref));
    if (!r || !r.record) return false;
    if (r.record.flags & F_DELETED) return false;
    return !(r.record.flags & F_DISABLED) || Boolean(entry.off);
  } catch { return false; }
}

function _destroy(id) {
  _entryOf.delete(id);
  try { deps().mp().destroyActor(id); } catch { /* already gone */ }
}

function _spawn(entry) {
  const m = deps().mp();
  let id = null;
  try {
    id = m.place(m.getIdFromDesc(entry.base)) >>> 0;
    m.set(id, PROPERTY, entry.ref);
    m.set(id, 'locationalData', { pos: entry.pos, rot: [0, 0, entry.angle || 0], cellOrWorldDesc: entry.cell });
    _live.set(entry.ref, { id, dead: false });
    _entryOf.set(id, entry);
    return true;
  } catch (err) {
    _skipped.add(entry.ref);
    if (id) _destroy(id);
    deps().logger.error(`[dungeon-spawns] ${entry.npc} (${entry.ref}) could not be placed: ${err.message}`);
    return false;
  }
}

function _clearRoom(cell) {
  for (const entry of _byCell.get(cell) || []) {
    const s = _live.get(entry.ref);
    if (!s) continue;
    _live.delete(entry.ref);
    // A tamed one is its owner's now; its spot fills again like after a death.
    if (deps().isTamed(s.id)) { _entryOf.delete(s.id); _markDead(entry, deps().respawnSeconds()); continue; }
    _destroy(s.id);
  }
}

function tick() {
  const now = deps().now();
  const online = _get(0, 'onlinePlayers');
  const spots = new Map();
  for (const p of Array.isArray(online) ? online : []) {
    const at = _get(p, 'locationalData');
    if (!at || !_byCell.has(at.cellOrWorldDesc)) continue;
    if (!spots.has(at.cellOrWorldDesc)) spots.set(at.cellOrWorldDesc, []);
    spots.get(at.cellOrWorldDesc).push(at.pos);
  }
  for (const cell of spots.keys()) {
    const room = _rooms.get(cell);
    if (room) room.last = now;
    else _rooms.set(cell, { since: now, last: now });
  }
  let budget = PER_TICK;
  for (const [cell, room] of _rooms) {
    const players = spots.get(cell);
    if (!players) {
      if (now - room.last >= EMPTY_MS) { _clearRoom(cell); _rooms.delete(cell); }
      continue;
    }
    for (const entry of _byCell.get(cell)) {
      if (!budget) break;
      if (_skipped.has(entry.ref)) continue;
      const s = _live.get(entry.ref);
      const until = _deadUntil.get(entry.ref) || 0;
      if (now < until || (s && !s.dead)) continue;
      const arriving = !s && now - room.since < ARRIVAL_MS;
      if (!arriving && players.some((p) => Math.hypot(p[0] - entry.pos[0], p[1] - entry.pos[1], p[2] - entry.pos[2]) < CLEAR_DISTANCE)) continue;
      if (!_stillPlaced(entry)) { _skipped.add(entry.ref); continue; }
      if (s) { _live.delete(entry.ref); _destroy(s.id); }
      if (until) _forgetDeath(entry.ref);
      _spawn(entry);
      budget--;
    }
  }
}

function _markDead(entry, seconds) {
  const until = deps().now() + seconds * 1000;
  _deadUntil.set(entry.ref, until);
  if (!_tableOk) return;
  deps().db.query('REPLACE INTO dungeon_spawn_deaths (ref, back_at) VALUES (?, ?)', [entry.ref, until])
    .catch((err) => deps().logger.error('[dungeon-spawns] a death was not saved:', err.message));
}

function _forgetDeath(ref) {
  _deadUntil.delete(ref);
  if (!_tableOk) return;
  deps().db.query('DELETE FROM dungeon_spawn_deaths WHERE ref = ?', [ref])
    .catch((err) => deps().logger.error('[dungeon-spawns] an old death was not removed:', err.message));
}

/** One of ours died: this service brings it back, not the engine's 25-second respawn. */
function onDeath(actorId, killerId) {
  const id = actorId >>> 0;
  const entry = _entryOf.get(id);
  if (!entry || deps().isTamed(id)) return undefined;
  let seconds = deps().respawnSeconds();
  try { seconds = deps().adjust(id, killerId, seconds) || seconds; } catch { /* the normal time */ }
  const s = _live.get(entry.ref);
  if (s) s.dead = true;
  _markDead(entry, seconds);
  return false;
}

/** Copies a crash left in the world. */
function removeLeftovers() {
  const m = deps().mp();
  if (!m || typeof m.getAllForms !== 'function') return 0;
  let ids = [];
  try { ids = Array.from(m.getAllForms(0xff) || []); } catch { ids = []; }
  let removed = 0;
  for (const raw of ids) {
    const id = raw >>> 0;
    if (!_get(id, PROPERTY) || deps().isTamed(id)) continue;
    _destroy(id);
    removed++;
  }
  return removed;
}

async function load() {
  const now = deps().now();
  try {
    await deps().db.query('DELETE FROM dungeon_spawn_deaths WHERE back_at <= ?', [now]);
    const rows = await deps().db.query('SELECT ref, back_at FROM dungeon_spawn_deaths');
    for (const r of rows || []) _deadUntil.set(String(r.ref), Number(r.back_at));
    _tableOk = true;
  } catch (err) {
    _tableOk = false;
    deps().logger.error('[dungeon-spawns] dungeon_spawn_deaths not readable (run migration v78); deaths are forgotten at a restart:', err.message);
  }
}

async function start(overrides) {
  if (overrides) configure(overrides);
  const m = deps().mp();
  if (!m || typeof m.place !== 'function') return;
  if (typeof m.makeProperty === 'function') {
    m.makeProperty(PROPERTY, { isVisibleByOwner: false, isVisibleByNeighbors: false, updateOwner: '', updateNeighbor: '' });
  }
  const list = deps().place();
  for (const entry of list) {
    if (!_byCell.has(entry.cell)) _byCell.set(entry.cell, []);
    _byCell.get(entry.cell).push(entry);
  }
  const removed = removeLeftovers();
  await load();
  deps().deathEvents.subscribe(MODULE_ID, onDeath);
  _timer = setInterval(() => { try { tick(); } catch (err) { deps().logger.error('[dungeon-spawns] tick failed:', err.message); } }, TICK_MS);
  if (_timer.unref) _timer.unref();
  deps().logger.log(`[dungeon-spawns] ${list.length} creatures in ${_byCell.size} rooms appear when players come${removed ? `; ${removed} left from before removed` : ''}.`);
}

function stop() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  if (_deps) _deps.deathEvents.unsubscribe(MODULE_ID);
  for (const cell of _rooms.keys()) _clearRoom(cell);
  for (const m of [_byCell, _rooms, _live, _entryOf, _deadUntil, _skipped]) m.clear();
  _deps = null;
  _tableOk = true;
}

/** Is this actor one of the copies? */
function isDungeonSpawn(actorId) {
  return _entryOf.has(actorId >>> 0);
}

module.exports = { configure, start, stop, tick, onDeath, isDungeonSpawn, PROPERTY, EMPTY_MS, CLEAR_DISTANCE };
