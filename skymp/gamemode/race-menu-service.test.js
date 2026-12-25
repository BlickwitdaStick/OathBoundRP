'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const raceMenu = require('./race-menu-service');
require('./core/unfinished-characters')._setDeps({ db: { query: async () => [] } });

function game() {
  const g = { menus: new Set(), shown: 0 };
  g.sp = { storage: {}, Ui: { isMenuOpen: (n) => g.menus.has(n) }, Game: { showRaceMenu: () => { g.shown++; } } };
  g.ctx = { sp: g.sp, state: {}, value: 'ff000abc:' + Date.now() };
  g.run = new Function('ctx', raceMenu.UPDATE_OWNER);
  return g;
}

test('the race menu waits out the loading screen, then opens once', () => {
  const g = game();
  g.menus.add('Loading Menu');
  g.run(g.ctx); g.run(g.ctx);
  assert.equal(g.shown, 0);
  g.menus.clear();
  g.run(g.ctx); g.run(g.ctx);
  assert.equal(g.shown, 0, 'just loaded');
  g.ctx.state.rmAt = Date.now() - raceMenu.SETTLE_MS - 1;
  g.run(g.ctx); g.run(g.ctx);
  assert.equal(g.shown, 1);
});

test('a race menu already open counts as shown', () => {
  const g = game();
  g.menus.add('RaceSex Menu');
  g.run(g.ctx);
  g.menus.clear();
  g.ctx.state.rmAt = Date.now() - raceMenu.SETTLE_MS - 1;
  g.run(g.ctx);
  assert.equal(g.shown, 0);
});

test('open sets the property and clears it once the look changes', () => {
  raceMenu._reset();
  const sets = []; let look = null; const made = [];
  global.mp = {
    makeProperty: (n) => made.push(n),
    set: (id, n, v) => sets.push([id, n, v]),
    get: () => look
  };
  try {
    assert.equal(raceMenu.open(0xff000abc), true);
    assert.deepEqual(made, [raceMenu.PROPERTY]);
    assert.equal(sets.length, 1);
    assert.ok(sets[0][2]);
  } finally {
    raceMenu.shutdown();
    delete global.mp;
  }
});

test('a load that closes the race menu right after it opened (the switch to the new body) shows it again', () => {
  const g = game();
  g.menus.add('RaceSex Menu');
  g.run(g.ctx);
  g.menus.clear();
  g.menus.add('Loading Menu');
  g.run(g.ctx);
  g.menus.clear();
  g.run(g.ctx);
  assert.equal(g.shown, 0, 'waits for the load to settle');
  g.ctx.state.rmAt = Date.now() - raceMenu.SETTLE_MS - 1;
  g.run(g.ctx);
  assert.equal(g.shown, 1, 'shown again');
});

test('a load long after the race menu was used does not bring it back', () => {
  const g = game();
  g.menus.add('RaceSex Menu');
  g.run(g.ctx);
  g.sp.storage.obRaceMenuOpenAt = Date.now() - 60000;
  g.menus.clear();
  g.menus.add('Loading Menu');
  g.run(g.ctx);
  g.menus.clear();
  g.ctx.state.rmAt = Date.now() - raceMenu.SETTLE_MS - 1;
  g.run(g.ctx);
  assert.equal(g.shown, 0);
});

test('a request left on the body from long ago does not open the menu', () => {
  const g = game();
  g.ctx.value = 'ff000abc:' + (Date.now() - 2 * 60 * 60 * 1000);
  g.run(g.ctx);
  g.ctx.state.rmAt = Date.now() - raceMenu.SETTLE_MS - 1;
  g.run(g.ctx); g.run(g.ctx);
  assert.equal(g.shown, 0);
});
