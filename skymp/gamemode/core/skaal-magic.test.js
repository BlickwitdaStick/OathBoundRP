'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('./skaal-magic');

test('fifteen Triumvirate shaman spells, three per tier, with unique codes and ids', () => {
  assert.equal(rules.SPELLS.length, 15);
  for (const tier of ['novice', 'apprentice', 'adept', 'expert', 'master']) {
    assert.equal(rules.SPELLS.filter(s => s.tier === tier).length, 3, tier);
  }
  assert.equal(new Set(rules.SPELLS.map(s => s.code)).size, 15);
  assert.equal(new Set(rules.SPELLS.map(s => s.localId)).size, 15);
  for (const s of rules.SPELLS) {
    assert.match(s.editorId, /^TVR_Shaman_[ACR]\d{3}_Spell_/);
    const level = Number(s.editorId.match(/_[ACR](\d{3})_/)[1]);
    assert.equal(['novice', 'apprentice', 'adept', 'expert', 'master'][level / 25], s.tier, s.editorId);
    assert.equal(s.desc, `${s.localId.toString(16)}:Triumvirate - Mage Archetypes.esp`);
  }
});

test('findSpell takes a code, a name or a unique part of a name', () => {
  assert.equal(rules.findSpell('stave_of_binding').code, 'stave_of_binding');
  assert.equal(rules.findSpell('Eye of the All-Maker').code, 'eye_of_the_all_maker');
  assert.equal(rules.findSpell('fissure').code, 'fissure');
  assert.equal(rules.findSpell('sun fylgja').code, 'summon_sun_fylgja');
  assert.equal(rules.findSpell('totem'), null, 'three totems: ambiguous');
  assert.equal(rules.findSpell(''), null);
});

test('caps: Shaman 99, Skaal kin 39, a taught outsider 19, anyone else closed', () => {
  assert.equal(rules.capFor({ rankKey: 'jarl' }), 99);
  assert.equal(rules.capFor({ rankKey: 'citizen' }), 39);
  assert.equal(rules.capFor({ rankKey: 'court_mage' }), 39);
  assert.equal(rules.capFor({ rankKey: null, known: ['eye_of_the_all_maker'] }), 19);
  assert.equal(rules.capFor({ rankKey: null, known: [] }), 0);
});

test('the Shaman holds every spell; others hold what they were taught, up to their cap', () => {
  assert.equal(rules.entitled({ rankKey: 'jarl' }).size, 15);
  const taught = ['eye_of_the_all_maker', 'spirit_fire', 'fissure'];
  assert.deepEqual([...rules.entitled({ rankKey: 'citizen', known: taught })].sort(), ['eye_of_the_all_maker', 'spirit_fire']);
  assert.deepEqual([...rules.entitled({ rankKey: null, known: taught })], ['eye_of_the_all_maker'], 'left the Skaal: Novice only');
  assert.equal(rules.entitled({ rankKey: 'jarl', known: [] }).has('fissure'), true);
});

test('lessons: Skaal teachers only, what they hold, within the student cap and level, with cooldowns', () => {
  const shaman = { rankKey: 'jarl', known: [] };
  const kin = { rankKey: 'citizen', known: ['eye_of_the_all_maker'] };
  const s = (code) => rules.getSpell(code);
  const now = 10 * rules.LEARN_COOLDOWN_MS;

  assert.equal(rules.checkLesson({ teacher: shaman, student: { rankKey: null, known: [], level: 0 }, spell: s('eye_of_the_all_maker'), now }).ok, true, 'outsider, Novice');
  assert.equal(rules.checkLesson({ teacher: shaman, student: { rankKey: null, known: [], level: 19 }, spell: s('spirit_fire'), now }).code, 'above_cap');
  assert.equal(rules.checkLesson({ teacher: shaman, student: { rankKey: 'citizen', known: [], level: 19 }, spell: s('spirit_fire'), now }).code, 'too_low');
  assert.equal(rules.checkLesson({ teacher: shaman, student: { rankKey: 'citizen', known: [], level: 20 }, spell: s('spirit_fire'), now }).ok, true);
  assert.equal(rules.checkLesson({ teacher: shaman, student: { rankKey: 'citizen', known: [], level: 39 }, spell: s('fissure'), now }).code, 'above_cap', 'Adept is the Shaman\'s');
  assert.equal(rules.checkLesson({ teacher: kin, student: { rankKey: null, known: [], level: 0 }, spell: s('eye_of_the_all_maker'), now }).ok, true, 'any kin passes on what they hold');
  assert.equal(rules.checkLesson({ teacher: kin, student: { rankKey: null, known: [] }, spell: s('create_water_totem'), now }).code, 'teacher_unknown');
  assert.equal(rules.checkLesson({ teacher: { rankKey: null, known: ['eye_of_the_all_maker'] }, student: { rankKey: null, known: [] }, spell: s('eye_of_the_all_maker'), now }).code, 'not_skaal');
  assert.equal(rules.checkLesson({ teacher: shaman, student: { rankKey: null, known: ['eye_of_the_all_maker'] }, spell: s('eye_of_the_all_maker'), now }).code, 'known');
  assert.equal(rules.checkLesson({ teacher: { ...shaman, lastAt: now - 60000 }, student: { rankKey: null, known: [] }, spell: s('eye_of_the_all_maker'), now }).code, 'teacher_cooldown');
  assert.equal(rules.checkLesson({ teacher: shaman, student: { rankKey: null, known: [], lastAt: now - 3600000 }, spell: s('eye_of_the_all_maker'), now }).code, 'student_cooldown');
});
