'use strict';
const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const doors = require('./door-break-service');
const hitEvents = require('./core/hit-events');

const PLAYER = 0xff000010;
const WORLD_DOOR = 0x0001a2b3;
const WORLD_PARTNER = 0x0001a2b4;
const OPEN_DOOR = 0x0001a2b5;
const PARCEL_DOOR = 0x0002c3d4;
const CHEST = 0x0003e4f5;
const HAMMER = 0x00013982;
const SWORD = 0x00012eb7;

function world({ weapon = HAMMER, distance = 100, parcelLocked = true, lockTier = 0, parcelRef = PARCEL_DOOR } = {}) {
  const t = { sets: [], notes: [], audits: [], now: 1000000, rolls: [], logs: [] };
  const records = {
    [WORLD_DOOR]: { type: 'REFR', fields: [{ type: 'XLOC', data: [50, 0, 0, 0, 0, 0, 0, 0, 0] }] },
    [WORLD_PARTNER]: { type: 'REFR', fields: [{ type: 'XLOC', data: [50, 0, 0, 0, 0, 0, 0, 0, 0] }] },
    [OPEN_DOOR]: { type: 'REFR', fields: [] },
    [PARCEL_DOOR]: { type: 'REFR', fields: [] },
    [CHEST]: { type: 'REFR', fields: [{ type: 'XLOC', data: [50, 0, 0, 0, 0, 0, 0, 0, 0] }] },
    0x100: { type: 'DOOR', fields: [] },
    0x200: { type: 'CONT', fields: [] },
    [HAMMER]: { type: 'WEAP', fields: [{ type: 'DNAM', data: [6, 0, 0, 0] }] },
    [SWORD]: { type: 'WEAP', fields: [{ type: 'DNAM', data: [5, 0, 0, 0] }] }
  };
  const base = { [WORLD_DOOR]: 0x100, [WORLD_PARTNER]: 0x100, [OPEN_DOOR]: 0x100, [PARCEL_DOOR]: 0x100, [CHEST]: 0x200 };
  const api = {
    lookupEspmRecordById: (id) => (records[id] ? { record: records[id] } : {}),
    get: (id, key) => {
      if (key === 'baseDesc') return base[id] ? `${base[id].toString(16)}:Skyrim.esm` : null;
      if (key === 'equipment') return { inv: { entries: weapon ? [{ baseId: weapon, count: 1, worn: true }] : [] } };
      return null;
    },
    getIdFromDesc: (desc) => parseInt(String(desc).split(':')[0], 16),
    set: (a, key, value) => t.sets.push({ a, key, value }),
    makeProperty() {}
  };
  const parcelObject = { formId: parcelRef, kind: parcelRef === CHEST ? 'container' : 'door', parcelId: 7, locks: true, locked: parcelLocked, lockTier, partnerObjectId: null };
  doors.configure({
    mp: () => api,
    commands: {
      getActiveCharacterData: (a) => (a === PLAYER ? { characterId: 3, accountId: 9 } : null),
      listActiveActorIds: () => [PLAYER],
      sendNotification: (a, m) => t.notes.push(m)
    },
    hitEvents,
    range: { assertRange: () => (distance <= 300 ? { ok: true } : { ok: false }) },
    holdstones: () => ({
      getIndex: () => ({ objectsById: new Map([[parcelRef, parcelObject]]), objectsByDesc: new Map() }),
      findTeleportPartner: (id) => (id === WORLD_DOOR ? `${WORLD_PARTNER.toString(16)}:Skyrim.esm` : null)
    }),
    audit: async (acc, details) => t.audits.push(details),
    random: () => (t.rolls.length ? t.rolls.shift() : 0.5),
    now: () => t.now,
    logger: { log: (m) => t.logs.push(m), error() {} }
  });
  return t;
}

const swing = (target, extra = {}) => doors.handleHit({ aggressor: PLAYER, target, ...extra });

beforeEach(() => doors._resetForTest());

test('a warhammer swing at a locked door breaks it 10% of the time', () => {
  const t = world();
  t.rolls = [0.5, 0.0999];
  assert.equal(swing(WORLD_DOOR), 'held', 'a roll of 0.5 holds');
  t.now += doors.SWING_GAP_MS;
  assert.equal(swing(WORLD_DOOR), 'broken', 'under 0.1 breaks');
  assert.equal(doors.BREAK_CHANCE, 0.1);
  assert.equal(doors.isBroken(WORLD_DOOR), true);
  assert.equal(doors.isBroken(WORLD_PARTNER), true, 'the other side of the load door too');
  assert.deepEqual(t.notes, ['The lock gives way.']);
  assert.equal(t.audits.length, 1);
  const pushed = t.sets.filter((s) => s.key === doors.PROPERTY).pop().value;
  assert.deepEqual(pushed.u.sort(), [WORLD_DOOR, WORLD_PARTNER].sort(), 'every game unlocks both sides');
});

