/**
 * core/skill-tree-data.js — the perks of every skill
 *
 * Every tier (Novice to Master) gives automatic perks and one pick out of
 * three. The three belong to the skill's three specializations, always in the
 * same order; a character may mix them. core/skill-trees.js reads this file.
 *
 * A perk is any mix of:
 *   perk   a Skyrim.esm PERK, by editor id
 *   stat   actor value bonuses
 *   bonus  read by the server, in percent unless noted (BONUS_TEXT)
 *   mark   no effect of its own; other code asks for its code
 *
 * Codes are saved with the character: never reuse one for something else.
 */

'use strict';

const { TIERS } = require('./skills');
const natureMagic = require('./nature-magic');
/** Named in the tier lines only while ebony is in the game (core/gear-tiers.js). */
const EBONY = require('./gear-tiers').ebonyEnabled();

const ROMAN = ['I', 'II', 'III', 'IV', 'V'];
const RANKS = ['00', '20', '40', '60', '80'];
const FIVE = [0, 1, 2, 3, 4];
const pct = (i) => `${20 * (i + 1)}%`;

const AV_LABELS = Object.freeze({ Health: 'health', Stamina: 'stamina', Magicka: 'magicka', CarryWeight: 'carry weight', JumpingBonus: 'jump height' });

/** What is made, for save.* and extra.* (core/craft-skills.js craftClass). */
const MADE = Object.freeze({
  weapon: 'a weapon', armor: 'armor', ingot: 'ingots', clothing: 'clothing', leather: 'leather', bow: 'a bow or crossbow', ammo: 'arrows or bolts',
  wood: 'wooden goods', food: 'food', drink: 'drinks', flour: 'at a grain mill'
});
const GATHERED = Object.freeze({ wood: 'chop wood', ore: 'mine', fish: 'fish', milk: 'milk a cow' });

function bonusText(key, n) {
  const [kind, on] = key.split('.');
  if (kind === 'exp') return `${n}% more EXP in this skill`;
  if (kind === 'damage') return `hits deal ${n}% more`;
  if (kind === 'save') return `${n}% chance to keep the materials when you make ${MADE[on]}`.replace('make at', 'work at');
  if (kind === 'extra') return `${n}% chance of one more when you make ${MADE[on]}`.replace('make at', 'work at');
  if (kind === 'gather') return `${n}% chance of one more when you ${GATHERED[on]}`;
  if (key === 'tame.chance') return `${n}% better chance to tame an animal`;
  throw new Error(`unknown bonus ${key}`);
}

function describe({ stat, bonus }) {
  const parts = Object.entries(stat || {}).map(([k, v]) => (k === 'SpeedMult' ? `+${v}% speed` : `+${v} ${AV_LABELS[k]}`));
  for (const [k, v] of Object.entries(bonus || {})) parts.push(bonusText(k, v));
  const text = parts.join(', ');
  return text ? `${text[0].toUpperCase()}${text.slice(1)}.` : '';
}

function node(code, name, { perk = null, stat = null, bonus = null, effect = '' }) {
  const own = describe({ stat, bonus });
  return {
    code, name, perk,
    stat: stat && Object.freeze({ ...stat }),
    bonus: bonus && Object.freeze({ ...bonus }),
    effect: [effect, own].filter(Boolean).join(' ')
  };
}
const perk = (code, name, editorId, effect, stat = null) => node(code, name, { perk: editorId, effect, stat });
const stat = (code, name, av, bonus = null) => node(code, name, { stat: av, bonus });
const bonus = (code, name, b, av = null) => node(code, name, { bonus: b, stat: av });
const mark = (code, name, effect) => node(code, name, { effect });
const tier = (line, auto, picks) => ({ line, auto, picks });

/** One perk per tier out of a ranked vanilla perk (Armsman00..Armsman80). */
const rank = (i, prefix, name, editorPrefix, effect) => perk(`${prefix}_${i + 1}`, `${name} ${ROMAN[i]}`, `${editorPrefix}${RANKS[i]}`, effect);

/**
 * Dragon gear needs Legendary and Daedric gear cannot be made, so neither is
 * in these lines.
 */
const WEAPON_GEAR = ['iron and wooden', 'steel and imperial', 'elven, dwarven, nordic and silver', 'orcish and orichalcum', EBONY ? 'glass and ebony' : 'glass'];

function weaponTiers(prefix, name, editorPrefix, what, auto, picks) {
  return FIVE.map((i) => {
    const r = rank(i, prefix, name, editorPrefix, `Hits with ${what} deal ${pct(i)} more.`);
    return tier(`Wield ${WEAPON_GEAR[i]} ${what}. ${r.name}: hits deal ${pct(i)} more.`, [r, ...(auto[i] || [])], picks[i]);
  });
}

function armorTiers(prefix, name, editorPrefix, what, materials, auto, picks) {
  return FIVE.map((i) => {
    const r = rank(i, prefix, name, editorPrefix, `${what} gives ${pct(i)} more armor.`);
    return tier(`Wear ${materials[i]} ${what.toLowerCase()} (${r.name}).`, [r, ...(auto[i] || [])], picks[i]);
  });
}

/** The OB_<Craft>_<Tier> recipe perks come from the tier (core/gear-tiers.js); the line names them. */
const craftTiers = (materials, auto, picks) => FIVE.map((i) => tier(`Craft ${materials[i]}.`, auto[i], picks[i]));

const SCHOOL_RANKS = ['Novice00', 'Apprentice25', 'Adept50', 'Expert75', 'Master100'];
function magicTiers(school, auto, picks) {
  const S = school[0].toUpperCase() + school.slice(1);
  return FIVE.map((i) => {
    const t = TIERS[i].name;
    const r = perk(`${school}_${t.toLowerCase()}`, `${t} ${S}`, `${S}${SCHOOL_RANKS[i]}`, `${t}-level ${S} spells cost half the magicka.`);
    return tier(`${r.name}: ${t.toLowerCase()}-level ${S} spells cost half the magicka.`, [r, ...(auto[i] || [])], picks[i]);
  });
}

const statTiers = (prefix, name, av, amount, flavor, auto, picks) => FIVE.map((i) => {
  const n = stat(`${prefix}_${i + 1}`, `${name} ${ROMAN[i]}`, { [av]: amount });
  return tier(`${flavor}: ${n.effect.replace(/\.$/, '')}.`, [n, ...(auto[i] || [])], picks[i]);
});

/** "Druidcraft, Call Raven and Spirit of the Oak" */
function natureSpells(tierKey) {
  const names = natureMagic.namesOfTier(tierKey);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');
}

