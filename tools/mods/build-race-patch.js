/**
 * Builds Oathbound_Races.esp: overrides of A Tale of Two Moons races.
 *   - Ohmes and Pahmar stand as tall as High Elves, Cathay-Raht as tall as Nords
 *     (heights read from whichever plugin wins those races in the server
 *     load order, so Racial Body Morphs' values carry over).
 *
 * Usage: node tools/mods/build-race-patch.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { readPlugin, readFields, zstring } = require('../crafting/esp-read');

const REPO = path.resolve(__dirname, '..', '..');
const CLIENT_MODS = path.join(REPO, 'skymp', 'client-mods');
const GAME_DATA = process.env.SKYRIM_DATA || 'E:/SkyrimRP/Skyrim Special Edition/Data';
const SETTINGS = path.join(REPO, 'skymp', 'server', 'server-settings.json');
const SOURCE = 'ToTM.esp';
const OUT = path.join(CLIENT_MODS, 'Oathbound_Races.esp');

/** Race (ToTM editor id) -> race whose height it takes. */
const HEIGHT_FROM = {
  OhmesRace: 'HighElfRace',
  OhmesRaceVampire: 'HighElfRace',
  PahmarRace: 'HighElfRace',
  PahmarRaceVampire: 'HighElfRace',
  CathayRahtRace: 'NordRace',
  CathayRahtRaceVampire: 'NordRace'
};

const HEADER = 24;
const FLAG_COMPRESSED = 0x00040000;
const FLAG_LIGHT = 0x200;
/** RACE DATA: 7 skill boosts (14 bytes), 2 pad, then male / female height. */
const HEIGHT_MALE = 16;
const HEIGHT_FEMALE = 20;

function locate(name) {
  for (const dir of [CLIENT_MODS, GAME_DATA]) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`plugin not found: ${name}`);
}

/** Winning male/female height of each vanilla race we copy from. */
function vanillaHeights() {
  const wanted = new Set(Object.values(HEIGHT_FROM));
  const heights = {};
  const order = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).loadOrder;
  for (const name of order) {
    if (name.toLowerCase() === path.basename(OUT).toLowerCase()) continue;
    let file;
    try { file = locate(name); } catch { continue; }
    readPlugin(file, name, new Set(['RACE']), (rec) => {
      const edid = rec.fields.find((f) => f.type === 'EDID');
      const data = rec.fields.find((f) => f.type === 'DATA');
      if (!edid || !data) return;
      const id = zstring(edid.data);
      if (!wanted.has(id) || !rec.key.startsWith('skyrim.esm|')) return;
      heights[id] = [data.data.readFloatLE(HEIGHT_MALE), data.data.readFloatLE(HEIGHT_FEMALE)];
    });
  }
  for (const id of wanted) if (!heights[id]) throw new Error(`no height found for ${id}`);
  return heights;
}

function readHeader(buf) {
  const size = buf.readUInt32LE(4);
  const masters = [];
  for (const f of readFields(buf.subarray(HEADER, HEADER + size))) {
    if (f.type === 'MAST') masters.push(zstring(f.data));
  }
  return { masters, end: HEADER + size };
}

/** Raw RACE records of the source plugin, decompressed. */
function sourceRaces(buf, start) {
  const out = [];
  let off = start;
  while (off + HEADER <= buf.length) {
    const size = buf.readUInt32LE(off + 4);
    if (buf.toString('latin1', off + 8, off + 12) === 'RACE') {
      let r = off + HEADER;
      const end = off + size;
      while (r + HEADER <= end) {
        const rsize = buf.readUInt32LE(r + 4);
        const head = Buffer.from(buf.subarray(r, r + HEADER));
        let data = buf.subarray(r + HEADER, r + HEADER + rsize);
        if (head.readUInt32LE(8) & FLAG_COMPRESSED) {
          data = zlib.inflateSync(data.subarray(4));
          head.writeUInt32LE(head.readUInt32LE(8) & ~FLAG_COMPRESSED, 8);
        }
        out.push({ head, data: Buffer.from(data) });
        r += HEADER + rsize;
      }
    }
    off += size;
  }
  return out;
}

function setHeights(rec, male, female) {
  let off = 0;
  while (off + 6 <= rec.data.length) {
    const type = rec.data.toString('latin1', off, off + 4);
    const size = rec.data.readUInt16LE(off + 4);
    if (type === 'DATA') {
      rec.data.writeFloatLE(male, off + 6 + HEIGHT_MALE);
      rec.data.writeFloatLE(female, off + 6 + HEIGHT_FEMALE);
      return;
    }
    off += 6 + size;
  }
  throw new Error('RACE without DATA');
}

function editorId(rec) {
  const f = readFields(rec.data).find((x) => x.type === 'EDID');
  return f ? zstring(f.data) : '';
}

function field(type, data) {
  const head = Buffer.alloc(6);
  head.write(type, 0, 'latin1');
  head.writeUInt16LE(data.length, 4);
  return Buffer.concat([head, data]);
}

function build() {
  const heights = vanillaHeights();
  const src = fs.readFileSync(locate(SOURCE));
  const { masters, end } = readHeader(src);
  const races = sourceRaces(src, end).filter((r) => HEIGHT_FROM[editorId(r)]);
  if (races.length !== Object.keys(HEIGHT_FROM).length) {
    throw new Error(`expected ${Object.keys(HEIGHT_FROM).length} races in ${SOURCE}, found ${races.length}`);
  }

  const records = races.map((r) => {
    const [male, female] = heights[HEIGHT_FROM[editorId(r)]];
    setHeights(r, male, female);
    r.head.writeUInt32LE(r.data.length, 4);
    console.log(`${editorId(r)}: height ${male.toFixed(3)} / ${female.toFixed(3)}`);
    return Buffer.concat([r.head, r.data]);
  });

  // Same masters as the source, then the source itself: the copied records keep their form ids.
  const hedr = Buffer.alloc(12);
  hedr.writeFloatLE(1.71, 0);
  hedr.writeUInt32LE(records.length, 4);
  hedr.writeUInt32LE(0x800, 8);
  const fields = [field('HEDR', hedr), field('CNAM', Buffer.from('OATHBOUND\0', 'latin1'))];
  for (const m of [...masters, SOURCE]) {
    fields.push(field('MAST', Buffer.from(`${m}\0`, 'latin1')), field('DATA', Buffer.alloc(8)));
  }
  const tes4Data = Buffer.concat(fields);
  const tes4 = Buffer.alloc(HEADER);
  tes4.write('TES4', 0, 'latin1');
  tes4.writeUInt32LE(tes4Data.length, 4);
  tes4.writeUInt32LE(FLAG_LIGHT, 8);
  tes4.writeUInt16LE(44, 20);

  const body = Buffer.concat(records);
  const grup = Buffer.alloc(HEADER);
  grup.write('GRUP', 0, 'latin1');
  grup.writeUInt32LE(HEADER + body.length, 4);
  grup.write('RACE', 8, 'latin1');

  fs.writeFileSync(OUT, Buffer.concat([tes4, tes4Data, grup, body]));
  console.log(`wrote ${path.relative(REPO, OUT)} (masters: ${[...masters, SOURCE].join(', ')})`);
}

if (require.main === module) build();

module.exports = { build };
