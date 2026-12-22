'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const service = require('./gear-care-service');
const care = require('./core/gear-care');
const gearTiers = require('./core/gear-tiers');

const ANN = 0xff000014;
const BOB = 0xff000015;
const STONE = 0x5000;
const CHAIR = 0x5001;
const SWORD = 0x100;
const PLATE = 0x101;
const SHIELD = 0x102;
const ORB = 0x103;
const STEEL = 0x5ace5;
let w;

const u32 = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((n, i) => b.writeUInt32LE(n >>> 0, i * 4)); return new Uint8Array(b); };
const RECORDS = {
  0x900: { type: 'FURN', fields: [{ type: 'KWDA', data: u32(0x111, 0x88108) }] },
  0x901: { type: 'FURN', fields: [{ type: 'KWDA', data: u32(0x111) }] },
  [SWORD]: { type: 'WEAP', fields: [] },
  [PLATE]: { type: 'ARMO', fields: [{ type: 'BOD2', data: u32(4, 1) }] },
  [SHIELD]: { type: 'ARMO', fields: [{ type: 'BOD2', data: u32(0x200, 1) }] },
  [ORB]: { type: 'WEAP', fields: [{ type: 'EITM', data: u32(5) }, { type: 'CNAM', data: u32(SWORD) }] }
};

const settle = () => new Promise((r) => setTimeout(r, 10));
const open = async () => { assert.equal(service.handleActivation(STONE, ANN), undefined, 'the game opens its own menu'); await settle(); };
const work = (baseId = SWORD) => service.onWorked(ANN, { baseId });
const told = () => w.said.at(-1)[1];

beforeEach(() => {
  service._resetForTest();
  gearTiers.setTable({
    '100:skyrim.esm': { skill: 'one_handed', tier: 1 }, '101:skyrim.esm': { skill: 'heavy_armor', tier: 1 },
    '102:skyrim.esm': { skill: 'heavy_armor', tier: 1 }, '103:skyrim.esm': { skill: 'one_handed', tier: 1 }
  }, { '101:skyrim.esm': 'ebony' });
  w = { levels: {}, said: [], exp: [], worn: [], roll: 0, left: 700, unfindable: null, sets: 0,
    props: new Map([[STONE, { baseDesc: '900:Skyrim.esm' }], [CHAIR, { baseDesc: '901:Skyrim.esm' }], [ANN, { inventory: { entries: [] } }], [BOB, {}]]) };
  for (const p of w.props.values()) p.locationalData = { cellOrWorldDesc: '3c:Skyrim.esm', pos: [0, 0, 0] };
  w.api = {
    get: (id, k) => (w.props.get(id) || {})[k],
    set: (id, k, v) => { if (k === 'inventory') w.sets++; w.props.get(id)[k] = v; },
    getServerSettings: () => ({ loadOrder: ['Skyrim.esm'] }),
    getIdFromDesc: (d) => { if (!d.endsWith(':Skyrim.esm')) throw new Error('no such plugin'); return parseInt(d, 16); },
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    lookupEspmRecordById: (id) => (RECORDS[id] ? { record: RECORDS[id], toGlobalRecordId: (x) => x } : {}),
    wearItem: (id, base, points) => { w.worn.push([id, base, points]); return w.left; },
    setUnfindableItems: (ids) => { w.unfindable = ids; }
  };
  w.recipe = (id) => ([SWORD, PLATE, SHIELD].includes(id) ? { inputs: [{ baseId: STEEL, count: 1 }] } : null);
  service.initialize({
    mp: () => w.api,
    commands: { getActiveCharacterData: (a) => (a === ANN ? { characterId: 1 } : a === BOB ? { characterId: 2 } : null), sendNotification: (a, t) => w.said.push([a, t]) },
    activationEvents: { subscribe: () => {}, unsubscribe: () => {} },
    skillLevel: async (_c, code) => w.levels[code] || 0,
    temperOf: async (id) => w.recipe(id),
    temperNow: (id) => w.recipe(id),
    nameOf: (id) => ({ [SWORD]: 'Steel Sword', [ORB]: 'Glowing Sword', [STEEL]: 'Steel Ingot', [PLATE]: 'Plate' }[id]),
    report: (r) => w.exp.push(r),
    random: () => w.roll,
    logger: { log: () => {}, error: (...a) => { throw new Error(a.join(' ')); } }
  });
});

