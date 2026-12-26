/**
 * Cows and rhinos that can be ridden.
 *
 *   node tools/taming/build-mounts.js            writes tools/taming/dist, changes nothing else
 *   node tools/taming/build-mounts.js --plugin <copy of Oathbound_Misc.esp>
 *                                                adds the records to that copy instead, in dist
 *   node tools/taming/build-mounts.js --install  also puts the meshes in client-mods and the
 *                                                records in Oathbound_Misc.esp there and in skymp/data
 *
 * Safe to run again: the records keep their form ids and replace themselves.
 * Run it after tools/crafting/build-armor-recipes.js, which writes the plugin new.
 *
 * Each mount is an NPC on the horse's race with a body refitted to the horse's
 * skeleton (refit.js), so the game's own riding works on it.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const { readPlugin, readFields, zstring } = require('../crafting/esp-read');
const { refit } = require('./refit');

const REPO = path.resolve(__dirname, '..', '..');
const CLIENT_MODS = path.join(REPO, 'skymp', 'client-mods');
const DATA = path.join(REPO, 'skymp', 'data');
const GAME_DATA = process.env.SKYRIM_DATA || 'E:/SkyrimRP/Oathbound RP/Data';
const DIST = path.join(__dirname, 'dist');
const PLUGIN = 'Oathbound_Misc.esp';
const SIC = 'Skyrim Immersive Creatures Special Edition';
const FORM_VERSION = 44;

/** Form ids kept for the mounts; the crafting tools number upwards from 0x800 and 0x8000. */
const FIRST_ID = 0xf800;
const LAST_ID = 0xf8ff;

const HORSE_SKELETON = 'actors/horse/character assets/skeleton.nif';
const VANILLA = `${GAME_DATA}/Skyrim - Meshes0.bsa`;
const BODIES = {
  cow: { bsa: VANILLA, mesh: 'actors/cow/character assets/highlandcow.nif', skeleton: 'actors/cow/character assets/skeleton.nif' },
  rhino: { bsa: `${CLIENT_MODS}/${SIC}.bsa`, mesh: '_00/actors/rhino/rhino_new.nif', skeleton: '_00/actors/rhino/skeleton_new.nif' }
};

/** ids: skin parts, skin, animal. voice: the animal whose sounds it makes. */
const MOUNTS = [
  { ids: [0xf800, 0xf801, 0xf802], edid: 'OB_MountCow', name: 'Cow', body: 'cow', from: 'skyrim.esm|4e783', voice: 'skyrim.esm|4d2a8', speed: 85, health: 0 },
  { ids: [0xf803, 0xf804, 0xf805], edid: 'OB_MountCowPainted', name: 'Painted Cow', body: 'cow', from: 'skyrim.esm|c39ef', voice: 'skyrim.esm|4d2a8', speed: 85, health: 0 },
  { ids: [0xf806, 0xf807, 0xf808], edid: 'OB_MountRhino', name: 'Woolly Rhino', body: 'rhino', from: `${SIC.toLowerCase()}.esp|87e42b`, voice: 'skyrim.esm|1c060', speed: 90, health: 400 }
];
const HORSE = { npc: 'skyrim.esm|68d5b', race: 'skyrim.esm|131fd', steps: 'skyrim.esm|5f720' };

const field = (type, data) => { const h = Buffer.alloc(6); h.write(type, 0, 'latin1'); h.writeUInt16LE(data.length, 4); return Buffer.concat([h, data]); };
const text = (s) => Buffer.from(`${s}\0`, 'latin1');
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
function record(type, flags, id, fields) {
  const data = Buffer.concat(fields);
  const h = Buffer.alloc(24);
  h.write(type, 0, 'latin1'); h.writeUInt32LE(data.length, 4); h.writeUInt32LE(flags, 8); h.writeUInt32LE(id >>> 0, 12); h.writeUInt16LE(FORM_VERSION, 20);
  return Buffer.concat([h, data]);
}
function group(label, records) {
  const h = Buffer.alloc(24);
  const data = Buffer.concat(records);
  h.write('GRUP', 0, 'latin1'); h.writeUInt32LE(24 + data.length, 4); h.write(label, 8, 'latin1');
  return Buffer.concat([h, data]);
}

