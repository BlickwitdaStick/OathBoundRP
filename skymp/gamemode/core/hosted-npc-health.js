/**
 * core/hosted-npc-health.js — NPC health from the game that hosts the NPC
 *
 * The server measures every hit on an NPC against the max health of the NPC
 * record (race + offset). The game adds the level part on top, so most NPCs
 * have far more health in the game than on the server: a 20-point hit took
 * 40% of the server's bar and the game showed 40% of its own, and others went
 * the other way. Spells are worse: the host's game applies the real damage,
 * the server counts the magnitude once per hit, then sends its own (higher)
 * health back and the bar "regenerates".
 *
 * The player whose game hosts an NPC reports, twice a second, the NPC's max
 * health and health percentage as that game has them:
 *
 *   - max health becomes the NPC's `maxHealth` on the server, so hits take the
 *     same share the game shows;
 *   - a lower health is taken (a higher one is not: the server does regen);
 *     0 kills the NPC, credited to the reporting player.
 *
 * Players' own health stays with skills-service / the server.
 *
 * Skyrim's creatures are made for a player who levels with them: a level 12
 * bear has 255 health, a mammoth 685. Characters here start at 100, so nobody
 * has more than CEILING_BASE + CEILING_PER_LEVEL * level (ceilingOf). The
 * server decides, and every game that shows the creature lowers it (property
 * obMaxHealth). Horses, tamed animals, summons and bosses keep theirs.
 */

'use strict';

const EVENT_SOURCE = '_onHostedNpcHealth';

/** Reports per second from each client, and rows per report. */
const SEND_EVERY_MS = 500;
const MAX_ROWS = 32;

const MIN_MAX_HEALTH = 5;
const MAX_MAX_HEALTH = 20000;

/** The reporting player must be this close to the NPC (same cell/world). */
const MAX_DISTANCE = 8192;

/** Health drops smaller than this are noise. */
const MIN_DROP = 0.002;

/** A reported kill is credited to the reporter for this long. */
const CREDIT_MS = 5000;

const CEILING_PROPERTY = 'obMaxHealth';
const CEILING_BASE = 60;
const CEILING_PER_LEVEL = 8;
/** Named bosses of a dungeon have at least this much, and keep it. */
const BOSS_HEALTH = 1000;
const HORSE_RACE = /horse/i;

/** Lowers the creature's own health value. Again when its body was loaded anew. */
const CEILING_SNIPPET = `
  var most = Number(ctx.value);
  if (!(most > 0) || !ctx.refr || !ctx.sp) return;
  var now = Date.now();
  if (now - (ctx.state.obMostAt || 0) < 1000) return;
  ctx.state.obMostAt = now;
  var creature = ctx.sp.Actor.from(ctx.refr);
  if (creature && !creature.isDead() && creature.getBaseActorValue('health') > most + 1) creature.setActorValue('health', most);
`;

const SNIPPET = `
  const sp = ctx.sp;
  const last = {};
  let lastSent = 0;
  sp.on('update', () => {
    try {
      const now = Date.now();
      if (now - lastSent < ${SEND_EVERY_MS}) return;
      lastSent = now;
      const hosted = sp.storage['hosted'];
      if (!Array.isArray(hosted) || hosted.length === 0) return;
      const rows = [];
      for (const id of hosted) {
        if (rows.length >= ${MAX_ROWS}) break;
        if (typeof id !== 'number') continue;
        const actor = sp.Actor.from(sp.Game.getFormEx(ctx.getFormIdInClientFormat(id)));
        if (!actor || actor.isDisabled()) continue;
        const dead = actor.isDead();
        const pct = dead ? 0 : actor.getActorValuePercentage('health');
        const cur = actor.getActorValue('health');
        const max = pct > 0.01 ? Math.round(cur / pct) : Math.round(actor.getBaseActorValue('health'));
        const prev = last[id];
        if (prev && prev[0] === max && Math.abs(prev[1] - pct) < ${MIN_DROP}) continue;
        last[id] = [max, pct];
        rows.push([id, max, Math.round(pct * 10000) / 10000]);
      }
      if (rows.length > 0) ctx.sendEvent(rows);
    } catch (e) {}
  });
`;

let _mp = null;
let _logger = console;
/** actorId -> { by, at } */
const _credit = new Map();

function now() { return Date.now(); }

function safeGet(id, prop) {
  try { return _mp.get(id, prop); } catch { return undefined; }
}

/** Every client reports twice a second: the list is read once a second. */
const PLAYERS_TTL_MS = 1000;
let _players = null;
let _playersAt = 0;

function onlinePlayers() {
  if (!_players || now() - _playersAt >= PLAYERS_TTL_MS) {
    const list = safeGet(0, 'onlinePlayers');
    _players = new Set(Array.isArray(list) ? list : []);
    _playersAt = now();
  }
  return _players;
}

function closeEnough(a, b) {
  const wa = safeGet(a, 'worldOrCellDesc');
  const wb = safeGet(b, 'worldOrCellDesc');
  if (!wa || wa !== wb) return false;
  const pa = safeGet(a, 'pos');
  const pb = safeGet(b, 'pos');
  if (!Array.isArray(pa) || !Array.isArray(pb)) return false;
  const dx = pa[0] - pb[0];
  const dy = pa[1] - pb[1];
  const dz = pa[2] - pb[2];
  return dx * dx + dy * dy + dz * dz <= MAX_DISTANCE * MAX_DISTANCE;
}

