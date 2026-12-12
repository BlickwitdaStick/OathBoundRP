'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const sky = require('./sky-service');

test('the weather class is the same for every call in one slot and only 0-2', () => {
  const start = 1765000000000 - (1765000000000 % sky.SLOT_MS);
  const first = sky.weatherAt(start);
  assert.equal(sky.weatherAt(start + sky.SLOT_MS - 1), first);
  const seen = new Set();
  for (let i = 0; i < 500; i++) seen.add(sky.weatherAt(start + i * sky.SLOT_MS));
  assert.deepEqual([...seen].sort(), [0, 1, 2]);
});

test('every online player gets the server clock and the weather class', () => {
  const commands = require('./commands');
  const sets = [];
  global.mp = { set: (a, k, v) => sets.push([a, k, v]), makeProperty: () => {} };
  const orig = commands.listActiveActorIds;
  commands.listActiveActorIds = () => [0xff000001, 0xff000002];
  sky._setNow(() => 1765000000000);
  try {
    assert.equal(sky.sendAll(), 2);
    assert.deepEqual(sets[0], [0xff000001, 'obSky', { now: 1765000000000, weather: sky.weatherAt(1765000000000) }]);
  } finally {
    commands.listActiveActorIds = orig;
    sky._setNow(() => Date.now());
    delete global.mp;
  }
});

test('the client script parses', () => {
  assert.doesNotThrow(() => new Function('ctx', sky.UPDATE_OWNER));
});

test('the weather never changes during a load, and only after the player settles', () => {
  const run = new Function('ctx', sky.UPDATE_OWNER);
  let loading = true; let changed = 0;
  const weather = { getClassification: () => 0, setActive: () => { changed++; } };
  const sp = {
    storage: {},
    Ui: { isMenuOpen: (m) => loading && m === 'Loading Menu' },
    Game: { getPlayer: () => ({ getParentCell: () => ({ isInterior: () => false }) }) },
    Weather: { getCurrentWeather: () => weather, findWeather: () => weather }
  };
  const ctx = { sp, state: {}, value: { now: Date.now(), weather: 2 } };
  run(ctx);
  assert.equal(changed, 0, 'loading screen');
  loading = false;
  run(ctx); run(ctx);
  assert.equal(changed, 0, 'just loaded');
  ctx.state.skyLoadedAt = Date.now() - sky.SETTLE_MS - 1;
  run(ctx);
  assert.equal(changed, 1);
});
