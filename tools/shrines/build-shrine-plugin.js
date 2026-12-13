#!/usr/bin/env node
/**
 * Writes Oathbound_Shrines.esp: shrines no mod provides, each with its blessing,
 * placed in the world. ESL-flagged and loaded last, so no plugin's index moves.
 *
 * Shrine of Lamae Bal, outside Movarth's Lair (Hjaalmarch). Blessing of Lamae
 * Bal for 8 hours: Resist Frost 25%, Resist Disease 50%, and Lamae Bal's
 * Thirst, a perk whose melee hits absorb 5 health (the vanilla falmer-poison
 * perk pattern: Apply Combat Hit Spell, bows excluded).
 *
 * The shrine runs TempleBlessingScript with TempleBlessing set, which is all
 * core/shrine-records.js looks for: shrine-service.js finds it at boot and
 * hands the blessing to the player's game like every other shrine.
 *
 * The world and cell records the shrine sits in are copied from whichever
 * plugin wins them in the server load order, so nothing about the cell changes.
 *
 * Usage: node tools/shrines/build-shrine-plugin.js [out.esp]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const REPO = path.resolve(__dirname, '..', '..');
const { parseHeader } = require(path.join(REPO, 'apps', 'game-api', 'pluginGuard'));
const { formIdOffsets } = require(path.join(REPO, 'apps', 'game-api', 'masterPrune'));

const PLUGIN = 'Oathbound_Shrines.esp';
const DATA = process.env.SKYRIM_DATA || 'E:\\SkyrimRP\\Skyrim Special Edition\\Data';
const SETTINGS = path.join(REPO, 'skymp', 'server', 'server-settings.json');
const OUT = process.argv[2] || path.join(REPO, 'skymp', 'client-mods', PLUGIN);

const FORM_VERSION = 44;
const COMPRESSED = 0x40000;
const TAMRIEL = 'Skyrim.esm:3c';
const DURATION = 28800; // vanilla blessings

const SHRINES = [{
  key: 'LamaeBal',
  name: 'Shrine of Lamae Bal',
  blessing: 'Blessing of Lamae Bal',
  model: 'Magus\\Pilgrim\\shrines\\molagbal\\houseoftroubles\\molag_godplinth.nif',
  bounds: [-49, -29, 0, 48, 53, 147],
  cell: 'Skyrim.esm:9359', // MovarthsLairExterior01
  pos: [-31783, 77290, -13712],
  rotZ: Math.PI / 2 // faces the lair's entrance path
}];

// Skyrim.esm forms (master index 0 in this plugin).
const SKY = {
  AlchResistFrost: 0x3eaeb,
  AbResistDisease: 0xe40d3,
  EnchAbsorbHealthFFContact: 0xaa155,
  WeapTypeBow: 0x1e715,
  crFalmerPoison01: 0x109d7a,
  crFalmerPoisonedWeapon01: 0x109d7b,
  AltarDibellaSpell: 0xfb995
};
const AV_DISEASE_RESIST = 45;
const ARCHETYPE_SCRIPT = 1;
const MGEF_NO_MAGNITUDE = 0x400;
const MGEF_NO_AREA = 0x800;
const HAS_KEYWORD = 0x230;
const APPLY_COMBAT_HIT_SPELL = 51;

// ── plugin bytes ────────────────────────────────────────────────────────────

const zstring = (s) => Buffer.concat([Buffer.from(s, 'latin1'), Buffer.from([0])]);
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };
function field(type, data) {
  const head = Buffer.alloc(6);
  head.write(type, 0, 'latin1');
  head.writeUInt16LE(data.length, 4);
  return Buffer.concat([head, data]);
}
function record(type, formId, fields, flags = 0) {
  const data = Buffer.concat(fields);
  const head = Buffer.alloc(24);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  head.writeUInt32LE(flags, 8);
  head.writeUInt32LE(formId >>> 0, 12);
  head.writeUInt16LE(FORM_VERSION, 20);
  return Buffer.concat([head, data]);
}
function group(label, type, children) {
  const data = Buffer.concat(children);
  const head = Buffer.alloc(24);
  head.write('GRUP', 0, 'latin1');
  head.writeUInt32LE(24 + data.length, 4);
  if (typeof label === 'string') head.write(label, 8, 'latin1'); else label.copy(head, 8);
  head.writeInt32LE(type, 12);
  return Buffer.concat([head, data]);
}
function fieldsOf(d) {
  const out = [];
  let p = 0;
  while (p + 6 <= d.length) {
    const type = d.toString('latin1', p, p + 4);
    const len = d.readUInt16LE(p + 4);
    out.push({ type, data: Buffer.from(d.subarray(p + 6, p + 6 + len)) });
    p += 6 + len;
  }
  return out;
}
function body(buf, off) {
  const size = buf.readUInt32LE(off + 4);
  const flags = buf.readUInt32LE(off + 8);
  const raw = buf.subarray(off + 24, off + 24 + size);
  return { flags, d: (flags & COMPRESSED) ? zlib.inflateSync(raw.subarray(4)) : Buffer.from(raw) };
}

// ── reading the load order ──────────────────────────────────────────────────

const loadOrder = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).loadOrder
  .map((p) => path.basename(p))
  .filter((p) => p.toLowerCase() !== PLUGIN.toLowerCase());
const lowerOrder = loadOrder.map((p) => p.toLowerCase());

/** Every record of the given types in a plugin, keyed by "Plugin:id". */
function recordsOf(file, types) {
  const buf = fs.readFileSync(path.join(DATA, file));
  const masters = parseHeader(buf).masters;
  const owner = (v) => ((v >>> 24) < masters.length ? masters[v >>> 24] : file);
  const out = new Map();
  (function walk(s, e) {
    let p = s;
    while (p + 24 <= e) {
      const t = buf.toString('latin1', p, p + 4);
      const z = buf.readUInt32LE(p + 4);
      if (t === 'GRUP') { walk(p + 24, p + z); p += z; continue; }
      if (types.has(t)) {
        const id = buf.readUInt32LE(p + 12);
        out.set(`${owner(id)}:${(id & 0xffffff).toString(16)}`.toLowerCase(), { type: t, file, masters, id, ...body(buf, p) });
      }
      p += 24 + z;
    }
  })(24 + buf.readUInt32LE(4), buf.length);
  return out;
}

