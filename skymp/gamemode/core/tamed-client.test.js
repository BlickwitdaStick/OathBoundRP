'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const client = require('./tamed-client');

const HORSE = 0xff000900;
const SERVER = 0xff000123;

/** A game with one horse in front of the player and two scripts that share only sp. */
function game({ crosshair = null, screen = [0.5, 0.5, 1], away = 200, npc = false, dead = false } = {}) {
  const on = {};
  const g = { sent: [], drawn: [], crosshair, screen, away };
  const horse = {
    getFormID: () => HORSE, isDead: () => dead, isDisabled: () => false, hasKeyword: () => npc, is3DLoaded: () => true, getHeight: () => 120,
    getPositionX: () => 0, getPositionY: () => 0, getPositionZ: () => 0, actor: true
  };
  const forms = [undefined, { getLocalRefrId: () => 0x1234 }, { getLocalRefrId: () => HORSE }];
  g.horse = horse;
  g.sp = {
    storage: { view: { getFormViews: () => ({ getFormViewsArrayLength: () => forms.length, getNthFormView: (i) => forms[i] }) } },
    Ui: { isTextInputEnabled: () => false, isMenuOpen: () => false },
    browser: { isFocused: () => false, executeJavaScript: (s) => g.drawn.push(s) },
    Actor: { from: (x) => (x && x.actor ? x : null) },
    Keyword: { getKeyword: () => ({}) },
    Game: { getCurrentCrosshairRef: () => g.crosshair, getFormEx: (id) => (id === HORSE ? horse : null), getPlayer: () => ({ isOnMount: () => false, getDistance: () => g.away }) },
    worldPointToScreenPoint: () => [g.screen],
    printConsole: (...a) => { throw new Error(a.join(' ')); },
    on: (e, f) => { (on[e] = on[e] || []).push(f); }
  };
  const source = { sp: g.sp, state: {}, sendEvent: (e) => g.sent.push(e), getFormIdInServerFormat: (id) => (id === HORSE ? SERVER : id) };
  new Function('ctx', client.SOURCE)(source);
  g.frame = () => { source.state.obAnimals.at = 0; on.update.forEach((f) => f()); };
  g.press = (code) => on.buttonEvent.forEach((f) => f({ isDown: true, device: 0, code }));
  const prompt = { sp: g.sp, state: {} };
  g.prompt = (value) => new Function('ctx', client.PROMPT_UPDATE)({ ...prompt, value });
  g.targets = () => g.sent.filter((e) => e.kind === 'target').map((e) => e.target);
  return g;
}
const RIDE = { target: SERVER, name: 'Bess', keys: [{ key: 'E', label: 'Ride' }], sentAt: 1 };

test('an animal the crosshair skips is found in the middle of the screen, and its keys work', () => {
  const g = game();
  g.frame();
  g.press(client.KEYS.E);
  assert.deepEqual(g.targets(), [SERVER]);
  assert.deepEqual(g.sent.at(-1), { kind: 'key', key: 'E', target: SERVER });
});

test('the prompt is drawn though it shares no state with the event source', () => {
  const g = game();
  g.frame();
  g.prompt(RIDE);
  assert.match(g.drawn.at(-1), /Ride/);
});

test('looking away clears the prompt and it is not drawn again', () => {
  const g = game();
  g.frame();
  g.screen = [0.95, 0.5, 1];
  g.frame();
  assert.deepEqual(g.targets(), [SERVER, 0]);
  assert.match(g.drawn.at(-1), /"keys":\[\]/);
  const n = g.drawn.length;
  g.prompt(RIDE);
  assert.equal(g.drawn.length, n);
});

test('behind the camera, too far, a person or a body is nothing to look at', () => {
  for (const o of [{ screen: [0.5, 0.5, -1] }, { away: 400 }, { npc: true }, { dead: true }]) {
    const g = game(o);
    g.frame();
    assert.deepEqual(g.targets(), [], JSON.stringify(o));
  }
});

test('a door under the crosshair comes before an animal beside it', () => {
  const g = game({ crosshair: { getFormID: () => 0x99 } });
  g.frame();
  assert.deepEqual(g.targets(), []);
});
