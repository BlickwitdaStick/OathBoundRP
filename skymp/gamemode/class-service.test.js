'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('./class-service');
const classes = require('./core/classes');

const ANN = 0xff000001, BOB = 0xff000002, WOLF = 0xff000003, SKELETON = 0xff000004;
const SWORD = 0x101, GREATSWORD = 0x102, BOW = 0x103, PLATE = 0x201, LEATHER = 0x202, ROBE = 0x203, FISTS = 0x1f4;
const ANIMAL = 0x13798, UNDEAD = 0x13796, CREATURE = 0x13795;

const u32 = (...n) => { const b = Buffer.alloc(n.length * 4); n.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b; };
const rec = (type, fields) => ({ record: { type, fields: Object.entries(fields).map(([t, data]) => ({ type: t, data })) } });
const RECORDS = {
  [SWORD]: rec('WEAP', { DNAM: Buffer.from([1, 0]) }),
  [GREATSWORD]: rec('WEAP', { DNAM: Buffer.from([5, 0]) }),
  [BOW]: rec('WEAP', { DNAM: Buffer.from([7, 0]) }),
  [PLATE]: rec('ARMO', { BOD2: u32(4, 1) }),
  [LEATHER]: rec('ARMO', { BOD2: u32(4, 0) }),
  [ROBE]: rec('ARMO', { BOD2: u32(4, 2) }),
  0x301: rec('NPC_', { KWDA: u32(ANIMAL, CREATURE) }),
  0x302: rec('NPC_', { KWDA: u32(UNDEAD, CREATURE) })
};

function world(t) {
  const w = { now: 1e6, actors: {}, set: [], staggered: [], blocking: new Set(), roll: 0.9, summons: new Set() };
  const actor = (id, over = {}) => { w.actors[id] = { percentages: { health: 1, magicka: 0.5, stamina: 1 }, isDead: false, locationalData: { cellOrWorldDesc: 'x', pos: [0, 0, 0], rot: [0, 0, 0] }, worn: [], ...over }; };
  [ANN, BOB, WOLF, SKELETON].forEach((id) => actor(id));
  w.actors[WOLF].templateChain = [0x301];
  w.actors[SKELETON].templateChain = [0x302];
  const m = {
    get: (id, prop) => (prop === 'equipment' ? { inv: { entries: w.actors[id].worn.map((baseId) => ({ baseId, worn: true })) } } : w.actors[id][prop]),
    set: (id, prop, value) => { w.set.push({ id, prop, value }); w.actors[id][prop] = value; },
    lookupEspmRecordById: (id) => RECORDS[id] || {},
    isBlocking: (id) => w.blocking.has(id),
    setHitShare: (x) => { w.share = x; }
  };
  service.initialize({
    mp: () => m, now: () => w.now, random: () => w.roll, logger: { log() {}, warn() {}, error(...a) { throw new Error(a.join(' ')); } },
    isSummon: (id) => w.summons.has(id), stagger: (id, by) => w.staggered.push([id, by]), sameStone: () => true
  });
  t.after(() => service.shutdown());
  w.mp = m;
  w.is = (id, code, ...worn) => { w.actors[id].worn = worn; service.sync(id, { characterId: id & 0xff, code, maxMagicka: 100 }); };
  w.hit = (target, by, source, { kind = 'weapon', blocked = false, sneak = false, damage = 10 } = {}) => Number(service.shareOf(target, by, source, kind, blocked, sneak, damage).toFixed(3));
  return w;
}

