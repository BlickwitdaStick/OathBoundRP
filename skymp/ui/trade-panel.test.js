'use strict';

/**
 * trade-panel.js against a minimal fake DOM: what the buttons send, and what
 * is shown for each state the server sends back.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { test } = require('node:test');

function loadPanel() {
  const byId = new Map();
  const listeners = {};
  function node(tag, id) {
    const classes = new Set();
    const n = {
      tagName: tag.toUpperCase(),
      children: [],
      parentNode: null,
      attrs: {},
      value: '',
      textContent: '',
      disabled: false,
      handlers: {},
      onclick: null,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c))
      },
      set className(v) { classes.clear(); for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c); },
      get className() { return [...classes].join(' '); },
      set innerHTML(_v) { n.children = []; },
      get innerHTML() { return ''; },
      setAttribute(k, v) { n.attrs[k] = v; },
      appendChild(child) {
        child.parentNode = n;
        n.children.push(child);
        return child;
      },
      addEventListener(type, fn) { (n.handlers[type] = n.handlers[type] || []).push(fn); }
    };
    Object.defineProperty(n, 'id', {
      get: () => n._id || '',
      set: (v) => { n._id = v; if (v) byId.set(v, n); }
    });
    if (id) n.id = id;
    return n;
  }
  node('div', 'trade-panel');

  const sent = [];
  const window = {};
  const document = {
    activeElement: null,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => node(tag),
    addEventListener: (type, fn) => { listeners[type] = fn; }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'trade-panel.js'), 'utf8'), {
    window,
    document,
    sendUiEvent: (type, data) => sent.push({ type, data }),
    normalizePayload: (d) => d
  });
  listeners.DOMContentLoaded();
  const $ = (id) => byId.get(id);
  const rows = (id) => $(id).children.filter((c) => c.className === 'tp-row');
  const text = (row) => row.children.map((c) => c.textContent).join(' ');
  return { api: window.TradePanel, sent, $, rows, text, document };
}

const SWORD = { key: '12eb7', baseId: 0x12eb7, name: 'Iron Sword', type: 'WEAP', count: 3 };
const POTION = { key: '3eade', baseId: 0x3eade, name: 'Potion of Healing', type: 'ALCH', count: 5 };

function data(over = {}) {
  return {
    version: 1,
    partner: 'Brina',
    maxItems: 12,
    you: { gold: 0, items: [], locked: false, accepted: false, ...(over.you || {}) },
    them: { gold: 0, items: [], locked: false, accepted: false, ...(over.them || {}) },
    ...(over.inventory ? { inventory: over.inventory, goldOnHand: 100 } : {})
  };
}

test('opening shows the partner and your pack, and tells the server it is drawn', () => {
  const { api, sent, $, rows, text } = loadPanel();
  api.open(data({ inventory: [SWORD, POTION] }));
  assert.equal(api.isOpen(), true);
  assert.equal(sent.at(-1).type, 'trade:shown');
  assert.equal($('tp-title').textContent, 'Trading with Brina');
  assert.equal($('tp-name-them').textContent, "Brina's offer");
  assert.deepEqual(rows('tp-pack-list').map(text), ['WPN Iron Sword ×3 All', 'POT Potion of Healing ×5 All']);
  assert.equal($('tp-gold-have').textContent, '(100 on hand)');
  assert.equal($('tp-accept').disabled, true);
});

test('clicking a pack item offers one more; All offers the stack; gold goes on change', () => {
  const { api, sent, $, rows } = loadPanel();
  api.open(data({ inventory: [SWORD] }));
  rows('tp-pack-list')[0].onclick();
  assert.deepEqual(sent.at(-1), { type: 'trade:offer', data: { key: SWORD.key, count: 1 } });

  api.update(data({ you: { items: [{ key: SWORD.key, name: 'Iron Sword', count: 1 }] } }));
  // The pack shows what is left; the offer has − + ×.
  assert.match(rows('tp-pack-list')[0].children[2].textContent, /×2/);
  rows('tp-pack-list')[0].onclick();
  assert.deepEqual(sent.at(-1).data, { key: SWORD.key, count: 2 });
  const all = rows('tp-pack-list')[0].children[3];
  all.onclick({ stopPropagation() {} });
  assert.deepEqual(sent.at(-1).data, { key: SWORD.key, count: 3 });
  const [minus, plus, remove] = rows('tp-offer-you')[0].children.slice(2);
  minus.onclick();
  assert.deepEqual(sent.at(-1).data, { key: SWORD.key, count: 0 });
  plus.onclick();
  assert.deepEqual(sent.at(-1).data, { key: SWORD.key, count: 2 });
  remove.onclick();
  assert.deepEqual(sent.at(-1).data, { key: SWORD.key, count: 0 });

  $('tp-gold-input').value = '25.7';
  for (const fn of $('tp-gold-input').handlers.change) fn();
  assert.deepEqual(sent.at(-1), { type: 'trade:gold', data: { amount: 25 } });
});

test('locked: your offer and pack are frozen, the button unlocks, accept waits for both', () => {
  const { api, sent, $, rows } = loadPanel();
  api.open(data({ inventory: [SWORD] }));
  $('tp-lock').onclick();
  assert.equal(sent.at(-1).type, 'trade:lock');

  api.update(data({ you: { locked: true, items: [{ key: SWORD.key, name: 'Iron Sword', count: 1 }] } }));
  assert.equal($('tp-lock').textContent, 'Unlock');
  assert.equal($('tp-gold-input').disabled, true);
  assert.equal($('tp-chip-you').textContent, 'Locked');
  assert.equal($('tp-accept').disabled, true);
  assert.match($('tp-hint').textContent, /Waiting for Brina to lock/);
  const before = sent.length;
  rows('tp-pack-list')[0].onclick();
  assert.equal(sent.length, before, 'a locked pack sends nothing');
  $('tp-lock').onclick();
  assert.equal(sent.at(-1).type, 'trade:unlock');

  api.update(data({ you: { locked: true }, them: { locked: true, gold: 40 } }));
  assert.equal($('tp-accept').disabled, false);
  assert.equal($('tp-gold-them').textContent, '40');
  $('tp-accept').onclick();
  assert.equal(sent.at(-1).type, 'trade:confirm');

  api.update(data({ you: { locked: true, accepted: true }, them: { locked: true } }));
  assert.equal($('tp-accept').disabled, true);
  assert.match($('tp-hint').textContent, /Waiting for Brina to accept/);
  assert.equal($('tp-side-you').classList.contains('accepted'), true);
});

test('closing the menu cancels; the server closing it sends nothing back', () => {
  const { api, sent } = loadPanel();
  api.open(data({ inventory: [] }));
  api.close();
  assert.equal(sent.at(-1).type, 'trade:cancel');
  assert.equal(api.isOpen(), false);

  api.open(data({ inventory: [] }));
  const before = sent.length;
  api.closeFromServer({ message: 'Deal closed.' });
  assert.equal(sent.length, before);
  assert.equal(api.isOpen(), false);
});
