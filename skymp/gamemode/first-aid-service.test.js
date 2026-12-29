'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const service = require('./first-aid-service');
const rules = require('./core/first-aid');
const registry = require('./core/interaction-registry');

const [ME, YOU] = [0xff000010, 0xff000011];
const [MINE, YOURS] = [16, 17];
const id = (key) => rules.ITEMS[key].local;
const has = (...keys) => keys.map((k) => ({ baseId: id(k), count: 1 }));
const flush = () => new Promise((r) => setImmediate(r));

async function setup(inv = [], dbDown = false) {
  const t = { notes: [], orders: [], rows: [], near: true, downed: new Set(), now: 1000, timers: [], actions: [] };
  const api = t.api = { makeProperty() {}, makeEventSource() {} };
  const invs = new Map([[ME, { entries: inv }], [YOU, { entries: [] }]]);
  await service.initialize({
    mp: () => Object.assign(api, {
      getIdFromDesc: (d) => parseInt(d, 16),
      get: (a) => invs.get(a),
      set: (a, k, v) => { if (k === 'inventory') invs.set(a, v); else t.orders.push([a, v]); }
    }),
    db: { query: async (sql, p = []) => {
      if (dbDown) throw new Error('no table');
      if (/^INSERT/.test(sql)) t.rows.push({ id: t.rows.length + 1, character_id: p[0], place: p[1], kind: p[2] });
      else if (/^DELETE/.test(sql)) t.rows = t.rows.filter((r) => !(r.id === p[0] && r.character_id === p[1]));
      else if (/WHERE/.test(sql)) return t.rows.filter((r) => r.character_id === p[0]);
      return [];
    } },
    commands: {
      getActiveCharacterData: (a) => ({ characterId: a & 0xff }),
      getActiveActorByCharacterId: () => null,
      sendNotification: (a, text) => t.notes.push([a, text]),
      broadcastProximityMessage() {}
    },
    range: { assertRange: () => ({ ok: t.near }) },
    refresh() {},
    pushModal() {},
    isDowned: (c) => t.downed.has(c),
    registry: { ...registry, register: (a) => t.actions.push(a) },
    now: () => t.now,
    setTimeout: (f) => t.timers.push(f),
    logger: { log() {}, error() {} }
  });
  t.inv = (a = ME) => invs.get(a).entries;
  t.wait = async (ms) => {
    for (const end = t.now + ms; t.now < end;) { t.now += 1000; for (const f of t.timers.splice(0)) f(); await flush(); }
  };
  t.panel = (type, data, a = ME) => service.handlePanel(a, `panel:soul:injury:${type}`, data);
  return t;
}

afterEach(() => service.shutdown());

test('a healer examines, then treats what they carry the supplies for', async () => {
  const t = await setup(has('bandage', 'sutures'));
  await service.add(YOURS, 'left-arm', 'broken');
  await service.add(YOURS, 'chest', 'deep-cut');
  assert.equal(service.hasSeen(ME, YOU), false);
  assert.equal((await service.treatNext(ME, YOU)).ok, false, 'not before looking');
  await service.examine(ME, YOU);
  assert.deepEqual(t.notes.filter(([a]) => a === ME).map(([, x]) => x), [
    'A broken bone in the left arm: needs Splint and Bandage.',
    'A deep cut in the chest: needs Needle and Thread and Bandage.'
  ]);
  assert.equal(service.hasSeen(ME, YOU), true);
  assert.equal((await service.treatNext(ME, YOU)).ok, true);
  assert.equal(t.inv().length, 2, 'not spent yet');
  await t.wait(service.TREAT_MS + 1000);
  assert.deepEqual(t.inv(), []);
  assert.deepEqual(t.rows.map((r) => r.kind), ['broken']);
  assert.match((await service.treatNext(ME, YOU)).message, /Splint and Bandage/);
});

test('the injury of the game is told, examined, treated and taken off', async () => {
  const t = await setup(has('bandage', 'salve'));
  t.api[service.EVENT_SOURCE](YOU, 2);
  t.api[service.EVENT_SOURCE](YOU, 2);
  assert.deepEqual(t.notes, [[YOU, 'Major Injury. It needs Healing Salve and Bandage.']]);
  await service.examine(ME, YOU);
  assert.equal((await service.treatNext(ME, YOU)).ok, true);
  await t.wait(service.TREAT_MS + 1000);
  assert.deepEqual(t.inv(), []);
  assert.equal(t.orders[0][0], YOU);
  assert.ok(t.orders[0][1].n);
  assert.deepEqual((await service.panelPayload(YOURS)).injuries, []);
  t.api[service.EVENT_SOURCE](YOU, 0);
  t.api[service.EVENT_SOURCE](YOU, 9);
  assert.deepEqual((await service.panelPayload(YOURS)).injuries, []);
});

