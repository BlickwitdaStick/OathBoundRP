'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const rules = require('./mining-rules');
const { canMine } = require('./skills');

test('clean hits give a whole piece, plain ones half, misses nothing', () => {
  const all = (g) => Array(rules.SWINGS).fill(g);
  assert.equal(rules.piecesFor(all('clean')), 5);
  assert.equal(rules.piecesFor(all('split')), 3);
  assert.equal(rules.piecesFor(all('miss')), 0);
  assert.equal(rules.piecesFor(['split', 'miss', 'miss', 'miss', 'miss']), 1);
  assert.equal(rules.piecesFor([]), 0);
});

test('vein sizes: single gems, ore veins, quarries', () => {
  assert.deepEqual([1, 3, 6, 1000].map(rules.veinHolds), [1, 9, 18, 60]);
});

test('better miners get better gems out of a geode', () => {
  const list = [{ level: 1, id: 1 }, { level: 16, id: 2 }, { level: 30, id: 3 }];
  assert.equal(rules.pickGem(list, 1, () => 0.999).id, 1);
  assert.equal(rules.pickGem(list, 99, () => 0.999).id, 3);
  assert.equal(rules.pickGem([{ level: 8, id: 4 }], 0, () => 0).id, 4);
  assert.equal(rules.pickGem([], 50), null);
});

test('each ore has its Prospecting tier', () => {
  const need = (ore) => canMine(ore, 0).requiredLevel;
  for (const o of ['iron', 'copper', 'tin', 'clay', 'stone', 'salt']) assert.equal(need(o), 1, o);
  assert.equal(need('corundum'), 20);
  for (const o of ['silver', 'gold', 'moonstone', 'gem', 'geode', 'chitin']) assert.equal(need(o), 40, o);
  for (const o of ['quicksilver', 'orichalcum', 'heartstone', 'diamond']) assert.equal(need(o), 60, o);
  for (const o of ['malachite', 'stalhrim', 'ebony']) assert.equal(need(o), 80, o);
});
