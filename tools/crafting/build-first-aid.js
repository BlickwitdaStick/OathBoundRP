/**
 * Bandages, needle and thread, healing salve and splints in Oathbound_Misc.esp,
 * and their recipes: open to everyone, at the tanning rack and the cooking pot.
 * What they treat: skymp/gamemode/core/first-aid.js. build-armor-recipes.js calls this.
 */
'use strict';

const { ITEMS, FIRST_RECIPE_LOCAL } = require('../../skymp/gamemode/core/first-aid');

/** Skyrim.esm */
const [LINEN, STRIPS, IRON, FIREWOOD, HONEY, BLUE_FLOWER] = [0x34cd6, 0x800e4, 0x5ace4, 0x6f993, 0x10394d, 0x77e1c];
const [TANNING_RACK, COOKING_POT] = [0x7866a, 0xa5cb3];

/** Recipe ids follow the order: only add at the end. */
const MAKE = [
  { item: 'bandage', edid: 'Bandage', gives: 3, bench: TANNING_RACK, from: [[LINEN, 1]], value: 3, weight: 0.1, model: 'Clutter\\Ruins\\RuinsLinenWrap01.nif', bounds: 'faffe2fff9ff06001f000500' },
  { item: 'sutures', edid: 'NeedleAndThread', gives: 5, bench: TANNING_RACK, from: [[IRON, 1], [LINEN, 1]], value: 5, weight: 0.1, model: 'Clutter\\Common\\LeatherStrips01.nif', bounds: 'eefff4fffeff12000c000200' },
  { item: 'salve', edid: 'HealingSalve', gives: 2, bench: COOKING_POT, from: [[HONEY, 1], [BLUE_FLOWER, 2]], value: 12, weight: 0.3, model: 'Clutter\\HoneyPot01.nif', bounds: 'ebffebff0000150015002800' },
  { item: 'splint', edid: 'Splint', gives: 1, bench: TANNING_RACK, from: [[FIREWOOD, 1], [STRIPS, 2]], value: 5, weight: 1, model: 'Clutter\\Firewood\\Firewood01.nif', bounds: 'f5ffe0ff00000a0020000f00' }
];

function firstAid({ record, field, zstring, u32, selfId, fid }) {
  const sky = (id) => u32(fid(`skyrim.esm|${id.toString(16)}`));
  const pair = (a, n) => { const b = Buffer.alloc(8); a.copy(b, 0); b.writeInt32LE(n, 4); return b; };
  const items = MAKE.map((m) => {
    const data = Buffer.alloc(8);
    data.writeUInt32LE(m.value, 0);
    data.writeFloatLE(m.weight, 4);
    return record('MISC', 0, selfId(ITEMS[m.item].local), [
      field('EDID', zstring(`OB_${m.edid}`)), field('OBND', Buffer.from(m.bounds, 'hex')), field('FULL', zstring(ITEMS[m.item].name)),
      field('MODL', zstring(m.model)), field('DATA', data)
    ]);
  });
  const recipes = MAKE.map((m, i) => record('COBJ', 0, selfId(FIRST_RECIPE_LOCAL + i), [
    field('EDID', zstring(`OBRecipe_${m.edid}`)), field('COCT', u32(m.from.length)),
    ...m.from.map(([id, n]) => field('CNTO', pair(sky(id), n))),
    field('CNAM', u32(selfId(ITEMS[m.item].local))), field('BNAM', sky(m.bench)), field('NAM1', Buffer.from([m.gives, 0]))
  ]));
  return { items, recipes, nextId: FIRST_RECIPE_LOCAL + MAKE.length };
}

module.exports = { firstAid, MAKE };
