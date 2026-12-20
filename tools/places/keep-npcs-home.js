#!/usr/bin/env node
/**
 * Patches a plugin's AI packages so its NPCs stay near where they are placed.
 *
 * A package that sends an NPC into another cell (a class across the college,
 * supper at the inn, prayers at the temple) walks it through a load door. In
 * SkyMP the door drops it on the door's marker in a cell nobody has loaded,
 * so every NPC with that schedule piles up on the same spot.
 *
 * Every package location (PLDT) of the plugin that points at a cell, or at a
 * reference, somewhere other than where one of its placed users lives
 * becomes "near editor location" (radius at least 512). The file keeps its
 * size; only those bytes change.
 *
 * Usage: node tools/places/keep-npcs-home.js <plugin.esp> [out.esp] [--dry]
 * Without out.esp the plugin is patched in place.
 */
'use strict';

const fs = require('fs');
const zlib = require('zlib');

const FLAG_COMPRESSED = 0x00040000;
const NEAR_REFERENCE = 0;
const IN_CELL = 1;
const NEAR_EDITOR_LOCATION = 3;
const MIN_RADIUS = 512;

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const [src, dst = src] = args.filter((a) => a !== '--dry');
if (!src) {
  console.error('Usage: node tools/places/keep-npcs-home.js <plugin.esp> [out.esp] [--dry]');
  process.exit(1);
}

const buf = Buffer.from(fs.readFileSync(src));

function eachField(b, start, size, cb) {
  let off = start;
  const end = start + size;
  let big = null;
  while (off + 6 <= end) {
    const type = b.toString('latin1', off, off + 4);
    let len = b.readUInt16LE(off + 4);
    const data = off + 6;
    if (type === 'XXXX') { big = b.readUInt32LE(data); off = data + len; continue; }
    if (big !== null) { len = big; big = null; }
    cb(type, data, len, b);
    off = data + len;
  }
}

function fieldsOf(off, size, flags, cb) {
  if (flags & FLAG_COMPRESSED) {
    const data = zlib.inflateSync(buf.subarray(off + 28, off + 24 + size));
    eachField(data, 0, data.length, cb);
  } else {
    eachField(buf, off + 24, size, cb);
  }
}

const placeOfRef = new Map();
const placeOfCell = new Map();
const packagesOfNpc = new Map();
const placedActors = [];
const locations = new Map();

function walk(start, end, ctx) {
  let off = start;
  while (off < end) {
    const type = buf.toString('latin1', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (type === 'GRUP') {
      const label = buf.readUInt32LE(off + 8);
      const groupType = buf.readUInt32LE(off + 12);
      const inner = { ...ctx };
      if (groupType === 1) inner.world = label;
      if (groupType >= 6 && groupType <= 10 && groupType !== 7) inner.cell = label;
      walk(off + 24, off + size, inner);
      off += size;
      continue;
    }
    const flags = buf.readUInt32LE(off + 8);
    const id = buf.readUInt32LE(off + 12);
    // Exterior cells of one worldspace are one place: walking there needs no door.
    const place = ctx.world ? `world ${ctx.world.toString(16)}` : `cell ${(ctx.cell >>> 0).toString(16)}`;
    if (type === 'CELL') placeOfCell.set(id, ctx.world ? place : `cell ${id.toString(16)}`);
    if (type === 'REFR' || type === 'ACHR') placeOfRef.set(id, place);
    if (type === 'ACHR') {
      fieldsOf(off, size, flags, (t, d, _len, b) => {
        if (t === 'NAME') placedActors.push({ base: b.readUInt32LE(d), place });
      });
    }
    if (type === 'NPC_') {
      const list = [];
      fieldsOf(off, size, flags, (t, d, _len, b) => { if (t === 'PKID') list.push(b.readUInt32LE(d)); });
      packagesOfNpc.set(id, list);
    }
    if (type === 'PACK') {
      if (flags & FLAG_COMPRESSED) throw new Error(`PACK ${id.toString(16)} is compressed`);
      const list = [];
      eachField(buf, off + 24, size, (t, d, len) => {
        if (t === 'PLDT') list.push({ off: d, len, kind: buf.readInt32LE(d), target: buf.readUInt32LE(d + 4) });
      });
      locations.set(id, list);
    }
    off += 24 + size;
  }
}

walk(0, buf.length, {});

const usersOf = new Map();
for (const actor of placedActors) {
  for (const pack of packagesOfNpc.get(actor.base) || []) {
    if (!usersOf.has(pack)) usersOf.set(pack, []);
    usersOf.get(pack).push(actor);
  }
}

let patched = 0;
for (const [pack, list] of locations) {
  const users = usersOf.get(pack) || [];
  if (!users.length) continue;
  for (const loc of list) {
    let target = null;
    if (loc.kind === IN_CELL) target = placeOfCell.get(loc.target) || null;
    else if (loc.kind === NEAR_REFERENCE) target = placeOfRef.get(loc.target) || null;
    if (!target) continue;
    const away = users.filter((u) => u.place !== target).length;
    if (!away) continue;
    console.log(`${pack.toString(16)}: ${target}, ${away} of ${users.length} placed users live elsewhere`);
    buf.writeInt32LE(NEAR_EDITOR_LOCATION, loc.off);
    buf.writeUInt32LE(0, loc.off + 4);
    if (loc.len >= 12 && buf.readInt32LE(loc.off + 8) < MIN_RADIUS) buf.writeInt32LE(MIN_RADIUS, loc.off + 8);
    patched++;
  }
}

console.log(`${patched} package location(s) ${dry ? 'would be' : ''} kept home`.replace('  ', ' '));
if (!dry && patched) fs.writeFileSync(dst, buf);