function fromBsa(bsa, wanted) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-mounts-'));
  const found = path.join(dir, 'meshes', ...wanted.split('/'));
  const re = `^meshes.${wanted.replace(/[.]/g, '\\.').replace(/\//g, '.')}$`;
  execFileSync(process.execPath, [path.join(REPO, 'tools', 'holdstone', 'bsa.js'), 'extract', bsa, re, dir]);
  return fs.readFileSync(found);
}
function buildMeshes() {
  // The game's own skeleton, not a mod's: it is the pose the horse's body is bound to,
  // so the new bodies move on any horse skeleton just as the horse does.
  const horse = fromBsa(VANILLA, HORSE_SKELETON);
  const out = {};
  for (const [name, b] of Object.entries(BODIES)) out[name] = refit(fromBsa(b.bsa, b.mesh), fromBsa(b.bsa, b.skeleton), horse);
  return out;
}

function readSources() {
  const want = new Map();
  const take = (key) => want.set(key, null);
  [HORSE.npc, ...MOUNTS.map((m) => m.from)].forEach(take);
  const grab = (dir, file) => readPlugin(path.join(dir, file), file, new Set(['NPC_', 'ARMA']), (r) => { if (want.has(r.key)) want.set(r.key, r); });
  grab(DATA, 'Skyrim.esm');
  grab(CLIENT_MODS, `${SIC}.esp`);
  for (const [k, v] of want) if (!v) throw new Error(`${k} was not found`);
  return want;
}

/** Walks the top of a plugin: header fields and top-level groups. */
function openPlugin(buf) {
  const headSize = 24 + buf.readUInt32LE(4);
  const fields = readFields(buf.subarray(24, headSize));
  const groups = [];
  for (let o = headSize; o < buf.length;) {
    const size = buf.readUInt32LE(o + 4);
    groups.push({ label: buf.toString('latin1', o + 8, o + 12), at: o, size });
    o += size;
  }
  return { fields, groups, masters: fields.filter((f) => f.type === 'MAST').map((f) => zstring(f.data)), flags: buf.readUInt32LE(8) };
}

