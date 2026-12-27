/**
 * gear-care-service.js — gear wears with use and is repaired and improved at the bench
 *
 * Wear: every weapon hit may wear the attacker's weapon and one worn piece of
 * the target (players only). The server keeps the condition on the item itself.
 *
 * Bench: the game's own menu at the grindstone (weapons) and the armor
 * workbench. The game improves the item by itself, a script on the client tells
 * which one, and the server decides what comes of it and takes the materials of
 * its recipe. The client takes over the server's inventory once the menu is
 * closed. Rules: core/gear-care.js.
 *
 * Loot: hands the server the dragon, ebony and Daedric gear (and, while ebony
 * is out of the game, its ore and ingots) that containers, NPCs and the world
 * never give (core/gear-tiers.js rareItems).
 */

'use strict';

const care = require('./core/gear-care');
const gearTiers = require('./core/gear-tiers');
const weaponHits = require('./core/weapon-hit-events');
const skills = require('./core/skills');

const MODULE_ID = 'gear-care';
const SUBSCRIBER = 'gear-care';
const BENCHES = Object.freeze({ '88108:skyrim.esm': 'weapon', 'adb78:skyrim.esm': 'armor' });
const ARMOR_SKILLS = new Set(['heavy_armor', 'light_armor']);
const REACH = 500;
const REPAIR_EXP_SHARE = 0.5;
const EVENT_SOURCE = '_onGearWorked';
const PROPERTY = 'oathboundSmithing';
const SHIELD_SLOT = 0x200;

let _deps = null;
/** baseDesc of a placed object -> 'weapon' | 'armor' | null */
const _kinds = new Map();
/** baseId -> it has a recipe at a bench */
const _wears = new Map();
/** actorId -> { characterId, benchId, kind }: the bench last used */
const _open = new Map();
/** actorId -> the work before, still being done */
const _queue = new Map();

/** The menu's own offer depends on the Smithing value of the player's game. */
const UPDATE_OWNER = `
  if (ctx.value && ctx.state.smithingAt !== ctx.value.at) {
    ctx.state.smithingAt = ctx.value.at;
    var p = ctx.sp.Game.getPlayer();
    if (p) p.setActorValue('Smithing', ctx.value.level);
  }
`;

/** With the menu open at one of the two benches: reports an item whose quality went up. */
const SOURCE_SNIPPET = `
  var obBefore = null, obLast = 0;
  var obRead = function () {
    var out = {};
    (ctx.sp.getExtraContainerChanges(0x14) || []).forEach(function (c) {
      (c.extendDataList || []).forEach(function (list) {
        var health = 1, count = 1;
        (list || []).forEach(function (x) {
          if (x.type === 'Health') health = x.health;
          if (x.type === 'Count') count = x.count;
        });
        var key = c.baseId + '|' + Math.round(health * 10);
        out[key] = (out[key] || 0) + count;
      });
    });
    return out;
  };
  var obAtBench = function () {
    var p = ctx.sp.Game.getPlayer();
    var f = p && p.getFurnitureReference();
    var b = f && f.getBaseObject();
    return !!b && [0x88108, 0xadb78].some(function (id) {
      var k = ctx.sp.Keyword.from(ctx.sp.Game.getFormEx(id));
      return !!k && b.hasKeyword(k);
    });
  };
  ctx.sp.on('update', function () {
    if (ctx._expired) return;
    var now = Date.now();
    if (now - obLast < 100) return;
    obLast = now;
    try {
      if (!ctx.sp.Ui.isMenuOpen('Crafting Menu')) { obBefore = null; return; }
      if (!obBefore) { if (obAtBench()) obBefore = obRead(); return; }
      var after = obRead();
      Object.keys(after).forEach(function (key) {
        var parts = key.split('|');
        if (Number(parts[1]) <= 10) return;
        for (var n = after[key] - (obBefore[key] || 0); n > 0; n--) ctx.sendEvent({ baseId: Number(parts[0]) });
      });
      obBefore = after;
    } catch (e) {}
  });
`;

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    commands: require('./commands'),
    activationEvents: require('./core/activation-events'),
    skillLevel: (characterId, code) => require('./skills-service').skillLevel(characterId, code),
    temperOf: (baseId) => require('./item-rules-service').temperOf(baseId),
    temperNow: (baseId) => require('./item-rules-service').temperNow(baseId),
    nameOf: (baseId) => require('./core/form-names').nameOf(baseId),
    report: (a) => require('./core/skill-activity').report(a),
    random: Math.random,
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

