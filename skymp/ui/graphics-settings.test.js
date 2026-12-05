const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const GFX = require('./graphics-settings.js');

test('presets name every setting and stay in range', () => {
  for (const [name, preset] of Object.entries(GFX.PRESETS)) {
    assert.deepEqual(Object.keys(preset).sort(), GFX.SETTINGS.map((s) => s.id).sort(), name);
    for (const s of GFX.SETTINGS) assert.equal(GFX.clamp(s.id, preset[s.id]), preset[s.id], `${name}.${s.id}`);
  }
});

test('presetOf recognises presets and calls anything else custom', () => {
  assert.equal(GFX.presetOf(GFX.PRESETS.low), 'low');
  assert.equal(GFX.presetOf(Object.assign({}, GFX.PRESETS.high, { itemFade: 1 })), 'custom');
  assert.equal(GFX.presetOf(null), 'custom');
});

test('clamp keeps values inside the setting range', () => {
  assert.equal(GFX.clamp('shadowDistance', 99999), 8000);
  assert.equal(GFX.clamp('shadowDistance', 'x'), null);
  assert.equal(GFX.clamp('nope', 1), null);
});

test('index.html has the Graphics tab and loads graphics-settings.js before the player panel', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  assert.ok(html.includes('data-tab="graphics"'));
  assert.ok(html.includes('id="pp-section-graphics"'));
  const gfx = html.indexOf('<script src="graphics-settings.js"></script>');
  const pp = html.indexOf('<script src="player-panel.js"></script>');
  assert.ok(gfx !== -1 && gfx < pp);
});
