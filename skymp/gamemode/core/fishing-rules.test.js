'use strict';
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const r = require('./fishing-rules');

const c = (id, more = {}) => ({ id, items: [id], fish: true, small: false, rod: 0, once: false, sequence: [1, 2, 0], ...more });
const FISH = [[[c('cs')], [c('cl')]], [[c('us')], [c('ul')]], [[c('rs')], []]];
const JUNK = [[c('jc', { fish: false })], [c('ju', { fish: false })], [c('ring', { fish: false, once: true }), c('jr', { fish: false })]];
const rolls = (...list) => () => list.shift();
const next = (over) => r.nextCatch({ fish: FISH, junk: JUNK, rod: r.RODS.standard, left: 5, hour: 12, ...over });

describe('fishing rules', () => {
  it('fish bite nine times in ten while there are plenty', () => {
    assert.equal(next({ random: rolls(0.89, 0.9, 0.9, 0) }).id, 'cs');
    assert.equal(next({ random: rolls(0.91, 0.9, 0) }).id, 'jc');
  });

  it('nothing but junk once the fish are gone, except for the first fish ever', () => {
    for (const roll of [0, 0.5, 0.99]) assert.equal(next({ left: 0, random: rolls(roll, 0.9, 0) }).fish, false);
    assert.equal(next({ left: 0, firstEver: true, random: rolls(0.9, 0.9, 0) }).fish, true);
  });

  it('dawn and the fishing rods bring better fish', () => {
    assert.equal(next({ random: rolls(0, 0.3, 0.9, 0) }).id, 'cs');
    assert.equal(next({ hour: 7, random: rolls(0, 0.3, 0.9, 0) }).id, 'us');
    assert.equal(next({ rod: r.RODS.alikri, random: rolls(0, 0.3, 0.9, 0) }).id, 'us');
    assert.equal(next({ rod: r.RODS.alikri, random: rolls(0, 0.09, 0.9, 0) }).id, 'rs');
  });

  it("small fish take the Alik'ri rod, large ones the Argonian", () => {
    assert.equal(next({ rod: r.RODS.alikri, random: rolls(0, 0.9, 0.3, 0) }).small, false);
    assert.equal(next({ rod: r.RODS.alikri, random: rolls(0, 0.9, 0.3, 0) }).id, 'cs');
    assert.equal(next({ rod: r.RODS.argonian, random: rolls(0, 0.9, 0.7, 0) }).id, 'cl');
  });

  it('an empty size gives junk, and a one-time catch comes only once', () => {
    assert.equal(next({ random: rolls(0, 0.01, 0.1, 0.9, 0) }).id, 'jc');
    assert.equal(next({ left: 0, random: rolls(0.5, 0.01, 0) }).id, 'ring');
    assert.equal(next({ left: 0, isCaught: (x) => x.id === 'ring', random: rolls(0.5, 0.01, 0) }).id, 'jr');
  });

  it('nibbles as the game does: the first wait twice, then the pull', () => {
    assert.deepEqual(r.biteTimes(c('x', { sequence: [2.7, 1.3, 1.4, 0] })), { nibbles: [2700, 2700, 1300], hookMs: 1400 });
    assert.deepEqual(r.biteTimes(c('x', { fish: false })), { nibbles: [], hookMs: 3500 });
  });

  it('fish are back at six', () => {
    assert.equal(r.hoursToMorning(5), 1);
    assert.equal(r.hoursToMorning(6), 24);
    assert.equal(r.hoursToMorning(20), 10);
  });
});