const say = (actorId, text) => { try { deps().commands.sendNotification(actorId, text); } catch { /* the player left */ } };
const nameOf = (baseId) => deps().nameOf(baseId) || 'Item';

function idOf(desc) {
  try { return deps().mp().getIdFromDesc(desc) >>> 0; } catch { return 0; }
}

function descOf(baseId) {
  try { return deps().mp().getDescFromId(baseId >>> 0); } catch { return null; }
}

function recordOf(baseId) {
  let r = null;
  try { r = deps().mp().lookupEspmRecordById(baseId >>> 0); } catch { r = null; }
  if (!r || !r.record) return null;
  const field = (type) => { const f = r.record.fields.find((x) => x && x.type === type); return f ? Buffer.from(f.data) : null; };
  const global = (id) => (typeof r.toGlobalRecordId === 'function' ? r.toGlobalRecordId(id) >>> 0 : id);
  return { type: r.record.type, field, global };
}

// ── Items ───────────────────────────────────────────────────────────────────

/** Skill, tier and craft of a piece of gear, or null when it does not wear. */
function gearOf(baseId) {
  const entry = gearTiers.lookup(descOf(baseId));
  if (!entry) return null;
  const armor = ARMOR_SKILLS.has(entry.skill);
  let craft = entry.skill === 'light_armor' ? 'outfitter' : entry.skill === 'archery' ? 'carpenter' : 'metal_worker';
  if (armor) {
    const rec = recordOf(baseId);
    const slots = rec && (rec.field('BOD2') || rec.field('BODT'));
    if (slots && slots.length >= 4 && (slots.readUInt32LE(0) & SHIELD_SLOT)) craft = 'carpenter';
  }
  return { kind: armor ? 'armor' : 'weapon', tier: entry.tier, craft };
}

/** The item and those it is based on (enchanted gear uses the recipe of the plain one). */
function basesOf(baseId) {
  const out = [];
  for (let id = baseId >>> 0; id && !out.includes(id) && out.length < 4;) {
    out.push(id);
    const rec = recordOf(id);
    const from = rec && rec.field(rec.type === 'WEAP' ? 'CNAM' : 'TNAM');
    id = from && from.length >= 4 ? rec.global(from.readUInt32LE(0)) : 0;
  }
  return out;
}

async function recipeOf(baseId) {
  for (const id of basesOf(baseId)) {
    const r = await deps().temperOf(id);
    if (r) return r;
  }
  return null;
}

/** Gear without a recipe could never be repaired, so it does not wear. */
function canWear(baseId) {
  if (!_wears.has(baseId)) {
    const found = basesOf(baseId).map((id) => deps().temperNow(id));
    if (found.includes(undefined)) return false; // recipes not read yet
    _wears.set(baseId, found.some(Boolean));
  }
  return _wears.get(baseId);
}

function entriesOf(actorId) {
  let inv = null;
  try { inv = deps().mp().get(actorId, 'inventory'); } catch { inv = null; }
  return inv && Array.isArray(inv.entries) ? inv.entries : [];
}

const countOf = (entries, baseId) => entries.reduce((n, e) => n + ((e.baseId >>> 0) === baseId ? Number(e.count) || 0 : 0), 0);
const enchanted = (entry) => {
  if (entry.enchantmentId || entry.enchantment) return true;
  const rec = recordOf(entry.baseId);
  return Boolean(rec && rec.field('EITM'));
};
async function crafterTier(characterId, craft) {
  const level = Number(await deps().skillLevel(characterId, craft)) || 0;
  return level > 0 ? skills.tierIndex(level) : -1;
}