let _reader = null;

const _horses = new Map();
function isHorse(raceId) {
  if (!_horses.has(raceId)) {
    const r = _reader.lookup(raceId);
    _horses.set(raceId, HORSE_RACE.test((r && r.record.editorId) || ''));
  }
  return _horses.get(raceId);
}

/** The most health this creature may have, or 0 for no limit. */
function ceilingOf(actorId, maxHealth) {
  if (!_reader || maxHealth >= BOSS_HEALTH) return 0;
  const npc = _reader.npc(actorId);
  if (!npc || npc.scaled || npc.level < 1 || isHorse(npc.raceId)) return 0;
  if (require('./tamed-animals').isTamed(actorId) || require('../summon-service').isSummon(actorId)) return 0;
  return CEILING_BASE + CEILING_PER_LEVEL * npc.level;
}

function applyCeiling(actorId, maxHealth) {
  const most = ceilingOf(actorId, maxHealth);
  if (!most || maxHealth <= most + 1 || safeGet(actorId, CEILING_PROPERTY) === most) return;
  try { _mp.set(actorId, CEILING_PROPERTY, most); } catch (err) {
    _logger.warn(`[hosted-npc-health] ceiling on 0x${actorId.toString(16)}: ${err.message}`);
  }
}

/** One report from `pcFormId`'s game. Returns how many NPCs it changed. */
function handleReport(pcFormId, rows) {
  if (!_mp || !Array.isArray(rows)) return 0;
  const players = onlinePlayers();
  let changed = 0;
  for (const row of rows.slice(0, MAX_ROWS)) {
    if (!Array.isArray(row)) continue;
    const [actorId, maxHealth, pct] = row.map(Number);
    if (!Number.isInteger(actorId) || actorId <= 0) continue;
    if (actorId === pcFormId || players.has(actorId)) continue;
    if (safeGet(actorId, 'type') !== 'MpActor') continue;
    if (safeGet(actorId, 'isDead')) continue;
    if (!closeEnough(pcFormId, actorId)) continue;

    let did = false;
    if (Number.isFinite(maxHealth) && maxHealth > 0) {
      const max = Math.min(MAX_MAX_HEALTH, Math.max(MIN_MAX_HEALTH, Math.round(maxHealth)));
      applyCeiling(actorId, max);
      const current = Number(safeGet(actorId, 'maxHealth'));
      if (!Number.isFinite(current) || Math.abs(current - max) >= 1) {
        try { _mp.set(actorId, 'maxHealth', max); did = true; } catch (err) {
          _logger.warn(`[hosted-npc-health] maxHealth on 0x${actorId.toString(16)}: ${err.message}`);
        }
      }
    }

    if (Number.isFinite(pct)) {
      const p = Math.min(1, Math.max(0, pct));
      const cur = safeGet(actorId, 'percentages');
      const health = cur && Number(cur.health);
      if (Number.isFinite(health) && p < health - MIN_DROP) {
        if (p <= 0) _credit.set(actorId, { by: pcFormId, at: now() });
        try {
          _mp.set(actorId, 'percentages', {
            health: p,
            magicka: Number(cur.magicka) || 0,
            stamina: Number(cur.stamina) || 0
          });
          did = true;
        } catch (err) {
          _credit.delete(actorId);
          _logger.warn(`[hosted-npc-health] health on 0x${actorId.toString(16)}: ${err.message}`);
        }
      }
    }
    if (did) changed++;
  }
  return changed;
}

/** Who killed `actorId` through a report, if it died that way just now (else 0). */
function killCreditFor(actorId) {
  const c = _credit.get(actorId);
  if (!c) return 0;
  _credit.delete(actorId);
  return now() - c.at <= CREDIT_MS ? c.by : 0;
}

function install(mpApi, logger = console) {
  _logger = logger;
  if (!mpApi || typeof mpApi.makeEventSource !== 'function') {
    logger.warn('[hosted-npc-health] mp.makeEventSource unavailable; NPC health stays the record\'s.');
    return false;
  }
  _mp = mpApi;
  _reader = require('./spell-records').createReader(() => _mp);
  if (typeof mpApi.makeProperty === 'function') {
    mpApi.makeProperty(CEILING_PROPERTY, { isVisibleByOwner: false, isVisibleByNeighbors: true, updateOwner: '', updateNeighbor: CEILING_SNIPPET });
  }
  mpApi.makeEventSource(EVENT_SOURCE, SNIPPET);
  mpApi[EVENT_SOURCE] = (pcFormId, rows) => {
    try { handleReport(pcFormId, rows); } catch (err) {
      logger.error('[hosted-npc-health] report failed:', err.message);
    }
  };
  require('./death-events').setKillCredit(killCreditFor);
  return true;
}

function _resetForTest(mpApi = null, reader = null) {
  _mp = mpApi;
  _reader = reader;
  _logger = { warn() {}, error() {} };
  _credit.clear();
  _horses.clear();
  _players = null;
}

module.exports = {
  EVENT_SOURCE,
  SNIPPET,
  CEILING_PROPERTY,
  CEILING_SNIPPET,
  MAX_MAX_HEALTH,
  install,
  handleReport,
  killCreditFor,
  _resetForTest
};
