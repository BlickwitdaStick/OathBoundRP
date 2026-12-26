'use strict';

const assert = require('node:assert/strict');
const { describe, it, beforeEach } = require('node:test');
const payroll = require('./payroll-service');
const parcelLocks = require('./core/parcel-locks');

const HOUR = 3600 * 1000;
const OWNER = 10;
const WORKER = 20;
const STRANGER = 30;
const LEDGER = 0x1000;
const BOX = 0x2000;
const OTHER_BOX = 0x3000;

function fakeIndex() {
  const parcels = new Map([
    [1, { id: 1, orgId: 'whiterun', name: 'The Bannered Mare', signName: null, keyholders: new Set([OWNER]), ownerCharacterId: OWNER }],
    [2, { id: 2, orgId: 'riverwood', name: 'Riverwood Trader', signName: null, keyholders: new Set([STRANGER]), ownerCharacterId: STRANGER }],
    [3, { id: 3, orgId: 'falkreath', name: 'Dead Man\'s Drink', signName: null, keyholders: new Set(), ownerCharacterId: null }]
  ]);
  const orgs = new Map([
    ['whiterun', { id: 'whiterun', name: 'Whiterun', kind: 'hold', parentId: null }],
    ['riverwood', { id: 'riverwood', name: 'Riverwood', kind: 'town', parentId: 'whiterun' }],
    ['falkreath', { id: 'falkreath', name: 'Falkreath', kind: 'hold', parentId: null }]
  ]);
  const objectsById = new Map([
    [BOX, { kind: 'container', parcelId: 1 }],
    [OTHER_BOX, { kind: 'container', parcelId: 2 }],
    [0x4000, { kind: 'container', parcelId: 3 }],
    [0x5000, { kind: 'door', parcelId: 1 }]
  ]);
  return { parcels, orgs, objectsById, members: new Map(), ranks: new Map(), ranksByOrg: new Map() };
}

function setup({ boxGold = 0, payFails = false } = {}) {
  payroll._resetForTest();
  const world = {
    now: 1_000_000,
    inventories: new Map([[BOX, { entries: [{ baseId: 0xf, count: boxGold }] }]]),
    paid: [],
    said: [],
    modals: [],
    queries: [],
    nextId: 100,
    locs: new Map([[1, { cellOrWorldDesc: 'cell:A', pos: [0, 0, 0] }], [2, { cellOrWorldDesc: 'cell:A', pos: [50, 0, 0] }]])
  };
  const chars = new Map([[1, { characterId: OWNER, firstName: 'Hulda', lastName: 'X' }], [2, { characterId: WORKER, firstName: 'Saadia', lastName: 'Y' }]]);
  const index = fakeIndex();
  payroll.configure({
    mp: () => ({
      get: (id, prop) => (prop === 'inventory' ? world.inventories.get(id) || { entries: [] } : prop === 'locationalData' ? world.locs.get(id) : null),
      set: (id, prop, v) => { if (prop === 'inventory') world.inventories.set(id, v); },
      getDescFromId: (id) => `${id.toString(16)}:Test.esp`,
      getIdFromDesc: (desc) => parseInt(desc.split(':')[0], 16)
    }),
    db: {
      query: async (sql, params) => {
        world.queries.push([sql, params]);
        if (/INSERT INTO business_employees/.test(sql)) world.lastWage = params[2];
        if (/^INSERT/.test(sql.trim())) return { insertId: world.nextId++ };
        if (/SELECT \* FROM business_employees WHERE book_id/.test(sql)) {
          return [{ id: 7, book_id: params[0], character_id: params[1], wage_per_hour: world.lastWage, owed: 0, total_seconds: 0, total_paid: 0, active: 1 }];
        }
        return [];
      }
    },
    commands: {
      getActiveCharacterData: (a) => chars.get(a) || null,
      getActiveActorByCharacterId: (c) => { for (const [a, ch] of chars) if (ch.characterId === c) return a; return null; },
      listActiveActorIds: () => [...chars.keys()],
      sendNotification: (a, t) => world.said.push([a, t])
    },
    holdstones: {
      getIndex: () => index,
      baseDescOf: (id) => (id === LEDGER ? '5bdb2:Skyrim.esm' : '1:Skyrim.esm'),
      detectKind: (id) => (index.objectsById.get(id) || {}).kind || null,
      characterByNumber: async (n) => (String(n) === '5' ? { id: WORKER, name: 'Saadia Y', number: 5 } : null),
      characterNames: async () => new Map([[WORKER, { name: 'Saadia Y', number: 5 }]])
    },
    parcelLocks,
    addGold: async (opts) => { if (payFails) throw new Error('db down'); world.paid.push(opts); return true; },
    sendModal: (a, type, data) => world.modals.push([a, type, data]),
    isStaff: () => false,
    now: () => world.now,
    logger: { log() {}, error() {} }
  });
  return { world, chars };
}

