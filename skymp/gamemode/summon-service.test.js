'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const commands = require('./commands');
const summons = require('./summon-service');

const CASTER = 0xff000010;
const OTHER = 0xff000020;
const SPELL = 0x0204c3;
const MGEF = 0x0204c4;
const ATRONACH = 0x0204c0;
const FIRE_SPELL = 0x012fcd;
const FIRE_MGEF = 0x012fce;
const SCROLL = 0x0204d0;
const STAFF_ENCH = 0x0204d1;

function u32le(v) {
  return Uint8Array.from([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
}

function mgefData(type, assoc) {
  const d = new Uint8Array(152);
  d.set(u32le(assoc), 8);
  d.set(u32le(type), 64);
  return d;
}

function efit(seconds) {
  const d = new Uint8Array(12);
  d.set(u32le(seconds), 8);
  return d;
}

const records = new Map([
  [SPELL, { type: 'SPEL', fields: [{ type: 'EFID', data: u32le(MGEF) }, { type: 'EFIT', data: efit(60) }] }],
  [MGEF, { type: 'MGEF', fields: [{ type: 'DATA', data: mgefData(18, ATRONACH) }] }],
  [ATRONACH, { type: 'NPC_', editorId: 'SummonFlameAtronach', fields: [] }],
  [FIRE_SPELL, { type: 'SPEL', fields: [{ type: 'EFID', data: u32le(FIRE_MGEF) }, { type: 'EFIT', data: efit(0) }] }],
  [FIRE_MGEF, { type: 'MGEF', fields: [{ type: 'DATA', data: mgefData(0, 0) }] }],
  [SCROLL, { type: 'SCRL', fields: [{ type: 'EFID', data: u32le(MGEF) }, { type: 'EFIT', data: efit(60) }] }],
  [STAFF_ENCH, { type: 'ENCH', fields: [{ type: 'EFID', data: u32le(MGEF) }, { type: 'EFIT', data: efit(60) }] }]
]);

function setup({ twinSouls = false, atromancy = false } = {}) {
  summons._resetForTest();
  let now = 1_000_000;
  let next = 0xff100000;
  const placed = [];
  const destroyed = [];
  const props = new Map();
  const where = new Map([[CASTER, { pos: [0, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' }]]);
  const fakeMp = {
    lookupEspmRecordById: (id) => (records.has(id) ? { record: records.get(id), toGlobalRecordId: (l) => l } : {}),
    getIdFromDesc: (desc) => parseInt(desc, 16),
    place: (baseId) => { const id = next++; placed.push({ id, baseId }); return id; },
    destroyActor: (id) => { destroyed.push(id); where.delete(id); props.delete(`${id}:obSummon`); },
    get: (id, prop) => (prop === 'locationalData' ? where.get(id) : props.get(`${id}:${prop}`)),
    set: (id, prop, value) => { if (prop === 'locationalData') where.set(id, value); else props.set(`${id}:${prop}`, value); },
    getAllForms: () => Uint32Array.from([...props.keys()].map((k) => Number(k.split(':')[0])))
  };
  const active = new Set([CASTER, OTHER]);
  const orig = { get: commands.getActiveCharacterData, send: commands.sendNotification };
  commands.getActiveCharacterData = (id) => (active.has(id) ? { characterId: id === CASTER ? 1 : 2 } : null);
  const notes = [];
  commands.sendNotification = (id, text) => notes.push({ id, text });
  summons.initialize({
    mp: () => fakeMp,
    now: () => now,
    hasNode: async (characterId, skill, node) => (node === 'twin_souls' && twinSouls) || (node === 'atromancy' && atromancy),
    logger: { log() {}, error() {} }
  });
  return {
    fakeMp, placed, destroyed, props, where, notes, active,
    advance: (ms) => { now += ms; },
    restore: () => { summons.shutdown(); commands.getActiveCharacterData = orig.get; commands.sendNotification = orig.send; }
  };
}

test('a summon spell is read from its effects; other spells are not summons', () => {
  const t = setup();
  try {
    assert.deepEqual(summons.summonOfSpell(SPELL), { creature: ATRONACH, seconds: 60 });
    assert.equal(summons.summonOfSpell(FIRE_SPELL), null);
  } finally { t.restore(); }
});

test('summon scrolls and staffs summon too', () => {
  const t = setup();
  try {
    assert.deepEqual(summons.summonOfSpell(SCROLL), { creature: ATRONACH, seconds: 60 });
    assert.deepEqual(summons.summonOfSpell(STAFF_ENCH), { creature: ATRONACH, seconds: 60 });
  } finally { t.restore(); }
});

test('casting places the creature in front of the caster, marked with its owner and end', async () => {
  const t = setup();
  try {
    const id = await summons.onSpellCast(CASTER, { type: 'espm', desc: SPELL.toString(16) });
    assert.equal(t.placed.length, 1);
    assert.equal(t.placed[0].baseId, ATRONACH);
    assert.deepEqual(t.props.get(`${id}:obSummon`), { owner: CASTER, endsAt: 1_000_000 + 60_000 });
    assert.equal(Math.round(t.where.get(id).pos[1]), 150, 'in front of the caster');
    assert.equal(await summons.onSpellCast(CASTER, SPELL), null, 'the second hand of one cast is the same summon');
    assert.equal(await summons.onSpellCast(CASTER, FIRE_SPELL), null);
    assert.equal(t.placed.length, 1);
  } finally { t.restore(); }
});

test('one summon at a time, two with Twin Souls; a new one sends the oldest away', async () => {
  let t = setup();
  try {
    const first = await summons.onSpellCast(CASTER, SPELL);
    t.advance(2000);
    await summons.onSpellCast(CASTER, SPELL);
    assert.deepEqual(t.destroyed, [first]);
  } finally { t.restore(); }
  t = setup({ twinSouls: true });
  try {
    await summons.onSpellCast(CASTER, SPELL);
    t.advance(2000);
    await summons.onSpellCast(CASTER, SPELL);
    assert.equal(t.destroyed.length, 0, 'two kept');
    t.advance(2000);
    await summons.onSpellCast(CASTER, SPELL);
    assert.equal(t.destroyed.length, 1);
  } finally { t.restore(); }
});

test('Atromancy doubles an atronach\'s time', async () => {
  const t = setup({ atromancy: true });
  try {
    const id = await summons.onSpellCast(CASTER, SPELL);
    assert.equal(t.props.get(`${id}:obSummon`).endsAt, 1_000_000 + 120_000);
  } finally { t.restore(); }
});

test('a summon goes when its time is up, when the caster leaves, or after a while too far or in another cell', async () => {
  const t = setup();
  try {
    let id = await summons.onSpellCast(CASTER, SPELL);
    t.advance(59_000); summons.tick();
    assert.equal(t.destroyed.length, 0);
    t.advance(2_000); summons.tick();
    assert.deepEqual(t.destroyed, [id], 'time up');

    t.advance(2000);
    id = await summons.onSpellCast(CASTER, SPELL);
    t.where.set(CASTER, { pos: [5000, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' });
    summons.tick();
    assert.notEqual(t.destroyed.at(-1), id, 'not while it settles');
    t.advance(4000); summons.tick();
    assert.notEqual(t.destroyed.at(-1), id, 'not a few seconds in');
    t.advance(4000); summons.tick();
    assert.equal(t.destroyed.at(-1), id, 'too far');

    t.advance(2000);
    id = await summons.onSpellCast(CASTER, SPELL);
    t.where.set(CASTER, { pos: [5000, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: '1a26f:Skyrim.esm' });
    summons.tick();
    t.advance(14000); summons.tick();
    assert.equal(t.destroyed.at(-1), id, 'another cell');

    t.where.set(CASTER, { pos: [0, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' });
    t.advance(2000);
    id = await summons.onSpellCast(CASTER, SPELL);
    t.active.delete(CASTER);
    summons.tick();
    assert.equal(t.destroyed.at(-1), id, 'caster logged out');
  } finally { t.restore(); }
});

test('a dead summon is removed after a moment; the caster dying sends theirs away', async () => {
  const t = setup();
  try {
    const id = await summons.onSpellCast(CASTER, SPELL);
    summons.onDeath(CASTER);
    assert.deepEqual(t.destroyed, [id]);
  } finally { t.restore(); }
});

test('/dismiss sends your summons away; leftovers from before a restart are removed', async () => {
  const t = setup();
  try {
    const defs = Object.fromEntries(summons.commandDefs().map((d) => [d.name, d.handler]));
    defs['/dismiss'](CASTER);
    assert.match(t.notes.pop().text, /no summon/);
    const id = await summons.onSpellCast(CASTER, SPELL);
    defs['/dismiss'](CASTER);
    assert.deepEqual(t.destroyed, [id]);
    t.props.set(`${0xff200000}:obSummon`, { owner: OTHER, endsAt: 1 });
    assert.equal(summons.removeLeftovers(), 1);
  } finally { t.restore(); }
});

test('the client script parses', () => {
  assert.doesNotThrow(() => new Function('ctx', summons.UPDATE_NEIGHBOR));
});

test('in another player\'s game the summon is marked not theirs and never hosted there', () => {
  const run = new Function('ctx', summons.UPDATE_NEIGHBOR);
  const storage = { hostAttempts: [] };
  const ctx = {
    sp: { storage, Game: { getPlayer: () => null } },
    refr: { getFormID: () => 0xff000abc },
    value: { owner: CASTER, endsAt: 0 },
    state: {},
    getFormIdInServerFormat: () => 0xff100000,
    getMyFormIdInServerFormat: () => OTHER
  };
  run(ctx);
  assert.equal(storage.obSummonNotMine[0xff100000], true);
  assert.equal(storage.hostAttempts.length, 0);
  ctx.getMyFormIdInServerFormat = () => CASTER;
  run(ctx);
  assert.equal(storage.obSummonNotMine[0xff100000], undefined);
  assert.deepEqual(storage.hostAttempts, [0xff100000], 'the owner\'s game asks to run it');
});

test('a summon whose first reported position is off is kept once it reports a good one', async () => {
  const t = setup();
  try {
    const id = await summons.onSpellCast(CASTER, SPELL);
    const good = t.where.get(id);
    t.where.set(id, { pos: [0, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: '' });
    summons.tick();
    t.advance(2000); summons.tick();
    t.where.set(id, good);
    t.advance(2000); summons.tick();
    t.advance(10000); summons.tick();
    assert.deepEqual(t.destroyed, []);
  } finally { t.restore(); }
});
