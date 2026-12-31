/**
 * The little of the Skyrim SE mesh format the mount builder needs: blocks,
 * strings, bones with their world transforms, and skinned vertex data that can
 * be changed in place.
 */
'use strict';

const MAGIC = 'Gamebryo File Format, Version 20.2.0.7\n';

function parse(buf, versions = [100]) {
  if (buf.toString('latin1', 0, MAGIC.length) !== MAGIC) throw new Error('not a Skyrim mesh');
  let p = MAGIC.length + 4 + 1;
  const u32 = () => { const v = buf.readUInt32LE(p); p += 4; return v; };
  const u16 = () => { const v = buf.readUInt16LE(p); p += 2; return v; };
  const str = () => { const n = u32(); const s = buf.toString('latin1', p, p + n); p += n; return s; };
  u32();
  const numBlocks = u32();
  const bsver = u32();
  if (!versions.includes(bsver)) throw new Error(`mesh version ${bsver}, expected 100 (Skyrim SE)`);
  for (let i = 0; i < 3; i++) p += 1 + buf[p];
  const types = Array.from({ length: u16() }, str);
  const typeOf = Array.from({ length: numBlocks }, () => u16() & 0x7fff);
  const sizes = Array.from({ length: numBlocks }, u32);
  const stringsAt = p;
  const count = u32();
  u32();
  const strings = Array.from({ length: count }, str);
  const stringsEnd = p;
  const groups = u32();
  p += 4 * groups;
  const blocks = sizes.map((size, i) => { const b = { i, type: types[typeOf[i]], at: p, size }; p += size; return b; });
  return { buf, blocks, strings, stringsAt, stringsEnd };
}

/** The same file with other strings; block contents are copied as they are in nif.buf. */
function write(nif, strings = nif.strings) {
  const out = [Buffer.alloc(8)];
  out[0].writeUInt32LE(strings.length, 0);
  out[0].writeUInt32LE(Math.max(0, ...strings.map((s) => s.length)), 4);
  for (const s of strings) {
    const b = Buffer.alloc(4 + s.length);
    b.writeUInt32LE(s.length, 0);
    b.write(s, 4, 'latin1');
    out.push(b);
  }
  return Buffer.concat([nif.buf.subarray(0, nif.stringsAt), ...out, nif.buf.subarray(nif.stringsEnd)]);
}

const IDENTITY = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0], s: 1 };
const rot = (r, v) => [r[0] * v[0] + r[1] * v[1] + r[2] * v[2], r[3] * v[0] + r[4] * v[1] + r[5] * v[2], r[6] * v[0] + r[7] * v[1] + r[8] * v[2]];
const apply = (a, v) => { const q = rot(a.r, v); return [q[0] * a.s + a.t[0], q[1] * a.s + a.t[1], q[2] * a.s + a.t[2]]; };
const mulR = (a, b) => { const o = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]); return o; };
const mul = (a, b) => ({ r: mulR(a.r, b.r), t: apply(a, b.t), s: a.s * b.s });
const transpose = (r) => [r[0], r[3], r[6], r[1], r[4], r[7], r[2], r[5], r[8]];
const invert = (a) => { const r = transpose(a.r); const s = 1 / a.s; const t = rot(r, a.t); return { r, s, t: [-t[0] * s, -t[1] * s, -t[2] * s] }; };

/** NiAVObject up to its transform: name, translation, rotation, scale and where they are. */
function readObject(nif, b) {
  const { buf } = nif;
  let p = b.at;
  const nameAt = p;
  const name = buf.readInt32LE(p); p += 4;
  p += 4 + 4 * buf.readUInt32LE(p);
  p += 4; // controller
  p += 4; // flags
  const f = (n) => { const o = []; for (let i = 0; i < n; i++) { o.push(buf.readFloatLE(p)); p += 4; } return o; };
  const xfAt = p;
  const t = f(3); const r = f(9); const s = f(1)[0];
  p += 4; // collision
  return { nameAt, name: name >= 0 ? nif.strings[name] : '', xf: { r, t, s }, xfAt, next: p };
}

const NODES = new Set(['NiNode', 'BSFadeNode', 'BSLeafAnimNode', 'BSTreeNode']);

/** Bone name -> { xf (local), world, parent } */
function readBones(nif) {
  const byBlock = new Map();
  const parent = new Map();
  for (const b of nif.blocks) {
    if (!NODES.has(b.type)) continue;
    const o = readObject(nif, b);
    const n = nif.buf.readUInt32LE(o.next);
    o.children = [];
    for (let i = 0; i < n; i++) { const c = nif.buf.readInt32LE(o.next + 4 + 4 * i); o.children.push(c); parent.set(c, b.i); }
    o.block = b.i;
    byBlock.set(b.i, o);
  }
  const worldOf = (i) => {
    const o = byBlock.get(i);
    if (!o.world) o.world = parent.has(i) && byBlock.has(parent.get(i)) ? mul(worldOf(parent.get(i)), o.xf) : o.xf;
    return o.world;
  };
  const bones = new Map();
  for (const [i, o] of byBlock) { worldOf(i); o.parent = parent.has(i) && byBlock.has(parent.get(i)) ? byBlock.get(parent.get(i)).name : null; bones.set(o.name, o); }
  return { bones, byBlock };
}

