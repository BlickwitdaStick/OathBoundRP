/**
 * core/skill-trees.js — what each tier of a skill gives (domain layer, pure)
 *
 * Every skill has five tiers (Novice, Apprentice, Adept, Expert, Master).
 * Each tier gives:
 *   - a LINE: one concrete thing, shown in F3, granted on reaching the tier
 *     (`auto` nodes, or a gate enforced elsewhere: gear-gate-service.js for
 *     armor and weapons, the OB_ crafting perks of core/gear-tiers.js, the
 *     hit damage of core/weapon-damage.js);
 *   - a PICK: one choice between 2-3 nodes, made in F3 once the tier is
 *     reached. Picks are permanent (staff can reset).
 * A skill that is not mastered stops at Adept, so it gets three tiers.
 *
 * Node kinds:
 *   - `perk`: a vanilla Skyrim.esm PERK by editor id. SkyMP does not save
 *             perks, so the server re-applies owned ones at every login.
 *   - `stat`: actor value bonuses the server sets on the player's client
 *             (Health, Stamina, Magicka, CarryWeight, SpeedMult,
 *             JumpingBonus), added to what attributes give.
 *   - `mark`: no effect of its own; read by server code (the Brawler ranks
 *             feed core/weapon-damage.js).
 *
 * Node codes of the older point-bought trees are kept, so what a character
 * bought maps onto the new picks (see ownedNodes / picksOf).
 */

'use strict';

const { getSkill, TIERS, tierIndex } = require('./skills');
const natureMagic = require('./nature-magic');

/** "Druidcraft, Call Raven and Spirit of the Oak" */
function natureSpells(tierKey) {
  const names = natureMagic.namesOfTier(tierKey);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');
}

const TIER_COUNT = 5;
const TIER_MIN_LEVELS = Object.freeze(TIERS.slice(0, TIER_COUNT).map(t => t.min));

const AV_LABELS = Object.freeze({
  Health: 'health', Stamina: 'stamina', Magicka: 'magicka', CarryWeight: 'carry weight', SpeedMult: '% speed', JumpingBonus: 'jump height'
});

function perk(code, name, editorId, effect) {
  return { code, name, perk: editorId, stat: null, effect };
}
function stat(code, name, av, effect = null) {
  const text = effect || Object.entries(av).map(([k, v]) => (k === 'SpeedMult' ? `+${v}% speed` : `+${v} ${AV_LABELS[k] || k}`)).join(', ') + '.';
  return { code, name, perk: null, stat: Object.freeze({ ...av }), effect: text };
}
function mark(code, name, effect) {
  return { code, name, perk: null, stat: null, effect };
}
function tier(line, auto, picks) {
  return { line, auto: auto || [], picks: picks || [] };
}

/** Five rank perks on the tier boundaries (Armsman00..Armsman80). */
function rankPerks(prefix, name, editorPrefix, effects, suffixes = ['00', '20', '40', '60', '80']) {
  return suffixes.map((suffix, i) => perk(`${prefix}_${i + 1}`, `${name} ${['I', 'II', 'III', 'IV', 'V'][i]}`, `${editorPrefix}${suffix}`, effects[i]));
}

function schoolRanks(school) {
  const S = school[0].toUpperCase() + school.slice(1);
  const steps = [['Novice', 'Novice00'], ['Apprentice', 'Apprentice25'], ['Adept', 'Adept50'], ['Expert', 'Expert75'], ['Master', 'Master100']];
  return steps.map(([label, suffix]) => perk(`${school}_${label.toLowerCase()}`, `${label} ${S}`, `${S}${suffix}`, `${label}-level ${S} spells cost half the magicka.`));
}

/** Materials per tier, from core/gear-tiers.js MATERIAL_RULES. */
const WEAPON_GEAR = ['iron and wooden', 'steel and imperial', 'elven, dwarven, nordic and silver', 'orcish and orichalcum', 'glass, ebony, daedric and dragonbone'];
const pct = (i) => `${20 * (i + 1)}%`;

function weaponTiers(prefix, name, editorPrefix, what, picks) {
  const ranks = rankPerks(prefix, name, editorPrefix, [0, 1, 2, 3, 4].map(i => `Hits with ${what} deal ${pct(i)} more.`));
  return ranks.map((r, i) => tier(`Wield ${WEAPON_GEAR[i]} ${what}. ${r.name}: hits deal ${pct(i)} more.`, [r], picks[i]));
}

function armorTiers(prefix, name, editorPrefix, what, materials, picks) {
  const ranks = rankPerks(prefix, name, editorPrefix, [0, 1, 2, 3, 4].map(i => `${what} gives ${pct(i)} more armor.`));
  return ranks.map((r, i) => tier(`Wear ${materials[i]} ${what.toLowerCase()} (${r.name}).`, [r], picks[i]));
}

/** Crafting tiers: the OB_<Craft>_<Tier> recipe perks the service grants. */
function craftTiers(materials, picks) {
  return [0, 1, 2, 3, 4].map(i => tier(`Craft ${materials[i]}.`, [], picks[i]));
}

/** A line that is a stat step: +amount of one actor value per tier. */
function statTiers(prefix, label, av, amount, picks, flavor) {
  return [0, 1, 2, 3, 4].map(i => {
    const node = stat(`${prefix}_${i + 1}`, `${label} ${['I', 'II', 'III', 'IV', 'V'][i]}`, { [av]: amount });
    return tier(`${flavor}: ${node.effect.replace(/\.$/, '')}.`, [node], picks[i]);
  });
}

