'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { guardWorldMap, mapFields } = require('./mapGuard');

function sub(type, data) {
  const head = Buffer.alloc(6);
  head.write(type, 0, 'latin1');
  head.writeUInt16LE(data.length, 4);
  return Buffer.concat([head, data]);
}

function record(type, id, body) {
  const head = Buffer.alloc(24);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  head.writeUInt32LE(id, 12);
  return Buffer.concat([head, body]);
}

function plugin(mnam, onam) {
  const tes4 = record('TES4', 0, sub('HEDR', Buffer.alloc(12)));
  const wrld = record('WRLD', 0x3c, Buffer.concat([sub('EDID', Buffer.from('Tamriel\0')), sub('MNAM', mnam), sub('ONAM', onam)]));
  const grup = Buffer.alloc(24);
  grup.write('GRUP', 0, 'latin1');
  grup.writeUInt32LE(24 + wrld.length, 4);
  grup.write('WRLD', 8, 'latin1');
  return Buffer.concat([tes4, grup, wrld]);
}

const VANILLA = [Buffer.alloc(28, 1), Buffer.alloc(16, 2)];
const FLAT = [Buffer.alloc(28, 7), Buffer.alloc(16, 8)];

test('plugins after FWMF get its map camera; earlier ones are left alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mapguard-'));
  fs.writeFileSync(path.join(dir, 'Early.esp'), plugin(...VANILLA));
  fs.writeFileSync(path.join(dir, 'FWMF for Fantasy Paper Maps.esp'), plugin(...FLAT));
  fs.writeFileSync(path.join(dir, 'Late.esp'), plugin(...VANILLA));
  fs.writeFileSync(path.join(dir, 'New.esp'), plugin(...VANILLA));
  const loadOrder = ['Early.esp', 'FWMF for Fantasy Paper Maps.esp', 'Late.esp'];

  const dry = guardWorldMap({ clientModsDir: dir, loadOrder, check: true });
  assert.deepEqual(dry.patched.sort(), ['Late.esp', 'New.esp']);
  assert.ok(mapFields(fs.readFileSync(path.join(dir, 'Late.esp'))).MNAM.equals(VANILLA[0]), '--check writes nothing');

  const r = guardWorldMap({ clientModsDir: dir, loadOrder });
  assert.equal(r.source, 'FWMF for Fantasy Paper Maps.esp');
  for (const n of ['Late.esp', 'New.esp']) {
    const f = mapFields(fs.readFileSync(path.join(dir, n)));
    assert.ok(f.MNAM.equals(FLAT[0]) && f.ONAM.equals(FLAT[1]), n);
  }
  assert.ok(mapFields(fs.readFileSync(path.join(dir, 'Early.esp'))).MNAM.equals(VANILLA[0]));
  assert.deepEqual(guardWorldMap({ clientModsDir: dir, loadOrder }).patched, [], 'second run changes nothing');
});

test('no FWMF plugin: nothing happens', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mapguard-'));
  fs.writeFileSync(path.join(dir, 'Late.esp'), plugin(...VANILLA));
  assert.equal(guardWorldMap({ clientModsDir: dir, loadOrder: [] }).source, null);
});
