'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const poison = require('./poison-service');

const PLAYER = 0xff000001;
const BOW = 0x139ad;
const VENOM = 0xe41b8;
const HEALING = 0x3eadd;
const enit = (flags) => { const b = Buffer.alloc(20); b.writeUInt32LE(flags, 4); return [{ type: 'ENIT', data: b }]; };
const RECORDS = { [BOW]: { type: 'WEAP', fields: [] }, [VENOM]: { type: 'ALCH', fields: enit(0x20000) }, [HEALING]: { type: 'ALCH', fields: enit(0) } };

function setup(t, entries) {
  let inventory = { entries };
  const mp = {
    get: () => inventory,
    set: (_id, _name, value) => { inventory = value; },
    lookupEspmRecordById: (id) => ({ record: RECORDS[id] })
  };
  poison.initialize({ mp: () => mp, commands: { getActiveCharacterData: (id) => (id === PLAYER ? { characterId: 1 } : null) } });
  t.after(() => poison.shutdown());
  return { mp, report: (r) => mp._obPoison(PLAYER, r), entries: () => inventory.entries };
}

test('the poison goes on one bow and one bottle is gone', (t) => {
  const w = setup(t, [{ baseId: BOW, count: 2, health: 1.1 }, { baseId: VENOM, count: 3 }]);
  w.report({ weapon: BOW, poison: VENOM, doses: 1, health: 1.1 });
  assert.deepEqual(w.entries(), [
    { baseId: BOW, count: 1, health: 1.1 }, { baseId: VENOM, count: 2 },
    { baseId: BOW, count: 1, health: 1.1, poisonId: VENOM, poisonCount: 1 }
  ]);
});

test('the last bottle, and no more than two doses', (t) => {
  const w = setup(t, [{ baseId: BOW, count: 1 }, { baseId: VENOM, count: 1 }]);
  w.report({ weapon: BOW, poison: VENOM, doses: 500 });
  assert.deepEqual(w.entries(), [{ baseId: BOW, count: 1, poisonId: VENOM, poisonCount: 2 }]);
});

test('nothing changes without the bottle, with a potion that is no poison, or on a weapon poisoned already', (t) => {
  for (const [entries, id] of [
    [[{ baseId: BOW, count: 1 }], VENOM],
    [[{ baseId: BOW, count: 1 }, { baseId: HEALING, count: 1 }], HEALING],
    [[{ baseId: BOW, count: 1, poisonId: VENOM, poisonCount: 1 }, { baseId: VENOM, count: 1 }], VENOM],
    [[{ baseId: VENOM, count: 1 }], VENOM]
  ]) {
    const w = setup(t, entries);
    w.report({ weapon: BOW, poison: id, doses: 1 });
    assert.deepEqual(w.entries(), entries);
  }
});
