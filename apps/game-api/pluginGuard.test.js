'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkPlugin, guardPlugins, parseHeader, listRecords, restoreKeywords } = require('./pluginGuard');

function sub(type, data) {
  const h = Buffer.alloc(6);
  h.write(type, 0, 'latin1');
  h.writeUInt16LE(data.length, 4);
  return Buffer.concat([h, data]);
}
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };

/** A plugin: TES4 (HEDR, MAST/DATA...) + one GRUP of records. */
function plugin({ masters = [], flags = 0, records = [] }) {
  const head = Buffer.concat([
    sub('HEDR', Buffer.alloc(12)),
    ...masters.map((m) => Buffer.concat([sub('MAST', Buffer.from(`${m}\0`, 'latin1')), sub('DATA', Buffer.alloc(8))]))
  ]);
  const tes4 = Buffer.alloc(24);
  tes4.write('TES4', 0, 'latin1');
  tes4.writeUInt32LE(head.length, 4);
  tes4.writeUInt32LE(flags, 8);
  const recs = records.map((r) => {
    const data = Buffer.concat([
      r.edid ? sub('EDID', Buffer.from(`${r.edid}\0`, 'latin1')) : Buffer.alloc(0),
      r.base !== undefined ? sub('NAME', u32(r.base)) : Buffer.alloc(0),
      r.keywords ? Buffer.concat([sub('KSIZ', u32(r.keywords.length)), sub('KWDA', Buffer.concat(r.keywords.map(u32)))]) : Buffer.alloc(0)
    ]);
    const h = Buffer.alloc(24);
    h.write(r.type || 'STAT', 0, 'latin1');
    h.writeUInt32LE(data.length, 4);
    h.writeUInt32LE(r.id >>> 0, 12);
    return Buffer.concat([h, data]);
  });
  const body = Buffer.concat(recs);
  const grup = Buffer.alloc(24);
  grup.write('GRUP', 0, 'latin1');
  grup.writeUInt32LE(24 + body.length, 4);
  return Buffer.concat([tes4, head, grup, body]);
}

let tmp;
let dataDir;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-guard-'));
  dataDir = path.join(tmp, 'Data');
  fs.mkdirSync(dataDir);
  const put = (name, p) => fs.writeFileSync(path.join(dataDir, name), plugin(p));
  put('Skyrim.esm', { records: [{ id: 0x00000100 }, { id: 0x00000200 }] });
  put('A.esp', { masters: ['Skyrim.esm'], records: [{ id: 0x01000800 }] });
  put('W.esp', { masters: ['Skyrim.esm'], records: [0x1900, 0x1901, 0x1902, 0x1903, 0x1904].map((l) => ({ id: 0x01000000 | l })) });
  put('L.esp', { masters: ['Skyrim.esm'], flags: 0x200, records: [{ id: 0x01000801 }] });
  put('Empty.esp', { masters: ['Skyrim.esm'], flags: 0x200 });
  put('Full.esp', { masters: ['Skyrim.esm'], records: [{ id: 0x01000802 }] });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const GOOD_MASTERS = ['Skyrim.esm', 'A.esp', 'W.esp', 'L.esp'];
// Core numbered against GOOD_MASTERS: 5 edits of W.esp records, own records at 4.
const CORE_RECORDS = [
  ...[0x1900, 0x1901, 0x1902, 0x1903, 0x1904].map((l) => ({ id: 0x02000000 | l, edid: `WEdit${l}` })),
  { id: 0x04001000, type: 'STAT', edid: 'MyStatic' },
  { id: 0x04001001, type: 'REFR', base: 0x02001900 },
  { id: 0x04001002, type: 'REFR', base: 0x03000801 }
];

test('a clean plugin passes untouched', () => {
  const buf = plugin({ masters: GOOD_MASTERS, records: CORE_RECORDS });
  const r = checkPlugin({ buf, name: 'Oathbound_Core.esp', good: buf, dirs: [dataDir] });
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.equal(r.buf, buf);
});

test('master drift: a master the CK dropped from the header goes back where the records say', () => {
  const good = plugin({ masters: GOOD_MASTERS, records: CORE_RECORDS });
  // What the CK wrote: W.esp missing from the header, records still numbered with it.
  const broken = plugin({ masters: ['Skyrim.esm', 'A.esp', 'L.esp'], records: CORE_RECORDS });
  const r = checkPlugin({ buf: broken, name: 'Oathbound_Core.esp', good, dirs: [dataDir] });
  assert.equal(r.ok, true, r.problems.join('; '));
  assert.equal(r.changed, true);
  assert.deepEqual(parseHeader(r.buf).masters, GOOD_MASTERS);
  assert.ok(r.notes.some((n) => /W\.esp back at slot 0x2/.test(n)), r.notes.join('; '));
  assert.deepEqual(r.buf.subarray(r.buf.length - 200), broken.subarray(broken.length - 200), 'records untouched');
});

