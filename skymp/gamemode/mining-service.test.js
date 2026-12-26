'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const mining = require('./mining-service');
const { canMine } = require('./core/skills');

const PLUGINS = ['Skyrim.esm', 'Dragonborn.esm'];
const idOf = (desc) => { const [h, p] = desc.split(':'); return ((PLUGINS.findIndex((x) => x.toLowerCase() === p.toLowerCase()) << 24) | parseInt(h, 16)) >>> 0; };
const descOf = (id) => `${(id & 0xffffff).toString(16)}:${PLUGINS[id >>> 24]}`;
const ANN = 0xff000014;
const BOB = 0xff000015;
const NPC = 0xff000099;
const PICKAXE = 0xe3c16;
const NORD_PICKAXE = 0x010398e6;
const [IRON, EBONY, STALHRIM, GEODE, RUBY] = [0x71cf3, 0x5acdc, 0x0102b06b, 0, 0x63b42];
const [TOOLS, STAL_TOOLS, GEMS] = [0x10acc4, 0x0100aaaa, 0x638b3];
const VEIN = 0x1000;
const EBONY_VEIN = 0x1001;
const STAL_VEIN = 0x1002;
const GEODE_VEIN = 0x1003;
const RUBY_VEIN = 0x1004;
const MARKER = 0x2000;
let w;

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const text = (s) => Buffer.concat([u16(s.length), Buffer.from(s, 'latin1')]);
function vmad(props) {
  const p = Object.entries(props).filter(([, v]) => v[1]).map(([k, [type, n]]) => Buffer.concat([text(k), Buffer.from([type, 1]), type === 1 ? Buffer.concat([u32(0), u32(n)]) : u32(n)]));
  return Buffer.concat([u16(5), u16(2), u16(1), text('MineOreScript'), Buffer.from([0]), u16(p.length), ...p]);
}
const rec = (type, editorId, ...fields) => ({ record: { type, editorId, fields: fields.map(([t, data]) => ({ type: t, data })) }, toGlobalRecordId: (x) => x });
const veinRec = (ore, tools, total = 0) => rec('ACTI', 'MineOre', ['VMAD', vmad({ Ore: [1, ore], lItemGems10: [1, GEMS], mineOreToolsList: [1, tools], ResourceCountTotal: [3, total] })]);

/** ore_veins and inventories with real transactions: nothing sticks before commit. */
function fakeDb() {
  const db = { veins: new Map(), inventory: new Map(), ledger: [], failOn: null, lock: Promise.resolve() };
  db.query = async (sql, [desc] = []) => (db.veins.has(desc) ? [{ ...db.veins.get(desc) }] : []);
  db.getConnection = async () => {
    let free;
    const before = db.lock;
    db.lock = new Promise((r) => { free = r; });
    await before;
    let todo = [];
    const row = (desc) => todo.filter((t) => t.desc === desc).map((t) => t.row).pop() || db.veins.get(desc);
    return {
      beginTransaction: async () => { todo = []; },
      query: async (sql, args) => {
        await new Promise((r) => setImmediate(r));
        if (/^INSERT/.test(sql)) { if (!row(args[0])) todo.push({ desc: args[0], row: { ore_left: args[1], refill_at: 0 } }); return [{}]; }
        if (/^SELECT/.test(sql)) { assert.match(sql, /FOR UPDATE/); return [[{ ...row(args[0]) }]]; }
        todo.push({ desc: args[2], row: { ore_left: args[0], refill_at: args[1] } });
        return [{}];
      },
      give: (characterId, itemId, count) => { if (db.failOn === 'give') throw new Error('full'); todo.push({ give: [characterId, itemId, count] }); },
      commit: async () => { for (const t of todo) { if (t.give) { const k = t.give.slice(0, 2).join(); db.inventory.set(k, (db.inventory.get(k) || 0) + t.give[2]); } else db.veins.set(t.desc, t.row); } todo = []; },
      rollback: async () => { todo = []; },
      release: free
    };
  };
  return db;
}

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
async function pass(ms) {
  const end = w.now + ms;
  for (;;) {
    const due = w.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    w.timers.splice(w.timers.indexOf(due), 1);
    w.now = due.at;
    due.fn();
    await settle();
  }
  w.now = end;
  await settle();
}