/** Specializations per skill: [code, name] in the order of the picks. Callings will read these codes. */
const PATHS = Object.freeze({
  one_handed: [['swordsman', 'Swordsman'], ['axeman', 'Axeman'], ['maceman', 'Maceman']],
  two_handed: [['greatsword', 'Greatsword'], ['battleaxe', 'Battleaxe'], ['warhammer', 'Warhammer']],
  archery: [['marksman', 'Marksman'], ['skirmisher', 'Skirmisher'], ['warden', 'Warden']],
  block: [['shieldbearer', 'Shieldbearer'], ['basher', 'Basher'], ['spellguard', 'Spellguard']],
  dual_wielding: [['flurry', 'Flurry'], ['duelist', 'Duelist'], ['berserker', 'Berserker']],
  unarmed: [['pugilist', 'Pugilist'], ['wrestler', 'Wrestler'], ['wanderer', 'Wandering Fist']],
  heavy_armor: [['bastion', 'Bastion'], ['vanguard', 'Vanguard'], ['campaigner', 'Campaigner']],
  light_armor: [['evader', 'Evader'], ['runner', 'Runner'], ['outrider', 'Outrider']],
  mage_armor: [['resister', 'Spellbreaker'], ['scholar', 'Scholar'], ['battlemage', 'Warcaster']],
  stealth: [['locksmith', 'Locksmith'], ['cutpurse', 'Cutpurse'], ['shadow', 'Shadow']],
  athletics: [['sprinter', 'Sprinter'], ['porter', 'Porter'], ['endurer', 'Endurer']],
  acrobatics: [['leaper', 'Leaper'], ['tumbler', 'Tumbler'], ['climber', 'Climber']],
  alteration: [['stonewarden', 'Stonewarden'], ['transmuter', 'Transmuter'], ['absorber', 'Absorber']],
  restoration: [['healer', 'Caregiver'], ['templar', 'Templar'], ['lifebinder', 'Lifebinder']],
  destruction: [['pyromancer', 'Pyromancer'], ['cryomancer', 'Cryomancer'], ['stormcaller', 'Stormcaller']],
  illusion: [['enchanting_voice', 'Beguiler'], ['nightmare', 'Nightmare'], ['veil', 'Veilwalker']],
  conjuration: [['summoner', 'Summoner'], ['binder', 'Binder'], ['necromancer', 'Necromancer']],
  nature: [['beastcaller', 'Beastcaller'], ['mender', 'Mender'], ['oakheart', 'Oakheart']],
  shamanism: [['totemist', 'Totemist'], ['seer', 'Seer'], ['stormspeaker', 'Spirit Warrior']],
  outfitter: [['tailor', 'Tailor'], ['leatherworker', 'Leatherworker'], ['tanner', 'Tanner']],
  metal_worker: [['weaponsmith', 'Weaponsmith'], ['armorer', 'Armorer'], ['founder', 'Founder']],
  carpenter: [['bowyer', 'Bowyer'], ['fletcher', 'Fletcher'], ['woodcutter', 'Woodcutter']],
  alchemist: [['physician', 'Physician'], ['poisoner', 'Poisoner'], ['herbalist', 'Herbalist']],
  enchanter: [['war_enchanter', 'War Enchanter'], ['ward_enchanter', 'Ward Enchanter'], ['soulbinder', 'Soulbinder']],
  farmer: [['miller', 'Miller'], ['drover', 'Drover'], ['homesteader', 'Homesteader']],
  innkeeper: [['cook', 'Cook'], ['brewer', 'Brewer'], ['host', 'Host']],
  hunter: [['fisher', 'Fisher'], ['trapper', 'Trapper'], ['tracker', 'Tracker']],
  prospector: [['miner', 'Miner'], ['hauler', 'Hauler'], ['delver', 'Delver']],
  beast_tamer: [['whisperer', 'Whisperer'], ['drover', 'Herder'], ['houndmaster', 'Houndmaster']]
});

