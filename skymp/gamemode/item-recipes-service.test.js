'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const rules = require('./item-rules-service');
const recipes = require('./item-recipes-service');
const gearTiers = require('./core/gear-tiers');
const recipeIndex = require('./core/recipe-index');

const [IRON, LEATHER, SWORD, DAGGER, EBONY, GOLD] = [0x10, 0x11, 0x100, 0x101, 0x500, 0xf];
const [HIDDEN, FORGE, OVEN, GRINDSTONE] = [0x900, 0x901, 0x902, 0x903];
const [PLUGIN, COPY] = [0x200, 0x300];
const [ONE_A, ONE_B, TWO_A] = [0x601, 0x602, 0x611];
const ANN = 0xff000014;
const BOB = 0xff000015;
let w;

const item = (id, name, type = 'MISC') => ({ id, type, name, editorId: name.replace(' ', ''), plugin: 'A.esp' });
const index = { get: async () => ({ entries: [item(IRON, 'Iron Ingot'), item(LEATHER, 'Leather'), item(SWORD, 'Steel Sword', 'WEAP'), item(DAGGER, 'Steel Dagger', 'WEAP'), item(EBONY, 'Ebony Ingot'), item(GOLD, 'Gold')] }) };

/** A small `item_recipes` table. */
function table() {
  const cols = ['off', 'item_desc', 'item_count', 'bench_desc', 'ingredients', 'skill', 'tier', 'updated_by'];
  const t = { rows: [], next: 1, down: false };
  t.query = async (sql, p) => {
    if (/item_rules/.test(sql)) return [];
    if (t.down) throw new Error('down');
    if (/^SELECT/.test(sql)) return t.rows.map((r) => ({ ...r }));
    if (/^INSERT/.test(sql)) { t.rows.push({ id: t.next, ...Object.fromEntries(cols.map((c, i) => [c, p[i]])), replaces: p[8] }); return { insertId: t.next++ }; }
    if (/^UPDATE/.test(sql)) { Object.assign(t.rows.find((r) => r.id === p[8]), Object.fromEntries(cols.map((c, i) => [c, p[i]]))); return {}; }
    t.rows = t.rows.filter((r) => r.id !== p[0]);
    return {};
  };
  return t;
}

function boot(db) {
  rules._resetForTest();
  rules.configure({
    mp: () => ({
      getDescFromId: (id) => `${id.toString(16)}:A.esp`,
      getIdFromDesc: (d) => parseInt(d, 16),
      get: (a, k) => w.props.get(`${a}:${k}`),
      set: (a, k, v) => w.props.set(`${a}:${k}`, v)
    }),
    db: () => db,
    commands: () => ({ getActiveCharacterData: (a) => ({ characterId: a - 0xff000000 }), listActiveActorIds: () => [ANN, BOB], sendNotification: (a, t) => w.said.push(t) }),
    skillLevel: async (c, code) => (w.levels[c] || {})[code] || 0,
    recheckGear: () => {},
    crafted: (a, r) => w.crafted.push([a, r.item, r.count, r.skill]),
    buildRecipes: async () => ({
      hiddenKeyword: HIDDEN,
      benches: new Map([[FORGE, 'CraftingSmithingForge'], [OVEN, 'BYOHCraftingOven'], [GRINDSTONE, 'CraftingSmithingSharpeningWheel']]),
      blanks: new Map([[1, [ONE_A, ONE_B]], [2, [TWO_A]]]),
      byItem: new Map([[SWORD, [{ id: PLUGIN, bench: FORGE, skill: 'metal_worker', tier: 1, copy: COPY, count: 1, inputs: [{ baseId: IRON, count: 2 }] }]]])
    }),
    logger: { log: () => {}, error: (...a) => w.errors.push(a.join(' ')) }
  });
  return Promise.all([rules.load(), recipes.load()]).then(() => rules.tick());
}

