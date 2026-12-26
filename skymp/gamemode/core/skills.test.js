'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const skills = require('./skills');

test('tiers: boundaries match the owner spec', () => {
  const at = (l) => skills.tierOf(l).name;
  assert.equal(at(1), 'Novice');
  assert.equal(at(19), 'Novice');
  assert.equal(at(20), 'Apprentice');
  assert.equal(at(39), 'Apprentice');
  assert.equal(at(40), 'Adept');
  assert.equal(at(59), 'Adept');
  assert.equal(at(60), 'Expert');
  assert.equal(at(79), 'Expert');
  assert.equal(at(80), 'Master');
  assert.equal(at(99), 'Master');
  assert.equal(at(100), 'Legendary');
});

// Owner request (2026-12-03): Apprentice within the first few sessions,
// Master still a long goal, and no character loses a level to the change.
test('EXP curve: gentle below 40, 99 + level² from 40, never dearer than the old curve', () => {
  const old = (l) => 99 + l * l;
  for (let l = 1; l < 99; l++) assert.ok(skills.expToNext(l) <= old(l), `level ${l}`);
  for (let l = 40; l < 99; l++) assert.equal(skills.expToNext(l), old(l));
  assert.equal(skills.expToNext(99), 0, 'no earned level past 99');
  assert.equal(skills.expForLevel(1), 0);
  for (let l = 2; l <= 99; l++) {
    assert.equal(skills.expForLevel(l), skills.expForLevel(l - 1) + skills.expToNext(l - 1));
    if (l < 99) assert.ok(skills.expToNext(l) >= skills.expToNext(l - 1), 'each level costs at least the one before');
  }
  // Apprentice: under 1,700 EXP (about 400 hits), was 4,351.
  assert.ok(skills.expForLevel(20) < 1700);
  // Master: still more than 160,000 EXP.
  assert.ok(skills.expForLevel(80) > 160000);
  // Stored EXP never reads as a lower level than before.
  const oldFor = (l) => { const n = l - 1; return 99 * n + (n * (n + 1) * (2 * n + 1)) / 6; };
  for (let l = 1; l <= 99; l++) assert.ok(skills.levelFromExp(oldFor(l)) >= l, `old level ${l}`);
});

test('levelFromExp: inverse of expForLevel and capped at 99', () => {
  for (const l of [1, 2, 19, 20, 59, 80, 99]) {
    assert.equal(skills.levelFromExp(skills.expForLevel(l)), l);
    if (l > 1) assert.equal(skills.levelFromExp(skills.expForLevel(l) - 1), l - 1);
  }
  assert.equal(skills.levelFromExp(1e12), 99, 'EXP never reaches Legendary');
  assert.equal(skills.levelFromExp(1e12, 59), 59);
  assert.equal(skills.levelFromExp(-5), 1);
});

test('addExp: mastered caps at 99, others at 59, legendary stays 100', () => {
  const primary = skills.addExp({ exp: 0, slot: 'primary' }, 1e9);
  assert.equal(primary.levelAfter, 99);
  assert.equal(primary.exp, skills.expForLevel(99));
  assert.equal(primary.capped, true);

  const secondary = skills.addExp({ exp: 0, slot: 'secondary' }, 1e9);
  assert.equal(secondary.levelAfter, 59);
  assert.equal(secondary.tierAfter, 'Adept');

  const legendary = skills.addExp({ exp: 5, slot: 'primary', legendary: true }, 100);
  assert.equal(legendary.levelAfter, 100);
  assert.equal(legendary.exp, 105);

  const tierUp = skills.addExp({ exp: skills.expForLevel(19), slot: 'primary' }, skills.expToNext(19));
  assert.equal(tierUp.tierBefore, 'Novice');
  assert.equal(tierUp.tierAfter, 'Apprentice');

  // A mastery set aside keeps its EXP: it reads 59 and gets the levels back when mastered again.
  const released = { exp: skills.expForLevel(85), slot: 'secondary' };
  const r = skills.addExp(released, 500);
  assert.equal(r.exp, released.exp, 'not lowered to the cap');
  assert.equal(r.levelAfter, 59);
  assert.equal(skills.levelOfRow({ ...released, slot: 'primary' }), 85);
});

