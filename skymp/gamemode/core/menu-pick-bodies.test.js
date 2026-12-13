'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const picks = require('./menu-pick-bodies');

test('keeps the picked body per account', async () => {
  const db = { query: async () => [{ account_id: 3, actor_id: 4278191356 }, { account_id: 5, actor_id: null }] };
  await picks.refresh(db);
  assert.equal(picks.bodyFor(3), 4278191356);
  assert.equal(picks.bodyFor(5), null);
  assert.equal(picks.bodyFor(9), null);
});
