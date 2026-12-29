'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('./skills-service');
const skills = require('./core/skills');

const PLAYER = 0xff000010;
const DAY = 86400000;

async function setup(t, { row = null, staff = false, waits = true } = {}) {
  service._resetForTest();
  const w = { now: 1e9, cell: '1a26f:Skyrim.esm', writes: [], notes: [], staff };
  t.after(() => { service._resetForTest(); require('./class-service').forget(PLAYER); });
  service.configure({
    db: {
      async query(sql, params) {
        if (/^\s*SELECT \* FROM character_progression/i.test(sql) && row) return [row];
        if (/^\s*SELECT/i.test(sql)) return [];
        w.writes.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
        return { affectedRows: 1 };
      }
    },
    commands: {
      getActiveCharacterData: (id) => (id === PLAYER ? { characterId: 1 } : null),
      getActiveActorByCharacterId: () => PLAYER,
      listActiveActorIds: () => [PLAYER],
      sendNotification: (id, m) => w.notes.push(m)
    },
    admin: { hasPermission: () => w.staff },
    mp: () => ({
      get: (id, prop) => (prop === 'appearance' ? { raceId: 0x13746, isFemale: false } : prop === 'locationalData' ? { cellOrWorldDesc: w.cell, pos: [0, 0, 0] } : null),
      set: () => {}
    }),
    logger: { log() {}, warn() {}, error() {} },
    now: () => w.now, changeWaits: waits,
    trackedPlugins: []
  });
  w.temple = () => { w.cell = '165a7:Skyrim.esm'; };
  w.level = (code, n) => service.awardExp(1, code, skills.expForLevel(n), { silent: false });
  w.view = async () => service.buildProfile(await service.loadState(1), { atTemple: w.cell === '165a7:Skyrim.esm' }).classes;
  return w;
}
const pick = (code) => service.chooseClass(1, PLAYER, code);

test('a class needs both skills at Adept, and a temple', async (t) => {
  const w = await setup(t);
  await service.chooseStart(1, PLAYER, { skills: ['one_handed', 'heavy_armor'] });
  w.temple();
  assert.equal((await pick('knight')).ok, false);
  await w.level('one_handed', 40);
  assert.equal((await pick('knight')).ok, false);
  assert.ok(!w.notes.some((n) => /New classes/.test(n)));
  await w.level('heavy_armor', 40);
  assert.ok(w.notes.some((n) => /New classes are open/.test(n)));
  w.cell = '1a26f:Skyrim.esm';
  assert.equal((await pick('knight')).code, 'no_temple');
  assert.equal((await w.view()).canChange, false);
  w.temple();
  assert.equal((await w.view()).canChange, true);
  const r = await pick('knight');
  assert.equal(r.ok, true, r.message);
  assert.equal((await w.view()).current.name, 'Knight');
  assert.deepEqual(w.writes.filter((x) => /class_code/.test(x.sql)).at(-1).params, ['knight', '[]', 1]);
  assert.equal((await pick('rogue')).ok, false, 'light armor is not theirs');
});

test('changing: the first class starts no wait, each change makes the next longer', async (t) => {
  const w = await setup(t);
  await service.chooseStart(1, PLAYER, { skills: ['one_handed', 'heavy_armor'] });
  await w.level('one_handed', 40);
  await w.level('heavy_armor', 40);
  w.temple();
  await pick('knight');
  assert.equal((await pick('paladin')).ok, true);
  assert.equal((await pick('warrior')).code, 'cooldown');
  assert.equal((await w.view()).canChange, false);
  w.now += DAY;
  assert.equal((await pick('warrior')).ok, true);
  w.now += DAY;
  assert.equal((await pick('knight')).code, 'cooldown');
  w.staff = true;
  assert.equal((await pick('knight')).ok, true, 'staff do not wait');
});

test('setting aside a needed skill loses the class', async (t) => {
  const w = await setup(t);
  await service.chooseStart(1, PLAYER, { skills: ['one_handed', 'heavy_armor'] });
  await w.level('one_handed', 40);
  await w.level('heavy_armor', 40);
  w.temple();
  await pick('knight');
  const r = await service.swapMastery(1, PLAYER, { release: ['heavy_armor'] });
  assert.match(r.message, /You are no longer a Knight\./);
  assert.equal((await w.view()).current, null);
  assert.deepEqual(w.writes.filter((x) => /class_code/.test(x.sql)).at(-1).params, [null, '[]', 1]);
  await service.masterSkill(1, 'heavy_armor');
  assert.equal((await w.view()).current, null, 'it does not come back by itself');
});

test('a server without the new columns still loads characters', async (t) => {
  const w = await setup(t, { row: { character_id: 1, race_key: 'nord', is_female: 0, attr_base: '{}', attr_added: '{}' } });
  assert.equal((await w.view()).current, null);
});

test('the menu\'s button reaches the server', async (t) => {
  const w = await setup(t);
  await service.chooseStart(1, PLAYER, { skills: ['unarmed', 'athletics'] });
  await w.level('unarmed', 40);
  await w.level('athletics', 40);
  w.temple();
  assert.equal(await service.handleUiEvent(PLAYER, { type: 'skills:class', data: { code: 'monk' } }), true);
  assert.equal((await w.view()).current.name, 'Monk');
});

test('while the waits are off, skills and classes change at once and nothing counts later', async (t) => {
  const w = await setup(t, { waits: false });
  await service.chooseStart(1, PLAYER, { skills: ['one_handed', 'heavy_armor'] });
  await w.level('one_handed', 40);
  await w.level('heavy_armor', 40);
  assert.equal((await pick('knight')).code, 'no_temple');
  w.temple();
  for (const code of ['knight', 'paladin', 'warrior', 'knight']) assert.equal((await pick(code)).ok, true, code);
  assert.equal((await w.view()).canChange, true);
  assert.deepEqual(w.writes.filter((x) => /class_code/.test(x.sql)).at(-1).params, ['knight', '[]', 1]);
  for (const [out, into] of [['heavy_armor', 'archery'], ['archery', 'heavy_armor']]) {
    const r = await service.swapMastery(1, PLAYER, { release: [out], master: into });
    assert.equal(r.ok, true, r.message);
    assert.doesNotMatch(r.message, /next change/);
  }
  assert.ok(!w.writes.some((x) => /character_mastery_swaps/.test(x.sql)));
});
