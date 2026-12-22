'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const skills = require('./skills');
const trees = require('./skill-trees');

// Owner request (2026-12-20): automatic perks every tier, and one pick out of
// three per tier, one per specialization.
test('every skill has five tier lines, automatic perks and a pick of three per tier', () => {
  for (const skill of skills.SKILLS) {
    const lines = trees.linesOf(skill.code);
    assert.equal(lines.length, 5, skill.code);
    for (const line of lines) assert.ok(typeof line === 'string' && line.length > 8 && line.length < 140, `${skill.code}: ${line}`);
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(trees.pickOptions(skill.code, i).map(n => n.path), trees.pathsOf(skill.code).map(p => p.code), `${skill.code} tier ${i}`);
      assert.ok(trees.treeOf(skill.code).some(n => n.kind === 'auto' && n.tier === i), `${skill.code} tier ${i} gives something by itself`);
    }
    const codes = trees.treeOf(skill.code).map(n => n.code);
    assert.equal(new Set(codes).size, codes.length, `${skill.code}: node codes are unique`);
    for (const n of trees.treeOf(skill.code)) {
      assert.ok(n.perk || n.stat || n.bonus || n.kind === 'auto', `${skill.code}.${n.code} does something`);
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
  assert.deepEqual(trees.ownedNodes('one_handed', 1, []), ['armsman_1', 'fighting_stance']);
  assert.deepEqual(trees.ownedNodes('one_handed', 45, ['sword_arm', 'hack_and_slash', 'savage_strike']),
    ['armsman_1', 'fighting_stance', 'sword_arm', 'armsman_2', 'critical_charge', 'hack_and_slash', 'armsman_3']);
  assert.deepEqual(trees.ownedNodes('one_handed', 0, ['fighting_stance']), []);
  assert.equal(trees.ownedNodes('one_handed', 100, []).length, trees.ownedNodes('one_handed', 99, []).length, 'Legendary counts as Master');
  // An older tree could store two options of one tier: the first one counts.
  assert.deepEqual(trees.picksOf('one_handed', ['hack_and_slash', 'bladesman']), [null, 'bladesman', null, null, null]);
});

test('canPick: tier reached, one per tier, only pick options', () => {
  const base = { skillCode: 'two_handed', level: 25, stored: [] };
  assert.equal(trees.canPick({ ...base, nodeCode: 'war_lungs' }).ok, true);
  assert.equal(trees.canPick({ ...base, nodeCode: 'limbsplitter' }).ok, true);
  assert.equal(trees.canPick({ ...base, nodeCode: 'champions_stance' }).code, 'unknown_node', 'now automatic');
  assert.equal(trees.canPick({ ...base, nodeCode: 'sweep' }).code, 'level');
  assert.equal(trees.canPick({ ...base, nodeCode: 'barbarian_1' }).code, 'unknown_node', 'lines are not picked');
  assert.equal(trees.canPick({ ...base, nodeCode: 'nope' }).code, 'unknown_node');
  assert.equal(trees.canPick({ ...base, nodeCode: 'war_lungs', stored: ['axe_shoulders'] }).code, 'picked');
  assert.equal(trees.canPick({ ...base, skillCode: 'nope', nodeCode: 'x' }).code, 'unknown_skill');
  assert.deepEqual(trees.pendingPicks('two_handed', 25, ['war_lungs']), [1]);
});

test('statBonuses: lines and picks add up per actor value', () => {
  assert.deepEqual(trees.statBonuses('athletics', 45, ['runner_lungs', 'second_breath']), { SpeedMult: 6, Stamina: 35 });
  assert.deepEqual(trees.statBonuses('prospector', 1, []), { CarryWeight: 15 });
});

test('older bought nodes keep their codes where a pick still offers them', () => {
  for (const [skill, code] of [['one_handed', 'bladesman'], ['archery', 'critical_shot'], ['heavy_armor', 'cushioned'], ['destruction', 'augmented_flames'], ['alchemist', 'physician']]) {
    const node = trees.findNode(skill, code);
    assert.ok(node && node.kind === 'pick', `${skill}.${code}`);
  }
});

test('every perk editor id is unique per tree and listed for the boot lookup', () => {
  const ids = trees.allPerkEditorIds();
  assert.ok(ids.includes('Armsman00'));
  assert.ok(ids.includes('ShieldWall80'));
  assert.ok(ids.includes('LightFingers00'));
  assert.ok(!ids.some(id => /^(Haggling|Persuasion|Bribery|Allure|Merchant|Investor|Fence|MasterTrader|DaedricSmithing|DragonArmor)/.test(id)), 'nothing that needs an NPC shop, Daedric or dragon perks');
  assert.ok(!ids.includes(undefined));
});

test('crafts get every material perk by themselves', () => {
  const auto = trees.treeOf('metal_worker').filter(n => n.kind === 'auto').map(n => n.perk).filter(Boolean);
  for (const id of ['SteelSmithing', 'DwarvenSmithing', 'OrcishSmithing', 'AdvancedArmors', 'ArcaneBlacksmith', 'EbonySmithing']) assert.ok(auto.includes(id), id);
  for (const craft of ['metal_worker', 'outfitter', 'carpenter']) {
    for (const n of trees.treeOf(craft)) if (n.kind === 'pick') assert.ok(!/Smithing|Armors/.test(n.perk || ''), `${craft}.${n.code}`);
  }
});

test('bonuses add up over the owned nodes', () => {
  assert.deepEqual(trees.bonuses('innkeeper', 45, []), { 'extra.food': 30, 'extra.drink': 30 });
  assert.deepEqual(trees.bonuses('metal_worker', 45, ['blade_blank', 'sword_school', 'true_edge']), { 'save.weapon': 10, exp: 10 });
});

test('a specialization is counted from the picks of the reached tiers', () => {
  assert.deepEqual(trees.specialization('one_handed', 45, ['sword_arm', 'bladesman', 'axe_reaver', 'bladesman_3']), { swordsman: 2, axeman: 1, maceman: 0 });
  assert.deepEqual(trees.pathsOf('innkeeper').map(p => p.name), ['Cook', 'Brewer', 'Host']);
});
