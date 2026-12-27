/**
 * trade-service.test.js — the trade menu's server side, with fake game
 * inventories, a fake DB connection and fake transaction primitives.
 */

'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const trade = require('./trade-service');

const A = 0xff000001;
const B = 0xff000002;
const C = 0xff000003;
const CHAR = { [A]: 11, [B]: 22, [C]: 33 };

const IRON_SWORD = 0x00012eb7;
const POTION = 0x0003eade;
const HELMET = 0x00012e4d;
const GOLD = 0x0000000f;

let world;

function fakeConn() {
  const conn = {
    began: false, committed: false, rolledBack: false, released: false,
    async beginTransaction() { conn.began = true; },
    async commit() {
      if (world.failCommit) throw new Error('connection lost');
      conn.committed = true;
      world.gold = { ...conn.gold };
      world.records = { ...conn.records };
      world.tradeLog.push(...conn.tradeLog);
      world.goldLedger.push(...conn.goldLedger);
      world.itemLedger.push(...conn.itemLedger);
    },
    async rollback() { conn.rolledBack = true; },
    release() { conn.released = true; },
    gold: { ...world.gold },
    records: { ...world.records },
    tradeLog: [], goldLedger: [], itemLedger: [],
    async query(sql, params) {
      world.sql.push(sql);
      if (/FROM characters WHERE id IN/.test(sql)) return [params.map((id) => ({ id }))];
      if (/SELECT count FROM character_inventory/.test(sql)) {
        const n = conn.records[`${params[0]}:${params[1]}`];
        return [n ? [{ count: n }] : []];
      }
      if (/INSERT INTO trade_log/.test(sql)) {
        conn.tradeLog.push(params);
        return [{}];
      }
      throw new Error(`unexpected SQL: ${sql}`);
    }
  };
  world.conns.push(conn);
  return conn;
}

function fakeTx() {
  return {
    async applyGoldDelta(conn, characterId, delta) {
      const have = conn.gold[characterId] || 0;
      if (have + delta < 0) throw new Error(`Insufficient gold: have ${have}, need ${-delta}`);
      conn.gold[characterId] = have + delta;
    },
    async applyStackDelta(conn, table, ownerId, baseId, delta) {
      assert.equal(table, 'character_inventory');
      const k = `${ownerId}:${baseId}`;
      const have = conn.records[k] || 0;
      if (have + delta < 0) throw new Error('Insufficient stock');
      conn.records[k] = have + delta;
    },
    async recordGoldLedger(conn, row) { conn.goldLedger.push(row); },
    async recordInventoryLedger(conn, row) { conn.itemLedger.push(row); }
  };
}

beforeEach(() => {
  trade._reset();
  world = {
    online: { [A]: { characterId: 11 }, [B]: { characterId: 22 }, [C]: { characterId: 33 } },
    inv: {
      [A]: { entries: [
        { baseId: IRON_SWORD, count: 2 },
        { baseId: IRON_SWORD, count: 1, health: 1.6 },
        { baseId: HELMET, count: 1, worn: true },
        { baseId: GOLD, count: 100 }
      ] },
      [B]: { entries: [{ baseId: POTION, count: 5 }, { baseId: GOLD, count: 50 }] },
      [C]: { entries: [] }
    },
    gold: { 11: 100, 22: 50, 33: 0 },
    records: {},
    dist: 100,
    blocked: {},
    failCommit: false,
    failSetFor: null,
    notes: [], modals: [], choices: [], focus: [], emotes: [], sql: [], conns: [],
    tradeLog: [], goldLedger: [], itemLedger: [],
    t: 1_000_000,
    interval: null
  };
  trade.configure({
    db: { getConnection: async () => fakeConn() },
    tx: fakeTx(),
    getGold: async (characterId) => (world.reported && characterId in world.reported ? world.reported[characterId] : world.gold[characterId] || 0),
    getCharacter: (actorId) => world.online[actorId] || null,
    nameFor: (actorId) => (actorId === A ? 'Ainar' : actorId === B ? 'Brina' : 'Cato'),
    notify: (actorId, message) => world.notes.push([actorId, message]),
    sendChoice: (actorId, payload) => world.choices.push([actorId, payload]),
    sendModal: (actorId, type, data) => world.modals.push([actorId, type, data]),
    emote: (actorId, text) => world.emotes.push([actorId, text]),
    setBrowserFocus: (actorId, focused) => world.focus.push([actorId, focused]),
    distance: () => world.dist,
    canTrade: (characterId) => (world.blocked[characterId] ? { allowed: false, reason: world.blocked[characterId] } : { allowed: true }),
    getInventory: (actorId) => world.inv[actorId],
    setInventory: (actorId, inv) => {
      if (world.failSetFor === actorId) throw new Error('set failed');
      world.inv[actorId] = inv;
    },
    shownName: (actorId, baseId, name) => name,
    itemInfo: (baseId) => ({ [IRON_SWORD]: { name: 'Iron Sword', type: 'WEAP' }, [POTION]: { name: 'Potion of Healing', type: 'ALCH' } })[baseId] || null,
    now: () => world.t,
    setInterval: (fn) => { world.interval = fn; return 1; },
    clearInterval: () => { world.interval = null; },
    logger: { log() {}, error() {} }
  });
});

