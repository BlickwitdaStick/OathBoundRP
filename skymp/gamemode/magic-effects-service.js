'use strict';

/**
 * Spell effects everyone sees the same way.
 *
 * The server (OnSpellHit) applies the health, stamina and magicka part of a
 * spell itself and reports every hit here with the spell's effects. This keeps
 * the effects that last on each actor in the obMagicFx property:
 *  - every game around shows their hit shader (burning, frost, shock,
 *    paralysis glow) on its copy for the time left, late arrivals included;
 *  - the game that controls the actor (the player's own, or the one running an
 *    NPC) applies what changes it: paralysis, slows, staggers
 *   (Unrelenting Force too), throws (Force Rune, the wind spells), disarms,
 *    changed values (Oakflesh on Other, Corrode Armor, resistances), and for
 *    NPCs calm, fear and frenzy.
 * Before, all of that only happened in the caster's game.
 *
 * A changed value comes from the spell itself where that is possible, so it is
 * in the player's Active Effects; otherwise the value is changed directly.
 * Armor from spells is also kept in private.obSpellArmor, which the server adds
 * to the worn armor when it counts a weapon's damage.
 *
 * Some spells put a look on the body while they are in hand (the shadow, frost
 * and conjuration ones). The game leaves it on when the hand changes in a way
 * it did not do itself, so it is taken off here.
 *
 * Slows do not add up: the strongest one counts, and movement speed is kept at
 * MIN_SPEED or more whatever else slows the actor. Below zero the game moves
 * it backwards at any speed.
 *
 * Another character played without closing the game is the same player to
 * Skyrim, so its spell effects stay: the player's game remembers the spells
 * that hit it and the ones it cast, ends the first when their time is over and
 * all of them when the character changes.
 *
 * The game can also leave a spell on an actor long after its time. The client
 * counts the time of every timed spell effect itself (sp.endOldEffects) and
 * ends what is left over, on the player and on the actors around; what it ended
 * on the player comes back here for the log.
 */

const { createReader } = require('./core/spell-records');

const MODULE_ID = 'magic-effects';
const PROPERTY = 'obMagicFx';
const MAX_EFFECTS = 12;
const MAX_SECONDS = 120;

// MGEF archetypes (Skyrim numbering).
const TYPE = Object.freeze({ VALUE_MOD: 0, CALM: 6, DEMORALIZE: 7, FRENZY: 8, DISARM: 9, DUAL: 5, PARALYSIS: 21, TURN_UNDEAD: 24, STAGGER: 33, PEAK_VALUE_MOD: 34 });
/** Statuses that happen once, the moment the spell hits. */
const ONCE = new Set(['stagger', 'disarm', 'push']);
const ONCE_SECONDS = 1.5;
/** Long enough to be back on their feet. */
const PUSH_SECONDS = 4;
/** Scripts that throw whoever the spell hits, and where they keep how hard. */
const PUSH_SCRIPTS = Object.freeze({ bskforcerunemagiceffectscript: 'PushForce', bskspellwindthrowscript: 'Strength' });
const MAX_PUSH = 100;
// Actor values (Skyrim numbering).
const AV_SPEED_MULT = 30;
const AV_ARMOR = 39;
/** Values a spell can change for a while, by the names scripts use. Health, stamina and magicka are the server's. */
const VALUE_NAMES = Object.freeze({
  6: 'OneHanded', 7: 'TwoHanded', 8: 'Marksman', 9: 'Block', 10: 'Smithing', 11: 'HeavyArmor', 12: 'LightArmor', 13: 'Pickpocket', 14: 'Lockpicking',
  15: 'Sneak', 16: 'Alchemy', 17: 'Speechcraft', 18: 'Alteration', 19: 'Conjuration', 20: 'Destruction', 21: 'Illusion', 22: 'Restoration', 23: 'Enchanting',
  27: 'HealRate', 28: 'MagickaRate', 29: 'StaminaRate', 30: 'SpeedMult', 32: 'CarryWeight', 33: 'CritChance', 34: 'MeleeDamage', 35: 'UnarmedDamage',
  39: 'DamageResist', 40: 'PoisonResist', 41: 'FireResist', 42: 'ElectricResist', 43: 'FrostResist', 44: 'MagicResist', 45: 'DiseaseResist',
  154: 'AttackDamageMult', 155: 'HealRateMult', 156: 'MagickaRateMult', 157: 'StaminaRateMult'
});
/** Shorter ones are the ticks of a cloak or a stream. */
const MIN_VALUE_SECONDS = 3;
const ARMOR_PROPERTY = 'private.obSpellArmor';
/** Looks a spell puts on the body while it is in hand (EquipAbility of its effects). */
const HAND_LOOKS = Object.freeze([
  [0x44f59, 'Skyrim.esm'], [0x225bf, 'Skyrim.esm'], [0x225ae, 'Skyrim.esm'], [0x80e34, 'Skyrim.esm'], [0x592d8, 'Skyrim.esm'], [0xb92ce, 'Skyrim.esm'],
  [0x10e3d1, 'Skyrim.esm'], [0x10cdcd, 'Skyrim.esm'], [0x31855, 'Dragonborn.esm'], [0x265a5, 'Dragonborn.esm'], [0x2a758, 'Dragonborn.esm'],
  [0xac45, 'BSAssets.esm'], [0xe3e1b2, 'MysticismMagic.esp'],
  [0x11c6bc, 'Triumvirate - Mage Archetypes.esp'], [0x6fb2, 'Triumvirate - Mage Archetypes.esp'], [0x91919, 'Triumvirate - Mage Archetypes.esp'],
  [0x6fa4, 'Triumvirate - Mage Archetypes.esp'], [0x85581, 'Triumvirate - Mage Archetypes.esp'], [0x381aef, 'Triumvirate - Mage Archetypes.esp'],
  [0x3c89d8, 'Triumvirate - Mage Archetypes.esp'], [0x5e789, 'Triumvirate - Mage Archetypes.esp']
]);
/** Movement speed (100 is normal) that slows never go under. */
const MIN_SPEED = 25;
/** The game ends a spell by itself; ours only acts this long after. */
const GRACE_MS = 2000;
const OLD_EVENT = '_onObOldEffects';
const MAX_LINES = 10;

