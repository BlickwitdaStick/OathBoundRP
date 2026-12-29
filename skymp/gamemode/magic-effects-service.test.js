'use strict';

const test = require('node:test');
const assert = require('node:assert');
const svc = require('./magic-effects-service');

function fakeMp() {
  const props = new Map();
  return {
    props,
    users: new Map(),
    makeProperty() {},
    set(id, name, value) { props.set(id + ':' + name, value); },
    getUserByActor(id) { return this.users.has(id) ? this.users.get(id) : -1; }
  };
}

function fakeGame() {
  const log = [];
  const avs = { Paralysis: 0, SpeedMult: 100, CarryWeight: 300, Aggression: 1, Confidence: 2 };
  const actor = {
    getFormID: () => 0xff000123,
    setActorValue: (n, x) => { avs[n] = x; log.push(['set', n, x]); },
    modActorValue: (n, x) => { avs[n] += x; },
    getBaseActorValue: (n) => avs[n],
    getActorValue: (n) => avs[n],
    stopCombat: () => log.push(['stopCombat'])
  };
  const sp = {
    storage: {},
    handlers: {},
    on(name, fn) { this.handlers[name] = fn; },
    Game: { getPlayer: () => actor, getFormEx: (id) => ({ id }) },
    Actor: { from: () => actor },
    EffectShader: { from: (f) => ({ play: (a, s) => log.push(['play', f.id, Math.round(s)]), stop: () => log.push(['stop', f.id]) }) }
  };
  return { sp, actor, avs, log };
}

function run(snippet, sp, value) {
  new Function('ctx', snippet)({ sp, value, refr: {} });
}

test('a paralysis hit on a player paralyses them in their own game, and shows the shader', () => {
  const mp = fakeMp();
  mp.users.set(0xff000123, 1);
  svc.initialize({ mp });
  mp.onSpellHit(0xff000123, 0xff000999, 0x1234, [{ mgef: 0x55, type: 21, av: 53, mag: 0, dur: 10, hostile: true, shader: 0x777 }]);
  const value = mp.props.get(0xff000123 + ':obMagicFx');
  assert.ok(value.pc);
  assert.strictEqual(value.list.length, 1);
  assert.strictEqual(value.list[0].st, 'para');

  const own = fakeGame();
  run(svc.UPDATE_OWNER, own.sp, value);
  assert.strictEqual(own.avs.Paralysis, 1);
  assert.ok(own.log.some((l) => l[0] === 'play' && l[1] === 0x777));

  // Another player's game only sees it.
  const other = fakeGame();
  run(svc.UPDATE_NEIGHBOR, other.sp, value);
  assert.strictEqual(other.avs.Paralysis, 0);
  assert.ok(other.log.some((l) => l[0] === 'play'));
  svc.shutdown();
});

test('a slow on an NPC is applied only by the game running it, and taken back when it ends', () => {
  const mp = fakeMp();
  svc.initialize({ mp });
  mp.onSpellHit(0x0010abcd, 0xff000999, 0x2000, [{ mgef: 0x66, type: 0, av: 30, mag: 50, dur: 5, hostile: true, shader: 0 }]);
  const value = mp.props.get(0x0010abcd + ':obMagicFx');
  assert.strictEqual(value.pc, false);

  const host = fakeGame();
  host.sp.storage.hosted = [0x0010abcd];
  run(svc.UPDATE_NEIGHBOR, host.sp, value);
  assert.strictEqual(host.avs.SpeedMult, 50);

  const bystander = fakeGame();
  run(svc.UPDATE_NEIGHBOR, bystander.sp, value);
  assert.strictEqual(bystander.avs.SpeedMult, 100);

  // Time runs out: the host puts the speed back.
  const st = host.sp.storage.obMagicFx[0xff000123];
  for (const k in st.on) st.on[k].end = 0;
  st.slowAt = 0;
  run(svc.UPDATE_NEIGHBOR, host.sp, value);
  assert.strictEqual(host.avs.SpeedMult, 100);
  svc.shutdown();
});

