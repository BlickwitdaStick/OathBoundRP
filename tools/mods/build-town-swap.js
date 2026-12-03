#!/usr/bin/env node
'use strict';

// Builds a patch that hands towns over to replacement town mods (ClefJ's Morthal,
// ClefJ's Winterhold) when older town mods (JK's Skyrim, The Great Cities, COTN,
// Lanterns) still load for the rest of Skyrim.
//
// In every exterior cell the new town mods build in, anything an old town mod
// added is turned off (initially disabled), and anything it changed in the base
// game (references, terrain, cell data) goes back to the base game version, unless
// the new town mod changes it itself or a plugin outside the old set already has
// the last word on it. The patch loads after the old mods and before the new ones.
//
// node build-town-swap.js --data <dir> --settings <server-settings.json> --out <esp>
//   --old <plugin>... --new <plugin>...

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const FLAG_LIGHT = 0x200;
const FLAG_PERSISTENT = 0x400;
const FLAG_DISABLED = 0x800;
const FLAG_DELETED = 0x20;
const FLAG_COMPRESSED = 0x40000;
const CELL_SIZE = 4096;
const BASE_CHAIN = 'unofficial skyrim special edition patch.esp';

function args() {
  const out = { old: [], new: [] };
  let list = null;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--old' || a === '--new') { list = out[a.slice(2)]; continue; }
    if (a === '--data' || a === '--settings' || a === '--out') { out[a.slice(2)] = argv[++i]; list = null; continue; }
    if (!list) throw new Error(`unexpected argument ${a}`);
    list.push(a);
  }
  if (!out.data || !out.settings || !out.out || !out.old.length || !out.new.length) {
    throw new Error('usage: build-town-swap.js --data <dir> --settings <json> --out <esp> --old <plugin>... --new <plugin>...');
  }
  return out;
}

function readFields(d) {
  const out = [];
  let p = 0;
  while (p + 6 <= d.length) {
    const type = d.toString('latin1', p, p + 4);
    let size = d.readUInt16LE(p + 4);
    if (type === 'XXXX') { size = d.readUInt32LE(p + 6); p += 10; out.push({ type: d.toString('latin1', p, p + 4), data: d.slice(p + 6, p + 6 + size) }); p += 6 + size; continue; }
    out.push({ type, data: d.slice(p + 6, p + 6 + size) });
    p += 6 + size;
  }
  return out;
}

function recordData(b, o) {
  const size = b.readUInt32LE(o + 4);
  const flags = b.readUInt32LE(o + 8);
  const d = b.slice(o + 24, o + 24 + size);
  if (!(flags & FLAG_COMPRESSED)) return d;
  try { return zlib.inflateSync(d.slice(4)); } catch { return Buffer.alloc(0); }
}

function mastersOf(b) {
  const hs = b.readUInt32LE(4);
  return [...b.slice(24, 24 + hs).toString('latin1').matchAll(/MAST..([^\0]+)\0/g)].map((m) => m[1]);
}

const lc = (s) => s.toLowerCase();

// Walks a plugin and calls visit(rec) for every WRLD, and every CELL, LAND, REFR and ACHR
// under a worldspace or in an interior cell.
function walkWorlds(name, b, visit) {
  const masters = mastersOf(b);
  const origin = (id) => ((id >>> 24) < masters.length ? lc(masters[id >>> 24]) : lc(name));
  const key = (id) => `${origin(id)}|${(id & 0xffffff).toString(16)}`;
  (function walk(s, e, ctx) {
    let o = s;
    while (o < e) {
      const t = b.toString('latin1', o, o + 4);
      const sz = b.readUInt32LE(o + 4);
      if (t === 'GRUP') {
        const label = b.readUInt32LE(o + 8);
        const gt = b.readUInt32LE(o + 12);
        const top = gt === 0 ? b.toString('latin1', o + 8, o + 12) : null;
        if (top && top !== 'WRLD' && top !== 'CELL') { o += sz; continue; }
        const next = { ...ctx };
        if (top === 'CELL') next.interior = true;
        if (gt === 2) { next.block = label; next.cell = null; }
        if (gt === 3) next.sub = label;
        if (gt === 1) { next.world = key(label); next.block = null; next.sub = null; next.cell = null; }
        if (gt === 4) next.block = label;
        if (gt === 5) next.sub = label;
        if (gt === 6) next.cell = key(label);
        if (gt === 8) next.persistentGroup = true;
        if (gt === 9) next.persistentGroup = false;
        walk(o + 24, o + sz, next);
        o += sz;
        continue;
      }
      if (ctx.world || ctx.interior || t === 'WRLD') {
        const id = b.readUInt32LE(o + 12);
        visit({ type: t, id, key: key(id), flags: b.readUInt32LE(o + 8), o, size: sz, ctx, b, plugin: name, masters, origin });
      }
      o += 24 + sz;
    }
  })(24 + b.readUInt32LE(4), b.length, {});
}

