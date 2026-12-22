'use strict';

/**
 * Summons everyone sees: Conjuration atronachs and familiars, Nature's calls,
 * any spell whose effect summons a creature.
 *
 * The game's own summon is a creature only the caster's game knows; the world
 * cleaner removes it in every game, so before this a summon never appeared.
 * Now the server makes the creature: when a player casts a summon spell
 * (OnSpellCast, after the server checked the spell is in their hand) it is
 * placed in front of them as a server actor, marked with the obSummon
 * property { owner, endsAt }. Only the owner's game runs it (the others never
 * try to take it over): there it is the caster's teammate, follows them and
 * fights for them; everyone else sees the same creature move and fight.
 *
 * One summon at a time, two with Twin Souls (Conjuration tree); a new one
 * sends the oldest away. A summon goes when its time is up, when it dies, when
 * its caster dies, logs out, changes cell or goes too far, or with /dismiss.
 * Atromancy doubles an atronach's time. Summons never outlive a restart:
 * leftovers are removed at boot.
 *
 * Raised dead and commanded creatures (spell-powers-service.js) are adopted
 * the same way for their time: the actor is the world's own, so it is never
 * destroyed. A raised one falls dead again with nothing left on it; a
 * commanded one goes back to what it was.
 */

const commands = require('./commands');
const spellPowers = require('./spell-powers-service');
const deathEvents = require('./core/death-events');

const MODULE_ID = 'summons';
const PROPERTY = 'obSummon';
/** 'raised' | 'commanded' on an adopted actor, to find it again after a crash. */
const ADOPTED_INDEX = 'private.indexed.obAdopted';

// MGEF DATA: associated item (the creature) at byte 8, archetype at byte 64.
const MGEF_ASSOC_OFFSET = 8;
const MGEF_TYPE_OFFSET = 64;
const TYPE_SUMMON_CREATURE = 18;
// EFIT: magnitude, area, duration (seconds).
const EFIT_DURATION_OFFSET = 8;

const DEFAULT_SECONDS = 60;
const MAX_SECONDS = 600;
const SPAWN_DISTANCE = 150;
/** Further than this from the caster (or in another cell) the summon goes. */
const MAX_DISTANCE = 4096;
/** The same spell from the same caster within this is one cast (both hands). */
const DOUBLE_CAST_MS = 1500;
/** A dead summon's body stays this long. */
const BODY_MS = 3000;
const TICK_MS = 2000;
/**
 * The caster's game reports a new summon's position only once it has
 * spawned it, and the first reports can be off; a summon is only sent away
 * for being too far or in another cell after this long without the check
 * passing, and never in its first seconds.
 */
const AWAY_MS = 6000;
const SETTLE_MS = 8000;

