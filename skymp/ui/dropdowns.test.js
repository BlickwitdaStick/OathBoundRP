/*
 * dropdowns.js: the in-page list that replaces the <select> popup the game's
 * browser never draws. The DOM side is checked in the game; here, what the
 * list shows, how the keys move through it and where it opens.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');
const dd = require('./dropdowns.js');

const opt = (index, label, extra = {}) => ({ tagName: 'OPTION', index, label, text: label, value: label.toLowerCase(), ...extra });

test('the list shows every option in order, group headings included, hidden ones left out', () => {
  const select = {
    children: [
      opt(0, 'Citizen'),
      opt(1, 'Secret', { hidden: true }),
      { tagName: 'OPTGROUP', label: 'Leaders', children: [opt(2, 'Steward'), opt(3, 'Jarl', { disabled: true })] },
      { tagName: 'OPTGROUP', label: 'Closed', disabled: true, children: [opt(4, 'High King')] }
    ]
  };
  assert.deepStrictEqual(dd.rowsOf(select), [
    { kind: 'option', index: 0, label: 'Citizen', disabled: false },
    { kind: 'group', label: 'Leaders' },
    { kind: 'option', index: 2, label: 'Steward', disabled: false },
    { kind: 'option', index: 3, label: 'Jarl', disabled: true },
    { kind: 'group', label: 'Closed' },
    { kind: 'option', index: 4, label: 'High King', disabled: true }
  ]);
});

test('arrow keys skip headings and disabled options and stop at the ends', () => {
  const rows = [
    { kind: 'group' }, { kind: 'option' }, { kind: 'option', disabled: true }, { kind: 'group' }, { kind: 'option' }
  ];
  assert.strictEqual(dd.step(rows, -1, 1), 1, 'first pick');
  assert.strictEqual(dd.step(rows, 1, 1), 4, 'over the disabled one and the heading');
  assert.strictEqual(dd.step(rows, 4, 1), 4, 'stays on the last');
  assert.strictEqual(dd.step(rows, 4, -1), 1);
  assert.strictEqual(dd.step(rows, 1, -1), 1, 'stays on the first');
});

test('the list opens below the box, or above it when the box is near the bottom', () => {
  const low = { top: 700, bottom: 730 };
  const up = dd.placement(low, 800, 200);
  assert.ok(up.top + 200 <= low.top, 'above the box');
  const high = { top: 100, bottom: 130 };
  assert.deepStrictEqual(dd.placement(high, 800, 200), { top: 132, maxHeight: dd.MAX_HEIGHT });
  assert.ok(dd.placement({ top: 400, bottom: 430 }, 800, 2000).maxHeight <= dd.MAX_HEIGHT, 'long lists scroll');
});

test('index.html loads dropdowns.js before the panels that make drop-downs', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const at = (name) => html.indexOf(`<script src="${name}"></script>`);
  assert.notStrictEqual(at('dropdowns.js'), -1);
  for (const panel of ['player-panel.js', 'admin-panel.js', 'holdstone-panel.js']) {
    assert.ok(at('dropdowns.js') < at(panel), `before ${panel}`);
  }
});
