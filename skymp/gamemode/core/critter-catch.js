/**
 * core/critter-catch.js
 *
 * Catching bees, moths, butterflies, dragonflies, fireflies and pond fish.
 *
 * These critters are spawned by each player's own game (the critter spawner
 * scripts place them locally), so the server never knows them and the item
 * their script hands over only lives on that player's client until the next
 * inventory sync. Here the client reports the catch (the critter's base
 * record) and the server gives what that critter gives, from the record's own
 * "lootable" script property, read from the plugins for this table.
 *
 * The report is the client's word, so it is held to a known critter, one catch
 * every CATCH_GAP_MS, and an ingredient only.
 */

'use strict';

const EVENT_SOURCE = '_onCatchCritter';
const CATCH_GAP_MS = 1500;
const CATCH_EXP = 4;

/** Critter editor id -> the ingredient's editor id (the script's lootable). */
const CRITTERS = Object.freeze({
  CritterBee: 'MAG_CritterBeeIngredient',
  CritterDragonfly01: 'MAG_DragonflyOrange',
  CritterDragonFly02: 'MAG_DragonflyBlue',
  CritterFirefly: 'MAG_FireflyThorax',
  CritterMothLuna: 'MAG_MothWingLuna',
  CritterMothBlue: 'MAG_MothWingBlue',
  CritterMothMonarch: 'MAG_MothWingMonarch',
  CritterPondFish01: 'MAG_CritterPondFish01Ingredient',
  CritterPondFish02: 'MAG_CritterPondFish02Ingredient',
  CritterPondFish03: 'MAG_CritterPondFish03Ingredient',
  CritterPondFish04: 'MAG_CritterPondFish04Ingredient',
  CritterPondFish05: 'MAG_CritterPondFish05Ingredient',
  DLC1CritterMothAncestor: 'MAG_DLC01MothWingAncestor',
  DLC01SoulCairnCritter: 'MAG_MothWingBlue',
  ccBGSSSE025_CritterMothPurple: 'ccBGSSSE025_PurpleButterfly',
  ccBGSSSE025_CritterMothGreen: 'ccBGSSSE025_GreenButterfly',
  ccBGSSSE025_CritterBlissBug: 'ccBGSSSE025_Blissbug',
  CYRCritterPondFish01: 'CYRCritterFishRainbowFish',
  CYRCritterPondFish02: 'CYRCritterFishNibenaySnapper',
  CYRCritterPondFish03: 'CYRCritterFishHeartlandHighfin',
  CYRCritterPondFish04: 'CYRCritterFishGoldengill',
  CYRCritterMothBuck: 'CYRMothWingBuck',
  CYRCritterMothAncestor: 'CYRMothWingAncestor',
  CYRCritterMothBlue: 'MAG_MothWingBlue',
  CYRCritterMothLuna: 'MAG_MothWingLuna',
  CYRCritterMothMonarch: 'MAG_MothWingMonarch',
  CYRCritterMothEmperor: 'CYRMothWingEmperor',
  CYRCritterDragonfly01: 'CYRCritterBugDragonflyGreen',
  CYRCritterDragonfly02: 'CYRCritterBugDragonflyBlack',
  CYRCritterLadybug: 'CYRCritterBugLadybug'
});

/** Client: report the player's activation of an activator (critters are). */
const SNIPPET = `
  if (!ctx.state.oathboundCritters) {
    ctx.state.oathboundCritters = true;
    var obLastCatch = 0;
    ctx.sp.on('activate', function (e) {
      try {
        if (!e || !e.caster || !e.target || e.caster.getFormID() !== 0x14) return;
        var base = e.target.getBaseObject();
        if (!base || base.getType() !== 24) return;
        var now = Date.now();
        if (now - obLastCatch < 1000) return;
        obLastCatch = now;
        ctx.sendEvent({ base: base.getFormID() >>> 0 });
      } catch (err) {}
    });
  }
`;

let _deps = null;
const _lastCatch = new Map();
let _ingredientIds = null;
let _installed = false;

