/**
 * Widens the Dagi-Raht (A Tale of Two Moons) face: cheeks and jaw move out,
 * eyes, nose, mouth, the top of the head and the neck seam stay put.
 * The same warp goes on every part fitted to the serval head (head, eyes,
 * mouth, scars, hair, earrings) and on the base vertices of their .tri
 * files, so everything keeps lining up.
 *
 * Run once on the mod's original files: node tools/mods/widen-dagi-raht.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { parse } = require('./retarget-nif-textures');

const REPO = path.resolve(__dirname, '..', '..');
const DIR = path.join(REPO, 'skymp', 'client-mods', 'meshes', 'actors', 'character', 'character assets', 'TOTMDagiRaht');
const FACTOR = 1.10;

const smooth = (a, b, v) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Head-space position -> widened x. */
function warpX(x, y, z) {
  const wx = smooth(2.8, 5.5, Math.abs(x));        // leave eyes, nose and mouth
  const wz = smooth(-9, -6, z) * (1 - smooth(2, 4.5, z)); // cheeks and jaw, not neck or brow
  const wy = smooth(-1, 3, y);                       // front of the head only
  return x * (1 + (FACTOR - 1) * wx * wz * wy);
}

function warpNif(file) {
  const buf = fs.readFileSync(file);
  const h = parse(buf);
  let off = h.blocksAt;
  let moved = 0;
  h.sizes.forEach((size, i) => {
    const start = off;
    off += size;
    if (h.types[h.typeIndex[i]] !== 'BSDynamicTriShape') return;
    const b = buf.subarray(start, start + size);
    let o = 4;
    o += 4 + 4 * b.readUInt32LE(o) + 4; // extra data, controller
    o += 4 + 12 + 36 + 4 + 4;           // flags, transform, collision
    o += 16 + 12 + 8 + 2;               // bound, skin/shader/alpha, vertex desc, triangles
    const nv = b.readUInt16LE(o);
    const at = size - nv * 16;
    if (b.readUInt32LE(at - 4) !== nv * 16) throw new Error(`${file}: unexpected dynamic vertex layout`);
    for (let v = 0; v < nv; v++) {
      const p = at + v * 16;
      const x = b.readFloatLE(p), y = b.readFloatLE(p + 4), z = b.readFloatLE(p + 8);
      const nx = warpX(x, y, z);
      if (nx !== x) { b.writeFloatLE(nx, p); moved++; }
    }
  });
  fs.writeFileSync(file, buf);
  return moved;
}

function warpTri(file) {
  const b = fs.readFileSync(file);
  if (b.toString('latin1', 0, 8) !== 'FRTRI003') throw new Error(`${file}: not a TRI file`);
  const count = b.readInt32LE(8) + b.readInt32LE(44); // base + modifier vertices
  let moved = 0;
  for (let v = 0; v < count; v++) {
    const p = 64 + v * 12;
    const x = b.readFloatLE(p), y = b.readFloatLE(p + 4), z = b.readFloatLE(p + 8);
    const nx = warpX(x, y, z);
    if (nx !== x) { b.writeFloatLE(nx, p); moved++; }
  }
  fs.writeFileSync(file, b);
  return moved;
}

function files(dir, ext) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return files(full, ext);
    return e.name.toLowerCase().endsWith(ext) ? [full] : [];
  });
}

if (require.main === module) {
  for (const f of files(DIR, '.nif')) console.log(`${path.relative(DIR, f)}: ${warpNif(f)} vertices moved`);
  for (const f of files(DIR, '.tri')) console.log(`${path.relative(DIR, f)}: ${warpTri(f)} vertices moved`);
}

module.exports = { warpX };
