'use strict';

const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');
const select = require('./character-select-service');

const ACCOUNT = 42;
const USER = 3;
const LOBBY = 0xff000010;
const flush = () => new Promise((r) => setImmediate(r));

/**
 * One account in memory: its characters, roles and skills; a SkyMP stand-in
 * that knows the account's actors.
 */
function world({ staffRole = null, memberRole = null, characters = [], actors = [LOBBY], skills = [] } = {}) {
  const t = {
    characters: characters.map((c) => ({ status: 'approved', actor_id: null, pos_x: -977, pos_y: 9, pos_z: 5, angle_z: 137, cell_id: '133c6:Skyrim.esm', last_name: 'Stone', ...c })),
    actors: actors.slice(),
    userActor: LOBBY,
    nextActor: 0xff000100,
    enabled: new Map(),
    raceMenu: [],
    sets: [],
    modals: [],
    entered: [],
    kicked: [],
    timers: [],
    revived: [],
    placed: [],
    destroyed: [],
    log: []
  };
  const statusIn = (params, from) => params.slice(from);
  const db = {
    query: async (sql, params = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SELECT role FROM staff_roles')) return staffRole ? [{ role: staffRole }] : [];
      if (s.startsWith('SELECT role FROM account_member_roles')) return memberRole ? [{ role: memberRole }] : [];
      if (s.startsWith('SELECT COUNT(*) AS n FROM characters')) {
        const st = statusIn(params, 1);
        return [{ n: t.characters.filter((c) => c.account_id === params[0] && st.includes(c.status)).length }];
      }
      if (s.startsWith('SELECT * FROM characters WHERE account_id = ? AND status IN')) {
        const st = statusIn(params, 1);
        return t.characters.filter((c) => c.account_id === params[0] && st.includes(c.status)).sort((a, b) => a.id - b.id).map((c) => ({ ...c }));
      }
      if (s.startsWith('SELECT actor_id FROM characters WHERE account_id = ? AND actor_id IS NOT NULL')) {
        return t.characters.filter((c) => c.account_id === params[0] && c.actor_id != null).map((c) => ({ actor_id: c.actor_id }));
      }
      if (s.startsWith('SELECT id, actor_id FROM characters')) {
        return t.characters.filter((c) => c.account_id === params[0] && c.actor_id).map((c) => ({ id: c.id, actor_id: c.actor_id }));
      }
      if (s.startsWith('UPDATE characters SET actor_id = ? WHERE id = ? AND actor_id IS NULL')) {
        const c = t.characters.find((x) => x.id === params[1]);
        if (c && !c.actor_id) c.actor_id = params[0];
        return {};
      }
      if (s.startsWith('UPDATE characters SET actor_id = ? WHERE id = ?')) {
        t.characters.find((x) => x.id === params[1]).actor_id = params[0];
        return {};
      }
      if (s.startsWith('SELECT character_id, skill_code')) return skills.filter((r) => params.includes(r.character_id));
      if (s.startsWith("SELECT * FROM characters WHERE id = ? AND account_id = ? AND status = 'approved'")) {
        return t.characters.filter((c) => c.id === params[0] && c.account_id === params[1] && c.status === 'approved').map((c) => ({ ...c }));
      }
      if (s.startsWith('INSERT INTO characters')) {
        const id = Math.max(0, ...t.characters.map((c) => c.id)) + 1;
        t.characters.push({ id, account_id: params[0], first_name: params[1], last_name: params[2], status: 'approved', actor_id: null, pos_x: -977, pos_y: 9, pos_z: 5, angle_z: 137, cell_id: '133c6:Skyrim.esm', created_at: new Date() });
        return { insertId: id };
      }
      throw new Error('unexpected query: ' + s);
    }
  };
  const mp = {
    getActorsByProfileId: (p) => (p === ACCOUNT ? t.actors.slice() : []),
    isConnected: (u) => u === USER,
    getUserActor: (u) => (u === USER ? t.userActor : 0),
    setUserActor: (u, a) => { t.userActor = a; },
    setEnabled: (a, on) => t.enabled.set(a, on),
    setRaceMenuOpen: (a, open) => t.raceMenu.push([a, open]),
    createActor: (formId, pos, angleZ, cell, profileId) => {
      const a = t.nextActor++;
      t.actors.push(a);
      t.log.push({ formId, pos, angleZ, cell, profileId });
      return a;
    },
    get: (a, key) => (key === 'appearance' && a === LOBBY ? { raceId: 0x13746, isFemale: true } : undefined),
    set: (a, key, value) => t.sets.push({ a, key, value }),
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    getIdFromDesc: (desc) => parseInt(String(desc).split(':')[0], 16),
    lookupEspmRecordById: () => ({ record: { type: 'CELL' } }),
    kick: (u) => t.kicked.push(u),
    destroyActor: (a) => { t.destroyed.push(a); t.actors = t.actors.filter((x) => x !== a); }
  };
  select._setDeps({
    db,
    mp: () => mp,
    pushModal: (actorId, type, data) => t.modals.push({ actorId, type, data }),
    enterWorld: async (...args) => { t.entered.push(args); return true; },
    reviveBeforeSpawn: async (actorId, characterId) => { t.revived.push([actorId, characterId, t.userActor]); return false; },
    placeAtSavedLocation: (actorId, character) => { t.placed.push([actorId, character.id, t.userActor]); return true; },
    parseRpName: (words) => {
      if (words.length !== 2 || !words.every((w) => /^[A-Za-z][A-Za-z'-]{0,31}$/.test(w))) return { error: 'Bad name.' };
      return { first: words[0], last: words[1] };
    },
    setTimeout: (fn, ms) => { const h = { fn, ms, cleared: false }; t.timers.push(h); return h; },
    clearTimeout: (h) => { if (h) h.cleared = true; },
    logger: { log() {}, error() {}, warn() {} }
  });
  return t;
}

async function openScreen() {
  assert.equal(select.open({ userId: USER, actorId: LOBBY, accountId: ACCOUNT, profileId: ACCOUNT }), true);
  await flush();
  await flush();
}

const lastOpen = (t) => t.modals.filter((m) => m.type === 'charselect:open').pop().data;
const ev = (type, data = {}) => select.handleUiEvent(LOBBY, { type, data });

beforeEach(() => select._sessions.clear());

test('the screen lists the characters with name, level, place, race and used/total slots', async () => {
  const t = world({
    staffRole: 'moderator',
    characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', last_name: 'Mora' }],
    skills: [{ character_id: 1, skill_code: 'smithing', slot: 'primary', exp: 1e9, legendary: 0 }]
  });
  await openScreen();
  const view = lastOpen(t);
  assert.equal(view.used, 1);
  assert.equal(view.total, 2, 'moderator: 2 slots');
  assert.equal(view.canCreate, true);
  assert.equal(view.characters.length, 1);
  const c = view.characters[0];
  assert.equal(c.name, 'Dovesi Mora');
  assert.ok(c.level > 1, 'level comes from the character\'s skills');
  assert.equal(c.place, 'Sleeping Giant Inn, Riverwood');
  assert.equal(c.race, 'Nord');
  assert.equal(c.sex, 'F');
  assert.deepEqual(t.sets.filter((s) => s.key === 'browserFocused').map((s) => s.value), [false],
    'no focus while the game may still be fading in from the load');
  await ev('charselect:shown', {});
  assert.deepEqual(t.sets.filter((s) => s.key === 'browserFocused').map((s) => s.value), [false, true],
    'the screen takes the mouse once the page has drawn it');
});

test('characters made before slots claim the account\'s existing actor, oldest first', async () => {
  const t = world({
    staffRole: 'owner',
    characters: [
      { id: 5, account_id: ACCOUNT, first_name: 'Old', last_name: 'One' },
      { id: 9, account_id: ACCOUNT, first_name: 'New', last_name: 'One' }
    ]
  });
  await openScreen();
  assert.equal(t.characters.find((c) => c.id === 5).actor_id, LOBBY);
  assert.equal(t.characters.find((c) => c.id === 9).actor_id, null, 'no actor left: made when first played');
});

test('playing the character on the spawned actor enters the world without switching actors', async () => {
  const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', last_name: 'Mora', actor_id: LOBBY }] });
  await openScreen();
  await ev('charselect:play', { characterId: 1 });
  assert.equal(t.userActor, LOBBY);
  assert.equal(t.entered.length, 1);
  const [userId, actorId, character, accountId, profileId] = t.entered[0];
  assert.deepEqual([userId, actorId, character.id, accountId, profileId], [USER, LOBBY, 1, ACCOUNT, ACCOUNT]);
  assert.ok(t.modals.some((m) => m.type === 'charselect:close'));
});

test('playing another character hands the user that character\'s actor and hides the spawned one', async () => {
  const OTHER = 0xff000020;
  const t = world({
    staffRole: 'admin',
    actors: [LOBBY, OTHER],
    characters: [
      { id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY },
      { id: 2, account_id: ACCOUNT, first_name: 'B', last_name: 'Two', actor_id: OTHER }
    ]
  });
  await openScreen();
  await ev('charselect:play', { characterId: 2 });
  assert.equal(t.userActor, OTHER);
  assert.equal(t.enabled.get(OTHER), true);
  assert.equal(t.enabled.get(LOBBY), false);
  assert.deepEqual(t.raceMenu, [], 'an existing look keeps its race menu closed');
  assert.equal(t.entered[0][1], OTHER);
});

test('a new character in a free slot gets its own actor at the start inn, with the race menu open', async () => {
  const t = world({ staffRole: 'councilor', characters: [{ id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY }] });
  await openScreen();
  await ev('charselect:create', { firstName: 'Hrolf', lastName: 'Stone-Fist' });
  const made = t.characters.find((c) => c.first_name === 'Hrolf');
  assert.ok(made, 'the character row exists');
  assert.equal(made.status, 'approved');
  assert.equal(made.actor_id, 0xff000100);
  assert.deepEqual(t.log[0], { formId: 0, pos: [-977, 9, 5], angleZ: 137, cell: 0x133c6, profileId: ACCOUNT });
  assert.deepEqual(t.raceMenu, [[0xff000100, true]]);
  assert.equal(t.userActor, 0xff000100);
  assert.equal(t.enabled.get(LOBBY), false);
  assert.equal(t.entered[0][2].id, made.id);
});

test('a new character never takes a body a deleted character left behind: it gets its own, with the race menu open', async () => {
  const LEFTOVER = 0xff000020;
  const t = world({ staffRole: 'councilor', actors: [LOBBY, LEFTOVER], characters: [{ id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY }] });
  await openScreen();
  await ev('charselect:create', { firstName: 'Hrolf', lastName: 'Stone-Fist' });
  const made = t.characters.find((c) => c.first_name === 'Hrolf');
  assert.equal(made.actor_id, 0xff000100);
  assert.deepEqual(t.raceMenu, [[0xff000100, true]]);
  assert.equal(t.userActor, 0xff000100);
});

test('the server refuses a character past the slot limit (everyone else: 1)', async () => {
  const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY }] });
  await openScreen();
  assert.equal(lastOpen(t).canCreate, false);
  await ev('charselect:create', { firstName: 'Hrolf', lastName: 'Stone' });
  assert.equal(t.characters.length, 1, 'no row inserted');
  assert.equal(t.entered.length, 0);
  const err = t.modals.find((m) => m.type === 'charselect:error');
  assert.match(err.data.message, /All 1 of your character slots are in use/);
});

