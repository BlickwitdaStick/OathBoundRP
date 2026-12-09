'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkClientVersions } = require('./launcherGate');

test('a launcher below the minimum is turned away', () => {
  assert.equal(checkClientVersions({ launcherVersion: '0.2.14' }, { minLauncher: '0.2.15' }).code, 'launcher_outdated');
  assert.equal(checkClientVersions({}, { minLauncher: '0.2.15' }).code, 'launcher_outdated');
  assert.equal(checkClientVersions({ launcherVersion: '0.2.15' }, { minLauncher: '0.2.15' }), null);
  assert.equal(checkClientVersions({ launcherVersion: '0.3.0' }, { minLauncher: '0.2.15' }), null);
});

test('no minimum set lets any launcher in', () => {
  assert.equal(checkClientVersions({}, {}), null);
  assert.equal(checkClientVersions({ launcherVersion: '0.1.0' }, { minLauncher: '' }), null);
});

test('a launcher carrying another patch is turned away', () => {
  assert.equal(checkClientVersions({ launcherVersion: '0.2.15', patchVersion: 'aaa' }, { minLauncher: '0.2.15', patch: 'bbb' }).code, 'patch_outdated');
  assert.equal(checkClientVersions({ launcherVersion: '0.2.15', patchVersion: 'bbb' }, { minLauncher: '0.2.15', patch: 'bbb' }), null);
});
