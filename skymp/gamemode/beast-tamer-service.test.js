'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const vm = require('node:vm');
const tamer = require('./beast-tamer-service');
const horses = require('./horse-service');
const client = require('./core/tamed-client');

const PLUGINS = ['Skyrim.esm', 'Dawnguard.esm', 'HearthFires.esm', 'Dragonborn.esm', 'Oathbound_Misc.esp', 'Skyrim Immersive Creatures Special Edition.esp'];
const idOf = (desc) => { const [h, p] = String(desc).split(':'); const i = PLUGINS.indexOf(p); return p === 'ff' ? (0xff000000 + parseInt(h, 16)) >>> 0 : i < 0 ? 0 : ((i << 24) | parseInt(h, 16)) >>> 0; };
const descOf = (id) => (id >= 0xff000000 ? `${(id & 0xffffff).toString(16)}:ff` : `${(id & 0xffffff).toString(16)}:${PLUGINS[id >>> 24]}`);
const WORLD = '3c:Skyrim.esm';
const HOUSE = '165a3:Skyrim.esm';
const ANN = 0xff000014;
const BOB = 0xff000015;
const COW = 0x5001;
const COW2 = 0x5002;
const HORSE = 0x5003;
const BEAR = 0x5004;
const OWNED = 0x5005;
const RHINO = 0x5006;
const CARROT = 0x64b40;
const LEATHER = 0x800e4;
const RACE = { '23a90:Skyrim.esm': '4e785:Skyrim.esm', 'c39f1:Skyrim.esm': '4e785:Skyrim.esm', '68d5b:Skyrim.esm': '131fd:Skyrim.esm', '23ab2:Skyrim.esm': '131fd:Skyrim.esm', '23a8a:Skyrim.esm': '131e8:Skyrim.esm', '68f18a:Skyrim Immersive Creatures Special Edition.esp': '68f188:Skyrim Immersive Creatures Special Edition.esp' };
const BODIES = ['f802:Oathbound_Misc.esp', 'f805:Oathbound_Misc.esp', 'f808:Oathbound_Misc.esp'];

let w;

