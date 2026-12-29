'use strict';

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const service = require('./written-texts-service');
const rules = require('./core/written-texts');

const [ME, YOU] = [0xff000010, 0xff000011];
const [QUILL, INK] = [0x4c3c8, 0x4c3c6];
const [NOTE, BLANK_BOOK] = [rules.BLANKS.letter.local, rules.BLANKS.book.local];
const LETTER = rules.LETTERS.first;
const BOOK = rules.BOOKS.first;
const supplies = () => [{ baseId: NOTE, count: 6 }, { baseId: QUILL, count: 1 }, { baseId: INK, count: 1 }, { baseId: BLANK_BOOK, count: 1 }];
const settle = () => new Promise((r) => setTimeout(r, 20));

async function setup({ dbDown = false, gold = 100, insertFails = false } = {}) {
  const t = { notes: [], modals: [], texts: [], mail: [], gold, now: 1e9, online: new Map([[ME, 1], [YOU, 2]]) };
  const inv = new Map([[ME, { entries: supplies() }], [YOU, { entries: [] }]]);
  const api = {
    getIdFromDesc: (d) => parseInt(d, 16),
    get: (a, k) => (k === 'inventory' ? inv.get(a) : null),
    set: (a, k, v) => { if (k === 'inventory') inv.set(a, v); },
    makeProperty() {}, makeEventSource() {},
    onReadBook: (_a, id) => (id === 0x99 ? false : undefined)
  };
  t.api = api;
  t.has = (a, id) => inv.get(a).entries.reduce((n, e) => n + (e.baseId === id ? e.count : 0), 0);
  const db = {
    query: async (sql, p = []) => {
      if (dbDown) throw new Error('no table');
      if (/^REPLACE INTO written_texts/.test(sql)) { t.texts.push({ blank: p[0], title: p[1], pages: p[2], author_character_id: p[3] }); return {}; }
      if (/^DELETE FROM written_texts/.test(sql)) { t.texts = t.texts.filter((x) => x.blank !== p[0]); return {}; }
      if (/FROM written_texts/.test(sql)) return t.texts;
      if (/^INSERT INTO raven_mail/.test(sql)) { if (insertFails) throw new Error('gone'); t.mail.push({ id: t.mail.length + 1, blank: p[0], to_character_id: p[2], arrives_at: p[3], delivered: 0 }); return {}; }
      if (/COUNT/.test(sql)) return [{ n: t.mail.filter((m) => !m.delivered && m.to_character_id === p[0]).length }];
      if (/^UPDATE raven_mail SET delivered = 1/.test(sql)) { const m = t.mail.find((x) => x.id === p[0] && !x.delivered); if (m) m.delivered = 1; return { affectedRows: m ? 1 : 0 }; }
      if (/^SELECT id, blank/.test(sql)) return t.mail.filter((m) => !m.delivered && m.arrives_at <= p[0]);
      if (/character_known_identities/.test(sql)) return p[1] === 2 ? [{ id: 2 }] : [];
      if (/FROM characters/.test(sql)) return p[0] === 'Mira Test' ? [{ id: 2 }] : [];
      return [];
    }
  };
  await service.initialize({
    mp: () => api, db, now: () => t.now, logger: { log() {}, warn() {}, error() {} },
    commands: { getActiveCharacterData: (a) => (t.online.has(a) ? { characterId: t.online.get(a) } : null), listActiveActorIds: () => [...t.online.keys()], sendNotification: (a, m) => t.notes.push([a, m]) },
    names: { setName() {} }, pushModal: (a, type, data) => t.modals.push([a, type, data]),
    gold: { removeGold: async ({ amount }) => (t.gold >= amount ? ((t.gold -= amount), true) : false), addGold: async ({ amount }) => { t.gold += amount; return true; } }
  });
  t.ui = async (actor, type, data) => { service.handleUiEvent(actor, { type, data }); await settle(); };
  return t;
}

afterEach(() => service.shutdown());