const skillName = (code) => (skills.getSkill(code) || { name: code }).name;
const lacking = (entries, list) => list.find((m) => countOf(entries, m.baseId) < m.count);

// ── Bench ───────────────────────────────────────────────────────────────────

function benchKind(refId) {
  let desc = null;
  try { desc = deps().mp().get(refId, 'baseDesc'); } catch { return null; }
  if (!desc) return null;
  if (_kinds.has(desc)) return _kinds.get(desc);
  const rec = recordOf(idOf(desc));
  let kind = null;
  const kwda = rec && rec.type === 'FURN' ? rec.field('KWDA') : null;
  for (let o = 0; kwda && o + 4 <= kwda.length; o += 4) kind = kind || BENCHES[gearTiers.normalizeDesc(descOf(rec.global(kwda.readUInt32LE(o))))] || null;
  _kinds.set(desc, kind);
  return kind;
}

function near(actorId, benchId) {
  try {
    const a = deps().mp().get(actorId, 'locationalData');
    const b = deps().mp().get(benchId, 'locationalData');
    return a.cellOrWorldDesc === b.cellOrWorldDesc && Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]) <= REACH;
  } catch { return false; }
}

async function openBench(actorId, characterId, benchId, kind) {
  const api = deps().mp();
  _open.set(actorId, { characterId, benchId, kind });

  // The game skips what is already as good as the player can make it, so an
  // edge worn below half is gone from the item before the menu opens.
  const entries = entriesOf(actorId);
  const worn = [];
  let changed = false;
  const next = entries.map((e) => {
    const gear = care.conditionOf(e) < care.HALF && gearOf(e.baseId);
    if (!gear || gear.kind !== kind) return e;
    worn.push(`${nameOf(e.baseId)} ${Math.round(care.conditionOf(e) / 10)}%`);
    if (!e.health) return e;
    changed = true;
    const { health: _gone, ...rest } = e;
    return rest;
  });
  if (changed) api.set(actorId, 'inventory', { entries: next });
  if (worn.length) say(actorId, `Needs repair: ${worn.slice(0, 4).join(', ')}${worn.length > 4 ? ` and ${worn.length - 4} more` : ''}.`);

  const crafts = kind === 'weapon' ? ['metal_worker', 'carpenter'] : ['metal_worker', 'carpenter', 'outfitter'];
  const tiers = await Promise.all(crafts.map((c) => crafterTier(characterId, c)));
  api.set(actorId, PROPERTY, { level: care.SMITHING[Math.max(...tiers) + 1], at: Date.now() });
}

/** The client improved it by itself; this gives back what the server knows. */
function undo(actorId, text) {
  const api = deps().mp();
  try { api.set(actorId, 'inventory', api.get(actorId, 'inventory')); } catch { /* the player left */ }
  if (text) say(actorId, text);
}

/** Takes `list` out of the entries. The caller checked that they are there. */
function pay(entries, list) {
  for (const m of list) {
    let left = m.count;
    for (const e of entries) {
      if ((e.baseId >>> 0) !== m.baseId || left <= 0) continue;
      const n = Math.min(left, e.count);
      e.count -= n;
      left -= n;
    }
  }
}

const same = (a, b) => (a.baseId >>> 0) === (b.baseId >>> 0) && care.improvementOf(a) === care.improvementOf(b) && care.conditionOf(a) === care.conditionOf(b) && (a.enchantmentId || 0) === (b.enchantmentId || 0) && (a.enchantment || '') === (b.enchantment || '');

