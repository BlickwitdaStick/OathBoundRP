'use strict';
const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');
const unfinished = require('./unfinished-characters');

const LOOK = { raceId: 0x13746, name: 'Hrolf' };
const BODY = 0xff000100;
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

/** Two accounts in memory and the bodies of their characters. */
function world(characters = []) {
  const t = { now: 1e6, characters: [], accounts: { 1: {}, 2: {} }, bodies: new Map(), destroyed: [], notes: [], timers: [], fail: null, onQuery: null };
  t.add = (c, body = {}) => {
    t.characters.push({ account_id: 1, first_name: 'Hrolf', last_name: '', status: 'approved', look_state: 0, tutorial_done: 0, biography: null, ...c });
    if (c.actor_id) t.bodies.set(c.actor_id, { look: null, online: true, ...body });
  };
  characters.forEach((c) => t.add(c));
  t.char = (id) => t.characters.find((c) => c.id === id);
  const db = {
    query: async (sql, p = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (t.fail && t.fail.test(s)) throw new Error('database away');
      if (t.onQuery) t.onQuery(s);
      const c = t.char(p[p.length - 1]);
      if (s.startsWith('SELECT look_state FROM')) return c ? [{ look_state: c.look_state }] : [];
      if (s.startsWith('SELECT id FROM characters WHERE actor_id')) return t.characters.filter((x) => x.actor_id === p[0]).map((x) => ({ id: x.id }));
      if (s.startsWith('SELECT id, actor_id, look_state FROM')) return t.characters.filter((x) => [1, 3].includes(x.look_state)).map((x) => ({ ...x }));
      if (s.startsWith('UPDATE characters SET look_state = 1')) { if (c && c.look_state === 0) c.look_state = 1; return {}; }
      if (s.startsWith('UPDATE characters SET look_state = 2')) { if (c && c.look_state < 2) c.look_state = 2; return {}; }
      if (s.startsWith('UPDATE characters SET look_state = 3')) {
        if (!c || c.look_state !== 1 || c.status !== 'approved' || c.tutorial_done || c.biography) return { affectedRows: 0 };
        c.look_state = 3; c.status = 'retired';
        return { affectedRows: 1 };
      }
      if (s.startsWith('SELECT account_id, first_name')) return c ? [{ ...c }] : [];
      if (s.startsWith('UPDATE accounts SET login_notice = NULL')) { t.accounts[p[0]].notice = null; return {}; }
      if (s.startsWith('UPDATE accounts SET login_notice = ?')) { t.accounts[p[1]].notice = p[0]; return {}; }
      if (s.startsWith('SELECT a.id, a.login_notice')) {
        const own = t.characters.find((x) => x.actor_id === p[0]);
        const notice = own && t.accounts[own.account_id].notice;
        return notice ? [{ id: own.account_id, login_notice: notice, look_state: own.look_state }] : [];
      }
      if (s.startsWith('SELECT c.id, c.first_name')) return t.characters.filter((x) => x.actor_id && x.status === 'approved');
      if (s.startsWith('SELECT id, actor_id FROM characters WHERE id')) return c ? [{ id: c.id, actor_id: c.actor_id }] : [];
      if (s.includes('information_schema')) return [];
      if (s.startsWith('UPDATE accounts SET next_character_id = NULL')) return {};
      if (s.startsWith('DELETE FROM characters')) { t.characters = t.characters.filter((x) => x.id !== p[0]); return { affectedRows: 1 }; }
      throw new Error('unexpected query: ' + s);
    }
  };
  t.mp = {
    get: (a, key) => {
      const b = t.bodies.get(a);
      if (!b) throw new Error(`Form with id ${a.toString(16)} doesn't exist`);
      return key === 'isOnline' ? b.online : b.look;
    },
    destroyActor: (a) => { t.destroyed.push(a); t.bodies.delete(a); }
  };
  unfinished._reset();
  unfinished._setDeps({
    db, mp: () => t.mp, now: () => t.now, forgetOnline() {},
    notify: (a, text) => t.notes.push([a, text]),
    setTimeout: (fn) => { t.timers.push(fn); return {}; },
    logger: { log() {}, error() {} }
  });
  t.leave = (a = BODY) => { t.bodies.get(a).online = false; };
  /** The player's absence is seen, then its time runs out. */
  t.pass = async (ms = unfinished.GRACE_MS) => { await unfinished.tick(); t.now += ms; await unfinished.tick(); };
  /** A server restart: memory is gone, database and bodies stay. */
  t.restart = () => { unfinished._reset(); for (const b of t.bodies.values()) b.online = false; };
  t.accept = async (a = BODY) => { t.bodies.get(a).look = LOOK; await unfinished.onLookAccepted(a); };
  t.runTimers = async () => { for (const fn of t.timers.splice(0)) await fn(); };
  return t;
}

