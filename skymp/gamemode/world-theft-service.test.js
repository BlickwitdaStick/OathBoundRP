const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

const commands = require('./commands');
const theft = require('./world-theft-service');

const PLAYER = 0xff000010;
const notes = [];
const bounties = [];
commands.getActiveCharacterData = (id) => (id === PLAYER ? { characterId: 7 } : null);
commands.sendNotification = (id, msg) => notes.push(msg);
commands.broadcastProximityMessage = () => {};

const xown = (id) => ({ type: 'XOWN', data: Uint8Array.from([id & 0xff, (id >> 8) & 0xff, (id >> 16) & 0xff, (id >>> 24) & 0xff]) });
const data = (v) => ({ type: 'DATA', data: Uint8Array.from([v & 0xff, (v >> 8) & 0xff, 0, 0, 0, 0, 0, 0]) });

let clock = 0;
function setup({ type = 'INGR', editorId = 'X', refFields = [], cellFields = [], mastered = true, extra = {} } = {}) {
  clock += 10000;
  const records = new Map([[0x100, refFields], [0x200, cellFields], [0x50, [data(40)]]]);
  theft.configure({
    mp: {
      get: (id, prop) => (prop === 'baseDesc' ? '50:Skyrim.esm' : prop === 'locationalData' ? { cellOrWorldDesc: '200:Skyrim.esm', pos: [0, 0, 0] } : null),
      getIdFromDesc: (desc) => parseInt(desc, 16)
    },
    espm: { lookup: () => ({ type, editorId }), fieldsOf: (id) => records.get(id) || [] },
    holdAt: () => 'Whiterun Hold',
    addBounty: async (...a) => { bounties.push(a); },
    hasMastered: () => mastered,
    luckBonus: async () => 0,
    commands,
    logger: { log() {}, error() {} },
    now: () => clock,
    ...extra
  });
}

beforeEach(() => { notes.length = 0; bounties.length = 0; });

test('an unowned item is free to take', async () => {
  setup();
  assert.equal(theft.onActivate(0x100, PLAYER), undefined);
  await new Promise((r) => setImmediate(r));
  assert.equal(bounties.length, 0);
});

test('an item owned by someone is theft: allowed and noticed, but no bounty', async () => {
  setup({ refFields: [xown(0x1a675)] });
  assert.equal(theft.onActivate(0x100, PLAYER), undefined);
  await new Promise((r) => setImmediate(r));
  assert.equal(bounties.length, 0);
  assert.match(notes[0], /stole/);
});

test('an item in an owned cell is theft; the player faction owning it is not', async () => {
  setup({ cellFields: [xown(0x1a675)] });
  theft.onActivate(0x100, PLAYER);
  await new Promise((r) => setImmediate(r));
  assert.equal(notes.length, 1);
  notes.length = 0;
  setup({ cellFields: [xown(0xdb1)] });
  theft.onActivate(0x100, PLAYER);
  await new Promise((r) => setImmediate(r));
  assert.equal(notes.length, 0);
});

test('anyone can harvest a plant; Alchemy decides how much is kept', async () => {
  const timers = [];
  const changes = [];
  let inv = [];
  setup({ type: 'FLOR', mastered: false, extra: {
    mp: {
      get: (id, prop) => (prop === 'inventory' ? { entries: inv.slice() } : prop === 'baseDesc' ? '50:Skyrim.esm' : null),
      getIdFromDesc: (desc) => parseInt(desc, 16)
    },
    setTimeout: (fn) => timers.push(fn),
    changeItem: (a, b, n) => changes.push([b, n]),
    random: () => 0.1,
    skillTier: async () => 4
  } });
  assert.equal(theft.onActivate(0x100, PLAYER), undefined);
  inv = [{ baseId: 0x77, count: 1 }];
  await timers.shift()();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(changes, [[0x77, -1]]);
  assert.match(notes[0], /ruin/);
});

