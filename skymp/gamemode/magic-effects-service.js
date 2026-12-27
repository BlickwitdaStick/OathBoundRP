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
 *   (Unrelenting Force too), disarms, and for NPCs calm, fear and frenzy.
 * Before, all of that only happened in the caster's game.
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

const MODULE_ID = 'magic-effects';
const PROPERTY = 'obMagicFx';
const MAX_EFFECTS = 12;
const MAX_SECONDS = 120;

// MGEF archetypes (Skyrim numbering).
const TYPE = Object.freeze({ VALUE_MOD: 0, CALM: 6, DEMORALIZE: 7, FRENZY: 8, DISARM: 9, PARALYSIS: 21, TURN_UNDEAD: 24, STAGGER: 33, PEAK_VALUE_MOD: 34 });
/** Statuses that happen once, the moment the spell hits. */
const ONCE = new Set(['stagger', 'disarm']);
const ONCE_SECONDS = 1.5;
// Actor values (Skyrim numbering).
const AV_SPEED_MULT = 30;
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
      if (e.shader) { var sh = sp.EffectShader.from(sp.Game.getFormEx(e.shader)); if (sh) sh.stop(actor); }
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
        if (longer || now + left < had.end - 500) {
          had.end = now + left;
          if (longer && had.shader) { var again = sp.EffectShader.from(sp.Game.getFormEx(had.shader)); if (again) again.play(actor, left / 1000); }
        }
        continue;
      }
      var e = { end: now + left };
      try {
        if (f.sh) {
          var shader = sp.EffectShader.from(sp.Game.getFormEx(f.sh));
          if (shader) { shader.play(actor, left / 1000); e.shader = f.sh; }
        }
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
  return '';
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
    list: list.map((e) => ({ k: e.k, sh: e.shader, st: e.status, mag: e.mag, left: e.endsAt - now }))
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
  for (const effect of effects) {
    // Nothing holds or throws someone in god mode.
    const status = safe && effect.hostile ? '' : statusOf(effect);
    const seconds = ONCE.has(status) ? ONCE_SECONDS : Math.min(Number(effect.dur) || 0, MAX_SECONDS);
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
    list.push({ k: (spellId >>> 0).toString(16) + ':' + ((Number(effect.mgef) >>> 0).toString(16)), spell: spellId, mgef: effect.mgef, shader, status, mag: Number(effect.mag) || 0, endsAt });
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
  }
}

/** Drops ended effects from the property, so the list stays short. */
function sweep() {
  try { greetPlayers(); } catch (err) { console.error('[magic-effects] could not reach the players:', err.message); }
  const now = Date.now();
  for (const [actorId, list] of _active) {
    if (list.some((e) => e.endsAt <= now)) publish(actorId);
  }
}

function initialize(deps) {
  _deps = deps || null;
  const m = api();
  if (!m) return;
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
}

module.exports = {
  MODULE_ID,
  PROPERTY,
  MIN_SPEED,
  OLD_EVENT,
  OLD_SNIPPET,
  UPDATE_OWNER,
  UPDATE_NEIGHBOR,
  statusOf,
  initialize,
  shutdown,
  setHitFilter: (fn) => { _hitFilter = typeof fn === 'function' ? fn : null; },
  apply: onSpellHit,
  _onSpellHit: onSpellHit,
  _sweep: sweep,
  _active
};