test('pending characters take a slot', async () => {
  const t = world({
    staffRole: 'moderator',
    characters: [
      { id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY },
      { id: 2, account_id: ACCOUNT, first_name: 'B', last_name: 'Two', status: 'pending' }
    ]
  });
  await openScreen();
  const view = lastOpen(t);
  assert.deepEqual([view.used, view.total, view.canCreate], [2, 2, false]);
  assert.equal(view.characters[1].pending, true);
  await ev('charselect:create', { firstName: 'Hrolf', lastName: 'Stone' });
  assert.equal(t.characters.length, 2);
});

test('a bad name is refused before anything is written', async () => {
  const t = world({ staffRole: 'owner', characters: [{ id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY }] });
  await openScreen();
  await ev('charselect:create', { firstName: 'X<script>', lastName: '' });
  assert.equal(t.characters.length, 1);
  assert.ok(t.modals.some((m) => m.type === 'charselect:error'));
});

test('someone else\'s or a retired character cannot be played', async () => {
  const t = world({
    staffRole: 'owner',
    characters: [
      { id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY },
      { id: 2, account_id: 77, first_name: 'Not', last_name: 'Mine' },
      { id: 3, account_id: ACCOUNT, first_name: 'Gone', last_name: 'Away', status: 'retired' }
    ]
  });
  await openScreen();
  await ev('charselect:play', { characterId: 2 });
  await ev('charselect:play', { characterId: 3 });
  assert.equal(t.entered.length, 0);
  assert.equal(t.userActor, LOBBY);
  assert.equal(lastOpen(t).characters.length, 1, 'retired characters are not listed');
});