test('instant effects with no shader and no status are not listed', () => {
  const mp = fakeMp();
  svc.initialize({ mp });
  mp.onSpellHit(0x500, 0x14, 0x3000, [{ mgef: 0x1, type: 0, av: 24, mag: 25, dur: 0, hostile: true, shader: 0x9 }]);
  assert.strictEqual(mp.props.get(0x500 + ':obMagicFx'), undefined);
  svc.shutdown();
});

test('the same effect again lasts longer instead of stacking', () => {
  const mp = fakeMp();
  svc.initialize({ mp });
  const fx = [{ mgef: 0x77, type: 0, av: 26, mag: 8, dur: 3, hostile: true, shader: 0x88 }];
  mp.onSpellHit(0x600, 0x14, 0x4000, fx);
  mp.onSpellHit(0x600, 0x14, 0x4000, [{ ...fx[0], dur: 9 }]);
  const value = mp.props.get(0x600 + ':obMagicFx');
  assert.strictEqual(value.list.length, 1);
  assert.ok(value.list[0].left > 8000);
  svc.shutdown();
});

test('a stagger or disarm hit (instant) staggers or disarms a player once, in their own game only', () => {
  const mp = fakeMp();
  mp.users.set(0xff000123, 1);
  svc.initialize({ mp });
  mp.onSpellHit(0xff000123, 0xff000999, 0x2345, [
    { mgef: 0x66, type: 33, av: -1, mag: 1, dur: 0, hostile: true, shader: 0 },
    { mgef: 0x67, type: 9, av: -1, mag: 0, dur: 0, hostile: true, shader: 0 }
  ]);
  const value = mp.props.get(0xff000123 + ':obMagicFx');
  assert.deepStrictEqual(value.list.map((e) => e.st).sort(), ['disarm', 'stagger']);

  const own = fakeGame();
  own.sp.Debug = { sendAnimationEvent: (a, ev) => own.log.push(['anim', ev]) };
  own.actor.getEquippedWeapon = () => ({ id: 0x1359 });
  own.actor.unequipItem = (w) => own.log.push(['unequip', w.id]);
  run(svc.UPDATE_OWNER, own.sp, value);
  run(svc.UPDATE_OWNER, own.sp, value);
  assert.deepStrictEqual(own.log.filter((l) => l[0] === 'anim'), [['anim', 'staggerStart']]);
  assert.deepStrictEqual(own.log.filter((l) => l[0] === 'unequip'), [['unequip', 0x1359]]);

  const other = fakeGame();
  other.sp.Debug = { sendAnimationEvent: () => other.log.push(['anim']) };
  run(svc.UPDATE_NEIGHBOR, other.sp, value);
  assert.ok(!other.log.some((l) => l[0] === 'anim'));
  svc.shutdown();
});

test('frenzy makes an NPC attack anyone in the game running it, and wears off', () => {
  const mp = fakeMp();
  svc.initialize({ mp });
  mp.onSpellHit(0xff000123, 0xff000999, 0x3456, [{ mgef: 0x68, type: 8, av: -1, mag: 10, dur: 30, hostile: true, shader: 0 }]);
  const value = mp.props.get(0xff000123 + ':obMagicFx');
  assert.strictEqual(value.list[0].st, 'frenzy');
  const host = fakeGame();
  host.sp.storage.hosted = [0xff000123];
  run(svc.UPDATE_NEIGHBOR, host.sp, value);
  assert.strictEqual(host.avs.Aggression, 3);
  run(svc.UPDATE_NEIGHBOR, host.sp, { v: value.v + 1, id: value.id, pc: false, list: [] });
  svc.shutdown();
});

test('an NPC placed by a plugin is hosted under its long id, and the effect still applies', () => {
  const mp = fakeMp();
  svc.initialize({ mp });
  mp.onSpellHit(0x0010abce, 0xff000999, 0x2000, [{ mgef: 0x66, type: 0, av: 30, mag: 50, dur: 5, hostile: true, shader: 0 }]);
  const value = mp.props.get(0x0010abce + ':obMagicFx');
  const host = fakeGame();
  host.sp.storage.hosted = [0x10010abce];
  run(svc.UPDATE_NEIGHBOR, host.sp, value);
  assert.strictEqual(host.avs.SpeedMult, 50);
  svc.shutdown();
});

