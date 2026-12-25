/**
 * Puts the moon game settings into Oathbound_Core.esp.
 *
 * The game turns each moon by speed * 60 degrees per game hour. Masser's 0.25
 * is one turn a day, so it is up every night. Secunda's stock 0.30 gains 72
 * degrees a day, so most nights it was under the horizon, on other nights for
 * each player. At 0.25 it is up with Masser every night, for everyone. The
 * offset tilts its path: 10 keeps it 25 degrees from Masser (the stock 50
 * leaves 15, and the two discs take up 14.4).
 *
 *   node tools/mods/set-moon-orbits.js           check the copies
 *   node tools/mods/set-moon-orbits.js --write   back up, then write them
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const PLUGIN = 'Oathbound_Core.esp';
const DIRS = [
  path.join(REPO, 'skymp', 'client-mods'),
  path.join(REPO, 'skymp', 'data'),
  process.env.SKYRIM_DATA || 'E:/SkyrimRP/Oathbound RP/Data'
];
const BACKUPS = process.env.PLUGIN_BACKUPS || path.resolve(REPO, '..', 'plugin-backups');
const SETTINGS = [['fSecundaSpeed', 0.25], ['fSecundaZOffset', 10]];
const HEADER = 24;

function field(type, data) {
  const head = Buffer.alloc(6);
  head.write(type, 0, 'latin1');
  head.writeUInt16LE(data.length, 4);
  return Buffer.concat([head, data]);
}

function float(value) {
  const b = Buffer.alloc(4);
  b.writeFloatLE(value);
  return b;
}

/** Header facts and the top-level groups. */
function parse(buf) {
  if (buf.toString('latin1', 0, 4) !== 'TES4') throw new Error('not a plugin');
  const end = HEADER + buf.readUInt32LE(4);
  let hedr = -1;
  let masters = 0;
  for (let p = HEADER; p < end; p += 6 + buf.readUInt16LE(p + 4)) {
    const type = buf.toString('latin1', p, p + 4);
    if (type === 'HEDR') hedr = p + 6;
    if (type === 'MAST') masters++;
  }
  const groups = [];
  for (let p = end; p < buf.length; p += buf.readUInt32LE(p + 4)) {
    groups.push({ type: buf.toString('latin1', p + 8, p + 12), start: p, end: p + buf.readUInt32LE(p + 4) });
  }
  return { end, hedr, masters, groups };
}

/** Every record's form id. */
function formIds(buf, from, to, out = new Set()) {
  for (let p = from; p < to;) {
    const size = buf.readUInt32LE(p + 4);
    if (buf.toString('latin1', p, p + 4) === 'GRUP') { formIds(buf, p + HEADER, p + size, out); p += size; continue; }
    out.add(buf.readUInt32LE(p + 12));
    p += HEADER + size;
  }
  return out;
}

/** The float game settings in the plugin, by editor id. */
function readSettings(buf) {
  const found = {};
  const group = parse(buf).groups.find((g) => g.type === 'GMST');
  if (!group) return found;
  for (let p = group.start + HEADER; p < group.end; p += HEADER + buf.readUInt32LE(p + 4)) {
    let name = '';
    for (let f = p + HEADER, e = f + buf.readUInt32LE(p + 4); f < e; f += 6 + buf.readUInt16LE(f + 4)) {
      const type = buf.toString('latin1', f, f + 4);
      if (type === 'EDID') name = buf.toString('latin1', f + 6, f + 5 + buf.readUInt16LE(f + 4));
      if (type === 'DATA' && name.startsWith('f')) found[name] = { value: buf.readFloatLE(f + 6), at: f + 6 };
    }
  }
  return found;
}

function apply(input) {
  const buf = Buffer.from(input);
  const have = readSettings(buf);
  const missing = [];
  for (const [name, value] of SETTINGS) {
    if (have[name]) buf.writeFloatLE(value, have[name].at);
    else missing.push([name, value]);
  }
  if (!missing.length) return buf;

  const { end, hedr, masters, groups } = parse(buf);
  const used = formIds(buf, end, buf.length);
  let next = buf.readUInt32LE(hedr + 8);
  const records = missing.map(([name, value]) => {
    while (used.has(((masters << 24) | next) >>> 0)) next++;
    const data = Buffer.concat([field('EDID', Buffer.from(`${name}\0`, 'latin1')), field('DATA', float(value))]);
    const head = Buffer.alloc(HEADER);
    head.write('GMST', 0, 'latin1');
    head.writeUInt32LE(data.length, 4);
    head.writeUInt32LE(((masters << 24) | next++) >>> 0, 12);
    head.writeUInt16LE(44, 20);
    return Buffer.concat([head, data]);
  });
  const added = Buffer.concat(records);
  const old = groups.find((g) => g.type === 'GMST');
  buf.writeUInt32LE(buf.readUInt32LE(hedr + 4) + records.length + (old ? 0 : 1), hedr + 4);
  buf.writeUInt32LE(next, hedr + 8);
  if (old) {
    buf.writeUInt32LE(old.end - old.start + added.length, old.start + 4);
    return Buffer.concat([buf.subarray(0, old.end), added, buf.subarray(old.end)]);
  }
  const head = Buffer.alloc(HEADER);
  head.write('GRUP', 0, 'latin1');
  head.writeUInt32LE(HEADER + added.length, 4);
  head.write('GMST', 8, 'latin1');
  return Buffer.concat([buf.subarray(0, end), head, added, buf.subarray(end)]);
}

function main() {
  const write = process.argv.includes('--write');
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  for (const [i, dir] of DIRS.entries()) {
    const file = path.join(dir, PLUGIN);
    const before = fs.readFileSync(file);
    const after = apply(before);
    if (write && !after.equals(before)) {
      const backup = path.join(BACKUPS, `moons-${stamp}`, String(i + 1));
      fs.mkdirSync(backup, { recursive: true });
      fs.copyFileSync(file, path.join(backup, PLUGIN));
      fs.writeFileSync(file, after);
    }
    const now = readSettings(fs.readFileSync(file));
    console.log(file, SETTINGS.map(([name]) => `${name}=${now[name] ? now[name].value : 'stock'}`).join(' '));
  }
}

if (require.main === module) main();
module.exports = { apply, readSettings, parse, formIds, SETTINGS };
