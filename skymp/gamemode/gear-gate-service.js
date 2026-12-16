/**
 * gear-gate-service.js — gear above a character's tier works badly
 *
 * Every worn armor piece and held weapon has a skill and a material tier
 * (core/gear-tiers.js, data/gear-tiers.json). Anyone can wear or wield it,
 * but above the character's tier in that skill (no skill counts as Novice)
 * armor gives a quarter of its protection and a weapon hits for a quarter,
 * a tenth two or more tiers above (core/gear-penalty.js). Runs with the
 * skills module.
 *
 * Holdstone uniforms (data/rank-kits.json) come off anyone who is not a member
 * of the organization at the piece's rank or higher. A piece from a kit of the
 * wearer's own rank, or a lower one, skips the tier check: a guard can wear
 * the guard armor they were issued.
 */

'use strict';

const gearTiers = require('./core/gear-tiers');
const gearPenalty = require('./core/gear-penalty');
const espm = require('./core/espm');
const skills = require('./core/skills');
const rankKits = require('./core/rank-kits');
const { actorRef, baseRef } = require('./core/papyrus');

const TICK_MS = 1500;
const NOTICE_COOLDOWN_MS = 10000;

let _deps = null;
let _timer = null;
/** actorId -> numChanges of the equipment last checked */
const _seen = new Map();
/** `${actorId}:${baseId}` -> last notice time */
const _noticed = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    listActive: () => require('./commands').listActiveActorIds(),
    characterOf: (actorId) => require('./commands').getActiveCharacterData(actorId),
    skillLevel: (characterId, skill) => require('./skills-service').skillLevel(characterId, skill),
    notify: (actorId, text) => require('./commands').sendNotification(actorId, text),
    /** { canWearUniform(characterId, desc), isIssuedTo(characterId, desc) } or null */
    ranks: () => {
      try {
        const h = require('./holdstone-service');
        return typeof h.canWearUniform === 'function' ? h : null;
      } catch { return null; }
    },
    unequip: (actorId, baseId) => {
      mp.callPapyrusFunction('method', 'Actor', 'UnequipItem', actorRef(actorId), [baseRef(baseId), false, true]);
    },
    /** 'ARMO', 'WEAP'... */
    recordType: (baseId) => espm.lookup(baseId).type,
    /** Base armor rating (DNAM, x100 in the record). */
    armorRating: (baseId) => {
      const f = (espm.fieldsOf(baseId) || []).find((x) => x && x.type === 'DNAM');
      if (!f || !f.data || f.data.length < 4) return 0;
      const d = f.data;
      return ((d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >> 0) / 100;
    },
    setTokens: (actorId, baseId, want) => {
      const have = Number(mp.callPapyrusFunction('method', 'ObjectReference', 'GetItemCount', actorRef(actorId), [baseRef(baseId)])) || 0;
      if (have < want) mp.callPapyrusFunction('method', 'ObjectReference', 'AddItem', actorRef(actorId), [baseRef(baseId), want - have, true]);
      else if (have > want) mp.callPapyrusFunction('method', 'ObjectReference', 'RemoveItem', actorRef(actorId), [baseRef(baseId), have - want, true, null]);
    },
    now: () => Date.now(),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

function wornEntries(actorId) {
  const api = deps().mp();
  let eq = null;
  try { eq = api && api.get(actorId, 'equipment'); } catch { eq = null; }
  const entries = eq && eq.inv && Array.isArray(eq.inv.entries) ? eq.inv.entries : [];
  return { changes: eq && Number.isFinite(eq.numChanges) ? eq.numChanges : null, worn: entries.filter((e) => e && (e.worn || e.wornLeft) && Number.isInteger(e.baseId)) };
}

function descOf(baseId) {
  const api = deps().mp();
  try { return api.getDescFromId(baseId >>> 0); } catch { return null; }
}

const ARMOR_SKILLS = new Set(['heavy_armor', 'light_armor']);

function message(isArmor) {
  return isArmor ? 'This armor is uncomfortable to wear.' : 'You can\'t seem to get a good grip on your weapon.';
}

/** Tiers the item is above the character: no skill counts as Novice. */
function tiersAbove(entry, level) {
  const have = level > 0 ? skills.tierIndex(level) : 0;
  return Math.max(0, entry.tier - have);
}

/** Checks one actor; returns the base ids it took off. */
async function checkActor(actorId, { force = false } = {}) {
  const d = deps();
  const character = d.characterOf(actorId);
  if (!character || !character.characterId) return [];
  const { changes, worn } = wornEntries(actorId);
  if (!force && changes !== null && _seen.get(actorId) === changes) return [];
  _seen.set(actorId, changes);

  const removed = [];
  const levels = new Map();
  const levelOf = async (skill) => {
    if (!levels.has(skill)) levels.set(skill, Number(await d.skillLevel(character.characterId, skill)) || 0);
    return levels.get(skill);
  };
  const ranks = d.ranks();
  const pieces = [];
  const weapons = [];
  for (const e of worn) {
    const baseId = e.baseId >>> 0;
    const desc = descOf(baseId);
    if (ranks && rankKits.isUniform(desc)) {
      const verdict = ranks.canWearUniform(character.characterId, desc);
      if (!verdict.ok) {
        try {
          d.unequip(actorId, baseId);
          removed.push(baseId);
        } catch (err) {
          d.logger.error(`[gear-gate] Could not unequip ${baseId.toString(16)} from ${actorId.toString(16)}:`, err.message);
          continue;
        }
        notice(actorId, baseId, `This is the uniform of ${verdict.orgNames.join(' or ')}, and not of your rank.`);
        continue;
      }
    }
    const entry = gearTiers.lookup(desc);
    const isArmor = entry ? ARMOR_SKILLS.has(entry.skill) : d.recordType(baseId) === 'ARMO';
    let above = 0;
    if (entry && !(ranks && ranks.isIssuedTo(character.characterId, desc))) above = tiersAbove(entry, await levelOf(entry.skill));
    if (isArmor) pieces.push({ rating: d.armorRating(baseId), share: gearPenalty.shareFor(above) });
    else if (entry) weapons.push(above);
    if (above > 0) notice(actorId, baseId, message(isArmor));
  }
  try {
    d.setTokens(actorId, gearPenalty.ARMOR_TOKEN, gearPenalty.armorSteps(pieces));
    d.setTokens(actorId, gearPenalty.CLUMSY_TOKEN, gearPenalty.clumsySteps(weapons));
  } catch (err) {
    d.logger.error(`[gear-gate] Could not set gear penalty for ${actorId.toString(16)}:`, err.message);
  }
  if (removed.length) _seen.delete(actorId);
  return removed;
}

function notice(actorId, baseId, text) {
  const d = deps();
  const key = `${actorId}:${baseId}`;
  const last = _noticed.get(key);
  if (last !== undefined && d.now() - last < NOTICE_COOLDOWN_MS) return;
  _noticed.set(key, d.now());
  try { d.notify(actorId, text); } catch { /* left */ }
}

async function tick() {
  for (const actorId of deps().listActive()) {
    try { await checkActor(actorId); } catch (err) { deps().logger.error('[gear-gate] check failed:', err.message); }
  }
  const active = new Set(deps().listActive());
  for (const id of _seen.keys()) if (!active.has(id)) _seen.delete(id);
}

function initialize(overrides = {}) {
  configure(overrides);
  const n = gearTiers.load();
  rankKits.load();
  deps().logger.log(`[gear-gate] ${n} armor and weapon tiers loaded.`);
  if (_timer) clearInterval(_timer);
  _timer = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
  if (_timer.unref) _timer.unref();
}

/** Skill levels changed (level up, staff edit): check again even without an equipment change. */
function recheck(actorId) {
  _seen.delete(actorId);
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _seen.clear();
  _noticed.clear();
}

module.exports = { initialize, shutdown, checkActor, recheck, tick, configure, TICK_MS };
