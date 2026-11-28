#!/usr/bin/env node
/**
 * Procedural texture set for a hold's guard armor: quilted gambeson, plain
 * wool, leather straps, hammered iron, lamellar plate and the emblem boss.
 *   node textures.js <palette.json> <outdir> <hold>
 * Writes <outdir>/textures/oathbound/<hold>/<name>.dds and <name>_n.dds
 * (normal alpha = specular), plus <name>.png previews next to them.
 * Palette: { gambeson:[r,g,b], wool:[r,g,b], leather:[r,g,b], iron:[r,g,b],
 *            paint:[r,g,b], emblem:"<texture path of the hold's shield symbol>" }
 */
'use strict';

const fs = require('fs');
const path = require('path');
const dds = require('./dds');
const { texture } = require('./assets');

// ── noise ───────────────────────────────────────────────────────────────────
function hash(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
const smooth = (t) => t * t * (3 - 2 * t);
/** Tileable value noise: period p cells across the [0,1) square. */
function vnoise(u, v, p, seed) {
  const x = u * p; const y = v * p;
  const xi = Math.floor(x); const yi = Math.floor(y);
  const fx = smooth(x - xi); const fy = smooth(y - yi);
  const m = (a) => ((a % p) + p) % p;
  const a = hash(m(xi), m(yi), seed); const b = hash(m(xi + 1), m(yi), seed);
  const c = hash(m(xi), m(yi + 1), seed); const d = hash(m(xi + 1), m(yi + 1), seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function fbm(u, v, p, octaves, seed) {
  let s = 0; let amp = 0.5; let tot = 0;
  for (let o = 0; o < octaves; o++) {
    s += vnoise(u, v, p << o, seed + o * 17) * amp; tot += amp; amp *= 0.5;
  }
  return s / tot;
}
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);

// ── image helpers ───────────────────────────────────────────────────────────
function build(size, fn) {
  const col = new Float32Array(size * size * 3);
  const height = new Float32Array(size * size);
  const spec = new Float32Array(size * size);
  const alpha = new Float32Array(size * size).fill(1);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const r = fn((x + 0.5) / size, (y + 0.5) / size);
      col[i * 3] = r.c[0]; col[i * 3 + 1] = r.c[1]; col[i * 3 + 2] = r.c[2];
      height[i] = r.h; spec[i] = r.s; if (r.a !== undefined) alpha[i] = r.a;
    }
  }
  return { size, col, height, spec, alpha };
}

function write(img, outBase, strength, wrap = true) {
  const { size } = img;
  const rgba = Buffer.alloc(size * size * 4);
  const nrm = Buffer.alloc(size * size * 4);
  const H = (x, y) => {
    if (wrap) { x = (x + size) % size; y = (y + size) % size; } else { x = clamp(x, 0, size - 1); y = clamp(y, 0, size - 1); }
    return img.height[y * size + x];
  };
  let transparent = false;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      for (let k = 0; k < 3; k++) rgba[i * 4 + k] = clamp(Math.round(img.col[i * 3 + k]), 0, 255);
      rgba[i * 4 + 3] = Math.round(clamp(img.alpha[i]) * 255);
      if (img.alpha[i] < 0.98) transparent = true;
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      // Tangent-space normal, DirectX convention (green = -d/drow).
      const n = [-dx, -dy, 1]; const l = Math.hypot(...n);
      nrm[i * 4] = Math.round((n[0] / l * 0.5 + 0.5) * 255);
      nrm[i * 4 + 1] = Math.round((n[1] / l * 0.5 + 0.5) * 255);
      nrm[i * 4 + 2] = Math.round((n[2] / l * 0.5 + 0.5) * 255);
      nrm[i * 4 + 3] = Math.round(clamp(img.spec[i]) * 255);
    }
  }
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  fs.writeFileSync(`${outBase}.dds`, dds.encode(rgba, size, size, transparent ? 'BC3' : 'BC1'));
  fs.writeFileSync(`${outBase}_n.dds`, dds.encode(nrm, size, size, 'BC3'));
  fs.writeFileSync(`${outBase}.png`, dds.png(rgba, size, size, size > 512 ? 2 : 1));
}

// ── materials ───────────────────────────────────────────────────────────────
function cloth(u, v, base, seed) {
  // Coarse wool: weave + slubs + blotches.
  const weave = (Math.sin(u * Math.PI * 2 * 180) * Math.sin(v * Math.PI * 2 * 180)) * 0.5 + 0.5;
  const slub = fbm(u * 1, v * 8, 16, 3, seed);
  const blot = fbm(u, v, 4, 4, seed + 5);
  const t = 0.75 + weave * 0.12 + (slub - 0.5) * 0.25 + (blot - 0.5) * 0.35;
  return { c: base.map((x) => x * t), h: weave * 0.15 + slub * 0.2 };
}

