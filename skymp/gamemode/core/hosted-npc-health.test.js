'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const hnh = require('./hosted-npc-health');
const deathEvents = require('./death-events');

const PC = 0xff000001;
const OTHER_PC = 0xff000002;
const BOAR = 0x0a0d4be9;

function makeMp(overrides = {}) {
  const props = new Map();
  const set = (id, k, v) => props.set(`${id}:${k}`, v);
  set(0, 'onlinePlayers', [PC, OTHER_PC]);
  for (const id of [PC, OTHER_PC, BOAR]) {
    set(id, 'type', 'MpActor');
    set(id, 'worldOrCellDesc', '3c:Skyrim.esm');
    set(id, 'pos', [0, 0, 0]);
    set(id, 'isDead', false);
  }
  set(BOAR, 'pos', [500, 0, 0]);
  set(BOAR, 'maxHealth', 50);
  set(BOAR, 'percentages', { health: 1, magicka: 1, stamina: 0.5 });
  for (const [k, v] of Object.entries(overrides)) props.set(k, v);
  const writes = [];
  return {
    writes,
    props,
    get: (id, k) => props.get(`${id}:${k}`),
    set: (id, k, v) => { writes.push([id, k, v]); props.set(`${id}:${k}`, v); }
  };
}

test('the host game max health becomes the NPC maxHealth', () => {
  const mp = makeMp();
  hnh._resetForTest(mp);
  assert.equal(hnh.handleReport(PC, [[BOAR, 236, 1]]), 1);
  assert.equal(mp.get(BOAR, 'maxHealth'), 236);
  assert.equal(mp.writes.length, 1);
});

test('a lower health is taken, a higher one is not', () => {
  const mp = makeMp();
  hnh._resetForTest(mp);
  hnh.handleReport(PC, [[BOAR, 50, 0.4]]);
  assert.deepEqual(mp.get(BOAR, 'percentages'), { health: 0.4, magicka: 1, stamina: 0.5 });
  mp.writes.length = 0;
  hnh.handleReport(PC, [[BOAR, 50, 0.9]]);
  assert.equal(mp.writes.length, 0);
  assert.equal(mp.get(BOAR, 'percentages').health, 0.4);
});

test('max health is clamped', () => {
  const mp = makeMp();
  hnh._resetForTest(mp);
  hnh.handleReport(PC, [[BOAR, 1e9, 1]]);
  assert.equal(mp.get(BOAR, 'maxHealth'), hnh.MAX_MAX_HEALTH);
});

test('players, dead, far or other-world NPCs are left alone', () => {
  const mp = makeMp();
  hnh._resetForTest(mp);
  assert.equal(hnh.handleReport(PC, [[OTHER_PC, 500, 0.1]]), 0);
  mp.props.set(`${BOAR}:pos`, [20000, 0, 0]);
  assert.equal(hnh.handleReport(PC, [[BOAR, 500, 0.1]]), 0);
  mp.props.set(`${BOAR}:pos`, [10, 0, 0]);
  mp.props.set(`${BOAR}:worldOrCellDesc`, '1a26f:Skyrim.esm');
  assert.equal(hnh.handleReport(PC, [[BOAR, 500, 0.1]]), 0);
  mp.props.set(`${BOAR}:worldOrCellDesc`, '3c:Skyrim.esm');
  mp.props.set(`${BOAR}:isDead`, true);
  assert.equal(hnh.handleReport(PC, [[BOAR, 500, 0.1]]), 0);
  assert.equal(mp.writes.length, 0);
});

test('bad rows are skipped', () => {
  const mp = makeMp();
  hnh._resetForTest(mp);
  assert.equal(hnh.handleReport(PC, 'x'), 0);
  assert.equal(hnh.handleReport(PC, [null, ['a', 1, 1], [BOAR, NaN, NaN]]), 0);
});

test('a reported kill is credited to the reporter on death', () => {
  const mp = makeMp();
  hnh._resetForTest(mp);
  deathEvents._resetForTest();
  deathEvents.setKillCredit(hnh.killCreditFor);
  let seen = null;
  deathEvents.subscribe('t', (actorId, killerId) => { seen = [actorId, killerId]; });
  hnh.handleReport(PC, [[BOAR, 50, 0]]);
  assert.equal(mp.get(BOAR, 'percentages').health, 0);
  deathEvents._dispatch(BOAR, 0);
  assert.deepEqual(seen, [BOAR, PC]);
  deathEvents._dispatch(BOAR, 0);
  assert.deepEqual(seen, [BOAR, 0]);
  deathEvents._dispatch(BOAR, OTHER_PC);
  assert.deepEqual(seen, [BOAR, OTHER_PC]);
  deathEvents._resetForTest();
});

test('install registers the event source and handler', () => {
  const calls = [];
  const mp = makeMp();
  mp.makeEventSource = (name, code) => calls.push([name, code]);
  assert.equal(hnh.install(mp, { warn() {}, error() {} }), true);
  assert.equal(calls[0][0], hnh.EVENT_SOURCE);
  assert.equal(typeof mp[hnh.EVENT_SOURCE], 'function');
  assert.doesNotThrow(() => new Function('ctx', calls[0][1]));
  mp[hnh.EVENT_SOURCE](PC, [[BOAR, 120, 1]]);
  assert.equal(mp.get(BOAR, 'maxHealth'), 120);
  deathEvents._resetForTest();
});

