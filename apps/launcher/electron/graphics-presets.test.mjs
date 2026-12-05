import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  LIVE_INI, LIVE_PRESETS, PRESET_NAMES, presetIniEdits, graphicsDataContent, parseGraphicsData, isPresetName
} from './graphics-presets.mjs';

const require = createRequire(import.meta.url);
const ui = require('../../../skymp/ui/graphics-settings.js');

test('live presets match the in-game Graphics tab', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(LIVE_PRESETS)), ui.PRESETS);
  for (const s of ui.SETTINGS) {
    const [section, key] = LIVE_INI[s.id];
    assert.equal(`${key}:${section}`, s.ini, s.id);
  }
});

test('every preset sets the same keys', () => {
  const keys = (name) => {
    const e = presetIniEdits(name);
    return ['prefs', 'skyrim'].flatMap((f) => Object.entries(e[f]).flatMap(([sec, v]) => Object.keys(v).map((k) => `${f}/${sec}/${k}`))).sort();
  };
  assert.deepEqual(keys('low'), keys('medium'));
  assert.deepEqual(keys('low'), keys('high'));
});

test('presets never touch uGridsToLoad or display mode', () => {
  for (const name of PRESET_NAMES) {
    const e = presetIniEdits(name);
    const all = JSON.stringify(e).toLowerCase();
    assert.ok(!all.includes('ugridstoload'));
    assert.ok(!all.includes('isize'));
    assert.ok(!all.includes('bfull screen'));
  }
});

test('low is lighter than high', () => {
  const low = presetIniEdits('low');
  const high = presetIniEdits('high');
  assert.equal(low.prefs.Display.iTexMipMapSkip, 1);
  assert.equal(high.prefs.Display.iTexMipMapSkip, 0);
  assert.ok(low.prefs.Display.iShadowMapResolution < high.prefs.Display.iShadowMapResolution);
  assert.equal(low.prefs.Display.fShadowDistance, LIVE_PRESETS.low.shadowDistance);
});

test('the data file round-trips', () => {
  assert.deepEqual(parseGraphicsData(graphicsDataContent('medium')), { preset: 'medium', values: { ...LIVE_PRESETS.medium } });
  assert.equal(parseGraphicsData('garbage'), null);
  assert.equal(isPresetName('ultra'), false);
  assert.throws(() => presetIniEdits('ultra'));
});