const OLD_SNIPPET = `
  var next = 0;
  ctx.sp.on('update', function () {
    var now = Date.now();
    if (now < next || typeof ctx.sp.endOldEffects !== 'function') return;
    next = now + 1000;
    try {
      var lines = ctx.sp.endOldEffects(0x14);
      if (lines.length) ctx.sendEvent(lines.slice(0, ${MAX_LINES}));
    } catch (err) {}
  });
`;

/** Runs in the owner's game (owner = true) or around it (owner = false). */
function makeSnippet(owner) {
  return `
  var sp = ctx.sp;
  var v = ctx.value;
  var actor = ${owner ? 'sp.Game.getPlayer()' : 'sp.Actor.from(ctx.refr)'};
  if (!actor) return;
  var all = sp.storage['obMagicFx'];
  if (!all) { all = {}; sp.storage['obMagicFx'] = all; }
${owner ? `  // A game load puts the player's values back by itself: forget what was
  // applied, or taking it back later would leave them faster for good.
  if (!sp.storage['obMagicFxLoad'] && typeof sp.on === 'function') {
    sp.storage['obMagicFxLoad'] = true;
    sp.on('loadGame', function () { var a = sp.storage['obMagicFx']; if (a) delete a.self; sp.storage['obMagicFxSpells'] = {}; });
  }
  // Spells on this player: id -> when it has to be over (0: their own cast).
  if (!sp.storage['obMagicFxSpells']) sp.storage['obMagicFxSpells'] = {};
  if (!sp.storage['obMagicFxSpellEvents'] && typeof sp.on === 'function') {
    sp.storage['obMagicFxSpellEvents'] = true;
    sp.on('hit', function (e) {
      try {
        if (!e.target || !e.source || e.target.getFormID() !== 0x14) return;
        var spell = sp.Spell.from(e.source);
        if (!spell) return;
        var own = !!e.aggressor && e.aggressor.getFormID() === 0x14;
        var seconds = 0;
        for (var n = 0; n < spell.getNumEffects(); n++) seconds = Math.max(seconds, spell.getNthEffectDuration(n));
        if (seconds > 0) sp.storage['obMagicFxSpells'][spell.getFormID()] = own ? 0 : Date.now() + seconds * 1000 + ${GRACE_MS};
      } catch (err) {}
    });
    sp.on('spellCast', function (e) {
      try {
        if (e.caster && e.spell && e.caster.getFormID() === 0x14) sp.storage['obMagicFxSpells'][e.spell.getFormID()] = 0;
      } catch (err) {}
    });
  }
  var endSpell = function (id) {
    delete sp.storage['obMagicFxSpells'][id];
    try { var gone = sp.Spell.from(sp.Game.getFormEx(Number(id))); if (gone) actor.dispelSpell(gone); } catch (err) {}
  };
` : ''}  var key = ${owner ? "'self'" : 'actor.getFormID()'};
  var st = all[key];
  if (!st) { st = { v: -1, on: {} }; all[key] = st; }
  var now = Date.now();

  // NPCs placed by a plugin are hosted under their id + 0x100000000.
  var controls = ${owner ? 'true' : "!!(v && !v.pc && Array.isArray(sp.storage['hosted']) && (sp.storage['hosted'].indexOf(v.id) !== -1 || sp.storage['hosted'].indexOf(v.id + 0x100000000) !== -1))"};

  var undo = function (e) {
    try {
      if (e.did) {
        actor.modActorValue(e.did[0], -e.did[1]);
        if (e.did[0] === 'SpeedMult') { actor.modActorValue('CarryWeight', 0.1); actor.modActorValue('CarryWeight', -0.1); }
      }
      if (e.para) actor.setActorValue('Paralysis', 0);
      if (e.aggr !== undefined) actor.setActorValue('Aggression', e.aggr);
      if (e.conf !== undefined) actor.setActorValue('Confidence', e.conf);
      if (e.frenzy !== undefined) actor.setActorValue('Aggression', e.frenzy);
    } catch (err) {}
  };

${owner ? `  // Another character: nothing of the last one comes along.
  if (v && v.id !== undefined && st.id !== v.id) {
    if (st.id !== undefined) {
      for (var o in st.on) undo(st.on[o]);
      st.on = {}; st.v = -1;
      for (var c in sp.storage['obMagicFxSpells']) endSpell(c);
    }
    st.id = v.id;
  }
  for (var t in sp.storage['obMagicFxSpells']) {
    var over = sp.storage['obMagicFxSpells'][t];
    if (over && now >= over) endSpell(t);
  }

` : ''}${owner ? '' : `  if (typeof sp.endOldEffects === 'function' && (!st.oldAt || now - st.oldAt >= 1000)) {
    st.oldAt = now;
    try { sp.endOldEffects(actor.getFormID()); } catch (err) {}
  }
`}  if (v && v.list && st.v !== v.v) {
    st.v = v.v;
    // The server's list is what counts: what it no longer has is over.
    var listed = {};
    for (var j = 0; j < v.list.length; j++) listed[v.list[j].k] = true;
    for (var g in st.on) { if (!listed[g]) { undo(st.on[g]); delete st.on[g]; } }
    for (var i = 0; i < v.list.length; i++) {
      var f = v.list[i];
      var left = f.left;
      if (left <= 250) continue;
      var had = st.on[f.k];
      if (had) {
        // The same effect again: only its time changes.
        var longer = now + left > had.end + 500;
        if (longer || now + left < had.end - 500) had.end = now + left;
        continue;
      }
      var e = { end: now + left };
      try {
        if (f.sh) e.shader = f.sh;
        if (controls && f.st === 'para') {
          actor.setActorValue('Paralysis', 1); e.para = true;
        } else if (f.st === 'slow' && f.mag > 0) {
          e.slow = f.mag;
        } else if (controls && f.st === 'calm' && !v.pc) {
          e.aggr = actor.getBaseActorValue('Aggression');
          actor.setActorValue('Aggression', 0); actor.stopCombat();
        } else if (controls && f.st === 'fear' && !v.pc) {
          e.conf = actor.getBaseActorValue('Confidence');
          actor.setActorValue('Confidence', 0);
        } else if (controls && f.st === 'frenzy' && !v.pc) {
          e.frenzy = actor.getBaseActorValue('Aggression');
          actor.setActorValue('Aggression', 3);
        } else if (controls && f.st === 'stagger') {
          sp.Debug.sendAnimationEvent(actor, 'staggerStart');
        } else if (controls && f.st === 'push') {
          if (!actor.isDead() && !actor.isOnMount()) {
            var by = f.by ? sp.ObjectReference.from(sp.Game.getFormEx(ctx.getFormIdInClientFormat(f.by))) : null;
            (by || actor).pushActorAway(actor, f.mag);
          }
        } else if (controls && f.st === 'val') {
          e.val = f; e.valAt = now + 600;
        } else if (controls && f.st === 'disarm') {
          var held = actor.getEquippedWeapon(false);
          if (held) actor.unequipItem(held, false, true);
        }
      } catch (err) {}
      st.on[f.k] = e;
    }
  }

  for (var k in st.on) {
    if (now >= st.on[k].end) { undo(st.on[k]); delete st.on[k]; }
  }

  // Changed values: the spell may have reached the actor in this game too.
  // If not it is put on them, and if that does nothing the value is changed.
  for (var w in st.on) {
    var c = st.on[w];
    if (!c.val || now < c.valAt) continue;
    try {
      var kind = sp.MagicEffect.from(sp.Game.getFormEx(c.val.mg));
      if (kind && actor.hasMagicEffect(kind)) { c.val = null; continue; }
      var from = c.val.real && !c.tried && c.val.by ? sp.Actor.from(sp.Game.getFormEx(ctx.getFormIdInClientFormat(c.val.by))) : null;
      var what = from ? sp.Spell.from(sp.Game.getFormEx(c.val.sp)) : null;
      if (what) {
        if (!st.put) st.put = {};
        // One cast brings all effects of the spell.
        if (!(now - st.put[c.val.sp] < 1000)) { st.put[c.val.sp] = now; from.doCombatSpellApply(what, actor); }
        c.tried = true; c.valAt = now + 800;
        continue;
      }
      if (c.val.av) {
        actor.modActorValue(c.val.av, c.val.mag);
        c.did = [c.val.av, c.val.mag];
        if (c.val.av === 'SpeedMult') { actor.modActorValue('CarryWeight', 0.1); actor.modActorValue('CarryWeight', -0.1); }
      }
    } catch (err) {}
    c.val = null;
  }

  // One shader of a kind at a time, however many effects ask for it. Started
  // again with every hit they piled up on the actor and slowed the game down.
  if (!st.sh) st.sh = {};
  var ends = {};
  for (var h in st.on) { var x = st.on[h]; if (x.shader && !(ends[x.shader] >= x.end)) ends[x.shader] = x.end; }
  for (var d in ends) {
    if (!(st.sh[d] > now + 100) && ends[d] > now + 100) {
      st.sh[d] = ends[d];
      try { var glow = sp.EffectShader.from(sp.Game.getFormEx(Number(d))); if (glow) glow.play(actor, (ends[d] - now) / 1000); } catch (err) {}
    }
  }
  for (var u in st.sh) {
    if (ends[u]) continue;
    delete st.sh[u];
    try { var dim = sp.EffectShader.from(sp.Game.getFormEx(Number(u))); if (dim) dim.stop(actor); } catch (err) {}
  }

  // Looks of spells no longer in hand. Twice in a row: the hand may be changing.
  if (${owner ? 'true' : 'v && v.pc'} && sp.MagicEffect && (!st.lookAt || now - st.lookAt >= 1000)) {
    st.lookAt = now;
    try {
      var looks = sp.storage['obHandLooks'];
      if (!looks) {
        looks = [];
        var known = ${JSON.stringify(HAND_LOOKS)};
        for (var q = 0; q < known.length; q++) {
          var ability = sp.Spell.from(sp.Game.getFormFromFile(known[q][0], known[q][1]));
          if (ability) looks.push([ability.getFormID(), ability.getNthEffectMagicEffect(0).getFormID()]);
        }
        sp.storage['obHandLooks'] = looks;
      }
      var inHand = {};
      for (var side = 0; side < 2; side++) {
        var holds = actor.getEquippedSpell(side);
        for (var m = 0; holds && m < holds.getNumEffects(); m++) {
          var part = holds.getNthEffectMagicEffect(m);
          var gives = part ? part.getEquipAbility() : null;
          if (gives) inHand[gives.getFormID()] = true;
        }
      }
      var stray = {};
      for (var p = 0; p < looks.length; p++) {
        if (inHand[looks[p][0]] || !actor.hasMagicEffect(sp.MagicEffect.from(sp.Game.getFormEx(looks[p][1])))) continue;
        stray[looks[p][0]] = true;
        if (st.stray && st.stray[looks[p][0]]) {
          var off = sp.Spell.from(sp.Game.getFormEx(looks[p][0]));
          actor.removeSpell(off); actor.dispelSpell(off);
        }
      }
      st.stray = stray;
    } catch (err) {}
  }

  // Movement speed. st.slow is what is taken off now; it goes negative (speed
  // given back) when the game's own slows alone would go under the minimum.
  var slow = 0;
  for (var s in st.on) { if (st.on[s].slow > slow) slow = st.on[s].slow; }
  var taken = st.slow || 0;
  if ((${owner ? 'true' : 'slow || taken'}) && (!st.slowAt || now - st.slowAt >= 250)) {
    st.slowAt = now;
    var want = 0;
    if (controls) want = Math.min(slow, actor.getActorValue('SpeedMult') + taken - ${MIN_SPEED});
    if (Math.abs(want - taken) > 0.5 || (want === 0 && taken !== 0)) {
      actor.modActorValue('SpeedMult', taken - want);
      st.slow = want;
      // The game reads the new speed when the carry weight changes.
      actor.modActorValue('CarryWeight', 0.1); actor.modActorValue('CarryWeight', -0.1);
    }
  }
`;
}

