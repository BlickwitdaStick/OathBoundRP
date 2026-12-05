'use strict';

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const locks = require('./parcel-locks');

const KEY = (i) => `${(0x900 + i).toString(16)}:Oathbound_Holdstone.esp`;
const KEY_ID = (i) => 0xfe000900 + i;

const DESC_IDS = {
  'a1:Skyrim.esm': 0xa1,       // inn front door
  'a2:Skyrim.esm': 0xa2,       // its inside (exit)
  'r1:Skyrim.esm': 0x71,       // room 1 door
  'c1:Skyrim.esm': 0xc1,       // storage 1 chest
  'd1:Skyrim.esm': 0xd1,       // cellar door, left unlocked
  [KEY(0)]: KEY_ID(0),
  [KEY(1)]: KEY_ID(1),
  [KEY(2)]: KEY_ID(2),
  [KEY(3)]: KEY_ID(3)
};

function snapshot(overrides = {}) {
  return {
    holds: [{ id: 'whiterun', name: 'Whiterun' }, { id: 'riften', name: 'Riften' }],
    orgs: [
      { id: 'whiterun', name: 'Whiterun', kind: 'hold', hold_id: 'whiterun', base_id: '801:Oathbound_Holdstone.esp' },
      { id: 'riften', name: 'Riften', kind: 'hold', hold_id: 'riften', base_id: '803:Oathbound_Holdstone.esp' },
      { id: 'imperial_legion', name: 'Imperial Legion', kind: 'faction', hold_id: 'solitude', base_id: '80c:Oathbound_Holdstone.esp' }
    ],
    ranks: [
      { id: 1, org_id: 'whiterun', rank_key: 'citizen', name: 'Citizen', position: 10, is_leader: 0 },
      { id: 2, org_id: 'whiterun', rank_key: 'guard', name: 'Guard', position: 20, is_leader: 0 },
      { id: 3, org_id: 'whiterun', rank_key: 'steward', name: 'Steward', position: 30, is_leader: 1 },
      { id: 4, org_id: 'whiterun', rank_key: 'jarl', name: 'Jarl', position: 40, is_leader: 1 },
      { id: 5, org_id: 'riften', rank_key: 'jarl', name: 'Jarl', position: 40, is_leader: 1 }
    ],
    members: [
      { org_id: 'whiterun', character_id: 10, rank_id: 1 }, // citizen
      { org_id: 'whiterun', character_id: 20, rank_id: 2 }, // guard
      { org_id: 'whiterun', character_id: 30, rank_id: 3 }, // steward
      { org_id: 'whiterun', character_id: 40, rank_id: 4 }, // jarl
      { org_id: 'riften', character_id: 50, rank_id: 5 }    // jarl of another hold
    ],
    parcels: [
      { id: 100, org_id: 'whiterun', hold_id: 'whiterun', name: 'Candlehearth Hall' },
      { id: 101, org_id: 'whiterun', hold_id: 'whiterun', name: 'Empty house' }
    ],
    keyholders: [{ parcel_id: 100, character_id: 77 }, { parcel_id: 100, character_id: 78 }],
    objects: [
      { object_id: 'a1:Skyrim.esm', parcel_id: 100, kind: 'door', key_index: 0, locked: 1, locks: 1, partner_object_id: 'a2:Skyrim.esm' },
      { object_id: 'a2:Skyrim.esm', parcel_id: 100, kind: 'door', key_index: 0, locked: 1, locks: 0, partner_object_id: 'a1:Skyrim.esm' },
      { object_id: 'r1:Skyrim.esm', parcel_id: 100, kind: 'door', key_index: 1, locked: 1, locks: 1 },
      { object_id: 'c1:Skyrim.esm', parcel_id: 100, kind: 'container', key_index: 2, locked: 1, locks: 1 },
      { object_id: 'd1:Skyrim.esm', parcel_id: 100, kind: 'door', key_index: 3, locked: 0, locks: 1 }
    ],
    ...overrides
  };
}

const index = locks.buildIndex(snapshot(), (desc) => DESC_IDS[desc] || null, { keyDesc: KEY });
const as = (characterId, isStaff = false) => ({ characterId, isStaff });
const carrying = (characterId, ...keyIds) => ({ characterId, isStaff: false, hasKey: (id) => keyIds.includes(id) });

