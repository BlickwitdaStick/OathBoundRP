'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const scenes = require('./scene-service');

const A = 0xff000001;
const B = 0xff000002;
let t;

function setup({ staff = [] } = {}) {
  t = { now: 1_000_000, rows: [], nextId: 1, set: new Map(), modals: [], locs: new Map() };
  t.locs.set(A, { cellOrWorldDesc: '3c:Skyrim.esm', pos: [100, 100, 0] });
  t.locs.set(B, { cellOrWorldDesc: '3c:Skyrim.esm', pos: [400, 100, 0] });
  scenes._scenes.clear();
  scenes.configure({
    mp: () => ({ get: (id, k) => (k === 'locationalData' ? t.locs.get(id) : null), set: (id, k, v) => t.set.set(id, v) }),
    db: {
      query: async (sql, params) => {
        if (sql.includes('INSERT INTO world_scenes')) { const id = t.nextId++; t.rows.push({ id, params }); return { insertId: id }; }
        if (sql.includes('UPDATE world_scenes SET removed')) { t.rows = t.rows.filter((r) => r.id !== params[0]); return {}; }
        return [];
      }
    },
    characterOf: (id) => (id === A ? { characterId: 7, accountId: 1, firstName: 'Ingrid', lastName: 'Stone' } : id === B ? { characterId: 8, accountId: 2 } : null),
    listActive: () => [A, B],
    sendModal: (id, type, data) => t.modals.push([id, type, data]),
    notify: () => {},
    isStaff: (id) => staff.includes(id),
    now: () => t.now,
    logger: { log() {}, error() {} }
  });
}

beforeEach(() => setup());

test('a scene is set where the player stands and others nearby see and read it', async () => {
  const r = await scenes.createScene(A, { title: 'Blood on the snow', body: 'A trail of blood leads north.', hours: 5 });
  assert.equal(r.ok, true, r.message);
  assert.equal(t.set.get(B).scenes[0].title, 'Blood on the snow');
  assert.equal(t.set.get(B).scenes[0].x, 100);
  const menu = scenes.menuData(B);
  assert.equal(menu.near.length, 1);
  assert.equal(menu.near[0].body, 'A trail of blood leads north.');
  assert.equal(menu.near[0].canRemove, false);
  assert.equal(menu.near[0].author, undefined, 'players do not see who wrote it');
});

test('limits: title, text, hours and three scenes a character', async () => {
  assert.match((await scenes.createScene(A, { title: 'x', body: 'y' })).message, /title/);
  assert.match((await scenes.createScene(A, { title: 'Title', body: '   ' })).message, /Describe/);
  for (let i = 0; i < 3; i++) assert.equal((await scenes.createScene(A, { title: `Scene ${i}`, body: 'b', hours: 999 })).ok, true);
  assert.equal(t.rows[0].params[9].getTime(), t.now + scenes.MAX_HOURS * 3600000, 'hours capped');
  assert.match((await scenes.createScene(A, { title: 'Fourth', body: 'b' })).message, /already have 3/);
});

test('only the author or staff take a scene down; it expires on its own', async () => {
  const { id } = await scenes.createScene(A, { title: 'A campfire', body: 'Still warm.', hours: 1 });
  assert.match((await scenes.removeScene(B, id)).message, /Only its author/);
  setup({ staff: [B] });
  const second = await scenes.createScene(A, { title: 'A campfire', body: 'Still warm.', hours: 1 });
  assert.equal(scenes.menuData(B).near[0].author, 'Ingrid Stone', 'staff see the author');
  assert.equal((await scenes.removeScene(B, second.id)).ok, true);
  assert.equal(scenes.menuData(B).near.length, 0);
  const third = await scenes.createScene(A, { title: 'Fresh tracks', body: 'Wolves.', hours: 1 });
  assert.ok(third.ok);
  t.now += 3600001;
  scenes.tick();
  assert.equal(scenes.menuData(A).mine.length, 0);
  assert.deepEqual(t.set.get(B).scenes, []);
});

test('scenes in another cell or out of range are not sent', async () => {
  await scenes.createScene(A, { title: 'Far away', body: 'b' });
  t.locs.set(B, { cellOrWorldDesc: '3c:Skyrim.esm', pos: [100 + scenes.MARKER_RANGE + 1000, 100, 0] });
  scenes.pushNear(true);
  assert.deepEqual(t.set.get(B).scenes, []);
  t.locs.set(B, { cellOrWorldDesc: '1a26f:Skyrim.esm', pos: [100, 100, 0] });
  scenes.pushNear(true);
  assert.deepEqual(t.set.get(B).scenes, []);
});

test('the menu answers its UI events', async () => {
  assert.equal(await scenes.handleUiEvent(A, { type: 'scene:create', data: { title: 'A note', body: 'Nailed to the door.' } }), true);
  const [, type, data] = t.modals.at(-1);
  assert.equal(type, 'scene:data');
  assert.match(data.message, /Scene set/);
  assert.equal(data.mine.length, 1);
  assert.equal(await scenes.handleUiEvent(A, { type: 'other:thing' }), false);
});

test('the client snippet parses', () => {
  assert.doesNotThrow(() => new Function('ctx', scenes.CLIENT_SNIPPET)); // eslint-disable-line no-new-func
});