test('events from an actor with no open screen, or after the user moved on, do nothing', async () => {
  const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY }] });
  assert.equal(await ev('charselect:play', { characterId: 1 }), true);
  assert.equal(t.entered.length, 0);
  await openScreen();
  await ev('charselect:play', { characterId: 1 });
  await ev('charselect:play', { characterId: 1 });
  assert.equal(t.entered.length, 1, 'one character per screen');
  assert.equal(await select.handleUiEvent(LOBBY, { type: 'holdstone:close' }), false, 'other prefixes are not ours');
});

test('Disconnect kicks the user', async () => {
  const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY }] });
  await openScreen();
  await ev('charselect:leave');
  assert.deepEqual(t.kicked, [USER]);
});

test('claimActor records the spawned actor for a first character', async () => {
  const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One' }] });
  await select.claimActor(1, LOBBY);
  assert.equal(t.characters[0].actor_id, LOBBY);
});

const fireTimers = async (t) => {
  for (const h of t.timers.splice(0)) if (!h.cleared) await h.fn();
  await flush();
};

test('a game UI that never draws the screen does not leave the player stuck: after the wait they enter the world on the spawned character', async () => {
  const t = world({
    characters: [
      { id: 1, account_id: ACCOUNT, first_name: 'Dovesi', last_name: 'Mora' },
      { id: 2, account_id: ACCOUNT, first_name: 'Hrolf', last_name: 'Stone' }
    ]
  });
  await openScreen();
  assert.equal(t.timers.length, 1);
  assert.equal(t.timers[0].ms, select.SHOWN_TIMEOUT_MS);
  await fireTimers(t);
  assert.equal(t.entered.length, 1);
  assert.equal(t.entered[0][2].id, 1, 'the character that owns the spawned actor');
  assert.equal(t.entered[0][1], LOBBY);
  assert.ok(t.modals.some((m) => m.type === 'charselect:close'));
  const focus = t.sets.filter((x) => x.key === 'browserFocused').pop();
  assert.equal(focus.value, false, 'the game gets its input back');
  assert.equal(select._sessions.size, 0);
});

