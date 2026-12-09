'use strict';

/**
 * survival-service against a fake `mp`, database and game clock: login/logout
 * persistence, time passing, eating, resting in beds, warmth from clothing,
 * and the /needs and /setneed commands.
 */

const assert = require('node:assert/strict');
const { describe, it, beforeEach, afterEach } = require('node:test');
const service = require('./survival-service');
const activationEvents = require('./core/activation-events');

const ACTOR = 0xff000010;
const STAFF = 0xff000001;
const CHAR = 10;
const TAMRIEL = 0x3c;
const INN = 0x16bdf;          // an interior cell
const COLD_CELL = 0x1527e;    // in data coldInteriorCells
const BED = 0xb100;           // reference
const BEDROLL = 0xb200;
const BED_BASE = 0x5001;
const BEDROLL_BASE = 0x5002;
const CHAIR = 0xb300;
const CHAIR_BASE = 0x5003;
const TAVERN = 0x16be0;       // an interior cell whose location is an inn
const TAVERN_LOC = 0x9001;
const LOC_TYPE_INN = 0x1cb87;
const HOT_STEW = 0xfe0019e9;  // Survival_FoodHotHorkerStew once resolved from its FormDesc
const WARM_COAT = 0x7001;
const IRON_HELM = 0x7002;
const TORCH = 0x1d4ec;
const KW_WARM = 0x1002ed9;
const KW_BODYHEAD = 0x1002edb;

let rows;        // character_id → needs row
let notes;
let hours;       // game clock
let nowMs;
let loc;         // actor's locationalData
let worn;        // equipment entries

const kwda = (...ids) => {
  const b = Buffer.alloc(ids.length * 4);
  ids.forEach((id, i) => b.writeUInt32LE(id, i * 4));
  return [...b];
};

function fakeMp() {
  return {
    getIdFromDesc: (desc) => {
      if (desc === '9e8:ccQDRSSE001-SurvivalMode.esl') return HOT_STEW;
      if (desc.includes(':')) return parseInt(desc.split(':')[0], 16);
      return 0xff000000 + parseInt(desc, 16);
    },
    get: (id, prop) => {
      if (prop === 'locationalData' && id === ACTOR) return loc;
      if (prop === 'equipment' && id === ACTOR) return { inv: { entries: worn } };
      if (prop === 'baseDesc' && id === BED) return `${BED_BASE.toString(16)}:Skyrim.esm`;
      if (prop === 'baseDesc' && id === BEDROLL) return `${BEDROLL_BASE.toString(16)}:Skyrim.esm`;
      if (prop === 'baseDesc' && id === CHAIR) return `${CHAIR_BASE.toString(16)}:Skyrim.esm`;
      return undefined;
    },
    lookupEspmRecordById: (id) => {
      if (id === TAMRIEL) return { record: { type: 'WRLD', fields: [] } };
      if (id === INN || id === COLD_CELL) return { record: { type: 'CELL', fields: [] } };
      if (id === BED_BASE) return { record: { type: 'FURN', editorId: 'CommonBedDouble01', fields: [] } };
      if (id === BEDROLL_BASE) return { record: { type: 'FURN', editorId: 'BedrollGround01', fields: [] } };
      if (id === CHAIR_BASE) return { record: { type: 'FURN', editorId: 'CommonChair01', fields: [] } };
      if (id === TAVERN) return { record: { type: 'CELL', fields: [{ type: 'XLCN', data: kwda(TAVERN_LOC) }] }, toGlobalRecordId: (x) => x };
      if (id === TAVERN_LOC) return { record: { type: 'LCTN', fields: [{ type: 'KWDA', data: kwda(LOC_TYPE_INN) }] }, toGlobalRecordId: (x) => x };
      if (id === WARM_COAT) return { record: { type: 'ARMO', fields: [{ type: 'KWDA', data: kwda(KW_WARM, KW_BODYHEAD) }] }, toGlobalRecordId: (x) => x };
      if (id === IRON_HELM) return { record: { type: 'ARMO', fields: [{ type: 'KWDA', data: kwda(KW_BODYHEAD) }] }, toGlobalRecordId: (x) => x };
      if (id === TORCH) return { record: { type: 'LIGH', fields: [] } };
      return {};
    }
  };
}

function fakeDb() {
  return {
    async query(sql, p) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SELECT hunger, thirst, exhaustion, cold FROM character_needs')) return rows.has(p[0]) ? [rows.get(p[0])] : [];
      if (s.startsWith('INSERT INTO character_needs')) {
        rows.set(p[0], { hunger: p[1], thirst: p[2], exhaustion: p[3], cold: p[4] });
        return {};
      }
      throw new Error(`unexpected SQL: ${s}`);
    }
  };
}

