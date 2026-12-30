const { describe, it } = require('node:test');
const assert = require('node:assert');
const gearTiers = require('./gear-tiers');
const skills = require('./skills');

const tierOf = (item) => gearTiers.classify(item).tier;

describe('gear tiers: classify', () => {
  it('vanilla material keywords', () => {
    assert.equal(tierOf({ keywords: ['ArmorMaterialIron'] }), 'novice');
    assert.equal(tierOf({ keywords: ['ArmorMaterialLeather'] }), 'novice');
    assert.equal(tierOf({ keywords: ['ArmorMaterialSteel'] }), 'apprentice');
    assert.equal(tierOf({ keywords: ['DLC2ArmorMaterialBonemoldHeavy'] }), 'apprentice');
    assert.equal(tierOf({ keywords: ['ArmorMaterialElven'] }), 'adept');
    assert.equal(tierOf({ keywords: ['DLC2ArmorMaterialChitinLight'] }), 'adept');
    assert.equal(tierOf({ keywords: ['WeapMaterialDwarven'] }), 'adept');
    assert.equal(tierOf({ keywords: ['ArmorMaterialOrcish'] }), 'expert');
    assert.equal(tierOf({ keywords: ['ArmorMaterialGlass'] }), 'master');
    assert.equal(tierOf({ keywords: ['WeapMaterialEbony'] }), 'master');
    assert.equal(tierOf({ keywords: ['ArmorMaterialDragonplate'] }), 'legendary');
  });

  it('steel plate is Expert, not Apprentice', () => {
    assert.equal(tierOf({ keywords: ['ArmorMaterialSteelPlate'] }), 'expert');
    assert.equal(tierOf({ name: 'Steel Plate Boots', keywords: ['ArmorMaterialSteel'] }), 'expert');
  });

  it('every guard and Stormcloak/Eastmarch piece is Apprentice', () => {
    assert.equal(tierOf({ name: "Guard of Whiterun's Armor", keywords: ['ArmorMaterialIronBanded'] }), 'apprentice');
    assert.equal(tierOf({ edid: 'ArmorGuardCuirassWhiterun', keywords: ['ArmorMaterialHide'] }), 'apprentice');
    assert.equal(tierOf({ name: 'Eastmarch Officer Armor', keywords: ['ArmorMaterialSteelPlate'] }), 'apprentice');
    assert.equal(tierOf({ name: "Guardian's Longsword", keywords: ['WeapMaterialGlass'] }), 'master');
  });

  it('the original material keyword wins over WACCF additions', () => {
    assert.equal(tierOf({ keywords: ['WeapMaterialDraugr', 'WAF_MaterialNordic'] }), 'novice');
    assert.equal(tierOf({ keywords: ['WAF_MaterialNordic'] }), 'adept');
  });

  it('modded gear without a keyword falls back to its name, then its recipe', () => {
    assert.equal(tierOf({ name: 'Vvardenfell Glass Helmet' }), 'master');
    assert.equal(tierOf({ name: 'Highwayman Mail', ingredients: ['IngotCorundum', 'LeatherStrips'] }), 'apprentice');
    assert.equal(tierOf({ name: 'Mystery Plate', ingredients: ['IngotQuicksilver'] }), 'expert');
    assert.equal(tierOf({ name: 'Mystery Plate' }), null);
  });

  it('Beyond Skyrim and Sentinel materials', () => {
    assert.equal(tierOf({ keywords: ['BSKArmorMaterialBronze'] }), 'novice');
    assert.equal(tierOf({ keywords: ['BSKWeapMaterialBone'] }), 'novice');
    assert.equal(tierOf({ keywords: ['BSKArmorMaterialFur'] }), 'novice');
    assert.equal(tierOf({ keywords: ['CYRArmorMaterialChainmail'] }), 'novice');
    assert.equal(tierOf({ keywords: ['CYRArmorMaterialScalemail'] }), 'apprentice');
    assert.equal(tierOf({ keywords: ['ArmorMaterialLightKhajiitiSteel'] }), 'apprentice');
    assert.equal(tierOf({ keywords: ['TH_MaterialKhajiit'] }), 'apprentice');
    assert.equal(tierOf({ keywords: ['MCE_ArmorMaterialWolf'] }), 'apprentice');
    assert.equal(tierOf({ keywords: ['CYRArmorMaterialSilver'] }), 'adept');
    assert.equal(tierOf({ keywords: ['TH_MaterialThalmor'] }), 'adept');
    assert.equal(tierOf({ keywords: ['TH_MaterialDunmer'] }), 'adept');
    assert.equal(tierOf({ keywords: ['CYRWeapMaterialAyleid'] }), 'expert');
    assert.equal(tierOf({ keywords: ['BSKArmorMaterialImperialMithril'] }), 'expert');
    assert.equal(tierOf({ keywords: ['TH_MaterialGuard'] }), 'apprentice');
    assert.equal(tierOf({ keywords: ['DLC1ArmorMaterialDragonbone'] }), 'legendary');
    assert.equal(tierOf({ keywords: ['DLC2ArmorMaterialBonemoldHeavy'] }), 'apprentice');
    assert.equal(gearTiers.smeltTier('BSKIngotCopper'), 'novice');
    assert.equal(gearTiers.smeltTier('BSKIngotMeteoricIron'), 'expert');
  });

  it('smelting follows the ore', () => {
    assert.equal(gearTiers.smeltTier('IngotIron'), 'novice');
    assert.equal(gearTiers.smeltTier('IngotCorundum'), 'apprentice');
    assert.equal(gearTiers.smeltTier('IngotIMoonstone'), 'adept');
    assert.equal(gearTiers.smeltTier('IngotOrichalcum'), 'expert');
    assert.equal(gearTiers.smeltTier('IngotEbony'), 'master');
    assert.equal(gearTiers.smeltTier('IngotSteel', ['IngotIron', 'OreCorundum']), 'apprentice');
  });
});

