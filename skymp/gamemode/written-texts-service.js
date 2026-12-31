/**
 * written-texts-service.js — notes and books players write, and ravens.
 *
 * Blank notes and books are made at the carpentry bench. Using one from the
 * inventory opens it to write in; the text then becomes a record of its own in
 * Oathbound_Misc.esp (core/written-texts.js), so it is an item like any other:
 * it can be given, sold, stolen or left on a table. Using a written one closes
 * the game's own (empty) book and opens the reader, where a note can be sent
 * by raven or burned and a book copied. In the code a note is a letter.
 *
 * A raven takes the letter from the sender now and brings it RAVEN_MS later,
 * or when the receiver is next in the world.
 */
'use strict';

const rules = require('./core/written-texts');
const { pay } = require('./core/spell-tomes');

const MODULE_ID = 'written-texts';
const EVENT = '_obReading';
/** Every title so far, sent once at login; and the ones since then. */
const PROPERTY = 'obWrittenTitles';
const PROPERTY_NEW = 'obWrittenTitlesNew';
const TICK_MS = 5000;
const RAVEN_MS = 5 * 60 * 1000;
const RAVEN_GOLD = 5;
/** Just logged in: their inventory may still be on its way. */
const SETTLE_MS = 20000;
/** The client says when its menus are shut; without word the reader opens after this. */
const READ_WAIT_MS = 2500;
/** At most this many letters on their way to one person. */
const MAX_WAITING = 20;

const TITLES_SNIPPET = `
  var wtV = ctx.value;
  if (!wtV || !wtV.list || !ctx.sp || !ctx.sp.Game) return;
  var wtS = ctx.state.obWritten = ctx.state.obWritten || {};
  var wtK = wtS[wtV.kind];
  if (!wtK || wtK.key !== wtV.key) wtK = wtS[wtV.kind] = { key: wtV.key, next: 0 };
  for (var wtI = 0; wtI < 40 && wtK.next < wtV.list.length; wtI++) {
    var wtT = wtV.list[wtK.next++];
    try { var wtF = ctx.sp.Game.getFormEx(wtT[0]); if (wtF) wtF.setName(wtT[1]); } catch (e) {}
  }
`;

/** ranges: [[first, last], …] as full form ids. */
const readSnippet = (ranges) => `
  var ranges = ${JSON.stringify(ranges)};
  var st = { want: 0, at: 0, id: 0, until: 0 };
  var isOurs = function (id) {
    for (var i = 0; i < ranges.length; i++) if (id >= ranges[i][0] && id <= ranges[i][1]) return true;
    return false;
  };
  var openMenu = function () {
    try {
      if (ctx.sp.Ui.isMenuOpen('Book Menu')) return 'book';
      if (ctx.sp.Ui.isMenuOpen('InventoryMenu')) return 'inventory';
    } catch (e) {}
    return '';
  };
  var step = function () {
    if (!st.id) return;
    if (openMenu() && Date.now() < st.until) { try { ctx.sp.Input.tapKey(1); } catch (e) {} return; }
    var id = st.id;
    st.id = 0;
    ctx.sendEvent({ read: id });
  };
  var read = function (id) { st.want = 0; st.id = id; st.until = Date.now() + 2000; ctx.sp.once('update', step); };
  var bookOpen = function () { try { return ctx.sp.Ui.isMenuOpen('Book Menu'); } catch (e) { return false; } };
  ctx.sp.on('equip', function (e) {
    try {
      if (!e.actor || !e.baseObj || e.actor.getFormID() !== 0x14) return;
      var id = e.baseObj.getFormID() >>> 0;
      if (!isOurs(id) || st.id) return;
      if (bookOpen()) read(id); else { st.want = id; st.at = Date.now(); }
    } catch (err) {}
  });
  ctx.sp.on('menuOpen', function (e) {
    if (!e || e.name !== 'Book Menu' || st.id) return;
    if (st.want && Date.now() - st.at < 1500) { read(st.want); return; }
    try {
      var id = ctx.sp.Ui.getInt('InventoryMenu', '_root.Menu_mc.inventoryLists.itemList.selectedEntry.formId') >>> 0;
      if (ctx.sp.Ui.isMenuOpen('InventoryMenu') && isOurs(id)) read(id);
    } catch (err) {}
  });
  ctx.sp.on('menuClose', function (e) {
    if (st.id && e && (e.name === 'Book Menu' || e.name === 'InventoryMenu')) ctx.sp.once('update', step);
  });
`;

