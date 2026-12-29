'use strict';

/**
 * What spells do that the game leaves to the caster's own game, done by the
 * server so that it holds for everyone:
 *
 *  - Turn Undead: undead up to the spell's level flee, others are left alone;
 *  - Banish and Expel Daedra: sends away a summon, kills a wild Daedra;
 *  - Raise Zombie ... Dead Thrall: a corpse up to the spell's level stands up
 *    and fights for the caster, once per corpse;
 *  - Command, Control, Domination, Obedience, Possession: a creature or person
 *    (never a player) serves the caster for the spell's time;
 *  - Exile and Exodus: hides targets from the world for a while;
 *  - spells that act around the caster (Harmony, Hysteria, Mayhem ...);
 *  - Soul Trap: fills the smallest empty soul gem that fits when the target
 *    dies in time; Parasitic Growth leaves a Goodberry on the body;
 *  - Transmute Ore and Transmute Bread;
 *  - Mark and Recall, Planar Anchor and Translimination, the beacons, the
 *    divine interventions and Temporal Shift. Nobody leaves a jail this way;
 *  - the conditions of a spell's effects: Destroy Construct only hurts Dwarven
 *    machines, and what a perk adds needs the perk.
 *
 * Started and stopped by summon-service.js, which owns the cast event.
 */

const commands = require('./commands');
const deathEvents = require('./core/death-events');
const weaponHits = require('./core/weapon-hit-events');
const magicEffects = require('./magic-effects-service');
const { KEYWORDS, conditionsMet, createReader } = require('./core/spell-records');

const NAME = 'spell-powers';
const TYPE = Object.freeze({ CALM: 6, FEAR: 7, FRENZY: 8, PARALYSIS: 21, REANIMATE: 22, SOUL_TRAP: 23, TURN_UNDEAD: 24, RALLY: 38, BANISH: 42 });
/** Mind magic does nothing to these. */
const MINDLESS = [KEYWORDS.UNDEAD, KEYWORDS.DAEDRA, KEYWORDS.DRAGON, KEYWORDS.DWARVEN, KEYWORDS.GHOST];
const AREA_TYPES = new Set([TYPE.CALM, TYPE.FEAR, TYPE.FRENZY, TYPE.PARALYSIS, TYPE.TURN_UNDEAD]);
const DELIVERY_SELF = 0;
/** Spell areas are in feet. */
const FOOT = 21.33;
const RAISE_RANGE = 2500;
const RAISE_ANGLE = 25;
/** A hit on the corpse names it; without one in this time, the corpse aimed at is taken. */
const RAISE_WAIT_MS = 900;
const TELEPORT_MS = 1400;
const MAX_COMMANDED = 3;
/** The same spell from the same caster within this is one cast (both hands). */
const DOUBLE_CAST_MS = 700;

const COMMAND_SCRIPTS = ['dlc2voicebendwilleffectscript', 'tvr_conversion3_script', 'tvr_control_script'];
const MARK_SCRIPT = 'basicmarkscript';
const RECALL_SCRIPT = 'basicrecallscript';
const TELEPORT_SCRIPTS = ['basicteleportscript', 'mag_teleport_script'];
/** To the Arch-Mage's Quarters; cast there, back to where it was cast before. */
const SHIFT_SCRIPT = 'cwiteleportspellscript';
const SHIFT_PLACE = Object.freeze({ cellOrWorldDesc: 'cab92:Skyrim.esm', pos: [0, -628, 0], rot: [0, 0, 180] });
const EXILE_SCRIPT = 'tvr_sequester_script';
const MARKS_PROPERTY = 'private.obSpellMarks';
const EXILED_INDEX = 'private.indexed.obExiled';