/** A player hit by these slows (each its own spell), with their own game. */
function slowedPlayer(...mags) {
  const mp = fakeMp();
  mp.users.set(0xff000123, 1);
  svc.initialize({ mp, listActors: () => [] });
  mags.forEach((mag, i) => mp.onSpellHit(0xff000123, 0xff000999, 0x5000 + i, [{ mgef: 0x70 + i, type: 34, av: 30, mag, dur: 60, hostile: true, shader: 0 }]));
  const own = fakeGame();
  const value = mp.props.get(0xff000123 + ':obMagicFx');
  const step = () => { const st = (own.sp.storage.obMagicFx || {}).self; if (st) st.slowAt = 0; run(svc.UPDATE_OWNER, own.sp, value); };
  svc.shutdown();
  return { ...own, value, step, self: () => own.sp.storage.obMagicFx.self };
}

test('Oppression (50 and 25 in one spell) slows by its strongest part, not by both', () => {
  const p = slowedPlayer(50, 25);
  p.step(); p.step(); p.step();
  assert.strictEqual(p.avs.SpeedMult, 50);
  for (const k in p.self().on) p.self().on[k].end = 0;
  p.step();
  assert.strictEqual(p.avs.SpeedMult, 100);
});

test('speed never goes under the minimum, whatever else slows the player, and comes back whole', () => {
  const p = slowedPlayer(50, 25, 90);
  p.step();
  assert.strictEqual(p.avs.SpeedMult, svc.MIN_SPEED);
  // The game's own slows on top (frost, no stamina, the spell itself).
  p.avs.SpeedMult -= 75; p.step();
  assert.strictEqual(p.avs.SpeedMult, svc.MIN_SPEED);
  p.avs.SpeedMult -= 60; p.step(); p.step();
  assert.strictEqual(p.avs.SpeedMult, svc.MIN_SPEED);
  // All of it ends, ours first.
  for (const k in p.self().on) p.self().on[k].end = 0;
  p.step();
  assert.strictEqual(p.avs.SpeedMult, svc.MIN_SPEED);
  p.avs.SpeedMult += 135; p.step(); p.step();
  assert.strictEqual(p.avs.SpeedMult, 100);
});

test('slows of the game alone are held at the minimum for a player no spell of ours hit', () => {
  const mp = fakeMp();
  mp.users.set(0xff000123, 1);
  svc.initialize({ mp, listActors: () => [0xff000123] });
  svc._sweep();
  const value = mp.props.get(0xff000123 + ':obMagicFx');
  assert.deepStrictEqual(value.list, []);
  const own = fakeGame();
  own.avs.SpeedMult = -25;
  run(svc.UPDATE_OWNER, own.sp, value);
  assert.strictEqual(own.avs.SpeedMult, svc.MIN_SPEED);
  svc.shutdown();
});

test('a slow left behind by a game load is not taken back, so nobody ends up faster', () => {
  const p = slowedPlayer(50);
  p.step();
  assert.strictEqual(p.avs.SpeedMult, 50);
  // The load puts the normal speed back; the spell still has time left.
  p.avs.SpeedMult = 100;
  p.sp.handlers.loadGame();
  run(svc.UPDATE_OWNER, p.sp, p.value);
  assert.strictEqual(p.avs.SpeedMult, 50);
  for (const k in p.self().on) p.self().on[k].end = 0;
  p.step();
  assert.strictEqual(p.avs.SpeedMult, 100);
});

/** The player's own game with spells on it: who hit them, what they cast. */
function gameWithSpells() {
  const g = fakeGame();
  const gone = [];
  const spells = { 0x4b065f: 60, 0x5ad5c: 60, 0x9: 0 };
  g.sp.Spell = { from: (f) => (f && f.id in spells ? { id: f.id, getFormID: () => f.id, getNumEffects: () => 2, getNthEffectDuration: (n) => (n ? spells[f.id] : 0) } : null) };
  g.actor.dispelSpell = (s) => gone.push(s.id);
  const who = (id) => ({ getFormID: () => id });
  return { ...g, gone, who, hit: (id, by = 0xff000999, target = 0x14) => g.sp.handlers.hit({ target: who(target), aggressor: who(by), source: { id } }) };
}

