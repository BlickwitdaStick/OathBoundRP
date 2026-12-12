const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

const commands = require('./commands');
const theft = require('./world-theft-service');

const PLAYER = 0xff000010;
const notes = [];
const bounties = [];
commands.getActiveCharacterData = (id) => (id === PLAYER ? { characterId: 7 } : null);
commands.sendNotification = (id, msg) => notes.push(msg);
commands.broadcastProximityMessage = () => {};

const xown = (id) => ({ type: 'XOWN', data: Uint8Array.from([id & 0xff, (id >> 8) & 0xff, (id >> 16) & 0xff, (id >>> 24) & 0xff]) });
const data = (v) => ({ type: 'DATA', data: Uint8Array.from([v & 0xff, (v >> 8) & 0xff, 0, 0, 0, 0, 0, 0]) });

let clock = 0;
function setup({ type = 'INGR', refFields = [], cellFields = [], mastered = true } = {}) {
  clock += 10000;
  const records = new Map([[0x100, refFields], [0x200, cellFields], [0x50, [data(40)]]]);
  theft.configure({
    mp: {
      get: (id, prop) => (prop === 'baseDesc' ? '50:Skyrim.esm' : prop === 'locationalData' ? { cellOrWorldDesc: '200:Skyrim.esm', pos: [0, 0, 0] } : null),
      getIdFromDesc: (desc) => parseInt(desc, 16)
    },
    espm: { lookup: () => ({ type, editorId: 'X' }), fieldsOf: (id) => records.get(id) || [] },
    holdAt: () => 'Whiterun Hold',
    addBounty: async (...a) => { bounties.push(a); },
    hasMastered: () => mastered,
    commands,
    logger: { log() {}, error() {} },
    now: () => clock
  });
}

beforeEach(() => { notes.length = 0; bounties.length = 0; });

test('an unowned item is free to take', async () => {
  setup();
  assert.equal(theft.onActivate(0x100, PLAYER), undefined);
  await new Promise((r) => setImmediate(r));
  assert.equal(bounties.length, 0);
});

test('an item owned by someone is theft: allowed, with a bounty in the hold worth the item', async () => {
  setup({ refFields: [xown(0x1a675)] });
  assert.equal(theft.onActivate(0x100, PLAYER), undefined);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(bounties[0].slice(0, 3), ['whiterun', 7, 40]);
  assert.match(notes[0], /stole/);
});

test('an item in an owned cell is theft; the player faction owning it is not', async () => {
  setup({ cellFields: [xown(0x1a675)] });
  theft.onActivate(0x100, PLAYER);
  await new Promise((r) => setImmediate(r));
  assert.equal(bounties.length, 1);
  bounties.length = 0;
  setup({ cellFields: [xown(0xdb1)] });
  theft.onActivate(0x100, PLAYER);
  await new Promise((r) => setImmediate(r));
  assert.equal(bounties.length, 0);
});

test('plants need Alchemy mastered', () => {
  setup({ type: 'FLOR', mastered: false });
  assert.equal(theft.onActivate(0x100, PLAYER), false);
  assert.match(notes[0], /Alchemy/);
  setup({ type: 'FLOR', mastered: true });
  assert.equal(theft.onActivate(0x100, PLAYER), undefined);
  setup({ type: 'FLOR', mastered: null });
  assert.equal(theft.onActivate(0x100, PLAYER), undefined, 'skills not loaded yet: not blocked');
});

test('dropped items and non-players are ignored', () => {
  setup({ refFields: [xown(0x1a675)] });
  assert.equal(theft.onActivate(0xff000123, PLAYER), undefined);
  assert.equal(theft.onActivate(0x100, 0x14), undefined);
});

test('one pickup per cooldown: a second grab right after is blocked', () => {
  setup();
  assert.equal(theft.onActivate(0xff000200, PLAYER), undefined);
  clock += 300;
  assert.equal(theft.onActivate(0xff000201, PLAYER), false);
  clock += theft.PICKUP_COOLDOWN_MS;
  assert.equal(theft.onActivate(0xff000201, PLAYER), undefined);
});
