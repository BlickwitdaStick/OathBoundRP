'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const service = require('./spell-tomes-service');
const rules = require('./core/spell-tomes');

const PLAYER = 0xff000010;
const CHEST = 0x500;
const PARCEL_CHEST = 0x501;
const TABLE = 0x502;
const PLACED = 0x503;
const BODY = 0x504;
const SHOP = 0x505;
const [WARD, FLAMES, FIREBALL, SHAMAN, SHADOW, SHADOW_STAFF, GOLD] = [0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xf];
const PAPER = 0x33761, INK = 0x4c3c6, PETTY = 0x2e4e3;

const hex = (id) => `${id.toString(16)}:Skyrim.esm`;
const DATA = {
  containers: [hex(0x10)], shops: [hex(0x11)], placed: [hex(PLACED)], lostItems: [hex(SHADOW_STAFF)],
  tomes: {
    [hex(WARD)]: { spell: hex(0xb1), school: 'restoration', min: 0, find: true },
    [hex(FLAMES)]: { spell: hex(0xb2), school: 'destruction', min: 0, find: true },
    [hex(FIREBALL)]: { spell: hex(0xb3), school: 'destruction', min: 50 },
    [hex(SHAMAN)]: { spell: hex(0xb4), school: 'shamanism', min: 0 },
    [hex(SHADOW)]: { spell: hex(0xb5), school: 'lost', min: 0 }
  }
};

async function setup({ taught = {}, rolls = [], rank = null, level = 10, known = [], dbDown = false } = {}) {
  const t = { notes: [], sql: [], pushed: [], filled: [], later: [], taught: { magic: false, enchanting: false, ...taught }, rank };
  const store = new Map();
  t.inv = (id, entries) => (entries ? store.set(`${id}:inventory`, { entries }) : store.get(`${id}:inventory`).entries);
  t.get = (id, key) => store.get(`${id}:${key}`);
  const bases = { [CHEST]: 0x10, [PARCEL_CHEST]: 0x10, [SHOP]: 0x11, [TABLE]: 0x12, [BODY]: 0x13 };
  const at = { cellOrWorldDesc: hex(0x77), pos: [0, 0, 0] };
  t.at = at;
  for (const [id, base] of Object.entries(bases)) { store.set(`${id}:baseDesc`, hex(base)); store.set(`${id}:locationalData`, at); }
  store.set(`${BODY}:type`, 'MpActor');
  store.set(`${BODY}:isDead`, true);
  const records = {
    0x77: { type: 'CELL', fields: [{ type: 'XLCN', data: [0x99, 0, 0, 0] }] },
    0x78: { type: 'CELL', fields: [{ type: 'XLCN', data: [0x99, 0, 0, 0] }] },
    0x12: { type: 'FURN', fields: [{ type: 'KWDA', data: [0x20, 0, 0, 0] }] },
    0x20: { type: 'KYWD', editorId: 'WICraftingEnchanting', fields: [] }
  };
  const api = {
    get: (id, key) => store.get(`${id}:${key}`),
    set: (id, key, value) => store.set(`${id}:${key}`, value),
    getIdFromDesc: (desc) => parseInt(desc, 16),
    getDescFromId: hex,
    lookupEspmRecordById: (id) => ({ record: records[id], toGlobalRecordId: (x) => x }),
    makeProperty() {}
  };
  t.api = api;
  t.rolls = rolls;
  const org = { id: 'college', name: 'College of Bromjunaar' };
  const ranks = [{ key: 'arch', name: 'Arch-Mage', position: 60 }, { key: 'novice', name: 'Novice', position: 10 }];
  await service.initialize({
    mp: () => api,
    db: { query: async (sql, params) => { if (dbDown) throw new Error('no table'); if (/^SELECT/.test(sql)) return []; t.sql.push(params); return []; } },
    commands: {
      getActiveCharacterData: (a) => (a === PLAYER ? { characterId: 1 } : null),
      listActiveActorIds: () => [PLAYER],
      sendNotification: (a, m) => t.notes.push(m)
    },
    activationEvents: { subscribe() {}, unsubscribe() {} },
    holdstones: () => ({ getIndex: () => ({ orgs: new Map([[org.id, org]]), objectsById: new Map([[PARCEL_CHEST, {}]]) }) }),
    parcelLocks: { ranksOf: () => ranks, memberRank: () => ranks.find((r) => r.key === t.rank) || null },
    skills: () => ({ taughtOf: async () => t.taught, skillLevel: async () => level }),
    knownSpells: () => known,
    fillChest: (id) => { t.filled.push(id); if (t.loot) t.inv(id, t.loot); },
    nameOf: (id) => `Spell Tome: ${id.toString(16)}`,
    pushModal: (a, type, data) => t.pushed.push([type, data]),
    data: () => DATA,
    random: () => (t.rolls.length ? t.rolls.shift() : 0.99),
    setTimeout: (fn) => t.later.push(fn),
    logger: { log() {}, error() {} }
  });
  await service.learn(PLAYER);
  return t;
}

