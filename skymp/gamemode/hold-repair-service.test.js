'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const repairs = require('./hold-repair-service');

const SITE = 0x2a000a01;
const SITE2 = 0x2a000a02;
const MARKER = 0x2a000b01;
const MARKER2 = 0x2a000b02;
const CHEST = 0x2a000c01;
const PLAYER = 0xff000001;
const JARL = 0xff000002;
const STONE = 0x1000;
const LOG = 0x1001;
const FIREWOOD = 0x1002;
const IRON = 0x1003;
const OTHER = 0x7777;
const DAY = 86400000;

const DESCS = {
  '306c:HearthFires.esm': STONE,
  '300e:HearthFires.esm': LOG,
  '6f993:Skyrim.esm': FIREWOOD,
  '5ace4:Skyrim.esm': IRON,
  'a01:Oathbound_Solitude.esp': SITE,
  'a02:Oathbound_Solitude.esp': SITE2,
  'c01:Oathbound_Solitude.esp': CHEST
};

const CONFIG = {
  workPointEditorIds: ['OBRepairSite'],
  ruinsBelow: 1000,
  stages: 4,
  noJarlDecay: 1.5,
  defaults: { cap: 2000, decayPerDay: 25 },
  resources: [
    { desc: '6f993:Skyrim.esm', name: 'Firewood', pool: 'wood', points: 1 },
    { desc: '306c:HearthFires.esm', name: 'Quarried Stone', pool: 'stone', points: 1 },
    { desc: '300e:HearthFires.esm', name: 'Sawn Log', pool: 'wood', points: 2 },
    { desc: '5ace4:Skyrim.esm', name: 'Iron Ingot', pool: 'stone', points: 2 }
  ],
  holds: { solitude: { cap: 5000, decayPerDay: 100, startCondition: 30 } }
};

function setup({ jarlSeated = true, rows = [], holdRows = [], sites = null, pieces = null, config = CONFIG } = {}) {
  repairs._resetForTest();
  const clock = { t: Date.UTC(2026, 11, 1) };
  const said = [];
  const pushes = [];
  const queries = [];
  const inv = new Map();
  const active = new Map([[PLAYER, { characterId: 11 }], [JARL, { characterId: 22 }]]);
  const seat = { jarlSeated };
  const api = {
    makeProperty: () => {},
    getIdFromDesc: (d) => DESCS[d] || 0,
    getDescFromId: (id) => Object.keys(DESCS).find((k) => DESCS[k] === id) || null,
    get: (id, prop) => {
      if (prop === 'inventory') return { entries: (inv.get(id) || []).map((e) => ({ ...e })) };
      if (prop === 'locationalData') return { cellOrWorldDesc: '3c:Skyrim.esm', pos: [1, 2, 3] };
      return null;
    },
    set: (id, prop, value) => {
      if (prop === 'inventory') inv.set(id, value.entries.map((e) => ({ ...e })));
      else pushes.push({ id, prop, value });
    }
  };
  const index = { orgs: new Map([['solitude', { id: 'solitude', name: 'Solitude', kind: 'hold' }], ['whiterun', { id: 'whiterun', name: 'Whiterun', kind: 'hold' }], ['legion', { id: 'legion', name: 'Legion', kind: 'faction' }]]) };
  const ov = {
    db: {
      query: async (sql, params) => {
        queries.push({ sql, params });
        if (/^SELECT site_desc/.test(sql)) return rows;
        if (/^SELECT org_id/.test(sql)) return holdRows;
        return [];
      }
    },
    commands: {
      listActiveActorIds: () => [...active.keys()],
      getActiveCharacterData: (a) => active.get(a) || null,
      sendNotification: (a, text) => said.push({ a, text })
    },
    holdstones: { getIndex: () => index, detectKind: (id) => (id === CHEST ? 'container' : null) },
    parcelLocks: {
      topSeatEmpty: () => !seat.jarlSeated,
      memberRank: (_i, orgId, cid) => (orgId === 'solitude' && cid === 22 ? { isLeader: true, key: 'jarl' } : null)
    },
    activationEvents: { subscribe: () => {}, unsubscribe: () => {} },
    mp: () => api,
    findSites: async () => ({
      bases: new Map([[0x900, 'OBRepairSite']]),
      refs: sites || [{ id: SITE, base: 0x900, links: [MARKER] }, { id: SITE2, base: 0x900, links: [MARKER2] }]
    }),
    isStaff: () => false,
    readConfig: () => config,
    readPieces: () => pieces || {},
    now: () => clock.t,
    logger: { log: () => {}, error: () => {} }
  };
  repairs.configure(ov);
  return { clock, said, pushes, queries, inv, api, active, ov, seat };
}

