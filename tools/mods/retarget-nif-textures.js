/**
 * Rewrites texture paths inside NIF files (Skyrim SE, 20.2.0.7): every
 * BSShaderTextureSet entry matching a key of the map gets the new path.
 * Block sizes are fixed up; nothing else in the file changes.
 *
 * Used for A Tale of Two Moons: the Cathay-Raht and Suthay-Raht heads point
 * at "KO" Khajiit face textures we don't ship, so they get the stock ones.
 *
 * Usage: node tools/mods/retarget-nif-textures.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const ASSETS = path.join(REPO, 'skymp', 'client-mods', 'meshes', 'actors', 'character', 'character assets');

const MAP = {
  'textures\\actors\\character\\khajiitmale\\khajiitmaleheadko_msn.dds': 'textures\\actors\\character\\khajiitmale\\KhajiitMaleHead_msn.dds',
  'textures\\actors\\character\\khajiitfemale\\femaleheadko.dds': 'textures\\actors\\character\\khajiitfemale\\FemaleHead.dds',
  'textures\\actors\\character\\khajiitfemale\\femaleheadko_msn.dds': 'textures\\actors\\character\\khajiitfemale\\FemaleHead_msn.dds'
};

const FILES = [
  'TOTMCathayRaht/male/maleheadtiger.nif',
  'TOTMCathayRaht/female/femaleheadtiger.nif',
  'TOTMSuthayRaht/male/maleheadcheetah.nif',
  'TOTMSuthayRaht/female/femaleheadcheetah.nif'
];

function parse(buf) {
  let o = buf.indexOf(0x0a) + 1; // header string
  const version = buf.readUInt32LE(o); o += 4;
  if (version !== 0x14020007) throw new Error(`unsupported NIF version ${version.toString(16)}`);
  o += 1; // endian
  const userVersion = buf.readUInt32LE(o); o += 4;
  const numBlocks = buf.readUInt32LE(o); o += 4;
  if (userVersion >= 10) {
    const bsVersion = buf.readUInt32LE(o); o += 4;
    const short = () => { o += 1 + buf.readUInt8(o); };
    short(); // author
    if (bsVersion > 130) o += 4;
    short(); // process script
    short(); // export script
    if (bsVersion >= 103) short(); // max filepath
  }
  const numTypes = buf.readUInt16LE(o); o += 2;
  const types = [];
  for (let i = 0; i < numTypes; i++) {
    const len = buf.readUInt32LE(o); o += 4;
    types.push(buf.toString('latin1', o, o + len)); o += len;
  }
  const typeIndex = [];
  for (let i = 0; i < numBlocks; i++) { typeIndex.push(buf.readUInt16LE(o) & 0x7fff); o += 2; }
  const sizesAt = o;
  const sizes = [];
  for (let i = 0; i < numBlocks; i++) { sizes.push(buf.readUInt32LE(o)); o += 4; }
  const numStrings = buf.readUInt32LE(o); o += 4;
  o += 4; // max string length
  for (let i = 0; i < numStrings; i++) o += 4 + buf.readUInt32LE(o);
  const numGroups = buf.readUInt32LE(o); o += 4 + numGroups * 4;
  return { types, typeIndex, sizesAt, sizes, blocksAt: o };
}

function retarget(file) {
  const buf = fs.readFileSync(file);
  const h = parse(buf);
  const parts = [buf.subarray(0, h.blocksAt)];
  const sizes = Buffer.from(buf.subarray(h.sizesAt, h.sizesAt + h.sizes.length * 4));
  let off = h.blocksAt;
  let changed = 0;
  h.sizes.forEach((size, i) => {
    let block = buf.subarray(off, off + size);
    off += size;
    if (h.types[h.typeIndex[i]] === 'BSShaderTextureSet') {
      const count = block.readInt32LE(0);
      const out = [block.subarray(0, 4)];
      let p = 4;
      for (let t = 0; t < count; t++) {
        const len = block.readUInt32LE(p);
        const tex = block.toString('latin1', p + 4, p + 4 + len);
        p += 4 + len;
        const next = MAP[tex.toLowerCase()];
        if (next) changed++;
        const s = Buffer.from(next || tex, 'latin1');
        const l = Buffer.alloc(4);
        l.writeUInt32LE(s.length, 0);
        out.push(l, s);
      }
      out.push(block.subarray(p));
      block = Buffer.concat(out);
      sizes.writeUInt32LE(block.length, i * 4);
    }
    parts.push(block);
  });
  parts.push(buf.subarray(off));
  if (!changed) return 0;
  const result = Buffer.concat(parts);
  sizes.copy(result, h.sizesAt);
  fs.writeFileSync(file, result);
  return changed;
}

if (require.main === module) {
  for (const rel of FILES) {
    const n = retarget(path.join(ASSETS, rel));
    console.log(`${rel}: ${n} texture path(s) changed`);
  }
}

module.exports = { retarget, parse };
