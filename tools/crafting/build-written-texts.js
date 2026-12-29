/**
 * Notes and books to write in, a Notice Board for every hold, and the recipes for planks,
 * paper, blank notes and books, quills and ink in Oathbound_Misc.esp. What is written in them: skymp/gamemode/core/written-texts.js.
 * build-armor-recipes.js calls this. The models of the boards: build-notice-boards.js.
 */
'use strict';

const { LETTERS, BOOKS, BOARDS, FIRST_RECIPE_LOCAL, PLANK_LOCAL, BLANKS } = require('../../skymp/gamemode/core/written-texts');

/** Skyrim.esm */
const [FIREWOOD, LEATHER, HAWK_FEATHERS, CHARCOAL, EMPTY_BOTTLE] = [0x6f993, 0xdb5d2, 0xe7ed0, 0x33760, 0xf2012];
/** Spun at the loom (MoreCraftableEquipment.esp). */
const THREAD = 'update.esm|6ce001';
const [PAPER, QUILL, INKWELL] = [0x33761, 0x4c3c8, 0x4c3c6];
const [TANNING_RACK, COOKING_POT] = [0x7866a, 0xa5cb3];
const CARPENTRY = 'carpentry';
const own = (local) => ({ local });
const VENDOR_BOOK = 0x937a2;
const PICK_UP_NOTE = 0xc7a54;
/** Seen only when the game keeps its own book open; the reader opens behind it. */
const PAGE = 'Close this page to read what is written.';

const LOOKS = [
  { ...LETTERS, edid: 'Letter', name: 'Letter', weight: 0, value: 0, sound: PICK_UP_NOTE, inventory: 0x1541c, bounds: 'f8fffbff0000080005000000', models: ['Note03'], type: 0xff },
  { ...BOOKS, edid: 'Book', name: 'Book', weight: 1, value: 5, sound: 0, inventory: 0x153f0, bounds: 'f7fff5fffeff09000b000200', models: ['BasicBook01', 'BasicBook02', 'BasicBook03', 'BasicBook04', 'BasicBook05', 'BasicBook06'], type: 0 }
];

/** Firewood each takes. Players own these: never move the ids. */
const PLANKS = [
  { local: PLANK_LOCAL, name: 'Rough Plank', firewood: 2, value: 8, weight: 3 },
  { local: 0x220023, name: 'Planks', firewood: 4, value: 16, weight: 5 },
  { local: 0x220024, name: 'Carved Planks', firewood: 6, value: 24, weight: 5 },
  { local: 0x220025, name: 'Treated Planks', firewood: 8, value: 32, weight: 6 },
  { local: 0x220026, name: 'Reinforced Planks', firewood: 10, value: 40, weight: 8 }
];

const EMPTY = [
  { ...LOOKS[0], ...BLANKS.letter, edid: 'BlankNote', value: 2 },
  { ...LOOKS[1], ...BLANKS.book, edid: 'BlankBook', value: 15 }
];

/** Recipe ids follow the order: only add at the end. */
const MAKE = [
  { edid: 'Paper', item: PAPER, gives: 2, bench: CARPENTRY, from: [[own(PLANK_LOCAL), 1]] },
  { edid: 'Quill', item: QUILL, gives: 2, bench: TANNING_RACK, from: [[HAWK_FEATHERS, 1]] },
  { edid: 'Inkwell', item: INKWELL, gives: 1, bench: COOKING_POT, from: [[CHARCOAL, 1], [EMPTY_BOTTLE, 1]] },
  { edid: 'RoughPlank', item: own(PLANK_LOCAL), gives: 1, bench: CARPENTRY, from: [[FIREWOOD, PLANKS[0].firewood]] },
  { edid: 'BlankNote', item: own(BLANKS.letter.local), gives: 1, bench: CARPENTRY, from: [[PAPER, 1]] },
  { edid: 'BlankBook', item: own(BLANKS.book.local), gives: 1, bench: CARPENTRY, from: [[own(BLANKS.letter.local), 5], [LEATHER, 1], [THREAD, 1]] },
  ...PLANKS.slice(1).map((p) => ({ edid: p.name.replace(/ /g, ''), item: own(p.local), gives: 1, bench: CARPENTRY, from: [[FIREWOOD, p.firewood]], tier: ['carpenter', 'novice'] }))
];