const lastSaid = (said, a) => (said.filter((s) => s.a === a).pop() || {}).text || '';
const lastPush = (w) => w.pushes.filter((p) => p.prop === repairs.PROPERTY).pop();

test('work points from the plugins reach every player; Solitude at 30% shows both sites damaged', async () => {
  const w = setup();
  repairs.sweepLogins();
  assert.equal(w.pushes.length, 0, 'nothing before the plugins are read');
  await repairs.initialize(w.ov);
  await new Promise((r) => setTimeout(r, 20));
  repairs.sweepLogins();
  repairs.sweepLogins();
  const sent = w.pushes.filter((p) => p.prop === repairs.PROPERTY);
  assert.deepEqual(sent.map((p) => p.id).sort(), [PLAYER, JARL].sort(), 'once per character');
  assert.deepEqual(sent[0].value.sites, [{ w: SITE, m: [MARKER], r: 0 }, { w: SITE2, m: [MARKER2], r: 0 }]);
  const h = repairs.holdSummary('solitude');
  assert.deepEqual([h.wood, h.stone, h.cap, h.condition], [1500, 1500, 5000, 30]);
  repairs.shutdown();
});

test('E on a site hands every approved material into the stores, the cheapest first, up to the cap', async () => {
  const w = setup();
  await repairs.loadSites([]);
  assert.equal(repairs.handleActivation(SITE, PLAYER), false, 'E on a work point is ours');
  await new Promise((r) => setImmediate(r));
  assert.match(lastSaid(w.said, PLAYER), /Solitude needs building materials\. Wood 1,500\/5,000 · Stone 1,500\/5,000\. Accepted: Wood \(Firewood 1, Sawn Log 2\); Stone \(Quarried Stone 1, Iron Ingot 2\)/);

  w.inv.set(PLAYER, [{ baseId: FIREWOOD, count: 600 }, { baseId: LOG, count: 10 }, { baseId: STONE, count: 400 }, { baseId: IRON, count: 5 }, { baseId: OTHER, count: 1 }]);
  await repairs.work(PLAYER, repairs._sites.get(SITE));
  assert.match(lastSaid(w.said, PLAYER), /You hand over 600 Firewood, 400 Quarried Stone, 10 Sawn Log, 5 Iron Ingot\. Wood 2,120\/5,000 · Stone 1,910\/5,000\./);
  assert.deepEqual(w.inv.get(PLAYER), [{ baseId: OTHER, count: 1 }], 'only approved materials are taken');

  w.inv.set(PLAYER, [{ baseId: FIREWOOD, count: 4000 }, { baseId: STONE, count: 2000 }, { baseId: IRON, count: 1000 }]);
  await repairs.work(PLAYER, repairs._sites.get(SITE));
  const h = repairs.holdSummary('solitude');
  assert.deepEqual([h.wood, h.stone], [5000, 5000]);
  assert.deepEqual(w.inv.get(PLAYER), [{ baseId: FIREWOOD, count: 1120 }, { baseId: IRON, count: 455 }], 'what does not fit stays with the player');
  assert.deepEqual(lastPush(w).value.sites.map((s) => s.r), [1, 1], 'full stores: every site repaired for everyone');
  assert.ok(w.said.some((s) => s.a === JARL && /Solitude is being rebuilt/.test(s.text)), 'the Jarl hears of it');
  await repairs.work(PLAYER, repairs._sites.get(SITE));
  assert.match(lastSaid(w.said, PLAYER), /stores are full/);
});

