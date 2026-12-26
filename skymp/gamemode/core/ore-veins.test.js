'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const veins = require('./ore-veins');

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const text = (s) => Buffer.concat([u16(s.length), Buffer.from(s, 'latin1')]);
const form = (id) => [1, Buffer.concat([u16(0), u16(0xffff), u32(id)])];
const int = (n) => [3, u32(n)];
const script = (name, props) => Buffer.concat([text(name), Buffer.from([0]), u16(Object.keys(props).length),
  ...Object.entries(props).map(([k, [type, data]]) => Buffer.concat([text(k), Buffer.from([type, 1]), data]))]);
const vmad = (...scripts) => Buffer.concat([u16(5), u16(2), u16(scripts.length), ...scripts]);

const record = (type, fields, editorId) => ({ record: { type, editorId, fields: fields.map(([t, data]) => ({ type: t, data: new Uint8Array(data) })) }, toGlobalRecordId: (id) => (0x05000000 | id) >>> 0 });

test('reads a vein past another script, with ids of the running server', () => {
  const world = {
    1: record('ACTI', [['VMAD', vmad(script('sic_orespawner', { a: form(7) }), script('MineOreScript', { Ore: form(0x10), ResourceCount: int(4), ResourceCountTotal: int(1000), mineOreToolsList: form(0x20) }))]]),
    0x05000010: record('MISC', [], 'BYOHMaterialClay'),
    0x05000020: record('FLST', [['LNAM', u32(0x30)], ['LNAM', u32(0x31)]])
  };
  const v = veins.readVein(1, (id) => world[id] || {});
  assert.deepEqual(v, { oreId: 0x05000010, gemsId: 0, key: 'clay', each: 4, total: 1000, tools: [0x05000030, 0x05000031] });
});

test('one ore at a time and three in a vein unless the plugin says otherwise', () => {
  const v = veins.veinOf(veins.parseScripts(vmad(script('mineorescript', { ore: form(5) }))));
  assert.deepEqual([v.each, v.total], [1, 3]);
});

test('other activators are not veins, and broken data does not throw', () => {
  assert.equal(veins.readVein(1, () => ({})), null);
  assert.equal(veins.readVein(1, () => record('ACTI', [])), null);
  assert.equal(veins.readVein(1, () => record('ACTI', [['VMAD', vmad(script('TrapLever', {}))]])), null);
  assert.deepEqual(veins.parseScripts(Buffer.from([5, 0, 2, 0, 9, 0, 40])), []);
});

test('ore keys from the editor ids of the game and the mods', () => {
  const keys = { OreIron: 'iron', OreMalachite: 'malachite', OreEbony: 'ebony', '12SeaSaltOre': 'salt', BYOHMaterialStoneBlock: 'stone', BYOHMaterialClay: 'clay',
    DLC2HeartStone: 'heartstone', DLC2OreStalhrim: 'stalhrim', BSKOreTin: 'tin', BSKOreCopper: 'copper', GemRuby: 'gem', BSKGemTopaz: 'gem', GemDiamond: 'diamond', DLC1ShellbugChitin: 'chitin' };
  for (const [id, key] of Object.entries(keys)) assert.equal(veins.oreKey(id), key, id);
});

test('the marker of a placed vein, with and without a keyword', () => {
  assert.equal(veins.readMarker(1, () => record('REFR', [['XLKR', Buffer.concat([u32(0), u32(0x44)])]])), 0x05000044);
  assert.equal(veins.readMarker(1, () => record('REFR', [['XLKR', u32(0x44)]])), 0x05000044);
  assert.equal(veins.readMarker(1, () => record('REFR', [])), 0);
});

test('ebony is off unless switched on', () => {
  assert.equal(veins.ebonyEnabled({}), false);
  assert.equal(veins.ebonyEnabled({ EBONY_ENABLED: 'false' }), false);
  assert.equal(veins.ebonyEnabled({ EBONY_ENABLED: 'true' }), true);
});