test('every item harvested is practice for the skills that know it', async () => {
  const timers = [];
  const reports = [];
  const changes = [];
  let inv = [];
  require('./core/form-names')._setForTest({ 0x50: 'Potato Plant', 0x77: 'Potato' });
  setup({ type: 'FLOR', editorId: 'FoodPotato', mastered: false, extra: {
    mp: {
      get: (id, prop) => (prop === 'inventory' ? { entries: inv.slice() } : prop === 'baseDesc' ? '50:Skyrim.esm' : null),
      getIdFromDesc: (desc) => parseInt(desc, 16)
    },
    setTimeout: (fn) => timers.push(fn),
    changeItem: (a, b, n) => changes.push([b, n]),
    random: () => 0.9,
    reportActivity: (a) => reports.push(a),
    skillTier: async () => 4
  } });
  theft.onActivate(0x100, PLAYER);
  inv = [{ baseId: 0x77, count: 1 }];
  await timers.shift()();
  await new Promise((r) => setImmediate(r));
  assert.equal(theft.HARVEST_EXP, 4);
  assert.deepEqual(reports, [{ characterId: 7, skill: 'farmer', amount: 4, source: 'harvest', what: 'Harvested Potato' }]);

  // A Master takes two more: three items, 4 EXP each.
  reports.length = 0;
  inv = [];
  setup({ type: 'FLOR', editorId: 'FoodPotato', mastered: true, extra: {
    mp: {
      get: (id, prop) => (prop === 'inventory' ? { entries: inv.slice() } : prop === 'baseDesc' ? '50:Skyrim.esm' : null),
      getIdFromDesc: (desc) => parseInt(desc, 16)
    },
    setTimeout: (fn) => timers.push(fn),
    changeItem: (a, b, n) => changes.push([b, n]),
    random: () => 0.1,
    reportActivity: (a) => reports.push(a),
    skillTier: async () => 4
  } });
  theft.onActivate(0x100, PLAYER);
  inv = [{ baseId: 0x77, count: 1 }];
  await timers.shift()();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(changes, [[0x77, 2]]);
  assert.deepEqual(reports, [{ characterId: 7, skill: 'farmer', amount: 12, source: 'harvest', what: 'Harvested 3 Potato' }]);
  require('./core/form-names')._setForTest(null);
});

test('crops are Farming, salt is Innkeeping or Prospecting, the rest Alchemy', () => {
  assert.deepEqual(theft.harvestSkills('FoodPotato'), ['farmer']);
  assert.deepEqual(theft.harvestSkills('Wheat'), ['farmer']);
  assert.deepEqual(theft.harvestSkills('FoodCabbage'), ['farmer']);
  assert.deepEqual(theft.harvestSkills('SaltPile'), ['innkeeper', 'prospector']);
  assert.deepEqual(theft.harvestSkills('FireSalts'), ['alchemist']);
  assert.deepEqual(theft.harvestSkills('BlueMountainFlower'), ['alchemist']);
  assert.deepEqual(theft.harvestSkills('BirdEgg03 ChickenNest'), ['farmer']);
  assert.deepEqual(theft.harvestSkills('BirdEgg03'), ['farmer'], 'the Chicken\'s Egg alone');
  assert.deepEqual(theft.harvestSkills('BirdEgg01'), ['alchemist']);
  for (const id of ['BSKRice BSKTreeFloraRice01', 'BSKFoodStrawberry BSKTreeFloraStrawberry01', 'BSKFoodWatermelon BSKTreeFloraWatermelonCluster01', 'BSKBlackberries01 BSKTreeFloraBlackberry04', 'MAG_FoodMammothCheeseBowl MammothCheese01', 'FoodMilk CowMilk']) assert.deepEqual(theft.harvestSkills(id), ['farmer'], id);
  for (const id of ['MAG_FoodButter BYOHButterChurn', 'BYOHHouseMead BYOHMeadBarrel', 'CYRFoodWine01 CYRFloraWine01', 'CYRFoodSpicedWine CYRFloraSpicedWine']) assert.deepEqual(theft.harvestSkills(id), ['innkeeper'], id);
  for (const id of ['MAG_FoodRabbit HangingRabbit01', 'MAG_FoodPheasant HangingPheasant01', 'MAG_FoodSkeeverCooked CharredSkeever03', 'BSKFoodRatMeatCooked BSKCharredRat', 'FoodHorkerMeat DLC2HorkerDead01', 'MAG_FoodSalmon MAG_FXAmbWaterSalmon01A', 'MAG_BYOHSalmonRoe01 DeadFXSalmon01', 'CYRFoodTrout CYRDeadTrout01', 'MAG_CritterPondFish01Ingredient WHOarFish', 'MAG_FishFoodBucketFish ccBGSSSE001_BucketfishFlora01A', 'MAG_FishFoodTripodFish ccBGSSSE001_TripodfishFlora', 'ccBGSSSE001_JuvenileMudcrabIng ccBGSSSE001_JuvenileMudcrabFlora', 'FoodClamMeat Clam01', 'MAG_Pearl DLC2PearlOysterLarge01', 'MAG_PearlSmall DLC2PearlOysterThin01']) assert.deepEqual(theft.harvestSkills(id), ['hunter'], id);
  for (const id of ['BSKMilkThistle BSKTreeFloraMilkThistle01', 'MAG_SlaughterfishEgg01 SlaughterfishEggNest01', 'MAG_JazBay TreeFloraJazBay01']) assert.deepEqual(theft.harvestSkills(id), ['alchemist'], id);
  assert.deepEqual(theft.harvestSkills('BirdEgg01 BirdsNest'), ['alchemist']);
  assert.deepEqual(theft.harvestSkills('TundraCotton TreeFloraTundraCotton01'), ['alchemist']);
  assert.deepEqual(theft.harvestSkills('MAG_TundraCotton TundraCotton01'), ['alchemist']);
  assert.deepEqual(theft.harvestSkills('Nightshade TreeFloraNightshade01'), ['alchemist']);
  assert.deepEqual(theft.harvestSkills('MAG_Nightshade BYOHHouseIngrdNightshade01'), ['alchemist']);
});

