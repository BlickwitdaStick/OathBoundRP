/**
 * Types for `graphics-presets.mjs`. The module is plain JS so it runs under
 * `node --test` with no build step; this declaration keeps `main.ts` typechecked.
 */

export type GraphicsPresetName = 'low' | 'medium' | 'high';

export const GRAPHICS_DATA_PLUGIN: string;
export const LIVE_INI: Readonly<Record<string, readonly [string, string]>>;
export const LIVE_PRESETS: Readonly<Record<GraphicsPresetName, Readonly<Record<string, number>>>>;
export const PRESET_NAMES: readonly GraphicsPresetName[];

export function isPresetName(name: unknown): name is GraphicsPresetName;

export function presetIniEdits(name: GraphicsPresetName): {
  prefs: Record<string, Record<string, number>>;
  skyrim: Record<string, Record<string, number>>;
  live: Record<string, number>;
};

export function graphicsDataContent(name: GraphicsPresetName): string;

export function parseGraphicsData(content: unknown): { preset?: string; values?: Record<string, number> } | null;
