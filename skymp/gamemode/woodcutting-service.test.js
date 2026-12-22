'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const wood = require('./woodcutting-service');
const rules = require('./core/woodcutting-rules');
const mills = require('./data/sawmills.json').mills;

const PLUGINS = ['Skyrim.esm', 'Dragonborn.esm', 'Oathbound_Armor.esp'];
const idOf = (desc) => { const [h, p] = desc.split(':'); return ((PLUGINS.indexOf(p) << 24) | parseInt(h, 16)) >>> 0; };
const FIREWOOD = 0x6f993;
const AXE = 0x2f2f4;
const ANN = 0xff000014;
const BOB = 0xff000015;
const BLOCK = 0x1234;
const PILE = 0xff000900;
let w;

/** Runs the timers due in the next `ms`, in order. */
async function pass(ms) {
  const end = w.now + ms;
  for (;;) {
    const due = w.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    w.timers.splice(w.timers.indexOf(due), 1);
    w.now = due.at;
    due.fn();
    await new Promise((r) => setImmediate(r));
  }
  w.now = end;
  await new Promise((r) => setImmediate(r));
}

const settle = () => new Promise((r) => setImmediate(r));
const props = (id) => w.world.get(id);
const played = (ev) => w.sets.filter(([, k, v]) => k === wood.PROPERTY && v.items.some((i) => i.ev === ev)).length;

beforeEach(async () => {
  wood._resetForTest();
  w = { now: 1000000, timers: [], sets: [], gives: [], said: [], modals: [], idles: [], exp: [], papyrus: [], giveOk: true, world: new Map() };
  const mill = mills[0];
  w.log = idOf(mill.log);
  w.lever = idOf(mill.lever);
  const place = (id, pos, rest = {}) => w.world.set(id, { locationalData: { pos, rot: [0, 0, 90], cellOrWorldDesc: '3c:Skyrim.esm' }, inventory: { entries: [] }, ...rest });
  place(w.log, [0, 0, 0], { baseDesc: '71c47:Skyrim.esm' });
  place(w.lever, [200, 400, 0], { baseDesc: '74e4a:Skyrim.esm' });
  place(BLOCK, [50, 0, 0], { baseDesc: '7022e:Skyrim.esm' });
  place(ANN, [0, 0, 0]);
  place(BOB, [100, 0, 0]);
  const chars = new Map([[ANN, { characterId: 1 }], [BOB, { characterId: 2 }]]);
  w.chars = chars;
  const api = {
    get: (id, k) => { const o = w.world.get(id); return o ? o[k] : undefined; },
    set: (id, k, v) => { w.sets.push([id, k, v]); w.world.set(id, { ...(w.world.get(id) || {}), [k]: v }); },
    getIdFromDesc: idOf,
    makeProperty: () => {}
  };
  await wood.initialize({
    mp: () => api,
    commands: { getActiveCharacterData: (a) => chars.get(a) || null, listActiveActorIds: () => [...chars.keys()], sendNotification: (a, t) => w.said.push([a, t]) },
    activationEvents: { subscribe: () => {}, unsubscribe: () => {} },
    pushModal: (a, type, data) => w.modals.push([a, type, data]),
    giveItem: async (o) => { if (w.giveOk) w.gives.push(o); return w.giveOk; },
    skillLevel: async () => 0,
    perkBonus: async () => w.more || 0,
    report: (r) => w.exp.push(r),
    isDowned: () => false,
    ref: (id) => id,
    base: (id) => id,
    papyrus: (_k, _c, fn, self, args) => {
      w.papyrus.push([fn, self, args]);
      if (fn === 'SendAnimationEvent') w.idles.push(args);
      if (fn === 'PlaceAtMe') { place(PILE, [0, 0, 0], { baseDesc: 'fff:Oathbound_Armor.esp' }); return PILE; }
      return null;
    },
    random: () => 0.5,
    now: () => w.now,
    setTimeout: (fn, ms) => { const t = { fn, at: w.now + ms }; w.timers.push(t); return t; },
    clearTimeout: (t) => { const i = w.timers.indexOf(t); if (i >= 0) w.timers.splice(i, 1); },
    logger: { log: () => {}, error: (...a) => assert.fail(a.join(' ')) }
  });
});

const giveAxe = (actorId) => { props(actorId).inventory = { entries: [{ baseId: AXE, count: 1 }] }; };
const lastSaid = () => w.said[w.said.length - 1][1];

async function chop(actorId, posOf) {
  assert.equal(wood.handleActivation(BLOCK, actorId), false);
  await settle();
  const { swings } = w.modals.find((m) => m[0] === actorId && m[1] === 'woodcutting:open')[2];
  for (let i = 0; i < swings.length; i++) {
    await pass(1000);
    wood.handleUiEvent(actorId, { type: 'woodcutting:strike', data: { swing: i, pos: posOf(swings[i]) } });
  }
  await settle();
  return swings;
}