afterEach(() => trade._reset());

const flush = () => new Promise((resolve) => setImmediate(resolve));
const lastModal = (actorId, type) => world.modals.filter(([id, t]) => id === actorId && (!type || t === type)).pop();
const notesFor = (actorId) => world.notes.filter(([id]) => id === actorId).map(([, m]) => m);
const swordKey = trade.stackKey({ baseId: IRON_SWORD, count: 1 });
const temperedKey = trade.stackKey({ baseId: IRON_SWORD, count: 1, health: 1.6 });
const potionKey = trade.stackKey({ baseId: POTION, count: 1 });
const count = (actorId, baseId) => world.inv[actorId].entries
  .filter((e) => e.baseId === baseId && !e.health).reduce((n, e) => n + e.count, 0);

async function openTrade() {
  assert.equal(trade.requestTrade(A, B), true);
  assert.equal(trade.acceptTrade(B), true);
  await flush();
}

// ─── Inventory helpers ──────────────────────────────────────────────────────

test('stacks merge the same item, keep tempered ones apart, and leave out worn items and gold', () => {
  const stacks = trade.tradeableStacks({ entries: [
    { baseId: IRON_SWORD, count: 2 },
    { baseId: IRON_SWORD, count: 3 },
    { baseId: IRON_SWORD, count: 1, health: 1.6 },
    { baseId: HELMET, count: 1, worn: true },
    { baseId: GOLD, count: 40 }
  ] });
  assert.equal(stacks.size, 2);
  assert.equal(stacks.get(swordKey).count, 5);
  assert.equal(stacks.get(temperedKey).count, 1);
});

test('moveStacks moves counts with their extra data and never changes the inventories given', () => {
  const from = { entries: [{ baseId: IRON_SWORD, count: 1, health: 1.6, worn: false }, { baseId: POTION, count: 3 }] };
  const to = { entries: [{ baseId: POTION, count: 1 }] };
  const r = trade.moveStacks(from, to, [{ key: temperedKey, count: 1 }, { key: potionKey, count: 2 }]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.from.entries, [{ baseId: POTION, count: 1 }]);
  assert.deepEqual(r.to.entries, [{ baseId: POTION, count: 3 }, { baseId: IRON_SWORD, count: 1, health: 1.6 }]);
  assert.equal(from.entries.length, 2);
  assert.equal(to.entries[0].count, 1);
  assert.equal(trade.moveStacks(from, to, [{ key: potionKey, count: 4 }]).ok, false);
});

// ─── Invite ─────────────────────────────────────────────────────────────────

test('E on a player sends them an Accept/Decline prompt; declining ends it', () => {
  assert.equal(trade.requestTrade(A, B), true);
  const [to, choice] = world.choices[0];
  assert.equal(to, B);
  assert.equal(choice.acceptEvent, 'trade:accept');
  assert.equal(choice.denyEvent, 'trade:decline');
  assert.match(choice.message, /Ainar wants to trade/);
  // The buttons can be clicked.
  assert.deepEqual(world.focus, [[B, true]]);

  assert.equal(trade.requestTrade(C, B), false);
  assert.match(notesFor(C).pop(), /already in a trade/);

  assert.equal(trade.declineTrade(B), true);
  assert.equal(trade._sessionOf(A), null);
  assert.match(notesFor(A).pop(), /Brina declined/);
  assert.deepEqual(world.focus.pop(), [B, false]);
});

