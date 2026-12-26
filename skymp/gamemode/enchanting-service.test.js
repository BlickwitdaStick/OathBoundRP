'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const service = require('./enchanting-service');
const rules = require('./core/enchanting-rules');

const ACTOR = 0xff000010;
const [SWORD, FIRE_SWORD, HELMET, GEM, EMPTY_GEM, STAR, GOLD] = [0x100, 0x101, 0x102, 0x103, 0x104, 0x105, 0xf];
const [FIRE_BASE, FIRE_ENCH, FROST_BASE, HEALTH_BASE] = [0x200, 0x201, 0x202, 0x203];
const [FIRE, FIRE_PERK, FROST, HEALTH] = [0x300, 0x301, 0x302, 0x303];

const u32 = (...n) => { const b = Buffer.alloc(n.length * 4); n.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b; };
const efit = (m, a, d) => { const b = Buffer.alloc(12); b.writeFloatLE(m, 0); b.writeUInt32LE(a, 4); b.writeUInt32LE(d, 8); return b; };
const ench = (weapon, base, effects) => ({
  type: 'ENCH',
  fields: [{ type: 'ENIT', data: u32(0, 0, weapon ? 1 : 0, 0, 0, 6, 0, base, 0) },
    ...effects.flatMap(([id, m, a, d]) => [{ type: 'EFID', data: u32(id) }, { type: 'EFIT', data: efit(m, a, d) }])]
});
const RECORDS = {
  [SWORD]: { type: 'WEAP', fields: [] },
  [FIRE_SWORD]: { type: 'WEAP', fields: [{ type: 'EITM', data: u32(FIRE_ENCH) }] },
  [HELMET]: { type: 'ARMO', fields: [] },
  [GEM]: { type: 'SLGM', fields: [{ type: 'SOUL', data: Buffer.from([3]) }] },
  [EMPTY_GEM]: { type: 'SLGM', fields: [{ type: 'SOUL', data: Buffer.from([0]) }] },
  [STAR]: { type: 'SLGM', fields: [{ type: 'SOUL', data: Buffer.from([0]) }] },
  [GOLD]: { type: 'MISC', fields: [] },
  [FIRE_BASE]: ench(true, 0, [[FIRE, 10, 0, 0], [FIRE_PERK, 10, 0, 0]]),
  [FIRE_ENCH]: ench(true, FIRE_BASE, [[FIRE, 5, 0, 0]]),
  [FROST_BASE]: ench(true, 0, [[FROST, 10, 0, 0]]),
  [HEALTH_BASE]: ench(false, 0, [[HEALTH, 20, 0, 0]])
};
const FIRE_TEXT = 'w;300:12.5:0:0:34.21:0,301:12.5:0:0:34.21:1';

async function setup({ entries, known = [], taught = true, dbDown = false }) {
  const t = { notes: [], inserted: [], sets: [], character: 1 };
  const props = { inventory: { entries } };
  const api = {
    get: (id, key) => props[key],
    set: (id, key, value) => { props[key] = value; t.sets.push(key); },
    makeProperty() {},
    getIdFromDesc: (d) => parseInt(d, 16),
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    lookupEspmRecordById: (id) => (RECORDS[id] ? { record: RECORDS[id], toGlobalRecordId: (x) => x } : {})
  };
  await service.initialize({
    mp: () => api,
    db: { query: async (sql, params) => {
      if (dbDown) throw new Error('no table');
      if (/^SELECT/.test(sql)) return known.map((id) => ({ enchantment: `${id.toString(16)}:Skyrim.esm` }));
      t.inserted.push(params);
      return [];
    } },
    commands: {
      listActiveActorIds: () => [ACTOR],
      getActiveCharacterData: () => ({ characterId: t.character }),
      sendNotification: (_a, text) => t.notes.push(text)
    },
    skills: () => ({ taughtOf: async () => ({ magic: true, enchanting: taught }) }),
    nameOf: (id) => (id === SWORD ? 'Iron Sword' : 'Thing'),
    logger: { log() {}, warn() {}, error() {} }
  });
  await service.tick();
  t.inv = () => props.inventory.entries;
  t.shown = () => props[service.PROPERTY].ids;
  t.visit = (removed, added) => service.onVisit(ACTOR, { removed, added });
  return t;
}
afterEach(() => service.shutdown());

const one = (baseId, extra = {}) => ({ baseId, count: 1, ...extra });

test('an enchanted item is kept, its gem is used up', async () => {
  const t = await setup({ entries: [{ baseId: SWORD, count: 2 }, { baseId: GEM, count: 3 }], known: [FIRE_BASE] });
  await t.visit([one(SWORD), one(GEM)], [one(SWORD, { enchantment: FIRE_TEXT, maxCharge: 1000, name: 'Ember (Fine)' })]);
  assert.deepEqual(t.inv(), [{ baseId: SWORD, count: 1 }, { baseId: GEM, count: 2 }, { baseId: SWORD, count: 1, enchantment: FIRE_TEXT, maxCharge: 1000, name: 'Ember' }]);
});

test('improvement and wear come from the server, a name like the form is dropped', async () => {
  const t = await setup({ entries: [one(SWORD, { health: 1.2, condition: 700 }), one(GEM)], known: [FIRE_BASE] });
  await t.visit([one(SWORD, { health: 1.2 }), one(GEM)], [one(SWORD, { health: 1.2, condition: 1000, enchantment: FIRE_TEXT, maxCharge: 9999, name: 'Iron Sword (Superior)' })]);
  assert.deepEqual(t.inv(), [{ baseId: SWORD, count: 1, health: 1.2, condition: 700, enchantment: FIRE_TEXT, maxCharge: 1000 }]);
});

