'use strict';

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const service = require('./holdstone-service');
const parcelLocks = require('./core/parcel-locks');
const registry = require('./core/interaction-registry');

const OWNER = 0xff000010;
const STRANGER = 0xff000020;
const OUT = 0xa1;
const IN = 0xa2;
const CHEST = 0xc1;
const LOCK = [null, 0x0b000ffb, 0x0b000ffc, 0x0b000ffd, 0x0b000ffe];
const realMp = global.mp;

let t;
function setup({ column = true, failUpdate = false } = {}) {
  t = { packs: { [OWNER]: [], [STRANGER]: [] }, given: [], notes: [], updates: [] };
  const row = (object_id, kind, partner, key) => ({ object_id, parcel_id: 7, kind, key_index: key, locked: 1, locks: 1, partner_object_id: partner });
  t.objects = [row('a1:Skyrim.esm', 'door', 'a2:Skyrim.esm', 0), row('a2:Skyrim.esm', 'door', 'a1:Skyrim.esm', 0), row('c1:Skyrim.esm', 'container', null, 1)];
  global.mp = {
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    getIdFromDesc: (d) => { const [id, plugin] = d.split(':'); return parseInt(id, 16) + (plugin === 'Oathbound_Misc.esp' ? 0x0b000000 : plugin === 'HearthFires.esm' ? 0x04000000 : 0); },
    get: (id, prop) => (prop === 'inventory' ? { entries: t.packs[id] || [] } : undefined),
    set: (id, prop, value) => { if (prop === 'inventory') t.packs[id] = value.entries; }
  };
  service._resetForTest();
  registry._reset();
  const db = {
    query: async (sql, p = []) => {
      if (/lock_tier/.test(sql) && !column) throw new Error("Unknown column 'lock_tier' in 'field list'");
      if (/FROM parcel_objects/.test(sql)) return t.objects;
      if (/FROM parcels/.test(sql)) return [{ id: 7, org_id: 'whiterun', hold_id: 'whiterun', name: 'House' }];
      if (/FROM parcel_keyholders/.test(sql)) return [{ parcel_id: 7, character_id: 10 }];
      if (/^UPDATE parcel_objects SET lock_tier/.test(sql)) {
        if (failUpdate) throw new Error('connection lost');
        t.updates.push(p);
        for (const o of t.objects) if (p.slice(1).includes(o.object_id)) o.lock_tier = p[0];
        return {};
      }
      if (/^SELECT/.test(sql)) return [];
      throw new Error(`unhandled SQL: ${sql}`);
    }
  };
  const ids = { [OWNER]: 10, [STRANGER]: 20 };
  service.configure({
    db,
    commands: {
      getActiveCharacterData: (a) => (ids[a] ? { characterId: ids[a], firstName: 'A', lastName: 'B' } : null),
      getActiveActorByCharacterId: () => null,
      sendNotification: (a, m) => t.notes.push(m)
    },
    isStaff: () => false,
    openInteractionMenu() {},
    hasDbItem: async () => false,
    giveItem: async (a, c, baseId, count) => { t.given.push([a, baseId, count]); return true; },
    logger: { log() {}, error() {} }
  });
  return service.reload();
}

const owner = { actorId: OWNER, characterId: 10, isStaff: false };
const carry = (actor, tier, count = 1) => { t.packs[actor] = [{ baseId: LOCK[tier], count }]; };
const tierOf = (id) => service.getIndex().objectsById.get(id).lockTier;

beforeEach(() => setup());
after(() => { if (realMp === undefined) delete global.mp; else global.mp = realMp; });

test('the chances are 25, 10, 7, 5 and 2 percent, and a parceled door starts at Novice', () => {
  assert.deepEqual(parcelLocks.LOCK_TIERS.map((x) => [x.name, x.breakChance]),
    [['Novice', 0.25], ['Apprentice', 0.1], ['Adept', 0.07], ['Expert', 0.05], ['Master', 0.02]]);
  assert.equal(tierOf(OUT), 0);
  assert.equal(parcelLocks.lockTierOf({ lockTier: 99 }).name, 'Novice');
});