test('a trade cannot be offered from too far, to yourself, or while not allowed to trade', () => {
  world.dist = trade.OPEN_RANGE + 1;
  assert.equal(trade.requestTrade(A, B), false);
  assert.match(notesFor(A).pop(), /closer/);
  world.dist = 100;
  assert.equal(trade.requestTrade(A, A), false);
  world.blocked[11] = 'You are restrained.';
  assert.equal(trade.requestTrade(A, B), false);
  assert.match(notesFor(A).pop(), /restrained/);
});

test('accepting opens the menu for both, with each side\'s own inventory and gold', async () => {
  await openTrade();
  const [, , forA] = lastModal(A, 'trade:open');
  const [, , forB] = lastModal(B, 'trade:open');
  assert.equal(forA.partner, 'Brina');
  assert.equal(forA.goldOnHand, 100);
  assert.deepEqual(forA.inventory.map((i) => [i.name, i.count]), [['Iron Sword', 2], ['Iron Sword', 1]]);
  assert.deepEqual(forB.inventory.map((i) => [i.name, i.count]), [['Potion of Healing', 5]]);

  assert.equal(await trade.handleUiEvent(A, { type: 'trade:shown' }), true);
  assert.deepEqual(world.focus.pop(), [A, true]);
});

test('an invite expires after its time and an accept that comes too late does nothing', () => {
  trade.requestTrade(A, B);
  world.t += trade.INVITE_TTL_MS + 1;
  trade.watch();
  assert.equal(trade._sessionOf(B), null);
  // Its question leaves their screen.
  assert.deepEqual(lastModal(B), [B, 'choice:close', { acceptEvent: 'trade:accept' }]);
  assert.deepEqual(world.focus.pop(), [B, false]);
  assert.equal(trade.acceptTrade(B), false);
});

// ─── Offers ─────────────────────────────────────────────────────────────────

test('worn items, more than carried and more gold than owned cannot be offered', async () => {
  await openTrade();
  const helmetKey = trade.stackKey({ baseId: HELMET, count: 1 });
  assert.equal(await trade.offerItem(A, helmetKey, 1), false);
  assert.equal(await trade.offerItem(A, swordKey, 3), false);
  assert.match(notesFor(A).pop(), /only carry 2/);
  assert.equal(await trade.offerGold(A, 101), false);
  assert.match(notesFor(A).pop(), /only have 100/);
  assert.equal(await trade.offerGold(A, -5), false);
});

test('any change to an offer unlocks both sides and clears both accepts', async () => {
  await openTrade();
  await trade.offerItem(A, swordKey, 1);
  await trade.offerItem(B, potionKey, 2);
  await trade.lockOffer(A);
  await trade.lockOffer(B);
  await trade.confirmTrade(A);
  let s = trade._sessionOf(A);
  assert.equal(s.a.accepted, true);

  // A locked side cannot change its offer...
  assert.equal(await trade.offerItem(B, potionKey, 1), false);
  // ...until it unlocks, which clears the accept already given.
  await trade.unlockOffer(B);
  s = trade._sessionOf(A);
  assert.equal(s.a.accepted, false);
  assert.equal(s.a.locked, true);

  await trade.offerItem(B, potionKey, 1);
  s = trade._sessionOf(A);
  assert.equal(s.a.locked, false);
  assert.equal(s.b.locked, false);
  const [, , view] = lastModal(A, 'trade:update');
  assert.deepEqual(view.them.items.map((i) => [i.name, i.count]), [['Potion of Healing', 1]]);
  assert.equal(view.you.locked, false);
});

test('accept needs both offers locked, and nothing happens until both accept', async () => {
  await openTrade();
  await trade.offerItem(A, swordKey, 1);
  assert.equal(await trade.confirmTrade(A), false);
  assert.match(notesFor(A).pop(), /locked first/);
  await trade.lockOffer(A);
  await trade.lockOffer(B);
  assert.equal(await trade.confirmTrade(A), true);
  assert.equal(count(B, IRON_SWORD), 0);
  assert.equal(world.conns.length, 0);
});

// ─── The swap ───────────────────────────────────────────────────────────────

