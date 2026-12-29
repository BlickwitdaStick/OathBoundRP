/**
 * The blank potions and poisons of Oathbound_Misc.esp.
 *
 * A potion mixed at the alchemy lab only exists in the game it was made in. The
 * server gives every different mix one of these and fills it in every player's
 * game (skymp/gamemode/mixing-service.js). Nobody finds one: they are in no
 * loot, shop or recipe. build-armor-recipes.js calls this.
 */
'use strict';

const { POTIONS, POISONS, PREFIX } = require('../../skymp/gamemode/core/blank-potions');

/** As the game's own Potion of Minor Healing and Weak Poison (Skyrim.esm). */
const LOOKS = [
  { ...POTIONS, kind: 'Potion', flags: 0x1, keyword: 0x8cdec, model: 'Clutter\\Potions\\PotionHealthLesser.nif', sound: 0xb6435, effect: 0x3eb15 },
  { ...POISONS, kind: 'Poison', flags: 0x20001, keyword: 0x8cded, model: 'Clutter\\Potions\\PoisonDamageHealth01.nif', sound: 0x106614, effect: 0x3eb42 }
];
const PICK_UP = 0x3edbd;
const PUT_DOWN = 0x3edc0;

/**
 * @param {{record: Function, field: Function, zstring: Function, u32: Function, selfId: (local: number) => number, fid: (key: string) => number}} t
 * @returns {{records: Buffer[], nextId: number}}
 */
function blankPotions({ record, field, zstring, u32, selfId, fid }) {
  const sky = (id) => u32(fid(`skyrim.esm|${id.toString(16)}`));
  const zero = u32(0);
  const records = [];
  for (const k of LOOKS) {
    for (let i = 0; i < k.count; i++) {
      records.push(record('ALCH', 0, selfId(k.first + i), [
        field('EDID', zstring(`${PREFIX}${k.kind}_${String(i).padStart(4, '0')}`)),
        field('OBND', Buffer.from('fcfffcff0000040004001000', 'hex')),
        field('FULL', zstring(k.kind)),
        field('KSIZ', u32(1)), field('KWDA', sky(k.keyword)),
        field('MODL', zstring(k.model)),
        field('YNAM', sky(PICK_UP)), field('ZNAM', sky(PUT_DOWN)),
        field('DATA', Buffer.from('0000003f', 'hex')),
        field('ENIT', Buffer.concat([zero, u32(k.flags), zero, zero, sky(k.sound)])),
        field('EFID', sky(k.effect)), field('EFIT', Buffer.concat([zero, zero, zero]))
      ]));
    }
  }
  return { records, nextId: Math.max(...LOOKS.map((k) => k.first + k.count)) };
}

module.exports = { blankPotions };
