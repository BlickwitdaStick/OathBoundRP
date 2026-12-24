'use strict';
const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const rules = require('./core/lockpicking-rules');
const worldLocks = require('./core/world-locks');
const service = require('./lockpicking-service');
const openLocks = require('./door-break-service');
const look = require('./look-keys-service');

const THIEF = 0xff000010;
const OTHER = 0xff000020;
const CHEST = 0x0c01;
const KEY_ONLY = 0x0c02;
const DOOR = 0x0d01;
const EXIT = 0x0d02;
const OUTSIDE = 0x0d03;
const PARCEL_CHEST = 0x0e01;
const KEY = 0x0f01;
const PICK = service.LOCKPICK;
const KEYLESS = [0, 0, 0, 0];
const xloc = (level, key = KEYLESS) => ({ type: 'REFR', fields: [{ type: 'XLOC', data: [level, 0, 0, 0, ...key, 0] }] });

let t;
function setup({ level = 99, picks = 3, staff = false, distance = 100, parcelTier = 2, worldLockTypes = ['CONT', 'DOOR'], perk = false } = {}) {
  service._resetForTest();
  openLocks._resetForTest();
  t = { now: 1e6, notes: [], modals: [], reports: [], audits: [], sets: [], packs: { [THIEF]: [[PICK, picks]], [OTHER]: [[PICK, 1]] }, distance, downed: false, open: {}, level, staff, hit: null };
  const records = {
    [CHEST]: xloc(50, [1, 0x0f, 0, 0]), [KEY_ONLY]: xloc(255), [DOOR]: xloc(25), [EXIT]: xloc(100), [OUTSIDE]: xloc(100), [PARCEL_CHEST]: xloc(100),
    0x100: { type: 'DOOR' }, 0x200: { type: 'CONT' }, 0x300: { type: 'CELL' }, 0x400: { type: 'WRLD' }
  };
  const base = { [CHEST]: 200, [KEY_ONLY]: 200, [PARCEL_CHEST]: 200, [DOOR]: 100, [EXIT]: 100, [OUTSIDE]: 100 };
  const place = { [EXIT]: 300, [OUTSIDE]: 400 };
  const api = {
    lookupEspmRecordById: (id) => (records[id] ? { record: records[id], toGlobalRecordId: (x) => x } : {}),
    getIdFromDesc: (d) => parseInt(d, 16),
    get: (id, key) => {
      if (key === 'baseDesc') return base[id] ? `${base[id]}:Skyrim.esm` : null;
      if (key === 'locationalData') return place[id] ? { cellOrWorldDesc: `${place[id]}:Skyrim.esm` } : null;
      if (key === 'inventory') return { entries: (t.packs[id] || []).map(([baseId, count]) => ({ baseId, count })) };
      if (key === 'isOpen') return Boolean(t.open[id]);
      return null;
    },
    set: (id, key, value) => t.sets.push([id, key, value])
  };
  const commands = {
    getActiveCharacterData: (a) => (a === THIEF ? { characterId: 1, accountId: 9 } : a === OTHER ? { characterId: 2, accountId: 8 } : null),
    listActiveActorIds: () => [],
    sendNotification: (a, m) => t.notes.push(m)
  };
  const parcelObject = { formId: PARCEL_CHEST, kind: 'container', parcelId: 7, locks: true, locked: true, lockTier: parcelTier };
  const partner = { [EXIT]: OUTSIDE, [OUTSIDE]: EXIT };
  const holdstones = {
    getIndex: () => ({ objectsById: new Map([[PARCEL_CHEST, parcelObject]]), objectsByDesc: new Map() }),
    findTeleportPartner: (id) => (partner[id] ? `${partner[id].toString(16)}:Skyrim.esm` : null),
    carries: (a, id) => (t.packs[a] || []).some(([b, n]) => b === id && n > 0),
    takeLockItem: async (a, c, id) => {
      const e = t.packs[a].find(([b, n]) => b === id && n > 0);
      if (e) e[1]--;
      return Boolean(e);
    }
  };
  t.parcelObject = parcelObject;
  openLocks.configure({ mp: () => api, commands, holdstones: () => holdstones, now: () => t.now, logger: { log() {}, error() {} } });
  service.initialize({
    mp: () => api, commands, holdstones: () => holdstones, worldLockTypes,
    activationEvents: { subscribe() {}, unsubscribe() {} },
    hitEvents: { onEachHit: (fn) => { t.hit = fn; return () => {}; } },
    range: { assertRange: () => ({ ok: t.distance <= 300 }) },
    lookKeys: () => ({ lookingAt: () => 0 }),
    pushModal: (a, type, data) => t.modals.push([type, data]),
    skillLevel: async () => t.level,
    hasPerk: async () => perk,
    report: (r) => t.reports.push(r),
    isDowned: () => t.downed,
    isStaff: () => t.staff,
    animate() {},
    audit: (a, d) => t.audits.push(d),
    random: () => 0.5,
    now: () => t.now,
    setTimeout: () => 0,
    clearTimeout() {},
    logger: { log() {}, error() {} }
  });
}

