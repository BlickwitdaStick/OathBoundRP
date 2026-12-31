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
    assert.deepEqual(sets[0], [0xff000001, 'obSky', { now: 1765000000000, weather: sky.weatherAt(1765000000000), hourShift: 0, clock: sky.clockAt(1765000000000), cold: false }]);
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
  const g = { loading: false, world: 0x3c, current: 0x81a, calls: [], state: {}, value: { now: 1, weather: 2 }, t: 1e12 };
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
      getFormEx: form
    },
    Weather: {
      getCurrentWeather: () => form(g.current), from: (f) => f,
      findWeather: () => form(0x2e7ab),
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
  for (const world of [0x16bb4, 0x3c, 0x1a26f]) {
    g.current = 0x81a; // the game rolled its own
    assert.deepEqual(g.door(world), [['force', sky.WEATHERS[2], true]], world.toString(16));
  }
});

test('a new class comes slowly, and snow falls where it is cold', () => {
  const g = game();
  g.wait(20000);
  g.value = { now: 2, weather: 1 };
  assert.deepEqual(g.wait(2000), [['set', sky.WEATHERS[1], true]]);
  g.value = { now: 3, weather: 2, cold: true };
  assert.deepEqual(g.wait(2000), [['set', sky.WEATHERS[3], true]]);
});

test('it is cold in the snowy regions and in Windhelm, not at Whiterun or Riften', () => {
  const cold = (world, x, y) => {
    let value = null;
    const commands = require('./commands');
    const orig = commands.listActiveActorIds;
    commands.listActiveActorIds = () => [1];
    global.mp = { get: (a, k) => (k === 'locationalData' ? { cellOrWorldDesc: world, pos: [x, y, 0] } : null), getIdFromDesc: (d) => d, set: (a, k, v) => { value = v; } };
    try { sky.sendAll(); } finally { commands.listActiveActorIds = orig; delete global.mp; }
    return value.cold;
  };
  assert.equal(cold(0x3c, 20000, -8000), false, 'Whiterun gate');
  assert.equal(cold(0x3c, 172000, -92000), false, 'Riften gate');
  assert.equal(cold(0x3c, 110000, 100000), true, 'Winterhold');
  assert.equal(cold(0x3c, 130000, 30000), true, 'outside Windhelm');
  assert.equal(cold(0x16bb4, 172000, -92000), false, 'Riften');
  const g = game();
  g.wait(20000);
  assert.deepEqual(g.door(0x1691d), [['force', sky.WEATHERS[3], true]]);
});

test('a weather the game puts in place of ours is replaced again within seconds', () => {
  const g = game();
  g.wait(20000);
  g.current = 0x10a245;
  assert.deepEqual(g.wait(7000), [['force', sky.WEATHERS[2], true]]);
});

test('rain has a daytime look and one for the rest of the day', () => {
  const g = game();
  g.value.clock = { seconds: 12 * 3600 };
  assert.deepEqual(g.wait(20000), [['force', 0x10a23d, true]]);
  g.value = { now: 2, weather: 2, clock: { seconds: 14.6 * 3600 } };
  assert.deepEqual(g.wait(2000), [['set', sky.WEATHERS[2], true]]);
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

test('the clock is Eastern time, summer and winter, and the year turns at midnight there', () => {
  const at = (...a) => sky.clockAt(Date.UTC(...a));
  assert.deepEqual(at(2026, 11, 31, 21, 30), { seconds: 59400, day: 31, month: 11, year: 225 });
  assert.deepEqual(at(2027, 0, 1, 4, 59, 59), { seconds: 86399, day: 31, month: 11, year: 225 });
  assert.deepEqual(at(2027, 0, 1, 5), { seconds: 0, day: 1, month: 0, year: 226 });
  assert.equal(at(2027, 6, 4, 16).seconds, 12 * 3600);
  assert.equal(at(2028, 1, 29, 17).day, 28);
  // The hours the clock changes, against the time zone data of Node.
  const local = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' });
  for (let t = Date.UTC(2027, 0, 1); t < Date.UTC(2029, 0, 1); t += 3600000) {
    assert.equal(Math.floor(sky.baseGameHour(t)), Number(local.format(t)), new Date(t).toISOString());
  }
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
  // 11:00 UTC: 6 in the morning in the East.
  const now = Date.UTC(2026, 11, 18, 11, 0, 0);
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
