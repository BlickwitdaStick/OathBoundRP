'use strict';

/**
 * core/first-aid.js — injuries and what treats them (pure)
 *
 * Blade and Blunt injures a player who is hit hard while low on health: a
 * Minor, Major or Critical Injury that lowers their maximum health (GAME).
 * Beside it a player can choose injuries for a scene, like scars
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

const placeOf = (code) => PLACES.find((p) => p.code === code) || null;
const kindOf = (code) => KINDS.find((k) => k.code === code) || null;
const treatOf = (code) => kindOf(code) || GAME.find((k) => k.code === code);

/** "A deep cut in the left arm", or null for codes not on the lists. */
function describe(place, kind) {
  const p = placeOf(place);
  const k = kindOf(kind);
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

module.exports = { MAX_INJURIES, PLUGIN, ITEMS, FIRST_RECIPE_LOCAL, PLACES, KINDS, GAME, placeOf, kindOf, treatOf, describe, needsText, missing, spend };
