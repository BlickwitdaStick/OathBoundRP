const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert');
const gearTiers = require('./core/gear-tiers');
const gate = require('./gear-gate-service');
const rankKits = require('./core/rank-kits');
const gearPenalty = require('./core/gear-penalty');

const ACTOR = 0xff000001;
const STEEL_SWORD = 0x13989;
const IRON_SWORD = 0x12eb7;
const STEEL_ARMOR = 0x13952;

describe('gear gate', () => {
  let worn, unequipped, notices, levels, numChanges, tokens;

  beforeEach(() => {
    gearTiers.setTable({
      '13989:Skyrim.esm': { skill: 'one_handed', tier: 1 },
      '12eb7:Skyrim.esm': { skill: 'one_handed', tier: 0 },
      '13952:Skyrim.esm': { skill: 'heavy_armor', tier: 1 }
    });
    worn = [];
    unequipped = [];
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
      unequip: (id, baseId) => unequipped.push(baseId),
      ranks: () => null,
      now: () => 1000,
      logger: { log() {}, error() {} }
    });
    gate.recheck(ACTOR);
  });

  it('a Novice keeps a steel sword but cannot get a grip on it', async () => {
    levels.one_handed = 12;
    worn = [{ baseId: IRON_SWORD, count: 1, worn: true }, { baseId: STEEL_SWORD, count: 1, worn: true }];
    assert.deepEqual(await gate.checkActor(ACTOR), []);
    assert.deepEqual(unequipped, []);
    assert.equal(tokens.get(gearPenalty.CLUMSY_TOKEN), 1);
    assert.match(notices[0], /good grip/);
  });

  it('no Heavy Armor skill: heavy armor stays on, uncomfortable and a quarter as good', async () => {
    worn = [{ baseId: STEEL_ARMOR, count: 1, worn: true }];
    assert.deepEqual(await gate.checkActor(ACTOR), []);
    assert.match(notices[0], /uncomfortable/);
    assert.equal(tokens.get(gearPenalty.ARMOR_TOKEN), gearPenalty.armorSteps([{ rating: 300, share: 0.25 }]));
    assert.ok(tokens.get(gearPenalty.ARMOR_TOKEN) > 0);
  });

  it('an Apprentice keeps steel; unknown items are never touched', async () => {
    levels.heavy_armor = 25;
    worn = [{ baseId: STEEL_ARMOR, count: 1, worn: true }, { baseId: 0xabcdef, count: 1, worn: true }];
    assert.deepEqual(await gate.checkActor(ACTOR), []);
    assert.deepEqual(unequipped, []);
    assert.equal(tokens.get(gearPenalty.ARMOR_TOKEN), 0);
    assert.equal(notices.length, 0);
  });

  it('unchanged equipment is not checked again until a recheck', async () => {
    levels.one_handed = 5;
    worn = [{ baseId: IRON_SWORD, count: 1, worn: true }];
    await gate.checkActor(ACTOR);
    worn = [{ baseId: STEEL_SWORD, count: 1, worn: true }];
    assert.deepEqual(await gate.checkActor(ACTOR), [], 'same numChanges: skipped');
    assert.equal(tokens.get(gearPenalty.CLUMSY_TOKEN), 0);
    gate.recheck(ACTOR);
    await gate.checkActor(ACTOR);
    assert.equal(tokens.get(gearPenalty.CLUMSY_TOKEN), 1);
  });

  it('items in the bag, not worn, are ignored', async () => {
    worn = [{ baseId: STEEL_SWORD, count: 1 }];
    assert.deepEqual(await gate.checkActor(ACTOR), []);
  });
});

