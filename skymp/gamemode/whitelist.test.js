const assert = require('node:assert/strict');
const { after, beforeEach, test } = require('node:test');
const Module = require('node:module');
const fs = require('node:fs');

const queries = [];
// Open-server tests flip this: no whitelist row and no character yet.
const fresh = { on: false, approved: false, anyChars: 0 };
// Character picked on the main menu (core/character-roster.js recentMenuPick).
const menuPick = { id: null };
const restoredActors = [];
// Starter kit: when the character was made, kit keys already given, items given now.
const kit = { createdAt: null, done: [], given: [] };
const realPositionPersistence = require('./core/position-persistence');
const originalLoad = Module._load;

Module._load = function (request, parent, isMain) {
  if (request === './database') {
    return {
      query: async (sql, params = []) => {
        queries.push({ sql, params });
        if (/SELECT created_at FROM characters/i.test(sql)) return [{ created_at: kit.createdAt }];
        if (/FROM inventory_transactions/i.test(sql)) return kit.done.filter((k) => params.includes(k)).map((k) => ({ idempotency_key: k }));
        if (/FROM accounts a\s+WHERE a\.id = \?/i.test(sql)) {
          return [{ id: 42, status: 'active', vip_level: 0 }];
        }
        if (/SELECT next_character_id FROM accounts/i.test(sql)) return menuPick.id ? [{ next_character_id: menuPick.id }] : [];
        if (/FROM whitelist_applications/i.test(sql)) return fresh.on && !fresh.approved ? [] : [{ status: 'approved' }];
        if (fresh.on && /SELECT COUNT\(\*\) AS n FROM characters/i.test(sql)) return [{ n: fresh.anyChars }];
        if (fresh.on && /FROM discord_identities/i.test(sql)) return [{ username: 'xX_frost99_Xx' }];
        if (fresh.on && /INSERT INTO characters/i.test(sql)) return { insertId: 99 };
        if (fresh.on && /SELECT * FROM characters WHERE id = ?/i.test(sql)) {
          return [{ id: 99, first_name: 'XXfrostXx', last_name: 'Unnamed', pos_x: -977, pos_y: 9, pos_z: 5, angle_z: 137, cell_id: '133c6:Skyrim.esm' }];
        }
        if (fresh.on && /FROM characters/i.test(sql)) return [];
        if (/FROM characters/i.test(sql)) {
          return [{ id: 7, first_name: 'Alvara', last_name: 'Dawnmere', pos_x: 0, pos_y: 0, pos_z: 0, angle_z: 0, cell_id: '0x3c' }];
        }
        return [];
      }
    };
  }
  if (request === './commands') return { registerActiveCharacter: () => {} };
  if (request === './inventory-service') return { syncInventoryToClient: async () => {} };
  if (request === './admin-service') return { registerStaffRole: async () => {} };
  if (request === './core/character-state') return { initialize: async () => {} };
  if (request === './core/server-options') return { get: () => 0 };
  if (request === './core/transaction-service') return { addGold: async () => {}, giveItem: async (o) => { kit.given.push(o); return true; } };
  if (request === './core/module-registry') return { isEnabled: () => false };
  return originalLoad.apply(this, arguments);
};

// whitelist.js requires the character select lazily (it requires whitelist.js
// back), so the stub goes straight into the require cache.
const select = { openResult: false, opened: [], claimed: [], picked: [], pickResult: true };
const selectPath = require.resolve('./character-select-service');
require.cache[selectPath] = {
  id: selectPath, filename: selectPath, loaded: true,
  exports: {
    open: (session) => { select.opened.push(session); return select.openResult; },
    claimActor: async (characterId, actorId) => { select.claimed.push([characterId, actorId]); },
    enterPicked: async (session) => { select.picked.push(session); return select.pickResult; }
  }
};

// The death module, stubbed the same way (required lazily at login).
const death = { enabled: false, recovered: [] };
for (const [rel, exports] of [
  ['./core/module-registry', { isEnabled: (name) => name === 'death' && death.enabled }],
  ['./death-service', { recoverOnLogin: (actorId, characterId) => { death.recovered.push([actorId, characterId, select.opened.length]); return true; } }]
]) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

const whitelist = require('./whitelist');
Module._load = originalLoad;