let t;
beforeEach(async () => {
  t = world([{ id: 1, actor_id: BODY }]);
  t.add({ id: 2, look_state: 2, actor_id: 0xff000200 }, { look: LOOK, online: false });
  t.add({ id: 3, account_id: 2, look_state: 2, actor_id: 0xff000300 }, { look: LOOK, online: false });
});

test('a player gone in the first race menu loses that character only, body included', async () => {
  assert.equal(await unfinished.begin(1, BODY), true);
  assert.equal(t.char(1).look_state, 1, 'stored in the database');
  await t.pass();
  assert.ok(t.char(1), 'still in the race menu, however long it takes');
  t.leave();
  await t.pass();
  assert.deepEqual(t.characters.map((c) => c.id), [2, 3]);
  assert.deepEqual(t.destroyed, [BODY]);
  assert.match(t.accounts[1].notice, /^Hrolf was removed/);
  assert.equal(t.accounts[2].notice, undefined);
});

test('a finished race menu is stored at once, and the character stays', async () => {
  await unfinished.begin(1, BODY);
  await t.accept();
  assert.equal(t.char(1).look_state, 2);
  t.leave();
  await t.pass();
  assert.ok(t.char(1));
});

test('finished a moment before the disconnect, with the event missed: the look on the body counts', async () => {
  await unfinished.begin(1, BODY);
  t.bodies.get(BODY).look = LOOK;
  t.leave();
  await t.pass();
  assert.equal(t.char(1).look_state, 2);
});

test('finished while the database is away: never removed, stored when it is back', async () => {
  await unfinished.begin(1, BODY);
  t.fail = /look_state = 2/;
  await t.accept();
  t.leave();
  t.bodies.get(BODY).look = null;
  await t.pass();
  assert.ok(t.char(1));
  t.fail = null;
  await unfinished.tick();
  assert.equal(t.char(1).look_state, 2);
});

test('/racemenu on a finished character, old ones included, never puts it at risk', async () => {
  t.bodies.get(0xff000200).online = true;
  assert.equal(await unfinished.beginOnBody(0xff000200), false);
  t.leave(0xff000200);
  await t.pass();
  assert.equal(t.char(2).look_state, 2);
  t.bodies.get(0xff000200).look = null;
  assert.equal(await unfinished.begin(2, 0xff000200), false, 'not even one without a look');
  await t.pass();
  assert.ok(t.char(2));
});

test('a quick reconnect goes on with the same character, and leaving later counts from the start', async () => {
  await unfinished.begin(1, BODY);
  t.leave();
  await t.pass(unfinished.GRACE_MS - 1);
  t.bodies.get(BODY).online = true;
  await unfinished.begin(1, BODY);
  await t.pass();
  assert.ok(t.char(1));
  t.leave();
  await t.pass(unfinished.GRACE_MS - 1);
  assert.ok(t.char(1), 'a new count');
});

test('entering the world as the character holds off its removal, and waits out one that started', async () => {
  await unfinished.begin(1, BODY);
  t.leave();
  await unfinished.tick();
  t.now += unfinished.GRACE_MS;
  await unfinished.entering(1);
  await unfinished.tick();
  assert.ok(t.char(1), 'its player is on the way in');

  t.now += unfinished.GRACE_MS;
  const removing = unfinished.tick();
  await unfinished.entering(1);
  assert.equal(t.char(1), undefined, 'gone before the caller looks it up');
  await removing;
});

