'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const rules = require('./item-rules-service');
const gearTiers = require('./core/gear-tiers');
const recipeIndex = require('./core/recipe-index');

const SWORD = 0x100;
const RING = 0x101;
const BREAD = 0x102;
const HIDDEN = 0x900;
const FORGE = 0x901;
const OVEN = 0x902;
const ANN = 0xff000014;
let w;

const index = {
  get: async () => ({ entries: [
    { id: SWORD, type: 'WEAP', name: 'Steel Sword', editorId: 'SteelSword', plugin: 'A.esp' },
    { id: RING, type: 'ARMO', name: 'Plain Ring', editorId: 'Ring', plugin: 'A.esp' },
    { id: BREAD, type: 'ALCH', name: 'Bread', editorId: 'Bread', plugin: 'A.esp' },
    { id: 0x106, type: 'ALCH', name: 'Flin', editorId: 'Flin', plugin: 'A.esp' },
    { id: 0x105, type: 'BOOK', name: 'Research Notes', editorId: 'Notes', plugin: 'A.esp' },
    { id: 0x103, type: 'NPC_', name: 'Wolf', editorId: 'Wolf', plugin: 'A.esp' },
    { id: 0x104, type: 'MISC', name: null, editorId: 'Unnamed', plugin: 'A.esp' }
  ] })
};

beforeEach(async () => {
  rules._resetForTest();
  gearTiers.setTable({ '100:a.esp': { skill: 'one_handed', tier: 1 } });
  w = { levels: {}, props: new Map(), rows: [], sql: [], said: [], rechecked: [], failSave: false };
  w.deps = rules.configure({
    mp: () => ({
      getDescFromId: (id) => `${id.toString(16)}:A.esp`,
      getIdFromDesc: (d) => parseInt(d, 16),
      get: (a, k) => w.props.get(`${a}:${k}`),
      set: (a, k, v) => w.props.set(`${a}:${k}`, v)
    }),
    db: () => ({
      query: async (sql, params) => {
        if (w.failSave && !/^SELECT/.test(sql)) throw new Error('down');
        w.sql.push([sql.trim().split(' ')[0], params]);
        return /^SELECT/.test(sql) ? w.rows : [];
      }
    }),
    commands: () => ({ getActiveCharacterData: () => ({ characterId: 7 }), listActiveActorIds: () => [ANN], sendNotification: (a, t) => w.said.push(t) }),
    skillLevel: async (_c, code) => w.levels[code] || 0,
    recheckGear: (a) => w.rechecked.push(a),
    buildRecipes: async () => ({
      hiddenKeyword: HIDDEN,
      benches: new Map([[FORGE, 'CraftingSmithingForge'], [OVEN, 'BYOHCraftingOven'], [0x903, 'MAG_TableScrollEnchanter']]),
      byItem: new Map([
        [0x105, [{ id: 0x202, bench: 0x903, skill: null, tier: null, copy: null }]],
        [SWORD, [{ id: 0x200, bench: FORGE, skill: 'metal_worker', tier: 1, copy: 0x300 }]],
        [BREAD, [{ id: 0x201, bench: OVEN, skill: 'innkeeper', tier: null, copy: null }]]
      ])
    }),
    logger: { log: () => {}, error: () => {} }
  });
  await rules.load();
});

const sent = () => w.props.get(`${ANN}:${rules.PROPERTY}`);
const settle = () => new Promise((r) => setTimeout(r, 5));
const set = (baseId, side, skill, tier) => rules.change(index, { baseId, side, skill, tier }, 1);

test('nothing changed: nothing is sent and crafts pass', async () => {
  await rules.tick();
  assert.equal(sent(), undefined);
  assert.equal(rules.useRule('100:A.esp'), undefined);
  assert.equal(rules.allowsCraft(ANN, SWORD), true);
});

test('a looser recipe goes on the bench through its copy, live', async () => {
  await rules.tick();
  const r = await set(SWORD, 'make', 'carpenter', 0);
  assert.equal(r.message, 'Making Steel Sword now takes Novice Carpentry.');
  await settle();
  assert.deepEqual(sent().recipes, [[0x200, HIDDEN], [0x300, FORGE]]);
  assert.equal(rules.allowsCraft(ANN, SWORD), true);
  assert.equal(rules.makeSkill(SWORD), 'carpenter');
});

