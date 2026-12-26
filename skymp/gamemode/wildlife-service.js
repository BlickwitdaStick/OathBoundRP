/**
 * wildlife-service.js — the world reacts to hunting (core/wildlife-ecology.js)
 *
 *   - Every creature or outlaw a player kills adds pressure to its zone.
 *   - Every minute, each online player adds a minute of presence to theirs.
 *   - When a world NPC dies, core/npc-respawn-delay.js asks here how much
 *     longer than normal it should stay dead in that zone. Wildlife comes
 *     back at the normal rate; a zone cleared twice within OVERHUNT_WINDOW_MS
 *     (a creature players killed, killed again after it came back) is
 *     over-hunted, and for OVERHUNT_WINDOW_MS after that its creatures take
 *     OVERHUNT_MULT times as long to come back. The pressure numbers below
 *     only feed the staff heat map.
 *   - The F8 panel's Wildlife tab shows the heat map (snapshot / resetZone /
 *     zoneLocation).
 *
 * A kill by a player's summon counts as theirs. When a creature was last killed
 * is kept on the creature (core/npc-respawn-delay.js), so a zone cleared twice
 * is noticed across a restart too.
 *
 * Stored in `wildlife_pressure` (migration v52) every 5 minutes and on
 * shutdown. Without the table it still works, it just forgets on restart.
 */

'use strict';

const eco = require('./core/wildlife-ecology');

const PRESENCE_EVERY_MS = 60 * 1000;
const SAVE_EVERY_MS = 5 * 60 * 1000;
const SERVER_MADE = 0xff000000;
const OVERHUNT_WINDOW_MS = 12 * 3600 * 1000;
const OVERHUNT_MULT = 3;
/** Row kind for an over-hunted zone: `at` is when it ends. */
const OVERHUNTED_KIND = 'overhunted';

/** actorId -> when players last killed it. */
const _lastKill = new Map();
/** zone key -> over-hunted until (ms). */
const _overhuntedUntil = new Map();

let _deps = null;
let _state = eco.createState();
let _dirty = false;
let _tableOk = true;
let _timers = [];
const _raceKind = new Map();
const _worldCache = new Map();
const _labelCache = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: overrides.mp !== undefined ? overrides.mp : (typeof mp !== 'undefined' ? mp : null),
    db: overrides.db || require('./database'),
    classifyActor: overrides.classifyActor || ((id) => require('./npc-spawn-filter').classifyActor(id)),
    lastDeath: overrides.lastDeath || ((id) => require('./core/npc-respawn-delay').lastDeath(id)),
    isTamed: overrides.isTamed || ((id) => require('./core/tamed-animals').isTamed(id)),
    logger: overrides.logger || console,
    now: overrides.now || (() => Date.now())
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

function _get(id, prop) {
  try { return deps().mp.get(id, prop); } catch { return undefined; }
}

function _lookup(formId) {
  const api = deps().mp;
  try { return api && typeof api.lookupEspmRecordById === 'function' ? api.lookupEspmRecordById(formId >>> 0) : null; } catch { return null; }
}

/** cellOrWorldDesc → { exterior, label } (worldspace or interior cell). */
function _place(desc) {
  if (_worldCache.has(desc)) return _worldCache.get(desc);
  let info = { exterior: true, label: null };
  try {
    const id = deps().mp.getIdFromDesc(desc);
    const r = _lookup(id);
    if (r && r.record) info = { exterior: r.record.type === 'WRLD', label: r.record.editorId || null };
  } catch { /* keep the default */ }
  _worldCache.set(desc, info);
  return info;
}

