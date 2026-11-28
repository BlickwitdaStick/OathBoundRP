/**
 * DDS read/write for the hold arms textures: decodes BC1 (DXT1), BC3 (DXT5)
 * and BC7 to RGBA; encodes RGBA to BC1 or BC3 with a full mip chain.
 */
'use strict';

const zlib = require('zlib');

// ── decode ──────────────────────────────────────────────────────────────────
function header(buf) {
  if (buf.toString('latin1', 0, 4) !== 'DDS ') throw new Error('not a DDS');
  const height = buf.readUInt32LE(12);
  const width = buf.readUInt32LE(16);
  const fourcc = buf.toString('latin1', 84, 88);
  let format; let offset = 128;
  if (fourcc === 'DXT1') format = 'BC1';
  else if (fourcc === 'DXT5') format = 'BC3';
  else if (fourcc === 'DX10') {
    const dxgi = buf.readUInt32LE(128); offset = 148;
    format = { 71: 'BC1', 72: 'BC1', 77: 'BC3', 78: 'BC3', 98: 'BC7', 99: 'BC7' }[dxgi];
    if (!format) throw new Error(`unsupported DXGI format ${dxgi}`);
  } else throw new Error(`unsupported DDS format ${JSON.stringify(fourcc)}`);
  return { width, height, format, offset };
}

function color565(c) {
  return [((c >> 11) & 31) * 255 / 31, ((c >> 5) & 63) * 255 / 63, (c & 31) * 255 / 31];
}

function decodeBc1Block(buf, o, out, w, x, y, alphaFromBlock) {
  const c0 = buf.readUInt16LE(o); const c1 = buf.readUInt16LE(o + 2);
  const a = color565(c0); const b = color565(c1);
  const pal = [a, b];
  if (c0 > c1 || !alphaFromBlock) {
    pal.push(a.map((v, i) => (2 * v + b[i]) / 3), a.map((v, i) => (v + 2 * b[i]) / 3));
  } else {
    pal.push(a.map((v, i) => (v + b[i]) / 2), [0, 0, 0, -1]);
  }
  const bits = buf.readUInt32LE(o + 4);
  for (let i = 0; i < 16; i++) {
    const px = x + (i & 3); const py = y + (i >> 2);
    const c = pal[(bits >> (2 * i)) & 3];
    const d = (py * w + px) * 4;
    out[d] = c[0]; out[d + 1] = c[1]; out[d + 2] = c[2];
    if (alphaFromBlock) out[d + 3] = c[3] === -1 ? 0 : 255;
  }
}

function decodeBc3Alpha(buf, o, out, w, x, y) {
  const a0 = buf[o]; const a1 = buf[o + 1];
  const pal = [a0, a1];
  if (a0 > a1) for (let i = 1; i < 7; i++) pal.push(((7 - i) * a0 + i * a1) / 7);
  else { for (let i = 1; i < 5; i++) pal.push(((5 - i) * a0 + i * a1) / 5); pal.push(0, 255); }
  let bits = 0n;
  for (let i = 0; i < 6; i++) bits |= BigInt(buf[o + 2 + i]) << BigInt(8 * i);
  for (let i = 0; i < 16; i++) {
    const px = x + (i & 3); const py = y + (i >> 2);
    out[(py * w + px) * 4 + 3] = pal[Number((bits >> BigInt(3 * i)) & 7n)];
  }
}

