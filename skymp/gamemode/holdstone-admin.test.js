/**
 * holdstone-admin.test.js — the Holdstones tab of the F8 panel, against a
 * fake holdstone-service, database and world.
 *
 * Run: node --test holdstone-admin.test.js
 */

'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const parcelLocks = require('./core/parcel-locks');
const rankKits = require('./core/rank-kits');
const { createHoldstoneAdmin } = require('./holdstone-admin');

let index;
let rows;
let calls;
let world;

function buildIndex() {
  return parcelLocks.buildIndex({
    holds: [{ id: 'whiterun', name: 'Whiterun Hold' }],
    orgs: [{ id: 'whiterun', name: 'Whiterun', kind: 'hold', hold_id: 'whiterun', parent_id: null, base_id: '801:Oathbound_Holdstone.esp' }],
    ranks: [
      { id: 1, org_id: 'whiterun', rank_key: 'citizen', name: 'Citizen', position: 10, is_leader: 0 },
      { id: 2, org_id: 'whiterun', rank_key: 'jarl', name: 'Jarl', position: 90, is_leader: 1 }
    ],
    members: [{ org_id: 'whiterun', character_id: 7, rank_id: 2 }],
    parcels: [], objects: [], keyholders: [], advisors: [{ character_id: 8, org_id: 'whiterun' }]
  }, () => null, { keyDesc: () => null });
}

function setup() {
  index = buildIndex();
  rows = [];
  calls = [];
  world = new Map();
  rankKits.setPerkOverrides([]);
  return createHoldstoneAdmin({
    holdstones: {
      getIndex: () => index,
      characterNames: async (ids) => new Map(ids.map((id) => [id, { name: `Person ${id}`, number: id + 100 }])),
      characterByNumber: async (n) => (Number(n) === 107 ? { id: 7, name: 'Person 7', number: 107 } : null),
      addRank: async (...args) => { calls.push(['addRank', ...args]); return { ok: true, message: 'rank saved' }; },
      setMemberRank: async (...args) => { calls.push(['setMemberRank', args[1], args[2].id, args[3]]); return { ok: true, message: 'member saved' }; },
      setAdvisor: async (acc, ch, orgId) => { calls.push(['setAdvisor', ch.id, orgId]); return { ok: true, message: 'advisor saved' }; },
      refreshRankEffects: (orgId) => calls.push(['refresh', orgId]),
      genericStoneDesc: () => '800:Oathbound_Holdstone.esp',
      bindStone: (formId, orgId) => calls.push(['bind', formId, orgId]),
      reload: async () => {
        const perkRows = rows.filter((r) => r.table === 'perks');
        rankKits.setPerkOverrides(perkRows.map((r) => ({ orgId: r.org, rankKey: r.rank, perks: JSON.parse(r.perks) })));
      }
    },
    db: {
      query: async (sql, p) => {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.startsWith('SELECT form_id, org_id, cell_desc, pos_x, pos_y, pos_z, angle_z, source FROM stone_placements')) {
          return rows.filter((r) => r.table === 'placements');
        }
        if (s.startsWith('SELECT form_id, org_id, cell_desc, pos_x, pos_y, pos_z, source FROM stone_placements WHERE')) {
          return rows.filter((r) => r.table === 'placements' && r.form_id === p[0]);
        }
        if (s.startsWith('INSERT INTO stone_placements')) {
          rows.push({ table: 'placements', form_id: p[0], org_id: p[1], cell_desc: p[2], pos_x: p[3], pos_y: p[4], pos_z: p[5], angle_z: p[6], source: 'panel' });
          return {};
        }
        if (s.startsWith('DELETE FROM stone_placements')) { rows = rows.filter((r) => !(r.table === 'placements' && r.form_id === p[0])); return {}; }
        if (s.startsWith('INSERT INTO stone_rank_perks')) {
          rows = rows.filter((r) => !(r.table === 'perks' && r.org === p[0] && r.rank === p[1]));
          rows.push({ table: 'perks', org: p[0], rank: p[1], perks: p[2] });
          return {};
        }
        throw new Error(`unexpected SQL: ${s}`);
      }
    },
    mpApi: () => ({
      get: (id, prop) => (prop === 'locationalData' ? { pos: [1000, 2000, 300], rot: [0, 0, 90], cellOrWorldDesc: '3c:Skyrim.esm' } : undefined),
      getIdFromDesc: (desc) => (desc.startsWith('ff') ? parseInt(desc.split(':')[0], 16) : parseInt(desc.split(':')[0], 16) + 0x05000000),
      getDescFromId: (id) => (id >= 0xff000000 ? `${(id >>> 0).toString(16)}:Skyrim.esm` : `${(id - 0x05000000).toString(16)}:Oathbound_Holdstone.esp`),
      // Like SkyMP: only actors move with 'locationalData'.
      callPapyrusFunction: (kind, cls, fn, self, args) => {
        if (fn === 'PlaceAtMe') {
          const at = self.desc === 'ff000001:Skyrim.esm' ? { pos: [1000, 2000, 300], cellOrWorldDesc: '3c:Skyrim.esm' } : null;
          world.set(0xff000100, { baseId: parseInt(args[0].desc, 16) + 0x05000000, ...at });
          return { type: 'form', desc: 'ff000100:Skyrim.esm' };
        }
        const id = parseInt(self.desc, 16);
        if (fn === 'SetPosition') world.set(id, { ...world.get(id), pos: args });
        if (fn === 'SetAngle') world.set(id, { ...world.get(id), angle: args });
      },
      set: (id, prop, value) => {
        if (prop === 'locationalData' && id !== 0xff000001) throw new Error("mp.set can only change 'locationalData' for actors, not for refrs");
        world.set(id, { ...(world.get(id) || {}), [prop]: value });
      }
    }),
    knownPerks: () => ['ShieldWall20', 'PowerBashPerk']
  });
}

