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
    assert.deepEqual(sets[0], [0xff000001, 'obSky', { now: 1765000000000, weather: sky.weatherAt(1765000000000), hourShift: 0 }]);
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

test('hours parse from 24h, minutes and am/pm', () => {
  assert.equal(sky.parseHour('14'), 14);
  assert.equal(sky.parseHour('06:30'), 6.5);
  assert.equal(sky.parseHour('2pm'), 14);
  assert.equal(sky.parseHour('12am'), 0);
  assert.equal(sky.parseHour('12pm'), 12);
  assert.equal(sky.parseHour('24'), null);
  assert.equal(sky.parseHour('13pm'), null);
  assert.equal(sky.parseHour('noon'), null);
});

test('/settime moves everyone to the hour, staff only, and reset goes back', () => {
  const commands = require('./commands');
  const admin = require('./admin-service');
  const said = [];
  const sets = [];
  global.mp = { set: (a, k, v) => sets.push(v), makeProperty: () => {} };
  const orig = { list: commands.listActiveActorIds, send: commands.sendNotification, perm: admin.hasPermission };
  commands.listActiveActorIds = () => [0xff000001];
  commands.sendNotification = (a, t) => said.push(t);
  let staff = false;
  admin.hasPermission = (a, p) => staff && p === 'manage_weather';
  // 03:00 UTC: game hour 6 before any shift.
  const now = Date.UTC(2026, 11, 18, 3, 0, 0);
  sky._setNow(() => now);
  try {
    assert.equal(sky.baseGameHour(now), 6);
    sky.handleSetTime(0xff000001, '20');
    assert.match(said.pop(), /Staff only/);
    assert.equal(sky.gameHourNow(), 6);
    staff = true;
    sky.handleSetTime(0xff000001, '20');
    assert.equal(sky.gameHourNow(), 20);
    assert.equal(sets.pop().hourShift, 14);
    sky.handleSetTime(0xff000001, '4am');
    assert.equal(sky.gameHourNow(), 4);
    assert.equal(sets.pop().hourShift, 22);
    sky.handleSetTime(0xff000001, 'reset');
    assert.equal(sky.gameHourNow(), 6);
    assert.equal(sets.pop().hourShift, 0);
  } finally {
    commands.listActiveActorIds = orig.list;
    commands.sendNotification = orig.send;
    admin.hasPermission = orig.perm;
    sky._setNow(() => Date.now());
    sky._setHourShift(0);
    delete global.mp;
  }
});

test('the client script stores the hour shift', () => {
  const run = new Function('ctx', sky.UPDATE_OWNER);
  const storage = {};
  const sp = { storage, Ui: { isMenuOpen: () => true } };
  run({ sp, state: {}, value: { now: Date.now(), weather: 0, hourShift: 5.5 } });
  assert.equal(storage.oathboundHourShift, 5.5);
});
