'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { angleOf, resultOf } = require('./lockpicking-panel');

test('the pick goes from left over the top to right', () => {
  assert.deepEqual([-1, 0, 0.5, 1, 2].map(angleOf), [-90, -90, 0, 90, 90]);
});

test('each step of the lock reads differently', () => {
  const texts = [0, 0.25, 0.5, 0.75].map((turn) => resultOf({ turn }).text);
  assert.equal(new Set(texts).size, 4);
  assert.match(resultOf({ turn: 0.75, broke: true }).text, /breaks/);
});
