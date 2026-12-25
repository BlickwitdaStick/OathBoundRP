'use strict';

/**
 * Puts the game's Daedric letters into the fonts its menus use, so an item
 * name can be written in Daedric (gamemode/spell-tomes-service.js).
 *
 * Menus draw names in the Futura fonts. The letters A-Z of the Daedric font are
 * copied into them at U+E041-U+E05A, codes nothing else uses.
 *
 *   node tools/magic/build-daedric-font.js <fonts_en.swf of the game> [out]
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const FIRST = 0xe000;
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => c.charCodeAt(0));
const FONT = 75;
const ZONES = 73;

function readSwf(file) {
  let b = fs.readFileSync(file);
  if (b.toString('latin1', 0, 3) === 'CWS') b = Buffer.concat([b.subarray(0, 8), zlib.inflateSync(b.subarray(8))]);
  let p = 8 + Math.ceil((5 + (b[8] >> 3) * 4) / 8) + 4;
  const head = b.subarray(0, p);
  const tags = [];
  while (p < b.length) {
    const h = b.readUInt16LE(p); p += 2;
    let len = h & 63;
    if (len === 63) { len = b.readUInt32LE(p); p += 4; }
    tags.push({ type: h >> 6, body: b.subarray(p, p + len) });
    p += len;
    if (!(h >> 6)) break;
  }
  return { head, tags };
}

function writeSwf({ head, tags }) {
  const parts = [head.subarray(8)];
  for (const { type, body } of tags) {
    const h = Buffer.alloc(body.length < 63 ? 2 : 6);
    h.writeUInt16LE((type << 6) | Math.min(63, body.length));
    if (body.length >= 63) h.writeUInt32LE(body.length, 2);
    parts.push(h, body);
  }
  const rest = Buffer.concat(parts);
  const start = Buffer.from(head.subarray(0, 8));
  start.write('CWS', 'latin1');
  start.writeUInt32LE(rest.length + 8, 4);
  return Buffer.concat([start, zlib.deflateSync(rest, { level: 9 })]);
}

/** DefineFont3 with wide codes and layout, which every font here is. */
function readFont(b) {
  const flags = b[2];
  if ((flags & 0x84) !== 0x84) throw new Error('font without layout or wide codes');
  const wide = flags & 8;
  const size = wide ? 4 : 2;
  const at = (o) => (wide ? b.readUInt32LE(o) : b.readUInt16LE(o));
  let p = 5 + b[4];
  const n = b.readUInt16LE(p); p += 2;
  const table = p;
  const shapes = [];
  for (let i = 0; i < n; i++) shapes.push(b.subarray(table + at(table + i * size), table + at(table + (i + 1) * size)));
  p = table + at(table + n * size);
  const codes = [];
  for (let i = 0; i < n; i++, p += 2) codes.push(b.readUInt16LE(p));
  const metrics = b.subarray(p, p + 6); p += 6;
  const advances = [];
  for (let i = 0; i < n; i++, p += 2) advances.push(b.readInt16LE(p));
  const bounds = [];
  for (let i = 0; i < n; i++) {
    const len = Math.ceil((5 + (b[p] >> 3) * 4) / 8);
    bounds.push(b.subarray(p, p + len)); p += len;
  }
  return { id: b.readUInt16LE(0), name: b.toString('latin1', 5, 5 + b[4]).replace(/\0/g, ''), start: b.subarray(0, 5 + b[4]), shapes, codes, metrics, advances, bounds, kerning: b.subarray(p) };
}

function writeFont(f) {
  const n = f.shapes.length;
  const total = f.shapes.reduce((s, x) => s + x.length, (n + 1) * 4);
  const table = Buffer.alloc((n + 1) * 4);
  let o = (n + 1) * 4;
  f.shapes.forEach((s, i) => { table.writeUInt32LE(o, i * 4); o += s.length; });
  table.writeUInt32LE(total, n * 4);
  const start = Buffer.from(f.start);
  start[2] |= 8;
  const u16 = (list, signed) => { const b = Buffer.alloc(list.length * 2); list.forEach((v, i) => (signed ? b.writeInt16LE(v, i * 2) : b.writeUInt16LE(v, i * 2))); return b; };
  return Buffer.concat([start, u16([n]), table, ...f.shapes, u16(f.codes), f.metrics, u16(f.advances, true), ...f.bounds, f.kerning]);
}

function build(swf) {
  const fonts = swf.tags.filter((t) => t.type === FONT).map((t) => ({ tag: t, font: readFont(t.body) }));
  const daedric = fonts.find((f) => f.font.name.trim() === 'Daedric');
  if (!daedric) throw new Error('no Daedric font in this file');
  const letters = LETTERS.map((code) => {
    const i = daedric.font.codes.indexOf(code);
    if (i < 0) throw new Error(`no Daedric ${String.fromCharCode(code)}`);
    return { code: FIRST + code, i };
  });
  const done = [];
  for (const { tag, font } of fonts) {
    if (!/^Futura/.test(font.name)) continue;
    if (Math.max(...font.codes) >= FIRST) throw new Error(`${font.name} already uses these codes`);
    for (const { code, i } of letters) {
      font.codes.push(code);
      font.shapes.push(daedric.font.shapes[i]);
      font.advances.push(daedric.font.advances[i]);
      font.bounds.push(daedric.font.bounds[i]);
    }
    tag.body = writeFont(font);
    // One record per letter: two empty zones, no mask.
    const zones = swf.tags.find((t) => t.type === ZONES && t.body.readUInt16LE(0) === font.id);
    if (zones) zones.body = Buffer.concat([zones.body, ...letters.map(() => Buffer.from([2, 0, 0, 0, 0, 0, 0, 0, 0, 0]))]);
    done.push(font.name);
  }
  return done;
}

module.exports = { readSwf, writeSwf, readFont, writeFont, build, FIRST };

if (require.main === module) {
  const [src, out = path.resolve(__dirname, '../../skymp/client-mods/Interface/fonts_en.swf')] = process.argv.slice(2);
  const swf = readSwf(src);
  const done = build(swf);
  fs.writeFileSync(out, writeSwf(swf));
  console.log(`${out}: Daedric letters in ${done.join(', ')}`);
}
