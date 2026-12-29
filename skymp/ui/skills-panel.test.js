'use strict';

/**
 * skills-panel.js run against a minimal fake DOM (no CEF here).
 *
 * Regression (owner report, 21/11/2026): server data opened the menu by
 * itself — at login (the property's stored value) or when the answer to
 * `skills:open` came after the player had closed it — without the browser
 * having focus, so the menu stayed on screen with no cursor.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { test } = require('node:test');

function fakeElement() {
  const classes = new Set();
  return {
    children: [],
    style: {},
    attrs: {},
    set innerHTML(_v) { this.children = []; },
    get innerHTML() { return ''; },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c)
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(child) { this.children.push(child); return child; }
  };
}

function loadPanel({ binds = null } = {}) {
  const clock = { now: 1000000 };
  const panel = fakeElement();
  const sent = [];
  const keyListeners = [];
  const window = {
    addEventListener: (type, fn) => { if (type === 'keydown') keyListeners.push(fn); },
    OathboundKeybinds: require('./keybinds'),
    getKeybinds: () => binds
  };
  const context = {
    window,
    document: {
      getElementById: (id) => (id === 'skills-panel' ? panel : null),
      createElement: () => fakeElement()
    },
    sendUiEvent: (type, data) => sent.push({ type, data }),
    normalizePayload: (d) => d,
    Date: { now: () => clock.now }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'skills-panel.js'), 'utf8'), context);
  const key = (code, key = '', { repeat = false } = {}) => {
    const event = { code, key, repeat, target: null, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const fn of keyListeners) fn(event);
  };
  const later = () => { clock.now += 1000; };
  return { window, panel, sent, key, clock, later };
}

const DATA = { sentAt: 1, profile: { chosen: false }, catalog: [] };

test('data for a closed skills menu does not open it', () => {
  const p = loadPanel();
  p.window.handleSkillsPanelData(DATA);
  assert.equal(p.window.SkillsPanel.isOpen(), false);
  assert.equal(p.panel.classList.contains('open'), false);
});

test('data fills the menu the player opened', () => {
  const p = loadPanel();
  p.window.openSkillsPanel();
  assert.deepEqual(p.sent.map(s => s.type), ['skills:open']);
  p.window.handleSkillsPanelData(DATA);
  assert.equal(p.window.SkillsPanel.isOpen(), true);
  assert.equal(p.panel.classList.contains('open'), true);
});

test('Esc and the menu\'s own key (K, or the rebound one) close it and release focus', () => {
  const p = loadPanel();
  p.window.openSkillsPanel();
  p.later();
  p.key('Escape', 'Escape');
  assert.equal(p.window.SkillsPanel.isOpen(), false);
  assert.equal(p.sent[p.sent.length - 1].type, 'skills:close');

  p.window.openSkillsPanel();
  p.later();
  p.key('KeyK');
  assert.equal(p.window.SkillsPanel.isOpen(), false, 'K by default');

  const r = loadPanel({ binds: { 'skills.open': 61 } }); // F3
  r.window.openSkillsPanel();
  r.later();
  r.key('KeyK');
  assert.equal(r.window.SkillsPanel.isOpen(), true, 'K no longer closes once rebound');
  r.key('F3');
  assert.equal(r.window.SkillsPanel.isOpen(), false);
});

// Regression (owner report, 22/11/2026): "the skill menu is no longer
// opening". The F3 press that opened it reached the page once focus moved and
// closed it in the same instant.
test('the key press that opened the menu does not close it again', () => {
  const p = loadPanel();
  p.window.openSkillsPanel();
  p.key('KeyK');
  p.key('Escape', 'Escape');
  assert.equal(p.window.SkillsPanel.isOpen(), true, 'opening F3 / Tab-menu Esc ignored');
  p.later();
  p.key('KeyK', '', { repeat: true });
  assert.equal(p.window.SkillsPanel.isOpen(), true, 'a held key does not close it');
  p.key('KeyK');
  assert.equal(p.window.SkillsPanel.isOpen(), false, 'a fresh press closes it');
});

/** Every node under the panel, depth first. */
function allNodes(node, out = []) {
  out.push(node);
  for (const c of node.children || []) allNodes(c, out);
  return out;
}
function findText(panel, text) {
  return allNodes(panel).filter(n => typeof n.textContent === 'string' && n.textContent.includes(text));
}