describe('parcel-locks: keys and keyholders', () => {
  it('an object outside any parcel is not locked', () => {
    const verdict = locks.checkActivation(index, 0xdead, as(1));
    assert.equal(verdict.known, false);
    assert.equal(verdict.allowed, true);
  });

  it('every lock gets its own key from the pool', () => {
    assert.equal(index.objectsById.get(0xa1).keyFormId, KEY_ID(0));
    assert.equal(index.objectsById.get(0x71).keyFormId, KEY_ID(1));
    assert.equal(index.objectsById.get(0xc1).keyFormId, KEY_ID(2));
  });

  it('a locked lock stays shut for keyholders too; they may unlock it', () => {
    for (const id of [0xa1, 0x71, 0xc1]) {
      const verdict = locks.checkActivation(index, id, as(77));
      assert.deepEqual([verdict.allowed, verdict.reason, verdict.canUnlock], [false, 'locked', true]);
    }
    assert.equal(locks.checkActivation(index, 0x71, as(78)).canUnlock, true, 'a second keyholder too');
  });

  it('a key opens only its own lock: "Room 1" does not open storage or the front door', () => {
    const renter = carrying(10, KEY_ID(1));
    assert.equal(locks.checkActivation(index, 0x71, renter).canUnlock, true);
    assert.equal(locks.checkActivation(index, 0xc1, renter).canUnlock, false);
    assert.equal(locks.checkActivation(index, 0xa1, renter).canUnlock, false);
  });

  it('ranks open nothing: not even the Jarl gets in without a key', () => {
    assert.equal(locks.checkActivation(index, 0x71, as(40)).allowed, false);
    assert.equal(locks.checkActivation(index, 0x71, as(20)).allowed, false);
  });

  it('staff are not let through either, but may unlock anything', () => {
    assert.deepEqual([locks.checkActivation(index, 0xc1, as(1, true)).allowed, locks.checkActivation(index, 0xc1, as(1, true)).canUnlock], [false, true]);
    assert.equal(locks.checkActivation(index, 0xa1, as(null, true)).canUnlock, true);
  });

  it('an unlocked lock opens for anyone', () => {
    assert.equal(locks.checkActivation(index, 0xd1, as(1)).reason, 'unlocked');
  });

  it('the exit side of a load door never blocks', () => {
    const verdict = locks.checkActivation(index, 0xa2, as(1));
    assert.equal(verdict.known, true);
    assert.equal(verdict.allowed, true);
    assert.equal(verdict.reason, 'exit');
  });

  it('a character with no data is denied on a locked object', () => {
    assert.equal(locks.checkActivation(index, 0xa1, as(null)).allowed, false);
  });

  it('a parcel with no keyholders is vacant', () => {
    assert.equal(index.parcels.get(101).keyholders.size, 0);
    assert.deepEqual([...index.parcels.get(100).keyholders], [77, 78]);
    assert.equal(locks.isKeyholder(index.parcels.get(100), 77), true);
    assert.equal(locks.isKeyholder(index.parcels.get(101), 77), false);
  });

  it('lock and unlock: keyholders, staff and that lock\'s key; keys and locks: keyholders and staff only', () => {
    const room = index.objectsById.get(0x71);
    assert.equal(locks.canLockObject(index, room, as(77)), true);
    assert.equal(locks.canLockObject(index, room, carrying(10, KEY_ID(1))), true);
    assert.equal(locks.canLockObject(index, room, carrying(10, KEY_ID(2))), false);
    assert.equal(locks.canLockObject(index, room, as(40)), false, 'the Jarl');
    assert.equal(locks.canKeyObject(index, room, as(77)), true);
    assert.equal(locks.canKeyObject(index, room, carrying(10, KEY_ID(1))), false, 'a renter cannot cut copies');
    assert.equal(locks.canKeyObject(index, room, as(1, true)), true);
    assert.equal(locks.canKeyObject(index, index.objectsById.get(0xa2), as(77)), false, 'no lock on an exit side');
  });

  it('objects whose FormDesc does not resolve are kept by desc but not by id', () => {
    const idx = locks.buildIndex(snapshot(), () => null);
    assert.equal(idx.objectsById.size, 0);
    assert.equal(idx.objectsByDesc.size, 5);
    assert.equal(locks.checkActivation(idx, 0xa1, as(1)).known, false);
  });

  it('a throwing resolver does not break the index', () => {
    const idx = locks.buildIndex(snapshot(), () => { throw new Error('no mp'); });
    assert.equal(idx.parcels.size, 2);
  });
});

