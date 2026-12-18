'use strict';
const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');

const nature = require('./nature-magic');
const skills = require('./skills');
const trees = require('./skill-trees');

beforeEach(() => nature._resetForTest());

test('15 Druid spells, three per tier, all from Triumvirate', () => {
  assert.equal(nature.SPELLS.length, 15);
  for (const tier of ['novice', 'apprentice', 'adept', 'expert', 'master']) {
    assert.equal(nature.namesOfTier(tier).length, 3, tier);
  }
  for (const s of nature.SPELLS) {
    assert.match(s.editorId, /^TVR_Druid_[ACR]\d{3}_Spell_/);
    assert.ok(s.desc.endsWith(':Triumvirate - Mage Archetypes.esp'));
    assert.ok(!s.desc.startsWith('0x'), 'form desc has no 0x prefix');
  }
  assert.equal(new Set(nature.SPELLS.map(s => s.localId)).size, 15);
});

test('the tier in the editor id matches the tier given', () => {
  const byNumber = { '000': 'novice', '025': 'apprentice', '050': 'adept', '075': 'expert', '100': 'master' };
  for (const s of nature.SPELLS) {
    assert.equal(s.tier, byNumber[/_[ACR](\d{3})_/.exec(s.editorId)[1]], s.name);
  }
});

test('no spell is shared with Skaal magic', () => {
  const skaal = require('./skaal-magic');
  const skaalIds = new Set(skaal.SPELLS.map(s => s.localId));
  for (const s of nature.SPELLS) assert.ok(!skaalIds.has(s.localId), s.name);
});

test('Nature is an open magic skill: needs the basics of spellcasting, never a mastery', () => {
  const skill = skills.getSkill('nature');
  assert.equal(skill.category, 'magic');
  assert.ok(!skill.restricted);
  assert.equal(skills.isChoosable('nature'), false);
  assert.equal(skills.isMagicSchool('nature'), true);
  assert.equal(skills.isOpenTo('nature', { magicUnlocked: false }), false);
  assert.equal(skills.isOpenTo('nature', { magicUnlocked: true }), true);
  assert.equal(skills.findSkill('druid').code, 'nature');
});

test('the F3 tree names each tier\'s spells', () => {
  const text = JSON.stringify(trees.linesOf('nature'));
  assert.match(text, /Novice Druid: Druidcraft, Call Raven and Spirit of the Oak\./);
  assert.match(text, /Master Druid: Chase the Horizon, Call Hound of Hircine and Spirit of the Sun\./);
});

test('isNatureSpell knows the runtime ids once the plugin is loaded', () => {
  const api = { getIdFromDesc: (desc) => (desc.startsWith('28e6e9:') ? 0x0528e6e9 : desc.startsWith('27009a:') ? 0x0527009a : 0) };
  const quiet = { warn: () => {} };
  assert.equal(nature.isNatureSpell(0x0528e6e9, api, quiet), true);
  assert.equal(nature.isNatureSpell(0x0527009a, api, quiet), true);
  assert.equal(nature.isNatureSpell(0x00012fcd, api, quiet), false);
});

test('without the server api nothing counts as a Nature spell', () => {
  assert.equal(nature.isNatureSpell(0x0528e6e9, null), false);
});
