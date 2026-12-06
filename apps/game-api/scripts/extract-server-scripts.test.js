const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const { lz4Frame, bsasInLoadOrder } = require('./extract-server-scripts');

test('lz4 frame: literals and a back-reference', () => {
  // "abcabcabcabc": 3 literals, then a 9-byte match at offset 3.
  const block = Buffer.from([0x35, 0x61, 0x62, 0x63, 0x03, 0x00]);
  const frame = Buffer.concat([
    Buffer.from([0x04, 0x22, 0x4d, 0x18, 0x40, 0x40, 0x00]),
    Buffer.from([block.length, 0, 0, 0]), block,
    Buffer.from([0, 0, 0, 0])
  ]);
  assert.equal(lz4Frame(frame, 12).toString(), 'abcabcabcabc');
});

test('BSAs follow the load order and skip plugins not loaded', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsa-order-'));
  for (const n of ['B.bsa', 'A - Textures.bsa', 'A.bsa', 'Unused.bsa']) fs.writeFileSync(path.join(dir, n), '');
  const order = bsasInLoadOrder(['A.esm', 'B.esp'], dir);
  assert.ok(order.indexOf('B.bsa') > order.indexOf('A.bsa'));
  assert.ok(!order.includes('Unused.bsa'));
  assert.equal(order.length, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});
