'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const client = require('./tamed-client');

test('getting on and off a mount is told once each', () => {
  const sent = [];
  let up = false;
  let frame = null;
  let now = 1000;
  const ctx = { state: {}, sendEvent: (e) => sent.push(e), sp: { storage: {}, Game: { getPlayer: () => ({ isOnMount: () => up }) }, on: (e, f) => { if (e === 'update') frame = f; } } };
  new Function('ctx', 'Date', client.SOURCE)(ctx, { now: () => now });
  const go = () => { now += 250; frame(); };
  go(); up = true; go(); go();
  up = false; go(); up = true; go(); go();
  assert.deepEqual(sent.length, 2, 'a moment without it while climbing up is not getting off');
  up = false; go(); go(); go(); go(); go();
  assert.deepEqual(sent, [{ kind: 'hello' }, { kind: 'mount', on: true }, { kind: 'mount', on: false }]);
});

/** A rider on a mount in a stand-in game. */
function rider({ dismounts = true, menu = null, upFor = 3250 } = {}) {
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
  g.pass(upFor);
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

test('E again while still climbing up does not undo it', () => {
  const g = rider({ upFor: 1000 });
  g.press();
  g.pass(4000);
  assert.deepEqual(g.calls, []);
  g.press();
  assert.deepEqual(g.calls, ['dismount']);
});

/** The ride script on the ground next to the animal. */
function gettingOn(storage) {
  const g = { now: 1000, up: false, calls: [] };
  const pl = { isOnMount: () => g.up, isWeaponDrawn: () => false, getSitState: () => 0 };
  const animal = { is3DLoaded: () => true, isDead: () => false, isBeingRidden: () => false, stopTranslation() {}, clearKeepOffsetFromActor() {}, setDontMove() {}, blockActivation() {}, activate: () => g.calls.push(g.now) };
  const sp = { Game: { getPlayer: () => pl, getFormEx: (id) => id }, ObjectReference: { from: () => animal }, Actor: { from: () => animal }, storage, printConsole: (...a) => g.calls.push(a.join(' ')) };
  const ctx = { state: {}, value: { mount: 0x500, at: 1, up: false }, sp, getFormIdInClientFormat: (id) => id };
  const run = new Function('ctx', 'Date', client.RIDE_UPDATE);
  g.pass = (ms) => { for (let i = 0; i < ms; i += 100) { g.now += 100; run(ctx, { now: () => g.now }); } };
  return g;
}

test('the player gets on only once the animal stands for its rider, and is told why when it fails', () => {
  const storage = { hosted: [0x500] };
  const g = gettingOn(storage);
  g.pass(1000);
  assert.equal(g.calls.length, 0);
  storage.obRidden = 0x500;
  g.pass(400);
  assert.equal(g.calls.length, 1);
  g.pass(9000);
  assert.match(storage.obRideWhy, /did not let the player on, sit state 0/);
  const other = { hosted: [] };
  const h = gettingOn(other);
  h.pass(9000);
  assert.equal(h.calls.length, 0);
  assert.match(other.obRideWhy, /does not run the animal/);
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