let _deps = null;
let _timer = null;
let _ready = false;
let _keys = 0;
let _previousRead = null;
/** full id -> { local, kind, title, pages, author } */
const _texts = new Map();
/** actorId -> { characterId, since, added } */
const _seen = new Map();
const _busy = new Set();
/** actorId -> timer of a reader that opens by itself */
const _opening = new Map();
/** Blank records promised to a text that is being saved. */
const _taken = new Set();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: require('./database'),
    commands: require('./commands'),
    names: require('./core/form-names'),
    pushModal: (...a) => require('./core/browser-modal').pushModal(...a),
    gold: require('./core/transaction-service'),
    now: Date.now,
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

const say = (actorId, message) => { try { deps().commands.sendNotification(actorId, message); } catch { /* the player left */ } };
const push = (actorId, type, data) => { try { deps().pushModal(actorId, type, data); } catch { /* the player left */ } };
const idOf = (local) => deps().mp().getIdFromDesc(`${local.toString(16)}:${rules.PLUGIN}`) >>> 0;
const nameOf = (t) => (t.kind === 'letter' ? `Note: ${t.title}` : t.title);
const noun = (kind) => (kind === 'letter' ? 'note' : 'book');
const blankId = (kind) => idOf(rules.BLANKS[kind].local);
const blankKind = (id) => Object.keys(rules.BLANKS).find((k) => blankId(k) === id) || null;
const characterOf = (actorId) => { const c = deps().commands.getActiveCharacterData(actorId); return c && c.characterId ? c : null; };
const inventoryOf = (actorId) => { const inv = deps().mp().get(actorId, 'inventory'); return inv && Array.isArray(inv.entries) ? inv : { entries: [] }; };
const setEntries = (actorId, entries) => { const api = deps().mp(); api.set(actorId, 'inventory', { ...inventoryOf(actorId), entries }); };

function focus(actorId, on) {
  const api = deps().mp();
  try {
    if (on) api.set(actorId, 'browserVisible', true);
    api.set(actorId, 'browserFocused', Boolean(on));
  } catch { /* the player left */ }
}

/** One thing at a time for each player. */
async function once(actorId, what, fn) {
  if (_busy.has(actorId)) return;
  _busy.add(actorId);
  try { await fn(); } catch (err) {
    deps().logger.error(`[written-texts] ${what} failed:`, err.message);
    say(actorId, 'That did not work. Try again.');
  } finally { _busy.delete(actorId); }
}

// ── Titles ──────────────────────────────────────────────────────────────────

function send(actorId, property, kind, ids) {
  try {
    deps().mp().set(actorId, property, { kind, key: `${Date.now()}.${++_keys}`, list: ids.filter((id) => _texts.has(id)).map((id) => [id, nameOf(_texts.get(id))]) });
  } catch { /* the player left */ }
}

function keep(id, text) {
  _texts.set(id, text);
  deps().names.setName(id, () => (_texts.has(id) ? nameOf(_texts.get(id)) : null));
}

// ── The blank page and the reader ───────────────────────────────────────────

/** Opens a blank note or book they carry to write in. */
function openBlank(actorId, kind) {
  if (!characterOf(actorId)) return;
  if (!_ready) { say(actorId, 'Writing is not possible right now.'); return; }
  const { entries } = inventoryOf(actorId);
  if (!rules.carries(entries, blankId(kind))) return;
  const k = rules.KINDS[kind];
  push(actorId, 'texts:desk', { kind, title: k.title, pages: k.pages, page: k.page, tools: k.tools.map((t) => t.name), missing: rules.missing(entries, kind) });
}

/** The text, when they carry it. */
function held(actorId, id) {
  const text = characterOf(actorId) && _texts.get(Number(id) >>> 0);
  return text && rules.carries(inventoryOf(actorId).entries, Number(id) >>> 0) ? text : null;
}

function openPage(actorId, id, page = 0) {
  const text = held(actorId, id);
  if (!text) return;
  const n = Math.max(0, Math.min(text.pages.length - 1, Math.floor(Number(page)) || 0));
  push(actorId, 'texts:page', {
    id: Number(id) >>> 0, kind: text.kind, title: text.title, page: n, pages: text.pages.length, text: text.pages[n],
    raven: { gold: RAVEN_GOLD, minutes: Math.round(RAVEN_MS / 60000) }, copy: rules.BLANKS.book.name
  });
}

/** What using an item of ours opens. */
function openItem(actorId, id) {
  const kind = blankKind(Number(id) >>> 0);
  if (kind) openBlank(actorId, kind); else openPage(actorId, id);
}

/** One of ours: a blank, or something a player wrote. */
const isWritten = (id) => _ready && (_texts.has(id) || Boolean(blankKind(id)));

