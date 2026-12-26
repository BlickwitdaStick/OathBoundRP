'use strict';
/**
 * Counts the creatures and enemies every hold and dungeon gets, on the real
 * server module with the full load order, against what the plugins place.
 *
 *   node scripts/check-spawns.js [--out <file.json>] [--dungeon <name>] [--list] [--rows <file.json>] [--jobs 6]
 *     [--load-order <file.json>]  (default: the plugins in skymp/data/manifest.json)
 *
 * Runs in its own temporary folder on a free local port with an empty world,
 * so it never touches the live world or a running server. Loading an actor makes
 * the server load everything around it, so the world is split over --jobs
 * processes (default 6).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const zlib = require('zlib');
const { fork } = require('child_process');

const SKYMP = path.resolve(__dirname, '../..');
const DATA = path.join(SKYMP, 'data');
const HEADER = 24;
const F_DELETED = 0x20;
const F_DEAD = 0x200;
const F_DISABLED = 0x800;
const F_COMPRESSED = 0x40000;
const CRIME_FACTIONS = 0x26953;
const PLAYER_REF = 0x14;
const NPC_LEVEL = Number(process.env.CHECK_NPC_LEVEL) || 20;

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] || true : null;
}

function fieldsOf(data) {
  const out = [];
  let off = 0;
  let big = 0;
  while (off + 6 <= data.length) {
    const type = data.toString('latin1', off, off + 4);
    let size = data.readUInt16LE(off + 4);
    off += 6;
    if (type === 'XXXX') { big = data.readUInt32LE(off); off += size; continue; }
    if (big) { size = big; big = 0; }
    out.push([type, data.subarray(off, off + size)]);
    off += size;
  }
  return out;
}
const field = (fields, type) => { const f = fields.find((x) => x[0] === type); return f ? f[1] : null; };
const text = (b) => (b ? b.toString('latin1').replace(/\0.*$/s, '') : '');

const BASE_RECORDS = new Set(['NPC_', 'LVLN', 'RACE', 'FACT', 'FLST', 'LCTN', 'KYWD']);

/** Every record this check needs, last plugin wins, ids in server order. */
function readPlugins(loadOrder, { onReference, alsoRead = [] } = {}) {
  const FLAT = new Set([...BASE_RECORDS, ...alsoRead]);
  const world = { flat: new Map(), cells: new Map(), worlds: new Map(), actors: new Map() };
  const full = new Map();
  const light = new Map();
  const heads = loadOrder.map((name) => {
    const fd = fs.openSync(path.resolve(DATA, name), 'r');
    const h = Buffer.alloc(HEADER);
    fs.readSync(fd, h, 0, HEADER, 0);
    const b = Buffer.alloc(h.readUInt32LE(4));
    fs.readSync(fd, b, 0, b.length, HEADER);
    fs.closeSync(fd);
    const isLight = Boolean(h.readUInt32LE(8) & 0x200) || /\.esl$/i.test(name);
    const key = path.basename(name).toLowerCase();
    if (isLight) light.set(key, light.size); else full.set(key, full.size);
    return { name, start: HEADER + b.length, masters: fieldsOf(b).filter((f) => f[0] === 'MAST').map((f) => text(f[1])) };
  });
  const base = (name) => {
    const key = path.basename(name).toLowerCase();
    if (full.has(key)) return (id) => ((full.get(key) << 24) | (id & 0xffffff)) >>> 0;
    if (light.has(key)) return (id) => (0xfe000000 | (light.get(key) << 12) | (id & 0xfff)) >>> 0;
    return () => 0;
  };
  for (const head of heads) {
    const map = [...head.masters.map(base), base(head.name)];
    const g = (id) => map[Math.min(id >>> 24, map.length - 1)](id);
    const buf = fs.readFileSync(path.resolve(DATA, head.name));
    const payload = (off) => {
      const size = buf.readUInt32LE(off + 4);
      const raw = buf.subarray(off + HEADER, off + HEADER + size);
      return fieldsOf(buf.readUInt32LE(off + 8) & F_COMPRESSED ? zlib.inflateSync(raw.subarray(4)) : raw);
    };
    const walk = (start, end, ctx) => {
      for (let off = start; off + HEADER <= end;) {
        const type = buf.toString('latin1', off, off + 4);
        const size = buf.readUInt32LE(off + 4);
        if (type === 'GRUP') {
          const kind = buf.readInt32LE(off + 12);
          const label = buf.readUInt32LE(off + 8);
          const labelType = buf.toString('latin1', off + 8, off + 12);
          const next = kind === 1 ? { world: g(label), cell: 0 } : kind === 6 ? { world: ctx.world, cell: g(label) } : ctx;
          if (kind !== 0 || FLAT.has(labelType) || labelType === 'CELL' || labelType === 'WRLD') walk(off + HEADER, off + size, next);
          off += size;
          continue;
        }
        const flags = buf.readUInt32LE(off + 8);
        const id = g(buf.readUInt32LE(off + 12));
        if (FLAT.has(type)) {
          world.flat.set(id, { id, type, flags, plugin: head.name, g, raw: payload(off) });
        } else if (type === 'WRLD') {
          const f = payload(off);
          const parent = field(f, 'WNAM');
          world.worlds.set(id, { id, edid: text(field(f, 'EDID')), parent: parent ? g(parent.readUInt32LE(0)) : 0, plugin: (world.worlds.get(id) || { plugin: head.name }).plugin });
        } else if (type === 'CELL') {
          const f = payload(off);
          const d = field(f, 'DATA');
          const loc = field(f, 'XLCN');
          const old = world.cells.get(id);
          world.cells.set(id, {
            id, edid: text(field(f, 'EDID')) || (old ? old.edid : ''), interior: Boolean(d && d[0] & 1),
            world: ctx.world || 0, location: loc ? g(loc.readUInt32LE(0)) : 0, plugin: old ? old.plugin : head.name, touched: head.name
          });
        } else if (type === 'ACHR') {
          const f = payload(off);
          const d = field(f, 'DATA');
          const old = world.actors.get(id);
          const name = field(f, 'NAME');
          const xesp = field(f, 'XESP');
          const zone = field(f, 'XEZN');
          const xlcm = field(f, 'XLCM');
          world.actors.set(id, {
            id, flags, base: name ? g(name.readUInt32LE(0)) : 0, cell: ctx.cell, edid: text(field(f, 'EDID')),
            pos: d && d.length >= 24 ? [d.readFloatLE(0), d.readFloatLE(4), d.readFloatLE(8)] : [0, 0, 0],
            angle: d && d.length >= 24 ? (d.readFloatLE(20) * 180) / Math.PI : 0, firstFlags: old ? old.firstFlags : flags,
            parent: xesp ? g(xesp.readUInt32LE(0)) : 0, opposite: Boolean(xesp && xesp[4] & 1),
            zone: zone ? g(zone.readUInt32LE(0)) : 0, levelMod: xlcm ? xlcm.readInt32LE(0) : null,
            plugin: old ? old.plugin : head.name, touched: head.name
          });
        } else if (type === 'REFR' && onReference && ctx.cell) {
          onReference({ id, flags, cell: ctx.cell, g, fields: () => payload(off) });
        }
        off += HEADER + size;
      }
    };
    walk(head.start, buf.length, { world: 0, cell: 0 });
  }
  return world;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

/** The server module, in a temporary folder, with the settings the spawns depend on. */
async function bootServer(loadOrder, { worldDir } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-spawns-'));
  fs.copyFileSync(path.join(SKYMP, 'server', 'scam_native.node'), path.join(dir, 'scam_native.node'));
  if (worldDir) fs.cpSync(worldDir, path.join(dir, 'world'), { recursive: true });
  process.chdir(dir);
  const { DEFAULT_CONFIG } = require('../npc-spawn-filter');
  const native = require(path.join(dir, 'scam_native.node'));
  const server = new native.ScampServer(JSON.stringify({
    name: 'check-spawns', listenHost: '127.0.0.1', port: await freePort(), maxPlayers: 5,
    dataDir: DATA, loadOrder, logLevel: process.env.CHECK_LOG || 'off', lang: 'english', archives: ['Skyrim - Misc.bsa'], offlineMode: true,
    databaseDriver: 'file', databaseName: 'world',
    npcEnabled: true, npcAllowPlayableRaces: true, npcLevel: NPC_LEVEL, disableVanillaScriptsInExterior: false,
    npcHostileHumanoidsOnly: {
      enabled: true,
      factions: [...DEFAULT_CONFIG.hostileFactionDescs],
      factionEditorIdPatterns: [...DEFAULT_CONFIG.hostileFactionEditorIdPatterns],
      factionEditorIdExclusions: [...DEFAULT_CONFIG.hostileFactionEditorIdExclusions]
    }
  }));
  server._setSelf(server);
  server.attachSaveStorage();
  global.mp = server;
  return { server, dir };
}

/** Why the server does not load an actor, in its own order of checks. */
function whyNotLoaded(world, actor) {
  const npc = world.flat.get(actor.base);
  if (!npc || npc.type !== 'NPC_') return 'base missing';
  if (actor.flags & F_DEAD) return 'placed dead';
  if (actor.flags & F_DELETED) return 'deleted';
  if (actor.flags & F_DISABLED) return 'starts disabled';
  const acbs = field(npc.raw, 'ACBS');
  const flags = acbs ? acbs.readUInt32LE(0) : 0;
  const named = [flags & 0x2 && 'essential', flags & 0x800 && 'protected', flags & 0x20 && 'unique'].filter(Boolean);
  if (named.length) return named.includes('unique') ? 'unique' : named[0];
  const list = world.flat.get(CRIME_FACTIONS);
  if (list && !list.crime) list.crime = new Set(list.raw.filter((f) => f[0] === 'LNAM').map((f) => list.g(f[1].readUInt32LE(0))));
  if (list && npc.raw.some((f) => f[0] === 'SNAM' && list.crime.has(npc.g(f[1].readUInt32LE(0))))) return 'town faction';
  const race = raceOf(world, actor.base);
  if (/vampire/i.test(race)) return 'vampire race';
  if (/child/i.test(race)) return 'child';
  return 'peaceful person';
}

/** Editor id of the race a base can end up with (first way through its lists). */
function raceOf(world, id, depth = 0) {
  const r = world.flat.get(id);
  if (!r || depth > 20) return '';
  if (r.type === 'LVLN') {
    const e = field(r.raw, 'LVLO');
    return e ? raceOf(world, r.g(e.readUInt32LE(4)), depth + 1) : '';
  }
  if (r.type !== 'NPC_') return '';
  const tplt = field(r.raw, 'TPLT');
  if (tplt && tplt.readUInt32LE(0) && field(r.raw, 'ACBS').readUInt16LE(18) & 0x1) return raceOf(world, r.g(tplt.readUInt32LE(0)), depth + 1);
  const race = field(r.raw, 'RNAM');
  return race ? nameOf(world, r.g(race.readUInt32LE(0))) : '';
}

/** Level of the NPC a resolved chain ends up with. */
function levelOf(world, chain) {
  for (const id of chain) {
    const npc = world.flat.get(id);
    if (!npc || npc.type !== 'NPC_') return null;
    const acbs = field(npc.raw, 'ACBS');
    const tplt = field(npc.raw, 'TPLT');
    if (tplt && tplt.readUInt32LE(0) && acbs.readUInt16LE(18) & 0x2) continue;
    const level = acbs.readUInt16LE(8);
    if (!(acbs.readUInt32LE(0) & 0x80)) return level;
    const min = acbs.readUInt16LE(10);
    const max = acbs.readUInt16LE(12) || 255;
    return Math.max(min, Math.min(max, Math.round((level / 1000) * NPC_LEVEL)));
  }
  return null;
}

function nameOf(world, id) {
  const r = world.flat.get(id);
  return r ? text(field(r.raw, 'EDID')) : id.toString(16);
}

/** Every placed actor with what the server and the spawn filter do with it. */
function measure(world, server, actors = world.actors.values()) {
  const { createSpawnFilter, loadConfig } = require('../npc-spawn-filter');
  const { shouldRemoveVerdict } = require('../core/npc-classifier');
  const filter = createSpawnFilter(loadConfig({}));
  const rows = [];
  for (const actor of actors) {
    if (actor.id === PLAYER_REF) continue;
    const cell = world.cells.get(actor.cell) || { id: actor.cell, edid: '', interior: false, world: 0, location: 0 };
    const row = { actor, cell, state: null, reason: '', level: null, npc: nameOf(world, actor.base) };
    let chain = null;
    try { chain = server.get(actor.id, 'templateChain'); } catch { /* not loaded */ }
    if (!chain) {
      row.state = 'absent';
      row.reason = whyNotLoaded(world, actor);
    } else {
      const c = filter.classifyActor(actor.id);
      row.state = shouldRemoveVerdict(c.verdict) ? 'removed' : 'kept';
      row.reason = c.verdict;
      row.detail = c.reason;
      row.level = levelOf(world, chain);
      row.npc = nameOf(world, chain[chain.length - 1]);
      row.race = c.race || 0;
      const at = server.get(actor.id, 'locationalData');
      row.where = at.cellOrWorldDesc;
    }
    rows.push(row);
  }
  return rows;
}

/** Actors cut into parts that sit together, so little of the world is loaded twice. */
function shards(world, jobs) {
  const groups = new Map();
  for (const a of world.actors.values()) {
    const c = world.cells.get(a.cell);
    const key = c && !c.interior ? `${c.world}:${Math.floor(a.pos[0] / 32768)}:${Math.floor(a.pos[1] / 32768)}` : `c${a.cell}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  const parts = Array.from({ length: jobs }, () => []);
  for (const g of [...groups.values()].sort((a, b) => b.length - a.length)) {
    parts.reduce((min, x) => (x.length < min.length ? x : min)).push(...g);
  }
  return parts;
}

async function shardMain(index, jobs, loadOrder) {
  const world = readPlugins(loadOrder);
  const { server, dir } = await bootServer(loadOrder);
  const rows = measure(world, server, shards(world, jobs)[index]);
  process.send(rows.map(({ actor, cell, ...rest }) => ({ ...rest, actorId: actor.id, dir })), () => process.exit(0));
}

/** Runs measure() over all parts at once. */
async function measureAll(world, jobs) {
  const parts = await Promise.all(Array.from({ length: jobs }, (_, i) => new Promise((resolve, reject) => {
    const child = fork(__filename, ['--shard', String(i), '--jobs', String(jobs), ...(typeof arg('--load-order') === 'string' ? ['--load-order', path.resolve(arg('--load-order'))] : [])], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    let rows = null;
    child.on('message', (m) => { rows = m; });
    child.on('exit', (code) => (rows ? resolve(rows) : reject(new Error(`part ${i} ended with ${code}`))));
  })));
  for (const dir of new Set(parts.map((p) => p[0] && p[0].dir).filter(Boolean))) {
    if (path.basename(dir).startsWith('check-spawns-')) fs.rmSync(dir, { recursive: true, force: true });
  }
  const none = { id: 0, edid: '', interior: false, world: 0, location: 0 };
  return parts.flat().map((r) => {
    const actor = world.actors.get(r.actorId);
    return { ...r, actor, cell: world.cells.get(actor.cell) || none };
  });
}

function dungeonKey(world, cell) {
  const loc = world.flat.get(cell.location);
  return loc ? text(field(loc.raw, 'EDID')) : cell.edid || cell.id.toString(16);
}

function keywordsOf(world, cell) {
  const loc = world.flat.get(cell.location);
  const kwda = loc && field(loc.raw, 'KWDA');
  const out = [];
  for (let o = 0; kwda && o + 4 <= kwda.length; o += 4) out.push(nameOf(world, loc.g(kwda.readUInt32LE(o))));
  return out;
}

function count(map, key) { map[key] = (map[key] || 0) + 1; }

function summarize(world, rows) {
  const places = require('../core/place-names');
  const holds = {};
  const dungeons = {};
  for (const r of rows) {
    if (r.cell.interior) {
      const key = dungeonKey(world, r.cell);
      const d = dungeons[key] || (dungeons[key] = { placed: 0, kept: 0, cells: {}, why: {}, levels: [], keywords: keywordsOf(world, r.cell), plugins: {}, kinds: {}, lost: [] });
      if (r.actor.flags & (F_DELETED | F_DEAD)) continue;
      d.placed++;
      count(d.cells, r.cell.edid);
      count(d.plugins, r.actor.plugin);
      if (r.state === 'kept') { d.kept++; if (r.level) d.levels.push(r.level); count(d.kinds, r.npc); }
      else { count(d.why, r.reason); d.lost.push(`${r.actor.id.toString(16)} ${r.npc} (${r.reason})`); }
    } else {
      const w = world.worlds.get(r.cell.world);
      const desc = w ? `${(w.id & 0xffffff).toString(16)}:${w.plugin}` : '';
      let hold = null;
      try { hold = places.holdAt(desc, r.actor.pos[0], r.actor.pos[1]); } catch { hold = null; }
      const key = hold && typeof hold === 'object' ? hold.name || hold.id : hold || (w ? w.edid : 'unknown');
      const h = holds[key] || (holds[key] = { placed: 0, kept: 0, why: {}, races: {}, levels: [] });
      if (r.actor.flags & (F_DELETED | F_DEAD)) continue;
      h.placed++;
      if (r.state === 'kept') { h.kept++; if (r.level) h.levels.push(r.level); count(h.races, nameOf(world, r.race)); } else count(h.why, r.reason);
    }
  }
  return { holds, dungeons };
}

function spread(levels) {
  if (!levels.length) return '-';
  const s = [...levels].sort((a, b) => a - b);
  return `${s[0]}/${s[Math.floor(s.length / 2)]}/${s[s.length - 1]}`;
}

function loadOrderOf() {
  const file = typeof arg('--load-order') === 'string' ? arg('--load-order') : path.join(DATA, 'manifest.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.loadOrder;
  if (list.length < 20) throw new Error(`${file} lists only ${list.length} plugins: a test server overwrote it. Pass --load-order.`);
  return list;
}

async function main() {
  const loadOrder = loadOrderOf();
  const jobs = Number(arg('--jobs')) || 6;
  if (arg('--shard')) { await shardMain(Number(arg('--shard')), jobs, loadOrder); return; }
  const started = Date.now();
  const world = readPlugins(loadOrder);
  const out = typeof arg('--out') === 'string' ? path.resolve(arg('--out')) : null;
  console.log(`Plugins read: ${world.actors.size} placed actors, ${world.cells.size} cells (${Date.now() - started} ms).`);
  const rows = await measureAll(world, jobs);
  // The ones dungeon-spawns-service.js puts there count as there.
  const copies = require('../npc-spawn-filter').dungeonSpawns().place;
  const byRef = new Map(rows.map((r) => [`${(r.actor.id >>> 24 === 0xfe ? r.actor.id & 0xfff : r.actor.id & 0xffffff).toString(16)}:${r.actor.plugin}`.toLowerCase(), r]));
  let counted = 0;
  for (const { ref } of copies) {
    const row = byRef.get(ref.toLowerCase());
    if (row && row.state !== 'kept') { row.state = 'kept'; row.reason = ''; counted++; }
  }
  console.log(`${counted} of ${copies.length} dungeon creatures are placed by dungeon-spawns-service.`);
  const { holds, dungeons } = summarize(world, rows);
  const why = (w) => Object.entries(w).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');

  console.log('\nOutside, per hold: placed, on the server, level low/middle/high, why the rest is missing');
  for (const [name, h] of Object.entries(holds).sort((a, b) => b[1].kept - a[1].kept)) {
    console.log(`  ${name.padEnd(28)} ${String(h.placed).padStart(5)} ${String(h.kept).padStart(5)}  ${spread(h.levels).padEnd(9)} ${why(h.why)}`);
  }
  const only = typeof arg('--dungeon') === 'string' ? String(arg('--dungeon')).toLowerCase() : null;
  const list = Object.entries(dungeons).filter(([n]) => !only || n.toLowerCase().includes(only)).sort((a, b) => a[0].localeCompare(b[0]));
  const all = process.argv.includes('--list') || only;
  console.log(`\nInside: ${list.length} places${all ? '' : ' (only the ones that hold a dungeon and lost half or more)'}`);
  for (const [name, d] of list) {
    if (!all && !(d.keywords.some((k) => /Dungeon|Cave|Ruin|Fort|Lair|Camp|Mine|Crypt|Hive|Bandit/i.test(k)) && d.kept * 2 <= d.placed)) continue;
    console.log(`  ${name.padEnd(40)} ${String(d.placed).padStart(4)} ${String(d.kept).padStart(4)}  ${spread(d.levels).padEnd(9)} ${why(d.why)}`);
    if (only) for (const l of d.lost) console.log(`      ${l}`);
  }
  if (typeof arg('--rows') === 'string') {
    fs.writeFileSync(path.resolve(arg('--rows')), JSON.stringify(rows.map((r) => ({
      id: r.actor.id, npc: r.npc, base: nameOf(world, r.actor.base), race: r.race ? nameOf(world, r.race) : raceOf(world, r.actor.base), state: r.state, reason: r.reason,
      level: r.level, flags: r.actor.flags, plugin: r.actor.plugin, parent: r.actor.parent, opposite: r.actor.opposite, pos: r.actor.pos.map(Math.round), edid: r.actor.edid,
      cell: r.cell.edid, cellId: r.cell.id, interior: r.cell.interior, dungeon: r.cell.interior ? dungeonKey(world, r.cell) : null, keywords: keywordsOf(world, r.cell)
    }))));
  }
  if (out) fs.writeFileSync(out, JSON.stringify({ npcLevel: NPC_LEVEL, holds, dungeons }, null, 1));
  console.log(`\nDone in ${Math.round((Date.now() - started) / 1000)} s.`);
  process.exit(0);
}

module.exports = { measureAll, whyNotLoaded, readPlugins, bootServer, measure, summarize, levelOf, fieldsOf, field, text, nameOf, keywordsOf, dungeonKey, DATA };

if (require.main === module) main().catch((err) => { console.error(err); process.exit(1); });