test('fitting a better lock uses it up and raises both sides of the door; the keys stay', async () => {
  carry(OWNER, 2);
  const r = await service.upgradeLock(owner, 'a1:Skyrim.esm', 2);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual([tierOf(OUT), tierOf(IN)], [2, 2]);
  assert.deepEqual(t.packs[OWNER], []);
  assert.equal(service.getIndex().objectsById.get(OUT).keyIndex, 0);
});

test('refused: no lock in the pack, a stranger, the same or a lower tier', async () => {
  assert.match((await service.upgradeLock(owner, 'a1:Skyrim.esm', 1)).message, /You need an Apprentice Lock/);
  carry(STRANGER, 4);
  assert.equal((await service.upgradeLock({ actorId: STRANGER, characterId: 20 }, 'a1:Skyrim.esm', 4)).ok, false);
  carry(OWNER, 3);
  await service.upgradeLock(owner, 'a1:Skyrim.esm', 3);
  for (const tier of [1, 3]) {
    carry(OWNER, tier);
    assert.match((await service.upgradeLock(owner, 'a1:Skyrim.esm', tier)).message, /already has an Expert Lock/);
    assert.equal(t.packs[OWNER].length, 1, 'nothing is taken');
  }
  assert.equal((await service.upgradeLock(owner, 'a1:Skyrim.esm', 0)).ok, false);
});

test('a chest takes a better lock too, and opens for all once it is broken', async () => {
  carry(OWNER, 4);
  const r = await service.upgradeLock(owner, 'c1:Skyrim.esm', 4);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual([tierOf(CHEST), tierOf(OUT)], [4, 0], 'only that chest');
  carry(OWNER, 1);
  assert.match((await service.upgradeLock(owner, 'c1:Skyrim.esm', 1)).message, /This container already has a Master Lock/);
  assert.equal(service.handleActivation(CHEST, STRANGER), false);
  const broken = require('./door-break-service');
  broken.openLock(CHEST);
  assert.equal(service.handleActivation(CHEST, STRANGER), undefined);
  broken._resetForTest();
});

test('the lock is given back when it cannot be saved', async () => {
  await setup({ failUpdate: true });
  carry(OWNER, 1);
  assert.equal((await service.upgradeLock(owner, 'a1:Skyrim.esm', 1)).ok, false);
  assert.deepEqual(t.given, [[OWNER, LOCK[1], 1]]);
  assert.equal(tierOf(OUT), 0);
});

test('before migration v72 parcels still load, locks are Novice and nothing is taken', async () => {
  await setup({ column: false });
  assert.equal(tierOf(OUT), 0);
  carry(OWNER, 1);
  assert.match((await service.upgradeLock(owner, 'a1:Skyrim.esm', 1)).message, /v72/);
  assert.equal(t.packs[OWNER].length, 1);
});

test('a keyholder is told the tier of the lock, a stranger is not', () => {
  service.handleActivation(OUT, OWNER);
  service.handleActivation(OUT, STRANGER);
  assert.match(t.notes[0], /\(Novice Lock\)/);
  assert.doesNotMatch(t.notes[1], /Novice/);
});

test('the lock menu offers only the better locks the keyholder carries', async () => {
  service.registerInteractions();
  t.packs[OWNER] = [{ baseId: LOCK[1], count: 1 }, { baseId: LOCK[4], count: 1 }];
  t.packs[STRANGER] = [{ baseId: LOCK[4], count: 1 }];
  const offered = async (actorId, characterId, formId) => {
    service.openKeyMenu(actorId, formId);
    const out = [];
    for (const name of ['apprentice', 'adept', 'expert', 'master']) {
      const action = registry.get(`parcel.upgrade_lock_${name}`);
      if (await action.canSee({ actorId, characterId, target: { formId }, data: {} })) out.push(name);
    }
    return out;
  };
  assert.deepEqual(await offered(OWNER, 10, OUT), ['apprentice', 'master']);
  assert.deepEqual(await offered(OWNER, 10, CHEST), ['apprentice', 'master']);
  assert.deepEqual(await offered(STRANGER, 20, OUT), []);
  const r = await registry.get('parcel.upgrade_lock_master').execute({ actorId: OWNER, characterId: 10, target: { formId: OUT }, data: {} });
  assert.match(r.message, /Master Lock fitted/);
  assert.deepEqual(await offered(OWNER, 10, OUT), []);
});
