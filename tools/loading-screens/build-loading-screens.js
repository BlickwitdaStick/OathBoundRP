'use strict';
/**
 * Our loading screens are texts changed on LoadScreenCompendium's own screens,
 * so they come up as rarely as any one of its 470. This adds copies of ours to
 * the same plugin until they are about SHARE of all of them. Run again after
 * editing the plugin: the old copies are dropped and made anew.
 *
 *   node tools/loading-screens/build-loading-screens.js [plugin]
 */
const fs = require('fs');
const path = require('path');

const SHARE = 0.25;
const COPY = '_OBCopy';
// Above every id a light plugin can have: pluginGuard.js takes a copy with one
// of the mod's own ids for a record that lost its master.
const FIRST_ID = 0x10000;
const MODS = path.join(__dirname, '..', '..', 'skymp', 'client-mods');
const MOD = 'LoadScreenCompendium.esp';

function parse(buffer) {
  const headerEnd = 24 + buffer.readUInt32LE(4);
  const masters = [];
  let hedr = 0;
  for (let at = 24; at < headerEnd;) {
    const type = buffer.toString('latin1', at, at + 4);
    const size = buffer.readUInt16LE(at + 4);
    if (type === 'HEDR') hedr = at + 6;
    if (type === 'MAST') masters.push(buffer.toString('latin1', at + 6, at + 5 + size));
    at += 6 + size;
  }
  const groups = [];
  for (let at = headerEnd; at < buffer.length; at += buffer.readUInt32LE(at + 4)) {
    groups.push(buffer.subarray(at, at + buffer.readUInt32LE(at + 4)));
  }
  return { header: Buffer.from(buffer.subarray(0, headerEnd)), hedr, masters, groups };
}

function records(group) {
  const out = [];
  for (let at = 24; at < group.length; at += 24 + group.readUInt32LE(at + 4)) {
    const record = group.subarray(at, at + 24 + group.readUInt32LE(at + 4));
    if (record.readUInt32LE(8) & 0x40000) throw new Error('a compressed loading screen: save the plugin in the CK first');
    if (record.toString('latin1', 24, 28) !== 'EDID') throw new Error('a loading screen without a name');
    out.push(record);
  }
  return out;
}

const nameOf = (record) => record.toString('latin1', 30, 29 + record.readUInt16LE(28));

function build(plugin, modCount) {
  const { header, hedr, masters, groups } = parse(plugin);
  if (groups.length !== 1 || groups[0].toString('latin1', 8, 12) !== 'LSCR') throw new Error('only loading screens belong in this plugin');
  const ours = records(groups[0]).filter((record) => !nameOf(record).includes(COPY));
  const total = Math.round((SHARE * (modCount - ours.length)) / (1 - SHARE) / ours.length);
  const made = [];
  for (let n = 1; n < total; n++) {
    for (const record of ours) {
      const name = Buffer.from(`${nameOf(record)}${COPY}${n}\0`, 'latin1');
      const edid = Buffer.alloc(6);
      edid.write('EDID', 'latin1');
      edid.writeUInt16LE(name.length, 4);
      const copy = Buffer.concat([record.subarray(0, 24), edid, name, record.subarray(30 + record.readUInt16LE(28))]);
      copy.writeUInt32LE(copy.length - 24, 4);
      copy.writeUInt32LE(((masters.length << 24) | (FIRST_ID + made.length)) >>> 0, 12);
      made.push(copy);
    }
  }
  const group = Buffer.concat([groups[0].subarray(0, 24), ...ours, ...made]);
  group.writeUInt32LE(group.length, 4);
  header.writeUInt32LE(ours.length + made.length + 1, hedr + 4);
  header.writeUInt32LE(FIRST_ID + made.length, hedr + 8);
  return { plugin: Buffer.concat([header, group]), ours: ours.length, made: made.length };
}

if (require.main === module) {
  const file = process.argv[2] || path.join(MODS, 'Oathbound_LoadingScreens.esp');
  const mod = parse(fs.readFileSync(path.join(MODS, MOD))).groups.find((group) => group.toString('latin1', 8, 12) === 'LSCR');
  const result = build(fs.readFileSync(file), records(mod).length);
  fs.writeFileSync(file, result.plugin);
  console.log(`${result.ours} of ours, ${result.made} copies added`);
}

module.exports = { build };