/** Just the statements the services use, on plain objects. A transaction works on a copy. */
function database() {
  const store = { animals: [], wild: new Map(), milk: new Map(), gold: new Map([[1, 5000], [2, 300]]), next: 1 };
  const copy = (s) => ({ animals: s.animals.map((a) => ({ ...a })), wild: new Map(s.wild), milk: new Map(s.milk), gold: new Map(s.gold), next: s.next });
  const run = (s, sql, p = []) => {
    const q = sql.replace(/\s+/g, ' ');
    const alive = (f) => s.animals.filter((a) => !a.died_at && f(a));
    if (/^SELECT id FROM characters/.test(q)) return [{ id: p[0] }];
    if (/^SELECT gold/.test(q)) return [{ gold: s.gold.get(p[0]) }];
    if (/^SELECT COUNT/.test(q)) return [{ n: alive((a) => a.owner_character_id === p[0]).length }];
    if (/^INSERT INTO tamed_animals/.test(q)) {
      const [owner_character_id, species, look, name, source, health, pos_x, pos_y, pos_z, angle, cell_desc] = p;
      s.animals.push({ id: s.next, owner_character_id, species, look, name, source, health, pos_x, pos_y, pos_z, angle, cell_desc, mode: 'follow', riders: 'owner', ref_id: null, died_at: null });
      return { insertId: s.next++, affectedRows: 1 };
    }
    if (/^UPDATE tamed_animals SET name/.test(q)) {
      const row = alive((a) => a.id === p[10])[0];
      if (row) [row.name, row.mode, row.riders, row.ref_id, row.health, row.pos_x, row.pos_y, row.pos_z, row.angle, row.cell_desc] = p;
      return { affectedRows: row ? 1 : 0 };
    }
    if (/^UPDATE tamed_animals SET owner_character_id/.test(q)) {
      const row = alive((a) => a.id === p[1] && a.owner_character_id === p[2])[0];
      if (row) row.owner_character_id = p[0];
      return { affectedRows: row ? 1 : 0 };
    }
    if (/^UPDATE tamed_animals SET died_at/.test(q)) { s.animals.find((a) => a.id === p[0]).died_at = 1; return { affectedRows: 1 }; }
    if (/^DELETE FROM tamed_animals/.test(q)) { s.animals = s.animals.filter((a) => a.id !== p[0]); return { affectedRows: 1 }; }
    if (/^SELECT \* FROM tamed_animals/.test(q)) return alive(() => true).map((a) => ({ ...a }));
    if (/^INSERT INTO tamed_wild_refs/.test(q)) { s.wild.set(p[0], p[1]); return { affectedRows: 1 }; }
    if (/^DELETE FROM tamed_wild_refs/.test(q)) { s.wild.delete(p[0]); return { affectedRows: 1 }; }
    if (/^SELECT ref_desc/.test(q)) return [...s.wild].map(([ref_desc, return_at]) => ({ ref_desc, return_at }));
    if (/^SELECT milked_at/.test(q)) return s.milk.has(p[0]) ? [{ ...s.milk.get(p[0]) }] : [];
    if (/^INSERT IGNORE INTO cow_milkings/.test(q)) { if (s.milk.has(p[0])) return { affectedRows: 0 }; s.milk.set(p[0], { milked_at: p[1], milked_by: p[2] }); return { affectedRows: 1 }; }
    if (/^UPDATE cow_milkings .* AND milked_at <= \?/.test(q)) { const m = s.milk.get(p[2]); if (!m || m.milked_at > p[3]) return { affectedRows: 0 }; s.milk.set(p[2], { milked_at: p[0], milked_by: p[1] }); return { affectedRows: 1 }; }
    if (/^UPDATE cow_milkings/.test(q)) { s.milk.set(p[2], { milked_at: p[0], milked_by: p[1] }); return { affectedRows: 1 }; }
    if (/^INSERT INTO cow_milkings/.test(q)) { if (s.milk.has(p[1])) s.milk.set(p[0], { ...s.milk.get(p[1]) }); return { affectedRows: 1 }; }
    if (/^DELETE FROM cow_milkings WHERE cow/.test(q)) { s.milk.delete(p[0]); return { affectedRows: 1 }; }
    if (/^DELETE FROM cow_milkings/.test(q)) return { affectedRows: 0 };
    throw new Error(`unexpected SQL: ${q}`);
  };
  let queue = Promise.resolve();
  return {
    store,
    query: async (sql, p) => run(store, sql, p),
    getConnection: async () => {
      let t = null;
      let free;
      return {
        beginTransaction: async () => { const before = queue; queue = new Promise((r) => { free = r; }); await before; t = copy(store); },
        query: async (sql, p) => [run(t, sql, p)],
        commit: async () => { Object.assign(store, t); free(); },
        rollback: async () => { if (free) free(); },
        release: () => {},
        gold: (id, delta) => { if (t.gold.get(id) + delta < 0) throw new Error(`Insufficient gold: have ${t.gold.get(id)}`); t.gold.set(id, t.gold.get(id) + delta); }
      };
    }
  };
}

const settle = async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r)); };
/** Runs the timers due in the next `ms`, in order. */
async function pass(ms) {
  const end = w.now + ms;
  await settle();
  for (;;) {
    const due = w.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    w.timers.splice(w.timers.indexOf(due), 1);
    w.now = due.at;
    due.fn();
    await settle();
  }
  w.now = end;
}
const props = (id) => w.world.get(id);
const place = (id, base, pos, rest = {}) => w.world.set(id, { baseDesc: base, locationalData: { pos, rot: [0, 0, 0], cellOrWorldDesc: WORLD }, inventory: { entries: [] }, percentages: { health: 1, magicka: 1, stamina: 1 }, ...rest });
const heard = (actorId, re) => w.said.some(([a, t]) => a === actorId && re.test(t));
const press = async (actorId, key, target) => { tamer.press(actorId, key, target); await settle(); };
const order = async (actorId, data) => { tamer.handleUiEvent(actorId, { type: 'animals:order', data }); await settle(); };
const only = () => [...tamer._animals.values()][0];
const count = (actorId, baseId) => (props(actorId).inventory.entries.find((e) => e.baseId === baseId) || { count: 0 }).count;