async function lockAndAccept() {
  await trade.lockOffer(A);
  await trade.lockOffer(B);
  await trade.confirmTrade(A);
  return trade.confirmTrade(B);
}

test('a finished trade moves items and gold both ways, records it and closes both menus', async () => {
  world.records = { [`11:${IRON_SWORD}`]: 1 };
  await openTrade();
  await trade.offerItem(A, swordKey, 2);
  await trade.offerItem(A, temperedKey, 1);
  await trade.offerGold(A, 30);
  await trade.offerItem(B, potionKey, 4);
  await trade.offerGold(B, 10);

  assert.equal(await lockAndAccept(), true);

  assert.equal(count(A, IRON_SWORD), 0);
  assert.equal(count(B, IRON_SWORD), 2);
  assert.ok(world.inv[B].entries.some((e) => e.baseId === IRON_SWORD && e.health === 1.6), 'tempering travels with the sword');
  assert.equal(count(A, POTION), 4);
  assert.equal(count(B, POTION), 1);
  assert.ok(world.inv[A].entries.some((e) => e.baseId === HELMET && e.worn), 'worn helmet stays');

  assert.deepEqual(world.gold, { 11: 80, 22: 70, 33: 0 });
  assert.equal(world.goldLedger.length, 4);
  const transferIds = new Set(world.goldLedger.map((r) => r.transferId));
  assert.equal(transferIds.size, 1);
  assert.match([...transferIds][0], /^[0-9a-f-]{36}$/);

  // Only the sword the server had on record moves in character_inventory.
  assert.equal(world.records['11:' + IRON_SWORD], 0);
  assert.equal(world.records['22:' + IRON_SWORD], 1);
  assert.equal(world.itemLedger.length, 2);

  assert.equal(world.tradeLog.length, 1);
  const [tid, charA, charB, itemsA, itemsB, goldA, goldB] = world.tradeLog[0];
  assert.equal(tid, [...transferIds][0]);
  assert.deepEqual([charA, charB, goldA, goldB], [11, 22, 30, 10]);
  assert.equal(JSON.parse(itemsA).length, 2);
  assert.deepEqual(JSON.parse(itemsB), [{ baseId: POTION, count: 4, name: 'Potion of Healing' }]);

  assert.ok(world.conns[0].committed && world.conns[0].released);
  assert.equal(lastModal(A, 'trade:close')[2].message, 'Deal closed.');
  assert.equal(lastModal(B, 'trade:close')[2].message, 'Deal closed.');
  assert.equal(trade._sessionOf(A), null);
});

test('a gift (one side offers nothing) goes through', async () => {
  await openTrade();
  await trade.offerGold(A, 25);
  assert.equal(await lockAndAccept(), true);
  assert.deepEqual(world.gold, { 11: 75, 22: 75, 33: 0 });
});

test('an item dropped after locking cancels the trade and nothing moves', async () => {
  await openTrade();
  await trade.offerItem(A, swordKey, 2);
  await trade.offerGold(B, 10);
  await trade.lockOffer(A);
  await trade.lockOffer(B);
  world.inv[A].entries[0].count = 1;
  await trade.confirmTrade(A);
  assert.equal(await trade.confirmTrade(B), false);
  assert.equal(count(B, IRON_SWORD), 0);
  assert.deepEqual(world.gold, { 11: 100, 22: 50, 33: 0 });
  assert.match(notesFor(B).pop(), /Trade cancelled: 2× Iron Sword is no longer in the inventory/);
});

test('gold spent elsewhere before the swap is refused by the transaction and nothing moves', async () => {
  await openTrade();
  await trade.offerItem(A, swordKey, 1);
  await trade.offerGold(B, 50);
  await trade.lockOffer(A);
  await trade.lockOffer(B);
  await trade.confirmTrade(A);
  // The pre-checks still see 50; the locked row in the DB says 20.
  world.reported = { 22: 50 };
  world.gold[22] = 20;
  assert.equal(await trade.confirmTrade(B), false);
  assert.ok(world.conns[0].rolledBack);
  assert.equal(count(B, IRON_SWORD), 0);
  assert.equal(count(A, IRON_SWORD), 2);
  assert.equal(world.tradeLog.length, 0);
});

