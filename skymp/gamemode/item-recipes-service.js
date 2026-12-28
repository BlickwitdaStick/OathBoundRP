/**
 * item-recipes-service.js — recipes staff make or change in game
 *
 * Kept in `item_recipes` (migration v80). Each one is shown through a blank
 * recipe of Oathbound_Misc.esp that the player's own game fills in, on the
 * game's own benches; the plugin recipe it stands in for is hidden.
 * item-rules-service.js sends them to the players and owns the F8 tab.
 *
 * The server module knows only the recipes in the plugins, so it asks
 * mp.onCraftRequest first and the craft is settled here.
 */

'use strict';

const gearTiers = require('./core/gear-tiers');
const skills = require('./core/skills');
const craftSkills = require('./core/craft-skills');

const NONE = 'none';
const MAX_COUNT = 999;
const GOLD = 0xf;
const TEMPER_BENCH = /^(CraftingSmithingSharpeningWheel|CraftingSmithingArmorTable)$/i;

/** The benches staff can pick, by keyword. */
const BENCHES = Object.freeze([
  ['CraftingSmithingForge', 'Forge'], ['CraftingSmithingSkyforge', 'Skyforge'], ['CraftingSmelter', 'Smelter'],
  ['CraftingTanningRack', 'Tanning rack'], ['MCE_CraftingLoom', 'Loom'], ['OB_CraftingCarpentryBench', 'Carpentry bench'],
  ['OB_CraftingCharcoalKiln', 'Charcoal kiln'], ['CraftingCookpot', 'Cooking pot'], ['BYOHCraftingOven', 'Oven'],
  ['BrewCrafting', 'Brewing'], ['isGrainMill', 'Grain mill'], ['MAG_TableStaffEnchanter', 'Staff table'],
  ['MAG_TableScrollEnchanter', 'Scroll table'], ['DLC1CraftingDawnguard', 'Dawnguard forge'],
  ['DLC1LD_CraftingForgeAetherium', 'Aetherium forge']
]);
const BENCH_NAMES = new Map(BENCHES);

let _deps = null;
let _stored = true;
let _index = null;
/** row id -> recipe: { id, item, count, bench, inputs, skill, tier, replaces, off, slot } */
const _rows = new Map();
/** plugin recipe id -> recipe */
const _replacing = new Map();
let _tempId = -1;

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: () => require('./database'),
    /** Skill EXP and crafter perks for one craft. */
    crafted: (actorId, recipe) => require('./skills-service').handleCraft(actorId, recipe.item, recipe.count, 0, {
      skill: recipe.skill !== NONE ? recipe.skill : craftSkills.skillFromBench(benchEditorId(recipe.bench)),
      benchEditorId: benchEditorId(recipe.bench),
      inputs: recipe.inputs
    }),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

const descOf = (id) => deps().mp().getDescFromId(id >>> 0);

function idOf(desc) {
  try { return deps().mp().getIdFromDesc(desc) >>> 0; } catch { return 0; }
}

const isOut = (id) => { try { return gearTiers.isOut(gearTiers.normalizeDesc(descOf(id))); } catch { return false; } };

const benchEditorId = (id) => (_index && _index.benches && _index.benches.get(id)) || null;

function benchName(id) {
  const editorId = benchEditorId(id);
  return BENCH_NAMES.get(editorId) || editorId || id.toString(16);
}

/** [keyword id, name] of the benches on this server. */
function benches() {
  if (!_index || !_index.benches) return [];
  const byEditorId = new Map([..._index.benches].map(([id, e]) => [e, id]));
  return BENCHES.filter(([e]) => byEditorId.has(e)).map(([e, name]) => [byEditorId.get(e), name]);
}

const ready = () => Boolean(_index && _index.hiddenKeyword && _index.blanks && _index.blanks.size);
const maxInputs = () => (ready() ? Math.max(..._index.blanks.keys()) : 0);

// ── the list ───────────────────────────────────────────────────────────────

