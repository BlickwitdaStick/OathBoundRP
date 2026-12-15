'use strict';

const test = require('node:test');
const assert = require('node:assert');
const raceForms = require('./race-form-service');

const NORD = 0x13746;
const WILDSHAPE = 0x0a000d62;
const IMPERIAL = 0x13744;

function setup() {
  raceForms._resetForTest();
  const sets = [];
  const fakeMp = {
    get: (id, prop) => (prop === 'appearance' ? { raceId: NORD } : null),
    set: (id, prop, value) => sets.push([id, prop, value]),
    makeProperty: () => {},
    makeEventSource: () => {}
  };
  const races = new Map([
    [NORD, { baseId: NORD, type: 'RACE', playable: true }],
    [IMPERIAL, { baseId: IMPERIAL, type: 'RACE', playable: true }],
    [WILDSHAPE, { baseId: WILDSHAPE, type: 'RACE', playable: false }]
  ]);
  const index = { get: async () => ({}), findById: async (id) => races.get(id) || null };
  raceForms.initialize({ mp: () => fakeMp, index, logger: { log() {}, error() {} } });
  return { sets, fakeMp };
}

test('a shape race goes to the copies others see', async () => {
  const { sets } = setup();
  await raceForms.handleReport(0xff000001, WILDSHAPE);
  assert.deepStrictEqual(sets, [[0xff000001, raceForms.PROPERTY, WILDSHAPE]]);
});

test('back to their own race clears it, once', async () => {
  const { sets } = setup();
  await raceForms.handleReport(0xff000001, WILDSHAPE);
  await raceForms.handleReport(0xff000001, NORD);
  await raceForms.handleReport(0xff000001, NORD);
  assert.deepStrictEqual(sets.map((s) => s[2]), [WILDSHAPE, 0]);
});

test('a playable race is never passed on', async () => {
  const { sets } = setup();
  await raceForms.handleReport(0xff000001, IMPERIAL);
  assert.deepStrictEqual(sets, []);
});

test('an unknown race is ignored', async () => {
  const { sets } = setup();
  await raceForms.handleReport(0xff000001, 0x0bad);
  assert.deepStrictEqual(sets, []);
});

test('the same shape is not sent twice', async () => {
  const { sets } = setup();
  await raceForms.handleReport(0xff000001, WILDSHAPE);
  await raceForms.handleReport(0xff000001, WILDSHAPE);
  assert.strictEqual(sets.length, 1);
});
