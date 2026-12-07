'use strict';

/**
 * Keeps the flat paper world map working.
 *
 * Flat World Map Framework (FWMF) moves the world map camera and the map
 * offset in the Tamriel worldspace record (WRLD 0x3C: MNAM and ONAM). Any
 * plugin that loads after it and overrides that record carries the vanilla
 * values, and the map turns into a flat purple screen (the camera looks at
 * nothing). Legionary - Artifact Distribution and Triumvirate both did.
 *
 * Before the manifest is built, every client-mods plugin that loads after the
 * FWMF plugin gets FWMF's MNAM and ONAM copied into its own Tamriel record.
 * Same sizes, so it is an in-place byte patch. Plugins loading before FWMF
 * are left alone: FWMF wins over them anyway.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const TAMRIEL = 0x3c;
const FIELDS = ['MNAM', 'ONAM'];

/** Fields of the Tamriel WRLD record: { compressed, fields: { TYPE: { at, len } } } or null. */
function tamrielRecord(buf) {
  let found = null;
  (function walk(off, end) {
    while (off < end && !found) {
      const type = buf.toString('latin1', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (type === 'GRUP') {
        const label = buf.toString('latin1', off + 8, off + 12);
        const groupType = buf.readUInt32LE(off + 12);
        // Top-level groups other than WRLD hold no worldspace; inside WRLD,
        // only the records themselves matter, not their cell children.
        if (groupType === 0 && label === 'WRLD') walk(off + 24, off + size);
        off += size;
        continue;
      }
      const flags = buf.readUInt32LE(off + 8);
      const id = buf.readUInt32LE(off + 12);
      if (type === 'WRLD' && id === TAMRIEL) {
        if (flags & 0x40000) { found = { compressed: true, fields: {} }; return; }
        const fields = {};
        let p = off + 24;
        const stop = p + size;
        while (p < stop) {
          const ft = buf.toString('latin1', p, p + 4);
          const len = buf.readUInt16LE(p + 4);
          fields[ft] = { at: p + 6, len };
          p += 6 + len;
        }
        found = { compressed: false, fields };
        return;
      }
      off += 24 + size;
    }
  })(0, buf.length);
  return found;
}

/** MNAM/ONAM bytes of a plugin's Tamriel record, or null. */
function mapFields(buf) {
  const rec = tamrielRecord(buf);
  if (!rec || rec.compressed) return null;
  const out = {};
  for (const f of FIELDS) {
    const field = rec.fields[f];
    if (!field) return null;
    out[f] = buf.subarray(field.at, field.at + field.len);
  }
  return out;
}

/**
 * @param {{clientModsDir:string, loadOrder:string[], check?:boolean, log?:(s:string)=>void}} opts
 * @returns {{source:string|null, patched:string[], skipped:string[]}}
 */
function guardWorldMap({ clientModsDir, loadOrder = [], check = false, log = () => {} }) {
  const result = { source: null, patched: [], skipped: [] };
  const plugins = fs.readdirSync(clientModsDir).filter((n) => /\.(esp|esm|esl)$/i.test(n));
  const source = plugins.find((n) => /^FWMF\b/i.test(n) && mapFields(fs.readFileSync(path.join(clientModsDir, n))));
  if (!source) return result;
  result.source = source;
  const want = mapFields(fs.readFileSync(path.join(clientModsDir, source)));

  // Plugins the last manifest put after FWMF, and new ones (they go last).
  const lower = loadOrder.map((n) => n.toLowerCase());
  const at = lower.indexOf(source.toLowerCase());
  const after = plugins.filter((n) => {
    if (n === source) return false;
    const i = lower.indexOf(n.toLowerCase());
    return i === -1 || (at !== -1 && i > at);
  });

  for (const name of after) {
    const file = path.join(clientModsDir, name);
    const buf = fs.readFileSync(file);
    const rec = tamrielRecord(buf);
    if (!rec) continue;
    if (rec.compressed) {
      result.skipped.push(name);
      log(`[map-guard] ${name} overrides the Tamriel worldspace in a compressed record; check the world map in game`);
      continue;
    }
    let changed = false;
    for (const f of FIELDS) {
      const field = rec.fields[f];
      if (!field || field.len !== want[f].length) continue;
      if (!buf.subarray(field.at, field.at + field.len).equals(want[f])) {
        want[f].copy(buf, field.at);
        changed = true;
      }
    }
    if (!changed) continue;
    result.patched.push(name);
    if (check) {
      log(`[map-guard] ${name} would get ${source}'s world map camera`);
    } else {
      fs.writeFileSync(file, buf);
      log(`[map-guard] ${name}: world map camera set to ${source}'s (it loads after it)`);
    }
  }
  return result;
}

module.exports = { guardWorldMap, mapFields, tamrielRecord };
