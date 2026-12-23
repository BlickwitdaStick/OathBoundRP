/**
 * The part of Oathbound_Misc.esp that overrides A Tale of Two Moons races.
 *   - Dagi-Raht, Ohmes and Cathay-Raht are not playable.
 *   - Dagi stand as tall as Wood Elves, Cathay-Raht as tall as Nords, Pahmar
 *     as tall as High Elves. The hit box grows with the height.
 *   - HEIGHT_FROM gives a race the height of a vanilla race, read from
 *     whichever plugin wins it in the server load order (Racial Body Morphs).
 * tools/crafting/build-armor-recipes.js calls this.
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

/** RACE fields that hold form ids: every dword of the field, or the dwords at those offsets. */
const FORM_FIELDS = {
  SPLO: null, WNAM: null, KWDA: null, VTCK: null, DNAM: null, HCLF: null, ATKR: null, ATKD: [8, 28], GNAM: null,
  NAM4: null, NAM5: null, NAM7: null, ONAM: null, LNAM: null, MTYP: null, QNAM: null, UNES: null,
  WKMV: null, RNMV: null, SWMV: null, FLMV: null, SNMV: null, SPMV: null, HEAD: null, RPRM: null, RPRF: null,
  AHCM: null, AHCF: null, FTSM: null, FTSF: null, DFTM: null, DFTF: null, TIND: null, TINC: null, NAM8: null, RNAM: null
};
/** RACE fields without form ids. A field in neither list stops the build. */
const PLAIN_FIELDS = new Set(['EDID', 'FULL', 'DESC', 'SPCT', 'BOD2', 'BODT', 'KSIZ', 'DATA', 'MNAM', 'FNAM', 'ANAM', 'MODT', 'MTNM', 'TINL',
  'PNAM', 'UNAM', 'ATKE', 'NAM0', 'NAM1', 'NAM2', 'NAM3', 'INDX', 'MODL', 'NAME', 'SPED', 'VNAM', 'PHTN', 'PHWT', 'MPAI', 'MPAV',
  'TINI', 'TINT', 'TINP', 'TINV', 'TIRS']);

/** Race (ToTM editor id) -> race whose height it takes. */
const HEIGHT_FROM = {
  DagiRace: 'WoodElfRace',
  DagiRaceVampire: 'WoodElfRace',
  CathayRahtRace: 'NordRace',
  CathayRahtRaceVampire: 'NordRace',
  PahmarRace: 'HighElfRace',
  PahmarRaceVampire: 'HighElfRace'
};

/** Races taken out of character creation. */
const NOT_PLAYABLE = ['DagiRahtRace', 'OhmesRace', 'CathayRahtRace'];

const HEADER = 24;
const FLAG_COMPRESSED = 0x00040000;
/** RACE DATA: 7 skill boosts (14 bytes), 2 pad, then male / female height. */
const HEIGHT_MALE = 16;
const HEIGHT_FEMALE = 20;
const FLAGS = 32;
const PLAYABLE = 0x1;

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

/** Offset of the DATA payload in a record. */
function dataAt(rec) {
  let off = 0;
  while (off + 6 <= rec.data.length) {
    const type = rec.data.toString('latin1', off, off + 4);
    const size = rec.data.readUInt16LE(off + 4);
    if (type === 'DATA') return off + 6;
    off += 6 + size;
  }
  throw new Error('RACE without DATA');
}

function editorId(rec) {
  const f = readFields(rec.data).find((x) => x.type === 'EDID');
  return f ? zstring(f.data) : '';
}

/** The changed races: record header, data and the plugins its form ids are numbered against. */
function races() {
  const heights = vanillaHeights();
  const src = fs.readFileSync(locate(SOURCE));
  const { masters, end } = readHeader(src);
  const wanted = new Set([...Object.keys(HEIGHT_FROM), ...NOT_PLAYABLE]);
  const found = sourceRaces(src, end).filter((r) => wanted.has(editorId(r)));
  if (found.length !== wanted.size) {
    throw new Error(`expected ${wanted.size} races in ${SOURCE}, found ${found.length}`);
  }

  return found.map((r) => {
    const id = editorId(r);
    const at = dataAt(r);
    if (HEIGHT_FROM[id]) {
      const [male, female] = heights[HEIGHT_FROM[id]];
      r.data.writeFloatLE(male, at + HEIGHT_MALE);
      r.data.writeFloatLE(female, at + HEIGHT_FEMALE);
      console.log(`${id}: height ${male.toFixed(3)} / ${female.toFixed(3)}`);
    }
    if (NOT_PLAYABLE.includes(id)) {
      r.data.writeUInt32LE(r.data.readUInt32LE(at + FLAGS) & ~PLAYABLE, at + FLAGS);
      console.log(`${id}: not playable`);
    }
    return { head: r.head, data: r.data, owners: [...masters, SOURCE].map((m) => m.toLowerCase()) };
  });
}

/** The record with every form id replaced by fid('plugin|id'). */
function remap(race, fid) {
  const head = Buffer.from(race.head);
  const data = Buffer.from(race.data);
  const at = (buf, o) => {
    const v = buf.readUInt32LE(o);
    if (v !== 0) buf.writeUInt32LE(fid(`${race.owners[v >>> 24]}|${(v & 0xffffff).toString(16)}`) >>> 0, o);
  };
  at(head, 12);
  for (let off = 0; off + 6 <= data.length;) {
    const type = data.toString('latin1', off, off + 4);
    const size = data.readUInt16LE(off + 4);
    if (type in FORM_FIELDS) {
      const offsets = FORM_FIELDS[type] || Array.from({ length: size >> 2 }, (_, i) => i * 4);
      for (const o of offsets) at(data, off + 6 + o);
    } else if (!PLAIN_FIELDS.has(type)) throw new Error(`RACE.${type} is not known`);
    off += 6 + size;
  }
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data]);
}

module.exports = { races, remap };