test('only warhammers and battleaxes, only locked doors, only up close, one swing counted per 0.7 s', () => {
  let t = world({ weapon: SWORD });
  t.rolls = [0];
  assert.equal(swing(WORLD_DOOR), 'noWeapon', 'a greatsword does not');
  t = world({ weapon: null });
  assert.equal(swing(WORLD_DOOR), 'noWeapon', 'bare hands do not');
  t = world();
  assert.equal(swing(OPEN_DOOR), 'notLocked');
  assert.equal(swing(PLAYER), 'ignored', 'neither a door nor a container');
  assert.equal(swing(WORLD_DOOR, { isBashAttack: true }), 'ignored', 'shield bash');
  assert.equal(swing(WORLD_DOOR, { isHitBlocked: true }), 'ignored');
  t = world({ distance: 900 });
  assert.equal(swing(WORLD_DOOR), 'tooFar');
  t = world();
  t.rolls = [0.5, 0];
  assert.equal(swing(WORLD_DOOR), 'held');
  t.now += 200;
  assert.equal(swing(WORLD_DOOR), 'tooSoon', 'a second hit report from one swing is not a second chance');
  assert.equal(doors.isBroken(WORLD_DOOR), false);
});

test('a locked parcel door can be broken; an unlocked one is not a target', () => {
  let t = world({ parcelLocked: false });
  t.rolls = [0];
  assert.equal(swing(PARCEL_DOOR), 'notLocked');
  doors._resetForTest();
  t = world();
  t.rolls = [0];
  assert.equal(swing(PARCEL_DOOR), 'broken');
  assert.equal(doors.isBroken(PARCEL_DOOR), true);
  assert.deepEqual(doors.payload().u, [], 'the server, not the game, opens parcel doors');
});

test('chests break too: 10% in the world, by the tier of the lock in a parcel', () => {
  let t = world();
  t.rolls = [0.1, 0.0999];
  assert.equal(swing(CHEST), 'held');
  t.now += doors.SWING_GAP_MS;
  assert.equal(swing(CHEST), 'broken');
  assert.deepEqual(doors.payload().u, [CHEST]);
  doors._resetForTest();
  t = world({ parcelRef: CHEST, lockTier: 4 });
  t.rolls = [0.02, 0.0199];
  assert.equal(swing(CHEST), 'held');
  t.now += doors.SWING_GAP_MS;
  assert.equal(swing(CHEST), 'broken');
  assert.deepEqual(doors.payload().u, []);
  doors._resetForTest();
  world({ parcelRef: CHEST, parcelLocked: false });
  assert.equal(swing(CHEST), 'notLocked', 'the parcel decides, not the lock the plugin gave it');
});

test('a picked lock can be locked again by its keyholder, a broken one cannot', () => {
  const t = world();
  doors.openLock(PARCEL_DOOR, { ms: 1000, picked: true });
  assert.equal(doors.isBroken(PARCEL_DOOR) && doors.isPicked(PARCEL_DOOR), true);
  assert.equal(doors.closePicked(PARCEL_DOOR), true);
  assert.equal(doors.isBroken(PARCEL_DOOR), false);
  t.rolls = [0];
  swing(PARCEL_DOOR);
  assert.equal(doors.isPicked(PARCEL_DOOR), false);
  assert.equal(doors.closePicked(PARCEL_DOOR), false);
  assert.equal(doors.isBroken(PARCEL_DOOR), true);
});

test('a parcel door breaks as easily as its lock is poor: 25, 10, 7, 5 and 2 percent', () => {
  [0.25, 0.10, 0.07, 0.05, 0.02].forEach((chance, lockTier) => {
    doors._resetForTest();
    const t = world({ lockTier });
    t.rolls = [chance, chance - 0.0001];
    assert.equal(swing(PARCEL_DOOR), 'held', `tier ${lockTier} holds at ${chance}`);
    t.now += doors.SWING_GAP_MS;
    assert.equal(swing(PARCEL_DOOR), 'broken', `tier ${lockTier} breaks under ${chance}`);
  });
});

test('after an hour the lock is back, and games that still have it open lock it again', () => {
  const t = world();
  t.rolls = [0];
  swing(WORLD_DOOR);
  t.now += doors.BROKEN_MS - 1;
  doors.expire();
  assert.equal(doors.isBroken(WORLD_DOOR), true);
  t.now += 2;
  assert.equal(doors.expire(), true);
  assert.equal(doors.isBroken(WORLD_DOOR), false);
  const p = doors.payload();
  assert.deepEqual(p.u, []);
  assert.deepEqual(p.r.sort(), [WORLD_DOOR, WORLD_PARTNER].sort());
  t.now += doors.RELOCK_MS + 1;
  doors.expire();
  assert.deepEqual(doors.payload().r, []);
});

test('hit-events hands every hit to subscribers, with the local player id resolved', () => {
  const got = [];
  const off = hitEvents.onEachHit((h) => got.push(h));
  hitEvents._avisarGolpe(PLAYER, { aggressor: 0x14, target: WORLD_DOOR, isPowerAttack: true });
  hitEvents._avisarGolpe(PLAYER, { aggressor: 0x14, target: 0x14 });
  off();
  hitEvents._avisarGolpe(PLAYER, { aggressor: 0x14, target: WORLD_DOOR });
  assert.deepEqual(got, [{ aggressor: PLAYER, target: WORLD_DOOR, isPowerAttack: true, isBashAttack: false, isHitBlocked: false }]);
});

test('the game-side snippet compiles', () => {
  assert.doesNotThrow(() => new Function('ctx', doors.UPDATE_OWNER_SNIPPET));
});
