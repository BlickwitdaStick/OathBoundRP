'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const roster = require('./character-roster');

/** A db that answers by the first matching pattern and records every call. */
function fakeDb(answers) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      for (const [pattern, answer] of answers) {
        if (pattern.test(sql)) return typeof answer === 'function' ? answer(sql, params) : answer;
      }
      return [];
    }
  };
}

test('names follow /rpname: two parts, letters with \' and -, a real last name', () => {
  assert.deepEqual(roster.parseRpName(['hrolf', 'stone-fist']), { first: 'Hrolf', last: 'Stone-fist' });
  assert.match(roster.parseRpName(['Hrolf']).error, /first and a last name/);
  assert.match(roster.parseRpName(['Hr0lf', 'Stone']).error, /letters/);
  assert.match(roster.parseRpName(['Hrolf', 'unnamed']).error, /real last name/);
});

test('a new character needs a free slot', async () => {
  const db = fakeDb([
    [/FROM staff_roles|FROM account_member_roles/, []],
    [/COUNT\(\*\)/, [{ n: 1 }]]
  ]);
  const made = await roster.createCharacter(db, 7, 'Hrolf', 'Stone');
  assert.match(made.error, /All 1 of your character slots are in use/);
  assert.ok(!db.calls.some((c) => /INSERT INTO characters/.test(c.sql)));
});

test('a new character on a free slot is approved', async () => {
  const db = fakeDb([
    [/FROM staff_roles/, [{ role: 'owner' }]],
    [/FROM account_member_roles/, []],
    [/COUNT\(\*\)/, [{ n: 1 }]],
    [/INSERT INTO characters/, { insertId: 42 }]
  ]);
  const made = await roster.createCharacter(db, 7, ' hrolf ', 'Stone');
  assert.deepEqual(made, { id: 42, first: 'Hrolf', last: 'Stone', used: 2, total: 5 });
  const insert = db.calls.find((c) => /INSERT INTO characters/.test(c.sql));
  assert.match(insert.sql, /'approved'/);
  assert.deepEqual(insert.params, [7, 'Hrolf', 'Stone']);
});

test('only the account\'s own approved character can be picked on the main menu', async () => {
  const db = fakeDb([[/SELECT \* FROM characters WHERE id = \?/, (sql, params) => (params[0] === 3 && params[1] === 7 ? [{ id: 3 }] : [])]]);
  assert.equal(await roster.setMenuPick(db, 7, 3), true);
  assert.equal(await roster.setMenuPick(db, 8, 3), false);
  assert.equal(await roster.setMenuPick(db, 7, 'x'), false);
  const updates = db.calls.filter((c) => /UPDATE accounts SET next_character_id = \?/.test(c.sql));
  assert.deepEqual(updates.map((c) => c.params), [[3, 7]]);
});

test('the main-menu pick is used once, and only while recent', async () => {
  const db = fakeDb([[/SELECT next_character_id FROM accounts/, [{ next_character_id: 3 }]]]);
  assert.equal(await roster.takeMenuPick(db, 7), 3);
  const select = db.calls.find((c) => /SELECT next_character_id/.test(c.sql));
  assert.match(select.sql, new RegExp(`INTERVAL ${roster.MENU_PICK_TTL_MINUTES} MINUTE`));
  assert.ok(db.calls.some((c) => /SET next_character_id = NULL/.test(c.sql) && c.params[0] === 7));

  const none = fakeDb([[/SELECT next_character_id FROM accounts/, []]]);
  assert.equal(await roster.takeMenuPick(none, 7), null);
  assert.ok(none.calls.some((c) => /SET next_character_id = NULL/.test(c.sql)));
});

test('the view lists name, level, place and pending, with the account\'s slots', async () => {
  const db = fakeDb([
    [/FROM staff_roles|FROM account_member_roles/, []],
    [/COUNT\(\*\)/, [{ n: 1 }]],
    [/FROM character_skills/, []]
  ]);
  const view = await roster.buildView(db, 7, [{ id: 3, first_name: 'Merric', last_name: 'Stormvein', status: 'approved' }]);
  assert.equal(view.used, 1);
  assert.equal(view.total, 1);
  assert.equal(view.canCreate, false);
  assert.equal(view.characters[0].name, 'Merric Stormvein');
  assert.equal(view.characters[0].level, 1);
  assert.equal(view.characters[0].pending, false);
  assert.equal(typeof view.characters[0].place, 'string');
});
