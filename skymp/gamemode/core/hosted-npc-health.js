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
 * obMaxHealth). Horses, tamed animals, summons and bosses keep theirs. The
 * kinds in CHANGES get more or less on top of that, by the owner's numbers.
 */

'use strict';

const { KEYWORDS } = require('./spell-records');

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
/** Nobody is brought below this much. */
const LEAST_HEALTH = 5;
/** What a kind of enemy gets after the ceiling: health * times + plus. */
const CHANGES = Object.freeze({
  wolf: { times: 2, plus: 0 },
  elk: { times: 1, plus: 10 },
  draugr: { times: 1, plus: 15 },
  bandit: { times: 1, plus: 14 },
  mudcrab: { times: 1, plus: -6 }
});
const KIND_RACES = Object.freeze([['wolf', /^(?!were).*wolf/i], ['elk', /elk/i], ['draugr', /draugr/i], ['mudcrab', /mudcrab/i]]);
const BANDIT_FACTION = /bandit(?!.*(friend|ally|dialogue))/i;

/**
 * Sets the creature's own health value, again when its body was loaded anew.
 * What was set is kept by id, outside the view: a creature that stays in the
 * world while its view goes away would be changed twice.
 * Value: the most it may have, or [most (0 = no limit), times, plus].
 */
const CEILING_SNIPPET = `
  if (!ctx.value || !ctx.refr || !ctx.sp) return;
  var rule = Array.isArray(ctx.value) ? ctx.value : [ctx.value, 1, 0];
  var now = Date.now();
  if (now - (ctx.state.obMostAt || 0) < 1000) return;
  ctx.state.obMostAt = now;
  var creature = ctx.sp.Actor.from(ctx.refr);
  if (!creature || creature.isDead()) return;
  var key = 'obHealth' + creature.getFormID();
  var own = creature.getBaseActorValue('health');
  if (!(own > 0) || Math.abs(own - Number(ctx.sp.storage[key])) < 0.5) return;
  var want = Math.max(Math.min(own, ${LEAST_HEALTH}), Math.round((rule[0] > 0 ? Math.min(own, rule[0]) : own) * rule[1] + rule[2]));
  if (Math.abs(want - own) <= 1) return;
  if (want < own && creature.getActorValue('health') - (own - want) < 1) return;
  ctx.sp.storage[key] = want;
  creature.setActorValue('health', want);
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

const _names = new Map();
/** The editor id of a race or a faction. */
function nameOf(id) {
  if (!_names.has(id)) {
    const r = _reader.lookup(id);
    _names.set(id, (r && r.record.editorId) || '');
  }
  return _names.get(id);
}

/** 'wolf', 'elk', 'draugr', 'bandit', 'mudcrab' or null. */
function kindOf(npc) {
  const race = nameOf(npc.raceId);
  const byRace = KIND_RACES.find(([, pattern]) => pattern.test(race));
  if (byRace) return byRace[0];
  return npc.keywords.has(KEYWORDS.PERSON) && npc.factions.some((id) => BANDIT_FACTION.test(nameOf(id))) ? 'bandit' : null;
}

/** What the games do with this creature's health (see CEILING_SNIPPET), or 0 for nothing. */
function ruleOf(actorId, maxHealth) {
  if (!_reader || maxHealth >= BOSS_HEALTH) return 0;
  const npc = _reader.npc(actorId);
  if (!npc || HORSE_RACE.test(nameOf(npc.raceId))) return 0;
  if (require('./tamed-animals').isTamed(actorId) || require('../summon-service').isSummon(actorId)) return 0;
  const most = npc.scaled || npc.level < 1 ? 0 : CEILING_BASE + CEILING_PER_LEVEL * npc.level;
  const change = CHANGES[kindOf(npc)];
  if (change) return [most, change.times, change.plus];
  return maxHealth > most + 1 ? most : 0;
}

function applyRule(actorId, maxHealth) {
  const rule = ruleOf(actorId, maxHealth);
  if (!rule || String(safeGet(actorId, CEILING_PROPERTY)) === String(rule)) return;
  try { _mp.set(actorId, CEILING_PROPERTY, rule); } catch (err) {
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
      applyRule(actorId, max);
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
  _names.clear();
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