beforeEach(() => {
  queries.length = 0;
  select.openResult = false;
  select.opened.length = 0;
  select.claimed.length = 0;
  select.picked.length = 0;
  select.pickResult = true;
  menuPick.id = null;
});

after(() => {
  delete global.mp;
});

test('whitelist resolves online profileId directly as accounts.id', async () => {
  const allowed = await whitelist.checkWhitelist(1, 42, 0xff000001);

  assert.equal(allowed, true);
  const accountLookup = queries.find(({ sql }) => /FROM accounts a\s+WHERE a\.id = \?/i.test(sql));
  assert.deepEqual(accountLookup.params, [42]);
  assert.equal(
    queries.some(({ sql }) => /discord_identities|d\.discord_id/i.test(sql)),
    false,
    'the gamemode must not interpret profileId as a Discord ID'
  );
});

test('profile contract accepts only a positive safe integer', () => {
  assert.equal(whitelist.accountIdFromProfileId(42), 42);
  assert.equal(whitelist.accountIdFromProfileId('42'), 42);
  assert.equal(whitelist.accountIdFromProfileId(0), null);
  assert.equal(whitelist.accountIdFromProfileId('discord-id'), null);
});

test('local auto-whitelist persists the canonical spawn FormDesc', () => {
  const source = fs.readFileSync(require.resolve('./whitelist'), 'utf8');
  assert.match(source, /cell_id: '133c6:Skyrim.esm'/);
  assert.doesNotMatch(source, /cell_id: '0x162e2'/);
});