const SKILL_TIERS = {
  // ── Combat ───────────────────────────────────────────────────────────────
  one_handed: weaponTiers('armsman', 'Armsman', 'Armsman', 'one-handed weapons', [
    [perk('fighting_stance', 'Fighting Stance', 'FightingStance', 'One-handed power attacks cost 25% less stamina.'), stat('sword_arm', 'Sword Arm', { Stamina: 15 })],
    [perk('critical_charge', 'Critical Charge', 'CriticalCharge', 'A power attack while sprinting.'), perk('savage_strike', 'Savage Strike', 'SavageStrike', 'Standing power attacks can finish a foe.')],
    [perk('bladesman', 'Sword Focus', 'Bladesman30', 'Bladesman: swords land critical hits.'), perk('hack_and_slash', 'Axe Focus', 'HackAndSlash30', 'Hack and Slash: war axes make foes bleed.'), perk('bone_breaker', 'Mace Focus', 'BoneBreaker30', 'Bone Breaker: maces ignore part of the armor.')],
    [perk('paralyzing_strike', 'Paralyzing Strike', 'ParalyzingStrike', 'Backwards power attacks can paralyze.'), stat('duelist', 'Duelist', { Health: 20 })],
    [stat('veteran_blade', 'Veteran', { Health: 30 }), stat('tireless_blade', 'Tireless', { Stamina: 30 })]
  ]),
  two_handed: weaponTiers('barbarian', 'Barbarian', 'Barbarian', 'two-handed weapons', [
    [perk('champions_stance', "Champion's Stance", 'ChampionsStance', 'Two-handed power attacks cost 25% less stamina.'), stat('war_lungs', 'War Lungs', { Stamina: 15 })],
    [perk('great_critical_charge', 'Great Critical Charge', 'GreatCriticalCharge', 'A power attack while sprinting.'), perk('devastating_blow', 'Devastating Blow', 'DevastatingBlow', 'Standing power attacks can finish a foe.')],
    [perk('deep_wounds', 'Greatsword Focus', 'DeepWounds30', 'Deep Wounds: greatswords land critical hits.'), perk('limbsplitter', 'Battleaxe Focus', 'Limbsplitter30', 'Limbsplitter: battleaxes make foes bleed.'), perk('skullcrusher', 'Warhammer Focus', 'Skullcrusher30', 'Skullcrusher: warhammers ignore part of the armor.')],
    [perk('sweep', 'Sweep', 'Sweep', 'Sideways power attacks hit everyone in front of you.'), stat('unshaken', 'Unshaken', { Health: 20 })],
    [perk('warmaster', 'Warmaster', 'Warmaster', 'Backwards power attacks can paralyze.'), stat('giant_strength', 'Giant Strength', { CarryWeight: 40 })]
  ]),
  archery: weaponTiers('overdraw', 'Overdraw', 'Overdraw', 'bows and crossbows', [
    [perk('eagle_eye', 'Eagle Eye', 'EagleEye30', 'Zoom in while aiming.'), perk('critical_shot', 'Critical Shot', 'CriticalShot30', 'Arrows land critical hits.')],
    [perk('power_shot', 'Power Shot', 'PowerShot', 'Arrows can stagger.'), perk('hunters_discipline', "Hunter's Discipline", 'HuntersDiscipline', 'Recover more arrows from bodies.')],
    [perk('ranger', 'Ranger', 'Ranger', 'Move faster with a bow drawn.'), perk('quick_shot', 'Quick Shot', 'QuickShot', 'Draw a bow 30% faster.')],
    [perk('bullseye', 'Bullseye', 'Bullseye', 'Arrows can paralyze.'), stat('keen_eye', 'Keen Eye', { Stamina: 25 })],
    [stat('wayfarer', 'Wayfarer', { SpeedMult: 5 }), stat('hawk_stamina', 'Long Watch', { Stamina: 30 })]
  ]),
  block: [0, 1, 2, 3, 4].map(i => {
    const wall = perk(`shield_wall_${i + 1}`, `Shield Wall ${['I', 'II', 'III', 'IV', 'V'][i]}`, `ShieldWall${['00', '20', '40', '60', '80'][i]}`, 'Blocking holds better.');
    const guard = stat(`guard_${i + 1}`, `Guard ${['I', 'II', 'III', 'IV', 'V'][i]}`, { Stamina: 10 });
    const picks = [
      [perk('power_bash', 'Power Bash', 'PowerBashPerk', 'A power bash with shield or weapon.'), stat('braced', 'Braced', { Health: 15 })],
      [perk('deflect_arrows', 'Deflect Arrows', 'DeflectArrows', 'Arrows that hit your shield do nothing.'), perk('elemental_protection', 'Elemental Protection', 'ElementalProtection', 'Blocking with a shield cuts fire, frost and shock.')],
      [perk('block_runner', 'Block Runner', 'BlockRunner', 'Move faster with a shield raised.'), perk('deadly_bash', 'Deadly Bash', 'DeadlyBash', 'Bashes hit much harder.')],
      [perk('disarming_bash', 'Disarming Bash', 'DisarmingBash', 'Power bashes can disarm.'), perk('shield_charge', 'Shield Charge', 'ShieldCharge', 'Sprinting with a shield raised knocks foes down.')],
      [stat('bulwark', 'Bulwark', { Health: 30 }), stat('unbroken', 'Unbroken', { Stamina: 30 })]
    ][i];
    return tier(`${wall.name} and ${guard.effect.replace(/\.$/, '')}.`, [wall, guard], picks);
  }),
  dual_wielding: [
    tier('+10 stamina for fighting with two blades.', [stat('twin_grip', 'Twin Grip', { Stamina: 10 })], [stat('wiry', 'Wiry', { Health: 10 }), stat('light_step', 'Light Step', { SpeedMult: 3 })]),
    tier('Dual Flurry I: attacks with a blade in each hand are faster.', [perk('dual_flurry_1', 'Dual Flurry I', 'DualFlurry30', 'Dual-wielded attacks are 20% faster.')], [stat('second_wind', 'Second Wind', { Stamina: 15 }), stat('scarred', 'Scarred', { Health: 15 })]),
    tier('+15 stamina.', [stat('twin_grip_2', 'Twin Grip II', { Stamina: 15 })], [stat('dancer', 'Dancer', { SpeedMult: 3 }), stat('hardy', 'Hardy', { Health: 20 })]),
    tier('Dual Flurry II: faster still.', [perk('dual_flurry_2', 'Dual Flurry II', 'DualFlurry50', 'Dual-wielded attacks are 35% faster.')], [perk('dual_savagery', 'Dual Savagery', 'DualSavagery', 'A power attack with both blades.'), stat('whirl', 'Whirl', { Stamina: 25 })]),
    tier('+20 stamina.', [stat('twin_grip_3', 'Twin Grip III', { Stamina: 20 })], [stat('blade_storm', 'Blade Storm', { Stamina: 25 }), stat('survivor', 'Survivor', { Health: 30 })])
  ],
  unarmed: [0, 1, 2, 3, 4].map(i => {
    const rank = mark(`brawler_${i + 1}`, `Brawler ${['I', 'II', 'III', 'IV', 'V'][i]}`, `Punches deal ${pct(i)} more on the server.`);
    const picks = [
      [perk('fists_of_steel', 'Fists of Steel', 'FistsOfSteel', 'Gauntlets add to your punches.'), stat('iron_chin', 'Iron Chin', { Health: 15 })],
      [stat('hardened_knuckles', 'Hardened Knuckles', { Stamina: 15 }), stat('brawler_footwork', "Brawler's Footwork", { SpeedMult: 3 })],
      [stat('haymaker', 'Haymaker', { Stamina: 20 }), stat('thick_skull', 'Thick Skull', { Health: 20 })],
      [stat('pit_fighter', 'Pit Fighter', { Health: 25 }), stat('bare_endurance', 'Bare Endurance', { Stamina: 25 })],
      [stat('unbreakable_jaw', 'Unbreakable', { Health: 30 }), stat('relentless', 'Relentless', { Stamina: 30 })]
    ][i];
    return tier(`${rank.name}: punches deal ${pct(i)} more.`, [rank], picks);
  }),

  // ── Armor ────────────────────────────────────────────────────────────────
  heavy_armor: armorTiers('juggernaut', 'Juggernaut', 'Juggernaut', 'Heavy armor', ['iron', 'steel and imperial', 'dwarven, nordic and silver', 'orcish and steel plate', 'ebony, daedric and dragonplate'], [
    [perk('well_fitted', 'Well Fitted', 'WellFitted', 'A full set of heavy armor gives more armor.'), stat('broad_shoulders', 'Broad Shoulders', { Health: 15 })],
    [perk('cushioned', 'Cushioned', 'Cushioned', 'Half damage from falling in heavy armor.'), stat('pack_bearer', 'Pack Bearer', { CarryWeight: 20 })],
    [perk('tower_of_strength', 'Tower of Strength', 'TowerOfStrength', 'Staggered less in heavy armor.'), perk('conditioning', 'Conditioning', 'Conditioning', 'Heavy armor weighs nothing and does not slow you.')],
    [perk('matching_set_heavy', 'Matching Set', 'MatchingSetHeavy', 'A matched set gives more armor.'), stat('iron_hide', 'Iron Hide', { Health: 25 })],
    [perk('reflect_blows', 'Reflect Blows', 'ReflectBlows', 'Blows can rebound on the attacker.'), stat('fortress', 'Fortress', { Health: 35 })]
  ]),
  light_armor: armorTiers('agile_defender', 'Agile Defender', 'AgileDefender', 'Light armor', ['hide, leather and fur', 'scaled and imperial', 'elven and chitin', 'elven gilded and quicksilver', 'glass and dragonscale'], [
    [perk('custom_fit', 'Custom Fit', 'CustomFit', 'A full set of light armor gives more armor.'), stat('quick_feet', 'Quick Feet', { SpeedMult: 3 })],
    [perk('unhindered', 'Unhindered', 'Unhindered', 'Light armor weighs nothing and does not slow you.'), stat('wind_lungs', 'Long Breath', { Stamina: 15 })],
    [perk('wind_walker', 'Wind Walker', 'WindWalker', 'Stamina comes back faster in light armor.'), perk('matching_set_light', 'Matching Set', 'MatchingSet', 'A matched set gives more armor.')],
    [perk('deft_movement', 'Deft Movement', 'DeftMovement', 'A chance to slip a melee blow.'), stat('lithe', 'Lithe', { Stamina: 25 })],
    [stat('fleet', 'Fleet', { SpeedMult: 5 }), stat('scout', 'Scout', { Health: 25 })]
  ]),
  mage_armor: [
    tier('+10 magicka while you learn to fight in robes.', [stat('robed_mind', 'Robed Mind', { Magicka: 10 })], [stat('scholar', 'Scholar', { Magicka: 15 }), stat('robed_poise', 'Robed Poise', { SpeedMult: 3 })]),
    tier('Mage Armor I: armor spells are stronger in robes.', [perk('mage_armor_1', 'Mage Armor I', 'MageArmor30', 'Armor spells twice as strong without worn armor.')], [perk('magic_resistance_1', 'Magic Resistance I', 'MagicResistance30', 'Resist 10% of magic.'), stat('warded', 'Warded', { Health: 10 })]),
    tier('Mage Armor II.', [perk('mage_armor_2', 'Mage Armor II', 'MageArmor50', 'Armor spells 2.5 times as strong without worn armor.')], [perk('magic_resistance_2', 'Magic Resistance II', 'MagicResistance50', 'Resist 20% of magic.'), stat('deep_well', 'Deep Well', { Magicka: 20 })]),
    tier('Mage Armor III.', [perk('mage_armor_3', 'Mage Armor III', 'MageArmor70', 'Armor spells three times as strong without worn armor.')], [perk('magic_resistance_3', 'Magic Resistance III', 'MagicResistance70', 'Resist 30% of magic.'), stat('hale_mage', 'Hale', { Health: 20 })]),
    tier('+20 magicka.', [stat('robed_mind_2', 'Robed Mind II', { Magicka: 20 })], [stat('archmage_robes', 'Archmage', { Magicka: 30 }), stat('enduring_mage', 'Enduring', { Stamina: 30 })])
  ],

  // ── Movement ─────────────────────────────────────────────────────────────
  stealth: [0, 1, 2, 3, 4].map(i => {
    const rank = perk(`stealth_${i + 1}`, `Stealth ${['I', 'II', 'III', 'IV', 'V'][i]}`, `Stealth${['00', '20', '40', '60', '80'][i]}`, 'Harder to notice while sneaking.');
    const locks = [['novice_locks', 'Novice Locks', 'NoviceLocks00'], ['apprentice_locks', 'Apprentice Locks', 'ApprenticeLocks25'], ['adept_locks', 'Adept Locks', 'AdeptLocks50'], ['expert_locks', 'Expert Locks', 'ExpertLocks75'], ['master_locks', 'Master Locks', 'MasterLocks100']][i];
    const tierName = TIERS[i].name;
    const sneak = [
      perk('muffled_movement', 'Muffled Movement', 'MuffledMovement', 'Make less noise in armor.'),
      perk('light_foot', 'Light Foot', 'LightFoot', 'You do not set off pressure plates.'),
      perk('silent_roll', 'Silent Roll', 'SilentRoll', 'Sprint while sneaking to roll forward.'),
      perk('quick_hands', 'Quick Hands', 'QuickHands', 'Pick locks unnoticed while sneaking.'),
      perk('shadow_warrior', 'Shadow Warrior', 'ShadowWarrior', 'Crouching in a fight can make foes lose you.')
    ][i];
    return tier(`${rank.name}: harder to notice while sneaking.`, [rank], [
      perk(locks[0], locks[1], locks[2], `${tierName} locks are easier to pick.`),
      perk(`light_fingers_${i + 1}`, `Light Fingers ${['I', 'II', 'III', 'IV', 'V'][i]}`, `LightFingers${['00', '20', '40', '60', '80'][i]}`, 'Pickpocketing is more likely to work.'),
      sneak
    ]);
  }),
  athletics: statTiers('stride', 'Stride', 'SpeedMult', 2, [
    [stat('runner_lungs', 'Runner’s Lungs', { Stamina: 15 }), stat('packhorse', 'Packhorse', { CarryWeight: 15 })],
    [stat('second_breath', 'Second Breath', { Stamina: 20 }), stat('tough_legs', 'Tough Legs', { Health: 10 })],
    [stat('marathon', 'Marathon', { Stamina: 25 }), stat('long_haul', 'Long Haul', { CarryWeight: 25 })],
    [stat('swift', 'Swift', { SpeedMult: 3 }), stat('iron_wind', 'Iron Wind', { Stamina: 30 })],
    [stat('courier', 'Courier', { SpeedMult: 4 }), stat('untiring', 'Untiring', { Stamina: 40 })]
  ], 'You run faster'),
  acrobatics: statTiers('spring', 'Spring', 'JumpingBonus', 15, [
    [stat('nimble', 'Nimble', { Stamina: 10 }), stat('quick_start', 'Quick Start', { SpeedMult: 2 })],
    [perk('soft_landing', 'Soft Landing', 'Cushioned', 'Half damage from falling.'), stat('springy', 'Springy', { Stamina: 15 })],
    [stat('tumbler', 'Tumbler', { Health: 15 }), stat('high_leap', 'High Leap', { JumpingBonus: 15 })],
    [stat('catlike', 'Catlike', { SpeedMult: 3 }), stat('limber', 'Limber', { Stamina: 25 })],
    [stat('skywalker', 'Skywalker', { JumpingBonus: 25 }), stat('unhurt', 'Unhurt', { Health: 25 })]
  ], 'You jump higher'),

  // ── Magic ────────────────────────────────────────────────────────────────
  alteration: magicTiers('alteration', [
    [perk('alteration_dual_casting', 'Alteration Dual Casting', 'AlterationDualCasting', 'Cast Alteration with both hands for a stronger spell.'), stat('alt_focus', 'Focus', { Magicka: 10 })],
    [stat('alt_well', 'Deep Well', { Magicka: 15 }), stat('alt_hale', 'Hale', { Health: 10 })],
    [perk('stability', 'Stability', 'Stability', 'Alteration spells last longer.'), stat('alt_well_2', 'Deeper Well', { Magicka: 20 })],
    [perk('atronach', 'Atronach', 'atronach', 'Absorb part of the spells that hit you.'), stat('alt_well_3', 'Wellspring', { Magicka: 25 })],
    [stat('alt_archmage', 'Archmage', { Magicka: 30 }), stat('alt_stone', 'Stoneskin', { Health: 20 })]
  ]),
  restoration: magicTiers('restoration', [
    [perk('restoration_dual_casting', 'Restoration Dual Casting', 'RestorationDualCasting', 'Cast Restoration with both hands for a stronger spell.'), perk('regeneration', 'Regeneration', 'Regeneration', 'Healing spells heal more.')],
    [perk('respite', 'Respite', 'Respite', 'Healing spells also restore stamina.'), perk('recovery_1', 'Recovery I', 'Recovery30', 'Magicka comes back faster.')],
    [perk('recovery_2', 'Recovery II', 'Recovery50', 'Magicka comes back faster still.'), perk('necromage', 'Necromage', 'Necromage', 'Spells work better on you as undead.')],
    [perk('ward_absorb', 'Ward Absorb', 'wardAbsorb', 'Wards recharge your magicka when hit.'), stat('res_well', 'Deep Well', { Magicka: 25 })],
    [perk('avoid_death', 'Avoid Death', 'AvoidDeath', 'Once a day, heal when near death.'), stat('res_archmage', 'Archmage', { Magicka: 30 })]
  ]),
  destruction: magicTiers('destruction', [
    [perk('augmented_flames', 'Fire Focus', 'AugmentedFlames', 'Fire spells are stronger.'), perk('augmented_frost', 'Frost Focus', 'AugmentedFrost', 'Frost spells are stronger.'), perk('augmented_shock', 'Shock Focus', 'AugmentedShock', 'Shock spells are stronger.')],
    [perk('destruction_dual_casting', 'Destruction Dual Casting', 'DestructionDualCasting', 'Cast Destruction with both hands for a stronger spell.'), perk('rune_master', 'Rune Master', 'RuneMaster', 'Runes can be placed much farther away.')],
    [perk('intense_flames', 'Intense Flames', 'IntenseFlames', 'Fire can make foes flee.'), perk('deep_freeze', 'Deep Freeze', 'DeepFreeze', 'Frost can paralyze.'), perk('disintegrate', 'Disintegrate', 'Disintegrate', 'Shock can disintegrate the weak.')],
    [perk('impact', 'Impact', 'Impact', 'Dual-cast Destruction staggers.'), stat('dest_well', 'Deep Well', { Magicka: 25 })],
    [stat('dest_archmage', 'Archmage', { Magicka: 35 }), stat('dest_hale', 'Battle Mage', { Health: 25 })]
  ]),
  illusion: magicTiers('illusion', [
    [perk('illusion_dual_casting', 'Illusion Dual Casting', 'IllusionDualCasting', 'Cast Illusion with both hands for a stronger spell.'), perk('animage', 'Animage', 'Animage', 'Illusion works on stronger animals.')],
    [perk('hypnotic_gaze', 'Hypnotic Gaze', 'HypnoticGaze', 'Calm spells work on stronger people.'), perk('kindred_mage', 'Kindred Mage', 'KindredMage', 'Illusion works on stronger people.')],
    [perk('quiet_casting', 'Quiet Casting', 'QuietCasting', 'Your spells make no sound.'), perk('aspect_of_terror', 'Aspect of Terror', 'AspectOfTerror', 'Fear spells work on stronger people.')],
    [perk('rage', 'Rage', 'Rage', 'Frenzy spells work on stronger people.'), stat('ill_well', 'Deep Well', { Magicka: 25 })],
    [perk('master_of_the_mind', 'Master of the Mind', 'MasterOfTheMind', 'Illusion works on the undead, daedra and automatons.'), stat('ill_archmage', 'Archmage', { Magicka: 30 })]
  ]),
  conjuration: magicTiers('conjuration', [
    [perk('conjuration_dual_casting', 'Conjuration Dual Casting', 'ConjurationDualCasting', 'Dual-cast summons last longer.'), perk('mystic_binding', 'Mystic Binding', 'MysticBinding', 'Bound weapons hit harder.'), perk('necromancy', 'Necromancy', 'Necromancy', 'Raised dead last longer.')],
    [perk('summoner_1', 'Summoner I', 'Summoner30', 'Summon from twice as far.'), perk('soul_stealer', 'Soul Stealer', 'SoulStealer', 'Bound weapons trap souls.')],
    [perk('atromancy', 'Atromancy', 'Atromancy', 'Atronachs last twice as long.'), perk('dark_souls', 'Dark Souls', 'DarkSouls', 'Raised dead are tougher.')],
    [perk('summoner_2', 'Summoner II', 'Summoner70', 'Summon from three times as far.'), perk('oblivion_binding', 'Oblivion Binding', 'OblivionBinding', 'Bound weapons banish summons.'), perk('elemental_potency', 'Elemental Potency', 'ElementalPotency', 'Atronachs are stronger.')],
    [perk('twin_souls', 'Twin Souls', 'TwinSouls', 'Keep two summons at once.'), stat('conj_archmage', 'Archmage', { Magicka: 30 })]
  ]),

  nature: [
    tier(`Novice Druid: ${natureSpells('novice')}.`,
      [mark('nature_novice', 'Novice Druid', 'Novice Nature spells answer you.')],
      [stat('green_well', 'Green Well', { Magicka: 10 }), stat('wild_stride', 'Wild Stride', { Stamina: 10 })]),
    tier(`Apprentice Druid: ${natureSpells('apprentice')}.`,
      [mark('nature_apprentice', 'Apprentice Druid', 'Apprentice Nature spells answer you.')],
      [perk('nature_regeneration', 'Mending Sap', 'Regeneration', 'Healing spells heal more.'), stat('barkskin', 'Barkskin', { Health: 10 })]),
    tier(`Adept Druid: ${natureSpells('adept')}.`,
      [mark('nature_adept', 'Adept Druid', 'Adept Nature spells answer you.')],
      [perk('nature_stability', 'Deep Roots', 'Stability', 'Alteration spells last longer.'), stat('verdant_well', 'Verdant Well', { Magicka: 20 })]),
    tier(`Expert Druid: ${natureSpells('expert')}.`,
      [mark('nature_expert', 'Expert Druid', 'Expert Nature spells answer you.')],
      [perk('nature_summoner', 'Call of the Wild', 'Summoner30', 'Beasts can be called from twice as far.'), stat('heartwood', 'Heartwood', { Health: 20 })]),
    tier(`Master Druid: ${natureSpells('master')}.`,
      [mark('nature_master', 'Master Druid', 'Master Nature spells answer you.')],
      [perk('nature_twin_souls', 'Pack Leader', 'TwinSouls', 'Keep two beasts at once.'), stat('elder_grove', 'Elder Grove', { Magicka: 30 })])
  ],

  shamanism: [
    tier('Novice Shaman: Eye of the All-Maker, Visions of Opportunity and Create Water Totem can be taught to you.',
      [mark('shaman_novice', 'Novice Shaman', 'Novice Skaal spells can be learned.')],
      [stat('spirit_well', 'Spirit Well', { Magicka: 10 }), stat('hunters_breath', "Hunter's Breath", { Stamina: 10 })]),
    tier('Apprentice Shaman: Stave of Ferocity, Spirit Fire and Create Tree Totem can be taught to you.',
      [mark('shaman_apprentice', 'Apprentice Shaman', 'Apprentice Skaal spells can be learned.')],
      [perk('shaman_recovery', 'Recovery', 'Recovery30', 'Magicka comes back faster.'), stat('stone_hide', 'Stone Hide', { Health: 10 })]),
    tier('Adept Shaman: Fissure, Visions of Healing and Summon Wind Fylgja can be taught to you.',
      [mark('shaman_adept', 'Adept Shaman', 'Adept Skaal spells can be learned.')],
      [perk('shaman_stability', 'Stability', 'Stability', 'Alteration spells last longer.'), stat('deep_spirit', 'Deep Spirit', { Magicka: 20 })]),
    tier('Expert Shaman: Stave of Binding, Spirit Storm and Create Earth Totem can be taught to you.',
      [mark('shaman_expert', 'Expert Shaman', 'Expert Skaal spells can be learned.')],
      [perk('shaman_summoner', 'Far Calling', 'Summoner30', 'Totems and fylgjas can be called from twice as far.'), stat('all_maker_vigor', "All-Maker's Vigor", { Health: 20 })]),
    tier('Master Shaman: Sacred Hearth, Shield of Awe and Summon Sun Fylgja.',
      [mark('shaman_master', 'Master Shaman', 'Master Skaal spells can be learned.')],
      [stat('elder_well', 'Elder Well', { Magicka: 30 }), stat('elder_hale', 'Elder Hale', { Health: 25 })])
  ],

  // ── Professions ──────────────────────────────────────────────────────────
  // Crafting tiers are the OB_ recipe perks of core/gear-tiers.js (granted by
  // the service from the tier); the line names them.
  outfitter: craftTiers(['hide, leather and fur gear and plain clothes', 'scaled and imperial light armor and fine clothes', 'elven and chitin light armor', 'elven gilded and quicksilver light armor', 'glass and dragonscale light armor'], [
    [stat('pack_frame', 'Pack Frame', { CarryWeight: 20 }), stat('nimble_fingers', 'Nimble Fingers', { Stamina: 10 })],
    [perk('elven_smithing', 'Elven Craft', 'ElvenSmithing', 'Improve elven gear twice as much.'), stat('saddlebags', 'Saddlebags', { CarryWeight: 20 })],
    [perk('advanced_armors', 'Advanced Armors', 'AdvancedArmors', 'Improve scaled and plate gear twice as much.'), stat('tanner_back', 'Tanner’s Back', { CarryWeight: 25 })],
    [perk('glass_smithing', 'Glass Craft', 'GlassSmithing', 'Improve glass gear twice as much.'), perk('arcane_tailor', 'Arcane Tailor', 'ArcaneBlacksmith', 'Improve enchanted gear.')],
    [perk('dragonscale_craft', 'Dragon Craft', 'DragonArmor', 'Improve dragon gear twice as much.'), stat('master_packer', 'Master Packer', { CarryWeight: 40 })]
  ]),
  metal_worker: craftTiers(['iron armor and weapons', 'steel and corundum armor and weapons', 'dwarven, silver and moonstone armor and weapons', 'orcish and orichalcum armor and weapons', 'ebony, daedric and dragonbone armor and weapons'], [
    [perk('steel_smithing', 'Steel Smithing', 'SteelSmithing', 'Improve steel gear twice as much.'), stat('forge_back', 'Forge Back', { CarryWeight: 20 })],
    [perk('dwarven_smithing', 'Dwarven Smithing', 'DwarvenSmithing', 'Improve dwarven gear twice as much.'), perk('arcane_blacksmith', 'Arcane Blacksmith', 'ArcaneBlacksmith', 'Improve enchanted gear.')],
    [perk('orcish_smithing', 'Orcish Smithing', 'OrcishSmithing', 'Improve orcish gear twice as much.'), stat('forge_lungs', 'Forge Lungs', { Stamina: 20 })],
    [perk('ebony_smithing', 'Ebony Smithing', 'EbonySmithing', 'Improve ebony gear twice as much.'), stat('anvil_arms', 'Anvil Arms', { CarryWeight: 30 })],
    [perk('daedric_smithing', 'Daedric Smithing', 'DaedricSmithing', 'Improve daedric gear twice as much.'), perk('dragon_armor', 'Dragon Armor', 'DragonArmor', 'Improve dragon gear twice as much.')]
  ]),
  carpenter: craftTiers(['wooden bows, arrows and wood goods', 'steel-tipped arrows and imperial bows', 'elven and dwarven bows and arrows', 'orcish bows and arrows', 'glass, ebony and daedric bows and arrows'], [
    [stat('woodsman_back', 'Woodsman’s Back', { CarryWeight: 20 }), stat('axe_arm', 'Axe Arm', { Stamina: 10 })],
    [stat('timber_hauler', 'Timber Hauler', { CarryWeight: 20 }), stat('steady_saw', 'Steady Saw', { Stamina: 15 })],
    [stat('logger', 'Logger', { CarryWeight: 25 }), stat('carpenter_hale', 'Hale', { Health: 15 })],
    [stat('master_hauler', 'Hauler', { CarryWeight: 30 }), stat('carpenter_wind', 'Wind', { Stamina: 25 })],
    [stat('great_hauler', 'Great Hauler', { CarryWeight: 40 }), stat('carpenter_oak', 'Heart of Oak', { Health: 25 })]
  ]),
  alchemist: [0, 1, 2, 3, 4].map(i => {
    const rank = perk(`alchemist_${i + 1}`, `Alchemist ${['I', 'II', 'III', 'IV', 'V'][i]}`, `Alchemist${['00', '20', '40', '60', '80'][i]}`, `Potions and poisons you mix are ${pct(i)} stronger.`);
    const picks = [
      [perk('physician', 'Physician', 'Physician', 'Healing potions you mix are stronger.'), perk('green_thumb', 'Green Thumb', 'GreenThumb', 'Gather two ingredients from plants.')],
      [perk('benefactor', 'Benefactor', 'Benefactor', 'Helpful potions you mix are stronger.'), perk('poisoner', 'Poisoner', 'Poisoner', 'Poisons you mix are stronger.')],
      [perk('experimenter', 'Experimenter', 'Experimenter50', 'Learn more effects when tasting ingredients.'), perk('concentrated_poison', 'Concentrated Poison', 'ConcentratedPoison', 'A poison lasts two hits.')],
      [perk('purity', 'Purity', 'Purity', 'Potions lose their harmful effects.'), stat('alch_well', 'Steady Mind', { Magicka: 20 })],
      [stat('alch_hale', 'Iron Stomach', { Health: 25 }), stat('alch_archmage', 'Clear Mind', { Magicka: 30 })]
    ][i];
    return tier(`${rank.name}: potions and poisons you mix are ${pct(i)} stronger.`, [rank], picks);
  }),
  enchanter: [0, 1, 2, 3, 4].map(i => {
    const rank = perk(`enchanter_${i + 1}`, `Enchanter ${['I', 'II', 'III', 'IV', 'V'][i]}`, `Enchanter${['00', '20', '40', '60', '80'][i]}`, `Enchantments you make are ${pct(i)} stronger.`);
    const picks = [
      [perk('soul_squeezer', 'Soul Squeezer', 'SoulSqueezer', 'Soul gems recharge weapons more.'), perk('fire_enchanter', 'Fire Enchanter', 'FireEnchanter', 'Fire enchantments are stronger.')],
      [perk('frost_enchanter', 'Frost Enchanter', 'FrostEnchanter', 'Frost enchantments are stronger.'), perk('insightful_enchanter', 'Insightful Enchanter', 'InsightfulEnchanter', 'Skill enchantments on armor are stronger.')],
      [perk('soul_siphon', 'Soul Siphon', 'SoulSiphon', 'Killing with an enchanted weapon recharges it.'), perk('storm_enchanter', 'Storm Enchanter', 'StormEnchanter', 'Shock enchantments are stronger.')],
      [perk('corpus_enchanter', 'Corpus Enchanter', 'CorpusEnchanter', 'Health, magicka and stamina enchantments are stronger.'), stat('ench_well', 'Deep Well', { Magicka: 20 })],
      [perk('extra_effect', 'Extra Effect', 'ExtraEffect', 'Put two enchantments on one item.'), stat('ench_archmage', 'Archmage', { Magicka: 30 })]
    ][i];
    return tier(`${rank.name}: enchantments you make are ${pct(i)} stronger.`, [rank], picks);
  }),
  farmer: statTiers('field_hands', 'Field Hands', 'Health', 10, [
    [stat('sowing', 'Sower', { CarryWeight: 20 }), stat('early_riser', 'Early Riser', { Stamina: 10 })],
    [stat('good_harvest', 'Harvester', { CarryWeight: 20 }), stat('sun_worn', 'Sun-worn', { Stamina: 15 })],
    [stat('crop_rotation', 'Barn Back', { CarryWeight: 25 }), stat('long_days', 'Long Days', { Stamina: 20 })],
    [stat('animal_husbandry', 'Drover', { CarryWeight: 30 }), stat('plough_arms', 'Plough Arms', { Stamina: 25 })],
    [stat('granary', 'Granary', { CarryWeight: 40 }), stat('hearth_heart', 'Hearth Heart', { Stamina: 30 })]
  ], 'Hard work hardens you'),
  innkeeper: [0, 1, 2, 3, 4].map(i => {
    const rank = perk(`haggling_${i + 1}`, `Haggling ${['I', 'II', 'III', 'IV', 'V'][i]}`, `Haggling${['00', '20', '40', '60', '80'][i]}`, 'Better prices with merchants.');
    const picks = [
      [perk('persuasion', 'Persuasion', 'Persuasion', 'Persuading people is easier.'), perk('intimidation', 'Intimidation', 'Intimidation', 'Intimidating people is easier.')],
      [perk('bribery', 'Bribery', 'Bribery', 'Bribe guards to forget a crime.'), perk('allure', 'Allure', 'Allure', 'Better prices with the opposite sex.')],
      [perk('merchant', 'Merchant', 'Merchant', 'Sell any kind of item to any merchant.'), stat('hearty', 'Hearty', { Health: 15 })],
      [perk('investor', 'Investor', 'Investor', 'Invest in a shop to raise its gold.'), perk('fence', 'Fence', 'fence', 'Sell stolen goods to merchants you invested in.')],
      [perk('master_trader', 'Master Trader', 'MasterTrader', 'Every merchant has more gold.'), stat('host', 'Host', { Health: 25 })]
    ][i];
    return tier(`${rank.name}: better prices with merchants.`, [rank], picks);
  }),
  hunter: statTiers('tracker', 'Tracker', 'Stamina', 10, [
    [stat('field_dressing', 'Game Bag', { CarryWeight: 20 }), stat('angling', 'Patient', { Health: 10 })],
    [stat('clean_pelts', 'Pelt Bundles', { CarryWeight: 20 }), stat('stalker', 'Stalker', { SpeedMult: 2 })],
    [stat('deep_water', 'Long Lines', { CarryWeight: 25 }), stat('weathered', 'Weathered', { Health: 15 })],
    [stat('trophy_hunter', 'Trophy Hunter', { CarryWeight: 30 }), stat('pathfinder', 'Pathfinder', { SpeedMult: 3 })],
    [stat('master_hunter', 'Game Cart', { CarryWeight: 40 }), stat('wild_heart', 'Wild Heart', { Health: 25 })]
  ], 'Days in the wild'),
  prospector: statTiers('hauler', 'Ore Hauler', 'CarryWeight', 15, [
    [stat('stone_reader', 'Stone Lungs', { Stamina: 10 }), stat('pick_arm', 'Pick Arm', { Health: 10 })],
    [stat('rich_veins', 'Deep Breath', { Stamina: 15 }), stat('rockfall', 'Rockfall', { Health: 15 })],
    [stat('gem_finder', 'Tunnel Rat', { Stamina: 20 }), stat('iron_lungs', 'Iron Lungs', { Health: 20 })],
    [stat('deep_veins', 'Deep Veins', { Stamina: 25 }), stat('bedrock', 'Bedrock', { Health: 25 })],
    [stat('motherlode', 'Motherlode', { CarryWeight: 30 }), stat('mountain_heart', 'Mountain Heart', { Health: 30 })]
  ], 'You haul more ore')
};