test('a player treats their own Major Injury, but not a Critical one', async () => {
  const t = await setup([...has('bandage', 'sutures', 'salve'), ...has('bandage', 'salve')]);
  t.api[service.EVENT_SOURCE](ME, 3);
  assert.equal((await t.panel('treat', { ref: 'injury-0' })).ok, false);
  t.api[service.EVENT_SOURCE](ME, 2);
  assert.equal(t.notes.length, 1, 'getting better is no news of an injury');
  assert.equal((await t.panel('treat', { ref: 'injury-0' })).ok, true);
  await t.wait(service.TREAT_MS + 1000);
  assert.equal(t.orders.filter(([, v]) => v).length, 1);
});

test('the game reports the worst injury once, and an order takes all off once', () => {
  const spells = new Set([0x84a, 0x84b]);
  const player = { hasSpell: (s) => spells.has(s), removeSpell: (s) => spells.delete(s) };
  const sent = [];
  let update;
  const sp = { on: (_n, f) => { update = f; }, Game: { getPlayer: () => player, getFormFromFile: (id) => id }, Spell: { from: (x) => x } };
  const now = Date.now;
  let at = 10000;
  Date.now = () => at;
  try {
    new Function('ctx', service.SOURCE_SNIPPET)({ sp, state: {}, sendEvent: (x) => sent.push(x) });
    update(); at += 2000; update();
    assert.deepEqual(sent, [2]);
    const heal = new Function('ctx', service.HEAL_SNIPPET);
    const ctx = { sp, state: {}, value: { n: 5 } };
    heal(ctx);
    assert.equal(spells.size, 0);
    spells.add(0x84a);
    heal(ctx);
    assert.equal(spells.size, 1, 'a new injury is not healed by an old order');
    at += 2000; update();
    assert.deepEqual(sent, [2, 1]);
    at += 11000; update();
    assert.deepEqual(sent, [2, 1, 1]);
  } finally { Date.now = now; }
});

test('walking off or going down stops it, and the supplies stay', async () => {
  for (const spoil of [(t) => { t.near = false; }, (t) => t.downed.add(MINE)]) {
    const t = await setup(has('bandage'));
    await service.add(YOURS, 'foot', 'sprain');
    await service.examine(ME, YOU);
    await service.treatNext(ME, YOU);
    await t.wait(2000);
    spoil(t);
    await t.wait(service.TREAT_MS);
    assert.equal(t.inv().length, 1);
    assert.equal(t.rows.length, 1);
    service.shutdown();
  }
});

test('one treatment at a time, and nothing is spent on an injury taken back', async () => {
  const t = await setup(has('bandage'));
  await service.add(YOURS, 'foot', 'sprain');
  await service.examine(ME, YOU);
  await service.treatNext(ME, YOU);
  assert.equal((await service.treatNext(ME, YOU)).ok, false);
  await service.remove(YOURS, 1);
  await t.wait(service.TREAT_MS + 1000);
  assert.equal(t.inv().length, 1);
});

test('alone, a player treats small injuries only', async () => {
  const t = await setup(has('bandage', 'sutures', 'splint'));
  assert.equal((await t.panel('add', { place: 'neck', kind: 'cut' })).ok, true);
  await t.panel('add', { place: 'back', kind: 'stab' });
  assert.match((await t.panel('treat', { ref: 'injury-2' })).message, /someone to treat you/);
  assert.equal((await t.panel('treat', { ref: 'injury-1' })).ok, true);
  await t.wait(service.TREAT_MS + 1000);
  assert.deepEqual(t.rows.map((r) => r.kind), ['stab']);
  assert.equal((await t.panel('remove', { ref: 'injury-2' })).ok, true);
  assert.equal(t.rows.length, 0);
});

test('only codes from the lists, up to the limit, and never another character\'s', async () => {
  const t = await setup();
  assert.equal((await service.add(MINE, 'tail', 'cut')).ok, false);
  assert.equal((await service.add(MINE, 'neck', '<b>')).ok, false);
  for (let i = 0; i < rules.MAX_INJURIES; i++) assert.equal((await service.add(MINE, 'neck', 'cut')).ok, true);
  assert.equal((await service.add(MINE, 'neck', 'cut')).ok, false);
  assert.equal((await t.panel('remove', { ref: 'injury-1' }, YOU)).ok, false);
  assert.equal(t.rows.length, rules.MAX_INJURIES);
});

test('the Soul tab gets strings only, and nothing while it is off', async () => {
  await setup();
  await service.add(MINE, 'neck', 'cut');
  const p = await service.panelPayload(MINE);
  assert.deepEqual(p.injuries, [{ ref: 'injury-1', text: 'A shallow cut on the neck', needs: 'Bandage', alone: 'yes', own: 'yes' }]);
  assert.equal(JSON.stringify(p).match(/:\s*\d/), null);
  service.shutdown();
  const t = await setup([], true);
  assert.deepEqual(await service.panelPayload(MINE), {});
  assert.equal(t.actions.length, 0);
});

test('the two actions are ones the menu accepts', async () => {
  const t = await setup();
  for (const a of t.actions) registry.register(a);
  assert.deepEqual(t.actions.map((a) => a.id), ['firstaid.examine', 'firstaid.treat']);
});
