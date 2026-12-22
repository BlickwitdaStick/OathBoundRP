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
      return prop === 'baseDesc' ? o.base : prop === 'locationalData' ? { pos: o.pos, rot: [0, 0, o.angle], cellOrWorldDesc: CELL } : undefined;
    },
    set: (n, prop, v) => { world.get(n)[prop] = v; },
    createActor: (_, pos, angle) => add({ base: '7:Skyrim.esm', pos, angle }),
    destroyActor: (n) => world.delete(n),
    callPapyrusFunction: (_, __, name, self, args) => {
      const o = world.get(id(self.desc));
      if (name === 'PlaceAtMe') return { desc: mp.getDescFromId(add({ base: args[0].desc, pos: [...o.pos], angle: 0 })) };
      if (name === 'SetAngle') o.angle = args[2];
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
  assert.deepEqual(await service.restoreLostStones(), { restored: 2, dropped: 0, failed: [] });
  assert.deepEqual(stones().map((o) => [o.base, o.pos[0], o.angle]), [['801:Oathbound_Holdstone.esp', 100, 90], ['800:Oathbound_Holdstone.esp', 5000, 90]]);
  for (const r of rows) {
    assert.equal(world.get(r.form_id).pos[0], r.pos_x);
    assert.equal(service.orgOfStoneRef(r.form_id), r.org_id);
    assert.equal(r.placed_by_account_id, 3);
  }
  assert.equal(world.size, 2, 'no helper actor stays');
  assert.deepEqual(await service.restoreLostStones(), { restored: 0, dropped: 0, failed: [] });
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
  assert.deepEqual(await service.restoreLostStones(), { restored: 0, dropped: 1, failed: [] });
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