function position(rec) {
  const f = readFields(recordData(rec.b, rec.o)).find((x) => x.type === 'DATA' && x.data.length >= 24);
  return f ? { pos: [f.data.readFloatLE(0), f.data.readFloatLE(4), f.data.readFloatLE(8)], raw: f.data.slice(0, 24) } : null;
}

function cellGrid(rec) {
  if (rec.flags & FLAG_PERSISTENT) return null;
  const f = readFields(recordData(rec.b, rec.o)).find((x) => x.type === 'XCLC');
  return f ? [f.data.readInt32LE(0), f.data.readInt32LE(4)] : null;
}

function main() {
  const opt = args();
  const settings = JSON.parse(fs.readFileSync(opt.settings, 'utf8'));
  const oldSet = new Set(opt.old.map(lc));
  const newSet = new Set(opt.new.map(lc));
  const outName = path.basename(opt.out);
  const order = settings.loadOrder.filter((p) => !newSet.has(lc(p)) && lc(p) !== lc(outName));
  for (const p of [...opt.old, ...opt.new]) {
    if (!fs.existsSync(path.join(opt.data, p))) throw new Error(`missing ${p} in ${opt.data}`);
  }
  for (const p of opt.old) if (!order.some((q) => lc(q) === lc(p))) throw new Error(`${p} is not in the load order`);
  const load = (p) => fs.readFileSync(path.join(opt.data, p));

  // 1. Cells the new town mods build in (temporary content or terrain), by world and grid.
  const townCells = new Map(); // cellKey -> { world, grid, block, sub }
  const newTouched = new Set();
  const gridOf = new Map(); // cellKey -> grid from any plugin that has the CELL
  for (const p of opt.new) {
    const b = load(p);
    walkWorlds(p, b, (r) => {
      newTouched.add(`${r.type}:${r.key}`);
      if (r.type === 'CELL' && r.ctx.interior) gridOf.set(r.key, { world: null, interior: true, block: r.ctx.block, sub: r.ctx.sub });
      if (r.type === 'CELL' && !r.ctx.interior) { const g = cellGrid(r); if (g) gridOf.set(r.key, { world: r.ctx.world, grid: g, block: r.ctx.block, sub: r.ctx.sub }); }
      if (r.ctx.cell && r.ctx.persistentGroup === false && (r.type === 'REFR' || r.type === 'LAND' || r.type === 'ACHR')) {
        // interiors the new mods create themselves are theirs alone
        if (!(r.ctx.interior && newSet.has(r.ctx.cell.split('|')[0]))) townCells.set(r.ctx.cell, null);
      }
    });
  }
  for (const k of townCells.keys()) {
    const g = gridOf.get(k);
    if (!g) throw new Error(`no grid for town cell ${k}`);
    townCells.set(k, g);
  }
  const townGrid = new Set([...townCells.values()].filter((c) => !c.interior).map((c) => `${c.world}:${c.grid[0]}:${c.grid[1]}`));

  // 2. Everything the old mods put in those cells, or persistent references they place on those squares.
  const wanted = new Map(); // `${type}:${key}` -> { type, key, world, cell }
  for (const p of opt.old) {
    walkWorlds(p, load(p), (r) => {
      if (r.type === 'CELL' && townCells.has(r.key)) wanted.set(`CELL:${r.key}`, { type: 'CELL', key: r.key, world: r.ctx.world });
      if (!r.ctx.cell) return;
      if (r.type === 'LAND' && townCells.has(r.ctx.cell)) wanted.set(`LAND:${r.key}`, { type: 'LAND', key: r.key, world: r.ctx.world, cell: r.ctx.cell });
      if (r.type !== 'REFR') return;
      if (r.ctx.interior) {
        if (townCells.has(r.ctx.cell)) wanted.set(`REFR:${r.key}`, { type: 'REFR', key: r.key, world: null, cell: r.ctx.cell, persistent: !!r.ctx.persistentGroup });
        return;
      }
      if (r.ctx.persistentGroup === false && townCells.has(r.ctx.cell)) {
        wanted.set(`REFR:${r.key}`, { type: 'REFR', key: r.key, world: r.ctx.world, cell: r.ctx.cell });
      } else if (r.ctx.persistentGroup) {
        const at = position(r);
        if (!at) return;
        const gx = Math.floor(at.pos[0] / CELL_SIZE);
        const gy = Math.floor(at.pos[1] / CELL_SIZE);
        if (townGrid.has(`${r.ctx.world}:${gx}:${gy}`)) wanted.set(`REFR:${r.key}`, { type: 'REFR', key: r.key, world: r.ctx.world, cell: r.ctx.cell, persistent: true });
      }
    });
  }
  const worlds = new Set([...townCells.values()].filter((c) => !c.interior).map((c) => c.world));

  // 3. Every version of those records, and of the worlds and cells holding them, across the load order.
  const versions = new Map(); // `${type}:${key}` -> [{ plugin, raw, flags, masters, rec info }]
  const needWorld = (k) => worlds.has(k);
  const persistentCells = new Map(); // world -> cell key of its persistent cell
  for (const p of order) {
    const file = path.join(opt.data, p);
    if (!fs.existsSync(file)) continue;
    const b = fs.readFileSync(file);
    walkWorlds(p, b, (r) => {
      const k = `${r.type}:${r.key}`;
      let take = wanted.has(k);
      if (r.type === 'WRLD' && needWorld(r.key)) take = true;
      if (r.type === 'CELL' && townCells.has(r.key)) take = true;
      if (r.type === 'CELL' && r.ctx.world && worlds.has(r.ctx.world) && (r.flags & FLAG_PERSISTENT)) {
        persistentCells.set(r.ctx.world, r.key);
        take = true;
      }
      if (!take) return;
      if (!versions.has(k)) versions.set(k, []);
      versions.get(k).push({ plugin: lc(p), raw: Buffer.from(b.slice(r.o, r.o + 24 + r.size)), flags: r.flags, masters: r.masters, rec: r, data: r.type === 'REFR' ? recordData(r.b, r.o) : null });
    });
  }

  // Masters: the base game chain first, so its records copy over unchanged.
  const ussep = load(order.find((p) => lc(p) === BASE_CHAIN));
  const base = [...mastersOf(ussep), order.find((p) => lc(p) === BASE_CHAIN)];
  const masters = [...base];
  const mi = (name) => {
    let i = masters.findIndex((m) => lc(m) === name);
    if (i < 0) { masters.push(order.find((p) => lc(p) === name) || name); i = masters.length - 1; }
    return i;
  };
  const copiesAsIs = (v) => {
    const own = [...v.masters, v.plugin].map(lc);
    return own.every((m, i) => i < base.length && lc(base[i]) === m);
  };
  const remap = (v, id) => ((mi(v.rec.origin(id)) << 24) | (id & 0xffffff)) >>> 0;

  const skipped = [];
  const out = new Map(); // `${type}:${key}` -> { buf, world, cell, persistent }
  const stats = { disabled: 0, restored: 0, keptNew: 0, keptOther: 0 };
  // Last version from a plugin the old set does not include (base game first), usable as is.
  const restoreFrom = (list) => {
    const others = list.filter((v) => !oldSet.has(v.plugin));
    return others.length ? others[others.length - 1] : null;
  };

  for (const [k, w] of wanted) {
    const list = versions.get(k) || [];
    if (!list.length) continue;
    if (newTouched.has(k)) { stats.keptNew++; continue; }
    const winner = list[list.length - 1];
    if (!oldSet.has(winner.plugin)) { stats.keptOther++; continue; }
    const back = restoreFrom(list);
    if (!back) {
      if (w.type !== 'REFR') continue;
      const name = readFields(winner.data).find((f) => f.type === 'NAME');
      const at = readFields(winner.data).find((f) => f.type === 'DATA' && f.data.length >= 24);
      if (!name || !at || (winner.flags & FLAG_DELETED)) continue;
      const fields = [field('NAME', u32(remap(winner, name.data.readUInt32LE(0)))), field('DATA', at.data.slice(0, 24))];
      const keep = winner.flags & FLAG_PERSISTENT;
      out.set(k, { buf: record('REFR', keep | FLAG_DISABLED, remap(winner, winner.rec.id), fields), ...w });
      stats.disabled++;
      continue;
    }
    if (!copiesAsIs(back)) { skipped.push(`${k} (last outside the old mods: ${back.plugin})`); continue; }
    out.set(k, { buf: back.raw, ...w });
    stats.restored++;
  }

  // Worlds and cells that hold the records: the last version usable as is, never one from the old mods if avoidable.
  const holder = (k) => {
    const list = versions.get(k) || [];
    const usable = list.filter((v) => copiesAsIs(v));
    const clean = usable.filter((v) => !oldSet.has(v.plugin));
    const pick = clean.length ? clean[clean.length - 1] : null;
    if (!pick) throw new Error(`no copy of ${k} from the base game chain`);
    return pick.raw;
  };
  // Lay out: interiors under CELL > block > sub-block > cell, exteriors under
  // WRLD > world children > persistent cell + block > sub-block > cell.
  const byWorld = new Map(); // world key ('' for interiors) -> { persistent, cells }
  for (const [, r] of out) {
    const world = r.world || '';
    if (!byWorld.has(world)) byWorld.set(world, { persistent: [], cells: new Map() });
    const wb = byWorld.get(world);
    if (r.type !== 'CELL' && r.persistent && r.world) { wb.persistent.push(r.buf); continue; }
    const ck = r.type === 'CELL' ? r.key : r.cell;
    if (!wb.cells.has(ck)) wb.cells.set(ck, { cellRec: null, temp: [], persistent: [] });
    const c = wb.cells.get(ck);
    if (r.type === 'CELL') c.cellRec = r.buf;
    else if (r.persistent) c.persistent.push(r.buf);
    else c.temp.push(r.buf);
  }

  const idOf = (key) => { const [o, local] = key.split('|'); return ((mi(o) << 24) | parseInt(local, 16)) >>> 0; };
  let count = 0;
  const blocksOf = (wb, blockType) => {
    const blocks = new Map();
    for (const [ck, c] of wb.cells) {
      const g = townCells.get(ck);
      const cid = idOf(ck);
      const parts = [c.cellRec || holder(`CELL:${ck}`)];
      const kids = [];
      if (c.persistent.length) kids.push(grup(cid, 8, c.persistent));
      if (c.temp.length) kids.push(grup(cid, 9, c.temp));
      if (kids.length) parts.push(grup(cid, 6, kids));
      count += 1 + c.persistent.length + c.temp.length;
      if (!blocks.has(g.block)) blocks.set(g.block, new Map());
      const subs = blocks.get(g.block);
      if (!subs.has(g.sub)) subs.set(g.sub, []);
      subs.get(g.sub).push(...parts);
    }
    return [...blocks].map(([bk, subs]) => grup(bk, blockType, [...subs].map(([sk, recs]) => grup(sk, blockType + 1, recs))));
  };

  const tops = [];
  if (byWorld.has('')) tops.push(topGroup('CELL', blocksOf(byWorld.get(''), 2)));
  const worldGroups = [];
  for (const [world, wb] of byWorld) {
    if (!world) continue;
    const wid = idOf(world);
    const kids = [];
    if (wb.persistent.length) {
      const pk = persistentCells.get(world);
      const pid = idOf(pk);
      kids.push(holder(`CELL:${pk}`), grup(pid, 6, [grup(pid, 8, wb.persistent)]));
      count += 1 + wb.persistent.length;
    }
    kids.push(...blocksOf(wb, 4));
    worldGroups.push(holder(`WRLD:${world}`), grup(wid, 1, kids));
    count += 1;
  }
  if (worldGroups.length) tops.push(topGroup('WRLD', worldGroups));

  const hedr = Buffer.alloc(12);
  hedr.writeFloatLE(1.71, 0);
  hedr.writeUInt32LE(count, 4);
  hedr.writeUInt32LE(0x800, 8);
  const head = [field('HEDR', hedr), field('CNAM', zstring('OATHBOUND'))];
  for (const m of masters) { head.push(field('MAST', zstring(m))); head.push(field('DATA', Buffer.alloc(8))); }
  fs.writeFileSync(opt.out, Buffer.concat([record('TES4', FLAG_LIGHT, 0, head), ...tops]));

  console.log(`${townCells.size} town cells; ${stats.disabled} old additions turned off, ${stats.restored} base game records restored; left alone: ${stats.keptNew} the new towns change, ${stats.keptOther} another plugin has the last word on`);
  console.log(`${masters.length} masters, ${count} records -> ${opt.out}`);
  if (skipped.length) console.log(`could not restore ${skipped.length}:\n  ${skipped.slice(0, 30).join('\n  ')}`);
}