function configure(overrides = {}) {
  _deps = {
    mp: overrides.mp || (typeof mp !== 'undefined' ? mp : null),
    espm: overrides.espm || require('./espm'),
    commands: overrides.commands || require('../commands'),
    ingredientIds: overrides.ingredientIds || loadIngredientIds,
    random: overrides.random || Math.random,
    /** Percent chance of one more from Luck. */
    luckBonus: overrides.luckBonus || ((c) => require('../skills-service').luckBonus(c)),
    giveItem: overrides.giveItem || ((actorId, baseId, count = 1) => {
      const { actorRef, baseRef } = require('./papyrus');
      deps().mp.callPapyrusFunction('method', 'ObjectReference', 'AddItem', actorRef(actorId), [baseRef(baseId), count, false]);
    }),
    skillsFor: overrides.skillsFor || ((ids) => require('../world-theft-service').harvestSkills(ids)),
    reportActivity: overrides.reportActivity || ((a) => require('./skill-activity').report(a)),
    nameOf: overrides.nameOf || ((id) => require('./form-names').nameOf(id)),
    logger: overrides.logger || console,
    now: overrides.now || (() => Date.now())
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

/** Ingredient editor id -> form id, from the plugins (built once). */
async function loadIngredientIds() {
  if (!_ingredientIds) {
    const index = require('./plugin-record-index').createRecordIndex({ types: ['INGR'], label: 'ingredient' });
    _ingredientIds = index.get().then((built) => {
      const map = new Map();
      for (const e of (built && built.entries) || []) if (e.editorId) map.set(e.editorId.toLowerCase(), e.id >>> 0);
      if (!map.size) _ingredientIds = null; // plugins not read: try again at the next catch
      return map;
    });
  }
  return _ingredientIds;
}

async function handleCatch(actorId, payload) {
  const d = deps();
  const character = d.commands.getActiveCharacterData(actorId);
  if (!character || !character.characterId) return false;
  const base = Number(payload && payload.base) >>> 0;
  if (!base) return false;
  const rec = d.espm.lookup(base);
  if (!rec || rec.type !== 'ACTI') return false;
  const critter = rec.editorId || '';
  const ingredient = CRITTERS[critter];
  if (!ingredient) return false;
  const now = d.now();
  if (now < (_lastCatch.get(actorId) || 0)) return false;
  _lastCatch.set(actorId, now + CATCH_GAP_MS);
  const ids = await d.ingredientIds();
  const itemId = ids && ids.get(ingredient.toLowerCase());
  if (!itemId) {
    d.logger.warn(`[critter-catch] no ingredient ${ingredient} for ${critter}.`);
    return false;
  }
  let count = 1;
  try { if (d.random() * 100 < await d.luckBonus(character.characterId)) count = 2; } catch { count = 1; }
  try {
    d.giveItem(actorId, itemId, count);
  } catch (err) {
    d.logger.error(`[critter-catch] giving ${ingredient} to ${actorId.toString(16)} failed:`, err.message);
    return false;
  }
  const name = d.nameOf(itemId);
  for (const skill of d.skillsFor(`${ingredient} ${critter}`)) {
    d.reportActivity({ characterId: character.characterId, skill, amount: CATCH_EXP * count, source: 'catch', what: `Caught ${count > 1 ? `${count} ` : ''}${name || 'a critter'}` });
  }
  return true;
}

function install(mpApi, logger = console) {
  if (_installed) return true;
  if (!mpApi || typeof mpApi.makeEventSource !== 'function') {
    logger.warn('[critter-catch] mp.makeEventSource unavailable; critters cannot be caught.');
    return false;
  }
  mpApi.makeEventSource(EVENT_SOURCE, SNIPPET);
  mpApi[EVENT_SOURCE] = (actorId, payload) => {
    handleCatch(actorId, payload).catch((err) => logger.error('[critter-catch] failed:', err.message));
  };
  _installed = true;
  return true;
}

function forget(actorId) {
  _lastCatch.delete(actorId);
}

module.exports = { EVENT_SOURCE, CRITTERS, CATCH_GAP_MS, CATCH_EXP, SNIPPET, configure, handleCatch, install, forget };
