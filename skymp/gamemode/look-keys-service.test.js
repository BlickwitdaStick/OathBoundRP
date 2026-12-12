const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

const commands = require('./commands');
const { createGroups, MAX_MEMBERS } = require('./core/groups');
const lookKeys = require('./look-keys-service');

const A = 0xff000001;
const B = 0xff000002;
const C = 0xff000003;
const DOOR = 0x0010abcd;

const notes = [];
const chars = new Map([[A, { characterId: 1 }], [B, { characterId: 2 }], [C, { characterId: 3 }]]);
commands.getActiveCharacterData = (id) => chars.get(id) || null;
commands.sendNotification = (id, msg) => notes.push([id, msg]);
commands.getDisplayNameForObserver = (id) => `P${id & 0xf}`;

function fakeHoldstones({ locked = true, keyholder = 1, carriedBy = [] } = {}) {
  const parcel = { id: 7, orgId: 'whiterun', holdId: 'whiterun', name: 'House', keyholders: new Set(keyholder ? [keyholder] : []) };
  const object = { objectId: '99:Skyrim.esm', formId: DOOR, parcelId: 7, kind: 'door', locks: true, locked, keyFormId: 0x900 };
  const calls = [];
  const menus = [];
  return {
    calls,
    menus,
    parcel,
    object,
    getIndex: () => ({
      objectsById: new Map([[DOOR, object]]),
      parcels: new Map([[7, parcel]]),
      ranks: new Map(),
      members: new Map()
    }),
    carries: (actorId, baseId) => baseId === 0x900 && carriedBy.includes(actorId),
    setObjectLocked: async (desc, l) => { calls.push([desc, l]); object.locked = l; return { ok: true, message: l ? 'Locked.' : 'Unlocked.' }; },
    openKeyMenu: (actorId, targetId) => menus.push([actorId, targetId])
  };
}

beforeEach(() => {
  notes.length = 0;
  lookKeys._resetForTest();
});

test('groups: G invites, G back joins, a third joins the same group', () => {
  const g = createGroups();
  assert.equal(g.pressGroup(A, B).result, 'invited');
  const r = g.pressGroup(B, A);
  assert.equal(r.result, 'joined');
  assert.ok(g.sameGroup(A, B));
  assert.equal(g.pressGroup(A, C).result, 'invited');
  assert.equal(g.pressGroup(C, A).result, 'joined');
  assert.deepEqual(g.membersOf(C).sort(), [A, B, C].sort());
  assert.equal(g.pressGroup(A, B).result, 'already');
});

test('groups: leaving down to one member dissolves the group', () => {
  const g = createGroups();
  g.pressGroup(A, B); g.pressGroup(B, A);
  assert.deepEqual(g.leave(A), [B]);
  assert.equal(g.membersOf(B).length, 0);
});

test('groups: a full group refuses more members', () => {
  const g = createGroups();
  const ids = Array.from({ length: MAX_MEMBERS + 1 }, (_, i) => 0xff000100 + i);
  for (let i = 1; i < MAX_MEMBERS; i++) { g.pressGroup(ids[0], ids[i]); g.pressGroup(ids[i], ids[0]); }
  assert.equal(g.membersOf(ids[0]).length, MAX_MEMBERS);
  assert.equal(g.pressGroup(ids[0], ids[MAX_MEMBERS]).result, 'full', 'no invite out of a full group');
});

test('prompt on a player: their name as you know them, E Trade, T Introduce (the keybind), G Group up / Join group', () => {
  lookKeys.configure({ trade: {}, holdstones: null });
  let p = lookKeys.promptFor(A, B);
  assert.equal(p.kind, 'player');
  assert.deepEqual(p.keys.map((k) => k.key), ['E', 'T', 'G']);
  assert.equal(p.keys[1].action, 'look.introduce', 'the UI shows the player key bound to it');
  assert.equal(p.name, null, 'no name source configured');
  lookKeys.configure({ trade: {}, holdstones: null, nameOf: () => '(Jarl of Whiterun)' });
  assert.equal(lookKeys.promptFor(A, B).name, '(Jarl of Whiterun)');
  lookKeys.configure({ trade: {}, holdstones: null });
  assert.equal(p.keys[2].label, 'Group up');
  lookKeys.groups.pressGroup(B, A);
  p = lookKeys.promptFor(A, B);
  assert.equal(p.keys[2].label, 'Join group');
});

function withDoor(type, fn) {
  global.mp = { get: () => '1234:Skyrim.esm', getIdFromDesc: () => 0x1234, set: () => {} };
  const espm = require('./core/espm');
  const old = espm.lookup;
  espm.lookup = () => ({ type });
  return Promise.resolve(fn()).finally(() => {
    espm.lookup = old;
    delete global.mp;
  });
}

