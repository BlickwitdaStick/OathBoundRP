'use strict';

/**
 * Classes: what two skills at Adept open. One at a time, taken and changed at
 * a temple (skills-service.js); class-service.js is what they do.
 *
 * needs: each entry is a list of skill codes, one of which must be at Adept.
 * armor: what must be worn on the body for the perk ('none' = no heavy or
 * light armor at all); weapon: the skill of the weapon in hand.
 */

const skills = require('./skills');

const LEVEL = skills.TIERS.find((t) => t.key === 'adept').min;
const MAGIC = Object.freeze(skills.SKILLS.filter((s) => s.category === 'magic').map((s) => s.code));

const c = (code, name, perk, gear = {}, needs = null) => Object.freeze({ code, name, perk, ...gear, needs });

const GROUPS = Object.freeze([
  {
    code: 'heavy_blade', needs: [['one_handed'], ['heavy_armor']], classes: [
      c('knight', 'Knight', 'While you block, members of your holdstone close to you take 10% less damage.', { armor: 'heavy_armor' }),
      c('paladin', 'Paladin', 'You deal 20% more damage to the undead and Daedra.', { armor: 'heavy_armor', weapon: 'one_handed' }),
      c('warrior', 'Warrior', 'Below a third of your health, your hits deal 10% more damage.', { armor: 'heavy_armor', weapon: 'one_handed' })
    ]
  },
  {
    code: 'heavy_greatweapon', needs: [['two_handed'], ['heavy_armor']], classes: [
      c('crusader', 'Crusader', 'Killing an undead or a Daedra gives you back 20% of your health.', { armor: 'heavy_armor', weapon: 'two_handed' }),
      c('champion', 'Champion', 'You deal 10% more damage while two or more enemies are fighting you.', { armor: 'heavy_armor', weapon: 'two_handed' }),
      c('barbarian', 'Barbarian', 'Each hit you take adds 3% to your damage for 8 seconds, up to 12%.', { armor: 'heavy_armor', weapon: 'two_handed' })
    ]
  },
  {
    code: 'light_blade', needs: [['one_handed'], ['light_armor']], classes: [
      c('rogue', 'Rogue', 'Hits from behind deal 15% more damage.', { armor: 'light_armor', weapon: 'one_handed' }),
      c('agent', 'Agent', 'You deal 10% more damage to anyone at full health.', { armor: 'light_armor', weapon: 'one_handed' }),
      c('blademaster', 'Blademaster', 'You deal 10% more damage while only one enemy is fighting you.', { armor: 'light_armor', weapon: 'one_handed' })
    ]
  },
  {
    code: 'light_bow', needs: [['archery'], ['light_armor']], classes: [
      c('archer', 'Archer', 'Your arrows deal 10% more damage to targets more than 25 metres away.', { armor: 'light_armor', weapon: 'archery' }),
      c('scout', 'Scout', 'You run 5% faster, and 10% faster out of combat.', { armor: 'light_armor' }),
      c('ranger', 'Ranger', 'Your arrows deal 20% more damage to animals and beasts.', { armor: 'light_armor', weapon: 'archery' })
    ]
  },
  {
    code: 'light_shadow', needs: [['stealth'], ['light_armor']], classes: [
      c('thief', 'Thief', 'A lockpick that would break has a 25% chance to hold.', { armor: 'light_armor' }),
      c('assassin', 'Assassin', 'Your sneak attacks deal 15% more damage.', { armor: 'light_armor' }),
      c('infiltrator', 'Infiltrator', 'You sneak 15% faster.', { armor: 'light_armor' })
    ]
  },
  {
    code: 'fists', needs: [['unarmed'], ['acrobatics', 'athletics']], classes: [
      c('monk', 'Monk', 'You take 10% less damage while you wear no armor.', { armor: 'none' }),
      c('acrobat', 'Acrobat', 'Falling hurts you half as much.'),
      c('brawler', 'Brawler', 'Every fifth punch in a row staggers whoever you hit.', { weapon: 'unarmed' })
    ]
  },
  {
    code: 'robes', needs: [MAGIC, ['mage_armor']], classes: [
      c('sorcerer', 'Sorcerer', '10% of the magic damage that hits you comes back to you as magicka.', { armor: 'none' }),
      c('mage', 'Mage', 'Your magicka comes back 20% faster.', { armor: 'none' }),
      c('healer', 'Healer', 'Your healing on others is 20% stronger.', { armor: 'none' }, [['restoration'], ['mage_armor']])
    ]
  },
  {
    code: 'spellblade', needs: [MAGIC, ['one_handed']], classes: [
      c('spellsword', 'Spellsword', 'Your next hit within 10 seconds of casting a spell deals 15% more damage.', { weapon: 'one_handed' }),
      c('battlemage', 'Battlemage', 'Each hit with your weapon gives you back 5 magicka.', { weapon: 'one_handed' }),
      c('witchhunter', 'Witchhunter', 'You take 10% less damage from spells and deal 15% more to summons.', { weapon: 'one_handed' })
    ]
  }
]);

const BY_CODE = new Map(GROUPS.flatMap((g) => g.classes.map((k) => [k.code, Object.freeze({ ...k, group: g.code, needs: k.needs || g.needs })])));

function getClass(code) { return BY_CODE.get(String(code || '').toLowerCase()) || null; }

/**
 * @param {Array<string[]>} needs
 * @param {(code: string) => number} levelOf 0 for a skill the character does not have
 * @returns {Array<{code: string|null, name: string, level: number, ok: boolean}>}
 */
function requirements(needs, levelOf) {
  return needs.map((codes) => {
    const best = codes.map((code) => ({ code, level: levelOf(code) || 0 })).sort((a, b) => b.level - a.level)[0];
    const name = codes === MAGIC ? 'A school of magic' : codes.map((code) => skills.getSkill(code).name).join(' or ');
    return { code: best.level ? best.code : null, name, level: best.level, ok: best.level >= LEVEL };
  });
}

function isOpen(klass, levelOf) { return requirements(klass.needs, levelOf).every((r) => r.ok); }

const ARMOR_TEXT = { heavy_armor: 'heavy armor on your body', light_armor: 'light armor on your body' };
const WEAPON_TEXT = { one_handed: 'a one-handed weapon', two_handed: 'a two-handed weapon', archery: 'a bow or crossbow', unarmed: 'your fists' };

/** "Works with heavy armor on your body and a one-handed weapon." or null. */
function gearText(klass) {
  if (klass.armor === 'none') return 'Works without heavy or light armor.';
  const parts = [ARMOR_TEXT[klass.armor], WEAPON_TEXT[klass.weapon]].filter(Boolean);
  return parts.length ? `Works with ${parts.join(' and ')}.` : null;
}

module.exports = { LEVEL, GROUPS, getClass, requirements, isOpen, gearText };
