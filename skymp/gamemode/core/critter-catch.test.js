'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const critters = require('./critter-catch');
const theft = require('../world-theft-service');

function setup({ editorId = 'CritterBee', type = 'ACTI', character = { characterId: 9 }, luck = 0 } = {}) {
  const given = [];
  const reports = [];
  let clock = 1000;
  critters.configure({
    espm: { lookup: () => ({ type, editorId }) },
    commands: { getActiveCharacterData: () => character },
    ingredientIds: async () => new Map([['mag_critterbeeingredient', 0xa9195], ['mag_critterpondfish01ingredient', 0x106e1a]]),
    luckBonus: async () => luck,
    random: () => 0.05,
    giveItem: (actorId, baseId, count) => { for (let i = 0; i < count; i++) given.push(baseId); },
    skillsFor: (ids) => theft.harvestSkills(ids),
    reportActivity: (a) => reports.push(a),
    nameOf: (id) => (id === 0xa9195 ? 'Bee' : 'Fish'),
    logger: { warn() {}, error() {} },
    now: () => clock
  });
  return { given, reports, wait: (ms) => { clock += ms; } };
}

test('a caught bee gives a Bee and Alchemy practice', async () => {
  const t = setup();
  assert.equal(await critters.handleCatch(0xff000001, { base: 0xa9169 }), true);
  assert.deepEqual(t.given, [0xa9195]);
  assert.deepEqual(t.reports, [{ characterId: 9, skill: 'alchemist', amount: 4, source: 'catch', what: 'Caught Bee' }]);
});

test('a pond fish is Hunting', async () => {
  const t = setup({ editorId: 'CritterPondFish01' });
  critters.forget(0xff000002);
  assert.equal(await critters.handleCatch(0xff000002, { base: 0x106d28 }), true);
  assert.equal(t.reports[0].skill, 'hunter');
});

test('one catch per gap, known critters only, loaded characters only', async () => {
  let t = setup();
  critters.forget(0xff000003);
  assert.equal(await critters.handleCatch(0xff000003, { base: 1 }), true);
  assert.equal(await critters.handleCatch(0xff000003, { base: 1 }), false, 'too soon');
  t.wait(critters.CATCH_GAP_MS);
  assert.equal(await critters.handleCatch(0xff000003, { base: 1 }), true);

  t = setup({ editorId: 'TrapTripwire01' });
  assert.equal(await critters.handleCatch(0xff000004, { base: 1 }), false);
  t = setup({ type: 'INGR' });
  assert.equal(await critters.handleCatch(0xff000005, { base: 1 }), false);
  t = setup({ character: null });
  assert.equal(await critters.handleCatch(0xff000006, { base: 1 }), false);
  assert.equal(await critters.handleCatch(0xff000006, {}), false);
});

test('every critter gives an ingredient whose skill is known', () => {
  for (const [critter, ingredient] of Object.entries(critters.CRITTERS)) {
    const skills = theft.harvestSkills(`${ingredient} ${critter}`);
    assert.ok(skills.length, critter);
    if (/fish/i.test(critter)) assert.deepEqual(skills, ['hunter'], critter);
    else assert.deepEqual(skills, ['alchemist'], critter);
  }
});

test('the client part only reports the player\'s own activations, once a second at most', () => {
  assert.match(critters.SNIPPET, /getFormID\(\) !== 0x14/);
  assert.match(critters.SNIPPET, /getType\(\) !== 24/);
  assert.match(critters.SNIPPET, /ctx\.sp\.on\('activate'/);
});

test('Luck can catch two at once', async () => {
  const t = setup({ luck: 10 });
  critters.forget(0xff000007);
  assert.equal(await critters.handleCatch(0xff000007, { base: 0xa9169 }), true);
  assert.deepEqual(t.given, [0xa9195, 0xa9195]);
  assert.deepEqual(t.reports, [{ characterId: 9, skill: 'alchemist', amount: 8, source: 'catch', what: 'Caught 2 Bee' }]);
});
