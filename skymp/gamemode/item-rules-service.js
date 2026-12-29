/**
 * item-rules-service.js — staff change an item's skills and tiers in game
 *
 * Each item has a skill and tier to use it (data/gear-tiers.json) and to make
 * it (the tier perk of its recipes). The F8 panel's Skills & tiers tab changes
 * both while the server runs; changes are kept in `item_rules` (migration v70).
 *
 * Use: gear-gate-service.js asks useRule() before the default table.
 *
 * Make: the perk is part of the recipe in every player's own game. For a
 * changed item the original recipe moves to a keyword no bench has, and its
 * copy without the perk (Oathbound_Misc.esp) goes on the bench for players
 * who qualify. The server checks the craft again in allowsCraft().
 *
 * The same tab makes and changes the recipes themselves (item-recipes-service.js).
 *
 * A piece kept for holdstone ranks (core/rank-crafts.js, F8 Holdstones tab) is
 * made only by those ranks: its recipes are hidden from everyone else.
 *
 * Without a staff rule, dragon gear is made at Legendary only and Daedric gear
 * not at all: their recipes are hidden the same way (core/gear-tiers.js rareOf).
 * Ebony is out of the game (gear-tiers.js isOut): no recipe makes, takes or
 * improves it, whatever staff set for the item.
 */

'use strict';

const gearTiers = require('./core/gear-tiers');
const skills = require('./core/skills');
const itemRecipes = require('./item-recipes-service');
const rankCrafts = require('./core/rank-crafts');

const MODULE_ID = 'item-rules';
const PROPERTY = 'itemRules';
const PERMISSION = 'manage_skills';
const TICK_MS = 1500;
const PAGE_SIZE = 40;
const MAX_QUERY = 64;
const PICK_SIZE = 12;
/** Stored skill for "anyone". */
const NONE = 'none';

const ARMOR_USE = Object.freeze(['heavy_armor', 'light_armor', 'mage_armor', 'block']);
const WEAPON_USE = Object.freeze(['one_handed', 'two_handed', 'archery', 'destruction', 'restoration', 'conjuration', 'illusion', 'alteration']);
/** Item type -> skills it can ask for. Other types are never checked when used. */
const USE_SKILLS = Object.freeze({ ARMO: ARMOR_USE, WEAP: WEAPON_USE, AMMO: Object.freeze(['archery']) });
const MAKE_SKILLS = Object.freeze(['metal_worker', 'outfitter', 'carpenter', 'alchemist', 'enchanter', 'farmer', 'innkeeper']);

/** Runs in the owner's game: fills in the blank recipes, puts each listed recipe on the keyword the server chose, and the others back. */
const UPDATE_OWNER_SNIPPET = `
  if (ctx.value && ctx.value.recipes && ctx.sp && ctx.sp.ConstructibleObject && ctx.sp.Keyword && ctx.value.sentAt !== ctx.state.obItemRulesAt) {
    ctx.state.obItemRulesAt = ctx.value.sentAt;
    var moved = ctx.sp.storage['obMovedRecipes'] || {};
    var put = function (recipeId, keywordId) {
      try {
        var recipe = ctx.sp.ConstructibleObject.from(ctx.sp.Game.getFormEx(recipeId));
        var keyword = ctx.sp.Keyword.from(ctx.sp.Game.getFormEx(keywordId));
        if (!recipe || !keyword) return;
        if (!moved[recipeId]) {
          var home = recipe.getWorkbenchKeyword();
          if (!home) return;
          moved[recipeId] = home.getFormID();
        }
        recipe.setWorkbenchKeyword(keyword);
      } catch (e) {}
    };
    var listed = {};
    var broken = {};
    var forms = ctx.value.forms || [];
    var form = function (id) { return ctx.sp.Game.getFormEx(id); };
    for (var f = 0; f < forms.length; f++) {
      var slot = forms[f][0], inputs = forms[f][3];
      broken[slot] = true;
      try {
        var blank = ctx.sp.ConstructibleObject.from(form(slot));
        var result = form(forms[f][1]);
        if (!blank || !result || blank.getNumIngredients() !== inputs.length) continue;
        var missing = false;
        for (var n = 0; n < inputs.length; n++) if (!form(inputs[n][0])) missing = true;
        if (missing) continue;
        blank.setResult(result);
        blank.setResultQuantity(forms[f][2]);
        for (var k = 0; k < inputs.length; k++) {
          blank.setNthIngredient(form(inputs[k][0]), k);
          blank.setNthIngredientQuantity(inputs[k][1], k);
        }
        broken[slot] = false;
      } catch (e) {}
    }
    for (var i = 0; i < ctx.value.recipes.length; i++) {
      if (broken[ctx.value.recipes[i][0]]) continue;
      listed[ctx.value.recipes[i][0]] = true;
      put(ctx.value.recipes[i][0], ctx.value.recipes[i][1]);
    }
    for (var id in moved) {
      if (listed[id]) continue;
      put(Number(id), moved[id]);
      delete moved[id];
    }
    ctx.sp.storage['obMovedRecipes'] = moved;
  }
`;