test('plant yields: unskilled lose some, the more skilled take more', () => {
  assert.equal(theft.plantYield(false, 0, () => 0.39), -1);
  assert.equal(theft.plantYield(false, 0, () => 0.41), 0);
  assert.equal(theft.plantYield(true, 0, () => 0.25), 0);
  assert.equal(theft.plantYield(true, 2, () => 0.25), 1);
  assert.equal(theft.plantYield(true, 4, () => 0.1), 2);
});

test('after a harvest nothing else can be picked for the shortest animation; the bar is the game\'s own', () => {
  setup({ type: 'FLOR', editorId: 'FoodPotato', mastered: null, extra: { setTimeout: () => {} } });
  assert.equal(theft.onActivate(0x100, PLAYER), undefined, 'skills not loaded yet: not blocked');
  clock += 600;
  assert.equal(theft.onActivate(0x100, PLAYER), false);
  clock += 100;
  assert.equal(theft.onActivate(0x100, PLAYER), undefined);
});

test('dropped items and non-players are ignored', () => {
  setup({ refFields: [xown(0x1a675)] });
  assert.equal(theft.onActivate(0xff000123, PLAYER), undefined);
  assert.equal(theft.onActivate(0x100, 0x14), undefined);
});

test('one pickup per cooldown: a second grab right after is blocked', () => {
  setup();
  assert.equal(theft.onActivate(0xff000200, PLAYER), undefined);
  clock += 300;
  assert.equal(theft.onActivate(0xff000201, PLAYER), false);
  clock += theft.PICKUP_COOLDOWN_MS;
  assert.equal(theft.onActivate(0xff000201, PLAYER), undefined);
});

test('coins, gems, keys and arrows have no pickup cooldown', () => {
  for (const [type, editorId] of [['MISC', 'Gold001'], ['MISC', 'GemRuby'], ['MISC', 'Lockpick'], ['KEYM', 'X'], ['AMMO', 'X']]) {
    setup({ type, editorId });
    assert.equal(theft.onActivate(0xff000200, PLAYER), undefined, editorId);
    assert.equal(theft.onActivate(0xff000201, PLAYER), undefined, editorId);
  }
  setup({ type: 'MISC', editorId: 'IngotIron' });
  assert.equal(theft.onActivate(0xff000200, PLAYER), undefined);
  assert.equal(theft.onActivate(0xff000201, PLAYER), false);
});

test('a plant already gathered says so and gives nothing', () => {
  setup({ type: 'FLOR', mastered: null, extra: { isHarvested: () => true, setTimeout: () => { throw new Error('no harvest'); } } });
  assert.equal(theft.onActivate(0x100, PLAYER), false);
  assert.match(notes[0], /Already gathered/);
});

test('a harvest during the wait is refused with a word why', () => {
  setup({ type: 'FLOR', mastered: null, extra: { isHarvested: () => false, setTimeout: () => {} } });
  assert.equal(theft.onActivate(0x100, PLAYER), undefined);
  clock += 300;
  assert.equal(theft.onActivate(0x100, PLAYER), false);
  assert.match(notes[notes.length - 1], /still gathering/);
});

test('Luck can add one more to a harvest, never to a ruined one', async () => {
  const run = async (mastered, luck, rolls) => {
    const timers = [];
    const changes = [];
    let inv = [];
    setup({ type: 'FLOR', mastered, extra: {
      mp: {
        get: (id, prop) => (prop === 'inventory' ? { entries: inv.slice() } : prop === 'baseDesc' ? '50:Skyrim.esm' : null),
        getIdFromDesc: (desc) => parseInt(desc, 16)
      },
      setTimeout: (fn) => timers.push(fn),
      changeItem: (a, b, n) => changes.push(n),
      random: () => rolls.shift(),
      luckBonus: async () => luck,
      skillTier: async () => 0
    } });
    theft.onActivate(0x100, PLAYER);
    inv = [{ baseId: 0x77, count: 1 }];
    await timers.shift()();
    await new Promise((r) => setImmediate(r));
    return changes;
  };
  assert.deepEqual(await run(true, 10, [0.99, 0.05]), [1]);
  assert.match(notes[0], /Luck is with you/);
  assert.deepEqual(await run(true, 10, [0.99, 0.5]), []);
  assert.deepEqual(await run(true, 0, [0.99, 0]), []);
  assert.deepEqual(await run(false, 10, [0, 0]), [-1]);
});
