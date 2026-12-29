'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('./skills-service');
const skills = require('./core/skills');
const skillActivity = require('./core/skill-activity');

const PLAYER = 0xff000010;
const TEACHER = 0xff000020;
const STAFF = 0xff000030;
/** Plugin records the fake server answers lookupEspmRecordById with. */
const espmRecords = new Map();

function setup({ staffActors = [STAFF] } = {}) {
  service._resetForTest();
  const writes = [];
  const notes = [];
  const sets = [];
  let now = 1_000_000;
  const where = { cell: '1a26f:Skyrim.esm' };
  const characters = new Map([
    [PLAYER, { characterId: 1 }],
    [TEACHER, { characterId: 2 }],
    [STAFF, { characterId: 3 }]
  ]);
  const db = {
    async query(sql, params) {
      if (/^\s*SELECT/i.test(sql)) return [];
      writes.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      return { affectedRows: 1 };
    }
  };
  const commands = {
    getActiveCharacterData: (actorId) => characters.get(actorId) || null,
    getActiveActorByCharacterId: (id) => {
      for (const [actorId, c] of characters) if (c.characterId === id) return actorId;
      return null;
    },
    listActiveActorIds: () => [...characters.keys()],
    sendNotification: (actorId, message) => notes.push({ actorId, message })
  };
  const mpApi = {
    get: (actorId, prop) => {
      if (prop === 'appearance') return { raceId: 0x13746, isFemale: false };
      if (prop === 'locationalData') return { cellOrWorldDesc: where.cell, pos: [0, 0, 0] };
      return null;
    },
    set: (actorId, prop, value) => sets.push({ actorId, prop, value }),
    lookupEspmRecordById: (id) => (espmRecords.has(id) ? { record: espmRecords.get(id), toGlobalRecordId: (local) => local } : {})
  };
  service.configure({
    db,
    commands,
    admin: { hasPermission: (actorId, perm) => perm === service.PERMISSION && staffActors.includes(actorId) },
    mp: () => mpApi,
    logger: { log() {}, warn() {}, error() {} },
    now: () => now,
    changeWaits: true,
    trackedPlugins: ['Mundus.esp']
  });
  return {
    writes,
    notes,
    sets,
    advance: (ms) => { now += ms; },
    /** Puts every actor inside the Temple of Kynareth (or back outside). */
    inTemple: (on = true) => { where.cell = on ? '165a7:Skyrim.esm' : '1a26f:Skyrim.esm'; },
    lastPayload: (actorId, prop = service.PROPERTY) => {
      const hits = sets.filter(s => s.actorId === actorId && s.prop === prop);
      return hits.length ? hits[hits.length - 1].value : null;
    }
  };
}

async function start(characterId = 1, actorId = PLAYER, pick = { skills: ['prospector', 'two_handed', 'heavy_armor'] }) {
  return service.chooseStart(characterId, actorId, pick);
}

test('chooseStart: base attributes from race/sex, 1 to 5 skills of any category, only once', async () => {
  const t = setup();
  const r = await start();
  assert.equal(r.ok, true, r.message);
  const profile = service.buildProfile(await service.loadState(1));
  assert.equal(profile.chosen, true);
  assert.equal(profile.race, 'Nord');
  assert.deepEqual(profile.masteries.skills, ['prospector', 'two_handed', 'heavy_armor']);
  assert.equal(profile.masteries.free, 2);
  const view = (code) => profile.skills.find(s => s.code === code);
  assert.deepEqual([view('two_handed').mastered, view('two_handed').cap, view('two_handed').level], [true, 99, 1]);
  assert.equal(view('stealth'), undefined, 'a skill not chosen is not shown');
  assert.deepEqual(profile.skills.map(s => s.code).sort(), ['heavy_armor', 'prospector', 'two_handed'], 'only chosen skills are listed');
  assert.ok(profile.available.includes('stealth'), 'it can still be taken up');
  assert.ok(!profile.available.includes('destruction'), 'magic closed until taught');
  assert.equal(profile.attributes.find(a => a.key === 'strength').value, 50);
  assert.equal(profile.attributes.find(a => a.key === 'intelligence').modifier, -4);
  assert.ok(t.writes.some(w => /INSERT INTO character_progression/.test(w.sql)));
  assert.equal((await start()).ok, false, 'cannot choose twice');
  assert.equal((await start(2, TEACHER, { skills: ['stealth', 'block', 'athletics', 'archery', 'hunter', 'one_handed'] })).ok, false, 'five at most');
  // Older menus send {profession, combat, armor}: read as three masteries.
  assert.equal((await start(2, TEACHER, { profession: 'hunter', combat: 'archery', armor: 'light_armor' })).ok, true);
  assert.deepEqual(service.buildProfile(await service.loadState(2)).masteries.skills, ['hunter', 'archery', 'light_armor']);
});

test('every EXP gain shows in chat: what was done, the skill and the EXP', async () => {
  const t = setup();
  await start(1, PLAYER, { skills: ['alchemist'] });
  await service.awardExp(1, 'alchemist', 8, { what: 'Picked Lavender' });
  assert.ok(t.notes.some(n => n.message === 'Picked Lavender: Alchemy +8 XP'), JSON.stringify(t.notes.map(n => n.message)));
  const before = t.notes.length;
  await service.awardExp(1, 'farmer', 8, { what: 'Harvested Potato' });
  assert.equal(t.notes.length, before, 'a skill not owned says nothing');
  await service.awardExp(1, 'alchemist', 8, { source: 'staff' });
  assert.equal(t.notes.length, before, 'staff grants answer for themselves');
});

test('awardExp: only chosen skills grow; tier-up names the line and the pick', async () => {
  const t = setup();
  await start(1, PLAYER, { skills: ['prospector'] });
  assert.equal((await service.awardExp(1, 'farmer', 30)).code, 'not_owned', 'a skill not chosen does not grow');
  assert.equal((await service.loadState(1)).skills.get('farmer'), undefined, 'and gets no row');
  assert.equal((await service.awardExp(1, 'destruction', 30)).code, 'not_owned', 'magic needs the basics');
  const r = await service.awardExp(1, 'prospector', skills.expForLevel(20));
  assert.equal(r.level, 20);
  assert.equal(r.tier, 'Apprentice');
  const note = t.notes.find(n => /Prospecting: you are now an Apprentice/.test(n.message));
  assert.ok(note, 'tier-up notice');
  assert.match(note.message, /You haul more ore: \+15 carry weight\./, 'names the tier line');
  assert.match(note.message, /Choose your Apprentice perk in the skills menu \(K\)\./);
  const payload = t.lastPayload(PLAYER);
  assert.ok(payload, 'progression pushed to the client');
  assert.equal(payload.av.OneHanded, 0, 'not chosen: 0');
  assert.equal(payload.av.Destruction, 0, 'closed school: 0');
  assert.equal(payload.av.CarryWeight, 300 + 15 + 15, 'Ore Hauler I and II');
  assert.equal(payload.av.Health, skills.derivedStats(skills.baseAttributes("nord", false)).Health, 'no Farming line: farming was not chosen');
  assert.equal(t.lastPayload(PLAYER, 'maxHealth'), payload.av.Health, 'the server measures damage against the same health');
});

test('EXP never reaches Legendary; staff Legendary is 100 and stays 100', async () => {
  setup();
  await start();
  await service.awardExp(1, 'two_handed', 1e12);
  let s = service.buildProfile(await service.loadState(1)).skills.find(x => x.code === 'two_handed');
  assert.equal(s.level, 99);
  assert.equal(s.tier, 'Master');
  const r = await service.staffSetLegendary(1, 'two_handed', true, 'Sunders shields', 3);
  assert.equal(r.ok, true);
  await service.awardExp(1, 'two_handed', 10);
  s = service.buildProfile(await service.loadState(1)).skills.find(x => x.code === 'two_handed');
  assert.equal(s.level, 100);
  assert.equal(s.tier, 'Legendary');
  assert.equal(s.legendaryBonus, 'Sunders shields');
  assert.equal((await service.staffSetLevel(1, 'two_handed', 100, 3)).ok, false, '/skillset cannot reach 100');
});