async function start() {
  const api = {
    get: (id, k) => { const o = w.world.get(id); if (!o) throw new Error('no such form'); return o[k]; },
    set: (id, k, v) => { if (!w.world.has(id)) throw new Error('no such form'); w.world.get(id)[k] = v; },
    place: (base) => { const id = w.nextRef++; place(id, descOf(base), [0, 0, 0]); return id; },
    destroyActor: (id) => { w.world.delete(id); },
    getIdFromDesc: idOf,
    getDescFromId: descOf,
    getAllForms: () => [...w.world.keys()].filter((id) => id >= 0xff000000),
    lookupEspmRecordById: (id) => {
      const desc = descOf(id);
      if (RACE[desc]) return { record: { type: 'NPC_', desc } };
      if (BODIES.includes(desc)) return w.bodies ? { record: { type: 'NPC_', desc } } : {};
      if (desc === HOUSE) return { record: { type: 'CELL' } };
      if (desc === WORLD) return { record: { type: 'WRLD' } };
      return {};
    },
    makeProperty: () => {}, makeEventSource: () => {}
  };
  const tools = {
    mp: () => api, now: () => w.now,
    setTimeout: (fn, ms) => { const t = { fn, at: w.now + ms }; w.timers.push(t); return t; },
    clearTimeout: (t) => { const i = w.timers.indexOf(t); if (i >= 0) w.timers.splice(i, 1); },
    pushModal: (a, type, data) => w.modals.push([a, type, data]),
    tx: { applyGoldDelta: async (conn, id, delta) => conn.gold(id, delta), recordGoldLedger: async (_c, o) => { w.ledger.push(o); } },
    sameGroup: () => w.grouped,
    logger: { log: () => {}, error: (...a) => w.errors.push(a.join(' ')) }
  };
  const actorOf = (c) => [...w.chars].find(([, x]) => x.characterId === c)?.[0] || null;
  horses.configure({ ...tools, animals: () => tamer, actorOf, price: () => 1000, getGold: async (id) => w.db.store.gold.get(id) });
  await tamer.initialize({
    ...tools, db: w.db,
    commands: {
      getActiveCharacterData: (a) => w.chars.get(a) || null, getActiveActorByCharacterId: actorOf, listActiveActorIds: () => [...w.chars.keys()],
      sendNotification: (a, t) => w.said.push([a, t]), getDisplayNameForObserver: (a) => `Someone ${a & 0xff}`, onCharacterRemoved: (fn) => { w.leave = fn; return () => {}; }
    },
    deathEvents: { subscribe: (_n, fn) => { w.die = fn; }, unsubscribe: () => {} },
    activationEvents: { subscribe: () => {}, unsubscribe: () => {} },
    giveItem: async (o) => { if (w.giveOk) w.gives.push(o); return w.giveOk; },
    skillLevel: async (id) => w.level.get(id) || 0,
    perkBonus: async () => 0,
    report: (r) => w.exp.push(r),
    isDowned: () => false,
    lookingAt: () => w.pointed || 0,
    refreshPrompt: (a) => (w.refreshed = w.refreshed || []).push(a),
    isOwnedRef: (ref) => ref === OWNED,
    recordTheft: async (a) => w.thefts.push(a),
    readNpc: (r) => (r && r.record && RACE[r.record.desc] ? { template: 0, templateFlags: 0, race: idOf(RACE[r.record.desc]) } : null),
    random: () => w.roll
  });
}