function magicTiers(school, picks) {
  return schoolRanks(school).map((r, i) => tier(`${r.name}: ${r.effect.charAt(0).toLowerCase()}${r.effect.slice(1)}`, [r], picks[i]));
}

/** Flattened nodes per skill: {code, name, kind, tier, minLevel, perk, stat, effect, path}. */
const TREES = Object.freeze(Object.fromEntries(Object.entries(SKILL_TIERS).map(([skill, tiers]) => {
  const nodes = [];
  tiers.forEach((t, i) => {
    for (const n of t.auto) nodes.push(Object.freeze({ ...n, kind: 'auto', tier: i, minLevel: TIER_MIN_LEVELS[i], path: 'Line', requires: Object.freeze([]) }));
    for (const n of t.picks) nodes.push(Object.freeze({ ...n, kind: 'pick', tier: i, minLevel: TIER_MIN_LEVELS[i], path: 'Choice', requires: Object.freeze([]) }));
  });
  return [skill, Object.freeze(nodes)];
})));

/** Tier lines per skill, five strings. */
const LINES = Object.freeze(Object.fromEntries(Object.entries(SKILL_TIERS).map(([skill, tiers]) => [skill, Object.freeze(tiers.map(t => t.line))])));

/** @returns {ReadonlyArray<object>} the nodes of a skill ([] if none). */
function treeOf(skillCode) {
  return TREES[skillCode] || [];
}