test('addExp: soul bonus adds a percentage', () => {
  const r = skills.addExp({ exp: 0, slot: 'primary' }, 100, { bonusPct: 10 });
  assert.equal(r.gained, 110);
});

test('attribute table: every race has both sexes with all eight attributes', () => {
  assert.equal(Object.keys(skills.RACES).length, 10);
  for (const [key, race] of Object.entries(skills.RACES)) {
    for (const sex of ['male', 'female']) {
      for (const a of skills.ATTRIBUTES) {
        assert.ok(Number.isInteger(race[sex][a]), `${key}.${sex}.${a}`);
      }
      assert.equal(race[sex].luck, 50, 'Luck is 50 for everyone in the table');
    }
  }
  assert.deepEqual(skills.baseAttributes('orc', true), {
    agility: 35, endurance: 50, intelligence: 40, luck: 50, personality: 25, speed: 30, strength: 45, willpower: 45
  });
  assert.equal(skills.baseAttributes('nord', false).strength, 50);
  assert.equal(skills.baseAttributes('breton', false).willpower, 50);
});

test('raceKeyFromRaceId: playable and vampire races', () => {
  assert.equal(skills.raceKeyFromRaceId(0x13746), 'nord');
  assert.equal(skills.raceKeyFromRaceId(0x88794), 'nord');
  assert.equal(skills.raceKeyFromRaceId(0x13740), 'argonian');
  assert.equal(skills.raceKeyFromRaceId(0x13745), 'khajiit');
  assert.equal(skills.raceKeyFromRaceId(0xa82b9), 'orc');
  assert.equal(skills.raceKeyFromRaceId(0x12345), null);
});

test('attributeModifier: 50 neutral, full steps of 5 either way', () => {
  assert.equal(skills.attributeModifier(50), 0);
  assert.equal(skills.attributeModifier(54), 0);
  assert.equal(skills.attributeModifier(55), 1);
  assert.equal(skills.attributeModifier(59), 1);
  assert.equal(skills.attributeModifier(60), 2);
  assert.equal(skills.attributeModifier(46), 0);
  assert.equal(skills.attributeModifier(45), -1);
  assert.equal(skills.attributeModifier(41), -1);
  assert.equal(skills.attributeModifier(40), -2);
  assert.equal(skills.attributeModifier(25), -5);
  assert.equal(skills.attributeModifier(100), 10);
});

test('effectiveLevel applies the governing attribute and stays in 1..100', () => {
  const row = { exp: skills.expForLevel(30), slot: 'primary' };
  assert.equal(skills.effectiveLevel('two_handed', row, { strength: 45 }), 29);
  assert.equal(skills.effectiveLevel('two_handed', row, { strength: 55 }), 31);
  assert.equal(skills.effectiveLevel('prospector', { exp: 0, slot: 'primary' }, { strength: 20 }), 1);
  assert.equal(skills.effectiveLevel('illusion', { exp: 0, slot: 'primary', legendary: true }, { personality: 100 }), 100);
});

test('catalog: 10 professions, 6 combat, 3 armor, 3 movement, 7 magic; every skill says what earns EXP', () => {
  const count = (c) => skills.skillsInCategory(c).length;
  assert.deepEqual(skills.CATEGORIES, ['profession', 'combat', 'armor', 'movement', 'magic']);
  assert.equal(count('profession'), 10);
  assert.equal(count('combat'), 6);
  assert.equal(count('armor'), 3);
  assert.equal(count('movement'), 3);
  assert.equal(count('magic'), 7);
  assert.equal(skills.getSkill('block').category, 'combat');
  assert.deepEqual(skills.skillsInCategory('movement').map(s => s.code), ['stealth', 'athletics', 'acrobatics']);
  for (const s of skills.SKILLS) {
    assert.ok(s.earns && s.earns.length > 5, `${s.code} earns`);
    assert.ok(skills.ATTRIBUTES.includes(s.attribute), `${s.code} attribute`);
  }
  const used = new Set(skills.SKILLS.map(s => s.attribute));
  for (const a of skills.ATTRIBUTES) {
    if (a === 'luck') assert.ok(!used.has(a));
    else assert.ok(used.has(a), a);
  }
  assert.equal(skills.getSkill('outfitter').name, 'Outfitting');
  assert.deepEqual(skills.governedSkills('endurance'), ['metal_worker', 'farmer', 'block', 'heavy_armor', 'athletics']);
});