const UPDATE_OWNER = makeSnippet(true);
const UPDATE_NEIGHBOR = makeSnippet(false);

let _deps = null;
/** Sees every hit first; returns false when the spell does nothing to this target. */
let _hitFilter = null;
let _version = 0;
/** @type {Map<number, Array<object>>} actorId -> effects with `endsAt` */
const _active = new Map();
/** actorId -> Map(spellId -> { up, down, endsAt }): armor from spells. */
const _armor = new Map();
/** actorId -> what the server was told last. */
const _armorSet = new Map();
let _reader = null;

function api() {
  if (_deps && _deps.mp) return _deps.mp;
  return typeof mp === 'undefined' ? null : mp;
}

/** What the effect does in the game that controls the target, if anything. */
function statusOf(effect) {
  const type = Number(effect.type);
  if (type === TYPE.PARALYSIS) return 'para';
  if (type === TYPE.CALM) return 'calm';
  // Only undead weak enough for the spell get here (spell-powers-service).
  if (type === TYPE.DEMORALIZE || type === TYPE.TURN_UNDEAD) return 'fear';
  if (type === TYPE.FRENZY) return 'frenzy';
  if (type === TYPE.STAGGER) return 'stagger';
  if (type === TYPE.DISARM) return 'disarm';
  if ((type === TYPE.VALUE_MOD || type === TYPE.PEAK_VALUE_MOD) && Number(effect.av) === AV_SPEED_MULT && effect.hostile) return 'slow';
  if (isValue(effect)) return 'val';
  return '';
}

