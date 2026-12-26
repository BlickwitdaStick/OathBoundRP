#!/usr/bin/env node
'use strict';

// Hands towns over to replacement town mods (ClefJ's Morthal, Winterhold, Dragon
// Bridge) while the older town mods (JK's Skyrim, The Great Cities, COTN, Lanterns)
// still load for the rest of Skyrim. Writes into an existing plugin (Oathbound_Core.esp)
// that loads after the old mods and before the new ones.
//
// In every cell and interior the new town mods build in (and the ring of cells around them), anything an old town mod
// added is turned off (initially disabled), and anything it changed in the base game
// (references, terrain, cell data) goes back to the base game version, unless the new
// town mod changes it itself or a plugin outside the old set has the last word on it.
// Running it again replaces what an earlier run wrote for those records.
//
// node build-town-swap.js --data <dir> --settings <server-settings.json> --into <esp>
//   [--game-data <Skyrim Data dir, for localized names>] [--ring <cells around each town, default 1>]
//   --old <plugin>... --new <plugin>...

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { loadStrings } = require('../crafting/strings');

const FLAG_LOCALIZED = 0x80;
const FLAG_PERSISTENT = 0x400;
const FLAG_DISABLED = 0x800;
const FLAG_DELETED = 0x20;
const FLAG_COMPRESSED = 0x40000;
const CELL_SIZE = 4096;

// Where form ids sit inside the fields of the records copied over.
const ONE = [0];
const FORM_FIELDS = {
  REFR: {
    NAME: ONE, XEZN: ONE, XLKR: [0, 4], XHOR: ONE, XOWN: ONE, XLCN: ONE, XTEL: ONE, XNDP: ONE,
    XLRL: ONE, XLIB: ONE, XPOD: [0, 4], XLRM: ONE, XTNM: ONE, XPWR: ONE, XEMI: ONE, XMRC: ONE,
    XATR: ONE, INAM: ONE, XESP: ONE, XSPC: ONE, XCZC: ONE, XCZR: ONE, XRFG: ONE, XLTW: ONE, XDCR: ONE,
    XAPR: 'pairs', XLRT: 'all', XLOC: [4], PDTO: (d) => (d.length >= 8 && d.readUInt32LE(0) === 0 ? [4] : [])
  },
  CELL: {
    LTMP: ONE, XLCN: ONE, XCWT: ONE, XOWN: ONE, XILL: ONE, XCCM: ONE, XCAS: ONE, XCIM: ONE,
    XCMO: ONE, XEZN: ONE, XCLR: 'all'
  },
  LAND: { BTXT: ONE, ATXT: ONE, VTEX: 'all' }
};
const PLAIN_FIELDS = new Set([
  'EDID', 'DATA', 'XCLC', 'XCLL', 'TVDT', 'MHDT', 'XCLW', 'XWCN', 'XWCS', 'XWCU', 'XWEM', 'XRNK', 'XCGD',
  'XNAM', 'VNML', 'VHGT', 'VCLR', 'VTXT', 'XMBO', 'XPRM', 'XRMR', 'XMBP', 'XACT', 'XCNT', 'XHLP', 'XCHG',
  'XIS2', 'ONAM', 'XMRK', 'FNAM', 'TNAM', 'XTRI', 'XOCP', 'XORD', 'XLOD', 'XAPD', 'XPDD', 'XPPA', 'XSCL',
  'XRDS', 'XHTW', 'XPRD', 'XFVC', 'XALP', 'XLIG', 'XRGD', 'XRGB', 'XCVL', 'XCVR', 'XCZA', 'XLCM', 'XHOR'
]);

function args() {
  const out = { old: [], new: [] };
  let list = null;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--old' || a === '--new') { list = out[a.slice(2)]; continue; }
    if (['--data', '--settings', '--into', '--game-data', '--ring'].includes(a)) { out[a.slice(2).replace('-d', 'D')] = argv[++i]; list = null; continue; }
    if (!list) throw new Error(`unexpected argument ${a}`);
    list.push(a);
  }
  if (!out.data || !out.settings || !out.into || !out.old.length || !out.new.length) {
    throw new Error('usage: build-town-swap.js --data <dir> --settings <json> --into <esp> [--game-data <dir>] [--ring <n>] --old <plugin>... --new <plugin>...');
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
  return [...b.slice(24, 24 + hs).toString('latin1').matchAll(/MAST[\s\S]{2}([^\0]+)\0/g)].map((m) => m[1]);
}

const lc = (s) => s.toLowerCase();