function gambeson(pal) {
  // Diamond quilting, 6 diamonds across the tile, with stitch grooves.
  return build(1024, (u, v) => {
    const base = cloth(u, v, pal.gambeson, 3);
    const a = (u + v) * 4; const b = (u - v) * 4;
    const da = Math.abs(a - Math.round(a)); const db = Math.abs(b - Math.round(b));
    const d = Math.min(da, db);
    const puff = Math.sqrt(clamp(1 - (1 - 2 * d) ** 2));
    const groove = clamp(1 - d / 0.035);
    // Stitches: dashes along the grooves.
    const along = da < db ? b : a;
    const stitch = groove > 0.3 && (along * 14 - Math.floor(along * 14)) < 0.55 ? 1 : 0;
    let c = base.c.map((x) => x * (0.78 + 0.22 * puff));
    if (stitch) c = mix(c, pal.leather.map((x) => x * 1.1), 0.55);
    return { c, h: puff * 1.6 + base.h - groove * 0.4 + stitch * 0.15, s: 0.06 };
  });
}

function wool(pal) {
  return build(512, (u, v) => {
    const base = cloth(u, v, pal.wool, 11);
    const fold = fbm(u * 0.5 + 0.3, v, 3, 2, 21);
    return { c: base.c.map((x) => x * (0.8 + fold * 0.35)), h: base.h + fold * 0.8, s: 0.05 };
  });
}

function trousers(pal) {
  // Heavy twill: diagonal weave, a darker seam down the outside of each leg (u = 0).
  return build(512, (u, v) => {
    const base = cloth(u, v, pal.trousers, 31);
    const twill = (Math.sin((u + v) * Math.PI * 2 * 90) * 0.5 + 0.5);
    const seam = Math.min(u, 1 - u) < 0.012;
    const mud = smooth(clamp((0.35 - v) / 0.35)) * fbm(u, v, 6, 3, 33); // muddier towards the ankle
    let c = base.c.map((x) => x * (0.85 + twill * 0.12));
    c = mix(c, [46, 40, 28], mud * 0.6);
    if (seam) c = c.map((x) => x * 0.6);
    return { c, h: base.h + twill * 0.2 - (seam ? 0.6 : 0), s: 0.05 };
  });
}

function leatherBase(u, v, pal, seed) {
  const grain = fbm(u, v, 48, 3, seed);
  const crease = clamp(1 - Math.abs(fbm(u, v, 8, 3, seed + 9) - 0.5) / 0.015);
  const blot = fbm(u, v, 3, 3, seed + 3);
  const t = 0.78 + grain * 0.2 + (blot - 0.5) * 0.25 - crease * 0.1;
  return { c: pal.leather.map((x) => x * t), h: grain * 0.3 - crease * 0.25 };
}

function leather(pal) {
  // Strap leather: tiles along u; stitched rows near both long edges (v).
  return build(512, (u, v) => {
    const b = leatherBase(u, v, pal, 41);
    const edge = Math.min(v, 1 - v);
    const bevel = smooth(clamp(edge / 0.06));
    const row = Math.abs(edge - 0.11) < 0.012 && (u * 24 - Math.floor(u * 24)) < 0.6;
    let c = b.c.map((x) => x * (0.65 + 0.35 * bevel));
    if (row) c = mix(c, [150, 128, 95], 0.6);
    return { c, h: b.h + bevel * 1.2 - (row ? 0.3 : 0), s: 0.22 };
  });
}

function ironBase(u, v, pal, seed) {
  const ham = fbm(u, v, 10, 3, seed);
  const pits = fbm(u, v, 64, 2, seed + 7);
  const t = 0.78 + (ham - 0.5) * 0.35 + (pits - 0.5) * 0.15;
  return { c: pal.iron.map((x) => x * t), h: ham * 1.0 + pits * 0.15, s: 0.35 + ham * 0.2 };
}

function iron(pal) {
  // Hammered band iron: tiles along u, rivets on a row near the top edge.
  return build(512, (u, v) => {
    const b = ironBase(u, v, pal, 61);
    const edge = Math.min(v, 1 - v);
    const bevel = smooth(clamp(edge / 0.08));
    const ru = (u * 4) - Math.floor(u * 4) - 0.5; const rv = (v - 0.2) * 4;
    const rd = Math.hypot(ru, rv) / 0.11;
    const rivet = rd < 1 ? Math.sqrt(1 - rd * rd) : 0;
    let c = b.c.map((x) => x * (0.55 + 0.45 * bevel) * (1 + rivet * 0.35));
    if (edge < 0.03) c = c.map((x) => x * 1.08); // worn edge
    return { c, h: b.h + bevel * 2 + rivet * 2.5, s: b.s * (0.6 + 0.4 * bevel) + rivet * 0.2 };
  });
}