let _deps = null;
let _timer = null;
let _stored = true;
/** desc -> { use: {skill, tier}|null, make: {skill, tier}|null } */
const _rules = new Map();
/** item base id -> desc, for the items in _rules */
const _ids = new Map();
/** actorId -> { characterId, tiers: {skill: tier index} } last sent */
const _sent = new Map();
let _recipes = null;
/** item base id -> 'dragon' | 'daedric', for the items a recipe makes */
const _gated = new Map();
/** Recipes that make, take or improve something out of the game. The plugin hides those it can; these are the rest. */
let _outRecipes = [];
const LEGENDARY = gearTiers.TIER_KEYS.indexOf('legendary');
let _recipesBuilding = null;
let _items = null;
let _byId = null;

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: () => require('./database'),
    commands: () => require('./commands'),
    skillLevel: (characterId, code) => require('./skills-service').skillLevel(characterId, code),
    canMake: (characterId, desc) => require('./holdstone-service').canMake(characterId, desc),
    makersOf: (desc) => require('./holdstone-service').makersOf(desc),
    recheckGear: (actorId) => require('./gear-gate-service').recheck(actorId),
    buildRecipes: async (api) => {
      const plugins = require('./core/plugin-record-index').pluginsFromServerSettings(api);
      return plugins ? require('./core/recipe-index').build(plugins.files, console.log) : null;
    },
    now: () => Date.now(),
    logger: console,
    ...overrides
  };
  itemRecipes.configure({ mp: _deps.mp, db: _deps.db, logger: _deps.logger, ...(_deps.crafted ? { crafted: _deps.crafted } : {}) });
  return _deps;
}

function deps() {
  return _deps || configure();
}

function descOf(baseId) {
  try { return gearTiers.normalizeDesc(deps().mp().getDescFromId(baseId >>> 0)); } catch { return null; }
}

function tierIndexOf(level) {
  return level > 0 ? skills.tierIndex(level) : 0;
}

// ── rules ──────────────────────────────────────────────────────────────────

/** A staff rule for using the item: undefined = none set, null = anyone. */
function useRule(desc) {
  if (!_rules.size) return undefined;
  const rule = _rules.get(gearTiers.normalizeDesc(desc));
  if (!rule || !rule.use) return undefined;
  return rule.use.skill === NONE ? null : { skill: rule.use.skill, tier: rule.use.tier };
}

function makeRuleOf(itemBaseId) {
  const rule = _rules.get(_ids.get(itemBaseId >>> 0));
  return (rule && rule.make) || null;
}

/** The skill a changed item trains when made, or null when nothing was changed. */
function makeSkill(itemBaseId) {
  const rule = makeRuleOf(itemBaseId);
  return rule && rule.skill !== NONE ? rule.skill : null;
}

/** Asked before the server hands over a crafted item. Only changed items are checked. */
function allowsCraft(actorId, itemBaseId, recipeId) {
  if (recipeId && (itemRecipes.replacement(recipeId) || itemRecipes.isBlank(recipeId))) return false;
  if (gearTiers.isOut(descOf(itemBaseId))) return false;
  if (!rankAllows(actorId, itemBaseId)) return false;
  const rule = makeRuleOf(itemBaseId) || defaultRule(itemBaseId);
  if (!rule || rule.skill === NONE) return true;
  if (rule.off) return false;
  const mine = _sent.get(actorId);
  if (!mine) return true;
  return (mine.tiers[rule.skill] || 0) >= rule.tier;
}

/** False when the item is kept for ranks this player does not hold. */
function rankAllows(actorId, itemBaseId) {
  const desc = descOf(itemBaseId);
  if (!rankCrafts.ranksFor(desc).length) return true;
  const c = deps().commands().getActiveCharacterData(actorId);
  return Boolean(c && c.characterId) && deps().canMake(c.characterId, desc);
}

const rankText = (itemBaseId) => `Only a ${deps().makersOf(descOf(itemBaseId))} can make this.`;

/** A craft was refused: say why, and give the game its real inventory back. */
function refuseCraft(actorId, itemBaseId, recipeId) {
  if (recipeId && itemRecipes.replacement(recipeId)) { undoCraft(actorId, 'This is not made that way any more.'); return; }
  const out = gearTiers.isOut(descOf(itemBaseId));
  if (!out && !rankAllows(actorId, itemBaseId)) { undoCraft(actorId, rankText(itemBaseId)); return; }
  const rule = makeRuleOf(itemBaseId) || defaultRule(itemBaseId);
  undoCraft(actorId, out || !rule || rule.off ? 'This cannot be made.' : `Making this takes ${describe(rule)}.`);
}

function undoCraft(actorId, text) {
  const d = deps();
  try { d.commands().sendNotification(actorId, text); } catch { /* left */ }
  try {
    const api = d.mp();
    api.set(actorId, 'inventory', api.get(actorId, 'inventory'));
  } catch (err) {
    d.logger.error('[item-rules] inventory resync failed:', err.message);
  }
}