test('a stricter one is hidden and refused until the skill is there', async () => {
  await set(SWORD, 'make', 'metal_worker', 3);
  await set(BREAD, 'make', 'innkeeper', 2);
  await settle();
  assert.deepEqual(sent().recipes, [[0x200, HIDDEN], [0x300, HIDDEN], [0x201, HIDDEN]]);
  assert.equal(rules.allowsCraft(ANN, SWORD), false);
  rules.refuseCraft(ANN, SWORD);
  assert.match(w.said[0], /Expert Metalworking/);
  w.levels.metal_worker = 100;
  rules.recheck(ANN);
  await rules.tick();
  assert.deepEqual(sent().recipes.slice(0, 2), [[0x200, HIDDEN], [0x300, FORGE]]);
  assert.equal(rules.allowsCraft(ANN, SWORD), true);
});

test('back to the default clears the row and the list, also when only the character remembers it', async () => {
  await set(SWORD, 'make', 'none');
  await settle();
  assert.equal(sent().recipes.length, 2);
  await set(SWORD, 'make', null);
  await settle();
  assert.deepEqual(sent().recipes, []);
  assert.equal(w.sql.at(-1)[0], 'DELETE');
  w.props.set(`${ANN}:${rules.PROPERTY}`, { recipes: [[1, 2]] });
  rules.recheck(ANN);
  await rules.tick();
  assert.deepEqual(sent().recipes, []);
});

test('use rules: changed, anyone, and picking the default is no change', async () => {
  await set(SWORD, 'use', 'two_handed', 4);
  assert.deepEqual(rules.useRule('0x100:a.esp'), { skill: 'two_handed', tier: 4 });
  assert.deepEqual(rules.useView(), { [SWORD]: [4, 'two_handed', 'Master', 'Two-Handed'] });
  assert.deepEqual(w.rechecked, [ANN]);
  await set(SWORD, 'use', 'none');
  assert.equal(rules.useRule('100:a.esp'), null);
  await set(SWORD, 'use', 'one_handed', 1);
  assert.equal(rules.useRule('100:a.esp'), undefined);
});

test('changes that make no sense are refused', async () => {
  assert.equal((await set(BREAD, 'use', 'archery', 1)).ok, false);
  assert.equal((await set(RING, 'make', 'carpenter', 1)).ok, false);
  assert.equal((await set(SWORD, 'make', 'stealth', 1)).ok, false);
  assert.equal((await set(SWORD, 'make', 'carpenter', 9)).ok, false);
  assert.equal((await set(0x999, 'use', 'archery', 1)).ok, false);
  assert.equal((await set(SWORD, 'both', 'carpenter', 1)).ok, false);
});

test('a change that cannot be saved is not applied', async () => {
  w.failSave = true;
  assert.equal((await set(SWORD, 'use', 'archery', 1)).ok, false);
  assert.equal(rules.useRule('100:a.esp'), undefined);
});

test('stored rules come back after a restart, broken rows are skipped', async () => {
  w.rows = [{ item_desc: '100:a.esp', use_skill: 'archery', use_tier: 2, make_skill: null, make_tier: null }, { item_desc: '101:a.esp', use_skill: 'cheese', use_tier: 1 }];
  assert.equal(await rules.load(), 1);
  assert.deepEqual(rules.useRule('100:a.esp'), { skill: 'archery', tier: 2 });
});

test('the list: every item with both sides, and the filters', async () => {
  const names = async (q) => (await rules.searchPage(index, q)).results.map((r) => r.name);
  // Without a name only what a bench makes: no ring without a recipe, no notes from the scroll table.
  assert.deepEqual(await names({}), ['Bread', 'Steel Sword']);
  assert.deepEqual(await names({ query: 'ring' }), ['Plain Ring'], 'anything nothing makes can be given a recipe');
  assert.deepEqual(await names({ query: 'flin' }), ['Flin'], 'a drink nothing makes can be given a recipe');
  assert.deepEqual(await names({ query: '0x101' }), ['Plain Ring']);
  assert.deepEqual(await names({ query: 'sword steel' }), ['Steel Sword']);
  assert.deepEqual(await names({ show: 'make' }), ['Bread', 'Steel Sword']);
  assert.deepEqual(await names({ show: 'use' }), ['Steel Sword']);
  assert.deepEqual(await names({ skill: 'metal_worker', tier: 1 }), ['Steel Sword']);
  assert.deepEqual(await names({ show: 'changed' }), []);
  await set(RING, 'use', 'light_armor', 2);
  assert.deepEqual(await names({ show: 'changed' }), ['Plain Ring']);
  const row = (await rules.searchPage(index, { query: '0x100' })).results[0];
  assert.deepEqual([row.defaultUse, row.defaultMake.skill, row.defaultMake.tier], [{ skill: 'one_handed', tier: 1 }, 'metal_worker', 1]);
});

