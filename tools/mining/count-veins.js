/**
 * Counts the ore veins of the load order by what they give and by hold.
 *
 *   node tools/mining/count-veins.js            table on the screen
 *   node tools/mining/count-veins.js --json f   every vein with its place
 *
 * The server does not need this: mining-service.js reads each vein from the
 * plugins itself. This is for seeing whether an ore is missing somewhere.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { readFields, zstring } = require('../crafting/esp-read');
const { parseScripts, veinOf } = require('../../skymp/gamemode/core/ore-veins');

const DATA = path.resolve(__dirname, '..', '..', 'skymp', 'data');
const HEADER = 24;
const COMPRESSED = 0x00040000;
const DELETED = 0x20;
const DISABLED = 0x800;
const HOLDS = {
  Whiterun: 'Whiterun', Eastmarch: 'Eastmarch', Rift: 'The Rift', Falkreath: 'Falkreath', Reach: 'The Reach', Haafingar: 'Haafingar',
  Hjaalmarch: 'Hjaalmarch', Pale: 'The Pale', Winterhold: 'Winterhold'
};

const field = (fields, type) => { const f = fields.find((x) => x.type === type); return f ? f.data : null; };

/** Every record of the wanted types, with the cell and worldspace it is in. */
function walkPlugin(name, wanted, cb) {
  const buf = fs.readFileSync(path.join(DATA, name));
  const u32 = (o) => buf.readUInt32LE(o);
  const headerEnd = HEADER + u32(4);
  const masters = readFields(buf.subarray(HEADER, headerEnd)).filter((f) => f.type === 'MAST').map((f) => zstring(f.data).toLowerCase());
  const key = (id) => `${(id & 0xffffff).toString(16)}:${masters[id >>> 24] || name.toLowerCase()}`;
  const top = new Set(['ACTI', 'MISC', 'INGR', 'SLGM', 'LCTN', 'CELL', 'WRLD']);
  const walk = (from, to, ctx) => {
    let off = from;
    let inside = ctx;
    while (off + HEADER <= to) {
      const type = buf.toString('latin1', off, off + 4);
      const size = u32(off + 4);
      if (type === 'GRUP') {
        const kind = u32(off + 12);
        if (kind !== 0 || top.has(buf.toString('latin1', off + 8, off + 12))) {
          walk(off + HEADER, off + size, kind === 1 ? { world: key(u32(off + 8)), cell: null } : inside);
        }
        off += size;
        continue;
      }
      const flags = u32(off + 8);
      const id = key(u32(off + 12));
      if (type === 'CELL') inside = { ...ctx, cell: id };
      if (wanted.has(type)) {
        let data = buf.subarray(off + HEADER, off + HEADER + size);
        if (flags & COMPRESSED) data = zlib.inflateSync(data.subarray(4));
        cb({ type, id, key, flags, ctx: inside, fields: readFields(data) });
      }
      off += HEADER + size;
    }
  };
  walk(headerEnd, buf.length, { world: null, cell: null });
}