test('a note uses up a blank one; quill and ink stay', async () => {
  const t = await setup();
  await t.ui(ME, 'texts:write', { kind: 'letter', title: 'Hail', pages: ['One\nTwo'] });
  assert.deepEqual([t.has(ME, NOTE), t.has(ME, QUILL), t.has(ME, INK), t.has(ME, LETTER)], [5, 1, 1, 1]);
  const page = t.modals.at(-1);
  assert.equal(page[1], 'texts:page');
  assert.equal(page[2].text, 'One\nTwo');
});

test('nothing is written without materials, words or a title', async () => {
  const t = await setup();
  for (const data of [{ kind: 'letter', title: '', pages: ['a'] }, { kind: 'letter', title: 'a', pages: ['  '] }, { kind: 'letter', title: 'a', pages: ['x'.repeat(1501)] }, { kind: 'constructor', title: 'a', pages: ['a'] }]) await t.ui(ME, 'texts:write', data);
  t.api.set(ME, 'inventory', { entries: supplies().slice(0, 2) });
  await t.ui(ME, 'texts:write', { kind: 'letter', title: 'a', pages: ['a'] });
  assert.equal(t.texts.length, 0);
  assert.match(t.notes.at(-1)[1], /Inkwell/);
  t.api.set(ME, 'inventory', { entries: supplies().slice(1) });
  await t.ui(ME, 'texts:write', { kind: 'letter', title: 'a', pages: ['a'] });
  assert.match(t.notes.at(-1)[1], /Blank Note/);
  assert.equal(t.texts.length, 0);
});

test('a book is copied by hand, a letter is not', async () => {
  const t = await setup();
  await t.ui(ME, 'texts:write', { kind: 'book', title: 'Saga', pages: ['1', '2'] });
  await t.ui(ME, 'texts:copy', { id: BOOK });
  assert.equal(t.has(ME, BOOK), 1, 'no blank book left');
  t.api.set(ME, 'inventory', { entries: [...supplies(), { baseId: BOOK, count: 1 }] });
  await t.ui(ME, 'texts:copy', { id: BOOK });
  assert.equal(t.has(ME, BOOK), 2);
});

test('only the one who carries a text reads or burns it', async () => {
  const t = await setup();
  await t.ui(ME, 'texts:write', { kind: 'letter', title: 'Hail', pages: ['a'] });
  t.modals.length = 0;
  await t.ui(YOU, 'texts:read', { id: LETTER });
  await t.ui(YOU, 'texts:burn', { id: LETTER });
  assert.equal(t.modals.length, 0);
  assert.equal(t.texts.length, 1);
  await t.ui(ME, 'texts:burn', { id: LETTER });
  assert.deepEqual([t.texts.length, t.has(ME, LETTER)], [0, 0]);
});

test('a raven takes the letter at once and brings it later, once', async () => {
  const t = await setup();
  await t.ui(ME, 'texts:write', { kind: 'letter', title: 'Hail', pages: ['a'] });
  await service.tick();
  await t.ui(ME, 'texts:send', { id: LETTER, name: 'Mira Test' });
  assert.deepEqual([t.has(ME, LETTER), t.gold], [0, 100 - service.RAVEN_GOLD]);
  t.online.delete(YOU);
  t.now += service.RAVEN_MS + 1;
  await service.tick();
  t.online.set(YOU, 2);
  await service.tick();
  assert.equal(t.has(YOU, LETTER), 0, 'their inventory may still be loading');
  t.now += service.SETTLE_MS;
  await service.tick();
  await service.tick();
  assert.equal(t.has(YOU, LETTER), 1);
});

test('the letter and the gold come back when the raven cannot leave', async () => {
  const t = await setup({ insertFails: true });
  await t.ui(ME, 'texts:write', { kind: 'letter', title: 'Hail', pages: ['a'] });
  await t.ui(ME, 'texts:send', { id: LETTER, to: 2 });
  assert.deepEqual([t.has(ME, LETTER), t.gold], [1, 100]);
});

