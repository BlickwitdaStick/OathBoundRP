'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const commands = require('./commands');
const deathEvents = require('./core/death-events');
const magicEffects = require('./magic-effects-service');
const { KEYWORDS, parseScripts } = require('./core/spell-records');
const powers = require('./spell-powers-service');
const summons = require('./summon-service');

const CASTER = 0xff000010;
const PLAYER2 = 0xff000020;
const HOME = '3c:Skyrim.esm';
const RACES = { undead: 0x901, wolf: 0x902, person: 0x903, daedra: 0x904 };
const ORE = [0x71cf3, 0x5acdf, 0x5acde];

const le32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
const u32le = (v) => Uint8Array.from(le32(v));
const f32le = (v) => new Uint8Array(new Float32Array([v]).buffer);
const str = (s) => [s.length & 255, s.length >> 8, ...Buffer.from(s, 'latin1')];

/** VMAD (version 5, object format 2): { script: { property: number (float) | { form } } }. */
function vmad(scripts) {
  const out = [5, 0, 2, 0, Object.keys(scripts).length, 0];
  for (const [name, props] of Object.entries(scripts)) {
    out.push(...str(name), 0, Object.keys(props).length, 0);
    for (const [prop, value] of Object.entries(props)) {
      out.push(...str(prop));
      if (typeof value === 'number') out.push(4, 1, ...f32le(value));
      else out.push(1, 1, 0, 0, 255, 255, ...le32(value.form));
    }
  }
  return Uint8Array.from(out);
}

const records = new Map();
let nextId = 0x5000;
/** Adds a spell; effects: { type, mag, area, dur, scripts }. */
function spell(delivery, ...effects) {
  const id = nextId++;
  const spit = new Uint8Array(36);
  spit.set(u32le(delivery), 20);
  const fields = [{ type: 'SPIT', data: spit }];
  for (const e of effects) {
    const mgef = nextId++;
    const data = new Uint8Array(152);
    data.set(u32le(1), 0);
    data.set(u32le(e.type), 64);
    records.set(mgef, { type: 'MGEF', fields: [{ type: 'DATA', data }, ...(e.scripts ? [{ type: 'VMAD', data: vmad(e.scripts) }] : [])] });
    const efit = new Uint8Array(12);
    efit.set(f32le(e.mag || 0), 0);
    efit.set(u32le(e.area || 0), 4);
    efit.set(u32le(e.dur || 0), 8);
    fields.push({ type: 'EFID', data: u32le(mgef) }, { type: 'EFIT', data: efit });
  }
  records.set(id, { type: 'SPEL', fields });
  return id;
}
function npcBase(race, level) {
  const id = nextId++;
  const acbs = new Uint8Array(24);
  acbs.set([level & 255, level >> 8], 8);
  records.set(id, { type: 'NPC_', fields: [{ type: 'ACBS', data: acbs }, { type: 'RNAM', data: u32le(RACES[race]) }] });
  return id;
}
for (const [race, keyword] of [['undead', KEYWORDS.UNDEAD], ['wolf', 0x13798], ['person', KEYWORDS.PERSON], ['daedra', KEYWORDS.DAEDRA]]) {
  records.set(RACES[race], { type: 'RACE', fields: [{ type: 'KWDA', data: u32le(keyword) }] });
}

const TURN = spell(2, { type: 24, mag: 10, dur: 30 });
const BANISH = spell(3, { type: 42, mag: 20 });
const RAISE = spell(2, { type: 22, mag: 10, dur: 120 });
const COMMAND = spell(2, { type: 38, mag: 15, dur: 30 }, { type: 1, dur: 30, scripts: { DLC2VoiceBendWillEffectScript: {} } });
const EXILE = spell(2, { type: 38, mag: 15, scripts: { TVR_Sequester_Script: { TVR_Duration: 15 } } });
const TRAP = spell(3, { type: 1, dur: 60, scripts: { magicSoulTrapFXScript: {} } });
const TRANSMUTE = spell(0, { type: 1, dur: 1, scripts: { transmuteMineralScript: { Ore01: { form: ORE[0] }, Ore02: { form: ORE[1] }, Ore03: { form: ORE[2] } } } });
const MARK = spell(0, { type: 1, scripts: { basicMarkScript: { XMarker: { form: 0x4444 } } } });
const RECALL = spell(0, { type: 1, scripts: { basicRecallScript: { XMarker: { form: 0x4444 }, fWaitTime: 1.5 } } });
const BEACON = spell(0, { type: 1, scripts: { basicTeleportScript: { TeleportMarker: { form: 0x455385 } } } });
const MAYHEM = spell(0, { type: 8, mag: 20, area: 100, dur: 60 });