test('24 classes, each with its own code and known skills', () => {
  const all = classes.GROUPS.flatMap((g) => g.classes);
  assert.equal(all.length, 24);
  assert.equal(new Set(all.map((k) => k.code)).size, 24);
  assert.ok(classes.GROUPS.every((g) => g.classes.length === 3));
  const at = (levels) => (code) => levels[code] || 0;
  assert.equal(classes.isOpen(classes.getClass('knight'), at({ one_handed: 40, heavy_armor: 40 })), true);
  assert.equal(classes.isOpen(classes.getClass('knight'), at({ one_handed: 40, heavy_armor: 39 })), false);
  assert.equal(classes.isOpen(classes.getClass('mage'), at({ destruction: 40, mage_armor: 40 })), true);
  assert.equal(classes.isOpen(classes.getClass('healer'), at({ destruction: 40, mage_armor: 40 })), false, 'needs Restoration');
  assert.equal(classes.isOpen(classes.getClass('monk'), at({ unarmed: 40, athletics: 40 })), true);
});

test('a perk needs the armor and the weapon of the class', (t) => {
  const w = world(t);
  w.is(ANN, 'agent', LEATHER, SWORD);
  assert.equal(w.hit(BOB, ANN, SWORD), 1.1);
  assert.equal(w.hit(BOB, ANN, BOW), 1, 'another weapon');
  w.is(ANN, 'agent', PLATE, SWORD);
  assert.equal(w.hit(BOB, ANN, SWORD), 1, 'heavy armor');
  w.is(ANN, 'agent', LEATHER, SWORD);
  w.actors[BOB].percentages.health = 0.8;
  assert.equal(w.hit(BOB, ANN, SWORD), 1, 'not at full health');
  w.is(ANN, null, LEATHER, SWORD);
  w.actors[BOB].percentages.health = 1;
  assert.equal(w.hit(BOB, ANN, SWORD), 1, 'no class');
});

test('warrior, rogue, assassin, archer', (t) => {
  const w = world(t);
  w.is(ANN, 'warrior', PLATE, SWORD);
  assert.equal(w.hit(BOB, ANN, SWORD), 1);
  w.actors[ANN].percentages.health = 0.3;
  assert.equal(w.hit(BOB, ANN, SWORD), 1.1);

  w.is(ANN, 'rogue', LEATHER, SWORD);
  w.actors[ANN].locationalData.pos = [0, -100, 0];
  assert.equal(w.hit(BOB, ANN, SWORD), 1.15, 'Bob faces north, Ann stands south of him');
  w.actors[ANN].locationalData.pos = [0, 100, 0];
  assert.equal(w.hit(BOB, ANN, SWORD), 1);

  w.is(ANN, 'assassin', LEATHER, BOW);
  assert.equal(w.hit(BOB, ANN, BOW, { sneak: true }), 1.15);
  assert.equal(w.hit(BOB, ANN, BOW), 1);

  w.is(ANN, 'archer', LEATHER, BOW);
  assert.equal(w.hit(BOB, ANN, BOW), 1);
  w.actors[ANN].locationalData.pos = [0, 2000, 0];
  assert.equal(w.hit(BOB, ANN, BOW), 1.1);
});

test('ranger, paladin and crusader know what they fight', (t) => {
  const w = world(t);
  w.is(ANN, 'ranger', LEATHER, BOW);
  assert.equal(w.hit(WOLF, ANN, BOW), 1.2);
  assert.equal(w.hit(SKELETON, ANN, BOW), 1, 'a draugr is a creature to the game');
  w.is(ANN, 'paladin', PLATE, SWORD);
  assert.equal(w.hit(SKELETON, ANN, SWORD), 1.2);
  assert.equal(w.hit(WOLF, ANN, SWORD), 1);
  w.is(ANN, 'crusader', PLATE, GREATSWORD);
  w.actors[ANN].percentages.health = 0.5;
  service.onDeath(WOLF, ANN);
  assert.equal(w.actors[ANN].percentages.health, 0.5);
  service.onDeath(SKELETON, ANN);
  assert.equal(w.actors[ANN].percentages.health, 0.7);
});

