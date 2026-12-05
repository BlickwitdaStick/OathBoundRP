const test = require('node:test');
const assert = require('node:assert/strict');
const graphics = require('./graphics-settings');
const ui = require('../../ui/graphics-settings.js');
const gateway = require('./ui-event-gateway');

function fakeClient({ saved = null } = {}) {
  const ini = { 'fShadowDistance:Display': 3000, 'fGrassStartFadeDistance:Grass': 7000 };
  const listeners = {};
  const pending = [];
  const files = { 'oathbound-graphics-no-load': saved };
  const js = [];
  const sp = {
    on: (name, cb) => { (listeners[name] = listeners[name] || []).push(cb); },
    once: (name, cb) => { if (name === 'update') pending.push(cb); },
    Utility: {
      setINIFloat: (key, value) => { ini[key] = value; },
      getINIFloat: (key) => ini[key] || 0
    },
    getPluginSourceCode: (name, folder) => (folder === 'PluginsNoLoad' ? files[name] || '' : ''),
    writePlugin: (name, content, folder) => { if (folder === 'PluginsNoLoad') files[name] = content; },
    browser: { executeJavaScript: (src) => js.push(src) }
  };
  const sent = [];
  const ctx = { sp, state: {}, sendEvent: (...a) => sent.push(a) };
  const tick = () => { while (pending.length) pending.shift()(); };
  const message = (arg) => { for (const cb of listeners.browserMessage || []) cb({ arguments: [arg] }); tick(); };
  return { ctx, ini, files, js, sent, tick, message, listeners };
}

function run(snippet, client) {
  new Function('ctx', snippet)(client.ctx);
  client.tick();
}

test('the UI and the client snippet list the same settings and ranges', () => {
  assert.deepEqual(
    graphics.SETTINGS.map((s) => ({ id: s.id, ini: s.ini, min: s.min, max: s.max })),
    ui.SETTINGS.map((s) => ({ id: s.id, ini: s.ini, min: s.min, max: s.max }))
  );
  for (const preset of Object.values(ui.PRESETS)) {
    for (const s of ui.SETTINGS) {
      assert.ok(preset[s.id] >= s.min && preset[s.id] <= s.max, `${s.id} in range`);
    }
  }
});

test('saved settings are applied on connect', () => {
  const client = fakeClient({ saved: '//' + JSON.stringify({ preset: 'low', values: { shadowDistance: 1500, grassDistance: 99999 } }) });
  run(graphics.SNIPPET, client);
  assert.equal(client.ini['fShadowDistance:Display'], 1500);
  assert.equal(client.ini['fGrassStartFadeDistance:Grass'], 7000, 'clamped to the max');
});

test('set applies, clamps, saves and reports back; nothing goes to the server', () => {
  const client = fakeClient();
  run(graphics.SNIPPET, client);
  client.message({ type: 'client::graphics:set', data: { preset: 'custom', values: { shadowDistance: 200, actorFade: 8, bogus: 1 } } });
  assert.equal(client.ini['fShadowDistance:Display'], 1000);
  assert.equal(client.ini['fLODFadeOutMultActors:LOD'], 8);
  const saved = JSON.parse(client.files['oathbound-graphics-no-load'].slice(2));
  assert.deepEqual(saved, { preset: 'custom', values: { shadowDistance: 1000, actorFade: 8 } });
  assert.equal(client.js.length, 1);
  assert.match(client.js[0], /handleGraphicsSettings/);
  assert.equal(client.sent.length, 0);
});

test('other browser messages are ignored', () => {
  const client = fakeClient();
  run(graphics.SNIPPET, client);
  client.message({ type: 'panel:open', data: {} });
  client.message('front-loaded');
  assert.equal(client.js.length, 0);
});

test('the UI gateway does not forward client:: messages to the server', () => {
  const client = fakeClient();
  new Function('ctx', gateway.SNIPPET_DO_CLIENTE)(client.ctx);
  client.message({ type: 'client::graphics:get', data: {} });
  client.message({ type: 'panel:open', data: {} });
  assert.deepEqual(client.sent, [[{ type: 'panel:open', data: {} }]]);
});

test('install registers the event source', () => {
  const calls = [];
  const mp = { makeEventSource: (name, src) => calls.push([name, src]) };
  assert.equal(graphics.installGraphicsSettings(mp), true);
  assert.equal(calls[0][0], '_onGraphicsSettings');
  assert.equal(typeof mp._onGraphicsSettings, 'function');
});