const lastNote = () => notes.at(-1)?.message;
const needs = () => rows.get(CHAR);

beforeEach(() => {
  service._resetForTest();
  activationEvents._resetForTest();
  rows = new Map();
  notes = [];
  hours = 1000;
  nowMs = 0;
  loc = { pos: [0, 0, 0], cellOrWorldDesc: `${INN.toString(16)}:Skyrim.esm` };
  worn = [];
  global.mp = { getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm` };
  service.configure({
    db: fakeDb(),
    mp: fakeMp(),
    commands: { sendNotification: (actorId, message) => notes.push({ actorId, message }) },
    gameHours: () => hours,
    isStaff: (id) => id === STAFF,
    now: () => nowMs,
    logger: { log() {}, warn() {}, error() {} }
  });
});
afterEach(() => { service._resetForTest(); delete global.mp; });

async function login(start) {
  if (start) rows.set(CHAR, start);
  await service.onLogin(ACTOR, CHAR);
}

describe('survival-service: sessions', () => {
  it('a new character starts fine; hunger grows with game time, exhaustion with real time', async () => {
    await login();
    hours += 0.5;
    nowMs += 60000;
    await service.update(ACTOR);
    await service.onDisconnect(ACTOR);
    assert.deepEqual(needs(), { hunger: 3.75, thirst: 5, exhaustion: 1, cold: 0 });
  });

  it('needs carry over between sessions; time offline does not count', async () => {
    await login({ hunger: 500, exhaustion: 100, cold: 0 });
    await service.onDisconnect(ACTOR);
    hours += 48; // two game days offline
    await login();
    await service.update(ACTOR);
    assert.equal(service.isOnline(ACTOR), true);
    await service.onDisconnect(ACTOR);
    assert.deepEqual(needs(), { hunger: 500, thirst: 0, exhaustion: 100, cold: 0 });
  });

  it('one tick never moves more than one game hour', async () => {
    await login();
    hours += 30;
    await service.update(ACTOR);
    await service.onDisconnect(ACTOR);
    assert.equal(needs().hunger, 7.5);
  });

  it('tells the player when a need changes stage, and saves then', async () => {
    await login({ hunger: 75, exhaustion: 0, cold: 0 });
    hours += 1;
    await service.update(ACTOR);
    assert.equal(lastNote(), 'You feel satisfied.');
    assert.equal(needs().hunger, 82.5);
  });
});

describe('survival-service: cold', () => {
  it('cold interiors chill you; ordinary interiors warm you', async () => {
    loc = { pos: [0, 0, 0], cellOrWorldDesc: `${COLD_CELL.toString(16)}:Skyrim.esm` };
    await login();
    hours += 1;
    const s = await service.update(ACTOR);
    assert.equal(s.area, 'coldIndoors');
    assert.equal(s.needs.cold, 150);
    loc = { pos: [0, 0, 0], cellOrWorldDesc: `${INN.toString(16)}:Skyrim.esm` };
    hours += 1;
    const warm = await service.update(ACTOR);
    assert.equal(warm.area, 'indoors');
    assert.equal(warm.needs.cold, 0);
  });

  it('high up outdoors is freezing; a warm coat, a helmet and a torch slow it', async () => {
    loc = { pos: [0, 0, 20000], cellOrWorldDesc: '3c:Skyrim.esm' };
    await login();
    hours += 1;
    const bare = (await service.update(ACTOR)).needs.cold;
    assert.equal(bare, 580);

    await service.onDisconnect(ACTOR);
    rows.set(CHAR, { hunger: 0, exhaustion: 0, cold: 0 });
    worn = [{ baseId: WARM_COAT, count: 1, worn: true }, { baseId: IRON_HELM, count: 1, worn: true }, { baseId: TORCH, count: 1, wornLeft: true }];
    await login();
    hours += 1;
    const dressed = (await service.update(ACTOR)).needs.cold;
    // coat 0.2 + helmet 0.1 + torch 0.12 = 0.42 warmth
    assert.equal(Math.round(dressed), Math.round(580 * 0.58));
  });

  it('a hot meal removes cold and keeps you warmer for two game hours', async () => {
    loc = { pos: [0, 0, 20000], cellOrWorldDesc: '3c:Skyrim.esm' };
    await login({ hunger: 300, exhaustion: 0, cold: 600 });
    service.handleEat(ACTOR, HOT_STEW);
    assert.equal(notes.some((n) => n.message === 'The hot meal warms you.'), true);
    hours += 1;
    const s = await service.update(ACTOR);
    assert.equal(s.needs.hunger, 7.5, 'large meal: 300 - 380 → 0, then one game hour');
    assert.equal(Math.round(s.needs.cold), Math.round(400 + 580 * 0.88));
  });
});

describe('survival-service: eating and resting', () => {
  it('vanilla food restores hunger by its meal size from the data; unknown items do nothing', async () => {
    const data = require('./data/survival-data.json');
    const restore = require('./core/survival-needs').FOOD_HUNGER[data.foods['0x64b43'].hunger]; // FoodPie
    await login({ hunger: 500, exhaustion: 0, cold: 0 });
    service.handleEat(ACTOR, 0x64b43);
    service.handleEat(ACTOR, 0x123456);
    const s = await service.update(ACTOR);
    assert.equal(s.needs.hunger, Math.max(0, 500 - restore));
  });

  it('pressing E on a bed rests you while you stay next to it', async () => {
    await login({ hunger: 0, exhaustion: 600, cold: 0 });
    assert.equal(service.handleActivation(BED, ACTOR), undefined, 'never blocks the bed');
    assert.match(lastNote(), /lie down to rest/);
    nowMs += 60000;
    assert.equal((await service.update(ACTOR)).needs.exhaustion, 585);
    loc = { pos: [500, 0, 0], cellOrWorldDesc: loc.cellOrWorldDesc };
    nowMs += 60000;
    const s = await service.update(ACTOR);
    assert.equal(notes.some((n) => n.message === 'You get up.'), true);
    assert.equal(s.needs.exhaustion, 586);
  });

  it('a seat rests you too, twice as fast in an inn', async () => {
    loc = { pos: [0, 0, 0], cellOrWorldDesc: `${TAVERN.toString(16)}:Skyrim.esm` };
    await login({ hunger: 0, exhaustion: 300, cold: 0 });
    service.handleActivation(CHAIR, ACTOR);
    assert.match(lastNote(), /sit down to rest.*inn lets you rest twice as fast/);
    nowMs += 60000;
    assert.equal((await service.update(ACTOR)).needs.exhaustion, 270);
  });

  it('standing still in an inn rests you; outside one it does not', async () => {
    loc = { pos: [0, 0, 0], cellOrWorldDesc: `${TAVERN.toString(16)}:Skyrim.esm` };
    await login({ hunger: 0, exhaustion: 300, cold: 0 });
    nowMs += 10000;
    await service.update(ACTOR);
    nowMs += 60000;
    assert.equal(Math.round((await service.update(ACTOR)).needs.exhaustion), 270, 'the first look only finds where you stand');
    loc = { pos: [0, 0, 0], cellOrWorldDesc: `${INN.toString(16)}:Skyrim.esm` };
    nowMs += 60000;
    assert.equal(Math.round((await service.update(ACTOR)).needs.exhaustion), 271);
  });

  it('other furniture and offline players are ignored', async () => {
    assert.equal(service.handleActivation(BED, ACTOR), undefined);
    assert.equal(notes.length, 0);
  });
});

describe('survival-service: commands', () => {
  const cmd = (name) => service.commandDefs().find((c) => c.name === name).handler;

  it('/needs shows every need with its stage and where you are', async () => {
    await login({ hunger: 400, exhaustion: 50, cold: 0 });
    await cmd('/needs')(ACTOR, '');
    assert.match(lastNote(), /Hunger: Hungry \(400\/1000\) · Thirst: Quenched \(0\/1000\) · Exhaustion: Well Rested \(50\/960\) · Cold: Warm \(0\/1000\) · You are in indoors/);
  });

  it('/setneed is staff only and validates input', async () => {
    await login();
    await cmd('/setneed')(ACTOR, `0x${ACTOR.toString(16)} hunger 900`);
    assert.equal(lastNote(), 'Staff only.');
    await cmd('/setneed')(STAFF, `0x${ACTOR.toString(16)} mana 10`);
    assert.match(lastNote(), /hunger, thirst, exhaustion or cold/);
    await cmd('/setneed')(STAFF, `0x${ACTOR.toString(16)} hunger 900`);
    assert.match(lastNote(), /hunger set to 900: Starving/);
    assert.equal(needs().hunger, 900);
  });
});

it('HUD payload: full meters when fine, empty at the worst, stage names', () => {
  const svc = require('./survival-service');
  const p = svc.hudPayload({ needs: { hunger: 0, exhaustion: 960, cold: 400 }, area: 'temperate', resting: null });
  assert.equal(p.needs.hunger.fill, 100);
  assert.equal(p.needs.hunger.name, 'Well Fed');
  assert.equal(p.needs.exhaustion.fill, 0);
  assert.equal(p.needs.exhaustion.name, 'Debilitated');
  assert.equal(p.needs.cold.fill, 60);
  assert.equal(p.needs.cold.name, 'Very Cold');
  assert.equal(typeof p.key, 'string');
});

it('HUD client snippet is valid and forwards each new value once', () => {
  const svc = require('./survival-service');
  const calls = [];
  const ctx = { state: {}, value: { key: 'a', needs: {} }, sp: { browser: { executeJavaScript: (s) => calls.push(s) } } };
  const run = new Function('ctx', svc.HUD_UPDATE_OWNER);
  run(ctx); run(ctx);
  assert.equal(calls.length, 1);
  ctx.value = { key: 'b', needs: {} };
  run(ctx);
  assert.equal(calls.length, 2);
});

it('Survival Mode globals: server needs in whole numbers, sent when they change', () => {
  const svc = require('./survival-service');
  const p = svc.smiPayload({ needs: { hunger: 120.4, exhaustion: 300.6, cold: -2, thirst: 50 } });
  assert.deepEqual({ h: p.hunger, e: p.exhaustion, c: p.cold }, { h: 120, e: 301, c: 0 });
  assert.equal(p.key, '120/301/0');
  assert.deepEqual(p.scales.exhaustion, [75, 150, 325, 500, 740, 960]);
  assert.equal(p.exhaustionCap, 3);
});

// The game's own values (Survival Mode Improved's overrides).
const GAME_GLOBALS = {
  'ccQDRSSE001-SurvivalMode.esl': { 0x806: 40, 0x802: 80, 0x803: 140, 0x804: 240, 0x805: 360, 0x80C: 468, 0x84A: 578, 0x84B: 900 },
  'SurvivalModeImproved.esp': { 0xA17: 80, 0xA18: 160, 0xA19: 240, 0xA1A: 360, 0xA1B: 480, 0xD20: 25, 0xD21: 150, 0xD22: 250, 0xD23: 450, 0xD24: 700 }
};
function runSmi(needs, globals = GAME_GLOBALS) {
  const svc = require('./survival-service');
  const set = new Map();
  const sp = {
    Game: { getFormFromFile: (id, file) => ({ id, file }) },
    GlobalVariable: { from: (f) => ({ getValue: () => (globals[f.file] || {})[f.id] || 0, setValue: (v) => set.set(`${f.file}:${f.id.toString(16)}`, v) }) }
  };
  new Function('ctx', svc.SMI_UPDATE_OWNER)({ value: svc.smiPayload({ needs }), state: {}, sp });
  const cc = (id) => set.get(`ccQDRSSE001-SurvivalMode.esl:${id.toString(16)}`);
  return { cc, smi: (id) => set.get(`SurvivalModeImproved.esp:${id.toString(16)}`) };
}

it('each need lands in the same stage in the game as on the HUD', () => {
  const svc = require('./survival-service');
  // Server stage edges map onto the game's.
  assert.equal(svc.toGameScale(80, [80, 160, 340, 520, 770, 1000], [40, 80, 140, 240, 360, 468]), 40);
  assert.equal(svc.toGameScale(430, [80, 160, 340, 520, 770, 1000], [40, 80, 140, 240, 360, 468]), 190);
  assert.equal(svc.toGameScale(2000, [80, 160, 340, 520, 770, 1000], [40, 80, 140, 240, 360, 468]), 468);
  assert.equal(svc.toGameScale(-5, [1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6]), 0);
  // Peckish on the HUD (hunger 200) was game stage 4 (>= 140... 240) before; now game stage 2.
  const r = runSmi({ hunger: 200, exhaustion: 0, cold: 200 });
  assert.ok(r.cc(0x81A) >= 80 && r.cc(0x81A) < 140, 'hunger: Peckish -> game stage 2');
  assert.ok(r.cc(0x81B) >= 150 && r.cc(0x81B) < 250, 'cold: Chilly -> game stage 2');
  assert.equal(r.cc(0x828), 1);
  assert.equal(r.smi(0xF2B), 1, 'exhaustion does not shrink max magicka');
});

it('exhaustion stops at Tired in the game: Weary and Debilitated slow regen by half, never stop it', () => {
  assert.ok(runSmi({ hunger: 0, exhaustion: 400, cold: 0 }).cc(0x816) >= 240, 'Tired is still Tired');
  for (const e of [600, 800, 960]) {
    const v = runSmi({ hunger: 0, exhaustion: e, cold: 0 }).cc(0x816);
    assert.ok(v >= 240 && v < 360, `${e} -> game stage 3 (${v})`);
  }
});

it('until the game values can be read, the raw value goes through and they are read again later', () => {
  const r = runSmi({ hunger: 100, exhaustion: 0, cold: 0 }, {});
  assert.equal(r.cc(0x81A), 100);
});