test('a spell that hit the player is ended when its time is over, once, and not before', () => {
  const g = gameWithSpells();
  const value = { v: 1, id: 0xff000123, pc: true, list: [] };
  run(svc.UPDATE_OWNER, g.sp, value);
  g.hit(0x4b065f); g.hit(0x9); g.hit(0x5ad5c, 0x14); g.hit(0x5ad5c, 0xff000999, 0xff000777);
  run(svc.UPDATE_OWNER, g.sp, value);
  assert.deepStrictEqual(g.gone, []);
  const until = g.sp.storage.obMagicFxSpells;
  assert.ok(until[0x4b065f] > Date.now() + 60000);
  assert.strictEqual(until[0x5ad5c], 0);
  assert.ok(!(0x9 in until));
  until[0x4b065f] = 1;
  run(svc.UPDATE_OWNER, g.sp, value);
  run(svc.UPDATE_OWNER, g.sp, value);
  assert.deepStrictEqual(g.gone, [0x4b065f]);
});

test('another character starts without the slow and the spells of the last one', () => {
  const g = gameWithSpells();
  const slow = { v: 5, id: 0xff000123, pc: true, list: [{ k: 'a:b', sh: 0x77, st: 'slow', mag: 50, left: 60000 }] };
  run(svc.UPDATE_OWNER, g.sp, slow);
  assert.strictEqual(g.avs.SpeedMult, 50);
  g.hit(0x4b065f);
  g.sp.handlers.spellCast({ caster: g.who(0x14), spell: g.who(0x5ad5c) });
  g.sp.storage.obMagicFx.self.slowAt = 0;
  // Same version number on purpose: the character decides.
  run(svc.UPDATE_OWNER, g.sp, { v: 5, id: 0xff000456, pc: true, list: [] });
  assert.strictEqual(g.avs.SpeedMult, 100);
  assert.deepStrictEqual(g.gone.sort(), [0x4b065f, 0x5ad5c].sort());
  assert.deepStrictEqual(g.sp.storage.obMagicFxSpells, {});
  assert.ok(g.log.some((l) => l[0] === 'stop' && l[1] === 0x77));
});

test('an old list saved with the character gives way to the server\'s', () => {
  const g = fakeGame();
  run(svc.UPDATE_OWNER, g.sp, { v: 3, id: 1, pc: true, list: [{ k: 'a:b', sh: 0, st: 'slow', mag: 50, left: 60000 }] });
  const st = g.sp.storage.obMagicFx.self;
  run(svc.UPDATE_OWNER, g.sp, { v: 4, id: 1, pc: true, list: [{ k: 'a:b', sh: 0, st: 'slow', mag: 50, left: 5000 }] });
  assert.ok(st.on['a:b'].end < Date.now() + 6000);
  st.slowAt = 0;
  run(svc.UPDATE_OWNER, g.sp, { v: 5, id: 1, pc: true, list: [] });
  assert.strictEqual(g.avs.SpeedMult, 100);
});


test('the client is told once a second to end spells past their time, on the player and on those around', () => {
  const asked = [];
  const { sp } = fakeGame();
  sp.endOldEffects = (id) => { asked.push(id); return id === 0x14 ? ['on 14: spell 4b065f'] : []; };
  const sent = [];
  new Function('ctx', svc.OLD_SNIPPET)({ sp, sendEvent: (x) => sent.push(x) });
  sp.handlers.update();
  sp.handlers.update();
  assert.deepStrictEqual(asked, [0x14]);
  assert.deepStrictEqual(sent, [['on 14: spell 4b065f']]);

  run(svc.UPDATE_NEIGHBOR, sp, { v: 1, id: 1, pc: true, list: [] });
  run(svc.UPDATE_NEIGHBOR, sp, { v: 1, id: 1, pc: true, list: [] });
  assert.deepStrictEqual(asked, [0x14, 0xff000123]);

  // A client without it keeps working.
  const old = fakeGame();
  new Function('ctx', svc.OLD_SNIPPET)({ sp: old.sp, sendEvent() {} });
  old.sp.handlers.update();
  run(svc.UPDATE_NEIGHBOR, old.sp, { v: 1, id: 1, pc: true, list: [] });
});