test('door: keyholders see G and K, a key carrier sees G, a stranger only E', () => withDoor('DOOR', () => {
  lookKeys.configure({ trade: {}, holdstones: fakeHoldstones({ keyholder: 1, carriedBy: [B] }) });
  assert.deepEqual(lookKeys.promptFor(A, DOOR).keys.map((k) => `${k.key}:${k.label}`), ['E:Open / close', 'G:Unlock', 'K:Keys']);
  assert.deepEqual(lookKeys.promptFor(B, DOOR).keys.map((k) => k.key), ['E', 'G']);
  lookKeys.configure({ trade: {}, holdstones: fakeHoldstones({ keyholder: null }) });
  assert.deepEqual(lookKeys.promptFor(B, DOOR).keys.map((k) => k.key), ['E']);
}));

test('a parcel container gets the same prompt; a plain container only E Open', () => withDoor('CONT', () => {
  lookKeys.configure({ trade: {}, holdstones: fakeHoldstones({ keyholder: 1 }) });
  assert.deepEqual(lookKeys.promptFor(A, DOOR).keys.map((k) => `${k.key}:${k.label}`), ['E:Open', 'G:Unlock', 'K:Keys']);
  assert.deepEqual(lookKeys.promptFor(A, 0x4242, { name: 'Chest' }), { kind: 'use', targetId: 0x4242, name: 'Chest', keys: [{ key: 'E', label: 'Open' }] });
}));

function withTarget(type, { dead = false, editorId = '' } = {}, fn) {
  global.mp = { get: (id, k) => (k === 'isDead' ? dead : '1234:Skyrim.esm'), getIdFromDesc: () => 0x1234, set: () => {} };
  const espm = require('./core/espm');
  const old = espm.lookup;
  espm.lookup = () => ({ type, editorId });
  try { return fn(); } finally { espm.lookup = old; delete global.mp; }
}

const E = (p) => p && p.keys.map((k) => `${k.key}:${k.label}`).join(',');

test('corpses, plants, items, books, furniture and ore veins get their name and E', () => {
  lookKeys.configure({ trade: {}, holdstones: fakeHoldstones() });
  const T = 0x0a0d4be9;
  withTarget('NPC_', { dead: true }, () => {
    const p = lookKeys.promptFor(A, T, { name: 'Boar' });
    assert.equal(p.name, 'Boar');
    assert.equal(E(p), 'E:Search');
  });
  withTarget('NPC_', {}, () => {
    assert.equal(lookKeys.promptFor(A, T, { name: 'Boar', talks: false }), null);
    assert.equal(E(lookKeys.promptFor(A, T, { name: 'Lydia', talks: true })), 'E:Talk');
  });
  withTarget('FLOR', {}, () => assert.equal(E(lookKeys.promptFor(A, T, { name: 'Blue Mountain Flower' })), 'E:Harvest'));
  withTarget('TREE', {}, () => assert.equal(E(lookKeys.promptFor(A, T, {})), 'E:Harvest'));
  withTarget('INGR', {}, () => assert.equal(E(lookKeys.promptFor(A, T, {})), 'E:Take'));
  withTarget('WEAP', {}, () => assert.equal(E(lookKeys.promptFor(A, T, {})), 'E:Take'));
  withTarget('BOOK', {}, () => assert.equal(E(lookKeys.promptFor(A, T, {})), 'E:Read'));
  withTarget('FURN', {}, () => assert.equal(E(lookKeys.promptFor(A, T, {})), 'E:Use'));
  withTarget('ACTI', { editorId: 'MineOreIron' }, () => assert.equal(E(lookKeys.promptFor(A, T, {})), 'E:Mine'));
  withTarget('ACTI', { editorId: 'CWMapTable' }, () => assert.equal(E(lookKeys.promptFor(A, T, {})), 'E:Use'));
  withTarget('STAT', {}, () => assert.equal(lookKeys.promptFor(A, T, { name: 'Rock' }), null));
  withTarget('FLOR', {}, () => assert.equal(lookKeys.promptFor(A, T, { name: 'x'.repeat(100) }).name.length, 60));
});

test('E on a corpse or plant is left to Skyrim', async () => {
  lookKeys.configure({ trade: {}, holdstones: fakeHoldstones() });
  global.mp = { get: () => '1234:Skyrim.esm', getIdFromDesc: () => 0x1234, set: () => {} };
  const espm = require('./core/espm');
  const old = espm.lookup;
  espm.lookup = () => ({ type: 'FLOR' });
  try {
    await lookKeys.handleKey(A, 'E', 0x4242);
    assert.equal(notes.length, 0);
  } finally { espm.lookup = old; delete global.mp; }
});

test('the target event keeps the name for later republishes of the same target', () => {
  lookKeys.configure({ trade: {}, holdstones: fakeHoldstones() });
  const sets = [];
  global.mp = { get: () => '1234:Skyrim.esm', getIdFromDesc: () => 0x1234, set: (id, k, v) => sets.push(v) };
  const espm = require('./core/espm');
  const old = espm.lookup;
  espm.lookup = () => ({ type: 'FLOR' });
  try {
    lookKeys.publishPrompt(A, 0x4242, { name: 'Lavender', talks: false });
    lookKeys.publishPrompt(A, 0x4242);
    assert.equal(sets[1].name, 'Lavender');
    lookKeys.publishPrompt(A, 0x4343);
    assert.equal(sets[2].name, undefined);
  } finally { espm.lookup = old; delete global.mp; }
});