describe('gear tiers: perks and use', () => {
  it('a crafter owns every tier perk up to their own', () => {
    assert.deepEqual(gearTiers.tierPerksFor('metal_worker', 0), ['OB_Metalworking_Novice']);
    assert.deepEqual(gearTiers.tierPerksFor('outfitter', 2), ['OB_Outfitting_Novice', 'OB_Outfitting_Apprentice', 'OB_Outfitting_Adept']);
    assert.equal(gearTiers.tierPerksFor('outfitter', 5).length, 5, 'Legendary owns all five');
    assert.deepEqual(gearTiers.tierPerksFor('hunter', 4), []);
    assert.equal(gearTiers.allTierPerks().length, 20);
    assert.deepEqual(gearTiers.tierPerksFor('carpenter', 1), ['OB_Carpentry_Novice', 'OB_Carpentry_Apprentice']);
  });

  it('Iron is for anyone; a Novice stops there; Steel and up need the skill', () => {
    const steel = { skill: 'heavy_armor', tier: 1 };
    const iron = { skill: 'heavy_armor', tier: 0 };
    assert.equal(gearTiers.canUse(iron, () => 10, skills.tierIndex).ok, true);
    const no = gearTiers.canUse(steel, () => 10, skills.tierIndex);
    assert.deepEqual(no, { ok: false, skill: 'heavy_armor', required: 'Apprentice', have: 'Novice' });
    assert.equal(gearTiers.canUse(steel, () => 20, skills.tierIndex).ok, true);
    assert.equal(gearTiers.canUse(iron, () => 0, skills.tierIndex).ok, true, 'skill not chosen: Iron still fits');
    assert.deepEqual(gearTiers.canUse(steel, () => 0, skills.tierIndex), { ok: false, skill: 'heavy_armor', required: 'Apprentice', have: null });
    assert.equal(gearTiers.canUse({ skill: 'heavy_armor', tier: 4 }, () => 100, skills.tierIndex).ok, true);
  });

  it('looks items up by FormDesc, whatever the case or 0x prefix', () => {
    gearTiers.setTable({ '12eb7:Skyrim.esm': { skill: 'one_handed', tier: 0 } });
    assert.deepEqual(gearTiers.lookup('0x12EB7:skyrim.esm'), { skill: 'one_handed', tier: 0 });
    assert.equal(gearTiers.lookup('1:Skyrim.esm'), null);
  });
});

describe('bows', () => {
  it('plain wooden bows are Novice', () => {
    assert.equal(gearTiers.classify({ name: 'Long Bow', edid: 'LongBow' }).tier, 'novice');
    assert.equal(gearTiers.classify({ name: 'Hunting Bow', edid: 'HuntingBow' }).tier, 'novice');
    gearTiers.load();
    assert.deepEqual(gearTiers.lookup('3b562:Skyrim.esm'), { skill: 'archery', tier: 0 });
    assert.deepEqual(gearTiers.lookup('13985:Skyrim.esm'), { skill: 'archery', tier: 0 });
  });
});