// Walks a plugin and calls visit(rec) for every WRLD, and every CELL, LAND, REFR and ACHR
// under a worldspace or in an interior cell.
function walkWorlds(name, b, visit) {
  const masters = mastersOf(b);
  const origin = (id) => ((id >>> 24) < masters.length ? lc(masters[id >>> 24]) : lc(name));
  const key = (id) => `${origin(id)}|${(id & 0xffffff).toString(16)}`;
  const localized = !!(b.readUInt32LE(8) & FLAG_LOCALIZED);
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
        visit({ type: t, id, key: key(id), flags: b.readUInt32LE(o + 8), o, size: sz, ctx, b, plugin: name, masters, origin, localized });
      }
      o += 24 + sz;
    }
  })(24 + b.readUInt32LE(4), b.length, {});
}

function position(rec) {
  const f = readFields(recordData(rec.b, rec.o)).find((x) => x.type === 'DATA' && x.data.length >= 24);
  return f ? { pos: [f.data.readFloatLE(0), f.data.readFloatLE(4), f.data.readFloatLE(8)] } : null;
}

function cellGrid(rec) {
  if (rec.flags & FLAG_PERSISTENT) return null;
  const f = readFields(recordData(rec.b, rec.o)).find((x) => x.type === 'XCLC');
  return f ? [f.data.readInt32LE(0), f.data.readInt32LE(4)] : null;
}

// Plugin as a tree: { rec: Buffer } or { head: Buffer(24), kids: [] }.
function parseTree(b, s, e) {
  const out = [];
  let o = s;
  while (o < e) {
    const sz = b.readUInt32LE(o + 4);
    if (b.toString('latin1', o, o + 4) === 'GRUP') {
      out.push({ head: Buffer.from(b.slice(o, o + 24)), kids: parseTree(b, o + 24, o + sz) });
      o += sz;
    } else {
      out.push({ rec: Buffer.from(b.slice(o, o + 24 + sz)) });
      o += 24 + sz;
    }
  }
  return out;
}
function serialize(nodes) {
  return Buffer.concat(nodes.map((n) => {
    if (n.rec) return n.rec;
    const body = serialize(n.kids);
    n.head.writeUInt32LE(24 + body.length, 4);
    return Buffer.concat([n.head, body]);
  }));
}
function countNodes(nodes) {
  return nodes.reduce((sum, n) => sum + 1 + (n.kids ? countNodes(n.kids) : 0), 0);
}
const isGroup = (n, type, label) => n.head && n.head.readUInt32LE(12) === type && (label === undefined || n.head.readUInt32LE(8) === label >>> 0);
const recId = (n) => (n.rec ? n.rec.readUInt32LE(12) : null);
const recType = (n) => (n.rec ? n.rec.toString('latin1', 0, 4) : null);
function newGroup(label, type) {
  const head = Buffer.alloc(24);
  head.write('GRUP', 0, 'latin1');
  head.writeUInt32LE(label >>> 0, 8);
  head.writeUInt32LE(type, 12);
  return { head, kids: [] };
}
function topGroup(tree, label, before) {
  let g = tree.find((n) => n.head && n.head.readUInt32LE(12) === 0 && n.head.toString('latin1', 8, 12) === label);
  if (!g) {
    g = newGroup(0, 0);
    g.head.write(label, 8, 'latin1');
    const at = before ? tree.findIndex((n) => n.head && n.head.readUInt32LE(12) === 0 && n.head.toString('latin1', 8, 12) === before) : -1;
    if (at >= 0) tree.splice(at, 0, g); else tree.push(g);
  }
  return g;
}
function childGroup(parent, label, type) {
  let g = parent.kids.find((n) => isGroup(n, type, label));
  if (!g) { g = newGroup(label, type); parent.kids.push(g); }
  return g;
}

