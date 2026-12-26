/**
 * payroll-service.js — business ledgers: hiring, shifts and wages
 *
 * The Business Ledger that stands in most shops (TGRFOBusinessLedger) holds a
 * business's books. Press E on one:
 *
 * - Nobody keeps these books yet: a parcel owner opens them for their parcel
 *   (a shop), a hold leader for their hold (guards and the like).
 * - Whoever runs the books hires characters at an hourly wage, fires them and
 *   picks the strongbox: a container of that parcel, or of one of the hold's
 *   parcels. Wages come out of the gold in it.
 * - Employees clock in and out at the ledger. Every full hour on shift pays
 *   the wage; the last part of an hour is paid at clock-out. When the
 *   strongbox runs short the rest is owed, and paid as soon as gold is back.
 * - Shop staff who leave the shop (another cell, or far from where they
 *   clocked in) for AWAY_GRACE_MS are clocked out; so is anyone who logs out.
 *   Hold books have no such rule: guards walk the whole hold.
 *
 * Tables: business_books, business_employees, business_shifts (migration-v68).
 * Wage payments go through core/transaction-service.js (reason "wages"), so
 * the gold reaches the character's inventory through economy-physical-sync.
 */

'use strict';

const MODULE = 'payroll';
/** Business Ledger activators. */
const LEDGER_BASES = Object.freeze(['5bdb2:skyrim.esm']);
const GOLD_BASE_ID = 0x0000000f;
const TICK_MS = 60 * 1000;
const HOUR_S = 3600;
const MAX_WAGE = 1000;
const AWAY_RANGE = 4000;
const AWAY_GRACE_MS = 5 * 60 * 1000;
const NEARBY_RANGE = 1200;
/** The panel acts on the ledger it was opened at, for this long. */
const VIEW_TTL_MS = 15 * 60 * 1000;
const RECENT_SHIFTS = 15;

let _deps = null;
let _timer = null;
let _ticking = false;
/** id -> book */
const _books = new Map();
/** `${bookId}:${characterId}` -> employee */
const _employees = new Map();
/** characterId -> open shift */
const _shifts = new Map();
/** actorId -> { ledgerDesc, loc, at } */
const _viewing = new Map();
/** actorId -> bookId: the next container they press E on becomes the strongbox */
const _boxPick = new Map();
/** characterIds with an action running */
const _busy = new Set();
/** formId -> boolean */
const _ledgerCache = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: { query: (...args) => require('./database').query(...args) },
    commands: require('./commands'),
    holdstones: require('./holdstone-service'),
    parcelLocks: require('./core/parcel-locks'),
    addGold: (opts) => require('./core/transaction-service').addGold(opts),
    sendModal: (actorId, type, data) => require('./core/browser-modal').pushModal(actorId, type, data),
    isStaff: (actorId) => {
      try { return Boolean(require('./admin-service').getRole(actorId)); } catch { return false; }
    },
    now: () => Date.now(),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

function ok(message, extra = {}) { return { ok: true, message, ...extra }; }
function no(message) { return { ok: false, message }; }

// ─────────────────────────────────────────────────────────────────────────────
// Pure parts
// ─────────────────────────────────────────────────────────────────────────────

/** Gold due for `seconds` of work at `wage` an hour, rounded down. */
function dueFor(seconds, wage) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const w = Math.max(0, Math.floor(Number(wage) || 0));
  return Math.floor((w * s) / HOUR_S);
}

/** Whole hours between paidThrough and now, and the new paidThrough. */
function wholeHours(paidThroughMs, nowMs) {
  const hours = Math.max(0, Math.floor((nowMs - paidThroughMs) / (HOUR_S * 1000)));
  return { hours, paidThrough: paidThroughMs + hours * HOUR_S * 1000 };
}

function cleanWage(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0 || n > MAX_WAGE) return null;
  return n;
}

