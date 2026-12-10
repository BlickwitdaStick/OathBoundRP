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
const NAILS = 0x1002;
const GOLD = 0xf;
const IRON = 0x1003;

const DESCS = {
  'f:Skyrim.esm': GOLD,
  '306c:HearthFires.esm': STONE,
  '300e:HearthFires.esm': LOG,
  '300f:HearthFires.esm': NAILS,
  '5ace4:Skyrim.esm': IRON,
  'a01:Oathbound_Solitude.esp': SITE,
  'a02:Oathbound_Solitude.esp': SITE2,
  'c01:Oathbound_Solitude.esp': CHEST
};

const CONFIG = {
  workPointEditorIds: ['OBRepairSite'],
  tallyEveryDays: 7,
  warnHoursBefore: 48,
  thresholds: { 1: 75, 2: 50, 3: 25 },
  maxSitesBrokenPerTally: 2,
  conditionPaid: 5,
  conditionUnpaid: 12,
  conditionNoJarl: 5,
  maxDropPerTally: 15,
  conditionPerRepair: 3,
  upkeep: { gold: 100, items: [{ desc: '306c:HearthFires.esm', name: 'Quarried Stone', count: 10 }] },
  holds: { solitude: { startCondition: 30 } },
  repair: {
    labourPerTier: 2,
    workCooldownSeconds: 8,
    materialsPerTier: [{ desc: '300e:HearthFires.esm', name: 'Sawn Log', count: 4 }, { desc: '300f:HearthFires.esm', name: 'Nails', count: 10 }]
  }
};

function setup({ jarlSeated = true, rows = [], sites = null, pieces = null } = {}) {
  repairs._resetForTest();
  const clock = { t: Date.UTC(2026, 11, 1) };
  const said = [];
  const pushes = [];
  const queries = [];
  const inv = new Map();
  const active = new Map([[PLAYER, { characterId: 11 }], [JARL, { characterId: 22 }]]);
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
    db: { query: async (sql, params) => { queries.push({ sql, params }); return /^SELECT site_desc/.test(sql) ? rows : []; } },
    commands: {
      listActiveActorIds: () => [...active.keys()],
      getActiveCharacterData: (a) => active.get(a) || null,
      sendNotification: (a, text) => said.push({ a, text })
    },
    holdstones: { getIndex: () => index, detectKind: (id) => (id === CHEST ? 'container' : null) },
    parcelLocks: {
      topSeatEmpty: () => !jarlSeated,
      memberRank: (_i, orgId, cid) => (orgId === 'solitude' && cid === 22 ? { isLeader: true, key: 'jarl' } : null)
    },
    activationEvents: { subscribe: () => {}, unsubscribe: () => {} },
    mp: () => api,
    findSites: async () => ({
      bases: new Map([[0x900, 'OBRepairSite']]),
      refs: sites || [{ id: SITE, base: 0x900, links: [MARKER] }, { id: SITE2, base: 0x900, links: [MARKER2] }]
    }),
    isStaff: () => false,
    readConfig: () => CONFIG,
    readPieces: () => pieces || {},
    now: () => clock.t,
    logger: { log: () => {}, error: () => {} }
  };
  repairs.configure(ov);
  return { clock, said, pushes, queries, inv, api, active, ov };
}

const lastSaid = (said, a) => (said.filter((s) => s.a === a).pop() || {}).text || '';

test('work points from the plugins reach every player with their marker, damaged by default', async () => {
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
  repairs.shutdown();
});