test('breaking an item down teaches its base enchantment once and for all', async () => {
  const t = await setup({ entries: [{ baseId: FIRE_SWORD, count: 2 }] });
  await t.visit([one(FIRE_SWORD)], []);
  assert.deepEqual(t.inv(), [{ baseId: FIRE_SWORD, count: 1 }]);
  assert.deepEqual(t.inserted, [[1, '200:Skyrim.esm']]);
  assert.deepEqual(t.shown(), [FIRE_BASE]);
  await t.visit([one(FIRE_SWORD)], []);
  assert.equal(t.inserted.length, 1);
});

test('what was learned in the same visit can be used at once', async () => {
  const t = await setup({ entries: [one(FIRE_SWORD), one(SWORD), one(GEM)] });
  await t.visit([one(SWORD), one(GEM), one(FIRE_SWORD)], [one(SWORD, { enchantment: FIRE_TEXT, maxCharge: 1000 })]);
  assert.equal(t.inv().length, 1);
  assert.equal(t.inv()[0].enchantment, FIRE_TEXT);
});

test('a star comes back empty', async () => {
  const t = await setup({ entries: [one(SWORD), one(STAR, { soul: 5 })], known: [FIRE_BASE] });
  await t.visit([one(SWORD), one(STAR, { soul: 5 })], [one(STAR), one(SWORD, { enchantment: FIRE_TEXT, maxCharge: 3000 })]);
  assert.deepEqual(t.inv(), [{ baseId: STAR, count: 1 }, { baseId: SWORD, count: 1, enchantment: FIRE_TEXT, maxCharge: 3000 }]);
});

test('two known enchantments fit on one item', async () => {
  const text = 'w;300:10:0:0:1:0,302:10:0:0:1:0';
  const t = await setup({ entries: [one(SWORD), one(GEM)], known: [FIRE_BASE, FROST_BASE] });
  await t.visit([one(SWORD), one(GEM)], [one(SWORD, { enchantment: text, maxCharge: 1000 })]);
  assert.equal(t.inv()[0].enchantment, text);
});

test('strength is capped', () => {
  const known = [{ weapon: true, effects: [{ id: FIRE, magnitude: 10, area: 0, duration: 0 }] }];
  assert.equal(rules.allowed('w;300:50:0:0:1:0', known), 'w;300:50:0:0:1:0');
  assert.equal(rules.allowed('w;300:50.01:9:9:1:0', known), 'w;300:50:0:0:1:0');
});

test('nothing changes when the report does not add up', async () => {
  const start = [one(SWORD), one(GEM), one(HELMET), one(GOLD), one(EMPTY_GEM), one(SWORD, { worn: true, health: 1.5 })];
  const made = one(SWORD, { enchantment: FIRE_TEXT, maxCharge: 1000 });
  const bad = [
    [[one(SWORD)], [made]],
    [[one(SWORD), one(EMPTY_GEM)], [made]],
    [[one(GEM)], [made]],
    [[one(SWORD), one(GEM)], [made, made]],
    [[one(SWORD), one(GEM)], []],
    [[one(SWORD), one(GEM)], [one(SWORD, { enchantment: 'w;302:10:0:0:1:0' })]],
    [[one(SWORD), one(GEM)], [one(SWORD, { enchantment: 'junk' })]],
    [[one(HELMET), one(GEM)], [one(HELMET, { enchantment: FIRE_TEXT })]],
    [[one(SWORD), one(GEM)], [one(HELMET, { enchantment: FIRE_TEXT })]],
    [[one(SWORD), one(GEM)], [made, one(GOLD)]],
    [[one(GOLD)], []],
    [[one(SWORD, { health: 1.5 }), one(GEM)], [one(SWORD, { health: 1.5, enchantment: FIRE_TEXT })]],
    [[one(FIRE_SWORD)], []],
    ['x', null]
  ];
  for (const [removed, added] of bad) {
    const t = await setup({ entries: start.map((e) => ({ ...e })), known: [FIRE_BASE] });
    await t.visit(removed, added);
    assert.deepEqual(t.inv(), start, JSON.stringify([removed, added]));
    assert.ok(t.sets.includes('inventory'), 'their game is put back in line');
    assert.equal(t.inserted.length, 0);
    service.shutdown();
  }
});

test('someone who was not taught gets everything back', async () => {
  const t = await setup({ entries: [one(SWORD), one(GEM)], known: [FIRE_BASE], taught: false });
  await t.visit([one(SWORD), one(GEM)], [one(SWORD, { enchantment: FIRE_TEXT })]);
  assert.equal(t.inv().length, 2);
  assert.equal(t.notes.length, 1);
});

test('without the table it works until the next login', async () => {
  const t = await setup({ entries: [one(FIRE_SWORD), one(SWORD), one(GEM)], dbDown: true });
  await t.visit([one(FIRE_SWORD)], []);
  await t.visit([one(SWORD), one(GEM)], [one(SWORD, { enchantment: FIRE_TEXT, maxCharge: 1000 })]);
  assert.equal(t.inv()[0].enchantment, FIRE_TEXT);
});

test('the marks of the last character are taken off', () => {
  const marks = {};
  const sp = { storage: {}, Game: { getFormEx: (id) => ({ setPlayerKnows: (on) => { marks[id] = on; } }) } };
  const run = new Function('ctx', service.VIEW_SNIPPET);
  run({ sp, state: {}, value: { key: 1, ids: [1, 2] } });
  run({ sp, state: {}, value: { key: 2, ids: [2, 3] } });
  assert.deepEqual(marks, { 1: false, 2: true, 3: true });
});