const SKILL_TIERS = {
  // ── Combat ───────────────────────────────────────────────────────────────
  one_handed: weaponTiers('armsman', 'Armsman', 'Armsman', 'one-handed weapons', [
    [perk('fighting_stance', 'Fighting Stance', 'FightingStance', 'One-handed power attacks cost 25% less stamina.')],
    [perk('critical_charge', 'Critical Charge', 'CriticalCharge', 'A power attack while sprinting.')],
    [],
    [perk('savage_strike', 'Savage Strike', 'SavageStrike', 'Standing power attacks can finish a foe.')],
    []
  ], [
    [stat('sword_arm', 'Sword Arm', { Stamina: 15 }), stat('axe_grip', 'Axe Grip', { Health: 10, Stamina: 5 }), stat('mace_weight', 'Heavy Hand', { Health: 15 })],
    [perk('bladesman', 'Bladesman', 'Bladesman30', 'Swords land critical hits.'), perk('hack_and_slash', 'Hack and Slash', 'HackAndSlash30', 'War axes make foes bleed.'), perk('bone_breaker', 'Bone Breaker', 'BoneBreaker30', 'Maces ignore part of the armor.')],
    [stat('fencer', 'Fencer', { Stamina: 10, SpeedMult: 2 }), stat('axe_reaver', 'Reaver', { Health: 10, Stamina: 10 }), perk('paralyzing_strike', 'Stunning Blow', 'ParalyzingStrike', 'Backwards power attacks can paralyze.')],
    [perk('bladesman_2', 'Bladesman II', 'Bladesman60', 'Swords land critical hits more often.'), perk('hack_and_slash_2', 'Hack and Slash II', 'HackAndSlash60', 'War axes make foes bleed more.'), perk('bone_breaker_2', 'Bone Breaker II', 'BoneBreaker60', 'Maces ignore more of the armor.')],
    [perk('bladesman_3', 'Bladesman III', 'Bladesman90', 'Swords land critical hits most often.', { Stamina: 15 }), perk('hack_and_slash_3', 'Hack and Slash III', 'HackAndSlash90', 'War axes make foes bleed the most.', { Health: 15 }), perk('bone_breaker_3', 'Bone Breaker III', 'BoneBreaker90', 'Maces ignore most of the armor.', { Health: 15 })]
  ]),
  two_handed: weaponTiers('barbarian', 'Barbarian', 'Barbarian', 'two-handed weapons', [
    [perk('champions_stance', "Champion's Stance", 'ChampionsStance', 'Two-handed power attacks cost 25% less stamina.')],
    [perk('great_critical_charge', 'Great Critical Charge', 'GreatCriticalCharge', 'A power attack while sprinting.')],
    [],
    [perk('devastating_blow', 'Devastating Blow', 'DevastatingBlow', 'Standing power attacks can finish a foe.')],
    []
  ], [
    [stat('war_lungs', 'War Lungs', { Stamina: 15 }), stat('axe_shoulders', 'Broad Swing', { Health: 10, Stamina: 5 }), stat('hammer_back', 'Hammer Back', { Health: 15 })],
    [perk('deep_wounds', 'Deep Wounds', 'DeepWounds30', 'Greatswords land critical hits.'), perk('limbsplitter', 'Limbsplitter', 'Limbsplitter30', 'Battleaxes make foes bleed.'), perk('skullcrusher', 'Skullcrusher', 'Skullcrusher30', 'Warhammers ignore part of the armor.')],
    [stat('unshaken', 'Unshaken', { Health: 10, SpeedMult: 2 }), perk('sweep', 'Sweep', 'Sweep', 'Sideways power attacks hit everyone in front of you.'), perk('warmaster', 'Warmaster', 'Warmaster', 'Backwards power attacks can paralyze.')],
    [perk('deep_wounds_2', 'Deep Wounds II', 'DeepWounds60', 'Greatswords land critical hits more often.'), perk('limbsplitter_2', 'Limbsplitter II', 'Limbsplitter60', 'Battleaxes make foes bleed more.'), perk('skullcrusher_2', 'Skullcrusher II', 'Skullcrusher60', 'Warhammers ignore more of the armor.')],
    [perk('deep_wounds_3', 'Deep Wounds III', 'DeepWounds90', 'Greatswords land critical hits most often.', { Stamina: 15 }), perk('limbsplitter_3', 'Limbsplitter III', 'Limbsplitter90', 'Battleaxes make foes bleed the most.', { Health: 15 }), perk('skullcrusher_3', 'Skullcrusher III', 'Skullcrusher90', 'Warhammers ignore most of the armor.', { Health: 15 })]
  ]),
  archery: weaponTiers('overdraw', 'Overdraw', 'Overdraw', 'bows and crossbows', [
    [perk('eagle_eye', 'Eagle Eye', 'EagleEye30', 'Zoom in while aiming.')], [], [], [], []
  ], [
    [perk('critical_shot', 'Critical Shot', 'CriticalShot30', 'Arrows land critical hits.'), stat('light_quiver', 'Light Quiver', { SpeedMult: 3 }), perk('hunters_discipline', "Hunter's Discipline", 'HuntersDiscipline', 'Recover more arrows from bodies.')],
    [perk('steady_hand', 'Steady Hand', 'SteadyHand40', 'Time slows a little while you zoom in.'), perk('ranger', 'Ranger', 'Ranger', 'Move faster with a bow drawn.'), stat('keen_eye', 'Keen Eye', { Stamina: 20 })],
    [perk('critical_shot_2', 'Critical Shot II', 'CriticalShot60', 'Arrows land critical hits more often.'), perk('quick_shot', 'Quick Shot', 'QuickShot', 'Draw a bow 30% faster.'), perk('power_shot', 'Power Shot', 'PowerShot', 'Arrows can stagger.')],
    [perk('steady_hand_2', 'Steady Hand II', 'SteadyHand60', 'Time slows more while you zoom in.'), stat('skirmish_legs', 'Skirmisher', { Stamina: 15, SpeedMult: 3 }), stat('hawk_stamina', 'Long Watch', { Health: 15, Stamina: 15 })],
    [perk('critical_shot_3', 'Critical Shot III', 'CriticalShot90', 'Arrows land critical hits most often.'), stat('wayfarer', 'Wayfarer', { SpeedMult: 5, Stamina: 10 }), perk('bullseye', 'Bullseye', 'Bullseye', 'Arrows can paralyze.')]
  ]),
  block: FIVE.map((i) => {
    const wall = rank(i, 'shield_wall', 'Shield Wall', 'ShieldWall', 'Blocking holds better.');
    const guard = stat(`guard_${i + 1}`, `Guard ${ROMAN[i]}`, { Stamina: 10 });
    const auto = [[], [], [perk('block_runner', 'Block Runner', 'BlockRunner', 'Move faster with a shield raised.')], [], []][i];
    const picks = [
      [stat('braced', 'Braced', { Health: 15 }), perk('power_bash', 'Power Bash', 'PowerBashPerk', 'A power bash with shield or weapon.'), stat('ward_stance', 'Ward Stance', { Magicka: 15 })],
      [perk('deflect_arrows', 'Deflect Arrows', 'DeflectArrows', 'Arrows that hit your shield do nothing.'), stat('ram', 'Ram', { Health: 10, Stamina: 10 }), perk('elemental_protection', 'Elemental Protection', 'ElementalProtection', 'Blocking with a shield cuts fire, frost and shock.')],
      [perk('quick_reflexes', 'Quick Reflexes', 'QuickReflexes', 'Time slows when a power attack comes at your block.'), perk('deadly_bash', 'Deadly Bash', 'DeadlyBash', 'Bashes hit much harder.'), stat('grounded', 'Grounded', { Health: 10, Magicka: 10 })],
      [stat('immovable', 'Immovable', { Health: 25 }), perk('disarming_bash', 'Disarming Bash', 'DisarmingBash', 'Power bashes can disarm.'), stat('aegis', 'Aegis', { Health: 10, Magicka: 20 })],
      [stat('bulwark', 'Bulwark', { Health: 35 }), perk('shield_charge', 'Shield Charge', 'ShieldCharge', 'Sprinting with a shield raised knocks foes down.'), stat('unbroken', 'Unbroken', { Health: 20, Magicka: 20 })]
    ][i];
    return tier(`${wall.name} and ${guard.effect.replace(/\.$/, '').toLowerCase()}.`, [wall, guard, ...auto], picks);
  }),
  dual_wielding: [
    tier('+10 stamina for fighting with two blades.', [stat('twin_grip', 'Twin Grip', { Stamina: 10 })],
      [stat('quick_wrists', 'Quick Wrists', { Stamina: 15 }), stat('light_step', 'Light Step', { SpeedMult: 3 }), stat('wiry', 'Wiry', { Health: 15 })]),
    tier('Dual Flurry I: attacks with a blade in each hand are faster.', [perk('dual_flurry_1', 'Dual Flurry I', 'DualFlurry30', 'Dual-wielded attacks are 20% faster.')],
      [stat('second_wind', 'Second Wind', { Stamina: 20 }), stat('dancer', 'Dancer', { SpeedMult: 3, Stamina: 5 }), stat('scarred', 'Scarred', { Health: 20 })]),
    tier('+15 stamina.', [stat('twin_grip_2', 'Twin Grip II', { Stamina: 15 })],
      [stat('whirl', 'Whirl', { Stamina: 25 }), stat('riposte', 'Riposte', { Health: 10, SpeedMult: 3 }), stat('hardy', 'Hardy', { Health: 25 })]),
    tier('Dual Flurry II and Dual Savagery.', [perk('dual_flurry_2', 'Dual Flurry II', 'DualFlurry50', 'Dual-wielded attacks are 35% faster.'), perk('dual_savagery', 'Dual Savagery', 'DualSavagery', 'Power attacks with both blades hit much harder.')],
      [stat('blade_rhythm', 'Blade Rhythm', { Stamina: 30 }), stat('side_step', 'Sidestep', { Stamina: 10, SpeedMult: 4 }), stat('blood_heat', 'Blood Heat', { Health: 30 })]),
    tier('+20 stamina.', [stat('twin_grip_3', 'Twin Grip III', { Stamina: 20 })],
      [stat('blade_storm', 'Blade Storm', { Stamina: 40 }), stat('master_duelist', 'Master Duelist', { Health: 15, Stamina: 15, SpeedMult: 3 }), stat('survivor', 'Survivor', { Health: 40 })])
  ],
  unarmed: FIVE.map((i) => {
    const r = mark(`brawler_${i + 1}`, `Brawler ${ROMAN[i]}`, `Punches deal ${pct(i)} more on the server.`);
    const auto = [[perk('fists_of_steel', 'Fists of Steel', 'FistsOfSteel', 'Gauntlets add to your punches.')], [], [], [], []][i];
    const picks = [
      [bonus('knuckles', 'Hard Knuckles', { damage: 5 }), stat('iron_chin', 'Iron Chin', { Health: 15 }), stat('open_road', 'Open Road', { SpeedMult: 3 })],
      [stat('hardened_knuckles', 'Fast Hands', { Stamina: 20 }), stat('clinch', 'Clinch', { Health: 10, Stamina: 10 }), stat('brawler_footwork', "Brawler's Footwork", { SpeedMult: 3, Stamina: 5 })],
      [bonus('haymaker', 'Haymaker', { damage: 5 }, { Stamina: 10 }), stat('thick_skull', 'Thick Skull', { Health: 25 }), stat('bare_endurance', 'Bare Endurance', { Stamina: 25 })],
      [stat('body_blows', 'Body Blows', { Stamina: 30 }), stat('pit_fighter', 'Pit Fighter', { Health: 30 }), stat('drifter', 'Drifter', { Stamina: 10, SpeedMult: 4 })],
      [bonus('knockout', 'Knockout', { damage: 10 }), stat('unbreakable_jaw', 'Unbreakable', { Health: 40 }), stat('relentless', 'Relentless', { Stamina: 25, SpeedMult: 4 })]
    ][i];
    return tier(`${r.name}: punches deal ${pct(i)} more.`, [r, ...auto], picks);
  }),

  // ── Armor ────────────────────────────────────────────────────────────────
  heavy_armor: armorTiers('juggernaut', 'Juggernaut', 'Juggernaut', 'Heavy armor', ['iron', 'steel and imperial', 'dwarven, nordic and silver', 'orcish and steel plate', EBONY ? 'ebony and glacial crystal' : 'glacial crystal'], [
    [perk('well_fitted', 'Well Fitted', 'WellFitted', 'A full set of heavy armor gives more armor.')], [], [], [perk('matching_set_heavy', 'Matching Set', 'MatchingSetHeavy', 'A matched set gives more armor.')], []
  ], [
    [stat('broad_shoulders', 'Broad Shoulders', { Health: 15 }), stat('front_line', 'Front Line', { Stamina: 15 }), stat('pack_bearer', 'Pack Bearer', { CarryWeight: 20 })],
    [perk('cushioned', 'Cushioned', 'Cushioned', 'Half damage from falling in heavy armor.', { Health: 5 }), stat('marching_wind', 'Marching Wind', { Health: 10, Stamina: 10 }), stat('camp_kit', 'Camp Kit', { CarryWeight: 25 })],
    [perk('tower_of_strength', 'Tower of Strength', 'TowerOfStrength', 'Staggered less in heavy armor.'), stat('breaker', 'Breaker', { Stamina: 25 }), perk('conditioning', 'Conditioning', 'Conditioning', 'Heavy armor weighs nothing and does not slow you.')],
    [stat('iron_hide', 'Iron Hide', { Health: 30 }), stat('spearhead', 'Spearhead', { Health: 15, Stamina: 15 }), stat('long_campaign', 'Long Campaign', { CarryWeight: 25, Stamina: 10 })],
    [stat('fortress', 'Fortress', { Health: 40 }), perk('reflect_blows', 'Reflect Blows', 'ReflectBlows', 'Blows can rebound on the attacker.'), stat('old_soldier', 'Old Soldier', { Health: 20, CarryWeight: 30 })]
  ]),
  light_armor: armorTiers('agile_defender', 'Agile Defender', 'AgileDefender', 'Light armor', ['hide, leather and fur', 'scaled and imperial', 'elven and chitin', 'elven gilded and quicksilver', 'glass and glacial crystal'], [
    [perk('custom_fit', 'Custom Fit', 'CustomFit', 'A full set of light armor gives more armor.')], [], [], [perk('matching_set_light', 'Matching Set', 'MatchingSet', 'A matched set gives more armor.')], []
  ], [
    [stat('supple', 'Supple', { Health: 15 }), stat('quick_feet', 'Quick Feet', { SpeedMult: 3 }), stat('saddle_pack', 'Light Pack', { CarryWeight: 20 })],
    [stat('slip', 'Slip', { Health: 10, Stamina: 10 }), stat('wind_lungs', 'Long Breath', { Stamina: 20 }), perk('unhindered', 'Unhindered', 'Unhindered', 'Light armor weighs nothing and does not slow you.')],
    [perk('deft_movement', 'Deft Movement', 'DeftMovement', 'A chance to slip a melee blow.'), perk('wind_walker', 'Wind Walker', 'WindWalker', 'Stamina comes back faster in light armor.'), stat('far_rider', 'Far Rider', { CarryWeight: 20, Stamina: 10 })],
    [stat('hard_to_hit', 'Hard to Hit', { Health: 25 }), stat('lithe', 'Lithe', { Stamina: 15, SpeedMult: 3 }), stat('field_gear', 'Field Gear', { CarryWeight: 30 })],
    [stat('untouched', 'Untouched', { Health: 25, SpeedMult: 2 }), stat('fleet', 'Fleet', { SpeedMult: 6 }), stat('scout', 'Scout', { Health: 15, Stamina: 15, CarryWeight: 20 })]
  ]),
  mage_armor: [
    tier('+10 magicka while you learn to fight in robes.', [stat('robed_mind', 'Robed Mind', { Magicka: 10 })],
      [stat('warded', 'Warded', { Health: 15 }), stat('scholar', 'Scholar', { Magicka: 15 }), stat('robed_poise', 'Robed Poise', { SpeedMult: 3 })]),
    tier('Mage Armor I: armor spells are stronger in robes.', [perk('mage_armor_1', 'Mage Armor I', 'MageArmor30', 'Armor spells twice as strong without worn armor.')],
      [perk('magic_resistance_1', 'Magic Resistance I', 'MagicResistance30', 'Resist 10% of magic.'), stat('deep_study', 'Deep Study', { Magicka: 20 }), stat('battle_robes', 'Battle Robes', { Health: 10, Stamina: 10 })]),
    tier('Mage Armor II.', [perk('mage_armor_2', 'Mage Armor II', 'MageArmor50', 'Armor spells 2.5 times as strong without worn armor.')],
      [perk('magic_resistance_2', 'Magic Resistance II', 'MagicResistance50', 'Resist 20% of magic.'), stat('deep_well', 'Deep Well', { Magicka: 25 }), stat('hale_mage', 'Hale', { Health: 25 })]),
    tier('Mage Armor III.', [perk('mage_armor_3', 'Mage Armor III', 'MageArmor70', 'Armor spells three times as strong without worn armor.')],
      [perk('magic_resistance_3', 'Magic Resistance III', 'MagicResistance70', 'Resist 30% of magic.'), stat('wide_learning', 'Wide Learning', { Magicka: 30 }), stat('enduring_mage', 'Enduring', { Health: 15, Stamina: 15 })]),
    tier('+20 magicka.', [stat('robed_mind_2', 'Robed Mind II', { Magicka: 20 })],
      [stat('spellbreaker', 'Spellbreaker', { Health: 25, Magicka: 15 }), stat('archmage_robes', 'Archmage', { Magicka: 40 }), stat('war_mage', 'War Mage', { Health: 20, Stamina: 20 })])
  ],

  // ── Movement ─────────────────────────────────────────────────────────────
  stealth: FIVE.map((i) => {
    const r = rank(i, 'stealth', 'Stealth', 'Stealth', 'Harder to notice while sneaking.');
    const locks = [['novice_locks', 'Novice Locks', 'NoviceLocks00'], ['apprentice_locks', 'Apprentice Locks', 'ApprenticeLocks25'], ['adept_locks', 'Adept Locks', 'AdeptLocks50'], ['expert_locks', 'Expert Locks', 'ExpertLocks75'], ['master_locks', 'Master Locks', 'MasterLocks100']][i];
    const sneak = [
      perk('muffled_movement', 'Muffled Movement', 'MuffledMovement', 'Make less noise in armor.'),
      perk('light_foot', 'Light Foot', 'LightFoot', 'You do not set off pressure plates.'),
      perk('silent_roll', 'Silent Roll', 'SilentRoll', 'Sprint while sneaking to roll forward.'),
      perk('silence', 'Silence', 'Silence', 'Walking and running do not affect how well you are heard.'),
      perk('shadow_warrior', 'Shadow Warrior', 'ShadowWarrior', 'Crouching in a fight can make foes lose you.')
    ][i];
    return tier(`${r.name}: harder to notice while sneaking.`, [r], [
      perk(locks[0], locks[1], locks[2], `${TIERS[i].name} locks are easier to pick.`),
      perk(`light_fingers_${i + 1}`, `Light Fingers ${ROMAN[i]}`, `LightFingers${RANKS[i]}`, 'Pickpocketing is more likely to work.'),
      sneak
    ]);
  }),
  athletics: statTiers('stride', 'Stride', 'SpeedMult', 2, 'You run faster', [], [
    [stat('fast_start', 'Fast Start', { SpeedMult: 2 }), stat('packhorse', 'Packhorse', { CarryWeight: 20 }), stat('runner_lungs', 'Runner’s Lungs', { Stamina: 15 })],
    [stat('long_legs', 'Long Legs', { SpeedMult: 2, Stamina: 5 }), stat('strong_back', 'Strong Back', { CarryWeight: 25 }), stat('second_breath', 'Second Breath', { Stamina: 20 })],
    [stat('road_runner', 'Road Runner', { SpeedMult: 3 }), stat('long_haul', 'Long Haul', { CarryWeight: 30 }), stat('marathon', 'Marathon', { Stamina: 25 })],
    [stat('swift', 'Swift', { SpeedMult: 3, Stamina: 5 }), stat('tough_legs', 'Tough Legs', { CarryWeight: 25, Health: 15 }), stat('iron_wind', 'Iron Wind', { Stamina: 30 })],
    [stat('courier', 'Courier', { SpeedMult: 5 }), stat('mule', 'Mule', { CarryWeight: 45 }), stat('untiring', 'Untiring', { Stamina: 40 })]
  ]),
  acrobatics: statTiers('spring', 'Spring', 'JumpingBonus', 15, 'You jump higher', [[], [perk('soft_landing', 'Soft Landing', 'Cushioned', 'Half damage from falling.')]], [
    [stat('spring_legs', 'Spring Legs', { JumpingBonus: 10 }), stat('quick_start', 'Quick Start', { SpeedMult: 2 }), stat('nimble', 'Nimble', { Stamina: 15 })],
    [stat('springy', 'Springy', { JumpingBonus: 10, Stamina: 5 }), stat('roll_away', 'Roll Away', { Health: 10, SpeedMult: 2 }), stat('sure_grip', 'Sure Grip', { Stamina: 20 })],
    [stat('high_leap', 'High Leap', { JumpingBonus: 15 }), stat('tumbler', 'Tumbler', { Health: 20 }), stat('ledge_walker', 'Ledge Walker', { Stamina: 15, CarryWeight: 15 })],
    [stat('great_leap', 'Great Leap', { JumpingBonus: 20 }), stat('catlike', 'Catlike', { SpeedMult: 4 }), stat('limber', 'Limber', { Stamina: 30 })],
    [stat('skywalker', 'Skywalker', { JumpingBonus: 30 }), stat('unhurt', 'Unhurt', { Health: 25, SpeedMult: 2 }), stat('mountain_goat', 'Mountain Goat', { Stamina: 25, CarryWeight: 25 })]
  ]),

  // ── Magic ────────────────────────────────────────────────────────────────
  alteration: magicTiers('alteration', [
    [perk('alteration_dual_casting', 'Alteration Dual Casting', 'AlterationDualCasting', 'Cast Alteration with both hands for a stronger spell.')], [], [perk('stability', 'Stability', 'Stability', 'Alteration spells last longer.')], [], []
  ], [
    [stat('alt_hale', 'Hale', { Health: 15 }), stat('alt_focus', 'Focus', { Magicka: 15 }), stat('alt_calm', 'Calm Mind', { Magicka: 10, Stamina: 5 })],
    [stat('alt_bark', 'Oaken Skin', { Health: 20 }), stat('alt_well', 'Deep Well', { Magicka: 20 }), perk('alt_resist_1', 'Magic Resistance I', 'MagicResistance30', 'Resist 10% of magic.')],
    [stat('alt_iron', 'Iron Skin', { Health: 25 }), stat('alt_well_2', 'Deeper Well', { Magicka: 25 }), perk('alt_resist_2', 'Magic Resistance II', 'MagicResistance50', 'Resist 20% of magic.')],
    [stat('alt_stone', 'Stoneskin', { Health: 30 }), stat('alt_well_3', 'Wellspring', { Magicka: 30 }), perk('alt_resist_3', 'Magic Resistance III', 'MagicResistance70', 'Resist 30% of magic.')],
    [stat('alt_ebony', 'Ebony Skin', { Health: 40 }), stat('alt_archmage', 'Archmage', { Magicka: 40 }), perk('atronach', 'Atronach', 'atronach', 'Absorb part of the spells that hit you.')]
  ]),
  restoration: magicTiers('restoration', [
    [perk('restoration_dual_casting', 'Restoration Dual Casting', 'RestorationDualCasting', 'Cast Restoration with both hands for a stronger spell.')], [perk('recovery_1', 'Recovery I', 'Recovery30', 'Magicka comes back faster.')], [], [perk('recovery_2', 'Recovery II', 'Recovery50', 'Magicka comes back faster still.')], []
  ], [
    [perk('regeneration', 'Regeneration', 'Regeneration', 'Healing spells heal more.'), stat('res_guard', 'Guarding Light', { Health: 15 }), stat('res_breath', 'Steady Breath', { Stamina: 15 })],
    [stat('res_care', 'Tender Care', { Magicka: 20 }), stat('res_zeal', 'Zeal', { Health: 10, Stamina: 10 }), perk('respite', 'Respite', 'Respite', 'Healing spells also restore stamina.')],
    [stat('res_well', 'Deep Well', { Magicka: 25 }), perk('ward_absorb', 'Ward Absorb', 'wardAbsorb', 'Wards recharge your magicka when hit.'), stat('res_vigor', 'Vigor', { Health: 15, Stamina: 10 })],
    [stat('res_mercy', 'Mercy', { Magicka: 30 }), stat('res_faith', 'Armor of Faith', { Health: 30 }), perk('necromage', 'Necromage', 'Necromage', 'Spells work better against the undead.')],
    [stat('res_archmage', 'Archmage', { Magicka: 40 }), stat('res_crusader', 'Crusader', { Health: 20, Stamina: 20 }), perk('avoid_death', 'Avoid Death', 'AvoidDeath', 'Once a day, heal when near death.')]
  ]),
  destruction: magicTiers('destruction', [
    [perk('destruction_dual_casting', 'Destruction Dual Casting', 'DestructionDualCasting', 'Cast Destruction with both hands for a stronger spell.')], [], [perk('rune_master', 'Rune Master', 'RuneMaster', 'Runes can be placed much farther away.')], [perk('impact', 'Impact', 'Impact', 'Dual-cast Destruction staggers.')], []
  ], [
    [perk('augmented_flames', 'Augmented Flames', 'AugmentedFlames', 'Fire spells are stronger.'), perk('augmented_frost', 'Augmented Frost', 'AugmentedFrost', 'Frost spells are stronger.'), perk('augmented_shock', 'Augmented Shock', 'AugmentedShock', 'Shock spells are stronger.')],
    [stat('dest_ember', 'Ember Heart', { Magicka: 10, Health: 10 }), stat('dest_rime', 'Rime Heart', { Health: 20 }), stat('dest_well', 'Storm Well', { Magicka: 20 })],
    [perk('intense_flames', 'Intense Flames', 'IntenseFlames', 'Fire can make foes flee.'), perk('deep_freeze', 'Deep Freeze', 'DeepFreeze', 'Frost can paralyze.'), perk('disintegrate', 'Disintegrate', 'Disintegrate', 'Shock can disintegrate the weak.')],
    [perk('augmented_flames_2', 'Augmented Flames II', 'AugmentedFlames60', 'Fire spells are stronger still.'), perk('augmented_frost_2', 'Augmented Frost II', 'AugmentedFrost60', 'Frost spells are stronger still.'), perk('augmented_shock_2', 'Augmented Shock II', 'AugmentedShock60', 'Shock spells are stronger still.')],
    [stat('dest_inferno', 'Inferno', { Magicka: 25, Health: 15 }), stat('dest_hale', 'Glacier', { Magicka: 10, Health: 30 }), stat('dest_archmage', 'Tempest', { Magicka: 40 })]
  ]),
  illusion: magicTiers('illusion', [
    [perk('illusion_dual_casting', 'Illusion Dual Casting', 'IllusionDualCasting', 'Cast Illusion with both hands for a stronger spell.')], [perk('kindred_mage', 'Kindred Mage', 'KindredMage', 'Illusion works on stronger people.')], [], [], [perk('master_of_the_mind', 'Master of the Mind', 'MasterOfTheMind', 'Illusion works on the undead, daedra and automatons.')]
  ], [
    [perk('animage', 'Animage', 'Animage', 'Illusion works on stronger animals.'), stat('ill_dread', 'Dread', { Health: 15 }), stat('ill_hush', 'Hush', { SpeedMult: 3 })],
    [perk('hypnotic_gaze', 'Hypnotic Gaze', 'HypnoticGaze', 'Calm spells work on stronger people.'), stat('ill_whisper', 'Whispers', { Magicka: 20 }), stat('ill_mist', 'Mist', { Stamina: 20 })],
    [stat('ill_charm', 'Charm', { Magicka: 25 }), perk('aspect_of_terror', 'Aspect of Terror', 'AspectOfTerror', 'Fear spells work on stronger people.'), perk('quiet_casting', 'Quiet Casting', 'QuietCasting', 'Your spells make no sound.')],
    [stat('ill_well', 'Deep Well', { Magicka: 30 }), perk('rage', 'Rage', 'Rage', 'Frenzy spells work on stronger people.'), stat('ill_shade', 'Shade', { Magicka: 15, SpeedMult: 3 })],
    [stat('ill_archmage', 'Archmage', { Magicka: 40 }), stat('ill_horror', 'Horror', { Health: 20, Magicka: 20 }), stat('ill_ghost', 'Ghostwalk', { Magicka: 15, SpeedMult: 5 })]
  ]),
  conjuration: magicTiers('conjuration', [
    [perk('conjuration_dual_casting', 'Conjuration Dual Casting', 'ConjurationDualCasting', 'Dual-cast summons last longer.')], [perk('summoner_1', 'Summoner I', 'Summoner30', 'Summon from twice as far.')], [], [perk('summoner_2', 'Summoner II', 'Summoner70', 'Summon from three times as far.')], []
  ], [
    [stat('conj_focus', 'Focus', { Magicka: 15 }), perk('mystic_binding', 'Mystic Binding', 'MysticBinding', 'Bound weapons hit harder.'), perk('necromancy', 'Necromancy', 'Necromancy', 'Raised dead last longer.')],
    [perk('atromancy', 'Atromancy', 'Atromancy', 'Atronachs last twice as long.'), perk('soul_stealer', 'Soul Stealer', 'SoulStealer', 'Bound weapons trap souls.'), stat('conj_grave', 'Grave Chill', { Health: 10, Magicka: 10 })],
    [stat('conj_well', 'Deep Well', { Magicka: 25 }), stat('conj_blade', 'Phantom Edge', { Health: 10, Stamina: 15 }), perk('dark_souls', 'Dark Souls', 'DarkSouls', 'Raised dead are tougher.')],
    [perk('elemental_potency', 'Elemental Potency', 'ElementalPotency', 'Atronachs are stronger.'), perk('oblivion_binding', 'Oblivion Binding', 'OblivionBinding', 'Bound weapons banish summons.'), stat('conj_bone', 'Bone Ward', { Health: 30 })],
    [perk('twin_souls', 'Twin Souls', 'TwinSouls', 'Keep two summons at once.'), stat('conj_knight', 'Bound Knight', { Health: 20, Stamina: 20 }), stat('conj_archmage', 'Lord of the Dead', { Health: 15, Magicka: 25 })]
  ]),
  nature: [
    [[stat('wild_stride', 'Wild Stride', { Stamina: 15 }), stat('green_well', 'Green Well', { Magicka: 15 }), stat('seedling', 'Seedling', { Health: 15 })]],
    [[perk('nature_summoner', 'Call of the Wild', 'Summoner30', 'Beasts can be called from twice as far.'), perk('nature_regeneration', 'Mending Sap', 'Regeneration', 'Healing spells heal more.'), stat('barkskin', 'Barkskin', { Health: 20 })]],
    [[stat('pack_runner', 'Pack Runner', { Stamina: 10, SpeedMult: 3 }), stat('verdant_well', 'Verdant Well', { Magicka: 25 }), perk('nature_stability', 'Deep Roots', 'Stability', 'Alteration spells last longer.')]],
    [[stat('alpha', 'Alpha', { Health: 15, Stamina: 15 }), perk('nature_recovery', 'Spring Rain', 'Recovery30', 'Magicka comes back faster.'), stat('heartwood', 'Heartwood', { Health: 30 })]],
    [[perk('nature_twin_souls', 'Pack Leader', 'TwinSouls', 'Keep two beasts at once.'), stat('elder_grove', 'Elder Grove', { Magicka: 40 }), stat('ancient_oak', 'Ancient Oak', { Health: 40 })]]
  ].map(([picks], i) => tier(`${TIERS[i].name} Druid: ${natureSpells(TIERS[i].key)}.`, [mark(`nature_${TIERS[i].key}`, `${TIERS[i].name} Druid`, `${TIERS[i].name} Nature spells answer you.`)], picks)),
  shamanism: [
    ['Eye of the All-Maker, Visions of Opportunity and Create Water Totem can be taught to you', [stat('totem_carver', 'Totem Carver', { CarryWeight: 15 }), stat('spirit_well', 'Spirit Well', { Magicka: 15 }), stat('hunters_breath', "Hunter's Breath", { Stamina: 15 })]],
    ['Stave of Ferocity, Spirit Fire and Create Tree Totem can be taught to you', [perk('shaman_summoner', 'Far Calling', 'Summoner30', 'Totems and fylgjas can be called from twice as far.'), perk('shaman_recovery', 'Recovery', 'Recovery30', 'Magicka comes back faster.'), stat('stone_hide', 'Stone Hide', { Health: 20 })]],
    ['Fissure, Visions of Healing and Summon Wind Fylgja can be taught to you', [perk('shaman_stability', 'Stability', 'Stability', 'Alteration spells last longer.'), stat('deep_spirit', 'Deep Spirit', { Magicka: 25 }), stat('wolf_blood', 'Wolf Blood', { Stamina: 10, SpeedMult: 3 })]],
    ['Stave of Binding, Spirit Storm and Create Earth Totem can be taught to you', [stat('earth_bound', 'Earthbound', { Health: 15, Magicka: 15 }), stat('far_sight', 'Far Sight', { Magicka: 30 }), stat('all_maker_vigor', "All-Maker's Vigor", { Health: 30 })]],
    ['Sacred Hearth, Shield of Awe and Summon Sun Fylgja', [stat('elder_totems', 'Elder Totems', { Health: 20, Magicka: 20 }), stat('elder_well', 'Elder Well', { Magicka: 40 }), stat('elder_hale', 'Elder Hale', { Health: 25, Stamina: 15 })]]
  ].map(([line, picks], i) => tier(`${TIERS[i].name} Shaman: ${line}.`, [mark(`shaman_${TIERS[i].key}`, `${TIERS[i].name} Shaman`, `${TIERS[i].name} Skaal spells can be learned.`)], picks)),

  // ── Professions ──────────────────────────────────────────────────────────
  outfitter: craftTiers(['hide, leather and fur gear and plain clothes', 'scaled and imperial light armor and fine clothes', 'elven and chitin light armor', 'elven gilded and quicksilver light armor', 'glass and glacial crystal light armor; dragonscale at Legendary'], [
    [stat('pack_frame', 'Pack Frame', { CarryWeight: 10 })],
    [perk('advanced_armors', 'Advanced Armors', 'AdvancedArmors', 'Work on scaled gear.')],
    [perk('elven_smithing', 'Elven Craft', 'ElvenSmithing', 'Work on elven gear.')],
    [perk('arcane_tailor', 'Arcane Tailor', 'ArcaneBlacksmith', 'Work on enchanted gear.')],
    [perk('glass_smithing', 'Glass Craft', 'GlassSmithing', 'Work on glass gear.')]
  ], [
    [bonus('thrifty_cut', 'Thrifty Cut', { 'save.clothing': 10 }), bonus('clean_seams', 'Clean Seams', { 'save.armor': 5 }), bonus('good_hides', 'Good Hides', { 'extra.leather': 10 })],
    [stat('nimble_fingers', 'Nimble Fingers', { Stamina: 15 }, { exp: 5 }), bonus('pattern_book', 'Pattern Book', { exp: 10 }), stat('saddlebags', 'Saddlebags', { CarryWeight: 25 })],
    [bonus('fine_thread', 'Fine Thread', { 'save.clothing': 15 }), bonus('hard_leather', 'Hard Leather', { 'save.armor': 5 }, { Health: 10 }), bonus('strong_brine', 'Strong Brine', { 'extra.leather': 15 })],
    [bonus('court_tailor', 'Court Tailor', { exp: 10 }, { Stamina: 15 }), bonus('scale_setter', 'Scale Setter', { 'save.armor': 10 }), stat('tanner_back', 'Tanner’s Back', { CarryWeight: 35 })],
    [bonus('master_tailor', 'Master Tailor', { 'save.clothing': 25 }), bonus('master_leather', 'Master Leatherworker', { 'save.armor': 10 }, { Health: 15 }), bonus('master_packer', 'Master Tanner', { 'extra.leather': 25 })]
  ]),
  metal_worker: craftTiers(['iron armor and weapons', 'steel and corundum armor and weapons', 'dwarven, silver and moonstone armor and weapons', 'orcish and steel plate armor and orcish weapons', `${EBONY ? 'ebony armor and weapons, ' : ''}glass weapons and glacial crystal armor; dragonplate and dragonbone at Legendary`], [
    [stat('forge_back', 'Forge Back', { CarryWeight: 20 })],
    [perk('steel_smithing', 'Steel Smithing', 'SteelSmithing', 'Work on steel gear.')],
    [perk('dwarven_smithing', 'Dwarven Smithing', 'DwarvenSmithing', 'Work on dwarven gear.'), stat('forge_lungs', 'Forge Lungs', { Stamina: 20 })],
    [perk('orcish_smithing', 'Orcish Smithing', 'OrcishSmithing', 'Work on orcish gear.'), perk('plate_smithing', 'Plate Smithing', 'AdvancedArmors', 'Work on steel plate.'), perk('arcane_blacksmith', 'Arcane Blacksmith', 'ArcaneBlacksmith', 'Work on enchanted gear.')],
    [perk('ebony_smithing', EBONY ? 'Ebony Smithing' : 'Master Smithing', 'EbonySmithing', EBONY ? 'Work on ebony gear.' : 'Work on Master gear.'), stat('anvil_arms', 'Anvil Arms', { CarryWeight: 30 })]
  ], [
    [bonus('blade_blank', 'Blade Blanks', { 'save.weapon': 5 }), bonus('plate_blank', 'Plate Blanks', { 'save.armor': 5 }), bonus('clean_smelt', 'Clean Smelt', { 'extra.ingot': 10 })],
    [bonus('sword_school', 'Weapon Patterns', { exp: 10 }), bonus('armor_school', 'Armor Patterns', { exp: 10 }), stat('ore_shoulders', 'Ore Shoulders', { CarryWeight: 25 })],
    [bonus('true_edge', 'True Edge', { 'save.weapon': 5 }, { Stamina: 10 }), bonus('close_rivets', 'Close Rivets', { 'save.armor': 5 }, { Health: 10 }), bonus('hot_furnace', 'Hot Furnace', { 'extra.ingot': 10 }, { Health: 10 })],
    [bonus('folded_steel', 'Folded Steel', { 'save.weapon': 10 }), bonus('layered_plate', 'Layered Plate', { 'save.armor': 10 }), stat('furnace_skin', 'Furnace Skin', { Health: 25, CarryWeight: 10 })],
    [bonus('master_weaponsmith', 'Master Weaponsmith', { 'save.weapon': 10 }, { Stamina: 15 }), bonus('master_armorer', 'Master Armorer', { 'save.armor': 10 }, { Health: 15 }), bonus('master_founder', 'Master Founder', { 'extra.ingot': 25 })]
  ]),
  carpenter: craftTiers(['wooden bows, arrows and wood goods', 'steel-tipped arrows and imperial bows', 'elven and dwarven bows and arrows', 'orcish bows and arrows', `${EBONY ? 'glass and ebony' : 'glass'} bows and arrows; dragonbone at Legendary`], [
    [stat('woodsman_back', 'Woodsman’s Back', { CarryWeight: 20 })],
    [stat('steady_saw', 'Steady Saw', { Stamina: 10 })],
    [stat('logger', 'Logger', { CarryWeight: 20 })],
    [stat('carpenter_wind', 'Wind', { Stamina: 15 })],
    [stat('great_hauler', 'Great Hauler', { CarryWeight: 30 })]
  ], [
    [bonus('good_stave', 'Good Staves', { 'save.bow': 10 }), bonus('feather_eye', 'Feather Eye', { 'extra.ammo': 20 }), bonus('axe_arm', 'Axe Arm', { 'gather.wood': 10 })],
    [bonus('bow_patterns', 'Bow Patterns', { exp: 10 }), bonus('straight_shafts', 'Straight Shafts', { 'save.ammo': 10 }), stat('timber_hauler', 'Timber Hauler', { CarryWeight: 25 })],
    [bonus('laminated_limbs', 'Laminated Limbs', { 'save.bow': 10 }, { Stamina: 10 }), bonus('fast_fletching', 'Fast Fletching', { 'extra.ammo': 30 }), bonus('carpenter_hale', 'Long Swing', { 'gather.wood': 15 })],
    [bonus('joiner', 'Joiner', { 'save.wood': 25 }), bonus('hard_points', 'Hard Points', { 'save.ammo': 15 }), stat('master_hauler', 'Hauler', { CarryWeight: 35 })],
    [bonus('master_bowyer', 'Master Bowyer', { 'save.bow': 20 }), bonus('master_fletcher', 'Master Fletcher', { 'extra.ammo': 50 }), bonus('carpenter_oak', 'Heart of Oak', { 'gather.wood': 25 }, { Health: 15 })]
  ]),
  alchemist: FIVE.map((i) => {
    const r = rank(i, 'alchemist', 'Alchemist', 'Alchemist', `Potions and poisons you mix are ${pct(i)} stronger.`);
    const picks = [
      [perk('physician', 'Physician', 'Physician', 'Healing potions you mix are stronger.'), stat('alch_hale', 'Iron Stomach', { Health: 15 }), perk('green_thumb', 'Green Thumb', 'GreenThumb', 'Gather two ingredients from plants.')],
      [perk('benefactor', 'Benefactor', 'Benefactor', 'Helpful potions you mix are stronger.'), perk('poisoner', 'Poisoner', 'Poisoner', 'Poisons you mix are stronger.'), stat('herb_basket', 'Herb Basket', { CarryWeight: 25 })],
      [stat('bedside', 'Bedside Manner', { Magicka: 15 }, { exp: 5 }), perk('concentrated_poison', 'Concentrated Poison', 'ConcentratedPoison', 'A poison lasts two hits.'), perk('experimenter', 'Experimenter', 'Experimenter50', 'Learn more effects when tasting ingredients.')],
      [perk('purity', 'Purity', 'Purity', 'Potions lose their harmful effects.'), perk('snakeblood', 'Snakeblood', 'Snakeblood', 'Resist half of all poison.'), stat('alch_well', 'Field Notes', { CarryWeight: 20 }, { exp: 10 })],
      [stat('alch_archmage', 'Clear Mind', { Magicka: 30, Health: 10 }), stat('assassin_brew', "Assassin's Brew", { Stamina: 25, SpeedMult: 3 }), perk('experimenter_2', 'Experimenter III', 'Experimenter90', 'Learn every effect when tasting ingredients.')]
    ][i];
    return tier(`${r.name}: potions and poisons you mix are ${pct(i)} stronger.`, [r], picks);
  }),
  enchanter: FIVE.map((i) => {
    const r = rank(i, 'enchanter', 'Enchanter', 'Enchanter', `Enchantments you make are ${pct(i)} stronger.`);
    const auto = [[], [], [], [], [perk('extra_effect', 'Extra Effect', 'ExtraEffect', 'Put two enchantments on one item.')]][i];
    const picks = [
      [perk('fire_enchanter', 'Fire Enchanter', 'FireEnchanter', 'Fire enchantments are stronger.'), stat('ench_thread', 'Runed Thread', { Magicka: 15 }), perk('soul_squeezer', 'Soul Squeezer', 'SoulSqueezer', 'Soul gems recharge weapons more.')],
      [perk('frost_enchanter', 'Frost Enchanter', 'FrostEnchanter', 'Frost enchantments are stronger.'), perk('insightful_enchanter', 'Insightful Enchanter', 'InsightfulEnchanter', 'Skill enchantments on armor are stronger.'), stat('ench_study', 'Soul Study', { Magicka: 10 }, { exp: 10 })],
      [perk('storm_enchanter', 'Storm Enchanter', 'StormEnchanter', 'Shock enchantments are stronger.'), stat('ench_ward', 'Warded Cloth', { Health: 25 }), perk('soul_siphon', 'Soul Siphon', 'SoulSiphon', 'Killing with an enchanted weapon recharges it.')],
      [stat('ench_blade', 'Runeblade', { Health: 15, Stamina: 15 }), perk('corpus_enchanter', 'Corpus Enchanter', 'CorpusEnchanter', 'Health, magicka and stamina enchantments are stronger.'), stat('ench_well', 'Deep Well', { Magicka: 30 })],
      [stat('ench_war', 'War Runes', { Stamina: 25, Health: 15 }), stat('ench_aegis', 'Living Ward', { Health: 25, Magicka: 15 }), stat('ench_archmage', 'Keeper of Souls', { Magicka: 40 })]
    ][i];
    return tier(`${r.name}: enchantments you make are ${pct(i)} stronger.`, [r, ...auto], picks);
  }),
  farmer: statTiers('field_hands', 'Field Hands', 'Health', 10, 'Hard work hardens you', [], [
    [bonus('sowing', 'Good Grain', { 'extra.flour': 20 }), stat('drover_pack', 'Drover', { CarryWeight: 25 }), stat('early_riser', 'Early Riser', { Stamina: 15 })],
    [bonus('good_harvest', 'Good Harvest', { exp: 10 }), stat('road_legs', 'Road Legs', { SpeedMult: 3 }), stat('sun_worn', 'Sun-worn', { Stamina: 15, Health: 5 })],
    [bonus('crop_rotation', 'Fine Stones', { 'extra.flour': 30 }), stat('animal_husbandry', 'Beasts of Burden', { CarryWeight: 30 }), stat('long_days', 'Long Days', { Stamina: 25 })],
    [bonus('mill_wright', 'Millwright', { 'save.flour': 20 }), stat('plough_arms', 'Plough Arms', { Stamina: 15, CarryWeight: 20 }), stat('home_cooking', 'Hearty', { Health: 25 })],
    [bonus('granary', 'Granary', { 'extra.flour': 50 }), stat('cattle_baron', 'Cattle Trail', { CarryWeight: 30, SpeedMult: 3 }), stat('hearth_heart', 'Hearth Heart', { Health: 20, Stamina: 20 })]
  ]),
  innkeeper: FIVE.map((i) => {
    const n = 10 * (i + 1);
    const pot = node(`big_pot_${i + 1}`, `Big Pot ${ROMAN[i]}`, { bonus: { 'extra.food': 10, 'extra.drink': 10 }, effect: '' });
    pot.effect = `${n}% chance of one more when you cook or brew.`;
    const picks = [
      [bonus('kitchen_hand', 'Kitchen Hand', { 'save.food': 10 }), bonus('brew_hand', 'Brew Hand', { 'save.drink': 10 }), stat('hearty', 'Hearty', { Health: 15 })],
      [bonus('recipe_book', 'Recipe Book', { exp: 10 }), bonus('cellar_book', 'Cellar Book', { exp: 10 }), stat('keg_carrier', 'Keg Carrier', { CarryWeight: 25 })],
      [bonus('full_pantry', 'Full Pantry', { 'extra.food': 10 }), bonus('deep_cellar', 'Deep Cellar', { 'extra.drink': 10 }), stat('late_nights', 'Late Nights', { Stamina: 25 })],
      [bonus('no_waste', 'No Waste', { 'save.food': 15 }), bonus('fine_malt', 'Fine Malt', { 'save.drink': 15 }), stat('bouncer', 'Bouncer', { Health: 20, Stamina: 10 })],
      [bonus('master_cook', 'Master Cook', { 'extra.food': 20, 'save.food': 10 }), bonus('master_brewer', 'Master Brewer', { 'extra.drink': 20, 'save.drink': 10 }), stat('host', 'Host', { Health: 25, Stamina: 15 })]
    ][i];
    return tier(`${pot.name}: ${n}% chance of one more when you cook or brew.`, [pot], picks);
  }),
  hunter: statTiers('tracker', 'Tracker', 'Stamina', 10, 'Days in the wild', [], [
    [bonus('angling', 'Patient', { 'gather.fish': 15 }), stat('field_dressing', 'Game Bag', { CarryWeight: 20 }), stat('stalker', 'Stalker', { SpeedMult: 2, Stamina: 5 })],
    [stat('river_legs', 'River Legs', { Health: 20 }), stat('clean_pelts', 'Pelt Bundles', { CarryWeight: 25 }), stat('trail_sense', 'Trail Sense', { SpeedMult: 3 })],
    [bonus('deep_water', 'Long Lines', { 'gather.fish': 20 }), stat('weathered', 'Weathered', { Health: 15, CarryWeight: 15 }), bonus('old_tracks', 'Old Tracks', { exp: 10 })],
    [bonus('good_bait', 'Good Bait', { exp: 10 }, { Stamina: 10 }), stat('trophy_hunter', 'Trophy Hunter', { CarryWeight: 35 }), stat('pathfinder', 'Pathfinder', { SpeedMult: 4 })],
    [bonus('master_fisher', 'Master Fisher', { 'gather.fish': 35 }), stat('master_hunter', 'Game Cart', { CarryWeight: 45 }), stat('wild_heart', 'Wild Heart', { Health: 15, SpeedMult: 4 })]
  ]),
  beast_tamer: statTiers('steady_hand', 'Steady Hand', 'Health', 10, 'Bites and kicks harden you', [], [
    [bonus('soft_voice', 'Soft Voice', { 'tame.chance': 5 }), bonus('milk_pail', 'Milk Pail', { 'gather.milk': 25 }), stat('feed_bag', 'Feed Bag', { CarryWeight: 20 })],
    [bonus('slow_steps', 'Slow Steps', { 'tame.chance': 5 }), stat('herder_legs', 'Herder', { Stamina: 20 }), stat('pack_runner', 'Pack Runner', { SpeedMult: 3 })],
    [bonus('calm_eyes', 'Calm Eyes', { 'tame.chance': 5 }), bonus('good_pasture', 'Good Pasture', { 'gather.milk': 35 }), stat('scarred', 'Scarred', { Health: 25 })],
    [bonus('known_scent', 'Known Scent', { exp: 10 }, { Stamina: 10 }), stat('cattle_drive', 'Cattle Drive', { CarryWeight: 35 }), stat('hunt_leader', 'Hunt Leader', { Health: 15, Stamina: 15 })],
    [bonus('beast_friend', 'Friend of Beasts', { 'tame.chance': 10 }), bonus('fine_herd', 'Fine Herd', { 'gather.milk': 40 }, { Stamina: 15 }), stat('alpha', 'Leader of the Pack', { Health: 25, Stamina: 15 })]
  ]),
  prospector: statTiers('hauler', 'Ore Hauler', 'CarryWeight', 15, 'You haul more ore', [], [
    [bonus('stone_reader', 'Stone Reader', { 'gather.ore': 10 }), stat('ore_sack', 'Ore Sack', { CarryWeight: 15 }), stat('pick_arm', 'Pick Arm', { Health: 15 })],
    [bonus('rich_veins', 'Vein Lore', { exp: 10 }), stat('cart_pusher', 'Cart Pusher', { CarryWeight: 20 }), stat('rockfall', 'Rockfall', { Health: 20 })],
    [bonus('gem_finder', 'Sharp Pick', { 'gather.ore': 15 }), stat('tunnel_rat', 'Tunnel Rat', { CarryWeight: 15, Stamina: 15 }), stat('iron_lungs', 'Iron Lungs', { Stamina: 25 })],
    [stat('deep_breath', 'Deep Breath', { Stamina: 30 }), stat('bedrock_back', 'Bedrock Back', { CarryWeight: 30 }), stat('bedrock', 'Bedrock', { Health: 30 })],
    [bonus('deep_veins', 'Deep Veins', { 'gather.ore': 30 }), stat('motherlode', 'Motherlode', { CarryWeight: 45 }), stat('mountain_heart', 'Mountain Heart', { Health: 25, Stamina: 15 })]
  ])
};

module.exports = { SKILL_TIERS, PATHS, AV_LABELS };
