#!/usr/bin/env node
/**
 * Builds skymp/gamemode/data/place-data.json from Skyrim.esm: a readable name
 * for where a character last stood, shown on the character select screen
 * (skymp/gamemode/core/place-names.js).
 *
 * - interiors: interior cell -> "The Bannered Mare, Whiterun" (the cell's
 *   name, then the city, town or dungeon its location belongs to).
 * - exteriors: per worldspace, exterior cell grid "x,y" -> [place, hold]
 *   (["Riverwood", "Whiterun Hold"], or ["", hold] in the wilds), from the
 *   cell's location (XLCN). Cells without one take the nearest named cell.
 * - worlds: worldspace -> its name, for anything else in that worldspace.
 * - interiorHolds: interior cell -> its hold ("Whiterun Hold"), for laws
 *   that belong to the hold a deed happened in.
 *
 * Names come from the localized strings (Skyrim - Interface.bsa), so they read
 * exactly as in game.
 *
 * Usage: node tools/places/build-place-data.js [SkyrimData]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { loadStrings } = require('../crafting/strings');

const DATA = process.argv[2] || process.env.SKYRIM_DATA || 'E:\\SkyrimRP\\Skyrim Special Edition\\Data';
const REPO = path.resolve(__dirname, '..', '..');
const OUT = path.join(REPO, 'skymp', 'gamemode', 'data', 'place-data.json');

const HEADER = 24;
const FLAG_COMPRESSED = 0x00040000;
const FLAG_LOCALIZED = 0x80;
const CELL_SIZE = 4096;

/** Holds whose in-game name is their capital's. */
const HOLD_SUFFIX = new Set(['Whiterun', 'Falkreath', 'Winterhold']);

/** Location types named on their own; houses, shops and rooms go by their cell. */
const PLACE_TYPE = /^LocType(City|Town|Settlement|Dungeon|Castle|Mine|Farm|Camp|Lighthouse|Military|Stronghold)/;

function readFields(data) {
  const out = [];
  let off = 0;
  let big = null;
  while (off + 6 <= data.length) {
    const type = data.toString('latin1', off, off + 4);
    let size = data.readUInt16LE(off + 4);
    off += 6;
    if (type === 'XXXX') { big = data.readUInt32LE(off); off += size; continue; }
    if (big !== null) { size = big; big = null; }
    out.push({ type, data: data.subarray(off, off + size) });
    off += size;
  }
  return out;
}

const field = (fields, type) => fields.find((f) => f.type === type);
const zstring = (buf) => { const end = buf.indexOf(0); return buf.toString('utf8', 0, end === -1 ? buf.length : end); };
const hex = (n) => n.toString(16);