beforeEach(async () => {
  gearTiers.setTable({}, {}, ['500:a.esp']);
  w = { props: new Map(), said: [], crafted: [], errors: [], levels: { 0x14: { metal_worker: 60 } }, db: table() };
  await boot(w.db);
});

const settle = () => new Promise((r) => setTimeout(r, 5));
const act = async (action, recipe) => { const r = await rules.change(index, { baseId: SWORD, action, recipe }, 3); await settle(); return r; };
const save = (over) => act('recipe:save', { item: DAGGER, count: 1, bench: FORGE, inputs: [[IRON, 1]], skill: 'metal_worker', tier: 2, ...over });
const sent = (a = ANN) => w.props.get(`${a}:${rules.PROPERTY}`) || {};
const bag = (entries) => w.props.set(`${ANN}:inventory`, { entries });
const held = () => w.props.get(`${ANN}:inventory`).entries;
const craft = (result, inputs, benches = [FORGE], a = ANN) => rules.onCraftRequest(a, result, inputs.map(([baseId, count]) => ({ baseId, count })), benches);

test('a new recipe reaches everyone online at once, on the bench only for those with the skill', async () => {
  const r = await save({ count: 3 });
  assert.equal(r.message, '3 Steel Dagger from 1 Iron Ingot at the forge: Adept Metalworking.');
  assert.deepEqual(sent().recipes, [[ONE_A, FORGE]]);
  assert.deepEqual(sent().forms, [[ONE_A, DAGGER, 3, [[IRON, 1]]]]);
  assert.equal(sent(BOB).forms, undefined);
  assert.equal(w.db.rows[0].updated_by, 3);
});

test('crafting it takes the ingredients, gives the result and trains the skill', async () => {
  await save({ count: 3, inputs: [[IRON, 2], [LEATHER, 1]] });
  bag([{ baseId: IRON, count: 5 }, { baseId: LEATHER, count: 1 }, { baseId: DAGGER, count: 1, health: 1.1 }]);
  assert.equal(craft(DAGGER, [[IRON, 2], [LEATHER, 1]]), false);
  assert.deepEqual(held(), [{ baseId: IRON, count: 3 }, { baseId: DAGGER, count: 1, health: 1.1 }, { baseId: DAGGER, count: 3 }]);
  assert.deepEqual(w.crafted, [[ANN, DAGGER, 3, 'metal_worker']]);
});

test('what does not match is not a staff recipe, and is left to the server module', async () => {
  await save({});
  bag([{ baseId: IRON, count: 9 }]);
  assert.equal(craft(DAGGER, [[IRON, 2]]), undefined, 'wrong count');
  assert.equal(craft(SWORD, [[IRON, 1]]), undefined, 'wrong result');
  assert.equal(craft(DAGGER, [[LEATHER, 1]]), undefined, 'wrong ingredient');
  assert.equal(craft(DAGGER, [[IRON, 1]], [OVEN]), undefined, 'wrong bench');
  assert.deepEqual(held(), [{ baseId: IRON, count: 9 }]);
  assert.equal(craft(DAGGER, [[IRON, 1]], null), false, 'a bench the server does not know');
});

test('without the skill or the materials it is refused and nothing moves', async () => {
  await save({});
  w.props.set(`${BOB}:inventory`, { entries: [{ baseId: IRON, count: 1 }] });
  assert.equal(craft(DAGGER, [[IRON, 1]], [FORGE], BOB), false);
  assert.match(w.said.at(-1), /Adept Metalworking/);
  assert.deepEqual(w.props.get(`${BOB}:inventory`).entries, [{ baseId: IRON, count: 1 }]);
  bag([{ baseId: LEATHER, count: 1 }]);
  assert.equal(craft(DAGGER, [[IRON, 1]]), false);
  assert.match(w.said.at(-1), /do not have the materials/);
  assert.deepEqual(held(), [{ baseId: LEATHER, count: 1 }]);
  assert.deepEqual(w.crafted, []);
});