/** What an item without a staff rule asks beyond its recipe: dragon Legendary, Daedric never. */
function defaultRule(itemBaseId) {
  const material = _gated.get(itemBaseId >>> 0) || gearTiers.rareOf(descOf(itemBaseId));
  if (material === 'daedric') return { skill: craftOf(itemBaseId), tier: LEGENDARY, off: true };
  if (material === 'dragon') return { skill: craftOf(itemBaseId), tier: LEGENDARY };
  return null;
}

function craftOf(itemBaseId) {
  const r = recipesOf(itemBaseId).find((x) => x.skill);
  return (r && r.skill) || 'metal_worker';
}

function describe(rule) {
  if (!rule || rule.skill === NONE) return 'no skill';
  const skill = skills.getSkill(rule.skill);
  return `${gearTiers.TIER_NAMES[rule.tier]} ${skill ? skill.name : rule.skill}`;
}

function sideFromRow(skill, tier) {
  if (!skill) return null;
  if (skill === NONE) return { skill: NONE, tier: 0 };
  const t = Number(tier);
  return skills.getSkill(skill) && Number.isInteger(t) && gearTiers.TIER_KEYS[t] ? { skill, tier: t } : null;
}

async function load() {
  _rules.clear();
  _ids.clear();
  let rows = [];
  try {
    rows = await deps().db().query('SELECT item_desc, use_skill, use_tier, make_skill, make_tier FROM item_rules');
    _stored = true;
  } catch (err) {
    _stored = false;
    deps().logger.error('[item-rules] Could not read item_rules (run migration v70):', err.message);
  }
  for (const r of rows || []) remember(r.item_desc, { use: sideFromRow(r.use_skill, r.use_tier), make: sideFromRow(r.make_skill, r.make_tier) });
  return _rules.size;
}

function remember(rawDesc, rule) {
  const desc = gearTiers.normalizeDesc(rawDesc);
  if (!desc) return;
  for (const [id, d] of _ids) if (d === desc) _ids.delete(id);
  if (!rule.use && !rule.make) { _rules.delete(desc); return; }
  _rules.set(desc, rule);
  try {
    const id = deps().mp().getIdFromDesc(desc) >>> 0;
    if (id) _ids.set(id, desc);
  } catch { /* the plugin is not loaded any more */ }
}

async function save(desc, rule, accountId) {
  if (!_stored) return;
  if (!rule.use && !rule.make) {
    await deps().db().query('DELETE FROM item_rules WHERE item_desc = ?', [desc]);
    return;
  }
  const values = [rule.use && rule.use.skill, rule.use && rule.use.tier, rule.make && rule.make.skill, rule.make && rule.make.tier, accountId || null];
  await deps().db().query(
    `INSERT INTO item_rules (item_desc, use_skill, use_tier, make_skill, make_tier, updated_by) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE use_skill = VALUES(use_skill), use_tier = VALUES(use_tier), make_skill = VALUES(make_skill), make_tier = VALUES(make_tier), updated_by = VALUES(updated_by)`,
    [desc, ...values]
  );
}

// ── recipes ────────────────────────────────────────────────────────────────

function recipes() {
  if (_recipes) return Promise.resolve(_recipes);
  if (!_recipesBuilding) {
    _recipesBuilding = Promise.resolve(deps().buildRecipes(deps().mp()))
      .then((r) => {
        _recipes = r;
        _outRecipes = r ? dropOut(r) : [];
        itemRecipes.setIndex(r);
        _gated.clear();
        for (const id of r ? r.byItem.keys() : []) {
          const material = gearTiers.rareOf(descOf(id));
          if (material === 'dragon' || material === 'daedric') _gated.set(id, material);
        }
        return r;
      })
      .catch((err) => { deps().logger.error('[item-rules] Could not read the recipes:', err.message); return null; })
      .finally(() => { _recipesBuilding = null; });
  }
  return _recipesBuilding;
}

/** Takes the recipes with something out of the game in them off the list; returns their ids. */
function dropOut(r) {
  const known = new Map();
  const isOut = (id) => { if (!known.has(id)) known.set(id, gearTiers.isOut(descOf(id))); return known.get(id); };
  const uses = (item, x) => isOut(item) || (x.inputs || []).some((i) => isOut(i.baseId));
  const gone = [];
  for (const [item, list] of r.byItem) {
    const left = list.filter((x) => { if (!uses(item, x)) return true; gone.push(x.id); return false; });
    if (left.length) r.byItem.set(item, left); else r.byItem.delete(item);
  }
  for (const [item, x] of r.temper || []) if (uses(item, x)) { gone.push(x.id); r.temper.delete(item); }
  return gone;
}

function recipesOf(itemBaseId) {
  return (_recipes && _recipes.byItem.get(itemBaseId >>> 0)) || [];
}

/** The recipe that improves the item: {id, inputs: [{baseId, count}]}, or null. */
async function temperOf(itemBaseId) {
  const r = await recipes();
  return (r && r.temper && r.temper.get(itemBaseId >>> 0)) || null;
}

/** The same without waiting; undefined until the recipes are read. */
function temperNow(itemBaseId) {
  return _recipes ? (_recipes.temper && _recipes.temper.get(itemBaseId >>> 0)) || null : undefined;
}

