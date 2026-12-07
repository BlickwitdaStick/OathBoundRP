/**
 * core/rank-kits.js — rank gear, uniforms and rank perks (domain layer, pure)
 *
 * data/rank-kits.json (built by tools/holdstone/build-rank-kits.js) gives each
 * rank of each holdstone organization:
 *   - kits: `light` and/or `heavy` armor and `clothes`, as "formId:Plugin";
 *     a member draws one of them at the stone;
 *   - perks and a track: a member gets the perks of every rank of the same
 *     track at or below their own, plus the stone's signature perks from the
 *     signature's rank up;
 * and `uniforms`: pieces only members of an organization at a given rank or
 * higher may wear (a hold's guard armor and capes, an order's robes).
 *
 * Ranks are matched by key; positions come from the live ladder (the index of
 * core/parcel-locks.js), so a ladder edited in game still decides who is above
 * whom. A rank key the data names but the organization no longer has is
 * ignored.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, '..', 'data', 'rank-kits.json');
const STYLES = Object.freeze(['light', 'heavy', 'clothes']);
const STYLE_LABELS = Object.freeze({ light: 'light armor', heavy: 'heavy armor', clothes: 'clothes' });

let _data = { stones: {}, uniforms: {} };
/** "orgId:rankKey" → perk editor ids set by staff in the F8 panel (stone_rank_perks) */
let _perkOverrides = new Map();
/** normalized desc → [[orgId, rankKey]] */
let _uniforms = new Map();
/** normalized desc → [[orgId, rankKey]] for every kit item (uniform or not) */
let _kitItems = new Map();

/** "0005384:cloaks.esp" and "5384:Cloaks.esp" are the same form. */
function normalizeDesc(desc) {
  if (typeof desc !== 'string') return null;
  const i = desc.indexOf(':');
  if (i <= 0) return null;
  const id = parseInt(desc.slice(0, i), 16);
  if (!Number.isFinite(id)) return null;
  return `${id.toString(16)}:${desc.slice(i + 1).toLowerCase()}`;
}

function setData(data) {
  _data = { stones: (data && data.stones) || {}, uniforms: (data && data.uniforms) || {} };
  _uniforms = new Map();
  for (const [desc, pairs] of Object.entries(_data.uniforms)) {
    const d = normalizeDesc(desc);
    if (d) _uniforms.set(d, pairs);
  }
  _kitItems = new Map();
  for (const [orgId, stone] of Object.entries(_data.stones)) {
    for (const [rankKey, rank] of Object.entries(stone.ranks || {})) {
      for (const list of Object.values(rank.kits || {})) {
        for (const desc of list) {
          const d = normalizeDesc(desc);
          if (!d) continue;
          const pairs = _kitItems.get(d) || [];
          if (!pairs.some(([o, k]) => o === orgId && k === rankKey)) pairs.push([orgId, rankKey]);
          _kitItems.set(d, pairs);
        }
      }
    }
  }
  return Object.keys(_data.stones).length;
}

