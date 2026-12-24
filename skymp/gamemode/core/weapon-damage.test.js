'use strict';

/**
 * Regression (owner report): "as a master of onehanded I should do a lot more
 * damage, the number I see I am doing is 19 but the sword says 60". SkyMP's
 * server formula uses the weapon's base damage only; these entries in
 * damageMultConditionalFormulaSettings bring the hit up to the tooltip.
 */

const assert = require('assert');
const { test } = require('node:test');
const wd = require('./weapon-damage');
const { merge } = require('../scripts/weapon-damage-settings');

/** Port of SkyMP ConditionsEvaluator::EvaluateConditionsImpl (OR inside a group, AND closes it). */
function evaluate(conditions, fns) {
  let good = false;
  for (let i = 0; i < conditions.length; i++) {
    const c = conditions[i];
    if (!good) {
      const v = fns[c.function](parseInt(c.parameter1, 16));
      const ok = { '==': v === c.value, '!=': v !== c.value, '>': v > c.value, '<': v < c.value, '>=': v >= c.value, '<=': v <= c.value }[c.comparison];
      if (ok) good = true;
    }
    if (c.logicalOperator === 'AND' || i === conditions.length - 1) {
      if (!good) return false;
      good = false;
    }
  }
  return true;
}

/** Product of every entry that holds, as DamageMultConditionalFormula applies them. */
function hitMultiplier({ inventory = new Map(), keywords = [], source = 0x12eb7 }) {
  const fns = {
    GetItemCount: (id) => inventory.get(id) || 0,
    SkympGetDamageSourceHasKeyword: (kw) => (keywords.includes(kw) ? 1 : 0),
    SkympGetIsDamageSource: (id) => (id === source ? 1 : 0)
  };
  let m = 1;
  for (const entry of Object.values(wd.formulaSettings())) {
    if (evaluate(entry.conditions, fns)) m *= entry.physicalDamageMultiplier;
  }
  return m;
}

test('multiplier is the inventory tooltip: base x (1 + skill/200) x (1 + 0.2 x rank)', () => {
  assert.equal(wd.multiplier(0, 0), 1);
  assert.equal(wd.multiplier(100, 5), 3);
  assert.equal(wd.multiplier(80, 5), 1.4 * 2);
  assert.equal(wd.multiplier(150, 9), 3, 'clamped at skill 100 and rank V');
  assert.equal(wd.multiplier(NaN, -1), 1);
  // the reported case: a 20-damage sword reads 60 for a legendary rank-V swordsman
  assert.equal(Math.round(20 * wd.multiplier(100, 5)), 60);
});

test('the token count reproduces every skill/rank combination within half a step', () => {
  for (let skill = 0; skill <= 100; skill++) {
    for (let rank = 0; rank <= 5; rank++) {
      const want = wd.multiplier(skill, rank);
      const got = wd.STEP ** wd.stepsFor(want);
      assert.ok(Math.abs(got / want - 1) <= 0.025, `skill ${skill} rank ${rank}: ${got} vs ${want}`);
    }
  }
  assert.equal(wd.stepsFor(1), 0);
  assert.equal(wd.stepsFor(0.5), 0);
  assert.ok(wd.stepsFor(3) <= wd.MAX_STEPS);
});

test('ranks come from the owned power line only', () => {
  assert.equal(wd.ranksOwned('one_handed', ['armsman_1', 'armsman_2', 'fighting_stance']), 2);
  assert.equal(wd.ranksOwned('two_handed', ['armsman_1', 'barbarian_1']), 1);
  assert.equal(wd.ranksOwned('unarmed', ['fists_of_steel']), 0);
  assert.equal(wd.ranksOwned('nope', ['armsman_1']), 0);
});

test('token counts: owned skills get their steps, every other token goes to 0', () => {
  const counts = wd.tokenCounts({ one_handed: { value: 100, nodes: ['armsman_1', 'armsman_2', 'armsman_3', 'armsman_4', 'armsman_5'] } });
  assert.equal(counts.get(wd.WEAPON_SKILLS.one_handed.token), wd.stepsFor(3));
  assert.equal(counts.get(wd.WEAPON_SKILLS.two_handed.token), 0);
  assert.equal(counts.get(wd.WEAPON_SKILLS.archery.token), 0);
  assert.equal(counts.get(wd.WEAPON_SKILLS.unarmed.token), 0);
  assert.equal(counts.size, Object.keys(wd.WEAPON_SKILLS).length);
  const tokens = Object.values(wd.WEAPON_SKILLS).map(s => s.token);
  assert.equal(new Set(tokens).size, tokens.length, 'one token per skill');
});

