'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const service = require('./first-aid-service');
const rules = require('./core/first-aid');
const classService = require('./class-service');

const ME = 0xff000010;
const FOE = 0xff000011;
const WOLF = 0x500;
const [SWORD, MACE, STAFF] = [0x10, 0x11, 0x12];
const flush = () => new Promise((r) => setImmediate(r));
const weapon = (anim, kw, editorId) => ({ record: { type: 'WEAP', editorId, fields: [{ type: 'DNAM', data: Uint8Array.from([anim]) }, { type: 'KWDA', data: new Uint8Array(new Uint32Array([kw]).buffer) }] } });

async function setup() {
  const t = { now: 1e6, roll: 0, rows: [], notes: [], told: [], downed: new Set(), god: new Set(), here: [ME, FOE], shares: [], hurtId: 0 };
  const items = new Map([[ME, []], [FOE, []]]);
  const records = {
    [SWORD]: weapon(1, 0x1e711, 'IronSword'), [MACE]: weapon(4, 0x1e714, 'IronMace'), [STAFF]: weapon(8, 0x1e716, 'StaffFire'),
    0x20: { record: { type: 'NPC_', fields: [{ type: 'ACBS', data: new Uint8Array(24) }, { type: 'RNAM', data: Uint8Array.from([0x21, 0, 0, 0]) }] } },
    0x21: { record: { type: 'RACE', editorId: 'WolfRace', fields: [] } }
  };
  const api = {
    makeProperty() {}, makeEventSource() {}, setHitShare: (x) => t.shares.push(x),
    getIdFromDesc: (d) => parseInt(d, 16),
    lookupEspmRecordById: (id) => records[id] || {},
    get: (a, prop) => (prop === 'inventory' ? { entries: items.get(a) } : prop === 'maxHealth' ? 100 : prop === 'templateChain' ? (a === WOLF ? [0x20] : []) : null),
    set: (a, prop, v) => { if (prop === 'inventory') items.set(a, v.entries); else t.told.push([a, prop, v]); }
  };
  await service.initialize({
    mp: () => api,
    db: { query: async (sql, p = []) => {
      if (/^INSERT/.test(sql)) t.rows.push({ id: (t.hurtId += 1), character_id: p[0], place: p[1], kind: p[2], since: t.now / 1000 });
      else if (/^DELETE/.test(sql)) t.rows = t.rows.filter((r) => r.id !== p[0]);
      else if (/WHERE/.test(sql)) return t.rows.filter((r) => r.character_id === p[0]);
      return [];
    } },
    commands: {
      getActiveCharacterData: (a) => (t.here.includes(a) ? { characterId: a & 0xff } : null),
      getActiveActorByCharacterId: (c) => t.here.find((a) => (a & 0xff) === c),
      listActiveActorIds: () => t.here,
      sendNotification: (a, text) => t.notes.push(text), broadcastProximityMessage() {}
    },
    refresh() {}, pushModal() {}, isDowned: (c) => t.downed.has(c), isGod: (a) => t.god.has(a),
    registry: { TARGET_TYPES: {}, AUDIT_LEVELS: {}, register() {} },
    random: () => t.roll, now: () => t.now, setTimeout() {}, logger: { log() {}, error(...a) { throw new Error(a.join(' ')); } }
  });
  await service.tick();
  t.hit = async (source, damage, { by = FOE, blocked = false, target = ME } = {}) => { await service.onHit(target, by, source, blocked, damage); await flush(); };
  t.kinds = () => t.rows.map((r) => r.kind);
  t.api = api;
  return t;
}
afterEach(() => { classService.shutdown(); service.shutdown(); });

test('blades and teeth open a wound, maces break a limb, one of each', async () => {
  const t = await setup();
  await t.hit(SWORD, 20);
  assert.deepEqual(t.kinds(), ['bleeding']);
  assert.match(t.notes.at(-1), /bleeding wound in the left arm\. It needs Bandage: treat it/);
  assert.deepEqual(t.told.filter((x) => x[1] === service.BLEED_PROPERTY).at(-1), [ME, service.BLEED_PROPERTY, 1]);
  await t.hit(0x1f4, 20, { by: WOLF });
  assert.deepEqual(t.kinds(), ['bleeding'], 'one at a time');
  await t.hit(MACE, 20);
  assert.deepEqual(t.kinds(), ['bleeding', 'fracture']);
  assert.match(t.notes.at(-1), /Splint and Bandage, and someone else/);
});

test('a wolf bites, fists and staves do nothing', async () => {
  const t = await setup();
  await t.hit(0x1f4, 20);
  await t.hit(STAFF, 20);
  assert.deepEqual(t.kinds(), []);
  await t.hit(0x1f4, 20, { by: WOLF });
  assert.deepEqual(t.kinds(), ['bleeding']);
});