test('champion and blademaster count who fights them', (t) => {
  const w = world(t);
  w.is(ANN, 'champion', PLATE, GREATSWORD);
  assert.equal(w.hit(BOB, ANN, GREATSWORD), 1);
  w.hit(ANN, WOLF, FISTS);
  assert.equal(w.hit(BOB, ANN, GREATSWORD), 1.1);
  w.actors[WOLF].isDead = true;
  assert.equal(w.hit(BOB, ANN, GREATSWORD), 1, 'the dead do not count');

  w.actors[WOLF].isDead = false;
  w.is(ANN, 'blademaster', LEATHER, SWORD);
  assert.equal(w.hit(BOB, ANN, SWORD), 1.1);
  w.hit(ANN, WOLF, FISTS);
  assert.equal(w.hit(BOB, ANN, SWORD), 1);
  w.now += 11000;
  assert.equal(w.hit(BOB, ANN, SWORD), 1.1, 'the wolf is long gone');
});

test('barbarian: 3% for each hit taken, up to 12%, for eight seconds', (t) => {
  const w = world(t);
  w.is(ANN, 'barbarian', PLATE, GREATSWORD);
  assert.equal(w.hit(BOB, ANN, GREATSWORD), 1);
  w.hit(ANN, BOB, SWORD);
  assert.equal(w.hit(BOB, ANN, GREATSWORD), 1.03);
  for (let i = 0; i < 9; i++) w.hit(ANN, BOB, SWORD);
  assert.equal(w.hit(BOB, ANN, GREATSWORD), 1.12);
  w.now += 8001;
  assert.equal(w.hit(BOB, ANN, GREATSWORD), 1);
  w.hit(ANN, BOB, SWORD, { blocked: true });
  assert.equal(w.hit(BOB, ANN, GREATSWORD), 1, 'a blocked hit is not taken');
});

test('knight: guards their holdstone while blocking, close by, but not themselves', (t) => {
  const w = world(t);
  w.is(ANN, 'knight', PLATE, SWORD);
  w.is(BOB, null);
  assert.equal(w.hit(BOB, WOLF, FISTS), 1);
  w.blocking.add(ANN);
  assert.equal(w.hit(BOB, WOLF, FISTS), 0.9);
  assert.equal(w.hit(ANN, WOLF, FISTS), 1);
  assert.equal(w.hit(BOB, ANN, SWORD), 1, 'not against the knight');
  w.actors[ANN].locationalData.pos = [900, 0, 0];
  assert.equal(w.hit(BOB, WOLF, FISTS), 1);
});

test('monk, witchhunter, healer', (t) => {
  const w = world(t);
  w.is(ANN, 'monk', ROBE);
  assert.equal(w.hit(ANN, BOB, SWORD), 0.9);
  w.is(ANN, 'monk', LEATHER);
  assert.equal(w.hit(ANN, BOB, SWORD), 1);

  w.is(ANN, 'witchhunter', SWORD);
  assert.equal(w.hit(ANN, BOB, 1, { kind: 'spell' }), 0.9);
  assert.equal(w.hit(ANN, BOB, SWORD), 1);
  w.summons.add(WOLF);
  assert.equal(w.hit(WOLF, ANN, SWORD), 1.15);

  w.is(ANN, 'healer', ROBE);
  assert.equal(w.hit(BOB, ANN, 1, { kind: 'heal' }), 1.2);
  assert.equal(w.hit(BOB, ANN, 1, { kind: 'spell' }), 1);
});

test('spellsword: one stronger hit after a spell', (t) => {
  const w = world(t);
  w.is(ANN, 'spellsword', SWORD);
  assert.equal(w.hit(BOB, ANN, SWORD), 1);
  service.onCast(ANN);
  assert.equal(w.hit(BOB, ANN, SWORD), 1.15);
  assert.equal(w.hit(BOB, ANN, SWORD), 1);
  service.onCast(ANN);
  w.now += 10001;
  assert.equal(w.hit(BOB, ANN, SWORD), 1);
});

