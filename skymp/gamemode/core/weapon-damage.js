/**
 * core/weapon-damage.js — weapon skills scale the damage the server deals
 *
 * SkyMP computes every melee/bow hit on the server (TES5DamageFormula):
 * weapon base damage x target armor penalty, x2 power attack, x0.1 blocked,
 * x1.3 sneak. It never looks at the attacker's skill or perks, so a One-Handed
 * Master whose sword reads 60 in the inventory hit for 19, the same as a
 * novice. The tooltip the player sees is
 *
 *   base x (1 + skill / 200) x (1 + 0.2 x Armsman/Barbarian/Overdraw rank)
 *
 * (rank 0-5, all five at Master), and this module makes the server deal that.
 *
 * How, without changing SkyMP: its formula ends in a conditional stage read
 * from server-settings.json (`damageMultConditionalFormulaSettings`), whose
 * entries multiply a hit when their conditions hold. Conditions can count an
 * item in the attacker's inventory (GetItemCount) and check the weapon's
 * keywords (SkympGetDamageSourceHasKeyword). So each weapon skill has a token:
 * a vanilla non-playable, weightless creature skin that no menu shows. The
 * player carries `steps` of it, and entry k of that skill multiplies by STEP
 * when the count is >= k and the weapon is of that skill: the hit is
 * multiplied by STEP^steps. skills-service.js keeps the count right (login,
 * level-up, tree change); SkyMP saves inventories, and the count is
 * re-asserted at every login anyway.
 *
 * Nothing new is loaded by the client (no plugin, no CRC change): the tokens
 * are Skyrim.esm records, and only the server reads their count.
 */

'use strict';

const gearPenalty = require('./gear-penalty');

/** Each step multiplies by 5%: STEP^23 = 3.07, enough for Master + rank V (3.0). */
const STEP = 1.05;
const MAX_STEPS = 24;

/** Skyrim.esm WeapType keywords. Dawnguard crossbows carry WeapTypeBow. */
const KEYWORDS = Object.freeze({
  WeapTypeSword: 0x1e711,
  WeapTypeWarAxe: 0x1e712,
  WeapTypeDagger: 0x1e713,
  WeapTypeMace: 0x1e714,
  WeapTypeBow: 0x1e715,
  WeapTypeWarhammer: 0x6d930,
  WeapTypeGreatsword: 0x6d931,
  WeapTypeBattleaxe: 0x6d932
});

/** SkyMP's damage source for a punch (TES5DamageFormula IsUnarmedAttack). */
const UNARMED_SOURCE = 0x1f4;

/**
 * Token = non-playable (hidden), weight 0, value 0 Skyrim.esm ARMO, never
 * worn (SkyMP's armor rating only counts worn items). Checked against the
 * server load order: no plugin overrides them.
 */
const WEAPON_SKILLS = Object.freeze({
  one_handed: Object.freeze({
    token: 0x829b4, tokenEditorId: 'SkinFox', rankPrefix: 'armsman',
    keywords: Object.freeze([KEYWORDS.WeapTypeSword, KEYWORDS.WeapTypeWarAxe, KEYWORDS.WeapTypeMace, KEYWORDS.WeapTypeDagger])
  }),
  two_handed: Object.freeze({
    token: 0x829b7, tokenEditorId: 'SkinFoxArctic', rankPrefix: 'barbarian',
    keywords: Object.freeze([KEYWORDS.WeapTypeGreatsword, KEYWORDS.WeapTypeBattleaxe, KEYWORDS.WeapTypeWarhammer])
  }),
  archery: Object.freeze({
    token: 0xe40ba, tokenEditorId: 'SkinMudcrabMedium', rankPrefix: 'overdraw',
    keywords: Object.freeze([KEYWORDS.WeapTypeBow])
  }),
  unarmed: Object.freeze({
    token: 0xe40bb, tokenEditorId: 'SkinMudcrabLarge', rankPrefix: 'brawler',
    sources: Object.freeze([UNARMED_SOURCE])
  })
});

const SETTINGS_KEY = 'damageMultConditionalFormulaSettings';
const ENTRY_PREFIX = 'oathbound_';

