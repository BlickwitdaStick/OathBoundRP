/**
 * core/craft-skills.js — which profession a crafting recipe trains
 *
 * The server fires `mp.onCraft(actorId, itemBaseId, count, recipeId)` after a
 * craft at any workbench (forge, smelter, tanning rack, cooking pot, …).
 * The recipe is a COBJ record. Oathbound_Armor.esp gates its recipes with
 * HasPerk OB_<Skill>_<Tier>, which names the skill exactly; recipes without
 * one fall back to the workbench keyword (BNAM).
 */

'use strict';

const gearTiers = require('./gear-tiers');

const HAS_PERK = 448;

/** OB_Metalworking_Novice → metal_worker (from gear-tiers' craft skills). */
const PERK_SKILL = Object.freeze(Object.fromEntries(
  Object.entries(gearTiers.CRAFT_SKILLS).map(([code, name]) => [name.toLowerCase(), code])
));
const TIER_PERK_RE = /^OB_([A-Za-z]+)_(?:Novice|Apprentice|Adept|Expert|Master)$/;

/** Workbench keyword editor id → skill, for recipes without a tier perk. */
const BENCH_SKILLS = Object.freeze([
  [/^(CraftingSmelter|CraftingSmithing|DLC1CraftingDawnguard|DLC1LD_CraftingForge)/i, 'metal_worker'],
  [/^(CraftingTanningRack|MCE_CraftingLoom|CoSWheelCrafting)/i, 'outfitter'],
  [/^(OB_CraftingCarpentry|OB_CraftingCharcoal|BYOHBuildingCarpenter|BYOHBuildingDrafting)/i, 'carpenter'],
  [/^isGrainMill/i, 'farmer'],
  [/(Cookpot|CraftingOven|Cooking|Brew)/i, 'innkeeper'],
  [/(StaffEnchanter|ScrollEnchanter)/i, 'enchanter']
]);

/** EXP for one craft, whatever it makes. */
const CRAFT_EXP = 10;

function skillFromPerks(perkEditorIds) {
  for (const id of perkEditorIds || []) {
    const m = TIER_PERK_RE.exec(String(id || ''));
    if (m && PERK_SKILL[m[1].toLowerCase()]) return PERK_SKILL[m[1].toLowerCase()];
  }
  return null;
}

function skillFromBench(benchEditorId) {
  const id = String(benchEditorId || '');
  if (!id) return null;
  for (const [re, skill] of BENCH_SKILLS) if (re.test(id)) return skill;
  return null;
}

function skillForRecipe(recipe) {
  if (!recipe) return null;
  return skillFromPerks(recipe.perkEditorIds) || skillFromBench(recipe.benchEditorId);
}

function u32(data, at) {
  if (!data || data.length < at + 4) return null;
  return (data[at] | (data[at + 1] << 8) | (data[at + 2] << 16) | (data[at + 3] << 24)) >>> 0;
}

function u16(data, at) {
  if (!data || data.length < at + 2) return null;
  return data[at] | (data[at + 1] << 8);
}

/**
 * Reads a recipe's workbench and tier perks.
 * @param {number} recipeId global form id of the COBJ
 * @param {(id: number) => object} lookupRecord mp.lookupEspmRecordById
 * @returns {{editorId: string|null, benchEditorId: string|null, perkEditorIds: string[]}|null}
 */
function readRecipe(recipeId, lookupRecord) {
  const res = lookupRecord(recipeId >>> 0);
  const rec = res && res.record;
  if (!rec || rec.type !== 'COBJ' || !Array.isArray(rec.fields)) return null;
  const toGlobal = (local) => {
    if (typeof res.toGlobalRecordId !== 'function') return local;
    try {
      const g = res.toGlobalRecordId(local);
      return Number.isFinite(g) ? g >>> 0 : local;
    } catch (_) {
      return local;
    }
  };
  const editorIdOf = (local) => {
    try {
      const r = lookupRecord(toGlobal(local));
      return (r && r.record && r.record.editorId) || null;
    } catch (_) {
      return null;
    }
  };
  let benchEditorId = null;
  const perkEditorIds = [];
  for (const f of rec.fields) {
    if (!f) continue;
    if (f.type === 'BNAM') {
      const local = u32(f.data, 0);
      if (local) benchEditorId = editorIdOf(local);
    } else if (f.type === 'CTDA' && u16(f.data, 8) === HAS_PERK) {
      const local = u32(f.data, 12);
      const id = local ? editorIdOf(local) : null;
      if (id) perkEditorIds.push(id);
    }
  }
  return { editorId: rec.editorId || null, benchEditorId, perkEditorIds };
}

module.exports = { CRAFT_EXP, HAS_PERK, BENCH_SKILLS, skillFromPerks, skillFromBench, skillForRecipe, readRecipe };
