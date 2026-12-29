'use strict';

/**
 * core/first-aid.js — injuries and what treats them (pure)
 *
 * Blade and Blunt injures a player who is hit hard while low on health: a
 * Minor, Major or Critical Injury that lowers their maximum health (GAME).
 * A hit can also open a wound or break a limb (WOUNDS), decided by the server.
 * Beside those a player can choose injuries for a scene, like scars
 * (core/scars.js); the text is built from these lists only. The items are made by
 * tools/crafting/build-first-aid.js. Players own them: never change an id.
 */

/** Most injuries one character has at a time. */
const MAX_INJURIES = 6;

const PLUGIN = 'Oathbound_Misc.esp';
const ITEMS = Object.freeze({
  bandage: { local: 0x40000, name: 'Bandage' },
  sutures: { local: 0x40001, name: 'Needle and Thread' },
  salve: { local: 0x40002, name: 'Healing Salve' },
  splint: { local: 0x40003, name: 'Splint' }
});
const FIRST_RECIPE_LOCAL = 0x40010;

const PLACES = Object.freeze([
  ['head', 'Head'], ['face', 'Face'], ['neck', 'Neck'], ['shoulder', 'Shoulder'],
  ['left-arm', 'Left arm'], ['right-arm', 'Right arm'], ['left-hand', 'Left hand'], ['right-hand', 'Right hand'],
  ['chest', 'Chest'], ['ribs', 'Ribs'], ['stomach', 'Stomach'], ['back', 'Back'],
  ['left-leg', 'Left leg'], ['right-leg', 'Right leg'], ['foot', 'Foot']
].map(([code, name]) => Object.freeze({ code, name })));

/** `alone`: the player can treat it on themselves. */
const KINDS = Object.freeze([
  { code: 'cut', name: 'Shallow cut', text: 'A shallow cut on', needs: ['bandage'], alone: true },
  { code: 'bruise', name: 'Bad bruise', text: 'A bad bruise on', needs: ['salve'], alone: true },
  { code: 'burn', name: 'Burn', text: 'A burn on', needs: ['salve', 'bandage'], alone: true },
  { code: 'frostbite', name: 'Frostbite', text: 'Frostbite on', needs: ['salve', 'bandage'], alone: true },
  { code: 'sprain', name: 'Sprain', text: 'A sprain in', needs: ['bandage'], alone: true },
  { code: 'claws', name: 'Claw marks', text: 'Torn claw marks on', needs: ['salve', 'bandage'], alone: true },
  { code: 'bite', name: 'Bite', text: 'A deep bite in', needs: ['salve', 'bandage'], alone: true },
  { code: 'deep-cut', name: 'Deep cut', text: 'A deep cut in', needs: ['sutures', 'bandage'], alone: false },
  { code: 'arrow', name: 'Arrow wound', text: 'An arrow wound in', needs: ['sutures', 'bandage'], alone: false },
  { code: 'stab', name: 'Stab wound', text: 'A stab wound in', needs: ['sutures', 'bandage'], alone: false },
  { code: 'broken', name: 'Broken bone', text: 'A broken bone in', needs: ['splint', 'bandage'], alone: false }
].map((k) => Object.freeze(k)));

/** The mod's injuries, by how bad they are. A character has the worst one only. */
const GAME = Object.freeze([
  { code: 'minor', text: 'Minor Injury', needs: ['bandage'], alone: true, spell: '84a:BladeAndBlunt.esp' },
  { code: 'major', text: 'Major Injury', needs: ['salve', 'bandage'], alone: true, spell: '84b:BladeAndBlunt.esp' },
  { code: 'critical', text: 'Critical Injury', needs: ['sutures', 'salve', 'bandage'], alone: false, spell: '84d:BladeAndBlunt.esp' }
].map((k) => Object.freeze(k)));

/**
 * What a hard hit does to a player: blades, arrows, claws and teeth open a
 * wound, maces, hammers, clubs and heavy beasts break a limb. One of each at a
 * time. `chance` is per share of the target's health the hit took.
 */
