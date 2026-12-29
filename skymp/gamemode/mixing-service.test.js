'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const service = require('./mixing-service');
const rules = require('./core/mixing-rules');
const blanks = require('./core/blank-potions');
const names = require('./core/form-names');

const [ME, YOU] = [0xff000010, 0xff000011];
const [WHEAT, BLISTERWORT, NIRNROOT, GOLD] = [0x100, 0x101, 0x102, 0xf];
const [HEAL, FORTIFY, HARM] = [0x300, 0x301, 0x302];
const POTION = blanks.POTIONS.first;
const POISON = blanks.POISONS.first;

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const efit = (m, a, d) => { const b = Buffer.alloc(12); b.writeFloatLE(m, 0); b.writeUInt32LE(a, 4); b.writeUInt32LE(d, 8); return b; };
const ingredient = (...list) => ({ type: 'INGR', fields: list.flatMap(([id, m, d]) => [{ type: 'EFID', data: u32(id) }, { type: 'EFIT', data: efit(m, 0, d) }]) });
const RECORDS = {
  [WHEAT]: ingredient([HEAL, 5, 0], [FORTIFY, 4, 60]),
  [BLISTERWORT]: ingredient([HEAL, 5, 0], [FORTIFY, 4, 60], [HARM, 2, 0]),
  [NIRNROOT]: ingredient([HARM, 2, 0]),
  [GOLD]: { type: 'MISC', fields: [] }
};
const heal = (count = 1, magnitude = 20.4) => ({ count, poison: false, gold: 31.7, effects: [[HEAL, magnitude, 0, 0, 30.2]] });
const one = (baseId, count = 1) => ({ baseId, count });

async function setup({ inv, rows = [], dbDown = false }) {
  const t = { notes: [], rows, filled: {}, sent: [], online: [ME, YOU] };
  const props = new Map([[ME, { entries: inv }], [YOU, { entries: inv.map((e) => ({ ...e })) }]]);
  const api = {
    get: (id) => props.get(id),
    set: (id, key, value) => { if (key === 'inventory') props.set(id, value); else t.sent.push([id, key, value]); },
    makeProperty() {},
    setPotionEffects: (id, effects) => { t.filled[id] = effects; },
    getIdFromDesc: (d) => parseInt(d, 16),
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    lookupEspmRecordById: (id) => (RECORDS[id] ? { record: RECORDS[id], toGlobalRecordId: (x) => x } : {})
  };
  names._setForTest({ [HEAL]: 'Restore Health', [FORTIFY]: 'Fortify Health', [HARM]: 'Damage Health' });
  await service.initialize({
    mp: () => api,
    db: { query: async (sql, p) => {
      if (dbDown) throw new Error('no table');
      if (/^SELECT/.test(sql)) return t.rows;
      t.rows.push({ blank: p[0], poison: p[1], gold: p[2], effects: p[3] });
      return [];
    } },
    commands: {
      listActiveActorIds: () => t.online,
      getActiveCharacterData: (a) => (t.online.includes(a) ? { characterId: a & 0xff } : null),
      sendNotification: (_a, text) => t.notes.push(text)
    },
    logger: { log() {}, warn() {}, error() {} }
  });
  t.inv = (who = ME) => props.get(who).entries;
  t.visit = (removed, made, who = ME) => service.onVisit(who, { removed, made });
  return t;
}

afterEach(() => { service.shutdown(); names._setForTest(null); });

test('a mix becomes a potion the server knows, and the ingredients go', async () => {
  const t = await setup({ inv: [one(WHEAT, 3), one(BLISTERWORT, 2), one(GOLD, 9)] });
  service.tick();
  await t.visit([one(WHEAT, 2), one(BLISTERWORT, 2)], [heal(2)]);
  assert.deepEqual(t.inv(), [one(WHEAT, 1), one(GOLD, 9), one(POTION, 2)]);
  assert.deepEqual(t.filled[POTION], [[HEAL, 20, 0, 0]]);
  assert.equal(names.nameOf(POTION), 'Potion of Restore Health');
  const news = t.sent.filter(([, key]) => key === service.PROPERTY_NEW);
  assert.deepEqual(news.map(([id]) => id), [ME, YOU], 'every game learns it');
  assert.deepEqual(news[0][2].list, [[POTION, 'Potion of Restore Health', 32, [[HEAL, 20, 0, 0, 30]]]]);
});

test('the same mix is the same potion, also for two players at once', async () => {
  const t = await setup({ inv: [one(WHEAT, 2), one(BLISTERWORT, 2)] });
  await Promise.all([
    t.visit([one(WHEAT), one(BLISTERWORT)], [heal(1)]),
    t.visit([one(WHEAT), one(BLISTERWORT)], [heal(1, 19.9)], YOU)
  ]);
  assert.equal(t.rows.length, 1);
  await t.visit([one(WHEAT), one(BLISTERWORT)], [heal(1)]);
  assert.deepEqual(t.inv(), [one(POTION, 2)]);
  assert.deepEqual(t.inv(YOU).filter((e) => e.baseId === POTION), [one(POTION, 1)]);
});

