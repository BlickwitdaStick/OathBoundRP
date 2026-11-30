'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createPlaceNames, placeOf, parseDesc, UNKNOWN } = require('./place-names');

const data = {
  cellSize: 4096,
  worlds: { '3c': 'Skyrim', '1a26f': 'Whiterun' },
  interiors: { '133c6': 'Sleeping Giant Inn, Riverwood', abc: 'the Ratway, Riften' },
  exteriors: {
    '3c': {
      '1,1': ['Riverwood', 'Whiterun Hold'],
      '10,10': ['', 'the Rift']
    }
  }
};
const names = createPlaceNames({ data });
const at = (cell_id, x = 0, y = 0) => names.placeOf({ cell_id, pos_x: x, pos_y: y });

test('an interior cell is named by itself and where it is', () => {
  assert.equal(at('133c6:Skyrim.esm'), 'Sleeping Giant Inn, Riverwood');
  assert.equal(at('0x133c6'), 'Sleeping Giant Inn, Riverwood', 'old bare ids still read');
  assert.equal(at('abc:Skyrim.esm'), 'The Ratway, Riften', 'first letter capitalized');
});

test('outdoors: the village and hold of the cell, the hold in the wilds, "Near" next door', () => {
  assert.equal(at('3c:Skyrim.esm', 4096 + 10, 4096 + 10), 'Riverwood, Whiterun Hold');
  assert.equal(at('3c:Skyrim.esm', 10 * 4096 + 1, 10 * 4096 + 1), 'The Rift');
  assert.equal(at('3c:Skyrim.esm', 2 * 4096 + 1, 4096 + 1), 'Near Riverwood, Whiterun Hold', 'one cell away');
  assert.equal(at('3c:Skyrim.esm', 4 * 4096 + 1, 4096 + 1), 'Whiterun Hold', 'farther away: the hold only');
  assert.equal(at('3c:Skyrim.esm', -60 * 4096, -60 * 4096), 'Skyrim', 'nothing near: the worldspace');
});

test('worldspaces without a grid, mod cells and garbage', () => {
  assert.equal(at('1a26f:Skyrim.esm', 1, 1), 'Whiterun');
  assert.equal(at('800:Oathbound_Core.esm'), UNKNOWN);
  assert.equal(at('nonsense'), UNKNOWN);
  assert.equal(names.placeOf(null), UNKNOWN);
});

test('parseDesc normalizes ids', () => {
  assert.deepEqual(parseDesc('0x000133C6'), { id: '133c6', plugin: null });
  assert.deepEqual(parseDesc('133c6:Skyrim.esm'), { id: '133c6', plugin: 'skyrim.esm' });
  assert.equal(parseDesc(''), null);
});

test('the shipped table names the start inn and the Whiterun gate (data/place-data.json)', () => {
  assert.equal(placeOf({ cell_id: '133c6:Skyrim.esm', pos_x: -977, pos_y: 9 }), 'Sleeping Giant Inn, Riverwood');
  assert.equal(placeOf({ cell_id: '3c:Skyrim.esm', pos_x: 19312, pos_y: -7424 }), 'Whiterun, Whiterun Hold');
});
