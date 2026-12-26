'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const kinds = require('./tamed-species');

test('an animal is known by its race, whatever the zeros and capitals of the desc', () => {
  assert.equal(kinds.speciesOf('0004E785:Skyrim.esm', '23a90:Skyrim.esm'), 'cow');
  assert.equal(kinds.speciesOf('68f188:skyrim immersive creatures special edition.esp', 'x:y'), 'rhino');
  assert.equal(kinds.speciesOf('13746:Skyrim.esm', 'x:y'), null);
});

test('dead and summoned animals are never tamed', () => {
  assert.equal(kinds.speciesOf('4e785:Skyrim.esm', '1602c:Dawnguard.esm'), null);
  assert.equal(kinds.speciesOf('131fd:Skyrim.esm', '9ccd7:Skyrim.esm'), null);
});

test('cows and rhinos get the body that carries a rider, painted cows their own', () => {
  assert.equal(kinds.bodyOf('cow', '23a90:Skyrim.esm'), 'f802:Oathbound_Misc.esp');
  assert.equal(kinds.bodyOf('cow', '000c39f1:Skyrim.esm'), 'f805:Oathbound_Misc.esp');
  assert.equal(kinds.bodyOf('rhino', 'x'), 'f808:Oathbound_Misc.esp');
  assert.equal(kinds.bodyOf('horse', 'x'), null);
});

test('the bodies are the ones tools/taming writes', () => {
  const { MOUNTS } = require('../../../tools/taming/build-mounts');
  const made = new Set(MOUNTS.map((m) => `${m.ids[2].toString(16)}:Oathbound_Misc.esp`));
  for (const s of Object.values(kinds.SPECIES)) for (const b of Object.values(s.body || {})) assert.ok(made.has(b), b);
});

test('the tier decides what can be tamed and how many are kept', () => {
  assert.equal(kinds.tameChance('bear', 79), 0);
  assert.ok(kinds.tameChance('bear', 80) > 0);
  assert.equal(kinds.tameChance('cow', 0), 0);
  assert.deepEqual([0, 1, 20, 40, 60, 80, 100].map(kinds.limitFor), [1, 1, 2, 3, 4, 5, 5]);
});

test('skill, a worn out animal and perks make it easier, never certain', () => {
  const plain = kinds.tameChance('wolf', 40);
  assert.ok(kinds.tameChance('wolf', 55) > plain);
  assert.ok(kinds.tameChance('wolf', 40, 0.2) > plain);
  assert.ok(kinds.tameChance('wolf', 40, 1, 10) > plain);
  assert.ok(kinds.tameChance('chicken', 100, 0, 90) <= 0.95);
});

test('names are letters, 2 to 24 of them', () => {
  assert.equal(kinds.cleanName('  Old   Bess '), 'Old Bess');
  for (const bad of ['', 'a', '<b>x</b>', '123', 'x'.repeat(25), null]) assert.equal(kinds.cleanName(bad), null);
});