const carry = (...entries) => { w.props.get(ANN).inventory = { entries }; };
const pack = () => w.props.get(ANN).inventory.entries;

test('opening a bench names what is worn and gives the game the Smithing of the craft', async () => {
  w.levels.metal_worker = 45;
  carry({ baseId: SWORD, count: 1, condition: 410, health: 1.3 }, { baseId: PLATE, count: 1, condition: 100, health: 1.3 }, { baseId: ORB, count: 1, condition: 600, health: 1.2 });
  assert.equal(service.handleActivation(CHAIR, ANN), undefined);
  await settle();
  assert.equal(w.said.length, 0);
  await open();
  assert.equal(told(), 'Needs repair: Steel Sword 41%.');
  assert.equal(w.props.get(ANN).oathboundSmithing.level, 48);
  assert.deepEqual(pack().map((e) => e.health), [undefined, 1.3, 1.2], 'only a weapon worn below half loses its edge, so the menu offers it');
});

test('without the craft nothing is repaired and nothing is paid', async () => {
  carry({ baseId: SWORD, count: 1, condition: 100 }, { baseId: STEEL, count: 2 });
  await open();
  await work();
  assert.equal(told(), 'Working on Steel Sword takes Apprentice Metalworking. Your materials are returned.');
  assert.deepEqual(pack(), [{ baseId: SWORD, count: 1, condition: 100 }, { baseId: STEEL, count: 2 }]);
  assert.equal(w.exp.length, 0);
});

test('a crafter restores and improves in one go, one copy at a time, the worst first', async () => {
  w.levels.metal_worker = 25;
  carry({ baseId: SWORD, count: 1 }, { baseId: SWORD, count: 1, condition: 100 }, { baseId: STEEL, count: 5 });
  await open();
  await Promise.all([work(), work(), work()]);
  assert.deepEqual(pack(), [{ baseId: STEEL, count: 3 }, { baseId: SWORD, count: 2, health: 1.2 }]);
  assert.equal(told(), 'Steel Sword is already as good as you can make it. Your materials are returned.');
  assert.equal(w.exp.length, 2);
});

test('a worn sword that is worked on stays in the hand', async () => {
  w.levels.metal_worker = 25;
  carry({ baseId: SWORD, count: 1, worn: true, condition: 600 }, { baseId: STEEL, count: 1 });
  await open();
  await work();
  assert.deepEqual(pack(), [{ baseId: SWORD, count: 1, worn: true, health: 1.2 }]);
});

test('without the materials, or away from the bench, the server\'s inventory stands', async () => {
  w.levels.metal_worker = 25;
  carry({ baseId: SWORD, count: 1 });
  await work();
  await open();
  await work();
  assert.equal(told(), 'You do not have the materials.');
  carry({ baseId: SWORD, count: 1 }, { baseId: STEEL, count: 1 });
  w.props.get(ANN).locationalData.pos = [5000, 0, 0];
  await work();
  w.props.get(ANN).locationalData.pos = [0, 0, 0];
  await work(PLATE);
  assert.deepEqual(pack(), [{ baseId: SWORD, count: 1 }, { baseId: STEEL, count: 1 }]);
});

test('enchanted gear uses the recipe of its plain version and takes an Expert to improve', async () => {
  w.levels.metal_worker = 45;
  carry({ baseId: ORB, count: 1 }, { baseId: STEEL, count: 1 });
  await open();
  await work(ORB);
  assert.equal(told(), 'Improving enchanted gear takes Expert Metalworking. Your materials are returned.');
  w.levels.metal_worker = 65;
  await work(ORB);
  assert.deepEqual(pack(), [{ baseId: ORB, count: 1, health: 1.4 }]);
});

