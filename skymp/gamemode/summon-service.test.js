'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const commands = require('./commands');
const natureMagic = require('./core/nature-magic');
const summons = require('./summon-service');

const CASTER = 0xff000010;
const OTHER = 0xff000020;
const SPELL = 0x0204c3;
const MGEF = 0x0204c4;
const ATRONACH = 0x0204c0;
const SPELL_2 = 0x0204c5;
const NATURE_SPELL = 0x0204c6;
const FIRE_SPELL = 0x012fcd;
const FIRE_MGEF = 0x012fce;
const SCROLL = 0x0204d0;
const STAFF_ENCH = 0x0204d1;
const HELD_SPELL = 0x0204d2;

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

/** SPIT with this cast type: 1 fire and forget, 2 held down. */
function spit(castType) {
  const d = new Uint8Array(36);
  d.set(u32le(castType), 16);
  return d;
}

const records = new Map([
  [HELD_SPELL, { type: 'SPEL', fields: [{ type: 'SPIT', data: spit(2) }, { type: 'EFID', data: u32le(MGEF) }, { type: 'EFIT', data: efit(1) }] }],
  [SPELL, { type: 'SPEL', fields: [{ type: 'EFID', data: u32le(MGEF) }, { type: 'EFIT', data: efit(60) }] }],
  [SPELL_2, { type: 'SPEL', fields: [{ type: 'EFID', data: u32le(MGEF) }, { type: 'EFIT', data: efit(20) }] }],
  [NATURE_SPELL, { type: 'SPEL', fields: [{ type: 'EFID', data: u32le(MGEF) }, { type: 'EFIT', data: efit(60) }] }],
  [MGEF, { type: 'MGEF', fields: [{ type: 'DATA', data: mgefData(18, ATRONACH) }] }],
  [ATRONACH, { type: 'NPC_', editorId: 'SummonFlameAtronach', fields: [] }],
  [FIRE_SPELL, { type: 'SPEL', fields: [{ type: 'EFID', data: u32le(FIRE_MGEF) }, { type: 'EFIT', data: efit(0) }] }],
  [FIRE_MGEF, { type: 'MGEF', fields: [{ type: 'DATA', data: mgefData(0, 0) }] }],
  [SCROLL, { type: 'SCRL', fields: [{ type: 'EFID', data: u32le(MGEF) }, { type: 'EFIT', data: efit(60) }] }],
  [STAFF_ENCH, { type: 'ENCH', fields: [{ type: 'EFID', data: u32le(MGEF) }, { type: 'EFIT', data: efit(60) }] }]
]);