/** The version of each wanted record that wins in the load order. */
function winners(keys) {
  const want = new Set(keys.map((k) => k.toLowerCase()));
  const found = new Map();
  for (const file of loadOrder) {
    if (!fs.existsSync(path.join(DATA, file))) continue;
    for (const [k, r] of recordsOf(file, new Set(['WRLD', 'CELL']))) if (want.has(k)) found.set(k, r);
  }
  for (const k of want) if (!found.has(k)) throw new Error(`${k} not found in the load order`);
  return found;
}

// ── masters ─────────────────────────────────────────────────────────────────

const masters = ['Skyrim.esm'];
const masterIndex = (name) => {
  let i = masters.findIndex((m) => m.toLowerCase() === name.toLowerCase());
  if (i < 0) { masters.push(name); i = masters.length - 1; }
  return i;
};
/** A copied record's FormIDs renumbered to this plugin's masters (added as needed). */
function renumber(r) {
  const d = Buffer.from(r.d);
  const fix = (v) => {
    if (!v) return v;
    const from = (v >>> 24) < r.masters.length ? r.masters[v >>> 24] : r.file;
    return ((masterIndex(from) << 24) | (v & 0xffffff)) >>> 0;
  };
  for (const o of formIdOffsets(r.type, d)) d.writeUInt32LE(fix(d.readUInt32LE(o)), o);
  return { d, id: fix(r.id) };
}
const sky = (id) => id >>> 0; // Skyrim.esm is master 0

// ── records ─────────────────────────────────────────────────────────────────

