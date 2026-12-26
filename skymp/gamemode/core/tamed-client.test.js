'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const client = require('./tamed-client');

test('getting on and off a mount is told once each', () => {
  const sent = [];
  let up = false;
  let frame = null;
  const ctx = { state: {}, sendEvent: (e) => sent.push(e), sp: { Game: { getPlayer: () => ({ isOnMount: () => up }) }, on: (e, f) => { if (e === 'update') frame = f; } } };
  new Function('ctx', client.SOURCE)(ctx);
  const go = () => { ctx.state.obAnimals.at = 0; frame(); };
  go(); up = true; go(); go(); up = false; go();
  assert.deepEqual(sent, [{ kind: 'hello' }, { kind: 'mount', on: true }, { kind: 'mount', on: false }]);
});

/** A rider on a mount in a stand-in game. */
function rider({ dismounts = true, menu = null } = {}) {
  const g = { up: true, calls: [], now: 1000, on: {} };
  const pl = { isOnMount: () => g.up, dismount: () => { g.calls.push('dismount'); if (dismounts) g.up = false; } };
  const mount = { blockActivation: (on) => g.calls.push(on ? 'block' : 'unblock'), activate: () => { g.calls.push('activate'); g.up = false; } };
  const sp = {
    Game: { getPlayer: () => pl, getFormEx: (id) => id }, ObjectReference: { from: (id) => (id === 0x500 ? mount : null) },
    Ui: { isTextInputEnabled: () => false, isMenuOpen: (m) => m === menu }, browser: { isFocused: () => false },
    storage: {}, on: (e, f) => { g.on[e] = f; }, once: (e, f) => f(), printConsole: (...a) => g.calls.push(a.join(' '))
  };
  const FakeDate = { now: () => g.now };
  // The ride script has a state of its own; it is already up here.
  new Function('ctx', 'Date', client.RIDE_UPDATE)({ state: {}, value: { mount: 0x500, at: 1 }, sp }, FakeDate);
  new Function('ctx', 'Date', client.SOURCE)({ state: {}, sendEvent() {}, sp, getFormIdInClientFormat: (id) => id }, FakeDate);
  g.pass = (ms) => { for (let i = 0; i < ms; i += 250) { g.now += 250; g.on.update(); } };
  g.press = (e = { device: 0, code: 18, isDown: true }) => g.on.buttonEvent(e);
  g.pass(250);
  return g;
}

test('E gets the rider off', () => {
  const g = rider();
  g.press();
  g.pass(5000);
  assert.deepEqual(g.calls, ['dismount']);
  g.press();
  assert.deepEqual(g.calls, ['dismount'], 'E on foot does nothing here');
});

test('a rider who stays up is taken off through the mount, once per press', () => {
  const g = rider({ dismounts: false });
  g.press(); g.press();
  g.pass(2000);
  assert.deepEqual(g.calls, ['dismount']);
  g.pass(3000);
  assert.deepEqual(g.calls, ['dismount', 'unblock', 'activate', 'block']);
});

test('E in a menu, other keys and a released E keep the rider up', () => {
  const g = rider({ menu: 'InventoryMenu' });
  g.press();
  const h = rider();
  h.press({ device: 0, code: 34, isDown: true });
  h.press({ device: 0, code: 18, isDown: false });
  assert.deepEqual([...g.calls, ...h.calls], []);
  h.press({ device: 2, code: 4096, isDown: true, userEventName: 'Activate' });
  assert.deepEqual(h.calls, ['dismount'], 'a gamepad works too');
});
