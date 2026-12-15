'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('module');

const FOUNDER = 0xff000001;
const PLAYER = 0xff000002;
const state = { characters: [], roles: { 1: 'owner', 2: 'admin' }, audit: [], notes: [], deleted: [] };

function query(sql, params = []) {
  if (/SELECT role FROM staff_roles/i.test(sql)) return state.roles[params[0]] ? [{ role: state.roles[params[0]] }] : [];
  if (/INSERT INTO audit_logs/i.test(sql)) { state.audit.push(params[0]); return {}; }
  if (/SELECT COUNT\(\*\) AS n FROM characters/i.test(sql)) return [{ n: state.characters.length }];
  if (/^SELECT id FROM characters$/i.test(sql.trim())) return state.characters.map((c) => ({ id: c.id }));
  if (/SELECT id, actor_id FROM characters WHERE id = \?/i.test(sql)) return state.characters.filter((c) => c.id === params[0]);
  if (/information_schema/i.test(sql)) return [];
  if (/DELETE FROM characters WHERE id = \?/i.test(sql)) {
    const before = state.characters.length;
    state.characters = state.characters.filter((c) => c.id !== params[0]);
    state.deleted.push(params[0]);
    return { affectedRows: before - state.characters.length };
  }
  if (/SELECT id FROM accounts/i.test(sql)) return [{ id: 1 }, { id: 2 }];
  return [];
}

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === './database' || request.endsWith('/database')) return { init() {}, query: async (sql, p) => query(sql, p) };
  if (request === './commands' || request.endsWith('/commands')) {
    return {
      sendNotification: (actorId, message) => state.notes.push({ actorId, message }),
      getActiveCharacterData: (actorId) => (actorId === FOUNDER ? { accountId: 1 } : actorId === PLAYER ? { accountId: 2 } : null),
      listActiveActorIds: () => [],
      registerCommand() {},
      unregisterCommand() {}
    };
  }
  return originalLoad.apply(this, arguments);
};
const admin = require('./admin-service');
Module._load = originalLoad;

test('/wipecharacters: Founder only, and only with CONFIRM', async () => {
  await admin.registerStaffRole(FOUNDER, 1);
  await admin.registerStaffRole(PLAYER, 2);
  state.characters = [{ id: 5, actor_id: 0xff000100 }];

  assert.equal((await admin.wipeCharacters(PLAYER, 'CONFIRM')).ok, false, 'Staff / Jarls may not');
  assert.equal((await admin.wipeCharacters(FOUNDER, '')).ok, false, 'needs CONFIRM');
  assert.equal((await admin.wipeCharacters(FOUNDER, 'confirm')).ok, false, 'exactly CONFIRM');
  assert.deepEqual(state.audit, []);
  assert.equal(state.characters.length, 1, 'nothing deleted');

  const out = await admin.wipeCharacters(FOUNDER, 'CONFIRM');
  assert.equal(out.ok, true);
  assert.equal(out.total, 1);
  assert.deepEqual(state.audit, ['staff:wipeCharacters']);
});

test('the wipe deletes every character and every account body, never one in use', async () => {
  state.characters = [{ id: 5, actor_id: 0xff000100 }, { id: 6, actor_id: 0xff000101 }];
  const destroyed = [];
  global.mp = {
    getActorsByProfileId: (p) => (p === 1 ? [0xff000100, 0xff000200] : [0xff000101]),
    destroyActor: (a) => destroyed.push(a)
  };
  try {
    const out = await admin._runWipe();
    assert.deepEqual(out, { deleted: 2, failed: 0, bodies: 3 });
    assert.deepEqual(state.characters, []);
    assert.deepEqual(destroyed, [0xff000100, 0xff000200, 0xff000101]);
  } finally {
    delete global.mp;
  }
});
