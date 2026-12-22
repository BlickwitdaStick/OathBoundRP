'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const bar = require('./harvest-bar');

const CROP_RE = /potato|wheat|cabbage|cotton/i;
const ALCHEMY_RE = /nightshade|tundra ?cotton/i;

/** Runs the client snippet against a small fake Skyrim Platform. */
function client({ weaponOut = false, held = false, alchemy = 10, camera = 8, slowAlchemy = 1, noFirstPerson = 1, quick = false, base = {}, ingredient = 'Nightshade', harvested = false, type = 38 } = {}) {
  const handlers = {};
  const shown = [];
  const calls = [];
  let hook = null;
  let now = 1000;
  const forms = { 0x3d40a: { v: slowAlchemy }, 0xb1b36: { v: noFirstPerson }, 0x801: { list: true } };
  const baseForm = { getType: () => type, getName: () => base.name || 'Nightshade', ...base };
  const sp = {
    on: (name, fn) => { handlers[name] = fn; },
    once: () => {},
    hooks: { sendAnimationEvent: { add: (h) => { hook = h; } } },
    Debug: { sendAnimationEvent: (_, name) => { calls.push(name); } },
    Game: {
      getFormFromFile: (id) => forms[id] || null,
      getCurrentCrosshairRef: () => ({ isHarvested: () => harvested, getBaseObject: () => baseForm }),
      getCameraState: () => camera,
      getPlayer: () => ({ getActorValue: () => alchemy, isWeaponDrawn: () => weaponOut, isSneaking: () => false }),
      isMovementControlsEnabled: () => !held,
      disablePlayerControls: (...a) => { calls.push('hold ' + a.join()); },
      enablePlayerControls: (...a) => { calls.push('free ' + a.join()); }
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
    calls,
    played: (name, ok = true) => hook.leave({ animEventName: name, animationSucceeded: ok }),
    frame: (ms) => { now += ms; run(() => handlers.update()); },
    press: () => run(() => handlers.buttonEvent({ userEventName: 'Activate', isDown: true })),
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

test('the bar starts on the key press and lasts as long as the animation', () => {
  const c = client({ alchemy: 40 });
  c.press();
  assert.deepEqual(c.shown, [{ ms: 2000, label: 'Picking Nightshade' }]);
  c.press();
  assert.equal(c.shown.length, 1, 'not again while it runs');
  c.wait(2001);
  c.press();
  assert.equal(c.shown.length, 2);
});

test('a mountain flower (a tree record) shows the bar too', () => {
  const c = client({ base: { name: 'Blue Mountain Flower' }, ingredient: 'Blue Mountain Flower', type: 38 });
  c.press();
  assert.deepEqual(c.shown, [{ ms: 3000, label: 'Picking Blue Mountain Flower' }]);
});

test('crops say Harvesting', () => {
  const c = client({ base: { name: 'Potato Plant' }, ingredient: 'Potato', type: 39 });
  c.press();
  assert.deepEqual(c.shown, [{ ms: 3000, label: 'Harvesting Potato Plant' }]);
});

test('Tundra Cotton is picked, not harvested', () => {
  const c = client({ base: { name: 'Tundra Cotton' }, ingredient: 'Tundra Cotton', type: 39 });
  c.press();
  assert.deepEqual(c.shown, [{ ms: 3000, label: 'Picking Tundra Cotton' }]);
});

test('quick-list plants and the fast setting take 0.7s', () => {
  const a = client({ quick: true });
  a.press();
  assert.deepEqual(a.shown, [{ ms: bar.QUICK_MS, label: 'Picking Nightshade' }]);
  const b = client({ slowAlchemy: 2 });
  b.press();
  assert.deepEqual(b.shown, [{ ms: bar.QUICK_MS, label: 'Picking Nightshade' }]);
});

const HOLD = 'hold true,false,false,false,false,false,true,false,0';
const FREE = 'free true,false,false,false,false,false,true,false,0';

test('the player stands still while the bar runs, and is let go after', () => {
  const c = client();
  c.press();
  c.frame(50);
  assert.deepEqual(c.calls, [], 'the key press goes through first');
  c.frame(80);
  assert.deepEqual(c.calls, [HOLD]);
  c.played('IdleKneeling');
  c.frame(1000);
  assert.deepEqual(c.calls, [HOLD], 'the pickup played: nothing added');
  c.frame(2000);
  assert.deepEqual(c.calls, [HOLD, FREE]);
  c.frame(1000);
  assert.equal(c.calls.length, 2);
});

test('a pickup that did not start is played here', () => {
  const c = client();
  c.press();
  c.frame(130);
  c.played('IdleKneeling', false);
  c.frame(400);
  c.frame(400);
  c.frame(2500);
  assert.deepEqual(c.calls, [HOLD, 'IdleKneelingEnter', FREE, 'IdleForceDefaultState']);
  const q = client({ quick: true });
  q.press();
  q.frame(130);
  q.frame(100);
  q.frame(600);
  assert.deepEqual(q.calls, [HOLD, 'IdleTake', FREE, 'IdleForceDefaultState']);
});

test('first person or a weapon out: the bar and the hold, no animation', () => {
  for (const opts of [{ camera: 0 }, { weaponOut: true }]) {
    const c = client(opts);
    c.press();
    c.frame(130);
    c.frame(600);
    c.frame(3000);
    assert.equal(c.shown.length, 1);
    assert.deepEqual(c.calls, [HOLD, FREE]);
  }
});

test('a player something else is holding is not let go', () => {
  const c = client({ held: true, camera: 0 });
  c.press();
  c.frame(130);
  c.frame(3000);
  assert.deepEqual(c.calls, []);
});

test('no bar on what is not a plant, or is already gathered', () => {
  for (const opts of [{ harvested: true }, { ingredient: null }, { type: 29 }]) {
    const c = client(opts);
    c.press();
    assert.equal(c.shown.length, 0, JSON.stringify(opts));
  }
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