// BC7 (all eight modes), after the format spec.
const BC7_MODES = [
  { ns: 3, pb: 4, rb: 0, isb: 0, cb: 4, ab: 0, epb: 1, spb: 0, ib: 3, ib2: 0 },
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 6, ab: 0, epb: 0, spb: 1, ib: 3, ib2: 0 },
  { ns: 3, pb: 6, rb: 0, isb: 0, cb: 5, ab: 0, epb: 0, spb: 0, ib: 2, ib2: 0 },
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 7, ab: 0, epb: 1, spb: 0, ib: 2, ib2: 0 },
  { ns: 1, pb: 0, rb: 2, isb: 1, cb: 5, ab: 6, epb: 0, spb: 0, ib: 2, ib2: 3 },
  { ns: 1, pb: 0, rb: 2, isb: 0, cb: 7, ab: 8, epb: 0, spb: 0, ib: 2, ib2: 2 },
  { ns: 1, pb: 0, rb: 0, isb: 0, cb: 7, ab: 7, epb: 1, spb: 0, ib: 4, ib2: 0 },
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 5, ab: 5, epb: 1, spb: 0, ib: 2, ib2: 0 }
];
const P2 = [0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80, 0xc800, 0xffec, 0xfe80, 0xe800, 0xffe8, 0xff00, 0xfff0, 0xf000,
  0xf710, 0x008e, 0x7100, 0x08ce, 0x008c, 0x7310, 0x3100, 0x8cce, 0x088c, 0x3110, 0x6666, 0x366c, 0x17e8, 0x0ff0, 0x718e, 0x399c,
  0xaaaa, 0xf0f0, 0x5a5a, 0x33cc, 0x3c3c, 0x55aa, 0x9696, 0xa55a, 0x73ce, 0x13c8, 0x324c, 0x3bdc, 0x6996, 0xc33c, 0x9966, 0x0660,
  0x0272, 0x04e4, 0x4e40, 0x2720, 0xc936, 0x936c, 0x39c6, 0x639c, 0x9336, 0x9cc6, 0x817e, 0xe718, 0xccf0, 0x0fcc, 0x7744, 0xee22];
const P3 = [
  '0011001102210222', '0001001122112221', '0000200122112211', '0222002200110111', '0000000011221122', '0011001100220022', '0022002211111111', '0011001122112211',
  '0000000011112222', '0000111111112222', '0000111122222222', '0012001200120012', '0112011201120112', '0122012201220122', '0011011211221222', '0011200122002220',
  '0001001101121122', '0111001120012200', '0000112211221122', '0022002200221111', '0111011102220222', '0001000122212221', '0000001101220122', '0000110022102210',
  '0122012200110000', '0012001211222222', '0110122112210110', '0000011012211221', '0022110211020022', '0110011020022222', '0011012201220011', '0000200022112221',
  '0000000211221222', '0222002200120011', '0011001200220222', '0120012001200120', '0000111122220000', '0120120120120120', '0120201212010120', '0011220011220011',
  '0011112222000011', '0101010122222222', '0000000021212121', '0022112200221122', '0022001100220011', '0220122102201221', '0101222222220101', '0000212121212121',
  '0101010101012222', '0222011102220111', '0002111200021112', '0000211221122112', '0222011101110222', '0002111211121112', '0110011001102222', '0000000021122112',
  '0110011022222222', '0022001100110022', '0022112211220022', '0000000000002112', '0002000100020001', '0222122202221222', '0101222222222222', '0111201122012220'
].map((s) => [...s].map(Number));
const A2 = [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2,
  15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15];
const A3a = [3, 3, 15, 15, 8, 3, 15, 15, 8, 8, 6, 6, 6, 5, 3, 3, 3, 3, 8, 15, 3, 3, 6, 10, 5, 8, 8, 6, 8, 5, 15, 15,
  8, 15, 3, 5, 6, 10, 8, 15, 15, 3, 15, 5, 15, 15, 15, 15, 3, 15, 5, 5, 5, 8, 5, 10, 5, 10, 8, 13, 15, 12, 3, 3];
const A3b = [15, 8, 8, 3, 15, 15, 3, 8, 15, 15, 15, 15, 15, 15, 15, 8, 15, 8, 15, 3, 15, 8, 15, 8, 3, 15, 6, 10, 15, 15, 10, 8,
  15, 3, 15, 10, 10, 8, 9, 10, 6, 15, 8, 15, 3, 6, 6, 8, 15, 3, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 3, 15, 15, 8];
