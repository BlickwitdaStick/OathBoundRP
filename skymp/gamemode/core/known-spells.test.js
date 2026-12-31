'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const known = require('./known-spells');

const PLAYER = 0xff000010;

function server(learned, kinds = {}) {
  const sent = [];
  const calls = [];
  return {
    sent, calls, learned,
    getDescFromId: (id) => id.toString(16),
    getIdFromDesc: (desc) => parseInt(desc, 16),
    lookupEspmRecordById: (id) => { const d = Buffer.alloc(36); d.writeUInt32LE(kinds[id] || 0, 8); return { record: { fields: [{ type: 'SPIT', data: d }] } }; },
    callPapyrusFunction: (kind, cls, fn, self, args) => {
      calls.push(fn);
      if (fn === 'GetSpellCount') return learned.length;
      if (fn === 'RemoveSpell') { learned.splice(learned.indexOf(parseInt(args[0].desc, 16)), 1); return true; }
      return learned[args[0]] ? { type: 'espm', desc: learned[args[0]].toString(16) } : null;
    },
    set: (id, prop, value) => sent.push({ id, prop, value })
  };
}

test('sends the menu spells when they change, without diseases and abilities', () => {
  known.forget(PLAYER);
  const api = server([0x100, 0x101, 0x102, 0x103], { 0x101: 1, 0x102: 4, 0x103: 2 });
  known.sync(api, PLAYER, { now: 1000 });
  assert.equal(api.sent.length, 1);
  assert.deepEqual([api.sent[0].id, api.sent[0].prop], [PLAYER, known.PROPERTY]);
  assert.deepEqual([api.sent[0].value.at, api.sent[0].value.ids], [1000, [0x100, 0x103]]);
  api.calls.length = 0;
  known.sync(api, PLAYER, { now: 3000 });
  assert.deepEqual(api.calls, ['GetSpellCount'], 'only the count is read while nothing changed');
  api.learned[0] = 0x200;
  api.calls.length = 0;
  known.sync(api, PLAYER, { now: 302000 });
  assert.deepEqual(api.sent.at(-1).value.ids, [0x200, 0x103], 'one swapped for another is seen too');
  assert.equal(api.calls.filter((c) => c === 'GetNthSpell').length, 4, 'each spell is asked for once');
  known.sync(api, PLAYER, { now: 303000, force: true });
  assert.equal(api.sent.length, 3, 'a staff command sends it again');
});

test('the game puts back only what stays missing', () => {
  const real = Date.now;
  let now = 1e6;
  Date.now = () => now;
  try {
    const ids = Array.from({ length: 60 }, (_, i) => 0x100 + i);
    const has = new Set(ids.slice(1));
    const player = { hasSpell: (s) => has.has(s), addSpell: (s) => { has.add(s); return true; } };
    const ctx = { value: { at: 1, ids }, state: {}, sp: { Game: { getPlayer: () => player, getFormEx: (x) => x }, Spell: { from: (x) => x }, printConsole() {} } };
    const run = new Function('ctx', known.UPDATE_OWNER);
    run(ctx);
    assert.ok(!has.has(0x100), 'not at first sight');
    for (let i = 0; i < 12; i++) { now += 300; run(ctx); }
    assert.ok(has.has(0x100));
    assert.equal(has.size, 60);
  } finally { Date.now = real; }
});

const DRAINING_TOUCH = 0x2fdf7d;
const DISPEL_TARGET_EFFECT = 0x603f01;

test('shadow magic is taken on the server and in the game, and nothing else', () => {
  known.forget(PLAYER);
  const api = server([0x100, DRAINING_TOUCH, 0x103]);
  known.sync(api, PLAYER, { now: 1000 });
  assert.deepEqual(api.learned, [0x100, 0x103]);
  const { value } = api.sent[0];
  assert.deepEqual(value.ids, [0x100, 0x103]);
  assert.ok(value.lost.includes(DRAINING_TOUCH));

  const has = new Set([0x100, 0x103, DRAINING_TOUCH]);
  const filed = [];
  const player = { hasSpell: (s) => has.has(s), addSpell: (s) => has.add(s), removeSpell: (s) => has.delete(s), dispelSpell() {} };
  const ctx = { value, state: {}, sp: {
    Game: { getPlayer: () => player, getFormEx: (x) => x }, Spell: { from: (x) => x }, printConsole() {},
    MagicEffect: { from: (id) => ({ setAssociatedSkill: (school) => filed.push([id, school]) }) }
  } };
  new Function('ctx', known.UPDATE_OWNER)(ctx);
  assert.deepEqual([...has], [0x100, 0x103]);
  assert.ok(filed.some(([id, school]) => id === DISPEL_TARGET_EFFECT && school === 'Alteration'));
});

test('the settings spells of mods are taken from everyone', () => {
  assert.deepEqual(known.SETTINGS_SPELLS.map((d) => d.split(':')[1]), ['Cathedral Weathers.esp', 'Hothtrooper44_ArmorCompilation.esp']);
  known.forget(PLAYER);
  const api = server([0x100]);
  known.sync(api, PLAYER, { now: 1000 });
  for (const desc of known.SETTINGS_SPELLS) assert.ok(api.sent[0].value.lost.includes(parseInt(desc, 16)), desc);
});
