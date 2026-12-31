'use strict';
/**
 * Lists the creatures placed by a road, each with the level that is too strong
 * there (skymp/gamemode/data/road-spawns.json), for npc-spawn-filter.js. Many
 * places roll their creature from a list, so the server looks at the level.
 *
 *   node tools/places/build-road-spawns.js [--dry]
 *
 * Roads are the triangles Skyrim's navmesh marks as preferred. What the server
 * keeps comes from scripts/check-spawns.js.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const spawns = require('../../skymp/gamemode/scripts/check-spawns');

const OUT = path.resolve(__dirname, '../../skymp/gamemode/data/road-spawns.json');
const TAMRIEL = 0x3c;
const PREFERRED = 0x40;
const COMPRESSED = 0x40000;
const DELETED = 0x20;
const HEADER = 24;
const CELL = 2048;
/** Ours, and the game's own: [lowest level, distance]. */
const OURS = [10, 1500];
const THEIRS = [20, 1000];
/** The sea giants hold Dawnstar's shore, road or not. */
const AT_HOME = new Set(['29332', '29333', '29335', '29339'].map((id) => `${id}:mihailseagiants.esp`));
const PEACEFUL = /Horse|Dog|Husky|Cow|Goat|Chicken/;

function navmeshes(loadOrder) {
  const full = new Map();
  const light = new Map();
  const heads = loadOrder.map((name) => {
    const buf = fs.readFileSync(path.resolve(spawns.DATA, name));
    const start = HEADER + buf.readUInt32LE(4);
    const key = path.basename(name).toLowerCase();
    if (buf.readUInt32LE(8) & 0x200 || /\.esl$/i.test(name)) light.set(key, light.size); else full.set(key, full.size);
    const masters = spawns.fieldsOf(buf.subarray(HEADER, start)).filter((f) => f[0] === 'MAST').map((f) => spawns.text(f[1]));
    return { name, start, masters };
  });
  const base = (name) => {
    const key = path.basename(name).toLowerCase();
    if (full.has(key)) return (id) => ((full.get(key) << 24) | (id & 0xffffff)) >>> 0;
    if (light.has(key)) return (id) => (0xfe000000 | (light.get(key) << 12) | (id & 0xfff)) >>> 0;
    return () => 0;
  };
  const out = new Map();
  for (const head of heads) {
    const map = [...head.masters.map(base), base(head.name)];
    const g = (id) => map[Math.min(id >>> 24, map.length - 1)](id);
    const buf = fs.readFileSync(path.resolve(spawns.DATA, head.name));
    const walk = (start, end, inside) => {
      for (let o = start; o + HEADER <= end;) {
        const type = buf.toString('latin1', o, o + 4);
        const size = buf.readUInt32LE(o + 4);
        if (type === 'GRUP') {
          const kind = buf.readInt32LE(o + 12);
          const next = kind === 0 ? buf.toString('latin1', o + 8, o + 12) === 'WRLD' : kind === 1 ? g(buf.readUInt32LE(o + 8)) === TAMRIEL : inside;
          if (next) walk(o + HEADER, o + size, next);
          o += size;
          continue;
        }
        if (type === 'NAVM') {
          const id = g(buf.readUInt32LE(o + 12));
          const flags = buf.readUInt32LE(o + 8);
          const raw = buf.subarray(o + HEADER, o + HEADER + size);
          if (flags & DELETED) out.delete(id);
          else {
            const mesh = spawns.field(spawns.fieldsOf(flags & COMPRESSED ? zlib.inflateSync(raw.subarray(4)) : raw), 'NVNM');
            if (mesh) out.set(id, Buffer.from(mesh));
          }
        }
        o += HEADER + size;
      }
    };
    walk(head.start, buf.length, false);
  }
  return [...out.values()];
}

/** Middles of the road triangles, by square of the map. */
function roads(meshes) {
  const grid = new Map();
  for (const m of meshes) {
    const vertices = m.readUInt32LE(16);
    const first = 20;
    let at = first + vertices * 12;
    const triangles = m.readUInt32LE(at);
    at += 4;
    for (let i = 0; i < triangles && at + 16 <= m.length; i++, at += 16) {
      if (!(m.readUInt16LE(at + 12) & PREFERRED)) continue;
      const corners = [0, 2, 4].map((k) => m.readUInt16LE(at + k));
      if (corners.some((c) => c >= vertices)) continue;
      const mid = [0, 4].map((axis) => corners.reduce((n, c) => n + m.readFloatLE(first + c * 12 + axis), 0) / 3);
      const key = mid.map((v) => Math.floor(v / CELL)).join();
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(mid);
    }
  }
  return grid;
}

function distance(grid, [x, y]) {
  let best = Infinity;
  const [cx, cy] = [Math.floor(x / CELL), Math.floor(y / CELL)];
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const p of grid.get(`${cx + i},${cy + j}`) || []) best = Math.min(best, Math.hypot(p[0] - x, p[1] - y));
  return best;
}

async function main() {
  const { loadOrder } = JSON.parse(fs.readFileSync(path.join(spawns.DATA, 'manifest.json'), 'utf8'));
  const grid = roads(navmeshes(loadOrder));
  const world = spawns.readPlugins(loadOrder);
  const rows = await spawns.measureAll(world, 4);
  const found = [];
  for (const r of rows) {
    // The ones listed before are taken out already: they are measured again.
    if ((r.state !== 'kept' && r.reason !== 'near_road') || r.cell.interior || r.cell.world !== TAMRIEL || PEACEFUL.test(r.npc)) continue;
    if (AT_HOME.has(`${(r.actor.id & 0xffffff).toString(16)}:${r.actor.plugin}`)) continue;
    const [level, reach] = /^Oathbound_/i.test(r.actor.plugin) ? OURS : THEIRS;
    const away = distance(grid, r.actor.pos);
    if (away < reach) found.push({ ref: `${(r.actor.id >>> 24 === 0xfe ? r.actor.id & 0xfff : r.actor.id & 0xffffff).toString(16)}:${r.actor.plugin}`, npc: r.npc, level: r.level, limit: level, away: Math.round(away) });
  }
  found.sort((a, b) => a.ref.localeCompare(b.ref));
  const strong = found.filter((f) => f.level >= f.limit);
  for (const f of strong) console.log(`${f.ref.padEnd(34)} ${f.npc} level ${f.level}, ${f.away} from a road`);
  console.log(`${found.length} places by a road, ${strong.length} with something too strong this time.`);
  if (!found.length) throw new Error('none found: the plugins were not read right');
  if (!process.argv.includes('--dry')) fs.writeFileSync(OUT, `${JSON.stringify({ refs: Object.fromEntries(found.map((f) => [f.ref, f.limit])) }, null, 1)}\n`);
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
