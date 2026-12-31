/**
 * holdstone-restore.test.js — staff-placed stones after a world wipe: the
 * database still lists them, the world does not have them.
 *
 * Run: node --test holdstone-restore.test.js
 */

'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const parcelLocks = require('./core/parcel-locks');
const service = require('./holdstone-service');

const CELL = '3c:Skyrim.esm';
let rows;
let world;
let nextId;
let failInsert;

const row = (form_id, org_id, x) => ({
  form_id, org_id, cell_desc: CELL, pos_x: x, pos_y: 0, pos_z: 0, angle_z: 90, source: 'panel', placed_by_account_id: 3, placed_at: 'then'
});

const query = async (raw, p = []) => {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (s.startsWith('SELECT form_id, org_id, cell_desc')) return rows.filter((r) => r.source === 'panel');
  if (s === "SELECT form_id FROM stone_placements WHERE source = 'panel'") return rows.filter((r) => r.source === 'panel');
  if (s.startsWith('SELECT * FROM stone_placements')) return [rows.filter((r) => r.form_id === p[0])];
  if (s.startsWith('DELETE FROM stone_placements WHERE form_id')) { rows = rows.filter((r) => r.form_id !== p[0]); return [{}]; }
  if (s.startsWith('INSERT INTO stone_placements')) {
    if (failInsert) throw new Error('database gone');
    assert.ok(!rows.some((r) => r.form_id === p[0]), 'duplicate form id');
    rows.push({ form_id: p[0], org_id: p[1], cell_desc: p[2], pos_x: p[3], pos_y: p[4], pos_z: p[5], angle_z: p[6], source: 'panel', placed_by_account_id: p[7], placed_at: p[8] });
    return [{}];
  }
  throw new Error(`fake db: unhandled SQL: ${s}`);
};

beforeEach(() => {
  rows = [];
  world = new Map();
  nextId = 0xff000000;
  failInsert = false;
  const add = (o) => { while (world.has(nextId)) nextId++; world.set(nextId, o); return nextId++; };
  const id = (desc) => (desc.includes(':') ? parseInt(desc, 16) : 0xff000000 + parseInt(desc, 16));
  global.mp = {
    getIdFromDesc: id,
    getDescFromId: (n) => (n >= 0xff000000 ? (n - 0xff000000).toString(16) : `${n.toString(16)}:Oathbound_Holdstone.esp`),
    get: (n, prop) => {
      const o = world.get(n);
      if (!o) throw new Error(`Form with id ${n.toString(16)} doesn't exist`);
      return prop === 'baseDesc' ? o.base : prop === 'locationalData' ? { pos: o.pos, rot: [0, 0, o.angle], cellOrWorldDesc: CELL } : prop === 'isDisabled' ? Boolean(o.isDisabled) : undefined;
    },
    getAllForms: (index) => [...world.keys()].filter((n) => n >>> 24 === index),
    set: (n, prop, v) => { world.get(n)[prop] = v; },
    createActor: (_, pos, angle) => add({ base: '7:Skyrim.esm', pos, angle }),
    destroyActor: (n) => world.delete(n),
    callPapyrusFunction: (_, __, name, self, args) => {
      const o = world.get(id(self.desc));
      if (name === 'PlaceAtMe') return { desc: mp.getDescFromId(add({ base: args[0].desc, pos: [...o.pos], angle: 0 })) };
      if (name === 'SetAngle') o.angle = args[2];
      if (name === 'SetPosition') o.pos = args;
      return null;
    }
  };
  service._resetForTest();
  service.configure({
    commands: {},
    stoneList: () => ({ plugin: 'Oathbound_Holdstone.esp' }),
    db: { query, getConnection: async () => {
      let before;
      return { query, beginTransaction: async () => { before = [...rows]; }, commit: async () => {}, rollback: async () => { rows = before; }, release() {} };
    } }
  });
  service._setIndexForTest(parcelLocks.buildIndex({
    holds: [], ranks: [], members: [], parcels: [], objects: [], keyholders: [],
    orgs: [
      { id: 'whiterun', name: 'Whiterun', kind: 'hold', hold_id: null, parent_id: null, base_id: '801:Oathbound_Holdstone.esp' },
      { id: 'guild', name: 'Guild', kind: 'faction', hold_id: null, parent_id: null, base_id: null }
    ]
  }, () => null, { keyDesc: () => null }));
});
afterEach(() => { delete global.mp; });