const W = { 2: [0, 21, 43, 64], 3: [0, 9, 18, 27, 37, 46, 55, 64], 4: [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64] };

function decodeBc7Block(buf, o, out, w, x, y) {
  let bitPos = 0;
  const bit = (n) => { let v = 0; for (let i = 0; i < n; i++, bitPos++) v |= ((buf[o + (bitPos >> 3)] >> (bitPos & 7)) & 1) << i; return v; };
  let mode = 0; while (mode < 8 && !bit(1)) mode++;
  const put = (i, r, g, b, a) => { const d = ((y + (i >> 2)) * w + x + (i & 3)) * 4; out[d] = r; out[d + 1] = g; out[d + 2] = b; out[d + 3] = a; };
  if (mode === 8) { for (let i = 0; i < 16; i++) put(i, 0, 0, 0, 0); return; }
  const m = BC7_MODES[mode];
  const part = bit(m.pb); const rot = bit(m.rb); const isel = bit(m.isb);
  const n = m.ns * 2;
  const ep = Array.from({ length: n }, () => [0, 0, 0, 255]);
  for (let c = 0; c < 3; c++) for (let e = 0; e < n; e++) ep[e][c] = bit(m.cb);
  if (m.ab) for (let e = 0; e < n; e++) ep[e][3] = bit(m.ab);
  const prec = [m.cb, m.cb, m.cb, m.ab];
  if (m.epb) for (let e = 0; e < n; e++) { const p = bit(1); for (let c = 0; c < 4; c++) if (prec[c]) ep[e][c] = (ep[e][c] << 1) | p; }
  if (m.spb) for (let s = 0; s < m.ns; s++) { const p = bit(1); for (const e of [2 * s, 2 * s + 1]) for (let c = 0; c < 3; c++) ep[e][c] = (ep[e][c] << 1) | p; }
  const extra = m.epb || m.spb ? 1 : 0;
  for (let e = 0; e < n; e++) for (let c = 0; c < 4; c++) {
    const bits = c === 3 ? (m.ab ? m.ab + (m.epb ? 1 : 0) : 0) : m.cb + extra;
    if (!bits) { ep[e][c] = 255; continue; }
    const v = ep[e][c] << (8 - bits);
    ep[e][c] = v | (v >> bits);
  }
  const subset = (i) => (m.ns === 1 ? 0 : m.ns === 2 ? (P2[part] >> i) & 1 : P3[part][i]);
  const anchor = (i) => i === 0 || (m.ns === 2 && i === A2[part]) || (m.ns === 3 && (i === A3a[part] || i === A3b[part]));
  const idx1 = []; for (let i = 0; i < 16; i++) idx1.push(bit(anchor(i) ? m.ib - 1 : m.ib));
  const idx2 = []; if (m.ib2) for (let i = 0; i < 16; i++) idx2.push(bit(i === 0 ? m.ib2 - 1 : m.ib2));
  for (let i = 0; i < 16; i++) {
    const s = subset(i); const e0 = ep[2 * s]; const e1 = ep[2 * s + 1];
    let ci = idx1[i]; let ai = idx1[i]; let cw = W[m.ib]; let aw = W[m.ib];
    if (m.ib2) { if (isel) { ci = idx2[i]; cw = W[m.ib2]; } else { ai = idx2[i]; aw = W[m.ib2]; } }
    const lerp = (a, b, wt) => ((64 - wt) * a + wt * b + 32) >> 6;
    let px = [lerp(e0[0], e1[0], cw[ci]), lerp(e0[1], e1[1], cw[ci]), lerp(e0[2], e1[2], cw[ci]), lerp(e0[3], e1[3], aw[ai])];
    if (rot === 1) px = [px[3], px[1], px[2], px[0]];
    else if (rot === 2) px = [px[0], px[3], px[2], px[1]];
    else if (rot === 3) px = [px[0], px[1], px[3], px[2]];
    put(i, px[0], px[1], px[2], px[3]);
  }
}

