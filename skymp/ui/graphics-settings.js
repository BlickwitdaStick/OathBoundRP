/*
 * OATHBOUND — graphics settings shown in the player panel's Graphics tab.
 *
 * Only settings the game reads while running are here: the client snippet
 * (skymp/gamemode/core/graphics-settings.js) writes them with
 * Utility.setINIFloat and reads them back. Everything that needs a restart
 * (texture quality, shadow map size, terrain LOD) is set by the launcher's
 * presets (apps/launcher/electron/graphics-presets.mjs). Tests keep the three
 * copies in step.
 *
 * Nothing here is sent to the server or seen by other players.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.OathboundGraphics = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const SETTINGS = [
    { id: 'shadowDistance', label: 'Shadow distance', hint: 'How far shadows are drawn. Lower is the biggest FPS gain outdoors.', ini: 'fShadowDistance:Display', min: 1000, max: 8000, step: 250 },
    { id: 'grassDistance', label: 'Grass distance', hint: 'Where grass starts to fade out.', ini: 'fGrassStartFadeDistance:Grass', min: 0, max: 7000, step: 250 },
    { id: 'objectFade', label: 'Object distance', hint: 'How far rocks, buildings and clutter stay in full detail.', ini: 'fLODFadeOutMultObjects:LOD', min: 2, max: 15, step: 0.5 },
    { id: 'itemFade', label: 'Item distance', hint: 'How far small loose items are drawn.', ini: 'fLODFadeOutMultItems:LOD', min: 1, max: 10, step: 0.5 },
    { id: 'actorFade', label: 'Character distance', hint: 'How far people and creatures are drawn on your screen.', ini: 'fLODFadeOutMultActors:LOD', min: 3, max: 15, step: 0.5 }
  ];

  const PRESETS = {
    low: { shadowDistance: 1000, grassDistance: 1000, objectFade: 3.5, itemFade: 1.5, actorFade: 4 },
    medium: { shadowDistance: 3000, grassDistance: 3500, objectFade: 8, itemFade: 3, actorFade: 7 },
    high: { shadowDistance: 5000, grassDistance: 6000, objectFade: 12, itemFade: 6, actorFade: 10 }
  };

  const PRESET_LABELS = { low: 'Low', medium: 'Medium', high: 'High', custom: 'Custom' };

  function clamp(id, value) {
    const def = SETTINGS.find((s) => s.id === id);
    const n = Number(value);
    if (!def || !Number.isFinite(n)) return null;
    return Math.min(def.max, Math.max(def.min, n));
  }

  /** The preset whose values equal `values`, or 'custom'. */
  function presetOf(values) {
    if (!values) return 'custom';
    for (const [name, preset] of Object.entries(PRESETS)) {
      if (SETTINGS.every((s) => Number(values[s.id]) === preset[s.id])) return name;
    }
    return 'custom';
  }

  return { SETTINGS, PRESETS, PRESET_LABELS, clamp, presetOf };
});