test('a commit that fails after the swap puts the items back', async () => {
  await openTrade();
  await trade.offerItem(A, swordKey, 2);
  await trade.offerItem(B, potionKey, 5);
  world.failCommit = true;
  assert.equal(await lockAndAccept(), false);
  assert.equal(count(A, IRON_SWORD), 2);
  assert.equal(count(B, IRON_SWORD), 0);
  assert.equal(count(B, POTION), 5);
  assert.equal(count(A, POTION), 0);
  assert.equal(world.tradeLog.length, 0);
});

test('the second inventory write failing restores the first and rolls back', async () => {
  await openTrade();
  await trade.offerItem(A, swordKey, 2);
  await trade.offerItem(B, potionKey, 5);
  world.failSetFor = B;
  assert.equal(await lockAndAccept(), false);
  assert.equal(count(A, IRON_SWORD), 2);
  assert.equal(count(A, POTION), 0);
  assert.ok(world.conns[0].rolledBack);
});

test('being restrained between accept and swap cancels the trade', async () => {
  await openTrade();
  await trade.offerItem(A, swordKey, 1);
  await trade.lockOffer(A);
  await trade.lockOffer(B);
  await trade.confirmTrade(A);
  world.blocked[22] = 'You are restrained.';
  assert.equal(await trade.confirmTrade(B), false);
  assert.match(notesFor(A).pop(), /restrained/);
  assert.equal(world.conns.length, 0);
});

// ─── Range, disconnect, idle ────────────────────────────────────────────────

test('walking more than ~6 m away cancels an open trade; closer than that it stays', async () => {
  await openTrade();
  world.dist = trade.KEEP_RANGE;
  trade.watch();
  assert.ok(trade._sessionOf(A));
  world.dist = trade.KEEP_RANGE + 1;
  trade.watch();
  assert.equal(trade._sessionOf(A), null);
  assert.match(lastModal(B, 'trade:close')[2].message, /walked away/);
  assert.deepEqual(world.focus.pop(), [B, false]);
});

test('a disconnect cancels the trade and only the one left behind is told', async () => {
  await openTrade();
  const before = world.modals.length;
  trade.onDisconnect(A);
  assert.equal(trade._sessionOf(B), null);
  assert.match(notesFor(B).pop(), /other side left/);
  assert.equal(world.modals.slice(before).filter(([id]) => id === A).length, 0);
});

test('an idle trade expires', async () => {
  await openTrade();
  world.t += trade.SESSION_TTL_MS + 1;
  trade.watch();
  assert.equal(trade._sessionOf(A), null);
  assert.match(notesFor(A).pop(), /expired/);
});

test('closing the menu cancels the trade for both', async () => {
  await openTrade();
  assert.equal(await trade.handleUiEvent(B, { type: 'trade:close' }), true);
  assert.equal(trade._sessionOf(A), null);
  assert.ok(lastModal(A, 'trade:close'));
});

test('menu buttons route to the service', async () => {
  await openTrade();
  assert.equal(await trade.handleUiEvent(A, { type: 'trade:offer', data: { key: swordKey, count: 1 } }), true);
  assert.equal(await trade.handleUiEvent(A, { type: 'trade:gold', data: { amount: 5 } }), true);
  assert.equal(await trade.handleUiEvent(A, { type: 'trade:lock' }), true);
  assert.equal(await trade.handleUiEvent(A, { type: 'trade:unlock' }), true);
  assert.equal(await trade.handleUiEvent(A, { type: 'trade:refresh' }), true);
  assert.ok(lastModal(A, 'trade:update')[2].inventory);
  assert.equal(await trade.handleUiEvent(A, { type: 'trade:nope' }), false);
  const s = trade._sessionOf(A);
  assert.equal(s.a.gold, 5);
  assert.equal(s.a.items.get(swordKey).count, 1);
});

test('E again on the same partner brings the menu back', async () => {
  await openTrade();
  const before = world.modals.filter(([id, t]) => id === A && t === 'trade:open').length;
  assert.equal(trade.requestTrade(A, B), true);
  await flush();
  assert.equal(world.modals.filter(([id, t]) => id === A && t === 'trade:open').length, before + 1);
});

test('initialize starts the once-a-second watch and sweep stops it', () => {
  trade.initialize();
  assert.equal(typeof world.interval, 'function');
  trade.sweep();
  assert.equal(world.interval, null);
});