function stopOpening(actorId) {
  clearTimeout(_opening.get(actorId));
  _opening.delete(actorId);
}

/** mp.onReadBook: they used one of ours. The client shuts its menus first (_obReading). */
function handleRead(actorId, baseId) {
  const id = Number(baseId) >>> 0;
  if (!_texts.has(id) && !blankKind(id)) return undefined;
  stopOpening(actorId);
  const timer = setTimeout(() => { _opening.delete(actorId); openItem(actorId, id); }, READ_WAIT_MS);
  if (timer.unref) timer.unref();
  _opening.set(actorId, timer);
  return false;
}

// ── Writing ─────────────────────────────────────────────────────────────────

/** What writing one more takes: the blank and the tools. */
const lacking = (entries, kind) => [...(rules.carries(entries, blankId(kind)) ? [] : [rules.BLANKS[kind].name]), ...rules.missing(entries, kind)];
const payBlank = (entries, kind) => (lacking(entries, kind).length ? null : pay(entries, [{ id: blankId(kind), count: 1 }]));

async function write(actorId, data) {
  const d = deps();
  const c = characterOf(actorId);
  if (!c || !_ready) return;
  const kind = data && data.kind;
  const text = rules.check(kind, data && data.title, data && data.pages);
  if (text.error) { say(actorId, text.error); return; }
  const lack = lacking(inventoryOf(actorId).entries, kind);
  if (lack.length) { say(actorId, `You still need: ${lack.join(', ')}.`); return; }
  const { range } = rules.KINDS[kind];
  let local = 0;
  let id = 0;
  for (let l = range.first; l < range.first + range.count && !local; l++) {
    const full = idOf(l);
    if (!_texts.has(full) && !_taken.has(full)) { local = l; id = full; }
  }
  if (!local) {
    d.logger.error(`[written-texts] every ${kind} record is used.`);
    say(actorId, 'There is no parchment left in Skyrim. Tell the staff.');
    return;
  }
  _taken.add(id);
  try {
    await d.db.query('REPLACE INTO written_texts (blank, title, pages, author_character_id) VALUES (?, ?, ?, ?)', [local, text.title, JSON.stringify(text.pages), c.characterId]);
    // The inventory may have changed meanwhile; nothing else runs from here to the write.
    const now = characterOf(actorId);
    const entries = inventoryOf(actorId).entries;
    const paid = now && now.characterId === c.characterId ? payBlank(entries, kind) : null;
    if (!paid) {
      await d.db.query('DELETE FROM written_texts WHERE blank = ?', [local]);
      say(actorId, `You no longer have the blank ${noun(kind)}, quill and ink.`);
      return;
    }
    keep(id, { local, kind, title: text.title, pages: text.pages, author: c.characterId });
    for (const [a, s] of _seen) { s.added.push(id); send(a, PROPERTY_NEW, 'new', s.added); }
    setEntries(actorId, rules.add(paid, id));
    d.logger.log(`[written-texts] character ${c.characterId} wrote ${kind} ${local.toString(16)} "${text.title}"`);
    say(actorId, `You write the ${noun(kind)}.`);
    push(actorId, 'texts:done', {});
    openPage(actorId, id);
  } finally { _taken.delete(id); }
}

/** Another copy of a book, written by hand. */
async function copy(actorId, id) {
  const text = held(actorId, id);
  if (!text || text.kind !== 'book') return;
  const { entries } = inventoryOf(actorId);
  const paid = payBlank(entries, 'book');
  if (!paid) { say(actorId, `You still need: ${lacking(entries, 'book').join(', ')}.`); return; }
  setEntries(actorId, rules.add(paid, Number(id) >>> 0));
  say(actorId, `You copy ${text.title}.`);
}

/** Burns one. A letter exists once, so its blank record is free again. */
async function burn(actorId, id) {
  const full = Number(id) >>> 0;
  const text = held(actorId, full);
  const left = text && pay(inventoryOf(actorId).entries, [{ id: full, count: 1 }]);
  if (!left) return;
  setEntries(actorId, left);
  if (text.kind === 'letter') {
    await deps().db.query('DELETE FROM written_texts WHERE blank = ?', [text.local]);
    _texts.delete(full);
  }
  say(actorId, `You burn the ${noun(text.kind)}.`);
  push(actorId, 'texts:close', {});
}

// ── Ravens ──────────────────────────────────────────────────────────────────