test('findSkill accepts code, name and practitioner', () => {
  assert.equal(skills.findSkill('Prospector').code, 'prospector');
  assert.equal(skills.findSkill('metal worker').code, 'metal_worker');
  assert.equal(skills.findSkill('One-Handed').code, 'one_handed');
  assert.equal(skills.findSkill('outfitting').code, 'outfitter');
  assert.equal(skills.findSkill('nope'), null);
});

test('chosen skills: five of any category, no teacher; magic is never one of them', () => {
  const owned = [{ skill_code: 'prospector', slot: 'primary' }, { skill_code: 'farmer', slot: 'secondary' }];
  assert.equal(skills.canMaster(owned, 'farmer').ok, true, 'a practised skill');
  assert.equal(skills.canMaster(owned, 'stealth').ok, true, 'a skill never practised');
  assert.equal(skills.canMaster(owned, 'prospector').code, 'already_mastered');
  assert.equal(skills.canMaster(owned, 'destruction').code, 'not_choosable');
  assert.equal(skills.canMaster(owned, 'destruction', { magicUnlocked: true }).code, 'not_choosable');
  assert.equal(skills.canMaster(owned, 'destruction').message, skills.MAGIC_NOT_MASTERY_MESSAGE);
  const four = ['prospector', 'archery', 'block', 'one_handed'].map(c => ({ skill_code: c, slot: 'primary' }));
  assert.equal(skills.canMaster(four, 'heavy_armor').ok, true, 'one-handed, block, a profession and an armor fit');
  const five = four.concat([{ skill_code: 'heavy_armor', slot: 'primary' }]);
  assert.equal(skills.canMaster(five, 'stealth').code, 'no_free_slot');
  assert.equal(skills.isActiveRow({ slot: 'primary' }), true);
  assert.equal(skills.isActiveRow({ slot: 'secondary' }), false, 'a skill set aside does not count');
  assert.equal(skills.isActiveRow({ slot: 'secondary', legendary: true }), true, 'staff Legendary');
  assert.equal(skills.isActiveRow(null), false);
  assert.equal(skills.isOpenTo('athletics'), true);
  assert.equal(skills.isOpenTo('illusion'), false);
  assert.equal(skills.capForSlot('primary'), 99);
  assert.equal(skills.capForSlot('secondary'), 59);
  assert.equal(skills.levelOfRow(skills.implicitRow('block')), 1);
});

test('first choice: 1 to 5 different open skills, any category', () => {
  assert.deepEqual(skills.validateMasteryPicks(['hunter', 'archery', 'Stealth']), { ok: true, skills: ['hunter', 'archery', 'stealth'] });
  assert.deepEqual(skills.validateMasteryPicks(['one_handed', 'one_handed']), { ok: true, skills: ['one_handed'] });
  assert.equal(skills.validateMasteryPicks([]).ok, false);
  assert.equal(skills.validateMasteryPicks(['one_handed', 'block', 'hunter', 'light_armor', 'stealth']).ok, true);
  assert.equal(skills.validateMasteryPicks(['one_handed', 'block', 'hunter', 'light_armor', 'stealth', 'archery']).ok, false);
  assert.equal(skills.validateMasteryPicks(['hunter', 'nope']).ok, false);
  assert.equal(skills.validateMasteryPicks(['destruction']).code, 'not_choosable');
  assert.equal(skills.validateMasteryPicks(['destruction'], { magicUnlocked: true }).code, 'not_choosable');
});