function writtenTexts({ record, field, zstring, u32, selfId, fid, carpentry, tierCtda }) {
  /** A Skyrim.esm id, a form key, one of ours, or the carpentry bench. */
  const sky = (id) => u32(id === CARPENTRY ? selfId(carpentry) : id.local ? selfId(id.local) : fid(typeof id === 'string' ? id : `skyrim.esm|${id.toString(16)}`));
  const pair = (a, n) => { const b = Buffer.alloc(8); a.copy(b, 0); b.writeInt32LE(n, 4); return b; };
  const book = (k, local, edid, i) => {
    const data = Buffer.alloc(16);
    data.writeUInt8(k.type, 1);
    data.writeInt32LE(-1, 4);
    data.writeUInt32LE(k.value, 8);
    data.writeFloatLE(k.weight, 12);
    return record('BOOK', 0, selfId(local), [
      field('EDID', zstring(edid)), field('OBND', Buffer.from(k.bounds, 'hex')),
      field('FULL', zstring(k.name)), field('MODL', zstring(`Clutter\\Books\\${k.models[i % k.models.length]}.nif`)),
      field('DESC', zstring(PAGE)), ...(k.sound ? [field('YNAM', sky(k.sound))] : []),
      field('KSIZ', u32(1)), field('KWDA', sky(VENDOR_BOOK)), field('DATA', data), field('INAM', sky(k.inventory)), field('CNAM', zstring(''))
    ]);
  };
  const books = LOOKS.flatMap((k) => Array.from({ length: k.count }, (_, i) => book(k, k.first + i, `OBWritten_${k.edid}_${String(i).padStart(4, '0')}`, i)));
  books.push(...EMPTY.map((k) => book(k, k.local, `OB_${k.edid}`, 0)));
  const items = PLANKS.map((p) => {
    const data = Buffer.alloc(8);
    data.writeUInt32LE(p.value, 0);
    data.writeFloatLE(p.weight, 4);
    return record('MISC', 0, selfId(p.local), [
      field('EDID', zstring(`OB_${p.name.replace(/ /g, '')}`)), field('OBND', Buffer.from('f5ffe0ff00000a0020000f00', 'hex')), field('FULL', zstring(p.name)),
      field('MODL', zstring('Clutter\\Firewood\\Firewood01.nif')), field('DATA', data)
    ]);
  });
  const boards = BOARDS.map((b) => record('ACTI', 0, selfId(b.local), [
    field('EDID', zstring(`OB_NoticeBoard_${b.name.replace(/ /g, '')}`)), field('OBND', Buffer.from('ebffe8ff0000100018009a00', 'hex')), field('FULL', zstring(`${b.name} Notice Board`)),
    field('MODL', zstring(`oathbound\\boards\\${b.hold}.nif`)), field('PNAM', u32(0)), field('RNAM', zstring('Read')), field('FNAM', Buffer.alloc(2))
  ]));
  const recipes = MAKE.map((m, i) => record('COBJ', 0, selfId(FIRST_RECIPE_LOCAL + i), [
    field('EDID', zstring(`OBRecipe_${m.edid}`)), field('COCT', u32(m.from.length)),
    ...m.from.map(([id, n]) => field('CNTO', pair(sky(id), n))),
    ...(m.tier ? [tierCtda(...m.tier)] : []), field('CNAM', sky(m.item)), field('BNAM', sky(m.bench)), field('NAM1', Buffer.from([m.gives, 0]))
  ]));
  return { books, boards, items, recipes, nextId: PLANKS[PLANKS.length - 1].local + 1 };
}

module.exports = { writtenTexts, MAKE };