/** Top mip of a DDS as { width, height, format, rgba: Uint8ClampedArray }. */
function decode(buf) {
  const h = header(buf);
  const { width: w, height: hgt } = h;
  const rgba = new Uint8ClampedArray(w * hgt * 4).fill(255);
  const bw = Math.max(1, w >> 2); const bh = Math.max(1, hgt >> 2);
  const bs = h.format === 'BC1' ? 8 : 16;
  let o = h.offset;
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++, o += bs) {
    if (h.format === 'BC1') decodeBc1Block(buf, o, rgba, w, bx * 4, by * 4, true);
    else if (h.format === 'BC3') { decodeBc3Alpha(buf, o, rgba, w, bx * 4, by * 4); decodeBc1Block(buf, o + 8, rgba, w, bx * 4, by * 4, false); }
    else decodeBc7Block(buf, o, rgba, w, bx * 4, by * 4);
  }
  return { width: w, height: hgt, format: h.format, rgba };
}

// ── encode ──────────────────────────────────────────────────────────────────
const to565 = (r, g, b) => ((Math.round(r * 31 / 255) << 11) | (Math.round(g * 63 / 255) << 5) | Math.round(b * 31 / 255)) & 0xffff;

function encodeColorBlock(px, dst, o) {
  // Endpoints along the principal axis of the block's colours.
  let mr = 0; let mg = 0; let mb = 0;
  for (let i = 0; i < 16; i++) { mr += px[i * 4]; mg += px[i * 4 + 1]; mb += px[i * 4 + 2]; }
  mr /= 16; mg /= 16; mb /= 16;
  let cov = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 16; i++) {
    const r = px[i * 4] - mr; const g = px[i * 4 + 1] - mg; const b = px[i * 4 + 2] - mb;
    cov[0] += r * r; cov[1] += r * g; cov[2] += r * b; cov[3] += g * g; cov[4] += g * b; cov[5] += b * b;
  }
  let ax = [1, 1, 1];
  for (let k = 0; k < 6; k++) {
    const nx = [cov[0] * ax[0] + cov[1] * ax[1] + cov[2] * ax[2], cov[1] * ax[0] + cov[3] * ax[1] + cov[4] * ax[2], cov[2] * ax[0] + cov[4] * ax[1] + cov[5] * ax[2]];
    const len = Math.hypot(...nx) || 1; ax = nx.map((v) => v / len);
  }
  let lo = Infinity; let hi = -Infinity;
  for (let i = 0; i < 16; i++) {
    const t = (px[i * 4] - mr) * ax[0] + (px[i * 4 + 1] - mg) * ax[1] + (px[i * 4 + 2] - mb) * ax[2];
    if (t < lo) lo = t; if (t > hi) hi = t;
  }
  const clamp = (v) => Math.max(0, Math.min(255, v));
  let c0 = to565(clamp(mr + ax[0] * hi), clamp(mg + ax[1] * hi), clamp(mb + ax[2] * hi));
  let c1 = to565(clamp(mr + ax[0] * lo), clamp(mg + ax[1] * lo), clamp(mb + ax[2] * lo));
  if (c0 < c1) [c0, c1] = [c1, c0];
  dst.writeUInt16LE(c0, o); dst.writeUInt16LE(c1, o + 2);
  if (c0 === c1) { dst.writeUInt32LE(0, o + 4); return; }
  const a = color565(c0); const b = color565(c1);
  const pal = [a, b, a.map((v, i) => (2 * v + b[i]) / 3), a.map((v, i) => (v + 2 * b[i]) / 3)];
  let bits = 0;
  for (let i = 0; i < 16; i++) {
    let best = 0; let bd = Infinity;
    for (let k = 0; k < 4; k++) {
      const d = (px[i * 4] - pal[k][0]) ** 2 + (px[i * 4 + 1] - pal[k][1]) ** 2 + (px[i * 4 + 2] - pal[k][2]) ** 2;
      if (d < bd) { bd = d; best = k; }
    }
    bits |= best << (2 * i);
  }
  dst.writeUInt32LE(bits >>> 0, o + 4);
}