function clamp(n, lo, hi) {
  const v = Number(n);
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

/** What the inventory tooltip shows, relative to the weapon's base damage. */
function multiplier(skillValue, ranks = 0) {
  return (1 + clamp(skillValue, 0, 100) / 200) * (1 + 0.2 * clamp(Math.floor(ranks), 0, 5));
}

/** Token count giving the closest STEP^n to the multiplier. */
function stepsFor(mult) {
  const m = Number(mult);
  if (!(m > 1)) return 0;
  return clamp(Math.round(Math.log(m) / Math.log(STEP)), 0, MAX_STEPS);
}

/** Owned power-line ranks (armsman_1..armsman_5) among the owned node codes. */
function ranksOwned(skillCode, ownedNodeCodes) {
  const def = WEAPON_SKILLS[skillCode];
  if (!def || !def.rankPrefix) return 0;
  const owned = new Set(ownedNodeCodes || []);
  let n = 0;
  for (let i = 1; i <= 5; i++) if (owned.has(`${def.rankPrefix}_${i}`)) n++;
  return n;
}

/**
 * Token counts a character should carry.
 * @param {Object<string, {value: number, nodes: string[], bonusPct?: number}>} bySkill weapon skills the character owns
 * @returns {Map<number, number>} token baseId → count (every token listed, 0 when not owned)
 */
function tokenCounts(bySkill) {
  const out = new Map();
  for (const [code, def] of Object.entries(WEAPON_SKILLS)) {
    const s = bySkill && bySkill[code];
    out.set(def.token, s ? stepsFor(multiplier(s.value, ranksOwned(code, s.nodes)) * (1 + (Number(s.bonusPct) || 0) / 100)) : 0);
  }
  return out;
}

function hex(n) {
  return `0x${(n >>> 0).toString(16)}`;
}

function condition(fn, param, comparison, value, logicalOperator) {
  return { function: fn, runsOn: 'Subject', comparison, value, parameter1: param, parameter2: '', logicalOperator };
}

/**
 * The `damageMultConditionalFormulaSettings` object for server-settings.json:
 * per skill, MAX_STEPS entries "count >= k AND (weapon of this skill)".
 * Skyrim condition order: OR binds within a group, AND closes it.
 */
function formulaSettings() {
  const out = {};
  for (const [code, def] of Object.entries(WEAPON_SKILLS)) {
    const weapon = def.keywords
      ? def.keywords.map((kw, i) => condition('SkympGetDamageSourceHasKeyword', hex(kw), '==', 1, i === def.keywords.length - 1 ? 'AND' : 'OR'))
      : def.sources.map((src, i) => condition('SkympGetIsDamageSource', hex(src), '==', 1, i === def.sources.length - 1 ? 'AND' : 'OR'));
    for (let k = 1; k <= MAX_STEPS; k++) {
      out[`${ENTRY_PREFIX}${code}_${String(k).padStart(2, '0')}`] = {
        physicalDamageMultiplier: STEP,
        conditions: [condition('GetItemCount', hex(def.token), '>=', k, 'AND'), ...weapon]
      };
    }
  }
  return { ...out, ...gearPenalty.formulaSettings(ENTRY_PREFIX, Object.values(KEYWORDS)) };
}

/** Are the OATHBOUND entries in these server settings (and current)? */
function settingsInstalled(serverSettings) {
  const have = serverSettings && serverSettings[SETTINGS_KEY];
  if (!have || typeof have !== 'object') return false;
  const want = formulaSettings();
  return Object.keys(want).every(k => canonical(have[k]) === canonical(want[k]));
}

/** JSON with object keys sorted: SkyMP hands settings back with its own key order. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

module.exports = {
  STEP,
  MAX_STEPS,
  KEYWORDS,
  UNARMED_SOURCE,
  WEAPON_SKILLS,
  SETTINGS_KEY,
  ENTRY_PREFIX,
  multiplier,
  stepsFor,
  ranksOwned,
  tokenCounts,
  formulaSettings,
  settingsInstalled
};
