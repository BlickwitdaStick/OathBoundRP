const assert = require('node:assert/strict');
const { test } = require('node:test');
const purge = require('./character-purge');

function fakeDb({ character = { id: 7, actor_id: 0xff000123 }, refs = [] } = {}) {
  const calls = [];
  return {
    calls,
    query: async (sql, params = []) => {
      calls.push([sql.replace(/\s+/g, ' ').trim(), params]);
      if (/FROM characters WHERE id = \? LIMIT 1/.test(sql)) return character && params[0] === character.id ? [character] : [];
      if (/information_schema/.test(sql)) return refs;
      return { affectedRows: 1 };
    }
  };
}

test('a character is deleted after the rows that would block it are unlinked or removed', async () => {
  const db = fakeDb({
    refs: [
      { tableName: 'contracts', columnName: 'creator_character_id', nullable: 'NO' },
      { tableName: 'regional_market_transactions', columnName: 'actor_character_id', nullable: 'YES' },
      { tableName: 'bad;name', columnName: 'x', nullable: 'YES' }
    ]
  });
  const out = await purge.deleteCharacterRow(db, 7);
  assert.deepEqual(out, {
    deleted: true,
    actorId: 0xff000123,
    unlinked: ['contracts.creator_character_id:1', 'regional_market_transactions.actor_character_id:1']
  });
  const writes = db.calls.map(([sql]) => sql).filter((sql) => !/^SELECT/.test(sql));
  assert.deepEqual(writes, [
    'DELETE FROM `contracts` WHERE `creator_character_id` = ?',
    'UPDATE `regional_market_transactions` SET `actor_character_id` = NULL WHERE `actor_character_id` = ?',
    'UPDATE accounts SET next_character_id = NULL, next_character_at = NULL WHERE next_character_id = ?',
    'DELETE FROM characters WHERE id = ?'
  ], 'an unsafe table name from the schema is never put in SQL');
});

test('an unknown character deletes nothing', async () => {
  const db = fakeDb();
  assert.deepEqual(await purge.deleteCharacterRow(db, 99), { deleted: false, actorId: null, unlinked: [] });
  assert.equal(db.calls.length, 1);
});

test('the body is removed from the world, never one a player is in', () => {
  const destroyed = [];
  const mp = { destroyActor: (id) => destroyed.push(id) };
  assert.equal(purge.removeBody(mp, 0xff000123, [0xff000999]), true);
  assert.equal(purge.removeBody(mp, 0xff000999, [0xff000999]), false, 'someone is playing in it');
  assert.equal(purge.removeBody(mp, null, []), false);
  assert.equal(purge.removeBody({ destroyActor: () => { throw new Error('gone'); } }, 5, []), false);
  assert.deepEqual(destroyed, [0xff000123]);
});
