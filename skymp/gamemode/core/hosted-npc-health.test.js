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
  let npc = { level: 12, scaled: false, raceId: 1 };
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
  const actor = { isDead: () => false, getBaseActorValue: () => base, setActorValue: (_n, v) => { base = v; set.push(v); } };
  const ctx = { value: 156, refr: {}, state: {}, sp: { Actor: { from: () => actor } } };
  const run = () => { ctx.state.obMostAt = 0; new Function('ctx', hnh.CEILING_SNIPPET)(ctx); };
  run(); run();
  assert.deepEqual(set, [156]);
  base = 255; run();
  assert.deepEqual(set, [156, 156]);
});