function setup(t, { prisoner = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const props = new Map();
  const users = new Set([CASTER, PLAYER2]);
  const notes = [];
  const destroyed = [];
  let mp;
  mp = {
    makeProperty() {},
    lookupEspmRecordById: (id) => (records.has(id) ? { record: records.get(id), toGlobalRecordId: (l) => l } : {}),
    getIdFromDesc: (desc) => parseInt(desc, 16),
    getUserByActor: (id) => (users.has(id) ? 1 : -1),
    getAllForms: () => [],
    findFormsByPropertyValue: (name, value) => [...props].filter(([k, v]) => k.endsWith(`|${name}`) && v === value).map(([k]) => Number(k.split('|')[0])),
    destroyActor: (id) => destroyed.push(id),
    get: (id, name) => {
      if (name === 'neighbors') return [...new Set([...props.keys()].map((k) => Number(k.split('|')[0])))].filter((x) => x !== id);
      return props.get(`${id}|${name}`);
    },
    set: (id, name, value) => {
      const was = props.get(`${id}|${name}`);
      props.set(`${id}|${name}`, value);
      if (name === 'isDead' && value && !was) { summons.onDeath(id); powers.onDeath(id); }
    }
  };
  const chars = new Map([[CASTER, { characterId: 1 }], [PLAYER2, { characterId: 2 }]]);
  t.mock.method(commands, 'getActiveCharacterData', (id) => chars.get(id) || null);
  t.mock.method(commands, 'sendNotification', (id, text) => notes.push(text));
  t.mock.method(commands, 'onCharacterRemoved', () => () => {});
  t.mock.method(deathEvents, 'subscribe', () => {});
  t.mock.method(deathEvents, 'unsubscribe', () => {});
  const put = (id, where = {}) => props.set(`${id}|locationalData`, { pos: [0, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: HOME, ...where });
  put(CASTER);
  put(PLAYER2, { pos: [0, 100, 0] });
  props.set(`${CASTER}|inventory`, { entries: [] });
  let next = 0x7000;
  const npc = (race, level, { dead = false, pos = [0, 300, 0] } = {}) => {
    const id = next++;
    props.set(`${id}|templateChain`, [npcBase(race, level)]);
    props.set(`${id}|isDead`, dead);
    props.set(`${id}|inventory`, { entries: [{ baseId: 0xabc, count: 1 }] });
    put(id, { pos });
    return id;
  };
  const quiet = { log() {}, error(...a) { notes.push(`ERROR ${a.join(' ')}`); } };
  magicEffects.initialize({ mp });
  summons.initialize({ mp: () => mp, now: () => Date.now(), hasNode: async () => false, logger: quiet });
  // The powers read the same fake server.
  powers.initialize({ mp: () => mp, isPrisoner: async () => prisoner, logger: quiet });
  t.after(() => { magicEffects.shutdown(); summons.shutdown(); summons._resetForTest(); });
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return {
    mp, notes, destroyed, npc, settle,
    get: (id, name) => props.get(`${id}|${name}`),
    hit: async (target, spellId, effects) => { mp.onSpellHit(target, CASTER, spellId, effects || [{ mgef: spellId + 1, type: 0, av: 24, mag: 1, dur: 0 }]); await settle(); },
    cast: async (spellId) => { await powers.onCast(CASTER, spellId); await settle(); },
    wait: async (ms) => { t.mock.timers.tick(ms); await settle(); },
    carry: (entries) => props.set(`${CASTER}|inventory`, { entries }),
    carried: (id) => (props.get(`${CASTER}|inventory`).entries.filter((e) => e.baseId === id).reduce((n, e) => n + e.count, 0))
  };
}
const statuses = (w, id) => ((w.get(id, 'obMagicFx') || {}).list || []).map((e) => e.st);

test('script properties are read from the plugin data', () => {
  const s = parseScripts(vmad({ basicTeleportScript: { fWaitTime: 1.5, TeleportMarker: { form: 0x455385 } } }));
  assert.deepEqual(s, { basicteleportscript: { fWaitTime: 1.5, TeleportMarker: 0x455385 } });
});

test('turn undead: weak undead flee, strong undead and the living do not', async (t) => {
  const w = setup(t);
  const fx = [{ mgef: 1, type: 24, av: 0, mag: 10, dur: 30, shader: 0 }, { mgef: 2, type: 33, av: 0, mag: 0.25, dur: 0, shader: 0 }];
  const weak = w.npc('undead', 8);
  const strong = w.npc('undead', 20);
  const wolf = w.npc('wolf', 2);
  for (const id of [weak, strong, wolf]) await w.hit(id, TURN, fx);
  assert.deepEqual(statuses(w, weak), ['fear', 'stagger']);
  assert.deepEqual(statuses(w, strong), []);
  assert.deepEqual(statuses(w, wolf), []);
});

test('banish kills a wild Daedra up to its level and nothing else', async (t) => {
  const w = setup(t);
  const dremora = w.npc('daedra', 12);
  const lord = w.npc('daedra', 46);
  const bandit = w.npc('person', 5);
  for (const id of [dremora, lord, bandit]) await w.hit(id, BANISH);
  assert.equal(w.get(dremora, 'isDead'), true);
  assert.equal(w.get(lord, 'isDead'), false);
  assert.equal(w.get(bandit, 'isDead'), false);
});

test('a raised corpse serves its caster, then falls dead with nothing on it and cannot be raised again', async (t) => {
  const w = setup(t);
  const body = w.npc('person', 6, { dead: true });
  await w.hit(body, RAISE);
  assert.equal(w.get(body, 'isDead'), false);
  assert.equal(w.get(body, 'obSummon').owner, CASTER);
  await w.wait(125000);
  await w.wait(500);
  assert.equal(w.get(body, 'isDead'), true);
  assert.equal(w.get(body, 'obSummon').owner, 0);
  assert.deepEqual(w.get(body, 'inventory').entries, []);
  assert.deepEqual(w.destroyed, []);
  await w.hit(body, RAISE);
  assert.equal(w.get(body, 'isDead'), true);
});

test('raise dead without a reported hit takes the corpse aimed at, once', async (t) => {
  const w = setup(t);
  const behind = w.npc('wolf', 2, { dead: true, pos: [0, -300, 0] });
  const ahead = w.npc('wolf', 2, { dead: true, pos: [20, 600, 0] });
  await w.cast(RAISE);
  await w.wait(1000);
  assert.equal(w.get(ahead, 'isDead'), false);
  assert.equal(w.get(behind, 'isDead'), true);
});

test('raise dead refuses strong corpses, Daedra and players', async (t) => {
  const w = setup(t);
  const strong = w.npc('person', 30, { dead: true });
  const daedra = w.npc('daedra', 2, { dead: true });
  await w.hit(strong, RAISE);
  await w.hit(daedra, RAISE);
  await w.hit(PLAYER2, RAISE);
  assert.equal(w.get(strong, 'isDead'), true);
  assert.equal(w.get(daedra, 'isDead'), true);
  assert.equal(w.get(PLAYER2, 'obSummon'), undefined);
});

test('a raised one killed in a fight is not destroyed', async (t) => {
  const w = setup(t);
  const body = w.npc('person', 6, { dead: true });
  await w.hit(body, RAISE);
  w.mp.set(body, 'isDead', true);
  await w.wait(5000);
  assert.deepEqual(w.destroyed, []);
  assert.equal(w.get(body, 'obSummon').owner, 0);
});

test('command: a person serves for the time and lives on; players and undead do not obey', async (t) => {
  const w = setup(t);
  const bandit = w.npc('person', 10);
  const draugr = w.npc('undead', 5);
  for (const id of [bandit, draugr, PLAYER2]) await w.hit(id, COMMAND);
  assert.equal(w.get(bandit, 'obSummon').owner, CASTER);
  assert.equal(w.get(draugr, 'obSummon'), undefined);
  assert.equal(w.get(PLAYER2, 'obSummon'), undefined);
  await w.wait(33000);
  assert.equal(w.get(bandit, 'obSummon').owner, 0);
  assert.equal(w.get(bandit, 'isDead'), false);
});

test('exile hides a target and brings it back, also after a restart', async (t) => {
  const w = setup(t);
  const bandit = w.npc('person', 10);
  await w.hit(bandit, EXILE);
  assert.equal(w.get(bandit, 'isDisabled'), true);
  await w.wait(15500);
  assert.equal(w.get(bandit, 'isDisabled'), false);
  w.mp.set(bandit, 'isDisabled', true);
  w.mp.set(bandit, 'private.indexed.obExiled', 'yes');
  powers.initialize({});
  assert.equal(w.get(bandit, 'isDisabled'), false);
});

test('spells around the caster reach every NPC in range that has a mind', async (t) => {
  const w = setup(t);
  const near = w.npc('person', 10);
  const near2 = w.npc('wolf', 3, { pos: [500, 0, 0] });
  const far = w.npc('person', 10, { pos: [9000, 0, 0] });
  const draugr = w.npc('undead', 3);
  await w.cast(MAYHEM);
  assert.deepEqual([near, near2, far, draugr].map((id) => statuses(w, id)), [['frenzy'], ['frenzy'], [], []]);
  assert.deepEqual(statuses(w, PLAYER2), []);
});

test('soul trap fills the smallest gem that fits; a person needs a black one', async (t) => {
  const w = setup(t);
  w.carry([{ baseId: 0x2e4e2, count: 1 }, { baseId: 0x2e4e6, count: 2 }]);
  const elk = w.npc('wolf', 8);
  await w.hit(elk, TRAP);
  w.mp.set(elk, 'isDead', true);
  await w.settle();
  assert.equal(w.carried(0x2e4e6), 1);
  assert.equal(w.carried(0x2e4f3), 1);
  assert.equal(w.carried(0x2e4e2), 1);
  const bandit = w.npc('person', 1);
  await w.hit(bandit, TRAP);
  w.mp.set(bandit, 'isDead', true);
  await w.settle();
  assert.equal(w.carried(0x2e504), 0);
  assert.match(w.notes.at(-1), /no soul gem/);
});

test('a weapon with soul trap fills a gem, also when its first blow kills', async (t) => {
  const w = setup(t);
  const ench = spell(1, { type: 23, dur: 10 });
  records.set(ench, { ...records.get(ench), type: 'ENCH' });
  const [bow, plain, made] = [0x9001, 0x9002, 0x9003];
  records.set(bow, { type: 'WEAP', fields: [{ type: 'EITM', data: u32le(ench) }] });
  records.set(plain, { type: 'WEAP', fields: [] });
  records.set(made, { type: 'WEAP', fields: [] });
  const trap = [...records.keys()].find((id) => id > ench - 5 && records.get(id).type === 'MGEF' && records.get(id).fields[0].data[64] === 23);
  const enchantment = `w;${trap.toString(16)}:0:0:10:1:0`;
  w.carry([{ baseId: 0x2e4e4, count: 5 }, { baseId: made, count: 1, enchantment }]);
  w.mp.set(CASTER, 'equipment', { inv: { entries: [{ baseId: made, count: 1, worn: true, enchantment }] } });
  const kill = (id) => w.mp.set(id, 'isDead', true);

  const hitThenKilled = w.npc('wolf', 8);
  powers.onWeaponHit(hitThenKilled, CASTER, bow);
  kill(hitThenKilled);
  assert.equal(w.carried(0x2e4e5), 1);

  const oneBlow = w.npc('wolf', 8);
  kill(oneBlow);
  powers.onWeaponHit(oneBlow, CASTER, bow);
  powers.onWeaponHit(oneBlow, CASTER, bow);
  assert.equal(w.carried(0x2e4e5), 2);

  const byMade = w.npc('wolf', 8);
  powers.onWeaponHit(byMade, CASTER, made);
  kill(byMade);
  assert.equal(w.carried(0x2e4e5), 3);

  const byPlain = w.npc('wolf', 8);
  powers.onWeaponHit(byPlain, CASTER, plain);
  kill(byPlain);
  const tooLate = w.npc('wolf', 8);
  powers.onWeaponHit(tooLate, CASTER, bow);
  await w.wait(11000);
  kill(tooLate);
  const oldBody = w.npc('wolf', 8);
  kill(oldBody);
  await w.wait(2000);
  powers.onWeaponHit(oldBody, CASTER, bow);
  assert.equal(w.carried(0x2e4e5), 3);
});

test('transmute turns looted iron ore into silver, then silver into gold', async (t) => {
  const w = setup(t);
  w.carry([{ baseId: ORE[0], count: 3 }, { baseId: ORE[1], count: 1 }]);
  await w.cast(TRANSMUTE);
  assert.deepEqual(ORE.map(w.carried), [1, 2, 0]);
  await w.wait(1500);
  await w.cast(TRANSMUTE);
  assert.deepEqual(ORE.map(w.carried), [1, 0, 1]);
  await w.wait(1500);
  await w.cast(TRANSMUTE);
  assert.match(w.notes.at(-1), /no ore/);
});

test('mark and recall, and a beacon', async (t) => {
  const w = setup(t);
  await w.cast(RECALL);
  assert.match(w.notes.at(-1), /not marked/);
  await w.cast(MARK);
  w.mp.set(CASTER, 'locationalData', { pos: [9999, 5, 5], rot: [0, 0, 0], cellOrWorldDesc: 'abc:Skyrim.esm' });
  await w.wait(1000);
  await w.cast(RECALL);
  await w.wait(1500);
  assert.deepEqual(w.get(CASTER, 'locationalData'), { pos: [0, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: HOME });
  await w.cast(BEACON);
  await w.wait(1500);
  assert.deepEqual(w.get(CASTER, 'locationalData').pos, powers.MARKERS['455385:MysticismMagic.esp'].pos);
});

test('no teleport out of jail', async (t) => {
  const w = setup(t, { prisoner: true });
  await w.cast(BEACON);
  await w.wait(2000);
  assert.deepEqual(w.get(CASTER, 'locationalData').pos, [0, 0, 0]);
  assert.match(w.notes.at(-1), /jail/);
});

test('conditions: keyword of the target, perk of the caster, OR groups, and what the server cannot know', () => {
  const { conditionsMet } = require('./core/spell-records');
  const c = (fn, op, value, or = false) => ({ fn, op, value, or, run: 0 });
  const ask = (x) => ({ 560: 0, 448: 1 }[x.fn]);
  assert.equal(conditionsMet([], ask), true);
  assert.equal(conditionsMet([c(560, 0, 1)], ask), false, 'not a construct');
  assert.equal(conditionsMet([c(560, 1, 1), c(448, 0, 1)], ask), true);
  assert.equal(conditionsMet([c(560, 0, 1, true), c(448, 0, 1)], ask), true, 'one of the two');
  assert.equal(conditionsMet([c(560, 0, 1, true), c(560, 0, 1), c(448, 0, 1)], ask), false);
  assert.equal(conditionsMet([c(999, 0, 1)], ask), true, 'unknown passes');
});