test('master drift: records whose local id repeats under another master still pin the right slot', () => {
  const put = (name, p) => fs.writeFileSync(path.join(dataDir, name), plugin(p));
  put('H.esm', { masters: ['Skyrim.esm'], records: [{ id: 0x01000b20 }, { id: 0x01000b21 }] });
  put('S.esp', { masters: ['Skyrim.esm'], records: [{ id: 0x01000300 }] });
  put('X.esp', { masters: ['Skyrim.esm'], records: [0xb20, 0xb21, 0x1900, 0x1901, 0x1902].map((l) => ({ id: 0x01000000 | l })) });
  const good = ['Skyrim.esm', 'H.esm', 'S.esp', 'X.esp'];
  const records = [
    { id: 0x01000b20, type: 'REFR' }, { id: 0x01000b21, type: 'REFR' }, // H edits
    { id: 0x03000b20, type: 'REFR' }, { id: 0x03000b21, type: 'REFR' }, // same local ids, X edits
    ...[0x1900, 0x1901, 0x1902].map((l) => ({ id: 0x03000000 | l })),
    { id: 0x04001000, edid: 'Own' }
  ];
  const r = checkPlugin({
    buf: plugin({ masters: ['Skyrim.esm', 'H.esm', 'X.esp'], records }),
    name: 'Oathbound_Core.esp', good: plugin({ masters: good, records }), dirs: [dataDir]
  });
  assert.equal(r.ok, true, r.problems.join('; '));
  assert.deepEqual(parseHeader(r.buf).masters, good, 'S.esp goes after H.esm, not in front of it');
});

test('own records under a light master that defines none of them move to an unused full plugin', () => {
  const records = [{ id: 0x01002000, edid: 'Injected1' }, { id: 0x01002001, type: 'REFR', base: 0x00000100 }, { id: 0x02000900 }];
  const buf = plugin({ masters: ['Skyrim.esm', 'Empty.esp'], records });
  const r = checkPlugin({ buf, name: 'Oathbound_Core.esp', dirs: [dataDir], loadOrder: ['Skyrim.esm', 'Oathbound_Hold.esp', 'Full.esp', 'Empty.esp', 'Oathbound_Core.esp'] });
  assert.equal(r.ok, true, r.problems.join('; '));
  assert.deepEqual(parseHeader(r.buf).masters, ['Skyrim.esm', 'Full.esp'], 'never another Oathbound plugin');
});

test('records under a light master the plugin really uses are reported, not shipped', () => {
  const records = [{ id: 0x01002000, edid: 'DupRecipe' }, { id: 0x02000900, type: 'REFR', base: 0x01000801 }];
  const buf = plugin({ masters: ['Skyrim.esm', 'L.esp'], records });
  const r = checkPlugin({ buf, name: 'Oathbound_Core.esp', dirs: [dataDir], loadOrder: ['Skyrim.esm', 'Full.esp', 'L.esp'] });
  assert.equal(r.ok, false);
  assert.match(r.problems.join('\n'), /1 record\(s\) under light plugin L\.esp: STAT 01002000 DupRecipe/);
});

test('sync step: takes the newer CK save, repairs it, writes it back to the CK and remembers it', () => {
  const clientMods = path.join(tmp, 'client-mods');
  const goodDir = path.join(tmp, 'good');
  fs.mkdirSync(clientMods);
  const good = plugin({ masters: GOOD_MASTERS, records: CORE_RECORDS });
  fs.writeFileSync(path.join(clientMods, 'Oathbound_Core.esp'), good);
  guardPlugins({ clientModsDir: clientMods, goodDir, dirs: [dataDir] });
  assert.ok(fs.existsSync(path.join(goodDir, 'Oathbound_Core.esp')), 'first run seeds the last good copy');

  const ckDir = path.join(tmp, 'ck');
  fs.mkdirSync(ckDir);
  const broken = plugin({ masters: ['Skyrim.esm', 'A.esp', 'L.esp'], records: CORE_RECORDS });
  fs.writeFileSync(path.join(ckDir, 'Oathbound_Core.esp'), broken);
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(path.join(ckDir, 'Oathbound_Core.esp'), later, later);
  const logs = [];
  const res = guardPlugins({ clientModsDir: clientMods, ckDataDir: ckDir, goodDir, dirs: [dataDir], log: (s) => logs.push(s) });
  assert.equal(res[0].pulled, true);
  assert.equal(res[0].changed, true);
  for (const p of [path.join(clientMods, 'Oathbound_Core.esp'), path.join(ckDir, 'Oathbound_Core.esp'), path.join(goodDir, 'Oathbound_Core.esp')]) {
    assert.deepEqual(parseHeader(fs.readFileSync(p)).masters, GOOD_MASTERS, p);
  }
  assert.equal(fs.readdirSync(ckDir).filter((n) => n.includes('.bak-guard-')).length, 1, 'CK save kept as a backup');
  assert.ok(logs.some((l) => /realigned/.test(l)));
});

