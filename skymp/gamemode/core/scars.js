/**
 * core/scars.js — scars a player chooses to carry (pure)
 *
 * A scar is the player's own call: after a fight, or for something that
 * happened in a scene, they pick where it is and what made it, from the lists
 * below, and whether others can see it. Nothing rolls and nothing adds one on
 * its own (soul-service.js stores them, the Soul tab and /soul add them).
 *
 * Text is built from these lists only, never from player input, so what other
 * players read needs no moderation and never carries a name.
 *
 * `exposed` places show by default (face, neck, hands); the rest start hidden
 * under clothes. Either way the player can show or hide each scar.
 */

'use strict';

/** Most scars one character carries. */
const MAX_SCARS = 12;

const PLACES = Object.freeze([
  { code: 'forehead', name: 'Forehead', text: 'across the forehead', exposed: true },
  { code: 'brow', name: 'Brow', text: 'through one brow', exposed: true },
  { code: 'left-cheek', name: 'Left cheek', text: 'across the left cheek', exposed: true },
  { code: 'right-cheek', name: 'Right cheek', text: 'across the right cheek', exposed: true },
  { code: 'nose', name: 'Nose', text: 'over the bridge of the nose', exposed: true },
  { code: 'lip', name: 'Lip', text: 'through the lip', exposed: true },
  { code: 'jaw', name: 'Jaw', text: 'along the jaw', exposed: true },
  { code: 'ear', name: 'Ear', text: 'on a torn ear', exposed: true },
  { code: 'neck', name: 'Neck', text: 'on the neck', exposed: true },
  { code: 'left-hand', name: 'Left hand', text: 'on the back of the left hand', exposed: true },
  { code: 'right-hand', name: 'Right hand', text: 'on the back of the right hand', exposed: true },
  { code: 'left-arm', name: 'Left arm', text: 'along the left forearm', exposed: false },
  { code: 'right-arm', name: 'Right arm', text: 'along the right forearm', exposed: false },
  { code: 'shoulder', name: 'Shoulder', text: 'on the shoulder', exposed: false },
  { code: 'chest', name: 'Chest', text: 'across the chest', exposed: false },
  { code: 'back', name: 'Back', text: 'across the back', exposed: false },
  { code: 'side', name: 'Side', text: 'along the ribs', exposed: false },
  { code: 'leg', name: 'Leg', text: 'on the leg', exposed: false }
]);

const KINDS = Object.freeze([
  { code: 'blade', name: 'Blade', text: 'A thin blade scar' },
  { code: 'axe', name: 'Axe', text: 'A deep, broad axe scar' },
  { code: 'arrow', name: 'Arrow', text: 'A puckered arrow scar' },
  { code: 'claw', name: 'Claw', text: 'Raked claw marks' },
  { code: 'bite', name: 'Bite', text: 'A ragged bite scar' },
  { code: 'burn', name: 'Burn', text: 'A shiny burn scar' },
  { code: 'frost', name: 'Frostbite', text: 'A pale frostbite scar' },
  { code: 'lightning', name: 'Lightning', text: 'A branching lightning scar' },
  { code: 'stitched', name: 'Stitched', text: 'A badly stitched scar' },
  { code: 'jagged', name: 'Jagged', text: 'A jagged, uneven scar' }
]);

function normalizeCode(value) {
  return String(value || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
}

function placeOf(code) {
  const c = normalizeCode(code);
  return PLACES.find(p => p.code === c) || null;
}

function kindOf(code) {
  const c = normalizeCode(code);
  return KINDS.find(k => k.code === c) || null;
}

/** "Raked claw marks across the left cheek." or null for codes not on the lists. */
function describe(placeCode, kindCode) {
  const place = placeOf(placeCode);
  const kind = kindOf(kindCode);
  if (!place || !kind) return null;
  return `${kind.text} ${place.text}.`;
}

module.exports = {
  MAX_SCARS,
  PLACES,
  KINDS,
  normalizeCode,
  placeOf,
  kindOf,
  describe
};
