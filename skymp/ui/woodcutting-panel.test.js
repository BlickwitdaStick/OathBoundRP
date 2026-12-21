'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { markerAt, gradeOf } = require('./woodcutting-panel');
const rules = require('../gamemode/core/woodcutting-rules');

test('the marker runs across the bar and back once per period', () => {
  assert.equal(markerAt(0, 1000), 0);
  assert.equal(markerAt(500, 1000), 1);
  assert.equal(markerAt(750, 1000), 0.5);
  assert.equal(markerAt(1000, 1000), 0);
});

test('the page grades a strike like the server does', () => {
  for (const swing of rules.makeSwings(40, () => 0.37)) {
    for (let p = 0; p <= 1; p += 0.01) assert.equal(gradeOf(swing, p), rules.grade(swing, p));
  }
});