test('light, blocked and unlucky hits, the downed, staff in god mode and creatures get none', async () => {
  const t = await setup();
  await t.hit(SWORD, 7);
  await t.hit(SWORD, 50, { blocked: true });
  await t.hit(SWORD, 50, { target: WOLF });
  t.roll = 0.2; await t.hit(SWORD, 20);
  t.roll = 0.1; await t.hit(MACE, 20);
  t.roll = 0; t.downed.add(16); await t.hit(SWORD, 50);
  t.downed.clear(); t.god.add(ME); await t.hit(SWORD, 50);
  assert.deepEqual(t.kinds(), []);
});

test('wounds end by themselves, bleeding also on going down, and the next one waits', async () => {
  const t = await setup();
  await t.hit(SWORD, 20);
  await t.hit(MACE, 20);
  t.now += 2 * 60000; await service.tick();
  assert.deepEqual(t.kinds(), ['fracture']);
  assert.ok(t.notes.includes('Your left arm has stopped bleeding.'));
  assert.equal(t.told.filter((x) => x[1] === service.BLEED_PROPERTY).at(-1)[2], null);
  await t.hit(SWORD, 20);
  assert.deepEqual(t.kinds(), ['fracture'], 'not again at once');
  t.now += 60000; await t.hit(SWORD, 20);
  assert.deepEqual(t.kinds(), ['fracture', 'bleeding']);
  t.downed.add(16); await service.tick();
  assert.deepEqual(t.kinds(), ['fracture']);
  t.downed.clear(); t.now += 28 * 60000; await service.tick();
  assert.deepEqual(t.kinds(), []);
});

test('a wound cannot be clicked away or chosen, and leaves room for the chosen ones', async () => {
  const t = await setup();
  await t.hit(SWORD, 20);
  const panel = await service.panelPayload(16);
  assert.deepEqual([panel.injuries[0].own, panel.injuries[0].alone], ['no', 'yes']);
  assert.equal((await service.handlePanel(ME, 'panel:soul:injury:remove', { ref: panel.injuries[0].ref })).ok, false);
  assert.equal((await service.add(16, 'chest', 'bleeding')).ok, false);
  for (let i = 0; i < rules.MAX_INJURIES; i++) assert.equal((await service.add(16, 'chest', 'cut')).ok, true);
  assert.equal((await service.add(16, 'chest', 'cut')).ok, false);
});

test('a broken arm weakens weapons, a broken leg slows, without a class too', async () => {
  const t = await setup();
  classService.initialize({ mp: () => t.api, logger: { error(...a) { throw new Error(a.join(' ')); } } });
  classService.sync(ME, { characterId: 16 });
  t.api.onHitPower(FOE, ME, SWORD, 'weapon', false, false, 5);
  assert.deepEqual(t.shares, []);
  t.rows.push({ id: 50, character_id: 16, place: 'right-arm', kind: 'fracture', since: t.now / 1000 }, { id: 51, character_id: 16, place: 'left-leg', kind: 'fracture', since: t.now / 1000 });
  await service.panelPayload(16);
  t.api.onHitPower(FOE, ME, SWORD, 'weapon', false, false, 5);
  t.api.onHitPower(FOE, ME, SWORD, 'spell', false, false, 5);
  assert.deepEqual(t.shares, [0.85]);
  assert.deepEqual(classService.valueOf(ME), { speed: -15 });
  classService.tick();
  assert.deepEqual(t.told.at(-1), [ME, classService.PROPERTY, { speed: -15 }]);
  // A hit through the one hook wounds as well.
  t.api.onHitPower(ME, FOE, SWORD, 'weapon', false, false, 30);
  await flush(); await flush();
  assert.ok(t.kinds().includes('bleeding'));
});

test('bleeding takes a hundredth every four seconds and stops at a tenth', () => {
  let health = 200;
  const p = { isDead: () => false, getActorValue: () => health, getActorValuePercentage: () => health / 200, damageActorValue: (_n, x) => { health -= x; } };
  const ctx = { value: 1, state: {}, sp: { Game: { getPlayer: () => p } } };
  const run = () => new Function('ctx', service.BLEED_SNIPPET)(ctx);
  run(); run();
  assert.equal(health, 198);
  for (let i = 0; i < 200; i++) { ctx.state.obBleedAt = 0; run(); }
  assert.ok(Math.abs(health - 20) < 0.001, String(health));
  ctx.value = null; health = 200; ctx.state.obBleedAt = 0; run();
  assert.equal(health, 200);
});
