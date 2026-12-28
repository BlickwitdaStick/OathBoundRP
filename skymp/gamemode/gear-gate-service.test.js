const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert');
const gearTiers = require('./core/gear-tiers');
const gate = require('./gear-gate-service');
const gearPenalty = require('./core/gear-penalty');

const ACTOR = 0xff000001;
const STEEL_SWORD = 0x13989;
const IRON_SWORD = 0x12eb7;
const STEEL_ARMOR = 0x13952;

describe('gear gate', () => {
  let worn, notices, levels, numChanges, tokens;

  beforeEach(() => {
    gearTiers.setTable({
      '13989:Skyrim.esm': { skill: 'one_handed', tier: 1 },
      '12eb7:Skyrim.esm': { skill: 'one_handed', tier: 0 },
      '13952:Skyrim.esm': { skill: 'heavy_armor', tier: 1 }
    });
    worn = [];
    notices = [];
    levels = {};
    numChanges = 1;
    tokens = new Map();
    gate.configure({
      recordType: (id) => (id === STEEL_ARMOR ? 'ARMO' : 'WEAP'),
      armorRating: (id) => (id === STEEL_ARMOR ? 300 : 0),
      setTokens: (id, baseId, n) => tokens.set(baseId, n),
      mp: () => ({
        get: (id, key) => (key === 'equipment' ? { numChanges, inv: { entries: worn } } : null),
        getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`
      }),
      listActive: () => [ACTOR],
      characterOf: () => ({ characterId: 7 }),
      skillLevel: async (_c, skill) => levels[skill] || 0,
      notify: (id, text) => notices.push(text),
      now: () => 1000,
      logger: { log() {}, error() {} }
    });
    gate.recheck(ACTOR);
  });

  it('a Novice keeps a steel sword but cannot get a grip on it', async () => {
    levels.one_handed = 12;
    worn = [{ baseId: IRON_SWORD, count: 1, worn: true }, { baseId: STEEL_SWORD, count: 1, worn: true }];
    await gate.checkActor(ACTOR);
    assert.equal(tokens.get(gearPenalty.CLUMSY_TOKEN), 1);
    assert.match(notices[0], /good grip/);
  });

  it('no Heavy Armor skill: heavy armor stays on, uncomfortable and a quarter as good', async () => {
    worn = [{ baseId: STEEL_ARMOR, count: 1, worn: true }];
    await gate.checkActor(ACTOR);
    assert.match(notices[0], /uncomfortable/);
    assert.equal(tokens.get(gearPenalty.ARMOR_TOKEN), gearPenalty.armorSteps([{ rating: 300, share: 0.25 }]));
    assert.ok(tokens.get(gearPenalty.ARMOR_TOKEN) > 0);
  });

  it('an Apprentice keeps steel; unknown items are never touched', async () => {
    levels.heavy_armor = 25;
    worn = [{ baseId: STEEL_ARMOR, count: 1, worn: true }, { baseId: 0xabcdef, count: 1, worn: true }];
    await gate.checkActor(ACTOR);
    assert.equal(tokens.get(gearPenalty.ARMOR_TOKEN), 0);
    assert.equal(notices.length, 0);
  });

  it('unchanged equipment is not checked again until a recheck', async () => {
    levels.one_handed = 5;
    worn = [{ baseId: IRON_SWORD, count: 1, worn: true }];
    await gate.checkActor(ACTOR);
    worn = [{ baseId: STEEL_SWORD, count: 1, worn: true }];
    await gate.checkActor(ACTOR); // same numChanges: skipped
    assert.equal(tokens.get(gearPenalty.CLUMSY_TOKEN), 0);
    gate.recheck(ACTOR);
    await gate.checkActor(ACTOR);
    assert.equal(tokens.get(gearPenalty.CLUMSY_TOKEN), 1);
  });

  it('items in the bag, not worn, are ignored', async () => {
    worn = [{ baseId: STEEL_SWORD, count: 1 }];
    await gate.checkActor(ACTOR);
  });
});

describe('gear gate: tiers shown in the inventory', () => {
  let levels, sent, character;

  beforeEach(() => {
    levels = {};
    sent = [];
    character = { characterId: 7 };
    gate.configure({
      mp: () => null,
      listActive: () => [ACTOR],
      characterOf: () => character,
      skillLevel: async (_c, skill) => levels[skill] || 0,
      setView: (id, value) => sent.push({ id, value }),
      now: () => 1000,
      logger: { log() {}, error() {} }
    });
    gate.recheck(ACTOR);
  });

  it('sends each gear skill tier; a skill not taken counts as Novice', async () => {
    levels = { heavy_armor: 45, one_handed: 12, archery: 85 };
    await gate.pushView(ACTOR);
    assert.deepEqual(sent, [{ id: ACTOR, value: { sentAt: 1000, tiers: { heavy_armor: 2, light_armor: 0, one_handed: 0, two_handed: 0, archery: 4 } } }]);
  });

  it('sends once per character, again after a recheck or a character switch', async () => {
    await gate.pushView(ACTOR);
    await gate.pushView(ACTOR);
    assert.equal(sent.length, 1);
    levels.light_armor = 25;
    gate.recheck(ACTOR);
    await gate.pushView(ACTOR);
    assert.equal(sent[1].value.tiers.light_armor, 1);
    character = { characterId: 8 };
    await gate.pushView(ACTOR);
    assert.equal(sent.length, 3);
  });

  it('the game script parses', () => {
    assert.doesNotThrow(() => new Function('ctx', gate.VIEW_SNIPPET));
  });
});

describe('gear gate: the inventory colours in the game', () => {
  it('colours rows by the character tier and ignores rows without a tier', () => {
    const L = '_root.Menu_mc.inventoryLists.itemList.entryList';
    const vals = new Map(Object.entries({
      [`InventoryMenu|${L}.length`]: 3,
      [`InventoryMenu|${L}.0.infoCastLevel`]: 'Adept', [`InventoryMenu|${L}.0.infoSchoolName`]: 'Heavy Armor', [`InventoryMenu|${L}.0.formId`]: 11,
      [`InventoryMenu|${L}.1.infoCastLevel`]: 'Expert', [`InventoryMenu|${L}.1.infoSchoolName`]: 'Heavy Armor',
      [`InventoryMenu|${L}.2.formId`]: 12
    }));
    const invoked = [];
    let onUpdate = null;
    const Ui = {
      isMenuOpen: (m) => m === 'InventoryMenu',
      getInt: (m, p) => Number(vals.get(`${m}|${p}`)) || 0,
      getString: (m, p) => vals.get(`${m}|${p}`) || '',
      setInt: (m, p, v) => vals.set(`${m}|${p}`, v),
      invokeInt: (m, p) => invoked.push(p)
    };
    const ctx = { state: {}, value: { sentAt: 1, tiers: { heavy_armor: 2 } }, sp: { Ui, on: (e, f) => { onUpdate = f; } } };
    new Function('ctx', gate.VIEW_SNIPPET)(ctx);
    onUpdate();
    assert.equal(vals.get(`InventoryMenu|${L}.0.obTierColor`), 0xa6d99a);
    assert.equal(vals.get(`InventoryMenu|${L}.0.obTierRank`), 3);
    assert.equal(vals.get(`InventoryMenu|${L}.1.obTierColor`), 0xe07a7a);
    assert.equal(vals.get(`InventoryMenu|${L}.2.obTierColor`), undefined);
    assert.deepEqual(invoked, ['_root.Menu_mc.inventoryLists.itemList.requestInvalidate']);
  });
});