function distance(a, b) {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Is `loc` away from the spot a shift started at? */
function isAway(anchor, loc) {
  if (!anchor || !loc) return false;
  if (anchor.cellOrWorldDesc !== loc.cellOrWorldDesc) return true;
  return distance(anchor.pos, loc.pos) > AWAY_RANGE;
}

/** Gold001 in an inventory object. */
function goldIn(inv) {
  if (!inv || !Array.isArray(inv.entries)) return 0;
  return inv.entries.reduce((n, e) => n + ((e.baseId >>> 0) === GOLD_BASE_ID ? Math.max(0, Number(e.count) || 0) : 0), 0);
}

/** A copy of `inv` with `amount` gold taken out (amount <= goldIn(inv)). */
function withoutGold(inv, amount) {
  let left = amount;
  const entries = [];
  for (const e of inv.entries) {
    if ((e.baseId >>> 0) === GOLD_BASE_ID && left > 0) {
      const take = Math.min(left, e.count);
      left -= take;
      if (e.count - take > 0) entries.push({ ...e, count: e.count - take });
    } else {
      entries.push(e);
    }
  }
  return { ...inv, entries };
}

function withGold(inv, amount) {
  const entries = inv.entries.slice();
  const i = entries.findIndex((e) => (e.baseId >>> 0) === GOLD_BASE_ID);
  if (i >= 0) entries[i] = { ...entries[i], count: entries[i].count + amount };
  else entries.push({ baseId: GOLD_BASE_ID, count: amount });
  return { ...inv, entries };
}

// ─────────────────────────────────────────────────────────────────────────────
// World and index
// ─────────────────────────────────────────────────────────────────────────────

function index() {
  try { return deps().holdstones.getIndex(); } catch { return null; }
}

function descOf(formId) {
  try {
    const desc = deps().mp().getDescFromId(formId);
    return typeof desc === 'string' && desc.includes(':') ? desc : null;
  } catch { return null; }
}

function idOf(desc) {
  try { return desc ? (deps().mp().getIdFromDesc(desc) >>> 0) || null : null; } catch { return null; }
}

function isLedger(formId) {
  if (_ledgerCache.has(formId)) return _ledgerCache.get(formId);
  let yes = false;
  try {
    const base = deps().holdstones.baseDescOf(formId);
    yes = Boolean(base) && LEDGER_BASES.includes(base.toLowerCase());
  } catch { yes = false; }
  _ledgerCache.set(formId, yes);
  return yes;
}

function locOf(actorId) {
  try {
    const loc = deps().mp().get(actorId, 'locationalData');
    return loc && loc.cellOrWorldDesc && Array.isArray(loc.pos) ? { cellOrWorldDesc: loc.cellOrWorldDesc, pos: loc.pos.slice(0, 3).map(Number) } : null;
  } catch { return null; }
}

function inventoryOf(formId) {
  try {
    const inv = deps().mp().get(formId, 'inventory');
    return inv && Array.isArray(inv.entries) ? inv : { entries: [] };
  } catch { return null; }
}

function actorOf(actorId) {
  const d = deps();
  const ch = d.commands.getActiveCharacterData(actorId);
  return { actorId, characterId: ch && ch.characterId ? Number(ch.characterId) : null, isStaff: Boolean(d.isStaff(actorId)) };
}

function say(actorId, text) {
  try { deps().commands.sendNotification(actorId, text); } catch { /* left */ }
}

function sayCharacter(characterId, text) {
  const actorId = deps().commands.getActiveActorByCharacterId(characterId);
  if (actorId) say(actorId, text);
}

function bookName(book) {
  const idx = index();
  if (!idx) return 'Business ledger';
  if (book.kind === 'parcel') {
    const p = idx.parcels.get(book.parcelId);
    return p ? (p.signName || p.name) : 'A closed business';
  }
  const org = idx.orgs.get(book.orgId);
  return org ? org.name : 'A forgotten hold';
}

function canManage(book, actor) {
  if (!book || !actor) return false;
  if (actor.isStaff) return true;
  if (!actor.characterId) return false;
  const idx = index();
  if (!idx) return false;
  const pl = deps().parcelLocks;
  if (book.kind === 'parcel') {
    const p = idx.parcels.get(book.parcelId);
    return Boolean(p) && pl.ownerOf(p) === actor.characterId;
  }
  return pl.canManageOrg(idx, book.orgId, actor);
}

/** Does the org `orgId` sit at or under `topOrgId`? */
function underOrg(idx, orgId, topOrgId) {
  let id = orgId;
  const seen = new Set();
  while (id && !seen.has(id)) {
    if (id === topOrgId) return true;
    seen.add(id);
    const org = idx.orgs.get(id);
    id = org ? org.parentId : null;
  }
  return false;
}

/** May this container hold the book's wages? */
function strongboxCheck(book, formId, idx = index()) {
  if (!idx) return no('The parcels are not loaded.');
  const object = idx.objectsById.get(formId >>> 0);
  if (!object || object.kind !== 'container') return no('That is not a container of a parcel. The strongbox has to be one.');
  const parcel = idx.parcels.get(object.parcelId);
  if (!parcel) return no('That container belongs to no parcel.');
  if (book.kind === 'parcel' && parcel.id !== book.parcelId) return no('The strongbox has to be a container of this business.');
  if (book.kind === 'org' && !underOrg(idx, parcel.orgId, book.orgId)) return no('The strongbox has to be a container in one of this hold\'s parcels.');
  return ok('ok', { object });
}

/** What this actor could open these books for. */
function openOptions(actor) {
  const idx = index();
  if (!idx || !actor.characterId) return [];
  const pl = deps().parcelLocks;
  const out = [];
  for (const p of idx.parcels.values()) {
    if (actor.isStaff || pl.ownerOf(p) === actor.characterId) out.push({ kind: 'parcel', id: String(p.id), label: p.signName || p.name });
  }
  for (const org of idx.orgs.values()) {
    if (org.kind === 'council') continue;
    const mine = { ...actor, isStaff: false };
    if (actor.isStaff || pl.canManageOrg(idx, org.id, mine)) out.push({ kind: 'org', id: org.id, label: org.name });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

// ─────────────────────────────────────────────────────────────────────────────
// Storage
// ─────────────────────────────────────────────────────────────────────────────

function rowToBook(r) {
  return {
    id: Number(r.id),
    ledgerDesc: String(r.ledger_desc),
    kind: r.kind === 'org' ? 'org' : 'parcel',
    parcelId: r.parcel_id == null ? null : Number(r.parcel_id),
    orgId: r.org_id == null ? null : String(r.org_id),
    strongboxDesc: r.strongbox_desc ? String(r.strongbox_desc) : null
  };
}

function rowToEmployee(r) {
  return {
    id: Number(r.id),
    bookId: Number(r.book_id),
    characterId: Number(r.character_id),
    wage: Number(r.wage_per_hour) || 0,
    owed: Number(r.owed) || 0,
    totalSeconds: Number(r.total_seconds) || 0,
    totalPaid: Number(r.total_paid) || 0,
    active: Boolean(Number(r.active))
  };
}

function rowToShift(r) {
  return {
    id: Number(r.id),
    bookId: Number(r.book_id),
    characterId: Number(r.character_id),
    startedAt: new Date(r.started_at).getTime(),
    paidThrough: new Date(r.paid_through).getTime(),
    lastSeenAt: new Date(r.last_seen_at).getTime(),
    paid: Number(r.paid) || 0,
    owed: Number(r.owed) || 0,
    anchor: null,
    awaySince: null
  };
}

const empKey = (bookId, characterId) => `${bookId}:${characterId}`;

function bookAt(ledgerDesc) {
  for (const b of _books.values()) if (b.ledgerDesc === ledgerDesc) return b;
  return null;
}

async function load() {
  const db = deps().db;
  const books = await db.query('SELECT * FROM business_books WHERE closed = 0');
  _books.clear();
  for (const r of books || []) { const b = rowToBook(r); _books.set(b.id, b); }
  const emps = await db.query('SELECT * FROM business_employees WHERE active = 1 OR owed > 0');
  _employees.clear();
  for (const r of emps || []) { const e = rowToEmployee(r); _employees.set(empKey(e.bookId, e.characterId), e); }
  return { books: _books.size, employees: _employees.size };
}

async function saveEmployee(e) {
  await deps().db.query(
    'UPDATE business_employees SET wage_per_hour = ?, owed = ?, total_seconds = ?, total_paid = ?, active = ? WHERE id = ?',
    [e.wage, e.owed, e.totalSeconds, e.totalPaid, e.active ? 1 : 0, e.id]
  );
}

async function saveShift(s, extra = {}) {
  const now = new Date(deps().now());
  await deps().db.query(
    'UPDATE business_shifts SET paid_through = ?, last_seen_at = ?, paid = ?, owed = ? WHERE id = ?',
    [new Date(s.paidThrough), extra.lastSeenAt ? new Date(extra.lastSeenAt) : now, s.paid, s.owed, s.id]
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Paying
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Takes up to `amount` from the book's strongbox and pays it to the
 * employee. Returns what was paid; the rest is the caller's to record as owed.
 */
async function payFromBox(book, employee, amount, key) {
  if (amount <= 0) return 0;
  const d = deps();
  const boxId = idOf(book.strongboxDesc);
  const inv = boxId ? inventoryOf(boxId) : null;
  const have = inv ? goldIn(inv) : 0;
  const pay = Math.min(have, amount);
  if (pay <= 0) return 0;
  try {
    d.mp().set(boxId, 'inventory', withoutGold(inv, pay));
  } catch (err) {
    d.logger.error(`[payroll] could not take gold from the strongbox of book ${book.id}:`, err.message);
    return 0;
  }
  try {
    await d.addGold({ characterId: employee.characterId, amount: pay, reason: 'wages', module: MODULE, idempotencyKey: key });
  } catch (err) {
    d.logger.error(`[payroll] wage payment to char=${employee.characterId} failed, gold goes back:`, err.message);
    try {
      const now = inventoryOf(boxId);
      if (now) d.mp().set(boxId, 'inventory', withGold(now, pay));
    } catch (e2) { d.logger.error(`[payroll] could not put ${pay} gold back in book ${book.id}'s strongbox:`, e2.message); }
    return 0;
  }
  employee.totalPaid += pay;
  return pay;
}

/** Pays `due` for a shift: what the box has now, the rest owed. */
async function payShift(book, employee, shift, due, key) {
  const paid = await payFromBox(book, employee, due, key);
  const short = due - paid;
  shift.paid += paid;
  if (short > 0) {
    shift.owed += short;
    employee.owed += short;
  }
  return { paid, short };
}

/** Owed wages, paid as soon as the strongbox has gold. */
async function settleOwed(employee) {
  const book = _books.get(employee.bookId);
  if (!book || employee.owed <= 0) return 0;
  const paid = await payFromBox(book, employee, employee.owed, `owed:${employee.id}:${employee.owed}:${deps().now()}`);
  if (paid > 0) {
    employee.owed -= paid;
    await saveEmployee(employee);
    sayCharacter(employee.characterId, `[${bookName(book)}] ${paid} gold of the wages owed to you was paid.`);
  }
  return paid;
}

// ─────────────────────────────────────────────────────────────────────────────
// Shifts
// ─────────────────────────────────────────────────────────────────────────────

async function clockIn(actorId) {
  const d = deps();
  const actor = actorOf(actorId);
  const view = viewOf(actorId);
  if (!actor.characterId) return no('You are not playing a character.');
  if (!view) return no('Open the ledger again.');
  const book = bookAt(view.ledgerDesc);
  if (!book) return no('Nobody keeps these books.');
  const e = _employees.get(empKey(book.id, actor.characterId));
  if (!e || !e.active) return no('You do not work here.');
  if (_shifts.has(actor.characterId)) {
    const s = _shifts.get(actor.characterId);
    return no(s.bookId === book.id ? 'You are already on shift.' : `You are on shift at ${bookName(_books.get(s.bookId) || book)}. Clock out there first.`);
  }
  const now = d.now();
  const at = new Date(now);
  const r = await d.db.query(
    'INSERT INTO business_shifts (book_id, character_id, started_at, paid_through, last_seen_at) VALUES (?, ?, ?, ?, ?)',
    [book.id, actor.characterId, at, at, at]
  );
  const id = Number(r && r.insertId);
  if (!id) return no('The shift could not be written down.');
  _shifts.set(actor.characterId, {
    id, bookId: book.id, characterId: actor.characterId, startedAt: now, paidThrough: now, lastSeenAt: now,
    paid: 0, owed: 0, anchor: locOf(actorId) || view.loc, awaySince: null
  });
  d.logger.log(`[payroll] char=${actor.characterId} clocked in at book ${book.id}`);
  return ok(`Clocked in at ${bookName(book)}. ${e.wage} gold an hour.`);
}

/** Ends a shift at `endMs`: pays the part of an hour not paid yet. */
async function endShift(shift, endMs, reason) {
  const d = deps();
  _shifts.delete(shift.characterId);
  const book = _books.get(shift.bookId);
  const e = _employees.get(empKey(shift.bookId, shift.characterId));
  const end = Math.max(shift.startedAt, endMs);
  const seconds = Math.floor((end - shift.startedAt) / 1000);
  let result = { paid: 0, short: 0 };
  if (book && e) {
    const due = dueFor(Math.floor((end - shift.paidThrough) / 1000), e.wage);
    result = await payShift(book, e, shift, due, `wage:${shift.id}:end`);
    e.totalSeconds += seconds;
    await saveEmployee(e);
  }
  await d.db.query(
    'UPDATE business_shifts SET ended_at = ?, last_seen_at = ?, paid_through = ?, seconds = ?, paid = ?, owed = ?, end_reason = ? WHERE id = ?',
    [new Date(end), new Date(end), new Date(end), seconds, shift.paid, shift.owed, reason, shift.id]
  );
  d.logger.log(`[payroll] char=${shift.characterId} shift ${shift.id} ended (${reason}): ${seconds}s, paid ${shift.paid}, owed ${shift.owed}`);
  return { seconds, ...result, book };
}

function hoursText(seconds) {
  const m = Math.floor(seconds / 60);
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

function shiftLine(book, r) {
  const owed = r.short > 0 ? ` The strongbox was short: ${r.short} gold is owed to you.` : '';
  return `[${bookName(book)}] Shift over after ${hoursText(r.seconds)}. Paid ${r.paid} gold.${owed}`;
}

async function clockOut(actorId) {
  const actor = actorOf(actorId);
  const s = actor.characterId ? _shifts.get(actor.characterId) : null;
  if (!s) return no('You are not on shift.');
  const r = await endShift(s, deps().now(), 'clock_out');
  return ok(shiftLine(r.book, r));
}

async function onDisconnect(actorId) {
  _viewing.delete(actorId >>> 0);
  _boxPick.delete(actorId >>> 0);
  const ch = deps().commands.getActiveCharacterData(actorId);
  const s = ch && ch.characterId ? _shifts.get(Number(ch.characterId)) : null;
  if (!s) return;
  try { await endShift(s, deps().now(), 'logout'); } catch (err) { deps().logger.error('[payroll] logout clock-out failed:', err.message); }
}

/** After a restart: shifts left open end where the server last saw them. */
async function closeStaleShifts() {
  const rows = await deps().db.query('SELECT * FROM business_shifts WHERE ended_at IS NULL');
  let n = 0;
  for (const r of rows || []) {
    const s = rowToShift(r);
    if (_shifts.has(s.characterId) && _shifts.get(s.characterId).id === s.id) continue;
    await endShift(s, s.lastSeenAt, 'restart');
    n++;
  }
  return n;
}

/** Every minute: whole hours paid, away and offline staff clocked out, owed wages settled. */
async function tick() {
  if (_ticking) return;
  _ticking = true;
  const d = deps();
  try {
    const now = d.now();
    for (const s of [..._shifts.values()]) {
      const book = _books.get(s.bookId);
      const e = _employees.get(empKey(s.bookId, s.characterId));
      const actorId = d.commands.getActiveActorByCharacterId(s.characterId);
      if (!book || !e || !e.active) { await endShift(s, now, 'let_go'); continue; }
      if (!actorId) { await endShift(s, s.lastSeenAt, 'logout'); continue; }
      if (book.kind === 'parcel') {
        const loc = locOf(actorId);
        if (isAway(s.anchor, loc)) {
          if (!s.awaySince) s.awaySince = now;
          if (now - s.awaySince >= AWAY_GRACE_MS) {
            const r = await endShift(s, s.awaySince, 'left');
            say(actorId, `${shiftLine(book, r)} You left your post.`);
            continue;
          }
        } else {
          s.awaySince = null;
        }
      }
      const { hours, paidThrough } = wholeHours(s.paidThrough, now);
      for (let h = 0; h < hours; h++) {
        const mark = s.paidThrough + HOUR_S * 1000;
        // Before the payment: a clock-out while it runs must not pay this hour again.
        s.paidThrough = mark;
        const r = await payShift(book, e, s, e.wage, `wage:${s.id}:${mark}`);
        if (_shifts.get(s.characterId) !== s) break;
        say(actorId, r.short > 0
          ? `[${bookName(book)}] Paid ${r.paid} of your ${e.wage} gold for the hour. The strongbox is short; ${r.short} is owed to you.`
          : `[${bookName(book)}] Paid ${r.paid} gold for an hour's work.`);
      }
      if (hours) await saveEmployee(e);
      if (_shifts.get(s.characterId) !== s) continue; // clocked out meanwhile
      s.paidThrough = paidThrough;
      s.lastSeenAt = now;
      await saveShift(s, { lastSeenAt: now });
    }
    for (const e of _employees.values()) {
      if (e.owed > 0) await settleOwed(e);
    }
  } catch (err) {
    d.logger.error('[payroll] tick failed:', err.message);
  } finally {
    _ticking = false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Managing
// ─────────────────────────────────────────────────────────────────────────────

function viewOf(actorId) {
  const v = _viewing.get(actorId >>> 0);
  if (!v || deps().now() - v.at > VIEW_TTL_MS) return null;
  return v;
}

function managedBook(actorId) {
  const v = viewOf(actorId);
  const book = v ? bookAt(v.ledgerDesc) : null;
  if (!book) return { error: no('Nobody keeps these books.') };
  if (!canManage(book, actorOf(actorId))) return { error: no('Only whoever runs this business can do that.') };
  return { book };
}

async function openBooks(actorId, kind, id) {
  const d = deps();
  const actor = actorOf(actorId);
  const v = viewOf(actorId);
  if (!v) return no('Open the ledger again.');
  if (bookAt(v.ledgerDesc)) return no('These books are already kept.');
  const choice = openOptions(actor).find((o) => o.kind === kind && o.id === String(id));
  if (!choice) return no('You cannot open these books for that.');
  const parcelId = kind === 'parcel' ? Number(id) : null;
  const orgId = kind === 'org' ? String(id) : null;
  const r = await d.db.query(
    'INSERT INTO business_books (ledger_desc, kind, parcel_id, org_id, opened_by) VALUES (?, ?, ?, ?, ?)',
    [v.ledgerDesc, kind, parcelId, orgId, actor.characterId]
  );
  const bookId = Number(r && r.insertId);
  if (!bookId) return no('The books could not be opened.');
  _books.set(bookId, { id: bookId, ledgerDesc: v.ledgerDesc, kind, parcelId, orgId, strongboxDesc: null });
  d.logger.log(`[payroll] char=${actor.characterId} opened book ${bookId} (${kind} ${id}) at ${v.ledgerDesc}`);
  return ok(`These are now the books of ${choice.label}. Pick a strongbox and hire your staff.`);
}

async function closeBooks(actorId) {
  const { book, error } = managedBook(actorId);
  if (error) return error;
  for (const s of [..._shifts.values()]) {
    if (s.bookId === book.id) {
      const r = await endShift(s, deps().now(), 'books_closed');
      sayCharacter(s.characterId, shiftLine(book, r));
    }
  }
  await deps().db.query('UPDATE business_books SET closed = 1 WHERE id = ?', [book.id]);
  _books.delete(book.id);
  for (const [k, e] of _employees) if (e.bookId === book.id && e.owed <= 0) _employees.delete(k);
  deps().logger.log(`[payroll] book ${book.id} closed by actor ${(actorId >>> 0).toString(16)}`);
  return ok('The books are closed.');
}

async function hire(actorId, target, wageValue) {
  const d = deps();
  const { book, error } = managedBook(actorId);
  if (error) return error;
  const wage = cleanWage(wageValue);
  if (wage === null) return no(`The wage has to be 0 to ${MAX_WAGE} gold an hour.`);
  let ch = null;
  if (target && target.characterId) {
    const near = nearbyPlayers(actorId).find((p) => p.characterId === Number(target.characterId));
    if (near) ch = { id: near.characterId, name: near.name };
  } else {
    ch = await d.holdstones.characterByNumber(target && target.number);
  }
  if (!ch) return no('No character by that number.');
  const existing = _employees.get(empKey(book.id, ch.id));
  if (existing && existing.active) return no(`${ch.name} already works here.`);
  await d.db.query(
    `INSERT INTO business_employees (book_id, character_id, wage_per_hour, hired_by, active) VALUES (?, ?, ?, ?, 1)
     ON DUPLICATE KEY UPDATE wage_per_hour = VALUES(wage_per_hour), hired_by = VALUES(hired_by), active = 1`,
    [book.id, ch.id, wage, actorOf(actorId).characterId]
  );
  const rows = await d.db.query('SELECT * FROM business_employees WHERE book_id = ? AND character_id = ?', [book.id, ch.id]);
  if (rows && rows[0]) _employees.set(empKey(book.id, ch.id), rowToEmployee(rows[0]));
  sayCharacter(ch.id, `[${bookName(book)}] You were hired at ${wage} gold an hour. Clock in at the ledger.`);
  return ok(`${ch.name} is hired at ${wage} gold an hour.`);
}

async function setWage(actorId, characterId, wageValue) {
  const { book, error } = managedBook(actorId);
  if (error) return error;
  const wage = cleanWage(wageValue);
  if (wage === null) return no(`The wage has to be 0 to ${MAX_WAGE} gold an hour.`);
  const e = _employees.get(empKey(book.id, Number(characterId)));
  if (!e || !e.active) return no('They do not work here.');
  e.wage = wage;
  await saveEmployee(e);
  sayCharacter(e.characterId, `[${bookName(book)}] Your wage is now ${wage} gold an hour.`);
  return ok(`Wage set to ${wage} gold an hour.`);
}

async function fire(actorId, characterId) {
  const { book, error } = managedBook(actorId);
  if (error) return error;
  const e = _employees.get(empKey(book.id, Number(characterId)));
  if (!e || !e.active) return no('They do not work here.');
  const s = _shifts.get(e.characterId);
  if (s && s.bookId === book.id) {
    const r = await endShift(s, deps().now(), 'let_go');
    sayCharacter(e.characterId, shiftLine(book, r));
  }
  e.active = false;
  await saveEmployee(e);
  if (e.owed <= 0) _employees.delete(empKey(book.id, e.characterId));
  sayCharacter(e.characterId, `[${bookName(book)}] You no longer work here.`);
  return ok('Let go. Their record stays in the books.');
}

function startBoxPick(actorId) {
  const { book, error } = managedBook(actorId);
  if (error) return error;
  _boxPick.set(actorId >>> 0, book.id);
  return ok('Press E on the strongbox the wages come from.');
}

async function setStrongbox(actorId, bookId, formId) {
  const book = _books.get(bookId);
  if (!book) return no('Those books are closed.');
  if (!canManage(book, actorOf(actorId))) return no('Only whoever runs this business can do that.');
  const check = strongboxCheck(book, formId);
  if (!check.ok) return check;
  const desc = descOf(formId);
  if (!desc) return no('That container cannot be used.');
  book.strongboxDesc = desc;
  await deps().db.query('UPDATE business_books SET strongbox_desc = ? WHERE id = ?', [desc, book.id]);
  const inv = inventoryOf(formId);
  return ok(`Strongbox set for ${bookName(book)}. It holds ${goldIn(inv)} gold.`);
}

function nearbyPlayers(actorId) {
  const d = deps();
  const here = locOf(actorId);
  if (!here) return [];
  const out = [];
  for (const other of d.commands.listActiveActorIds()) {
    if (other === actorId) continue;
    const ch = d.commands.getActiveCharacterData(other);
    const loc = locOf(other);
    if (!ch || !ch.characterId || !loc || loc.cellOrWorldDesc !== here.cellOrWorldDesc) continue;
    if (distance(loc.pos, here.pos) > NEARBY_RANGE) continue;
    out.push({ characterId: Number(ch.characterId), name: `${ch.firstName || ''} ${ch.lastName || ''}`.trim(), number: ch.charNumber != null ? Number(ch.charNumber) : null });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Panel
// ─────────────────────────────────────────────────────────────────────────────

function liveSeconds(characterId, bookId) {
  const s = _shifts.get(characterId);
  return s && s.bookId === bookId ? Math.floor((deps().now() - s.startedAt) / 1000) : 0;
}

async function payload(actorId, message = '') {
  const d = deps();
  const v = viewOf(actorId);
  const actor = actorOf(actorId);
  if (!v) return { message: 'Open the ledger again.', opened: false, options: [] };
  const book = bookAt(v.ledgerDesc);
  if (!book) {
    return { opened: false, title: 'Business Ledger', options: openOptions(actor), message };
  }
  const manage = canManage(book, actor);
  const now = d.now();
  const emps = [..._employees.values()].filter((e) => e.bookId === book.id && (e.active || e.owed > 0));
  const week = new Map();
  const weekRows = await d.db.query(
    'SELECT character_id, SUM(seconds) AS s FROM business_shifts WHERE book_id = ? AND ended_at IS NOT NULL AND started_at > ? GROUP BY character_id',
    [book.id, new Date(now - 7 * 86400 * 1000)]
  );
  for (const r of weekRows || []) week.set(Number(r.character_id), Number(r.s) || 0);
  const shiftRows = manage
    ? await d.db.query('SELECT * FROM business_shifts WHERE book_id = ? ORDER BY started_at DESC LIMIT ?', [book.id, RECENT_SHIFTS])
    : actor.characterId
      ? await d.db.query('SELECT * FROM business_shifts WHERE book_id = ? AND character_id = ? ORDER BY started_at DESC LIMIT ?', [book.id, actor.characterId, RECENT_SHIFTS])
      : [];
  const ids = [...emps.map((e) => e.characterId), ...(shiftRows || []).map((r) => Number(r.character_id))];
  const names = await d.holdstones.characterNames(ids);
  const nameOf = (id) => (names.get(id) && names.get(id).name) || `Character ${id}`;
  const view = (e) => {
    const live = liveSeconds(e.characterId, book.id);
    return {
      characterId: e.characterId,
      name: nameOf(e.characterId),
      number: names.get(e.characterId) ? names.get(e.characterId).number : null,
      wage: e.wage,
      active: e.active,
      onShift: live > 0 || (_shifts.get(e.characterId) || {}).bookId === book.id,
      shiftSeconds: live,
      weekSeconds: (week.get(e.characterId) || 0) + live,
      totalSeconds: e.totalSeconds + live,
      totalPaid: e.totalPaid,
      owed: e.owed
    };
  };
  const mine = actor.characterId ? _employees.get(empKey(book.id, actor.characterId)) : null;
  const boxId = idOf(book.strongboxDesc);
  const hired = new Set(emps.filter((e) => e.active).map((e) => e.characterId));
  return {
    opened: true,
    title: bookName(book),
    kindLabel: book.kind === 'org' ? 'Hold books' : 'Shop books',
    canManage: manage,
    me: mine && (mine.active || mine.owed > 0) ? view(mine) : null,
    strongbox: manage ? { set: Boolean(book.strongboxDesc), gold: boxId ? goldIn(inventoryOf(boxId)) : null } : null,
    employees: manage ? emps.map(view).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name)) : [],
    nearby: manage ? nearbyPlayers(actorId).filter((p) => !hired.has(p.characterId)) : [],
    shifts: (shiftRows || []).map((r) => ({
      name: nameOf(Number(r.character_id)),
      startedAt: new Date(r.started_at).getTime(),
      seconds: r.ended_at ? Number(r.seconds) || 0 : Math.floor((now - new Date(r.started_at).getTime()) / 1000),
      paid: Number(r.paid) || 0,
      owed: Number(r.owed) || 0,
      open: !r.ended_at,
      reason: r.end_reason || null
    })),
    maxWage: MAX_WAGE,
    message
  };
}

function setFocus(actorId, focused) {
  const api = deps().mp();
  if (!api) return;
  try {
    if (focused) api.set(actorId, 'browserVisible', true);
    api.set(actorId, 'browserFocused', Boolean(focused));
  } catch { /* the player left */ }
}

async function sendPanel(actorId, type, message) {
  deps().sendModal(actorId, type, await payload(actorId, message));
}

function openPanel(actorId, ledgerFormId) {
  const desc = descOf(ledgerFormId);
  if (!desc) return;
  _viewing.set(actorId >>> 0, { ledgerDesc: desc, loc: locOf(actorId), at: deps().now() });
  setFocus(actorId, true);
  sendPanel(actorId, 'ledger:open').catch((err) => {
    deps().logger.error('[payroll] could not open the ledger:', err.message);
    say(actorId, 'The ledger could not be read. Try again.');
  });
}

/** Synchronous activation hook: ledgers and strongbox picking. */
function handleActivation(targetId, casterId) {
  const target = Number(targetId) >>> 0;
  const caster = Number(casterId) >>> 0;
  if (!target || !caster || target === caster) return undefined;
  const d = deps();
  const pick = _boxPick.get(caster);
  if (pick) {
    let kind = null;
    try { kind = d.holdstones.detectKind(target); } catch { kind = null; }
    if (kind === 'container') {
      _boxPick.delete(caster);
      setStrongbox(caster, pick, target).then(
        (r) => say(caster, r.message),
        (err) => say(caster, `Could not set the strongbox: ${err.message}`)
      );
      return false;
    }
  }
  if (!isLedger(target)) return undefined;
  if (!d.commands.getActiveCharacterData(caster)) return undefined;
  openPanel(caster, target);
  return false;
}

async function guarded(actorId, fn) {
  const key = actorId >>> 0;
  if (_busy.has(key)) return no('One moment.');
  _busy.add(key);
  try { return await fn(); } finally { _busy.delete(key); }
}

async function handleUiEvent(actorId, event) {
  const type = event && event.type;
  const data = (event && event.data) || {};
  if (typeof type !== 'string' || !type.startsWith('ledger:')) return false;
  if (type === 'ledger:close') {
    _viewing.delete(actorId >>> 0);
    setFocus(actorId, false);
    return true;
  }
  let r = null;
  try {
    r = await guarded(actorId, async () => {
      switch (type) {
        case 'ledger:refresh': return ok('');
        case 'ledger:open-books': return openBooks(actorId, data.kind, data.id);
        case 'ledger:close-books': return closeBooks(actorId);
        case 'ledger:hire': return hire(actorId, data.characterId ? { characterId: data.characterId } : { number: data.number }, data.wage);
        case 'ledger:wage': return setWage(actorId, data.characterId, data.wage);
        case 'ledger:fire': return fire(actorId, data.characterId);
        case 'ledger:clock-in': return clockIn(actorId);
        case 'ledger:clock-out': return clockOut(actorId);
        case 'ledger:pick-box': return startBoxPick(actorId);
        default: return null;
      }
    });
  } catch (err) {
    deps().logger.error(`[payroll] ${type} failed:`, err.message);
    r = no('Something went wrong. Try again.');
  }
  if (!r) return false;
  if (type === 'ledger:pick-box' && r.ok) {
    _viewing.delete(actorId >>> 0);
    setFocus(actorId, false);
    deps().sendModal(actorId, 'ledger:hide', {});
    say(actorId, r.message);
    return true;
  }
  await sendPanel(actorId, 'ledger:data', r.message);
  return true;
}

async function initialize(overrides = {}) {
  configure(overrides);
  try {
    const n = await load();
    const stale = await closeStaleShifts();
    deps().logger.log(`[payroll] ${n.books} book(s), ${n.employees} employee(s)${stale ? `, ${stale} shift(s) closed after the restart` : ''}.`);
  } catch (err) {
    deps().logger.error('[payroll] could not load the books (migration v68?):', err.message);
  }
  if (_timer) clearInterval(_timer);
  _timer = setInterval(() => { tick(); }, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _viewing.clear();
  _boxPick.clear();
}

function _resetForTest() {
  _books.clear(); _employees.clear(); _shifts.clear(); _viewing.clear(); _boxPick.clear(); _busy.clear(); _ledgerCache.clear();
  _ticking = false;
}

module.exports = {
  MODULE, LEDGER_BASES, MAX_WAGE, AWAY_RANGE, AWAY_GRACE_MS, TICK_MS,
  dueFor, wholeHours, cleanWage, isAway, goldIn, withoutGold, withGold, underOrg, strongboxCheck,
  configure, initialize, shutdown, load, tick, handleActivation, handleUiEvent, onDisconnect,
  canManage, openOptions, payload, clockIn, clockOut, hire, setWage, fire, openBooks, closeBooks, setStrongbox,
  _books, _employees, _shifts, _viewing, _resetForTest
};