function profileFor() {
  const tiers = ['Novice', 'Apprentice', 'Adept', 'Expert', 'Master'].map((name, i) => ({
    name, minLevel: [1, 20, 40, 60, 80][i], line: name + ' line', reached: i <= 1, open: i <= 2,
    chosen: i === 0 ? 'a0' : null,
    picks: [{ code: 'a' + i, name: 'Pick A' + i, effect: 'a' }, { code: 'b' + i, name: 'Pick B' + i, effect: 'b' }]
  }));
  const skill = (code, name, extra) => Object.assign({
    code, name, category: 'combat', tier: 'Apprentice', level: 25, cap: 99, into: 1, needed: 10, mastered: true, locked: false,
    attribute: 'strength', attributeName: 'Strength', attributeValue: 55, modifier: 1, earns: 'Landing hits.', pendingPicks: 1, tiers
  }, extra);
  return {
    sentAt: 2,
    catalog: [{ category: 'movement', name: 'Movement', skills: [{ code: 'stealth', name: 'Stealth' }, { code: 'athletics', name: 'Athletics' }] }],
    profile: {
      chosen: true, characterLevel: 3, attributePoints: 0, magicUnlocked: false,
      attributes: [{ key: 'strength', name: 'Strength', value: 55, base: 50, modifier: 1, governs: ['One-Handed', 'Two-Handed'] }],
      soul: { level: 1, tier: 'Novice' },
      masteries: { max: 5, skills: ['one_handed', 'archery'], free: 0, atTemple: true, canSwapNow: true, cooldownDays: [1, 3, 7, 30] },
      skills: [skill('one_handed', 'One-Handed'), skill('archery', 'Archery', { pendingPicks: 0 })],
      available: ['stealth']
    }
  };
}

test('start: choose up to five skills, any category', () => {
  const p = loadPanel();
  p.window.openSkillsPanel();
  p.window.handleSkillsPanelData({
    sentAt: 1,
    profile: { chosen: false, masteries: { max: 5 }, magicUnlocked: false },
    catalog: [
      { category: 'combat', name: 'Combat', skills: [{ code: 'block', name: 'Block', earns: 'Blocking.' }, { code: 'archery', name: 'Archery' }] },
      { category: 'movement', name: 'Movement', skills: [{ code: 'stealth', name: 'Stealth' }, { code: 'athletics', name: 'Athletics' }, { code: 'acrobatics', name: 'Acrobatics' }, { code: 'swim', name: 'Swim' }] },
      { category: 'magic', name: 'Magic', skills: [{ code: 'destruction', name: 'Destruction' }] }
    ]
  });
  assert.equal(findText(p.panel, 'Destruction').length, 0, 'closed magic is not offered');
  assert.ok(findText(p.panel, 'EXP: Blocking.').length);
  const card = (name) => findText(p.panel, name).find(n => n.className === 'sk-card-name');
  const click = (name) => allNodes(p.panel).find(n => n.className && n.className.startsWith('sk-card') && n.children.includes(card(name))).onclick();
  for (const n of ['Block', 'Stealth', 'Athletics', 'Acrobatics', 'Swim', 'Archery']) click(n);
  allNodes(p.panel).find(n => n.textContent === 'Begin').onclick();
  assert.deepEqual(p.sent[p.sent.length - 1], { type: 'skills:choose', data: { skills: ['block', 'stealth', 'athletics', 'acrobatics', 'swim'] } }, 'five at most');
});

test('a skill shows its attribute effect, what earns EXP, its tiers, and sends picks and temple changes', () => {
  const p = loadPanel();
  p.window.openSkillsPanel();
  const data = profileFor();
  data.profile.stats = { Health: 150, Magicka: 100, Stamina: 130, CarryWeight: 300, SpeedMult: 95 };
  data.profile.vitals = { health: 0.5, magicka: 1, stamina: 1 };
  p.window.handleSkillsPanelData(data);
  assert.ok(findText(p.panel, '75 / 150').length, 'opens on Status with real health');
  allNodes(p.panel).find(n => n.className && n.className.startsWith('sk-tab') && n.children.some(c => c.textContent === 'Combat')).onclick();
  assert.ok(findText(p.panel, 'Strength 55: +1 One-Handed').length, 'a category opens on a chosen skill');
  assert.equal(findText(p.panel, 'Stealth').length, 0, 'skills not chosen are not in the category tabs');
  allNodes(p.panel).find(n => n.className && n.className.startsWith('sk-subtab') && n.children.some(c => c.textContent === 'One-Handed')).onclick();
  assert.ok(findText(p.panel, 'Strength 55: +1 One-Handed').length, 'attribute effect next to the skill');
  assert.ok(findText(p.panel, 'Earns EXP: Landing hits.').length);
  assert.ok(findText(p.panel, 'Apprentice line').length);
  const choose = allNodes(p.panel).filter(n => n.textContent === 'Choose');
  assert.equal(choose.length, 2, 'only the reached tier without a pick');
  choose[1].onclick();
  assert.deepEqual(p.sent[p.sent.length - 1], { type: 'skills:pick', data: { skill: 'one_handed', node: 'b1' } });
  allNodes(p.panel).find(n => n.textContent === 'Set aside One-Handed').onclick();
  assert.deepEqual(p.sent[p.sent.length - 1], { type: 'skills:swap', data: { release: ['one_handed'] } });
  allNodes(p.panel).find(n => n.className && n.className.startsWith('sk-tab') && n.children.some(c => c.textContent === 'Add a skill')).onclick();
  allNodes(p.panel).find(n => n.textContent === 'Instead of Archery').onclick();
  assert.deepEqual(p.sent[p.sent.length - 1], { type: 'skills:swap', data: { release: ['archery'], master: 'stealth' } });
  assert.equal(p.window.SkillsPanel.version, 8);
});