function lamellar(pal) {
  // One plate over the whole [0,1] square: rounded bottom, two lace holes
  // with a leather lace near the top, a pressed central ridge.
  return build(512, (u, v) => {
    const b = ironBase(u, v, pal, 77);
    const x = (u - 0.5) * 2; const y = v; // y down
    const inset = 0.06;
    let inside = Math.min(1 - Math.abs(x), y, 1 - y) / inset;
    if (y > 0.6) { // rounded bottom corners
      const cy = (y - 0.6) / 0.4; inside = Math.min(inside, (1 - Math.hypot(x, cy)) / inset);
    }
    const bevel = smooth(clamp(inside));
    const ridge = Math.max(0, 1 - Math.abs(x) / 0.18) * smooth(clamp((y - 0.25) / 0.2)) * smooth(clamp((0.92 - y) / 0.2));
    const holeY = 0.13;
    const hole = [-0.35, 0.35].some((hx) => Math.hypot((x - hx) * 0.5, y - holeY) < 0.035);
    const lace = Math.abs(y - holeY) < 0.03 && Math.abs(x) < 0.6;
    let c = b.c.map((k) => k * (0.5 + 0.5 * bevel) * (1 + ridge * 0.2));
    let h = b.h + bevel * 3 + ridge * 1.5; let s = b.s * bevel;
    if (lace) { const l = leatherBase(u, v, pal, 5); c = l.c; h = 3.6 + l.h; s = 0.2; }
    if (hole) { c = [15, 13, 12]; h = 0.5; s = 0; }
    if (inside < 1) c = c.map((k) => k * (0.75 + 0.25 * clamp(inside)) * (inside < 0.35 ? 1.08 : 1));
    return { c, h, s, a: inside > 0 ? 1 : 0 };
  });
}

function emblem(pal) {
  // Round boss: raised rim, the hold's symbol embossed and painted in the middle.
  const src = dds.decode(texture(pal.emblem));
  const sample = (u, v) => {
    const x = clamp(Math.floor(u * src.width), 0, src.width - 1); const y = clamp(Math.floor(v * src.height), 0, src.height - 1);
    const i = (y * src.width + x) * 4;
    return [src.rgba[i], src.rgba[i + 1], src.rgba[i + 2], src.rgba[i + 3] / 255];
  };
  return build(512, (u, v) => {
    const b = ironBase(u, v, pal, 91);
    const r = Math.hypot(u - 0.5, v - 0.5) * 2;
    const dome = Math.sqrt(clamp(1 - r * r));
    const rim = clamp(1 - Math.abs(r - 0.9) / 0.06);
    const studs = r > 0.84 && r < 0.96 && (() => { const a = Math.atan2(v - 0.5, u - 0.5) / (Math.PI * 2) * 16; const f = a - Math.round(a); return Math.hypot(f * 0.35, (r - 0.9) * 4) < 0.08; })();
    // The symbol ring sits just inside the rim.
    const su = (u - 0.5) / 1.02 + 0.5; const sv = (v - 0.5) / 1.02 + 0.5;
    const sym = su >= 0 && su <= 1 && sv >= 0 && sv <= 1 ? sample(su, sv) : [0, 0, 0, 0];
    // The symbol is green line work (and pale fills) over a dark field.
    const lum = (sym[0] + sym[1] + sym[2]) / 765;
    const inside = sym[3] > 0.5 && r < 0.82 ? 1 : 0;
    const line = inside * clamp((sym[1] - (sym[0] + sym[2]) / 2 - 6) / 18);
    const fill = inside * clamp((lum - 0.4) / 0.15) * (1 - line);
    const m = Math.max(line, fill);
    let c = b.c.map((k) => k * (0.7 + dome * 0.3 + rim * 0.3));
    c = mix(c, pal.paint.map((k) => k * (0.8 + lum * 0.6)), line * 0.95);
    c = mix(c, pal.fill || pal.leather.map((k) => k * 1.4), fill * 0.85);
    if (studs) c = c.map((k) => k * 1.5);
    return { c, h: b.h * 0.5 + dome * 2 + rim * 2 + m * 1.2 + (studs ? 1.5 : 0), s: (b.s * 0.8 + rim * 0.2) * (1 - m * 0.7), a: r < 1 ? 1 : 0 };
  });
}

const SETS = { gambeson: [gambeson, 3.5], wool: [wool, 6], trousers: [trousers, 5], leather: [leather, 8], iron: [iron, 6], lamellar: [lamellar, 8], emblem: [emblem, 8, false] };

function run(pal, outDir, hold, only) {
  const written = [];
  for (const [name, [fn, strength, wrap]] of Object.entries(SETS)) {
    if (only && !only.includes(name)) continue;
    const base = path.join(outDir, 'textures', 'oathbound', hold, name);
    write(fn(pal), base, strength, wrap !== false);
    written.push(base);
  }
  return written;
}

module.exports = { run };

if (require.main === module) {
  const [palFile, outDir, hold, ...only] = process.argv.slice(2);
  for (const f of run(JSON.parse(fs.readFileSync(palFile, 'utf8')), outDir, hold, only.length ? only : null)) console.log(f);
}