test('temple swap cooldown: 1, 3, 7, then 30 days within 30 days', () => {
  const D = skills.DAY_MS;
  assert.deepEqual(skills.swapCooldown([], 0), { ok: true, nextAt: null, waitMs: 0 });
  assert.equal(skills.swapCooldown([0], D - 1).ok, false);
  assert.equal(skills.swapCooldown([0], D).ok, true, 'first change: 1 day');
  assert.equal(skills.swapCooldown([0, D], D + 3 * D - 1).ok, false);
  assert.equal(skills.swapCooldown([0, D], 4 * D).ok, true, 'second within 30 days: 3 days');
  assert.equal(skills.swapCooldown([0, D, 4 * D], 11 * D).ok, true, 'third: 7 days');
  assert.equal(skills.swapCooldown([0, D, 4 * D, 11 * D], 40 * D).ok, false, 'fourth: 30 days');
  assert.equal(skills.swapCooldown([0, D, 4 * D, 11 * D], 41 * D).ok, true);
  assert.equal(skills.swapCooldown([0, 100 * D], 101 * D).ok, true, 'older changes fall out of the window');
});

test('checkSwap: give up one or more, take at most one, end with five at most', () => {
  const six = ['prospector', 'archery', 'heavy_armor', 'stealth', 'athletics', 'one_handed'].map(c => ({ skill_code: c, slot: 'primary' }));
  const three = six.slice(0, 3);
  assert.deepEqual(skills.checkSwap(three, { release: ['archery'], master: 'block' }), { ok: true, release: ['archery'], master: 'block' });
  assert.equal(skills.checkSwap(three, { release: ['archery'] }).ok, true, 'just set one aside');
  assert.equal(skills.checkSwap(three, { release: [] }).code, 'nothing');
  assert.equal(skills.checkSwap(three, { release: ['block'] }).code, 'not_mastered');
  assert.equal(skills.checkSwap(three, { release: ['archery'], master: 'archery' }).code, 'same');
  assert.equal(skills.checkSwap(three, { release: ['archery'], master: 'heavy_armor' }).code, 'already_mastered');
  assert.equal(skills.checkSwap(three, { release: ['archery'], master: 'illusion' }, { magicUnlocked: true }).code, 'not_choosable');
  // Six (set by staff): the first visit must bring them to five.
  assert.equal(skills.checkSwap(six, { release: ['archery'], master: 'block' }).code, 'too_many');
  assert.equal(skills.checkSwap(six, { release: ['archery', 'one_handed'], master: 'block' }).ok, true);
  assert.equal(skills.checkSwap(six, { release: ['one_handed'] }).ok, true);
});

test('magic schools never count as masteries, even a row saved as one', () => {
  const owned = ['prospector', 'archery', 'heavy_armor', 'stealth', 'athletics'].map(c => ({ skill_code: c, slot: 'primary' }))
    .concat([{ skill_code: 'destruction', slot: 'primary' }, { skill_code: 'nature', slot: 'primary' }]);
  assert.deepEqual(skills.masteredCodes(owned), ['prospector', 'archery', 'heavy_armor', 'stealth', 'athletics']);
  assert.equal(skills.isMagicSchool('nature'), true);
  assert.equal(skills.isMagicSchool('shamanism'), false);
  assert.equal(skills.isChoosable('alteration'), false);
});

test('character level: every 5 skill levels gained, capped at 99', () => {
  assert.equal(skills.characterLevel([1, 1, 1]), 1);
  assert.equal(skills.characterLevel([3, 3, 2]), 2);
  assert.equal(skills.characterLevel([21, 1, 1]), 5);
  assert.equal(skills.characterLevel(new Array(10).fill(99)), 99);
});

