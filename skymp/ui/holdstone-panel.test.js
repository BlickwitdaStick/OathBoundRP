'use strict';

/**
 * holdstone-panel.js against a minimal fake DOM: the page says when the menu
 * is drawn (the server focuses it then), and ranks and members are picked
 * from dropdowns instead of typed.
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
      id: id || '',
      children: [],
      parentNode: null,
      attrs: {},
      value: '',
      textContent: '',
      className: '',
      handlers: {},
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c))
      },
      set innerHTML(_v) { n.children = []; },
      get innerHTML() { return ''; },
      get options() { return n.children.filter((c) => c.tagName === 'OPTION'); },
      setAttribute(k, v) { n.attrs[k] = v; },
      appendChild(child) {
        child.parentNode = n;
        n.children.push(child);
        if (child.id) byId.set(child.id, child);
        if (n.tagName === 'SELECT' && n.children.filter((c) => c.tagName === 'OPTION').length === 1) n.value = child.value;
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = n;
        n.children.splice(n.children.indexOf(ref), 0, child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      replaceWith(other) {
        const p = n.parentNode;
        p.children[p.children.indexOf(n)] = other;
        other.parentNode = p;
        byId.set(n.id, other);
      },
      addEventListener(type, fn) { (n.handlers[type] = n.handlers[type] || []).push(fn); }
    };
    Object.defineProperty(n, 'id', {
      get: () => n._id || '',
      set: (v) => { n._id = v; if (v) byId.set(v, n); }
    });
    n.id = id || '';
    return n;
  }
  const panel = node('div', 'holdstone-panel');
  for (const id of ['hs-eyebrow', 'hs-hold-name', 'hs-crest-rune', 'hs-lineage', 'hs-your-rank', 'hs-titles',
    'hs-ranks', 'hs-allegiances', 'hs-members', 'hs-parcels', 'hs-manage', 'hs-close']) panel.appendChild(node('div', id));
  const rankForm = panel.appendChild(node('form', 'hs-rank-form'));
  rankForm.appendChild(node('input', 'hs-rank-player'));
  rankForm.appendChild(node('input', 'hs-rank-key'));
  const parcelForm = panel.appendChild(node('form', 'hs-parcel-form'));
  parcelForm.appendChild(node('input', 'hs-parcel-name'));
  parcelForm.appendChild(node('input', 'hs-parcel-keyholder'));

  const sent = [];
  const window = {};
  const context = {
    window,
    document: {
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => node(tag),
      addEventListener: (type, fn) => { listeners[type] = fn; }
    },
    sendUiEvent: (type, data) => sent.push({ type, data }),
    normalizePayload: (d) => d
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'holdstone-panel.js'), 'utf8'), context);
  listeners.DOMContentLoaded();
  const $ = (id) => byId.get(id);
  const submit = (form) => { for (const fn of $(form).handlers.submit || []) fn({ preventDefault() {} }); };
  return { api: window.HoldstonePanel, sent, $, submit };
}

const DATA = {
  orgId: 'whiterun', orgName: 'Whiterun', kind: 'Hold', targetId: 5, canManage: true, yourRank: 'Jarl',
  ranks: [{ key: 'citizen', name: 'Citizen', position: 20 }, { key: 'guard', name: 'Guard', position: 40 }, { key: 'jarl', name: 'Jarl', position: 100, isLeader: true }],
  members: [{ name: 'Bo Guard #2', number: 2, rank: 'Guard', rankKey: 'guard' }],
  parcels: [], allegiances: []
};

test('opening the menu tells the server it is drawn, so it can take the mouse', () => {
  const { api, sent } = loadPanel();
  api.open(DATA);
  assert.deepEqual(sent.map((s) => s.type), ['holdstone:shown']);
  api.close();
  assert.equal(sent.at(-1).type, 'holdstone:close');
});

test('ranks and members are dropdowns; a new parcel takes a name and an optional keyholder', () => {
  const { api, sent, $, submit } = loadPanel();
  api.open(DATA);
  assert.equal($('hs-rank-key').tagName, 'SELECT');
  assert.deepEqual($('hs-rank-key').options.map((o) => o.value), ['jarl', 'guard', 'citizen', 'none']);
  assert.deepEqual($('hs-rank-member').options.map((o) => o.value), ['2', 'other']);
  assert.equal($('hs-rank-player').classList.contains('hs-hidden'), true, 'no number box while a member is picked');

  $('hs-rank-key').value = 'citizen';
  submit('hs-rank-form');
  assert.deepEqual(sent.at(-1), { type: 'interaction:execute', data: { action: 'holdstone.set_rank', targetType: 'object', targetId: 5, data: { player: 2, rank: 'citizen' } } });

  $('hs-rank-member').value = 'other';
  for (const fn of $('hs-rank-member').handlers.change) fn();
  assert.equal($('hs-rank-player').classList.contains('hs-hidden'), false);
  $('hs-rank-player').value = '77';
  $('hs-rank-key').value = 'guard';
  submit('hs-rank-form');
  assert.deepEqual(sent.at(-1).data.data, { player: 77, rank: 'guard' });

  $('hs-parcel-name').value = 'Mill';
  submit('hs-parcel-form');
  assert.deepEqual(sent.at(-1).data.data, { name: 'Mill', keyholder: 0 }, 'vacant');
  $('hs-parcel-name').value = 'Inn';
  $('hs-parcel-keyholder').value = '12';
  submit('hs-parcel-form');
  assert.deepEqual(sent.at(-1).data.data, { name: 'Inn', keyholder: 12 });
});

test('an update keeps what the leader had picked', () => {
  const { api, $ } = loadPanel();
  api.open(DATA);
  $('hs-rank-key').value = 'guard';
  api.update(DATA);
  assert.equal($('hs-rank-key').value, 'guard');
});

test('a player not sworn to the stone gets "Join this Runestone"; it joins at the lowest rank', () => {
  const { api, sent, $ } = loadPanel();
  api.open({ ...DATA, canManage: false, yourRank: null, joinRank: 'Citizen' });
  const join = $('hs-join');
  assert.equal(join.textContent, 'Join this Runestone');
  assert.equal(join.classList.contains('hs-hidden'), false);
  join.onclick();
  assert.deepEqual(sent.at(-1), { type: 'interaction:execute', data: { action: 'holdstone.join', targetType: 'object', targetId: 5, data: {} } });

  api.update({ ...DATA, canManage: false, yourRank: 'Citizen', joinRank: null });
  assert.equal(join.classList.contains('hs-hidden'), true, 'members do not see it');
  api.update({ ...DATA, canManage: false, yourRank: null, joinRank: 'Citizen', pledgedTo: 'Falkreath' });
  assert.equal(join.classList.contains('hs-hidden'), true, 'sworn elsewhere: leave there first');
});