test('the client script reports an item whose quality went up, only at a bench with the menu open', () => {
  let list = [{ type: 'Worn' }];
  let menu = true;
  let bench = true;
  let tick;
  const sent = [];
  const sp = {
    on: (_e, f) => { tick = f; }, Ui: { isMenuOpen: () => menu }, Keyword: { from: (f) => f },
    getExtraContainerChanges: () => [{ baseId: SWORD, countDelta: 1, extendDataList: [list] }],
    Game: { getFormEx: (id) => id, getPlayer: () => ({ getFurnitureReference: () => ({ getBaseObject: () => ({ hasKeyword: () => bench }) }) }) }
  };
  const RealDate = Date.now;
  let now = 1000;
  Date.now = () => now;
  const step = () => { now += 200; tick(); };
  try {
    new Function('ctx', service.SOURCE_SNIPPET)({ sp, sendEvent: (e) => sent.push(e) });
    step(); step();
    list = [{ type: 'Worn' }, { type: 'Health', health: 1.2000000476837158 }];
    step(); step();
    assert.deepEqual(sent, [{ baseId: SWORD }]);
    menu = false; step(); menu = true;
    step(); step();
    bench = false; menu = false; step(); menu = true;
    step(); list = [{ type: 'Health', health: 1.3 }]; step();
    assert.equal(sent.length, 1);
  } finally { Date.now = RealDate; }
});

test('gear no bench can repair does not wear', () => {
  w.recipe = () => null;
  w.api.onWeaponHit(BOB, ANN, SWORD, false, false);
  assert.deepEqual(w.worn, []);
});

test('hits wear the weapon and one worn piece, players only, and say so once per mark', () => {
  w.props.get(BOB).equipment = { inv: { entries: [{ baseId: PLATE, worn: true }, { baseId: SHIELD, wornLeft: true }] } };
  w.left = 495;
  w.api.onWeaponHit(BOB, ANN, SWORD, true, false);
  assert.deepEqual(w.worn.map((x) => x.slice(0, 2)), [[ANN, SWORD], [BOB, SHIELD]], 'a blocked hit wears the shield');
  assert.deepEqual(w.said.map((s) => s[0]), [ANN, BOB]);
  w.left = 400;
  w.api.onWeaponHit(BOB, ANN, SWORD, false, false);
  assert.equal(w.said.length, 2);
  w.worn = [];
  w.api.onWeaponHit(0x1234, 0x1235, SWORD, false, false);
  w.api.onWeaponHit(0x1234, ANN, 0x1f4, false, false);
  w.roll = 0.9;
  w.api.onWeaponHit(BOB, ANN, SWORD, false, false);
  assert.deepEqual(w.worn, [], 'NPCs, fists and most hits wear nothing');
});

test('the server is told what loot never gives', () => {
  assert.deepEqual(w.unfindable, [PLATE]);
});

test('a new weapon breaks after about as many hits as the table says', () => {
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let condition = care.MAX;
  let hits = 0;
  while (condition > 0) { condition -= care.wearFor('weapon', 0, { random }); hits++; }
  assert.ok(hits > 350 && hits < 700, `${hits} hits`);
  const plan = (o) => care.workPlan({ condition: 1000, improvement: 0, ...o });
  assert.equal(plan({ improvement: 5, itemTier: 5, crafterTier: 5 }).improvement, 6);
  assert.equal(plan({ improvement: 5, itemTier: 4, crafterTier: 4 }).why, 'max');
  assert.deepEqual(plan({ condition: 100, improvement: 2, itemTier: 5, crafterTier: 4 }), { ok: true, condition: 1000, improvement: 2 }, 'a Master mends dragon gear');
  assert.equal(plan({ itemTier: 5, crafterTier: 4 }).why, 'tier');
  assert.equal(plan({ itemTier: 4, crafterTier: 5, daedric: true }).why, 'daedric');
  assert.deepEqual(plan({ condition: 5, itemTier: 4, crafterTier: 5, daedric: true }), { ok: true, condition: 1000, improvement: 0 });
});