test('magic: apart from the masteries; once learned every school is open to 99 and none takes a slot', async () => {
  setup();
  await start(1, PLAYER, { skills: ['prospector', 'two_handed'] });
  await start(2, TEACHER, { skills: ['stealth'] });
  assert.equal((await service.masterSkill(1, 'destruction')).code, 'not_choosable');
  assert.equal((await service.awardExp(1, 'illusion', 50)).code, 'not_owned', 'closed before spellcasting');
  assert.match((await service.unlockMagic({ teacherCharacterId: 2, studentCharacterId: 1 })).message, /Master of a school/);
  assert.equal((await service.unlockMagic({ teacherCharacterId: 3, studentCharacterId: 2, isStaff: true })).ok, true);
  assert.equal((await service.chooseMagic(2, 'destruction')).ok, true, 'older menus: nothing to choose');
  await service.staffSetLevel(2, 'destruction', 80, 3);
  assert.equal((await service.unlockMagic({ teacherCharacterId: 2, studentCharacterId: 1 })).ok, true);
  for (const school of ['alteration', 'conjuration', 'destruction', 'illusion', 'restoration', 'nature']) {
    assert.ok((await service.awardExp(1, school, 50)).gained > 0, school + ' earns EXP');
  }
  await service.staffSetLevel(1, 'illusion', 95, 3);
  const profile = service.buildProfile(await service.loadState(1));
  assert.equal(profile.skills.find(s => s.code === 'illusion').level, 95, 'past Adept without a mastery');
  assert.deepEqual(profile.masteries.skills.sort(), ['prospector', 'two_handed']);
  assert.equal(profile.masteries.free, 3);
  assert.ok(!profile.available.includes('destruction'));
  assert.equal((await service.masterSkill(1, 'stealth')).ok, true);
});

test('magic: reading a spell tome teaches nothing by itself', async () => {
  setup();
  await start(1, PLAYER, { skills: ['prospector'] });
  await service.handleReport(PLAYER, { kind: 'tome', spell: 0x12fcd });
  assert.deepEqual(await service.taughtOf(1), { magic: false, enchanting: false });
});

test('enchanting: unknown until a Master Enchanter or staff teaches it, then chosen like any skill', async () => {
  const t = setup();
  const offered = async () => {
    await service.handleUiEvent(PLAYER, { type: 'skills:open', data: {} });
    const { profile, catalog } = t.lastPayload(PLAYER, service.PANEL_PROPERTY);
    return [profile.available.includes('enchanter'), catalog.some(c => c.skills.some(x => x.code === 'enchanter'))];
  };
  await start(1, PLAYER, { skills: ['prospector'] });
  await start(2, TEACHER, { skills: ['prospector'] });
  assert.deepEqual(await offered(), [false, false]);
  assert.match((await service.masterSkill(1, 'enchanter')).message, /Master Enchanter/);
  assert.match((await service.unlockEnchanting({ teacherCharacterId: 2, studentCharacterId: 1 })).message, /Only a Master/);
  assert.equal((await service.staffGrantSkill(2, 'enchanter', 'master', 3)).ok, true, 'staff open it too');
  await service.staffSetLevel(2, 'enchanter', 79, 3);
  assert.equal((await service.unlockEnchanting({ teacherCharacterId: 2, studentCharacterId: 1 })).ok, false, 'Expert is not enough');
  await service.staffSetLevel(2, 'enchanter', 80, 3);
  assert.equal((await service.unlockEnchanting({ teacherCharacterId: 2, studentCharacterId: 2 })).ok, false);
  assert.equal((await service.unlockEnchanting({ teacherCharacterId: 2, studentCharacterId: 1 })).ok, true);
  assert.ok(t.writes.some(w => /enchanting_unlocked = 1/.test(w.sql)));
  assert.deepEqual(await offered(), [true, true]);
  assert.equal((await service.masterSkill(1, 'enchanter')).ok, true);
});

test('masteries: a free slot is filled anywhere; a change needs a temple and waits 1, 3, 7, then 30 days', async () => {
  const t = setup();
  await start(1, PLAYER, { skills: ['one_handed', 'block'] });
  assert.equal((await service.masterSkill(1, 'stealth')).ok, true, 'free slot, no temple');
  await service.awardExp(1, 'one_handed', skills.expForLevel(85));
  assert.equal(service.buildProfile(await service.loadState(1)).skills.find(s => s.code === 'one_handed').level, 85);

  const change = { release: ['one_handed'], master: 'archery' };
  assert.equal((await service.swapMastery(1, PLAYER, change)).code, 'no_temple');
  t.inTemple();
  let panel = (await service.handleUiEvent(PLAYER, { type: 'skills:open', data: {} }), t.lastPayload(PLAYER, service.PANEL_PROPERTY));
  assert.equal(panel.profile.masteries.atTemple, true);
  const r = await service.swapMastery(1, PLAYER, change);
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /next change is possible in 24 hours/);
  assert.ok(t.writes.some(w => /INSERT INTO character_mastery_swaps/.test(w.sql) && w.params[1] === 'one_handed' && w.params[2] === 'archery' && w.params[3] === 'whiterun'));
  let profile = service.buildProfile(await service.loadState(1));
  assert.deepEqual(profile.masteries.skills.sort(), ['archery', 'block', 'stealth']);
  assert.equal(profile.skills.find(s => s.code === 'one_handed'), undefined, 'set aside: no longer shown');
  assert.ok(profile.available.includes('one_handed'));
  assert.equal((await service.awardExp(1, 'one_handed', 10)).code, 'not_owned', 'set aside: no EXP');

  assert.equal((await service.swapMastery(1, PLAYER, { release: ['archery'], master: 'one_handed' })).code, 'cooldown');
  t.advance(skills.DAY_MS);
  assert.equal((await service.swapMastery(1, PLAYER, { release: ['archery'], master: 'one_handed' })).ok, true);
  profile = service.buildProfile(await service.loadState(1));
  assert.equal(profile.skills.find(s => s.code === 'one_handed').level, 85, 'mastered again: the levels come back');
  t.advance(3 * skills.DAY_MS - 1);
  assert.equal((await service.swapMastery(1, PLAYER, { release: ['block'] })).code, 'cooldown', 'second change in 30 days: 3 days');
});

test('more than five skills (staff): kept, and the first temple visit brings them to five', async () => {
  const t = setup();
  await start(1, PLAYER, { skills: ['one_handed', 'block', 'stealth', 'athletics', 'acrobatics'] });
  await service.staffGrantSkill(1, 'heavy_armor', 'master', 3);
  assert.equal(service.buildProfile(await service.loadState(1)).masteries.skills.length, 6);
  assert.equal((await service.masterSkill(1, 'archery')).code, 'no_free_slot');
  t.inTemple();
  assert.equal((await service.swapMastery(1, PLAYER, { release: ['block'], master: 'archery' })).code, 'too_many');
  assert.equal((await service.swapMastery(1, PLAYER, { release: ['block', 'stealth'], master: 'archery' })).ok, true);
  assert.equal(service.buildProfile(await service.loadState(1)).masteries.skills.length, 5);
});

