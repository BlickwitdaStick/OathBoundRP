'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const select = require('./character-select-service');

const ACTOR = 0xff000020;

function setup() {
  const t = { now: 1000000, left: 0 };
  select._sessions.clear();
  select._lastLogout.clear();
  select._setDeps({
    mp: () => ({ isConnected: (u) => u === 1, getUserActor: () => ACTOR }),
    activeCharacter: () => ({ characterId: 7, accountId: 42, profileId: 1 }),
    characterState: () => ({ get: () => null }),
    leaveWorld: () => { t.left++; },
    db: { query: async () => [] },
    pushModal: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    now: () => t.now,
    logger: { log() {}, error() {}, warn() {} }
  });
  return t;
}

test('logout works once, then waits 5 minutes', () => {
  const t = setup();
  assert.equal(select.logout(ACTOR).ok, true);
  select._sessions.clear();
  t.now += 60000;
  const second = select.logout(ACTOR);
  assert.equal(second.ok, false);
  assert.match(second.message, /log out again in 4m/);
  assert.equal(t.left, 1);
  t.now += 4 * 60000;
  assert.equal(select.logout(ACTOR).ok, true);
  assert.equal(t.left, 2);
});
