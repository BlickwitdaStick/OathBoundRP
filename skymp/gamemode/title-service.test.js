/**
 * title-service.test.js — Run: node --test title-service.test.js
 */

const assert = require('assert');
const { test, beforeEach } = require('node:test');
const titles = require('./title-service');

const ME = { characterId: 1, firstName: 'Ingrid', lastName: 'Stone-Arm' };
const YOU = { characterId: 2, firstName: 'Hald', lastName: 'Varn' };

let stored;
let known;
let levels;
let notes;

const index = {
  advisors: new Map(),
  orgs: new Map([[7, { id: 7, name: 'Whiterun' }]]),
  members: [{ org: 7, characterId: 2, rank: { name: 'Jarl' } }]
};

function setup() {
  stored = new Map();
  known = new Map();
  levels = {};
  notes = [];
  titles._resetForTest();
  titles.configure({
    db: {
      query: async (sql, params) => {
        if (sql.startsWith('SELECT title')) return stored.has(params[0]) ? [{ title: stored.get(params[0]) }] : [{ title: null }];
        if (sql.startsWith('UPDATE characters SET title')) { stored.set(params[1], params[0]); return { affectedRows: 1 }; }
        return [];
      }
    },
    commands: {
      getActiveCharacterData: (actorId) => ({ 10: ME, 20: YOU })[actorId] || null,
      listActiveActorIds: () => [10, 20],
      sendNotification: (actorId, message) => notes.push({ actorId, message })
    },
    identity: {
      UNKNOWN_NAME: 'Stranger',
      getCharacterFullName: (c) => `${c.firstName} ${c.lastName}`,
      getDisplayName: (o, t) => known.get(`${o.characterId}:${t.characterId}`) || 'Stranger'
    },
    holdstone: { getIndex: () => index },
    skillsService: { skillLevel: async (cid, code) => (levels[cid] || {})[code] || 0 },
    now: () => 0,
    logger: { error: () => {}, log: () => {} }
  });
}

// parcel-locks.membershipsOf reads ranks through memberRank; stand in for it here.
const parcelLocks = require('./core/parcel-locks');
const realMemberships = parcelLocks.membershipsOf;
parcelLocks.membershipsOf = (idx, cid) => idx.members ? idx.members.filter(m => m.characterId === cid).map(m => ({ org: idx.orgs.get(m.org), rank: m.rank })) : realMemberships(idx, cid);

beforeEach(setup);

test('options: holdstone ranks and skills at Apprentice or better', async () => {
  levels[2] = { one_handed: 85, hunter: 45, block: 10 };
  const options = await titles.optionsFor(2);
  assert.deepEqual(options.map(o => o.text), ['Jarl of Whiterun', 'Adept Hunter', 'Master Swordsman']);
  assert.deepEqual(options.map(o => o.ref), ['stone:7', 'skill:hunter', 'skill:one_handed']);
});

test('the four ways others see you', async () => {
  assert.equal(titles.labelFor(ME, YOU), 'Stranger', 'no title, not introduced');
  known.set('1:2', 'Hald Varn');
  assert.equal(titles.labelFor(ME, YOU), 'Hald Varn', 'no title, introduced');
  assert.equal((await titles.setTitle(2, 'stone:7')).ok, true);
  assert.equal(titles.labelFor(ME, YOU), '(Jarl of Whiterun) Hald Varn', 'title, introduced');
  known.clear();
  assert.equal(titles.labelFor(ME, YOU), '(Jarl of Whiterun)', 'title, not introduced');
  assert.equal(titles.labelFor(YOU, YOU), 'Hald Varn', 'yourself');
});

test('a title not held cannot be picked, and one lost stops showing', async () => {
  assert.equal((await titles.setTitle(2, 'skill:archery')).ok, false);
  levels[2] = { archery: 60 };
  assert.equal((await titles.setTitle(2, 'skill:archery')).ok, true);
  assert.equal(titles.titleOf(2), 'Expert Archer');
  levels[2] = {};
  await titles.refresh(2);
  assert.equal(titles.titleOf(2), null);
});

test('/title lists, picks by number and clears', async () => {
  const cmd = titles.commandDefs().find(c => c.name === '/title').handler;
  await cmd(20, '');
  assert.match(notes.at(-1).message, /1\) Jarl of Whiterun/);
  await cmd(20, '1');
  assert.equal(stored.get(2), 'stone:7');
  assert.match(notes.at(-1).message, /\(Jarl of Whiterun\)/);
  await cmd(20, 'none');
  assert.equal(stored.get(2), null);
  await cmd(10, '');
  assert.match(notes.at(-1).message, /no titles yet/);
});
