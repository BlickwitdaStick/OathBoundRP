#!/usr/bin/env node
'use strict';

// Rebuilds Every Town A Temple.esp without the temples that sit where JK's Skyrim,
// The Great Cities or Cities of the North build, so their buildings, terrain,
// navmesh and locations win in those towns.
// node trim-every-town-a-temple.js <source esp> <out esp> <city plugin>...

const fs = require('fs');
const zlib = require('zlib');

const CELL_SIZE = 4096;

function readFields(d) {
  const out = [];
  let p = 0;
  while (p + 6 <= d.length) {
    const type = d.toString('latin1', p, p + 4);
    const size = d.readUInt16LE(p + 4);
    out.push({ type, data: d.slice(p + 6, p + 6 + size) });
    p += 6 + size;
  }
  return out;
}

function recordData(b, o) {
  const size = b.readUInt32LE(o + 4);
  const flags = b.readUInt32LE(o + 8);
  const d = b.slice(o + 24, o + 24 + size);
  if (!(flags & 0x40000)) return d;
  try { return zlib.inflateSync(d.slice(4)); } catch { return Buffer.alloc(0); }
}

function mastersOf(b) {
  const hs = b.readUInt32LE(4);
  return [...b.slice(24, 24 + hs).toString('latin1').matchAll(/MAST[\s\S]{2}([^\0]+)\0/g)].map((m) => m[1]);
}

// Exterior cells (world-local id -> {world, grid}), their LAND/new refs, and the Skyrim.esm records overridden.
function survey(file) {
  const b = fs.readFileSync(file);
  const masters = mastersOf(b);
  const own = masters.length;
  const sky = masters.findIndex((m) => m.toLowerCase() === 'skyrim.esm');
  const cells = new Map();
  const overridden = new Set();
  (function walk(s, e, ctx) {
    let o = s;
    while (o < e) {
      const t = b.toString('latin1', o, o + 4);
      const sz = b.readUInt32LE(o + 4);
      if (t === 'GRUP') {
        const gt = b.readUInt32LE(o + 12);
        const next = { ...ctx };
        if (gt === 1) next.world = b.readUInt32LE(o + 8) & 0xffffff;
        if (gt === 2) next.world = null;
        if (gt >= 6 && gt <= 10) next.cell = b.readUInt32LE(o + 8) & 0xffffff;
        walk(o + 24, o + sz, next);
        o += sz;
        continue;
      }
      const id = b.readUInt32LE(o + 12);
      if ((id >>> 24) === sky) overridden.add(`${t}:${id & 0xffffff}`);
      const key = t === 'CELL' ? id & 0xffffff : ctx.cell;
      if (key != null && ctx.world != null) {
        if (!cells.has(key)) cells.set(key, { world: ctx.world, land: false, grid: false, refs: [] });
        const c = cells.get(key);
        if (t === 'CELL' && !(b.readUInt32LE(o + 8) & 0x400) && readFields(recordData(b, o)).some((x) => x.type === 'XCLC')) c.grid = true;
        if (t === 'LAND') c.land = true;
        if ((t === 'REFR' || t === 'ACHR') && (id >>> 24) === own) {
          const f = readFields(recordData(b, o)).find((x) => x.type === 'DATA' && x.data.length >= 12);
          if (f) c.refs.push([f.data.readFloatLE(0), f.data.readFloatLE(4), f.data.readFloatLE(8)]);
        }
      }
      o += 24 + sz;
    }
  })(24 + b.readUInt32LE(4), b.length, {});
  return { cells, overridden };
}

function conflictingCells(source, cities) {
  const drop = new Set();
  for (const [cell, c] of source.cells) {
    if (!c.grid) continue;
    for (const city of cities) {
      const k = city.cells.get(cell);
      if (!k) continue;
      const collides = c.refs.some((a) => k.refs.some((q) => Math.hypot(a[0] - q[0], a[1] - q[1]) < 250 && Math.abs(a[2] - q[2]) < 400));
      if ((c.land && k.land) || collides) drop.add(cell);
    }
  }
  return drop;
}

