/**
 * core/fishing-data.js — fishing spots, rods and fish, read from the plugins
 *
 * Skyrim's fishing (ccbgssse001-fish.esm) keeps everything in records: a spot
 * is an activator with the script FishingActScript, whose BiomeType says which
 * fish live there and which is linked to the marker the player stands on; each
 * fish and piece of junk is an activator with its bites and what it gives; and
 * form lists sort them by water, weather, rarity and size.
 */
'use strict';

const { parseScripts, readList, readMarker } = require('./ore-veins');

const PLUGIN = 'ccbgssse001-fish.esm';
const desc = (local) => `${local}:${PLUGIN}`;

/** In the order of the game's own list: standard, Alik'ri, Argonian, Dwarven. */
const RODS = Object.freeze(['84f', '84d', '850', '84e'].map(desc));
/** The rod, line and float the game animates, in the same order. */
const ROD_EFFECTS = Object.freeze([0xb82, 0xb81, 0x84b, 0xb83]);
const RING_OF_KYNARETH = desc('ea5cc');

const FISH_LISTS = Object.freeze({
  stream: ['8c7', '8c0'], lake: ['8c8', '8c9'], arctic: ['8d4', '8d4'], cave: ['8d3', '8d3']
});
const BIOMES = ['stream', 'lake', 'arctic', 'cave'];
const JUNK_LIST = '8de';

const fieldsOf = (res, type) => ((res && res.record && res.record.fields) || []).filter((f) => f.type === type && f.data).map((f) => Buffer.from(f.data));

function globalId(res, local) {
  if (!local) return 0;
  try { return Number(res.toGlobalRecordId(local)) >>> 0; } catch { return 0; }
}

const scriptOf = (res, name) => parseScripts(fieldsOf(res, 'VMAD')[0]).find((s) => s.name.toLowerCase() === name) || null;
const formsOf = (id, lookup) => {
  const res = id ? lookup(id) : null;
  return fieldsOf(res, 'LNAM').map((d) => globalId(res, d.readUInt32LE(0))).filter(Boolean);
};

/** A fish or a piece of junk, or null. */
function readCatch(id, lookup) {
  const res = lookup(id);
  const fish = scriptOf(res, 'ccbgssse001_fishcatchdata');
  if (fish) {
    const p = fish.props;
    const item = globalId(res, p.fishfood || p.fishingredient || p.fishmiscobject);
    if (!item) return null;
    return {
      id, fish: true, items: [item], list: 0, small: Boolean(p.issmallfish), once: Boolean(p.isonetimecatch),
      rod: globalId(res, p.requiredrod), sequence: Array.isArray(p.catchsequence) ? p.catchsequence : [],
      node: p.successnodename || 'SuccessNodeFish'
    };
  }
  const junk = scriptOf(res, 'ccbgssse001_itemcatchdata');
  const list = junk ? globalId(res, junk.props.item) : 0;
  if (!list) return null;
  return {
    id, fish: false, list, items: readList(list, lookup).map((e) => e.id), small: false, once: Boolean(junk.props.isonetimecatch),
    rod: 0, sequence: [], node: junk.props.successnodename || 'SuccessNodeItemJunkSmall01'
  };
}

const catchesOf = (listId, lookup) => formsOf(listId, lookup).map((id) => readCatch(id, lookup)).filter(Boolean);
/** [common, uncommon, rare] */
const readJunk = (listId, lookup) => formsOf(listId, lookup).map((id) => catchesOf(id, lookup));
/** [common, uncommon, rare] of [small, large] */
const readFish = (listId, lookup) => formsOf(listId, lookup).map((id) => formsOf(id, lookup).map((size) => catchesOf(size, lookup)));

/** Everything that bites. Needs the plugin in the load order. */
function readWorld(lookup, idOf) {
  const fish = {};
  for (const biome of BIOMES) {
    const [clear, rain] = FISH_LISTS[biome].map((l) => readFish(idOf(desc(l)), lookup));
    fish[biome] = { clear, rain };
  }
  return { fish, junk: readJunk(idOf(desc(JUNK_LIST)), lookup) };
}

/** Which water a fishing supplies activator is for, or null for any other form. */
function biomeOf(baseId, lookup) {
  const res = lookup(baseId);
  if (!res || !res.record || res.record.type !== 'ACTI') return null;
  const s = scriptOf(res, 'ccbgssse001_fishingactscript');
  return s ? BIOMES[Number(s.props.biometype) || 0] || 'stream' : null;
}

/**
 * A placed spot: its own junk list (0 for the usual one) and the marker the
 * player stands on, { id, pos, rot } in degrees, or null without one.
 */
function readSpot(refId, lookup) {
  const res = lookup(refId);
  const s = scriptOf(res, 'ccbgssse001_fishingactscript');
  const markerId = readMarker(refId, lookup);
  const data = markerId ? fieldsOf(lookup(markerId), 'DATA')[0] : null;
  return {
    junkList: s ? globalId(res, s.props.myoverridejunkcatchdatalist) : 0,
    marker: data && data.length >= 24
      ? { id: markerId, pos: [0, 4, 8].map((o) => data.readFloatLE(o)), rot: [12, 16, 20].map((o) => (data.readFloatLE(o) * 180) / Math.PI) }
      : null
  };
}

/**
 * One item of a leveled list, as the game picks it, for a character of this
 * level. `allowed` keeps out what is never found; 0 when nothing is left.
 */
function rollItem(listId, { lookup, level, allowed, random }, depth = 0) {
  const res = lookup(listId);
  if (!res || !res.record || depth > 10) return 0;
  if (res.record.type !== 'LVLI') return allowed(listId) ? listId : 0;
  const none = fieldsOf(res, 'LVLD')[0];
  if (none && none.length && random() * 100 < none[0]) return 0;
  const flags = fieldsOf(res, 'LVLF')[0];
  let list = readList(listId, lookup).filter((e) => e.level <= level);
  if (!(flags && flags.length && flags[0] & 1)) {
    const top = Math.max(...list.map((e) => e.level));
    list = list.filter((e) => e.level === top);
  }
  while (list.length) {
    const [e] = list.splice(Math.min(list.length - 1, Math.floor(random() * list.length)), 1);
    const id = rollItem(e.id, { lookup, level, allowed, random }, depth + 1);
    if (id) return id;
  }
  return 0;
}

module.exports = { PLUGIN, RODS, ROD_EFFECTS, RING_OF_KYNARETH, readWorld, readJunk, biomeOf, readSpot, rollItem };