/** The skill and tier the plugins ask for: the easiest recipe. Null when nothing makes the item. */
function defaultMake(itemBaseId) {
  const list = recipesOf(itemBaseId);
  if (!list.length) return null;
  const rare = defaultRule(itemBaseId);
  if (rare) return { ...rare, trains: rare.skill, recipes: list.length, mixed: false };
  const best = list.reduce((a, b) => ((b.tier === null ? -1 : b.tier) < (a.tier === null ? -1 : a.tier) ? b : a));
  return { skill: best.tier === null ? NONE : best.skill, tier: best.tier || 0, trains: best.skill, recipes: list.length, mixed: list.some((r) => r.tier !== best.tier || r.skill !== best.skill) };
}

/** What a plugin recipe asks for as things stand. */
function pluginSide(itemBaseId, r) {
  return makeRuleOf(itemBaseId) || defaultRule(itemBaseId) || (r.tier === null ? { skill: NONE, tier: 0 } : { skill: r.skill, tier: r.tier });
}

/**
 * Every recipe of an item as it is in the game now.
 * state: 'plugin' | 'changed' | 'new' | 'off' (taken out) | 'moved' (changed to make something else)
 */
function recipeList(itemBaseId) {
  const out = [];
  const seen = new Set();
  for (const r of recipesOf(itemBaseId)) {
    const own = itemRecipes.replacement(r.id);
    if (!own) { out.push({ state: 'plugin', plugin: r, recipe: r, side: pluginSide(itemBaseId, r) }); continue; }
    seen.add(own);
    if (own.off) out.push({ state: 'off', plugin: r, recipe: r, own, side: { skill: NONE, tier: 0, off: true } });
    else out.push({ state: own.item === itemBaseId ? 'changed' : 'moved', plugin: r, recipe: own, own, side: { skill: own.skill, tier: own.tier } });
  }
  for (const own of itemRecipes.makes(itemBaseId)) {
    if (!seen.has(own)) out.push({ state: own.replaces ? 'changed' : 'new', recipe: own, own, side: { skill: own.skill, tier: own.tier } });
  }
  return out;
}

const making = (list) => list.filter((x) => x.state !== 'off' && x.state !== 'moved');

/** The easiest way to make the item now, or null. */
function madeNow(list) {
  const sides = making(list).map((x) => x.side);
  if (!sides.length) return null;
  const rank = (s) => (s.off ? 99 : s.skill === NONE ? -1 : s.tier);
  const best = sides.reduce((a, b) => (rank(b) < rank(a) ? b : a));
  return { skill: best.skill, tier: best.tier, off: Boolean(best.off), mixed: sides.some((s) => rank(s) !== rank(best) || s.skill !== best.skill) };
}

/** [recipe, keyword] pairs for one player's game. */
function recipesFor(tiers, characterId) {
  const out = tierRecipesFor(tiers);
  if (!_recipes || !_recipes.hiddenKeyword) return out;
  const closed = new Set();
  for (const desc of rankCrafts.items()) {
    if (deps().canMake(characterId, desc)) continue;
    let id = 0;
    try { id = deps().mp().getIdFromDesc(desc) >>> 0; } catch { continue; /* the plugin is not loaded any more */ }
    for (const r of recipesOf(id)) { closed.add(r.id); if (r.copy) closed.add(r.copy); }
  }
  return closed.size ? [...out.filter(([id]) => !closed.has(id)), ...[...closed].map((id) => [id, _recipes.hiddenKeyword])] : out;
}

function tierRecipesFor(tiers) {
  const out = pluginRecipesFor(tiers);
  if (!_recipes || !_recipes.hiddenKeyword) return out;
  const replaced = new Set(itemRecipes.replacedIds());
  if (!replaced.size) return out;
  const copies = new Map();
  for (const list of _recipes.byItem.values()) for (const r of list) if (replaced.has(r.id)) copies.set(r.id, r.copy);
  const gone = new Set([...copies].flat().filter(Boolean));
  return [...out.filter(([id]) => !gone.has(id)), ...[...copies.keys()].map((id) => [id, _recipes.hiddenKeyword])];
}

function pluginRecipesFor(tiers) {
  const out = [];
  if (!_recipes || !_recipes.hiddenKeyword) return out;
  const hidden = _recipes.hiddenKeyword;
  for (const id of _outRecipes) out.push([id, hidden]);
  for (const [id] of _gated) {
    if (makeRuleOf(id)) continue;
    const rule = defaultRule(id);
    if (!rule.off && (tiers[rule.skill] || 0) >= rule.tier) continue;
    for (const r of recipesOf(id)) out.push([r.id, hidden]);
  }
  for (const id of _ids.keys()) {
    const rule = makeRuleOf(id);
    if (!rule) continue;
    const ok = rule.skill === NONE || (tiers[rule.skill] || 0) >= rule.tier;
    for (const r of recipesOf(id)) {
      if (r.copy) out.push([r.id, hidden], [r.copy, ok ? r.bench : hidden]);
      else out.push([r.id, ok ? r.bench : hidden]);
    }
  }
  return out;
}