test('tier picks: one per reached tier, become client perks; lines are given', async () => {
  const t = setup();
  service.setCatalog({ perkByEditorId: new Map([['Barbarian00', 0xbabe8], ['ChampionsStance', 0xc4a51], ['Limbsplitter30', 0xc5c05]]), tracked: new Map(), globalByDesc: new Map(), missingPerks: [], missingPlugins: [], errors: [] });
  await start();
  assert.ok(t.lastPayload(PLAYER).perks.includes(0xbabe8), 'Barbarian I is the Novice line');
  assert.ok(t.lastPayload(PLAYER).perks.includes(0xc4a51), "and so is Champion's Stance");
  assert.equal((await service.pickNode(1, 'two_handed', 'sweep')).code, 'level');
  assert.equal((await service.pickNode(1, 'stealth', 'novice_locks')).ok, false, 'practise it first');
  const r = await service.handleUiEvent(PLAYER, { type: 'skills:pick', data: { skill: 'two_handed', node: 'axe_shoulders' } });
  assert.equal(r, true);
  assert.equal(t.lastPayload(PLAYER, service.PANEL_PROPERTY).result.ok, true);
  assert.equal((await service.pickNode(1, 'two_handed', 'war_lungs')).code, 'picked');
  const view = service.buildProfile(await service.loadState(1)).skills.find(s => s.code === 'two_handed');
  assert.equal(view.tiers[0].chosen, 'axe_shoulders');
  assert.deepEqual(view.tiers[0].picks.map(p => p.path), ['Greatsword', 'Battleaxe', 'Warhammer']);
  assert.equal(view.pendingPicks, 0);
  await service.staffSetLevel(1, 'two_handed', 25, 3);
  assert.equal((await service.pickNode(1, 'two_handed', 'limbsplitter')).ok, true);
  assert.ok(t.lastPayload(PLAYER).perks.includes(0xc5c05));
  assert.deepEqual(await service.specializationOf(1, 'two_handed'), { greatsword: 0, battleaxe: 2, warhammer: 0 });
  await service.staffRemoveSkill(1, 'two_handed', 3);
  assert.ok(t.lastPayload(PLAYER).removePerks.includes(0xbabe8), 'perk removed when the skill is wiped');
});

test('attribute points come from character level; spending raises the modifier', async () => {
  setup();
  await start();
  assert.equal((await service.spendAttributes(1, { strength: 1 })).ok, false, 'no points at character level 1');
  await service.staffSetLevel(1, 'prospector', 11, 3); // 10 levels gained = character level 3 → 6 points
  let profile = service.buildProfile(await service.loadState(1));
  assert.equal(profile.characterLevel, 3);
  assert.equal(profile.attributePoints, 6);
  assert.equal((await service.spendAttributes(1, { strength: 5 })).ok, true);
  profile = service.buildProfile(await service.loadState(1));
  assert.equal(profile.attributes.find(a => a.key === 'strength').value, 55);
  assert.equal(profile.skills.find(s => s.code === 'prospector').modifier, 1);
  assert.equal(profile.skills.find(s => s.code === 'prospector').effectiveLevel, 12);
  assert.equal(profile.attributePoints, 1);
  // Staff edits change the total but not the player's points.
  await service.staffSetAttribute(1, 'intelligence', 60, 3);
  profile = service.buildProfile(await service.loadState(1));
  assert.equal(profile.attributes.find(a => a.key === 'intelligence').value, 60);
  assert.equal(profile.attributePoints, 1);
});

test('soul has its own track: EXP, tiers, attribute bonus, Legendary by staff', async () => {
  setup();
  await start();
  await service.awardSoulExp(1, skills.expForLevel(40));
  let profile = service.buildProfile(await service.loadState(1));
  assert.equal(profile.soul.level, 40);
  assert.equal(profile.soul.tier, 'Adept');
  assert.equal(profile.soul.attributeBonus, 2);
  assert.equal(profile.attributePoints, 2, 'soul tiers give attribute points');
  assert.equal(profile.soul.expBonusPct, 4);
  await service.staffSetLegendary(1, 'soul', true, null, 3);
  profile = service.buildProfile(await service.loadState(1));
  assert.equal(profile.soul.level, 100);
  assert.equal(profile.soul.tier, 'Legendary');
});

test('combat reports: weapon type picks the skill, throttled per skill', async () => {
  const t = setup();
  await start();
  await service.tick(); // marks the actors as synced this session
  await service.handleReport(PLAYER, { kind: 'hit', weaponType: 6, power: false });
  let s = (await service.loadState(1)).skills.get('two_handed');
  assert.equal(s.exp, service.EXP_RULES.hit);
  await service.handleReport(PLAYER, { kind: 'hit', weaponType: 6 });
  assert.equal(s.exp, service.EXP_RULES.hit, 'second hit within the gap is ignored');
  t.advance(service.EXP_RULES.minGapMs);
  await service.handleReport(PLAYER, { kind: 'hit', weaponType: 5, power: true });
  assert.equal(s.exp, service.EXP_RULES.hit + service.EXP_RULES.hit * service.EXP_RULES.powerHitFactor);
  await service.handleReport(PLAYER, { kind: 'hit', weaponType: 1 });
  assert.equal((await service.loadState(1)).skills.get('one_handed'), undefined, 'not chosen: no EXP');
  await service.handleReport(PLAYER, { kind: 'struck', weightClass: 1 });
  assert.equal((await service.loadState(1)).skills.get('heavy_armor').exp, service.EXP_RULES.struck);
});

test('chosen skills earn EXP: block, stealth (sneaking, sneak attacks, locks, pockets), athletics, acrobatics, alchemy', async () => {
  const t = setup();
  await start(1, PLAYER, { skills: ['block', 'stealth', 'athletics', 'acrobatics', 'alchemist'] });
  const expOf = async (code) => ((await service.loadState(1)).skills.get(code) || { exp: 0 }).exp;
  await service.handleReport(PLAYER, { kind: 'block' });
  assert.equal(await expOf('block'), service.EXP_RULES.block);
  await service.handleReport(PLAYER, { kind: 'sneak' });
  assert.equal(await expOf('stealth'), service.EXP_RULES.sneak);
  t.advance(service.EXP_RULES.minGapMs);
  await service.handleReport(PLAYER, { kind: 'lockpick' });
  assert.equal(await expOf('stealth'), service.EXP_RULES.sneak + service.EXP_RULES.lockpick);
  t.advance(service.EXP_RULES.minGapMs);
  await service.handleReport(PLAYER, { kind: 'hit', weaponType: 2, sneak: true });
  assert.equal(await expOf('stealth'), service.EXP_RULES.sneak + service.EXP_RULES.lockpick + service.EXP_RULES.sneakAttack);
  assert.equal(await expOf('one_handed'), 0, 'the weapon skill was not chosen');
  await service.handleReport(PLAYER, { kind: 'run' });
  assert.equal(await expOf('athletics'), service.EXP_RULES.run);
  await service.handleReport(PLAYER, { kind: 'jump' });
  assert.equal(await expOf('acrobatics'), service.EXP_RULES.jump);
  await service.handleReport(PLAYER, { kind: 'potion' });
  assert.equal(await expOf('alchemist'), service.EXP_RULES.potion);
});

test('weapon and armor classification', () => {
  assert.equal(service.skillForWeaponType(0), 'unarmed');
  assert.equal(service.skillForWeaponType(2), 'one_handed');
  assert.equal(service.skillForWeaponType(6), 'two_handed');
  assert.equal(service.skillForWeaponType(9), 'archery');
  assert.equal(service.skillForWeaponType(8), null);
  assert.equal(service.skillForWeightClass(0), 'light_armor');
  assert.equal(service.skillForWeightClass(2), 'mage_armor');
  assert.equal(service.skillForWeightClass(-1), null);
});

test('profession activity maps legacy profession codes to skills', async () => {
  setup();
  await start();
  await service.handleActivity({ characterId: 1, professionCode: 'miner', amount: 30, source: 'mining_gather' });
  assert.equal((await service.loadState(1)).skills.get('prospector').exp, 30);
  assert.equal(await service.handleActivity({ characterId: 1, professionCode: 'unknown', amount: 30 }), null);
});