beforeEach(async () => {
  tamer._resetForTest();
  horses._resetForTest();
  w = {
    now: 10000000, timers: [], modals: [], said: [], gives: [], exp: [], thefts: [], errors: [], ledger: [], world: new Map(), nextRef: 0xff000900,
    chars: new Map([[ANN, { characterId: 1 }], [BOB, { characterId: 2 }]]), level: new Map([[1, 25]]), db: database(), bodies: true, giveOk: true, grouped: false, roll: 0
  };
  const pack = { entries: [{ baseId: CARROT, count: 9 }, { baseId: LEATHER, count: 3 }] };
  place(ANN, '7:Skyrim.esm', [0, 0, 0], { inventory: pack });
  place(BOB, '7:Skyrim.esm', [100, 0, 0]);
  place(COW, '23a90:Skyrim.esm', [50, 50, 0]);
  place(COW2, 'c39f1:Skyrim.esm', [60, 50, 0]);
  place(HORSE, '68d5b:Skyrim.esm', [70, 50, 0]);
  place(BEAR, '23a8a:Skyrim.esm', [80, 50, 0]);
  place(OWNED, '23a90:Skyrim.esm', [90, 50, 0]);
  place(RHINO, '68f18a:Skyrim Immersive Creatures Special Edition.esp', [95, 50, 0]);
  for (const refs of Object.values(horses.STABLES)) place(idOf(refs[0]), '23ab2:Skyrim.esm', [50000, 0, 0]);
  await start();
});
afterEach(async () => { assert.deepEqual(w.errors, []); await tamer.shutdown(); });

async function tameCow() { await press(ANN, 'G', COW); await pass(20000); return only(); }

test('taming uses the feed and a lead, takes the wild cow away and gives the owner one that carries a rider', async () => {
  const cow = await tameCow();
  assert.equal(cow.species, 'cow');
  assert.equal(props(cow.ref).baseDesc, 'f802:Oathbound_Misc.esp');
  assert.equal(props(COW).isDisabled, true);
  assert.equal(count(ANN, CARROT), 8);
  assert.equal(count(ANN, LEATHER), 2);
  assert.equal(props(cow.ref).obTamed.keeper, ANN);
  assert.ok(tamer.isTamed(cow.ref) && !tamer.isTamed(COW2));
  assert.equal(w.db.store.animals[0].ref_id, cow.ref);
  assert.equal(w.exp.at(-1).skill, 'beast_tamer');
});

test('a failed try costs the feed, can hurt, and the animal stays wild', async () => {
  const rolls = [0.99, 0];
  Object.defineProperty(w, 'roll', { get: () => rolls.shift() ?? 0 });
  await press(ANN, 'G', COW);
  await pass(20000);
  assert.equal(tamer._animals.size, 0);
  assert.equal(count(ANN, CARROT), 8);
  assert.equal(count(ANN, LEATHER), 3);
  assert.ok(Math.abs(props(ANN).percentages.health - 0.8) < 1e-9);
  assert.equal(props(COW).obTamed, null);
});

test('not a Beast Tamer, too low a tier, no feed and the limit all refuse', async () => {
  await press(BOB, 'G', COW);
  assert.ok(heard(BOB, /Only a Beast Tamer/));
  await press(ANN, 'E', BEAR);
  assert.ok(heard(ANN, /takes Master/));
  await tameCow();
  await press(ANN, 'E', HORSE);
  await pass(20000);
  assert.equal(tamer._animals.size, 2);
  await press(ANN, 'G', COW2);
  assert.ok(heard(ANN, /more than 2 animals/));
  tamer._animals.delete(2);
  props(ANN).inventory = { entries: [] };
  await press(ANN, 'G', COW2);
  assert.ok(heard(ANN, /You need an apple/));
});

test("taming a farm's animal is theft, a failed try is not", async () => {
  w.roll = 0.99;
  await press(ANN, 'G', OWNED);
  await pass(20000);
  assert.deepEqual(w.thefts, []);
  w.roll = 0;
  await press(ANN, 'G', OWNED);
  await pass(20000);
  assert.equal(only().species, 'cow');
  assert.deepEqual(w.thefts, [ANN]);
});

