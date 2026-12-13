'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const filter = require('./stale-actor-filter');

function server(live, listed) {
  return {
    getActorsByProfileId: (p) => listed[p] || [],
    get: (id) => { if (!live.has(id)) throw new Error(`Form with id 0x${id.toString(16)} doesn't exist`); return false; }
  };
}

test('a deleted body is left out, so login spawn gets a live one or a new one', () => {
  const api = server(new Set([0xff000300]), { 7: [0xff000222, 0xff000300], 8: [0xff000223], 0: [0x1234] });
  const logs = [];
  assert.equal(filter.install(api, { log: (m) => logs.push(m) }), true);
  assert.deepEqual(api.getActorsByProfileId(7), [0xff000300]);
  assert.deepEqual(api.getActorsByProfileId(8), [], 'no live body: the server makes a new one');
  assert.deepEqual(api.getActorsByProfileId(0), [0x1234], 'NPC list untouched');
  api.getActorsByProfileId(7);
  assert.equal(logs.filter((m) => /no longer exists/.test(m)).length, 2, 'each stale body reported once');
});

test('installing twice (gamemode reload) wraps the original once', () => {
  const api = server(new Set(), { 1: [0xff000222] });
  filter.install(api, { log() {} });
  filter.install(api, { log() {} });
  assert.deepEqual(api.getActorsByProfileId(1), []);
  assert.deepEqual(api.__obGetActorsByProfileId(1), [0xff000222]);
});

test('a deleted body is looked up once', () => {
  let lookups = 0;
  const api = { getActorsByProfileId: () => [0xff000999], get: () => { lookups++; throw new Error("Form with id 0xff000999 doesn't exist"); } };
  filter.install(api, { log() {} });
  api.getActorsByProfileId(4); api.getActorsByProfileId(4); api.getActorsByProfileId(4);
  assert.equal(lookups, 1);
});

test('another read error does not count as deleted', () => {
  const api = { getActorsByProfileId: () => [5], get: () => { throw new Error('busy'); } };
  filter.install(api, { log() {} });
  assert.deepEqual(api.getActorsByProfileId(1), [5]);
});

test('the preferred body is listed first', () => {
  const api = { getActorsByProfileId: () => [0xff000001, 0xff000002, 0xff000003], get: () => false };
  filter.install(api, { log() {} });
  filter.setPreferred((p) => (p === 3 ? 0xff000003 : null));
  assert.deepEqual(api.getActorsByProfileId(3), [0xff000003, 0xff000001, 0xff000002]);
  assert.deepEqual(api.getActorsByProfileId(4), [0xff000001, 0xff000002, 0xff000003]);
  filter.setPreferred(null);
});

test('with no pick, an enabled body is listed before disabled ones', () => {
  const disabled = { 0xff000001: true, 0xff000002: false, 0xff000003: true };
  const api = { getActorsByProfileId: () => [0xff000001, 0xff000002, 0xff000003], get: (id) => disabled[id] };
  filter.install(api, { log() {} });
  filter.setPreferred(null);
  assert.deepEqual(api.getActorsByProfileId(5), [0xff000002, 0xff000001, 0xff000003]);
  filter.setPreferred(() => 0xff000003);
  assert.deepEqual(api.getActorsByProfileId(5), [0xff000003, 0xff000002, 0xff000001]);
  filter.setPreferred(null);
});

test('a deleted body id given to a new body is listed again once the answer expires', () => {
  let gone = true;
  const api = { getActorsByProfileId: () => [0xff000737], get: () => { if (gone) throw new Error("Form with id 0xff000737 doesn't exist"); return false; } };
  filter.install(api, { log() {} });
  assert.deepEqual(api.getActorsByProfileId(9), []);
  gone = false;
  const realNow = Date.now;
  Date.now = () => realNow() + 31000;
  try { assert.deepEqual(api.getActorsByProfileId(9), [0xff000737]); } finally { Date.now = realNow; }
});
