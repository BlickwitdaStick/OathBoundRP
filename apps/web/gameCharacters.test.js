'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');
const { createGameCharactersRouter } = require('./gameCharacters');

const SESSION = 'a'.repeat(48);
const hashTicket = (t) => crypto.createHash('sha256').update(t).digest('hex');

const state = { calls: [], characters: [], pick: null };

async function db(sql, params = []) {
  const s = sql.replace(/\s+/g, ' ').trim();
  state.calls.push({ sql: s, params });
  if (s.startsWith('SELECT account_id FROM game_sessions')) return params[0] === hashTicket(SESSION) ? [{ account_id: 42 }] : [];
  if (s.startsWith('SELECT role FROM')) return [];
  if (s.startsWith('SELECT COUNT(*) AS n FROM characters')) return [{ n: state.characters.length }];
  if (s.startsWith('SELECT * FROM characters WHERE account_id = ?')) return state.characters.filter((c) => c.account_id === params[0]);
  if (s.startsWith('SELECT character_id, skill_code')) return [];
  if (s.startsWith('SELECT * FROM characters WHERE id = ?')) {
    return state.characters.filter((c) => c.id === params[0] && c.account_id === params[1] && c.status === 'approved');
  }
  if (s.startsWith('INSERT INTO characters')) {
    const id = 100 + state.characters.length;
    state.characters.push({ id, account_id: params[0], first_name: params[1], last_name: params[2], status: 'approved' });
    return { insertId: id };
  }
  if (s.startsWith('UPDATE accounts SET next_character_id = ?')) { state.pick = params; return {}; }
  throw new Error('unexpected query: ' + s);
}

let server;
let base;

before(async () => {
  const app = express();
  app.use('/api/game', createGameCharactersRouter({ db, hashTicket, logger: { log() {}, error() {} } }));
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((r) => server.close(r)));

beforeEach(() => {
  state.calls.length = 0;
  state.characters = [{ id: 7, account_id: 42, first_name: 'Merric', last_name: 'Stormvein', status: 'approved', cell_id: '133c6:Skyrim.esm' }];
  state.pick = null;
});

/** As the in-game page sends it: text/plain, no cookies, Origin "null". */
async function post(path, body) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Origin: 'null' },
    body: JSON.stringify(body)
  });
  return { status: res.status, cors: res.headers.get('access-control-allow-origin'), data: await res.json() };
}

test('the game session lists the account\'s characters, to the file:// page', async () => {
  const res = await post('/api/game/characters', { session: SESSION });
  assert.equal(res.status, 200);
  assert.equal(res.cors, '*');
  assert.equal(res.data.total, 1);
  assert.equal(res.data.canCreate, false);
  assert.equal(res.data.characters[0].name, 'Merric Stormvein');
});

test('an unknown or missing session is refused', async () => {
  assert.equal((await post('/api/game/characters', { session: 'b'.repeat(48) })).status, 401);
  assert.equal((await post('/api/game/characters', {})).status, 401);
});

test('picking records the character for the next Connect', async () => {
  const res = await post('/api/game/characters/pick', { session: SESSION, characterId: 7 });
  assert.equal(res.status, 200);
  assert.deepEqual(state.pick, [7, 42]);
});

test('someone else\'s character cannot be picked', async () => {
  state.characters.push({ id: 8, account_id: 43, first_name: 'Other', last_name: 'One', status: 'approved' });
  const res = await post('/api/game/characters/pick', { session: SESSION, characterId: 8 });
  assert.equal(res.status, 400);
  assert.equal(state.pick, null);
});

test('a new character on a full account is refused; on a free slot it is made and picked', async () => {
  const full = await post('/api/game/characters/create', { session: SESSION, firstName: 'Hrolf', lastName: 'Stone' });
  assert.equal(full.status, 400);
  assert.match(full.data.error, /slots are in use/);

  state.characters = [];
  const made = await post('/api/game/characters/create', { session: SESSION, firstName: 'hrolf', lastName: 'Stone' });
  assert.equal(made.status, 200);
  assert.equal(made.data.characterId, 100);
  assert.equal(state.characters[0].first_name, 'Hrolf');
  assert.deepEqual(state.pick, [100, 42]);
});

test('the preflight is answered for any origin', async () => {
  const res = await fetch(base + '/api/game/characters', { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});