describe('parcel-locks: leadership', () => {
  it('leaders and staff manage the organization; others do not', () => {
    assert.equal(locks.canManageOrg(index, 'whiterun', as(30)), true);
    assert.equal(locks.canManageOrg(index, 'whiterun', as(20)), false);
    assert.equal(locks.canManageOrg(index, 'whiterun', as(50)), false, 'jarl of riften');
    assert.equal(locks.canManageOrg(index, 'whiterun', as(1, true)), true);
  });

  it('keyholders and leaders lock or unlock a whole parcel; others do not', () => {
    const hall = index.parcels.get(100);
    assert.equal(locks.canLockParcel(index, hall, as(77)), true);
    assert.equal(locks.canLockParcel(index, hall, as(30)), true, 'steward');
    assert.equal(locks.canLockParcel(index, hall, as(10)), false);
  });

  it('leaders grant only ranks below their own, to members below them', () => {
    const guard = locks.findRank(index, 'whiterun', 'guard');
    const steward = locks.findRank(index, 'whiterun', 'steward');
    const jarl = locks.findRank(index, 'whiterun', 'jarl');
    assert.equal(locks.canAssignRank(index, 'whiterun', as(30), 10, guard).ok, true);
    assert.equal(locks.canAssignRank(index, 'whiterun', as(30), 10, steward).ok, false, 'not equal rank');
    assert.equal(locks.canAssignRank(index, 'whiterun', as(30), 40, null).ok, false, 'cannot demote the jarl');
    assert.equal(locks.canAssignRank(index, 'whiterun', as(30), 30, null).ok, false, 'not yourself');
    assert.equal(locks.canAssignRank(index, 'whiterun', as(40), 30, null).ok, true, 'jarl removes steward');
    assert.equal(locks.canAssignRank(index, 'whiterun', as(20), 10, guard).ok, false, 'guard is not a leader');
    assert.equal(locks.canAssignRank(index, 'whiterun', as(1, true), 99, jarl).ok, true, 'staff');
  });

  it('ranks are ordered and found by key, case-insensitively', () => {
    assert.deepEqual(locks.ranksOf(index, 'whiterun').map((r) => r.key), ['citizen', 'guard', 'steward', 'jarl']);
    assert.equal(locks.findRank(index, 'whiterun', ' Guard ').id, 2);
    assert.equal(locks.findRank(index, 'riften', 'guard'), null);
  });

  it('membersOf lists the organization, highest rank first; orgOfStone resolves an activator', () => {
    assert.deepEqual(locks.membersOf(index, 'whiterun').map((m) => m.characterId), [40, 30, 20, 10]);
    assert.equal(locks.orgOfStone(index, '801:Oathbound_Holdstone.esp'), 'whiterun');
    assert.equal(locks.orgOfStone(index, '801:OATHBOUND_HOLDSTONE.ESP'), 'whiterun', 'case-insensitive');
    assert.equal(locks.orgOfStone(index, '80c:Oathbound_Holdstone.esp'), 'imperial_legion');
    assert.equal(locks.orgOfStone(index, '800:Oathbound_Holdstone.esp'), null, 'generic stone belongs to no one');
    assert.equal(locks.orgOfStone(index, null), null);
  });

  it('one character can hold ranks in several organizations', () => {
    const idx = locks.buildIndex(snapshot({
      ranks: [...snapshot().ranks, { id: 6, org_id: 'imperial_legion', rank_key: 'legate', name: 'Legate', position: 40, is_leader: 1 }],
      members: [...snapshot().members, { org_id: 'imperial_legion', character_id: 10, rank_id: 6 }]
    }), (desc) => DESC_IDS[desc] || null);
    assert.deepEqual(locks.membershipsOf(idx, 10).map((m) => `${m.org.id}:${m.rank.key}`), ['imperial_legion:legate', 'whiterun:citizen']);
    assert.equal(locks.canManageOrg(idx, 'imperial_legion', as(10)), true);
    assert.equal(locks.canManageOrg(idx, 'whiterun', as(10)), false);
  });

  it('new organizations get a default ladder per kind', () => {
    assert.deepEqual(locks.DEFAULT_LADDERS.council.map((r) => r[0]), ['councilor', 'elder']);
    assert.deepEqual(locks.DEFAULT_LADDERS.town.map((r) => r[0]), ['resident', 'guard', 'reeve']);
    for (const kind of locks.ORG_KINDS) assert.ok(locks.DEFAULT_LADDERS[kind].some((r) => r[3]), `${kind} has a leader rank`);
  });
});