function fromRow(r) {
  let list;
  try { list = JSON.parse(r.ingredients); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const tier = Number(r.tier);
  const recipe = {
    id: Number(r.id),
    item: idOf(r.item_desc),
    count: Number(r.item_count) || 1,
    bench: idOf(r.bench_desc),
    inputs: list.map((x) => ({ baseId: idOf(x[0]), count: Number(x[1]) })),
    skill: r.skill,
    tier,
    replaces: r.replaces ? idOf(r.replaces) : null,
    off: Boolean(Number(r.off)),
    slot: null
  };
  if (r.replaces && !recipe.replaces) return null;
  if (recipe.off) return recipe.replaces ? recipe : null;
  const good = recipe.item && recipe.bench && recipe.inputs.length && recipe.inputs.every((i) => i.baseId && i.count > 0)
    && (recipe.skill === NONE || (skills.getSkill(recipe.skill) && gearTiers.TIER_KEYS[tier]));
  return good ? recipe : null;
}

async function load() {
  _rows.clear();
  _replacing.clear();
  let rows = [];
  try {
    rows = await deps().db().query('SELECT id, replaces, off, item_desc, item_count, bench_desc, ingredients, skill, tier FROM item_recipes ORDER BY id');
    _stored = true;
  } catch (err) {
    _stored = false;
    deps().logger.error('[item-recipes] Could not read item_recipes (run migration v80):', err.message);
  }
  for (const r of rows || []) {
    const recipe = fromRow(r);
    if (recipe) keep(recipe);
    else deps().logger.error(`[item-recipes] Recipe ${r.id} for ${r.item_desc} is left out: something in it is not in the loaded plugins.`);
  }
  assign();
  return _rows.size;
}

/** The recipes of the plugins were read. */
function setIndex(index) {
  _index = index;
  assign();
}

function keep(recipe) {
  _rows.set(recipe.id, recipe);
  if (recipe.replaces) _replacing.set(recipe.replaces, recipe);
}

function drop(recipe) {
  _rows.delete(recipe.id);
  if (recipe.replaces) _replacing.delete(recipe.replaces);
}

function freeSlot(size) {
  const used = new Set([..._rows.values()].map((r) => r.slot));
  return ((ready() && _index.blanks.get(size)) || []).find((id) => !used.has(id)) || null;
}

function assign() {
  if (!ready()) return;
  for (const r of _rows.values()) {
    if (r.off || r.slot) continue;
    r.slot = freeSlot(r.inputs.length);
    if (!r.slot) deps().logger.error(`[item-recipes] No blank recipe with ${r.inputs.length} ingredients is left for recipe ${r.id}.`);
  }
}

/** What stands in for a plugin recipe, or null. */
const replacement = (recipeId) => _replacing.get(recipeId >>> 0) || null;
/** The staff recipes that make an item. */
const makes = (itemId) => [..._rows.values()].filter((r) => !r.off && r.item === itemId >>> 0);
const active = () => [..._rows.values()].filter((r) => !r.off && r.slot && !isOut(r.item) && !r.inputs.some((i) => isOut(i.baseId)));
const replacedIds = () => [..._replacing.keys()];
const isBlank = (recipeId) => Boolean(_index && _index.blanks && [..._index.blanks.values()].some((l) => l.includes(recipeId >>> 0)));

const allowed = (recipe, tiers) => recipe.skill === NONE || (Boolean(tiers) && (tiers[recipe.skill] || 0) >= recipe.tier);

/** For one player's game: [recipe, keyword] pairs, and what to write in the blanks. */
function viewFor(tiers, may = () => true) {
  const benchesOut = [];
  const forms = [];
  for (const r of active()) {
    if (!allowed(r, tiers) || !may(r.item)) continue;
    benchesOut.push([r.slot, r.bench]);
    forms.push([r.slot, r.item, r.count, r.inputs.map((i) => [i.baseId, i.count])]);
  }
  return { recipes: benchesOut, forms };
}

// ── changes ────────────────────────────────────────────────────────────────

const whole = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
const sameInputs = (a, b) => a.length === b.length && a.every((x) => b.some((y) => y.baseId === x.baseId && y.count === x.count));

/**
 * @param {object} raw from the panel: {id?, replaces?, item, count, bench, inputs: [[id, count]], skill, tier}
 * @param {{isItem: (id: number) => boolean, makeSkills: string[]}} known
 * @returns {{recipe?: object, error?: string}}
 */
function read(raw, known) {
  if (!raw || typeof raw !== 'object') return { error: 'Nothing to save.' };
  if (!ready()) return { error: 'The Oathbound_Misc.esp on this server has no blank recipes, so recipes cannot be changed.' };
  const old = raw.id ? _rows.get(Number(raw.id)) : null;
  if (raw.id && !old) return { error: 'That recipe is gone. Search again.' };
  const replaces = old ? old.replaces : (Number(raw.replaces) >>> 0) || null;
  if (replaces && !pluginRecipe(replaces)) return { error: 'That recipe is not in the loaded plugins.' };
  const item = Number(raw.item) >>> 0;
  if (!known.isItem(item)) return { error: 'Pick what it makes.' };
  if (!whole(raw.count, MAX_COUNT)) return { error: `It can make 1 to ${MAX_COUNT}.` };
  const bench = Number(raw.bench) >>> 0;
  const before = old || (replaces && pluginRecipe(replaces));
  if (!benches().some(([id]) => id === bench) && !(before && before.bench === bench)) return { error: 'Pick a bench.' };
  if (TEMPER_BENCH.test(benchEditorId(bench) || '')) return { error: 'Pick a bench.' };
  const list = Array.isArray(raw.inputs) ? raw.inputs : [];
  if (!list.length) return { error: 'Add at least one ingredient.' };
  if (list.length > maxInputs()) return { error: `A recipe takes at most ${maxInputs()} different ingredients.` };
  const inputs = [];
  for (const x of list) {
    const baseId = Number(x && x[0]) >>> 0;
    const count = Number(x && x[1]);
    if (!known.isItem(baseId)) return { error: 'One of the ingredients is not in the loaded plugins.' };
    if (!whole(count, MAX_COUNT)) return { error: `Each ingredient needs 1 to ${MAX_COUNT}.` };
    if (inputs.some((i) => i.baseId === baseId)) return { error: 'An ingredient is listed twice.' };
    if (baseId === item) return { error: 'An item cannot be its own ingredient.' };
    inputs.push({ baseId, count });
  }
  if (item === GOLD || inputs.some((i) => i.baseId === GOLD)) return { error: 'Gold cannot be made or used up by a recipe.' };
  if (isOut(item) || inputs.some((i) => isOut(i.baseId))) return { error: 'Ebony is out of the game for now, so no recipe can make or use it.' };
  const skill = raw.skill;
  const tier = skill === NONE ? 0 : Number(raw.tier);
  if (skill !== NONE && !known.makeSkills.includes(skill)) return { error: 'Pick a skill.' };
  if (!Number.isInteger(tier) || !gearTiers.TIER_KEYS[tier]) return { error: 'Pick a tier.' };

  const recipe = { id: old ? old.id : null, item, count: raw.count, bench, inputs, skill, tier, replaces, off: false, slot: null };
  const mine = old || (replaces && replacement(replaces));
  const twin = [..._rows.values()].some((r) => r !== mine && !r.off && r.item === item && r.bench === bench && sameInputs(r.inputs, inputs))
    || pluginRecipes(item).some((r) => r.id !== replaces && !replacement(r.id) && r.bench === bench && sameInputs(r.inputs, inputs));
  if (twin) return { error: 'The same item is already made from the same things at that bench. Change that recipe instead.' };
  return { recipe };
}

const pluginRecipes = (item) => (_index && _index.byItem.get(item >>> 0)) || [];
const pluginRecipe = (id) => { for (const l of _index ? _index.byItem.values() : []) for (const r of l) if (r.id === id) return r; return null; };

async function write(recipe, accountId) {
  if (!_stored) return recipe.id || _tempId--;
  const values = [recipe.off ? 1 : 0, descOf(recipe.item), recipe.count, descOf(recipe.bench), JSON.stringify(recipe.inputs.map((i) => [descOf(i.baseId), i.count])), recipe.skill, recipe.tier, accountId || null];
  if (recipe.id) {
    await deps().db().query('UPDATE item_recipes SET off = ?, item_desc = ?, item_count = ?, bench_desc = ?, ingredients = ?, skill = ?, tier = ?, updated_by = ? WHERE id = ?', [...values, recipe.id]);
    return recipe.id;
  }
  const res = await deps().db().query('INSERT INTO item_recipes (off, item_desc, item_count, bench_desc, ingredients, skill, tier, updated_by, replaces) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [...values, recipe.replaces ? descOf(recipe.replaces) : null]);
  return Number(res.insertId);
}

/** Changes run one after the other, so two staff members cannot take the same blank or row. */
let _queue = Promise.resolve();
function inTurn(fn) {
  const run = _queue.then(fn);
  _queue = run.catch(() => {});
  return run;
}

/** Saves a recipe and puts it in force. Resolves to {ok, message?}. */
function save(raw, known, accountId) {
  return inTurn(async () => {
    const { recipe, error } = read(raw, known);
    if (error) return { ok: false, message: error };
    const old = (recipe.id && _rows.get(recipe.id)) || (recipe.replaces && replacement(recipe.replaces)) || null;
    if (old) recipe.id = old.id;
    recipe.slot = old && old.slot && old.inputs.length === recipe.inputs.length ? old.slot : freeSlot(recipe.inputs.length);
    if (!recipe.slot) return { ok: false, message: `No room is left for recipes with ${recipe.inputs.length} ingredients.` };
    recipe.id = await write(recipe, accountId);
    if (old) drop(old);
    keep(recipe);
    return { ok: true, recipe };
  });
}

/** Takes a plugin recipe out of the game, or deletes a new one. */
function remove(raw, accountId) {
  return inTurn(async () => {
    const own = raw && raw.id ? _rows.get(Number(raw.id)) : null;
    const replaces = own ? own.replaces : Number(raw && raw.replaces) >>> 0;
    if (own && !own.replaces) return erase(own);
    const plugin = replaces && pluginRecipe(replaces);
    if (!plugin) return { ok: false, message: 'That recipe is gone. Search again.' };
    const old = replacement(replaces);
    const item = itemOf(plugin);
    const recipe = { id: old ? old.id : null, item, count: plugin.count || 1, bench: plugin.bench, inputs: [], skill: NONE, tier: 0, replaces, off: true, slot: null };
    recipe.id = await write(recipe, accountId);
    if (old) drop(old);
    keep(recipe);
    return { ok: true, recipe };
  });
}

/** Puts a plugin recipe back as it was. */
function reset(raw) {
  return inTurn(async () => {
    const own = raw && raw.id ? _rows.get(Number(raw.id)) : null;
    if (!own || !own.replaces) return { ok: false, message: 'That recipe is gone. Search again.' };
    return erase(own);
  });
}

async function erase(recipe) {
  if (_stored) await deps().db().query('DELETE FROM item_recipes WHERE id = ?', [recipe.id]);
  drop(recipe);
  return { ok: true, recipe };
}

function itemOf(plugin) {
  for (const [item, l] of _index.byItem) if (l.includes(plugin)) return item;
  return 0;
}

/** A change to who can make an item covers its staff recipes too. `pick` gives {skill, tier} or null to leave one. */
function setSkills(itemId, pick, accountId) {
  return inTurn(async () => {
    for (const r of makes(itemId)) {
      const next = pick(r);
      if (!next || (next.skill === r.skill && next.tier === r.tier)) continue;
      await write({ ...r, ...next }, accountId);
      Object.assign(r, { skill: next.skill, tier: next.tier });
    }
  });
}

// ── crafting ───────────────────────────────────────────────────────────────

function totals(list) {
  const out = new Map();
  for (const x of list || []) {
    const id = Number(x && x.baseId) >>> 0;
    const n = Number(x && x.count);
    if (id && n > 0) out.set(id, (out.get(id) || 0) + n);
  }
  return out;
}

const has = (sent, inputs) => inputs.length > 0 && inputs.every((i) => sent.get(i.baseId) === i.count);

/**
 * The staff recipe a craft is, or null. The client can report a leftover item
 * next to the real ingredients, so when nothing fits exactly the fullest
 * recipe that is covered counts.
 */
function match(resultId, sent, keywords, tiers) {
  const at = (r) => !keywords || keywords.includes(r.bench);
  const fit = active().filter((r) => r.item === resultId && at(r) && has(sent, r.inputs))
    .sort((a, b) => b.inputs.length - a.inputs.length || Number(allowed(b, tiers)) - Number(allowed(a, tiers)));
  if (!fit.length) return null;
  if (fit[0].inputs.length === sent.size) return fit[0];
  const plugin = pluginRecipes(resultId).some((r) => !replacement(r.id) && at(r) && r.inputs.length === sent.size && has(sent, r.inputs));
  return plugin ? null : fit[0];
}

const plain = (e) => Object.entries(e).every(([k, v]) => k === 'baseId' || k === 'count' || !v);
const worn = (e) => Boolean(e.worn || e.wornLeft);

/** The inventory after the craft, or null when something is missing. */
function settle(entries, recipe) {
  const next = entries.map((e) => ({ ...e }));
  for (const i of recipe.inputs) {
    let left = i.count;
    const mine = next.filter((e) => e.baseId >>> 0 === i.baseId && e.count > 0).sort((a, b) => Number(worn(a)) - Number(worn(b)) || Number(plain(b)) - Number(plain(a)));
    for (const e of mine) {
      const n = Math.min(left, e.count);
      e.count -= n;
      left -= n;
    }
    if (left > 0) return null;
  }
  const pile = next.find((e) => e.baseId >>> 0 === recipe.item && e.count > 0 && plain(e));
  if (pile) pile.count += recipe.count; else next.push({ baseId: recipe.item, count: recipe.count });
  return next.filter((e) => e.count > 0);
}

/**
 * mp.onCraftRequest. False: settled or refused here. Undefined: not a staff
 * recipe, the server module goes on with the ones in the plugins.
 * @param {(why: 'rank'|'skill'|'materials', recipe: object) => void} refuse
 */
function onCraftRequest(actorId, resultId, inputs, keywords, tiers, may, refuse) {
  const recipe = match(resultId >>> 0, totals(inputs), Array.isArray(keywords) ? keywords.map((k) => k >>> 0) : null, tiers);
  if (!recipe) return undefined;
  if (!may(recipe.item)) { refuse('rank', recipe); return false; }
  if (!allowed(recipe, tiers)) { refuse('skill', recipe); return false; }
  const api = deps().mp();
  const inv = api.get(actorId, 'inventory') || { entries: [] };
  const entries = settle(inv.entries || [], recipe);
  if (!entries) { refuse('materials', recipe); return false; }
  api.set(actorId, 'inventory', { ...inv, entries });
  try { deps().crafted(actorId, recipe); } catch (err) { deps().logger.error('[item-recipes] craft EXP failed:', err.message); }
  return false;
}

function _resetForTest() {
  _rows.clear();
  _replacing.clear();
  _index = null;
  _stored = true;
  _tempId = -1;
  _queue = Promise.resolve();
  _deps = null;
}

module.exports = {
  NONE, BENCHES, configure, load, setIndex, ready, maxInputs, benches, benchName, isBlank,
  replacement, replacedIds, makes, allowed, viewFor, save, remove, reset, setSkills, onCraftRequest,
  isStored: () => _stored, size: () => _rows.size, all: () => [..._rows.values()], _resetForTest
};