function zstring(str) { return Buffer.concat([Buffer.from(str, 'latin1'), Buffer.from([0])]); }
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function field(type, data) {
  const h = Buffer.alloc(6); h.write(type, 0, 'latin1'); h.writeUInt16LE(data.length, 4);
  return Buffer.concat([h, data]);
}
function record(type, flags, formId, fields) {
  const data = Buffer.concat(fields);
  const h = Buffer.alloc(24);
  h.write(type, 0, 'latin1'); h.writeUInt32LE(data.length, 4); h.writeUInt32LE(flags, 8);
  h.writeUInt32LE(formId >>> 0, 12); h.writeUInt16LE(44, 20);
  return Buffer.concat([h, data]);
}
function topGroup(label, parts) {
  const data = Buffer.concat(parts);
  const h = Buffer.alloc(24);
  h.write('GRUP', 0, 'latin1'); h.writeUInt32LE(24 + data.length, 4); h.write(label, 8, 'latin1');
  return Buffer.concat([h, data]);
}
function grup(label, type, parts) {
  const data = Buffer.concat(parts);
  const h = Buffer.alloc(24);
  h.write('GRUP', 0, 'latin1'); h.writeUInt32LE(24 + data.length, 4); h.writeUInt32LE(label >>> 0, 8); h.writeUInt32LE(type, 12);
  return Buffer.concat([h, data]);
}

main();