const WOUNDS = Object.freeze([
  { code: 'bleeding', by: 'blade', name: 'Bleeding wound', text: 'A bleeding wound in', needs: ['bandage'], alone: true, chance: 1, lastsMs: 2 * 60000, over: 'has stopped bleeding', places: ['left-arm', 'right-arm', 'chest', 'stomach', 'left-leg', 'right-leg'] },
  { code: 'fracture', by: 'blunt', name: 'Fracture', text: 'A fracture in', needs: ['splint', 'bandage'], alone: false, chance: 0.5, lastsMs: 30 * 60000, over: 'has healed', places: ['left-arm', 'right-arm', 'left-leg', 'right-leg'] }
].map((k) => Object.freeze(k)));
/** A hit that takes less of the target's health than this only hurts. */
const WOUND_FROM = 0.08;
/** After a wound is gone the next of its kind waits this long. */
const WOUND_PAUSE_MS = 60000;
/** Bleeding: this share of maximum health every BLEED_MS, never below BLEED_STOPS. */
const BLEED_SHARE = 0.01;
const BLEED_MS = 4000;
const BLEED_STOPS = 0.1;
/** A broken arm: weapons do this much. A broken leg: this much slower. */
const ARM_STRENGTH = 0.85;
const LEG_SPEED = -15;

const WEAPON_KEYWORDS = Object.freeze({ MACE: 0x1e714, HAMMER: 0x6d930 });
const BLUNT_NAME = /club|hammer|mace|maul/i;
/** Weapon animation types that cut or pierce: swords, daggers, axes, bows, crossbows. */
const BLADE_ANIMS = Object.freeze([1, 2, 3, 5, 6, 7, 9]);
const HEAVY_BEAST = /^(?!.*(spider|chaurus)).*(giant|mammoth|troll|ogre|centurion|boar|horse|cow|rhino|minotaur|lurker|atronach(frost|storm)|gargoyle|grahl|welwa)/i;
const HARMLESS_BEAST = /wisp|witchlight|atronachflame|netch/i;

/** 'blade', 'blunt' or null for a weapon: its animation type, keywords and editor id. */
function weaponCuts(anim, keywords, editorId) {
  if (keywords.some((k) => k === WEAPON_KEYWORDS.MACE || k === WEAPON_KEYWORDS.HAMMER) || anim === 4 || BLUNT_NAME.test(editorId || '')) return 'blunt';
  return BLADE_ANIMS.includes(anim) ? 'blade' : null;
}

/** The same for a creature without a weapon, by the name of its race. */
function beastCuts(race) {
  if (!race || HARMLESS_BEAST.test(race)) return null;
  return HEAVY_BEAST.test(race) ? 'blunt' : 'blade';
}

/** The wound a hit that took `share` of the target's health leaves, or null. */
function woundOf(cuts, share, random) {
  const wound = WOUNDS.find((x) => x.by === cuts);
  if (!wound || !(share >= WOUND_FROM) || random() >= share * wound.chance) return null;
  return { kind: wound.code, place: wound.places[Math.floor(random() * wound.places.length)] };
}

const woundKind = (code) => WOUNDS.find((k) => k.code === code) || null;
const placeOf = (code) => PLACES.find((p) => p.code === code) || null;
const kindOf = (code) => KINDS.find((k) => k.code === code) || null;
const treatOf = (code) => kindOf(code) || woundKind(code) || GAME.find((k) => k.code === code);

/** "A deep cut in the left arm", or null for codes not on the lists. */
function describe(place, kind) {
  const p = placeOf(place);
  const k = kindOf(kind) || woundKind(kind);
  const game = GAME.find((g) => g.code === kind);
  if (game) return game.text;
  return p && k ? `${k.text} the ${p.name.toLowerCase()}` : null;
}

/** "Needle and Thread and Bandage" */
const needsText = (kind) => treatOf(kind).needs.map((n) => ITEMS[n].name).join(' and ');

/** The needed items missing from an inventory. idOf: item key -> baseId */
const missing = (entries, kind, idOf) => treatOf(kind).needs.filter((n) => !entries.some((e) => e.baseId === idOf(n) && e.count > 0));

/** The inventory without one of each needed item, or null when one is missing. */
function spend(entries, kind, idOf) {
  if (missing(entries, kind, idOf).length) return null;
  const out = entries.map((e) => ({ ...e }));
  for (const n of treatOf(kind).needs) out.find((e) => e.baseId === idOf(n) && e.count > 0).count -= 1;
  return out.filter((e) => e.count > 0);
}

module.exports = {
  WOUNDS, WOUND_PAUSE_MS, BLEED_SHARE, BLEED_MS, BLEED_STOPS, ARM_STRENGTH, LEG_SPEED, weaponCuts, beastCuts, woundOf, woundKind,
  MAX_INJURIES, PLUGIN, ITEMS, FIRST_RECIPE_LOCAL, PLACES, KINDS, GAME, placeOf, kindOf, treatOf, describe, needsText, missing, spend
};
