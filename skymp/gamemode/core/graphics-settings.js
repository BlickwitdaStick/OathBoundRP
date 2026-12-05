/**
 * Per-player graphics settings, applied on the player's own PC only.
 *
 * The snippet below runs on the client (mp.makeEventSource). It never sends
 * anything to the server: the panel's Graphics tab talks to it with
 * `client::graphics:*` browser messages, which core/ui-event-gateway.js does
 * not forward. Settings are game INI values the engine reads while running,
 * written with Utility.setINIFloat; nothing here changes what other players
 * see or what the server checks.
 *
 * They are kept in Data/Platform/PluginsNoLoad/oathbound-graphics-no-load.js
 * ("//" + JSON, same format as the client's auth-data-no-load). The launcher
 * writes that file when the player picks a preset, and the snippet re-applies
 * it on every connect, because setINIFloat only changes memory.
 *
 * Same ids and ranges as skymp/ui/graphics-settings.js (a test checks).
 */

const SETTINGS = Object.freeze([
  { id: 'shadowDistance', ini: 'fShadowDistance:Display', min: 1000, max: 8000 },
  { id: 'grassDistance', ini: 'fGrassStartFadeDistance:Grass', min: 0, max: 7000 },
  { id: 'objectFade', ini: 'fLODFadeOutMultObjects:LOD', min: 2, max: 15 },
  { id: 'itemFade', ini: 'fLODFadeOutMultItems:LOD', min: 1, max: 10 },
  { id: 'actorFade', ini: 'fLODFadeOutMultActors:LOD', min: 3, max: 15 }
]);

const DATA_PLUGIN = 'oathbound-graphics-no-load';
const MESSAGE_PREFIX = 'client::graphics:';
const EVENT_SOURCE = '_onGraphicsSettings';

const SNIPPET = `
  const DEFS = ${JSON.stringify(SETTINGS)};
  const FILE = ${JSON.stringify(DATA_PLUGIN)};
  const PREFIX = ${JSON.stringify(MESSAGE_PREFIX)};
  const sp = ctx.sp;

  const readSaved = () => {
    try {
      const raw = sp.getPluginSourceCode(FILE, 'PluginsNoLoad');
      if (!raw) return null;
      const parsed = JSON.parse(String(raw).replace(/^\\/\\//, ''));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) { return null; }
  };

  const sanitize = (values) => {
    const out = {};
    if (!values || typeof values !== 'object') return out;
    for (const d of DEFS) {
      const n = Number(values[d.id]);
      if (Number.isFinite(n)) out[d.id] = Math.min(d.max, Math.max(d.min, n));
    }
    return out;
  };

  const apply = (values) => {
    for (const d of DEFS) {
      if (!(d.id in values)) continue;
      try { sp.Utility.setINIFloat(d.ini, values[d.id]); } catch (_) {}
    }
  };

  const current = () => {
    const out = {};
    for (const d of DEFS) {
      try { out[d.id] = sp.Utility.getINIFloat(d.ini); } catch (_) { out[d.id] = null; }
    }
    return out;
  };

  const report = (preset) => {
    try {
      sp.browser.executeJavaScript('window.handleGraphicsSettings && window.handleGraphicsSettings(' +
        JSON.stringify({ preset: preset || null, values: current() }) + ')');
    } catch (_) {}
  };

  if (!ctx.state.oathboundGraphics) {
    ctx.state.oathboundGraphics = true;

    const saved = readSaved();
    if (saved && saved.values) sp.once('update', () => apply(sanitize(saved.values)));

    sp.on('browserMessage', (e) => {
      const msg = e && e.arguments && e.arguments[0];
      if (!msg || typeof msg.type !== 'string' || msg.type.indexOf(PREFIX) !== 0) return;
      sp.once('update', () => {
        try {
          if (msg.type === PREFIX + 'get') {
            const s = readSaved();
            report(s && s.preset);
          } else if (msg.type === PREFIX + 'set') {
            const data = msg.data || {};
            const values = sanitize(data.values);
            apply(values);
            const s = readSaved() || {};
            const preset = typeof data.preset === 'string' ? data.preset.slice(0, 16) : 'custom';
            const merged = Object.assign({}, sanitize(s.values), values);
            try { sp.writePlugin(FILE, '//' + JSON.stringify({ preset, values: merged }), 'PluginsNoLoad'); } catch (_) {}
            report(preset);
          }
        } catch (_) {}
      });
    });
  }
`;

/** @param {{makeEventSource?: Function, [key: string]: any}} mpApi */
function installGraphicsSettings(mpApi, logger = console) {
  if (!mpApi || typeof mpApi.makeEventSource !== 'function') {
    logger.warn('[graphics-settings] mp.makeEventSource unavailable; the Graphics tab will not apply settings.');
    return false;
  }
  mpApi.makeEventSource(EVENT_SOURCE, SNIPPET);
  // The snippet never sends; this only keeps a stray event from throwing.
  mpApi[EVENT_SOURCE] = () => {};
  return true;
}

module.exports = { SETTINGS, DATA_PLUGIN, MESSAGE_PREFIX, EVENT_SOURCE, SNIPPET, installGraphicsSettings };