test('a leftover item in the report does not spoil a craft, and does not steal a plugin recipe', async () => {
  await save({ item: SWORD });
  bag([{ baseId: IRON, count: 5 }, { baseId: LEATHER, count: 5 }]);
  assert.equal(craft(SWORD, [[IRON, 1], [LEATHER, 3]]), false);
  assert.deepEqual(held(), [{ baseId: IRON, count: 4 }, { baseId: LEATHER, count: 5 }, { baseId: SWORD, count: 1 }]);
  assert.equal(craft(SWORD, [[IRON, 2]]), undefined);
});

test('worn and special pieces are used up last', async () => {
  await save({ item: SWORD, inputs: [[DAGGER, 1]] });
  bag([{ baseId: DAGGER, count: 1, worn: true }, { baseId: DAGGER, count: 1, health: 1.2 }, { baseId: DAGGER, count: 1 }]);
  craft(SWORD, [[DAGGER, 1]]);
  assert.deepEqual(held(), [{ baseId: DAGGER, count: 1, worn: true }, { baseId: DAGGER, count: 1, health: 1.2 }, { baseId: SWORD, count: 1 }]);
});

test('a changed plugin recipe is hidden with its copy and refused; back to default brings it back', async () => {
  await save({ replaces: PLUGIN, item: SWORD, inputs: [[IRON, 4]] });
  assert.deepEqual(sent().recipes, [[PLUGIN, HIDDEN], [ONE_A, FORGE]]);
  assert.equal(rules.allowsCraft(ANN, SWORD, PLUGIN), false);
  rules.refuseCraft(ANN, SWORD, PLUGIN);
  assert.match(w.said.at(-1), /not made that way/);
  const row = (await rules.searchPage(index, { query: 'sword' })).results[0];
  assert.deepEqual(row.recipes.map((r) => [r.state, r.replaces, r.inputs]), [['changed', PLUGIN, [[IRON, 4, 'Iron Ingot']]]]);

  assert.equal((await act('recipe:reset', { id: row.recipes[0].id })).ok, true);
  assert.deepEqual(sent().recipes, []);
  assert.equal(rules.allowsCraft(ANN, SWORD, PLUGIN), true);
  assert.deepEqual(w.db.rows, []);
});

test('changing it twice keeps one row and one blank, also with another number of ingredients', async () => {
  await save({ replaces: PLUGIN, item: SWORD });
  await save({ replaces: PLUGIN, item: SWORD, inputs: [[IRON, 1], [LEATHER, 1]] });
  assert.equal(w.db.rows.length, 1);
  assert.deepEqual(sent().forms, [[TWO_A, SWORD, 1, [[IRON, 1], [LEATHER, 1]]]]);
  const id = w.db.rows[0].id;
  await save({ id, item: SWORD, inputs: [[IRON, 7]] });
  assert.equal(w.db.rows.length, 1);
  assert.deepEqual(sent().forms, [[ONE_A, SWORD, 1, [[IRON, 7]]]]);
});

test('a plugin recipe can be taken out, and a new one deleted', async () => {
  await act('recipe:off', { replaces: PLUGIN });
  assert.deepEqual(sent().recipes, [[PLUGIN, HIDDEN]]);
  assert.equal(rules.allowsCraft(ANN, SWORD, PLUGIN), false);
  await save({});
  await act('recipe:off', { id: 2 });
  assert.deepEqual(w.db.rows.map((r) => [r.replaces, r.off]), [['200:A.esp', 1]]);
  assert.equal(sent().forms, undefined);
});

test('recipes are there again after a restart', async () => {
  await save({ replaces: PLUGIN, item: SWORD, inputs: [[IRON, 4]] });
  await save({ inputs: [[IRON, 1], [LEATHER, 2]] });
  const before = sent();
  await boot(w.db);
  assert.deepEqual(sent().recipes, before.recipes);
  assert.deepEqual(sent().forms, before.forms);
  bag([{ baseId: IRON, count: 4 }]);
  assert.equal(craft(SWORD, [[IRON, 4]]), false);
  assert.deepEqual(held(), [{ baseId: SWORD, count: 1 }]);
});