function findNode(skillCode, nodeCode) {
  return treeOf(skillCode).find(n => n.code === nodeCode) || null;
}

function linesOf(skillCode) {
  return LINES[skillCode] || [];
}

/** Highest tier index (0-4) a level has reached; Legendary counts as Master. */
function reachedTier(level) {
  const l = Number(level) || 0;
  if (l < 1) return -1;
  return Math.min(TIER_COUNT - 1, tierIndex(l));
}

/** Pick options of one tier. */
function pickOptions(skillCode, tierIdx) {
  return treeOf(skillCode).filter(n => n.kind === 'pick' && n.tier === tierIdx);
}

/**
 * The pick made at each tier, from the stored node codes: the first stored
 * code among that tier's options (an older tree may have stored several).
 * @returns {Array<string|null>} five entries
 */
function picksOf(skillCode, stored) {
  const set = new Set(stored || []);
  return [0, 1, 2, 3, 4].map(i => {
    const hit = pickOptions(skillCode, i).find(n => set.has(n.code));
    return hit ? hit.code : null;
  });
}

/**
 * Nodes the character has: every `auto` node up to their tier, and the pick
 * of each reached tier.
 */
function ownedNodes(skillCode, level, stored) {
  const top = reachedTier(level);
  const picks = picksOf(skillCode, stored);
  return treeOf(skillCode)
    .filter(n => n.tier <= top && (n.kind === 'auto' || picks[n.tier] === n.code))
    .map(n => n.code);
}