/** Changes a value of the target for a while (not health, stamina or magicka). */
function isValue(effect) {
  const type = Number(effect.type);
  const av = Number(effect.av);
  return [TYPE.VALUE_MOD, TYPE.DUAL, TYPE.PEAK_VALUE_MOD].includes(type) && av >= 0 && !(av >= 24 && av <= 26)
    && Number(effect.dur) >= MIN_VALUE_SECONDS && Number(effect.mag) > 0;
}

/** How hard the effect throws whoever it hits, 0 for not at all. */
function pushOf(spellId, mgef) {
  if (!_reader) return 0;
  const spell = _reader.spell(spellId);
  const effect = spell && spell.effects.find((e) => e.mgef === mgef);
  for (const [script, prop] of Object.entries(PUSH_SCRIPTS)) {
    const props = effect && effect.scripts[script];
    if (props) return Math.min(Number(props[prop]) || 10, MAX_PUSH);
  }
  return 0;
}

/** The armor a spell gives or takes, from its effects. The spells of one kind do not add up: the strongest counts. */
function noteArmor(actorId, spellId, effects) {
  const parts = effects.filter((e) => isValue(e) && Number(e.av) === AV_ARMOR);
  if (!parts.length) return;
  const sum = (bad) => parts.filter((e) => Boolean(e.hostile) === bad).reduce((n, e) => n + Number(e.mag), 0);
  if (!_armor.has(actorId)) _armor.set(actorId, new Map());
  _armor.get(actorId).set(spellId, { up: sum(false), down: sum(true), endsAt: Date.now() + Math.max(...parts.map((e) => Number(e.dur))) * 1000 });
  publishArmor(actorId);
}