function readEsm(file) {
  const buf = fs.readFileSync(file);
  const localized = Boolean(buf.readUInt32LE(8) & FLAG_LOCALIZED);
  const worlds = new Map();     // id -> { edid, full }
  const locations = new Map();  // id -> { edid, full, parent, keywords }
  const keywords = new Map();   // id -> edid
  const cells = new Map();      // id -> { edid, full, interior, world, grid, location }

  const nameOf = (fields) => {
    const f = field(fields, 'FULL');
    if (!f) return null;
    return localized ? { id: f.data.readUInt32LE(0) } : { text: zstring(f.data) };
  };

  const record = (off) => {
    const size = buf.readUInt32LE(off + 4);
    const flags = buf.readUInt32LE(off + 8);
    const formId = buf.readUInt32LE(off + 12);
    let data = buf.subarray(off + HEADER, off + HEADER + size);
    if (flags & FLAG_COMPRESSED) data = zlib.inflateSync(data.subarray(4));
    return { formId, fields: readFields(data) };
  };

  const walk = (start, end, world) => {
    let off = start;
    while (off + HEADER <= end) {
      const type = buf.toString('latin1', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (type === 'GRUP') {
        const groupType = buf.readInt32LE(off + 12);
        const label = buf.readUInt32LE(off + 8);
        walk(off + HEADER, off + size, groupType === 1 ? label : world);
        off += size;
        continue;
      }
      if (type === 'WRLD' || type === 'LCTN' || type === 'CELL' || type === 'KYWD') {
        const r = record(off);
        const edidF = field(r.fields, 'EDID');
        const edid = edidF ? zstring(edidF.data) : '';
        if (type === 'KYWD') {
          keywords.set(r.formId, edid);
        } else if (type === 'WRLD') {
          worlds.set(r.formId, { edid, full: nameOf(r.fields) });
        } else if (type === 'LCTN') {
          const pnam = field(r.fields, 'PNAM');
          const kwda = field(r.fields, 'KWDA');
          const kws = [];
          if (kwda) for (let i = 0; i + 4 <= kwda.data.length; i += 4) kws.push(kwda.data.readUInt32LE(i));
          locations.set(r.formId, { edid, full: nameOf(r.fields), parent: pnam ? pnam.data.readUInt32LE(0) : 0, keywords: kws });
        } else {
          const dataF = field(r.fields, 'DATA');
          const interior = dataF ? Boolean(dataF.data.readUInt8(0) & 1) : false;
          const xclc = field(r.fields, 'XCLC');
          const xlcn = field(r.fields, 'XLCN');
          cells.set(r.formId, {
            edid,
            full: nameOf(r.fields),
            interior,
            world: interior ? 0 : (world || 0),
            grid: !interior && xclc ? [xclc.data.readInt32LE(0), xclc.data.readInt32LE(4)] : null,
            location: xlcn ? xlcn.data.readUInt32LE(0) : 0
          });
        }
      }
      off += HEADER + size;
    }
  };

  let off = HEADER + buf.readUInt32LE(4);
  while (off + HEADER <= buf.length) {
    const size = buf.readUInt32LE(off + 4);
    const label = buf.toString('latin1', off + 8, off + 12);
    if (label === 'CELL' || label === 'WRLD' || label === 'LCTN' || label === 'KYWD') walk(off + HEADER, off + size, 0);
    off += size;
  }
  for (const loc of locations.values()) loc.types = loc.keywords.map((k) => keywords.get(k) || '');
  return { worlds, locations, cells };
}

function build() {
  const strings = loadStrings(DATA, 'Skyrim.esm');
  if (!strings.size) throw new Error('could not read Skyrim_english.strings (Skyrim - Interface.bsa)');
  const { worlds, locations, cells } = readEsm(path.join(DATA, 'Skyrim.esm'));
  const text = (n) => (n ? (n.text !== undefined ? n.text : strings.get(n.id) || '') : '').trim();

  const isHold = (loc) => /HoldLocation$/i.test(loc.edid);
  const isPlace = (loc) => loc.types.some((t) => PLACE_TYPE.test(t));
  const isTown = (loc) => loc.types.some((t) => /^LocType(City|Town)$/.test(t));
  // Holds named like their capital read as the hold: Whiterun Hold, not Whiterun.
  const holdName = (loc) => { const n = text(loc.full); return HOLD_SUFFIX.has(n) ? `${n} Hold` : n; };

  // [location, ..., hold] walking up PNAM; stops at the hold.
  const chainOf = (id) => {
    const chain = [];
    const seen = new Set();
    while (id && locations.has(id) && !seen.has(id)) {
      seen.add(id);
      const loc = locations.get(id);
      chain.push(loc);
      if (isHold(loc)) break;
      id = loc.parent;
    }
    return chain;
  };

  /** { place, hold }: the city or town the location is in (else the nearest named place above it), and its hold. */
  const describe = (locId) => {
    const chain = chainOf(locId);
    if (!chain.length) return null;
    const last = chain[chain.length - 1];
    const placeLoc = chain.find((l) => !isHold(l) && isTown(l)) || chain.find((l) => !isHold(l) && isPlace(l));
    return { place: placeLoc ? text(placeLoc.full) : '', hold: isHold(last) ? holdName(last) : '' };
  };

  const join = (...parts) => {
    const out = [];
    for (const p of parts) if (p && !out.includes(p)) out.push(p);
    return out.join(', ');
  };

  const interiors = {};
  const interiorHolds = {};
  const exteriors = {};
  for (const [id, c] of cells) {
    const d = c.location ? describe(c.location) : null;
    if (c.interior) {
      const label = join(text(c.full), d && (d.place || d.hold));
      if (label) interiors[hex(id)] = label;
      if (d && d.hold) interiorHolds[hex(id)] = d.hold;
    } else if (c.grid && d && (d.place || d.hold)) {
      const w = hex(c.world);
      (exteriors[w] = exteriors[w] || {})[`${c.grid[0]},${c.grid[1]}`] = [d.place, d.hold];
    }
  }

  const worldNames = {};
  for (const [id, w] of worlds) {
    const name = text(w.full);
    if (name) worldNames[hex(id)] = name;
  }

  const out = {
    source: 'Skyrim.esm, built by tools/places/build-place-data.js',
    cellSize: CELL_SIZE,
    worlds: worldNames,
    interiors,
    interiorHolds,
    exteriors
  };
  fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
  const extCount = Object.values(exteriors).reduce((n, g) => n + Object.keys(g).length, 0);
  console.log(`[places] wrote ${path.relative(REPO, OUT)}: ${Object.keys(interiors).length} interiors, ${extCount} exterior cells in ${Object.keys(exteriors).length} worldspaces, ${Object.keys(worldNames).length} worldspace names`);
}

build();