/** The target's own game, with a spell and a caster in it. */
function valueGame({ native = false, works = false, caster = true } = {}) {
  const own = fakeGame();
  let on = native;
  own.applied = 0;
  own.avs.DamageResist = 100;
  Object.assign(own.actor, { hasMagicEffect: () => on, getEquippedSpell: () => null, isDead: () => false, isOnMount: () => false });
  own.sp.MagicEffect = { from: (f) => f };
  own.sp.Spell = { from: (f) => f };
  own.sp.Game.getFormFromFile = () => null;
  own.sp.Actor.from = () => (caster ? { doCombatSpellApply: () => { own.applied++; if (works) on = true; } } : null);
  own.sp.ObjectReference = { from: (f) => (f.id === 0xff000999 ? { pushActorAway: (who, force) => own.log.push(['push', force]) } : null) };
  own.run = (value) => new Function('ctx', svc.UPDATE_OWNER)({ sp: own.sp, value, refr: {}, getFormIdInClientFormat: (id) => id });
  return own;
}
const CORRODE = [{ mgef: 0x91, type: 34, av: 39, mag: 150, dur: 60, hostile: true, shader: 0 }];

/** Hits a player with effects; gives what their game receives. */
function hitPlayer(effects, spellId = 0x9000) {
  const mp = fakeMp();
  mp.get = (id, name) => mp.props.get(id + ':' + name);
  mp.users.set(0xff000123, 1);
  svc.initialize({ mp, listActors: () => [] });
  mp.onSpellHit(0xff000123, 0xff000999, spellId, effects);
  return { mp, value: mp.props.get(0xff000123 + ':obMagicFx') };
}

test('Corrode Armor reaches the other player as the spell itself, once', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
  const { value } = hitPlayer(CORRODE);
  assert.strictEqual(value.list[0].av, 'DamageResist');
  assert.strictEqual(value.list[0].mag, -150);
  const g = valueGame({ works: true });
  for (let i = 0; i < 30; i++) { g.run(value); t.mock.timers.tick(200); }
  assert.strictEqual(g.applied, 1);
  assert.strictEqual(g.avs.DamageResist, 100);
  svc.shutdown();
});

test('where the spell itself does nothing the value is changed, and given back at the end', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
  const { value } = hitPlayer(CORRODE);
  for (const g of [valueGame(), valueGame({ caster: false })]) {
    for (let i = 0; i < 30; i++) { g.run(value); t.mock.timers.tick(200); }
    assert.strictEqual(g.avs.DamageResist, -50);
    t.mock.timers.tick(60000);
    g.run(value);
    assert.strictEqual(g.avs.DamageResist, 100);
  }
  svc.shutdown();
});

test('a spell that already works in the player\'s game is not put on them again', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
  const { value } = hitPlayer(CORRODE);
  const g = valueGame({ native: true });
  for (let i = 0; i < 20; i++) { g.run(value); t.mock.timers.tick(200); }
  assert.strictEqual(g.applied, 0);
  assert.strictEqual(g.avs.DamageResist, 100);
  svc.shutdown();
});

test('a spell that also hurts is never put on the target a second time', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
  const { value } = hitPlayer([...CORRODE, { mgef: 0x92, type: 0, av: 24, mag: 30, dur: 1, hostile: true, shader: 0 }]);
  const g = valueGame({ works: true });
  for (let i = 0; i < 20; i++) { g.run(value); t.mock.timers.tick(200); }
  assert.strictEqual(g.applied, 0);
  assert.strictEqual(g.avs.DamageResist, -50);
  svc.shutdown();
});

test('armor from spells is told to the server: the strongest counts, and it ends', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
  const { mp } = hitPlayer(CORRODE);
  const armor = () => mp.props.get(0xff000123 + ':private.obSpellArmor');
  assert.strictEqual(armor(), -150);
  svc.noteArmor(0xff000123, 0x9001, [{ type: 34, av: 39, mag: 40, dur: 120 }]);
  svc.noteArmor(0xff000123, 0x9002, [{ type: 34, av: 39, mag: 60, dur: 120 }]);
  assert.strictEqual(armor(), -90);
  t.mock.timers.tick(61000);
  svc._sweep();
  assert.strictEqual(armor(), 60);
  t.mock.timers.tick(60000);
  svc._sweep();
  assert.strictEqual(armor(), 0);
  svc.shutdown();
});