test('a creature gets no more health than its level allows', () => {
  const mp = makeMp();
  let npc = { level: 12, scaled: false, raceId: 1, keywords: new Set(), factions: [] };
  hnh._resetForTest(mp, { npc: () => npc, lookup: (id) => ({ record: { editorId: id === 2 ? 'HorseRace' : 'BearBrownRace' } }) });
  const ceiling = () => mp.get(BOAR, hnh.CEILING_PROPERTY);
  hnh.handleReport(PC, [[BOAR, 150, 1]]);
  assert.equal(ceiling(), undefined, 'below it nothing is sent');
  hnh.handleReport(PC, [[BOAR, 255, 1]]);
  assert.equal(ceiling(), 156);
  for (const [other, max] of [[{ ...npc, scaled: true }, 255], [npc, 1245], [{ ...npc, raceId: 2 }, 265]]) {
    mp.props.delete(`${BOAR}:${hnh.CEILING_PROPERTY}`);
    npc = other;
    hnh.handleReport(PC, [[BOAR, max, 1]]);
    assert.equal(ceiling(), undefined);
  }
});

test('the games lower the value once, and again on a new body', () => {
  let base = 255;
  const set = [];
  const actor = { getFormID: () => 7, isDead: () => false, getActorValue: () => base, getBaseActorValue: () => base, setActorValue: (_n, v) => { base = v; set.push(v); } };
  const ctx = { value: 156, refr: {}, state: {}, sp: { storage: {}, Actor: { from: () => actor } } };
  const run = () => { ctx.state.obMostAt = 0; new Function('ctx', hnh.CEILING_SNIPPET)(ctx); };
  run(); run();
  assert.deepEqual(set, [156]);
  base = 255; run();
  assert.deepEqual(set, [156, 156]);
});

test('wolves, elk, draugr, bandits and mudcrabs get the owner\'s numbers', () => {
  const PERSON = 0x13794;
  const names = { 1: 'WolfRace', 2: 'ElkRace', 3: 'DraugrRace', 4: 'MudcrabRace', 5: 'NordRace', 6: 'WerewolfBeastRace', 7: 'DeerRace', 20: 'BanditFaction', 21: 'BanditFriendFaction' };
  const rule = (npc, max) => {
    const mp = makeMp();
    const full = { level: 1, scaled: false, keywords: new Set(), factions: [], ...npc };
    hnh._resetForTest(mp, { npc: () => full, lookup: (id) => ({ record: { editorId: names[id] } }) });
    hnh.handleReport(PC, [[BOAR, max, 1]]);
    return mp.get(BOAR, hnh.CEILING_PROPERTY);
  };
  assert.deepEqual(rule({ raceId: 1, level: 2 }, 17), [76, 2, 0]);
  assert.deepEqual(rule({ raceId: 2 }, 50), [68, 1, 10]);
  assert.deepEqual(rule({ raceId: 3 }, 50), [68, 1, 15]);
  assert.deepEqual(rule({ raceId: 4 }, 30), [68, 1, -6]);
  assert.deepEqual(rule({ raceId: 5, keywords: new Set([PERSON]), factions: [20] }, 25), [68, 1, 14]);
  assert.deepEqual(rule({ raceId: 5, scaled: true, keywords: new Set([PERSON]), factions: [20] }, 25), [0, 1, 14]);
  assert.equal(rule({ raceId: 5, keywords: new Set([PERSON]), factions: [21] }, 25), undefined);
  assert.equal(rule({ raceId: 6 }, 60), undefined);
  assert.equal(rule({ raceId: 7 }, 50), undefined);
});

test('a change is made once per body, also when the view was lost', () => {
  let base = 0;
  const storage = {};
  const actor = { getFormID: () => 7, isDead: () => false, getActorValue: () => base - hurt, getBaseActorValue: () => base, setActorValue: (_n, v) => { base = v; } };
  let hurt = 0;
  const run = (value) => new Function('ctx', hnh.CEILING_SNIPPET)({ value, refr: {}, state: {}, sp: { storage, Actor: { from: () => actor } } });
  const after = (start, value, times = 3) => { base = start; for (let i = 0; i < times; i++) run(value); return base; };
  assert.equal(after(17, [76, 2, 0]), 34);
  assert.equal(after(17, [76, 2, 0]), 34, 'a new body');
  assert.equal(after(112, [108, 2, 0]), 216, 'the ceiling comes first');
  assert.equal(after(600, [228, 1, 15]), 243);
  assert.equal(after(25, [0, 1, 14]), 39);
  assert.equal(after(30, [76, 1, -6]), 24);
  assert.equal(after(5, [68, 1, -6]), 5, 'a small one is not killed by it');
  hurt = 28;
  assert.equal(after(30, [76, 1, -6]), 30, 'nor a hurt one');
});