test('no axe, no chopping', async () => {
  assert.equal(wood.handleActivation(BLOCK, ANN), false);
  await settle();
  assert.match(lastSaid(), /woodcutter's axe/);
  assert.equal(w.modals.length, 0);
});

test('clean strikes give two firewood each, once, with Carpentry EXP', async () => {
  giveAxe(ANN);
  await chop(ANN, (s) => (s.clean[0] + s.clean[1]) / 2);
  assert.equal(w.gives.length, 1);
  assert.deepEqual([w.gives[0].baseId, w.gives[0].count, w.gives[0].characterId], [FIREWOOD, rules.SWINGS * 2, 1]);
  assert.equal(w.exp[0].skill, 'carpenter');
  assert.equal(props(ANN).browserFocused, false);
  assert.deepEqual(w.idles.map((i) => i[1]), ['IdleWoodChopStart', 'IdleForceDefaultState']);
  assert.ok(played('SlaveWoodChop') && played('SlaveWoodChopIdle'));
});

test('misses, repeats and made-up positions give nothing', async () => {
  giveAxe(ANN);
  await chop(ANN, () => 0);
  assert.equal(w.gives.length, 0);
  assert.deepEqual(w.modals[w.modals.length - 1].slice(1), ['woodcutting:done', { count: 0 }]);
  assert.equal(rules.grade(rules.makeSwings()[0], 'x'), 'miss');
  assert.equal(rules.grade(rules.makeSwings()[0], NaN), 'miss');
});

test('strikes sent all at once count as one', async () => {
  giveAxe(ANN);
  wood.handleActivation(BLOCK, ANN);
  await settle();
  const { swings } = w.modals[0][2];
  swings.forEach((s, i) => wood.handleUiEvent(ANN, { type: 'woodcutting:strike', data: { swing: i, pos: s.clean[0] } }));
  wood.handleUiEvent(ANN, { type: 'woodcutting:close' });
  await settle();
  assert.equal(w.gives[0].count, 2);
});

test('one player at a block; it is free again after the turn times out', async () => {
  giveAxe(ANN);
  giveAxe(BOB);
  wood.handleActivation(BLOCK, ANN);
  await settle();
  wood.handleActivation(BLOCK, BOB);
  await settle();
  assert.match(lastSaid(), /already chopping/);
  await pass(wood.TURN_TIMEOUT_MS);
  wood.handleActivation(BLOCK, BOB);
  await settle();
  assert.ok(wood._turns.has(BOB));
});

test('the sawmill: load, saw, then 20 firewood from the pile, once', async () => {
  wood.handleActivation(w.lever, ANN);
  assert.match(lastSaid(), /no log on the saw/);
  assert.equal(wood.handleActivation(w.log, ANN), false);
  wood.handleActivation(w.lever, ANN);
  assert.match(lastSaid(), /being loaded/);
  await pass(wood.LOAD_MS + 1000);
  assert.ok(played('MillLogPileLoadStart'));
  wood.handleActivation(w.lever, ANN);
  await pass(wood.SAW_MS - 1000);
  assert.equal(w.papyrus.filter((p) => p[0] === 'PlaceAtMe').length, 0, 'no pile before the saw stops');
  await pass(2000);
  assert.ok(played('MillLogChuteCut'));
  assert.equal(w.exp.length, 1);
  const at = w.papyrus.find((p) => p[0] === 'SetPosition')[2];
  assert.deepEqual(at.map(Math.round), [mills[0].pile[1], -mills[0].pile[0], mills[0].pile[2]]);

  wood.handleActivation(w.log, ANN);
  assert.match(lastSaid(), /pile at the end of the mill/);
  wood.handleActivation(PILE, BOB);
  wood.handleActivation(PILE, ANN);
  await settle();
  assert.deepEqual(w.gives.map((g) => [g.characterId, g.baseId, g.count]), [[2, FIREWOOD, 20]]);
  assert.ok(w.papyrus.some((p) => p[0] === 'Delete' && p[1] === PILE));
  wood.handleActivation(w.log, ANN);
  await pass(wood.LOAD_MS + 1000);
  assert.match(lastSaid(), /Pull the lever/);
});

test('the pile stays when the firewood cannot be given, and E on the planks takes it too', async () => {
  wood.handleActivation(w.log, ANN);
  await pass(wood.LOAD_MS + 1000);
  wood.handleActivation(w.lever, ANN);
  await pass(wood.SAW_MS + 1000);
  w.giveOk = false;
  wood.handleActivation(PILE, ANN);
  await settle();
  assert.ok(!w.papyrus.some((p) => p[0] === 'Delete'));
  w.giveOk = true;
  props(ANN).locationalData = { ...props(ANN).locationalData, pos: [1200, -100, -200] };
  wood.handleActivation(w.log, ANN);
  await settle();
  assert.equal(w.gives.length, 1);
});

test('NPCs and other furniture are left to the game', () => {
  assert.equal(wood.handleActivation(BLOCK, 0x777), undefined);
  w.world.set(0x888, { baseDesc: '12345:Skyrim.esm' });
  assert.equal(wood.handleActivation(0x888, ANN), undefined);
});

test('nothing is left to replay at the next login', async () => {
  giveAxe(ANN);
  await chop(ANN, () => 0);
  await pass(10000);
  assert.deepEqual(props(ANN)[wood.PROPERTY], { items: [] });
});

test('better carpenters get wider bands inside the bar', () => {
  const width = (l) => { const s = rules.makeSwings(l, () => 0.999)[0]; assert.ok(s.band[1] <= 1); return s.band[1] - s.band[0]; };
  assert.ok(width(99) > width(0));
});
