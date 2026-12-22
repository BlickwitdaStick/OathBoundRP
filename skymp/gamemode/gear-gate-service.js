/**
 * gear-gate-service.js — gear above a character's tier works badly
 *
 * Every worn armor piece and held weapon has a skill and a material tier
 * (core/gear-tiers.js, data/gear-tiers.json). Anyone can wear or wield it,
 * but above the character's tier in that skill (no skill counts as Novice)
 * armor gives a quarter of its protection and a weapon hits for a quarter,
 * a tenth two or more tiers above (core/gear-penalty.js). Runs with the
 * skills module.
 *
 * Holdstone uniforms (data/rank-kits.json) come off anyone who is not a member
 * of the organization at the piece's rank or higher. A piece from a kit of the
 * wearer's own rank, or a lower one, skips the tier check: a guard can wear
 * the guard armor they were issued.
 *
 * The inventory shows each piece's tier and skill (SkyUI TIER and SKILL
 * columns, filled by Inventory Injector from Oathbound_Armor.json; items staff
 * changed in F8 are rewritten here, see item-rules-service.js). The
 * owner's tier in each gear skill is sent to their game, which colours those
 * cells: green when the character's tier covers the piece, red when it is
 * above it, by the same rule as the check here.
 */

'use strict';

const gearTiers = require('./core/gear-tiers');
const gearPenalty = require('./core/gear-penalty');
const espm = require('./core/espm');
const skills = require('./core/skills');
const rankKits = require('./core/rank-kits');
const itemRules = require('./item-rules-service');
const { actorRef, baseRef } = require('./core/papyrus');

const TICK_MS = 1500;
const VIEW_PROPERTY = 'gearTierView';
const VIEW_SKILLS = Object.freeze(['heavy_armor', 'light_armor', 'one_handed', 'two_handed', 'archery']);

/**
 * Runs in the owner's game (updateOwner). Paints the TIER and SKILL cells of
 * the open item list: obTierRank sorts by tier, obTierColor is the cell colour.
 */
const VIEW_SNIPPET = `
  ctx.state.obGearView = ctx.state.obGearView || { registered: false, sentAt: null, tiers: null, seen: {} };
  var gv = ctx.state.obGearView;
  if (ctx.value && ctx.value.tiers && ctx.value.sentAt !== gv.sentAt) {
    gv.sentAt = ctx.value.sentAt;
    gv.tiers = ctx.value.tiers;
    gv.changed = ctx.value.changed || {};
    gv.seen = {};
  }
  if (!gv.registered && ctx.sp && typeof ctx.sp.on === 'function' && ctx.sp.Ui) {
    gv.registered = true;
    var Ui = ctx.sp.Ui;
    var MENUS = ['InventoryMenu', 'ContainerMenu', 'BarterMenu', 'GiftMenu', 'Crafting Menu'];
    var PATHS = ['_root.Menu_mc.inventoryLists.itemList.entryList', '_root.Menu_mc.inventoryLists.panelContainer.itemList.entryList',
      '_root.Menu.InventoryLists.panelContainer.itemList.entryList', '_root.Menu.InventoryLists.itemList.entryList', '_root.Menu.ItemList.entryList'];
    var TIERS = ['Novice', 'Apprentice', 'Adept', 'Expert', 'Master', 'Legendary'];
    var SKILLS = { 'Heavy Armor': 'heavy_armor', 'Light Armor': 'light_armor', 'One-Handed': 'one_handed', 'Two-Handed': 'two_handed', 'Archery': 'archery' };
    var OK = 0xa6d99a, ABOVE = 0xe07a7a;
    var nextAt = 0;
    var count = function (menu, path) {
      var n = 0;
      try { n = Ui.getInt(menu, path + '.length'); } catch (e) { n = 0; }
      return n > 0 && n < 2000 ? n : 0;
    };
    var paint = function (menu) {
      var path = null, n = 0;
      for (var p = 0; p < PATHS.length; p++) { n = count(menu, PATHS[p]); if (n) { path = PATHS[p]; break; } }
      if (!path) return;
      var key = path + '|' + n + '|' + Ui.getInt(menu, path + '.0.formId') + '|' + Ui.getInt(menu, path + '.' + (n - 1) + '.formId') + '|' + gv.sentAt;
      if (gv.seen[menu] === key) return;
      var wrote = 0;
      for (var i = 0; i < n; i++) {
        var row = path + '.' + i;
        var set = gv.changed && gv.changed[Ui.getInt(menu, row + '.formId') >>> 0];
        if (set && Ui.getString(menu, row + '.infoCastLevel') !== set[2]) { Ui.setString(menu, row + '.infoCastLevel', set[2]); wrote++; }
        if (set && Ui.getString(menu, row + '.infoSchoolName') !== set[3]) { Ui.setString(menu, row + '.infoSchoolName', set[3]); wrote++; }
        var rank = set ? set[0] : TIERS.indexOf(Ui.getString(menu, row + '.infoCastLevel') || '');
        if (rank < 0) continue;
        var skill = set ? set[1] : SKILLS[Ui.getString(menu, row + '.infoSchoolName') || ''];
        if (!skill || !gv.tiers || typeof gv.tiers[skill] !== 'number') continue;
        var color = rank <= gv.tiers[skill] ? OK : ABOVE;
        if (Ui.getInt(menu, row + '.obTierRank') !== rank + 1) { Ui.setInt(menu, row + '.obTierRank', rank + 1); wrote++; }
        if (Ui.getInt(menu, row + '.obTierColor') !== color) { Ui.setInt(menu, row + '.obTierColor', color); wrote++; }
      }
      gv.seen[menu] = key;
      if (wrote) {
        try { Ui.invokeInt(menu, path.slice(0, path.lastIndexOf('.')) + '.requestInvalidate', 0); } catch (e) {}
      }
    };
    ctx.sp.on('update', function () {
      var now = Date.now();
      if (now < nextAt) return;
      nextAt = now + 300;
      for (var m = 0; m < MENUS.length; m++) {
        var open = false;
        try { open = Ui.isMenuOpen(MENUS[m]); } catch (e) { open = false; }
        if (!open) { gv.seen[MENUS[m]] = null; continue; }
        try { paint(MENUS[m]); } catch (e) {}
      }
    });
  }
`;
const NOTICE_COOLDOWN_MS = 10000;

