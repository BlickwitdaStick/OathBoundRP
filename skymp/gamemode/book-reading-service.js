/**
 * book-reading-service.js: E on a book lying in the world opens it, and the
 * game's own Take in the open book picks it up.
 *
 * The server gave the book away as soon as E was pressed. Now that press opens
 * it in the player's game, and only a book taken from there goes through the
 * normal pick up, theft included. Spell tomes and what players wrote are
 * picked up as before: those are read from the inventory.
 */
'use strict';

const MODULE_ID = 'book-reading';
const PROPERTY = 'obReadBook';
const EVENT = '_obBookTaken';
/** The book opening in the player's game comes back as another activation. */
const ECHO_MS = 2000;
const CLEAR_MS = 4000;
/** An open book left on the table for longer is not taken any more. */
const READ_MS = 30 * 60000;
const REACH = 600;
/** BOOK DATA flags, first byte: it teaches a spell. */
const TEACHES_SPELL = 0x04;

const UPDATE_OWNER_SNIPPET = `
  var v = ctx.value;
  if (!v || ctx.state.obBookSeq === v.seq) return;
  ctx.state.obBookSeq = v.seq;
  var ref = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(ctx.getFormIdInClientFormat(v.ref)));
  var base = ref ? ref.getBaseObject() : null;
  if (!base) return;
  ctx.sp.storage['obBook'] = { ref: v.ref, base: base.getFormID(), closed: 0 };
  ref.activate(ctx.sp.Game.getPlayer(), true);
`;

const SOURCE_SNIPPET = `
  var sp = ctx.sp;
  sp.on('containerChanged', function (e) {
    var b = sp.storage['obBook'];
    if (!b || !e || e.oldContainer || !e.newContainer || !e.baseObj) return;
    if (e.newContainer.getFormID() !== 0x14 || e.baseObj.getFormID() !== b.base) return;
    if (b.closed && Date.now() - b.closed > 1500) return;
    sp.storage['obBook'] = null;
    ctx.sendEvent({ ref: b.ref });
  });
  sp.on('menuClose', function (e) {
    var b = sp.storage['obBook'];
    if (b && e && e.name === 'Book Menu') b.closed = Date.now();
  });
`;

let _deps = null;
let _seq = 0;
/** actorId -> { refId, at } */
const _open = new Map();
/** baseId -> it is read where it lies */
const _reads = new Map();
/** Picked up right now: that press is not for reading. */
let _taking = 0;

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    commands: require('./commands'),
    activationEvents: require('./core/activation-events'),
    isWritten: (baseId) => require('./written-texts-service').isWritten(baseId),
    now: Date.now,
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

function isRead(baseId) {
  if (!_reads.has(baseId)) {
    let reads = false;
    try {
      const { record } = deps().mp().lookupEspmRecordById(baseId);
      const data = record.type === 'BOOK' && record.fields.find((f) => f.type === 'DATA');
      reads = Boolean(data) && !(Buffer.from(data.data)[0] & TEACHES_SPELL);
    } catch { return false; }
    _reads.set(baseId, reads);
  }
  return _reads.get(baseId) && !deps().isWritten(baseId);
}

function isReadable(refId) {
  try {
    const api = deps().mp();
    return isRead(api.getIdFromDesc(api.get(refId, 'baseDesc')) >>> 0);
  } catch { return false; }
}

function handleActivation(targetId, casterId) {
  const refId = Number(targetId) >>> 0;
  const actorId = Number(casterId) >>> 0;
  if (!refId || !actorId || refId === _taking || !isReadable(refId)) return undefined;
  const d = deps();
  const c = d.commands.getActiveCharacterData(actorId);
  if (!c || !c.characterId) return undefined;
  const now = d.now();
  const last = _open.get(actorId);
  if (last && last.refId === refId && now - last.at < ECHO_MS) return false;
  const api = d.mp();
  _open.set(actorId, { refId, at: now });
  api.set(actorId, PROPERTY, { seq: ++_seq, ref: refId });
  const sent = _seq;
  // Gone before a later login could open it again.
  const timer = setTimeout(() => {
    try { const v = api.get(actorId, PROPERTY); if (v && v.seq === sent) api.set(actorId, PROPERTY, null); } catch { /* the player left */ }
  }, CLEAR_MS);
  if (timer.unref) timer.unref();
  return false;
}

/** Taken in the open book: the same pick up as any other item. */
function onTaken(actor, report) {
  const actorId = Number(actor) >>> 0;
  const refId = Number(report && report.ref) >>> 0;
  const open = _open.get(actorId);
  const d = deps();
  if (!open || open.refId !== refId || d.now() - open.at > READ_MS) return;
  _open.delete(actorId);
  const api = d.mp();
  const ref = (id) => ({ type: 'form', desc: api.getDescFromId(id) });
  _taking = refId;
  try {
    const a = api.get(actorId, 'locationalData');
    const b = api.get(refId, 'locationalData');
    if (a.cellOrWorldDesc !== b.cellOrWorldDesc || Math.hypot(...a.pos.map((n, i) => n - b.pos[i])) > REACH) return;
    api.callPapyrusFunction('method', 'ObjectReference', 'Activate', ref(refId), [ref(actorId), false]);
  } catch (err) {
    d.logger.error(`[book-reading] 0x${refId.toString(16)} could not be taken:`, err.message);
  } finally {
    _taking = 0;
  }
}

function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
  }
  if (api && typeof api.makeEventSource === 'function') {
    api.makeEventSource(EVENT, SOURCE_SNIPPET);
    api[EVENT] = onTaken;
  }
  d.activationEvents.subscribe(MODULE_ID, handleActivation, { first: true });
}

function shutdown() {
  const d = deps();
  d.activationEvents.unsubscribe(MODULE_ID);
  const api = d.mp();
  if (api && api[EVENT]) api[EVENT] = undefined;
  _open.clear();
  _reads.clear();
}

module.exports = { MODULE_ID, PROPERTY, EVENT, UPDATE_OWNER_SNIPPET, SOURCE_SNIPPET, ECHO_MS, configure, initialize, shutdown, isReadable, handleActivation, onTaken };