/** Runs in every game around the creature. */
const UPDATE_NEIGHBOR = `
  var v = ctx.value;
  if (!v || !ctx.refr) return;
  var sp = ctx.sp;
  var remoteId = ctx.getFormIdInServerFormat(ctx.refr.getFormID());
  var mine = v.owner === ctx.getMyFormIdInServerFormat();
  var blocked = sp.storage['obSummonNotMine'];
  if (!blocked) { blocked = {}; sp.storage['obSummonNotMine'] = blocked; }
  var st = ctx.state.obSummon;
  if (!v.owner) {
    // Its time in someone's service is over: a fresh copy, as it was before.
    delete blocked[remoteId];
    if (st && st.allied) { ctx.state.obSummon = null; ctx.respawn(); }
    return;
  }
  if (!mine) {
    blocked[remoteId] = true;
    // A raised or commanded one may still be run here: its new master takes over.
    var running = sp.storage['hosted'];
    if (Array.isArray(running) && (running.indexOf(remoteId) !== -1 || running.indexOf(remoteId + 0x100000000) !== -1)) {
      sp.storage['hosted'] = running.filter(function (x) { return x !== remoteId && x !== remoteId + 0x100000000; });
    }
    return;
  }
  delete blocked[remoteId];
  if (!st || st.id !== remoteId || st.endsAt !== v.endsAt) { st = { id: remoteId, endsAt: v.endsAt, at: 0, host: 0 }; ctx.state.obSummon = st; }
  var t = Date.now();
  var hosted = sp.storage['hosted'];
  var isHosted = Array.isArray(hosted) && (hosted.indexOf(remoteId) !== -1 || hosted.indexOf(remoteId + 0x100000000) !== -1);
  if (!isHosted) {
    if (t - st.host > 1000) {
      st.host = t;
      var attempts = sp.storage['hostAttempts'];
      if (Array.isArray(attempts) && attempts.indexOf(remoteId) === -1) attempts.push(remoteId);
    }
    return;
  }
  if (t - st.at < 1500) return;
  st.at = t;
  var ac = sp.Actor.from(ctx.refr);
  var pl = sp.Game.getPlayer();
  if (!ac || !pl || ac.isDead()) return;
  try {
    if (!st.allied) {
      st.allied = true;
      ac.stopTranslation();
      ac.clearKeepOffsetFromActor();
      // On the caster's side only: its own factions fight anyone neutral.
      ac.removeFromAllFactions();
      var pf = sp.Faction.from(sp.Game.getFormEx(0xdb1));
      if (pf) ac.setFactionRank(pf, 0);
      ac.setActorValue('Aggression', 1);
      ac.setActorValue('Confidence', 4);
      ac.setActorValue('Assistance', 2);
      ac.setRelationshipRank(pl, 3);
      ac.ignoreFriendlyHits(true);
      ac.setPlayerTeammate(true, false);
      ac.stopCombat();
    }
    // The game's own follow AI: a slot of the vanilla follower quest
    // (DialogueFollower), Animal first, Follower for a second summon.
    if (!st.slot) {
      var quest = sp.Quest.from(sp.Game.getFormEx(0x750ba));
      if (quest && !quest.isRunning()) quest.start().catch(function () {});
      var ids = [1, 0];
      for (var i = 0; quest && i < ids.length && !st.slot; i++) {
        var alias = sp.ReferenceAlias.from(quest.getAlias(ids[i]));
        if (!alias) continue;
        var held = sp.Actor.from(alias.getReference());
        if (held && held.getFormID() !== ac.getFormID() && !held.isDead() && !held.isDisabled() && !held.isDeleted()) continue;
        alias.forceRefTo(ac);
        st.slot = true;
        if (ids[i] === 0) {
          // The Follower slot hands out a hunting bow and arrows.
          var bow = sp.Game.getFormEx(0x10e2dd), arrows = sp.Game.getFormEx(0x10e2de);
          if (bow) ac.removeItem(bow, 1, true, null);
          if (arrows) ac.removeItem(arrows, 12, true, null);
        }
        ac.evaluatePackage();
      }
    }
    if (ac.isInCombat()) {
      var target = ac.getCombatTarget();
      if (target && target.getFormID() === pl.getFormID()) ac.stopCombat();
      return;
    }
    // Left behind for good (a cliff, a wall): back to the caster's side.
    var d = ac.getDistance(pl);
    if (d < 2500) { st.farSince = 0; return; }
    if (!st.farSince) { st.farSince = t; return; }
    if (t - st.farSince < 3000) return;
    st.farSince = 0;
    var rad = pl.getAngleZ() * Math.PI / 180;
    ac.moveTo(pl, -150 * Math.sin(rad), -150 * Math.cos(rad), 0, false);
    ac.evaluatePackage();
  } catch (e) {
    if (!st.said) { st.said = true; sp.printConsole('[summons]', e && e.message ? e.message : String(e)); }
  }
`;

let _deps = null;
function deps() {
  if (_deps) return _deps;
  return {
    mp: () => (typeof mp === 'undefined' ? null : mp),
    now: () => Date.now(),
    hasNode: async (characterId, skill, node) => {
      const state = await require('./skills-service').loadState(characterId);
      const set = state && state.nodes && state.nodes.get(skill);
      return Boolean(set && set.has(node));
    },
    logger: console
  };
}