test('the game side moves recipes, and puts back the ones no longer listed', () => {
  const benches = new Map([[0x200, FORGE], [0x300, HIDDEN]]);
  const form = (id) => ({ id, getFormID: () => id });
  const sp = {
    storage: {},
    Game: { getFormEx: form },
    Keyword: { from: (f) => f },
    ConstructibleObject: { from: (f) => (benches.has(f.id) ? { getWorkbenchKeyword: () => form(benches.get(f.id)), setWorkbenchKeyword: (k) => benches.set(f.id, k.id) } : null) }
  };
  const run = new Function('ctx', rules.UPDATE_OWNER_SNIPPET);
  const state = {};
  run({ sp, state, value: { sentAt: 1, recipes: [[0x200, HIDDEN], [0x300, FORGE], [0x777, FORGE]] } });
  assert.deepEqual([...benches.values()], [HIDDEN, FORGE]);
  run({ sp, state: {}, value: { sentAt: 2, recipes: [[0x200, HIDDEN], [0x300, HIDDEN]] } });
  assert.deepEqual([...benches.values()], [HIDDEN, HIDDEN]);
  run({ sp, state, value: { sentAt: 3, recipes: [] } });
  assert.deepEqual([...benches.values()], [FORGE, HIDDEN]);
});

test('recipes are linked to their tier and copy; tempering is left out', () => {
  const kw = (id, editorId) => [id, { type: 'KYWD', id, editorId }];
  const recs = new Map([
    kw(1, 'CraftingSmithingForge'), kw(2, 'CraftingSmithingArmorTable'), kw(3, recipeIndex.HIDDEN_KEYWORD),
    [4, { type: 'PERK', id: 4, editorId: 'OB_Metalworking_Adept' }],
    [10, { type: 'COBJ', id: 10, bench: 1, makes: 50, perks: [4] }],
    [11, { type: 'COBJ', id: 11, bench: 2, makes: 50, perks: [4] }],
    [12, { type: 'COBJ', id: 12, bench: 3, makes: 50, perks: [], copyOf: 10 }]
  ]);
  const r = recipeIndex.link(recs);
  assert.equal(r.hiddenKeyword, 3);
  assert.deepEqual(r.byItem.get(50), [{ id: 10, bench: 1, skill: 'metal_worker', tier: 2, copy: 12, count: 1, inputs: [], limited: false }]);
});

test('F8: only staff who may manage skills see or change the rules, and changes are logged', async () => {
  const { createAdminPanel, PROPERTY } = require('./admin-panel-service');
  let allowed = false;
  const logged = [];
  const props = new Map();
  const panel = createAdminPanel({
    db: {},
    commands: { getActiveCharacterData: () => ({ characterId: 7, accountId: 3 }), sendNotification: () => {} },
    admin: { getRole: () => 'moderator', hasPermission: (_a, p) => p === rules.PERMISSION && allowed, auditLog: async (...a) => logged.push(a) },
    characterNumbers: {}, espm: {}, godMode: {}, borders: {},
    recordIndex: { ...index, status: () => ({ status: 'ready' }) },
    itemRules: rules,
    mpApi: () => ({ set: (_a, k, v) => props.set(k, v) }),
    log: { error: () => {} }
  });
  const channel = (name) => props.get(PROPERTY).channels[name];
  const change = { type: 'admin:rules:set', data: { baseId: SWORD, side: 'use', skill: 'archery', tier: 2 } };
  await panel.handleUiEvent(ANN, change);
  assert.equal(channel('result').ok, false);
  assert.equal(rules.useRule('100:a.esp'), undefined);
  await panel.handleUiEvent(ANN, { type: 'admin:rules:search', data: {} });
  assert.equal(channel('rules'), undefined);

  allowed = true;
  await panel.handleUiEvent(ANN, { type: 'admin:rules:search', data: { query: 'sword' } });
  await panel.handleUiEvent(ANN, change);
  assert.equal(channel('result').ok, true);
  assert.deepEqual(channel('rules').results.map((r) => [r.name, r.use]), [['Steel Sword', { skill: 'archery', tier: 2 }]]);
  assert.match(logged[0][3], /Steel Sword now takes Adept Archery/);
});

test('dragon gear is made at Legendary only', async () => {
  gearTiers.setTable({}, { '100:a.esp': 'dragon' });
  w.levels.metal_worker = 99;
  await rules.tick();
  assert.deepEqual(sent().recipes, [[0x200, HIDDEN]]);
  assert.equal(rules.allowsCraft(ANN, SWORD), false);
  rules.refuseCraft(ANN, SWORD);
  assert.match(w.said[0], /Legendary Metalworking/);
  w.levels.metal_worker = 100;
  rules.recheck(ANN);
  await rules.tick();
  assert.deepEqual(sent().recipes, []);
  assert.equal(rules.allowsCraft(ANN, SWORD), true);
});

