'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const commands = require('./commands');
const admin = require('./admin-service');
const disguise = require('./staff-disguise-service');
const invisible = require('./invisible-service');
const nametag = require('./nametag-service');
const titles = require('./title-service');
const weather = require('./weather-service');

const STAFF = 0xff000001;
const PLAYER = 0xff000002;

describe('staff powers', () => {
  const saved = {};
  let props; let destroyed; let next;
  beforeEach(() => {
    props = new Map(); destroyed = []; next = 0xff000100;
    global.mp = {
      makeProperty() {},
      makeEventSource() {},
      get: (id, k) => (k === 'locationalData' ? { pos: [1, 2, 3], rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' } : props.get(id + ':' + k)),
      set: (id, k, v) => props.set(id + ':' + k, v),
      place: () => next++,
      destroyActor: (id) => destroyed.push(id),
      getAllForms: () => [STAFF, 0xff000050]
    };
    for (const k of ['getActiveCharacterData', 'sendNotification']) saved[k] = commands[k];
    for (const k of ['hasPermission', 'auditLog', 'getRole']) saved['a.' + k] = admin[k];
    saved.labelFor = titles.labelFor;
    commands.getActiveCharacterData = (id) => ({ characterId: id & 0xff, accountId: 1 });
    commands.sendNotification = () => {};
    admin.hasPermission = (id) => id === STAFF;
    admin.auditLog = async () => {};
    admin.getRole = () => 'admin';
    titles.labelFor = () => 'Stranger';
    disguise._resetReady();
    disguise._setResolver(async () => [{ baseId: 0x23abe, name: 'Wolf', editorId: 'EncWolf' }]);
  });
  afterEach(() => {
    disguise.shutdown();
    disguise._setResolver(null);
    for (const k of ['getActiveCharacterData', 'sendNotification']) commands[k] = saved[k];
    for (const k of ['hasPermission', 'auditLog', 'getRole']) admin[k] = saved['a.' + k];
    titles.labelFor = saved.labelFor;
    delete global.mp;
  });

  it('others see the creature name on a disguised staff member, then the usual label', async () => {
    assert.strictEqual((await disguise.setDisguise(STAFF, 'wolf')).ok, true);
    assert.strictEqual(nametag.labelBetween(PLAYER, STAFF), 'Wolf');
    assert.strictEqual(nametag.buildPayload(PLAYER, [STAFF]).names[STAFF], 'Wolf');
    await disguise.setDisguise(STAFF, 'off');
    assert.strictEqual(nametag.labelBetween(PLAYER, STAFF), 'Stranger');
  });

  it('/staffinvis hides and shows the body, and outlasts a disguise', async () => {
    assert.deepStrictEqual(await invisible.toggle(STAFF), { ok: true, on: true });
    assert.strictEqual(props.get(STAFF + ':obStaffDisguise'), true);
    await disguise.setDisguise(STAFF, 'wolf');
    await disguise.setDisguise(STAFF, 'off');
    assert.strictEqual(props.get(STAFF + ':obStaffDisguise'), true);
    assert.deepStrictEqual(await invisible.toggle(STAFF), { ok: true, on: false });
    assert.strictEqual(props.get(STAFF + ':obStaffDisguise'), false);
    assert.strictEqual((await invisible.toggle(PLAYER)).ok, false);
  });

  it('a creature left from before a restart is removed at boot; players are not', () => {
    props.set(0xff000050 + ':obDisguiseShell', STAFF);
    disguise.initialize();
    assert.deepStrictEqual(destroyed, [0xff000050]);
  });
});

describe('weather', () => {
  it('goes to everyone online, and to someone who comes in later', async () => {
    const sent = []; let online = [STAFF]; const made = [];
    const s = weather.createWeatherService({
      commands: { listActiveActorIds: () => online, sendNotification() {}, getActiveCharacterData: () => null },
      admin: { hasPermission: (id, p) => id === STAFF && p === 'manage_weather', auditLog: async () => {}, getRole: () => 'admin' },
      mpApi: () => ({ makeProperty: (n) => made.push(n), set: (id, k, v) => sent.push([id, v.mode, v.classification]) }),
      log: { log() {}, error() {} }
    });
    s.start();
    assert.deepStrictEqual(made, ['serverWeather']);
    assert.strictEqual(await s.setWeather(STAFF, 'rain'), true);
    assert.deepStrictEqual(sent, [[STAFF, 'forced', 2]]);
    online = [STAFF, PLAYER];
    s.syncArrivals(); s.syncArrivals();
    assert.deepStrictEqual(sent[1], [PLAYER, 'forced', 2]);
    assert.strictEqual(sent.length, 2);
    assert.strictEqual(await s.setWeather(PLAYER, 'clear'), false);
    assert.strictEqual(await s.setWeather(STAFF, 'fog'), false);
    s.stop();
  });
});