test('attribute points: 3 per level above 1 plus one per soul tier', () => {
  assert.equal(skills.attributePointsAvailable({ characterLevel: 1 }), 0);
  assert.equal(skills.attributePointsAvailable({ characterLevel: 2 }), 3);
  assert.equal(skills.attributePointsAvailable({ characterLevel: 2, soulLevel: 40 }), 5);
  assert.equal(skills.attributePointsAvailable({ characterLevel: 3, spent: 4 }), 2);
  assert.equal(skills.soulAttributeBonus(100), 5);
  assert.equal(skills.soulExpBonusPct(1), 0);
  assert.equal(skills.soulExpBonusPct(55), 5);
});

test('spendAttributePoints: enforces available points and the cap', () => {
  const base = skills.baseAttributes('nord', false);
  const ok = skills.spendAttributePoints({ base, added: {}, available: 3, spend: { strength: 2, endurance: 1 } });
  assert.equal(ok.ok, true);
  assert.equal(ok.used, 3);
  assert.equal(ok.added.strength, 2);
  assert.equal(skills.spendAttributePoints({ base, added: {}, available: 2, spend: { strength: 3 } }).code, 'not_enough');
  assert.equal(skills.spendAttributePoints({ base, added: { strength: 49 }, available: 5, spend: { strength: 2 } }).code, 'over_cap');
  assert.equal(skills.spendAttributePoints({ base, added: {}, available: 5, spend: { strength: -1 } }).code, 'negative');
  assert.equal(skills.spendAttributePoints({ base, added: {}, available: 5, spend: {} }).code, 'nothing');
});

test('derivedStats: pools start at 100 and every attribute point above 30 raises them', () => {
  const thirty = Object.fromEntries(skills.ATTRIBUTES.map(a => [a, 30]));
  assert.deepEqual(skills.derivedStats(thirty), { Health: 100, Magicka: 100, Stamina: 100, CarryWeight: 220, SpeedMult: 90 });
  const fifty = Object.fromEntries(skills.ATTRIBUTES.map(a => [a, 50]));
  assert.deepEqual(skills.derivedStats(fifty), { Health: 150, Magicka: 160, Stamina: 140, CarryWeight: 300, SpeedMult: 100 });
  const breton = skills.derivedStats(skills.baseAttributes('breton', false));
  assert.ok(breton.Health >= 100);
  assert.ok(breton.Magicka > breton.Health);
});

test('vanillaSkillValues: only chosen skills count, the rest are 0, shared AV takes the higher skill', () => {
  const values = skills.vanillaSkillValues({
    outfitter: { exp: skills.expForLevel(25), slot: 'primary' },
    metal_worker: { exp: skills.expForLevel(40), slot: 'secondary' },
    block: { exp: skills.expForLevel(30), slot: 'primary' },
    stealth: { exp: skills.expForLevel(10), slot: 'primary' }
  }, { agility: 50, endurance: 50 });
  assert.equal(values.Smithing, 25, 'metal working was set aside: only outfitting counts');
  assert.equal(values.Block, 30);
  assert.equal(values.OneHanded, 0, 'not chosen');
  assert.equal(values.Destruction, 0);
  assert.equal(values.Lockpicking, values.Sneak, 'Stealth drives all three');
  assert.equal(values.Pickpocket, 10);
  assert.equal(skills.vanillaSkillValues({ destruction: { exp: 0, slot: 'primary' } }, {}).Destruction, 0, 'closed magic');
  assert.equal(skills.vanillaSkillValues({ destruction: { exp: 0, slot: 'primary' } }, {}, { magicUnlocked: true }).Destruction, 1);
});