const last = () => t.modals[t.modals.length - 1];
async function turnAt(pos) { t.now += service.MIN_TURN_MS; await service.turn(THIEF, pos); }
beforeEach(() => setup());

test('levels from the plugins are tiers; a lock only a key opens stays open', () => {
  assert.deepEqual([0, 1, 25, 50, 75, 100, 255].map(worldLocks.tierOfLevel), [0, 0, 1, 2, 3, 4, null]);
  assert.equal(service.lockOn(CHEST).tier, 2);
  assert.equal(service.lockOn(KEY_ONLY), null);
  assert.equal(service.lockOn(PARCEL_CHEST).tier, 2, 'the parcel lock counts, not the plugin lock');
});

test('E on a locked world chest is refused; its key opens it; NPCs and levers are not asked', () => {
  assert.equal(service.handleActivation(CHEST, THIEF), false);
  assert.match(t.notes[0], /locked \(Adept\)\. Press G/);
  t.packs[THIEF] = [];
  service.handleActivation(CHEST, THIEF);
  assert.match(t.notes[1], /You need a lockpick/);
  t.packs[THIEF] = [[KEY, 1]];
  assert.equal(service.handleActivation(CHEST, THIEF), undefined);
  assert.equal(service.handleActivation(CHEST, 0x1234), undefined);
  assert.equal(service.handleActivation(PARCEL_CHEST, THIEF), undefined, 'holdstone-service answers for parcels');
});

test('nobody is locked in: the way out opens, and an open door can be closed', () => {
  assert.equal(service.handleActivation(EXIT, THIEF), undefined);
  assert.equal(service.handleActivation(OUTSIDE, THIEF), false);
  assert.equal(service.handleActivation(DOOR, THIEF), false);
  t.open[DOOR] = true;
  assert.equal(service.handleActivation(DOOR, THIEF), undefined);
});

test('the world\'s doors open for everyone unless WORLD_LOCKS=all; its chests stay locked', () => {
  setup({ worldLockTypes: worldLocks.lockedTypes('1') });
  for (const door of [DOOR, OUTSIDE, EXIT]) assert.equal(service.handleActivation(door, THIEF), undefined);
  assert.equal(service.handleActivation(CHEST, THIEF), false);
  assert.deepEqual(worldLocks.lockedTypes(undefined), ['CONT']);
  assert.deepEqual(worldLocks.lockedTypes('all'), ['CONT', 'DOOR']);
});

test('WORLD_LOCKS=0 opens the world, not the parcels', () => {
  setup({ worldLockTypes: worldLocks.lockedTypes('0') });
  assert.equal(service.handleActivation(CHEST, THIEF), undefined);
  assert.ok(service.lockOn(PARCEL_CHEST));
});