async function openShop(world) {
  assert.equal(payroll.handleActivation(LEDGER, 1), false);
  await new Promise((r) => setImmediate(r));
  const r = await payroll.openBooks(1, 'parcel', '1');
  assert.ok(r.ok, r.message);
  return [...payroll._books.values()][0];
}

describe('payroll: wage math', () => {
  it('pays by the second, rounded down', () => {
    assert.equal(payroll.dueFor(3600, 10), 10);
    assert.equal(payroll.dueFor(1800, 10), 5);
    assert.equal(payroll.dueFor(359, 10), 0);
    assert.equal(payroll.dueFor(-5, 10), 0);
  });

  it('counts whole hours and moves the paid mark by exactly those', () => {
    assert.deepEqual(payroll.wholeHours(0, 2.5 * HOUR), { hours: 2, paidThrough: 2 * HOUR });
    assert.deepEqual(payroll.wholeHours(0, HOUR - 1), { hours: 0, paidThrough: 0 });
  });

  it('wages are 0 to 1000 gold', () => {
    assert.equal(payroll.cleanWage('25'), 25);
    assert.equal(payroll.cleanWage(0), 0);
    assert.equal(payroll.cleanWage(1001), null);
    assert.equal(payroll.cleanWage(-1), null);
    assert.equal(payroll.cleanWage('x'), null);
  });

  it('takes gold out of a box and puts it back', () => {
    const inv = { entries: [{ baseId: 0xf, count: 30 }, { baseId: 0x123, count: 1 }] };
    const less = payroll.withoutGold(inv, 30);
    assert.equal(payroll.goldIn(less), 0);
    assert.equal(less.entries.length, 1);
    assert.equal(payroll.goldIn(payroll.withGold(less, 7)), 7);
  });

  it('away means another cell, or past the range', () => {
    const at = { cellOrWorldDesc: 'a', pos: [0, 0, 0] };
    assert.equal(payroll.isAway(at, { cellOrWorldDesc: 'b', pos: [0, 0, 0] }), true);
    assert.equal(payroll.isAway(at, { cellOrWorldDesc: 'a', pos: [payroll.AWAY_RANGE + 1, 0, 0] }), true);
    assert.equal(payroll.isAway(at, { cellOrWorldDesc: 'a', pos: [100, 0, 0] }), false);
  });
});

describe('payroll: who runs the books, and the strongbox', () => {
  beforeEach(() => setup());

  it('the parcel owner may open the books for it; a stranger sees nothing to open', () => {
    const names = payroll.openOptions({ characterId: OWNER, isStaff: false }).map((o) => o.label);
    assert.deepEqual(names, ['The Bannered Mare']);
    assert.deepEqual(payroll.openOptions({ characterId: WORKER, isStaff: false }), []);
  });

  it('shop strongbox: a container of that parcel only', () => {
    const book = { kind: 'parcel', parcelId: 1 };
    assert.ok(payroll.strongboxCheck(book, BOX, fakeIndex()).ok);
    assert.equal(payroll.strongboxCheck(book, OTHER_BOX, fakeIndex()).ok, false);
    assert.equal(payroll.strongboxCheck(book, 0x5000, fakeIndex()).ok, false);
    assert.equal(payroll.strongboxCheck(book, 0x9999, fakeIndex()).ok, false);
  });

  it('hold strongbox: any container in the hold or the towns under it', () => {
    const book = { kind: 'org', orgId: 'whiterun' };
    assert.ok(payroll.strongboxCheck(book, BOX, fakeIndex()).ok);
    assert.ok(payroll.strongboxCheck(book, OTHER_BOX, fakeIndex()).ok);
    assert.equal(payroll.strongboxCheck(book, 0x4000, fakeIndex()).ok, false);
  });

  it('only the owner manages the shop books', () => {
    const book = { kind: 'parcel', parcelId: 1 };
    assert.equal(payroll.canManage(book, { characterId: OWNER, isStaff: false }), true);
    assert.equal(payroll.canManage(book, { characterId: WORKER, isStaff: false }), false);
    assert.equal(payroll.canManage(book, { characterId: WORKER, isStaff: true }), true);
  });
});