test('active effects: one row for a name, numbers filled in, the same source never twice', () => {
  const p = loadPanel();
  p.window.openSkillsPanel();
  p.window.handleSkillsPanelData({ sentAt: 1, catalog: [], profile: { chosen: true, skills: [], attributes: [], masteries: { skills: [], max: 5 }, stats: { Health: 100, Magicka: 100, Stamina: 100, CarryWeight: 300, SpeedMult: 100 } } });
  const fx = (name, text, from, magnitude, left = -1, more = {}) => ({ name, text, from, magnitude, left, duration: 60, value: '', bad: false, ...more });
  p.window.handleLiveStatus({ health: [1, 1], magicka: [1, 1], stamina: [1, 1], carry: 1, speed: 1, effects: [
    fx('Fortify Warmth', 'Warmth up by <mag> for <dur> seconds.', 'Cloak', 25.4, 10),
    fx('Fortify Warmth', 'Warmth up by <mag> for <dur> seconds.', 'Cloak', 25.4, 40),
    fx('Fortify Illusion', 'Costs <mag>% less.', 'Hood', 15),
    fx('Fortify Illusion', 'Costs <mag>% less.', 'Ring', 15),
    fx('Drained', '', 'Rockjoint', 5, -1, { value: 'Stamina', bad: true })
  ] });
  const rows = [];
  const walk = (n) => { if (/^sk-fx( |$)/.test(n.className || '')) rows.push(n); (n.children || []).forEach(walk); };
  walk(p.panel);
  const texts = (n) => (n.textContent ? [n.textContent] : []).concat(...(n.children || []).map(texts));
  assert.deepEqual(rows.map(texts), [
    ['Fortify Illusion', 'Costs 15% less. (×2)', 'From Hood, Ring'],
    ['Fortify Warmth', 'Warmth up by 25 for 60 seconds.', '40s', 'From Cloak'],
    ['Drained', 'Stamina −5', 'From Rockjoint']
  ]);
});

test('Classes tab: every pair is shown, only an open class at a temple can be taken', () => {
  const texts = (n) => [n.textContent].concat(...n.children.map(texts)).filter(Boolean);
  const find = (n, test) => (test(n) ? n : n.children.map((c) => find(c, test)).find(Boolean));
  const klass = (code, name, open) => ({ code, name, perk: name + ' perk.', gear: null, open, needs: null });
  const classes = {
    current: null, level: 40, atTemple: true, canChange: true, nextAt: null,
    groups: [{ code: 'a', needs: [{ name: 'One-Handed', level: 41, ok: true }, { name: 'Heavy Armor', level: 40, ok: true }], classes: [klass('knight', 'Knight', true)] },
      { code: 'b', needs: [{ name: 'Archery', level: 0, ok: false }, { name: 'Light Armor', level: 0, ok: false }], classes: [klass('archer', 'Archer', false)] }]
  };
  const show = (over) => {
    const p = loadPanel();
    p.window.openSkillsPanel();
    p.window.handleSkillsPanelData({ profile: { chosen: true, skills: [], attributes: [], masteries: { skills: [], max: 5, free: 0 }, classes: { ...classes, ...over } }, catalog: [] });
    find(p.panel, (n) => n.className && n.className.startsWith('sk-tab') && texts(n).includes('Classes')).onclick();
    return p;
  };
  const p = show({});
  const all = texts(p.panel);
  assert.ok(all.includes('One-Handed and Heavy Armor') && all.includes('Archery: not yours') && all.includes('Archer'));
  assert.ok(!all.includes('Become an Archer'));
  find(p.panel, (n) => n.textContent === 'Become a Knight').onclick();
  assert.equal(p.sent.at(-1).type, 'skills:class');
  assert.equal(p.sent.at(-1).data.code, 'knight');
  assert.ok(!texts(show({ atTemple: false, canChange: false }).panel).includes('Become a Knight'));
});