test('Force Rune throws the player in their own game, away from the caster', () => {
  const le = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  const str = (s) => [s.length, 0, ...Buffer.from(s)];
  const vmad = [5, 0, 2, 0, 1, 0, ...str('BSKForceRuneMagicEffectScript'), 0, 1, 0, ...str('PushForce'), 3, 1, ...le(10)];
  const data = new Uint8Array(152); data.set(le(1), 64);
  const records = { 0x9100: { type: 'SPEL', fields: [{ type: 'EFID', data: Uint8Array.from(le(0x9101)) }, { type: 'EFIT', data: new Uint8Array(12) }] }, 0x9101: { type: 'MGEF', fields: [{ type: 'DATA', data }, { type: 'VMAD', data: Uint8Array.from(vmad) }] } };
  const mp = fakeMp();
  mp.users.set(0xff000123, 1);
  mp.lookupEspmRecordById = (id) => (records[id] ? { record: records[id], toGlobalRecordId: (x) => x } : {});
  svc.initialize({ mp, listActors: () => [] });
  mp.onSpellHit(0xff000123, 0xff000999, 0x9100, [{ mgef: 0x9101, type: 1, av: -1, mag: 0, dur: 0, hostile: true, shader: 0 }]);
  const value = mp.props.get(0xff000123 + ':obMagicFx');
  const g = valueGame();
  g.run(value); g.run(value);
  assert.deepStrictEqual(g.log.filter((l) => l[0] === 'push'), [['push', 10]]);
  svc.shutdown();
});

test('a held Flames plays one fire shader at a time, not one per hit and effect', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
  const mp = fakeMp();
  mp.users.set(0xff000123, 1);
  svc.initialize({ mp, listActors: () => [] });
  const fx = [0xa1, 0xa2, 0xa3].map((mgef) => ({ mgef, type: 0, av: 24, mag: 8, dur: 1, hostile: true, shader: 0x777 }));
  const g = valueGame();
  for (let i = 0; i < 100; i++) { mp.onSpellHit(0xff000123, 0xff000999, 0x12fcd, fx); g.run(mp.props.get(0xff000123 + ':obMagicFx')); t.mock.timers.tick(100); }
  const plays = g.log.filter((l) => l[0] === 'play').length;
  assert.ok(plays >= 8 && plays <= 20, 'played ' + plays + ' times in 10 s');
  t.mock.timers.tick(3000);
  g.run(mp.props.get(0xff000123 + ':obMagicFx'));
  assert.deepStrictEqual(g.log.at(-1), ['stop', 0x777]);
  svc.shutdown();
});

test('the look of a spell no longer in hand comes off, one in hand stays', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
  const g = valueGame();
  const LOOK = 0x381aef;
  const removed = [];
  const spell = (id) => ({ id, getFormID: () => id, getNumEffects: () => 1, getNthEffectMagicEffect: () => ({ id: id + 1, getFormID: () => id + 1, getEquipAbility: () => spell(LOOK) }) });
  g.sp.Game.getFormFromFile = (id) => ({ id });
  g.sp.Spell.from = (f) => spell(f.id);
  g.actor.hasMagicEffect = (e) => e.id === LOOK + 1;
  g.actor.removeSpell = (s) => removed.push(s.id);
  g.actor.dispelSpell = () => {};
  const value = { v: 1, id: 0xff000123, pc: true, list: [] };
  g.actor.getEquippedSpell = (h) => (h === 1 ? spell(0x500) : null);
  for (let i = 0; i < 5; i++) { g.run(value); t.mock.timers.tick(1000); }
  assert.deepStrictEqual(removed, []);
  g.actor.getEquippedSpell = () => null;
  g.run(value);
  assert.deepStrictEqual(removed, []);
  t.mock.timers.tick(1000); g.run(value);
  assert.deepStrictEqual(removed, [LOOK]);
  svc.shutdown();
});
