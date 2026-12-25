'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { apply, readSettings, parse, formIds } = require('./set-moon-orbits');

/** A plugin with one master and one keyword, next free id 0x801. */
function plugin() {
  const hedr = Buffer.alloc(18);
  hedr.write('HEDR', 0, 'latin1');
  hedr.writeUInt16LE(12, 4);
  hedr.writeUInt32LE(2, 10);
  hedr.writeUInt32LE(0x801, 14);
  const mast = Buffer.from('MAST\x0b\0Skyrim.esm\0', 'latin1');
  const head = Buffer.alloc(24);
  head.write('TES4', 0, 'latin1');
  head.writeUInt32LE(hedr.length + mast.length, 4);
  const kywd = Buffer.alloc(24);
  kywd.write('KYWD', 0, 'latin1');
  kywd.writeUInt32LE(0x01000801, 12);
  const group = Buffer.alloc(24);
  group.write('GRUP', 0, 'latin1');
  group.writeUInt32LE(48, 4);
  group.write('KYWD', 8, 'latin1');
  return Buffer.concat([head, hedr, mast, group, kywd]);
}

test('adds both settings with free ids and leaves the rest alone', () => {
  const before = plugin();
  const after = apply(before);
  const got = readSettings(after);
  assert.equal(got.fSecundaSpeed.value, 0.25);
  assert.equal(got.fSecundaZOffset.value, 10);
  const p = parse(after);
  assert.deepEqual(p.groups.map((g) => g.type), ['GMST', 'KYWD']);
  assert.deepEqual([...formIds(after, p.end, after.length)], [0x01000802, 0x01000803, 0x01000801]);
  assert.equal(after.readUInt32LE(p.hedr + 4), 5);
  assert.equal(after.readUInt32LE(p.hedr + 8), 0x804);
  assert.ok(after.subarray(p.groups[1].start).equals(before.subarray(parse(before).end)));
});

test('a second run changes nothing', () => {
  const once = apply(plugin());
  assert.ok(apply(once).equals(once));
});