test('a site needs its materials, then the work, then it is repaired for everyone and the hold gains condition', async () => {
  const w = setup();
  await repairs.loadSites([]);
  const site = repairs._sites.get(SITE);
  site.orgId = 'solitude';

  assert.equal(repairs.handleActivation(SITE, PLAYER), false, 'E on a work point is ours');
  await new Promise((r) => setImmediate(r));
  assert.match(lastSaid(w.said, PLAYER), /needs materials.*4 Sawn Log, 10 Nails/);

  w.inv.set(PLAYER, [{ baseId: LOG, count: 6 }, { baseId: NAILS, count: 4 }]);
  await repairs.work(PLAYER, site);
  assert.match(lastSaid(w.said, PLAYER), /hand over 4 Sawn Log, 4 Nails\. Still needed: 6 Nails/);
  assert.deepEqual(w.inv.get(PLAYER), [{ baseId: LOG, count: 2 }]);

  w.inv.set(PLAYER, [{ baseId: NAILS, count: 20 }]);
  await repairs.work(PLAYER, site);
  assert.match(lastSaid(w.said, PLAYER), /All the materials are here/);
  assert.deepEqual(w.inv.get(PLAYER), [{ baseId: NAILS, count: 14 }]);

  await repairs.work(PLAYER, site);
  assert.match(lastSaid(w.said, PLAYER), /You work on Repair site .* \(1\/2\)/);
  await repairs.work(PLAYER, site);
  assert.match(lastSaid(w.said, PLAYER), /catching your breath/);
  w.clock.t += 9000;
  await repairs.work(PLAYER, site);
  assert.match(lastSaid(w.said, PLAYER), /is repaired/);
  assert.equal(site.repaired, true);
  assert.equal(repairs.holdSummary('solitude').condition, 33, 'start 30 + 3 for the repair');
  const push = w.pushes.filter((p) => p.prop === repairs.PROPERTY && p.id === PLAYER).pop();
  assert.deepEqual(push.value.sites.find((s) => s.m[0] === MARKER), { w: SITE, m: [MARKER], r: 1 });
  await repairs.work(PLAYER, site);
  assert.match(lastSaid(w.said, PLAYER), /in good repair/);
});

test('the weekly tally: paid in full raises the condition and empties the dues from the lockbox', async () => {
  const w = setup();
  await repairs.loadSites([]);
  await repairs.setLockbox('whiterun', CHEST);
  w.inv.set(CHEST, [{ baseId: GOLD, count: 150 }, { baseId: STONE, count: 10 }, { baseId: 0x7777, count: 1 }]);
  await repairs.setCondition('whiterun', 90);
  assert.equal(await repairs.tally('whiterun'), null, 'not due yet');
  w.clock.t += 7 * 86400000;
  const r = await repairs.tally('whiterun');
  assert.equal(r.after, 95);
  assert.deepEqual(w.inv.get(CHEST), [{ baseId: GOLD, count: 50 }, { baseId: 0x7777, count: 1 }], 'the seal and the rest stay');
});

test('an unpaid week with no Jarl drops the condition (capped) and breaks repaired sites below the thresholds', async () => {
  const w = setup({ jarlSeated: false });
  await repairs.loadSites([]);
  for (const id of [SITE, SITE2]) Object.assign(repairs._sites.get(id), { orgId: 'whiterun', repaired: true, tier: 1 });
  await repairs.setCondition('whiterun', 80);
  w.clock.t += 7 * 86400000;
  const r = await repairs.tally('whiterun');
  assert.equal(r.after, 65, 'unpaid 12 + no Jarl 5 = 17, capped at 15');
  assert.deepEqual(r.broken.sort(), ['a01:Oathbound_Solitude.esp', 'a02:Oathbound_Solitude.esp']);
  assert.equal(repairs._sites.get(SITE).repaired, false);
  const push = w.pushes.filter((p) => p.prop === repairs.PROPERTY).pop();
  assert.deepEqual(push.value.sites.map((s) => s.r), [0, 0], 'everyone sees the damage again');
});

test('half paid loses half the unpaid drop; tier 2 holds until the condition is below 50; paused holds are skipped', async () => {
  const w = setup();
  await repairs.loadSites([]);
  Object.assign(repairs._sites.get(SITE), { orgId: 'whiterun', repaired: true, tier: 2 });
  await repairs.setLockbox('whiterun', CHEST);
  w.inv.set(CHEST, [{ baseId: GOLD, count: 100 }]);
  await repairs.setCondition('whiterun', 60);
  w.clock.t += 7 * 86400000;
  const r = await repairs.tally('whiterun');
  assert.equal(r.after, 54);
  assert.deepEqual(r.broken, []);
  await repairs.setPaused('whiterun', true);
  w.clock.t += 30 * 86400000;
  assert.equal(await repairs.tally('whiterun'), null);
});