test('walking off or two tamers at one animal', async () => {
  w.level.set(2, 25);
  props(BOB).inventory = { entries: [{ baseId: CARROT, count: 1 }, { baseId: LEATHER, count: 1 }] };
  await press(ANN, 'G', COW);
  await press(BOB, 'G', COW);
  assert.ok(heard(BOB, /already taming/));
  props(ANN).locationalData = { ...props(ANN).locationalData, pos: [5000, 0, 0] };
  await pass(20000);
  assert.ok(heard(ANN, /lose its trust/));
  assert.equal(tamer._animals.size, 0);
});

test('milk: once an hour for each cow, whoever asks, two at once included', async () => {
  await Promise.all([press(ANN, 'E', COW), press(BOB, 'E', COW)]);
  await pass(6000);
  assert.equal(w.gives.length, 1);
  assert.equal(w.gives[0].baseId, idOf('3534:HearthFires.esm'));
  await press(BOB, 'E', COW);
  await pass(6000);
  assert.equal(w.gives.length, 1);
  await press(BOB, 'E', COW2);
  await pass(6000);
  assert.equal(w.gives.length, 2);
  w.now += 3600000;
  await press(BOB, 'E', COW);
  await pass(6000);
  assert.equal(w.gives.length, 3);
  assert.equal(w.thefts.length, 0);
});

test('milk that cannot be given leaves the cow its milk', async () => {
  w.giveOk = false;
  await press(ANN, 'E', COW);
  await pass(6000);
  assert.equal(w.db.store.milk.size, 0);
});

test("milking someone else's cow is theft, and taming a cow does not refill it", async () => {
  await press(BOB, 'E', OWNED);
  await pass(6000);
  assert.deepEqual(w.thefts, [BOB]);
  await press(ANN, 'E', COW);
  await pass(6000);
  const cow = await tameCow();
  await press(BOB, 'E', cow.ref);
  assert.ok(heard(BOB, /no milk/));
  w.now += 3600000;
  await press(BOB, 'E', cow.ref);
  await pass(6000);
  assert.deepEqual(w.thefts, [BOB, BOB]);
});

test('riding: the rider runs the mount, one at a time, others only when let', async () => {
  const cow = await tameCow();
  assert.deepEqual(tamer.actionsFor(ANN, cow.ref).keys.map((k) => k.label), ['Ride', 'Orders', 'Milk']);
  assert.deepEqual(tamer.actionsFor(BOB, cow.ref).keys.map((k) => k.label), ['Milk']);
  await order(ANN, { id: cow.id, what: 'riders', riders: 'everyone' });
  await press(BOB, 'E', cow.ref);
  assert.equal(props(BOB).obRiding.mount, cow.ref);
  assert.equal(props(BOB).obRiding.up, false, 'others see a rider only once they are up');
  const { at } = props(BOB).obRiding;
  assert.equal(props(cow.ref).obTamed.keeper, BOB);
  tamer.onClientEvent(BOB, { kind: 'mount', on: true });
  assert.deepEqual(props(BOB).obRiding, { mount: cow.ref, at, up: true });
  await press(ANN, 'E', cow.ref);
  assert.ok(heard(ANN, /Someone is riding/));
  await pass(15000);
  assert.ok(horses.isRiding(BOB));
  await order(ANN, { id: cow.id, what: 'riders', riders: 'owner' });
  assert.equal(props(BOB).obRiding.off, true);
  assert.equal(props(cow.ref).obTamed.rider, 0);
});

test('a mount nobody got on is free again, and a player on a mount without a ride is taken down', async () => {
  const cow = await tameCow();
  await press(ANN, 'E', cow.ref);
  await pass(horses.MOUNT_MS + 1);
  assert.equal(cow.rider, 0);
  assert.ok(heard(ANN, /could not get on/));
  tamer.onClientEvent(BOB, { kind: 'mount', on: true });
  assert.equal(props(BOB).obRiding.off, true);
});

