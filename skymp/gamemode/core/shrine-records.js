/**
 * core/shrine-records.js — shrines and the blessing each one gives
 *
 * A shrine is an activator whose script has a `TempleBlessing` spell property
 * (vanilla TempleBlessingScript, Dragonborn's DLC2TempleShrineScript, and
 * Pilgrim's replacements of both). SkyMP runs that script on the server,
 * where Spell.Cast does not exist and `akActionRef == PlayerRef` is never
 * true, so praying did nothing. This reads the shrine activators and their
 * script properties from the plugins the server loaded; shrine-service.js
 * hands the blessing to the player's own game to cast.
 *
 * Last plugin wins, like the game: an override without the script drops the
 * shrine, an override with other properties replaces it.
 */

'use strict';

const fs = require('fs');
const idx = require('./plugin-record-index');

const HEADER = 24;
const DELETED = 0x20;

/** Object properties read from a shrine script (lower case). */
const WANTED = new Map([
  ['templeblessing', 'spell'],
  ['blessingmessage', 'message'],
  ['altarremovemsg', 'altarMessage']
]);

/**
 * Scripts of a VMAD field with their object properties (raw plugin FormIDs).
 * @param {Buffer} d
 * @returns {{name: string, props: Map<string, number>}[]}
 */
function readVmad(d) {
  const version = d.readInt16LE(0);
  const objFormat = d.readInt16LE(2);
  let q = 4;
  const wstr = () => { const n = d.readUInt16LE(q); const s = d.toString('latin1', q + 2, q + 2 + n); q += 2 + n; return s; };
  const obj = () => { const v = d.readUInt32LE(objFormat === 2 ? q + 4 : q); q += 8; return v; };
  const scripts = [];
  const count = d.readUInt16LE(q); q += 2;
  for (let s = 0; s < count; s++) {
    const name = wstr();
    if (version >= 4) q += 1;
    const props = new Map();
    const n = d.readUInt16LE(q); q += 2;
    for (let k = 0; k < n; k++) {
      const pname = wstr();
      const type = d.readUInt8(q); q += 1;
      if (version >= 4) q += 1;
      switch (type) {
        case 1: props.set(pname.toLowerCase(), obj()); break;
        case 2: wstr(); break;
        case 3: case 4: q += 4; break;
        case 5: q += 1; break;
        case 11: { const c = d.readUInt32LE(q); q += 4 + 8 * c; break; }
        case 12: { const c = d.readUInt32LE(q); q += 4; for (let i = 0; i < c; i++) wstr(); break; }
        case 13: case 14: { const c = d.readUInt32LE(q); q += 4 + 4 * c; break; }
        case 15: { const c = d.readUInt32LE(q); q += 4 + c; break; }
        default: throw new Error(`script property type ${type}`);
      }
    }
    scripts.push({ name, props });
  }
  return scripts;
}

/**
 * Shrine info of one ACTI record body, or null when it is not a shrine.
 * @returns {{script: string, spell: number, message?: number, altarMessage?: number}|null} raw FormIDs
 */
function shrineOfRecord(data) {
  const vmad = idx.readFields(data).find((f) => f.type === 'VMAD');
  if (!vmad) return null;
  let scripts;
  try { scripts = readVmad(vmad.data); } catch { return null; }
  for (const s of scripts) {
    if (!s.props.get('templeblessing')) continue;
    const out = { script: s.name };
    for (const [prop, key] of WANTED) if (s.props.get(prop)) out[key] = s.props.get(prop);
    return out;
  }
  return null;
}

/**
 * Applies the ACTI records of one plugin (whole buffer or the ACTI group) to `out`.
 * @param {Buffer} group  a top-level GRUP
 * @param {{masters: string[]}} header
 * @param {Map<number, object>} out  global activator id -> shrine, null when dropped
 */