const stones = () => [...world.values()].filter((o) => o.base.endsWith('Oathbound_Holdstone.esp') && !o.isDisabled);

test('after a wipe every stone stands where it stood, and the next boot changes nothing', async () => {
  rows = [row(0xff000003, 'whiterun', 100), row(0xff000001, 'guild', 5000)];
  assert.deepEqual(await service.restoreLostStones(), { restored: 2, exchanged: 0, dropped: 0, failed: [] });
  assert.deepEqual(stones().map((o) => [o.base, o.pos[0], o.angle]), [['801:Oathbound_Holdstone.esp', 100, 90], ['8e0:Oathbound_Holdstone.esp', 5000, 90]]);
  for (const r of rows) {
    assert.equal(world.get(r.form_id).pos[0], r.pos_x);
    assert.equal(service.orgOfStoneRef(r.form_id), r.org_id);
    assert.equal(r.placed_by_account_id, 3);
  }
  assert.equal(world.size, 2, 'no helper actor stays');
  assert.deepEqual(await service.restoreLostStones(), { restored: 0, exchanged: 0, dropped: 0, failed: [] });
  assert.equal(stones().length, 2);
});

test('something else that got the old id is neither touched nor taken for the stone', async () => {
  world.set(0xff000000, { base: '7:Skyrim.esm', pos: [100, 0, 0], angle: 0 });
  rows = [row(0xff000000, 'guild', 100)];
  service.bindStone(0xff000000, 'guild');
  await service.restoreLostStones();
  assert.deepEqual(world.get(0xff000000), { base: '7:Skyrim.esm', pos: [100, 0, 0], angle: 0 });
  assert.equal(service.orgOfStoneRef(0xff000000), null);
  assert.equal(stones().length, 1);
});

test('a stone staff already placed again near the old spot is not doubled', async () => {
  world.set(0xff000050, { base: '801:Oathbound_Holdstone.esp', pos: [300, 0, 0], angle: 0 });
  rows = [row(0xff000001, 'whiterun', 100), row(0xff000050, 'whiterun', 300)];
  assert.deepEqual(await service.restoreLostStones(), { restored: 0, exchanged: 0, dropped: 1, failed: [] });
  assert.deepEqual(rows.map((r) => r.form_id), [0xff000050]);
  assert.equal(stones().length, 1);
});

test('when the new ids cannot be saved, the list is kept and no stray stone stays', async () => {
  rows = [row(0xff000003, 'whiterun', 100)];
  failInsert = true;
  await assert.rejects(service.restoreLostStones(), /database gone/);
  assert.deepEqual(rows.map((r) => r.form_id), [0xff000003]);
  assert.equal(stones().length, 0);
});

test('a stone back on the spot its placer stood on is moved, not placed twice', async () => {
  world.set(0xff000002, { base: '801:Oathbound_Holdstone.esp', pos: [250, 0, 0], angle: 90 });
  rows = [row(0xff000002, 'whiterun', 100)];
  assert.deepEqual(await service.restoreLostStones(), { restored: 0, exchanged: 0, dropped: 0, failed: [] });
  assert.deepEqual(stones().map((o) => o.pos), [[100, 0, 0]]);
});

const index = (generics, more = {}) => service._setIndexForTest(parcelLocks.buildIndex({
  holds: [], ranks: [], members: [], parcels: [], objects: [], keyholders: [], ...more,
  orgs: [
    { id: 'whiterun', name: 'Whiterun', kind: 'hold', base_id: '801:Oathbound_Holdstone.esp' },
    ...generics.map((id) => ({ id, name: id, kind: 'faction', base_id: null }))
  ]
}, (desc) => parseInt(desc, 16), { keyDesc: () => null }));

test('a generic stone goes to the only organization that uses it', async () => {
  world.set(0xff000005, { base: '800:Oathbound_Holdstone.esp', pos: [100, 0, 0], angle: 90 });
  index(['caravan']);
  assert.deepEqual(await service.listStrayStones(), { listed: 1, doubles: 0, unknown: [] });
  assert.equal(service.orgOfStoneRef(0xff000005), 'caravan');
});