describe('gear gate: holdstone uniforms and issued kits', () => {
  const GUARD_CUIRASS = 0x800;
  const CAPTAIN_HELM = 0x801;
  let worn, unequipped, notices, rank, tokens;
  const positions = { recruit: 30, guard: 40, captain: 55 };

  beforeEach(() => {
    gearTiers.setTable({
      '800:Skyrim.esm': { skill: 'heavy_armor', tier: 2 },
      '801:Skyrim.esm': { skill: 'heavy_armor', tier: 3 },
      '13952:Skyrim.esm': { skill: 'heavy_armor', tier: 1 }
    });
    rankKits.setData({
      stones: { whiterun: { ranks: {
        guard: { kits: { heavy: ['800:Skyrim.esm'] } },
        captain: { kits: { heavy: ['801:Skyrim.esm'] } }
      } } },
      uniforms: { '800:Skyrim.esm': [['whiterun', 'guard']] }
    });
    worn = [];
    unequipped = [];
    notices = [];
    rank = null;
    gate.shutdown();
    tokens = new Map();
    const findRank = (orgId, key) => (orgId === 'whiterun' && positions[key] ? { key, position: positions[key] } : null);
    const rankIn = (orgId) => (orgId === 'whiterun' && rank ? { key: rank, position: positions[rank] } : null);
    gate.configure({
      mp: () => ({
        get: (id, key) => (key === 'equipment' ? { numChanges: 1, inv: { entries: worn } } : null),
        getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`
      }),
      listActive: () => [ACTOR],
      characterOf: () => ({ characterId: 7 }),
      skillLevel: async () => 0,
      recordType: () => 'ARMO',
      armorRating: () => 100,
      setTokens: (id, baseId, n) => tokens.set(baseId, n),
      ranks: () => ({
        canWearUniform: (_c, desc) => {
          const v = rankKits.canWear(desc, rankIn, findRank);
          return v.ok ? v : { ok: false, orgNames: v.orgIds.map(() => 'Whiterun') };
        },
        isIssuedTo: (_c, desc) => rankKits.issuedTo(desc, rankIn, findRank)
      }),
      notify: (id, text) => notices.push(text),
      unequip: (id, baseId) => unequipped.push(baseId),
      now: () => 1000,
      logger: { log() {}, error() {} }
    });
    gate.recheck(ACTOR);
  });

  it('a stranger in the guard armor has it taken off and is told whose uniform it is', async () => {
    worn = [{ baseId: GUARD_CUIRASS, count: 1, worn: true }];
    assert.deepEqual(await gate.checkActor(ACTOR), [GUARD_CUIRASS]);
    assert.match(notices[0], /uniform of Whiterun/);
  });

  it('a recruit is below the guard uniform', async () => {
    rank = 'recruit';
    worn = [{ baseId: GUARD_CUIRASS, count: 1, worn: true }];
    assert.deepEqual(await gate.checkActor(ACTOR), [GUARD_CUIRASS]);
  });

  it('a guard wears the issued guard armor with no Heavy Armor skill, but not plain steel', async () => {
    rank = 'guard';
    worn = [{ baseId: GUARD_CUIRASS, count: 1, worn: true }, { baseId: STEEL_ARMOR, count: 1, worn: true }];
    assert.deepEqual(await gate.checkActor(ACTOR), []);
    assert.equal(notices.length, 1, 'only the steel is uncomfortable');
    assert.equal(tokens.get(gearPenalty.ARMOR_TOKEN), gearPenalty.armorSteps([{ rating: 100, share: 1 }, { rating: 100, share: 0.25 }]));
  });

  it("a captain's kit is not a guard's: the tier check applies until the rank is reached", async () => {
    rank = 'guard';
    worn = [{ baseId: CAPTAIN_HELM, count: 1, worn: true }];
    await gate.checkActor(ACTOR);
    assert.ok(tokens.get(gearPenalty.ARMOR_TOKEN) > 0);
    rank = 'captain';
    gate.recheck(ACTOR);
    await gate.checkActor(ACTOR);
    assert.equal(tokens.get(gearPenalty.ARMOR_TOKEN), 0);
  });
});
