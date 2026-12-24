#!/usr/bin/env node
/**
 * Takes placed NPCs out of a plugin: they start disabled and no longer follow
 * an enable parent. The game cannot disable an NPC whose parent is enabled, so
 * the client could only move those to 0,0,0, which indoors is the same room.
 *
 * Usage: node tools/places/remove-people.js <plugin.esp> <ids.json> [out.esp] [--dry]
 * ids.json: { "refs": ["<local form id, hex>", ...] }
 */
'use strict';

const fs = require('fs');
const zlib = require('zlib');

const COMPRESSED = 0x00040000;
const INITIALLY_DISABLED = 0x00000800;

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const [src, list, dst = src] = args.filter((a) => a !== '--dry');
if (!src || !list) {
  console.error('Usage: node tools/places/remove-people.js <plugin.esp> <ids.json> [out.esp] [--dry]');
  process.exit(1);
}

const buf = fs.readFileSync(src);
const wanted = new Set(JSON.parse(fs.readFileSync(list, 'utf8')).refs.map((id) => parseInt(id, 16)));
const found = new Set();
let parents = 0;
const followers = [];

function fields(data) {
  const out = [];
  let off = 0;
  let big = null;
  while (off + 6 <= data.length) {
    const type = data.toString('latin1', off, off + 4);
    const size = big === null ? data.readUInt16LE(off + 4) : big;
    big = type === 'XXXX' ? data.readUInt32LE(off + 6) : null;
    out.push({ type, raw: data.subarray(off, off + 6 + size), data: data.subarray(off + 6, off + 6 + size) });
    off += 6 + size;
  }
  return out;
}

function contentOf(off, size, flags) {
  return flags & COMPRESSED ? zlib.inflateSync(buf.subarray(off + 28, off + 24 + size)) : buf.subarray(off + 24, off + 24 + size);
}

function record(off, size, masters) {
  const whole = buf.subarray(off, off + 24 + size);
  const type = buf.toString('latin1', off, off + 4);
  if (type !== 'ACHR' && type !== 'REFR') return whole;
  const flags = buf.readUInt32LE(off + 8);
  const id = buf.readUInt32LE(off + 12);
  const list = fields(contentOf(off, size, flags));
  const parent = list.find((f) => f.type === 'XESP');
  const own = (ref) => ref >>> 24 === masters && wanted.has(ref & 0xffffff);
  if (!own(id) || type !== 'ACHR') {
    if (parent && own(parent.data.readUInt32LE(0))) followers.push(id.toString(16));
    return whole;
  }
  found.add(id & 0xffffff);
  if (parent) parents++;
  let body = Buffer.concat(list.filter((f) => f.type !== 'XESP').map((f) => f.raw));
  if (flags & COMPRESSED) {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(body.length);
    body = Buffer.concat([length, zlib.deflateSync(body)]);
  }
  const head = Buffer.from(buf.subarray(off, off + 24));
  head.writeUInt32LE(body.length, 4);
  head.writeUInt32LE((flags | INITIALLY_DISABLED) >>> 0, 8);
  return Buffer.concat([head, body]);
}

function walk(start, end, masters) {
  const out = [];
  for (let off = start; off < end;) {
    const size = buf.readUInt32LE(off + 4);
    if (buf.toString('latin1', off, off + 4) === 'GRUP') {
      const inner = walk(off + 24, off + size, masters);
      const head = Buffer.from(buf.subarray(off, off + 24));
      head.writeUInt32LE(24 + inner.length, 4);
      out.push(head, inner);
      off += size;
    } else {
      out.push(record(off, size, masters));
      off += 24 + size;
    }
  }
  return Buffer.concat(out);
}

const headerEnd = 24 + buf.readUInt32LE(4);
const masters = fields(buf.subarray(24, headerEnd)).filter((f) => f.type === 'MAST').length;
const result = Buffer.concat([buf.subarray(0, headerEnd), walk(headerEnd, buf.length, masters)]);

const missing = [...wanted].filter((id) => !found.has(id));
if (missing.length) throw new Error(`not in the plugin: ${missing.map((id) => id.toString(16)).join(' ')}`);
if (followers.length) console.log(`follow one of them as enable parent (will be hidden too): ${followers.join(' ')}`);
console.log(`${found.size} NPC(s) ${dry ? 'would start' : 'start'} disabled, ${parents} freed of their enable parent, ${buf.length} -> ${result.length} bytes`);
if (!dry) fs.writeFileSync(dst, result);