test('without the new bodies in the plugin a cow keeps its own and cannot be ridden; horses can', async () => {
  w.bodies = false;
  const cow = await tameCow();
  assert.equal(props(cow.ref).baseDesc, '23a90:Skyrim.esm');
  assert.deepEqual(tamer.actionsFor(ANN, cow.ref).keys.map((k) => k.label), ['Milk', 'Orders']);
  await press(ANN, 'E', HORSE);
  await pass(20000);
  assert.equal(tamer.actionsFor(ANN, tamer._animals.get(2).ref).keys[0].label, 'Ride');
});

test('a restart finds the bodies left in the world, replaces lost ones and removes strays', async () => {
  const cow = await tameCow();
  const { ref, id } = cow;
  await press(ANN, 'E', HORSE);
  await pass(20000);
  const horseRef = tamer._animals.get(2).ref;
  await tamer.shutdown();
  w.world.delete(horseRef);
  place(0xff00aaaa, 'f802:Oathbound_Misc.esp', [0, 0, 0], { obTamed: { id: 99 } });
  place(0xff000001, 'f802:Oathbound_Misc.esp', [0, 0, 0], { obTamed: { id } });
  props(COW).isDisabled = false;
  tamer._resetForTest();
  horses._resetForTest();
  await start();
  assert.equal(tamer._animals.get(id).ref, ref);
  assert.equal(tamer._animals.get(id).owner, 1);
  assert.ok(props(tamer._animals.get(2).ref));
  assert.ok(!w.world.has(0xff00aaaa) && !w.world.has(0xff000001));
  assert.equal(props(COW).isDisabled, true);
});

test('the wild one comes back after its time', async () => {
  await tameCow();
  w.now += tamer.WILD_RETURN_MS;
  tamer.tick();
  await settle();
  assert.equal(props(COW).isDisabled, false);
  assert.equal(w.db.store.wild.size, 0);
});

test('a dead animal stays dead and its body goes later', async () => {
  const cow = await tameCow();
  assert.equal(w.die(cow.ref), false);
  assert.equal(w.die(COW2), undefined);
  await settle();
  assert.ok(w.db.store.animals[0].died_at);
  assert.ok(!tamer.isTamed(cow.ref));
  await pass(tamer.BODY_MS);
  assert.ok(!w.world.has(cow.ref));
});

test('a follower comes along through the world, big ones wait outside houses', async () => {
  const cow = await tameCow();
  const go = async (cell, pos) => { props(ANN).locationalData = { pos, rot: [0, 0, 0], cellOrWorldDesc: cell }; tamer.tick(); w.now += 5000; tamer.tick(); await settle(); };
  await go(HOUSE, [0, 0, 0]);
  assert.equal(props(cow.ref).locationalData.cellOrWorldDesc, WORLD);
  await go(WORLD, [90000, 0, 0]);
  assert.ok(Math.abs(props(cow.ref).locationalData.pos[0] - 90000) < 500);
  const { ref } = cow;
  await order(ANN, { id: cow.id, what: 'stay' });
  await go(WORLD, [0, 0, 0]);
  assert.equal(cow.ref, ref);
  await order(ANN, { id: cow.id, what: 'call' });
  await pass(25000);
  assert.ok(Math.abs(props(cow.ref).locationalData.pos[0]) < 600);
  assert.equal(cow.mode, 'follow');
});

test('when the owner leaves it stays and nobody in particular runs it', async () => {
  const cow = await tameCow();
  const c = w.chars.get(ANN);
  w.chars.delete(ANN);
  w.leave(ANN, c);
  assert.equal(props(cow.ref).obTamed.mode, 'stay');
  tamer.tick();
  assert.equal(props(cow.ref).obTamed.keeper, 0);
});