test('a poison takes a blank poison, and a restart keeps what they are', async () => {
  let t = await setup({ inv: [one(NIRNROOT), one(BLISTERWORT)] });
  await t.visit([one(NIRNROOT), one(BLISTERWORT)], [{ count: 1, poison: true, gold: 9, effects: [[HARM, 8, 0, 0, 9]] }]);
  assert.deepEqual(t.inv(), [one(POISON)]);
  const rows = t.rows;
  service.shutdown();
  t = await setup({ inv: [], rows });
  assert.deepEqual(t.filled, { [POISON]: [[HARM, 8, 0, 0]] });
  service.tick();
  assert.equal(t.sent.find(([id, key]) => id === ME && key === service.PROPERTY)[2].list[0][1], 'Poison of Damage Health');
});

test('nobody gets potions without names while the names are being read', async () => {
  const t = await setup({ inv: [] });
  names._setForTest(null);
  service.tick();
  assert.equal(t.sent.length, 0);
  names._setForTest({});
  service.tick();
  assert.equal(t.sent.length, 2);
});

test('ingredients that share nothing are spent', async () => {
  const t = await setup({ inv: [one(WHEAT), one(NIRNROOT)] });
  await t.visit([one(WHEAT), one(NIRNROOT)], []);
  assert.deepEqual(t.inv(), []);
  assert.equal(t.notes.length, 0);
});

test('nothing changes when the report does not add up', async () => {
  const start = [one(WHEAT, 2), one(BLISTERWORT, 2), one(NIRNROOT), one(GOLD, 9)];
  const bad = [
    [[one(WHEAT), one(NIRNROOT)], [heal()]],
    [[one(WHEAT, 3), one(BLISTERWORT)], [heal()]],
    [[one(WHEAT), one(BLISTERWORT)], [heal(2)]],
    [[one(GOLD, 2)], []],
    [[], [heal()]],
    [[one(WHEAT), one(BLISTERWORT)], [{ count: 1, effects: [] }]],
    [[one(WHEAT), one(BLISTERWORT)], [{ count: 1, effects: [[HEAL, 'x', 0, 0, 0]] }]],
    ['x', null]
  ];
  for (const [removed, made] of bad) {
    const t = await setup({ inv: start.map((e) => ({ ...e })) });
    await t.visit(removed, made);
    assert.deepEqual(t.inv(), start, JSON.stringify([removed, made]));
    assert.equal(t.notes.length, 1);
    service.shutdown();
  }
});

test('one ingredient twice is refused, and the player is told why', async () => {
  const t = await setup({ inv: [one(BLISTERWORT, 2)] });
  await t.visit([one(BLISTERWORT, 2)], [heal()]);
  assert.deepEqual(t.inv(), [one(BLISTERWORT, 2)]);
  assert.match(t.notes[0], /two different ingredients/);
});

test('without the table the ingredients stay', async () => {
  const t = await setup({ inv: [one(WHEAT), one(BLISTERWORT)], dbDown: true });
  await t.visit([one(WHEAT), one(BLISTERWORT)], [heal()]);
  assert.deepEqual(t.inv(), [one(WHEAT), one(BLISTERWORT)]);
});

test('strength has a limit, and a full set of blanks falls back to the closest mix', () => {
  const used = [WHEAT, BLISTERWORT].map((baseId) => ({ baseId, effects: [{ id: HEAL, magnitude: 5, area: 0, duration: 0 }] }));
  assert.deepEqual(rules.potionOf({ gold: 1, effects: [[HEAL, 99999, 5, 60, 1]] }, used).effects, [[HEAL, 200, 0, 0, 1]]);
  const p = (m, poison = false) => ({ poison, gold: 1, effects: [[HEAL, m, 0, 0, 1]] });
  assert.equal(rules.closest(p(50), [[1, p(10)], [2, p(40)], [3, p(50, true)]]), 2);
  assert.equal(rules.closest(p(50, true), [[1, p(10)]]), null);
});

test('the game fills each list once', () => {
  const set = [];
  const ctx = { state: {}, sp: { setPotion: (...a) => set.push(a) }, value: { kind: 'all', key: 'a', list: [[POTION, 'Potion of X', 3, [[HEAL, 5, 0, 10, 2]]]] } };
  const run = new Function('ctx', service.VIEW_SNIPPET);
  run(ctx); run(ctx);
  assert.deepEqual(set, [[POTION, 'Potion of X', 3, [{ effectId: HEAL, magnitude: 5, area: 0, duration: 10, cost: 2 }]]]);
  run({ ...ctx, value: { kind: 'new', key: 'b', list: ctx.value.list } });
  assert.equal(set.length, 2);
});