function readWorld() {
  const order = JSON.parse(fs.readFileSync(path.join(DATA, 'manifest.json'), 'utf8')).loadOrder;
  const bases = new Map();
  const names = new Map();
  const locations = new Map();
  const cells = new Map();
  const worlds = new Map();
  const refs = new Map();
  for (const name of order) {
    walkPlugin(name, new Set(['ACTI', 'MISC', 'INGR', 'SLGM', 'LCTN', 'WRLD', 'CELL', 'REFR']), (r) => {
      const get = (t) => field(r.fields, t);
      const edid = get('EDID') ? zstring(get('EDID')) : '';
      const form = (t) => { const d = get(t); return d && d.length >= 4 && d.readUInt32LE(0) ? r.key(d.readUInt32LE(0)) : null; };
      if (r.type === 'ACTI') {
        const vein = veinOf(parseScripts(get('VMAD')));
        if (vein) bases.set(r.id, { edid, ore: vein.ore ? r.key(vein.ore) : null }); else bases.delete(r.id);
      } else if (r.type === 'LCTN') locations.set(r.id, { edid, parent: form('PNAM') });
      else if (r.type === 'WRLD') worlds.set(r.id, { edid, location: form('XLCN'), parent: form('WNAM') });
      else if (r.type === 'CELL') {
        const c = get('XCLC');
        cells.set(r.id, { edid, world: r.ctx.world, location: form('XLCN') || (cells.get(r.id) || {}).location, grid: c ? [c.readInt32LE(0), c.readInt32LE(4)] : null });
      } else if (r.type === 'REFR') {
        const base = form('NAME');
        if (!base) return;
        if (!bases.has(base) && !refs.has(r.id)) return;
        const at = get('DATA');
        // Persistent references sit in the worldspace's own cell: place them by position.
        refs.set(r.id, {
          base, world: r.ctx.world, cell: r.ctx.cell, off: Boolean(r.flags & (DELETED | DISABLED)), linked: Boolean(get('XLKR')),
          pos: at ? [at.readFloatLE(0), at.readFloatLE(4), at.readFloatLE(8)] : null
        });
      } else names.set(r.id, edid);
    });
  }
  return { bases, names, locations, cells, worlds, refs };
}

function holdFinder({ locations, cells, worlds }) {
  const holdOf = (id) => {
    for (let l = id, n = 0; l && n < 20; n++) {
      const loc = locations.get(l);
      if (!loc) return null;
      const m = /^(\w+?)HoldLocation$/.exec(loc.edid);
      if (m && HOLDS[m[1]]) return HOLDS[m[1]];
      if (/^DLC2SolstheimLocation$/i.test(loc.edid)) return 'Solstheim';
      l = loc.parent;
    }
    return null;
  };
  // Named cells of each worldspace, to place the wild ones by the nearest.
  const named = new Map();
  for (const c of cells.values()) {
    const hold = c.grid && c.world && holdOf(c.location);
    if (hold) (named.get(c.world) || named.set(c.world, []).get(c.world)).push([c.grid, hold]);
  }
  return (ref) => {
    const cell = cells.get(ref.cell) || {};
    if (!ref.world) return holdOf(cell.location) || `Inside, no hold`;
    const world = worlds.get(ref.world) || { edid: ref.world };
    if (/DLC2Solstheim/i.test(world.edid)) return 'Solstheim';
    const g = [Math.floor(ref.pos[0] / 4096), Math.floor(ref.pos[1] / 4096)];
    let best = null;
    for (const [at, hold] of named.get(ref.world) || []) {
      const d = Math.hypot(at[0] - g[0], at[1] - g[1]);
      if (!best || d < best[0]) best = [d, hold];
    }
    return (best && best[1]) || holdOf(world.location) || world.edid;
  };
}

function count() {
  const world = readWorld();
  const holdOf = holdFinder(world);
  const veins = [];
  for (const [id, r] of world.refs) {
    const base = world.bases.get(r.base);
    if (!base || r.off || !r.pos) continue;
    const cell = world.cells.get(r.cell) || {};
    veins.push({ id, base: r.base, edid: base.edid, ore: base.ore ? world.names.get(base.ore) || base.ore : '(geode)', hold: holdOf(r), cell: cell.edid || '', linked: r.linked });
  }
  return veins;
}

function print(veins) {
  const ores = [...new Set(veins.map((v) => v.ore))].sort();
  const holds = [...new Set(veins.map((v) => v.hold))].sort();
  console.log(['ore', 'all', ...holds].join('\t'));
  for (const ore of ores) {
    const of = veins.filter((v) => v.ore === ore);
    console.log([ore, of.length, ...holds.map((h) => of.filter((v) => v.hold === h).length || '')].join('\t'));
  }
}

if (require.main === module) {
  const veins = count();
  const at = process.argv.indexOf('--json');
  if (at > 0) fs.writeFileSync(process.argv[at + 1], JSON.stringify(veins, null, 1));
  print(veins);
}

module.exports = { count };