function publishArmor(actorId) {
  const m = api();
  const spells = _armor.get(actorId);
  let up = 0;
  let down = 0;
  for (const [id, s] of spells || []) {
    if (s.endsAt <= Date.now()) spells.delete(id);
    else { up = Math.max(up, s.up); down = Math.max(down, s.down); }
  }
  if (spells && !spells.size) _armor.delete(actorId);
  const armor = up - down;
  if (!m || (_armorSet.get(actorId) || 0) === armor) return;
  if (armor) _armorSet.set(actorId, armor); else _armorSet.delete(actorId);
  try { m.set(actorId, ARMOR_PROPERTY, armor); } catch { /* actor gone */ }
}

/** Whether an effect of this kind is on the actor, as far as the server knows. */
function hasEffect(actorId, mgef) {
  const now = Date.now();
  return (_active.get(actorId) || []).some((e) => e.mgef === mgef && e.endsAt > now);
}

function isPlayer(actorId) {
  const m = api();
  if (!m || typeof m.getUserByActor !== 'function') return false;
  try {
    const user = m.getUserByActor(actorId);
    return Number.isInteger(user) && user >= 0 && user < 0xffff;
  } catch { return false; }
}

function publish(actorId) {
  const m = api();
  if (!m) return;
  const now = Date.now();
  const list = (_active.get(actorId) || []).filter((e) => e.endsAt > now);
  if (list.length) _active.set(actorId, list); else _active.delete(actorId);
  _version = (_version + 1) % 1e9;
  const value = {
    v: _version,
    id: actorId >>> 0,
    pc: isPlayer(actorId),
    list: list.map((e) => ({ k: e.k, sh: e.shader, st: e.status, mag: e.mag, left: e.endsAt - now, ...e.more }))
  };
  try { m.set(actorId, PROPERTY, value); } catch { /* actor gone */ }
}