test('Daedric recipes stay hidden at Legendary; a staff rule opens them', async () => {
  gearTiers.setTable({}, { '100:a.esp': 'daedric' });
  w.levels.metal_worker = 100;
  await rules.tick();
  assert.deepEqual(sent().recipes, [[0x200, HIDDEN]]);
  assert.equal(rules.allowsCraft(ANN, SWORD), false);
  rules.refuseCraft(ANN, SWORD);
  assert.equal(w.said[0], 'This cannot be made.');
  await set(SWORD, 'make', 'metal_worker', 5);
  await settle();
  assert.deepEqual(sent().recipes, [[0x200, HIDDEN], [0x300, FORGE]]);
  assert.equal(rules.allowsCraft(ANN, SWORD), true);
});

test('ebony: hidden for everyone, never made or improved, whatever staff set', async () => {
  gearTiers.setTable({}, {}, ['100:a.esp', '500:a.esp']);
  w.levels.metal_worker = 100;
  w.rows = [{ item_desc: '100:a.esp', use_skill: null, use_tier: null, make_skill: 'metal_worker', make_tier: 0 }];
  await rules.load();
  rules.configure({ ...w.deps, buildRecipes: async () => ({
    hiddenKeyword: HIDDEN,
    byItem: new Map([
      [SWORD, [{ id: 0x200, bench: FORGE, skill: 'metal_worker', tier: 4, copy: 0x300, inputs: [] }]],
      [RING, [{ id: 0x202, bench: FORGE, skill: 'metal_worker', tier: 2, copy: null, inputs: [{ baseId: 0x500, count: 1 }] }, { id: 0x203, bench: FORGE, skill: 'metal_worker', tier: 2, copy: null, inputs: [] }]]
    ]),
    temper: new Map([[SWORD, { id: 0x204, inputs: [{ baseId: 0x600, count: 1 }] }], [RING, { id: 0x205, inputs: [{ baseId: 0x600, count: 1 }] }]])
  }) });
  await rules.tick();
  assert.deepEqual(sent().recipes, [[0x200, HIDDEN], [0x202, HIDDEN], [0x204, HIDDEN]]);
  assert.equal(rules.allowsCraft(ANN, SWORD), false);
  assert.equal(rules.allowsCraft(ANN, RING), true, 'its other recipe has no ebony');
  rules.refuseCraft(ANN, SWORD);
  assert.equal(w.said[0], 'This cannot be made.');
  assert.equal(await rules.temperOf(SWORD), null);
  assert.ok(await rules.temperOf(RING));
  const r = await rules.change(index, { baseId: SWORD, side: 'make', skill: 'metal_worker', tier: 0 }, 1);
  assert.match(r.message, /out of the game/);
});

test('recipe index leaves out recipes on the hidden keyword', () => {
  const r = recipeIndex.link(new Map([
    [1, { type: 'KYWD', id: 1, editorId: recipeIndex.HIDDEN_KEYWORD }],
    [2, { type: 'KYWD', id: 2, editorId: 'CraftingSmithingForge' }],
    [3, { type: 'COBJ', id: 3, editorId: 'A', makes: 10, bench: 1, perks: [], inputs: [] }],
    [4, { type: 'COBJ', id: 4, editorId: 'B', makes: 11, bench: 2, perks: [], inputs: [] }]
  ]));
  assert.deepEqual([...r.byItem.keys()], [11]);
});

test('a piece kept for ranks: off the bench, and refused, without the rank', async () => {
  let may = false;
  const crafts = require('./core/rank-crafts');
  crafts.setRows([{ item_desc: '100:A.esp', org_id: 'whiterun', rank_key: 'smith' }]);
  Object.assign(w.deps, { canMake: (_c, desc) => may || !/^100:/.test(desc), makersOf: () => 'Smith of Whiterun' });
  w.levels.metal_worker = 99;
  await rules.tick();
  assert.deepEqual(sent().recipes, [[0x200, HIDDEN], [0x300, HIDDEN]]);
  assert.equal(rules.allowsCraft(ANN, SWORD), false);
  rules.refuseCraft(ANN, SWORD);
  assert.match(w.said.join(' '), /Smith of Whiterun/);
  assert.equal(rules.allowsCraft(ANN, BREAD), true);
  may = true;
  rules.recheckAll();
  await rules.tick();
  assert.equal((sent().recipes || []).length, 0);
  assert.equal(rules.allowsCraft(ANN, SWORD), true);
  crafts.setRows([]);
});