// ── players ────────────────────────────────────────────────────────────────

async function push(actorId) {
  const d = deps();
  const c = d.commands().getActiveCharacterData(actorId);
  if (!c || !c.characterId) return false;
  const mine = _sent.get(actorId);
  if (mine && mine.characterId === c.characterId && !mine.stale) return false;
  await recipes();
  const tiers = {};
  for (const code of MAKE_SKILLS) tiers[code] = tierIndexOf(Number(await d.skillLevel(c.characterId, code)) || 0);
  const view = itemRecipes.viewFor(tiers, (itemId) => d.canMake(c.characterId, descOf(itemId)));
  const list = [...recipesFor(tiers, c.characterId), ...view.recipes];
  _sent.set(actorId, { characterId: c.characterId, tiers });
  // The last list stays on the character, also over a restart: an empty one
  // is only skipped when there is nothing to take back.
  const last = d.mp().get(actorId, PROPERTY);
  if (!list.length && !(last && last.recipes && last.recipes.length)) return false;
  d.mp().set(actorId, PROPERTY, { sentAt: d.now() + Math.random(), recipes: list, ...(view.forms.length ? { forms: view.forms } : {}) });
  return true;
}

/** A skill level changed: the recipes are worked out again. */
function recheck(actorId) {
  const mine = _sent.get(actorId);
  if (mine) mine.stale = true;
}

/** Who may make what changed for everyone. */
function recheckAll() {
  for (const mine of _sent.values()) mine.stale = true;
}

async function tick() {
  const active = new Set(deps().commands().listActiveActorIds());
  for (const id of _sent.keys()) if (!active.has(id)) _sent.delete(id);
  for (const id of active) {
    try { await push(id); } catch (err) { deps().logger.error('[item-rules] push failed:', err.message); }
  }
}

// ── the F8 tab ─────────────────────────────────────────────────────────────

/** Every named item once, sorted, with its desc. */
async function items(recordIndex) {
  if (_items) return _items;
  const index = await recordIndex.get();
  if (!index) return null;
  const { ITEM_TYPES } = require('./core/plugin-record-index');
  _byId = new Map(index.entries.filter((e) => ITEM_TYPES.includes(e.type)).map((e) => [e.id, e]));
  _items = index.entries
    .filter((e) => ITEM_TYPES.includes(e.type) && e.name)
    .map((e) => ({ baseId: e.id, type: e.type, name: e.name, editorId: e.editorId, plugin: e.plugin, desc: descOf(e.id), search: `${e.name} ${e.editorId || ''}`.toLowerCase() }))
    .filter((e) => e.desc)
    .sort((a, b) => a.name.localeCompare(b.name) || a.baseId - b.baseId);
  return _items;
}

const nameOf = (id) => { const e = _byId && _byId.get(id); return (e && (e.name || e.editorId)) || id.toString(16); };

function recipeRow(itemBaseId, x) {
  const r = x.recipe;
  const out = {
    state: x.state,
    id: x.own ? x.own.id : null,
    replaces: x.plugin ? x.plugin.id : (x.own && x.own.replaces) || null,
    item: x.own && !x.own.off ? x.own.item : itemBaseId,
    count: r.count || 1,
    bench: r.bench,
    benchName: itemRecipes.benchName(r.bench),
    inputs: (r.inputs || []).map((i) => [i.baseId, i.count, nameOf(i.baseId)]),
    skill: x.side.skill,
    tier: x.side.tier,
    never: Boolean(x.side.off),
    limited: Boolean(x.plugin && x.plugin.limited)
  };
  out.itemName = nameOf(out.item);
  return out;
}

const touched = (e) => _rules.has(e.desc) || recipeList(e.baseId).some((x) => x.state !== 'plugin');

function rowOf(e) {
  const list = recipeList(e.baseId);
  const rule = _rules.get(e.desc) || {};
  const dUse = gearTiers.lookup(e.desc);
  return {
    baseId: e.baseId,
    name: e.name,
    type: e.type,
    editorId: e.editorId,
    plugin: e.plugin,
    canUse: Boolean(USE_SKILLS[e.type]),
    use: rule.use || null,
    defaultUse: dUse ? { skill: dUse.skill, tier: dUse.tier } : { skill: NONE, tier: 0 },
    make: rule.make || null,
    defaultMake: defaultMake(e.baseId),
    made: madeNow(list),
    recipes: list.map((x) => recipeRow(e.baseId, x))
  };
}

/** How near a name is to what was typed, 0 best. */
function closeness(e, phrase) {
  const name = e.name.toLowerCase();
  if (name === phrase) return 0;
  return name.startsWith(phrase) ? 1 : name.includes(phrase) ? 2 : 3;
}

/** Benches whose work is listed in the tab: every one but the scroll table (notes, scrolls and paper). */
const craftBenches = () => new Set(itemRecipes.benches().filter(([, name]) => name !== 'Scroll table').map(([id]) => id));
const PAPER = new Set(['BOOK', 'SCRL', 'KEYM']);