describe('payroll: a day at the Bannered Mare', () => {
  it('opens books, picks the box, hires, works three and a half hours, gets paid', async () => {
    const { world } = setup({ boxGold: 100 });
    const book = await openShop(world);
    assert.ok(world.modals.some(([, t]) => t === 'ledger:open'));

    // Strongbox pick: the next container pressed.
    await payroll.handleUiEvent(1, { type: 'ledger:pick-box' });
    assert.equal(payroll.handleActivation(BOX, 1), false);
    await new Promise((r) => setImmediate(r));
    assert.ok(book.strongboxDesc);

    payroll.handleActivation(LEDGER, 1);
    const hired = await payroll.hire(1, { number: '5' }, 12);
    assert.ok(hired.ok, hired.message);
    assert.equal((await payroll.hire(2, { number: '5' }, 12)).ok, false, 'the worker cannot hire');

    payroll.handleActivation(LEDGER, 2);
    assert.ok((await payroll.clockIn(2)).ok);
    assert.equal((await payroll.clockIn(2)).ok, false, 'one shift at a time');

    world.now += 3.5 * HOUR;
    await payroll.tick();
    assert.equal(world.paid.reduce((n, p) => n + p.amount, 0), 36, 'three whole hours');
    assert.ok(world.paid.every((p) => p.characterId === WORKER && p.reason === 'wages' && p.idempotencyKey));

    const out = await payroll.clockOut(2);
    assert.ok(out.ok);
    assert.equal(world.paid.reduce((n, p) => n + p.amount, 0), 42, 'plus half an hour at clock-out');
    assert.equal(payroll.goldIn(world.inventories.get(BOX)), 58);
    const e = [...payroll._employees.values()][0];
    assert.equal(e.totalPaid, 42);
    assert.equal(e.totalSeconds, 3.5 * 3600);
  });

  it('clocking out while the hourly pay runs does not pay that hour twice', async () => {
    const { world } = setup({ boxGold: 100 });
    const book = await openShop(world);
    book.strongboxDesc = `${BOX.toString(16)}:Test.esp`;
    await payroll.hire(1, { number: '5' }, 12);
    payroll.handleActivation(LEDGER, 2);
    await payroll.clockIn(2);
    world.now += HOUR;
    const ticking = payroll.tick();
    await payroll.clockOut(2);
    await ticking;
    assert.equal(world.paid.reduce((n, p) => n + p.amount, 0), 12);
    assert.equal(payroll._shifts.size, 0);
  });

  it('a short strongbox pays what it has; the rest is owed and paid when gold is back', async () => {
    const { world } = setup({ boxGold: 5 });
    const book = await openShop(world);
    book.strongboxDesc = `${BOX.toString(16)}:Test.esp`;
    await payroll.hire(1, { number: '5' }, 12);
    payroll.handleActivation(LEDGER, 2);
    await payroll.clockIn(2);
    world.now += HOUR;
    await payroll.tick();
    const e = [...payroll._employees.values()][0];
    assert.equal(world.paid[0].amount, 5);
    assert.equal(e.owed, 7);
    world.inventories.set(BOX, { entries: [{ baseId: 0xf, count: 50 }] });
    world.now += 60 * 1000;
    await payroll.tick();
    assert.equal(e.owed, 0);
    assert.equal(payroll.goldIn(world.inventories.get(BOX)), 43);
  });

  it('a failed payment puts the gold back in the box', async () => {
    const { world } = setup({ boxGold: 40, payFails: true });
    const book = await openShop(world);
    book.strongboxDesc = `${BOX.toString(16)}:Test.esp`;
    await payroll.hire(1, { number: '5' }, 12);
    payroll.handleActivation(LEDGER, 2);
    await payroll.clockIn(2);
    world.now += HOUR;
    await payroll.tick();
    assert.equal(payroll.goldIn(world.inventories.get(BOX)), 40);
    assert.equal([...payroll._employees.values()][0].owed, 12);
  });

  it('leaving the shop for five minutes ends the shift; logging out ends it too', async () => {
    const { world, chars } = setup({ boxGold: 100 });
    const book = await openShop(world);
    book.strongboxDesc = `${BOX.toString(16)}:Test.esp`;
    await payroll.hire(1, { number: '5' }, 60);
    payroll.handleActivation(LEDGER, 2);
    await payroll.clockIn(2);
    world.now += 10 * 60 * 1000;
    world.locs.set(2, { cellOrWorldDesc: 'world:Tamriel', pos: [0, 0, 0] });
    await payroll.tick();
    assert.equal(payroll._shifts.size, 1, 'still within the grace');
    world.now += payroll.AWAY_GRACE_MS;
    await payroll.tick();
    assert.equal(payroll._shifts.size, 0);
    assert.equal(world.paid.reduce((n, p) => n + p.amount, 0), 10, 'paid up to when they left');

    world.locs.set(2, { cellOrWorldDesc: 'cell:A', pos: [50, 0, 0] });
    payroll.handleActivation(LEDGER, 2);
    await payroll.clockIn(2);
    chars.delete(2);
    await payroll.tick();
    assert.equal(payroll._shifts.size, 0);
  });

  it('letting someone go ends their shift and keeps their record', async () => {
    const { world } = setup({ boxGold: 100 });
    const book = await openShop(world);
    book.strongboxDesc = `${BOX.toString(16)}:Test.esp`;
    await payroll.hire(1, { number: '5' }, 12);
    payroll.handleActivation(LEDGER, 2);
    await payroll.clockIn(2);
    world.now += HOUR / 2;
    payroll.handleActivation(LEDGER, 1);
    assert.ok((await payroll.fire(1, WORKER)).ok);
    assert.equal(payroll._shifts.size, 0);
    assert.equal(world.paid[0].amount, 6);
    assert.ok(world.queries.some(([sql, p]) => /UPDATE business_employees/.test(sql) && p[4] === 0));
    payroll.handleActivation(LEDGER, 2);
    assert.equal((await payroll.clockIn(2)).ok, false);
  });
});
