'use strict';

/**
 * core/nature-magic.js — the Nature school: Triumvirate - Mage Archetypes'
 * 15 Druid spells (beasts, growth and the land). Open to anyone who knows
 * the basics of spellcasting, like the vanilla schools; the spells come from
 * Triumvirate's tomes. Casting one trains Nature instead of the vanilla
 * school the plugin files it under. Skaal magic (core/skaal-magic.js) is
 * separate.
 */

const { TIERS } = require('./skills');

const PLUGIN = 'Triumvirate - Mage Archetypes.esp';
const SKILL_CODE = 'nature';

function spell(code, name, editorId, localId, tier) {
  return Object.freeze({ code, name, editorId, localId, tier, desc: `${localId.toString(16)}:${PLUGIN}` });
}

const SPELLS = Object.freeze([
  spell('druidcraft', 'Druidcraft', 'TVR_Druid_A000_Spell_Druidcraft', 0x28e6e9, 'novice'),
  spell('call_raven', 'Call Raven', 'TVR_Druid_C000_Spell_CallRaven', 0x181f3b, 'novice'),
  spell('spirit_of_the_oak', 'Spirit of the Oak', 'TVR_Druid_R000_Spell_SpiritOfTheOak', 0x27f3b0, 'novice'),
  spell('force_of_nature', 'Force of Nature', 'TVR_Druid_A025_Spell_ForceOfNature', 0x28e6eb, 'apprentice'),
  spell('call_rattlesnakes', 'Call Rattlesnakes', 'TVR_Druid_C025_Spell_CallSnakes', 0x15460a, 'apprentice'),
  spell('parasitic_growth', 'Parasitic Growth', 'TVR_Druid_R025_Spell_ParasiticGrowth', 0x27f3b2, 'apprentice'),
  spell('wildshape', 'Wildshape', 'TVR_Druid_A050_Spell_Wildshape', 0x191252, 'adept'),
  spell('call_gray_wolf', 'Call Gray Wolf', 'TVR_Druid_C050_Spell_CallWolf', 0x168a23, 'adept'),
  spell('spirit_of_thornbriar', 'Spirit of Thornbriar', 'TVR_Druid_R050_Spell_SpiritOfThornbriar', 0x27f3b8, 'adept'),
  spell('impenetrable_grove', 'Impenetrable Grove', 'TVR_Druid_A075_Spell_ImpenetrableGrove', 0x2a7c1b, 'expert'),
  spell('call_snow_leopard', 'Call Snow Leopard', 'TVR_Druid_C075_Spell_CallSnowLeopard', 0x168a25, 'expert'),
  spell('bramble_growth', 'Bramble Growth', 'TVR_Druid_R075_Spell_BrambleGrowth', 0x27f3b4, 'expert'),
  spell('chase_the_horizon', 'Chase the Horizon', 'TVR_Druid_A100_Spell_ChaseTheHorizon', 0x28e6e7, 'master'),
  spell('call_hound_of_hircine', 'Call Hound of Hircine', 'TVR_Druid_C100_Spell_CallHoundOfHircine', 0x27009a, 'master'),
  spell('spirit_of_the_sun', 'Spirit of the Sun', 'TVR_Druid_R100_Spell_SpiritOfTheSun', 0x27f3b6, 'master')
]);

const SPELLS_BY_CODE = new Map(SPELLS.map(s => [s.code, s]));

function tierName(s) {
  const t = TIERS.find(x => x.key === s.tier);
  return t ? t.name : s.tier;
}

/** Spell names of one tier, for the F3 tree lines. */
function namesOfTier(tierKey) {
  return SPELLS.filter(s => s.tier === tierKey).map(s => s.name);
}

// Runtime form ids, looked up once the server has loaded the plugins.
let _byId = null;
let _warned = false;

function _resolve(api, logger) {
  if (!api || typeof api.getIdFromDesc !== 'function') return null;
  const byId = new Map();
  const missing = [];
  for (const s of SPELLS) {
    let id = null;
    try { id = api.getIdFromDesc(s.desc); } catch { id = null; }
    if (Number.isInteger(id) && id > 0) byId.set(id >>> 0, s.code);
    else missing.push(s.name);
  }
  if (missing.length && !_warned) {
    _warned = true;
    (logger || console).warn(`[nature] ${missing.length} Nature spells not found (${PLUGIN} in the load order?): ${missing.join(', ')}`);
  }
  return byId;
}

/** True when this runtime spell id is one of the Nature spells. */
function isNatureSpell(formId, api = (typeof mp !== 'undefined' ? mp : null), logger = console) {
  if (!_byId || _byId.size === 0) _byId = _resolve(api, logger);
  return Boolean(_byId && _byId.has(Number(formId) >>> 0));
}

function _resetForTest() {
  _byId = null;
  _warned = false;
}

module.exports = {
  PLUGIN,
  SKILL_CODE,
  SPELLS,
  getSpell: (code) => SPELLS_BY_CODE.get(code) || null,
  tierName,
  namesOfTier,
  isNatureSpell,
  _resetForTest
};