/** Where the teleport markers stand (read from the plugins). */
const MARKERS = Object.freeze({
  '65b63:Skyrim.esm': { cellOrWorldDesc: '16a02:Skyrim.esm', pos: [1680, 560, 0], rot: [0, 0, 359] },
  '1ec4e:Skyrim.esm': { cellOrWorldDesc: '165a7:Skyrim.esm', pos: [225.6, 1080.1, 63], rot: [0, 0, 180] },
  'b642b:Skyrim.esm': { cellOrWorldDesc: '16df3:Skyrim.esm', pos: [-1863.8, -1378.3, 66.1], rot: [0, 0, 0] },
  '65d5c:Pilgrim.esp': { cellOrWorldDesc: '16bd7:Skyrim.esm', pos: [-1408, -272, 64], rot: [0, 0, 0] },
  '65d5b:Pilgrim.esp': { cellOrWorldDesc: '16785:Skyrim.esm', pos: [0, -1664, 64], rot: [0, 0, 180] },
  '93694:Pilgrim.esp': { cellOrWorldDesc: 'bb5:Dawnguard.esm', pos: [-15680, 7680, 3024], rot: [0, 0, 303.5] },
  '2b6782:Pilgrim.esp': { cellOrWorldDesc: '1be3d9:Pilgrim.esp', pos: [0, 886.1, -492.9], rot: [0, 0, 174.3] },
  '455385:MysticismMagic.esp': { cellOrWorldDesc: '3c:Skyrim.esm', pos: [115893.6, 111188, -7743.5], rot: [0, 0, 45] },
  'ecbdf6:MysticismMagic.esp': { cellOrWorldDesc: '3c:Skyrim.esm', pos: [111926.8, 107183.8, -8128], rot: [0, 0, 45.8] },
  'da830:Sorcerer.esp': { cellOrWorldDesc: '285a:Dawnguard.esm', pos: [2795.3, 2401.7, 7618.1], rot: [0, 0, 180] }
});

/** Soul gems by size: [empty, filled]. */
const SOUL_GEMS = Object.freeze([[0x2e4e2, 0x2e4e3], [0x2e4e4, 0x2e4e5], [0x2e4e6, 0x2e4f3], [0x2e4f4, 0x2e4fb], [0x2e4fc, 0x2e4ff]]);
const BLACK_GEM = Object.freeze([0x2e500, 0x2e504]);

let _deps = null;
let _reader = null;
let _markers = null;
/** targetId -> { caster, until, soul, berry } */
const _onDeath = new Map();
/** targetId -> when it died with no soul taken */
const _justDied = new Map();
const KILLING_BLOW_MS = 1000;
/** `${caster}:${spell}` -> last cast */
const _lastCast = new Map();
/** casterId -> { spellId, cap, seconds, done } while a raise looks for its corpse */
const _raising = new Map();
/** Corpses raised once; a natural death later clears it. */
const _raised = new Set();
const _exiled = new Map();
const _timers = new Set();

function deps() {
  if (_deps) return _deps;
  return {
    mp: () => (typeof mp === 'undefined' ? null : mp),
    now: () => Date.now(),
    summons: null,
    random: Math.random,
    hasPerk: (characterId, perkId) => require('./skills-service').hasPerk(characterId, perkId),
    isPrisoner: async (characterId) => {
      const rows = await require('./database').query("SELECT 1 FROM prison_records WHERE character_id = ? AND status = 'active' LIMIT 1", [characterId]);
      return rows.length > 0;
    },
    logger: console
  };
}
function api() { return deps().mp(); }
function reader() { if (!_reader) _reader = createReader(api); return _reader; }
function hex(id) { return `0x${(id >>> 0).toString(16)}`; }
function get(id, prop) { try { return api().get(id, prop); } catch { return undefined; } }
function say(actorId, text) { try { commands.sendNotification(actorId, text); } catch { /* gone */ } }
function later(ms, fn) {
  const t = setTimeout(() => { _timers.delete(t); try { fn(); } catch (err) { deps().logger.error('[spell-powers]', err.message); } }, ms);
  _timers.add(t);
  if (typeof t.unref === 'function') t.unref();
}

function isPlayer(id) {
  if (commands.getActiveCharacterData(id)) return true;
  try { const u = api().getUserByActor(id); return Number.isInteger(u) && u >= 0 && u < 0xffff; } catch { return false; }
}
function isSummon(id) { const s = deps().summons; return Boolean(s && s.isSummon(id)); }

/** The highest level the spell works on: its strongest leveled effect. 0 = no limit. */
function capOf(spell) {
  return Math.max(0, ...spell.effects.filter((e) => AREA_TYPES.has(e.type) || [TYPE.REANIMATE, TYPE.RALLY, TYPE.BANISH].includes(e.type)).map((e) => e.mag));
}
function secondsOf(spell) { return Math.max(0, ...spell.effects.map((e) => e.dur)); }
function trapsSouls(spell) { return has(spell, TYPE.SOUL_TRAP) || Boolean(spell.scripts.magicsoultrapfxscript); }
function has(spell, type) { return spell.effects.some((e) => e.type === type); }
function scriptOf(spell, names) { return names.map((n) => spell.scripts[n]).find(Boolean) || null; }
function tooStrong(npc, cap) { return cap > 0 && npc.level > cap; }