/** Adds the mounts to a plugin and returns the new file. */
function addRecords(buf, sources = readSources()) {
  const p = openPlugin(buf);
  const owners = p.masters.map((m) => m.toLowerCase());
  const own = p.masters.length;
  const fid = (key) => {
    const [file, id] = key.split('|');
    const i = owners.indexOf(file);
    if (i < 0) throw new Error(`${file} is not a master of ${PLUGIN}`);
    return ((i << 24) | parseInt(id, 16)) >>> 0;
  };
  const mine = (id) => ((own << 24) | id) >>> 0;
  const isMine = (formId) => (formId >>> 24) === own && (formId & 0xffffff) >= FIRST_ID && (formId & 0xffffff) <= LAST_ID;

  const made = { ARMA: [], ARMO: [], NPC_: [] };
  for (const m of MOUNTS) {
    const [aa, skin, npc] = m.ids;
    const part = sources.get(m.from);
    const alt = part.fields.find((f) => f.type === 'MO2S');
    const armature = [
      field('EDID', text(`${m.edid}AA`)), field('BOD2', Buffer.concat([u32(1), u32(2)])), field('RNAM', u32(fid(HORSE.race))),
      field('DNAM', Buffer.alloc(12)), field('MOD2', text(`Oathbound\\Mounts\\${m.body}.nif`))
    ];
    if (alt) { // other colours of the same body: shape name, texture set, shape number
      const d = Buffer.from(alt.data);
      let o = 4;
      for (let i = 0; i < d.readUInt32LE(0); i++) { o += 4 + d.readUInt32LE(o); d.writeUInt32LE(fid(part.ref(d.readUInt32LE(o))), o); o += 8; }
      armature.push(field('MO2S', d));
    }
    armature.push(field('SNDD', u32(fid(HORSE.steps))));
    made.ARMA.push(record('ARMA', 0, mine(aa), armature));
    made.ARMO.push(record('ARMO', 4, mine(skin), [
      field('EDID', text(`${m.edid}Skin`)), field('OBND', Buffer.alloc(12)), field('BOD2', Buffer.concat([u32(1), u32(2)])),
      field('RNAM', u32(fid(HORSE.race))), field('DESC', text('')), field('MODL', u32(mine(aa))), field('DATA', Buffer.alloc(8)), field('DNAM', u32(0))
    ]));
    const horse = sources.get(HORSE.npc);
    const forms = new Set(['SNAM', 'INAM', 'VTCK', 'RNAM', 'ATKR', 'KWDA', 'CNAM', 'ZNAM', 'DPLT']);
    const plain = new Set(['OBND', 'AIDT', 'KSIZ', 'DATA', 'DNAM', 'NAM5', 'NAM6', 'NAM7', 'NAM8', 'QNAM']);
    made.NPC_.push(record('NPC_', horse.flags & ~0x40000, mine(npc), horse.fields.map((f) => {
      const d = Buffer.from(f.data);
      if (f.type === 'EDID') return field('EDID', text(m.edid));
      if (f.type === 'FULL') return field('FULL', text(m.name));
      if (f.type === 'WNAM') return field('WNAM', u32(mine(skin)));
      if (f.type === 'CSCR') return field('CSCR', u32(fid(m.voice)));
      if (f.type === 'ACBS') { d.writeUInt16LE(m.speed, 14); d.writeInt16LE(m.health, 20); return field('ACBS', d); }
      if (forms.has(f.type)) { d.writeUInt32LE(fid(horse.ref(d.readUInt32LE(0))), 0); return field(f.type, d); }
      if (plain.has(f.type)) return field(f.type, d);
      throw new Error(`unknown horse field ${f.type}`);
    })));
  }

  const kept = [];
  let count = 0;
  for (const g of p.groups) {
    if (!made[g.label]) { kept.push(buf.subarray(g.at, g.at + g.size)); continue; }
    const recs = [];
    for (let o = g.at + 24; o < g.at + g.size;) {
      const size = 24 + buf.readUInt32LE(o + 4);
      const id = buf.readUInt32LE(o + 12);
      if (isMine(id)) count -= 1; else recs.push(buf.subarray(o, o + size));
      o += size;
    }
    kept.push(group(g.label, [...recs, ...made[g.label]]));
    count += made[g.label].length;
    delete made[g.label];
  }
  // New groups go before the world, which comes last.
  const world = p.groups.findIndex((g) => g.label === 'WRLD');
  for (const [label, recs] of Object.entries(made)) { kept.splice(world < 0 ? kept.length : world, 0, group(label, recs)); count += recs.length + 1; }

  const head = p.fields.map((f) => {
    if (f.type !== 'HEDR') return field(f.type, f.data);
    const d = Buffer.from(f.data);
    d.writeUInt32LE(d.readUInt32LE(4) + count, 4);
    d.writeUInt32LE(Math.max(d.readUInt32LE(8), LAST_ID + 1), 8);
    return field('HEDR', d);
  });
  return Buffer.concat([record('TES4', p.flags, 0, head), ...kept]);
}

function main(argv) {
  const install = argv.includes('--install');
  const at = argv.indexOf('--plugin');
  const live = path.join(CLIENT_MODS, PLUGIN);
  const source = at >= 0 ? argv[at + 1] : live;
  const plugin = addRecords(fs.readFileSync(source));
  const meshes = buildMeshes();
  const put = (root) => {
    const dir = path.join(root, 'meshes', 'oathbound', 'mounts');
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, m] of Object.entries(meshes)) fs.writeFileSync(path.join(dir, `${name}.nif`), m.buf);
  };
  put(DIST);
  fs.writeFileSync(path.join(DIST, PLUGIN), plugin);
  console.log(`${MOUNTS.length} mounts written to ${DIST}`);
  if (!install) return;
  if (at >= 0) throw new Error('--install works on the live plugin, not with --plugin');
  put(CLIENT_MODS);
  fs.writeFileSync(live, plugin);
  fs.writeFileSync(path.join(DATA, PLUGIN), plugin);
  console.log(`Installed in ${CLIENT_MODS} and ${DATA}`);
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { addRecords, buildMeshes, readSources, openPlugin, MOUNTS, FIRST_ID, LAST_ID };