test('turning at the right spot opens the lock for everyone, for ten minutes in a parcel', async () => {
  await service.start(THIEF, PARCEL_CHEST);
  assert.deepEqual(last(), ['lockpicking:open', { lock: 'Adept', picks: 3 }]);
  await turnAt(0.5);
  assert.deepEqual(last(), ['lockpicking:done', { opened: true }]);
  assert.equal(service.lockOn(PARCEL_CHEST), null);
  assert.equal(openLocks.isPicked(PARCEL_CHEST), true);
  assert.deepEqual(t.reports.map((r) => [r.characterId, r.skill, r.amount]), [[1, 'stealth', 40]]);
  assert.match(t.audits[0], /picked lock=0xe01 parcel=7 tier=Adept/);
  t.now += service.PARCEL_OPEN_MS + 1;
  assert.ok(service.lockOn(PARCEL_CHEST), 'the lock is back');
});

test('the same lock teaches once an hour', async () => {
  const pick = async () => { await service.start(THIEF, PARCEL_CHEST); await turnAt(0.5); openLocks.closePicked(PARCEL_CHEST); };
  await pick();
  await pick();
  assert.equal(t.reports.length, 1);
  t.now += service.EXP_AGAIN_MS;
  await pick();
  assert.equal(t.reports.length, 2);
});

test('failed turns wear the pick until it breaks, the last one ends it, and the spot is never sent', async () => {
  setup({ level: 40, picks: 1 });
  await service.start(THIEF, CHEST);
  let turns = 0;
  while (service._sessions.has(THIEF) && turns < 20) { await turnAt(0); turns++; }
  assert.equal(turns, 4);
  assert.equal(t.packs[THIEF][0][1], 0);
  assert.match(t.notes.pop(), /last lockpick breaks/);
  assert.ok(service.lockOn(CHEST));
  assert.deepEqual([...new Set(t.modals.flatMap(([, d]) => Object.keys(d)))].sort(), ['broke', 'lock', 'opened', 'picks', 'turn']);
});

test('the lock needs its tier of Stealth; anyone may try a Novice lock', async () => {
  setup({ level: 39 });
  await service.start(THIEF, CHEST);
  assert.match(t.notes[0], /an Adept lock\. You need Adept Stealth/);
  assert.equal(service._sessions.size, 0);
  setup({ level: 0, parcelTier: 0 });
  await service.start(THIEF, PARCEL_CHEST);
  assert.equal(service._sessions.size, 1);
});

test('too fast, bad positions, too far, a blow and being downed', async () => {
  await service.start(THIEF, CHEST);
  await turnAt(0);
  await service.turn(THIEF, 0.5);
  assert.ok(service.lockOn(CHEST), 'a second turn at once does not count');
  for (const bad of [undefined, 'x', NaN, 2, null]) await turnAt(bad);
  assert.ok(service.lockOn(CHEST));
  t.distance = 900;
  await turnAt(0.5);
  assert.ok(service.lockOn(CHEST));
  assert.equal(service._sessions.size, 0);
  t.distance = 100;
  await service.start(THIEF, CHEST);
  t.hit({ aggressor: OTHER, target: THIEF });
  assert.equal(service._sessions.size, 0);
  await service.start(THIEF, CHEST);
  t.downed = true;
  await turnAt(0.5);
  assert.ok(service.lockOn(CHEST));
});

test('one player at a lock at a time', async () => {
  await service.start(THIEF, CHEST);
  await service.start(OTHER, CHEST);
  assert.match(t.notes.pop(), /already at this lock/);
  service.forget(THIEF);
  await service.start(OTHER, CHEST);
  assert.ok(service._sessions.has(OTHER));
});

test('staff open a world lock with G when they carry no lockpick', async () => {
  setup({ picks: 0, staff: true });
  assert.equal(service.pickLabel(THIEF, CHEST), 'Unlock (staff)');
  await service.start(THIEF, CHEST);
  assert.equal(service.lockOn(CHEST), null);
  assert.equal(t.reports.length, 0);
  setup({ picks: 0 });
  assert.equal(service.pickLabel(THIEF, CHEST), null);
});