/**
 * The server's report of a spell hit: (targetId, casterId, spellId, effects).
 * Each effect: { mgef, type, av, mag, dur, hostile, shader, art }.
 */
function onSpellHit(targetId, casterId, spellId, effects) {
  if (!Array.isArray(effects) || !effects.length) return;
  const now = Date.now();
  const list = (_active.get(targetId) || []).filter((e) => e.endsAt > now);
  const safe = require('./god-mode-service').isOn(targetId);
  let changed = false;
  // A spell that only changes values can be put on the target as it is. One
  // that hurts as well would do its damage twice.
  const onlyValues = effects.every((e) => statusOf(e) === 'val');
  if (!(safe && effects.some((e) => e.hostile))) noteArmor(targetId, spellId, effects);
  for (const effect of effects) {
    const force = pushOf(spellId, Number(effect.mgef) >>> 0);
    // Nothing holds or throws someone in god mode.
    let status = safe && effect.hostile ? '' : (force ? 'push' : statusOf(effect));
    // Their own spell already works in their own game.
    if (status === 'val' && targetId === casterId) status = '';
    const seconds = status === 'push' ? PUSH_SECONDS : ONCE.has(status) ? ONCE_SECONDS : Math.min(Number(effect.dur) || 0, MAX_SECONDS);
    if (seconds <= 0) continue;
    const shader = Number(effect.shader) >>> 0;
    if (!status && !shader) continue;
    const endsAt = now + seconds * 1000;
    // The same effect again (a stream, a recast) refreshes its time.
    const same = list.find((e) => e.mgef === effect.mgef && e.spell === spellId);
    if (same) {
      if (endsAt > same.endsAt + 500) { same.endsAt = endsAt; changed = true; }
      continue;
    }
    let mag = Number(effect.mag) || 0;
    let more;
    if (status === 'push') { mag = force; more = { by: casterId }; }
    if (status === 'val') {
      if (effect.hostile) mag = -mag;
      more = { by: casterId, sp: spellId, mg: Number(effect.mgef) >>> 0, av: VALUE_NAMES[Number(effect.av)] || '', real: onlyValues };
    }
    list.push({ k: (spellId >>> 0).toString(16) + ':' + ((Number(effect.mgef) >>> 0).toString(16)), spell: spellId, mgef: effect.mgef, shader, status, mag, more, endsAt });
    changed = true;
  }
  while (list.length > MAX_EFFECTS) list.shift();
  if (!changed) return;
  _active.set(targetId, list);
  publish(targetId);
}

