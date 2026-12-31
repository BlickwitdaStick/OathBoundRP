#!/usr/bin/env node
/**
 * Where players sit and lie: reads every bed, and every bench with more than
 * one seat, from the plugins and their models and writes
 * skymp/gamemode/data/furniture-spots.json (used by furniture-service.js).
 * Run it again after adding, removing or updating a mod that has furniture.
 *
 * Usage: node tools/furniture/build-furniture-spots.js
 * Vanilla models come from SKYRIM_DATA (default: the Creation Kit's Data).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { readBsa } = require('../holdstone/bsa');
const nif = require('../taming/nif');

const ROOT = path.resolve(__dirname, '..', '..');
const DATA = path.join(ROOT, 'skymp', 'data');
const MODS = path.join(ROOT, 'skymp', 'client-mods');
const VANILLA = process.env.SKYRIM_DATA || path.resolve(ROOT, '..', 'Oathbound RP', 'Data');
const OUT = path.join(ROOT, 'skymp', 'gamemode', 'data', 'furniture-spots.json');

const CAN_SLEEP = 0x80000000;
const SIT = 1;
const SLEEP = 2;
const BED = /bed|hammock|\bcot\b/i;
const NOT_BED = /marker|child|frostbite|draugr|coffin/i;
const SEAT = /chair|bench|stool|throne|seat|pew|couch|sofa|table/i;
const NOT_SEAT = /execut|chop|block|cart|carriage|marker|lever|workbench/i;

function readFurniture() {
  const order = require(path.join(DATA, 'manifest.json')).loadOrder.map((p) => path.basename(String(p.name || p.filename || p).replace(/\\/g, '/')));
  const out = new Map();
  for (const file of order) {
    const fd = fs.openSync(path.join(DATA, file), 'r');
    const { size } = fs.fstatSync(fd);
    const at = (pos, n) => { const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, pos); return b; };
    const fields = (d) => {
      const f = [];
      for (let s = 0; s + 6 <= d.length;) { const n = d.readUInt16LE(s + 4); f.push([d.toString('latin1', s, s + 4), d.subarray(s + 6, s + 6 + n)]); s += 6 + n; }
      return f;
    };
    const text = (b) => (b ? b.toString('latin1').replace(/\0[^]*$/, '') : '');
    const headLen = at(0, 24).readUInt32LE(4);
    const masters = fields(at(24, headLen)).filter((f) => f[0] === 'MAST').map((f) => text(f[1]));
    for (let o = 24 + headLen; o < size;) {
      const h = at(o, 24);
      const len = h.readUInt32LE(4);
      if (h.toString('latin1', 8, 12) === 'FURN') {
        const g = at(o, len);
        for (let q = 24; q < len;) {
          const n = g.readUInt32LE(q + 4);
          const id = g.readUInt32LE(q + 12);
          let d = g.subarray(q + 24, q + 24 + n);
          if (g.readUInt32LE(q + 8) & 0x40000) d = zlib.inflateSync(d.subarray(4));
          const f = new Map(fields(d).reverse());
          out.set(`${(id & 0xffffff).toString(16)}:${masters[id >>> 24] || file}`.toLowerCase(), {
            name: text(f.get('EDID')),
            model: text(f.get('MODL')).toLowerCase().replace(/\//g, '\\').replace(/^meshes\\/, ''),
            flags: f.has('MNAM') ? f.get('MNAM').readUInt32LE(0) : 0,
            bench: f.has('WBDT') ? f.get('WBDT')[0] : 0
          });
          q += 24 + n;
        }
      }
      o += len;
    }
    fs.closeSync(fd);
  }
  return out;
}

/** Model path -> its bytes: loose files win, then the mods' archives, then the game's. */
function modelReader(wanted) {
  const archived = new Map();
  for (const dir of [VANILLA, MODS]) {
    for (const file of fs.readdirSync(dir).filter((n) => /\.bsa$/i.test(n) && !/texture|voices|sounds|animations|shaders|interface/i.test(n))) {
      if (dir === VANILLA && !/^Skyrim - |^cc/i.test(file)) continue;
      let bsa;
      try { bsa = readBsa(path.join(dir, file)); } catch { continue; }
      for (const f of bsa.files) {
        const name = f.name.toLowerCase().replace(/^meshes\\/, '');
        if (wanted.has(name)) archived.set(name, () => bsa.read(f));
      }
    }
  }
  return (model) => {
    for (const dir of [MODS, VANILLA]) {
      const loose = path.join(dir, 'meshes', ...model.split('\\'));
      if (fs.existsSync(loose)) return fs.readFileSync(loose);
    }
    return archived.has(model) ? archived.get(model)() : null;
  };
}

/** [x, y, z, heading in degrees, kind] for each place in the model. */
function markersOf(bytes) {
  const n = nif.parse(bytes, [83, 100]);
  const out = [];
  for (const b of n.blocks.filter((k) => /^BSFurnitureMarker/.test(k.type))) {
    const count = n.buf.readUInt32LE(b.at + 4);
    for (let i = 0; i < count; i++) {
      const at = b.at + 8 + 20 * i;
      out.push([0, 4, 8].map((k) => Math.round(n.buf.readFloatLE(at + k)))
        .concat(Math.round((n.buf.readFloatLE(at + 12) * 180) / Math.PI), n.buf.readUInt16LE(at + 16)));
    }
  }
  return out;
}

const furniture = [...readFurniture()].filter(([, f]) => f.model && !f.bench);
const read = modelReader(new Set(furniture.map(([, f]) => f.model)));
const models = new Map();
const result = { beds: {}, seats: {} };
const unread = new Set();
for (const [desc, f] of furniture) {
  const sleeps = Boolean(f.flags & CAN_SLEEP) && BED.test(`${f.name} ${f.model}`) && !NOT_BED.test(f.name);
  if (f.flags & CAN_SLEEP && !sleeps) continue;
  const seat = SEAT.test(`${f.name} ${f.model}`) && !NOT_SEAT.test(f.name);
  if (!sleeps && !seat) continue;
  if (!models.has(f.model)) {
    let markers = null;
    try { const bytes = read(f.model); markers = bytes && markersOf(bytes); } catch { markers = null; }
    models.set(f.model, markers);
  }
  const all = models.get(f.model);
  if (!all) { unread.add(f.model); continue; }
  const spots = all.filter((m, i) => (f.flags & (1 << i)) && m[4] === (sleeps ? SLEEP : SIT)).map((m) => m.slice(0, 4));
  if (sleeps && spots.length) result.beds[desc] = spots;
  else if (!sleeps && spots.length > 1) result.seats[desc] = spots;
}
const list = (o) => Object.keys(o).sort().map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(o[k])}`).join(',\n');
fs.writeFileSync(OUT, `{\n"generatedBy": "tools/furniture/build-furniture-spots.js",\n"beds": {\n${list(result.beds)}\n},\n"seats": {\n${list(result.seats)}\n}\n}\n`);
console.log(`${Object.keys(result.beds).length} beds, ${Object.keys(result.seats).length} benches with room for more than one`);
if (unread.size) console.log(`models that could not be read (${unread.size}): ${[...unread].join(', ')}`);
