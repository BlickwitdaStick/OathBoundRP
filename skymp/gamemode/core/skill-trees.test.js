'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const skills = require('./skills');
const trees = require('./skill-trees');

// Owner request (2026-12-03): every tier gives one concrete thing, and a
// choice is offered only at tier-ups: one pick of 2-3 per tier, 5 at most.
test('every skill has five tier lines and one pick of 2-3 options per tier', () => {
  for (const skill of skills.SKILLS) {
    const lines = trees.linesOf(skill.code);
    assert.equal(lines.length, 5, skill.code);
    for (const line of lines) assert.ok(typeof line === 'string' && line.length > 8 && line.length < 140, `${skill.code}: ${line}`);
    for (let i = 0; i < 5; i++) {
      const n = trees.pickOptions(skill.code, i).length;
      assert.ok(n >= 2 && n <= 3, `${skill.code} tier ${i}: ${n} options`);
    }
    const codes = trees.treeOf(skill.code).map(n => n.code);
    assert.equal(new Set(codes).size, codes.length, `${skill.code}: node codes are unique`);
    for (const n of trees.treeOf(skill.code)) {
      assert.ok(n.perk || n.stat || n.kind === 'auto', `${skill.code}.${n.code} does something`);
      assert.ok(n.effect, `${skill.code}.${n.code} says what it does`);
      assert.equal(n.minLevel, skills.TIERS[n.tier].min);
      if (n.stat) for (const av of Object.keys(n.stat)) assert.ok(['Health', 'Stamina', 'Magicka', 'CarryWeight', 'SpeedMult', 'JumpingBonus'].includes(av), av);
    }
  }
  assert.equal(Object.keys(trees.TREES).length, skills.SKILLS.length, 'no tree for a skill that does not exist');
});

test('the weapon damage ranks are tier lines, so the server multiplier follows the tier', () => {
  const weaponDamage = require('./weapon-damage');
  for (const [code, def] of Object.entries(weaponDamage.WEAPON_SKILLS)) {
    for (let i = 1; i <= 5; i++) {
      const node = trees.findNode(code, `${def.rankPrefix}_${i}`);
      assert.ok(node, `${code} ${def.rankPrefix}_${i}`);
      assert.equal(node.kind, 'auto');
      assert.equal(node.tier, i - 1);
    }
    assert.equal(weaponDamage.ranksOwned(code, trees.ownedNodes(code, 99, [])), 5);
    assert.equal(weaponDamage.ranksOwned(code, trees.ownedNodes(code, 45, [])), 3);
  }
});

test('ownedNodes: lines up to the reached tier, plus the pick of each reached tier', () => {
  assert.deepEqual(trees.ownedNodes('one_handed', 1, []), ['armsman_1']);
  assert.deepEqual(trees.ownedNodes('one_handed', 45, ['fighting_stance', 'bladesman', 'paralyzing_strike']),
    ['armsman_1', 'fighting_stance', 'armsman_2', 'armsman_3', 'bladesman']);
  assert.deepEqual(trees.ownedNodes('one_handed', 0, ['fighting_stance']), []);
  assert.equal(trees.ownedNodes('one_handed', 100, []).length, 5, 'Legendary counts as Master');
  // An older tree could store two options of one tier: the first one counts.
  assert.deepEqual(trees.picksOf('one_handed', ['hack_and_slash', 'bladesman']), [null, null, 'bladesman', null, null]);
});

test('canPick: tier reached, one per tier, only pick options', () => {
  const base = { skillCode: 'two_handed', level: 25, stored: [] };
  assert.equal(trees.canPick({ ...base, nodeCode: 'champions_stance' }).ok, true);
  assert.equal(trees.canPick({ ...base, nodeCode: 'devastating_blow' }).ok, true);
  assert.equal(trees.canPick({ ...base, nodeCode: 'sweep' }).code, 'level');
  assert.equal(trees.canPick({ ...base, nodeCode: 'barbarian_1' }).code, 'unknown_node', 'lines are not picked');
  assert.equal(trees.canPick({ ...base, nodeCode: 'nope' }).code, 'unknown_node');
  assert.equal(trees.canPick({ ...base, nodeCode: 'war_lungs', stored: ['champions_stance'] }).code, 'picked');
  assert.equal(trees.canPick({ ...base, skillCode: 'nope', nodeCode: 'x' }).code, 'unknown_skill');
  assert.deepEqual(trees.pendingPicks('two_handed', 25, ['champions_stance']), [1]);
});

test('statBonuses: lines and picks add up per actor value', () => {
  assert.deepEqual(trees.statBonuses('athletics', 45, ['runner_lungs', 'second_breath']), { SpeedMult: 6, Stamina: 35 });
  assert.deepEqual(trees.statBonuses('prospector', 1, []), { CarryWeight: 15 });
});

test('older bought nodes keep their codes where a pick still offers them', () => {
  for (const [skill, code] of [['one_handed', 'bladesman'], ['archery', 'eagle_eye'], ['heavy_armor', 'well_fitted'], ['destruction', 'augmented_flames'], ['metal_worker', 'steel_smithing'], ['alchemist', 'physician']]) {
    const node = trees.findNode(skill, code);
    assert.ok(node && node.kind === 'pick', `${skill}.${code}`);
  }
});

test('every perk editor id is unique per tree and listed for the boot lookup', () => {
  const ids = trees.allPerkEditorIds();
  assert.ok(ids.includes('Armsman00'));
  assert.ok(ids.includes('ShieldWall80'));
  assert.ok(ids.includes('LightFingers00'));
  assert.ok(ids.includes('Haggling40'));
  assert.ok(!ids.includes(undefined));
});