function load(file = DATA_FILE) {
  try {
    return setData(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return setData(null);
  }
}

function rankDef(orgId, rankKey) {
  const stone = _data.stones[orgId];
  const def = (stone && stone.ranks && stone.ranks[rankKey]) || null;
  const override = _perkOverrides.get(`${orgId}:${rankKey}`);
  if (!override) return def;
  return { track: null, kits: {}, ...(def || {}), perks: override };
}

/** Staff-set perks per rank: [{ orgId, rankKey, perks: [editorId] }]. Replaces the previous set. */
function setPerkOverrides(rows) {
  _perkOverrides = new Map();
  for (const r of rows || []) {
    if (!r || !r.orgId || !r.rankKey || !Array.isArray(r.perks)) continue;
    _perkOverrides.set(`${r.orgId}:${r.rankKey}`, r.perks.filter((x) => typeof x === 'string' && x));
  }
}

/** The perks a rank grants on its own (staff override, else the data). */
function rankPerks(orgId, rankKey) {
  const def = rankDef(orgId, rankKey);
  return def && Array.isArray(def.perks) ? [...def.perks] : [];
}

/** @returns {{light?: string[], heavy?: string[], clothes?: string[]}} */
function kitsOf(orgId, rankKey) {
  const r = rankDef(orgId, rankKey);
  return (r && r.kits) || {};
}

/** Styles a rank offers, in display order. */
function stylesOf(orgId, rankKey) {
  const kits = kitsOf(orgId, rankKey);
  return STYLES.filter((s) => Array.isArray(kits[s]) && kits[s].length);
}

/**
 * Perk editor ids a character gets from their memberships.
 * @param {Array<{org:{id:string}, rank:{key:string, position:number}}>} memberships
 * @param {(orgId:string) => Array<{key:string, position:number}>} ranksOf
 */
function perksFor(memberships, ranksOf) {
  const out = new Set();
  for (const { org, rank } of memberships || []) {
    const stone = _data.stones[org.id] || {};
    const mine = rankDef(org.id, rank.key);
    const track = mine && mine.track;
    for (const r of ranksOf(org.id)) {
      if (r.position > rank.position) continue;
      const def = rankDef(org.id, r.key);
      if (!def) continue;
      if (r.key === rank.key || (track && def.track === track)) for (const p of def.perks || []) out.add(p);
    }
    const sig = stone.signature;
    if (sig && Array.isArray(sig.perks)) {
      const from = ranksOf(org.id).find((r) => r.key === sig.from);
      if (from && rank.position >= from.position) for (const p of sig.perks) out.add(p);
    }
  }
  return [...out];
}

/** Every perk editor id the data can grant (resolved once at boot). */
function allPerkEditorIds() {
  const out = new Set();
  for (const stone of Object.values(_data.stones)) {
    for (const p of (stone.signature && stone.signature.perks) || []) out.add(p);
    for (const r of Object.values(stone.ranks || {})) for (const p of r.perks || []) out.add(p);
  }
  return [...out];
}

/**
 * Is this character at or above one of the (org, rank) pairs?
 * @param {Array<[string,string]>} pairs
 * @param {(orgId:string) => {key:string, position:number}|null} rankIn the character's rank in an org
 * @param {(orgId:string, rankKey:string) => {position:number}|null} findRank
 */
function atOrAbove(pairs, rankIn, findRank) {
  for (const [orgId, rankKey] of pairs) {
    const mine = rankIn(orgId);
    if (!mine) continue;
    const needed = findRank(orgId, rankKey);
    if (needed && mine.position >= needed.position) return true;
  }
  return false;
}

/** Pairs whose rank still exists in the organization. */
function livePairs(pairs, findRank) {
  return (pairs || []).filter(([orgId, rankKey]) => findRank(orgId, rankKey));
}

/**
 * May this character wear this piece?
 * @returns {{ok: true} | {ok: false, orgIds: string[]}}
 */
function canWear(desc, rankIn, findRank) {
  const d = normalizeDesc(desc);
  const pairs = d ? livePairs(_uniforms.get(d), findRank) : [];
  if (!pairs.length) return { ok: true };
  if (atOrAbove(pairs, rankIn, findRank)) return { ok: true };
  return { ok: false, orgIds: [...new Set(pairs.map(([o]) => o))] };
}

/** Kit items of the wearer's own ranks (or lower ones) skip the material-tier check. */
function issuedTo(desc, rankIn, findRank) {
  const d = normalizeDesc(desc);
  const pairs = d ? livePairs(_kitItems.get(d), findRank) : [];
  return pairs.length > 0 && atOrAbove(pairs, rankIn, findRank);
}

function isUniform(desc) {
  const d = normalizeDesc(desc);
  return Boolean(d && _uniforms.has(d));
}

module.exports = {
  setPerkOverrides,
  rankPerks,
  DATA_FILE,
  STYLES,
  STYLE_LABELS,
  normalizeDesc,
  setData,
  load,
  rankDef,
  kitsOf,
  stylesOf,
  perksFor,
  allPerkEditorIds,
  canWear,
  issuedTo,
  isUniform
};