test('once the page confirms the screen, the player chooses with no time limit', async () => {
  const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', last_name: 'Mora' }] });
  await openScreen();
  await ev('charselect:shown');
  await fireTimers(t);
  assert.equal(t.entered.length, 0);
  assert.equal(select._sessions.size, 1);
  await ev('charselect:play', { characterId: 1 });
  assert.equal(t.entered.length, 1);
});

test('playing or disconnecting cancels the wait', async () => {
  let t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', last_name: 'Mora' }] });
  await openScreen();
  await ev('charselect:play', { characterId: 1 });
  assert.ok(t.timers.filter((h) => h.ms !== select.ORPHAN_CLEANUP_DELAY_MS).every((h) => h.cleared));
  await fireTimers(t);
  assert.equal(t.entered.length, 1, 'entered once');

  select._sessions.clear();
  t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', last_name: 'Mora' }] });
  await openScreen();
  select.forget(LOBBY);
  assert.ok(t.timers.every((h) => h.cleared));
  await fireTimers(t);
  assert.equal(t.entered.length, 0);
});

test('the wait does nothing once the user is on another actor', async () => {
  const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', last_name: 'Mora' }] });
  await openScreen();
  t.userActor = 0xff000099;
  await fireTimers(t);
  assert.equal(t.entered.length, 0);
  assert.equal(select._sessions.size, 0);
});

test('switching to another character actor revives that body before the client loads it', async () => {
  const OTHER = 0xff000020;
  const t = world({
    staffRole: 'admin',
    characters: [
      { id: 1, account_id: ACCOUNT, first_name: 'Dovesi', last_name: 'Mora', actor_id: LOBBY },
      { id: 2, account_id: ACCOUNT, first_name: 'Hrolf', last_name: 'Stone', actor_id: OTHER }
    ],
    actors: [LOBBY, OTHER]
  });
  await openScreen();
  await ev('charselect:play', { characterId: 2 });
  assert.deepEqual(t.revived, [[OTHER, 2, LOBBY]], 'revived while the user was still on the spawned actor');
  assert.deepEqual(t.placed, [[OTHER, 2, LOBBY]], 'moved to its saved spot before the client loads it');
  assert.equal(t.userActor, OTHER);
});