test('switching to another character leaves the unfinished one behind: removed, the other untouched', async () => {
  await unfinished.begin(1, BODY);
  t.leave();
  t.bodies.get(0xff000200).online = true;
  await t.pass();
  assert.deepEqual(t.characters.map((c) => c.id), [2, 3]);
});

test('a server restart in the race menu: unfinished is removed, finished stays', async () => {
  t.add({ id: 4, look_state: 0, actor_id: 0xff000400 });
  await unfinished.begin(1, BODY);
  await unfinished.begin(4, 0xff000400);
  t.bodies.get(0xff000400).look = LOOK;
  t.restart();
  await t.pass();
  assert.deepEqual(t.characters.map((c) => c.id), [2, 3, 4]);
  assert.equal(t.char(4).look_state, 2);
});

test('a player who comes back right after the restart keeps the character', async () => {
  await unfinished.begin(1, BODY);
  t.restart();
  await unfinished.tick();
  t.bodies.get(BODY).online = true;
  await t.pass();
  assert.ok(t.char(1));
});

test('a removal cut short by an error or a restart is completed', async () => {
  await unfinished.begin(1, BODY);
  t.leave();
  t.fail = /^DELETE/;
  await t.pass();
  assert.equal(t.char(1).look_state, 3);
  assert.equal(t.char(1).status, 'retired', 'its slot is free and it cannot be picked');
  t.restart();
  t.fail = null;
  await unfinished.tick();
  assert.equal(t.char(1), undefined);
});

test('a written sheet, or a character already out of the Hall of Order, is kept', async () => {
  t.char(1).biography = 'Born in Dawnstar.';
  t.add({ id: 4, tutorial_done: 1, actor_id: 0xff000400 });
  await unfinished.begin(1, BODY);
  await unfinished.begin(4, 0xff000400);
  t.leave();
  t.leave(0xff000400);
  await t.pass();
  assert.deepEqual(t.characters.map((c) => c.id), [1, 2, 3, 4]);
});

test('a body whose look or player cannot be read is left alone', async () => {
  await unfinished.begin(1, BODY);
  t.mp.get = () => { throw new Error('busy'); };
  await t.pass();
  assert.ok(t.char(1));
});

test('a body left by a deleted character: its old look does not count as finished', async () => {
  t.bodies.get(BODY).look = { raceId: 1 };
  await unfinished.beginOnBody(BODY);
  await unfinished.tick();
  assert.equal(t.char(1).look_state, 1);
  await unfinished.onLookAccepted(BODY);
  assert.equal(t.char(1).look_state, 2, 'accepting the same look does');
});

test('without migration v74 nothing is tracked or removed', async () => {
  t.fail = /look_state/;
  assert.equal(await unfinished.begin(1, BODY), false);
  t.leave();
  await t.pass();
  assert.equal(t.characters.length, 3);
});

test('the message is shown once, after the race menu of the next character', async () => {
  t.accounts[1].notice = 'Old one was removed.';
  await unfinished.begin(1, BODY);
  unfinished.showNotice(BODY);
  await t.runTimers();
  assert.deepEqual(t.notes, [], 'not under the race menu');
  await t.accept();
  await t.runTimers();
  assert.deepEqual(t.notes, [[BODY, 'Old one was removed.']]);
  unfinished.showNotice(BODY);
  await t.runTimers();
  assert.equal(t.notes.length, 1);
});

test('the listing has the characters without a look and changes nothing', async () => {
  t.bodies.get(0xff000200).look = null;
  const before = JSON.stringify(t.characters);
  assert.deepEqual((await unfinished.listWithoutLook()).map((c) => c.id), [1, 2]);
  assert.equal(JSON.stringify(t.characters), before);
});

test('the server event finishes the character only when the server accepted the look', async () => {
  await unfinished.begin(1, BODY);
  unfinished.start();
  try {
    assert.equal(t.mp.onUpdateAppearanceAttempt(BODY, LOOK, false), true);
    await flush();
    assert.equal(t.char(1).look_state, 1);
    assert.equal(t.mp.onUpdateAppearanceAttempt(BODY, LOOK, true), true);
    await flush();
    assert.equal(t.char(1).look_state, 2);
  } finally {
    unfinished.stop();
  }
});