test('a workbench craft trains the recipe skill (mp.onCraft)', async () => {
  setup();
  await start(1, PLAYER, { skills: ['metal_worker', 'innkeeper'] });
  const u32 = (v) => Uint8Array.from([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
  const hasPerk = new Uint8Array(32);
  hasPerk[8] = 448 & 0xff; hasPerk[9] = 448 >> 8; hasPerk.set(u32(0x3001), 12);
  espmRecords.clear();
  espmRecords.set(0x2001, { type: 'COBJ', editorId: 'RecipeWeaponIronDagger', fields: [{ type: 'BNAM', data: u32(0x1001) }, { type: 'CTDA', data: hasPerk }] });
  espmRecords.set(0x2002, { type: 'COBJ', editorId: 'GN_RecipeFoodAle', fields: [{ type: 'BNAM', data: u32(0x1002) }] });
  espmRecords.set(0x2003, { type: 'COBJ', editorId: 'CCF_Option', fields: [{ type: 'BNAM', data: u32(0x1003) }] });
  espmRecords.set(0x1001, { type: 'KYWD', editorId: 'CraftingSmithingForge', fields: [] });
  espmRecords.set(0x1002, { type: 'KYWD', editorId: 'BrewCrafting', fields: [] });
  espmRecords.set(0x1003, { type: 'KYWD', editorId: 'ModOption_CCF', fields: [] });
  espmRecords.set(0x3001, { type: 'PERK', editorId: 'OB_Metalworking_Novice', fields: [] });
  skillActivity._reset();
  const unsubscribe = skillActivity.subscribe(service.handleActivity);
  const expOf = async (code) => ((await service.loadState(1)).skills.get(code) || { exp: 0 }).exp;
  service.handleCraft(PLAYER, 0x1397e, 1, 0x2001);
  service.handleCraft(PLAYER, 0x1397e, 1, 0x2001);
  service.handleCraft(PLAYER, 0x34c5e, 1, 0x2002);
  service.handleCraft(PLAYER, 0x1, 1, 0x2003);
  service.handleCraft(0xff0000ff, 0x1397e, 1, 0x2001);
  await new Promise(r => setImmediate(r));
  assert.equal(await expOf('metal_worker'), 20, 'every craft counts, no throttle');
  assert.equal(await expOf('innkeeper'), 10);
  unsubscribe();
  espmRecords.clear();
});

test('crafting perks: one more of the item, or the materials back', async () => {
  setup();
  const given = [];
  let roll = 0.05;
  service.configure({ ...service.configure(), random: () => roll, giveItem: async (o) => { given.push([o.baseId, o.count]); return true; } });
  await start(1, PLAYER, { skills: ['innkeeper'] });
  const u32 = (...v) => new Uint8Array(new Uint32Array(v).buffer);
  espmRecords.clear();
  espmRecords.set(0x2002, { type: 'COBJ', editorId: 'RecipeFoodStew', fields: [{ type: 'BNAM', data: u32(0x1002) }, { type: 'CNTO', data: u32(0x500, 3) }] });
  espmRecords.set(0x1002, { type: 'KYWD', editorId: 'CraftingCookpot', fields: [] });
  assert.deepEqual(await service.craftPerks(PLAYER, 1, 'innkeeper', 0x34c5e, 0x2002), { extra: true, saved: false });
  assert.deepEqual(given, [[0x34c5e, 1]]);
  assert.equal((await service.pickNode(1, 'innkeeper', 'kitchen_hand')).ok, true);
  assert.deepEqual(await service.craftPerks(PLAYER, 1, 'innkeeper', 0x34c5e, 0x2002), { extra: true, saved: true });
  assert.deepEqual(given.at(-1), [0x500, 3]);
  roll = 0.5;
  given.length = 0;
  await service.craftPerks(PLAYER, 1, 'innkeeper', 0x34c5e, 0x2002);
  assert.deepEqual(given, []);
  espmRecords.clear();
});

test('enchanting reports train Enchanting', async () => {
  setup();
  await start(1, PLAYER, { skills: ['prospector'] });
  await service.staffGrantSkill(1, 'enchanter', 'master', 3);
  await service.handleReport(PLAYER, { kind: 'enchant' });
  assert.equal((await service.loadState(1)).skills.get('enchanter').exp, service.EXP_RULES.enchant);
});

test('skill-activity bus reaches the service while it runs', async () => {
  setup();
  await start();
  skillActivity._reset();
  const unsubscribe = skillActivity.subscribe(service.handleActivity);
  skillActivity.report({ characterId: 1, skill: 'prospector', amount: 12, source: 'jobs_mining' });
  await new Promise(r => setImmediate(r));
  assert.equal((await service.loadState(1)).skills.get('prospector').exp, 12);
  unsubscribe();
});

test('mod forms (Mundus/Pilgrim): mirrored from reports, re-sent at login, unresolved kept', async () => {
  const t = setup();
  service.setCatalog({
    perkByEditorId: new Map(),
    tracked: new Map([
      [0x0200080d, { kind: 'perk', formDesc: '0x80d:Mundus.esp' }],
      [0x000e5f4c, { kind: 'spell', formDesc: '0xe5f4c:Skyrim.esm' }],
      [0x000e5f47, { kind: 'spell', formDesc: '0xe5f47:Skyrim.esm' }]
    ]),
    globalByDesc: new Map([['0x80d:mundus.esp', 0x0200080d], ['0xe5f4c:skyrim.esm', 0x000e5f4c], ['0xe5f47:skyrim.esm', 0x000e5f47]]),
    missingPerks: [], missingPlugins: [], errors: []
  });
  await start();
  await service.handleReport(PLAYER, { kind: 'mods', sentAt: 1, perks: [0x0200080d], spells: [0x000e5f4c] });
  assert.equal((await service.loadState(1)).modForms.size, 0, 'ignored before this session was synced');
  await service.tick();
  await service.handleReport(PLAYER, { kind: 'mods', sentAt: 1, perks: [0x0200080d, 0x12345], spells: [0x000e5f4c] });
  assert.deepEqual([...(await service.loadState(1)).modForms].sort(), ['perk|0x80d:Mundus.esp', 'spell|0xe5f4c:Skyrim.esm']);
  // Switched stone: Warrior → Mage. The perk could not be resolved this time: kept.
  await service.handleReport(PLAYER, { kind: 'mods', sentAt: 2, perks: [], spells: [0x000e5f47], unresolved: [0x0200080d] });
  assert.deepEqual([...(await service.loadState(1)).modForms].sort(), ['perk|0x80d:Mundus.esp', 'spell|0xe5f47:Skyrim.esm']);
  const payload = service.buildClientPayload(await service.loadState(1));
  assert.ok(payload.perks.includes(0x0200080d));
  assert.deepEqual(payload.spells, [0x000e5f47]);
  assert.deepEqual(payload.tracked.perks, [0x0200080d]);
  assert.ok(Number.isInteger(payload.level) && payload.level >= 1, 'character level goes to the client');
  assert.ok(t.writes.some(w => /DELETE FROM character_mod_forms/.test(w.sql)));
});

test('staff commands need manage_skills; /legendary parses multi-word skills; /skillgrant masters or sets aside', async () => {
  const t = setup();
  await start();
  const defs = Object.fromEntries(service.commandDefs().map(d => [d.name, d.handler]));
  assert.equal(defs['/train'], undefined, 'no teacher needed any more');
  await defs['/legendary'](PLAYER, `${PLAYER} two handed Unbreakable grip`);
  assert.ok(t.notes.some(n => n.actorId === PLAYER && n.message === 'Staff only.'));
  await defs['/skillexp'](STAFF, `${PLAYER} two handed 150`);
  assert.equal((await service.loadState(1)).skills.get('two_handed').exp, 150);
  await defs['/legendary'](STAFF, `${PLAYER} two handed Unbreakable grip`);
  const s = (await service.loadState(1)).skills.get('two_handed');
  assert.equal(s.legendary, true);
  assert.equal(s.legendaryBonus, 'Unbreakable grip');
  await defs['/legendary'](STAFF, `${PLAYER} two handed off`);
  assert.equal((await service.loadState(1)).skills.get('two_handed').legendary, false);
  await defs['/skillgrant'](STAFF, `${PLAYER} stealth master`);
  assert.deepEqual(service.buildProfile(await service.loadState(1)).masteries.skills.length, 4);
  await defs['/skillset'](STAFF, `${PLAYER} stealth 70`);
  assert.equal(service.buildProfile(await service.loadState(1)).skills.find(x => x.code === 'stealth').level, 70);
  await defs['/skillgrant'](STAFF, `${PLAYER} stealth release`);
  assert.equal(service.buildProfile(await service.loadState(1)).skills.find(x => x.code === 'stealth'), undefined, 'set aside');
  await defs['/skills'](PLAYER, '');
  assert.ok(t.notes.some(n => n.actorId === PLAYER && /^Character level \d+ .* Skills 3\/5$/.test(n.message)));
});

test('F3 UI events: open sends the catalog, choose returns a result', async () => {
  const t = setup();
  assert.equal(await service.handleUiEvent(PLAYER, { type: 'skills:open', data: {} }), true);
  let panel = t.lastPayload(PLAYER, service.PANEL_PROPERTY);
  assert.equal(panel.profile.chosen, false);
  assert.deepEqual(panel.catalog.map(c => c.category), ['profession', 'combat', 'armor', 'movement', 'magic']);
  assert.ok(panel.catalog.every(c => c.skills.every(s => s.earns)));
  await service.handleUiEvent(PLAYER, { type: 'skills:choose', data: { skills: ['hunter', 'archery'] } });
  panel = t.lastPayload(PLAYER, service.PANEL_PROPERTY);
  assert.equal(panel.result.ok, true);
  assert.deepEqual(panel.profile.masteries.skills, ['hunter', 'archery']);
  await service.handleUiEvent(PLAYER, { type: 'skills:master', data: { skill: 'stealth' } });
  assert.equal(t.lastPayload(PLAYER, service.PANEL_PROPERTY).profile.masteries.free, 2);
  const str = t.lastPayload(PLAYER, service.PANEL_PROPERTY).profile.attributes.find(a => a.key === 'strength');
  assert.deepEqual(str.governs, ['Carpentry', 'Prospecting', 'One-Handed', 'Two-Handed']);
  assert.equal(await service.handleUiEvent(PLAYER, { type: 'panel:open' }), false);
});

test('client snippets are plain strings with the expected hooks', () => {
  assert.match(service.UPDATE_OWNER_SNIPPET, /addPerk/);
  assert.match(service.UPDATE_OWNER_SNIPPET, /addSpell\(obSpell, false\)/);
  assert.match(service.REPORT_SNIPPET, /ctx\.sendEvent\(\{ kind: 'mods'/);
  assert.match(service.REPORT_SNIPPET, /'spellCast'/);
  // Must parse as a function body (that is how SkyMP evaluates them).
  assert.doesNotThrow(() => new Function('ctx', service.UPDATE_OWNER_SNIPPET));
  assert.doesNotThrow(() => new Function('ctx', service.REPORT_SNIPPET));
  assert.doesNotThrow(() => new Function('ctx', service.PANEL_UPDATE_OWNER_SNIPPET));
});

/** Runs REPORT_SNIPPET against a fake Skyrim Platform shaped like the real one. */
function runReportSnippet({ weaponType = 1, bodyWeight = 1 } = {}) {
  const handlers = {};
  const sent = [];
  const PLAYER_ID = 0x14;
  const form = (id) => ({ getFormID: () => id });
  const player = {
    getFormID: () => PLAYER_ID,
    getEquippedWeapon: () => null,
    getWornForm: () => ({ weight: bodyWeight })
  };
  const sp = {
    on: (name, fn) => { (handlers[name] = handlers[name] || []).push(fn); },
    Game: { getPlayer: () => player },
    Actor: { from: (r) => r },
    Weapon: { from: (f) => (f && f.weaponType !== undefined ? { getWeaponType: () => f.weaponType } : null) },
    Armor: { from: (f) => (f ? { getWeightClass: () => f.weight } : null) },
    // Latent, as in Skyrim Platform: a Promise of the school name.
    Spell: { from: (s) => s && { getFormID: () => s.id, getNthEffectMagicEffect: () => ({ getAssociatedSkill: () => Promise.resolve(s.school) }) } }
  };
  new Function('ctx', service.REPORT_SNIPPET)({ sp, sendEvent: (e) => sent.push(e), state: {} });
  const fire = (name, e) => (handlers[name] || []).forEach((fn) => fn(e));
  return { fire, sent, player, form, weaponType };
}

test('client report: hits use Skyrim Platform\'s `aggressor` field and report the weapon and body armor', () => {
  const c = runReportSnippet({ bodyWeight: 0 });
  const enemy = c.form(0xff000123);
  c.fire('hit', { aggressor: c.player, target: enemy, source: { weaponType: 1 }, isPowerAttack: true });
  c.fire('hit', { aggressor: enemy, target: c.player, source: null });
  assert.deepEqual(c.sent, [
    { kind: 'hit', weaponType: 1, dual: false, power: true },
    { kind: 'struck', weightClass: 0 }
  ]);
});

test('client report: a spell reports its school once the latent getAssociatedSkill resolves', async () => {
  const c = runReportSnippet();
  c.fire('spellCast', { caster: c.player, spell: { school: 'Destruction', id: 0x12fcd } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(c.sent, [{ kind: 'cast', school: 'Destruction', spell: 0x12fcd }]);
});

test('older launchers: the F3 menu files go out once per session, and the injector is valid JS', async () => {
  const t = setup();
  const bundle = service.loadUiBundle();
  assert.ok(bundle && bundle.js.includes('window.openSkillsPanel'), 'reads skymp/ui/skills-panel.js');
  await service.tick();
  const first = t.lastPayload(PLAYER);
  assert.equal(first.ui.js, bundle.js);
  await service.awardExp(1, 'nothing', 1); // no-op, just to show nothing is resent
  await start();
  const later = t.lastPayload(PLAYER);
  assert.equal(later.ui, undefined, 'not resent after the first payload');
  assert.doesNotThrow(() => new Function(`return ${service.CEF_INJECTOR}`));
  assert.match(service.UPDATE_OWNER_SNIPPET, /executeJavaScript/);
});

test('Tab → Skills: the vanilla StatsMenu is closed and the F3 menu opens instead', () => {
  const s = service.REPORT_SNIPPET;
  assert.match(s, /e\.name === 'StatsMenu'/);
  assert.match(s, /isMenuOpen\('StatsMenu'\)/);
  assert.match(s, /isMenuOpen\('TweenMenu'\)/);
  assert.match(s, /tapKey\(1\)/, 'Esc closes the vanilla menus');
  assert.match(s, /handlePlayerShortcutKey\("skills:open"\)/);
  assert.match(s, /> 3000/, 'gives up instead of looping');
});

// Regression (owner report, 21/11/2026): the skills menu ended up on screen
// without a cursor, and its key had no row in the Controls tab.
test('skills menu data: every new value is delivered, but only into an open menu', () => {
  // Regression (22/11/2026): the first value seen after login used to be
  // dropped, and when that was the answer to the session's first F3 the menu
  // never filled in.
  const calls = [];
  const ctx = { state: {}, value: { sentAt: 1 }, sp: { browser: { executeJavaScript: (s) => calls.push(s) } } };
  const run = () => new Function('ctx', service.PANEL_UPDATE_OWNER_SNIPPET)(ctx);
  run();
  assert.equal(calls.length, 1, 'first value is delivered');
  run();
  assert.equal(calls.length, 1, 'same sentAt is not delivered twice');
  ctx.value = { sentAt: 2 };
  run();
  assert.equal(calls.length, 2);

  // In the page: a closed menu ignores it (never opens without focus), an open one fills in.
  const got = [];
  let open = false;
  const page = { SkillsPanel: { isOpen: () => open }, handleSkillsPanelData: (d) => got.push(d) };
  new Function('window', calls[1])(page);
  assert.equal(got.length, 0, 'closed menu: not opened');
  open = true;
  new Function('window', calls[1])(page);
  assert.deepEqual(got, [{ sentAt: 2 }]);
  new Function('window', calls[1])({});
  assert.ok(true, 'a page without the menu yet does not throw');
});

function fakeInjectorWindow({ withSkillsPanel, skillsOpen = false }) {
  const received = [];
  const window = {
    OathboundKeybinds: {
      ACTIONS: [{ id: 'panel.open' }, { id: 'admin.open' }],
      DEFAULT_BINDINGS: { 'panel.open': 60, 'admin.open': 66 }
    }
  };
  const keyListeners = [];
  window.addEventListener = (type, fn, capture) => { if (type === 'keydown') keyListeners.push({ fn, capture }); };
  if (withSkillsPanel) {
    window.SkillsPanel = { isOpen: () => skillsOpen, open: () => { skillsOpen = true; } };
    window.handleSkillsPanelData = (d) => received.push(d);
    window.openSkillsPanel = () => { skillsOpen = true; };
  }
  const document = { head: { appendChild() {} }, body: { appendChild() {} }, getElementById: () => ({}), createElement: () => ({ setAttribute() {} }) };
  const inject = new Function('window', 'document', `return ${service.CEF_INJECTOR}`)(window, document);
  const key = (repeat = false) => {
    const event = { repeat, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const l of keyListeners) l.fn(event);
    return event;
  };
  return { window, received, inject, key, keyListeners, setOpen: (v) => { skillsOpen = v; } };
}

test('injector: a launcher without the skills keybind gets the Controls row', () => {
  const f = fakeInjectorWindow({ withSkillsPanel: true });
  f.inject({ js: '', css: '' });
  const ids = f.window.OathboundKeybinds.ACTIONS.map(a => a.id);
  assert.deepEqual(ids, ['panel.open', 'admin.open', 'skills.open']);
  assert.equal(f.window.OathboundKeybinds.DEFAULT_BINDINGS['skills.open'], 61);
  f.inject({ js: '', css: '' });
  assert.equal(f.window.OathboundKeybinds.ACTIONS.length, 3, 'never added twice');
});

test('injector: on a launcher that has the menu, data only reaches an open menu', () => {
  const f = fakeInjectorWindow({ withSkillsPanel: true });
  f.inject({ js: '', css: '' });
  f.window.handleSkillsPanelData({ sentAt: 1 });
  assert.equal(f.received.length, 0, 'closed menu is not reopened without focus');
  f.setOpen(true);
  f.window.handleSkillsPanelData({ sentAt: 2 });
  assert.deepEqual(f.received, [{ sentAt: 2 }]);
  f.inject({ js: '', css: '' });
  f.window.handleSkillsPanelData({ sentAt: 3 });
  assert.equal(f.received.length, 2, 'wrapped once');
});

test('injector: on a launcher that has the menu, the opening key press cannot close it', () => {
  const f = fakeInjectorWindow({ withSkillsPanel: true });
  f.inject({ js: '', css: '' });
  f.inject({ js: '', css: '' });
  assert.equal(f.keyListeners.length, 1, 'installed once');
  assert.equal(f.keyListeners[0].capture, true, 'runs before the page handler');
  assert.equal(f.key().defaultPrevented, false, 'closed menu: keys untouched');
  f.window.openSkillsPanel();
  assert.equal(f.key().defaultPrevented, true, 'right after opening: swallowed');
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 1000;
    assert.equal(f.key().defaultPrevented, false, 'later presses close it as usual');
    assert.equal(f.key(true).defaultPrevented, true, 'held-key repeats never close it');
  } finally { Date.now = realNow; }
});

// Regression (owner report): a One-Handed Master hit for 19 with a sword whose
// tooltip read 60. The server's formula now reads hidden weapon-skill token
// counts (core/weapon-damage.js); the service keeps them right.
test('weapon skill tokens: set on the server inventory from skill level and power-line ranks', async () => {
  setup();
  const weaponDamage = require('./core/weapon-damage');
  const inv = new Map([[weaponDamage.WEAPON_SKILLS.archery.token, 7]]); // stale, archery not owned
  const calls = [];
  const api = {
    get: (actorId, prop) => (prop === 'appearance' ? { raceId: 0x13746, isFemale: false } : null),
    set() {},
    getServerSettings: () => ({}),
    callPapyrusFunction(kind, cls, fn, self, args) {
      const baseId = args[0].desc;
      calls.push(fn);
      if (fn === 'GetItemCount') return inv.get(baseId) || 0;
      if (fn === 'AddItem') inv.set(baseId, (inv.get(baseId) || 0) + args[1]);
      if (fn === 'RemoveItem') inv.set(baseId, (inv.get(baseId) || 0) - args[1]);
      assert.equal(args[2], true, 'silent');
      return undefined;
    }
  };
  service.configure({ mp: () => api });
  const hadMp = Object.prototype.hasOwnProperty.call(global, 'mp');
  const oldMp = global.mp;
  global.mp = { getDescFromId: (id) => id };
  try {
  assert.equal((await start()).ok, true);
  const state = await service.loadState(1);
  state.skills.get('two_handed').exp = skills.expForLevel(skills.MAX_EARNED_LEVEL);
  service.syncWeaponTokens(PLAYER, state);

  const level = service.weaponSkillsOf(state).two_handed.value;
  assert.equal(inv.get(weaponDamage.WEAPON_SKILLS.two_handed.token), weaponDamage.stepsFor(weaponDamage.multiplier(level, 5)), 'Master: whole Barbarian line');
  assert.ok(inv.get(weaponDamage.WEAPON_SKILLS.two_handed.token) >= 20);
  assert.equal(inv.get(weaponDamage.WEAPON_SKILLS.archery.token), 0, 'skill not owned: token removed');
  assert.equal(inv.get(weaponDamage.WEAPON_SKILLS.one_handed.token) || 0, 0);

  const before = calls.length;
  service.syncWeaponTokens(PLAYER, state);
  assert.deepEqual(calls.slice(before), ['GetItemCount', 'GetItemCount', 'GetItemCount', 'GetItemCount'], 'already right: only reads');
  } finally {
    if (hadMp) global.mp = oldMp; else delete global.mp;
  }
});

test('client report: blocked hits, sneak attacks, movement and the game\'s counters', () => {
  const c = runReportSnippet({ bodyWeight: 1 });
  const enemy = c.form(0xff000123);
  c.fire('hit', { aggressor: enemy, target: c.player, source: null, isHitBlocked: true });
  c.player.isSneaking = () => true;
  c.fire('hit', { aggressor: c.player, target: enemy, source: { weaponType: 2 } });
  assert.deepEqual(c.sent, [{ kind: 'block' }, { kind: 'hit', weaponType: 2, dual: false, power: false, sneak: true }]);
  assert.match(service.REPORT_SNIPPET, /queryStat/);
  assert.match(service.REPORT_SNIPPET, /'Locks Picked', 'lockpick'/);
  assert.match(service.REPORT_SNIPPET, /'Pockets Picked', 'pickpocket'/);
  assert.match(service.REPORT_SNIPPET, /bInJumpState/);
  assert.match(service.REPORT_SNIPPET, /kind: 'run'/);
  assert.match(service.REPORT_SNIPPET, /else if \(player\.isSprinting\(\)\) obMove\.run/, 'only sprinting counts for Athletics');
  assert.doesNotMatch(service.REPORT_SNIPPET, /isRunning\(\)/);
});

test('injector: a launcher with an older menu gets the server\'s menu on top', () => {
  const f = fakeInjectorWindow({ withSkillsPanel: true });
  const added = [];
  const document = {
    head: { appendChild: (n) => added.push(['head', n]) },
    body: { appendChild: (n) => added.push(['body', n]) },
    getElementById: () => ({}),
    createElement: (tag) => ({ tag, setAttribute() {} })
  };
  const inject = new Function('window', 'document', `return ${service.CEF_INJECTOR}`)(f.window, document);
  inject({ js: 'NEW', css: 'CSS', version: 2 });
  assert.deepEqual(added.map(([where, n]) => [where, n.tag, n.textContent]), [['head', 'style', 'CSS'], ['body', 'script', 'NEW']]);
  added.length = 0;
  f.window.SkillsPanel.version = 2;
  inject({ js: 'NEW', css: 'CSS', version: 2 });
  assert.equal(added.length, 0, 'same version: nothing added');
  const bundle = service.loadUiBundle();
  assert.equal(bundle.version, 8, 'PANEL_VERSION read from skills-panel.js');
});

// Owner request (2026-12-03): every character mapped onto the new rules
// without losing levels.
test('migration v46: masteries table, and only masteries at or below Adept are trimmed to three', () => {
  const fs = require('fs');
  const path = require('path');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'packages', 'database', 'migration-v46-skill-masteries.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `character_mastery_swaps`/);
  for (const col of ['character_id', 'released', 'mastered', 'temple_key', 'swapped_at']) assert.match(sql, new RegExp('`' + col + '`'));
  assert.match(sql, /ROW_NUMBER\(\) OVER \(PARTITION BY `character_id` ORDER BY `legendary` DESC, `exp` DESC/);
  const limit = Number(/cs\.`exp` < (\d+)/.exec(sql)[1]);
  assert.equal(limit, skills.expForLevel(60), 'EXP of level 60 on the current curve');
  assert.equal(skills.levelFromExp(limit - 1, 99), 59, 'a trimmed mastery is at most 59: nothing lost');
  assert.match(sql, /r\.`rn` > 3 AND cs\.`legendary` = 0/);
  assert.equal(skills.MAX_MASTERIES, 5, 'v46 trimmed to the old limit of three; five since 2026-12-05');
});

test('Shamanism: opened and capped by the Skaal stone, fed by Skaal spell casts, never a mastery', async () => {
  const t = setup();
  let cap = 39;
  const SHAMAN_SPELL = 0x0a3a0127;
  service.configure({ shamanismCapOf: () => cap, isShamanSpell: (id) => id === SHAMAN_SPELL });
  await start();
  const state = await service.loadState(1);
  assert.ok(t.writes.some(w => /INSERT INTO character_skills/.test(w.sql) && w.params[1] === 'shamanism'), 'row created for a Skaal');
  assert.ok(service.buildProfile(state).skills.some(s => s.code === 'shamanism' && s.cap === 39 && !s.mastered));
  assert.equal(service.buildProfile(state).available.includes('shamanism'), false);

  await service.handleReport(PLAYER, { kind: 'cast', school: 'Alteration', spell: SHAMAN_SPELL });
  assert.ok(state.skills.get('shamanism').exp > 0, 'Skaal spell casts train Shamanism');
  assert.equal(state.skills.get('alteration'), undefined, 'not Alteration');

  state.skills.get('shamanism').exp = skills.expForLevel(80);
  assert.equal(service.buildProfile(state).skills.find(s => s.code === 'shamanism').level, 39);
  cap = 99;
  await service.refreshShamanism(1);
  assert.equal(service.buildProfile(state).skills.find(s => s.code === 'shamanism').level, 80, 'the Shaman keeps every EXP point');
  cap = 0;
  await service.refreshShamanism(1);
  assert.equal(service.buildProfile(state).skills.some(s => s.code === 'shamanism'), false, 'closed after leaving the Skaal');
  assert.equal((await service.staffGrantSkill(1, 'shamanism', 'master', 3)).ok, false);
});

test('Nature: Druid spell casts train Nature, not the vanilla school they are filed under', async () => {
  setup();
  const DRUID_SPELL = 0x0528e6e9;
  service.configure({ isNatureSpell: (id) => id === DRUID_SPELL });
  await start();
  const state = await service.loadState(1);
  state.progression.magicUnlocked = true;
  state.skills.set('nature', { skill_code: 'nature', slot: 'primary', exp: 0, legendary: false });
  await service.handleReport(PLAYER, { kind: 'cast', school: 'Alteration', spell: DRUID_SPELL });
  assert.ok(state.skills.get('nature') && state.skills.get('nature').exp > 0, 'Nature gains EXP');
  assert.equal(state.skills.get('alteration'), undefined, 'not Alteration');
});

test('spell commands: /spellgive and /spelltake by name or FormID, /schoolgive opens a school and gives Nature its spells', async () => {
  const t = setup();
  const SPELLS = [
    { baseId: 0x12fcd, name: 'Flames', plugin: 'Skyrim.esm' },
    { baseId: 0x1c789, name: 'Fireball', plugin: 'Skyrim.esm' },
    { baseId: 0x2b96b, name: 'Fire Rune', plugin: 'Skyrim.esm' }
  ];
  const added = [];
  const removed = [];
  service.configure({
    spells: {
      search: async (q) => {
        const hex = /^0x([0-9a-f]+)$/i.exec(q);
        if (hex) return SPELLS.filter(s => s.baseId === parseInt(hex[1], 16));
        return SPELLS.filter(s => s.name.toLowerCase().includes(q.toLowerCase()));
      },
      idOfDesc: (desc) => parseInt(desc.split(':')[0], 16) | 0x05000000,
      add: (actorId, id) => added.push({ actorId, id }),
      remove: (actorId, id) => removed.push({ actorId, id })
    }
  });
  await start();
  const defs = Object.fromEntries(service.commandDefs().map(d => [d.name, d.handler]));
  const last = () => t.notes[t.notes.length - 1].message;

  await defs['/spellgive'](PLAYER, `${PLAYER} flames`);
  assert.equal(last(), 'Staff only.');
  await defs['/spellgive'](STAFF, `${PLAYER} fire`);
  assert.match(last(), /Several spells match "fire": Fireball .*Fire Rune/);
  assert.equal(added.length, 0);
  await defs['/spellgive'](STAFF, `${PLAYER} flames`);
  assert.deepEqual(added, [{ actorId: PLAYER, id: 0x12fcd }]);
  assert.match(last(), /^Gave Flames \(0x00012fcd, Skyrim.esm\)\.$/);
  await defs['/spelltake'](STAFF, `${PLAYER} 0x1c789`);
  assert.deepEqual(removed, [{ actorId: PLAYER, id: 0x1c789 }]);
  await defs['/spellfind'](STAFF, 'fire');
  assert.match(last(), /^2 spell\(s\): Fireball/);
  assert.ok(t.writes.some(w => /skill_audit_log/.test(w.sql) && w.params[2] === 'give_spell'));

  added.length = 0;
  await defs['/schoolgive'](STAFF, `${PLAYER} nature 45`);
  assert.match(last(), /^Nature: taught the basics of spellcasting, set it to level 45, gave 9 Druid spell\(s\)\.$/);
  const state = await service.loadState(1);
  assert.equal(state.progression.magicUnlocked, true);
  assert.equal(service.buildProfile(state).skills.find(x => x.code === 'nature').level, 45);
  assert.equal(added.length, 9, 'Novice, Apprentice and Adept Druid spells');
  await defs['/schoolgive'](STAFF, `${PLAYER} destruction`);
  assert.match(last(), /^They already have Destruction\.$/);
  await defs['/schoolgive'](STAFF, `${PLAYER} smithing`);
  assert.match(last(), /^Usage: .*Schools: .*Nature/);
  await defs['/schoolgive'](STAFF, `${PLAYER} shamanism`);
  assert.match(last(), /skaalgrant/);
});

test('/spellgrant gives a whole school, or up to a tier, without Nature or Skaal spells', async () => {
  const t = setup();
  const LEARNABLE = [
    { baseId: 0x12fcd, name: 'Flames', school: 'Destruction', minSkill: 0 },
    { baseId: 0x1c789, name: 'Fireball', school: 'Destruction', minSkill: 50 },
    { baseId: 0xcdb70, name: 'Dragonhide', school: 'Alteration', minSkill: 100 },
    { baseId: 0x0528e6e9, name: 'Druidcraft', school: 'Alteration', minSkill: 0 },
    { baseId: 0x0a3a0127, name: 'Skaal spell', school: 'Alteration', minSkill: 0 },
    { baseId: 0x5ad5c, name: 'Oakflesh', school: 'Alteration', minSkill: 0 }
  ];
  const added = [];
  service.configure({
    isNatureSpell: (id) => id === 0x0528e6e9,
    isShamanSpell: (id) => id === 0x0a3a0127,
    spells: {
      search: async () => [],
      learnable: async () => LEARNABLE,
      idOfDesc: (desc) => parseInt(desc.split(':')[0], 16) | 0x05000000,
      add: (actorId, id) => added.push(id),
      remove: () => {}
    }
  });
  await start();
  const defs = Object.fromEntries(service.commandDefs().map(d => [d.name, d.handler]));
  const last = () => t.notes[t.notes.length - 1].message;

  await defs['/spellgrant'](STAFF, `${PLAYER} destruction all`);
  assert.deepEqual(added, [0x12fcd, 0x1c789]);
  assert.equal(last(), 'Gave 2 Destruction spell(s), every tier.');
  added.length = 0;
  await defs['/spellgrant'](STAFF, `${PLAYER} alteration apprentice`);
  assert.deepEqual(added, [0x5ad5c], 'no Master spell, no Druid or Skaal spell');
  assert.equal(last(), 'Gave 1 Alteration spell(s), Novice to Apprentice.');
  added.length = 0;
  await defs['/spellgrant'](STAFF, `${PLAYER} nature all`);
  assert.equal(added.length, 15);
  await defs['/spellgrant'](STAFF, `${PLAYER} smithing all`);
  assert.match(last(), /^Usage: .*Schools: Alteration, Conjuration, Destruction, Illusion, Restoration, Nature, Shamanism\.$/);
  await defs['/spellgrant'](PLAYER, `${PLAYER} destruction all`);
  assert.equal(last(), 'Staff only.');
});

test('/spellgrant shaman runs the Skaal test switch; druid is Nature', async () => {
  const t = setup();
  const calls = [];
  service.configure({
    skaalTest: async (characterId, tier) => { calls.push([characterId, tier]); return tier == null ? [] : ['a', 'b', 'c']; },
    spells: { search: async () => [], learnable: async () => [], idOfDesc: () => 0x05000001, add: () => {}, remove: () => {} }
  });
  await start();
  const defs = Object.fromEntries(service.commandDefs().map(d => [d.name, d.handler]));
  const last = () => t.notes[t.notes.length - 1].message;
  await defs['/spellgrant'](STAFF, `${PLAYER} shaman novice`);
  assert.deepEqual(calls, [[1, 0]]);
  assert.equal(last(), 'Skaal test on: 3 Shaman spell(s), Novice only, Shamanism open to 99. Ends with "off" or a server restart.');
  await defs['/spellgrant'](STAFF, `${PLAYER} shaman off`);
  assert.deepEqual(calls[1], [1, null]);
  assert.match(last(), /^Skaal test ended/);
  await defs['/spellgrant'](STAFF, `${PLAYER} shaman sideways`);
  assert.match(last(), /^Usage: \/spellgrant <player#> shaman/);
  await defs['/spellgrant'](STAFF, `${PLAYER} druid all`);
  assert.equal(last(), 'Gave 15 Nature spell(s), every tier.');
});

test('hit EXP: 2 on a dummy, then 4 for levels 1-5 and 2 more every 5 levels; power attacks triple it', () => {
  const { hitExp } = require('./skills-service');
  assert.equal(hitExp({ dummy: true, level: 30 }), 2);
  assert.equal(hitExp({ level: 1 }), 4);
  assert.equal(hitExp({ level: 5 }), 4);
  assert.equal(hitExp({ level: 6 }), 6);
  assert.equal(hitExp({ level: 10 }), 6);
  assert.equal(hitExp({ level: 11 }), 8);
  assert.equal(hitExp({ level: 20 }), 10);
  assert.equal(hitExp({ level: 21 }), 12);
  assert.equal(hitExp({ level: 5000 }), 42);
  assert.equal(hitExp({}), 4);
  assert.equal(hitExp({ power: true }), 12);
  assert.equal(hitExp({ power: true, level: 12 }), 24);
  assert.equal(hitExp({ power: true, dummy: true }), 6);
});

test('/maxskills: every skill and the soul to 99, magic unlocked, Legendary kept, Shamanism left alone', async () => {
  const t = setup();
  await start();
  await service.staffSetLegendary(1, 'two_handed', true, null, 3);
  assert.equal((await service.staffMaxAll(1, 3)).ok, true);
  const state = await service.loadState(1);
  assert.equal(state.progression.magicUnlocked, true);
  const profile = service.buildProfile(state);
  for (const skill of skills.SKILLS) {
    const s = profile.skills.find(x => x.code === skill.code);
    if (skill.restricted) {
      assert.ok(!s || s.level < 99, `${skill.code} follows the Skaal rank`);
      continue;
    }
    assert.equal(s.level, skill.code === 'two_handed' ? 100 : 99, skill.code);
  }
  assert.equal(skills.levelFromExp(state.progression.soulExp), 99);
});

test('/maxskills is staff only, needs a chosen path, and with no player# is the staff member', async () => {
  const t = setup();
  assert.equal((await service.staffMaxAll(1, 3)).ok, false, 'no path chosen yet');
  await start();
  const defs = Object.fromEntries(service.commandDefs().map(d => [d.name, d.handler]));
  await defs['/maxskills'](PLAYER, '');
  assert.ok(t.notes.some(n => n.actorId === PLAYER && n.message === 'Staff only.'));
  await defs['/maxskills'](STAFF, `${PLAYER}`);
  const profile = service.buildProfile(await service.loadState(1));
  assert.equal(profile.skills.find(x => x.code === 'archery').level, 99);
  await defs['/maxskills'](STAFF, '');
  assert.ok(t.notes.some(n => n.actorId === STAFF && /have not chosen their path/.test(n.message)), 'the staff character has no path');
});

test('Luck above 50 adds to every gathering chance, and to nothing else', async () => {
  setup();
  assert.equal(await service.luckBonus(1), 0, 'no character sheet yet');
  await start();
  assert.equal(await service.luckBonus(1), 0);
  const state = await service.loadState(1);
  state.progression.staff.luck = 25;
  assert.ok(Math.abs(await service.luckBonus(1) - 5) < 1e-9);
  assert.ok(Math.abs(await service.perkBonus(1, 'prospector', 'gather.ore') - 5) < 1e-9);
  assert.ok(Math.abs(await service.perkBonus(1, 'hunter', 'gather.fish') - 5) < 1e-9, 'also without the skill');
  assert.equal(await service.perkBonus(1, 'beast_tamer', 'tame.chance'), 0);
});