const open = (id) => service.handleActivation(id, PLAYER);
const ids = (entries) => entries.map((e) => e.baseId);

beforeEach(() => service._resetForTest());

test('loot never holds a tome; now and then a Novice one is there instead', async () => {
  const t = await setup();
  t.loot = [{ baseId: GOLD, count: 5 }, { baseId: FIREBALL, count: 1 }];
  open(CHEST);
  assert.deepEqual(t.filled, [CHEST], 'filled before anyone sees inside');
  assert.deepEqual(ids(t.inv(CHEST)), [GOLD]);
  t.inv(CHEST, [{ baseId: FIREBALL, count: 1 }]);
  t.rolls = [0, 0];
  open(CHEST);
  assert.deepEqual(ids(t.inv(CHEST)), [WARD]);
  open(CHEST);
  assert.deepEqual(ids(t.inv(CHEST)), [WARD], 'the find stays until it is taken');
  t.inv(BODY, [{ baseId: FLAMES, count: 1 }]);
  open(BODY);
  assert.deepEqual(t.inv(BODY), []);
});

test('a place never gives the same tome twice, in any of its cells', async () => {
  const t = await setup();
  const find = (cell) => {
    t.at.cellOrWorldDesc = hex(cell);
    t.inv(CHEST, [{ baseId: FIREBALL, count: 1 }]);
    t.rolls = [0, 0];
    open(CHEST);
    return ids(t.inv(CHEST));
  };
  assert.deepEqual(find(0x77), [WARD]);
  assert.deepEqual(find(0x78), [FLAMES], 'same location, other cell');
  assert.deepEqual(find(0x77), [], 'nothing left to give');
  assert.deepEqual(find(0x79), [WARD], 'another place');
  assert.deepEqual(t.sql.map((p) => p[0]), [hex(0x99), hex(0x99), `${hex(0x79)}@0,0`]);
});

test('no finds without the table, and none in shops', async () => {
  const t = await setup({ dbDown: true, rolls: [0, 0] });
  t.inv(CHEST, [{ baseId: FIREBALL, count: 1 }]);
  open(CHEST);
  assert.deepEqual(t.inv(CHEST), []);
  service._resetForTest();
  const s = await setup({ rolls: [0, 0] });
  s.inv(SHOP, [{ baseId: FLAMES, count: 1 }]);
  open(SHOP);
  assert.deepEqual(s.inv(SHOP), []);
});

test('tomes players put away stay, and parcel containers are left alone', async () => {
  const t = await setup();
  t.inv(CHEST, [{ baseId: FIREBALL, count: 3 }]);
  t.api.onPutItem(CHEST, PLAYER, FIREBALL, 1);
  open(CHEST);
  assert.deepEqual(t.inv(CHEST), [{ baseId: FIREBALL, count: 1 }]);
  t.inv(PARCEL_CHEST, [{ baseId: FIREBALL, count: 2 }]);
  open(PARCEL_CHEST);
  assert.equal(t.inv(PARCEL_CHEST)[0].count, 2);
  assert.equal(open(PLACED), false, 'tomes lying in the world cannot be taken');
});

test('without magic a tome cannot be read and comes back; its name follows what they are taught', async () => {
  const t = await setup();
  assert.deepEqual(t.get(PLAYER, service.VIEW_PROPERTY), { hide: true });
  t.inv(PLAYER, [{ baseId: FLAMES, count: 1 }]);
  assert.equal(t.api.onReadBook(PLAYER, FLAMES), false);
  assert.match(t.notes.pop(), /Daedric/);
  assert.equal(t.later.length, 1, 'the inventory is sent again');
  assert.equal(t.api.onReadBook(PLAYER, 0x999), undefined, 'other books');
  t.taught = { magic: true, enchanting: false };
  await service.tick();
  assert.deepEqual(t.get(PLAYER, service.VIEW_PROPERTY), { hide: false });
  assert.equal(t.api.onReadBook(PLAYER, FLAMES), undefined);
});

test('enchanting tables are closed until Enchanting is taught', async () => {
  const t = await setup();
  assert.equal(open(TABLE), false);
  assert.match(t.notes.pop(), /Master Enchanter/);
  t.taught = { magic: false, enchanting: true };
  await service.tick();
  assert.equal(open(TABLE), undefined);
});

