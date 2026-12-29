/**
 * Blank letters and books, a Notice Board for every hold, and recipes for paper, quills and
 * ink in Oathbound_Misc.esp. What is written in them: skymp/gamemode/core/written-texts.js.
 * build-armor-recipes.js calls this. The models of the boards: build-notice-boards.js.
 */
'use strict';

const { LETTERS, BOOKS, BOARDS, FIRST_RECIPE_LOCAL } = require('../../skymp/gamemode/core/written-texts');

/** Skyrim.esm */
const [LINEN, HAWK_FEATHERS, CHARCOAL, EMPTY_BOTTLE] = [0x34cd6, 0xe7ed0, 0x33760, 0xf2012];
const [PAPER, QUILL, INKWELL] = [0x33761, 0x4c3c8, 0x4c3c6];
const [TANNING_RACK, COOKING_POT] = [0x7866a, 0xa5cb3];
const VENDOR_BOOK = 0x937a2;
const PICK_UP_NOTE = 0xc7a54;
/** Seen only when the game keeps its own book open; the reader opens behind it. */
const PAGE = 'Close this page to read what is written.';

const LOOKS = [
  { ...LETTERS, edid: 'Letter', name: 'Letter', weight: 0, value: 0, sound: PICK_UP_NOTE, inventory: 0x1541c, bounds: 'f8fffbff0000080005000000', models: ['Note03'], type: 0xff },
  { ...BOOKS, edid: 'Book', name: 'Book', weight: 1, value: 5, sound: 0, inventory: 0x153f0, bounds: 'f7fff5fffeff09000b000200', models: ['BasicBook01', 'BasicBook02', 'BasicBook03', 'BasicBook04', 'BasicBook05', 'BasicBook06'], type: 0 }
];

/** Recipe ids follow the order: only add at the end. */
const MAKE = [
  { edid: 'Paper', item: PAPER, gives: 4, bench: TANNING_RACK, from: [[LINEN, 1]] },
  { edid: 'Quill', item: QUILL, gives: 2, bench: TANNING_RACK, from: [[HAWK_FEATHERS, 1]] },
  { edid: 'Inkwell', item: INKWELL, gives: 1, bench: COOKING_POT, from: [[CHARCOAL, 1], [EMPTY_BOTTLE, 1]] }
];

function writtenTexts({ record, field, zstring, u32, selfId, fid }) {
  const sky = (id) => u32(fid(`skyrim.esm|${id.toString(16)}`));
  const pair = (a, n) => { const b = Buffer.alloc(8); a.copy(b, 0); b.writeInt32LE(n, 4); return b; };
  const books = [];
  for (const k of LOOKS) {
    for (let i = 0; i < k.count; i++) {
      const data = Buffer.alloc(16);
      data.writeUInt8(k.type, 1);
      data.writeInt32LE(-1, 4);
      data.writeUInt32LE(k.value, 8);
      data.writeFloatLE(k.weight, 12);
      books.push(record('BOOK', 0, selfId(k.first + i), [
        field('EDID', zstring(`OBWritten_${k.edid}_${String(i).padStart(4, '0')}`)), field('OBND', Buffer.from(k.bounds, 'hex')),
        field('FULL', zstring(k.name)), field('MODL', zstring(`Clutter\\Books\\${k.models[i % k.models.length]}.nif`)),
        field('DESC', zstring(PAGE)), ...(k.sound ? [field('YNAM', sky(k.sound))] : []),
        field('KSIZ', u32(1)), field('KWDA', sky(VENDOR_BOOK)), field('DATA', data), field('INAM', sky(k.inventory)), field('CNAM', zstring(''))
      ]));
    }
  }
  const boards = BOARDS.map((b) => record('ACTI', 0, selfId(b.local), [
    field('EDID', zstring(`OB_NoticeBoard_${b.name.replace(/ /g, '')}`)), field('OBND', Buffer.from('ebffe8ff0000100018009a00', 'hex')), field('FULL', zstring(`${b.name} Notice Board`)),
    field('MODL', zstring(`oathbound\\boards\\${b.hold}.nif`)), field('PNAM', u32(0)), field('RNAM', zstring('Read')), field('FNAM', Buffer.alloc(2))
  ]));
  const recipes = MAKE.map((m, i) => record('COBJ', 0, selfId(FIRST_RECIPE_LOCAL + i), [
    field('EDID', zstring(`OBRecipe_${m.edid}`)), field('COCT', u32(m.from.length)),
    ...m.from.map(([id, n]) => field('CNTO', pair(sky(id), n))),
    field('CNAM', sky(m.item)), field('BNAM', sky(m.bench)), field('NAM1', Buffer.from([m.gives, 0]))
  ]));
  return { books, boards, recipes, nextId: FIRST_RECIPE_LOCAL + MAKE.length };
}

module.exports = { writtenTexts, MAKE };
