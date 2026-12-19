'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const parcelLocks = require('./core/parcel-locks');
const service = require('./parcel-doors-service');

function makeIndex() {
  const ids = { 'a:Skyrim.esm': 0xa, 'b:Skyrim.esm': 0xb, 'c:Skyrim.esm': 0xc, 'd:Skyrim.esm': 0xd };
  return parcelLocks.buildIndex({
    holds: [{ id: 'whiterun', name: 'Whiterun' }],
    orgs: [{ id: 'whiterun', name: 'Whiterun', kind: 'hold', hold_id: 'whiterun' }],
    ranks: [],
    members: [],
    parcels: [
      { id: 1, org_id: 'whiterun', hold_id: 'whiterun', name: 'Breezehome', owner_character_id: null, sign_name: 'The Lazy Mare' },
      { id: 2, org_id: 'whiterun', hold_id: 'whiterun', name: 'Shack', owner_character_id: 8, sign_name: null }
    ],
    objects: [
      { object_id: 'a:Skyrim.esm', parcel_id: 1, kind: 'door', locks: 1, partner_object_id: 'b:Skyrim.esm' },
      { object_id: 'b:Skyrim.esm', parcel_id: 1, kind: 'door', locks: 0, partner_object_id: 'a:Skyrim.esm' },
      { object_id: 'c:Skyrim.esm', parcel_id: 1, kind: 'container', locks: 1 },
      { object_id: 'd:Skyrim.esm', parcel_id: 2, kind: 'door', locks: 1 }
    ],
    keyholders: [
      { parcel_id: 1, character_id: 5 },
      { parcel_id: 1, character_id: 6 },
      { parcel_id: 2, character_id: 7 },
      { parcel_id: 2, character_id: 8 }
    ]
  }, (desc) => ids[desc] ?? null);
}

function setup({ lookingAt = 0, staff = false } = {}) {
  const index = makeIndex();
  const sent = [];
  const notes = [];
  const signs = [];
  service._resetForTest();
  service.configure({
    commands: {
      listActiveActorIds: () => [100],
      getActiveCharacterData: () => ({ characterId: 5 }),
      sendNotification: (_a, text) => notes.push(text)
    },
    holdstones: {
      getIndex: () => index,
      setSign: async (parcelId, name) => { signs.push([parcelId, name]); return { ok: true, message: 'done' }; }
    },
    lookingAt: () => lookingAt,
    isStaff: () => staff,
    mp: () => ({ set: (actorId, prop, value) => sent.push({ actorId, prop, value }), getIdFromDesc: () => null }),
    logger: { log() {}, error() {} }
  });
  return { index, sent, notes, signs };
}

test('the owner is the named keyholder, else the first one', () => {
  const index = makeIndex();
  assert.equal(parcelLocks.ownerOf(index.parcels.get(1)), 5);
  assert.equal(parcelLocks.ownerOf(index.parcels.get(2)), 8);
  index.parcels.get(2).keyholders.delete(8);
  assert.equal(parcelLocks.ownerOf(index.parcels.get(2)), 7);
  index.parcels.get(2).keyholders.clear();
  assert.equal(parcelLocks.ownerOf(index.parcels.get(2)), null);
});

test('every parceled door side and container is unlocked; only outside doors carry the sign', () => {
  const p = service.buildPayload(makeIndex());
  assert.deepEqual(p.u, [0xa, 0xb, 0xc, 0xd]);
  assert.deepEqual(p.s, { [0xa]: 'The Lazy Mare' });
});

test('refresh sends the list once per change', () => {
  const { sent, index } = setup();
  assert.equal(service.refresh(index), true);
  assert.equal(service.refresh(index), false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].prop, service.PROPERTY);
  assert.deepEqual(sent[0].value.u, [0xa, 0xb, 0xc, 0xd]);
  index.parcels.get(1).signName = 'Breezehome';
  assert.equal(service.refresh(index), true);
  assert.equal(sent[1].value.s[0xa], 'Breezehome');
});

test('/sign names the only parcel the owner has, or the one whose door they look at', async () => {
  let s = setup();
  await service.handleSignCommand(100, 'The Drunken Huntsman');
  assert.deepEqual(s.signs, [[1, 'The Drunken Huntsman']]);
  await service.handleSignCommand(100, 'off');
  assert.deepEqual(s.signs[1], [1, null]);

  s = setup({ lookingAt: 0xd });
  await service.handleSignCommand(100, 'Mine now');
  assert.deepEqual(s.signs, []);
  assert.match(s.notes[0], /Only the owner/);

  s = setup({ lookingAt: 0xd, staff: true });
  await service.handleSignCommand(100, 'Staff named it');
  assert.deepEqual(s.signs, [[2, 'Staff named it']]);
});

test('the client snippet parses', () => {
  assert.doesNotThrow(() => new Function('ctx', service.UPDATE_OWNER_SNIPPET));
});

test('the Sanctuary load door is enabled and the talking Black Door disabled in every game, the load door on the server too', () => {
  const { sent, index } = setup();
  service.refresh(index);
  assert.deepEqual(sent[0].value.e, [0x25c00]);
  assert.deepEqual(sent[0].value.d, [0x2b83b]);

  const world = new Map();
  const sets = [];
  service.configure({
    commands: {},
    holdstones: {},
    mp: () => ({
      get: (id, prop) => { if (!world.has(id)) throw new Error('no form'); return prop === 'isDisabled' ? world.get(id) : null; },
      set: (id, prop, value) => { if (!world.has(id)) throw new Error('no form'); world.set(id, value); sets.push([id, prop, value]); }
    }),
    logger: { log() {}, error() {} }
  });
  assert.equal(service.applyWorldSwitches(), false, 'its cell is not loaded yet');
  world.set(0x25c00, true);
  assert.equal(service.handleActivation(0x1234), undefined);
  assert.deepEqual(sets, []);
  assert.equal(service.handleActivation(0x25c00), undefined, 'the activation goes on');
  assert.deepEqual(sets, [[0x25c00, 'isDisabled', false]]);
  assert.equal(service.applyWorldSwitches(), true);
  assert.equal(sets.length, 1);
});
