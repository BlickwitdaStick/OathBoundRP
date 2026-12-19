'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const bar = require('./harvest-bar');

const CROP_RE = /potato|wheat|cabbage|cotton/i;
const ALCHEMY_RE = /nightshade|tundra ?cotton/i;

/** Runs the client snippet against a small fake Skyrim Platform. */
function client({ alchemy = 10, camera = 8, slowAlchemy = 1, noFirstPerson = 1, quick = false, base = {}, ingredient = 'Nightshade', harvested = false, type = 38 } = {}) {
  const handlers = {};
  const shown = [];
  let now = 1000;
  let camSwitch = true;
  const forms = { 0x3d40a: { v: slowAlchemy }, 0xb1b36: { v: noFirstPerson }, 0x801: { list: true } };
  const baseForm = { getType: () => type, getName: () => base.name || 'Nightshade', ...base };
  const sp = {
    on: (name, fn) => { handlers[name] = fn; },
    once: () => {},
    Game: {
      getFormFromFile: (id) => forms[id] || null,
      getCurrentCrosshairRef: () => ({ isHarvested: () => harvested, getBaseObject: () => baseForm }),
      getCameraState: () => camera,
      getPlayer: () => ({ getActorValue: () => alchemy }),
      isCamSwitchControlsEnabled: () => camSwitch
    },
    GlobalVariable: { from: (f) => (f && 'v' in f ? { getValue: () => f.v } : null) },
    FormList: { from: (f) => (f && f.list ? { hasForm: () => quick } : null) },
    Flora: { from: () => ({ getIngredient: () => (ingredient ? { getName: () => ingredient } : null) }) },
    TreeObject: { from: () => ({ getIngredient: () => (ingredient ? { getName: () => ingredient } : null) }) },
    Ui: { isMenuOpen: () => false },
    browser: {
      isFocused: () => false,
      executeJavaScript: (src) => { shown.push(JSON.parse(src.slice(src.indexOf('(') + 1, src.lastIndexOf(')')))); }
    }
  };
  const realNow = Date.now;
  Date.now = () => now;
  try {
    new Function('ctx', bar.buildSnippet(CROP_RE, ALCHEMY_RE))({ sp, state: {} });
  } finally {
    Date.now = realNow;
  }
  const run = (fn) => { const r = Date.now; Date.now = () => now; try { fn(); } finally { Date.now = r; } };
  return {
    shown,
    press: () => run(() => handlers.buttonEvent({ userEventName: 'Activate', isDown: true })),
    frame: () => run(() => handlers.update()),
    animationStarts: () => { camSwitch = false; },
    wait: (ms) => { now += ms; }
  };
}

test('the harvest time follows Alchemy, as Immersive Interactions has it', () => {
  assert.equal(bar.searchSeconds(0), 3.0);
  assert.equal(bar.searchSeconds(15), 2.5);
  assert.equal(bar.searchSeconds(40), 2.0);
  assert.equal(bar.searchSeconds(50), 1.6);
  assert.equal(bar.searchSeconds(70), 1.3);
  assert.equal(bar.searchSeconds(85), 1.0);
  assert.equal(bar.searchSeconds(100), 1.0);
});

test('the bar starts when the animation does, and lasts as long', () => {
  const c = client({ alchemy: 40 });
  c.press();
  c.frame();
  assert.equal(c.shown.length, 0, 'not before the animation');
  c.wait(30);
  c.animationStarts();
  c.frame();
  assert.deepEqual(c.shown, [{ ms: 2000, label: 'Picking Nightshade' }]);
  c.frame();
  assert.equal(c.shown.length, 1);
});

test('crops say Harvesting', () => {
  const c = client({ base: { name: 'Potato Plant' }, ingredient: 'Potato', type: 39 });
  c.press();
  c.animationStarts();
  c.frame();
  assert.deepEqual(c.shown, [{ ms: 3000, label: 'Harvesting Potato Plant' }]);
});

test('Tundra Cotton is picked, not harvested', () => {
  const c = client({ base: { name: 'Tundra Cotton' }, ingredient: 'Tundra Cotton', type: 39 });
  c.press();
  c.animationStarts();
  c.frame();
  assert.deepEqual(c.shown, [{ ms: 3000, label: 'Picking Tundra Cotton' }]);
});

test('quick-list plants and the fast setting take 0.7s, at once', () => {
  const a = client({ quick: true });
  a.press();
  assert.deepEqual(a.shown, [{ ms: bar.QUICK_MS, label: 'Picking Nightshade' }]);
  const b = client({ slowAlchemy: 2 });
  b.press();
  assert.deepEqual(b.shown, [{ ms: bar.QUICK_MS, label: 'Picking Nightshade' }]);
});

test('no bar without an animation: first person, picked plants, other things, no start', () => {
  const first = client({ camera: 0 });
  first.press();
  first.animationStarts();
  first.frame();
  assert.equal(first.shown.length, 0);

  const picked = client({ harvested: true });
  picked.press();
  picked.animationStarts();
  picked.frame();
  assert.equal(picked.shown.length, 0);

  const bareTree = client({ ingredient: null });
  bareTree.press();
  bareTree.animationStarts();
  bareTree.frame();
  assert.equal(bareTree.shown.length, 0);

  const door = client({ type: 29 });
  door.press();
  door.animationStarts();
  door.frame();
  assert.equal(door.shown.length, 0);

  const late = client();
  late.press();
  late.wait(bar.ARM_MS + 1);
  late.frame();
  late.animationStarts();
  late.frame();
  assert.equal(late.shown.length, 0);
});

test('installs once, as a client-only event source', () => {
  const made = [];
  const mp = { makeEventSource: (name, src) => made.push([name, src]) };
  assert.equal(bar.install(mp, CROP_RE), true);
  assert.equal(bar.install(mp, CROP_RE), true);
  assert.equal(made.length, 1);
  assert.equal(made[0][0], bar.EVENT_SOURCE);
  assert.doesNotMatch(made[0][1], /sendEvent/);
});