test('a row with something no longer in the plugins is left out, the rest still work', async () => {
  await save({});
  w.db.rows.push({ ...w.db.rows[0], id: 9, ingredients: '[["0:Gone.esp",1]]' }, { ...w.db.rows[0], id: 10, ingredients: 'no' });
  await boot(w.db);
  assert.equal(recipes.size(), 1);
  assert.equal(w.errors.length, 2);
});

test('recipes that make no sense are refused', async () => {
  for (const [over, why] of [
    [{ item: 0x999 }, /what it makes/], [{ count: 0 }, /1 to 999/], [{ count: 1.5 }, /1 to 999/], [{ bench: 0x999 }, /bench/], [{ bench: GRINDSTONE }, /bench/],
    [{ inputs: [] }, /at least one/], [{ inputs: [[IRON, -1]] }, /1 to 999/], [{ inputs: [[0x999, 1]] }, /not in the loaded/],
    [{ inputs: [[IRON, 1], [IRON, 2]] }, /twice/], [{ inputs: [[DAGGER, 1]] }, /own ingredient/], [{ inputs: [[IRON, 1], [LEATHER, 1], [SWORD, 1]] }, /at most 2/],
    [{ item: GOLD }, /Gold/], [{ inputs: [[GOLD, 5]] }, /Gold/], [{ inputs: [[EBONY, 1]] }, /Ebony/], [{ skill: 'stealth' }, /skill/], [{ tier: 9 }, /tier/],
    [{ item: SWORD, inputs: [[IRON, 2]] }, /already made/], [{ id: 77 }, /gone/], [{ replaces: 0x777 }, /not in the loaded/]
  ]) {
    const r = await save(over);
    assert.equal(r.ok, false, JSON.stringify(over));
    assert.match(r.message, why);
  }
  assert.deepEqual(w.db.rows, []);
});

test('when the blanks run out staff are told, and when saving fails nothing changes', async () => {
  await save({ inputs: [[IRON, 1]] });
  await save({ inputs: [[IRON, 2]] });
  assert.match((await save({ inputs: [[IRON, 3]] })).message, /No room/);
  w.db.down = true;
  assert.equal((await save({ id: 1, inputs: [[IRON, 5]] })).ok, false);
  assert.deepEqual(sent().forms.map((f) => f[3]), [[[IRON, 1]], [[IRON, 2]]]);
});

test('two staff saving at the same time get a blank each', async () => {
  await Promise.all([save({ inputs: [[IRON, 1]] }), save({ inputs: [[IRON, 2]] })]);
  assert.deepEqual(sent().recipes.map(([id]) => id), [ONE_A, ONE_B]);
});

test('who can make the item covers its staff recipes too', async () => {
  await save({ item: SWORD });
  await rules.change(index, { baseId: SWORD, side: 'make', skill: 'carpenter', tier: 0 }, 1);
  assert.deepEqual(w.db.rows.map((r) => [r.skill, r.tier]), [['carpenter', 0]]);
});

test('the tab: recipes of an item, the pick list and the filters', async () => {
  await save({});
  const s = await rules.snapshot(index, { query: 'dagger', pick: 'iron' });
  assert.deepEqual(s.results[0].recipes.map((r) => [r.state, r.benchName, r.count, r.skill, r.tier]), [['new', 'Forge', 1, 'metal_worker', 2]]);
  assert.deepEqual(s.results[0].made, { skill: 'metal_worker', tier: 2, off: false, mixed: false });
  assert.deepEqual(s.pick.results.map((e) => e.name), ['Iron Ingot']);
  assert.deepEqual([s.recipesReady, s.maxInputs, s.benches], [true, 2, [[FORGE, 'Forge'], [OVEN, 'Oven']]]);
  const names = async (q) => (await rules.searchPage(index, q)).results.map((r) => r.name);
  assert.deepEqual(await names({ show: 'make' }), ['Steel Dagger', 'Steel Sword']);
  assert.deepEqual(await names({ query: 'steel sword' }), ['Steel Sword']);
  assert.deepEqual((await names({ query: 'steel s' })).slice(0, 1), ['Steel Sword'], 'the closest name first');
  assert.deepEqual(await names({ query: 'leather' }), ['Leather'], 'found by name, to give it a recipe');
  assert.deepEqual(await names({ show: 'changed' }), ['Steel Dagger']);
  assert.deepEqual(await names({ skill: 'metal_worker', tier: 2 }), ['Steel Dagger']);
});

