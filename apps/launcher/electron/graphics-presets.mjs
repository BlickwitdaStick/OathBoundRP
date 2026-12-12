/**
 * Graphics presets (Low / Medium / High) the launcher writes before the game
 * starts. Everything here is client-side INI only: no hosted file changes, so
 * the server mods check (server-mods.mjs) is unaffected, and nothing here
 * changes what other players see.
 *
 *  - `prefs` → Documents/My Games/Skyrim Special Edition/SkyrimPrefs.ini
 *  - `skyrim` → Skyrim.ini (only keys that live there; the game ignores a key
 *    written to the wrong file). uGridsToLoad is never touched: it stays 5.
 *  - `live` → the settings the in-game Graphics tab can also change. Same ids
 *    and values as skymp/ui/graphics-settings.js (a test checks). They go to
 *    SkyrimPrefs.ini and to Data/Platform/PluginsNoLoad/<GRAPHICS_DATA_PLUGIN>.js,
 *    which the client snippet re-applies on every connect.
 *
 * Pure Node so it can be unit-tested; main.ts writes the files.
 */

export const GRAPHICS_DATA_PLUGIN = 'oathbound-graphics-no-load';

/** Live setting id → INI section and key. */
export const LIVE_INI = Object.freeze({
  shadowDistance: ['Display', 'fShadowDistance'],
  grassDistance: ['Grass', 'fGrassStartFadeDistance'],
  objectFade: ['LOD', 'fLODFadeOutMultObjects'],
  itemFade: ['LOD', 'fLODFadeOutMultItems'],
  actorFade: ['LOD', 'fLODFadeOutMultActors']
});

const on = (low, medium, high) => ({ low, medium, high });

/** [file, section, key, {low, medium, high}] */
const RESTART_SETTINGS = [
  // Textures: each mip level skipped halves every texture (Low skips two, so a
  // 2K texture loads as 512 and fits a 4 GB card). The hosted set has ~17 GB of 2K/4K loose textures, so this
  // is the biggest VRAM saving available without changing hosted files.
  ['prefs', 'Display', 'iTexMipMapSkip', on(2, 0, 0)],
  ['prefs', 'Display', 'iMaxAnisotropy', on(4, 8, 16)],
  ['prefs', 'Display', 'iShadowMapResolution', on(512, 2048, 4096)],
  ['prefs', 'Display', 'bTreesReceiveShadows', on(0, 1, 1)],
  ['prefs', 'Display', 'bDrawLandShadows', on(0, 1, 1)],
  ['prefs', 'Display', 'bShadowsOnGrass', on(0, 1, 1)],
  ['prefs', 'Display', 'bEnableProjecteUVDiffuseNormals', on(0, 1, 1)],
  ['prefs', 'Display', 'bUseTAA', on(0, 1, 1)],
  // FXAA stays off on every preset: on some PCs it tints the whole screen yellow.
  ['prefs', 'Display', 'bFXAAEnabled', on(0, 0, 0)],
  ['prefs', 'Display', 'bSAOEnable', on(0, 1, 1)],
  ['prefs', 'Display', 'bScreenSpaceReflectionEnabled', on(0, 1, 1)],
  ['prefs', 'Display', 'bVolumetricLightingEnable', on(0, 1, 1)],
  ['prefs', 'Display', 'iVolumetricLightingQuality', on(0, 1, 2)],
  ['prefs', 'Display', 'bEnableImprovedSnow', on(0, 1, 1)],
  ['prefs', 'Imagespace', 'bDoDepthOfField', on(0, 1, 1)],
  ['prefs', 'Imagespace', 'bLensFlare', on(0, 1, 1)],
  ['prefs', 'Water', 'bReflectLODObjects', on(0, 0, 1)],
  ['prefs', 'Water', 'bReflectLODTrees', on(0, 0, 1)],
  ['prefs', 'Water', 'bReflectSky', on(0, 1, 1)],
  ['prefs', 'Water', 'bUseWaterReflectionBlur', on(0, 1, 1)],
  ['prefs', 'Water', 'iWaterReflectHeight', on(128, 512, 1024)],
  ['prefs', 'Water', 'iWaterReflectWidth', on(128, 512, 1024)],
  ['prefs', 'TerrainManager', 'fBlockLevel0Distance', on(20000, 45000, 60000)],
  ['prefs', 'TerrainManager', 'fBlockLevel1Distance', on(40000, 80000, 90000)],
  ['prefs', 'TerrainManager', 'fBlockMaximumDistance', on(75000, 180000, 250000)],
  ['prefs', 'TerrainManager', 'fTreeLoadDistance', on(12500, 40000, 75000)],
  ['prefs', 'TerrainManager', 'fSplitDistanceMult', on(0.5, 1, 1.5)],
  ['prefs', 'MAIN', 'fSkyCellRefFadeDistance', on(40000, 100000, 150000)],
  ['prefs', 'Decals', 'uMaxDecals', on(5, 50, 100)],
  ['prefs', 'Decals', 'uMaxSkinDecals', on(5, 35, 100)],
  ['prefs', 'Particles', 'iMaxDesired', on(250, 750, 750)],
  // Bigger number = fewer grass patches.
  ['skyrim', 'Grass', 'iMinGrassSize', on(80, 40, 20)]
];

/** Same as skymp/ui/graphics-settings.js PRESETS. */
export const LIVE_PRESETS = Object.freeze({
  low: Object.freeze({ shadowDistance: 1000, grassDistance: 1000, objectFade: 3.5, itemFade: 1.5, actorFade: 4 }),
  medium: Object.freeze({ shadowDistance: 3000, grassDistance: 3500, objectFade: 8, itemFade: 3, actorFade: 7 }),
  high: Object.freeze({ shadowDistance: 5000, grassDistance: 6000, objectFade: 12, itemFade: 6, actorFade: 10 })
});

export const PRESET_NAMES = Object.freeze(['low', 'medium', 'high']);

export function isPresetName(name) {
  return PRESET_NAMES.includes(name);
}

/**
 * @returns {{ prefs: Record<string, Record<string, number>>, skyrim: Record<string, Record<string, number>>, live: Record<string, number> }}
 */
export function presetIniEdits(name) {
  if (!isPresetName(name)) throw new Error(`Unknown graphics preset: ${name}`);
  const out = { prefs: {}, skyrim: {}, live: { ...LIVE_PRESETS[name] } };
  for (const [file, section, key, values] of RESTART_SETTINGS) {
    (out[file][section] ||= {})[key] = values[name];
  }
  for (const [id, [section, key]] of Object.entries(LIVE_INI)) {
    (out.prefs[section] ||= {})[key] = LIVE_PRESETS[name][id];
  }
  return out;
}

/** Content of Data/Platform/PluginsNoLoad/<GRAPHICS_DATA_PLUGIN>.js. */
export function graphicsDataContent(name) {
  if (!isPresetName(name)) throw new Error(`Unknown graphics preset: ${name}`);
  return '//' + JSON.stringify({ preset: name, values: { ...LIVE_PRESETS[name] } });
}

/** Reads that file back; null when missing or unreadable. */
export function parseGraphicsData(content) {
  try {
    const parsed = JSON.parse(String(content || '').replace(/^\/\//, ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