test('playing the spawned character moves nothing here (enterWorld places it)', async () => {
  const t = world({
    staffRole: 'admin',
    characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', last_name: 'Mora', actor_id: LOBBY }],
    actors: [LOBBY]
  });
  await openScreen();
  await ev('charselect:play', { characterId: 1 });
  assert.deepEqual(t.placed, []);
});

test('a character picked on the main menu goes straight into the world, with no screen and no wait', async () => {
  const OTHER = 0xff000020;
  const t = world({
    staffRole: 'admin',
    actors: [LOBBY, OTHER],
    characters: [
      { id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY },
      { id: 2, account_id: ACCOUNT, first_name: 'B', last_name: 'Two', actor_id: OTHER }
    ]
  });
  assert.equal(await select.enterPicked({ userId: USER, actorId: LOBBY, accountId: ACCOUNT, profileId: ACCOUNT, characterId: 2 }), true);
  assert.equal(t.userActor, OTHER);
  assert.equal(t.enabled.get(LOBBY), false);
  assert.deepEqual(t.placed, [[OTHER, 2, LOBBY]], 'placed before the client loads it');
  assert.equal(t.entered.length, 1);
  assert.equal(t.entered[0][2].id, 2);
  assert.ok(!t.modals.some((m) => m.type === 'charselect:open'));
  assert.equal(t.timers.filter((h) => h.ms !== select.ORPHAN_CLEANUP_DELAY_MS).length, 0, 'no wait for the screen');
  assert.equal(select._sessions.size, 0);
});

test('a new character picked on the main menu gets its actor and the race menu on Connect', async () => {
  const t = world({
    staffRole: 'admin',
    characters: [
      { id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY },
      { id: 2, account_id: ACCOUNT, first_name: 'New', last_name: 'One' }
    ]
  });
  assert.equal(await select.enterPicked({ userId: USER, actorId: LOBBY, accountId: ACCOUNT, profileId: ACCOUNT, characterId: 2 }), true);
  assert.notEqual(t.userActor, LOBBY);
  assert.deepEqual(t.raceMenu, [[t.userActor, true]]);
  assert.equal(t.characters.find((c) => c.id === 2).actor_id, t.userActor);
});

test('a new character picked on the main menu skips the body a deleted character left and opens the race menu on its own', async () => {
  const LEFTOVER = 0xff000020;
  const t = world({
    staffRole: 'admin',
    actors: [LOBBY, LEFTOVER],
    characters: [
      { id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY },
      { id: 2, account_id: ACCOUNT, first_name: 'New', last_name: 'One', created_at: new Date() }
    ]
  });
  assert.equal(await select.enterPicked({ userId: USER, actorId: LOBBY, accountId: ACCOUNT, profileId: ACCOUNT, characterId: 2 }), true);
  assert.notEqual(t.userActor, LEFTOVER);
  assert.notEqual(t.userActor, LOBBY);
  assert.deepEqual(t.raceMenu, [[t.userActor, true]]);
});

test('a character made before slots still claims a free body on a main-menu pick', async () => {
  const OLD_BODY = 0xff000020;
  const t = world({
    staffRole: 'admin',
    actors: [LOBBY, OLD_BODY],
    characters: [
      { id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY },
      { id: 2, account_id: ACCOUNT, first_name: 'Old', last_name: 'One', created_at: '2026-11-20 10:00:00' }
    ]
  });
  await select.enterPicked({ userId: USER, actorId: LOBBY, accountId: ACCOUNT, profileId: ACCOUNT, characterId: 2 });
  assert.equal(t.userActor, OLD_BODY);
  assert.deepEqual(t.raceMenu, []);
});

test('a main-menu pick that cannot be played is refused, so the select opens instead', async () => {
  const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY, status: 'retired' }] });
  assert.equal(await select.enterPicked({ userId: USER, actorId: LOBBY, accountId: ACCOUNT, profileId: ACCOUNT, characterId: 1 }), false);
  assert.equal(t.entered.length, 0);
});