/** Every NPC near a point of the caster: [{ id, distance }], nearest first. */
function npcsAround(casterId, range) {
  const from = get(casterId, 'locationalData');
  if (!from || !Array.isArray(from.pos)) return [];
  const out = [];
  for (const id of get(casterId, 'neighbors') || []) {
    if (id === casterId || isPlayer(id)) continue;
    const at = get(id, 'locationalData');
    if (!at || !Array.isArray(at.pos) || at.cellOrWorldDesc !== from.cellOrWorldDesc) continue;
    const distance = Math.hypot(at.pos[0] - from.pos[0], at.pos[1] - from.pos[1], at.pos[2] - from.pos[2]);
    if (distance <= range && get(id, 'isDead') !== undefined && reader().npc(id)) out.push({ id, distance, pos: at.pos });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

// ── Raising the dead ───────────────────────────────────────────────────────

async function raise(casterId, targetId, spellId, spell) {
  const pending = _raising.get(casterId);
  if (pending) pending.done = true;
  if (isPlayer(targetId)) { say(casterId, 'You cannot raise them.'); return false; }
  const npc = reader().npc(targetId);
  if (!npc || !get(targetId, 'isDead') || isSummon(targetId)) return false;
  if ([KEYWORDS.NO_REANIMATE, KEYWORDS.DAEDRA, KEYWORDS.DWARVEN, KEYWORDS.DRAGON, KEYWORDS.GHOST].some((k) => npc.keywords.has(k))) {
    say(casterId, 'This cannot be raised.');
    return false;
  }
  if (_raised.has(targetId)) { say(casterId, 'This body has been raised once already.'); return false; }
  if (tooStrong(npc, capOf(spell))) { say(casterId, 'This body is too powerful for your spell.'); return false; }
  _raised.add(targetId);
  const ok = await deps().summons.adopt(casterId, targetId, { seconds: secondsOf(spell), spellId, kind: 'raised' });
  if (!ok) _raised.delete(targetId);
  return ok;
}

/** The corpse the caster looks at. */
function corpseAimedAt(casterId) {
  const from = get(casterId, 'locationalData');
  const facing = from && Array.isArray(from.rot) ? Number(from.rot[2]) || 0 : 0;
  let best = null;
  for (const n of npcsAround(casterId, RAISE_RANGE)) {
    if (!get(n.id, 'isDead')) continue;
    const to = (Math.atan2(n.pos[0] - from.pos[0], n.pos[1] - from.pos[1]) * 180) / Math.PI;
    const off = Math.abs(((to - facing + 540) % 360) - 180);
    if (off > RAISE_ANGLE && n.distance > 150) continue;
    const score = off * 20 + n.distance;
    if (!best || score < best.score) best = { id: n.id, score };
  }
  return best ? best.id : null;
}

// ── Command, banish, exile ─────────────────────────────────────────────────

async function command(casterId, targetId, spellId, spell, quiet) {
  if (isPlayer(targetId) || isSummon(targetId) || get(targetId, 'isDead')) return false;
  const npc = reader().npc(targetId);
  if (!npc) return false;
  if (MINDLESS.some((k) => npc.keywords.has(k))) { if (!quiet) say(casterId, 'It has no mind to command.'); return false; }
  if (tooStrong(npc, capOf(spell))) { if (!quiet) say(casterId, 'Its will is too strong for your spell.'); return false; }
  return deps().summons.adopt(casterId, targetId, { seconds: secondsOf(spell), spellId, kind: 'commanded' });
}

function banish(casterId, targetId, spell) {
  if (isPlayer(targetId)) return false;
  const npc = reader().npc(targetId);
  if (!npc) return false;
  const summon = isSummon(targetId);
  if (!summon && !npc.keywords.has(KEYWORDS.DAEDRA)) return false;
  if (tooStrong(npc, capOf(spell))) { say(casterId, 'It is too powerful to banish.'); return false; }
  if (summon) deps().summons.dismiss(targetId, 'banished');
  else if (!get(targetId, 'isDead')) api().set(targetId, 'isDead', true);
  return true;
}

function exile(casterId, targetId, spell, props) {
  if (isPlayer(targetId) || isSummon(targetId) || _exiled.has(targetId) || get(targetId, 'isDead')) return false;
  const npc = reader().npc(targetId);
  if (!npc || tooStrong(npc, capOf(spell))) return false;
  const seconds = Number(props.TVR_Duration) > 0 ? Math.min(Number(props.TVR_Duration), 120) : 15;
  api().set(targetId, EXILED_INDEX, 'yes');
  api().set(targetId, 'isDisabled', true);
  _exiled.set(targetId, true);
  later(seconds * 1000, () => bringBack(targetId));
  return true;
}
function bringBack(id) {
  _exiled.delete(id);
  try { api().set(id, 'isDisabled', false); api().set(id, EXILED_INDEX, ''); } catch { /* gone */ }
}

// ── Conditions ─────────────────────────────────────────────────────────────

const FN = Object.freeze({ DEAD: 46, RACE: 69, IS_ID: 72, GLOBAL: 74, RANDOM: 77, LEVEL: 80, EFFECT: 214, PERK: 448, KEYWORD: 560, VALUE_SHARE: 640 });
const RUN_CASTER = 1;
const PLAYER_BASE = 7;
const POOLS = { 24: 'health', 25: 'magicka', 26: 'stamina' };

function raceOf(id) { const look = get(id, 'appearance'); return (look && Number(look.raceId)) || 0; }
function keywordsOf(id) {
  if (!isPlayer(id)) { const npc = reader().npc(id); return npc ? npc.keywords : null; }
  const race = raceOf(id);
  return race ? reader().raceKeywords(race) : new Set([KEYWORDS.PERSON]);
}
function hasPerk(id, perkId) {
  const character = commands.getActiveCharacterData(id);
  return Boolean(character && deps().hasPerk(character.characterId, perkId));
}

/** What the game would answer for one condition, or undefined when the server cannot tell. */
function answer(c, targetId, casterId) {
  if (c.run > RUN_CASTER) return c.fn === FN.LEVEL ? 1 : undefined;
  const who = c.run === RUN_CASTER ? casterId : targetId;
  switch (c.fn) {
    case FN.KEYWORD: { const has = keywordsOf(who); return has ? Number(has.has(c.form)) : undefined; }
    case FN.PERK: return Number(hasPerk(who, c.form));
    case FN.DEAD: return Number(Boolean(get(who, 'isDead')));
    case FN.IS_ID: return c.param === PLAYER_BASE ? Number(isPlayer(who)) : undefined;
    case FN.RACE: return isPlayer(who) && raceOf(who) ? Number(raceOf(who) === c.form) : undefined;
    case FN.GLOBAL: return reader().globalValue(c.form);
    case FN.RANDOM: return Math.floor(deps().random() * 100);
    case FN.EFFECT: return magicEffects.hasEffect(who, c.form) ? 1 : undefined;
    case FN.VALUE_SHARE: { const p = get(who, 'percentages'); return p && POOLS[c.param] ? Number(p[POOLS[c.param]]) : undefined; }
    default: return undefined;
  }
}

function effectApplies(effect, targetId, casterId) {
  const ask = (c) => answer(c, targetId, casterId);
  return conditionsMet(effect.conditions || [], ask, reader().globalValue) && conditionsMet(effect.own || [], ask, reader().globalValue);
}

/** Asked by the server before a spell's effect does anything. False: not on this target. */
function onEffect(targetId, casterId, spellId, index) {
  const spell = reader().spell(spellId);
  const effect = spell && spell.effects.find((e) => e.place === index);
  return !effect || effectApplies(effect, targetId, casterId);
}

// ── Hits ───────────────────────────────────────────────────────────────────

/** Every spell hit, before its lasting effects. False: the spell does nothing to this target. */
function onHit(targetId, casterId, spellId) {
  const spell = reader().spell(spellId);
  if (!spell) return undefined;

  if (has(spell, TYPE.TURN_UNDEAD)) {
    const npc = isPlayer(targetId) ? null : reader().npc(targetId);
    if (!npc || !(npc.keywords.has(KEYWORDS.UNDEAD) || npc.keywords.has(KEYWORDS.GHOST)) || tooStrong(npc, capOf(spell))) return false;
  }
  if (!commands.getActiveCharacterData(casterId)) return undefined;

  if (has(spell, TYPE.REANIMATE)) {
    raise(casterId, targetId, spellId, spell).catch((err) => deps().logger.error('[spell-powers] raise:', err.message));
    return false;
  }
  if (has(spell, TYPE.BANISH)) { banish(casterId, targetId, spell); return undefined; }
  if (scriptOf(spell, COMMAND_SCRIPTS)) {
    command(casterId, targetId, spellId, spell).catch((err) => deps().logger.error('[spell-powers] command:', err.message));
    return undefined;
  }
  const away = spell.scripts[EXILE_SCRIPT];
  if (away) { exile(casterId, targetId, spell, away); return undefined; }

  const trap = trapsSouls(spell);
  const berry = spell.scripts.tvr_addgoodberry_script;
  if ((trap || berry) && !isPlayer(targetId) && !isSummon(targetId) && !get(targetId, 'isDead')) {
    _onDeath.set(targetId, {
      caster: casterId, until: deps().now() + Math.max(5, secondsOf(spell)) * 1000,
      soul: Boolean(trap), berry: berry ? Number(berry.TVR_Healing_Potion_Goodberry) || 0 : 0
    });
  }
  return undefined;
}

/** What the enchantment of the weapon in hand does, or null. */
function weaponMagic(actorId, weaponId) {
  const eq = get(actorId, 'equipment');
  const worn = ((eq && eq.inv && eq.inv.entries) || []).find((e) => e && (e.baseId >>> 0) === weaponId && (e.worn || e.wornLeft) && (e.enchantment || e.enchantmentId));
  // Worn gear comes from the player's game: the server has to have it too.
  const inv = worn && get(actorId, 'inventory');
  const own = worn && ((inv && inv.entries) || []).find((e) => (e.baseId >>> 0) === weaponId && (e.enchantment || '') === (worn.enchantment || '') && (e.enchantmentId || 0) === (worn.enchantmentId || 0));
  if (own && own.enchantment) return reader().effectsOfText(own.enchantment);
  if (own && own.enchantmentId) return reader().spell(own.enchantmentId >>> 0);
  return reader().spell(reader().enchantmentOf(weaponId));
}

/** A weapon with Soul Trap on it. The killing blow is told after the death. */
function onWeaponHit(targetId, aggressorId, source) {
  if (!commands.getActiveCharacterData(aggressorId) || isPlayer(targetId) || isSummon(targetId)) return;
  const died = _justDied.get(targetId);
  _justDied.delete(targetId);
  const dead = get(targetId, 'isDead');
  if (dead && !(deps().now() - died < KILLING_BLOW_MS)) return;
  const magic = weaponMagic(aggressorId, source);
  if (!magic || !trapsSouls(magic)) return;
  if (dead) { trapSoul(aggressorId, targetId); return; }
  _onDeath.set(targetId, { caster: aggressorId, until: deps().now() + Math.max(5, secondsOf(magic)) * 1000, soul: true, berry: 0 });
}

// ── What a death gives ─────────────────────────────────────────────────────

function soulSize(level) { return level >= 38 ? 4 : level >= 28 ? 3 : level >= 16 ? 2 : level >= 4 ? 1 : 0; }

function countOf(actorId, baseId) {
  const inv = get(actorId, 'inventory');
  return ((inv && inv.entries) || []).filter((e) => e.baseId === baseId).reduce((n, e) => n + e.count, 0);
}

/** Turns carried items into others. What the player carries counts, looted things included. */
function swap(actorId, take, takeCount, give, giveCount) {
  if (!take || !give || countOf(actorId, take) < takeCount) return false;
  const inv = get(actorId, 'inventory');
  let left = takeCount;
  const entries = [];
  for (const e of inv.entries) {
    const gone = e.baseId === take ? Math.min(left, e.count) : 0;
    left -= gone;
    if (e.count > gone) entries.push(gone ? { ...e, count: e.count - gone } : e);
  }
  const plain = entries.findIndex((e) => e.baseId === give && Object.keys(e).every((k) => k === 'baseId' || k === 'count'));
  if (plain >= 0) entries[plain] = { ...entries[plain], count: entries[plain].count + giveCount };
  else entries.push({ baseId: give, count: giveCount });
  api().set(actorId, 'inventory', { ...inv, entries });
  return true;
}

function trapSoul(casterId, targetId) {
  const npc = reader().npc(targetId);
  if (!npc) return false;
  const gems = npc.keywords.has(KEYWORDS.PERSON) ? [BLACK_GEM] : [...SOUL_GEMS.slice(soulSize(npc.level)), BLACK_GEM];
  const gem = gems.find(([empty]) => countOf(casterId, empty) > 0);
  if (!gem) { say(casterId, 'You have no soul gem large enough.'); return false; }
  const ok = swap(casterId, gem[0], 1, gem[1], 1);
  if (ok) say(casterId, 'Soul captured!');
  return ok;
}

function onDeath(actorId) {
  const id = actorId >>> 0;
  if (!isSummon(id)) _raised.delete(id);
  const waiting = _onDeath.get(id);
  _onDeath.delete(id);
  const now = deps().now();
  const soul = Boolean(waiting && waiting.soul && now <= waiting.until);
  if (!soul) {
    for (const [other, at] of _justDied) if (now - at > KILLING_BLOW_MS) _justDied.delete(other);
    _justDied.set(id, now);
  }
  if (!waiting || now > waiting.until) return;
  if (soul) trapSoul(waiting.caster, id);
  if (waiting.berry) {
    // After the death items are in.
    later(300, () => {
      const inv = get(id, 'inventory');
      if (inv && get(id, 'isDead')) api().set(id, 'inventory', { ...inv, entries: [...(inv.entries || []), { baseId: waiting.berry, count: 1 }] });
    });
  }
}

// ── Teleports ──────────────────────────────────────────────────────────────

function markerPlace(markerId) {
  if (!_markers) {
    _markers = new Map();
    for (const [desc, place] of Object.entries(MARKERS)) {
      try { _markers.set(api().getIdFromDesc(desc) >>> 0, place); } catch { /* plugin not loaded */ }
    }
  }
  return _markers.get(markerId) || null;
}
function placeOf(actorId) {
  const at = get(actorId, 'locationalData');
  return at && Array.isArray(at.pos) ? { cellOrWorldDesc: at.cellOrWorldDesc, pos: [...at.pos], rot: [0, 0, Number(at.rot && at.rot[2]) || 0] } : null;
}

async function teleport(casterId, place) {
  const character = commands.getActiveCharacterData(casterId);
  if (!character || !place) return false;
  if (await deps().isPrisoner(character.characterId)) { say(casterId, 'The walls of the jail hold your magic back.'); return false; }
  later(TELEPORT_MS, () => {
    if (commands.getActiveCharacterData(casterId) !== character || get(casterId, 'isDead')) return;
    api().set(casterId, 'locationalData', { ...place, pos: [...place.pos], rot: [...place.rot] });
  });
  return true;
}

function saveMark(casterId, markerId, place) {
  api().set(casterId, MARKS_PROPERTY, { ...(get(casterId, MARKS_PROPERTY) || {}), [markerId.toString(16)]: place });
}
function markOf(casterId, markerId) { return (get(casterId, MARKS_PROPERTY) || {})[markerId.toString(16)] || null; }

// ── Casts ──────────────────────────────────────────────────────────────────

async function onCast(casterId, spellId) {
  const character = commands.getActiveCharacterData(casterId);
  if (!character || !spellId) return;
  const spell = reader().spell(spellId);
  if (!spell) return;
  const key = `${casterId}:${spellId}`;
  const now = deps().now();
  if (now - (_lastCast.get(key) || 0) < DOUBLE_CAST_MS) return;
  if (_lastCast.size > 2000) _lastCast.clear();
  _lastCast.set(key, now);

  if (spell.delivery === DELIVERY_SELF) magicEffects.noteArmor(casterId, spellId, spell.effects.filter((e) => effectApplies(e, casterId, casterId)));

  if (has(spell, TYPE.REANIMATE)) {
    const pending = { done: false };
    _raising.set(casterId, pending);
    later(RAISE_WAIT_MS, () => {
      if (_raising.get(casterId) === pending) _raising.delete(casterId);
      if (pending.done) return;
      const corpse = corpseAimedAt(casterId);
      if (corpse) raise(casterId, corpse, spellId, spell).catch((err) => deps().logger.error('[spell-powers] raise:', err.message));
    });
    return;
  }

  const ore = spell.scripts.transmutemineralscript;
  if (ore) {
    const done = swap(casterId, ore.Ore01, 2, ore.Ore02, 1) || swap(casterId, ore.Ore02, 2, ore.Ore03, 1);
    if (!done) say(casterId, 'You have no ore to transmute.');
    return;
  }
  const bread = spell.scripts.mag_transmutebread_script;
  if (bread) {
    if (!swap(casterId, bread.Firewood, 1, bread.BreadLoaf, 1)) say(casterId, 'You have no firewood to transmute.');
    return;
  }

  const mark = spell.scripts[MARK_SCRIPT];
  if (mark) {
    const here = placeOf(casterId);
    if (here) { saveMark(casterId, mark.XMarker >>> 0, here); say(casterId, 'You mark this place.'); }
    return;
  }
  const recall = spell.scripts[RECALL_SCRIPT];
  if (recall) {
    const place = markOf(casterId, recall.XMarker >>> 0);
    if (place) await teleport(casterId, place); else say(casterId, 'You have not marked a place yet.');
    return;
  }
  const gate = scriptOf(spell, TELEPORT_SCRIPTS);
  if (gate) {
    const place = markerPlace(gate.TeleportMarker >>> 0);
    if (place) await teleport(casterId, place);
    else deps().logger.error(`[spell-powers] ${hex(spellId)}: no place known for marker ${hex(gate.TeleportMarker)}`);
    return;
  }

  if (spell.scripts[SHIFT_SCRIPT]) {
    const here = placeOf(casterId);
    if (!here) return;
    if (here.cellOrWorldDesc === SHIFT_PLACE.cellOrWorldDesc) {
      const back = markOf(casterId, 1);
      if (back) await teleport(casterId, back); else say(casterId, 'There is no place to shift back to.');
    } else if (await teleport(casterId, SHIFT_PLACE)) saveMark(casterId, 1, here);
    return;
  }

  // Spells that act around the caster.
  if (spell.delivery !== DELIVERY_SELF) return;
  const around = spell.effects.filter((e) => e.area > 0);
  if (!around.length) return;
  const mind = around.filter((e) => AREA_TYPES.has(e.type));
  const commanding = scriptOf(spell, COMMAND_SCRIPTS);
  const away = spell.scripts[EXILE_SCRIPT];
  if (!mind.length && !commanding && !away) return;
  const range = Math.max(...(commanding || away || !mind.length ? around : mind).map((e) => e.area)) * FOOT;
  const cap = capOf(spell);
  const turning = has(spell, TYPE.TURN_UNDEAD);
  let commanded = 0;
  for (const { id } of npcsAround(casterId, range)) {
    if (get(id, 'isDead') || isSummon(id)) continue;
    if (commanding) {
      if (commanded < MAX_COMMANDED && await command(casterId, id, spellId, spell, true)) commanded++;
      continue;
    }
    if (away) { exile(casterId, id, spell, away); continue; }
    const npc = reader().npc(id);
    if (tooStrong(npc, cap)) continue;
    const undead = npc.keywords.has(KEYWORDS.UNDEAD) || npc.keywords.has(KEYWORDS.GHOST);
    if (turning ? !undead : MINDLESS.some((k) => npc.keywords.has(k))) continue;
    magicEffects.apply(id, casterId, spellId, mind);
  }
}

function initialize(d) {
  _deps = { ...deps(), ...(d || {}) };
  _reader = createReader(api);
  _markers = null;
  magicEffects.setHitFilter(onHit);
  try { deathEvents.subscribe(NAME, (actorId) => { onDeath(actorId); }); } catch { /* already */ }
  weaponHits.subscribe(NAME, onWeaponHit);
  const m = api();
  if (m) m.onSpellEffect = (targetId, casterId, spellId, index) => {
    try { return onEffect(targetId >>> 0, casterId >>> 0, spellId >>> 0, index); } catch (err) {
      deps().logger.error('[spell-powers] conditions:', err.message);
      return true;
    }
  };
  let left = [];
  try { left = Array.from(m.findFormsByPropertyValue(EXILED_INDEX, 'yes') || []); } catch { left = []; }
  for (const id of left) bringBack(id >>> 0);
}

function shutdown() {
  const m = api();
  if (m && m.onSpellEffect) m.onSpellEffect = undefined;
  magicEffects.setHitFilter(null);
  deathEvents.unsubscribe(NAME);
  weaponHits.unsubscribe(NAME);
  _justDied.clear();
  for (const id of [..._exiled.keys()]) bringBack(id);
  for (const t of _timers) clearTimeout(t);
  _timers.clear();
  _exiled.clear();
  for (const c of [_onDeath, _lastCast, _raising, _raised]) c.clear();
  _deps = null;
}

module.exports = { MARKERS, SOUL_GEMS, BLACK_GEM, onCast, onHit, onEffect, onWeaponHit, onDeath, corpseAimedAt, initialize, shutdown };
