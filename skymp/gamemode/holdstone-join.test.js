/**
 * holdstone-join.test.js — "Join this Runestone": a player joins a stone at
 * its lowest rank from the stone's front page.
 *
 * Run: node --test holdstone-join.test.js
 */

'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const service = require('./holdstone-service');

let t;

function createDb() {
  t = {
    holds: [{ id: 'whiterun', name: 'Whiterun' }, { id: 'falkreath', name: 'Falkreath' }],
    stone_orgs: [],
    stone_ranks: [],
    stone_members: []
  };
  let nextRank = 1;
  return {
    query: async (raw, p = []) => {
      const s = raw.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SELECT id, name FROM holds')) return t.holds;
      if (s.startsWith('SELECT id, name, kind, hold_id, parent_id, base_id FROM stone_orgs')) return t.stone_orgs;
      if (s.startsWith('SELECT id, org_id, rank_key, name, position, is_leader FROM stone_ranks')) return t.stone_ranks;
      if (s.startsWith('SELECT org_id, character_id, rank_id FROM stone_members')) return t.stone_members;
      if (s.startsWith("SELECT form_id, org_id FROM stone_placements WHERE source = 'panel'")) return [];
      if (/^SELECT .* FROM (parcels|parcel_objects|parcel_keyholders|stone_rank_perks)/.test(s)) return [];
      if (s.startsWith('INSERT INTO stone_orgs')) {
        t.stone_orgs.push({ id: p[0], name: p[1], kind: p[2], hold_id: p[3], parent_id: p[4], base_id: null, name_from_staff: 0 });
        return {};
      }
      if (s.startsWith('UPDATE stone_orgs')) return {};
      if (s.startsWith('INSERT IGNORE INTO stone_ranks')) {
        t.stone_ranks.push({ id: nextRank++, org_id: p[0], rank_key: p[1], name: p[2], position: p[3], is_leader: p[4] });
        return {};
      }
      if (s.startsWith('INSERT INTO stone_members')) {
        const row = t.stone_members.find((m) => m.org_id === p[0] && m.character_id === p[1]);
        if (row) row.rank_id = p[2];
        else t.stone_members.push({ org_id: p[0], character_id: p[1], rank_id: p[2] });
        return {};
      }
      if (/FROM (parcel_rooms|parcel_room_guests|parcel_objects|parcels)/.test(s)) return [];
      throw new Error(`fake db: unhandled SQL: ${s}`);
    }
  };
}

const changed = [];

beforeEach(async () => {
  global.mp = {
    getIdFromDesc: (desc) => parseInt(desc.split(':')[0], 16),
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    get: () => undefined
  };
  changed.length = 0;
  service._resetForTest();
  service.configure({
    db: createDb(),
    commands: { getActiveCharacterData: () => null, getActiveActorByCharacterId: () => null, sendNotification() {} },
    logger: { log() {}, error() {} },
    stoneList: () => ({ plugin: 'Oathbound_Holdstone.esp', stones: [] }),
    onRankChanged: (characterId) => changed.push(characterId)
  });
  await service.reload();
  await service.createOrganization({ name: 'Whiterun Hold', kind: 'hold', holdId: 'whiterun' });
  await service.createOrganization({ name: 'Falkreath Hold', kind: 'hold', holdId: 'falkreath' });
  await service.createOrganization({ name: 'Companions', kind: 'faction', holdId: 'whiterun' });
  await service.createOrganization({ name: 'Elders', kind: 'council' });
});
afterEach(() => { delete global.mp; });

const player = { actorId: 0x14, characterId: 7, isStaff: false };

test('joining a hold stone makes the player its lowest rank', async () => {
  const r = await service.joinStone(player, 'whiterun_hold');
  assert.equal(r.ok, true);
  assert.match(r.message, /Citizen of Whiterun Hold/);
  const rank = t.stone_ranks.find((rk) => rk.id === t.stone_members[0].rank_id);
  assert.equal(rank.rank_key, 'citizen');
  assert.deepEqual(changed, [7]);
});

test('joining twice is refused', async () => {
  await service.joinStone(player, 'whiterun_hold');
  const r = await service.joinStone(player, 'whiterun_hold');
  assert.equal(r.ok, false);
  assert.equal(t.stone_members.length, 1);
});

test('a player sworn to one hold must leave it before joining another; a faction is separate', async () => {
  await service.joinStone(player, 'whiterun_hold');
  const other = await service.joinStone(player, 'falkreath_hold');
  assert.equal(other.ok, false);
  assert.match(other.message, /sworn to Whiterun Hold/);
  const faction = await service.joinStone(player, 'companions');
  assert.equal(faction.ok, true);
  assert.match(faction.message, /Recruit of Companions/);
});

test('a council stone takes no members at the stone', async () => {
  const r = await service.joinStone(player, 'elders');
  assert.equal(r.ok, false);
  assert.equal(t.stone_members.length, 0);
});

test('a player can have a hold, a faction and a clan at once, but not two clans', async () => {
  await service.createOrganization({ name: 'Clan Battle-Born', kind: 'clan', holdId: 'whiterun' });
  await service.createOrganization({ name: 'Clan Gray-Mane', kind: 'clan', holdId: 'whiterun' });
  assert.equal((await service.joinStone(player, 'whiterun_hold')).ok, true);
  assert.equal((await service.joinStone(player, 'companions')).ok, true);
  const clan = await service.joinStone(player, 'clan_battle_born');
  assert.match(clan.message, /Kin of Clan Battle-Born/);
  const second = await service.joinStone(player, 'clan_gray_mane');
  assert.equal(second.ok, false);
  assert.match(second.message, /sworn to Clan Battle-Born as your clan/);
  assert.equal(t.stone_members.length, 3);
});