test('sync step: an unfixable save stops the sync and ships nothing', () => {
  const clientMods = path.join(tmp, 'client-mods');
  fs.mkdirSync(clientMods);
  const shipped = plugin({ masters: ['Skyrim.esm', 'L.esp'], records: [{ id: 0x02000900, type: 'REFR', base: 0x01000801 }] });
  fs.writeFileSync(path.join(clientMods, 'Oathbound_Core.esp'), shipped);
  const ckDir = path.join(tmp, 'ck');
  fs.mkdirSync(ckDir);
  const bad = plugin({ masters: ['Skyrim.esm', 'L.esp'], records: [{ id: 0x01002000, edid: 'DupRecipe' }, { id: 0x02000900, type: 'REFR', base: 0x01000801 }] });
  fs.writeFileSync(path.join(ckDir, 'Oathbound_Core.esp'), bad);
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(path.join(ckDir, 'Oathbound_Core.esp'), later, later);
  assert.throws(() => guardPlugins({ clientModsDir: clientMods, ckDataDir: ckDir, goodDir: path.join(tmp, 'good'), dirs: [dataDir] }),
    /nothing was shipped[\s\S]*Oathbound_Core\.esp \(Creation Kit save\)[\s\S]*DupRecipe/);
  assert.deepEqual(fs.readFileSync(path.join(clientMods, 'Oathbound_Core.esp')), shipped);
});

test('master cleanup: drops the masters no record uses and renumbers', () => {
  const { pruneMasters, canonical } = require('./masterPrune');
  const buf = plugin({ masters: ['Skyrim.esm', 'A.esp', 'L.esp', 'Full.esp'], records: [
    { id: 0x04000900, type: 'REFR', edid: 'Mine', base: 0x03000802 },
    { id: 0x00000100, type: 'REFR', base: 0x00000200 }
  ] });
  const p = pruneMasters(buf);
  assert.equal(p.changed, true);
  assert.equal(p.before, 4);
  assert.equal(p.after, 2);
  assert.deepEqual(parseHeader(p.buf).masters, ['Skyrim.esm', 'Full.esp']);
  assert.deepEqual(canonical(p.buf), canonical(buf), 'every FormID still points at the same plugin and id');
  assert.equal(pruneMasters(p.buf).changed, false, 'nothing left to drop');
});

test('master cleanup: renumbers the keywords of an activator made in the plugin', () => {
  const { pruneMasters, canonical } = require('./masterPrune');
  const buf = plugin({ masters: ['Skyrim.esm', 'A.esp', 'L.esp'], records: [
    { id: 0x03000900, type: 'ACTI', edid: 'Lever', keywords: [0x0006dead, 0x02000800] },
    { id: 0x03000901, type: 'REFR', base: 0x03000900 }
  ] });
  const p = pruneMasters(buf);
  assert.equal(p.changed, true);
  assert.deepEqual(parseHeader(p.buf).masters, ['Skyrim.esm', 'L.esp']);
  assert.deepEqual(canonical(p.buf), canonical(buf));
});

test('master cleanup: leaves record types it does not know alone', () => {
  const { pruneMasters } = require('./masterPrune');
  const buf = plugin({ masters: ['Skyrim.esm', 'A.esp'], records: [{ id: 0x02000900, edid: 'Thing' }] });
  const p = pruneMasters(buf);
  assert.equal(p.changed, false);
  assert.match(p.unsupported, /STAT/);
  assert.equal(p.buf, buf);
});