/** 'prey' | 'predator' | 'outlaw' | null for a world NPC. */
function kindOf(actorId) {
  let verdict = null;
  try { verdict = deps().classifyActor(actorId); } catch { verdict = null; }
  if (!verdict) return null;
  if (verdict.verdict === 'hostile') return 'outlaw';
  if (verdict.verdict !== 'creature' || !verdict.race) return null;
  if (!_raceKind.has(verdict.race)) {
    const r = _lookup(verdict.race);
    _raceKind.set(verdict.race, eco.kindOfRace(r && r.record ? r.record.editorId : ''));
  }
  return _raceKind.get(verdict.race);
}

/** The zone an actor stands in, with a label for the panel. */
function zoneOfActor(actorId) {
  const loc = _get(actorId, 'locationalData');
  if (!loc || !loc.cellOrWorldDesc) return null;
  const place = _place(String(loc.cellOrWorldDesc));
  const zone = eco.zoneOf(loc.cellOrWorldDesc, loc.pos, place.exterior);
  if (!zone) return null;
  return { zone, pos: loc.pos, label: _labelFor(zone, place) };
}

function _labelFor(zone, place) {
  if (_labelCache.has(zone.key)) return _labelCache.get(zone.key);
  const label = place.exterior ? `${place.label || zone.world} ${zone.gx}, ${zone.gy}` : (place.label || zone.key);
  _labelCache.set(zone.key, label);
  return label;
}

function _onlinePlayers() {
  const online = _get(0, 'onlinePlayers');
  return Array.isArray(online) ? online.filter(Number.isFinite) : [];
}

/** The player behind a kill: the killer, or the caster of a summoned one. */
function hunterOf(killerId) {
  if (!Number.isInteger(killerId) || killerId < SERVER_MADE || _onlinePlayers().includes(killerId)) return killerId;
  const summon = _get(killerId, 'obSummon');
  return summon && Number.isInteger(summon.owner) ? summon.owner >>> 0 : killerId;
}

function isPlayerKiller(id) {
  const killerId = hunterOf(id);
  return Number.isInteger(killerId) && killerId >= SERVER_MADE && _onlinePlayers().includes(killerId);
}

/**
 * A world NPC died. Counts the kill when a player made it, and returns how
 * much longer than normal it stays dead (1 = normal).
 */
function onNpcDeath(actorId, killerId) {
  if (deps().isTamed(actorId)) return 1;
  const kind = kindOf(actorId);
  if (!kind) return 1;
  const where = zoneOfActor(actorId);
  if (!where) return 1;
  const now = deps().now();
  if (isPlayerKiller(killerId)) {
    eco.recordKill(_state, where.zone, kind, now, { label: where.label, pos: where.pos });
    _dirty = true;
    let before = _lastKill.get(actorId);
    if (before === undefined) {
      const death = deps().lastDeath(actorId);
      if (death && death.hunted) before = death.at;
    }
    _lastKill.set(actorId, now);
    if (before !== undefined && now - before <= OVERHUNT_WINDOW_MS) {
      _overhuntedUntil.set(where.zone.key, now + OVERHUNT_WINDOW_MS);
    }
  }
  return isOverhunted(where.zone.key, now) ? OVERHUNT_MULT : 1;
}

function isOverhunted(key, now = deps().now()) {
  const until = _overhuntedUntil.get(key);
  if (until === undefined) return false;
  if (until <= now) {
    _overhuntedUntil.delete(key);
    return false;
  }
  return true;
}

/** Respawn delay for this death, from the normal one (npc-respawn-delay hook). */
function adjustRespawn(actorId, killerId, seconds) {
  const mult = onNpcDeath(actorId, killerId);
  return Math.round(seconds * mult);
}

function presenceTick() {
  const now = deps().now();
  for (const actorId of _onlinePlayers()) {
    const where = zoneOfActor(actorId);
    if (!where) continue;
    eco.recordPresence(_state, where.zone, PRESENCE_EVERY_MS / 3600000, now);
    _dirty = true;
  }
}

