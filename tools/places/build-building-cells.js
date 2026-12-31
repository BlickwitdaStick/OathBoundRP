#!/usr/bin/env node
/**
 * Buildings of every city and town: reads the named interior cells from the
 * whole load order and writes skymp/gamemode/data/building-cells.json, used by
 * the F8 Runestones tab to make parcels (building-parcels.js).
 * Run it again after a mod that changes a town is added, removed or edited.
 *
 * Usage: node tools/places/build-building-cells.js
 * Names of the game's own cells come from SKYRIM_DATA (default: the Creation
 * Kit's Data).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { loadStrings } = require('../crafting/strings');

const ROOT = path.resolve(__dirname, '..', '..');
const DATA = path.join(ROOT, 'skymp', 'data');
const VANILLA = process.env.SKYRIM_DATA || path.resolve(ROOT, '..', 'Oathbound RP', 'Data');
const OUT = path.join(ROOT, 'skymp', 'gamemode', 'data', 'building-cells.json');
const { stones } = require(path.join(ROOT, 'skymp', 'gamemode', 'data', 'holdstones.json'));

const DELETED = 0x20;
const DISABLED = 0x800;
const COMPRESSED = 0x40000;
const LOCALIZED = 0x80;
const AUTOMATIC_DOOR = 0x2;
const WANTED = new Set(['CELL', 'WRLD', 'LCTN', 'DOOR', 'CONT', 'FACT']);
const CELL_SIZE = 4096;
/** Kept shut by nobody: loose storage anyone in the room may reach into. */
const LOOSE = /barrel|sack|basket|bucket|urn|pot\b|satchel|bag|corpse|remains|body|egg|nest|coal|ash|crate|knapsack|cart|burial|spider|bones|skeleton|dummy|test/i;
/** Cells that are not a building someone can hold. */
const NOT_A_BUILDING = /\b(cave|mine|crypt|catacombs?|tomb|barrow|sewers?|ratway|warrens|hall of the dead|temple of dibella sanctum|jail|dungeon|cistern|flagon|ruins?|test|holding cell)\b/i;

const order = require(path.join(DATA, 'manifest.json')).loadOrder.map((p) => path.basename(String(p.name || p.filename || p).replace(/\\/g, '/')));
const cased = new Map(order.map((f) => [f.toLowerCase(), f]));

const worlds = new Map();
const locations = new Map();
const cells = new Map();
const bases = new Map();
const refs = new Map();
const merchant = new Set();

function fieldsOf(data) {
  const out = [];
  let big = 0;
  for (let o = 0; o + 6 <= data.length;) {
    const type = data.toString('latin1', o, o + 4);
    const n = big || data.readUInt16LE(o + 4);
    o += 6;
    if (type === 'XXXX') { big = data.readUInt32LE(o); o += 4; continue; }
    out.push([type, data.subarray(o, o + n)]);
    o += n;
    big = 0;
  }
  return out;
}
const text = (b) => (b ? b.toString('utf8').replace(/\0[^]*$/, '').trim() : '');

