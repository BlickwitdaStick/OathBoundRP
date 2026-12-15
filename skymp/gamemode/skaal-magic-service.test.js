'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('./skaal-magic-service');
const rules = require('./core/skaal-magic');

const SHAMAN = 0xff000010;
const KIN = 0xff000020;
const OUTSIDER = 0xff000030;
const STAFF = 0xff000040;

function setup() {
  service._resetForTest();
  const ids = Object.fromEntries(rules.SPELLS.map((s, i) => [s.code, 0x0a000800 + i]));
  const rows = [];
  const notes = [];
  const papyrus = [];
  const sets = [];
  const ranks = new Map([[1, 'jarl'], [2, 'citizen'], [3, null], [4, null]]);
  const levels = new Map([[2, 1], [3, 0]]);
  const refreshed = [];
  const characters = new Map([[SHAMAN, { characterId: 1 }], [KIN, { characterId: 2 }], [OUTSIDER, { characterId: 3 }], [STAFF, { characterId: 4 }]]);
  let now = 1_000_000_000;
  let near = true;
  const db = {
    async query(sql, params) {
      if (/^SELECT spell_code/.test(sql)) return rows.filter(r => r.character_id === params[0]);
      if (/^SELECT MAX/.test(sql)) return [{ at: null }];
      if (/^INSERT IGNORE INTO skaal_spells/.test(sql)) {
        if (!rows.some(r => r.character_id === params[0] && r.spell_code === params[1])) {
          rows.push({ character_id: params[0], spell_code: params[1], taught_by: params[2] === undefined ? null : params[2], learned_at: new Date(now) });
        }
        return { affectedRows: 1 };
      }
      if (/^DELETE FROM skaal_spells/.test(sql)) {
        const [characterId, ...codes] = params;
        for (let i = rows.length - 1; i >= 0; i--) if (rows[i].character_id === characterId && codes.includes(rows[i].spell_code)) rows.splice(i, 1);
        return { affectedRows: 1 };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    }
  };
  const mpApi = {
    getDescFromId: (id) => id.toString(16),
    callPapyrusFunction: (kind, cls, fn, self, args) => papyrus.push({ fn, actor: self.desc, spell: args[0].desc }),
    set: (actorId, prop, value) => sets.push({ actorId, prop, value })
  };
  service.configure({
    db,
    commands: {
      getActiveCharacterData: (actorId) => characters.get(actorId) || null,
      getActiveActorByCharacterId: (id) => { for (const [a, c] of characters) if (c.characterId === id) return a; return null; },
      listActiveActorIds: () => [...characters.keys()],
      sendNotification: (actorId, message) => notes.push({ actorId, message })
    },
    admin: { hasPermission: (actorId) => actorId === STAFF },
    mp: () => mpApi,
    rankKeyOf: (characterId) => ranks.get(characterId) || null,
    displayName: () => 'Stranger',
    skills: {
      skillLevel: async (characterId) => levels.get(characterId) || 0,
      refreshShamanism: async (characterId) => { refreshed.push(characterId); }
    },
    inRange: () => near,
    now: () => now,
    logger: { log() {}, warn() {}, error() {} }
  });
  service.setSpellIds(ids);
  return {
    ids, rows, notes, papyrus, sets, ranks, levels, refreshed,
    advance: (ms) => { now += ms; },
    far: () => { near = false; },
    allowed: (actorId) => {
      const hits = sets.filter(s => s.actorId === actorId && s.prop === service.PROPERTY);
      return hits.length ? hits[hits.length - 1].value.allowed : null;
    },
    lastNote: (actorId) => [...notes].reverse().find(n => n.actorId === actorId)?.message
  };
}

const command = (name) => service.commandDefs().find(c => c.name === name).handler;

test('login: the Shaman gets every spell, others only what they were taught; caps follow the rank', async () => {
  const t = setup();
  t.rows.push({ character_id: 3, spell_code: 'fissure', taught_by: 1, learned_at: new Date() });
  await service.tick();
  assert.equal(t.allowed(SHAMAN).length, 15);
  assert.deepEqual(t.allowed(KIN), []);
  assert.deepEqual(t.allowed(OUTSIDER), [], 'an Adept spell kept from Skaal days is not held outside');
  assert.equal(t.papyrus.filter(p => p.actor === SHAMAN.toString(16) && p.fn === 'AddSpell').length, 15);
  assert.equal(t.papyrus.filter(p => p.actor === OUTSIDER.toString(16) && p.fn === 'RemoveSpell').length, 15);
  assert.equal(service.capOf(1), 99);
  assert.equal(service.capOf(2), 39);
  assert.equal(service.capOf(3), 19, 'taught once, so Shamanism is open to Novice');
  assert.equal(service.capOf(4), 0);
  assert.deepEqual(t.refreshed.sort(), [1, 2, 3, 4]);
  assert.equal(service.isShamanSpell(t.ids.fissure), true);
  assert.equal(service.isShamanSpell(0x12fcd), false);
});

test('a lesson: offered beside the student, accepted within a minute, then cooldowns', async () => {
  const t = setup();
  await service.tick();
  await command('/skaalteach')(SHAMAN, `${OUTSIDER} eye of the all-maker`);
  assert.match(t.lastNote(OUTSIDER), /offers to teach you Eye of the All-Maker/);
  await command('/skaalaccept')(OUTSIDER);
  assert.equal(t.lastNote(OUTSIDER), 'You have learned Eye of the All-Maker.');
  assert.deepEqual(t.rows.map(r => [r.character_id, r.spell_code, r.taught_by]), [[3, 'eye_of_the_all_maker', 1]]);
  assert.deepEqual(t.allowed(OUTSIDER), [t.ids.eye_of_the_all_maker]);
  assert.equal(service.capOf(3), 19);

  await command('/skaalteach')(SHAMAN, `${KIN} visions of opportunity`);
  assert.match(t.lastNote(SHAMAN), /another lesson in 30 min/);
  t.advance(rules.TEACH_COOLDOWN_MS);
  await command('/skaalteach')(SHAMAN, `${OUTSIDER} create water totem`);
  assert.match(t.lastNote(SHAMAN), /new spell in 24 h/);
  await command('/skaalteach')(SHAMAN, `${OUTSIDER} spirit fire`);
  assert.equal(t.lastNote(SHAMAN), 'Only Novice spells are taught outside the Skaal.');
});

test('kin pass on what they hold; Apprentice needs Shamanism 20; nothing above Apprentice outside the Shaman', async () => {
  const t = setup();
  await service.tick();
  await command('/skaalteach')(SHAMAN, `${KIN} spirit fire`);
  assert.match(t.lastNote(SHAMAN), /needs Shamanism 20; they are at 1/);
  t.levels.set(2, 39);
  await command('/skaalteach')(SHAMAN, `${KIN} fissure`);
  assert.equal(t.lastNote(SHAMAN), 'Adept spells belong to the Shaman alone.');
  await command('/skaalteach')(SHAMAN, `${KIN} spirit fire`);
  await command('/skaalaccept')(KIN);
  assert.deepEqual(t.allowed(KIN), [t.ids.spirit_fire]);

  t.advance(rules.LEARN_COOLDOWN_MS);
  await command('/skaalteach')(KIN, `${OUTSIDER} spirit fire`);
  assert.equal(t.lastNote(KIN), 'Only Novice spells are taught outside the Skaal.');
  await command('/skaalteach')(OUTSIDER, `${KIN} eye`);
  assert.equal(t.lastNote(OUTSIDER), 'Only the Skaal teach the gifts of the All-Maker.');
});

test('distance, expiry and the wrong person accepting', async () => {
  const t = setup();
  await service.tick();
  await command('/skaalaccept')(KIN);
  assert.equal(t.lastNote(KIN), 'No one is teaching you a spell right now.');
  await command('/skaalteach')(SHAMAN, `${KIN} eye`);
  t.advance(rules.OFFER_TTL_MS + 1);
  await command('/skaalaccept')(KIN);
  assert.equal(t.lastNote(KIN), 'No one is teaching you a spell right now.');
  t.far();
  await command('/skaalteach')(SHAMAN, `${KIN} eye`);
  assert.equal(t.lastNote(SHAMAN), 'Stand beside your student to teach.');
  assert.equal(t.rows.length, 0);
});

test('a rank change re-applies spells: leaving the Skaal keeps Novice, the new Shaman gets them all', async () => {
  const t = setup();
  await service.tick();
  t.levels.set(2, 25);
  await command('/skaalgrant')(STAFF, `${KIN} eye`);
  await command('/skaalgrant')(STAFF, `${KIN} spirit fire`);
  assert.equal(t.allowed(KIN).length, 2);
  t.ranks.set(2, null);
  service.onRankChanged(2);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(t.allowed(KIN), [t.ids.eye_of_the_all_maker]);
  t.ranks.set(2, 'jarl');
  service.onRankChanged(2);
  await new Promise((r) => setImmediate(r));
  assert.equal(t.allowed(KIN).length, 15);
});

test('staff grant and revoke; the Shaman may revoke, kin may not', async () => {
  const t = setup();
  await service.tick();
  await command('/skaalgrant')(KIN, `${OUTSIDER} eye`);
  assert.equal(t.lastNote(KIN), 'Staff only.');
  await command('/skaalgrant')(STAFF, `${OUTSIDER} all`);
  assert.match(t.lastNote(STAFF), /Granted 15 spells\. Above their Shamanism cap for now/);
  assert.equal(t.allowed(OUTSIDER).length, 3);
  await command('/skaalrevoke')(KIN, `${OUTSIDER} all`);
  assert.equal(t.lastNote(KIN), 'Only the Shaman of the Skaal or staff can take a spell back.');
  await command('/skaalrevoke')(SHAMAN, `${OUTSIDER} all`);
  assert.equal(t.rows.length, 0);
  assert.deepEqual(t.allowed(OUTSIDER), []);
  assert.equal(service.capOf(3), 0);
});

test('the client snippet adds allowed spells and removes the rest', () => {
  const has = new Set([2, 3]);
  const calls = [];
  const player = {
    hasSpell: (s) => has.has(s.id),
    addSpell: (s) => { calls.push(['add', s.id]); has.add(s.id); },
    removeSpell: (s) => { calls.push(['remove', s.id]); has.delete(s.id); }
  };
  const ctx = {
    state: {},
    value: { sentAt: 1, allowed: [1, 2], all: [1, 2, 3] },
    sp: { Game: { getPlayer: () => player, getFormEx: (id) => ({ id }) }, Spell: { from: (f) => f } }
  };
  new Function('ctx', service.UPDATE_OWNER_SNIPPET)(ctx);
  assert.deepEqual(calls, [['add', 1], ['remove', 3]]);
  new Function('ctx', service.UPDATE_OWNER_SNIPPET)(ctx);
  assert.equal(calls.length, 2, 'throttled');
});

test('staff test: an outsider counts as a Shaman up to a tier, nothing is stored, off takes it all back', async () => {
  const t = setup();
  assert.equal(service.capOf(3), 0);
  const names = await service.setTestShaman(3, 1);
  assert.equal(names.length, 6, 'Novice and Apprentice');
  assert.equal(service.capOf(3), 99);
  assert.equal(service.isTestShaman(3), true);
  assert.equal(t.allowed(OUTSIDER).length, 6);
  assert.ok(t.papyrus.some(p => p.fn === 'AddSpell' && p.spell === t.ids.spirit_fire.toString(16)));
  assert.ok(t.papyrus.some(p => p.fn === 'RemoveSpell' && p.spell === t.ids.fissure.toString(16)), 'Adept stays out');
  assert.ok(t.refreshed.includes(3), 'Shamanism reopened with the new cap');
  assert.equal((await service.setTestShaman(3, 4)).length, 15);
  assert.equal(t.rows.length, 0, 'nothing written');
  assert.deepEqual(await service.setTestShaman(3, null), []);
  assert.equal(service.capOf(3), 0);
  assert.equal(t.allowed(OUTSIDER).length, 0);
});