test('of several organizations a generic stone goes to the one with a parcel around it', async () => {
  world.set(0xff000005, { base: '800:Oathbound_Holdstone.esp', pos: [100, 0, 0], angle: 90 });
  world.set(0xff000006, { base: '800:Oathbound_Holdstone.esp', pos: [2000, 0, 0], angle: 90 });
  world.set(0xff000007, { base: '800:Oathbound_Holdstone.esp', pos: [90000, 0, 0], angle: 90 });
  world.set(0x1000, { base: '1:Skyrim.esm', pos: [1500, 0, 0], angle: 0 });
  world.set(0x2000, { base: '1:Skyrim.esm', pos: [5000, 0, 0], angle: 0 });
  index(['caravan', 'brotherhood'], {
    parcels: [{ id: 10, org_id: 'caravan', name: 'Camp' }, { id: 11, org_id: 'brotherhood', name: 'House' }],
    objects: [{ object_id: '1000:Skyrim.esm', parcel_id: 10, kind: 'container' }, { object_id: '2000:Skyrim.esm', parcel_id: 11, kind: 'door' }]
  });
  const r = await service.listStrayStones();
  assert.deepEqual([r.listed, r.doubles, r.unknown.length], [2, 0, 1]);
  assert.deepEqual(rows.map((x) => x.org_id), ['caravan', 'caravan']);
  assert.equal(service.orgOfStoneRef(0xff000007), null);
});

test('stones missing from the list are listed, doubles go, removed ones stay removed', async () => {
  const stone = (n, base, x, more) => world.set(n, { base: `${base}:Oathbound_Holdstone.esp`, pos: [x, 0, 0], angle: 90, ...more });
  stone(0xff000001, '801', 0); // its double, 0xff000002, is on the list
  stone(0xff000002, '801', 150);
  stone(0xff000003, '801', 9000);
  stone(0xff000004, '801', 20000, { isDisabled: true });
  stone(0xff000005, '800', 40000);
  stone(0xff000006, '800', 40150);
  index(['guild', 'other']);
  // Used since the last boot: its row is a 'world' one, which boot clears.
  rows = [row(0xff000002, 'whiterun', 150), { ...row(0xff000003, 'whiterun', 9000), source: 'world' }];
  const r = await service.listStrayStones();
  assert.deepEqual([r.listed, r.doubles, r.unknown.length], [1, 2, 1]);
  assert.deepEqual(rows.map((x) => [x.form_id, x.org_id, x.source]), [[0xff000002, 'whiterun', 'panel'], [0xff000003, 'whiterun', 'panel']]);
  assert.deepEqual(stones().map((o) => o.pos[0]), [150, 9000, 40150]);

  world.set(0xff000090, { base: '7:Skyrim.esm', pos: [40100, 0, 0], angle: 0 });
  assert.match((await service.claimStone(0xff000090, 'nobody')).message, /Unknown stone "nobody"/);
  assert.equal((await service.claimStone(0xff000090, 'GUILD')).ok, true);
  assert.equal(service.orgOfStoneRef(0xff000006), 'guild');
  assert.ok(rows.some((x) => x.form_id === 0xff000006 && x.org_id === 'guild'));
  assert.equal((await service.removeStoneBeside(0xff000090)).ok, true);
  assert.equal(rows.length, 2);
  assert.equal(stones().length, 2);
  assert.equal((await service.removeStoneBeside(0xff000090)).ok, false);
});

test('a faction stone placed before factions had their own is exchanged on the spot, once', async () => {
  world.set(0xff000005, { base: '800:Oathbound_Holdstone.esp', pos: [5000, 0, 0], angle: 90 });
  rows = [row(0xff000005, 'guild', 5000)];
  failInsert = true;
  await assert.rejects(service.restoreLostStones());
  assert.deepEqual(stones().map((o) => o.base), ['800:Oathbound_Holdstone.esp'], 'not saved: the old one stays');
  failInsert = false;
  assert.deepEqual(await service.restoreLostStones(), { restored: 0, exchanged: 1, dropped: 0, failed: [] });
  assert.deepEqual(stones().map((o) => [o.base, o.pos[0], o.angle]), [['8e0:Oathbound_Holdstone.esp', 5000, 90]]);
  assert.equal(service.orgOfStoneRef(0xff000005), null);
  assert.equal(service.orgOfStoneRef(rows[0].form_id), 'guild');
  assert.deepEqual(await service.listStrayStones(), { listed: 0, doubles: 0, unknown: [] });
  assert.deepEqual(await service.restoreLostStones(), { restored: 0, exchanged: 0, dropped: 0, failed: [] });
});
