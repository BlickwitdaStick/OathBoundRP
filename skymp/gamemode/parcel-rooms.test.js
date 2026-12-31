'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const parcelLocks = require('./core/parcel-locks');
const { createBuildingParcels } = require('./building-parcels');

const ids = { 'a:S.esm': 0xa, 'b:S.esm': 0xb, 'c:S.esm': 0xc, 'd:S.esm': 0xd, 'e:S.esm': 0xe };

function index({ objects = [], parcels = [], keyholders = [], rooms = [], roomGuests = [] } = {}) {
  return parcelLocks.buildIndex({
    holds: [{ id: 'whiterun', name: 'Whiterun' }],
    orgs: [{ id: 'whiterun', name: 'Whiterun', kind: 'hold', hold_id: 'whiterun' }],
    ranks: [], members: [], parcels, objects, keyholders, rooms, roomGuests
  }, (d) => ids[d] ?? null, { doorArea: (o) => (o.objectId === 'c:S.esm' ? 'interior' : null) });
}

const inn = () => index({
  parcels: [{ id: 1, org_id: 'whiterun', hold_id: 'whiterun', name: 'Inn', owner_character_id: 5, sign_name: 'The Mare', interior_sign_name: 'Private' }],
  objects: [
    { object_id: 'a:S.esm', parcel_id: 1, kind: 'door', locks: 1, locked: 1, partner_object_id: 'b:S.esm' },
    { object_id: 'b:S.esm', parcel_id: 1, kind: 'door', locks: 1, locked: 1, partner_object_id: 'a:S.esm', room_id: 9 },
    { object_id: 'c:S.esm', parcel_id: 1, kind: 'door', locks: 1, locked: 1, room_id: 9 },
    { object_id: 'd:S.esm', parcel_id: 1, kind: 'door', locks: 1, locked: 1, area: 'interior' },
    { object_id: 'e:S.esm', parcel_id: 1, kind: 'container', locks: 1, locked: 1, room_id: 9 }
  ],
  keyholders: [{ parcel_id: 1, character_id: 5 }],
  rooms: [{ id: 9, parcel_id: 1, name: 'Room one' }],
  roomGuests: [{ room_id: 9, character_id: 7 }]
});

test('exterior doors, interior doors and containers are counted apart, both sides of a load door once', () => {
  assert.deepEqual(parcelLocks.countObjects(parcelLocks.objectsOf(inn(), 1)), { exterior: 1, interior: 2, containers: 1 });
});

test('exterior doors show the sign, interior ones their room or the interior sign', () => {
  const i = inn();
  const sign = (d) => parcelLocks.signOf(i, i.objectsByDesc.get(d));
  assert.deepEqual(['a:S.esm', 'b:S.esm', 'c:S.esm', 'd:S.esm', 'e:S.esm'].map(sign), ['The Mare', 'The Mare', 'Room one', 'Private', null]);
});

test('a room guest works the locks of the room and nothing else', () => {
  const i = inn();
  const may = (d, characterId) => parcelLocks.canLockObject(i, i.objectsByDesc.get(d), { characterId });
  assert.deepEqual(['a:S.esm', 'c:S.esm', 'd:S.esm', 'e:S.esm'].map((d) => may(d, 7)), [false, true, false, true]);
  assert.equal(may('c:S.esm', 8), false);
});

test('a building becomes a vacant parcel with its doors and containers; locks stay as they were', async () => {
  const cells = [{ org: 'whiterun', name: 'Inn', exterior: [['a:S.esm', 'b:S.esm', 2]], interior: [['c:S.esm', null, -1]], containers: [['e:S.esm', -1], ['ff:Gone.esp', -1]] }];
  const state = { parcels: [], objects: [] };
  let current = index();
  const service = createBuildingParcels({
    logger: { log() {} },
    cells: { all: () => cells, of: (org) => cells.filter((c) => c.org === org) },
    holdstones: {
      getIndex: () => current,
      idOfDesc: (d) => ids[d] || 0,
      descOf: (id) => Object.keys(ids).find((d) => ids[d] === id),
      reload: async () => { current = index(state); }
    },
    db: {
      query: async (sql, p) => {
        if (sql.startsWith('INSERT INTO parcels')) { state.parcels.push({ id: 1, org_id: p[0], hold_id: p[1], name: p[2] }); return { insertId: 1 }; }
        for (let i = 0; i < p.length; i += 7) state.objects.push({ object_id: p[i], parcel_id: p[i + 1], kind: p[i + 2], locked: p[i + 3], lock_tier: p[i + 4], locks: p[i + 5], partner_object_id: p[i + 6] });
        return {};
      }
    }
  });
  assert.equal(service.listFor('whiterun').length, 1);
  assert.equal((await service.make('whiterun')).ok, true);
  assert.deepEqual(state.objects.map((o) => [o.object_id, o.locked, o.lock_tier]), [['a:S.esm', 1, 2], ['b:S.esm', 1, 2], ['c:S.esm', 0, 0], ['e:S.esm', 0, 0]]);
  assert.equal(current.parcels.get(1).keyholders.size, 0);
  assert.equal(service.listFor('whiterun').length, 0);
  assert.equal((await service.make('whiterun')).ok, false);

  state.objects.pop();
  current = index(state);
  assert.equal(service.listFor('whiterun')[0].parcel, 'Inn');
  assert.equal((await service.make('whiterun', 'Inn')).ok, true);
  assert.equal(state.objects.length, 4);
});