let admin;
beforeEach(() => { admin = setup(); });

test('snapshot: ranks highest first data, members with names, the Advisor', async () => {
  const snap = await admin.snapshot();
  const org = snap.orgs[0];
  assert.equal(org.name, 'Whiterun');
  assert.deepEqual(org.ranks.map((r) => r.key), ['citizen', 'jarl']);
  assert.deepEqual(org.members, [{ characterId: 7, name: 'Person 7', number: 107, rankKey: 'jarl' }]);
  assert.deepEqual(org.advisor, { characterId: 8, name: 'Person 8', number: 108 });
  assert.deepEqual(snap.perks, ['ShieldWall20', 'PowerBashPerk']);
});

test('placing a stone puts it in front of you and records where', async () => {
  const r = await admin.place(0xff000001, 'whiterun', 5);
  assert.equal(r.ok, true);
  const placed = world.get(0xff000100);
  assert.equal(placed.baseId, 0x801 + 0x05000000);
  assert.equal(placed.cellOrWorldDesc, '3c:Skyrim.esm');
  assert.equal(Math.round(placed.pos[0]), 1150);
  assert.deepEqual(placed.angle, [0, 0, 270]);
  const snap = await admin.snapshot();
  assert.equal(snap.orgs[0].placements.length, 1);
  assert.equal(snap.orgs[0].placements[0].source, 'panel');
  const removed = await admin.removePlacement(0xff000100);
  assert.equal(removed.ok, true);
  assert.equal(world.get(0xff000100).isDisabled, true);
});

test('stones placed in the Creation Kit cannot be removed from the panel', async () => {
  rows.push({ table: 'placements', form_id: 0x1234, org_id: 'whiterun', cell_desc: '3c:Skyrim.esm', pos_x: 0, pos_y: 0, pos_z: 0, angle_z: 0, source: 'world' });
  const r = await admin.removePlacement(0x1234);
  assert.equal(r.ok, false);
  assert.match(r.message, /Creation Kit/);
});

test('renaming keeps the position and leader flag', async () => {
  await admin.renameRank('whiterun', 'jarl', 'High King');
  assert.deepEqual(calls[0], ['addRank', 'whiterun', 'jarl', 90, true, 'High King']);
});

test('rank perks: only perks the server knows; members get them right away', async () => {
  assert.equal((await admin.setPerks('whiterun', 'citizen', ['NotAPerk'])).ok, false);
  const r = await admin.setPerks('whiterun', 'citizen', ['ShieldWall20']);
  assert.equal(r.ok, true);
  assert.deepEqual(rankKits.rankPerks('whiterun', 'citizen'), ['ShieldWall20']);
  assert.deepEqual(calls.at(-1), ['refresh', 'whiterun']);
});

test('members by #number, and the Advisor', async () => {
  assert.equal((await admin.setMember({ isStaff: true }, 'whiterun', { number: '#107' }, 'citizen')).ok, true);
  assert.deepEqual(calls.at(-1), ['setMemberRank', 'whiterun', 7, 'citizen']);
  assert.equal((await admin.setMember({ isStaff: true }, 'whiterun', { number: '999' }, 'citizen')).ok, false);
  assert.equal((await admin.setAdvisor(1, 'whiterun', '107')).ok, true);
  assert.deepEqual(calls.at(-1), ['setAdvisor', 7, 'whiterun']);
  assert.equal((await admin.setAdvisor(1, 'whiterun', null)).ok, true);
  assert.deepEqual(calls.at(-1), ['setAdvisor', 8, null]);
});

test('an organization with no activator of its own gets the generic stone, tied to it', async () => {
  index.orgs.get('whiterun').baseId = null;
  const r = await admin.place(0xff000001, 'whiterun', 5);
  assert.equal(r.ok, true);
  assert.equal(world.get(0xff000100).baseId, 0x800 + 0x05000000);
  assert.deepEqual(calls.find((c) => c[0] === 'bind'), ['bind', 0xff000100, 'whiterun']);
  await admin.removePlacement(0xff000100);
  assert.deepEqual(calls.filter((c) => c[0] === 'bind').pop(), ['bind', 0xff000100, null]);
});