let _timer = null;

/** Players whose game has been given the property since they came in. */
const _greeted = new Set();

/**
 * The client only runs the snippet for actors that have the property, so every
 * player gets one, which also replaces what was saved with the character.
 */
function greetPlayers() {
  const online = new Set(_deps && _deps.listActors ? _deps.listActors() : require('./commands').listActiveActorIds());
  for (const actorId of _greeted) if (!online.has(actorId)) _greeted.delete(actorId);
  for (const actorId of online) {
    if (_greeted.has(actorId)) continue;
    _greeted.add(actorId);
    publish(actorId);
    // What was saved with the character is long over.
    const m = api();
    try { if (!_armor.has(actorId) && m.get(actorId, ARMOR_PROPERTY)) m.set(actorId, ARMOR_PROPERTY, 0); } catch { /* actor gone */ }
  }
}

/** Drops ended effects from the property, so the list stays short. */
function sweep() {
  try { greetPlayers(); } catch (err) { console.error('[magic-effects] could not reach the players:', err.message); }
  const now = Date.now();
  for (const [actorId, list] of _active) {
    if (list.some((e) => e.endsAt <= now)) publish(actorId);
  }
  for (const actorId of [..._armor.keys()]) publishArmor(actorId);
}

function initialize(deps) {
  _deps = deps || null;
  const m = api();
  if (!m) return;
  _reader = createReader(api);
  if (typeof m.makeProperty === 'function') {
    m.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: true, updateOwner: UPDATE_OWNER, updateNeighbor: UPDATE_NEIGHBOR });
  }
  if (typeof m.makeEventSource === 'function') {
    m.makeEventSource(OLD_EVENT, OLD_SNIPPET);
    m[OLD_EVENT] = (actorId, lines) => {
      if (!Array.isArray(lines)) return;
      for (const line of lines.slice(0, MAX_LINES)) console.log(`[magic-effects] 0x${(Number(actorId) >>> 0).toString(16)} ended a spell past its time ${String(line).replace(/[^ -~]/g, '').slice(0, 300)}`);
    };
  }
  m.onSpellHit = (targetId, casterId, spellId, effects) => {
    try {
      if (_hitFilter && _hitFilter(targetId >>> 0, casterId >>> 0, spellId >>> 0, effects) === false) return;
    } catch (err) { console.error('[magic-effects] hit filter:', err.message); }
    try { onSpellHit(targetId >>> 0, casterId >>> 0, spellId >>> 0, effects); } catch (err) {
      console.error('[magic-effects] onSpellHit:', err.message);
    }
  };
  if (!_timer) _timer = setInterval(sweep, 2000);
}

function shutdown() {
  if (_timer) { clearInterval(_timer); _timer = null; }
  const m = api();
  if (m && m.onSpellHit) m.onSpellHit = undefined;
  if (m && m[OLD_EVENT]) m[OLD_EVENT] = undefined;
  _active.clear();
  _greeted.clear();
  _armor.clear();
  _armorSet.clear();
}

module.exports = {
  MODULE_ID,
  PROPERTY,
  MIN_SPEED,
  OLD_EVENT,
  OLD_SNIPPET,
  UPDATE_OWNER,
  UPDATE_NEIGHBOR,
  ARMOR_PROPERTY,
  statusOf,
  noteArmor,
  hasEffect,
  initialize,
  shutdown,
  setHitFilter: (fn) => { _hitFilter = typeof fn === 'function' ? fn : null; },
  apply: onSpellHit,
  stagger: (targetId, byId) => onSpellHit(targetId, byId, 0, [{ mgef: 0, type: TYPE.STAGGER, av: 0, mag: 1, dur: 1, hostile: true, shader: 0 }]),
  _onSpellHit: onSpellHit,
  _sweep: sweep,
  _active
};