async function load() {
  try {
    const rows = await deps().db.query('SELECT zone_key, kind, value, at, world, gx, gy, label, pos FROM wildlife_pressure');
    _state = eco.fromRows(rows);
    for (const r of rows || []) {
      if (r.kind === OVERHUNTED_KIND && Number(r.at) > deps().now()) _overhuntedUntil.set(String(r.zone_key), Number(r.at));
    }
    _tableOk = true;
  } catch (err) {
    _tableOk = false;
    deps().logger.error('[wildlife] wildlife_pressure not readable (run migration v52); hunting pressure is kept in memory only:', err.message);
  }
}

async function save() {
  if (!_dirty || !_tableOk) return false;
  const rows = eco.toRows(_state, deps().now());
  for (const [key, until] of _overhuntedUntil) {
    if (until > deps().now()) rows.push({ zone_key: key, kind: OVERHUNTED_KIND, value: 1, at: until, world: null, gx: null, gy: null, label: null, pos: null });
  }
  _dirty = false;
  try {
    const db = deps().db;
    await db.query('DELETE FROM wildlife_pressure');
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      await db.query(
        `INSERT INTO wildlife_pressure (zone_key, kind, value, at, world, gx, gy, label, pos) VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
        chunk.flatMap((r) => [r.zone_key, r.kind, r.value, r.at, r.world, r.gx, r.gy, r.label, r.pos])
      );
    }
    return true;
  } catch (err) {
    _dirty = true;
    deps().logger.error('[wildlife] saving hunting pressure failed:', err.message);
    return false;
  }
}

/** The heat map for the panel. */
function snapshot() {
  const zones = eco.snapshot(_state, deps().now());
  return { zones, kinds: eco.KINDS, zoneSize: eco.ZONE_SIZE, stored: _tableOk, at: deps().now() };
}

/** Clears a zone (staff: "let it recover now"). */
function resetZone(key) {
  _overhuntedUntil.delete(String(key));
  if (!_state.has(String(key))) return { ok: false, message: 'That zone has no pressure to clear.' };
  const z = _state.get(String(key));
  _state.delete(String(key));
  _dirty = true;
  return { ok: true, message: `${z.label || key}: hunting pressure cleared, wildlife returns at the normal rate.` };
}

/** Where to go to see a zone: the last kill there. */
function zoneLocation(key) {
  const z = _state.get(String(key));
  if (!z || !Array.isArray(z.pos)) return null;
  const desc = z.world || String(key).replace(/^cell:/, '');
  return { cellOrWorldDesc: desc, pos: [z.pos[0], z.pos[1], z.pos[2] + 50] };
}

async function start(overrides = {}) {
  configure(overrides);
  await load();
  require('./core/npc-respawn-delay').setAdjuster(adjustRespawn);
  _timers.push(setInterval(() => { try { presenceTick(); } catch (err) { deps().logger.error('[wildlife] presence:', err.message); } }, PRESENCE_EVERY_MS));
  _timers.push(setInterval(() => { save(); }, SAVE_EVERY_MS));
  deps().logger.log(`[wildlife] Hunting pressure on: ${_state.size} zone(s) remembered.`);
}

async function stop() {
  for (const t of _timers) clearInterval(t);
  _timers = [];
  try { require('./core/npc-respawn-delay').setAdjuster(null); } catch { /* not loaded */ }
  await save();
}

function _resetForTest() {
  _deps = null;
  _state = eco.createState();
  _dirty = false;
  _tableOk = true;
  _raceKind.clear();
  _worldCache.clear();
  _labelCache.clear();
  _lastKill.clear();
  _overhuntedUntil.clear();
}

module.exports = {
  configure,
  start,
  stop,
  load,
  save,
  onNpcDeath,
  adjustRespawn,
  presenceTick,
  snapshot,
  resetZone,
  zoneLocation,
  kindOf,
  isPlayerKiller,
  isOverhunted,
  OVERHUNT_WINDOW_MS,
  OVERHUNT_MULT,
  _resetForTest,
  _depsForTest: () => deps()
};