function main() {
  const [src, out, ...cityFiles] = process.argv.slice(2);
  if (!src || !out || cityFiles.length === 0) throw new Error('usage: trim-every-town-a-temple.js <source esp> <out esp> <city plugin>...');
  const source = survey(src);
  const cities = cityFiles.map(survey);
  const cityOverrides = new Set(cities.flatMap((c) => [...c.overridden]));
  const drop = conflictingCells(source, cities);

  const b = fs.readFileSync(src);
  const masters = mastersOf(b);
  const sky = masters.findIndex((m) => m.toLowerCase() === 'skyrim.esm');

  // Grid squares of the dropped cells, per world: persistent references there go too.
  const droppedGrid = new Set();
  (function walk(s, e, ctx) {
    let o = s;
    while (o < e) {
      const t = b.toString('latin1', o, o + 4);
      const sz = b.readUInt32LE(o + 4);
      if (t === 'GRUP') {
        const gt = b.readUInt32LE(o + 12);
        const next = { ...ctx };
        if (gt === 1) next.world = b.readUInt32LE(o + 8) & 0xffffff;
        walk(o + 24, o + sz, next);
        o += sz;
        continue;
      }
      if (t === 'CELL' && drop.has(b.readUInt32LE(o + 12) & 0xffffff)) {
        const xclc = readFields(recordData(b, o)).find((x) => x.type === 'XCLC');
        if (xclc) droppedGrid.add(`${ctx.world}:${xclc.data.readInt32LE(0)}:${xclc.data.readInt32LE(4)}`);
      }
      o += 24 + sz;
    }
  })(24 + b.readUInt32LE(4), b.length, {});

  let kept = 0;
  let removed = 0;
  function keepRecord(t, id, ctx, o) {
    const local = id & 0xffffff;
    if (t === 'NAVI') return false;
    if (t === 'LCTN' && (id >>> 24) === sky && cityOverrides.has(`LCTN:${local}`)) return false;
    if (t === 'CELL' && drop.has(local)) return false;
    if (ctx.cell != null && drop.has(ctx.cell)) return false;
    if ((t === 'REFR' || t === 'ACHR') && ctx.world != null && ctx.cell != null && !(source.cells.get(ctx.cell) || {}).grid) {
      const f = readFields(recordData(b, o)).find((x) => x.type === 'DATA' && x.data.length >= 12);
      if (f) {
        const gx = Math.floor(f.data.readFloatLE(0) / CELL_SIZE);
        const gy = Math.floor(f.data.readFloatLE(4) / CELL_SIZE);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          if (droppedGrid.has(`${ctx.world}:${gx + dx}:${gy + dy}`)) return false;
        }
      }
    }
    return true;
  }

  function rebuild(s, e, ctx) {
    const parts = [];
    let o = s;
    while (o < e) {
      const t = b.toString('latin1', o, o + 4);
      const sz = b.readUInt32LE(o + 4);
      if (t === 'GRUP') {
        const gt = b.readUInt32LE(o + 12);
        const next = { ...ctx };
        if (gt === 1) next.world = b.readUInt32LE(o + 8) & 0xffffff;
        if (gt === 2) next.world = null;
        if (gt >= 6 && gt <= 10) next.cell = b.readUInt32LE(o + 8) & 0xffffff;
        const body = rebuild(o + 24, o + sz, next);
        if (body.length > 0) {
          const head = Buffer.from(b.slice(o, o + 24));
          head.writeUInt32LE(24 + body.length, 4);
          parts.push(head, body);
        }
        o += sz;
        continue;
      }
      const id = b.readUInt32LE(o + 12);
      if (keepRecord(t, id, ctx, o)) { parts.push(b.slice(o, o + 24 + sz)); kept++; } else removed++;
      o += 24 + sz;
    }
    return Buffer.concat(parts);
  }

  const hs = b.readUInt32LE(4);
  const header = Buffer.from(b.slice(0, 24 + hs));
  const body = rebuild(24 + hs, b.length, {});
  fs.writeFileSync(out, Buffer.concat([header, body]));
  console.log(`kept ${kept} records, removed ${removed}; temples removed in ${drop.size} cells`);
}

main();