/** Tiers reached with no pick made yet. */
function pendingPicks(skillCode, level, stored) {
  const top = reachedTier(level);
  const picks = picksOf(skillCode, stored);
  const out = [];
  for (let i = 0; i <= top; i++) if (!picks[i] && pickOptions(skillCode, i).length) out.push(i);
  return out;
}

/**
 * Can this pick be made now?
 * @returns {{ok: true, node} | {ok: false, code, message}}
 */
function canPick({ skillCode, nodeCode, level, stored }) {
  const skill = getSkill(skillCode);
  if (!skill) return { ok: false, code: 'unknown_skill', message: 'Unknown skill.' };
  const node = findNode(skill.code, nodeCode);
  if (!node || node.kind !== 'pick') return { ok: false, code: 'unknown_node', message: `${skill.name} has no such choice.` };
  const tierName = TIERS[node.tier].name;
  if (reachedTier(level) < node.tier) return { ok: false, code: 'level', message: `Reach ${tierName} in ${skill.name} first.` };
  const made = picksOf(skill.code, stored)[node.tier];
  if (made) {
    const name = (findNode(skill.code, made) || { name: made }).name;
    return { ok: false, code: 'picked', message: `You already chose ${name} as your ${tierName} ${skill.name} perk.` };
  }
  return { ok: true, node };
}

/** Actor value bonuses of the owned stat nodes of one skill. */
function statBonuses(skillCode, level, stored) {
  const out = {};
  for (const code of ownedNodes(skillCode, level, stored)) {
    const n = findNode(skillCode, code);
    if (!n || !n.stat) continue;
    for (const [av, v] of Object.entries(n.stat)) out[av] = (out[av] || 0) + v;
  }
  return out;
}

/** Every vanilla perk editor id used by any tree (resolved once at boot). */
function allPerkEditorIds() {
  const out = new Set();
  for (const nodes of Object.values(TREES)) for (const n of nodes) if (n.perk) out.add(n.perk);
  return [...out];
}

module.exports = {
  TREES,
  LINES,
  TIER_COUNT,
  treeOf,
  findNode,
  linesOf,
  reachedTier,
  pickOptions,
  picksOf,
  ownedNodes,
  pendingPicks,
  canPick,
  statBonuses,
  allPerkEditorIds
};