let _deps = null;
let _timer = null;
/** actorId -> characterId whose gear tiers were last sent to the game */
const _viewSent = new Map();
/** actorId -> numChanges of the equipment last checked */
const _seen = new Map();
/** `${actorId}:${baseId}` -> last notice time */
const _noticed = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    listActive: () => require('./commands').listActiveActorIds(),
    characterOf: (actorId) => require('./commands').getActiveCharacterData(actorId),
    skillLevel: (characterId, skill) => require('./skills-service').skillLevel(characterId, skill),
    notify: (actorId, text) => require('./commands').sendNotification(actorId, text),
    /** { canWearUniform(characterId, desc), isIssuedTo(characterId, desc) } or null */
    ranks: () => {
      try {
        const h = require('./holdstone-service');
        return typeof h.canWearUniform === 'function' ? h : null;
      } catch { return null; }
    },
    unequip: (actorId, baseId) => {
      mp.callPapyrusFunction('method', 'Actor', 'UnequipItem', actorRef(actorId), [baseRef(baseId), false, true]);
    },
    /** 'ARMO', 'WEAP'... */
    recordType: (baseId) => espm.lookup(baseId).type,
    /** Base armor rating (DNAM, x100 in the record). */
    armorRating: (baseId) => {
      const f = (espm.fieldsOf(baseId) || []).find((x) => x && x.type === 'DNAM');
      if (!f || !f.data || f.data.length < 4) return 0;
      const d = f.data;
      return ((d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >> 0) / 100;
    },
    setTokens: (actorId, baseId, want) => {
      const have = Number(mp.callPapyrusFunction('method', 'ObjectReference', 'GetItemCount', actorRef(actorId), [baseRef(baseId)])) || 0;
      if (have < want) mp.callPapyrusFunction('method', 'ObjectReference', 'AddItem', actorRef(actorId), [baseRef(baseId), want - have, true]);
      else if (have > want) mp.callPapyrusFunction('method', 'ObjectReference', 'RemoveItem', actorRef(actorId), [baseRef(baseId), have - want, true, null]);
    },
    setView: (actorId, value) => mp.set(actorId, VIEW_PROPERTY, value),
    now: () => Date.now(),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

function wornEntries(actorId) {
  const api = deps().mp();
  let eq = null;
  try { eq = api && api.get(actorId, 'equipment'); } catch { eq = null; }
  const entries = eq && eq.inv && Array.isArray(eq.inv.entries) ? eq.inv.entries : [];
  return { changes: eq && Number.isFinite(eq.numChanges) ? eq.numChanges : null, worn: entries.filter((e) => e && (e.worn || e.wornLeft) && Number.isInteger(e.baseId)) };
}

function descOf(baseId) {
  const api = deps().mp();
  try { return api.getDescFromId(baseId >>> 0); } catch { return null; }
}

const ARMOR_SKILLS = new Set(['heavy_armor', 'light_armor']);

function message(isArmor) {
  return isArmor ? 'This armor is uncomfortable to wear.' : 'You can\'t seem to get a good grip on your weapon.';
}

/** Tiers the item is above the character: no skill counts as Novice. */
function tiersAbove(entry, level) {
  const have = level > 0 ? skills.tierIndex(level) : 0;
  return Math.max(0, entry.tier - have);
}

/** Checks one actor; returns the base ids it took off. */
async function checkActor(actorId, { force = false } = {}) {
  const d = deps();
  const character = d.characterOf(actorId);
  if (!character || !character.characterId) return [];
  const { changes, worn } = wornEntries(actorId);
  if (!force && changes !== null && _seen.get(actorId) === changes) return [];
  _seen.set(actorId, changes);

  const removed = [];
  const levels = new Map();
  const levelOf = async (skill) => {
    if (!levels.has(skill)) levels.set(skill, Number(await d.skillLevel(character.characterId, skill)) || 0);
    return levels.get(skill);
  };
  const ranks = d.ranks();
  const pieces = [];
  const weapons = [];
  for (const e of worn) {
    const baseId = e.baseId >>> 0;
    const desc = descOf(baseId);
    if (ranks && rankKits.isUniform(desc)) {
      const verdict = ranks.canWearUniform(character.characterId, desc);
      if (!verdict.ok) {
        try {
          d.unequip(actorId, baseId);
          removed.push(baseId);
        } catch (err) {
          d.logger.error(`[gear-gate] Could not unequip ${baseId.toString(16)} from ${actorId.toString(16)}:`, err.message);
          continue;
        }
        notice(actorId, baseId, `This is the uniform of ${verdict.orgNames.join(' or ')}, and not of your rank.`);
        continue;
      }
    }
    const changed = itemRules.useRule(desc);
    const entry = changed === undefined ? gearTiers.lookup(desc) : changed;
    const isArmor = entry && changed === undefined ? ARMOR_SKILLS.has(entry.skill) : d.recordType(baseId) === 'ARMO';
    let above = 0;
    if (entry && !(ranks && ranks.isIssuedTo(character.characterId, desc))) above = tiersAbove(entry, await levelOf(entry.skill));
    if (isArmor) pieces.push({ rating: d.armorRating(baseId), share: gearPenalty.shareFor(above) });
    else if (entry) weapons.push(above);
    if (above > 0) notice(actorId, baseId, message(isArmor));
  }
  try {
    d.setTokens(actorId, gearPenalty.ARMOR_TOKEN, gearPenalty.armorSteps(pieces));
    d.setTokens(actorId, gearPenalty.CLUMSY_TOKEN, gearPenalty.clumsySteps(weapons));
  } catch (err) {
    d.logger.error(`[gear-gate] Could not set gear penalty for ${actorId.toString(16)}:`, err.message);
  }
  if (removed.length) _seen.delete(actorId);
  return removed;
}

/** Character's tier in each gear skill (no skill counts as Novice), for the inventory colours. */
async function viewTiers(characterId, changed = {}) {
  const tiers = {};
  for (const skill of new Set([...VIEW_SKILLS, ...Object.values(changed).map((c) => c[1]).filter(Boolean)])) {
    const level = Number(await deps().skillLevel(characterId, skill)) || 0;
    tiers[skill] = level > 0 ? skills.tierIndex(level) : 0;
  }
  return tiers;
}

/** Sends the tiers once per character, and again after a recheck. */
async function pushView(actorId) {
  const d = deps();
  const character = d.characterOf(actorId);
  if (!character || !character.characterId) return null;
  if (_viewSent.get(actorId) === character.characterId) return null;
  const changed = itemRules.useView();
  const value = { sentAt: d.now(), tiers: await viewTiers(character.characterId, changed) };
  if (Object.keys(changed).length) value.changed = changed;
  d.setView(actorId, value);
  _viewSent.set(actorId, character.characterId);
  return value;
}

function notice(actorId, baseId, text) {
  const d = deps();
  const key = `${actorId}:${baseId}`;
  const last = _noticed.get(key);
  if (last !== undefined && d.now() - last < NOTICE_COOLDOWN_MS) return;
  _noticed.set(key, d.now());
  try { d.notify(actorId, text); } catch { /* left */ }
}

async function tick() {
  for (const actorId of deps().listActive()) {
    try { await checkActor(actorId); } catch (err) { deps().logger.error('[gear-gate] check failed:', err.message); }
    try { await pushView(actorId); } catch (err) { deps().logger.error('[gear-gate] tier view failed:', err.message); }
  }
  const active = new Set(deps().listActive());
  for (const id of _seen.keys()) if (!active.has(id)) _seen.delete(id);
  for (const id of _viewSent.keys()) if (!active.has(id)) _viewSent.delete(id);
}

function initialize(overrides = {}) {
  configure(overrides);
  const api = deps().mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(VIEW_PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: VIEW_SNIPPET, updateNeighbor: '' });
  }
  const n = gearTiers.load();
  rankKits.load();
  deps().logger.log(`[gear-gate] ${n} armor and weapon tiers loaded.`);
  if (_timer) clearInterval(_timer);
  _timer = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
  if (_timer.unref) _timer.unref();
}

/** Skill levels changed (level up, staff edit): check again even without an equipment change. */
function recheck(actorId) {
  _seen.delete(actorId);
  _viewSent.delete(actorId);
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _seen.clear();
  _noticed.clear();
  _viewSent.clear();
}

module.exports = { initialize, shutdown, checkActor, recheck, tick, configure, pushView, TICK_MS, VIEW_PROPERTY, VIEW_SNIPPET };
