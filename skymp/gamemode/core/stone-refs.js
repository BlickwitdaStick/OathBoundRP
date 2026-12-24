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
/** "Initially Disabled" in the Creation Kit: in nobody's game, and the server does not load it. */
const DISABLED = 0x800;
const COMPRESSED = 0x40000;

/**
 * @param {Buffer} buf  whole plugin
 * @param {string} selfName
 * @param {Map} loadIndex  from plugin-record-index.buildLoadIndex
 * @param {Set<number>} baseIds  global ids of the stone activators
 * @returns {number[]} global ids of the references
 */
function stoneRefsInBuffer(buf, selfName, loadIndex, baseIds, skip = DELETED) {
  const header = idx.parseHeader(buf);
  const out = [];
  const walk = (off, end) => {
    while (off + HEADER <= end) {
      const type = buf.toString('latin1', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (type === 'GRUP') { walk(off + HEADER, off + size); off += size; continue; }
      const flags = buf.readUInt32LE(off + 8);
      if (type === 'REFR' && !(flags & skip)) {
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
  return findRefsOfBase(mpApi, baseIds, (name) => /^oathbound_/i.test(name), DELETED | DISABLED);
}

/**
 * Every reference of the given bases in the plugins the server loaded that
 * `include` accepts (all of them by default).
 * @returns {Promise<number[]>}
 */
async function findRefsOfBase(mpApi, baseIds, include = () => true, skip = DELETED) {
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
    out.push(...stoneRefsInBuffer(await fs.promises.readFile(f.path), f.name, loadIndex, baseIds, skip));
  }
  return [...new Set(out)];
}

/**
 * Global ids of the records whose editor id is one of `editorIds` (any
 * record type; a later plugin's override has the same id).
 * @param {Buffer} buf
 */
function baseIdsByEditorIdInBuffer(buf, selfName, loadIndex, editorIds) {
  const header = idx.parseHeader(buf);
  const out = new Map();
  const walk = (off, end) => {
    while (off + HEADER <= end) {
      const type = buf.toString('latin1', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (type === 'GRUP') {
        // Placed references never carry the editor ids looked for here.
        const label = buf.toString('latin1', off + 8, off + 12);
        const groupType = buf.readUInt32LE(off + 12);
        if (!(groupType === 0 && (label === 'CELL' || label === 'WRLD' || label === 'DIAL' || label === 'NAVI'))) walk(off + HEADER, off + size);
        off += size; continue;
      }
      const flags = buf.readUInt32LE(off + 8);
      if (!(flags & DELETED)) {
        let data = buf.subarray(off + HEADER, off + HEADER + size);
        try { if (flags & COMPRESSED) data = zlib.inflateSync(data.subarray(4)); } catch { data = null; }
        const edid = data && data.length > 6 && data.toString('latin1', 0, 4) === 'EDID'
          ? data.toString('latin1', 6, 6 + data.readUInt16LE(4)).replace(/\0.*$/, '') : null;
        if (edid && editorIds.has(edid.toLowerCase())) {
          const id = idx.toGlobalId(buf.readUInt32LE(off + 12), header.masters, selfName, loadIndex);
          if (id !== null) out.set(id, edid);
        }
      }
      off += HEADER + size;
    }
  };
  walk(header.headerSize, buf.length);
  return out;
}

/**
 * References of the given bases with the references they link to (the
 * Creation Kit's Linked Ref tab, XLKR: keyword + reference).
 * @returns {Array<{id:number, base:number, links:number[]}>}
 */
function linkedRefsInBuffer(buf, selfName, loadIndex, baseIds) {
  const header = idx.parseHeader(buf);
  const out = [];
  const g = (v) => idx.toGlobalId(v, header.masters, selfName, loadIndex);
  const walk = (off, end) => {
    while (off + HEADER <= end) {
      const type = buf.toString('latin1', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (type === 'GRUP') { walk(off + HEADER, off + size); off += size; continue; }
      const flags = buf.readUInt32LE(off + 8);
      if (type === 'REFR' && !(flags & DELETED)) {
        let data = buf.subarray(off + HEADER, off + HEADER + size);
        try { if (flags & COMPRESSED) data = zlib.inflateSync(data.subarray(4)); } catch { data = null; }
        const fields = data ? idx.readFields(data) : [];
        const name = fields.find((f) => f.type === 'NAME' && f.data.length >= 4);
        const base = name ? g(name.data.readUInt32LE(0)) : null;
        if (base !== null && baseIds.has(base)) {
          const id = g(buf.readUInt32LE(off + 12));
          const links = fields.filter((f) => f.type === 'XLKR' && f.data.length >= 8)
            .map((f) => g(f.data.readUInt32LE(4))).filter((v) => v !== null);
          if (id !== null) out.push({ id, base, links });
        }
      }
      off += HEADER + size;
    }
  };
  walk(header.headerSize, buf.length);
  return out;
}

/**
 * Every placed reference whose base has one of the editor ids, with its
 * linked references. The last plugin to edit a reference wins.
 * @param {object} mpApi
 * @param {string[]} editorIds
 * @returns {Promise<{bases: Map<number,string>, refs: Array<{id:number, base:number, links:number[]}>}>}
 */
async function findLinkedRefsOfEditorIds(mpApi, editorIds) {
  const where = idx.pluginsFromServerSettings(mpApi);
  const wanted = new Set(editorIds.map((e) => String(e).toLowerCase()));
  if (!where || wanted.size === 0) return { bases: new Map(), refs: [] };
  const files = [];
  for (const f of where.files) {
    if (!fs.existsSync(f.path)) continue;
    files.push({ ...f, light: await idx.readIsLight(f.path, f.name) });
  }
  const loadIndex = idx.buildLoadIndex(files);
  const bufs = [];
  const bases = new Map();
  for (const f of files) {
    const buf = await fs.promises.readFile(f.path);
    for (const [id, edid] of baseIdsByEditorIdInBuffer(buf, f.name, loadIndex, wanted)) bases.set(id, edid);
    bufs.push([f, buf]);
  }
  const byId = new Map();
  if (bases.size) {
    const baseIds = new Set(bases.keys());
    for (const [f, buf] of bufs) for (const r of linkedRefsInBuffer(buf, f.name, loadIndex, baseIds)) byId.set(r.id, r);
  }
  return { bases, refs: [...byId.values()] };
}

module.exports = { stoneRefsInBuffer, findStoneRefs, findRefsOfBase, baseIdsByEditorIdInBuffer, linkedRefsInBuffer, findLinkedRefsOfEditorIds };