test('sync step: a CK save with unused masters ships with only the ones it uses', () => {
  const clientMods = path.join(tmp, 'client-mods');
  fs.mkdirSync(clientMods);
  const recs = [{ id: 0x02000900, type: 'REFR', base: 0x00000100 }];
  fs.writeFileSync(path.join(clientMods, 'Oathbound_Hold.esp'), plugin({ masters: ['Skyrim.esm', 'A.esp'], records: recs }));
  guardPlugins({ clientModsDir: clientMods, goodDir: path.join(tmp, 'good'), dirs: [dataDir] });
  const ckDir = path.join(tmp, 'ck');
  fs.mkdirSync(ckDir);
  fs.writeFileSync(path.join(ckDir, 'Oathbound_Hold.esp'), plugin({ masters: ['Skyrim.esm', 'A.esp', 'Full.esp'], records: [{ id: 0x03000900, type: 'REFR', base: 0x00000100 }] }));
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(path.join(ckDir, 'Oathbound_Hold.esp'), later, later);
  const logs = [];
  guardPlugins({ clientModsDir: clientMods, ckDataDir: ckDir, goodDir: path.join(tmp, 'good'), dirs: [dataDir], log: (s) => logs.push(s) });
  for (const dir of [clientMods, ckDir]) assert.deepEqual(parseHeader(fs.readFileSync(path.join(dir, 'Oathbound_Hold.esp'))).masters, ['Skyrim.esm'], dir);
  assert.ok(logs.some((l) => /masters 3 -> 1/.test(l)));
});

test('load order: a plugin that needs a later master moves past plugins of the other kind only', () => {
  const { orderAfterMasters } = require('./pluginGuard');
  const clientMods = path.join(tmp, 'client-mods');
  fs.mkdirSync(clientMods);
  fs.writeFileSync(path.join(clientMods, 'Oathbound_Hold.esp'), plugin({ masters: ['Skyrim.esm', 'L.esp'] }));
  const ok = orderAfterMasters({ clientModsDir: clientMods, dirs: [dataDir], loadOrder: ['A.esp', 'Oathbound_Hold.esp', 'Empty.esp', 'L.esp', 'Full.esp'] });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.order, ['A.esp', 'Empty.esp', 'L.esp', 'Oathbound_Hold.esp', 'Full.esp']);
  assert.equal(ok.moves.length, 1);

  const bad = orderAfterMasters({ clientModsDir: clientMods, dirs: [dataDir], loadOrder: ['Oathbound_Hold.esp', 'Full.esp', 'L.esp'] });
  assert.deepEqual(bad.order, ['Oathbound_Hold.esp', 'Full.esp', 'L.esp']);
  assert.match(bad.problems[0], /Oathbound_Hold\.esp needs L\.esp[\s\S]*Full\.esp/);
});

test('the carpentry bench gets its dropped keyword back, and groups keep their sizes', () => {
  const bench = { type: 'FURN', id: 0x02005918, edid: 'OB_CarpentryBench', keywords: [0x000a56d8] };
  const buf = plugin({ masters: ['Skyrim.esm', 'Oathbound_Armor.esp'], records: [bench, { id: 0x02000900, edid: 'After' }] });
  const fixed = restoreKeywords(buf, 'Oathbound_Core.esp');
  assert.equal(fixed.notes.length, 1);
  assert.equal(fixed.buf.length, buf.length + 4);
  const recs = listRecords(fixed.buf);
  assert.deepEqual(recs.map((r) => r.id), [0x02005918, 0x02000900]);
  const again = restoreKeywords(fixed.buf, 'Oathbound_Core.esp');
  assert.equal(again.notes.length, 0);
  assert.ok(fixed.buf.includes(Buffer.from([0x0f, 0x08, 0x00, 0x01])));
});

test('a bench whose plugin lost the armor master is reported, other plugins are left alone', () => {
  const bench = { type: 'FURN', id: 0x01005918, edid: 'OB_CarpentryBench', keywords: [0x000a56d8] };
  const buf = plugin({ masters: ['Skyrim.esm'], records: [bench] });
  assert.equal(restoreKeywords(buf, 'Oathbound_Core.esp').problems.length, 1);
  assert.equal(restoreKeywords(buf, 'Oathbound_Riften.esp').problems.length, 0);
});

test('sync step: a bench without its keyword is repaired even when it equals the last good copy', () => {
  const clientMods = path.join(tmp, 'client-mods');
  const good = path.join(tmp, 'good');
  fs.mkdirSync(clientMods);
  fs.mkdirSync(good);
  const bench = { type: 'FURN', id: 0x02005918, edid: 'OB_CarpentryBench', keywords: [0x000a56d8] };
  const buf = plugin({ masters: ['Skyrim.esm', 'L.esp'], records: [bench] });
  fs.writeFileSync(path.join(clientMods, 'Oathbound_Core.esp'), buf);
  fs.writeFileSync(path.join(good, 'Oathbound_Core.esp'), buf);
  // Without the armor plugin as a master the keyword cannot be put back: reported, not skipped.
  assert.equal(restoreKeywords(buf, 'Oathbound_Core.esp').problems.length, 1);
  assert.throws(() => guardPlugins({ clientModsDir: clientMods, goodDir: good, dirs: [dataDir] }), /needs a keyword/);
});
