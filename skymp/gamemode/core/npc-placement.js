/**
 * core/npc-placement.js — would this placed actor be in a vanilla world?
 *
 * Two rules, read from the actor's own reference record (ACHR), on top of the
 * hostile/peaceful decision in core/npc-classifier.js:
 *
 * 1. Enable parents. A reference with an XESP field follows its parent's
 *    enabled state (or the opposite of it). In the game, quests enable those
 *    parents: Civil War garrisons, dragons, draugr ambushes, the bandits that
 *    move into a fort after a quest. SkyMP's server loads every reference
 *    that is not itself flagged "initially disabled" and never looks at XESP,
 *    so all of those stood in the world at once. Here the parent's own
 *    "initially disabled" flag (0x800, followed up its own XESP chain)
 *    decides, which is the state the game starts in. On this server no quest
 *    ever enables them.
 *
 * 2. Placement plugin. Town and creature mods place their own animals and
 *    monsters (JK's Skyrim puts 14 chickens inside Whiterun, which vanilla has
 *    none of).
 *    An actor whose reference comes from a plugin outside `keepPlugins` is
 *    taken out. Overrides of vanilla references keep the vanilla plugin as
 *    their origin, so a mod that only edits a vanilla actor does not count.
 */

'use strict';

const INITIALLY_DISABLED = 0x800;
const XESP_OPPOSITE = 0x01;
const MAX_PARENT_DEPTH = 8;

/** Plugins whose placed actors belong in the world. Regexes on the file name. */
const DEFAULT_KEEP_PLUGINS = Object.freeze([
  '^Skyrim\\.esm$', '^Update\\.esm$', '^Dawnguard\\.esm$', '^HearthFires\\.esm$', '^Dragonborn\\.esm$',
  '^cc[a-z0-9]+-', '^unofficial skyrim special edition patch\\.esp$',
  // Beyond Skyrim: Heartland is a new region with its own wildlife.
  '^BSAssets\\.esm$', '^BSHeartland\\.esm$',
  // A new dungeon city; its guardians are its content.
  '^Labyrinthian - City of Bromjunaar\\.esp$',
  // Its Dramans and mecha dragons are taken out in core/npc-classifier.js.
  '^Skyrim Immersive Creatures Special Edition\\.esp$',
  // Sea giants and the ice tribe on the coast by Dawnstar and Winterhold.
  '^mihailseagiants\\.esp$',
  // The server's own plugins.
  '^Oathbound_'
]);

function _bytes(data) {
  if (!data) return null;
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Uint8Array.from(data);
  if (typeof data === 'object') {
    const keys = Object.keys(data).filter(k => /^\d+$/.test(k)).map(Number).sort((a, b) => a - b);
    const out = new Uint8Array(keys.length ? keys[keys.length - 1] + 1 : 0);
    for (const k of keys) out[k] = data[k] & 0xff;
    return out;
  }
  return null;
}

function _u32(b, o) {
  return b && b.length >= o + 4 ? ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0) : null;
}

/** XESP of a looked-up reference: { parent (global id), opposite } or null. */
function readEnableParent(lookupResult) {
  const record = lookupResult && lookupResult.record;
  if (!record || !Array.isArray(record.fields)) return null;
  const field = record.fields.find(f => f && f.type === 'XESP');
  const b = field ? _bytes(field.data) : null;
  const local = _u32(b, 0);
  if (!local) return null;
  let parent = local;
  if (typeof lookupResult.toGlobalRecordId === 'function') {
    try {
      const g = lookupResult.toGlobalRecordId(local);
      if (Number.isFinite(g)) parent = g >>> 0;
    } catch { /* keep the local id */ }
  }
  return { parent, opposite: b.length > 4 ? (b[4] & XESP_OPPOSITE) !== 0 : false };
}

/**
 * @param {object} options
 * @param {(formId: number) => object} options.lookup   mp.lookupEspmRecordById-shaped
 * @param {(formId: number) => (string|null)} options.pluginOf  plugin file a reference id belongs to
 * @param {string[]} [options.keepPlugins] regex sources, case-insensitive
 */
function createPlacementRules(options) {
  const lookup = options.lookup;
  const pluginOf = options.pluginOf;
  const keep = (options.keepPlugins || DEFAULT_KEEP_PLUGINS).map(s => new RegExp(s, 'i'));
  const cache = new Map();

  function look(id) {
    try {
      const r = lookup(id >>> 0);
      return r && r.record ? r : null;
    } catch {
      return null;
    }
  }

  /**
   * The parent that keeps this reference out of a fresh game, or null when it
   * is enabled from the start (or the chain cannot be read: never guess).
   */
  function hiddenByEnableParent(refId) {
    let current = look(refId);
    const seen = new Set([refId >>> 0]);
    for (let depth = 0; current && depth < MAX_PARENT_DEPTH; depth++) {
      const xesp = readEnableParent(current);
      if (!xesp || seen.has(xesp.parent)) return null;
      seen.add(xesp.parent);
      const parent = look(xesp.parent);
      if (!parent) return null;
      const parentDisabled = ((parent.record.flags >>> 0) & INITIALLY_DISABLED) !== 0;
      if (parentDisabled !== xesp.opposite) return { parent: xesp.parent, opposite: xesp.opposite };
      current = parent;
    }
    return null;
  }

  /** Plugin that placed this reference, when it is not one to keep. */
  function placedByOtherPlugin(refId) {
    let plugin = null;
    try { plugin = pluginOf(refId >>> 0); } catch { plugin = null; }
    if (!plugin) return null;
    return keep.some(rx => rx.test(plugin)) ? null : plugin;
  }

  /**
   * Both rules for one reference, cached:
   * { gated: { parent, opposite } | null, modPlugin: string | null }.
   */
  function check(refId) {
    refId = refId >>> 0;
    if (cache.has(refId)) return cache.get(refId);
    const result = { gated: hiddenByEnableParent(refId), modPlugin: placedByOtherPlugin(refId) };
    cache.set(refId, result);
    return result;
  }

  return { check, hiddenByEnableParent, placedByOtherPlugin };
}

/** 'id:Plugin.esp' (mp.getDescFromId) → 'Plugin.esp'. */
function pluginFromDesc(desc) {
  if (typeof desc !== 'string') return null;
  const i = desc.indexOf(':');
  return i >= 0 ? desc.slice(i + 1) || null : null;
}

module.exports = {
  DEFAULT_KEEP_PLUGINS,
  INITIALLY_DISABLED,
  createPlacementRules,
  readEnableParent,
  pluginFromDesc
};