test('no raven without gold, to strangers by number, or with a book', async () => {
  const t = await setup({ gold: 1 });
  await t.ui(ME, 'texts:write', { kind: 'letter', title: 'Hail', pages: ['a'] });
  for (const to of [{ to: 2 }, { to: 3 }, { name: 'Nobody' }]) await t.ui(ME, 'texts:send', { id: LETTER, ...to });
  assert.deepEqual([t.has(ME, LETTER), t.mail.length, t.gold], [1, 0, 1]);
});

test('reading from the inventory opens the reader; other books are left alone', async () => {
  const t = await setup();
  await t.ui(ME, 'texts:write', { kind: 'letter', title: 'Hail', pages: ['a'] });
  assert.equal(t.api.onReadBook(ME, LETTER), false);
  assert.equal(t.api.onReadBook(ME, 0x99), false);
  assert.equal(t.api.onReadBook(ME, 0x98), undefined);
  t.modals.length = 0;
  t.api[service.EVENT](ME, { read: LETTER });
  assert.equal(t.modals[0][1], 'texts:page');
});

/** The client part, run against a game that opens and shuts its menus. */
function game({ equipFirst, selected = 0 }) {
  const on = {}; const later = []; const sent = []; const taps = [];
  const open = new Set(['InventoryMenu']);
  const sp = {
    on: (n, f) => { on[n] = f; }, once: (_n, f) => later.push(f),
    Ui: { isMenuOpen: (m) => open.has(m), getInt: () => selected },
    Input: { tapKey: (k) => { taps.push(k); const top = open.has('Book Menu') ? 'Book Menu' : 'InventoryMenu'; open.delete(top); on.menuClose({ name: top }); } }
  };
  new Function('ctx', service.readSnippet([[100, 199]]))({ sp, sendEvent: (e) => sent.push(e) });
  const equip = (id) => on.equip({ actor: { getFormID: () => 0x14 }, baseObj: { getFormID: () => id } });
  const show = () => { open.add('Book Menu'); on.menuOpen({ name: 'Book Menu' }); };
  return {
    sent, taps, open,
    use(id) { if (equipFirst === true) equip(id); show(); if (equipFirst === false) equip(id); for (let i = 0; i < 10 && later.length; i++) later.shift()(); }
  };
}

test('the game shuts its own book and the inventory before the reader opens', () => {
  for (const how of [{ equipFirst: true }, { equipFirst: false }, { equipFirst: null, selected: 150 }]) {
    const g = game(how);
    g.use(150);
    assert.deepEqual(g.sent, [{ read: 150 }], JSON.stringify(how));
    assert.equal(g.open.size, 0);
  }
  const other = game({ equipFirst: true, selected: 50 });
  other.use(50);
  assert.deepEqual([other.sent.length, other.taps.length, other.open.size], [0, 0, 2]);
});

test('without the migration writing is off and says so', async () => {
  const t = await setup({ dbDown: true });
  t.api[service.EVENT](ME, { read: NOTE });
  assert.match(t.notes[0][1], /not possible/);
});

test('using a blank note or book opens it to write in, for the one who carries it', async () => {
  const t = await setup();
  assert.equal(t.api.onReadBook(ME, NOTE), false);
  t.api[service.EVENT](ME, { read: NOTE });
  assert.deepEqual([t.modals[0][1], t.modals[0][2].kind, t.modals[0][2].missing], ['texts:desk', 'letter', []]);
  t.api.set(ME, 'inventory', { entries: [{ baseId: BLANK_BOOK, count: 1 }] });
  t.api[service.EVENT](ME, { read: BLANK_BOOK });
  assert.deepEqual([t.modals[1][2].kind, t.modals[1][2].missing], ['book', ['Quill', 'Inkwell']]);
  t.api[service.EVENT](YOU, { read: NOTE });
  assert.equal(t.modals.length, 2);
});