/**
 * Without a filter the list holds what a bench makes; gear that no bench makes
 * is under 'use', and an exact FormID finds anything. Food and drink nothing
 * makes are found by name, to give them a recipe.
 * @param {{query?: string, type?: string, show?: string, skill?: string, tier?: number, offset?: number}} q
 *   show: 'all' | 'use' (asks for a skill) | 'make' (a recipe makes it) | 'changed'
 */
async function searchPage(recordIndex, q = {}) {
  await recipes();
  const all = await items(recordIndex);
  if (!all) return null;
  const words = String(q.query || '').toLowerCase().slice(0, MAX_QUERY).split(/\s+/).filter(Boolean);
  const hex = /^0x([0-9a-f]{1,8})$/.exec(words[0] || '');
  const type = typeof q.type === 'string' && q.type ? q.type : null;
  const skill = typeof q.skill === 'string' && q.skill ? q.skill : null;
  const tier = Number.isInteger(q.tier) ? q.tier : null;
  const wants = (side) => side && side.skill !== NONE && (!skill || side.skill === skill) && (tier === null || side.tier === tier);
  const benches = craftBenches();
  const atBench = (e) => !PAPER.has(e.type) && recipeList(e.baseId).some((x) => benches.has(x.recipe.bench));
  const found = all.filter((e) => {
    if (type && e.type !== type) return false;
    if (hex ? e.baseId !== parseInt(hex[1], 16) : !words.every((w) => e.search.includes(w))) return false;
    const show = q.show || 'all';
    if (hex) return true;
    if (show === 'changed') { if (!touched(e)) return false; } else if (show !== 'use' && !atBench(e) && !(show === 'all' && words.length && e.type === 'ALCH')) return false;
    if (show === 'all' && !skill && tier === null) return true;
    const rule = _rules.get(e.desc);
    const dUse = gearTiers.lookup(e.desc);
    const use = USE_SKILLS[e.type] && wants((rule && rule.use) || dUse);
    const ways = making(recipeList(e.baseId));
    const make = ways.some((x) => !x.side.off && wants(x.side));
    if (show === 'use') return Boolean(use);
    if (show === 'make') return skill || tier !== null ? make : ways.length > 0;
    return !skill && tier === null ? true : Boolean(use || make);
  });
  const phrase = words.join(' ');
  if (phrase && !hex) found.sort((a, b) => closeness(a, phrase) - closeness(b, phrase));
  const last = found.length ? Math.floor((found.length - 1) / PAGE_SIZE) * PAGE_SIZE : 0;
  const offset = Math.min(Math.max(0, Math.floor(Number(q.offset) || 0)), last);
  return { results: found.slice(offset, offset + PAGE_SIZE).map(rowOf), total: found.length, offset, pageSize: PAGE_SIZE };
}

/** Items to pick from while a recipe is edited. */
async function pickList(recordIndex, query) {
  const all = await items(recordIndex);
  const words = String(query || '').toLowerCase().slice(0, MAX_QUERY).split(/\s+/).filter(Boolean);
  if (!all || !words.length) return [];
  const hex = /^0x([0-9a-f]{1,8})$/.exec(words[0]);
  const found = all.filter((e) => (hex ? e.baseId === parseInt(hex[1], 16) : words.every((w) => e.search.includes(w))));
  const phrase = words.join(' ');
  return found.sort((a, b) => closeness(a, phrase) - closeness(b, phrase) || a.name.length - b.name.length).slice(0, PICK_SIZE)
    .map((e) => ({ baseId: e.baseId, name: e.name, editorId: e.editorId, plugin: e.plugin, type: e.type }));
}

const MAKE_LIST_SIZE = 40;

/** Armor, clothes and weapons some recipe makes, for the ranks of a holdstone: [{desc, name, type}]. */
async function makeable(recordIndex, query) {
  await recipes();
  const all = await items(recordIndex);
  const words = String(query || '').toLowerCase().slice(0, MAX_QUERY).split(/\s+/).filter(Boolean);
  if (!all || !words.length) return { results: [], total: 0 };
  const found = all.filter((e) => USE_SKILLS[e.type] && words.every((w) => e.search.includes(w)) && making(recipeList(e.baseId)).length);
  const phrase = words.join(' ');
  found.sort((a, b) => closeness(a, phrase) - closeness(b, phrase) || a.name.localeCompare(b.name));
  return { results: found.slice(0, MAKE_LIST_SIZE).map((e) => ({ desc: e.desc, name: e.name, editorId: e.editorId, type: e.type })), total: found.length };
}

/** Names for a list of FormDescs. */
async function namesOf(recordIndex, descs) {
  const all = await items(recordIndex);
  const byDesc = new Map((all || []).map((e) => [e.desc, e.name]));
  return new Map(descs.map((d) => [d, byDesc.get(d) || d]));
}

function changedCount() {
  const ids = new Set(_ids.keys());
  for (const r of itemRecipes.all()) ids.add(r.item);
  return Math.max(ids.size, _rules.size);
}

const label = (code) => { const s = skills.getSkill(code); return s ? s.name : code; };

