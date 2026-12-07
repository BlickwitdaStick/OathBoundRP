'use strict';

const { TIERS } = require('./skills');

const PLUGIN = 'Triumvirate - Mage Archetypes.esp';
const ORG_ID = 'skaal_village';
const SHAMAN_RANK = 'jarl';

const CAPS = Object.freeze({ shaman: 99, kin: 39, outsider: 19 });

const TEACH_COOLDOWN_MS = 30 * 60 * 1000;
const LEARN_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const OFFER_TTL_MS = 60 * 1000;
const TEACH_RANGE = 300;

function spell(code, name, editorId, localId, tier) {
  return Object.freeze({ code, name, editorId, localId, tier, desc: `${localId.toString(16)}:${PLUGIN}` });
}

const SPELLS = Object.freeze([
  spell('eye_of_the_all_maker', 'Eye of the All-Maker', 'TVR_Shaman_A000_Spell_Farsight', 0x3a0127, 'novice'),
  spell('visions_of_opportunity', 'Visions of Opportunity', 'TVR_Shaman_R000_Spell_RunesOpportunity', 0x363496, 'novice'),
  spell('create_water_totem', 'Create Water Totem', 'TVR_Shaman_C000_Spell_CreateWaterTotem', 0x3be79f, 'novice'),
  spell('stave_of_ferocity', 'Stave of Ferocity', 'TVR_Shaman_A025_Spell_StaveFerocity', 0x3a013e, 'apprentice'),
  spell('spirit_fire', 'Spirit Fire', 'TVR_Shaman_R025_Spell_SpiritFire', 0x3a0125, 'apprentice'),
  spell('create_tree_totem', 'Create Tree Totem', 'TVR_Shaman_C025_Spell_CreateTreeTotem', 0x3c38c5, 'apprentice'),
  spell('fissure', 'Fissure', 'TVR_Shaman_A050_Spell_Fissure', 0x423db0, 'adept'),
  spell('visions_of_healing', 'Visions of Healing', 'TVR_Shaman_R050_Spell_RunesHealing', 0x3af459, 'adept'),
  spell('summon_wind_fylgja', 'Summon Wind Fylgja', 'TVR_Shaman_C050_Spell_FylgjaWind', 0x35e384, 'adept'),
  spell('stave_of_binding', 'Stave of Binding', 'TVR_Shaman_A075_Spell_StaveBinding', 0x3af45f, 'expert'),
  spell('spirit_storm', 'Spirit Storm', 'TVR_Shaman_R075_Spell_SpiritStorm', 0x3b9685, 'expert'),
  spell('create_earth_totem', 'Create Earth Totem', 'TVR_Shaman_C075_Spell_CreateEarthTotem', 0x35e36e, 'expert'),
  spell('sacred_hearth', 'Sacred Hearth', 'TVR_Shaman_A100_Spell_SacredHearth', 0x2acd25, 'master'),
  spell('shield_of_awe', 'Shield of Awe', 'TVR_Shaman_R100_Spell_ShieldOfAwe', 0x3af461, 'master'),
  spell('summon_sun_fylgja', 'Summon Sun Fylgja', 'TVR_Shaman_C100_Spell_FylgjaSun', 0x3be7aa, 'master')
]);

const SPELLS_BY_CODE = new Map(SPELLS.map(s => [s.code, s]));

function tierMin(s) {
  const t = TIERS.find(x => x.key === s.tier);
  return t ? t.min : 100;
}

function tierName(s) {
  const t = TIERS.find(x => x.key === s.tier);
  return t ? t.name : s.tier;
}

function norm(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** By code or name; a unique prefix of the name is enough ("eye", "sun fylgja" is not). */
function findSpell(text) {
  const q = norm(text);
  if (!q) return null;
  const exact = SPELLS.find(s => norm(s.code) === q || norm(s.name) === q);
  if (exact) return exact;
  const hits = SPELLS.filter(s => norm(s.name).startsWith(q) || norm(s.name).includes(q));
  return hits.length === 1 ? hits[0] : null;
}

/** 'shaman' | 'kin' | 'outsider' from the Skaal Village rank key (null = not a member). */
function standingOf(rankKey) {
  if (!rankKey) return 'outsider';
  return rankKey === SHAMAN_RANK ? 'shaman' : 'kin';
}

/** Shamanism cap; 0 = closed (an outsider who was never taught). */
function capFor({ rankKey = null, known = [] } = {}) {
  const standing = standingOf(rankKey);
  if (standing !== 'outsider') return CAPS[standing];
  return [...known].some(code => SPELLS_BY_CODE.has(code)) ? CAPS.outsider : 0;
}

/** Spell codes the character may hold now. */
function entitled({ rankKey = null, known = [] } = {}) {
  if (standingOf(rankKey) === 'shaman') return new Set(SPELLS.map(s => s.code));
  const cap = capFor({ rankKey, known });
  return new Set([...known].filter(code => {
    const s = SPELLS_BY_CODE.get(code);
    return s && tierMin(s) <= cap;
  }));
}

/**
 * Can `teacher` give `student` this lesson now?
 * teacher/student: { rankKey, known: Set|Array, lastAt?: ms }, student also { level }.
 */
function checkLesson({ teacher, student, spell: s, now = Date.now() }) {
  if (!s) return { ok: false, code: 'unknown_spell', message: 'There is no such Skaal spell.' };
  if (standingOf(teacher.rankKey) === 'outsider') return { ok: false, code: 'not_skaal', message: 'Only the Skaal teach the gifts of the All-Maker.' };
  if (!entitled(teacher).has(s.code)) return { ok: false, code: 'teacher_unknown', message: `You do not know ${s.name}.` };
  if (new Set(student.known || []).has(s.code)) return { ok: false, code: 'known', message: `They already know ${s.name}.` };
  const standing = standingOf(student.rankKey);
  const cap = CAPS[standing];
  if (tierMin(s) > cap) {
    return {
      ok: false,
      code: 'above_cap',
      message: standing === 'outsider'
        ? 'Only Novice spells are taught outside the Skaal.'
        : `${tierName(s)} spells belong to the Shaman alone.`
    };
  }
  const level = Math.max(1, Math.floor(Number(student.level) || 0));
  if (level < tierMin(s)) {
    return { ok: false, code: 'too_low', message: `${s.name} needs Shamanism ${tierMin(s)}; they are at ${level}.` };
  }
  if (teacher.lastAt && now - teacher.lastAt < TEACH_COOLDOWN_MS) {
    return { ok: false, code: 'teacher_cooldown', message: `You can give another lesson in ${Math.ceil((TEACH_COOLDOWN_MS - (now - teacher.lastAt)) / 60000)} min.` };
  }
  if (student.lastAt && now - student.lastAt < LEARN_COOLDOWN_MS) {
    return { ok: false, code: 'student_cooldown', message: `They can learn a new spell in ${Math.ceil((LEARN_COOLDOWN_MS - (now - student.lastAt)) / 3600000)} h.` };
  }
  return { ok: true };
}

module.exports = {
  PLUGIN,
  ORG_ID,
  SHAMAN_RANK,
  CAPS,
  TEACH_COOLDOWN_MS,
  LEARN_COOLDOWN_MS,
  OFFER_TTL_MS,
  TEACH_RANGE,
  SPELLS,
  getSpell: (code) => SPELLS_BY_CODE.get(code) || null,
  tierMin,
  tierName,
  findSpell,
  standingOf,
  capFor,
  entitled,
  checkLesson
};
