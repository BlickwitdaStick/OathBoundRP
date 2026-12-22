/**
 * core/skill-trees.js — what each tier of a skill gives (domain layer, pure)
 *
 * The perks themselves are in core/skill-tree-data.js: per tier a line, the
 * automatic perks, and one pick out of three (staff can reset picks). A skill
 * that is not mastered stops at Adept, so it gets three tiers.
 *
 * What a character bought in older trees maps onto the picks by node code;
 * a code that became automatic frees its pick (see ownedNodes / picksOf).
 */

'use strict';

const { getSkill, TIERS, tierIndex } = require('./skills');
const { SKILL_TIERS, PATHS } = require('./skill-tree-data');

const TIER_COUNT = 5;
const TIER_MIN_LEVELS = Object.freeze(TIERS.slice(0, TIER_COUNT).map(t => t.min));

/** Flattened nodes per skill: {code, name, kind, tier, minLevel, perk, stat, effect, path}. */
const TREES = Object.freeze(Object.fromEntries(Object.entries(SKILL_TIERS).map(([skill, tiers]) => {
  const nodes = [];
  tiers.forEach((t, i) => {
    for (const n of t.auto) nodes.push(Object.freeze({ ...n, kind: 'auto', tier: i, minLevel: TIER_MIN_LEVELS[i], path: 'Line', requires: Object.freeze([]) }));
    t.picks.forEach((n, k) => nodes.push(Object.freeze({ ...n, kind: 'pick', tier: i, minLevel: TIER_MIN_LEVELS[i], path: PATHS[skill][k][0], requires: Object.freeze([]) })));
  });
  return [skill, Object.freeze(nodes)];
})));

/** Tier lines per skill, five strings. */
const LINES = Object.freeze(Object.fromEntries(Object.entries(SKILL_TIERS).map(([skill, tiers]) => [skill, Object.freeze(tiers.map(t => t.line))])));

/** @returns {ReadonlyArray<object>} the nodes of a skill ([] if none). */
function treeOf(skillCode) {
  return TREES[skillCode] || [];
}

function findNode(skillCode, nodeCode) {
  return treeOf(skillCode).find(n => n.code === nodeCode) || null;
}

function linesOf(skillCode) {
  return LINES[skillCode] || [];
}

/** Highest tier index (0-4) a level has reached; Legendary counts as Master. */
function reachedTier(level) {
  const l = Number(level) || 0;
  if (l < 1) return -1;
  return Math.min(TIER_COUNT - 1, tierIndex(l));
}

/** Pick options of one tier. */
function pickOptions(skillCode, tierIdx) {
  return treeOf(skillCode).filter(n => n.kind === 'pick' && n.tier === tierIdx);
}

/**
 * The pick made at each tier, from the stored node codes: the first stored
 * code among that tier's options (an older tree may have stored several).
 * @returns {Array<string|null>} five entries
 */
function picksOf(skillCode, stored) {
  const set = new Set(stored || []);
  return [0, 1, 2, 3, 4].map(i => {
    const hit = pickOptions(skillCode, i).find(n => set.has(n.code));
    return hit ? hit.code : null;
  });
}

/**
 * Nodes the character has: every `auto` node up to their tier, and the pick
 * of each reached tier.
 */
function ownedNodes(skillCode, level, stored) {
  const top = reachedTier(level);
  const picks = picksOf(skillCode, stored);
  return treeOf(skillCode)
    .filter(n => n.tier <= top && (n.kind === 'auto' || picks[n.tier] === n.code))
    .map(n => n.code);
}

/** Tiers reached with no pick made yet. */
function pendingPicks(skillCode, level, stored) {
  const top = reachedTier(level);
  const picks = picksOf(skillCode, stored);
  const out = [];
  for (let i = 0; i <= top; i++) if (!picks[i] && pickOptions(skillCode, i).length) out.push(i);
  return out;
}

/**
 * Can this pick be made now?
 * @returns {{ok: true, node} | {ok: false, code, message}}
 */
function canPick({ skillCode, nodeCode, level, stored }) {
  const skill = getSkill(skillCode);
  if (!skill) return { ok: false, code: 'unknown_skill', message: 'Unknown skill.' };
  const node = findNode(skill.code, nodeCode);
  if (!node || node.kind !== 'pick') return { ok: false, code: 'unknown_node', message: `${skill.name} has no such choice.` };
  const tierName = TIERS[node.tier].name;
  if (reachedTier(level) < node.tier) return { ok: false, code: 'level', message: `Reach ${tierName} in ${skill.name} first.` };
  const made = picksOf(skill.code, stored)[node.tier];
  if (made) {
    const name = (findNode(skill.code, made) || { name: made }).name;
    return { ok: false, code: 'picked', message: `You already chose ${name} as your ${tierName} ${skill.name} perk.` };
  }
  return { ok: true, node };
}

/** Actor value bonuses of the owned stat nodes of one skill. */
function statBonuses(skillCode, level, stored) {
  const out = {};
  for (const code of ownedNodes(skillCode, level, stored)) {
    const n = findNode(skillCode, code);
    if (!n || !n.stat) continue;
    for (const [av, v] of Object.entries(n.stat)) out[av] = (out[av] || 0) + v;
  }
  return out;
}

/** Server-read bonuses of the owned nodes of one skill: {'save.weapon': 10, exp: 5}. */
function bonuses(skillCode, level, stored) {
  const out = {};
  for (const code of ownedNodes(skillCode, level, stored)) {
    const n = findNode(skillCode, code);
    for (const [k, v] of Object.entries((n && n.bonus) || {})) out[k] = (out[k] || 0) + v;
  }
  return out;
}

/** The skill's three specializations: [{code, name}], in the order of the picks. */
function pathsOf(skillCode) {
  return (PATHS[skillCode] || []).map(([code, name]) => ({ code, name }));
}

/** Picks made per specialization, reached tiers only: {swordsman: 2, axeman: 0, maceman: 1}. */
function specialization(skillCode, level, stored) {
  const out = Object.fromEntries(pathsOf(skillCode).map(p => [p.code, 0]));
  for (const code of ownedNodes(skillCode, level, stored)) {
    const n = findNode(skillCode, code);
    if (n && n.kind === 'pick') out[n.path]++;
  }
  return out;
}

/** Every vanilla perk editor id used by any tree (resolved once at boot). */
function allPerkEditorIds() {
  const out = new Set();
  for (const nodes of Object.values(TREES)) for (const n of nodes) if (n.perk) out.add(n.perk);
  return [...out];
}

module.exports = {
  TREES,
  LINES,
  TIER_COUNT,
  treeOf,
  findNode,
  linesOf,
  reachedTier,
  pickOptions,
  picksOf,
  ownedNodes,
  pendingPicks,
  canPick,
  statBonuses,
  bonuses,
  pathsOf,
  specialization,
  allPerkEditorIds
};
