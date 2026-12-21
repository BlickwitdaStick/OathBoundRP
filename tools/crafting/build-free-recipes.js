#!/usr/bin/env node
/**
 * Builds Oathbound_Recipes.esp: a copy of every tiered recipe of
 * Oathbound_Armor.esp without its tier perk, on a keyword no bench has.
 *
 * The tier perk is a condition inside the plugin, so a running game cannot
 * loosen it. When staff change who can make an item (F8, Skills & tiers), the
 * server hides the original recipe in each player's game and puts this copy on
 * the bench for those who qualify (skymp/gamemode/item-rules-service.js). As
 * long as nothing is changed no copy is ever seen.
 *
 * Tempering recipes are left out. Run after build-armor-recipes.js:
 *   node tools/crafting/build-free-recipes.js [--no-install]
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SOURCE = 'Oathbound_Armor.esp';
const PLUGIN = 'Oathbound_Recipes.esp';
const HIDDEN_KEYWORD = 'OB_HiddenRecipe';
const COPY_PREFIX = 'OBFree_';
const DIST = path.join(__dirname, 'dist');
const CLIENT_MODS = path.join(__dirname, '..', '..', 'skymp', 'client-mods');

const FN_HAS_PERK = 448;
const FIRST_LOCAL_ID = 0x800;
const HIDDEN_KEYWORD_LOCAL = FIRST_LOCAL_ID;
const FIRST_COPY_LOCAL = 0x810;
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

function group(label, recs) {
  const data = Buffer.concat(recs);
  const h = Buffer.alloc(24);
  h.write('GRUP', 0, 'latin1');
  h.writeUInt32LE(24 + data.length, 4);
  h.write(label, 8, 'latin1');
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

function build(source) {
  const sourceMasters = fieldsOf(source.subarray(24, 24 + source.readUInt32LE(4))).filter((f) => f.type === 'MAST').map(text);
  // The source's own slot becomes its place in the new master list, so every
  // form id of a copied record stays as it is.
  const masters = [...sourceMasters, SOURCE];
  const selfId = (local) => ((masters.length << 24) | local) >>> 0;
  const skyrim = masters.findIndex((m) => m.toLowerCase() === 'skyrim.esm');

  const records = readRecords(source, new Set(['PERK', 'COBJ']));
  const tierPerks = new Set(records.filter((r) => r.type === 'PERK' && r.fields.some((f) => f.type === 'EDID' && /^OB_[A-Za-z]+_(Novice|Apprentice|Adept|Expert|Master)$/.test(text(f)))).map((r) => r.id));
  const isTierGate = (f) => f.type === 'CTDA' && f.data.readUInt16LE(8) === FN_HAS_PERK && tierPerks.has(f.data.readUInt32LE(12));

  const copies = [];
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
    copies.push(record('COBJ', 0, selfId(FIRST_COPY_LOCAL + copies.length), fields));
  }

  const hedr = Buffer.alloc(12);
  hedr.writeFloatLE(1.7, 0);
  hedr.writeUInt32LE(copies.length + 3, 4);
  hedr.writeUInt32LE(FIRST_COPY_LOCAL + copies.length, 8);
  const head = [field('HEDR', hedr), field('CNAM', zstring('OATHBOUND')), field('SNAM', zstring('Recipe copies used when staff change who can make an item.'))];
  for (const m of masters) head.push(field('MAST', zstring(m)), field('DATA', Buffer.alloc(8)));
  const buf = Buffer.concat([
    record('TES4', 0, 0, head),
    group('KYWD', [record('KYWD', 0, selfId(HIDDEN_KEYWORD_LOCAL), [field('EDID', zstring(HIDDEN_KEYWORD))])]),
    group('COBJ', copies)
  ]);
  return { buf, copies: copies.length, masters: masters.length };
}

module.exports = { build, HIDDEN_KEYWORD, COPY_PREFIX, PLUGIN };

if (require.main === module) {
  const r = build(fs.readFileSync(path.join(DIST, SOURCE)));
  fs.writeFileSync(path.join(DIST, PLUGIN), r.buf);
  if (!process.argv.includes('--no-install')) fs.copyFileSync(path.join(DIST, PLUGIN), path.join(CLIENT_MODS, PLUGIN));
  console.log(`[free-recipes] ${r.copies} recipe copies, ${r.masters} masters, ${r.buf.length} bytes -> ${path.join(DIST, PLUGIN)}`);
}
