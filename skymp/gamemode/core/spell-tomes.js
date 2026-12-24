/**
 * core/spell-tomes.js — which spell tomes are found and what writing one costs
 *
 * Pure rules over data/spell-tomes.json (tools/magic/build-spell-tomes.js).
 * spell-tomes-service.js applies them.
 */
'use strict';

const TIER_NAMES = Object.freeze(['Novice', 'Apprentice', 'Adept', 'Expert', 'Master']);

/** Loot that would have held a tome holds a Novice one this often; otherwise none. */
const FIND_CHANCE = 0.25;

const PAPER = { id: 0x33761, name: 'Roll of Paper' };
const INK = { id: 0x4c3c6, name: 'Inkwell' };
const VOID_SALTS = { id: 0x3ad60, name: 'Void Salts' };
const DAEDRA_HEART = { id: 0x3ad5b, name: 'Daedra Heart' };
const gem = (id, name) => ({ id, name: `${name} Soul Gem (filled)` });

/** What a tome of each tier takes to write. */
const COSTS = Object.freeze([
  [[PAPER, 1], [INK, 1], [gem(0x2e4e3, 'Petty'), 1]],
  [[PAPER, 2], [INK, 1], [gem(0x2e4e5, 'Lesser'), 1]],
  [[PAPER, 3], [INK, 1], [gem(0x2e4f3, 'Common'), 1], [VOID_SALTS, 1]],
  [[PAPER, 4], [INK, 2], [gem(0x2e4fb, 'Greater'), 1], [VOID_SALTS, 2]],
  [[PAPER, 5], [INK, 2], [gem(0x2e4ff, 'Grand'), 1], [VOID_SALTS, 3], [DAEDRA_HEART, 1]]
].map((list) => Object.freeze(list.map(([item, count]) => Object.freeze({ ...item, count })))));

function tierOfMinSkill(min) {
  const m = Number(min) || 0;
  return m >= 100 ? 4 : m >= 75 ? 3 : m >= 50 ? 2 : m >= 25 ? 1 : 0;
}

/**
 * Splits what a container or a body holds into what stays and the tomes that
 * go: everything not in `own`, the tomes players put there (or were let find).
 * @param {{baseId: number, count: number}[]} entries
 * @param {(id: number) => boolean} isTome
 * @param {Object<string, number>} own base id -> count
 * @returns {{entries: object[], removed: number, own: Object<string, number>}} own is cut to what is still there
 */
function strip(entries, isTome, own = {}) {
  const left = { ...own };
  const kept = {};
  const out = [];
  let removed = 0;
  for (const e of entries || []) {
    const id = e.baseId >>> 0;
    if (!isTome(id)) { out.push(e); continue; }
    const stay = Math.min(e.count, left[id] || 0);
    left[id] = (left[id] || 0) - stay;
    if (stay) kept[id] = (kept[id] || 0) + stay;
    removed += e.count - stay;
    if (stay) out.push(stay === e.count ? e : { ...e, count: stay });
  }
  return { entries: out, removed, own: kept };
}

/** A tome this place has not given yet, or null when it has given them all. */
function pickFind(pool, found, random = Math.random) {
  const open = pool.filter((id) => !found || !found.has(id));
  return open.length ? open[Math.min(open.length - 1, Math.floor(random() * open.length))] : null;
}

const countIn = (entries, id) => (entries || []).reduce((n, e) => n + ((e.baseId >>> 0) === id && !e.worn && !e.wornLeft ? e.count : 0), 0);

/** The inventory after paying, or null when something is missing. */
function pay(entries, cost) {
  if (cost.some((c) => countIn(entries, c.id) < c.count)) return null;
  const left = new Map(cost.map((c) => [c.id, c.count]));
  return entries.map((e) => {
    const owed = !e.worn && !e.wornLeft && left.get(e.baseId >>> 0);
    if (!owed) return e;
    const gone = Math.min(owed, e.count);
    left.set(e.baseId >>> 0, owed - gone);
    return { ...e, count: e.count - gone };
  }).filter((e) => e.count > 0);
}

/** The rank that writes tomes: the Archmage's in the organization named after Bromjunaar, else its highest. */
function archmageRank(orgs, ranksOf, orgId = '') {
  const org = [...orgs].find((o) => (orgId ? o.id === orgId : /bromjunaar/i.test(o.name || '')));
  if (!org) return null;
  const ranks = [...ranksOf(org.id)].sort((a, b) => b.position - a.position);
  const rank = ranks.find((r) => /arch-?\s?mage/i.test(r.name || '')) || ranks[0];
  return rank ? { orgId: org.id, orgName: org.name, rankKey: rank.key, rankName: rank.name } : null;
}

module.exports = { TIER_NAMES, FIND_CHANCE, COSTS, tierOfMinSkill, strip, pickFind, countIn, pay, archmageRank };
