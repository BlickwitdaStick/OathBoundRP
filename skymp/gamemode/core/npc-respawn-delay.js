/**
 * core/npc-respawn-delay.js — creatures and NPCs stay dead for hours, not seconds
 *
 * SkyMP respawns a dead actor after its `spawnDelay` (MpChangeForm, default
 * 25 s). The timer starts right after `mp.onDeath` runs (DeathEvent
 * OnFireSuccess -> RespawnWithDelay reads the delay then), so setting it from
 * a death subscriber applies to that very death. The value is saved with the
 * actor's change form, so it survives a server restart.
 *
 * The time already waited is not: after a restart SkyMP starts the whole delay
 * again when a player next comes near, so with regular restarts a creature
 * could stay dead for good. Every death is therefore written on the actor
 * (`obDied`: when, for how long, by a player's side or not, what it carried), and once the spawn filter
 * sees a dead one from before the restart it comes back when its time is up.
 *
 * Coming back, SkyMP refills an NPC only when its death loot rolled something.
 * The others would stand up with what looters left them, often nothing, so
 * what they carried when they died is given back.
 *
 * Only world NPCs (ids from plugins, below 0xff000000) get the long delay.
 * Player characters are server-made actors (0xff…) and keep their own flow
 * (death-service.js). Tamed animals are left to beast-tamer-service.js.
 *
 * NPC_RESPAWN_HOURS (real hours, default 6) overrides the delay.
 *
 * wildlife-service.js can stretch or shorten it per death (setAdjuster): a
 * hunted-out zone keeps its deer away for longer.
 */

const deathEvents = require('./death-events');
const tamed = require('./tamed-animals');

const DEFAULT_HOURS = 6;
const SERVER_MADE_FORMS = 0xff000000;
const SUBSCRIBER = 'npc-respawn-delay';
const PROPERTY = 'obDied';
/** Seconds: long enough for the engine to start its timer, short enough to look immediate. */
const RIGHT_NOW = 0.05;

let _adjuster = null;
let _mp = null;
let _now = () => Date.now();
let _logger = console;
/** Dead actors whose timer this run started: SkyMP brings those back itself. */
const _timed = new Set();

/** fn(actorId, killerId, seconds) → seconds, or null to remove it. */
function setAdjuster(fn) {
  _adjuster = typeof fn === 'function' ? fn : null;
}

function respawnSeconds(env = process.env) {
  const hours = Number(env.NPC_RESPAWN_HOURS);
  return Math.round((Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_HOURS) * 3600);
}

function isWorldNpc(actorId) {
  return Number.isInteger(actorId) && actorId > 0 && actorId < SERVER_MADE_FORMS;
}

/** { at, delay, items } of an actor's last death, or null. */
function lastDeath(actorId, mpApi = _mp) {
  try {
    const v = mpApi.get(actorId, PROPERTY);
    return v && Number.isFinite(v.at) ? v : null;
  } catch { return null; }
}

function _carried(mpApi, actorId) {
  try {
    const inv = mpApi.get(actorId, 'inventory');
    return (inv && Array.isArray(inv.entries) ? inv.entries : []).map((e) => [e.baseId, e.count]);
  } catch { return []; }
}

/** An actor stands up again: give back what it carried if it would come back without. */
function onRespawn(actorId) {
  if (!isWorldNpc(actorId) || !_mp) return;
  _timed.delete(actorId);
  const death = lastDeath(actorId);
  if (!death || !Array.isArray(death.items) || !death.items.length) return;
  const has = _carried(_mp, actorId);
  const ids = new Set(has.map(([id]) => id));
  if (death.items.some(([id]) => ids.has(id))) return;
  try {
    _mp.set(actorId, 'inventory', { entries: [...death.items, ...has].map(([baseId, count]) => ({ baseId, count })) });
  } catch (err) {
    _logger.error(`[npc-respawn] ${actorId.toString(16)} came back without its things: ${err.message}`);
  }
}

/**
 * Brings back a creature that died before the last restart and has waited long
 * enough. Its old timer in the engine no longer counts.
 * @returns {boolean} whether it was brought back
 */
function catchUp(actorId) {
  if (!isWorldNpc(actorId) || !_mp || _timed.has(actorId) || tamed.isTamed(actorId)) return false;
  const death = lastDeath(actorId);
  if (!death || _now() < death.at + (Number(death.delay) || 0) * 1000) return false;
  deathEvents.quietly(() => {
    // Alive and dead again: the engine only starts a new timer at a death, and
    // its timer is what refills the actor and takes it back to its place.
    _mp.set(actorId, 'isDead', false);
    _mp.set(actorId, 'spawnDelay', RIGHT_NOW);
    _mp.set(actorId, 'isDead', true);
  });
  _timed.add(actorId);
  return true;
}

/**
 * @param {object} [opts]
 * @param {object} [opts.mpApi] the SkyMP `mp` object
 * @param {object} [opts.events] death-events (injectable for tests)
 */
function start({ mpApi = globalThis.mp, events = deathEvents, logger = console, env = process.env, now } = {}) {
  const seconds = respawnSeconds(env);
  _mp = mpApi || null;
  _logger = logger;
  if (now) _now = now;
  if (_mp && typeof _mp.makeProperty === 'function') {
    _mp.makeProperty(PROPERTY, { isVisibleByOwner: false, isVisibleByNeighbors: false, updateOwner: '', updateNeighbor: '' });
  }
  if (_mp) {
    const before = typeof _mp.onRespawn === 'function' ? _mp.onRespawn : null;
    _mp.onRespawn = (actorId) => {
      try { onRespawn(actorId >>> 0); } catch (err) { logger.error('[npc-respawn] respawn:', err.message); }
      return before ? before(actorId) : undefined;
    };
  }
  events.subscribe(SUBSCRIBER, (actorId, killerId) => {
    if (!isWorldNpc(actorId) || !mpApi || tamed.isTamed(actorId)) return undefined;
    let delay = seconds;
    if (_adjuster) {
      try {
        const v = Number(_adjuster(actorId, killerId, seconds));
        if (Number.isFinite(v) && v > 0) delay = Math.round(v);
      } catch (err) {
        logger.error(`[npc-respawn] wildlife adjustment failed for ${actorId.toString(16)}: ${err.message}`);
      }
    }
    try {
      mpApi.set(actorId, 'spawnDelay', delay);
      _timed.add(actorId);
      mpApi.set(actorId, PROPERTY, { at: _now(), delay, hunted: killerId >= SERVER_MADE_FORMS, items: _carried(mpApi, actorId) });
    } catch (err) {
      logger.error(`[npc-respawn] Could not set the respawn delay of ${actorId.toString(16)}: ${err.message}`);
    }
    return undefined; // never block the native respawn, only delay it
  });
  logger.log(`[npc-respawn] Dead creatures and NPCs respawn after ${seconds / 3600} h.`);
  return seconds;
}

function stop({ events = deathEvents } = {}) {
  events.unsubscribe(SUBSCRIBER);
  _timed.clear();
  _now = () => Date.now();
}

module.exports = { start, stop, setAdjuster, respawnSeconds, isWorldNpc, lastDeath, onRespawn, catchUp, PROPERTY, DEFAULT_HOURS };
