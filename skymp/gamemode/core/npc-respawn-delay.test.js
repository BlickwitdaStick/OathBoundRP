const { test } = require('node:test');
const assert = require('node:assert');
const respawn = require('./npc-respawn-delay');

function fakeEvents() {
  const subs = new Map();
  return {
    subs,
    subscribe: (name, fn) => subs.set(name, fn),
    unsubscribe: (name) => subs.delete(name)
  };
}

test('a dead world NPC gets a 6-hour spawnDelay, and the respawn is not blocked', () => {
  const sets = [];
  const events = fakeEvents();
  respawn.start({ mpApi: { set: (id, prop, v) => sets.push([id, prop, v]) }, events, env: {}, logger: { log() {}, error() {} } });
  const handler = events.subs.get('npc-respawn-delay');
  assert.equal(handler(0x9b0db, 0xff000000), undefined);
  assert.deepEqual(sets[0], [0x9b0db, 'spawnDelay', 6 * 3600]);
  assert.equal(sets[1][1], respawn.PROPERTY);
  assert.equal(sets[1][2].delay, 6 * 3600);
});

test('player characters (server-made actors) are left alone', () => {
  const sets = [];
  const events = fakeEvents();
  respawn.start({ mpApi: { set: (...a) => sets.push(a) }, events, env: {}, logger: { log() {}, error() {} } });
  events.subs.get('npc-respawn-delay')(0xff000003, 0x9b0db);
  assert.deepEqual(sets, []);
});

test('NPC_RESPAWN_HOURS overrides the delay; nonsense falls back to 6 h', () => {
  assert.equal(respawn.respawnSeconds({ NPC_RESPAWN_HOURS: '0.5' }), 1800);
  assert.equal(respawn.respawnSeconds({ NPC_RESPAWN_HOURS: 'abc' }), 6 * 3600);
  assert.equal(respawn.respawnSeconds({ NPC_RESPAWN_HOURS: '-1' }), 6 * 3600);
});

test('a failing mp.set is logged, never thrown', () => {
  const events = fakeEvents();
  const errors = [];
  respawn.start({ mpApi: { set: () => { throw new Error('boom'); } }, events, env: {}, logger: { log() {}, error: (m) => errors.push(m) } });
  assert.equal(events.subs.get('npc-respawn-delay')(0x1234), undefined);
  assert.equal(errors.length, 1);
});

/** A small world: properties per actor, and an engine that respawns on demand. */
function world(now) {
  const props = new Map();
  const calls = [];
  const mpApi = {
    get: (id, p) => (props.get(id) || {})[p],
    set: (id, p, v) => { calls.push([id, p, v]); props.set(id, { ...props.get(id), [p]: v }); }
  };
  const events = fakeEvents();
  respawn.stop({ events });
  respawn.start({ mpApi, events, env: {}, logger: { log() {}, error() {} }, now: () => now.t });
  return { mpApi, calls, props, die: (id, killer) => events.subs.get('npc-respawn-delay')(id, killer), events };
}

test('a creature dead since before a restart comes back when its time is up, not a full delay later', () => {
  const now = { t: 1e12 };
  const w = world(now);
  w.props.set(0x1234, { obDied: { at: 1e12 - 5 * 3600e3, delay: 6 * 3600, items: [] }, isDead: true });
  assert.equal(respawn.catchUp(0x1234), false);
  now.t += 3600e3;
  assert.equal(respawn.catchUp(0x1234), true);
  assert.deepEqual(w.calls.map((c) => [c[1], c[2]]), [['isDead', false], ['spawnDelay', 0.05], ['isDead', true]]);
  assert.equal(respawn.catchUp(0x1234), false, 'only once');
});

test('one that died in this run is left to the engine timer', () => {
  const now = { t: 1e12 };
  const w = world(now);
  w.die(0x1234, 0xff000001);
  now.t += 24 * 3600e3;
  assert.equal(respawn.catchUp(0x1234), false);
});

test('what a creature carried comes back when it stands up with nothing of it', () => {
  const w = world({ t: 1 });
  w.props.set(0x1234, { inventory: { entries: [{ baseId: 7, count: 1 }] } });
  w.die(0x1234, 0);
  w.props.get(0x1234).inventory = { entries: [] };
  respawn.onRespawn(0x1234);
  assert.deepEqual(w.props.get(0x1234).inventory.entries, [{ baseId: 7, count: 1 }]);
  w.props.get(0x1234).inventory = { entries: [{ baseId: 7, count: 1 }, { baseId: 9, count: 2 }] };
  w.calls.length = 0;
  respawn.onRespawn(0x1234);
  assert.equal(w.calls.length, 0, 'the engine already refilled it');
});

test('tamed animals are left alone', () => {
  const tamed = require('./tamed-animals');
  tamed.setSource(() => true);
  const w = world({ t: 1e12 });
  w.props.set(0x1234, { obDied: { at: 0, delay: 1, items: [] } });
  w.die(0x1234, 0);
  assert.equal(respawn.catchUp(0x1234), false);
  assert.equal(w.calls.length, 0);
  tamed.setSource(null);
});
