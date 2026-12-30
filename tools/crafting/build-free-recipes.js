/**
 * The part of Oathbound_Misc.esp that copies every tiered recipe of the plugin
 * without its tier perk, on a keyword no bench has.
 *
 * The tier perk is a condition inside the plugin, so a running game cannot
 * loosen it. When staff change who can make an item (F8, Skills & tiers), the
 * server hides the original recipe in each player's game and puts this copy on
 * the bench for those who qualify (skymp/gamemode/item-rules-service.js). As
 * long as nothing is changed no copy is ever seen.
 *
 * It also adds blank recipes, off every bench. The recipes staff make or change
 * in the same tab are written into them while the game runs
 * (skymp/gamemode/item-recipes-service.js). A running game cannot give a recipe
 * more ingredients than it has, so there are some for each number.
 *
 * Tempering recipes are left out. build-armor-recipes.js calls this.
 */
'use strict';

const HIDDEN_KEYWORD = 'OB_HiddenRecipe';
const COPY_PREFIX = 'OBFree_';

const FN_HAS_PERK = 448;
/** Above every id the rest of the plugin uses (0x800 to 0xfff). */
const HIDDEN_KEYWORD_LOCAL = 0x1000;
const FIRST_COPY_LOCAL = 0x1010;
const BLANK_PREFIX = 'OBBlank_';
const FIRST_BLANK_LOCAL = 0x6000;
/** [ingredients, blank recipes with that many]. Ids follow the order: only add at the end. */
const BLANKS = [[1, 80], [2, 160], [3, 160], [4, 100], [5, 60], [6, 40], [7, 20], [8, 20], [1, 80], [2, 80], [3, 80], [4, 40]];
/** Iron, steel, corundum, silver, gold and orichalcum ingot, leather, leather strips (Skyrim.esm). */
const BLANK_ITEMS = [0x05ace4, 0x05ace5, 0x05ad93, 0x05ace3, 0x05ad9e, 0x05ad99, 0x0db5d2, 0x0800e4];
const FORM_VERSION = 44;
/** CraftingSmithingSharpeningWheel, CraftingSmithingArmorTable (Skyrim.esm). */
const TEMPER_BENCHES = new Set([0x088108, 0x0adb78]);

function field(type, data) {
  const h = Buffer.alloc(6);
  h.write(type, 0, 'latin1');
  h.writeUInt16LE(data.length, 4);
  return Buffer.concat([h, data]);
}

function record(type, flags, formId, fields) {
  const data = Buffer.concat(fields);
  const h = Buffer.alloc(24);
  h.write(type, 0, 'latin1');
  h.writeUInt32LE(data.length, 4);
  h.writeUInt32LE(flags, 8);
  h.writeUInt32LE(formId >>> 0, 12);
  h.writeUInt16LE(FORM_VERSION, 20);
  return Buffer.concat([h, data]);
}

const zstring = (s) => Buffer.concat([Buffer.from(s, 'latin1'), Buffer.from([0])]);
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };

function fieldsOf(data) {
  const out = [];
  for (let p = 0; p + 6 <= data.length;) {
    const len = data.readUInt16LE(p + 4);
    out.push({ type: data.toString('latin1', p, p + 4), data: data.subarray(p + 6, p + 6 + len) });
    p += 6 + len;
  }
  return out;
}

/** Records of the plugin's top-level groups named in `types`. */
function readRecords(buf, types) {
  const out = [];
  let off = 24 + buf.readUInt32LE(4);
  while (off + 24 <= buf.length) {
    const end = off + buf.readUInt32LE(off + 4);
    if (types.has(buf.toString('latin1', off + 8, off + 12))) {
      for (let p = off + 24; p < end;) {
        const size = buf.readUInt32LE(p + 4);
        out.push({ type: buf.toString('latin1', p, p + 4), id: buf.readUInt32LE(p + 12), fields: fieldsOf(buf.subarray(p + 24, p + 24 + size)) });
        p += 24 + size;
      }
    }
    off = end;
  }
  return out;
}

const text = (f) => f.data.toString('latin1').replace(/\0[\s\S]*$/, '');

/** @param {Buffer} source the plugin without the copies */
function copies(source) {
  const masters = fieldsOf(source.subarray(24, 24 + source.readUInt32LE(4))).filter((f) => f.type === 'MAST').map(text);
  const selfId = (local) => ((masters.length << 24) | local) >>> 0;
  const skyrim = masters.findIndex((m) => m.toLowerCase() === 'skyrim.esm');

  const records = readRecords(source, new Set(['PERK', 'COBJ']));
  const tierPerks = new Set(records.filter((r) => r.type === 'PERK' && r.fields.some((f) => f.type === 'EDID' && /^OB_[A-Za-z]+_(Novice|Apprentice|Adept|Expert|Master)$/.test(text(f)))).map((r) => r.id));
  const isTierGate = (f) => f.type === 'CTDA' && f.data.readUInt16LE(8) === FN_HAS_PERK && tierPerks.has(f.data.readUInt32LE(12));

  const recipes = [];
  for (const r of records) {
    if (r.type !== 'COBJ' || !r.fields.some(isTierGate)) continue;
    const bench = r.fields.find((f) => f.type === 'BNAM');
    if (!bench) continue;
    const benchId = bench.data.readUInt32LE(0);
    if ((benchId >>> 24) === skyrim && TEMPER_BENCHES.has(benchId & 0xffffff)) continue;
    const fields = [field('EDID', zstring(COPY_PREFIX + r.id.toString(16).padStart(8, '0')))];
    for (const f of r.fields) {
      if (f.type === 'EDID' || isTierGate(f)) continue;
      fields.push(field(f.type, f.type === 'BNAM' ? u32(selfId(HIDDEN_KEYWORD_LOCAL)) : f.data));
    }
    recipes.push(record('COBJ', 0, selfId(FIRST_COPY_LOCAL + recipes.length), fields));
  }

  const copied = recipes.length;
  if (FIRST_COPY_LOCAL + copied > FIRST_BLANK_LOCAL) throw new Error('recipe copies reach the blank recipes');
  const item = (i) => ((skyrim << 24) | BLANK_ITEMS[i]) >>> 0;
  let next = FIRST_BLANK_LOCAL;
  const made = {};
  for (const [size, amount] of BLANKS) {
    for (let i = 0; i < amount; i++) {
      made[size] = (made[size] || 0) + 1;
      const fields = [field('EDID', zstring(`${BLANK_PREFIX}${size}_${made[size] - 1}`)), field('COCT', u32(size))];
      for (let n = 0; n < size; n++) fields.push(field('CNTO', Buffer.concat([u32(item(n)), u32(1)])));
      fields.push(field('CNAM', u32(item(0))), field('BNAM', u32(selfId(HIDDEN_KEYWORD_LOCAL))), field('NAM1', Buffer.from([1, 0])));
      recipes.push(record('COBJ', 0, selfId(next++), fields));
    }
  }

  return {
    copied,
    blanks: recipes.length - copied,
    keywords: [record('KYWD', 0, selfId(HIDDEN_KEYWORD_LOCAL), [field('EDID', zstring(HIDDEN_KEYWORD))])],
    recipes,
    nextId: next
  };
}

module.exports = { copies, HIDDEN_KEYWORD, HIDDEN_KEYWORD_LOCAL, COPY_PREFIX, BLANK_PREFIX, BLANKS };