test('G toggles only this lock; K opens its key menu; a stranger does nothing', () => withDoor('DOOR', async () => {
  const hs = fakeHoldstones({ keyholder: 1 });
  lookKeys.configure({ trade: {}, holdstones: hs });
  await lookKeys.handleKey(B, 'G', DOOR);
  await lookKeys.handleKey(B, 'K', DOOR);
  assert.deepEqual(hs.calls, []);
  assert.deepEqual(hs.menus, []);
  await lookKeys.handleKey(A, 'G', DOOR);
  assert.deepEqual(hs.calls, [['99:Skyrim.esm', false]]);
  await lookKeys.handleKey(A, 'K', DOOR);
  assert.deepEqual(hs.menus, [[A, DOOR]]);
}));

test('E on a player requests a trade, or accepts theirs', async () => {
  const calls = [];
  const sessions = new Map();
  const trade = {
    STATES: { REQUESTED: 'requested' },
    _sessionOf: (id) => sessions.get(id) || null,
    requestTrade: (a, b) => calls.push(['request', a, b]),
    acceptTrade: (a) => calls.push(['accept', a])
  };
  lookKeys.configure({ trade, holdstones: null });
  await lookKeys.handleKey(A, 'E', B);
  sessions.set(B, { state: 'requested', a: { actorId: A }, b: { actorId: B } });
  await lookKeys.handleKey(B, 'E', A);
  assert.deepEqual(calls, [['request', A, B], ['accept', B]]);
});

test('G on players sends the invite and the join notices', async () => {
  lookKeys.configure({ trade: {}, holdstones: null });
  await lookKeys.handleKey(A, 'G', B);
  assert.ok(notes.some(([id, m]) => id === B && /wants to group up/.test(m)));
  await lookKeys.handleKey(B, 'G', A);
  assert.ok(lookKeys.groups.sameGroup(A, B));
  assert.ok(notes.some(([id, m]) => id === A && /joined your group/.test(m)));
});

test('keys not on the prompt are ignored (I on a door)', async () => {
  const hs = fakeHoldstones();
  lookKeys.configure({ trade: {}, holdstones: hs });
  await lookKeys.handleKey(A, 'I', DOOR);
  assert.deepEqual(hs.calls, []);
});

test('client snippets are valid JavaScript', () => {
  for (const src of [lookKeys.SOURCE_SNIPPET, lookKeys.PROMPT_UPDATE_OWNER, lookKeys.COMPASS_UPDATE_OWNER]) {
    assert.doesNotThrow(() => new Function('ctx', src));
  }
});

test('compass snippet turns positions into bearings relative to facing', () => {
  let js = null;
  const ctx = {
    state: {},
    value: { members: [{ name: 'East', x: 1000, y: 0 }, { name: 'North', x: 0, y: 1000 }] },
    sp: {
      browser: { executeJavaScript: (s) => { js = s; } },
      Game: { getPlayer: () => ({ getPositionX: () => 0, getPositionY: () => 0, getAngleZ: () => 90 }) }
    }
  };
  new Function('ctx', lookKeys.COMPASS_UPDATE_OWNER)(ctx);
  const list = JSON.parse(js.slice(js.indexOf('(') + 1, js.lastIndexOf(')')));
  assert.equal(list.find((m) => m.name === 'East').rel, 0);
  assert.equal(list.find((m) => m.name === 'North').rel, -90);
});

test('K Actions shows on a player only when the menu has actions for the viewer, and opens it', async () => {
  const opened = [];
  let count = 0;
  lookKeys.configure({ trade: {}, holdstones: fakeHoldstones(), playerActions: { count: async () => count, open: async (a, t) => opened.push([a, t]) } });
  global.mp = { get: () => null, set: () => {} };
  try {
    lookKeys.publishPrompt(A, B);
    await new Promise((r) => setImmediate(r));
    assert.ok(!lookKeys.promptFor(A, B).keys.some((k) => k.key === 'K'));
    count = 3;
    lookKeys.publishPrompt(A, B);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(lookKeys.promptFor(A, B).keys.at(-1), { key: 'K', label: 'Actions' });
    await lookKeys.handleKey(A, 'K', B);
    assert.deepEqual(opened, [[A, B]]);
  } finally { delete global.mp; }
});

test('a downed player: H Help up comes first, and H rescues them', async () => {
  const rescued = [];
  const death = { isDowned: (characterId) => characterId === 2, rescueTarget: async (a, b) => { rescued.push([a, b]); } };
  lookKeys.configure({ trade: {}, holdstones: null, death });
  const p = lookKeys.promptFor(A, B);
  assert.deepEqual(p.keys.map((k) => k.key), ['H', 'E', 'T', 'G']);
  assert.equal(p.keys[0].label, 'Help up');
  assert.deepEqual(lookKeys.promptFor(A, C).keys.map((k) => k.key), ['E', 'T', 'G'], 'standing players get no H');
  await lookKeys.handleKey(A, 'H', B);
  assert.deepEqual(rescued, [[A, B]]);
  await lookKeys.handleKey(A, 'H', C);
  assert.equal(rescued.length, 1, 'H on a standing player does nothing');
});