test('a nearly full store takes firewood before a sawn log', async () => {
  const w = setup();
  await repairs.loadSites([]);
  await repairs.setCondition('solitude', 100);
  repairs._holds.get('solitude').wood = 4999;
  w.inv.set(PLAYER, [{ baseId: LOG, count: 1 }, { baseId: FIREWOOD, count: 5 }]);
  await repairs.work(PLAYER, repairs._sites.get(SITE));
  assert.deepEqual(w.inv.get(PLAYER), [{ baseId: LOG, count: 1 }, { baseId: FIREWOOD, count: 4 }]);
  assert.equal(repairs.holdSummary('solitude').wood, 5000);
});

test('the stores fall every day; the sites break a step at a time, cosmetic tiers first, and all of them below 1,000', async () => {
  const w = setup();
  await repairs.loadSites([]);
  for (const id of [SITE, SITE2]) repairs._sites.get(id).orgId = 'whiterun';
  repairs._sites.get(SITE2).tier = 3;
  await repairs.setLockbox('whiterun', CHEST);
  await repairs.setCondition('whiterun', 100);
  assert.deepEqual([repairs._sites.get(SITE).repaired, repairs._sites.get(SITE2).repaired], [true, true]);

  w.clock.t += 4 * DAY;
  let r = await repairs.tally('whiterun');
  assert.deepEqual([r.wood, r.stone], [1900, 1900], '25 a day');
  assert.equal(repairs.stageOf('whiterun'), 0, 'a step is 250 for a 2,000 cap');

  w.clock.t += 10 * DAY;
  r = await repairs.tally('whiterun');
  assert.equal(r.wood, 1650);
  assert.equal(repairs.stageOf('whiterun'), 1);
  assert.deepEqual([repairs._sites.get(SITE).repaired, repairs._sites.get(SITE2).repaired], [false, true], 'every step lost shows: the tier 1 site falls before the tier 3 one');

  w.clock.t += 8 * DAY;
  await repairs.tally('whiterun');
  assert.equal(repairs.stageOf('whiterun'), 2);
  assert.deepEqual([repairs._sites.get(SITE).repaired, repairs._sites.get(SITE2).repaired], [false, true], 'half way down: one of two');

  w.inv.set(CHEST, [{ baseId: FIREWOOD, count: 50 }, { baseId: STONE, count: 20 }, { baseId: OTHER, count: 1 }]);
  w.clock.t += DAY;
  r = await repairs.tally('whiterun');
  assert.deepEqual([r.wood, r.stone], [1475, 1445], 'the lockbox goes in');
  assert.deepEqual(w.inv.get(CHEST), [{ baseId: OTHER, count: 1 }], 'the rest stays in the lockbox');

  await repairs.setCondition('whiterun', 45);
  assert.equal(repairs.stageOf('whiterun'), 4);
  assert.deepEqual([repairs._sites.get(SITE).repaired, repairs._sites.get(SITE2).repaired], [false, false], 'below 1,000: ruins');
});

test('no Jarl seated: the stores fall half again as fast; a paused hold does not fall', async () => {
  const w = setup({ jarlSeated: false });
  await repairs.loadSites([]);
  await repairs.setCondition('solitude', 100);
  w.clock.t += 2 * DAY;
  const r = await repairs.tally('solitude');
  assert.deepEqual([r.wood, r.stone], [4700, 4700], '100 a day x 1.5');
  await repairs.setPaused('solitude', true);
  w.clock.t += 30 * DAY;
  assert.equal(await repairs.tally('solitude'), null);
  await repairs.setPaused('solitude', false);
  w.clock.t += DAY;
  assert.equal((await repairs.tally('solitude')).wood, 4550, 'the paused days are not owed');
});