function readPlugin(file) {
  const buf = fs.readFileSync(path.join(DATA, file));
  const localized = Boolean(buf.readUInt32LE(8) & LOCALIZED);
  const strings = localized ? loadStrings(VANILLA, file) : null;
  const head = 24 + buf.readUInt32LE(4);
  const masters = fieldsOf(buf.subarray(24, head)).filter((f) => f[0] === 'MAST').map((f) => cased.get(text(f[1]).toLowerCase()) || text(f[1]));
  const desc = (id) => (id ? `${(id & 0xffffff).toString(16)}:${masters[id >>> 24] || file}` : null);
  const name = (b) => (!b ? '' : localized ? String(strings.get(b.readUInt32LE(0)) || '').trim() : text(b));

  const walk = (start, end, world, cell) => {
    for (let o = start; o + 24 <= end;) {
      const type = buf.toString('latin1', o, o + 4);
      const size = buf.readUInt32LE(o + 4);
      if (type === 'GRUP') {
        const kind = buf.readInt32LE(o + 12);
        const label = buf.readUInt32LE(o + 8);
        walk(o + 24, o + size, kind === 1 ? desc(label) : world, kind === 6 ? desc(label) : cell);
        o += size;
        continue;
      }
      if (WANTED.has(type) || type === 'REFR') {
        const flags = buf.readUInt32LE(o + 8);
        const id = desc(buf.readUInt32LE(o + 12));
        let data = buf.subarray(o + 24, o + 24 + size);
        if (flags & COMPRESSED) data = zlib.inflateSync(data.subarray(4));
        const list = fieldsOf(data);
        const f = new Map([...list].reverse());
        if (type === 'WRLD') worlds.set(id, { location: f.has('XLCN') ? desc(f.get('XLCN').readUInt32LE(0)) : null, parent: f.has('WNAM') ? desc(f.get('WNAM').readUInt32LE(0)) : null });
        else if (type === 'LCTN') locations.set(id, { name: name(f.get('FULL')), parent: f.has('PNAM') ? desc(f.get('PNAM').readUInt32LE(0)) : null });
        else if (type === 'DOOR') bases.set(id, { door: true, auto: Boolean(f.has('FNAM') && f.get('FNAM')[0] & AUTOMATIC_DOOR), name: name(f.get('FULL')), model: text(f.get('MODL')) });
        else if (type === 'CONT') bases.set(id, { door: false, name: name(f.get('FULL')), model: text(f.get('MODL')), editorId: text(f.get('EDID')) });
        else if (type === 'FACT') { if (f.has('VENC')) merchant.add(desc(f.get('VENC').readUInt32LE(0))); }
        else if (type === 'CELL') {
          const interior = Boolean(f.has('DATA') && f.get('DATA')[0] & 1);
          cells.set(id, {
            name: name(f.get('FULL')), editorId: text(f.get('EDID')), interior, deleted: Boolean(flags & DELETED), world,
            grid: !interior && f.has('XCLC') ? `${f.get('XCLC').readInt32LE(0)},${f.get('XCLC').readInt32LE(4)}` : null,
            location: f.has('XLCN') ? desc(f.get('XLCN').readUInt32LE(0)) : null
          });
        } else if (f.has('NAME') && f.has('DATA')) {
          const xesp = f.get('XESP');
          refs.set(id, {
            cell, world, base: desc(f.get('NAME').readUInt32LE(0)), off: Boolean(flags & DELETED), disabled: Boolean(flags & DISABLED),
            parent: xesp ? desc(xesp.readUInt32LE(0)) : null, opposite: Boolean(xesp && xesp[4] & 1),
            x: f.get('DATA').readFloatLE(0), y: f.get('DATA').readFloatLE(4),
            lock: f.has('XLOC') ? f.get('XLOC')[0] : -1,
            to: f.has('XTEL') ? desc(f.get('XTEL').readUInt32LE(0)) : null
          });
        }
      }
      o += 24 + size;
    }
  };
  for (let o = head; o + 24 <= buf.length;) {
    const size = buf.readUInt32LE(o + 4);
    if (WANTED.has(buf.toString('latin1', o + 8, o + 12))) walk(o + 24, o + size, null, null);
    o += size;
  }
}
for (const file of order) readPlugin(file);

const isOff = (ref, depth = 0) => {
  if (!ref || ref.off) return true;
  if (!ref.parent || depth > 5 || !refs.has(ref.parent)) return ref.disabled;
  return isOff(refs.get(ref.parent), depth + 1) !== ref.opposite;
};

const plain = (s) => s.toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const orgIds = new Set(stones.filter((s) => ['hold', 'thanedom', 'town'].includes(s.kind)).map((s) => s.id));
/** The stone of the city or town a location is in: the nearest one named like it. */
function orgOf(location) {
  for (let id = location, n = 0; id && locations.has(id) && n < 10; id = locations.get(id).parent, n++) {
    const key = plain(locations.get(id).name);
    // "Whiterun" is both the city and its hold: only the city has a parent.
    if (orgIds.has(key) && !(locations.get(locations.get(id).parent) === undefined)) {
      const parent = locations.get(locations.get(id).parent);
      if (!/^(Skyrim|Tamriel|Cyrodiil)$/i.test(parent.name)) return key;
    }
  }
  return null;
}
const gridLocation = new Map();
for (const c of cells.values()) if (c.grid && c.location) gridLocation.set(`${c.world}|${c.grid}`, c.location);
const outside = (ref) => {
  if (!ref) return null;
  const here = cells.get(ref.cell);
  if (here && here.interior) return null;
  const at = gridLocation.get(`${ref.world}|${Math.floor(ref.x / CELL_SIZE)},${Math.floor(ref.y / CELL_SIZE)}`);
  const w = worlds.get(ref.world);
  return at || (w && w.location) || null;
};

