'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const dbPath = require.resolve('./database');
const realDb = require.cache[dbPath];
const store = { flag: null, wl: new Set(), staff: new Map(), member: new Map(), queries: [] };
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: {
    query: async (sql, p = []) => {
      store.queries.push(sql);
      if (/role = 'applicant'/.test(sql)) return (store.member.get(p[0]) || [])[0] === 'applicant' ? [{ role: 'applicant' }] : [];
      if (/FROM server_flags/.test(sql)) return store.flag ? [{ flag_value: store.flag }] : [];
      if (/INTO server_flags/.test(sql)) { store.flag = p[1]; return {}; }
      if (/SELECT id FROM whitelist_applications/.test(sql)) return store.wl.has(p[0]) ? [{ id: 1 }] : [];
      if (/INSERT INTO whitelist_applications/.test(sql)) { store.wl.add(p[0]); return {}; }
      if (/UPDATE whitelist_applications/.test(sql)) { store.wl.delete(p[2]); return {}; }
      if (/INSERT INTO staff_roles/.test(sql)) { store.staff.set(p[0], [p[1], p[2]]); return {}; }
      if (/INSERT INTO account_member_roles/.test(sql)) { store.member.set(p[0], [p[1], p[2]]); return {}; }
      if (/DELETE FROM staff_roles/.test(sql)) { store.staff.delete(p[0]); return {}; }
      if (/DELETE FROM account_member_roles/.test(sql)) { store.member.delete(p[0]); return {}; }
      return [];
    }
  }
};

const commands = require('./commands');
const admin = require('./admin-service');
const borders = require('./borders-service');
if (realDb) require.cache[dbPath] = realDb; else delete require.cache[dbPath];

const OWNER = 0xff000001;
const WANDERER = 0xff000002;
const CITIZEN = 0xff000003;