async function start(overrides = {}) {
  await mining.initialize({
    mp: () => w.api,
    db: w.db,
    tx: () => ({
      applyInventoryDelta: async (conn, c, item, n) => conn.give(c, item, n),
      recordInventoryLedger: async (_conn, o) => w.db.ledger.push(o),
      deliverToCharacter: async (...a) => w.delivered.push(a)
    }),
    commands: { getActiveCharacterData: (a) => w.chars.get(a) || null, listActiveActorIds: () => [...w.chars.keys()], sendNotification: (a, t) => w.said.push([a, t]) },
    activationEvents: { subscribe: () => {}, unsubscribe: () => {} },
    pushModal: (a, type, data) => w.modals.push([a, type, data]),
    skillLevel: async () => w.level,
    perkBonus: async () => w.more,
    canMine,
    report: (r) => w.exp.push(r),
    nameOf: (id) => ({ [IRON]: 'Iron Ore', [NORD_PICKAXE]: 'Ancient Nordic Pickaxe', [RUBY]: 'Ruby', 0x2e4e2: 'Petty Soul Gem' })[id] || null,
    editorIdOf: (id) => ({ [PICKAXE]: 'weapPickaxe', [NORD_PICKAXE]: 'DLC2AncientNordPickaxe', 0x00aa01: 'BSMPickaxe' })[id] || null,
    isDowned: (c) => w.downed.has(c),
    ebonyEnabled: () => w.ebony,
    refillMs: () => 8 * 3600000,
    papyrus: (_k, _c, _fn, _self, args) => w.idles.push(args),
    ref: (id) => id,
    random: () => 0.5,
    now: () => w.now,
    setTimeout: (fn, ms) => { const t = { fn, at: w.now + ms }; w.timers.push(t); return t; },
    clearTimeout: (t) => { const i = w.timers.indexOf(t); if (i >= 0) w.timers.splice(i, 1); },
    logger: { log: () => {}, error: (...a) => w.errors.push(a.join(' ')) },
    ...overrides
  });
}

