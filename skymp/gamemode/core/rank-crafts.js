/**
 * core/rank-crafts.js — which holdstone ranks may make a piece (pure)
 *
 * Rows of stone_rank_crafts (migration v81), set in the F8 panel. A piece with
 * no row can be made by anyone with the skill; one with rows only by a member
 * holding one of those ranks. The skill and tier of the recipe still count.
 */

'use strict';

const { normalizeDesc } = require('./gear-tiers');

/** desc -> [{ orgId, rankKey }] */
let _byItem = new Map();

function setRows(rows) {
  _byItem = new Map();
  for (const r of rows || []) {
    const desc = normalizeDesc(r && r.item_desc);
    if (!desc || !r.org_id || !r.rank_key) continue;
    if (!_byItem.has(desc)) _byItem.set(desc, []);
    _byItem.get(desc).push({ orgId: String(r.org_id), rankKey: String(r.rank_key) });
  }
}

/** The pieces kept for some rank. */
const items = () => [..._byItem.keys()];

/** The ranks a piece is kept for; empty = anyone. */
const ranksFor = (desc) => _byItem.get(normalizeDesc(desc)) || [];

/** The pieces a rank may make. */
const craftsOf = (orgId, rankKey) => items().filter((d) => _byItem.get(d).some((r) => r.orgId === orgId && r.rankKey === rankKey));

/** Pieces anyone could make again if these ranks were gone. */
const onlyFor = (match) => items().filter((d) => _byItem.get(d).every(match));

/** @param {(orgId: string) => {key: string}|null} rankIn the character's rank in an organization */
function canMake(desc, rankIn) {
  const ranks = ranksFor(desc);
  return !ranks.length || ranks.some((r) => { const mine = rankIn(r.orgId); return Boolean(mine) && mine.key === r.rankKey; });
}

module.exports = { setRows, items, ranksFor, craftsOf, onlyFor, canMake };