test('login teleport sends the saved cell as id:plugin, never a bare id (actor frozen in a nonexistent cell)', async () => {
  const sets = [];
  global.mp = {
    set: (id, key, value) => sets.push({ id, key, value }),
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    kick: () => {}
  };
  restoredActors.length = 0;
  // whitelist.js requires this module lazily (same cached object), so patch it.
  const realGetInstance = realPositionPersistence.getInstance;
  realPositionPersistence.getInstance = () => ({ markRestored: (id) => restoredActors.push(id) });
  try {
    assert.equal(await whitelist.checkWhitelist(1, 42, 0xff000001), true);
  } finally {
    delete global.mp;
    realPositionPersistence.getInstance = realGetInstance;
  }
  const teleport = sets.find((s) => s.key === 'locationalData');
  assert.ok(teleport, 'the character is moved to its saved location');
  assert.deepEqual(teleport.value, { pos: [0, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' });
  assert.deepEqual(restoredActors, [0xff000001], 'position saving starts after the teleport');
});

test('login skips the teleport when SkyMP already spawned the actor at its saved location', async () => {
  const sets = [];
  global.mp = {
    set: (id, key, value) => sets.push({ id, key, value }),
    get: (id, key) => (key === 'locationalData' ? { pos: [10, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' } : undefined),
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    kick: () => {}
  };
  restoredActors.length = 0;
  const realGetInstance = realPositionPersistence.getInstance;
  realPositionPersistence.getInstance = () => ({ markRestored: (id) => restoredActors.push(id) });
  try {
    assert.equal(await whitelist.checkWhitelist(1, 42, 0xff000001), true);
  } finally {
    delete global.mp;
    realPositionPersistence.getInstance = realGetInstance;
  }
  assert.equal(sets.find((s) => s.key === 'locationalData'), undefined);
  assert.deepEqual(restoredActors, [0xff000001]);
});

test('whitelist on (the default): no approved application means a kick', async () => {
  const kicks = [];
  global.mp = { kick: (id) => kicks.push(id), set() {} };
  fresh.on = true;
  delete process.env.WHITELIST_REQUIRED;
  try {
    assert.equal(await whitelist.checkWhitelist(5, 42, 0xff000005), false);
    assert.deepEqual(kicks, [5]);
  } finally {
    fresh.on = false;
    delete global.mp;
  }
});

test('WHITELIST_REQUIRED=false: a first login gets a character named after Discord, last name Unnamed', async () => {
  const kicks = [];
  global.mp = { kick: (id) => kicks.push(id), set() {}, getDescFromId: (id) => id.toString(16) + ':Skyrim.esm' };
  fresh.on = true;
  process.env.WHITELIST_REQUIRED = 'false';
  try {
    assert.equal(await whitelist.checkWhitelist(6, 42, 0xff000006), true);
    assert.deepEqual(kicks, []);
    const insert = queries.find(({ sql }) => /INSERT INTO characters/i.test(sql));
    assert.deepEqual(insert.params, [42, 'XXfrostXx', 'Unnamed']);
  } finally {
    fresh.on = false;
    delete process.env.WHITELIST_REQUIRED;
    delete global.mp;
  }
});

test('whitelist on: whitelisted with no character at all (Discord role) gets a first character', async () => {
  const kicks = [];
  global.mp = { kick: (id) => kicks.push(id), set() {}, getDescFromId: (id) => id.toString(16) + ':Skyrim.esm' };
  Object.assign(fresh, { on: true, approved: true, anyChars: 0 });
  delete process.env.WHITELIST_REQUIRED;
  try {
    assert.equal(await whitelist.checkWhitelist(7, 42, 0xff000007), true);
    assert.deepEqual(kicks, []);
    assert.ok(queries.some(({ sql }) => /INSERT INTO characters/i.test(sql)));
  } finally {
    Object.assign(fresh, { on: false, approved: false, anyChars: 0 });
    delete global.mp;
  }
});

test('whitelist on: a retired character still needs a new application', async () => {
  const kicks = [];
  global.mp = { kick: (id) => kicks.push(id), set() {} };
  Object.assign(fresh, { on: true, approved: true, anyChars: 1 });
  delete process.env.WHITELIST_REQUIRED;
  try {
    assert.equal(await whitelist.checkWhitelist(8, 42, 0xff000008), false);
    assert.deepEqual(kicks, [8]);
    assert.ok(!queries.some(({ sql }) => /INSERT INTO characters/i.test(sql)));
  } finally {
    Object.assign(fresh, { on: false, approved: false, anyChars: 0 });
    delete global.mp;
  }
});

test('an account with characters gets the character select screen instead of a character', async () => {
  const sets = [];
  global.mp = { set: (id, key, value) => sets.push({ id, key, value }), getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`, kick: () => {} };
  select.openResult = true;
  try {
    assert.equal(await whitelist.checkWhitelist(3, 42, 0xff000003), true);
  } finally {
    delete global.mp;
  }
  assert.deepEqual(select.opened, [{ userId: 3, actorId: 0xff000003, accountId: 42, profileId: 42 }]);
  const placed = sets.filter((s) => s.key === 'locationalData');
  assert.equal(placed.length, 1, 'the body under the screen stands at its saved spot, not a stale world-file cell');
  assert.equal(placed[0].id, 0xff000003);
  assert.deepEqual(placed[0].value, { pos: [0, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' });
  assert.equal(sets.find((s) => s.key === 'browserFocused'), undefined, 'no character enters the world yet');
  assert.ok(queries.some(({ sql }) => /status = 'approved' ORDER BY id$/.test(sql.trim())), 'every approved character is listed');
});

test('a first character made at login becomes the actor SkyMP spawned', async () => {
  global.mp = { kick: () => {}, set() {}, getDescFromId: (id) => id.toString(16) + ':Skyrim.esm' };
  Object.assign(fresh, { on: true, approved: true, anyChars: 0 });
  try {
    assert.equal(await whitelist.checkWhitelist(7, 42, 0xff000007), true);
  } finally {
    Object.assign(fresh, { on: false, approved: false, anyChars: 0 });
    delete global.mp;
  }
  assert.deepEqual(select.opened, [], 'nothing to pick from');
  assert.deepEqual(select.claimed, [[99, 0xff000007]]);
});

test('enterWorld puts a picked character on the given actor', async () => {
  const sets = [];
  global.mp = { set: (id, key, value) => sets.push({ id, key, value }), getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`, kick: () => {} };
  const realGetInstance = realPositionPersistence.getInstance;
  restoredActors.length = 0;
  realPositionPersistence.getInstance = () => ({ markRestored: (id) => restoredActors.push(id) });
  try {
    const character = { id: 12, first_name: 'Hrolf', last_name: 'Stone-Fist', pos_x: 5, pos_y: 6, pos_z: 7, angle_z: 90, cell_id: '133c6:Skyrim.esm' };
    assert.equal(await whitelist.enterWorld(4, 0xff000099, character, 42, 42), true);
  } finally {
    delete global.mp;
    realPositionPersistence.getInstance = realGetInstance;
  }
  const teleport = sets.find((s) => s.key === 'locationalData');
  assert.equal(teleport.id, 0xff000099);
  assert.deepEqual(teleport.value, { pos: [5, 6, 7], rot: [0, 0, 90], cellOrWorldDesc: '133c6:Skyrim.esm' });
  assert.deepEqual(restoredActors, [0xff000099]);
  assert.ok(sets.some((s) => s.key === 'browserFocused' && s.value === false), 'the select screen gives the mouse back');
  const modal = sets.filter((s) => s.key === 'browserModal' && s.id === 0xff000099).pop();
  assert.ok(modal && modal.value.messages.some((m) => m.type === 'charselect:close'),
    'the played actor closes the screen, so the chat comes back even after switching actors');
});

test('a character that logged out dead is revived before the select screen opens over its body (no black death screen)', async () => {
  global.mp = { set() {}, getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`, kick: () => {} };
  select.openResult = true;
  death.enabled = true;
  death.recovered.length = 0;
  try {
    assert.equal(await whitelist.checkWhitelist(3, 42, 0xff000003), true);
  } finally {
    death.enabled = false;
    delete global.mp;
  }
  assert.deepEqual(death.recovered, [[0xff000003, 7, 0]], 'revived on the spawned actor, before the screen opened');
});

test('reviveBeforeSpawn does nothing when the death module is off', async () => {
  death.recovered.length = 0;
  assert.equal(await whitelist.reviveBeforeSpawn(0xff000003, 7), false);
  assert.deepEqual(death.recovered, []);
});

test('a character picked on the main menu is played at once with no select screen, and kept for a reconnect', async () => {
  global.mp = { set: () => {}, getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`, kick: () => {} };
  menuPick.id = 7;
  select.openResult = true;
  try {
    assert.equal(await whitelist.checkWhitelist(3, 42, 0xff000003), true);
  } finally {
    delete global.mp;
  }
  assert.deepEqual(select.picked, [{ userId: 3, actorId: 0xff000003, accountId: 42, profileId: 42, characterId: 7 }]);
  assert.deepEqual(select.opened, []);
  assert.ok(!queries.some(({ sql }) => /SET next_character_id = NULL/.test(sql)), 'the pick is kept');
});

test('a main-menu pick that cannot be played opens the select instead', async () => {
  global.mp = { set: () => {}, getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`, kick: () => {} };
  menuPick.id = 7;
  select.pickResult = false;
  select.openResult = true;
  try {
    assert.equal(await whitelist.checkWhitelist(3, 42, 0xff000003), true);
  } finally {
    delete global.mp;
  }
  assert.equal(select.picked.length, 1);
  assert.equal(select.opened.length, 1);
});

test('a character made today gets the starter kit once, with the clothes put on', async () => {
  const equipped = [];
  global.mp = { getDescFromId: (id) => id.toString(16), callPapyrusFunction: (k, cls, fn, self, args) => { if (fn === 'EquipItem') equipped.push(args[0].desc); } };
  kit.createdAt = new Date(Date.UTC(2026, 11, 11, 18)); kit.done = []; kit.given = [];
  await whitelist.grantStarterKit(0xff000001, 55);
  assert.deepEqual(kit.given.map((o) => [o.baseId, o.count]), [[0x209a6, 1], [0x209a5, 1], [0x65c97, 20], [0x34c5e, 20]]);
  assert.deepEqual(equipped, ['209a6', '209a5']);

  // Next login: every key is in the ledger, nothing is given or put on again.
  kit.done = kit.given.map((o) => o.idempotencyKey); kit.given = []; equipped.length = 0;
  await whitelist.grantStarterKit(0xff000001, 55);
  assert.equal(kit.given.length, 0);
  assert.equal(equipped.length, 0);
  delete global.mp;
});

test('a character made before the starter kit gets nothing', async () => {
  kit.createdAt = new Date(Date.UTC(2026, 10, 20)); kit.done = []; kit.given = [];
  await whitelist.grantStarterKit(0xff000001, 7);
  assert.equal(kit.given.length, 0);
});
