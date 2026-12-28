/**
 * core/rank-kits.js — rank perks (domain layer, pure)
 *
 * data/rank-kits.json gives each rank of each holdstone organization its perks
 * and a track: a member gets the perks of every rank of the same track at or
 * below their own, plus the stone's signature perks from the signature's rank
 * up. Perks set in the F8 panel (stone_rank_perks) come before the file.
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

let _data = { stones: {} };
/** "orgId:rankKey" → perk editor ids set by staff in the F8 panel (stone_rank_perks) */
let _perkOverrides = new Map();

function setData(data) {
  _data = { stones: (data && data.stones) || {} };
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
  return { track: null, ...(def || {}), perks: override };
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

module.exports = {
  setPerkOverrides,
  rankPerks,
  DATA_FILE,
  setData,
  load,
  rankDef,
  perksFor,
  allPerkEditorIds
};
