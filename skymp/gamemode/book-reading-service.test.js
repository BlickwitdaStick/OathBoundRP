'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const books = require('./book-reading-service');

const A = 0xff000001;
const REFS = { 0x500: 0x10, 0x501: 0x11, 0x502: 0x12, 0x503: 0x13 };
const TYPES = { 0x10: ['BOOK', 0], 0x11: ['BOOK', 4], 0x12: ['MISC', 0], 0x13: ['BOOK', 0] };

let now;
let sent;
let calls;
let place;
let duringTake;

beforeEach(() => {
  books.shutdown();
  now = 1e6;
  sent = [];
  calls = [];
  duringTake = null;
  place = { pos: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' };
  const api = {
    get: (id, p) => (p === 'baseDesc' ? String(REFS[id] || 0) : p === 'locationalData' ? (id === A ? place : { pos: [50, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' }) : null),
    set: (id, p, v) => sent.push(v),
    getIdFromDesc: Number,
    getDescFromId: (id) => id.toString(16),
    lookupEspmRecordById: (id) => ({ record: { type: TYPES[id][0], fields: [{ type: 'DATA', data: new Uint8Array([TYPES[id][1], 0, 0, 0]) }] } }),
    callPapyrusFunction: (...a) => { calls.push(a); duringTake = books.handleActivation(0x500, A); }
  };
  books.initialize({
    mp: () => api,
    commands: { getActiveCharacterData: (id) => (id === A ? { characterId: 1 } : null) },
    activationEvents: { subscribe() {}, unsubscribe() {} },
    isWritten: (id) => id === 0x13,
    now: () => now,
    logger: { log() {}, error() {} }
  });
});

test('E opens a book and does not pick it up', () => {
  assert.equal(books.handleActivation(0x500, A), false);
  assert.equal(sent[0].ref, 0x500);
  now += 300;
  assert.equal(books.handleActivation(0x500, A), false, 'the game opening it is not another press');
  assert.equal(sent.length, 1);
  now += 5000;
  books.handleActivation(0x500, A);
  assert.equal(sent.length, 2, 'it can be read again');
});

test('tomes, players\' own writing and other things are picked up as before', () => {
  for (const ref of [0x501, 0x502, 0x503]) {
    assert.equal(books.handleActivation(ref, A), undefined);
    assert.equal(books.isReadable(ref), false);
  }
  assert.equal(books.isReadable(0x500), true);
  assert.equal(books.handleActivation(0x500, 0x77), undefined);
});

test('taken in the open book it goes through the normal pick up, once', () => {
  books.onTaken(A, { ref: 0x500 });
  assert.equal(calls.length, 0, 'only a book that was opened');
  books.handleActivation(0x500, A);
  books.onTaken(A, { ref: 0x500 });
  assert.equal(calls[0][2], 'Activate');
  assert.equal(duringTake, undefined, 'that press is left to the others');
  books.onTaken(A, { ref: 0x500 });
  assert.equal(calls.length, 1);
});

test('not from far away', () => {
  books.handleActivation(0x500, A);
  place.pos = [5000, 0, 0];
  books.onTaken(A, { ref: 0x500 });
  assert.equal(calls.length, 0);
});

test('in the game: opened there, and the take is reported', () => {
  const on = {};
  const events = [];
  let opened = 0;
  const ref = { getBaseObject: () => ({ getFormID: () => 0x10 }), activate: (who, only) => { opened += only ? 1 : 0; } };
  const sp = { storage: {}, ObjectReference: { from: (x) => x }, Game: { getFormEx: () => ref, getPlayer: () => ({}) }, on: (n, fn) => { on[n] = fn; } };
  const ctx = { value: { seq: 1, ref: 0x500 }, state: {}, sp, getFormIdInClientFormat: (x) => x };
  const run = new Function('ctx', books.UPDATE_OWNER_SNIPPET);
  run(ctx); run(ctx);
  assert.equal(opened, 1);
  new Function('ctx', books.SOURCE_SNIPPET)({ sp, sendEvent: (e) => events.push(e) });
  const form = (id) => ({ getFormID: () => id });
  on.containerChanged({ oldContainer: null, newContainer: form(0x14), baseObj: form(0x99) });
  on.menuClose({ name: 'Book Menu' });
  on.containerChanged({ oldContainer: null, newContainer: form(0x14), baseObj: form(0x10) });
  on.containerChanged({ oldContainer: null, newContainer: form(0x14), baseObj: form(0x10) });
  assert.deepEqual(events, [{ ref: 0x500 }]);
});
