'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const slots = require('./character-slots');

/** Stand-in for the three reads the slots make. */
function fakeDb({ staff = null, member = null, used = 0, memberTable = true, staffFails = false } = {}) {
  const queries = [];
  return {
    queries,
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (/FROM staff_roles/.test(sql)) {
        if (staffFails) throw new Error('connection lost');
        return staff ? [{ role: staff }] : [];
      }
      if (/FROM account_member_roles/.test(sql)) {
        if (!memberTable) throw new Error("Table 'skymp_rp.account_member_roles' doesn't exist");
        return member ? [{ role: member }] : [];
      }
      if (/COUNT\(\*\) AS n FROM characters/.test(sql)) return [{ n: used }];
      throw new Error('unexpected query: ' + sql);
    }
  };
}

test('slot limits per role: Founder 5, Councilor 4, Staff 3, Moderator and Tester 2, everyone else 1', () => {
  assert.equal(slots.slotLimitFor({ staffRole: 'owner' }), 5);
  assert.equal(slots.slotLimitFor({ memberRole: 'councilor' }), 4);
  assert.equal(slots.slotLimitFor({ staffRole: 'admin' }), 3);
  assert.equal(slots.slotLimitFor({ staffRole: 'moderator' }), 2);
  assert.equal(slots.slotLimitFor({ memberRole: 'tester' }), 2);
  assert.equal(slots.slotLimitFor({}), 1);
  assert.equal(slots.slotLimitFor(), slots.DEFAULT_SLOTS);
  assert.equal(slots.DEFAULT_SLOTS, 1);
});

test('the largest limit of an account\'s roles wins', () => {
  assert.equal(slots.slotLimitFor({ staffRole: 'admin', memberRole: 'councilor' }), 4, 'a Councilor who is also staff admin');
  assert.equal(slots.slotLimitFor({ staffRole: 'owner', memberRole: 'tester' }), 5);
  assert.equal(slots.slotLimitFor({ staffRole: 'moderator', memberRole: 'tester' }), 2);
});

test('unknown roles give the default', () => {
  assert.equal(slots.slotLimitFor({ staffRole: 'god', memberRole: 'bruma_citizen' }), 1);
  assert.equal(slots.slotLimitFor({ staffRole: 'OWNER' }), 5, 'case does not matter');
});

test('slotsOf counts approved and pending characters against the limit', async () => {
  const db = fakeDb({ staff: 'admin', used: 2 });
  assert.deepEqual(await slots.slotsOf(db, 7), {
    used: 2, total: 3, free: 1, roles: { staffRole: 'admin', memberRole: null }
  });
  const count = db.queries.find((q) => /COUNT/.test(q.sql));
  assert.match(count.sql, /status IN \(\?, \?\)/);
  assert.deepEqual(count.params, [7, 'approved', 'pending'], 'retired and rejected characters free their slot');
});

test('a full account has no free slot, and more characters than slots never go negative', async () => {
  assert.equal((await slots.slotsOf(fakeDb({ used: 1 }), 7)).free, 0);
  assert.equal((await slots.slotsOf(fakeDb({ member: 'tester', used: 5 }), 7)).free, 0);
});

test('a member role outside the known ones is ignored', async () => {
  const roles = await slots.loadAccountRoles(fakeDb({ member: 'admin' }), 7);
  assert.deepEqual(roles, { staffRole: null, memberRole: null });
});

test('before migration v44 (no account_member_roles) or a failed read, the account keeps what it can read', async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.equal((await slots.slotsOf(fakeDb({ staff: 'owner', memberTable: false }), 7)).total, 5);
    assert.equal((await slots.slotsOf(fakeDb({ staffFails: true, member: 'tester' }), 7)).total, 2);
  } finally {
    console.error = quiet;
  }
});

test('staff ranks: Founder 5, Councilor and Senior Staff 4, Staff 3, Moderator and Advisor 2', () => {
  const of = (staffRole) => slots.slotLimitFor({ staffRole });
  assert.deepEqual(['owner', 'councilor', 'senior', 'admin', 'moderator', 'advisor'].map(of), [5, 4, 4, 3, 2, 2]);
  assert.equal(slots.slotLimitFor({ memberRole: 'councilor' }), 4, 'an old councilor member row still counts until migration v62');
});