test('sorcerer and battlemage get magicka back', (t) => {
  const w = world(t);
  w.is(ANN, 'sorcerer', ROBE);
  w.hit(ANN, BOB, 1, { kind: 'spell', damage: 40 });
  w.hit(ANN, BOB, 1, { kind: 'spell', damage: 60 });
  service.payMagicka(ANN);
  assert.equal(w.actors[ANN].percentages.magicka, 0.6);
  w.is(ANN, 'battlemage', SWORD);
  service.onWeaponHit(BOB, ANN, SWORD);
  service.payMagicka(ANN);
  assert.equal(Number(w.actors[ANN].percentages.magicka.toFixed(3)), 0.65);
});

test('brawler: the fifth punch in a row staggers', (t) => {
  const w = world(t);
  w.is(ANN, 'brawler');
  for (let i = 0; i < 4; i++) service.onWeaponHit(BOB, ANN, FISTS);
  assert.equal(w.staggered.length, 0);
  service.onWeaponHit(BOB, ANN, FISTS);
  assert.deepEqual(w.staggered, [[BOB, ANN]]);
  for (let i = 0; i < 4; i++) service.onWeaponHit(BOB, ANN, FISTS);
  service.onWeaponHit(WOLF, ANN, FISTS);
  assert.equal(w.staggered.length, 1, 'another target starts over');
});

test('thief: a quarter of the picks hold', (t) => {
  const w = world(t);
  w.is(ANN, 'thief', LEATHER);
  assert.equal(service.sparesPick(ANN), false);
  w.roll = 0.2;
  assert.equal(service.sparesPick(ANN), true);
  assert.equal(service.sparesPick(BOB), false);
});

test('scout, infiltrator, mage and acrobat: told to the player\'s own game, only on a change', (t) => {
  const w = world(t);
  const sent = () => w.set.filter((s) => s.prop === service.PROPERTY).map((s) => s.value);
  w.is(ANN, 'scout', LEATHER, BOW);
  service.tick();
  assert.deepEqual(sent(), [{ speed: 10 }]);
  w.hit(BOB, ANN, BOW);
  service.tick();
  assert.deepEqual(sent().at(-1), { speed: 5 });
  w.now += 10001;
  w.actors[ANN].worn = [];
  service.tick();
  assert.deepEqual(sent().at(-1), {}, 'armor off');
  w.is(ANN, 'acrobat');
  assert.deepEqual(sent().at(-1), { fall: 1 });
});

test('the player\'s game: speed goes on top of the skills, comes off again, and leaves a cage alone', () => {
  const av = { SpeedMult: 104, MagickaRateMult: 100, CarryWeight: 300 };
  const gmst = {};
  let sneaking = false;
  const player = {
    getBaseActorValue: (k) => av[k], setActorValue: (k, v) => { av[k] = v; }, modActorValue() {}, isSneaking: () => sneaking
  };
  const ctx = { state: {}, sp: { Game: { getPlayer: () => player, setGameSettingFloat: (k, v) => { gmst[k] = v; } } } };
  const run = (value) => { ctx.value = value; if (ctx.state.obClass) ctx.state.obClass.at = 0; new Function('ctx', service.UPDATE_OWNER)(ctx); };
  run({ sneak: 15 });
  assert.equal(av.SpeedMult, 104);
  sneaking = true; run({ sneak: 15 }); run({ sneak: 15 });
  assert.equal(av.SpeedMult, 119);
  av.SpeedMult = 106; run({ sneak: 15 });
  assert.equal(av.SpeedMult, 121, 'the skills set a new base');
  sneaking = false; run({ sneak: 15 });
  assert.equal(av.SpeedMult, 106);
  av.SpeedMult = 0; run({ speed: 10 });
  assert.equal(av.SpeedMult, 0, 'held in place');
  av.SpeedMult = 100; run({ speed: 10 });
  assert.equal(av.SpeedMult, 110);
  run({}); assert.equal(av.SpeedMult, 100);
  run({ magicka: 20 }); assert.equal(av.MagickaRateMult, 120);
  run({}); assert.equal(av.MagickaRateMult, 100);
  run({ fall: 1 }); assert.equal(gmst.fJumpFallHeightMult, 0.062);
  run({}); assert.equal(gmst.fJumpFallHeightMult, 0.1);
});