describe('gear that is never found', () => {
  const of = (name, keywords = [], edid = '') => gearTiers.rareMaterial({ name, keywords, edid });
  it('dragon, ebony and Daedric gear by name; dragon also by material', () => {
    assert.equal(of('Ebony Sword of Fear'), 'ebony');
    assert.equal(of('Daedric Boots'), 'daedric');
    assert.equal(of('Dragonsteel Katana', ['DLC1WeapMaterialDragonbone']), 'dragon');
    assert.equal(of('Dawnbreaker', ['WeapMaterialDaedric']), null, 'uniques that borrow the keyword');
    assert.equal(of('Bound Sword', ['WeapMaterialDaedric'], 'BoundWeaponSword'), null);
    assert.equal(of('Ebony Ring', ['ArmorJewelry']), null);
    assert.equal(of('Ebony Ingot', [], 'IngotEbony'), 'ebony', 'only gear is asked about');
  });
  it('the shipped list has all three and no material', () => {
    gearTiers.load();
    const of2 = (d) => gearTiers.rareOf(d);
    assert.equal(of2('139b1:Skyrim.esm'), 'ebony');
    assert.equal(of2('139b9:Skyrim.esm'), 'daedric');
    assert.equal(of2('13966:Skyrim.esm'), 'dragon');
    assert.equal(of2('5ad9d:Skyrim.esm'), null, 'an ingot is a material, not gear');
    assert.ok(gearTiers.rareItems().length > 2000);
  });
});

describe('ebony is out of the game', () => {
  const INGOT = '5ad9d:skyrim.esm';
  const withSwitch = (value, fn) => {
    const before = process.env.EBONY_ENABLED;
    process.env.EBONY_ENABLED = value;
    try { fn(); } finally { if (before === undefined) delete process.env.EBONY_ENABLED; else process.env.EBONY_ENABLED = before; }
  };
  it('by name, but not the artifacts and the claw', () => {
    const is = (name, edid) => gearTiers.isEbonyItem({ name, edid });
    for (const [name, edid] of [['Ebony Sword', 'EbonySword'], ['Ebony Ingot', 'IngotEbony'], ['Cyrodilic Ebony Ring', 'BSKRingEbony'], ['Ebony Battle Staff', 'IWEbonyBattleStaff']]) assert.ok(is(name, edid), name);
    for (const [name, edid] of [['Ebony Mail', 'DA02Armor'], ['Ebony Blade', 'DA08EbonyBlade'], ['Nahkriin', 'ArmorDragonPriestMaskEbonyHelmet'], ['Ebony Dragon Claw', 'dunKorvanjundEbonyDragonClaw'], ['Glass Sword', 'GlassSword']]) assert.ok(!is(name, edid), name);
  });
  it('the shipped list has the gear, ore and ingot, also of plugins after Oathbound_Misc.esp', () => {
    gearTiers.load();
    withSwitch('', () => {
      for (const d of [INGOT, '5acdc:Skyrim.esm', '139b1:Skyrim.esm', '13961:Skyrim.esm']) assert.ok(gearTiers.isOut(d), d);
      assert.ok(gearTiers.rareItems().includes(INGOT));
      assert.ok(gearTiers.rareItems().some((d) => d.endsWith(':legionary.esp')));
      assert.ok(!gearTiers.isOut('52794:Skyrim.esm'), 'Ebony Mail');
    });
  });
  it('EBONY_ENABLED=true brings it back', () => withSwitch('true', () => {
    assert.equal(gearTiers.isOut(INGOT), false);
    assert.ok(!gearTiers.rareItems().includes(INGOT));
  }));
});

describe('glass and glacial crystal gear is Master', () => {
  it('in the shipped table', () => {
    gearTiers.load();
    for (const d of ['13939:Skyrim.esm', '139a9:Skyrim.esm', '232f6:Hothtrooper44_ArmorCompilation.esp', '84f4e:Hothtrooper44_ArmorCompilation.esp', '2c3604:Legionary.esp']) assert.equal(gearTiers.lookup(d).tier, 4, d);
  });
  it('and so is the glacial ingot', () => assert.equal(gearTiers.smeltTier('IAMIIngotGlacialCrystal', ['IngotIMoonstone']), 'master'));
});