function main() {
  const opt = args();
  const settings = JSON.parse(fs.readFileSync(opt.settings, 'utf8'));
  const oldSet = new Set(opt.old.map(lc));
  const newSet = new Set(opt.new.map(lc));
  const intoName = path.basename(opt.into);
  const order = settings.loadOrder.filter((p) => !newSet.has(lc(p)) && lc(p) !== lc(intoName));
  for (const p of [...opt.old, ...opt.new]) {
    if (!fs.existsSync(path.join(opt.data, p))) throw new Error(`missing ${p} in ${opt.data}`);
  }
  for (const p of opt.old) if (!order.some((q) => lc(q) === lc(p))) throw new Error(`${p} is not in the load order`);
  const load = (p) => fs.readFileSync(path.join(opt.data, p));

  // 1. Cells and interiors the new town mods build in.
  const townCells = new Map(); // cellKey -> { world, grid, block, sub, interior }
  const newTouched = new Set();
  const gridOf = new Map();
  for (const p of opt.new) {
    walkWorlds(p, load(p), (r) => {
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
  // The ring of cells around each town goes back to the base game too: the new towns are built
  // to sit in base game surroundings, and the old towns' outskirts would clash with them.
  const ring = opt.ring === undefined ? 1 : Number(opt.ring);
  if (ring > 0) {
    const around = new Set();
    for (const c of townCells.values()) {
      if (c.interior) continue;
      for (let dx = -ring; dx <= ring; dx++) for (let dy = -ring; dy <= ring; dy++) around.add(`${c.world}:${c.grid[0] + dx}:${c.grid[1] + dy}`);
    }
    walkWorlds(order[0], load(order[0]), (r) => {
      if (r.type !== 'CELL' || r.ctx.interior || townCells.has(r.key)) return;
      const g = cellGrid(r);
      if (g && around.has(`${r.ctx.world}:${g[0]}:${g[1]}`)) townCells.set(r.key, { world: r.ctx.world, grid: g, block: r.ctx.block, sub: r.ctx.sub, ring: true });
    });
  }
  const townGrid = new Set([...townCells.values()].filter((c) => !c.interior).map((c) => `${c.world}:${c.grid[0]}:${c.grid[1]}`));

  // 2. Everything the old mods put in those cells, or persistent references they place on those squares.
  const wanted = new Map();
  for (const p of opt.old) {
    walkWorlds(p, load(p), (r) => {
      if (r.type === 'CELL' && townCells.has(r.key)) wanted.set(`CELL:${r.key}`, { type: 'CELL', key: r.key, world: r.ctx.world || null });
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

  // 3. Every version of those records, and of the cells holding them, across the load order.
  const versions = new Map();
  const persistentCells = new Map(); // world -> its persistent cell
  for (const p of order) {
    const file = path.join(opt.data, p);
    if (!fs.existsSync(file)) continue;
    walkWorlds(p, fs.readFileSync(file), (r) => {
      const k = `${r.type}:${r.key}`;
      let take = wanted.has(k) || (r.type === 'CELL' && townCells.has(r.key));
      if (r.type === 'CELL' && r.ctx.world && worlds.has(r.ctx.world) && (r.flags & FLAG_PERSISTENT)) {
        persistentCells.set(r.ctx.world, r.key);
        take = true;
      }
      if (!take) return;
      if (!versions.has(k)) versions.set(k, []);
      versions.get(k).push({ plugin: lc(p), raw: Buffer.from(r.b.slice(r.o, r.o + 24 + r.size)), flags: r.flags, rec: r, data: recordData(r.b, r.o) });
    });
  }

  // 4. Records in the target's masters.
  const intoBuf = fs.readFileSync(opt.into);
  const masters = mastersOf(intoBuf);
  const own = lc(intoName);
  const indexOf = (name) => {
    if (name === own) return masters.length;
    const i = masters.findIndex((m) => lc(m) === name);
    if (i < 0) throw new Error(`${intoName} does not have ${name} as a master`);
    return i;
  };
  const idOf = (key) => { const [o, local] = key.split('|'); return ((indexOf(o) << 24) | parseInt(local, 16)) >>> 0; };
  const remap = (v, id) => (id === 0 ? 0 : ((indexOf(v.rec.origin(id)) << 24) | (id & 0xffffff)) >>> 0);

  const strings = new Map();
  const lstring = (plugin, id) => {
    if (!opt.gameData) throw new Error(`${plugin} is localized: pass --game-data`);
    if (!strings.has(plugin)) strings.set(plugin, loadStrings(opt.gameData, plugin));
    return strings.get(plugin).get(id);
  };
  const unknown = new Map();

  function remapVmad(v, d) {
    const out = Buffer.from(d);
    const objFormat = out.readInt16LE(2);
    const count = out.readUInt16LE(4);
    let p = 6;
    const wstr = () => { p += 2 + out.readUInt16LE(p); };
    const obj = () => {
      const at = objFormat === 1 ? p : p + 4;
      out.writeUInt32LE(remap(v, out.readUInt32LE(at)), at);
      p += 8;
    };
    for (let s = 0; s < count; s++) {
      wstr();
      p += 1;
      const props = out.readUInt16LE(p); p += 2;
      for (let q = 0; q < props; q++) {
        wstr();
        const type = out.readUInt8(p); p += 2;
        if (type === 1) obj();
        else if (type === 2) wstr();
        else if (type === 3 || type === 4) p += 4;
        else if (type === 5) p += 1;
        else if (type >= 11 && type <= 15) {
          const n = out.readUInt32LE(p); p += 4;
          for (let i = 0; i < n; i++) {
            if (type === 11) obj(); else if (type === 12) wstr(); else if (type === 15) p += 1; else p += 4;
          }
        } else throw new Error(`VMAD property type ${type}`);
      }
    }
    return out;
  }

  function copyRecord(v) {
    const type = v.raw.toString('latin1', 0, 4);
    const table = FORM_FIELDS[type];
    if (!table) throw new Error(`cannot copy ${type}`);
    const fields = [];
    for (const f of readFields(v.data)) {
      let data = f.data;
      const where = table[f.type];
      if (f.type === 'VMAD') data = remapVmad(v, f.data);
      else if (f.type === 'FULL' && v.rec.localized && f.data.length === 4) {
        const name = lstring(v.plugin, f.data.readUInt32LE(0));
        if (name == null) continue;
        data = zstring(name);
      } else if (f.type === 'FULL') data = f.data;
      else if (where) {
        data = Buffer.from(f.data);
        const offsets = typeof where === 'function' ? where(data) : where === 'all' ? [...Array(Math.floor(data.length / 4)).keys()].map((i) => i * 4)
          : where === 'pairs' ? [...Array(Math.floor(data.length / 8)).keys()].map((i) => i * 8)
            : where.filter((o) => o + 4 <= data.length);
        for (const o of offsets) data.writeUInt32LE(remap(v, data.readUInt32LE(o)), o);
      } else if (!PLAIN_FIELDS.has(f.type)) {
        unknown.set(`${type}.${f.type}`, (unknown.get(`${type}.${f.type}`) || 0) + 1);
      }
      fields.push(field(f.type, data));
    }
    const head = Buffer.from(v.raw.slice(0, 24));
    head.writeUInt32LE(head.readUInt32LE(8) & ~FLAG_COMPRESSED, 8);
    head.writeUInt32LE(remap(v, head.readUInt32LE(12)), 12);
    const body = Buffer.concat(fields);
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body]);
  }

  const out = new Map();
  const stats = { disabled: 0, restored: 0, keptNew: 0, keptOther: 0 };
  for (const [k, w] of wanted) {
    const list = versions.get(k) || [];
    if (!list.length) continue;
    if (newTouched.has(k)) { stats.keptNew++; continue; }
    const winner = list[list.length - 1];
    if (!oldSet.has(winner.plugin)) { stats.keptOther++; continue; }
    const others = list.filter((v) => !oldSet.has(v.plugin));
    if (!others.length) {
      if (w.type !== 'REFR') continue;
      const fs2 = readFields(winner.data);
      const name = fs2.find((f) => f.type === 'NAME');
      const at = fs2.find((f) => f.type === 'DATA' && f.data.length >= 24);
      if (!name || !at || (winner.flags & FLAG_DELETED)) continue;
      // Disabled, parented to the player in the opposite state and sunk under the world, as xEdit
      // does for removed references: hidden in game, in the Creation Kit, and if anything enables it.
      const sunk = Buffer.from(at.data.slice(0, 24));
      sunk.writeFloatLE(-30000, 8);
      const parent = Buffer.alloc(8);
      parent.writeUInt32LE(((indexOf('skyrim.esm') << 24) | 0x14) >>> 0, 0);
      parent.writeUInt8(1, 4);
      const fields = [field('NAME', u32(remap(winner, name.data.readUInt32LE(0)))), field('XESP', parent), field('DATA', sunk)];
      out.set(k, { buf: record('REFR', (winner.flags & FLAG_PERSISTENT) | FLAG_DISABLED, remap(winner, winner.rec.id), fields), ...w });
      stats.disabled++;
      continue;
    }
    out.set(k, { buf: copyRecord(others[others.length - 1]), ...w });
    stats.restored++;
  }
  if (unknown.size) throw new Error(`fields with no known layout: ${[...unknown].map(([t, n]) => `${t} x${n}`).join(', ')}`);

  // 5. Merge into the target.
  const hs = intoBuf.readUInt32LE(4);
  const tree = parseTree(intoBuf, 24 + hs, intoBuf.length);
  const holderOf = (k) => {
    const list = (versions.get(k) || []).filter((v) => !oldSet.has(v.plugin));
    if (!list.length) throw new Error(`no copy of ${k} outside the old mods`);
    return copyRecord(list[list.length - 1]);
  };
  // Place a CELL (keeping the target's own copy) inside parent, and return its children group.
  function cellChildren(parent, cellKey) {
    const cid = idOf(cellKey);
    let at = parent.kids.findIndex((n) => recType(n) === 'CELL' && recId(n) === cid);
    if (at < 0) {
      parent.kids.push({ rec: holderOf(`CELL:${cellKey}`) });
      at = parent.kids.length - 1;
    }
    let g = parent.kids[at + 1];
    if (!g || !isGroup(g, 6, cid)) { g = newGroup(cid, 6); parent.kids.splice(at + 1, 0, g); }
    return g;
  }
  function setCell(parent, cellKey, buf) {
    const cid = idOf(cellKey);
    const at = parent.kids.findIndex((n) => recType(n) === 'CELL' && recId(n) === cid);
    if (at >= 0) parent.kids[at] = { rec: buf }; else parent.kids.push({ rec: buf }, newGroup(cid, 6));
  }
  function put(group, buf) {
    const id = buf.readUInt32LE(12);
    const t = buf.toString('latin1', 0, 4);
    const at = group.kids.findIndex((n) => recType(n) === t && recId(n) === id);
    if (at >= 0) group.kids[at] = { rec: buf }; else group.kids.push({ rec: buf });
  }

  const cellTop = topGroup(tree, 'CELL', 'WRLD');
  const wrldTop = topGroup(tree, 'WRLD');
  const worldKids = new Map();
  const worldGroup = (world) => {
    if (worldKids.has(world)) return worldKids.get(world);
    const wid = idOf(world);
    let at = wrldTop.kids.findIndex((n) => recType(n) === 'WRLD' && recId(n) === wid);
    if (at < 0) throw new Error(`${intoName} has no record for world ${world}; add it in the Creation Kit first`);
    let g = wrldTop.kids[at + 1];
    if (!g || !isGroup(g, 1, wid)) { g = newGroup(wid, 1); wrldTop.kids.splice(at + 1, 0, g); }
    worldKids.set(world, g);
    return g;
  };
  const cellParent = (cellKey) => {
    const c = townCells.get(cellKey);
    if (c.interior) return childGroup(childGroup(cellTop, c.block, 2), c.sub, 3);
    return childGroup(childGroup(worldGroup(c.world), c.block, 4), c.sub, 5);
  };

  // Persistent cells of worlds go first in their world group.
  for (const [k, r] of out) {
    if (r.type === 'CELL') { setCell(cellParent(r.key), r.key, r.buf); continue; }
    if (r.persistent && r.world) {
      const wg = worldGroup(r.world);
      const pk = persistentCells.get(r.world);
      const pid = idOf(pk);
      if (!wg.kids.some((n) => recType(n) === 'CELL' && recId(n) === pid)) wg.kids.unshift({ rec: holderOf(`CELL:${pk}`) }, newGroup(pid, 6));
      const kids = wg.kids[wg.kids.findIndex((n) => recType(n) === 'CELL' && recId(n) === pid) + 1];
      put(childGroup(kids, pid, 8), r.buf);
      continue;
    }
    const kids = cellChildren(cellParent(r.cell), r.cell);
    put(childGroup(kids, idOf(r.cell), r.persistent ? 8 : 9), r.buf);
    void k;
  }
  // Keep group order the engine expects: persistent (8) before temporary (9) children.
  (function sortKids(nodes) {
    for (const n of nodes) {
      if (!n.kids) continue;
      if (isGroup(n, 6)) n.kids.sort((a, b) => (a.head ? a.head.readUInt32LE(12) : 0) - (b.head ? b.head.readUInt32LE(12) : 0));
      sortKids(n.kids);
    }
  })(tree);
  const body = serialize(tree.filter((n) => !(n.head && n.kids.length === 0)));
  const header = Buffer.from(intoBuf.slice(0, 24 + hs));
  const hedrAt = header.indexOf('HEDR', 24, 'latin1');
  header.writeUInt32LE(countNodes(tree), hedrAt + 6 + 4);
  fs.writeFileSync(opt.into, Buffer.concat([header, body]));

  console.log(`${townCells.size} town cells; ${stats.disabled} old additions turned off, ${stats.restored} base game records restored; left alone: ${stats.keptNew} the new towns change, ${stats.keptOther} another plugin has the last word on`);
  console.log(`-> ${opt.into} (${intoBuf.length} -> ${header.length + body.length} bytes)`);
}

function zstring(str) { return Buffer.concat([Buffer.from(str, 'utf8'), Buffer.from([0])]); }
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function field(type, data) {
  if (data.length > 0xffff) {
    const x = Buffer.alloc(10); x.write('XXXX', 0, 'latin1'); x.writeUInt16LE(4, 4); x.writeUInt32LE(data.length, 6);
    const h = Buffer.alloc(6); h.write(type, 0, 'latin1');
    return Buffer.concat([x, h, data]);
  }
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

main();