beforeEach(async () => {
  mining._resetForTest();
  w = { now: 1e12, timers: [], said: [], modals: [], exp: [], idles: [], delivered: [], errors: [], sets: [], level: 99, more: 0, ebony: false, downed: new Set(), db: fakeDb(), world: new Map() };
  w.chars = new Map([[ANN, { characterId: 1 }], [BOB, { characterId: 2 }]]);
  const records = {
    0x100: veinRec(IRON, TOOLS), 0x101: veinRec(EBONY, TOOLS), 0x102: veinRec(STALHRIM, STAL_TOOLS), 0x103: veinRec(GEODE, TOOLS), 0x104: veinRec(RUBY, TOOLS, 1),
    [IRON]: rec('MISC', 'OreIron'), [EBONY]: rec('MISC', 'OreEbony'), [STALHRIM]: rec('MISC', 'DLC2OreStalhrim'), [RUBY]: rec('MISC', 'GemRuby'),
    [TOOLS]: rec('FLST', 'MineOreToolsList', ['LNAM', u32(PICKAXE)]), [STAL_TOOLS]: rec('FLST', 'x', ['LNAM', u32(NORD_PICKAXE)]),
    [GEMS]: rec('LVLI', 'gems', ['LVLO', Buffer.concat([u32(1), u32(0x2e4e2), u32(1)])]),
    [VEIN]: rec('REFR', null, ['XLKR', Buffer.concat([u32(0), u32(MARKER)])])
  };
  w.api = {
    get: (id, k) => (w.world.get(id) || {})[k],
    set: (id, k, v) => { w.sets.push([id, k, v]); w.world.set(id, { ...(w.world.get(id) || {}), [k]: v }); },
    getIdFromDesc: idOf, getDescFromId: descOf, makeProperty: () => {}, lookupEspmRecordById: (id) => records[id] || {}
  };
  const place = (id, base, pos = [0, 0, 0]) => w.world.set(id, { baseDesc: base, locationalData: { pos, rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' }, inventory: { entries: [] } });
  [VEIN, EBONY_VEIN, STAL_VEIN, GEODE_VEIN, RUBY_VEIN].forEach((id, i) => place(id, `${(0x100 + i).toString(16)}:Skyrim.esm`));
  place(MARKER, 'e2bc7:Skyrim.esm');
  place(ANN, '7:Skyrim.esm', [100, 0, 0]);
  place(BOB, '7:Skyrim.esm', [0, 100, 0]);
  await start();
});

const tool = (a, id = PICKAXE) => { w.world.get(a).inventory = { entries: [{ baseId: id, count: 1 }] }; };
const said = () => (w.said[w.said.length - 1] || [])[1];
const has = (c, item) => w.db.inventory.get(`${c},${item}`) || 0;
const clean = (s) => (s.clean[0] + s.clean[1]) / 2;

async function begin(actorId, veinId = VEIN) {
  assert.equal(mining.handleActivation(veinId, actorId), false);
  await settle();
}
async function swing(actorId, posOf = clean) {
  const { swings } = w.modals.filter((m) => m[0] === actorId && m[1] === 'mining:open').pop()[2];
  for (let i = 0; i < swings.length; i++) {
    await pass(1000);
    mining.handleUiEvent(actorId, { type: 'mining:strike', data: { swing: i, pos: posOf(swings[i]) } });
  }
  await settle();
}

test('no pickaxe, no mining; any pickaxe will do', async () => {
  await begin(ANN);
  assert.equal(said(), 'You need a pickaxe.');
  tool(ANN, 0xaa01);
  await begin(ANN);
  assert.equal(w.modals[0][1], 'mining:open');
});

test('a clean turn gives five ore, EXP, and the swing at the wall', async () => {
  tool(ANN);
  await begin(ANN);
  await swing(ANN);
  assert.equal(has(1, IRON), 5);
  assert.deepEqual(w.delivered, [[ANN, 1, IRON, 5]]);
  assert.deepEqual(w.exp.map((e) => [e.skill, e.amount]), [['prospector', 40]]);
  assert.deepEqual(w.idles.map((i) => i[1]), ['IdlePickaxeEnter', 'IdleForceDefaultState']);
  const stand = w.sets.find(([, k, v]) => k === mining.PROPERTY && v.items.some((i) => i.stand))[2].items.find((i) => i.stand);
  assert.deepEqual([stand.ref, stand.move], [MARKER, true]);
  assert.deepEqual(w.modals.pop().slice(1), ['mining:done', { count: 5, name: 'Iron Ore' }]);
});

test('the vein runs out for everyone, through a restart, and comes back', async () => {
  tool(ANN);
  tool(BOB);
  await begin(ANN); await swing(ANN);
  await begin(ANN); await swing(ANN);
  assert.equal(has(1, IRON), 9, 'nine in a vein');
  assert.equal(said(), 'The vein is worked out.');
  await begin(BOB);
  assert.match(said(), /worked out/);
  mining._resetForTest();
  await start();
  await begin(BOB);
  assert.match(said(), /worked out/);
  await pass(8 * 3600000);
  await begin(BOB); await swing(BOB);
  assert.equal(has(2, IRON), 5);
});

test('spamming E and sending strikes twice gives nothing more', async () => {
  tool(ANN);
  for (let i = 0; i < 5; i++) mining.handleActivation(VEIN, ANN);
  await settle();
  assert.equal(w.modals.filter((m) => m[1] === 'mining:open').length, 1);
  const { swings } = w.modals[0][2];
  await pass(1000);
  for (let i = 0; i < 5; i++) mining.handleUiEvent(ANN, { type: 'mining:strike', data: { swing: i, pos: clean(swings[i]) } });
  mining.handleUiEvent(ANN, { type: 'mining:close' });
  mining.handleUiEvent(ANN, { type: 'mining:close' });
  await settle();
  assert.equal(has(1, IRON), 1);
  assert.equal(w.db.ledger.length, 1);
});

test('one player at a vein; it is free when that one is done', async () => {
  tool(ANN);
  tool(BOB);
  mining.handleActivation(VEIN, ANN);
  mining.handleActivation(VEIN, BOB);
  await settle();
  assert.match(said(), /already mining/);
  await swing(ANN);
  await begin(BOB);
  assert.ok(mining._turns.has(BOB));
});

test('two takes at the same moment never give more than the vein holds', async () => {
  const take = (actorId, characterId) => mining.takeOre({ actorId, characterId, veinId: VEIN, holds: 9, want: 5, extra: 0, itemId: IRON, each: 1 });
  await Promise.all([take(ANN, 1), take(BOB, 2), take(ANN, 1)]);
  assert.equal(has(1, IRON) + has(2, IRON), 9);
});

test('leaving mid-swing gives nothing and does not hold the vein', async () => {
  tool(ANN);
  tool(BOB);
  await begin(ANN);
  await pass(1000);
  w.chars.delete(ANN);
  await begin(BOB);
  assert.ok(mining._turns.has(BOB));
  await pass(mining.TURN_TIMEOUT_MS + 1000);
  assert.equal(has(1, IRON), 0);
  assert.equal(mining._busy.size, 0);
});

test('walking off or going down ends the turn', async () => {
  tool(ANN);
  await begin(ANN);
  w.world.get(ANN).locationalData.pos = [5000, 0, 0];
  await swing(ANN);
  assert.equal(has(1, IRON), 0);
  w.world.get(ANN).locationalData.pos = [0, 0, 0];
  await begin(ANN);
  w.downed.add(1);
  await swing(ANN);
  assert.equal(has(1, IRON), 0);
});

test('ore that cannot be given stays in the vein', async () => {
  tool(ANN);
  w.db.failOn = 'give';
  await begin(ANN); await swing(ANN);
  assert.match(said(), /could not be added/);
  assert.equal(await mining.oreLeft(VEIN, 9), 9);
  assert.equal(w.exp.length, 0);
  assert.equal(mining._busy.size, 0);
});

test('ebony gives nothing until it is switched on', async () => {
  tool(ANN);
  await begin(ANN, EBONY_VEIN);
  assert.match(said(), /Ebony cannot be mined/);
  assert.equal(mining._turns.size, 0);
  w.ebony = true;
  await begin(ANN, EBONY_VEIN); await swing(ANN);
  assert.equal(has(1, EBONY), 5);
});

test('the ore sets the skill needed, stalhrim its own pickaxe', async () => {
  tool(ANN);
  await begin(ANN, STAL_VEIN);
  assert.match(said(), /Ancient Nordic Pickaxe/);
  tool(ANN, NORD_PICKAXE);
  w.level = 79;
  await begin(ANN, STAL_VEIN);
  assert.match(said(), /Master Prospecting/);
  assert.equal(mining._busy.size, 0);
  w.level = 80;
  await begin(ANN, STAL_VEIN);
  assert.ok(mining._turns.has(ANN));
});

test('a geode gives a gem of its list, a gem vein just one', async () => {
  tool(ANN);
  await begin(ANN, GEODE_VEIN); await swing(ANN);
  assert.equal(has(1, 0x2e4e2), 5);
  await begin(ANN, RUBY_VEIN); await swing(ANN);
  assert.equal(has(1, RUBY), 1);
});

test('the ore perks add one more on top', async () => {
  tool(ANN);
  w.more = 100;
  await begin(ANN); await swing(ANN);
  assert.equal(has(1, IRON), 6);
  assert.equal(await mining.oreLeft(VEIN, 9), 4);
});

test("the game's own vein script is kept out, the rest of the world is not", () => {
  assert.equal(w.api[mining.HIT_EVENT](VEIN), false);
  assert.equal(w.api[mining.HIT_EVENT](ANN), undefined);
  assert.equal(mining.handleActivation(VEIN, NPC), undefined);
  assert.equal(mining.handleActivation(MARKER, ANN), false);
  w.world.set(0x3000, { baseDesc: '999:Skyrim.esm' });
  assert.equal(mining.handleActivation(0x3000, ANN), undefined);
});

test('nothing is left to replay at the next login', async () => {
  tool(ANN);
  await begin(ANN); await swing(ANN);
  await pass(10000);
  assert.deepEqual(w.world.get(ANN)[mining.PROPERTY], { items: [] });
  assert.deepEqual(w.errors, []);
});