/** summonId -> { owner, baseId, spellId, endsAt, dead } */
const _summons = new Map();
/** `${owner}:${spellId}` -> last cast time */
const _lastCast = new Map();
/** spellId -> { creature, seconds } | null */
const _spellCache = new Map();
let _timer = null;
let _warnedArg = false;

function api() { return deps().mp(); }

function bytesOf(data) {
  if (!data) return null;
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Uint8Array.from(data);
  return null;
}

function u32(bytes, offset) {
  if (!bytes || bytes.length < offset + 4) return null;
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function lookup(id) {
  const m = api();
  if (!m || typeof m.lookupEspmRecordById !== 'function') return null;
  try {
    const r = m.lookupEspmRecordById(id >>> 0);
    return r && r.record ? r : null;
  } catch { return null; }
}

function globalizer(res) {
  return (local) => {
    if (res && typeof res.toGlobalRecordId === 'function') {
      try {
        const g = res.toGlobalRecordId(local);
        if (Number.isFinite(g)) return g >>> 0;
      } catch { /* fall through */ }
    }
    return local >>> 0;
  };
}

/**
 * The creature and duration of a summon spell, or null. Reads the spell's
 * effects in order (EFID then its EFIT) and takes the first that summons.
 */
function summonOfSpell(spellId) {
  if (_spellCache.has(spellId)) return _spellCache.get(spellId);
  let result = null;
  const spell = lookup(spellId);
  // Spells, scrolls and staff enchantments list their effects the same way.
  if (spell && ['SPEL', 'SCRL', 'ENCH'].includes(spell.record.type)) {
    const toGlobal = globalizer(spell);
    const fields = Array.isArray(spell.record.fields) ? spell.record.fields : [];
    for (let i = 0; i < fields.length && !result; i++) {
      if (fields[i].type !== 'EFID') continue;
      const mgefId = toGlobal(u32(bytesOf(fields[i].data), 0));
      const efit = fields[i + 1] && fields[i + 1].type === 'EFIT' ? bytesOf(fields[i + 1].data) : null;
      const mgef = lookup(mgefId);
      if (!mgef || mgef.record.type !== 'MGEF') continue;
      const data = (mgef.record.fields || []).find((f) => f.type === 'DATA');
      const d = data ? bytesOf(data.data) : null;
      if (u32(d, MGEF_TYPE_OFFSET) !== TYPE_SUMMON_CREATURE) continue;
      const creature = globalizer(mgef)(u32(d, MGEF_ASSOC_OFFSET));
      if (!creature) continue;
      const seconds = u32(efit, EFIT_DURATION_OFFSET);
      result = { creature, seconds: seconds > 0 ? Math.min(seconds, MAX_SECONDS) : DEFAULT_SECONDS };
    }
  }
  _spellCache.set(spellId, result);
  return result;
}

function isAtronach(baseId) {
  const r = lookup(baseId);
  const editorId = r && r.record ? String(r.record.editorId || '') : '';
  return /atronach/i.test(editorId);
}

function idOfSpellArg(spell) {
  if (Number.isFinite(spell)) return spell >>> 0;
  const m = api();
  if (spell && typeof spell.desc === 'string' && m && typeof m.getIdFromDesc === 'function') {
    try { return m.getIdFromDesc(spell.desc) >>> 0; } catch { return null; }
  }
  return null;
}

function locationOf(actorId) {
  try {
    const loc = api().get(actorId, 'locationalData');
    return loc && Array.isArray(loc.pos) ? loc : null;
  } catch { return null; }
}

function summonsOf(owner) {
  return [..._summons.entries()].filter(([, s]) => s.owner === owner && !s.dead && s.kind !== 'commanded').sort((a, b) => a[1].endsAt - b[1].endsAt);
}

function say(actorId, text) {
  try { commands.sendNotification(actorId, text); } catch { /* gone */ }
}

function hex(id) { return `0x${(id >>> 0).toString(16)}`; }

/** Removes a summon from the world. */
function dismiss(summonId, why = 'dismissed') {
  if (!_summons.has(summonId)) return;
  const s = _summons.get(summonId);
  deps().logger.log(`[summons] ${hex(summonId)} of ${hex(s.owner)} ${s.kind ? 'released' : 'removed'}: ${why}`);
  if (s.kind) {
    // Still ours while it falls dead: that death is not a natural one.
    s.dead = true;
    release(summonId, s.kind);
    _summons.delete(summonId);
    return;
  }
  _summons.delete(summonId);
  try { api().destroyActor(summonId); } catch (err) {
    deps().logger.error(`[summons] Could not remove 0x${summonId.toString(16)}:`, err.message);
  }
}

/** An adopted actor stops serving: the raised fall dead again, the commanded go on as before. */
function release(id, kind) {
  const m = api();
  try {
    m.set(id, PROPERTY, { owner: 0, endsAt: 0 });
    m.set(id, ADOPTED_INDEX, '');
    if (kind !== 'raised') return;
    if (!m.get(id, 'isDead')) m.set(id, 'isDead', true);
    // The death items come right after the death: a corpse raised again and
    // again must not give its loot each time.
    const timer = setTimeout(() => {
      try { if (m.get(id, 'isDead')) m.set(id, 'inventory', { entries: [] }); } catch { /* gone */ }
    }, 300);
    if (typeof timer.unref === 'function') timer.unref();
  } catch (err) {
    deps().logger.error(`[summons] Could not release ${hex(id)}:`, err.message);
  }
}

/** How many summons a caster may keep at once. */
async function limitOf(owner) {
  const character = commands.getActiveCharacterData(owner);
  try {
    return character && await deps().hasNode(character.characterId, 'conjuration', 'twin_souls') ? 2 : 1;
  } catch { return 1; }
}

/**
 * Takes an NPC of the world into a caster's service for a while.
 * @param {'raised'|'commanded'} kind  raised: a dead one stands up first
 */
async function adopt(owner, id, { seconds, spellId, kind }) {
  if (_summons.has(id)) return false;
  if (kind === 'raised') {
    const limit = await limitOf(owner);
    const mine = summonsOf(owner);
    while (mine.length >= limit) dismiss(mine.shift()[0], 'a corpse was raised');
  }
  if (_summons.has(id)) return false;
  const m = api();
  const now = deps().now();
  const endsAt = now + Math.min(seconds > 0 ? seconds : DEFAULT_SECONDS, MAX_SECONDS) * 1000;
  try {
    m.set(id, ADOPTED_INDEX, kind);
    if (kind === 'raised') m.set(id, 'isDead', false);
    m.set(id, PROPERTY, { owner, endsAt });
  } catch (err) {
    deps().logger.error(`[summons] Could not take ${hex(id)} for ${hex(owner)}:`, err.message);
    return false;
  }
  _summons.set(id, { owner, baseId: 0, spellId, endsAt, dead: false, at: now, awaySince: 0, kind });
  deps().logger.log(`[summons] ${hex(owner)} cast ${hex(spellId)}: ${hex(id)} ${kind} until its time is up`);
  return true;
}

function dismissAllOf(owner, why) {
  for (const [id] of summonsOf(owner)) dismiss(id, why);
  for (const [id, s] of _summons) if (s.owner === owner) dismiss(id, why);
}

async function onSpellCast(casterId, spellArg) {
  const owner = casterId >>> 0;
  if (!commands.getActiveCharacterData(owner)) return null;
  const spellId = idOfSpellArg(spellArg);
  if (!spellId) {
    if (!_warnedArg) {
      _warnedArg = true;
      deps().logger.error(`[summons] OnSpellCast gave the spell as ${JSON.stringify(spellArg)}; summons need its form id`);
    }
    return null;
  }
  const summon = summonOfSpell(spellId);
  if (!summon) return null;

  const now = deps().now();
  const key = `${owner}:${spellId}`;
  if (now - (_lastCast.get(key) || 0) < DOUBLE_CAST_MS) return null;
  _lastCast.set(key, now);

  const loc = locationOf(owner);
  if (!loc) {
    deps().logger.log(`[summons] ${hex(owner)} cast ${hex(spellId)}: caster has no position`);
    return null;
  }

  const character = commands.getActiveCharacterData(owner);
  let limit = 1;
  let seconds = summon.seconds;
  try {
    if (await deps().hasNode(character.characterId, 'conjuration', 'twin_souls')) limit = 2;
    if (isAtronach(summon.creature) && await deps().hasNode(character.characterId, 'conjuration', 'atromancy')) seconds *= 2;
  } catch { /* skills not loaded: plain limits */ }

  const mine = summonsOf(owner);
  while (mine.length >= limit) dismiss(mine.shift()[0], 'a new summon was cast');

  const angle = Array.isArray(loc.rot) ? Number(loc.rot[2]) || 0 : 0;
  const rad = (angle * Math.PI) / 180;
  const pos = [loc.pos[0] + Math.sin(rad) * SPAWN_DISTANCE, loc.pos[1] + Math.cos(rad) * SPAWN_DISTANCE, loc.pos[2]];
  const m = api();
  let summonId;
  try {
    const placed = m.place(summon.creature);
    summonId = typeof placed === 'number' ? placed >>> 0
      : (placed && placed.desc && typeof m.getIdFromDesc === 'function' ? m.getIdFromDesc(placed.desc) >>> 0 : null);
    if (!Number.isInteger(summonId)) throw new Error('mp.place returned no form id');
    m.set(summonId, 'locationalData', { pos, rot: [0, 0, (angle + 180) % 360], cellOrWorldDesc: loc.cellOrWorldDesc });
    const endsAt = now + seconds * 1000;
    m.set(summonId, PROPERTY, { owner, endsAt });
    _summons.set(summonId, { owner, baseId: summon.creature, spellId, endsAt, dead: false, at: now, awaySince: 0 });
    deps().logger.log(`[summons] ${hex(owner)} cast ${hex(spellId)}: ${hex(summon.creature)} placed as ${hex(summonId)} at ${pos.map(Math.round).join(',')} in ${loc.cellOrWorldDesc} for ${seconds}s`);
  } catch (err) {
    deps().logger.error(`[summons] Could not summon 0x${summon.creature.toString(16)} for 0x${owner.toString(16)}:`, err.message);
    return null;
  }
  return summonId;
}

function onDeath(actorId) {
  const id = actorId >>> 0;
  const s = _summons.get(id);
  if (s) {
    if (!s.dead) {
      s.dead = true;
      deps().logger.log(`[summons] ${hex(id)} of ${hex(s.owner)} died`);
      setTimeout(() => dismiss(id, 'body cleared after death'), BODY_MS);
    }
    return;
  }
  if (summonsOf(id).length) dismissAllOf(id, 'caster died');
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Time up, caster gone, or in another cell or too far for a while: the summon goes. */
function tick() {
  const now = deps().now();
  for (const [id, s] of [..._summons]) {
    if (s.dead) continue;
    if (now >= s.endsAt) { dismiss(id, 'time up'); continue; }
    if (!commands.getActiveCharacterData(s.owner)) { dismiss(id, 'caster gone'); continue; }
    const a = locationOf(s.owner);
    const b = locationOf(id);
    const away = !a || !b || a.cellOrWorldDesc !== b.cellOrWorldDesc || distance(a.pos, b.pos) > MAX_DISTANCE;
    if (!away) { s.awaySince = 0; continue; }
    if (!s.awaySince) s.awaySince = now;
    if (now - (s.at || 0) >= SETTLE_MS && now - s.awaySince >= AWAY_MS) {
      const why = !a || !b ? 'no position' : a.cellOrWorldDesc !== b.cellOrWorldDesc
        ? `in ${b.cellOrWorldDesc}, caster in ${a.cellOrWorldDesc}`
        : `${Math.round(distance(a.pos, b.pos))} units from its caster`;
      dismiss(id, why);
    }
  }
  for (const [key, at] of _lastCast) if (now - at > 60000) _lastCast.delete(key);
}

/** Summons left in the world by a crash or a restart. */
function removeLeftovers() {
  const m = api();
  if (!m || typeof m.getAllForms !== 'function') return 0;
  let removed = 0;
  let ids = [];
  try { ids = Array.from(m.getAllForms(0xff) || []); } catch { ids = []; }
  for (const id of ids) {
    let v = null;
    try { v = m.get(id >>> 0, PROPERTY); } catch { v = null; }
    if (v && v.owner) {
      try { m.destroyActor(id >>> 0); removed++; } catch { /* already gone */ }
    }
  }
  for (const kind of ['raised', 'commanded']) {
    let adopted = [];
    try { adopted = Array.from(m.findFormsByPropertyValue(ADOPTED_INDEX, kind) || []); } catch { adopted = []; }
    for (const id of adopted) { release(id >>> 0, kind); removed++; }
  }
  return removed;
}

function handleDismiss(actorId) {
  const mine = summonsOf(actorId >>> 0);
  if (!mine.length) { say(actorId, 'You have no summon.'); return; }
  dismissAllOf(actorId >>> 0, '/dismiss');
  say(actorId, mine.length > 1 ? 'Your summons fade away.' : 'Your summon fades away.');
}

function commandDefs() {
  return [
    { name: '/dismiss', handler: handleDismiss, description: 'Send your summons away', usage: '/dismiss' }
  ];
}

let _unsubscribeRemoved = null;

function initialize(d) {
  if (d) _deps = { ...deps(), ...d };
  const m = api();
  if (!m) return;
  if (typeof m.makeProperty === 'function') {
    m.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: true, updateOwner: '', updateNeighbor: UPDATE_NEIGHBOR });
  }
  const removed = removeLeftovers();
  if (removed) deps().logger.log(`[summons] Removed ${removed} summon(s) left from before the restart`);
  m['onPapyrusEvent:OnSpellCast'] = (casterId, spell) => {
    onSpellCast(casterId, spell).catch((err) => deps().logger.error('[summons] cast failed:', err.message));
    spellPowers.onCast(casterId >>> 0, idOfSpellArg(spell)).catch((err) => deps().logger.error('[spell-powers] cast failed:', err.message));
  };
  spellPowers.initialize({ summons: module.exports });
  try { deathEvents.subscribe(MODULE_ID, (actorId) => onDeath(actorId)); } catch { /* already */ }
  _unsubscribeRemoved = commands.onCharacterRemoved((actorId) => dismissAllOf(actorId >>> 0, 'caster logged out'));
  if (!_timer) {
    _timer = setInterval(tick, TICK_MS);
    if (typeof _timer.unref === 'function') _timer.unref();
  }
}

function shutdown() {
  if (_timer) { clearInterval(_timer); _timer = null; }
  const m = api();
  if (m) m['onPapyrusEvent:OnSpellCast'] = undefined;
  spellPowers.shutdown();
  deathEvents.unsubscribe(MODULE_ID);
  if (_unsubscribeRemoved) { _unsubscribeRemoved(); _unsubscribeRemoved = null; }
  for (const [id] of [..._summons]) dismiss(id, 'server stopping');
}

function _resetForTest() {
  _summons.clear();
  _lastCast.clear();
  _spellCache.clear();
  _deps = null;
}

module.exports = {
  MODULE_ID,
  PROPERTY,
  UPDATE_NEIGHBOR,
  summonOfSpell,
  onSpellCast,
  onDeath,
  tick,
  dismiss,
  adopt,
  isSummon: (id) => _summons.has(id),
  ownerOf: (id) => (_summons.has(id) ? _summons.get(id).owner : 0),
  removeLeftovers,
  commandDefs,
  initialize,
  shutdown,
  _summons,
  _resetForTest
};
