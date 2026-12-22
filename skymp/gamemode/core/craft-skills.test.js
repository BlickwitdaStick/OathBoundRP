'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const craftSkills = require('./craft-skills');

const u32 = (v) => Uint8Array.from([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
function ctda(fn, param) {
  const d = new Uint8Array(32);
  d[8] = fn & 0xff; d[9] = (fn >> 8) & 0xff;
  d.set(u32(param), 12);
  return { type: 'CTDA', data: d };
}

/** Records as mp.lookupEspmRecordById gives them; local ids map to 0x05xxxxxx. */
function lookupOf(records) {
  return (id) => {
    const rec = records.get(id >>> 0);
    return rec ? { record: rec, toGlobalRecordId: (local) => (0x05000000 | (local & 0xffffff)) >>> 0 } : {};
  };
}

test('a tier perk on the recipe names the skill, whatever the bench', () => {
  const lookup = lookupOf(new Map([
    [0x05000a00, { type: 'COBJ', editorId: 'RecipeArmorLeatherCuirass', fields: [{ type: 'BNAM', data: u32(0x01) }, ctda(74, 0x77), ctda(craftSkills.HAS_PERK, 0x02)] }],
    [0x05000001, { type: 'KYWD', editorId: 'CraftingSmithingForge', fields: [] }],
    [0x05000002, { type: 'PERK', editorId: 'OB_Outfitting_Novice', fields: [] }]
  ]));
  const recipe = craftSkills.readRecipe(0x05000a00, lookup);
  assert.deepEqual(recipe, { editorId: 'RecipeArmorLeatherCuirass', benchEditorId: 'CraftingSmithingForge', perkEditorIds: ['OB_Outfitting_Novice'], inputs: [] });
  assert.equal(craftSkills.skillForRecipe(recipe), 'outfitter');
});

test('without a tier perk the workbench decides', () => {
  const bench = (b) => craftSkills.skillForRecipe({ benchEditorId: b, perkEditorIds: [] });
  assert.equal(bench('CraftingSmithingForge'), 'metal_worker');
  assert.equal(bench('CraftingSmelter'), 'metal_worker');
  assert.equal(bench('CraftingTanningRack'), 'outfitter');
  assert.equal(bench('MCE_CraftingLoom'), 'outfitter');
  assert.equal(bench('OB_CraftingCarpentryBench'), 'carpenter');
  assert.equal(bench('OB_CraftingCharcoalKiln'), 'carpenter');
  assert.equal(bench('CraftingCookpot'), 'innkeeper');
  assert.equal(bench('BrewCrafting'), 'innkeeper');
  assert.equal(bench('BYOHCraftingOven'), 'innkeeper');
  assert.equal(bench('Camping_CampfireCookingShared'), 'innkeeper');
  assert.equal(bench('isGrainMill'), 'farmer');
  assert.equal(bench('DLC2StaffEnchanter'), 'enchanter');
  assert.equal(bench('ModOption_CCF'), null);
  assert.equal(craftSkills.skillForRecipe(null), null);
});

test('tier perks of each craft skill', () => {
  assert.equal(craftSkills.skillFromPerks(['SomePerk', 'OB_Metalworking_Adept']), 'metal_worker');
  assert.equal(craftSkills.skillFromPerks(['OB_Carpentry_Master']), 'carpenter');
  assert.equal(craftSkills.skillFromPerks(['OB_Unknown_Novice']), null);
});

test('not a recipe: nothing read', () => {
  const lookup = lookupOf(new Map([[0x10, { type: 'WEAP', editorId: 'IronDagger', fields: [] }]]));
  assert.equal(craftSkills.readRecipe(0x10, lookup), null);
  assert.equal(craftSkills.readRecipe(0x11, lookup), null);
});