/** People they were introduced to, by the name they know. */
async function people(actorId) {
  const c = characterOf(actorId);
  if (!c) return;
  const rows = await deps().db.query(
    `SELECT k.target_character_id AS id, k.display_name AS name FROM character_known_identities k
       JOIN characters t ON t.id = k.target_character_id AND t.status = 'approved'
      WHERE k.observer_character_id = ? AND k.target_character_id <> ? ORDER BY k.display_name LIMIT 200`, [c.characterId, c.characterId]);
  push(actorId, 'texts:people', { people: rows.map((r) => ({ id: r.id, name: r.name })) });
}

/** Who a raven goes to: someone they know, or a full name. */
async function receiver(characterId, data) {
  const { db } = deps();
  if (Number.isSafeInteger(data.to) && data.to > 0) {
    const rows = await db.query(
      `SELECT t.id FROM character_known_identities k JOIN characters t ON t.id = k.target_character_id AND t.status = 'approved'
        WHERE k.observer_character_id = ? AND k.target_character_id = ? LIMIT 1`, [characterId, data.to]);
    return rows.length ? { id: rows[0].id } : { error: 'You do not know them.' };
  }
  const name = String(data.name || '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 80) return { error: 'Who should the raven fly to?' };
  const rows = await db.query("SELECT id FROM characters WHERE status = 'approved' AND TRIM(CONCAT(first_name, ' ', COALESCE(last_name, ''))) = ? LIMIT 2", [name]);
  if (!rows.length) return { error: `The raven finds nobody called ${name}.` };
  if (rows.length > 1) return { error: `More than one person is called ${name}. Meet them first, then pick them from your list.` };
  return { id: rows[0].id };
}

async function sendRaven(actorId, data) {
  const d = deps();
  const c = characterOf(actorId);
  const id = Number(data && data.id) >>> 0;
  const text = held(actorId, id);
  if (!c || !text) return;
  if (text.kind !== 'letter') { say(actorId, 'A book is too heavy for a raven.'); return; }
  const to = await receiver(c.characterId, data);
  if (to.error) { say(actorId, to.error); return; }
  if (to.id === c.characterId) { say(actorId, 'The raven looks at you, puzzled.'); return; }
  const [waiting] = await d.db.query('SELECT COUNT(*) AS n FROM raven_mail WHERE delivered = 0 AND to_character_id = ?', [to.id]);
  if (Number(waiting.n) >= MAX_WAITING) { say(actorId, 'Too many ravens are already on their way to them.'); return; }
  if (!await d.gold.removeGold({ characterId: c.characterId, amount: RAVEN_GOLD, reason: 'raven_mail', module: MODULE_ID })) {
    say(actorId, `A raven costs ${RAVEN_GOLD} gold.`);
    return;
  }
  const refund = () => d.gold.addGold({ characterId: c.characterId, amount: RAVEN_GOLD, reason: 'raven_mail_refund', module: MODULE_ID });
  const now = characterOf(actorId);
  const left = now && now.characterId === c.characterId && held(actorId, id) ? pay(inventoryOf(actorId).entries, [{ id, count: 1 }]) : null;
  if (!left) { await refund(); return; }
  setEntries(actorId, left);
  try {
    await d.db.query('INSERT INTO raven_mail (blank, from_character_id, to_character_id, arrives_at) VALUES (?, ?, ?, ?)', [text.local, c.characterId, to.id, d.now() + RAVEN_MS]);
  } catch (err) {
    const still = characterOf(actorId);
    if (still && still.characterId === c.characterId) setEntries(actorId, rules.add(inventoryOf(actorId).entries, id));
    await refund();
    throw err;
  }
  d.logger.log(`[written-texts] character ${c.characterId} sent letter ${text.local.toString(16)} to character ${to.id}`);
  say(actorId, 'The raven takes your note and flies off.');
  push(actorId, 'texts:close', {});
}

/** Letters whose raven has arrived, for the players in the world. */
async function deliver() {
  const d = deps();
  const here = new Map();
  for (const [actorId, s] of _seen) if (d.now() - s.since >= SETTLE_MS) here.set(s.characterId, actorId);
  if (!here.size) return;
  const rows = await d.db.query('SELECT id, blank, to_character_id FROM raven_mail WHERE delivered = 0 AND arrives_at <= ? ORDER BY id', [d.now()]);
  for (const row of rows) {
    const actorId = here.get(row.to_character_id);
    if (actorId === undefined) continue;
    const id = idOf(row.blank);
    const res = await d.db.query('UPDATE raven_mail SET delivered = 1 WHERE id = ? AND delivered = 0', [row.id]);
    if (!res.affectedRows || !_texts.has(id)) continue;
    const c = characterOf(actorId);
    try {
      if (!c || c.characterId !== row.to_character_id) throw new Error('they left');
      setEntries(actorId, rules.add(inventoryOf(actorId).entries, id));
      say(actorId, 'A raven lands beside you with a note. Read it from your inventory.');
    } catch {
      await d.db.query('UPDATE raven_mail SET delivered = 0 WHERE id = ?', [row.id]);
    }
  }
}

// ── Players and the page ────────────────────────────────────────────────────

let _delivering = false;
async function tick() {
  if (!_ready) return;
  const d = deps();
  const online = new Set(d.commands.listActiveActorIds());
  for (const a of [..._seen.keys()]) if (!online.has(a)) { _seen.delete(a); stopOpening(a); }
  for (const a of online) {
    const c = characterOf(a);
    const s = _seen.get(a);
    if (!c || (s && s.characterId === c.characterId)) continue;
    _seen.set(a, { characterId: c.characterId, since: d.now(), added: [] });
    send(a, PROPERTY, 'all', [..._texts.keys()]);
  }
  if (_delivering) return;
  _delivering = true;
  try { await deliver(); } finally { _delivering = false; }
}

function handleUiEvent(actorId, uiEvent) {
  const data = (uiEvent && uiEvent.data) || {};
  switch (uiEvent && uiEvent.type) {
    case 'texts:shown': if (characterOf(actorId)) focus(actorId, true); return true;
    case 'texts:close': focus(actorId, false); return true;
    case 'texts:read': openPage(actorId, data.id, data.page); return true;
    case 'texts:write': once(actorId, 'writing', () => write(actorId, data)); return true;
    case 'texts:copy': once(actorId, 'copying', () => copy(actorId, data.id)); return true;
    case 'texts:burn': once(actorId, 'burning', () => burn(actorId, data.id)); return true;
    case 'texts:people': once(actorId, 'reading names', () => people(actorId)); return true;
    case 'texts:send': once(actorId, 'sending', () => sendRaven(actorId, data)); return true;
    default: return false;
  }
}

async function load() {
  const d = deps();
  for (const row of await d.db.query('SELECT blank, title, pages, author_character_id FROM written_texts')) {
    const kind = rules.kindOfLocal(row.blank);
    try { if (kind) keep(idOf(row.blank), { local: row.blank, kind, title: row.title, pages: JSON.parse(row.pages), author: row.author_character_id }); }
    catch (err) { d.logger.error(`[written-texts] text ${row.blank} was not read:`, err.message); }
  }
  await d.db.query('SELECT id FROM raven_mail LIMIT 1');
  _ready = true;
  d.logger.log(`[written-texts] ${_texts.size} note(s) and book(s).`);
}

async function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  const view = { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: TITLES_SNIPPET, updateNeighbor: '' };
  api.makeProperty(PROPERTY, view);
  api.makeProperty(PROPERTY_NEW, view);
  const ranges = Object.values(rules.KINDS).map((k) => [idOf(k.range.first), idOf(k.range.first + k.range.count - 1)]);
  ranges.push(...Object.keys(rules.BLANKS).map((k) => [blankId(k), blankId(k)]));
  api.makeEventSource(EVENT, readSnippet(ranges));
  api[EVENT] = (actorId, report) => {
    stopOpening(Number(actorId) >>> 0);
    if (report && Number.isInteger(report.read)) openItem(Number(actorId) >>> 0, report.read);
  };
  _previousRead = api.onReadBook;
  api.onReadBook = (...a) => {
    const before = _previousRead ? _previousRead(...a) : undefined;
    return handleRead(Number(a[0]) >>> 0, a[1]) === false ? false : before;
  };
  try { await load(); } catch (err) { d.logger.error('[written-texts] letters and ravens are off until migration-v84-letters-boards.sql is run:', err.message); }
  _timer = setInterval(() => tick().catch((err) => d.logger.error('[written-texts] tick failed:', err.message)), TICK_MS);
  if (_timer.unref) _timer.unref();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  const api = _deps && _deps.mp();
  if (api) { api[EVENT] = undefined; api.onReadBook = _previousRead || undefined; }
  _previousRead = null;
  _ready = false;
  for (const a of [..._opening.keys()]) stopOpening(a);
  for (const m of [_texts, _seen, _busy, _taken]) m.clear();
}

module.exports = {
  MODULE_ID, EVENT, PROPERTY, PROPERTY_NEW, RAVEN_MS, RAVEN_GOLD, SETTLE_MS, TITLES_SNIPPET, readSnippet,
  configure, initialize, shutdown, tick, isWritten, handleRead, handleUiEvent, _texts
};