async function snapshot(recordIndex, q) {
  const page = await searchPage(recordIndex, q);
  return {
    ...(page || { results: [], total: 0, offset: 0, pageSize: PAGE_SIZE, note: 'The item list is not ready yet. Try again in a moment.' }),
    changed: changedCount(),
    stored: _stored,
    recipesStored: itemRecipes.isStored(),
    recipesReady: itemRecipes.ready(),
    maxInputs: itemRecipes.maxInputs(),
    benches: itemRecipes.benches(),
    ...(q && typeof q.pick === 'string' ? { pick: { query: q.pick, results: await pickList(recordIndex, q.pick) } } : {}),
    makeReady: Boolean(_recipes && _recipes.hiddenKeyword),
    tiers: gearTiers.TIER_NAMES,
    useSkills: Object.fromEntries(Object.entries(USE_SKILLS).map(([t, list]) => [t, list.map((c) => [c, label(c)])])),
    makeSkills: MAKE_SKILLS.map((c) => [c, label(c)])
  };
}

/**
 * Sets or clears one side of an item's rule, live.
 * @param {{baseId: number, side: 'use'|'make', skill?: string|null, tier?: number}} change  skill null = back to the default
 * @returns {Promise<{ok: boolean, message: string}>}
 */
async function change(recordIndex, data, accountId) {
  await recipes();
  if (data.action) return changeRecipe(recordIndex, data, accountId);
  const { baseId, side, skill, tier } = data;
  const all = await items(recordIndex);
  const item = all && all.find((e) => e.baseId === Number(baseId));
  if (!item) return { ok: false, message: 'That item is not in the loaded plugins.' };
  if (side !== 'use' && side !== 'make') return { ok: false, message: 'Pick using or making.' };
  const row = rowOf(item);
  if (side === 'use' && !row.canUse) return { ok: false, message: `${item.name} is not worn or wielded, so using it never asks for a skill.` };
  if (side === 'make' && gearTiers.isOut(item.desc)) return { ok: false, message: `${item.name} is out of the game for now, so it cannot be made.` };
  if (side === 'make' && !row.defaultMake) return { ok: false, message: `No recipe makes ${item.name}.` };
  if (side === 'make' && !_recipes.hiddenKeyword) return { ok: false, message: 'Oathbound_Misc.esp is not on this server, so who can make items cannot be changed.' };

  let next = null;
  if (skill !== null && skill !== undefined) {
    const allowed = side === 'use' ? USE_SKILLS[item.type] : MAKE_SKILLS;
    const t = skill === NONE ? 0 : Number(tier);
    if (skill !== NONE && !allowed.includes(skill)) return { ok: false, message: 'That skill does not fit this item.' };
    if (!Number.isInteger(t) || !gearTiers.TIER_KEYS[t]) return { ok: false, message: 'Pick a tier.' };
    next = { skill, tier: t };
    const normal = side === 'use' ? row.defaultUse : row.defaultMake;
    if (normal.skill === next.skill && normal.tier === next.tier && !normal.mixed && !normal.off) next = null;
  }
  const rule = { use: row.use, make: row.make, [side]: next };
  try {
    await save(item.desc, rule, accountId);
  } catch (err) {
    deps().logger.error('[item-rules] save failed:', err.message);
    return { ok: false, message: 'Could not save the change. Nothing was changed.' };
  }
  remember(item.desc, rule);
  if (side === 'make') {
    const picked = skill !== null && skill !== undefined ? { skill, tier: skill === NONE ? 0 : Number(tier) } : null;
    const usual = (r) => {
      const plugin = r.replaces && recipesOf(item.baseId).find((x) => x.id === r.replaces);
      if (!plugin) return null;
      const s = pluginSide(item.baseId, plugin);
      return { skill: s.skill, tier: s.tier };
    };
    try {
      await itemRecipes.setSkills(item.baseId, (r) => picked || usual(r), accountId);
    } catch (err) {
      deps().logger.error('[item-rules] save failed:', err.message);
      pushAll();
      return { ok: false, message: 'Saved for the plugin recipes, but not for the ones staff made. Try again.' };
    }
  }
  for (const id of deps().commands().listActiveActorIds()) {
    if (side === 'make') recheck(id);
    else deps().recheckGear(id);
  }
  if (side === 'make') tick().catch(() => {});
  const inUse = next || (side === 'use' ? row.defaultUse : row.defaultMake);
  if (inUse.off) return { ok: true, message: `${item.name} cannot be made (default).` };
  const now = describe(inUse);
  const kept = _stored ? '' : ' It is lost on restart until migration v70 is run.';
  return { ok: true, message: `${side === 'use' ? 'Using' : 'Making'} ${item.name} now takes ${now}${next ? '' : ' (default)'}.${kept}` };
}

function pushAll() {
  for (const id of deps().commands().listActiveActorIds()) recheck(id);
  tick().catch(() => {});
}