function halfToFloat(h) {
  const s = h & 0x8000 ? -1 : 1; const e = (h >> 10) & 31; const m = h & 1023;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

/** Skinned shapes: vertex positions, weights by bone name, triangles, and where each lies in the file. */
function readShapes(nif) {
  const { buf, blocks } = nif;
  const { byBlock } = readBones(nif);
  const shapes = [];
  for (const b of blocks) {
    if (!/^BS(Dynamic|Sub(Index)?)?TriShape$/.test(b.type)) continue;
    const o = readObject(nif, b);
    let p = o.next;
    const boundAt = p; p += 16;
    const skin = buf.readInt32LE(p); p += 4;
    const shader = buf.readInt32LE(p); p += 4;
    p += 4; // alpha
    if (skin < 0) { shapes.push({ block: b, name: o.name, skinned: false }); continue; }
    const si = blocks[skin];
    const dataRef = buf.readInt32LE(si.at);
    const partRef = buf.readInt32LE(si.at + 4);
    const rootRef = buf.readInt32LE(si.at + 8);
    const nb = buf.readUInt32LE(si.at + 12);
    const boneBlocks = Array.from({ length: nb }, (_, i) => buf.readInt32LE(si.at + 16 + 4 * i));
    // NiSkinData: overall transform, then per bone transform, bound and (no) weights.
    const sd = blocks[dataRef];
    const readXf = (at) => ({ r: Array.from({ length: 9 }, (_, i) => buf.readFloatLE(at + 4 * i)), t: [36, 40, 44].map((q) => buf.readFloatLE(at + q)), s: buf.readFloatLE(at + 48) });
    const overall = readXf(sd.at);
    const hasWeights = buf[sd.at + 56];
    const bones = [];
    let q = sd.at + 57;
    for (let i = 0; i < nb; i++) {
      const n = buf.readUInt16LE(q + 68);
      bones.push({ name: byBlock.get(boneBlocks[i]).name, at: q, xf: readXf(q), boundAt: q + 52 });
      q += 70 + (hasWeights ? 6 * n : 0);
    }
    // NiSkinPartition: the shared vertex buffer, then the partitions.
    const sp = blocks[partRef];
    const np = buf.readUInt32LE(sp.at);
    const dataSize = buf.readUInt32LE(sp.at + 4);
    const vsize = buf.readUInt32LE(sp.at + 8);
    const descLo = buf.readUInt32LE(sp.at + 12);
    const descHi = buf.readUInt32LE(sp.at + 16);
    const vertsAt = sp.at + 20;
    const count = dataSize / vsize;
    const flags = descHi >>> 12;
    const off = (n) => ((n < 8 ? descLo >>> (4 * n) : descHi >>> (4 * (n - 8))) & 15) * 4;
    // Skyrim SE keeps skinned positions in full precision whatever the flag says.
    const full = true;
    const normalAt = off(4);
    const tangentAt = off(5);
    const skinAt = off(7);
    const uvAt = off(2);
    const verts = [];
    for (let i = 0; i < count; i++) {
      const at = vertsAt + i * vsize;
      const num = (k) => (full ? buf.readFloatLE(at + 4 * k) : halfToFloat(buf.readUInt16LE(at + 2 * k)));
      const w = []; let sum = 0;
      for (let k = 0; k < 4; k++) { const v = halfToFloat(buf.readUInt16LE(at + skinAt + 2 * k)); if (v > 0) { w.push([buf[at + skinAt + 8 + k], v]); sum += v; } }
      verts.push({ at, p: [num(0), num(1), num(2)], w: w.map(([i2, v]) => [i2, v / (sum || 1)]) });
    }
    const tris = [];
    q = vertsAt + dataSize;
    for (let i = 0; i < np; i++) {
      const [nv, nt, nbones, ns, nw] = [0, 2, 4, 6, 8].map((k) => buf.readUInt16LE(q + k));
      q += 10;
      q += 2 * nbones;
      if (buf[q++]) q += 2 * nv;
      if (buf[q++]) q += 4 * nv * nw;
      const lens = Array.from({ length: ns }, (_, k) => buf.readUInt16LE(q + 2 * k));
      q += 2 * ns;
      if (buf[q++]) { if (ns) q += 2 * lens.reduce((a, c) => a + c, 0); else q += 6 * nt; }
      if (buf[q++]) q += nv * nw;
      q += 2; // lod level, global vertex buffer
      q += 8; // vertex description
      for (let k = 0; k < nt; k++) { tris.push([buf.readUInt16LE(q), buf.readUInt16LE(q + 2), buf.readUInt16LE(q + 4)]); q += 6; }
    }
    if (q !== sp.at + sp.size) throw new Error(`${o.name}: partition read ${q - sp.at} of ${sp.size} bytes`);
    shapes.push({ block: b, name: o.name, skinned: true, xf: o.xf, boundAt, shader, overall, bones, verts, tris, full, normalAt, tangentAt, uvAt, hasNormals: Boolean(flags & 8), hasTangents: Boolean(flags & 16), root: rootRef });
  }
  return shapes;
}

module.exports = { parse, write, readBones, readShapes, readObject, mul, invert, apply, rot, transpose, mulR, IDENTITY, halfToFloat };