test('settings: a hit is multiplied only by the skill of the weapon used', () => {
  const s = wd.WEAPON_SKILLS;
  const inventory = new Map([[s.one_handed.token, 23], [s.two_handed.token, 10], [s.archery.token, 5], [s.unarmed.token, 3]]);
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

  close(hitMultiplier({ inventory, keywords: [wd.KEYWORDS.WeapTypeSword] }), wd.STEP ** 23);
  close(hitMultiplier({ inventory, keywords: [wd.KEYWORDS.WeapTypeDagger] }), wd.STEP ** 23);
  close(hitMultiplier({ inventory, keywords: [wd.KEYWORDS.WeapTypeWarhammer] }), wd.STEP ** 10);
  close(hitMultiplier({ inventory, keywords: [wd.KEYWORDS.WeapTypeBow] }), wd.STEP ** 5);
  close(hitMultiplier({ inventory, source: wd.UNARMED_SOURCE }), wd.STEP ** 3);
  close(hitMultiplier({ inventory, keywords: [0x1e716] }), 1); // a staff: no weapon skill
  close(hitMultiplier({ keywords: [wd.KEYWORDS.WeapTypeSword] }), 1); // NPCs carry no tokens
});

test('settings pass SkyMP\'s own validation (DamageMultConditionalFormulaSettings::FromJson)', () => {
  const entries = Object.fromEntries(Object.entries(wd.formulaSettings()).filter(([k]) => !/_(clumsy|armor)_/.test(k)));
  assert.equal(Object.keys(entries).length, Object.keys(wd.WEAPON_SKILLS).length * wd.MAX_STEPS);
  for (const [key, e] of Object.entries(entries)) {
    assert.ok(key.startsWith(wd.ENTRY_PREFIX));
    assert.equal(e.physicalDamageMultiplier, wd.STEP);
    assert.equal(e.magicDamageMultiplier, undefined, 'spells untouched');
    for (const c of e.conditions) {
      assert.ok(['==', '!=', '>', '<', '>=', '<='].includes(c.comparison));
      assert.ok(['AND', 'OR'].includes(c.logicalOperator));
      assert.match(c.parameter1, /^0x[0-9a-f]+$/);
      assert.notEqual(parseInt(c.parameter1, 16), 0);
      assert.equal(c.runsOn, 'Subject');
      assert.ok(['GetItemCount', 'SkympGetDamageSourceHasKeyword', 'SkympGetIsDamageSource'].includes(c.function));
    }
  }
});

test('settingsInstalled and the merge script keep everything else', () => {
  const settings = { name: 'Oathbound RP', masterKey: 'secret', loadOrder: ['Skyrim.esm'], [wd.SETTINGS_KEY]: { someoneElse: { physicalDamageMultiplier: 2, conditions: [] }, oathbound_old_99: {} } };
  assert.equal(wd.settingsInstalled(settings), false);
  assert.equal(wd.settingsInstalled({}), false);
  const merged = merge(settings);
  assert.equal(wd.settingsInstalled(merged), true);
  assert.equal(merged.masterKey, 'secret');
  assert.deepEqual(merged.loadOrder, ['Skyrim.esm']);
  assert.deepEqual(merged[wd.SETTINGS_KEY].someoneElse, { physicalDamageMultiplier: 2, conditions: [] });
  assert.equal(merged[wd.SETTINGS_KEY].oathbound_old_99, undefined, 'stale OATHBOUND entries dropped');
  assert.deepEqual(merge(merged), merged, 'idempotent');
});

test('settingsInstalled ignores key order, as SkyMP returns the settings sorted', () => {
  const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
  const settings = { [wd.SETTINGS_KEY]: sortKeys(wd.formulaSettings()) };
  assert.equal(wd.settingsInstalled(settings), true);
});
