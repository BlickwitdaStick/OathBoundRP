'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('./map-markers-service');

const ACTOR = 0xff000005;

function setup() {
  service._resetForTest();
  const rows = [{ character_id: 7, marker_desc: '1c3a6:Skyrim.esm' }];
  const sets = [];
  const characters = new Map([[ACTOR, { characterId: 7 }]]);
  const descs = new Map([[0x1c3a6, '1c3a6:Skyrim.esm'], [0x16a1b, '16a1b:Skyrim.esm']]);
  const db = {
    async query(sql, params) {
      if (/^SELECT marker_desc/.test(sql)) return rows.filter((r) => r.character_id === params[0]);
      if (/^INSERT IGNORE INTO character_map_markers/.test(sql)) { rows.push({ character_id: params[0], marker_desc: params[1] }); return { affectedRows: 1 }; }
      throw new Error('unexpected sql ' + sql);
    }
  };
  const mpApi = {
    set: (actorId, prop, value) => sets.push({ actorId, prop, value }),
    getDescFromId: (id) => descs.get(id) || null,
    getIdFromDesc: (desc) => { for (const [id, d] of descs) if (d === desc) return id; return 0; }
  };
  service.configure({
    db,
    mp: () => mpApi,
    commands: { getActiveCharacterData: (a) => characters.get(a) || null, listActiveActorIds: () => [...characters.keys()] },
    logger: { log() {}, error() {} }
  });
  return { rows, sets, characters };
}

test('login sends the saved markers once per character', async () => {
  const t = setup();
  await service.sweepLogins();
  assert.equal(t.sets.length, 1);
  assert.equal(t.sets[0].prop, service.PROPERTY);
  assert.deepEqual(t.sets[0].value.ids, [0x1c3a6]);
  await service.sweepLogins();
  assert.equal(t.sets.length, 1, 'not sent again for the same character');
  t.characters.set(ACTOR, { characterId: 8 });
  await service.sweepLogins();
  assert.equal(t.sets.length, 2, 'sent again after a character switch');
  assert.deepEqual(t.sets[1].value.ids, []);
});

test('a discovered marker is saved once and the list is sent again', async () => {
  const t = setup();
  assert.equal(await service.onDiscovered(ACTOR, 0x16a1b), true);
  assert.ok(t.rows.some((r) => r.character_id === 7 && r.marker_desc === '16a1b:Skyrim.esm'));
  assert.deepEqual(t.sets.at(-1).value.ids.sort(), [0x16a1b, 0x1c3a6].sort());
  assert.equal(await service.onDiscovered(ACTOR, 0x16a1b), false, 'already known');
  assert.equal(await service.onDiscovered(ACTOR, 0xff000123), false, 'runtime forms are not markers');
  assert.equal(await service.onDiscovered(ACTOR, 0x99999), false, 'unknown form');
  assert.equal(await service.onDiscovered(0xff000999, 0x16a1b), false, 'no active character');
});

test('client snippets compile', () => {
  // eslint-disable-next-line no-new-func
  assert.doesNotThrow(() => new Function('ctx', service.SOURCE_SNIPPET));
  // eslint-disable-next-line no-new-func
  assert.doesNotThrow(() => new Function('ctx', service.UPDATE_OWNER_SNIPPET));
});

test('every map marker in the plugins goes to the client with the saved ones', async () => {
  service._resetForTest();
  const sets = [];
  const mpApi = {
    set: (actorId, prop, value) => sets.push({ actorId, prop, value }),
    getIdFromDesc: () => 0x1c3a6,
    makeProperty() {},
    makeEventSource() {}
  };
  service.initialize({
    db: { query: async () => [{ marker_desc: '1c3a6:Skyrim.esm' }] },
    mp: () => mpApi,
    findMarkers: async () => [0x1c3a6, 0x16a1b],
    commands: { getActiveCharacterData: () => ({ characterId: 7 }), listActiveActorIds: () => [ACTOR] },
    logger: { log() {}, error() {} }
  });
  await new Promise((r) => setImmediate(r));
  await service.sweepLogins();
  service.shutdown();
  const sent = sets.at(-1).value;
  assert.deepEqual(sent.all, [0x1c3a6, 0x16a1b]);
  assert.deepEqual(sent.ids, [0x1c3a6]);
});
