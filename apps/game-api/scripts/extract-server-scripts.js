#!/usr/bin/env node
/**
 * Puts the compiled Papyrus scripts of every mod in the server load order into
 * skymp/data/scripts, so levers, buttons, puzzles, shrines and the rest of the
 * scripted world run on the server the way they do in single player.
 *
 * Vanilla scripts come from "Skyrim - Misc.bsa" in skymp/data (server-settings
 * "archives"); loose files in data/scripts win over it. Mods are applied in
 * load order, BSA first and loose client-mods/Scripts last, so the file the
 * game would use is the one the server gets.
 *
 *   node apps/game-api/scripts/extract-server-scripts.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const REPO_DIR = path.join(__dirname, '..', '..', '..');
const SKYMP_DIR = path.join(REPO_DIR, 'skymp');

function lz4Block(src, out, pos) {
  let i = 0;
  while (i < src.length) {
    const token = src[i++];
    let lit = token >> 4;
    if (lit === 15) { let b; do { b = src[i++]; lit += b; } while (b === 255); }
    src.copy(out, pos, i, i + lit);
    i += lit; pos += lit;
    if (i >= src.length) break;
    const offset = src[i] | (src[i + 1] << 8);
    i += 2;
    let len = token & 15;
    if (len === 15) { let b; do { b = src[i++]; len += b; } while (b === 255); }
    len += 4;
    for (let k = 0; k < len; k++, pos++) out[pos] = out[pos - offset];
  }
  return pos;
}

function lz4Frame(buf, size) {
  if (buf.readUInt32LE(0) !== 0x184d2204) throw new Error('not an LZ4 frame');
  const flg = buf[4];
  let i = 6 + (flg & 0x08 ? 8 : 0) + (flg & 0x01 ? 4 : 0) + 1;
  const out = Buffer.alloc(size);
  let pos = 0;
  for (;;) {
    const word = buf.readUInt32LE(i); i += 4;
    if (word === 0) break;
    const n = word & 0x7fffffff;
    const block = buf.subarray(i, i + n);
    if (word & 0x80000000) { block.copy(out, pos); pos += n; } else pos = lz4Block(block, out, pos);
    i += n + (flg & 0x10 ? 4 : 0);
  }
  return out;
}

/** Every file under scripts\ (not scripts\source) in a TES4 BSA: [{ name, data }]. */
function readBsaScripts(file) {
  const fd = fs.openSync(file, 'r');
  const read = (pos, len) => { const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, pos); return b; };
  try {
    const h = read(0, 36);
    if (h.toString('latin1', 0, 4) !== 'BSA\0') return [];
    const version = h.readUInt32LE(4);
    const flags = h.readUInt32LE(12);
    const folderCount = h.readUInt32LE(16);
    const fileCount = h.readUInt32LE(20);
    const folderNamesLen = h.readUInt32LE(24);
    const fileNamesLen = h.readUInt32LE(28);
    const recSize = version === 105 ? 24 : 16;
    const recs = read(36, folderCount * recSize);
    const blockStart = 36 + folderCount * recSize;
    const blockLen = folderCount + folderNamesLen + fileCount * 16;
    const block = read(blockStart, blockLen);
    const names = read(blockStart + blockLen, fileNamesLen).toString('latin1').split('\0');

    const out = [];
    let at = 0;
    let fileIndex = 0;
    for (let f = 0; f < folderCount; f++) {
      const count = recs.readUInt32LE(f * recSize + 8);
      const nameLen = block[at];
      const folder = block.toString('latin1', at + 1, at + nameLen).toLowerCase();
      at += 1 + nameLen;
      for (let k = 0; k < count; k++, at += 16, fileIndex++) {
        if (folder !== 'scripts') continue;
        const name = names[fileIndex];
        if (!/\.pex$/i.test(name)) continue;
        let size = block.readUInt32LE(at + 8);
        let offset = block.readUInt32LE(at + 12);
        const compressed = Boolean(flags & 0x4) !== Boolean(size & 0x40000000);
        size &= 0x3fffffff;
        if (flags & 0x100) { const skip = read(offset, 1)[0] + 1; offset += skip; size -= skip; }
        let data = read(offset, size);
        if (compressed) {
          const raw = data.readUInt32LE(0);
          data = version === 105 ? lz4Frame(data.subarray(4), raw) : zlib.inflateSync(data.subarray(4));
        }
        out.push({ name, data });
      }
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

/** BSAs that load with a plugin: "<plugin>.bsa" and "<plugin> - *.bsa", in load order. */
function bsasInLoadOrder(loadOrder, bsaDir) {
  const all = fs.readdirSync(bsaDir).filter(n => /\.bsa$/i.test(n));
  const out = [];
  for (const plugin of loadOrder) {
    const base = plugin.replace(/\.(esp|esm|esl)$/i, '').toLowerCase();
    for (const n of all) {
      const stem = n.slice(0, -4).toLowerCase();
      if ((stem === base || stem.startsWith(base + ' - ')) && !out.includes(n)) out.push(n);
    }
  }
  return out;
}

function main() {
  const settings = JSON.parse(fs.readFileSync(path.join(SKYMP_DIR, 'server', 'server-settings.json'), 'utf8'));
  const clientMods = path.join(SKYMP_DIR, 'client-mods');
  const target = path.join(SKYMP_DIR, 'data', 'scripts');
  fs.mkdirSync(target, { recursive: true });

  const found = new Map();
  for (const bsa of bsasInLoadOrder(settings.loadOrder, clientMods)) {
    const scripts = readBsaScripts(path.join(clientMods, bsa));
    for (const s of scripts) found.set(s.name.toLowerCase(), { name: s.name, data: s.data, from: bsa });
    if (scripts.length) console.log(`[scripts] ${String(scripts.length).padStart(5)}  ${bsa}`);
  }
  const loose = path.join(clientMods, 'Scripts');
  let looseCount = 0;
  if (fs.existsSync(loose)) {
    for (const n of fs.readdirSync(loose)) {
      if (!/\.pex$/i.test(n)) continue;
      found.set(n.toLowerCase(), { name: n, data: fs.readFileSync(path.join(loose, n)), from: 'loose' });
      looseCount++;
    }
  }
  console.log(`[scripts] ${String(looseCount).padStart(5)}  client-mods/Scripts (loose)`);

  let written = 0;
  for (const s of found.values()) {
    const file = path.join(target, s.name);
    if (fs.existsSync(file) && fs.readFileSync(file).equals(s.data)) continue;
    fs.writeFileSync(file, s.data);
    written++;
  }
  console.log(`[scripts] ${found.size} mod scripts, ${written} written to ${target}`);
}

if (require.main === module) main();

module.exports = { readBsaScripts, bsasInLoadOrder, lz4Frame };