async function work(actorId, baseId) {
  const d = deps();
  const session = _open.get(actorId);
  const c = d.commands.getActiveCharacterData(actorId);
  const gear = gearOf(baseId);
  if (!c || !c.characterId) return;
  if (!session || c.characterId !== session.characterId || !near(actorId, session.benchId) || !gear || gear.kind !== session.kind) { undo(actorId); return; }
  const recipe = await recipeOf(baseId);
  const tier = await crafterTier(session.characterId, gear.craft);
  if (!recipe) { undo(actorId); return; }

  // Nothing else runs from here to the write.
  const entries = entriesOf(actorId).map((e) => ({ ...e }));
  const daedric = gearTiers.rareOf(descOf(baseId)) === 'daedric';
  const plan = (e) => care.workPlan({ condition: care.conditionOf(e), improvement: care.improvementOf(e), itemTier: gear.tier, crafterTier: tier, enchanted: enchanted(e), daedric });
  const mine = entries.filter((e) => (e.baseId >>> 0) === baseId && e.count > 0).sort((a, b) => care.conditionOf(a) - care.conditionOf(b) || care.improvementOf(a) - care.improvementOf(b));
  if (!mine.length) { undo(actorId); return; }
  const target = mine.find((e) => plan(e).ok) || mine[0];
  const name = nameOf(baseId);
  const result = plan(target);
  if (!result.ok) {
    undo(actorId, {
      craft: `Working on ${name} takes ${gearTiers.TIER_NAMES[Math.min(gear.tier, 4)]} ${skillName(gear.craft)}.`,
      tier: `Improving ${name} takes ${gearTiers.TIER_NAMES[gear.tier]} ${skillName(gear.craft)}.`,
      enchanted: `Improving enchanted gear takes Expert ${skillName(gear.craft)}.`,
      daedric: `${name} cannot be improved.`,
      max: `${name} is already as good as you can make it.`
    }[result.why] + ' Your materials are returned.');
    return;
  }
  if (lacking(entries, recipe.inputs)) { undo(actorId, 'You do not have the materials.'); return; }

  const improved = result.improvement > care.improvementOf(target);
  target.count -= 1;
  pay(entries, recipe.inputs);
  const done = { ...target, count: 1, health: care.healthOf(result.improvement) };
  delete done.condition;
  if (!done.health) delete done.health;
  const twin = entries.find((e) => e.count > 0 && !e.worn && !e.wornLeft && !done.worn && !done.wornLeft && same(e, done));
  if (twin) twin.count += 1; else entries.push(done);
  d.mp().set(actorId, 'inventory', { entries: entries.filter((e) => e.count > 0) });

  const amount = require('./core/craft-skills').CRAFT_EXP * (improved ? 1 : REPAIR_EXP_SHARE);
  d.report({ characterId: session.characterId, skill: gear.craft, amount, source: 'gear-care', what: `${improved ? 'Improved' : 'Repaired'} ${name}` });
  say(actorId, improved ? `${name} is now ${care.IMPROVEMENTS[result.improvement]}.` : `${name} is as good as new.`);
}

/** From the client's script. One after the other: each needs the inventory the last one left. */
function onWorked(actorId, data) {
  const baseId = Number(data && data.baseId) >>> 0;
  if (!baseId) return undefined;
  const run = (_queue.get(actorId) || Promise.resolve())
    .then(() => work(actorId, baseId))
    .catch((err) => { deps().logger.error('[gear-care] work failed:', err.message); undo(actorId); });
  _queue.set(actorId, run);
  run.then(() => { if (_queue.get(actorId) === run) _queue.delete(actorId); });
  return run;
}

/** Activation hook: never stops the game from opening its menu. */
function handleActivation(targetId, casterId) {
  const target = Number(targetId) >>> 0;
  const caster = Number(casterId) >>> 0;
  if (!target || !caster || target === caster) return undefined;
  const d = deps();
  const c = d.commands.getActiveCharacterData(caster);
  const kind = c && c.characterId ? benchKind(target) : null;
  if (kind) openBench(caster, c.characterId, target, kind).catch((err) => d.logger.error('[gear-care] bench failed:', err.message));
  return undefined;
}

// ── Wear ────────────────────────────────────────────────────────────────────

function wear(actorId, baseId, gear, power) {
  if (!canWear(baseId)) return;
  const d = deps();
  const points = care.wearFor(gear.kind, gear.tier, { power, random: d.random });
  if (!points) return;
  const after = d.mp().wearItem(actorId, baseId, points);
  if (!(after >= 0)) return;
  const mark = care.warning(Math.min(care.MAX, after + points), after);
  if (!mark) return;
  say(actorId, mark === 'broken' ? `Your ${nameOf(baseId)} is broken. It barely helps until it is repaired.` : `Your ${nameOf(baseId)} is ${mark} and needs repair.`);
}

