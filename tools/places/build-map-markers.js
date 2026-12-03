#!/usr/bin/env node
/**
 * Builds skymp/gamemode/data/map-markers.json: every named map marker in the
 * server's masters (Skyrim.esm, the DLCs, Beyond Skyrim: Bruma), with the
 * worldspace and position the /goto command teleports to.
 *
 * A map marker is a REFR with an XMRK field; its FULL is the name the world
 * map shows. Only markers in a worldspace are kept (interiors have none).
 *
 * Usage: node tools/places/build-map-markers.js [SkyrimData]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { loadStrings } = require('../crafting/strings');

const DATA = process.argv[2] || process.env.SKYRIM_DATA || 'E:\\SkyrimRP\\Skyrim Special Edition\\Data';
const REPO = path.resolve(__dirname, '..', '..');
const OUT = path.join(REPO, 'skymp', 'gamemode', 'data', 'map-markers.json');
const SETTINGS = path.join(REPO, 'skymp', 'server', 'server-settings.json');

const PLUGINS = ['Skyrim.esm', 'Dawnguard.esm', 'Dragonborn.esm', 'BSHeartland.esm'];

const HEADER = 24;
const FLAG_COMPRESSED = 0x00040000;
const FLAG_LOCALIZED = 0x80;

function readFields(data) {
  const out = [];
  let off = 0;
  let big = null;
  while (off + 6 <= data.length) {
    const type = data.toString('latin1', off, off + 4);
    let size = data.readUInt16LE(off + 4);
    off += 6;
    if (type === 'XXXX') { big = data.readUInt32LE(off); off += size; continue; }
    if (big !== null) { size = big; big = null; }
    out.push({ type, data: data.subarray(off, off + size) });
    off += size;
  }
  return out;
}

const zstring = (buf) => { const end = buf.indexOf(0); return buf.toString('utf8', 0, end === -1 ? buf.length : end); };

function readMarkers(plugin) {
  const buf = fs.readFileSync(path.join(DATA, plugin));
  const localized = Boolean(buf.readUInt32LE(8) & FLAG_LOCALIZED);
  const strings = localized ? loadStrings(DATA, plugin) : new Map();
  if (localized && !strings.size) throw new Error(`${plugin}: could not read its strings`);

  const masters = readFields(buf.subarray(HEADER, HEADER + buf.readUInt32LE(4)))
    .filter((f) => f.type === 'MAST').map((f) => zstring(f.data));
  const desc = (formId) => {
    const idx = formId >>> 24;
    const file = idx < masters.length ? masters[idx] : plugin;
    return `${(formId & 0xffffff).toString(16)}:${file}`;
  };

  const markers = [];
  const walk = (start, end, world) => {
    let off = start;
    while (off + HEADER <= end) {
      const type = buf.toString('latin1', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (type === 'GRUP') {
        const groupType = buf.readInt32LE(off + 12);
        const label = buf.readUInt32LE(off + 8);
        walk(off + HEADER, off + size, groupType === 1 ? label : world);
        off += size;
        continue;
      }
      if (type === 'REFR' && world) {
        const flags = buf.readUInt32LE(off + 8);
        let data = buf.subarray(off + HEADER, off + HEADER + size);
        if (flags & FLAG_COMPRESSED) data = zlib.inflateSync(data.subarray(4));
        const fields = readFields(data);
        const at = fields.findIndex((f) => f.type === 'XMRK');
        if (at !== -1) {
          const full = fields.slice(at).find((f) => f.type === 'FULL');
          const pos = fields.find((f) => f.type === 'DATA');
          const name = full ? (localized ? strings.get(full.data.readUInt32LE(0)) || '' : zstring(full.data)).trim() : '';
          if (name && pos && pos.data.length >= 24) {
            markers.push({
              name,
              world: desc(world),
              pos: [0, 4, 8].map((o) => Math.round(pos.data.readFloatLE(o))),
              angleZ: Math.round((pos.data.readFloatLE(20) * 180 / Math.PI + 360) % 360)
            });
          }
        }
      }
      off += HEADER + size;
    }
  };

  let off = HEADER + buf.readUInt32LE(4);
  while (off + HEADER <= buf.length) {
    const size = buf.readUInt32LE(off + 4);
    if (buf.toString('latin1', off + 8, off + 12) === 'WRLD') walk(off + HEADER, off + size, 0);
    off += size;
  }
  return markers;
}

function build() {
  const loadOrder = new Set(JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).loadOrder.map((f) => path.basename(f).toLowerCase()));
  const byKey = new Map();
  for (const plugin of PLUGINS) {
    if (!loadOrder.has(plugin.toLowerCase())) { console.log(`skip ${plugin}: not in the server load order`); continue; }
    const found = readMarkers(plugin);
    console.log(`${plugin}: ${found.length} named map markers`);
    for (const m of found) {
      const key = m.name.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, m); // first plugin wins; later ones only add
    }
  }
  const markers = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
  const out = { source: `${PLUGINS.join(', ')}, built by tools/places/build-map-markers.js`, markers };
  fs.writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);
  console.log(`wrote ${markers.length} places to ${path.relative(REPO, OUT)}`);
}

build();
