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

/** A game with a world, a weather and a loading screen to drive the client script. */
function game() {
  const g = { loading: false, world: 0x3c, current: 0x81a, rainHere: true, calls: [], state: {}, value: { now: 1, weather: 2 }, t: 1e12 };
  const form = (id) => ({
    getFormID: () => id, getClassification: () => 0,
    forceActive: (o) => { g.calls.push(['force', id, o]); g.current = id; },
    setActive: (o) => { g.calls.push(['set', id, o]); g.current = id; }
  });
  g.sp = {
    storage: {},
    Ui: { isMenuOpen: (m) => g.loading && m === 'Loading Menu' },
    Game: {
      getPlayer: () => ({ getParentCell: () => ({ isInterior: () => !g.world }), getWorldSpace: () => form(g.world) }),
      getFormEx: form, getFormFromFile: () => form(0x70a764b)
    },
    Weather: {
      getCurrentWeather: () => form(g.current), from: (f) => f,
      findWeather: (c) => (c === 2 && !g.rainHere ? null : form(0x2e7ab)),
      releaseOverride: () => g.calls.push(['release'])
    }
  };
  const run = new Function('ctx', 'Date', sky.UPDATE_OWNER);
  g.wait = (ms) => {
    for (const end = g.t + ms; g.t < end;) { g.t += 500; run(g, { now: () => g.t }); }
    return g.calls.splice(0);
  };
  g.door = (world) => { g.loading = true; g.wait(2000); g.loading = false; g.world = world; return g.wait(5000); };
  return g;
}

test('the weather never changes during a load, and only after the player settles', () => {
  const g = game();
  g.loading = true;
  assert.deepEqual(g.wait(60000), []);
  g.loading = false;
  assert.deepEqual(g.wait(sky.SETTLE_MS), []);
  assert.deepEqual(g.wait(3000), [['force', sky.WEATHERS[2], true]]);
  assert.deepEqual(g.wait(60000), [], 'once is enough');
});

test('a city and the land outside its gate have the same weather', () => {
  const g = game();
  g.wait(20000);
  for (const world of [0x16bb4, 0x3c, 0x1a26f, 0x70a764b]) {
    g.current = 0x81a; // the game rolled its own
    assert.deepEqual(g.door(world), [['force', sky.WEATHERS[2], true]], world.toString(16));
  }
});

test('a new class comes slowly, and snow falls where the region has no rain', () => {
  const g = game();
  g.wait(20000);
  g.value = { now: 2, weather: 1 };
  assert.deepEqual(g.wait(2000), [['set', sky.WEATHERS[1], true]]);
  g.value = { now: 3, weather: 2 };
  g.rainHere = false;
  assert.deepEqual(g.wait(2000), [['set', sky.WEATHERS[3], true]]);
});

test('interiors and other worlds get their own weather back', () => {
  const g = game();
  g.wait(20000);
  assert.deepEqual(g.door(0), [['release']]);
  assert.deepEqual(g.door(0x3c), [['force', sky.WEATHERS[2], true]]);
  assert.deepEqual(g.door(0x4000800)[0], ['release']);
});

test('what staff set with /weather is the sky everyone gets', async () => {
  const w = require('./weather-service').getInstance();
  const get = w.getState;
  try {
    w.getState = () => ({ mode: 'forced', classification: 3, label: 'snow' });
    assert.equal(sky.skyNow().weather, 3);
    w.getState = () => ({ mode: 'forced', formId: 0x10a236, label: '0x' });
    assert.equal(sky.skyNow().formId, 0x10a236);
  } finally { w.getState = get; }
  let asked = 0;
  new Function('ctx', require('./weather-service').UPDATE_OWNER_SNIPPET)({ value: { mode: 'auto', bySky: true, sentAt: 1 }, state: {}, sp: { Weather: { releaseOverride: () => asked++ } } });
  assert.equal(asked, 0);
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