describe('parcel-locks: RP Design ranks, Advisors and titles', () => {
  const L = require('./parcel-locks');
  const ladder = (org) => L.DEFAULT_LADDERS.hold.map(([key, name, position, leader], i) => ({ id: org === 'whiterun' ? i + 1 : i + 100, org_id: org, rank_key: key, name, position, is_leader: leader ? 1 : 0 }));
  const rankId = (key) => L.DEFAULT_LADDERS.hold.findIndex((r) => r[0] === key) + 1;
  function index({ members = [], advisors = [] } = {}) {
    return L.buildIndex({
      holds: [{ id: 'whiterun', name: 'Whiterun Hold' }],
      orgs: [
        { id: 'whiterun', name: 'Whiterun', kind: 'hold', hold_id: 'whiterun', parent_id: null, base_id: null },
        { id: 'riverwood', name: 'Riverwood', kind: 'thanedom', hold_id: 'whiterun', parent_id: 'whiterun', base_id: null }
      ],
      ranks: [...ladder('whiterun'), { id: 200, org_id: 'riverwood', rank_key: 'thane', name: 'Thane', position: 100, is_leader: 1 }],
      members,
      advisors
    });
  }
  const actor = (characterId) => ({ characterId, isStaff: false });

  it('the hold ladder runs Jarl > Steward > … > Guard > Recruit > Citizen', () => {
    const order = [...L.DEFAULT_LADDERS.hold].sort((a, b) => b[2] - a[2]).map((r) => r[0]);
    assert.deepEqual(order, ['jarl', 'steward', 'housecarl', 'sworn_sword', 'thane', 'commander', 'captain', 'court_mage', 'quartermaster', 'sergeant', 'veteran_guard', 'guard', 'recruit', 'citizen']);
    assert.deepEqual([...L.DEFAULT_LADDERS.thanedom].sort((a, b) => b[2] - a[2]).map((r) => r[0]), ['thane', 'housecarl', 'sworn_sword', 'reeve', 'guard', 'retainer', 'citizen']);
  });

  it('an Advisor manages their hold and its thanedoms and sets any rank but the Jarl', () => {
    const idx = index({ advisors: [{ character_id: 9, org_id: 'whiterun' }] });
    assert.equal(L.canManageOrg(idx, 'whiterun', actor(9)), true);
    assert.equal(L.canManageOrg(idx, 'riverwood', actor(9)), true, 'Riverwood answers to Whiterun');
    assert.equal(L.canAssignRank(idx, 'whiterun', actor(9), 5, idx.ranks.get(rankId('steward'))).ok, true);
    const jarl = L.canAssignRank(idx, 'whiterun', actor(9), 5, idx.ranks.get(rankId('jarl')));
    assert.equal(jarl.ok, false);
    assert.match(jarl.message, /Council's approval/);
    assert.equal(L.canAssignRank(idx, 'whiterun', actor(9), 9, idx.ranks.get(rankId('guard'))).ok, false, 'not their own rank');
  });

  it('only the Council removes a Jarl', () => {
    const idx = index({ members: [{ org_id: 'whiterun', character_id: 5, rank_id: rankId('jarl') }], advisors: [{ character_id: 9, org_id: 'whiterun' }] });
    assert.equal(L.canAssignRank(idx, 'whiterun', actor(9), 5, null).ok, false);
    assert.equal(L.canAssignRank(idx, 'whiterun', { characterId: 1, isStaff: true }, 5, null).ok, true);
  });

  it('with no Jarl, the Steward rules like one (any rank below the Jarl), but never names a Jarl', () => {
    const withJarl = index({ members: [{ org_id: 'whiterun', character_id: 4, rank_id: rankId('steward') }, { org_id: 'whiterun', character_id: 5, rank_id: rankId('jarl') }] });
    assert.equal(L.canAssignRank(withJarl, 'whiterun', actor(4), 6, withJarl.ranks.get(rankId('housecarl'))).ok, true);
    assert.equal(L.topSeatEmpty(withJarl, 'whiterun'), false);
    const noJarl = index({ members: [{ org_id: 'whiterun', character_id: 4, rank_id: rankId('steward') }, { org_id: 'whiterun', character_id: 7, rank_id: rankId('steward') }] });
    assert.equal(L.topSeatEmpty(noJarl, 'whiterun'), true);
    assert.equal(L.canAssignRank(noJarl, 'whiterun', actor(4), 7, noJarl.ranks.get(rankId('housecarl'))).ok, true, 'another Steward is below the acting Jarl');
    assert.equal(L.canAssignRank(noJarl, 'whiterun', actor(4), 8, noJarl.ranks.get(rankId('jarl'))).ok, false);
  });

  it('titles read "<rank> of <place>", the Advisor title first', () => {
    const idx = index({
      members: [{ org_id: 'whiterun', character_id: 9, rank_id: rankId('citizen') }, { org_id: 'riverwood', character_id: 9, rank_id: 200 }],
      advisors: [{ character_id: 9, org_id: 'whiterun' }]
    });
    assert.deepEqual(L.titlesOf(idx, 9), ['Advisor of Whiterun', 'Thane of Riverwood', 'Citizen of Whiterun']);
  });
});