function setup({ twinSouls = false, packLeader = false, atromancy = false } = {}) {
  summons._resetForTest();
  natureMagic._resetForTest();
  const natureDesc = natureMagic.SPELLS[0].desc;
  let now = 1_000_000;
  let next = 0xff100000;
  const placed = [];
  const destroyed = [];
  const props = new Map();
  const where = new Map([[CASTER, { pos: [0, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' }]]);
  const fakeMp = {
    lookupEspmRecordById: (id) => (records.has(id) ? { record: records.get(id), toGlobalRecordId: (l) => l } : {}),
    getIdFromDesc: (desc) => (desc === natureDesc ? NATURE_SPELL : /:/.test(desc) ? 0 : parseInt(desc, 16)),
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
    hasNode: async (characterId, skill, node) => (node === 'twin_souls' && twinSouls) || (skill === 'nature' && node === 'nature_twin_souls' && packLeader) || (node === 'atromancy' && atromancy),
    logger: { log() {}, error() {}, warn() {} }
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

test('two spells cast at once, one in each hand, leave one summon', async () => {
  const t = setup();
  try {
    await Promise.all([summons.onSpellCast(CASTER, SPELL), summons.onSpellCast(CASTER, SPELL_2)]);
    assert.equal(t.placed.length, 2);
    assert.deepEqual(t.destroyed, [t.placed[0].id]);
  } finally { t.restore(); }
});

test('with Twin Souls the first cast goes first, not the one that ends first', async () => {
  const t = setup({ twinSouls: true });
  try {
    const first = await summons.onSpellCast(CASTER, SPELL);
    t.advance(2000);
    await summons.onSpellCast(CASTER, SPELL_2);
    t.advance(2000);
    await summons.onSpellCast(CASTER, SPELL);
    assert.deepEqual(t.destroyed, [first]);
  } finally { t.restore(); }
});

test('Pack Leader keeps two for Nature spells only', async () => {
  const t = setup({ packLeader: true });
  try {
    await summons.onSpellCast(CASTER, NATURE_SPELL);
    t.advance(2000);
    await summons.onSpellCast(CASTER, NATURE_SPELL);
    assert.equal(t.destroyed.length, 0);
    t.advance(2000);
    await summons.onSpellCast(CASTER, SPELL);
    assert.equal(t.destroyed.length, 2);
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
  assert.doesNotThrow(() => new Function('ctx', summons.SWEEP_SNIPPET));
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

const FOLLOW = 0x5c84b;

/** A game client: creatures, what is shown to the player, and package overrides. */
function game() {
  const calls = [];
  const said = [];
  const follows = new Map();
  const forms = new Map();
  const shown = new Map();
  const make = (id, base = ATRONACH) => {
    const a = {
      id, distance: 300, disabled: false, dead: false,
      getFormID: () => id, isDead() { return this.dead; }, isDisabled() { return this.disabled; }, is3DLoaded() { return !this.disabled; },
      getBaseObject: () => ({ getFormID: () => base }), isInCombat: () => false,
      getDistance() { return this.distance; }, getAngleZ: () => 0,
      moveTo: () => calls.push([id, 'moveTo']), pathToReference: () => { calls.push([id, 'path']); return Promise.resolve(true); },
      setActorValue: (av, v) => calls.push([id, av, v]), evaluatePackage: () => calls.push([id, 'evaluate']),
      disable() { this.disabled = true; calls.push([id, 'disable']); return Promise.resolve(); }, delete() { forms.delete(id); },
      stopTranslation() {}, clearKeepOffsetFromActor() {}, removeFromAllFactions() {}, setFactionRank: (f, r) => calls.push([id, 'faction', f.form, r]),
      setRelationshipRank() {}, ignoreFriendlyHits() {}, setPlayerTeammate: (on) => calls.push([id, 'teammate', on]), stopCombat() {}
    };
    forms.set(id, a);
    shown.set(id, id + 0x100000);
    return a;
  };
  const player = make(0x14);
  const id = (x) => x || null;
  const storage = { hostAttempts: [], hosted: [] };
  let tick = null;
  const sp = {
    storage, Utility: { wait: () => Promise.resolve() }, Actor: { from: id }, Faction: { from: id }, Package: { from: id },
    ActorUtil: {
      addPackageOverride: (a, p, priority, flag) => { assert.equal(flag, 0); assert.ok(priority > 0); follows.set(a.id, p.form); },
      removePackageOverride: (a, p) => { if (follows.get(a.id) === p.form) follows.delete(a.id); }
    },
    Game: { getPlayer: () => player, getFormEx: (f) => (f >= 0xff000000 ? forms.get(f) || null : { form: f }) },
    printConsole: (...a) => said.push(a.join(' ')), on: (name, fn) => { tick = fn; }
  };
  const run = new Function('ctx', summons.UPDATE_NEIGHBOR);
  const update = (actor, state, owner = CASTER) => {
    const remote = shown.get(actor.id);
    if (!storage.hosted.includes(remote)) storage.hosted.push(remote);
    run({ sp, refr: actor, value: { owner }, state, respawn: () => calls.push([actor.id, 'respawn']), getFormIdInServerFormat: (f) => shown.get(f) || 0, getMyFormIdInServerFormat: () => CASTER });
  };
  new Function('ctx', summons.SWEEP_SNIPPET)({ sp, getFormIdInServerFormat: (f) => shown.get(f) || 0, getFormIdInClientFormat: () => 0 });
  return { sp, calls, said, follows, forms, shown, storage, make, update, sweep: () => tick() };
}

async function withClock(fn) {
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  try { await fn((ms) => { now += ms; }); } finally { Date.now = real; }
}

test('in the caster\'s game every summon gets the follow package and the player\'s side', () => {
  const g = game();
  for (const n of [1, 2, 3]) g.update(g.make(0xff000800 + n), {});
  assert.deepEqual(g.said, []);
  assert.deepEqual([...g.follows.values()], [FOLLOW, FOLLOW, FOLLOW]);
  assert.ok(g.calls.some((c) => c[0] === 0xff000801 && c[1] === 'faction' && c[2] === 0xdb1 && c[3] === 0));
  assert.ok(g.calls.some((c) => c[1] === 'WaitingForPlayer' && c[2] === 0));
  assert.ok(!g.calls.some((c) => c[1] === 'moveTo' || c[1] === 'path'));
});

test('one that does not come closer is walked over once, and brought back only when far for a while', async () => {
  await withClock(async (advance) => {
    const g = game();
    const a = g.make(0xff000801);
    const state = {};
    const count = (name) => g.calls.filter((c) => c[1] === name).length;
    a.distance = 1000; g.update(a, state);
    advance(3000); g.update(a, state); assert.equal(count('path'), 0);
    advance(2000); g.update(a, state); assert.equal(count('path'), 1);
    advance(2000); g.update(a, state); assert.equal(count('path'), 1, 'no new order while it walks');
    a.distance = 3000; advance(2000); g.update(a, state); assert.equal(count('moveTo'), 0);
    advance(3500); g.update(a, state); assert.equal(count('moveTo'), 1);
  });
});

test('one released from service stops following', () => {
  const g = game();
  const a = g.make(0xff000801);
  const state = {};
  g.update(a, state);
  g.update(a, state, 0);
  assert.equal(g.follows.size, 0);
  assert.deepEqual(g.calls.at(-1), [a.id, 'respawn']);
  const b = g.make(0xff000802);
  const other = {};
  g.update(b, other);
  g.update(b, other, OTHER);
  assert.equal(g.follows.size, 0, 'nor when someone else takes it');
});

test('a body the server took away loses the package and does not stay standing', async () => {
  await withClock(async (advance) => {
    const g = game();
    const gone = g.make(0xff000801);
    const kept = g.make(0xff000802);
    const reused = g.make(0xff000803);
    for (const a of [gone, kept, reused]) g.update(a, {});
    advance(600); g.sweep();
    assert.equal(g.follows.size, 3);
    g.shown.delete(gone.id);
    g.shown.set(reused.id, 0xff999999);
    advance(600); g.sweep();
    assert.deepEqual([...g.follows.keys()], [kept.id]);
    assert.equal(gone.disabled, false, 'the client removes it by itself first');
    advance(3100); g.sweep();
    await new Promise((r) => setImmediate(r));
    assert.equal(g.forms.has(gone.id), false);
    assert.equal(reused.disabled, false, 'an id now used for something else is left alone');
    assert.equal(kept.disabled, false);
    assert.deepEqual(Object.keys(g.storage.obSummonBodies), [String(kept.id)]);
  });
});

test('the client script only calls functions the game client has', (t) => {
  const file = require('node:path').join(__dirname, '..', 'client-mods', 'Platform', 'Modules', 'skyrimPlatform.ts');
  const fs = require('node:fs');
  if (!fs.existsSync(file)) { t.skip('no client files here'); return; }
  const api = fs.readFileSync(file, 'utf8');
  // Quest aliases never reach client scripts (CallNative's cast only knows forms).
  assert.doesNotMatch(summons.UPDATE_NEIGHBOR, /Alias/);
  const names = new Set([...api.matchAll(/^\s+(?:static )?(\w+)\(/gm), ...api.matchAll(/export declare (?:function|const) (\w+)/g)].map((m) => m[1]));
  const own = new Set(['getFormIdInServerFormat', 'getMyFormIdInServerFormat', 'now', 'indexOf', 'isArray', 'push', 'sin', 'cos', 'catch', 'then', 'filter', 'forEach', 'keys', 'respawn', 'on', 'getFormIdInClientFormat', 'addPackageOverride', 'removePackageOverride']);
  const called = [...(summons.UPDATE_NEIGHBOR + summons.SWEEP_SNIPPET).replace(/\/\/.*$/gm, '').matchAll(/\.(\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(called)].filter((n) => !names.has(n) && !own.has(n)), []);
});

test('a held summon spell keeps its creature while held, and it leaves soon after', async () => {
  const t = setup();
  try {
    const id = await summons.onSpellCast(CASTER, HELD_SPELL);
    for (let i = 0; i < 10; i++) {
      t.advance(2000);
      assert.equal(await summons.onSpellCast(CASTER, HELD_SPELL), id);
      summons.tick();
    }
    assert.equal(t.placed.length, 1, 'one creature, not a new one every two seconds');
    assert.deepEqual(t.destroyed, []);
    t.advance(3000); summons.tick();
    assert.deepEqual(t.destroyed, []);
    t.advance(2500); summons.tick();
    assert.deepEqual(t.destroyed, [id]);
  } finally { t.restore(); }
});

test('a held summon spell sends another summon away, and a dead one is called again', async () => {
  const t = setup();
  try {
    const other = await summons.onSpellCast(CASTER, SPELL);
    const first = await summons.onSpellCast(CASTER, HELD_SPELL);
    assert.deepEqual(t.destroyed, [other]);
    summons.onDeath(first);
    t.advance(2000);
    const second = await summons.onSpellCast(CASTER, HELD_SPELL);
    assert.notEqual(second, first);
    assert.equal(t.placed.length, 3);
  } finally { t.restore(); }
});

test('holding with room for two calls a second one, then keeps both', async () => {
  const t = setup({ twinSouls: true });
  try {
    await summons.onSpellCast(CASTER, HELD_SPELL);
    for (let i = 0; i < 6; i++) { t.advance(2000); await summons.onSpellCast(CASTER, HELD_SPELL); summons.tick(); }
    assert.equal(t.placed.length, 2);
    assert.deepEqual(t.destroyed, []);
  } finally { t.restore(); }
});