test('the game side fills in a blank, and leaves it hidden when something is missing', async () => {
  const cobj = (n) => ({ bench: HIDDEN, inputs: Array.from({ length: n }, () => [0, 0]) });
  const forms = new Map([[ONE_A, cobj(1)], [TWO_A, cobj(2)]]);
  const known = new Set([IRON, LEATHER, DAGGER, FORGE, HIDDEN, ONE_A, TWO_A]);
  const form = (id) => (known.has(id) ? { id, getFormID: () => id } : null);
  const sp = {
    storage: {}, Game: { getFormEx: form }, Keyword: { from: (f) => f },
    ConstructibleObject: { from: (f) => { const c = f && forms.get(f.id); return c ? {
      getWorkbenchKeyword: () => form(c.bench), setWorkbenchKeyword: (k) => { c.bench = k.id; }, getNumIngredients: () => c.inputs.length,
      setResult: (r) => { c.makes = r.id; }, setResultQuantity: (n) => { c.count = n; },
      setNthIngredient: (x, n) => { c.inputs[n][0] = x.id; }, setNthIngredientQuantity: (q, n) => { c.inputs[n][1] = q; }
    } : null; } }
  };
  const run = (value) => new Function('ctx', rules.UPDATE_OWNER_SNIPPET)({ sp, state: {}, value });
  await save({ count: 2, inputs: [[IRON, 1], [LEATHER, 3]] });
  run(sent());
  assert.deepEqual(forms.get(TWO_A), { bench: FORGE, makes: DAGGER, count: 2, inputs: [[IRON, 1], [LEATHER, 3]] });
  run({ sentAt: 1, recipes: [[ONE_A, FORGE]], forms: [[ONE_A, 0x777, 1, [[IRON, 1]]]] });
  assert.equal(forms.get(ONE_A).bench, HIDDEN);
  assert.equal(forms.get(TWO_A).bench, HIDDEN, 'no longer listed');
});

test('the plugin reader finds the blanks, the benches and what limits a recipe', () => {
  const r = recipeIndex.link(new Map([
    [1, { type: 'KYWD', id: 1, editorId: recipeIndex.HIDDEN_KEYWORD }],
    [2, { type: 'KYWD', id: 2, editorId: 'CraftingSmithingForge' }],
    [3, { type: 'PERK', id: 3, editorId: 'OB_Rank_Guard' }],
    [5, { type: 'COBJ', id: 5, editorId: 'OBBlank_2_1', makes: 10, bench: 1, perks: [], inputs: [] }],
    [4, { type: 'COBJ', id: 4, editorId: 'OBBlank_2_0', makes: 10, bench: 1, perks: [], inputs: [] }],
    [6, { type: 'COBJ', id: 6, editorId: 'A', makes: 11, bench: 2, perks: [3], inputs: [], count: 24 }]
  ]));
  assert.deepEqual([...r.blanks], [[2, [4, 5]]]);
  assert.deepEqual([...r.benches], [[2, 'CraftingSmithingForge']]);
  assert.deepEqual([r.byItem.get(11)[0].count, r.byItem.get(11)[0].limited], [24, true]);
  assert.equal(r.byItem.has(10), false);
});