test('playing the character that owns the login body enables that body, even when an earlier switch left it disabled', async () => {
  const OTHER = 0xff000020;
  const t = world({
    staffRole: 'admin',
    actors: [LOBBY, OTHER],
    characters: [
      { id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY },
      { id: 2, account_id: ACCOUNT, first_name: 'B', last_name: 'Two', actor_id: OTHER }
    ]
  });
  await select.enterPicked({ userId: USER, actorId: LOBBY, accountId: ACCOUNT, profileId: ACCOUNT, characterId: 2 });
  assert.equal(t.enabled.get(LOBBY), false, 'the switch disables the login body');
  t.userActor = LOBBY;
  assert.equal(await select.enterPicked({ userId: USER, actorId: LOBBY, accountId: ACCOUNT, profileId: ACCOUNT, characterId: 1 }), true);
  assert.equal(t.userActor, LOBBY);
  assert.equal(t.enabled.get(LOBBY), true);
});

function inWorld(t, { state = 'NORMAL' } = {}) {
  t.left = [];
  t.notes = [];
  const playing = { characterId: 1, accountId: ACCOUNT, profileId: ACCOUNT };
  let active = true;
  select._setDeps({
    activeCharacter: (a) => (a === LOBBY && active ? playing : null),
    characterState: () => ({ get: () => state }),
    leaveWorld: (a) => { active = false; t.left.push(a); },
    notify: (a, text) => t.notes.push(text)
  });
}

test('/logout leaves the world like a disconnect and opens the select on the same body', async () => {
  const t = world({
    characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', actor_id: LOBBY }, { id: 2, account_id: ACCOUNT, first_name: 'Hrolf', actor_id: 0xff000011 }],
    actors: [LOBBY, 0xff000011]
  });
  inWorld(t);
  const r = select.logout(LOBBY);
  assert.equal(r.ok, true);
  assert.deepEqual(t.left, [LOBBY], 'saved and cleared first');
  await flush();
  await flush();
  assert.equal(lastOpen(t).characters.length, 2);
  assert.equal(select.logout(LOBBY).ok, false, 'not playing any more');

  await ev('charselect:shown', {});
  await ev('charselect:play', { characterId: 2 });
  assert.equal(t.userActor, 0xff000011, 'the user plays the other character\'s body');
  assert.equal(t.enabled.get(LOBBY), false, 'the body left behind is put away');
  assert.equal(t.entered.pop()[2].id, 2);
});

test('/logout back into the same character keeps the body where it stands', async () => {
  const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', actor_id: LOBBY }] });
  inWorld(t);
  select.logout(LOBBY);
  await flush();
  await ev('charselect:shown', {});
  await ev('charselect:play', { characterId: 1 });
  assert.equal(t.userActor, LOBBY);
  assert.notEqual(t.enabled.get(LOBBY), false);
  assert.equal(t.entered.pop()[2].id, 1);
});

test('/logout is refused while downed, restrained or imprisoned, and for a missing connection', async () => {
  for (const [state, text] of [['DOWNED', /while downed/], ['RESTRAINED', /while restrained/], ['IMPRISONED', /while imprisoned/]]) {
    select._sessions.clear();
    const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', actor_id: LOBBY }] });
    inWorld(t, { state });
    select.handleLogoutCommand(LOBBY);
    assert.match(t.notes.pop(), text);
    assert.deepEqual(t.left, [], 'nothing saved or cleared');
  }
  const t = world({ characters: [{ id: 1, account_id: ACCOUNT, first_name: 'Dovesi', actor_id: LOBBY }] });
  inWorld(t);
  t.userActor = 0xff0000ee; // the user now plays something else
  assert.match(select.logout(LOBBY).message, /Could not find your connection/);
  assert.deepEqual(t.left, []);
});

test('once a character is in the world, bodies no character owns (deleted characters) are removed, never a used one', async () => {
  const OLD = 0xff000050;
  const t = world({
    staffRole: 'admin',
    actors: [LOBBY, OLD],
    characters: [{ id: 1, account_id: ACCOUNT, first_name: 'A', last_name: 'One', actor_id: LOBBY }]
  });
  await openScreen();
  await ev('charselect:create', { firstName: 'Hrolf', lastName: 'Stone-Fist' });
  const made = t.characters.find((c) => c.first_name === 'Hrolf');
  await ev('charselect:play', { characterId: made.id });
  const cleanup = t.timers.filter((h) => h.ms === select.ORPHAN_CLEANUP_DELAY_MS).pop();
  assert.ok(cleanup, 'cleanup waits for the switch to settle');
  cleanup.fn();
  await flush(); await flush();
  assert.deepEqual(t.destroyed, [OLD], 'only the body nobody owns');
  assert.deepEqual(await select.removeOrphanBodies(ACCOUNT, ACCOUNT, made.actor_id), [], 'nothing left to remove');
});