test('a leader picks the lockbox with /upkeep lockbox and E on a chest; anyone can read a hold\'s stores', async () => {
  const w = setup();
  await repairs.loadSites([]);
  await repairs.handleUpkeepCommand(PLAYER, 'lockbox');
  assert.match(lastSaid(w.said, PLAYER), /Only a hold's Jarl or Steward/);
  await repairs.handleUpkeepCommand(JARL, 'lockbox');
  assert.match(lastSaid(w.said, JARL), /Press E on the chest/);
  assert.equal(repairs.handleActivation(SITE2 + 99, JARL), undefined, 'not a container: ignored');
  assert.equal(repairs.handleActivation(CHEST, JARL), false);
  await new Promise((r) => setImmediate(r));
  assert.match(lastSaid(w.said, JARL), /hold's lockbox/);
  assert.equal(repairs.holdSummary('solitude').lockbox, 'c01:Oathbound_Solitude.esp');

  await repairs.handleUpkeepCommand(PLAYER, 'solitude');
  assert.match(lastSaid(w.said, PLAYER), /^Solitude: Wood 1,500\/5,000 · Stone 1,500\/5,000, losing 100 of each a day\. 0\/2 sites in repair\.$/);
  await repairs.handleUpkeepCommand(JARL, '');
  assert.match(lastSaid(w.said, JARL), /lockbox go into the stores/);
});

test('staff: assign a site to a hold, set its tier and name; sites follow the stores, not a switch', async () => {
  const w = setup();
  await repairs.loadSites([]);
  assert.equal((await repairs.updateSite(SITE, { orgId: 'nowhere' })).ok, false);
  assert.equal((await repairs.updateSite(SITE, { orgId: 'whiterun', tier: 3, name: 'Fallen tower' })).ok, true);
  assert.equal((await repairs.updateSite(SITE, { tier: 4 })).ok, false);
  assert.equal((await repairs.updateSite(SITE, { repaired: true })).ok, false);
  const snap = repairs.adminSnapshot();
  assert.deepEqual(snap.holds.map((h) => h.orgId), ['solitude', 'whiterun']);
  assert.deepEqual(snap.holds[1].dues, [{ name: 'Wood', have: 2000, count: 2000 }, { name: 'Stone', have: 2000, count: 2000 }]);
  const s = snap.sites.find((x) => x.id === SITE);
  assert.equal(s.name, 'Fallen tower');
  assert.equal(s.tier, 3);
  assert.equal(s.repaired, true, 'Whiterun is full');
  const saved = w.queries.filter((q) => /INSERT INTO repair_sites/.test(q.sql)).pop();
  assert.deepEqual(saved.params.slice(0, 5), ['a01:Oathbound_Solitude.esp', 'whiterun', 3, 'Fallen tower', 1]);
});

test('saved stores come back at boot; a hold saved before v60 starts from its condition', async () => {
  const w = setup({ holdRows: [
    { org_id: 'solitude', hold_condition: 30, wood_stock: 4200.5, stone_stock: 3100, lockbox_desc: null, paused: 0, closed: null, last_tally_at: null, last_result: null },
    { org_id: 'whiterun', hold_condition: 50, wood_stock: null, stone_stock: null, lockbox_desc: null, paused: 0, closed: null, last_tally_at: null, last_result: null }
  ] });
  await repairs.initialize(w.ov);
  await new Promise((r) => setTimeout(r, 20));
  const s = repairs.holdSummary('solitude');
  assert.deepEqual([s.wood, s.stone, s.condition], [4200, 3100, 62]);
  const wr = repairs.holdSummary('whiterun');
  assert.deepEqual([wr.wood, wr.stone], [1000, 1000]);
  const saved = w.queries.filter((q) => /INSERT INTO hold_upkeep \(/.test(q.sql)).pop();
  assert.match(saved.sql, /wood_stock/);
  repairs.shutdown();
});

test('in the game: markers of repaired sites are disabled, damaged ones enabled, and checked again later', () => {
  const refs = new Map([[MARKER, { disabled: false }], [MARKER2, { disabled: true }]]);
  const calls = [];
  const sp = {
    Game: { getPlayer: () => ({}), getFormEx: (id) => ({ id }) },
    ObjectReference: {
      from: (f) => {
        const r = refs.get(f.id);
        return r && {
          isDisabled: () => r.disabled,
          disableNoWait: () => { r.disabled = true; calls.push(['off', f.id]); },
          enableNoWait: () => { r.disabled = false; calls.push(['on', f.id]); }
        };
      }
    }
  };
  const run = new Function('ctx', repairs.UPDATE_OWNER_SNIPPET);
  const ctx = { value: { seq: 1, sites: [{ m: [MARKER], r: 1 }, { m: [MARKER2], r: 0 }] }, state: {}, sp };
  run(ctx);
  assert.deepEqual(calls, [['off', MARKER], ['on', MARKER2]]);
  run(ctx);
  assert.equal(calls.length, 2, 'nothing again for the same list');
  refs.get(MARKER).disabled = false; // a game load brought it back
  ctx.state.obRepair.at -= 11000;
  run(ctx);
  assert.deepEqual(calls[2], ['off', MARKER]);
});


test('a work point with no marker is the switch itself: the server disables it when repaired and enables it when it breaks', async () => {
  const w = setup({ sites: [{ id: SITE, base: 0x900, links: [] }, { id: SITE2, base: 0x900, links: [MARKER2] }] });
  const disabled = new Map();
  const get = w.api.get;
  w.api.get = (id, prop) => (prop === 'isDisabled' ? disabled.get(id) || false : get(id, prop));
  const set = w.api.set;
  w.api.set = (id, prop, value) => { if (prop === 'isDisabled') disabled.set(id, value); set(id, prop, value); };
  await repairs.loadSites([]);
  await repairs.setCondition('solitude', 100);
  assert.equal(disabled.get(SITE), true, 'repaired: hidden');
  assert.equal(disabled.has(SITE2), false, 'a linked site is left to its marker');
  await repairs.setCondition('solitude', 10);
  assert.equal(disabled.get(SITE), false, 'broken again: back');
  repairs.sweepLogins();
  const sent = lastPush(w);
  assert.deepEqual(sent.value.sites.find((s) => s.w === SITE), { w: SITE, m: [], r: 0 }, 'each game switches the work point itself');
});

test('a new site belongs to the hold its plugin is named for', async () => {
  setup();
  await repairs.loadSites([]);
  const s = repairs.adminSnapshot().sites.find((x) => x.id === SITE);
  assert.equal(s.orgId, 'solitude');
});

test('pieces from repair-site-pieces.json: damage shows while broken, intact pieces once repaired, the switches always on, the name filled in', async () => {
  const RUBBLE = 0x101fc4, TEMPLE = 0x58c79, SWITCH = 0x101f98;
  const w = setup({
    sites: [{ id: SITE, base: 0x900, links: [] }],
    pieces: { enable: ['101f98:Skyrim.esm'], disable: ['d5e82:Skyrim.esm'], sites: { 'a01:Oathbound_Solitude.esp': { name: 'Temple of Talos', damage: ['101fc4:Skyrim.esm'], intact: ['58c79:Skyrim.esm'] } } }
  });
  const SMOKE = 0xd5e82;
  const ids = { '101fc4:Skyrim.esm': RUBBLE, '58c79:Skyrim.esm': TEMPLE, '101f98:Skyrim.esm': SWITCH, 'd5e82:Skyrim.esm': SMOKE };
  const getId = w.api.getIdFromDesc;
  w.api.getIdFromDesc = (d) => ids[d] || getId(d);
  await repairs.initialize(w.ov);
  await new Promise((r) => setTimeout(r, 20));
  repairs.sweepLogins();
  let sent = lastPush(w);
  assert.deepEqual(sent.value.f, [SWITCH]);
  assert.deepEqual(sent.value.x, [SMOKE]);
  assert.deepEqual(sent.value.sites, [{ w: SITE, m: [RUBBLE], o: [TEMPLE], r: 0 }]);
  assert.equal(repairs.adminSnapshot().sites[0].name, 'Temple of Talos');
  await repairs.setCondition('solitude', 100);
  sent = lastPush(w);
  assert.equal(sent.value.sites[0].r, 1);
  assert.ok(w.pushes.some((p) => p.id === SITE && p.prop === 'isDisabled' && p.value === true), 'the work point hides too');
  repairs.shutdown();
});

test('a closed hold: its sites show repaired and take nothing, its stores do not fall, until staff open it', async () => {
  const w = setup({ sites: [{ id: SITE, base: 0x900, links: [] }], config: { ...CONFIG, holds: { solitude: { cap: 5000, decayPerDay: 100, startCondition: 30, closed: true } } } });
  const disabled = new Map();
  const get = w.api.get;
  w.api.get = (id, prop) => (prop === 'isDisabled' ? disabled.get(id) || false : get(id, prop));
  const set = w.api.set;
  w.api.set = (id, prop, value) => { if (prop === 'isDisabled') disabled.set(id, value); set(id, prop, value); };
  await repairs.loadSites([]);
  assert.equal(repairs.isClosed('solitude'), true, 'closed by the config');
  assert.equal(disabled.get(SITE), true, 'the work point is hidden');
  await repairs.work(PLAYER, repairs._sites.get(SITE));
  assert.match(lastSaid(w.said, PLAYER), /closed/);
  w.clock.t += 8 * DAY;
  assert.equal(await repairs.tally('solitude'), null, 'no loss while closed');
  const r = await repairs.setClosed('solitude', false);
  assert.ok(r.ok);
  assert.equal(repairs.isClosed('solitude'), false, 'staff decide over the config');
  assert.equal(disabled.get(SITE), false, 'open: the damaged site is back');
  const saved = w.queries.filter((q) => /INSERT INTO hold_upkeep \(/.test(q.sql)).pop();
  assert.match(saved.sql, /closed/);
  assert.equal(saved.params[6], 0);
  assert.equal(repairs.holdSummary('solitude').wood, 1500, 'the closed days were not lost');
});

test('without migrations v58 and v60 the missing columns are left out', async () => {
  const w = setup();
  w.ov.db.query = async (sql) => {
    w.queries.push({ sql });
    if (/closed|wood_stock/.test(sql)) throw new Error('Unknown column');
    return [];
  };
  repairs.configure(w.ov);
  await repairs.initialize(w.ov);
  await new Promise((r) => setTimeout(r, 20));
  await repairs.setClosed('whiterun', true);
  assert.equal(repairs.isClosed('whiterun'), true);
  const saved = w.queries.filter((q) => /INSERT INTO hold_upkeep \(/.test(q.sql)).pop();
  assert.doesNotMatch(saved.sql, /closed|wood_stock/);
  repairs.shutdown();
});

test('in the game: intact pieces show only once repaired, and the switches are turned on', () => {
  const refs = new Map([[1, { off: false }], [2, { off: false }], [3, { off: true }], [4, { off: false }]]);
  const mk = (id) => ({ isDisabled: () => refs.get(id).off, disableNoWait: () => { refs.get(id).off = true; }, enableNoWait: () => { refs.get(id).off = false; } });
  const sp = { Game: { getPlayer: () => ({}), getFormEx: (id) => id }, ObjectReference: { from: (id) => (refs.has(id) ? mk(id) : null) } };
  const run = new Function('ctx', repairs.UPDATE_OWNER_SNIPPET);
  const ctx = { sp, state: {}, value: { seq: 1, sites: [{ m: [1], o: [2], r: 0 }], f: [3], x: [4] } };
  run(ctx);
  assert.equal(refs.get(4).off, true, 'fire and smoke stay off');
  assert.equal(refs.get(1).off, false, 'damage shows');
  assert.equal(refs.get(2).off, true, 'intact hidden');
  assert.equal(refs.get(3).off, false, 'switch on');
  run({ sp, state: {}, value: { seq: 2, sites: [{ m: [1], o: [2], r: 1 }], f: [3] } });
  assert.equal(refs.get(1).off, true);
  assert.equal(refs.get(2).off, false);
});

test('in the game: the work point is switched, and the pieces parented to it follow', () => {
  const refs = new Map([[SITE, { disabled: false }], [SITE2, { disabled: true }]]);
  const calls = [];
  const sp = {
    Game: { getPlayer: () => ({}), getFormEx: (id) => ({ id }) },
    ObjectReference: {
      from: (f) => {
        const r = refs.get(f.id);
        return r && {
          isDisabled: () => r.disabled,
          disableNoWait: () => { r.disabled = true; calls.push(['off', f.id]); },
          enableNoWait: () => { r.disabled = false; calls.push(['on', f.id]); }
        };
      }
    }
  };
  new Function('ctx', repairs.UPDATE_OWNER_SNIPPET)({ value: { seq: 1, sites: [{ w: SITE, m: [], r: 1 }, { w: SITE2, m: [], r: 0 }] }, state: {}, sp });
  assert.deepEqual(calls, [['off', SITE], ['on', SITE2]]);
});
