'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stoneRefsInBuffer } = require('./stone-refs');
const { buildLoadIndex } = require('./plugin-record-index');

function sub(type, data) {
  const h = Buffer.alloc(6);
  h.write(type, 0, 'latin1');
  h.writeUInt16LE(data.length, 4);
  return Buffer.concat([h, data]);
}
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };
function record(type, id, fields, flags = 0) {
  const data = Buffer.concat(fields);
  const h = Buffer.alloc(24);
  h.write(type, 0, 'latin1');
  h.writeUInt32LE(data.length, 4);
  h.writeUInt32LE(flags, 8);
  h.writeUInt32LE(id, 12);
  return Buffer.concat([h, data]);
}
function grup(children) {
  const body = Buffer.concat(children);
  const h = Buffer.alloc(24);
  h.write('GRUP', 0, 'latin1');
  h.writeUInt32LE(24 + body.length, 4);
  return Buffer.concat([h, body]);
}

test('finds references to stone activators in nested cell groups, skipping deleted ones and other bases', () => {
  const masters = ['Skyrim.esm', 'Oathbound_Holdstone.esp'];
  const tes4 = record('TES4', 0, masters.map((m) => Buffer.concat([sub('MAST', Buffer.from(`${m}\0`, 'latin1')), sub('DATA', Buffer.alloc(8))])));
  const plugin = Buffer.concat([tes4, grup([grup([grup([
    record('REFR', 0x02000a01, [sub('NAME', u32(0x01000801))]),
    record('REFR', 0x02000a02, [sub('NAME', u32(0x01000802))]),
    record('REFR', 0x02000a03, [sub('NAME', u32(0x01000801))], 0x20),
    record('REFR', 0x02000a04, [sub('NAME', u32(0x00012345))])
  ])])])]);
  const loadIndex = buildLoadIndex([
    { name: 'Skyrim.esm', light: false },
    { name: 'Oathbound_Holdstone.esp', light: true },
    { name: 'Oathbound_Morthal.esp', light: false }
  ]);
  const stoneBase = 0xfe000801;
  const refs = stoneRefsInBuffer(plugin, 'Oathbound_Morthal.esp', loadIndex, new Set([stoneBase]));
  assert.deepEqual(refs, [0x01000a01]);
});

test('repair sites: the work point base is found by editor id, and each work point brings its linked markers', () => {
  const { baseIdsByEditorIdInBuffer, linkedRefsInBuffer } = require('./stone-refs');
  const masters = ['Skyrim.esm'];
  const tes4 = record('TES4', 0, masters.map((m) => Buffer.concat([sub('MAST', Buffer.from(`${m}\0`, 'latin1')), sub('DATA', Buffer.alloc(8))])));
  const core = Buffer.concat([tes4, grup([
    record('ACTI', 0x01000900, [sub('EDID', Buffer.from('OBRepairSite\0', 'latin1'))]),
    record('ACTI', 0x01000901, [sub('EDID', Buffer.from('SomethingElse\0', 'latin1'))])
  ])]);
  const loadIndex = buildLoadIndex([{ name: 'Skyrim.esm', light: false }, { name: 'Oathbound_Core.esp', light: false }]);
  const bases = baseIdsByEditorIdInBuffer(core, 'Oathbound_Core.esp', loadIndex, new Set(['obrepairsite']));
  assert.deepEqual([...bases.keys()], [0x01000900]);

  const kw = 0;
  const xlkr = (ref) => sub('XLKR', Buffer.concat([u32(kw), u32(ref)]));
  const hold = Buffer.concat([record('TES4', 0, ['Skyrim.esm', 'Oathbound_Core.esp'].map((m) => Buffer.concat([sub('MAST', Buffer.from(`${m}\0`, 'latin1')), sub('DATA', Buffer.alloc(8))]))),
    grup([grup([
      record('REFR', 0x02000a01, [sub('NAME', u32(0x01000900)), xlkr(0x02000b01)]),
      record('REFR', 0x02000a02, [sub('NAME', u32(0x01000900))]),
      record('REFR', 0x02000a03, [sub('NAME', u32(0x01000901)), xlkr(0x02000b02)])
    ])])]);
  const idx2 = buildLoadIndex([{ name: 'Skyrim.esm', light: false }, { name: 'Oathbound_Core.esp', light: false }, { name: 'Oathbound_Solitude.esp', light: false }]);
  const refs = linkedRefsInBuffer(hold, 'Oathbound_Solitude.esp', idx2, new Set([0x01000900]));
  assert.deepEqual(refs, [
    { id: 0x02000a01, base: 0x01000900, links: [0x02000b01] },
    { id: 0x02000a02, base: 0x01000900, links: [] }
  ]);
});