test('a sale moves the gold and the animal together, or neither', async () => {
  const cow = await tameCow();
  const sell = async (price, yes) => {
    await order(ANN, { id: cow.id, what: 'sell', buyer: BOB, price });
    const o = w.modals.filter(([a, t]) => a === BOB && t === 'animals:offer').at(-1)[2];
    tamer.handleUiEvent(BOB, { type: 'animals:answer', data: { id: o.id, yes } });
    await settle();
  };
  await sell(400, true);
  assert.equal(cow.owner, 1);
  assert.ok(heard(BOB, /enough gold/));
  await sell(200, false);
  assert.equal(cow.owner, 1);
  await sell(200, true);
  assert.equal(cow.owner, 2);
  assert.equal(w.db.store.animals[0].owner_character_id, 2);
  assert.deepEqual([w.db.store.gold.get(1), w.db.store.gold.get(2)], [5200, 100]);
  assert.equal(w.ledger.reduce((n, l) => n + l.delta, 0), 0);
  await order(ANN, { id: cow.id, what: 'release' });
  assert.equal(tamer._animals.size, 1);
});

test('names, feeding and letting go', async () => {
  const cow = await tameCow();
  await order(ANN, { id: cow.id, what: 'name', name: 'Bess' });
  assert.equal(props(cow.ref).obTamed.name, 'Bess');
  assert.equal(w.db.store.animals[0].name, 'Bess');
  props(cow.ref).percentages.health = 0.5;
  props(cow.ref).locationalData.pos = [50, 50, 0];
  await order(ANN, { id: cow.id, what: 'feed' });
  assert.equal(props(cow.ref).percentages.health, 0.75);
  await order(ANN, { id: cow.id, what: 'release' });
  assert.equal(w.db.store.animals.length, 0);
  assert.ok(!w.world.has(cow.ref));
});

test('a stable sells a horse for gold once, and only next to it', async () => {
  const buy = async () => { tamer.handleUiEvent(ANN, { type: 'animals:buy', data: { horse: 'grey' } }); await settle(); };
  await buy();
  assert.ok(heard(ANN, /no stable here/));
  props(ANN).locationalData = { pos: [50100, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: WORLD };
  assert.equal(tamer.actionsFor(ANN, idOf('68d74:Skyrim.esm')).keys[0].act, 'stable');
  tamer.handleUiEvent(ANN, { type: 'animals:buy', data: { horse: 'grey' } });
  await buy();
  assert.equal(tamer._animals.size, 1);
  assert.equal(w.db.store.gold.get(1), 4000);
  assert.deepEqual(w.ledger.map((l) => l.delta), [-1000]);
  w.db.store.gold.set(1, 10);
  await buy();
  assert.ok(heard(ANN, /costs 1000 gold/));
  assert.equal(tamer._animals.size, 1);
});

test('the animal beside the player is found, nearest and in front first', async () => {
  for (const id of [COW, COW2, HORSE, BEAR, OWNED, RHINO]) props(id).locationalData.pos = [5000, 0, 0];
  props(ANN).actorNeighbors = [BOB, COW, HORSE];
  tamer.lookAround();
  assert.equal(tamer.promptNear(ANN), null);
  props(COW).locationalData.pos = [0, 150, 0];
  props(HORSE).locationalData.pos = [0, -120, 0];
  tamer.lookAround();
  assert.deepEqual(tamer.promptNear(ANN), { kind: 'animal', targetId: COW, name: 'Cow', keys: [{ key: 'E', label: 'Milk' }, { key: 'G', label: 'Tame' }] });
  assert.deepEqual(w.refreshed, [ANN]);
  tamer.lookAround();
  assert.deepEqual(w.refreshed, [ANN], 'not drawn again while nothing changed');
  props(ANN).locationalData.rot = [0, 0, 180];
  tamer.lookAround();
  assert.equal(tamer.promptNear(ANN).name, 'Horse');
  w.pointed = COW;
  tamer.lookAround();
  assert.equal(tamer.promptNear(ANN).targetId, COW, 'the crosshair decides');
  w.pointed = 0;
  props(ANN).locationalData.rot = [0, 0, 0];
  tamer.lookAround();
  tamer.pressNear(ANN, 'G');
  await pass(20000);
  assert.equal(only().species, 'cow');
});

test('what runs in the players\' games is valid script', () => {
  for (const [name, text] of Object.entries(client)) if (typeof text === 'string') assert.doesNotThrow(() => new vm.Script(`(function (ctx) {${text}})`), name);
});
