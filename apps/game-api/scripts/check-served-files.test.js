const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const { missingServedFiles } = require('./check-served-files');

test('lists files the server serves that are missing or the wrong size; Nexus files are not its job', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'served-'));
  fs.mkdirSync(path.join(dir, 'meshes'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'meshes', 'ok.nif'), 'abcd');
  fs.writeFileSync(path.join(dir, 'meshes', 'short.nif'), 'ab');
  const manifest = {
    files: [
      { path: 'meshes/ok.nif', size: 4 },
      { path: 'meshes/short.nif', size: 4 },
      { path: 'meshes/gone.nif', size: 9 },
      { path: 'textures/from-nexus.dds', size: 5 }
    ],
    nexus: { 1: { provides: [{ path: 'textures/from-nexus.dds' }] } }
  };
  assert.deepEqual(missingServedFiles(manifest, dir).map(f => [f.path, f.problem]), [
    ['meshes/short.nif', 'size'],
    ['meshes/gone.nif', 'missing']
  ]);
  fs.rmSync(dir, { recursive: true, force: true });
});