/** action: 'recipe:save' (data.recipe), 'recipe:off' or 'recipe:reset' (data.recipe {id?, replaces?}) */
async function changeRecipe(recordIndex, data, accountId) {
  const all = await items(recordIndex);
  if (!all) return { ok: false, message: 'The item list is not ready yet. Try again in a moment.' };
  const known = { isItem: (id) => _byId.has(id), makeSkills: MAKE_SKILLS };
  let r;
  try {
    if (data.action === 'recipe:save') r = await itemRecipes.save(data.recipe, known, accountId);
    else if (data.action === 'recipe:off') r = await itemRecipes.remove(data.recipe, accountId);
    else if (data.action === 'recipe:reset') r = await itemRecipes.reset(data.recipe);
    else return { ok: false, message: 'Nothing to change.' };
  } catch (err) {
    deps().logger.error('[item-rules] recipe not saved:', err.message);
    return { ok: false, message: 'Could not save the recipe. Nothing was changed.' };
  }
  if (!r.ok) return r;
  pushAll();
  const x = r.recipe;
  const kept = itemRecipes.isStored() ? '' : ' It is lost on restart until migration v80 is run.';
  if (data.action === 'recipe:off') return { ok: true, message: `That recipe for ${nameOf(x.item)} is out of the game.${kept}` };
  if (data.action === 'recipe:reset') return { ok: true, message: `That recipe for ${nameOf(x.item)} is back as it was.${kept}` };
  const inputs = x.inputs.map((i) => `${i.count} ${nameOf(i.baseId)}`).join(', ');
  return { ok: true, message: `${x.count > 1 ? `${x.count} ` : ''}${nameOf(x.item)} from ${inputs} at the ${itemRecipes.benchName(x.bench).toLowerCase()}: ${x.skill === NONE ? 'anyone' : describe(x)}.${kept}` };
}

/** mp.onCraftRequest: every craft, before the server module looks at the plugins. */
function onCraftRequest(actorId, itemBaseId, inputs, keywords) {
  const mine = _sent.get(actorId);
  return itemRecipes.onCraftRequest(actorId, itemBaseId, inputs, keywords, mine && mine.tiers, (itemId) => rankAllows(actorId, itemId), (why, r) => {
    undoCraft(actorId, why === 'rank' ? rankText(r.item) : why === 'skill' ? `Making this takes ${describe(r)}.` : 'You do not have the materials.');
  });
}

/** Staff rules for the inventory's TIER and SKILL columns: base id -> [tier, skill, tier name, skill name]. */
function useView() {
  const out = {};
  for (const [id, desc] of _ids) {
    const rule = _rules.get(desc);
    if (!rule || !rule.use) continue;
    out[id] = rule.use.skill === NONE ? [-1, '', '', ''] : [rule.use.tier, rule.use.skill, gearTiers.TIER_NAMES[rule.use.tier], label(rule.use.skill)];
  }
  return out;
}

// ── lifecycle ──────────────────────────────────────────────────────────────

async function initialize(overrides = {}) {
  configure(overrides);
  const api = deps().mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
    api.onCraftRequest = (...args) => {
      try { return onCraftRequest(...args); } catch (err) { deps().logger.error('[item-rules] craft failed:', err.message); return undefined; }
    };
  }
  const n = await load();
  await itemRecipes.load();
  const lowered = [..._rules].filter(([desc, rule]) => { const e = gearTiers.lookup(desc); return e && rule.use && (rule.use.skill === NONE || rule.use.tier < e.tier); });
  if (lowered.length) deps().logger.log(`[item-rules] Staff rules let these be used below their own tier (F8, Skills & tiers, Changed): ${lowered.map(([desc, rule]) => `${desc} ${rule.use.skill === NONE ? 'anyone' : gearTiers.TIER_NAMES[rule.use.tier]}`).join(', ')}`);
  recipes().then((r) => {
    if (r) deps().logger.log(`[item-rules] ${n} changed item(s), ${itemRecipes.size()} staff recipe(s); ${r.byItem.size} items can be made${r.hiddenKeyword ? '' : ' (Oathbound_Misc.esp missing: who can make them cannot be changed)'}${itemRecipes.ready() ? '' : ' (no blank recipes in Oathbound_Misc.esp: recipes cannot be changed)'}.`);
  });
  if (_timer) clearInterval(_timer);
  _timer = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _sent.clear();
  const api = _deps && _deps.mp();
  if (api && api.onCraftRequest) api.onCraftRequest = undefined;
}

function _resetForTest() {
  shutdown();
  _rules.clear();
  _ids.clear();
  _recipes = null;
  _gated.clear();
  _outRecipes = [];
  _recipesBuilding = null;
  _items = null;
  _byId = null;
  itemRecipes._resetForTest();
  _stored = true;
  _deps = null;
}

module.exports = {
  MODULE_ID, PROPERTY, PERMISSION, NONE, UPDATE_OWNER_SNIPPET, MAKE_SKILLS, USE_SKILLS,
  configure, initialize, shutdown, load, tick, recheck, recheckAll, makeable, namesOf,
  useRule, useView, makeSkill, temperOf, temperNow, allowsCraft, refuseCraft, onCraftRequest, searchPage, snapshot, change, _resetForTest
};