test('profession gates: ores and creatures by tier', () => {
  assert.equal(skills.canMine('iron', 1).ok, true);
  assert.equal(skills.canMine('corundum', 19).ok, false);
  assert.equal(skills.canMine('corundum', 20).ok, true);
  assert.equal(skills.canMine('moonstone', 40).ok, true);
  assert.equal(skills.canMine('orichalcum', 59).required, 'Expert');
  assert.equal(skills.canMine('ebony', 79).ok, false);
  assert.equal(skills.canMine('quicksilver', 80).ok, true);
  assert.equal(skills.canMine('malachite', 79).required, 'Master');
  assert.equal(skills.canHarvestCreature('troll', 19).ok, false, 'a novice cannot skin a troll');
  assert.equal(skills.canHarvestCreature('troll', 40).ok, true, 'an adept can');
  assert.equal(skills.canHarvestCreature('deer', 1).ok, true);
});

test('luck bonus: none at or below 50', () => {
  assert.equal(skills.luckBonusChance(50), 0);
  assert.equal(skills.luckBonusChance(30), 0);
  assert.ok(Math.abs(skills.luckBonusChance(60) - 0.02) < 1e-9);
});

test('races outside the table resolve by editor id (A Tale of Two Moons, Lunar Lattice)', () => {
  const espm = require('./espm');
  const original = espm.editorIdOf;
  const ids = { 0xfe000801: 'CathayRahtRace', 0xfe000802: 'LLKOhmesRahtRaceVampire', 0xfe000803: 'DLC2MiraakRace' };
  espm.editorIdOf = (id) => ids[id] || null;
  try {
    assert.equal(skills.raceKeyFromRaceId(0xfe000801), 'khajiit');
    assert.equal(skills.raceKeyFromRaceId(0xfe000802), 'khajiit');
    assert.equal(skills.raceKeyFromRaceId(0xfe000803), null);
    assert.equal(skills.raceKeyFromRaceId(0x13746), 'nord');
  } finally {
    espm.editorIdOf = original;
  }
});

test('Shamanism: never chosen, open only with the Skaal flag, capped by the row the service sets', () => {
  assert.equal(skills.canMaster([], 'shamanism', { magicUnlocked: true }).code, 'not_choosable');
  assert.equal(skills.validateMasteryPicks(['shamanism'], { magicUnlocked: true }).code, 'not_choosable');
  assert.equal(skills.checkSwap([{ skill_code: 'archery', slot: 'primary' }], { release: ['archery'], master: 'shamanism' }).code, 'not_choosable');
  assert.equal(skills.isOpenTo('shamanism', { magicUnlocked: true }), false);
  assert.equal(skills.isOpenTo('shamanism', { shamanism: true }), true);

  const kin = { skill_code: 'shamanism', slot: 'secondary', exp: skills.expForLevel(70), extra: true, capOverride: 39 };
  assert.equal(skills.isActiveRow(kin), true);
  assert.equal(skills.levelOfRow(kin), 39);
  assert.equal(skills.addExp({ ...kin, exp: skills.expForLevel(39) }, 500).gained, 0);
  assert.equal(skills.levelOfRow({ ...kin, capOverride: 99 }), 70, 'EXP kept above the cap counts again for a Shaman');

  const values = skills.vanillaSkillValues({ shamanism: { ...kin, exp: skills.expForLevel(30) }, alteration: { exp: skills.expForLevel(10), slot: 'primary' } }, {}, { magicUnlocked: true });
  assert.equal(values.Alteration, 30, 'the higher of Alteration and Shamanism');
  assert.equal(values.Restoration, 30);
  assert.equal(skills.vanillaSkillValues({ shamanism: { ...kin, extra: false } }, {}).Conjuration, 0);
});

test('magic gives Magicka by the best magic rank, once magic is learned', () => {
  const s = require('./skills');
  assert.equal(s.magickaBonus({ destruction: { slot: 'primary', exp: 0 } }, { magicUnlocked: true }), 50);
  assert.equal(s.magickaBonus({ destruction: { slot: 'primary', legendary: true } }, { magicUnlocked: true }), 400);
  assert.equal(s.magickaBonus({ destruction: { slot: 'primary', legendary: true } }, { magicUnlocked: false }), 0);
  assert.equal(s.magickaBonus({ one_handed: { slot: 'primary', legendary: true } }, { magicUnlocked: true }), 0);
});
