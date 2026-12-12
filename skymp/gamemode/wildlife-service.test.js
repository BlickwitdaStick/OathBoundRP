/**
 * wildlife-service.test.js — kills, presence, respawn delays and storage
 * against a fake world and database.
 *
 * Run: node --test wildlife-service.test.js
 */

'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const wildlife = require('./wildlife-service');
const respawn = require('./core/npc-respawn-delay');

const PLAYER = 0xff000010;
const DEER = 0x0001a001;
const WOLF = 0x0001a002;
const BANDIT = 0x0001a003;
const DRAUGR = 0x0001a004;
const RACES = { 0x100: 'DeerRace', 0x200: 'WolfRace', 0x300: 'DraugrRace' };

let now;
let stored;
let positions;

function setup() {
  now = 1_800_000_000_000;
  stored = [];
  positions = new Map([
    [DEER, { pos: [1000, 1000, 0], cellOrWorldDesc: '3c:Skyrim.esm' }],
    [WOLF, { pos: [2000, 1500, 0], cellOrWorldDesc: '3c:Skyrim.esm' }],
    [BANDIT, { pos: [0, 0, 0], cellOrWorldDesc: '1f2:Skyrim.esm' }],
    [DRAUGR, { pos: [0, 0, 0], cellOrWorldDesc: '1f2:Skyrim.esm' }],
    [PLAYER, { pos: [1500, 1500, 0], cellOrWorldDesc: '3c:Skyrim.esm' }]
  ]);
  wildlife._resetForTest();
  wildlife.configure({
    now: () => now,
    logger: { log() {}, error() {} },
    classifyActor: (id) => ({
      [DEER]: { verdict: 'creature', race: 0x100 },
      [WOLF]: { verdict: 'creature', race: 0x200 },
      [DRAUGR]: { verdict: 'creature', race: 0x300 },
      [BANDIT]: { verdict: 'hostile', race: 0x13746 }
    })[id] || null,
    mp: {
      get: (id, prop) => (prop === 'onlinePlayers' ? [PLAYER] : prop === 'locationalData' ? positions.get(id) : undefined),
      getIdFromDesc: (desc) => parseInt(desc.split(':')[0], 16),
      lookupEspmRecordById: (id) => {
        if (RACES[id]) return { record: { type: 'RACE', editorId: RACES[id] } };
        if (id === 0x3c) return { record: { type: 'WRLD', editorId: 'Tamriel' } };
        if (id === 0x1f2) return { record: { type: 'CELL', editorId: 'BleakFallsBarrow01' } };
        return null;
      }
    },
    db: {
      query: async (sql, params) => {
        if (sql.startsWith('SELECT')) return stored;
        if (sql.startsWith('DELETE')) { stored = []; return {}; }
        if (sql.startsWith('INSERT')) {
          for (let i = 0; i < params.length; i += 9) {
            const [zone_key, kind, value, at, world, gx, gy, label, pos] = params.slice(i, i + 9);
            stored.push({ zone_key, kind, value, at, world, gx, gy, label, pos });
          }
          return {};
        }
        throw new Error(sql);
      }
    }
  });
}

beforeEach(setup);

test('only player kills count; over-hunted deer stay away longer', () => {
  for (let i = 0; i < 8; i += 1) wildlife.onNpcDeath(DEER, 0x14);
  assert.equal(wildlife.snapshot().zones.length, 0, 'NPC kills are nature, not hunting');
  for (let i = 0; i < 8; i += 1) wildlife.onNpcDeath(DEER, PLAYER);
  assert.equal(wildlife.adjustRespawn(DEER, PLAYER, 3600), Math.round(3600 * 3));
  const zone = wildlife.snapshot().zones[0];
  assert.equal(zone.label, 'Tamriel 0, 0');
  assert.equal(zone.status.prey, 'hunted out');
});

test('normal respawn until a spot is cleared twice within 12 hours, then 3x for 12 hours', () => {
  assert.equal(wildlife.adjustRespawn(DEER, PLAYER, 1000), 1000, 'first clear: normal');
  now += 13 * 3600 * 1000;
  assert.equal(wildlife.adjustRespawn(DEER, PLAYER, 1000), 1000, 'killed again after more than 12 h: normal');
  now += 6 * 3600 * 1000;
  assert.equal(wildlife.adjustRespawn(DEER, PLAYER, 1000), 3000, 'cleared twice within 12 h: over-hunted');
  assert.equal(wildlife.adjustRespawn(WOLF, 0x14, 1000), 3000, 'the whole zone waits longer');
  now += 12 * 3600 * 1000 + 1;
  assert.equal(wildlife.adjustRespawn(WOLF, 0x14, 1000), 1000, 'back to normal 12 h later');
});

test('bandits count per dungeon cell; draugr are not wildlife', () => {
  for (let i = 0; i < 5; i += 1) wildlife.onNpcDeath(BANDIT, PLAYER);
  assert.equal(wildlife.adjustRespawn(DRAUGR, PLAYER, 1000), 1000);
  const zone = wildlife.snapshot().zones.find((z) => z.key === 'cell:1f2:Skyrim.esm');
  assert.equal(zone.label, 'BleakFallsBarrow01');
  assert.equal(zone.kinds.outlaw, 5);
});

test('the respawn delay hook uses the adjustment', () => {
  const subs = new Map();
  const set = [];
  respawn.start({ mpApi: { set: (...a) => set.push(a) }, events: { subscribe: (n, fn) => subs.set(n, fn) }, logger: { log() {}, error() {} }, env: { NPC_RESPAWN_HOURS: '1' } });
  respawn.setAdjuster(wildlife.adjustRespawn);
  for (let i = 0; i < 8; i += 1) wildlife.onNpcDeath(DEER, PLAYER);
  subs.get('npc-respawn-delay')(DEER, PLAYER);
  assert.deepEqual(set.at(-1), [DEER, 'spawnDelay', 3600 * 3]);
  respawn.setAdjuster(null);
});

test('presence, storage and reset', async () => {
  for (let i = 0; i < 60 * 8; i += 1) wildlife.presenceTick();
  assert.equal(wildlife.adjustRespawn(WOLF, 0x14, 1000), 1000, 'players around do not change the respawn');
  for (let i = 0; i < 3; i += 1) wildlife.onNpcDeath(DEER, PLAYER);
  assert.equal(await wildlife.save(), true);
  assert.ok(stored.some((r) => r.kind === 'players') && stored.some((r) => r.kind === 'prey'));
  const key = wildlife.snapshot().zones[0].key;
  assert.deepEqual(wildlife.zoneLocation(key).cellOrWorldDesc, '3c:Skyrim.esm');
  wildlife._resetForTest();
  setup();
  stored = [{ zone_key: key, kind: 'prey', value: 9, at: now, world: '3c:Skyrim.esm', gx: 0, gy: 0, label: 'x', pos: '1,2,3' }];
  await wildlife.load();
  assert.equal(wildlife.snapshot().zones[0].kinds.prey, 9);
  assert.equal(wildlife.resetZone(key).ok, true);
  assert.equal(wildlife.snapshot().zones.length, 0);
});