/** Lock level (0-100, 255 needs a key) to the tier a parcel lock has; -1 for no lock. */
const tierOf = (...levels) => {
  const level = Math.max(...levels);
  return level < 0 ? -1 : Math.min(4, Math.floor(level / 25));
};

const inCell = new Map();
for (const [id, ref] of refs) {
  const base = bases.get(ref.base);
  const cell = cells.get(ref.cell);
  if (!base || !cell || !cell.interior || isOff(ref)) continue;
  if (!inCell.has(ref.cell)) inCell.set(ref.cell, []);
  inCell.get(ref.cell).push({ id, ref, base });
}

/** Skipped names, for the summary. */
const skipped = [];
const buildings = new Map();
const owner = new Map();
const candidates = [];
for (const [cellId, cell] of cells) {
  if (!cell.interior || cell.deleted || !cell.name) continue;
  const things = inCell.get(cellId) || [];
  const loads = things.filter((t) => t.base.door && t.ref.to && refs.has(t.ref.to));
  const fronts = loads.filter((t) => { const c = cells.get(refs.get(t.ref.to).cell); return !c || !c.interior; });
  if (!loads.length) continue;
  const org = orgOf(cell.location) || fronts.map((t) => orgOf(outside(refs.get(t.ref.to)))).find(Boolean) || null;
  if (!org) continue;
  if (NOT_A_BUILDING.test(cell.name)) { skipped.push(cell.name); continue; }
  candidates.push({ cellId, cell, org, things, loads, fronts });
}
// A door between two buildings belongs to the one with no way outside.
candidates.sort((a, b) => (a.fronts.length > 0) - (b.fronts.length > 0) || a.cell.name.localeCompare(b.cell.name) || a.cellId.localeCompare(b.cellId));
for (const c of candidates) {
  const key = `${c.org}|${c.cell.name.toLowerCase()}`;
  if (!buildings.has(key)) buildings.set(key, { org: c.org, name: c.cell.name, exterior: [], interior: [], containers: [] });
  const b = buildings.get(key);
  const take = (id) => { if (owner.has(id)) return false; owner.set(id, key); return true; };
  for (const t of c.things) {
    if (!t.base.door) {
      if (!merchant.has(t.id) && t.base.model && !LOOSE.test(`${t.base.name} ${t.base.editorId} ${path.basename(t.base.model.replace(/\\/g, '/'))}`) && take(t.id)) b.containers.push([t.id, tierOf(t.ref.lock)]);
      continue;
    }
    if (t.base.auto || !t.base.model) continue;
    const other = t.ref.to && refs.has(t.ref.to) ? t.ref.to : null;
    if (other && owner.has(other)) continue;
    if (!take(t.id)) continue;
    if (other) owner.set(other, key);
    // The side a visitor stands at first, then the other side of the same door.
    (c.fronts.includes(t) ? b.exterior : b.interior).push(other ? [other, t.id, tierOf(t.ref.lock, refs.get(other).lock)] : [t.id, null, tierOf(t.ref.lock)]);
  }
}
const list = [...buildings.values()].filter((b) => b.exterior.length || b.interior.length)
  .sort((a, b) => a.org.localeCompare(b.org) || a.name.localeCompare(b.name));
fs.writeFileSync(OUT, `{\n"generatedBy": "tools/places/build-building-cells.js",\n"buildings": [\n${list.map((b) => `  ${JSON.stringify(b)}`).join(',\n')}\n]\n}\n`);

const locked = (k) => list.reduce((n, b) => n + b[k].filter((d) => d[d.length - 1] >= 0).length, 0);
console.log(`locked in the plugins: ${locked('exterior')} exterior, ${locked('interior')} interior, ${locked('containers')} containers`);
const sum = (k) => list.reduce((n, b) => n + b[k].length, 0);
console.log(`${list.length} buildings: ${sum('exterior')} exterior doors, ${sum('interior')} interior doors, ${sum('containers')} containers`);
for (const org of new Set(list.map((b) => b.org))) console.log(`${org}: ${list.filter((b) => b.org === org).map((b) => `${b.name} ${b.exterior.length}/${b.interior.length}/${b.containers.length}`).join(', ')}`);
console.log(`left out: ${skipped.join(', ')}`);