test('only the Archmage writes tomes, of spells they know and have the skill for, and pays', async () => {
  const t = await setup({ rank: 'novice', known: [0xb2, 0xb3, 0xb4] });
  t.inv(PLAYER, [{ baseId: PAPER, count: 2 }, { baseId: INK, count: 1 }, { baseId: PETTY, count: 1 }]);
  await service.write(PLAYER, FLAMES);
  assert.match(t.notes.pop(), /Only the Archmage/);
  t.rank = 'arch';
  await service.openScribe(PLAYER);
  const { spells } = t.pushed.pop()[1];
  assert.deepEqual(spells.map((s) => [s.id, s.ok, s.why]), [[FLAMES, true, ''], [FIREBALL, false, 'Needs Adept Destruction']], 'the Skaal keep theirs');
  await service.write(PLAYER, WARD);
  assert.match(t.notes.pop(), /do not know/);
  await service.write(PLAYER, FIREBALL);
  assert.match(t.notes.pop(), /Needs Adept/);
  await service.write(PLAYER, FLAMES);
  assert.deepEqual(t.inv(PLAYER), [{ baseId: PAPER, count: 1 }, { baseId: FLAMES, count: 1 }]);
  await service.write(PLAYER, FLAMES);
  assert.match(t.notes.pop(), /materials/);
});

test('the Archmage is found by name, by id, or nobody', () => {
  const orgs = [{ id: 'a', name: 'Companions' }, { id: 'b', name: 'Bromjunaar' }];
  const ranks = () => [{ key: 'low', name: 'Student', position: 1 }, { key: 'top', name: 'Master', position: 9 }];
  assert.equal(rules.archmageRank(orgs, ranks).rankKey, 'top');
  assert.equal(rules.archmageRank(orgs, ranks, 'a').orgId, 'a');
  assert.equal(rules.archmageRank([orgs[0]], ranks), null);
});

test('our own windows do not name a tome to someone without magic', async () => {
  const t = await setup();
  assert.equal(service.shownName(PLAYER, FLAMES, 'Spell Tome: Flames'), service.HIDDEN_NAME);
  assert.equal(service.shownName(PLAYER, GOLD, 'Gold'), 'Gold');
  t.taught = { magic: true, enchanting: false };
  await service.tick();
  assert.equal(service.shownName(PLAYER, FLAMES, 'Spell Tome: Flames'), 'Spell Tome: Flames');
  assert.equal(service.shownName(0, FLAMES, 'Spell Tome: Flames'), service.HIDDEN_NAME, 'told to both sides of a trade');
});

test('in the game a tome is letters without meaning, and itself again once magic is known', () => {
  const books = {};
  const book = (id, name, value) => { books[id] = { name, value, getName() { return this.name; }, setName(n) { this.name = n; }, getGoldValue() { return this.value; }, setGoldValue(v) { this.value = v; } }; };
  book(1, 'Spell Tome: Flames', 50);
  book(2, 'Spell Tome: Blizzard', 1350);
  const run = new Function('ctx', service.viewSnippet([1, 2], []));
  const start = () => ({ storage: {}, Game: { getFormEx: (id) => books[id] || null } });
  const show = (sp, state, hide) => { for (let i = 0; i < 3; i++) run({ value: { hide }, sp, state }); return [1, 2].map((id) => books[id].name); };
  const sp = start();
  const state = {};
  const hidden = show(sp, state, true);
  for (const name of hidden) assert.match(name, /^[\ue041-\ue05a]{4,9} [\ue041-\ue05a]{4,9}$/);
  assert.equal(books[2].value, books[1].value, 'the price tells nothing');
  assert.deepEqual(show(sp, {}, true), hidden, 'the same until the game is closed, after a new login too');
  assert.deepEqual(show(sp, state, false), ['Spell Tome: Flames', 'Spell Tome: Blizzard']);
  assert.equal(books[2].value, 1350);
  assert.notDeepEqual(show(start(), {}, true), hidden, 'other letters the next time');
});

test('shadow magic: no tome or staff of it stays with anyone, and none can be read or written', async () => {
  const t = await setup({ taught: { magic: true }, known: [0xb5], rank: 'arch' });
  assert.equal(service.handleRead(PLAYER, SHADOW), false);
  assert.match(t.notes.at(-1), /faded/);
  t.inv(CHEST, [{ baseId: GOLD, count: 1 }, { baseId: SHADOW, count: 1 }, { baseId: SHADOW_STAFF, count: 1 }]);
  open(CHEST);
  assert.deepEqual(ids(t.inv(CHEST)), [GOLD]);
  service._resetForTest();
  const u = await setup({ taught: { magic: true } });
  u.inv(PLAYER, [{ baseId: SHADOW, count: 1 }, { baseId: FLAMES, count: 1 }, { baseId: SHADOW_STAFF, count: 1 }]);
  service._forgetForTest(PLAYER);
  await service.learn(PLAYER);
  assert.deepEqual(ids(u.inv(PLAYER)), [FLAMES]);
});