function build() {
  const vanilla = recordsOf('Skyrim.esm', new Set(['MGEF', 'SPEL', 'PERK']));
  const v = (id) => {
    const r = vanilla.get(`skyrim.esm:${id.toString(16)}`);
    if (!r) throw new Error(`Skyrim.esm:${id.toString(16)} missing`);
    return fieldsOf(r.d);
  };
  const pick = (fields, type) => fields.find((f) => f.type === type).data;

  const world = winners([TAMRIEL, ...SHRINES.map((s) => s.cell)]);
  for (const [k, r] of world) console.log(`${k} from ${r.file}`);
  const tamriel = renumber(world.get(TAMRIEL.toLowerCase()));

  // Self index is fixed once every master is known: count them first.
  for (const s of SHRINES) renumber(world.get(s.cell.toLowerCase()));
  const own = (local) => (((masters.length) << 24) | local) >>> 0;

  let next = 0x800;
  const mgef = [], spel = [], perk = [], acti = [], cells = [];
  for (const s of SHRINES) {
    const ids = { disease: own(next++), thirst: own(next++), hit: own(next++), perk: own(next++), blessing: own(next++), shrine: own(next++), ref: own(next++) };

    const frost = v(SKY.AlchResistFrost);
    const mgefFrom = (edid, name, desc, patch) => {
      const data = Buffer.from(pick(frost, 'DATA'));
      patch(data);
      return [
        field('EDID', zstring(edid)),
        field('FULL', zstring(name)),
        field('MDOB', pick(frost, 'MDOB')),
        field('DATA', data),
        field('SNDD', Buffer.alloc(0)),
        field('DNAM', zstring(desc))
      ];
    };
    mgef.push(record('MGEF', ids.disease, mgefFrom(`OB${s.key}ResistDisease`, 'Resist Disease',
      'Resistance to disease is increased by <mag>%.', (d) => d.writeInt32LE(AV_DISEASE_RESIST, 68))));
    mgef.push(record('MGEF', ids.thirst, mgefFrom(`OB${s.key}Thirst`, `${s.key === 'LamaeBal' ? "Lamae Bal's" : s.key} Thirst`,
      'Melee strikes drain health from the foe.', (d) => {
        d.writeUInt32LE(d.readUInt32LE(0) | MGEF_NO_MAGNITUDE | MGEF_NO_AREA, 0);
        d.writeUInt32LE(ARCHETYPE_SCRIPT, 64);
        d.writeInt32LE(-1, 68);
        d.writeUInt32LE(ids.perk, 136);
      })));

    const poison = v(SKY.crFalmerPoisonedWeapon01);
    const efit = (mag, dur) => { const b = Buffer.alloc(12); b.writeFloatLE(mag, 0); b.writeUInt32LE(0, 4); b.writeUInt32LE(dur, 8); return b; };
    spel.push(record('SPEL', ids.hit, [
      field('EDID', zstring(`OB${s.key}ThirstHit`)),
      field('OBND', Buffer.alloc(12)),
      field('FULL', zstring("Lamae Bal's Thirst")),
      field('ETYP', pick(poison, 'ETYP')),
      field('DESC', zstring('')),
      field('SPIT', pick(poison, 'SPIT')),
      field('EFID', u32(sky(SKY.EnchAbsorbHealthFFContact))),
      field('EFIT', efit(5, 0))
    ]));

    const ctda = Buffer.alloc(32);
    ctda.writeUInt8(0, 0);                 // ==, AND
    ctda.writeFloatLE(0, 4);               // HasKeyword WeapTypeBow == 0
    ctda.writeUInt16LE(HAS_KEYWORD, 8);
    ctda.writeUInt32LE(sky(SKY.WeapTypeBow), 12);
    ctda.writeInt32LE(-1, 28);
    perk.push(record('PERK', ids.perk, [
      field('EDID', zstring(`OB${s.key}ThirstPerk`)),
      field('DESC', zstring('')),
      field('DATA', Buffer.from([0, 0, 1, 1, 0])),
      field('PRKE', Buffer.from([2, 0, 0])),
      field('DATA', Buffer.from([APPLY_COMBAT_HIT_SPELL, 10, 3])),
      field('PRKC', Buffer.from([1])),     // weapon tab
      field('CTDA', ctda),
      field('EPFT', Buffer.from([5])),
      field('EPFD', u32(ids.hit)),
      field('PRKF', Buffer.alloc(0))
    ]));

    const altar = v(SKY.AltarDibellaSpell);
    spel.push(record('SPEL', ids.blessing, [
      field('EDID', zstring(`OB${s.key}Blessing`)),
      field('OBND', Buffer.alloc(12)),
      field('FULL', zstring(s.blessing)),
      field('ETYP', pick(altar, 'ETYP')),
      field('DESC', zstring('')),
      field('SPIT', pick(altar, 'SPIT')),
      field('EFID', u32(sky(SKY.AlchResistFrost))), field('EFIT', efit(25, DURATION)),
      field('EFID', u32(ids.disease)), field('EFIT', efit(50, DURATION)),
      field('EFID', u32(ids.thirst)), field('EFIT', efit(0, DURATION))
    ]));

    acti.push(record('ACTI', ids.shrine, [
      field('EDID', zstring(`OBShrine${s.key}`)),
      field('VMAD', templeBlessingVmad(ids.blessing)),
      field('OBND', (() => { const b = Buffer.alloc(12); s.bounds.forEach((n, i) => b.writeInt16LE(n, i * 2)); return b; })()),
      field('FULL', zstring(s.name)),
      field('MODL', zstring(s.model)),
      field('RNAM', zstring('Pray'))
    ]));

    const cell = renumber(world.get(s.cell.toLowerCase()));
    const xclc = fieldsOf(cell.d).find((f) => f.type === 'XCLC').data;
    const ref = Buffer.alloc(24);
    s.pos.forEach((n, i) => ref.writeFloatLE(n, i * 4));
    ref.writeFloatLE(s.rotZ, 20);
    cells.push({
      x: xclc.readInt32LE(0),
      y: xclc.readInt32LE(4),
      cell: record('CELL', cell.id, [cell.d], world.get(s.cell.toLowerCase()).flags & ~COMPRESSED),
      cellId: cell.id,
      refr: record('REFR', ids.ref, [field('NAME', u32(ids.shrine)), field('DATA', ref)])
    });
  }

  // Exterior cells: world > block > sub-block > cell > children > temporary.
  const blockLabel = (x, y) => { const b = Buffer.alloc(4); b.writeInt16LE(y, 0); b.writeInt16LE(x, 2); return b; };
  const worldKids = cells.map((c) => group(blockLabel(Math.floor(c.x / 32), Math.floor(c.y / 32)), 4, [
    group(blockLabel(Math.floor(c.x / 8), Math.floor(c.y / 8)), 5, [
      c.cell,
      group(u32(c.cellId), 6, [group(u32(c.cellId), 9, [c.refr])])
    ])
  ]));
  const wrld = group('WRLD', 0, [
    record('WRLD', tamriel.id, [tamriel.d], world.get(TAMRIEL.toLowerCase()).flags & ~COMPRESSED),
    group(u32(tamriel.id), 1, worldKids)
  ]);

  const hedr = Buffer.alloc(12);
  hedr.writeFloatLE(1.71, 0);
  hedr.writeUInt32LE(mgef.length + spel.length + perk.length + acti.length + cells.length * 2 + 1, 4);
  hedr.writeUInt32LE(next, 8);
  const tes4 = record('TES4', 0, [
    field('HEDR', hedr),
    field('CNAM', zstring('OATHBOUND')),
    field('SNAM', zstring('Shrines and blessings no mod provides.')),
    ...masters.flatMap((m) => [field('MAST', zstring(m)), field('DATA', Buffer.alloc(8))])
  ], 0x200);
  for (const m of masters) {
    const at = lowerOrder.indexOf(m.toLowerCase());
    if (at < 0) throw new Error(`master ${m} is not in the server load order`);
  }
  return Buffer.concat([tes4, group('MGEF', 0, mgef), group('SPEL', 0, spel), group('ACTI', 0, acti), wrld, group('PERK', 0, perk)]);
}

/** VMAD: TempleBlessingScript with TempleBlessing = the blessing spell. */
function templeBlessingVmad(spellId) {
  const wstr = (s) => { const b = Buffer.alloc(2); b.writeUInt16LE(s.length, 0); return Buffer.concat([b, Buffer.from(s, 'latin1')]); };
  const obj = Buffer.alloc(8);
  obj.writeInt16LE(-1, 2);
  obj.writeUInt32LE(spellId >>> 0, 4);
  return Buffer.concat([
    Buffer.from([5, 0, 2, 0]),   // version 5, object format 2
    Buffer.from([1, 0]),         // one script
    wstr('TempleBlessingScript'), Buffer.from([0]),
    Buffer.from([1, 0]),         // one property
    wstr('TempleBlessing'), Buffer.from([1, 1]), obj
  ]);
}

module.exports = { build, PLUGIN, SHRINES };

if (require.main === module) {
  const buf = build();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, buf);
  console.log(`wrote ${OUT} (${buf.length} bytes, masters: ${masters.join(', ')})`);
}