test('leaders hear about a short lockbox once, two days before the tally', async () => {
  const w = setup();
  await repairs.loadSites([]);
  await repairs.setLockbox('solitude', CHEST);
  w.inv.set(CHEST, [{ baseId: GOLD, count: 40 }]);
  repairs.warnIfShort('solitude');
  assert.equal(w.said.length, 0, 'too early');
  w.clock.t += 6 * 86400000;
  repairs.warnIfShort('solitude');
  repairs.warnIfShort('solitude');
  const warned = w.said.filter((s) => /lockbox is short/.test(s.text));
  assert.equal(warned.length, 1);
  assert.equal(warned[0].a, JARL);
  assert.match(warned[0].text, /Gold 40\/100, Quarried Stone 0\/10/);
});

test('a leader picks the lockbox with /upkeep lockbox and E on a chest; anyone can read a hold\'s condition', async () => {
  const w = setup();
  await repairs.loadSites([]);
  await repairs.handleUpkeepCommand(PLAYER, 'lockbox');
  assert.match(lastSaid(w.said, PLAYER), /Only a hold's Jarl or Steward/);
  await repairs.handleUpkeepCommand(JARL, 'lockbox');
  assert.match(lastSaid(w.said, JARL), /Press E on the chest/);
  assert.equal(repairs.handleActivation(SITE2 + 99, JARL), undefined, 'not a container: ignored');
  assert.equal(repairs.handleActivation(CHEST, JARL), false);
  await new Promise((r) => setImmediate(r));
  assert.match(lastSaid(w.said, JARL), /upkeep lockbox/);
  assert.equal(repairs.holdSummary('solitude').lockbox, 'c01:Oathbound_Solitude.esp');

  await repairs.handleUpkeepCommand(PLAYER, 'solitude');
  assert.match(lastSaid(w.said, PLAYER), /^Solitude: condition 30\/100/);
  assert.doesNotMatch(lastSaid(w.said, PLAYER), /Upkeep in/, 'the dues are for its leaders');
  await repairs.handleUpkeepCommand(JARL, '');
  assert.match(lastSaid(w.said, JARL), /Upkeep in 7 day\(s\): Gold 0\/100, Quarried Stone 0\/10/);
});

test('staff: assign a site to a hold, set its tier, break or repair it; the admin snapshot lists holds only', async () => {
  const w = setup();
  await repairs.loadSites([]);
  assert.equal((await repairs.updateSite(SITE, { orgId: 'nowhere' })).ok, false);
  assert.equal((await repairs.updateSite(SITE, { orgId: 'solitude', tier: 3, name: 'Fallen tower' })).ok, true);
  assert.equal((await repairs.updateSite(SITE, { tier: 4 })).ok, false);
  await repairs.updateSite(SITE, { repaired: true });
  const snap = repairs.adminSnapshot();
  assert.deepEqual(snap.holds.map((h) => h.orgId), ['solitude', 'whiterun']);
  const s = snap.sites.find((x) => x.id === SITE);
  assert.equal(s.name, 'Fallen tower');
  assert.equal(s.tier, 3);
  assert.equal(s.repaired, true);
  assert.equal(s.labourNeeded, 6);
  assert.deepEqual(s.materials.map((m) => m.need), [12, 30]);
  assert.ok(w.pushes.some((p) => p.prop === repairs.PROPERTY), 'a switched site is pushed');
  const saved = w.queries.filter((q) => /INSERT INTO repair_sites/.test(q.sql)).pop();
  assert.deepEqual(saved.params.slice(0, 5), ['a01:Oathbound_Solitude.esp', 'solitude', 3, 'Fallen tower', 1]);
});

test('saved state comes back at boot', async () => {
  setup({ rows: [{ site_desc: 'a01:Oathbound_Solitude.esp', org_id: 'solitude', tier: 2, name: 'Old wall', repaired: 1, labour: 0, materials: '{}' }] });
  await repairs.loadSites([{ site_desc: 'a01:Oathbound_Solitude.esp', org_id: 'solitude', tier: 2, name: 'Old wall', repaired: 1, labour: 0, materials: '{}' }]);
  const s = repairs._sites.get(SITE);
  assert.equal(s.repaired, true);
  assert.equal(s.tier, 2);
  assert.equal(s.name, 'Old wall');
  assert.equal(repairs._sites.get(SITE2).repaired, false);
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
  await repairs.loadSites([{ site_desc: 'a01:Oathbound_Solitude.esp', org_id: 'solitude', tier: 1, name: null, repaired: 1, labour: 0, materials: '{}' }]);
  assert.equal(disabled.get(SITE), true, 'repaired at boot: hidden');
  assert.equal(disabled.has(SITE2), false, 'a linked site is left to its marker');
  await repairs.updateSite(SITE, { repaired: false });
  assert.equal(disabled.get(SITE), false, 'broken again: back');
  repairs.sweepLogins();
  const sent = w.pushes.filter((p) => p.prop === repairs.PROPERTY).pop();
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
  let sent = w.pushes.filter((p) => p.prop === repairs.PROPERTY).pop();
  assert.deepEqual(sent.value.f, [SWITCH]);
  assert.deepEqual(sent.value.x, [SMOKE]);
  assert.deepEqual(sent.value.sites, [{ w: SITE, m: [RUBBLE], o: [TEMPLE], r: 0 }]);
  assert.equal(repairs.adminSnapshot().sites[0].name, 'Temple of Talos');
  await repairs.updateSite(SITE, { repaired: true });
  sent = w.pushes.filter((p) => p.prop === repairs.PROPERTY).pop();
  assert.equal(sent.value.sites[0].r, 1);
  assert.ok(w.pushes.some((p) => p.id === SITE && p.prop === 'isDisabled' && p.value === true), 'the work point hides too');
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

test('a closed hold: its sites show repaired and cannot be worked, no tally, until staff open it', async () => {
  const w = setup({ sites: [{ id: SITE, base: 0x900, links: [] }] });
  w.ov.readConfig = () => ({ ...CONFIG, holds: { solitude: { startCondition: 30, closed: true } } });
  repairs.configure(w.ov);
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
  w.clock.t += 8 * 24 * 3600 * 1000;
  assert.equal(await repairs.tally('solitude'), null, 'no tally while closed');
  const r = await repairs.setClosed('solitude', false);
  assert.ok(r.ok);
  assert.equal(repairs.isClosed('solitude'), false, 'staff decide over the config');
  assert.equal(disabled.get(SITE), false, 'open: the damaged site is back');
  const saved = w.queries.filter((q) => /INSERT INTO hold_upkeep \(/.test(q.sql)).pop();
  assert.match(saved.sql, /closed/);
  assert.equal(saved.params[4], 0);
  assert.equal(repairs.adminSnapshot().holds.find((h) => h.orgId === 'solitude').closed, false);
});

test('without migration v58 the closed column is left out and closed holds follow the config', async () => {
  const w = setup();
  w.ov.db.query = async (sql) => {
    w.queries.push({ sql });
    if (/closed/.test(sql)) throw new Error('Unknown column closed');
    return [];
  };
  repairs.configure(w.ov);
  await repairs.initialize(w.ov);
  await new Promise((r) => setTimeout(r, 20));
  await repairs.setClosed('whiterun', true);
  assert.equal(repairs.isClosed('whiterun'), true);
  const saved = w.queries.filter((q) => /INSERT INTO hold_upkeep \(/.test(q.sql)).pop();
  assert.doesNotMatch(saved.sql, /closed/);
  repairs.shutdown();
});

test('a hold at or above a tier\'s threshold has nothing of that tier to repair', async () => {
  const w = setup();
  w.ov.readConfig = () => ({ ...CONFIG, holds: { solitude: { startCondition: 100 } } });
  repairs.configure(w.ov);
  await repairs.loadSites([]);
  for (const s of repairs._sites.values()) assert.equal(s.repaired, true, `${s.desc} in repair at 100`);
  const site = repairs._sites.get(SITE);
  await repairs.work(PLAYER, site);
  assert.match(lastSaid(w.said, PLAYER), /in good repair/);
  await repairs.setCondition('solitude', 60);
  assert.equal(site.repaired, false, 'tier 1 breaks below 75');
  await repairs.setCondition('solitude', 80);
  assert.equal(site.repaired, true, 'back above 75');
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