function onWeaponHit(targetId, aggressorId, source, blocked, power) {
  const d = deps();
  const api = d.mp();
  if (!api || typeof api.wearItem !== 'function') return;
  const isPlayer = (id) => { const c = d.commands.getActiveCharacterData(id); return Boolean(c && c.characterId); };
  if (isPlayer(aggressorId)) {
    const gear = gearOf(source);
    if (gear && gear.kind === 'weapon') wear(aggressorId, source >>> 0, gear, power);
  }
  if (!isPlayer(targetId)) return;
  let eq = null;
  try { eq = api.get(targetId, 'equipment'); } catch { eq = null; }
  const worn = ((eq && eq.inv && eq.inv.entries) || []).filter((e) => e && (e.worn || e.wornLeft))
    .map((e) => ({ baseId: e.baseId >>> 0, gear: gearOf(e.baseId) })).filter((e) => e.gear && e.gear.kind === 'armor');
  if (!worn.length) return;
  const shield = blocked && worn.find((e) => e.gear.craft === 'carpenter');
  const piece = shield || worn[Math.min(worn.length - 1, Math.floor(d.random() * worn.length))];
  wear(targetId, piece.baseId, piece.gear, power);
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  d.activationEvents.subscribe(SUBSCRIBER, handleActivation);
  if (!api) return;
  if (typeof api.makeProperty === 'function') api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER, updateNeighbor: '' });
  if (typeof api.makeEventSource === 'function') {
    api.makeEventSource(EVENT_SOURCE, SOURCE_SNIPPET);
    api[EVENT_SOURCE] = (actorId, data) => { onWorked(Number(actorId) >>> 0, data); };
  }
  if (typeof api.setUnfindableItems === 'function') {
    // The list is lower case; the server wants plugin names as in its load order.
    const settings = typeof api.getServerSettings === 'function' ? api.getServerSettings() : null;
    const names = new Map(((settings && settings.loadOrder) || []).map((n) => [String(n).toLowerCase(), n]));
    const rare = gearTiers.rareItems();
    const ids = rare.map((desc) => {
      const at = desc.indexOf(':');
      const plugin = desc.slice(at + 1);
      return idOf(`${desc.slice(0, at)}:${names.get(plugin) || plugin}`);
    }).filter(Boolean);
    api.setUnfindableItems(ids);
    d.logger.log(`[gear-care] ${ids.length} dragon, ebony, Daedric, Golden Saint and Dark Seducer items are kept out of loot.`);
    if (ids.length < rare.length) d.logger.error(`[gear-care] ${rare.length - ids.length} of them were not found in the plugins and can still be looted.`);
  }
  if (typeof api.wearItem !== 'function') d.logger.error('[gear-care] This server build is too old: gear does not wear and loot is not filtered. Upload the new scam_native.node.');
  api.onWeaponHit = (targetId, aggressorId, source, blocked, power) => {
    const hit = [targetId >>> 0, aggressorId >>> 0, source >>> 0, Boolean(blocked), Boolean(power)];
    try { onWeaponHit(...hit); } catch (err) { d.logger.error('[gear-care] onWeaponHit:', err.message); }
    weaponHits.emit(...hit);
  };
}

function shutdown() {
  const d = deps();
  _open.clear();
  try { d.activationEvents.unsubscribe(SUBSCRIBER); } catch { /* never subscribed */ }
  const api = d.mp();
  if (api && api[EVENT_SOURCE]) api[EVENT_SOURCE] = undefined;
  if (api && api.onWeaponHit) api.onWeaponHit = undefined;
}

function _resetForTest() { _open.clear(); _queue.clear(); _kinds.clear(); _wears.clear(); _deps = null; }

module.exports = { MODULE_ID, configure, initialize, shutdown, handleActivation, onWorked, gearOf, canWear, SOURCE_SNIPPET, UPDATE_OWNER, _resetForTest };