function collectGroup(group, header, selfName, loadIndex, out) {
  const g = (raw) => (raw ? idx.toGlobalId(raw, header.masters, selfName, loadIndex) : null);
  let off = HEADER;
  while (off + HEADER <= group.length) {
    const type = group.toString('latin1', off, off + 4);
    const size = group.readUInt32LE(off + 4);
    if (type === 'GRUP') { collectGroup(group.subarray(off, off + size), header, selfName, loadIndex, out); off += size; continue; }
    const flags = group.readUInt32LE(off + 8);
    const id = g(group.readUInt32LE(off + 12));
    let data = group.subarray(off + HEADER, off + HEADER + size);
    off += HEADER + size;
    if (type !== 'ACTI' || id === null) continue;
    if (flags & DELETED) { if (out.has(id)) out.set(id, null); continue; }
    if (flags & 0x40000) {
      try { data = require('zlib').inflateSync(data.subarray(4)); } catch { continue; }
    }
    const raw = shrineOfRecord(data);
    if (!raw) { if (out.has(id)) out.set(id, null); continue; }
    const shrine = { script: raw.script, plugin: selfName, spell: g(raw.spell) };
    if (raw.message) shrine.message = g(raw.message);
    if (raw.altarMessage) shrine.altarMessage = g(raw.altarMessage);
    if (shrine.spell !== null) out.set(id, shrine);
  }
}

/** Test helper: a whole plugin buffer. */
function shrinesInBuffer(buf, selfName, loadIndex, out = new Map()) {
  const header = idx.parseHeader(buf);
  let off = header.headerSize;
  while (off + HEADER <= buf.length) {
    const size = buf.readUInt32LE(off + 4);
    if (buf.toString('latin1', off + 8, off + 12) === 'ACTI') collectGroup(buf.subarray(off, off + size), header, selfName, loadIndex, out);
    off += size;
  }
  return out;
}

async function shrinesInFile(filePath, selfName, loadIndex, out) {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const { size: fileSize } = await fh.stat();
    const head = Buffer.alloc(HEADER);
    await fh.read(head, 0, HEADER, 0);
    const tes4 = Buffer.alloc(HEADER + head.readUInt32LE(4));
    await fh.read(tes4, 0, tes4.length, 0);
    const header = idx.parseHeader(tes4);
    let off = header.headerSize;
    const gh = Buffer.alloc(HEADER);
    while (off + HEADER <= fileSize) {
      await fh.read(gh, 0, HEADER, off);
      if (gh.toString('latin1', 0, 4) !== 'GRUP') break;
      const size = gh.readUInt32LE(4);
      if (size < HEADER) break;
      if (gh.toString('latin1', 8, 12) === 'ACTI') {
        const group = Buffer.alloc(size);
        await fh.read(group, 0, size, off);
        collectGroup(group, header, selfName, loadIndex, out);
      }
      off += size;
    }
  } finally {
    await fh.close();
  }
}

/**
 * FormDesc of a global id, the way the server writes `baseDesc`
 * ("13a2d:Skyrim.esm"; light plugins keep the low 12 bits).
 */
function descOf(globalId, files) {
  const top = globalId >>> 24;
  let full = 0;
  let light = 0;
  for (const f of files) {
    if (f.light) {
      if (top === 0xfe && ((globalId >>> 12) & 0xfff) === light) return `${(globalId & 0xfff).toString(16)}:${f.name}`;
      light++;
    } else {
      if (top === full) return `${(globalId & 0xffffff).toString(16)}:${f.name}`;
      full++;
    }
  }
  return null;
}

/**
 * Every shrine activator in the loaded plugins.
 * @returns {Promise<Map<string, {script, plugin, spell, message?, altarMessage?}>>} lower-case base FormDesc -> shrine
 */
async function findShrines(mpApi, log = () => {}) {
  const where = idx.pluginsFromServerSettings(mpApi);
  const result = new Map();
  if (!where) return result;
  const files = [];
  for (const f of where.files) {
    if (!fs.existsSync(f.path)) continue;
    files.push({ ...f, light: await idx.readIsLight(f.path, f.name) });
  }
  const loadIndex = idx.buildLoadIndex(files);
  const byId = new Map();
  for (const f of files) {
    try { await shrinesInFile(f.path, f.name, loadIndex, byId); } catch (err) { log(`[shrines] could not read ${f.name}: ${err.message}`); }
  }
  for (const [id, shrine] of byId) {
    if (!shrine) continue;
    const desc = descOf(id, files);
    if (desc) result.set(desc.toLowerCase(), shrine);
  }
  return result;
}

module.exports = { readVmad, shrineOfRecord, shrinesInBuffer, descOf, findShrines };
