/** dungeon-spawns-service: copies of dungeon enemies the server module leaves out. */
'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const spawns = require('./dungeon-spawns-service');

const CELL = 'a1:Skyrim.esm';
const PLAYER = 0xff000001;
const VAMPIRE = { ref: '10:Skyrim.esm', npc: 'LvlVampire', base: '20:Skyrim.esm', cell: CELL, pos: [0, 0, 0], angle: 90 };
const SLEEPER = { ref: '11:Skyrim.esm', npc: 'LvlDraugr', base: '21:Skyrim.esm', cell: CELL, pos: [500, 0, 0], angle: 0, off: true };

let w;
function setup({ rows = [], flags = {}, leftovers = [], db } = {}) {
  w = { now: 1e12, next: 0xff000100, props: new Map(), destroyed: [], saved: [], players: [], subs: new Map() };
  for (const id of leftovers) w.props.set(id, { [spawns.PROPERTY]: 'x' });
  const mp = {
    get: (id, p) => (id === 0 ? w.players.map((x) => x.id) : id === PLAYER ? w.players[0].at : (w.props.get(id) || {})[p]),
    set: (id, p, v) => w.props.set(id, { ...w.props.get(id), [p]: v }),
    place: () => { const id = w.next++; w.props.set(id, {}); return id; },
    destroyActor: (id) => { w.destroyed.push(id); w.props.delete(id); },
    getIdFromDesc: (d) => parseInt(d, 16),
    getAllForms: () => [...w.props.keys()],
    makeProperty() {},
    lookupEspmRecordById: (id) => ({ record: { flags: flags[id] || 0 } })
  };
  return spawns.start({
    mp: () => mp,
    db: db || { query: async (sql, p) => { if (sql.startsWith('SELECT')) return rows; w.saved.push([sql.split(' ')[0], ...(p || [])]); return {}; } },
    place: () => [VAMPIRE, SLEEPER],
    deathEvents: { subscribe: (n, fn) => w.subs.set(n, fn), unsubscribe() {} },
    respawnSeconds: () => 3600,
    adjust: (id, k, s) => s * 3,
    isTamed: (id) => w.tamed === id,
    now: () => w.now,
    logger: { log() {}, error() {} }
  });
}
const enter = (pos = [0, 0, 0]) => { w.players = [{ id: PLAYER, at: { pos, cellOrWorldDesc: CELL } }]; };
const alive = () => [...w.props.values()].map((p) => p[spawns.PROPERTY]);

beforeEach(() => spawns.stop());
afterEach(() => spawns.stop());

test('they stand at their own spot while somebody is in the room, and only then', async () => {
  await setup();
  spawns.tick();
  assert.deepEqual(alive(), []);
  enter();
  spawns.tick();
  spawns.tick();
  assert.deepEqual(alive(), [VAMPIRE.ref, SLEEPER.ref]);
  assert.deepEqual(w.props.get(0xff000100).locationalData, { pos: [0, 0, 0], rot: [0, 0, 90], cellOrWorldDesc: CELL });
  w.players = [];
  w.now += 60e3;
  spawns.tick();
  assert.equal(alive().length, 2, 'a player who steps out for a minute finds the same enemies');
  w.now += spawns.EMPTY_MS;
  spawns.tick();
  assert.deepEqual(alive(), []);
});

test('a killed one stays dead for the whole time, longer in an over-hunted place, and is not respawned by the engine', async () => {
  await setup();
  enter();
  spawns.tick();
  assert.equal(w.subs.get('dungeon-spawns')(0xff000100, PLAYER), false);
  assert.equal(w.subs.get('dungeon-spawns')(PLAYER, 0), undefined, 'players are not ours');
  assert.deepEqual(w.saved.at(-1), ['REPLACE', VAMPIRE.ref, w.now + 3 * 3600e3]);
  w.now += 2 * 3600e3;
  spawns.tick();
  assert.equal(w.destroyed.length, 0, 'the body stays while players are around');
  w.now += 2 * 3600e3;
  spawns.tick();
  assert.equal(w.destroyed.length, 0, 'nobody appears in front of a player');
  enter([9000, 0, 0]);
  spawns.tick();
  assert.deepEqual(w.destroyed, [0xff000100]);
  assert.deepEqual(alive().sort(), [VAMPIRE.ref, SLEEPER.ref]);
});

test('deaths are remembered over a restart, leftovers of a crash are removed', async () => {
  await setup({ rows: [{ ref: VAMPIRE.ref, back_at: 1e12 + 5000 }], leftovers: [0xff000050] });
  assert.deepEqual(w.destroyed, [0xff000050]);
  enter();
  spawns.tick();
  assert.deepEqual(alive(), [SLEEPER.ref]);
});

test('what the owner deleted or disabled in a plugin is not placed', async () => {
  await setup({ flags: { 0x10: 0x800, 0x11: 0x20 } });
  enter();
  spawns.tick();
  assert.deepEqual(alive(), []);
});

test('a tamed one is never taken away', async () => {
  await setup();
  enter();
  spawns.tick();
  w.tamed = 0xff000100;
  w.players = [];
  w.now += spawns.EMPTY_MS;
  spawns.tick();
  assert.deepEqual(w.destroyed, [0xff000101]);
});

test('without the table it still works', async () => {
  await setup({ db: { query: async () => { throw new Error('no table'); } } });
  enter();
  spawns.tick();
  spawns.onDeath(0xff000100, PLAYER);
  assert.equal(alive().length, 2);
});
