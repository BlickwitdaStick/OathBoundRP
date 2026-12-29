'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const service = require('./notice-board-service');

const [ME, YOU] = [0xff000010, 0xff000011];
const [BOARD, ROCK, FAR] = [0xff000100, 0x500, 0xff000101];
const settle = () => new Promise((r) => setTimeout(r, 20));

async function setup({ staff = false, posted = 0, dbDown = false } = {}) {
  const t = { notes: [], modals: [], calls: [], staff, subs: {}, sweeps: 0, queries: [] };
  const at = { [ME]: [0, 0, 0], [YOU]: [0, 0, 0], [BOARD]: [100, 0, 0], [FAR]: [100, 0, 0] };
  t.at = at;
  const api = {
    get: (id, k) => (k === 'baseDesc' ? (id === BOARD ? '220000:Oathbound_Misc.esp' : id === FAR ? '220009:Oathbound_Misc.esp' : '1:Skyrim.esm') : k === 'locationalData' ? { cellOrWorldDesc: '3c:Skyrim.esm', pos: at[id], rot: [0, 0, 0] } : null),
    set() {}
  };
  const row = { id: 7, title: 'Wolves', description: 'Kill them', status: 'open', reward: 50, category: 'hunt', hold_id: 'whiterun', creator_character_id: 1, accepted_by_character_id: null };
  t.row = row;
  const call = (name) => async (r) => { t.calls.push([name, r]); return { ok: true, contractId: 7 }; };
  await service.initialize({
    mp: () => api, logger: { log() {}, warn() {}, error() {} },
    db: { query: async (sql, p) => { t.queries.push([sql, p]); if (dbDown) throw new Error('no table'); if (/COUNT/.test(sql)) return [{ n: posted }]; return /FROM contracts c/.test(sql) ? [row] : []; } },
    commands: { getActiveCharacterData: (a) => ({ characterId: a === ME ? 1 : 2, firstName: 'Ulfr', lastName: 'Test' }), listActiveActorIds: () => [ME, YOU], sendNotification: (a, m) => t.notes.push([a, m]) },
    admin: { hasPermission: () => t.staff },
    contracts: {
      ERROR_MESSAGES: {}, getContract: async () => row, initContractsService: () => { t.sweeps++; }, shutdownContractsService() {},
      ...Object.fromEntries(['create', 'accept', 'giveUp', 'deliver', 'settle', 'dispute', 'cancel', 'staffClose'].map((n) => [n, call(n)]))
    },
    activationEvents: { subscribe: (n, f) => { t.subs[n] = f; }, unsubscribe() {} },
    pushModal: (a, type, data) => t.modals.push([a, type, data])
  });
  t.ui = async (actor, type, data) => { service.handleUiEvent(actor, { type, data }); await settle(); };
  t.use = async (actor, ref = BOARD) => { const r = service.handleActivation(ref, actor); await settle(); return r; };
  return t;
}

afterEach(() => service.shutdown());

const NOTICE = { title: 'Wolves', text: 'Kill them', kind: 'hunt', reward: 50, days: 3, signed: '' };

test('E on a board opens it, E on anything else is left alone', async () => {
  const t = await setup();
  assert.equal(service.handleActivation(ROCK, ME), undefined);
  assert.equal(await t.use(ME), false);
  assert.equal(t.modals[0][1], 'board:open');
  assert.equal(t.sweeps, 1);
});

test('nothing is done without a board, or after walking away', async () => {
  const t = await setup();
  await t.ui(ME, 'board:post', NOTICE);
  await t.use(YOU);
  t.at[YOU] = [5000, 0, 0];
  await t.ui(YOU, 'board:accept', { id: 7 });
  assert.equal(t.calls.length, 0);
  assert.equal(t.modals.at(-1)[1], 'board:close');
});

test('a notice needs a fair reward, a text and a time', async () => {
  const t = await setup();
  await t.use(ME);
  for (const bad of [{ reward: 0 }, { reward: 1.5 }, { reward: 1e9 }, { reward: 'x' }, { days: 2 }, { text: ' ' }, { text: 'x'.repeat(801) }]) await t.ui(ME, 'board:post', { ...NOTICE, ...bad });
  assert.equal(t.calls.length, 0);
  await t.ui(ME, 'board:post', NOTICE);
  assert.deepEqual([t.calls[0][0], t.calls[0][1].reward, t.calls[0][1].expiresInMs], ['create', 50, 3 * 24 * 60 * 60 * 1000]);
});

test('five running contracts are the most', async () => {
  const t = await setup({ posted: 5 });
  await t.use(ME);
  await t.ui(ME, 'board:post', NOTICE);
  await t.use(YOU);
  await t.ui(YOU, 'board:accept', { id: 7 });
  assert.equal(t.calls.length, 0);
});

test('the other side hears about it', async () => {
  const t = await setup();
  await t.use(YOU);
  await t.ui(YOU, 'board:accept', { id: 7 });
  assert.equal(t.calls[0][0], 'accept');
  assert.ok(t.notes.some(([a, m]) => a === ME && /taken/.test(m)));
});

test('the worker is named to the one who posted it only', async () => {
  const t = await setup();
  Object.assign(t.row, { status: 'accepted', accepted_by_character_id: 2, worker: 'Mira Test' });
  await t.use(ME);
  assert.equal(t.modals.at(-1)[2].own[0].worker, 'Mira Test');
  await t.use(YOU);
  assert.equal(t.modals.at(-1)[2].own[0].worker, null);
});

test('/board is for staff, who decide who gets the gold', async () => {
  const t = await setup();
  await service.command(ME, 'pay 7');
  assert.equal(t.calls.length, 0);
  t.staff = true;
  await service.command(ME, 'pay 7');
  await service.command(ME, 'refund 7');
  await service.command(ME, 'constructor');
  assert.deepEqual(t.calls.map(([n, r]) => [n, r.to]), [['staffClose', 'worker'], ['staffClose', 'poster']]);
});

test('without the migration the boards are empty', async () => {
  const t = await setup({ dbDown: true });
  await t.use(ME);
  assert.equal(t.modals.length, 0);
  assert.equal(t.sweeps, 0);
});

test('every hold has its own board and its own notices', async () => {
  const t = await setup();
  await t.use(YOU, FAR);
  assert.equal(t.modals.at(-1)[2].place, 'Bruma');
  assert.ok(t.queries.some(([sql, p]) => /hold_id = \?/.test(sql) && p[0] === 'bruma'));
  await t.ui(YOU, 'board:accept', { id: 7 });
  assert.equal(t.calls.length, 0, 'it hangs in Whiterun');
  assert.match(t.notes.at(-1)[1], /Whiterun/);
  await t.ui(YOU, 'board:post', NOTICE);
  assert.ok(t.queries.some(([sql, p]) => /^UPDATE contracts SET hold_id/.test(sql) && p[0] === 'bruma'));
});
