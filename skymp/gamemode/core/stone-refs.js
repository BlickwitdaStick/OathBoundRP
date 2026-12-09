/**
 * core/stone-refs.js — holdstones placed in the Creation Kit
 *
 * Reads the Oathbound_* plugins the server loaded and lists every placed
 * reference (REFR) whose base is one of the given stone activators, as global
 * form ids. holdstone-service records them in stone_placements at boot, so the
 * Holdstones tab of the staff panel shows them before anyone has used them.
 */

'use strict';

const fs = require('fs');
const zlib = require('zlib');
const idx = require('./plugin-record-index');

const HEADER = 24;
const DELETED = 0x20;
const COMPRESSED = 0x40000;

/**
 * @param {Buffer} buf  whole plugin
 * @param {string} selfName
 * @param {Map} loadIndex  from plugin-record-index.buildLoadIndex
 * @param {Set<number>} baseIds  global ids of the stone activators
 * @returns {number[]} global ids of the references
 */
function stoneRefsInBuffer(buf, selfName, loadIndex, baseIds) {
  const header = idx.parseHeader(buf);
  const out = [];
  const walk = (off, end) => {
    while (off + HEADER <= end) {
      const type = buf.toString('latin1', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (type === 'GRUP') { walk(off + HEADER, off + size); off += size; continue; }
      const flags = buf.readUInt32LE(off + 8);
      if (type === 'REFR' && !(flags & DELETED)) {
        let data = buf.subarray(off + HEADER, off + HEADER + size);
        try { if (flags & COMPRESSED) data = zlib.inflateSync(data.subarray(4)); } catch { data = null; }
        const name = data && idx.readFields(data).find((f) => f.type === 'NAME' && f.data.length >= 4);
        const base = name ? idx.toGlobalId(name.data.readUInt32LE(0), header.masters, selfName, loadIndex) : null;
        if (base !== null && baseIds.has(base)) {
          const id = idx.toGlobalId(buf.readUInt32LE(off + 12), header.masters, selfName, loadIndex);
          if (id !== null) out.push(id);
        }
      }
      off += HEADER + size;
    }
  };
  walk(header.headerSize, buf.length);
  return out;
}

/**
 * Every stone reference in the Oathbound plugins the server loaded.
 * @param {object} mpApi
 * @param {Set<number>} baseIds
 * @returns {Promise<number[]>}
 */
async function findStoneRefs(mpApi, baseIds) {
  return findRefsOfBase(mpApi, baseIds, (name) => /^oathbound_/i.test(name));
}

/**
 * Every reference of the given bases in the plugins the server loaded that
 * `include` accepts (all of them by default).
 * @returns {Promise<number[]>}
 */
async function findRefsOfBase(mpApi, baseIds, include = () => true) {
  const where = idx.pluginsFromServerSettings(mpApi);
  if (!where || baseIds.size === 0) return [];
  const files = [];
  for (const f of where.files) {
    if (!fs.existsSync(f.path)) continue;
    files.push({ ...f, light: await idx.readIsLight(f.path, f.name) });
  }
  const loadIndex = idx.buildLoadIndex(files);
  const out = [];
  for (const f of files) {
    if (!include(f.name)) continue;
    out.push(...stoneRefsInBuffer(await fs.promises.readFile(f.path), f.name, loadIndex, baseIds));
  }
  return [...new Set(out)];
}

module.exports = { stoneRefsInBuffer, findStoneRefs, findRefsOfBase };