test('Stealth and the perk of the tier widen the spot and spare the picks', () => {
  const lock = (o) => rules.makeLock({ tier: 3, random: () => 0.5, ...o });
  assert.ok(lock({ level: 99 }).half > lock({ level: 60 }).half);
  assert.ok(lock({ level: 60, perk: true }).half > lock({ level: 60 }).half);
  assert.ok(lock({ level: 60, perk: true }).turns > lock({ level: 60 }).turns);
  const trees = require('./core/skill-trees');
  rules.PERKS.forEach((code, tier) => assert.equal(trees.findNode('stealth', code).tier, tier));
  assert.deepEqual(rules.LOCKS.map((l) => l.name), require('./core/parcel-locks').LOCK_TIERS.map((l) => l.name));
});

test('look keys: G picks for a stranger, and locks a picked lock again for its keyholder', async () => {
  const realMp = global.mp;
  const commands = require('./commands');
  const real = commands.getActiveCharacterData;
  const said = [];
  const realSay = commands.sendNotification;
  commands.getActiveCharacterData = (a) => (a === THIEF ? { characterId: 1 } : null);
  commands.sendNotification = (a, m) => said.push(m);
  global.mp = { get: (id, k) => (k === 'baseDesc' ? '200:Skyrim.esm' : null), getIdFromDesc: (d) => parseInt(d, 16), set() {}, lookupEspmRecordById: (id) => (id === 0x200 ? { record: { id, type: 'CONT', editorId: 'Chest', fields: [] } } : {}) };
  try {
    let keyholder = false;
    const started = [];
    const index = { objectsById: new Map([[PARCEL_CHEST, t.parcelObject]]), objectsByDesc: new Map(), parcels: new Map([[7, { id: 7, get keyholders() { return new Set(keyholder ? [1] : []); } }]]) };
    let picked = false;
    look._resetForTest();
    look.configure({
      trade: {}, holdstones: { getIndex: () => index, carries: () => false, setObjectLocked: async () => { throw new Error('not now'); } },
      locks: { pickLabel: () => 'Pick lock (Adept)', start: async (a, id) => started.push(id), isPicked: () => picked, closePicked: () => { const was = picked; picked = false; return was; } }
    });
    const labels = () => look.promptFor(THIEF, PARCEL_CHEST).keys.map((k) => k.label);
    assert.deepEqual(labels(), ['Open', 'Pick lock (Adept)']);
    await look.handleKey(THIEF, 'G', PARCEL_CHEST);
    assert.deepEqual(started, [PARCEL_CHEST]);
    keyholder = true;
    picked = true;
    assert.deepEqual(labels(), ['Open', 'Lock', 'Keys']);
    await look.handleKey(THIEF, 'G', PARCEL_CHEST);
    assert.deepEqual(said, ['Locked.']);
    assert.deepEqual(labels(), ['Open', 'Unlock', 'Keys']);
  } finally {
    commands.getActiveCharacterData = real;
    commands.sendNotification = realSay;
    if (realMp === undefined) delete global.mp; else global.mp = realMp;
    look._resetForTest();
  }
});

test('a panel that lost the keyboard does not keep the player from opening things', async () => {
  await service.start(THIEF, CHEST);
  assert.equal(service.handleActivation(DOOR, THIEF), false, 'still opening');
  assert.ok(service._sessions.has(THIEF));
  service.handleUiEvent(THIEF, { type: 'lockpicking:shown' });
  service.handleActivation(CHEST, THIEF);
  assert.ok(!service._sessions.has(THIEF));
  assert.match(t.notes.pop(), /Press G/);
  await service.start(THIEF, CHEST);
  service.handleUiEvent(THIEF, { type: 'lockpicking:shown' });
  const before = service._sessions.get(THIEF);
  await service.start(THIEF, CHEST);
  assert.notEqual(service._sessions.get(THIEF), before, 'G starts again');
});
