/** dungeon-doors-service: quest gates, levers that miss their gate, claws nobody can get. */
'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const doors = require('./dungeon-doors-service');

const PLAYER = 0xff000001;
const CELL = 'a1:Skyrim.esm';
let calls;
let notes;
let at;
let entries;
let handler;

beforeEach(() => {
  calls = []; notes = []; at = CELL; entries = [];
  const mp = {
    get: (id, p) => (p === 'onlinePlayers' ? [PLAYER] : p === 'locationalData' ? { cellOrWorldDesc: at } : p === 'inventory' ? { entries } : undefined),
    getIdFromDesc: (d) => parseInt(d, 16),
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    callPapyrusFunction: (kind, cls, fn, self, args) => calls.push([fn, self.desc, args[0].desc || args[0]])
  };
  doors.start({
    mp: () => mp,
    data: () => ({
      open: { [CELL]: [['10:Skyrim.esm', null, null], ['11:Skyrim.esm', '12:Skyrim.esm', null], ['13:Skyrim.esm', null, 'open']] },
      press: { '20:Skyrim.esm': [['21:Skyrim.esm', null, 'open']] },
      claws: { '30:Skyrim.esm': '31:Skyrim.esm' }
    }),
    activationEvents: { subscribe: (n, fn) => { handler = fn; }, unsubscribe() {} },
    notify: (id, text) => notes.push(text),
    logger: { log() {}, error() {} }
  });
});
afterEach(() => doors.stop());

test('quest gates open once, for the first player in the room', () => {
  at = 'b2:Skyrim.esm';
  doors.tick();
  assert.equal(calls.length, 0);
  at = CELL;
  doors.tick();
  doors.tick();
  assert.deepEqual(calls, [
    ['Activate', '10:Skyrim.esm', 'ff000001:Skyrim.esm'],
    ['Activate', '11:Skyrim.esm', '12:Skyrim.esm'],
    ['PlayAnimation', '13:Skyrim.esm', 'open']
  ]);
});

test('a lever that misses its gate opens it, and still does its own thing', () => {
  assert.equal(handler(0x20, PLAYER), undefined);
  assert.deepEqual(calls, [['PlayAnimation', '21:Skyrim.esm', 'open']]);
});

test('the keyhole gives its claw to whoever has none, once', () => {
  assert.equal(handler(0x30, PLAYER), false);
  assert.deepEqual(calls, [['AddItem', 'ff000001:Skyrim.esm', '31:Skyrim.esm']]);
  assert.equal(notes.length, 1);
  entries = [{ baseId: 0x31, count: 1 }];
  assert.equal(handler(0x30, PLAYER), undefined, 'with the claw the door works as always');
  assert.equal(calls.length, 1);
});

test('everything else is left alone', () => {
  assert.equal(handler(0x99, PLAYER), undefined);
  assert.equal(handler(0xff000005, PLAYER), undefined);
  assert.equal(calls.length, 0);
});
