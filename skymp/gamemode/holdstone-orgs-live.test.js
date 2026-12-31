/**
 * holdstone-orgs-live.test.js — organizations created and renamed from the
 * F8 panel without a restart, and generic stones tied to them.
 *
 * Run: node --test holdstone-orgs-live.test.js
 */

'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const service = require('./holdstone-service');

let t;

function createDb() {
  t = {
    holds: [{ id: 'winterhold', name: 'Winterhold' }],
    stone_orgs: [{ id: 'college_of_winterhold', name: 'College of Winterhold', kind: 'faction', hold_id: 'winterhold', parent_id: null, base_id: '805:Oathbound_Holdstone.esp', name_from_staff: 0 }],
    stone_ranks: [],
    stone_placements: []
  };
  let nextRank = 1;
  return {
    query: async (raw, p = []) => {
      const s = raw.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SELECT id, name FROM holds')) return t.holds;
      if (s.startsWith('SELECT id, name, kind, hold_id, parent_id, base_id FROM stone_orgs')) return t.stone_orgs;
      if (s.startsWith('SELECT id, org_id, rank_key, name, position, is_leader FROM stone_ranks')) return t.stone_ranks;
      if (s.startsWith("SELECT form_id, org_id FROM stone_placements WHERE source = 'panel'")) return t.stone_placements;
      if (/^SELECT .* FROM (stone_members|parcels|parcel_objects|parcel_keyholders|parcel_rooms|parcel_room_guests|stone_rank_perks)/.test(s)) return [];
      if (s.startsWith('INSERT INTO stone_orgs')) {
        t.stone_orgs.push({ id: p[0], name: p[1], kind: p[2], hold_id: p[3], parent_id: p[4], base_id: null, name_from_staff: 0 });
        return {};
      }
      if (s.startsWith('UPDATE stone_orgs SET name_from_staff = 1')) { t.stone_orgs.find((o) => o.id === p[0]).name_from_staff = 1; return {}; }
      if (s.startsWith('UPDATE stone_orgs SET name = ?, name_from_staff = 1')) {
        Object.assign(t.stone_orgs.find((o) => o.id === p[1]), { name: p[0], name_from_staff: 1 });
        return {};
      }
      if (s.startsWith('UPDATE stone_orgs SET ladder_version')) return {};
      if (s.startsWith('INSERT IGNORE INTO stone_ranks')) {
        t.stone_ranks.push({ id: nextRank++, org_id: p[0], rank_key: p[1], name: p[2], position: p[3], is_leader: p[4] });
        return {};
      }
      throw new Error(`fake db: unhandled SQL: ${s}`);
    }
  };
}

beforeEach(() => {
  global.mp = {
    getIdFromDesc: (desc) => parseInt(desc.split(':')[0], 16),
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    get: (id, prop) => (prop === 'baseDesc' ? (id === 0xff000200 ? '800:Oathbound_Holdstone.esp' : undefined) : undefined)
  };
  service._resetForTest();
  service.configure({
    db: createDb(),
    commands: { getActiveCharacterData: () => null, sendNotification() {} },
    logger: { log() {}, error() {} },
    stoneList: () => ({ plugin: 'Oathbound_Holdstone.esp', stones: [] })
  });
});
afterEach(() => { delete global.mp; });

test('an organization created in the panel exists at once, with the ladder of its kind', async () => {
  await service.reload();
  const r = await service.createOrganization({ name: 'Bromjunaar Arcanum', kind: 'faction', holdId: 'winterhold', parentId: 'college_of_winterhold' });
  assert.equal(r.ok, true);
  assert.equal(r.id, 'bromjunaar_arcanum');
  const org = service.getIndex().orgs.get('bromjunaar_arcanum');
  assert.equal(org.name, 'Bromjunaar Arcanum');
  assert.equal(org.parentId, 'college_of_winterhold');
  assert.ok(t.stone_ranks.filter((rk) => rk.org_id === 'bromjunaar_arcanum').length > 0);
  assert.equal(t.stone_orgs.find((o) => o.id === 'bromjunaar_arcanum').name_from_staff, 1);
});

test('names already taken are refused', async () => {
  await service.reload();
  const r = await service.createOrganization({ name: 'college of winterhold', kind: 'faction' });
  assert.equal(r.ok, false);
});

test('a rename takes effect at once and is marked as staff-given', async () => {
  await service.reload();
  const r = await service.renameOrganization('college_of_winterhold', 'College of Bromjunaar');
  assert.equal(r.ok, true);
  assert.equal(service.getIndex().orgs.get('college_of_winterhold').name, 'College of Bromjunaar');
  assert.equal(t.stone_orgs[0].name_from_staff, 1);
});

test('a generic stone belongs to the organization it was placed for, also after a reload', async () => {
  await service.reload();
  await service.createOrganization({ name: 'Bromjunaar Arcanum', kind: 'faction' });
  assert.equal(service.orgOfStoneRef(0xff000200), null);
  service.bindStone(0xff000200, 'bromjunaar_arcanum');
  assert.equal(service.orgOfStoneRef(0xff000200), 'bromjunaar_arcanum');
  t.stone_placements.push({ form_id: 0xff000200, org_id: 'bromjunaar_arcanum' });
  service._resetForTest();
  service.configure({ db: { query: createDbKeeping() }, commands: { getActiveCharacterData: () => null, sendNotification() {} }, logger: { log() {}, error() {} }, stoneList: () => ({ plugin: 'Oathbound_Holdstone.esp', stones: [] }) });
  await service.reload();
  assert.equal(service.orgOfStoneRef(0xff000200), 'bromjunaar_arcanum');
  assert.equal(service.genericStoneDesc(), '800:Oathbound_Holdstone.esp');
});

/** The same tables, read again as after a restart. */
function createDbKeeping() {
  const kept = t;
  const fresh = createDb();
  t = kept;
  return (raw, p) => {
    const s = raw.replace(/\s+/g, ' ').trim();
    if (s.startsWith('SELECT id, name, kind, hold_id, parent_id, base_id FROM stone_orgs')) return Promise.resolve(t.stone_orgs);
    if (s.startsWith('SELECT id, org_id, rank_key, name, position, is_leader FROM stone_ranks')) return Promise.resolve(t.stone_ranks);
    if (s.startsWith("SELECT form_id, org_id FROM stone_placements WHERE source = 'panel'")) return Promise.resolve(t.stone_placements);
    return fresh.query(raw, p);
  };
}