function encodeAlphaBlock(px, dst, o) {
  let lo = 255; let hi = 0;
  for (let i = 0; i < 16; i++) { const a = px[i * 4 + 3]; if (a < lo) lo = a; if (a > hi) hi = a; }
  dst[o] = hi; dst[o + 1] = lo;
  const pal = [hi, lo]; for (let i = 1; i < 7; i++) pal.push(((7 - i) * hi + i * lo) / 7);
  let bits = 0n;
  for (let i = 0; i < 16; i++) {
    let best = 0; let bd = Infinity;
    for (let k = 0; k < 8; k++) { const d = Math.abs(px[i * 4 + 3] - pal[k]); if (d < bd) { bd = d; best = k; } }
    if (hi === lo) best = 0;
    bits |= BigInt(best) << BigInt(3 * i);
  }
  for (let i = 0; i < 6; i++) dst[o + 2 + i] = Number((bits >> BigInt(8 * i)) & 0xffn);
}

function halve(rgba, w, h) {
  const nw = Math.max(1, w >> 1); const nh = Math.max(1, h >> 1);
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) for (let c = 0; c < 4; c++) {
    let s = 0; let n = 0;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const sx = Math.min(w - 1, x * 2 + dx); const sy = Math.min(h - 1, y * 2 + dy);
      s += rgba[(sy * w + sx) * 4 + c]; n++;
    }
    out[(y * nw + x) * 4 + c] = s / n;
  }
  return out;
}

/** RGBA → DDS (BC1 or BC3) with all mips. */
function encode(rgba, width, height, format) {
  const bs = format === 'BC1' ? 8 : 16;
  const chunks = [];
  let mips = 0; let w = width; let h = height; let img = rgba;
  for (;;) {
    const bw = Math.max(1, (w + 3) >> 2); const bh = Math.max(1, (h + 3) >> 2);
    const data = Buffer.alloc(bw * bh * bs);
    const px = new Uint8ClampedArray(64);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      for (let i = 0; i < 16; i++) {
        const sx = Math.min(w - 1, bx * 4 + (i & 3)); const sy = Math.min(h - 1, by * 4 + (i >> 2));
        for (let c = 0; c < 4; c++) px[i * 4 + c] = img[(sy * w + sx) * 4 + c];
      }
      const o = (by * bw + bx) * bs;
      if (format === 'BC1') encodeColorBlock(px, data, o);
      else { encodeAlphaBlock(px, data, o); encodeColorBlock(px, data, o + 8); }
    }
    chunks.push(data); mips++;
    if (w === 1 && h === 1) break;
    img = halve(img, w, h); w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
  }
  const head = Buffer.alloc(128);
  head.write('DDS ', 0, 'latin1');
  head.writeUInt32LE(124, 4);
  head.writeUInt32LE(0x1 | 0x2 | 0x4 | 0x1000 | 0x20000 | 0x80000, 8);
  head.writeUInt32LE(height, 12); head.writeUInt32LE(width, 16);
  head.writeUInt32LE(chunks[0].length, 20);
  head.writeUInt32LE(mips, 28);
  head.writeUInt32LE(32, 76); head.writeUInt32LE(0x4, 80);
  head.write(format === 'BC1' ? 'DXT1' : 'DXT5', 84, 'latin1');
  head.writeUInt32LE(0x1000 | 0x8 | 0x400000, 108);
  return Buffer.concat([head, ...chunks]);
}

// ── PNG (previews) ──────────────────────────────────────────────────────────
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(b) { let c = -1; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32LE(0); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** RGBA → PNG, scaled down by an integer step for previews. */
function png(rgba, width, height, step = 1) {
  const w = Math.floor(width / step); const h = Math.floor(height / step);
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) raw[y * (w * 4 + 1) + 1 + x * 4 + c] = rgba[((y * step) * width + x * step) * 4 + c];
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

module.exports = { decode, encode, png, header };
