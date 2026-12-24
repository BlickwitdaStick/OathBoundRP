'use strict';

const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('./database');
const transactionService = require('./core/transaction-service');
const { STARTER_KIT, grantStarterKit } = require('./whitelist');

const real = { query: db.query, giveItem: transactionService.giveItem, mp: global.mp };
const ACTOR = 0xff000001;
let created, granted, calls;

beforeEach(() => {
  created = new Date();
  granted = [];
  calls = [];
  db.query = async (sql, params) => (/FROM characters/.test(sql)
    ? [{ created_at: created }]
    : params.filter((k) => granted.includes(k)).map((k) => ({ idempotency_key: k })));
  transactionService.giveItem = async ({ baseId, count, idempotencyKey }) => {
    calls.push(['give', baseId, count]);
    granted.push(idempotencyKey);
    return true;
  };
  global.mp = {
    set: (id, prop, value) => calls.push(['set', prop, value]),
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    callPapyrusFunction: () => {}
  };
});

after(() => {
  db.query = real.query;
  transactionService.giveItem = real.giveItem;
  if (real.mp === undefined) delete global.mp; else global.mp = real.mp;
});

describe('starter kit', () => {
  it('holds an axe, a pickaxe, clothes, boots, 20 bread and 20 ale, and nothing else', () => {
    assert.equal(STARTER_KIT.length, 6);
    const count = (id) => (STARTER_KIT.find((i) => i.baseId === id) || {}).count;
    assert.equal(count(0x2f2f4), 1);
    assert.equal(count(0xe3c16), 1);
    assert.equal(STARTER_KIT.filter((i) => i.equip).length, 2);
    assert.equal(STARTER_KIT.filter((i) => i.count === 20).length, 2);
  });

  it('clears the iron armor of the stock body first, once', async () => {
    await grantStarterKit(ACTOR, 7);
    assert.deepEqual(calls[0], ['set', 'inventory', { entries: [] }]);
    assert.equal(calls.filter((c) => c[0] === 'give').length, 6);
    calls = [];
    await grantStarterKit(ACTOR, 7);
    assert.deepEqual(calls, [], 'a later login takes and gives nothing');
  });

  it('a character that already had part of the kit only gets what is missing', async () => {
    granted = STARTER_KIT.slice(1).map((i) => `starter_kit:7:${i.baseId.toString(16)}`);
    await grantStarterKit(ACTOR, 7);
    assert.deepEqual(calls, [['give', STARTER_KIT[0].baseId, STARTER_KIT[0].count]]);
  });

  it('characters from before the kit keep everything', async () => {
    created = new Date('2026-01-01');
    await grantStarterKit(ACTOR, 7);
    assert.deepEqual(calls, []);
  });
});