describe('borders, citizenship and roles', () => {
  const saved = {};
  let notes; let roles; let where;

  beforeEach(() => {
    borders._reset();
    store.flag = null; store.wl = new Set([30]); store.staff.clear(); store.member.clear();
    notes = []; roles = { [OWNER]: 'owner' };
    where = { [OWNER]: '3c:Skyrim.esm', [WANDERER]: '3c:Skyrim.esm', [CITIZEN]: '3c:Skyrim.esm' };
    const chars = { [OWNER]: { characterId: 1, accountId: 10, charNumber: 1 }, [WANDERER]: { characterId: 2, accountId: 20, charNumber: 2 }, [CITIZEN]: { characterId: 3, accountId: 30, charNumber: 3 } };
    for (const k of ['getActiveCharacterData', 'sendNotification', 'listActiveActorIds', 'onCharacterRemoved']) saved[k] = commands[k];
    for (const k of ['hasPermission', 'getRole', 'auditLog', 'registerStaffRole', 'removeStaffRole']) saved[`a.${k}`] = admin[k];
    commands.getActiveCharacterData = (id) => chars[id] || null;
    commands.sendNotification = (id, t) => notes.push([id, t]);
    commands.listActiveActorIds = () => [OWNER, WANDERER, CITIZEN];
    commands.onCharacterRemoved = () => {};
    const perms = { owner: ['manage_borders', 'manage_whitelist', 'manage_staff'], moderator: ['manage_whitelist'], admin: ['manage_borders', 'manage_whitelist'] };
    admin.hasPermission = (id, p) => (perms[roles[id]] || []).includes(p);
    admin.getRole = (id) => roles[id] || null;
    admin.auditLog = async () => {};
    admin.removeStaffRole = (id) => { delete roles[id]; };
    admin.registerStaffRole = async (id, acc) => { const r = store.staff.get(acc); if (r) roles[id] = r[0]; };
    global.mp = {
      get: (id, k) => (k === 'locationalData' ? { cellOrWorldDesc: where[id], pos: [0, 0, 0], rot: [0, 0, 0] } : undefined),
      set: (id, k, v) => { if (k === 'locationalData') where[id] = v.cellOrWorldDesc; }
    };
  });

  afterEach(() => {
    for (const k of ['getActiveCharacterData', 'sendNotification', 'listActiveActorIds', 'onCharacterRemoved']) commands[k] = saved[k];
    for (const k of ['hasPermission', 'getRole', 'auditLog', 'registerStaffRole', 'removeStaffRole']) admin[k] = saved[`a.${k}`];
    delete global.mp;
    borders._reset();
  });

  it('Cyrodiil is every cell and world of Beyond Skyrim: Bruma', () => {
    assert.equal(borders.inCyrodiil('a764b:BSHeartland.esm'), true);
    assert.equal(borders.inCyrodiil('3c:Skyrim.esm'), false);
  });

  it('open borders move nobody; closed borders send only non-citizens to Bruma', async () => {
    assert.equal(await borders.check(), 0);
    const r = await borders.setBorders(OWNER, false);
    assert.deepEqual(r, { ok: true, open: false });
    assert.equal(store.flag, 'closed');
    assert.equal(where[WANDERER], borders.BRUMA.cellOrWorldDesc);
    assert.equal(where[CITIZEN], '3c:Skyrim.esm');
    assert.equal(where[OWNER], '3c:Skyrim.esm', 'staff are never held');
    await borders.setBorders(OWNER, true);
    assert.equal(store.flag, 'open');
  });

  it('a moderator cannot change the borders', async () => {
    roles[WANDERER] = 'moderator';
    const r = await borders.setBorders(WANDERER, false);
    assert.equal(r.ok, false);
    assert.equal(store.flag, null);
  });

  it('citizenship granted in game lets the player cross; taken away sends them back', async () => {
    await borders.setBorders(OWNER, false);
    await borders.setCitizen(OWNER, WANDERER, true);
    assert.ok(store.wl.has(20));
    where[WANDERER] = '3c:Skyrim.esm';
    await borders.check();
    assert.equal(where[WANDERER], '3c:Skyrim.esm');
    await borders.setCitizen(OWNER, WANDERER, false);
    assert.equal(store.wl.has(20), false);
    assert.equal(where[WANDERER], borders.BRUMA.cellOrWorldDesc);
  });

  it('the owner gives and takes staff and member roles, and the powers follow at once', async () => {
    let r = await borders.setRole(OWNER, WANDERER, 'moderator');
    assert.deepEqual(r, { ok: true, role: 'moderator' });
    assert.deepEqual(store.staff.get(20), ['moderator', borders.IN_GAME_NOTE]);
    assert.equal(roles[WANDERER], 'moderator');
    assert.ok(store.wl.has(20), 'staff get citizenship');
    r = await borders.setRole(OWNER, CITIZEN, 'tester');
    assert.deepEqual(store.member.get(30), ['tester', borders.IN_GAME_NOTE]);
    r = await borders.setRole(OWNER, WANDERER, 'none');
    assert.equal(store.staff.has(20), false);
    assert.equal(roles[WANDERER], undefined);
  });

  it('with the whitelist on, an applicant stays in Bruma with open borders, but may finish in the Hall of Order', async () => {
    const before = process.env.WHITELIST_REQUIRED;
    try {
      store.member.set(20, ['applicant', 'discord-role']);
      process.env.WHITELIST_REQUIRED = 'true';
      where[WANDERER] = require('./data/tutorial-hall.json').cell;
      assert.equal(await borders.check(), 0);
      where[WANDERER] = '3c:Skyrim.esm';
      assert.equal(await borders.check(), 1);
      assert.equal(where[WANDERER], borders.BRUMA.cellOrWorldDesc);
      process.env.WHITELIST_REQUIRED = 'false';
      where[WANDERER] = '3c:Skyrim.esm';
      assert.equal(await borders.check(), 0, 'whitelist off: nobody is held');
    } finally {
      if (before === undefined) delete process.env.WHITELIST_REQUIRED; else process.env.WHITELIST_REQUIRED = before;
    }
  });

  it('staff give only roles below their own, to players below them; never their own, and only known roles', async () => {
    admin.hasPermission = () => true;
    roles[WANDERER] = 'admin';
    assert.equal((await borders.setRole(WANDERER, CITIZEN, 'councilor')).ok, false);
    assert.equal((await borders.setRole(WANDERER, OWNER, 'none')).ok, false);
    assert.equal((await borders.setRole(WANDERER, CITIZEN, 'admin')).ok, false);
    assert.equal((await borders.setRole(OWNER, OWNER, 'none')).ok, false);
    assert.equal((await borders.setRole(OWNER, CITIZEN, 'king')).ok, false);
    assert.equal(store.staff.size, 0);
  });
});
