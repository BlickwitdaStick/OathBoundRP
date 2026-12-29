/**
 * trade-service.js — trading between two players, through the trade menu.
 *
 * E on a player (look-keys-service.js), the "Propose a trade" interaction or
 * /trade <player#> sends an invite; the other player gets an Accept/Decline
 * prompt. Accepting opens the trade menu (skymp/ui/trade-panel.js) for both.
 *
 * In the menu each side offers stacks from their real game inventory and an
 * amount of gold. Then:
 *
 *   1. Both press "Lock offer". A locked side cannot change its offer.
 *   2. Once both are locked, both press "Accept". The swap happens on the
 *      second accept.
 *
 * Any change to either offer unlocks both sides and clears both accepts, so
 * nobody can be shown one offer and accept another.
 *
 * The swap:
 *   - everything is checked again (both online with the same characters,
 *     close enough, allowed to trade, items still carried, gold on hand);
 *   - one DB transaction moves the gold (characters.gold + gold ledger), moves
 *     the server's item record (character_inventory) for the part of each
 *     stack the server knows about, and writes the trade_log row;
 *   - inside that transaction, with no await in between, both game
 *     inventories are read, checked and written (mp.set 'inventory'), so the
 *     items move with their tempering, enchantments and names; if anything is
 *     missing the transaction is rolled back and nothing moves;
 *   - then the commit. Gold in the game inventory follows the balance through
 *     core/economy-physical-sync.js.
 *
 * Offers are only intentions in memory: nothing is held while the menu is
 * open, so a crash or a disconnect has nothing to give back.
 *
 * The trade cancels when either player walks more than KEEP_RANGE away,
 * disconnects, closes the menu, or leaves it idle for SESSION_TTL_MS.
 */

'use strict';

const crypto = require('crypto');

const MODULE = 'trade';

/** E key range (look-keys-service PLAYER_RANGE): ~4 m to start a trade. */
const OPEN_RANGE = 300;
/** ~6 m: walk farther than this and the trade is cancelled. */
const KEEP_RANGE = 450;
/** Kept for older callers: the range a trade can be proposed from. */
const TRADE_RANGE = OPEN_RANGE;

const INVITE_TTL_MS = 45 * 1000;
const SESSION_TTL_MS = 5 * 60 * 1000;
const WATCH_MS = 1000;

const MAX_ITEMS_PER_SIDE = 12;
/** Stacks listed in the menu. More than this is a warehouse, not a trade. */
const MAX_INVENTORY_LIST = 200;
const MAX_GOLD = 2147483647;

/** Gold001: gold is offered with the gold field, never as an item. */
const GOLD_BASE_ID = 0x0000000f;

/** Inventory entry fields that are not part of what the item is. */
const NOT_IDENTITY = new Set(['baseId', 'count', 'worn', 'wornLeft']);

const STATES = Object.freeze({
  REQUESTED: 'REQUESTED',
  ACTIVE: 'ACTIVE',
  COMMITTING: 'COMMITTING',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED'
});

// ─────────────────────────────────────────────────────────────────────────────
// Dependencies
// ─────────────────────────────────────────────────────────────────────────────

let _deps = null;
let _timer = null;
let _itemIndex = null;

function _mp() {
  return typeof mp !== 'undefined' ? mp : null;
}

function _defaultDeps() {
  const commands = require('./commands');
  const rangeUtils = require('./core/range-utils');
  const actionPolicy = require('./core/action-policy');
  const transactionService = require('./core/transaction-service');
  const browserModal = require('./core/browser-modal');
  return {
    db: require('./database'),
    tx: transactionService.tx,
    getGold: (characterId) => transactionService.getGold(characterId),
    getCharacter: (actorId) => commands.getActiveCharacterData(actorId),
    nameFor: (actorId, observerId) => {
      try { return commands.getDisplayNameForObserver(actorId, observerId) || 'Someone'; } catch { return 'Someone'; }
    },
    notify: (actorId, message) => commands.sendNotification(actorId, message),
    sendChoice: (actorId, payload) => commands.sendChoice(actorId, payload),
    sendModal: (actorId, type, data) => browserModal.pushModal(actorId, type, data),
    emote: (actorId, text) => commands.broadcastProximityMessage(actorId, text, 500),
    setBrowserFocus: (actorId, focused) => {
      const api = _mp();
      if (!api || !actorId) return;
      try {
        if (focused) api.set(actorId, 'browserVisible', true);
        api.set(actorId, 'browserFocused', Boolean(focused));
      } catch { /* the player left */ }
    },
    distance: (a, b) => (typeof mp === 'undefined' ? 0 : rangeUtils.distanceBetween(a, b)),
    canTrade: (characterId, actorId, targetActorId) =>
      actionPolicy.canPerform(characterId, 'trade', { actorId, targetActorId }),
    getInventory: (actorId) => {
      const api = _mp();
      if (!api) return null;
      const inv = api.get(actorId, 'inventory');
      return inv && Array.isArray(inv.entries) ? inv : { entries: [] };
    },
    setInventory: (actorId, inv) => _mp().set(actorId, 'inventory', inv),
    shownName: (actorId, baseId, name) => require('./spell-tomes-service').shownName(actorId, baseId, name),
    itemInfo: (baseId) => {
      const mixed = require('./core/form-names').ownName(baseId);
      if (mixed) return { name: mixed, type: 'ALCH' };
      return _itemIndex ? _itemIndex.get(baseId >>> 0) || null : null;
    },
    now: () => Date.now(),
    setInterval: (fn, ms) => { const h = setInterval(fn, ms); if (h.unref) h.unref(); return h; },
    clearInterval: (h) => clearInterval(h),
    logger: console
  };
}

/** Swap any dependency (tests). Missing ones keep their default. */
function configure(overrides = {}) {
  _deps = { ..._defaultDeps(), ...overrides };
  return _deps;
}

function deps() {
  return _deps || configure();
}

/** Builds the item name index in the background; names fall back until it is ready. */
function _buildItemIndex() {
  try {
    const recordIndex = require('./core/plugin-record-index');
    const index = recordIndex.createRecordIndex({ types: recordIndex.ITEM_TYPES, label: 'trade item' });
    index.get().then((built) => {
      if (!built) return;
      const map = new Map();
      for (const e of built.entries) map.set(e.id >>> 0, { name: e.name || e.editorId || '', type: e.type });
      _itemIndex = map;
    }).catch(() => {});
  } catch (err) {
    deps().logger.error('[trade] item names unavailable:', err.message);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Inventory helpers (pure)
// ─────────────────────────────────────────────────────────────────────────────

/** What makes two entries the same item: base id plus tempering, enchantment, name, soul, poison. */
function stackKey(entry) {
  const extra = Object.keys(entry || {})
    .filter((k) => !NOT_IDENTITY.has(k) && entry[k] !== undefined && entry[k] !== null)
    .sort()
    .map((k) => `${k}=${JSON.stringify(entry[k])}`);
  return `${(entry.baseId >>> 0).toString(16)}${extra.length ? '|' + extra.join(',') : ''}`;
}

function _tradeable(entry) {
  return entry && Number.isInteger(entry.baseId) && entry.count > 0
    && (entry.baseId >>> 0) !== GOLD_BASE_ID && !entry.worn && !entry.wornLeft;
}

/**
 * Tradeable stacks in a game inventory, merged by stackKey. Worn items and
 * gold are left out.
 * @returns {Map<string, {key: string, baseId: number, count: number, sample: object}>}
 */
function tradeableStacks(inv) {
  const out = new Map();
  for (const entry of (inv && inv.entries) || []) {
    if (!_tradeable(entry)) continue;
    const key = stackKey(entry);
    const have = out.get(key);
    if (have) have.count += entry.count;
    else out.set(key, { key, baseId: entry.baseId >>> 0, count: entry.count, sample: entry });
  }
  return out;
}

/**
 * Moves offered stacks from one inventory to another. Returns new inventories
 * and never changes the ones given.
 * @param {object} fromInv
 * @param {object} toInv
 * @param {Array<{key: string, count: number}>} offers
 * @returns {{ok: true, from: object, to: object} | {ok: false, key: string}}
 */
function moveStacks(fromInv, toInv, offers) {
  const from = ((fromInv && fromInv.entries) || []).map((e) => ({ ...e }));
  const to = ((toInv && toInv.entries) || []).map((e) => ({ ...e }));
  for (const offer of offers) {
    let left = offer.count;
    let sample = null;
    for (const e of from) {
      if (left <= 0) break;
      if (!_tradeable(e) || stackKey(e) !== offer.key) continue;
      sample = sample || e;
      const take = Math.min(e.count, left);
      e.count -= take;
      left -= take;
    }
    if (left > 0 || !sample) return { ok: false, key: offer.key };
    const same = to.find((e) => _tradeable(e) && stackKey(e) === offer.key);
    if (same) {
      same.count += offer.count;
    } else {
      const given = { ...sample, count: offer.count };
      delete given.worn;
      delete given.wornLeft;
      to.push(given);
    }
  }
  return {
    ok: true,
    from: { ...fromInv, entries: from.filter((e) => e.count > 0) },
    to: { ...toInv, entries: to }
  };
}

function itemName(baseId, sample) {
  if (sample && typeof sample.name === 'string' && sample.name.trim()) return sample.name.trim();
  const info = deps().itemInfo(baseId);
  if (info && info.name) return info.name;
  return `Item 0x${(baseId >>> 0).toString(16).toUpperCase()}`;
}

function itemType(baseId) {
  const info = deps().itemInfo(baseId);
  return info ? info.type : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Sessions
// ─────────────────────────────────────────────────────────────────────────────

/** @type {Map<string, object>} */
const _sessions = new Map();
/** @type {Map<number, string>} actorId → sessionId */
const _byActor = new Map();
let _seq = 0;

function notify(actorId, message) {
  deps().notify(actorId, message);
}

function sessionOf(actorId) {
  const id = _byActor.get(actorId);
  if (!id) return null;
  const session = _sessions.get(id);
  if (!session) {
    _byActor.delete(actorId);
    return null;
  }
  if (_expired(session)) {
    end(session, STATES.EXPIRED, 'The trade expired.');
    return null;
  }
  return session;
}

function _expired(session) {
  if (session.state === STATES.COMMITTING) return false;
  const ttl = session.state === STATES.REQUESTED ? INVITE_TTL_MS : SESSION_TTL_MS;
  return deps().now() - session.touchedAt > ttl;
}

function sidesOf(session, actorId) {
  return session.a.actorId === actorId
    ? { me: session.a, other: session.b }
    : { me: session.b, other: session.a };
}

function _side(actorId, characterId) {
  return { actorId, characterId, items: new Map(), gold: 0, locked: false, accepted: false };
}

/** Ends a session, closes both menus and tells both players why. */
function end(session, state, message) {
  session.state = state;
  _sessions.delete(session.id);
  for (const side of [session.a, session.b]) {
    if (_byActor.get(side.actorId) === session.id) _byActor.delete(side.actorId);
    if (side.gone) continue;
    if (session.opened) {
      deps().sendModal(side.actorId, 'trade:close', { message: message || '' });
      deps().setBrowserFocus(side.actorId, false);
    } else if (side === session.b) {
      // The offer is still on their screen.
      deps().sendModal(side.actorId, 'choice:close', { acceptEvent: 'trade:accept' });
      deps().setBrowserFocus(side.actorId, false);
    }
    if (message) notify(side.actorId, message);
  }
}

/** Any change to an offer: new version, both sides unlocked, both accepts cleared. */
function changed(session) {
  session.version += 1;
  session.touchedAt = deps().now();
  for (const side of [session.a, session.b]) {
    side.locked = false;
    side.accepted = false;
  }
}

function _within(a, b, range) {
  const d = deps().distance(a, b);
  return d !== null && d !== undefined && Number.isFinite(d) && d <= range;
}

function _policy(side, otherActorId) {
  try {
    const verdict = deps().canTrade(side.characterId, side.actorId, otherActorId);
    return verdict && verdict.allowed === false ? (verdict.reason || 'You cannot trade right now.') : null;
  } catch {
    return null;
  }
}

function _inventoryOf(actorId) {
  try {
    return deps().getInventory(actorId);
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Menu payloads
// ─────────────────────────────────────────────────────────────────────────────

function _offerView(side, viewerId) {
  return {
    gold: side.gold,
    items: [...side.items.values()].map((it) => ({ key: it.key, baseId: it.baseId, name: deps().shownName(viewerId, it.baseId, it.name), count: it.count })),
    locked: side.locked,
    accepted: side.accepted
  };
}

function _inventoryView(actorId) {
  const stacks = [...tradeableStacks(_inventoryOf(actorId)).values()]
    .map((s) => ({ key: s.key, baseId: s.baseId, name: deps().shownName(actorId, s.baseId, itemName(s.baseId, s.sample)), type: itemType(s.baseId), count: s.count }))
    .sort((x, y) => x.name.localeCompare(y.name));
  return stacks.slice(0, MAX_INVENTORY_LIST);
}

async function _payload(session, actorId, withInventory) {
  const { me, other } = sidesOf(session, actorId);
  const payload = {
    version: session.version,
    partner: deps().nameFor(other.actorId, actorId),
    you: _offerView(me, actorId),
    them: _offerView(other, actorId),
    maxItems: MAX_ITEMS_PER_SIDE
  };
  if (withInventory) {
    payload.inventory = _inventoryView(actorId);
    try { payload.goldOnHand = Number(await deps().getGold(me.characterId)) || 0; } catch { payload.goldOnHand = 0; }
  }
  return payload;
}

async function push(session, opts = {}) {
  for (const side of [session.a, session.b]) {
    const withInventory = opts.inventoryFor === 'both' || opts.inventoryFor === side.actorId;
    const data = await _payload(session, side.actorId, withInventory);
    if (!_sessions.has(session.id)) return;
    deps().sendModal(side.actorId, opts.type || 'trade:update', data);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Flow
// ─────────────────────────────────────────────────────────────────────────────

function requestTrade(actorId, targetActorId) {
  const me = deps().getCharacter(actorId);
  if (!me) return false;

  if (!Number.isSafeInteger(targetActorId) || targetActorId <= 0 || targetActorId === actorId) {
    notify(actorId, 'Invalid target.');
    return false;
  }
  const them = deps().getCharacter(targetActorId);
  if (!them) {
    notify(actorId, 'That person is not available.');
    return false;
  }

  const mine = sessionOf(actorId);
  if (mine) {
    const { other } = sidesOf(mine, actorId);
    if (mine.state === STATES.ACTIVE && other.actorId === targetActorId) {
      // Already trading with them: bring the menu back.
      _open(mine, actorId);
      return true;
    }
    notify(actorId, 'You are already in a trade.');
    return false;
  }
  if (sessionOf(targetActorId)) {
    notify(actorId, 'That person is already in a trade.');
    return false;
  }
  if (!_within(actorId, targetActorId, OPEN_RANGE)) {
    notify(actorId, 'Get closer first.');
    return false;
  }
  const blocked = _policy({ characterId: me.characterId, actorId }, targetActorId);
  if (blocked) {
    notify(actorId, blocked);
    return false;
  }

  _seq += 1;
  const t = deps().now();
  const session = {
    id: `trade-${t.toString(36)}-${_seq}`,
    state: STATES.REQUESTED,
    version: 0,
    opened: false,
    createdAt: t,
    touchedAt: t,
    a: _side(actorId, me.characterId),
    b: _side(targetActorId, them.characterId)
  };
  _sessions.set(session.id, session);
  _byActor.set(actorId, session.id);
  _byActor.set(targetActorId, session.id);

  notify(actorId, `You offer to trade with ${deps().nameFor(targetActorId, actorId)}.`);
  deps().sendChoice(targetActorId, {
    title: 'Trade',
    message: `${deps().nameFor(actorId, targetActorId)} wants to trade with you.`,
    acceptLabel: 'Trade',
    denyLabel: 'Decline',
    acceptEvent: 'trade:accept',
    denyEvent: 'trade:decline',
    eventData: {}
  });
  // The buttons need the cursor.
  deps().setBrowserFocus(targetActorId, true);
  return true;
}

function acceptTrade(actorId) {
  const session = sessionOf(actorId);
  if (!session || session.state !== STATES.REQUESTED) {
    notify(actorId, 'No trade offer is waiting for you.');
    return false;
  }
  if (session.a.actorId === actorId) {
    notify(actorId, 'Waiting for the other person to accept.');
    return false;
  }
  if (!_within(session.a.actorId, session.b.actorId, KEEP_RANGE)) {
    end(session, STATES.CANCELLED, 'Trade cancelled: you are too far apart.');
    return false;
  }
  for (const [side, other] of [[session.a, session.b], [session.b, session.a]]) {
    const blocked = _policy(side, other.actorId);
    if (blocked) {
      end(session, STATES.CANCELLED, `Trade cancelled: ${blocked}`);
      return false;
    }
  }

  session.state = STATES.ACTIVE;
  session.touchedAt = deps().now();
  session.opened = true;
  _open(session, session.a.actorId);
  _open(session, session.b.actorId);
  deps().emote(session.a.actorId, '* holds out a hand, offering a deal.');
  return true;
}

function declineTrade(actorId) {
  const session = sessionOf(actorId);
  if (!session || session.state !== STATES.REQUESTED || session.b.actorId !== actorId) return false;
  end(session, STATES.CANCELLED);
  notify(session.a.actorId, `${deps().nameFor(actorId, session.a.actorId)} declined the trade.`);
  notify(actorId, 'You declined the trade.');
  return true;
}

/** Sends the full menu (with inventory) to one side; focus follows once the page has drawn it. */
async function _open(session, actorId) {
  deps().setBrowserFocus(actorId, false);
  const data = await _payload(session, actorId, true);
  if (!_sessions.has(session.id)) return;
  deps().sendModal(actorId, 'trade:open', data);
}

function _activeFor(actorId) {
  const session = sessionOf(actorId);
  if (!session || session.state !== STATES.ACTIVE) {
    notify(actorId, 'You are not in an open trade.');
    return null;
  }
  return session;
}

/**
 * Sets how many of one stack this side offers (0 takes it off).
 * @param {number} actorId
 * @param {string} key  stackKey from the menu's inventory list
 * @param {number} count
 */
async function offerItem(actorId, key, count) {
  const session = _activeFor(actorId);
  if (!session) return false;
  const { me } = sidesOf(session, actorId);
  if (me.locked) {
    notify(actorId, 'Unlock your offer to change it.');
    return false;
  }
  if (typeof key !== 'string' || !key || key.length > 512) return false;
  if (!Number.isSafeInteger(count) || count < 0) {
    notify(actorId, 'Invalid amount.');
    return false;
  }

  if (count === 0) {
    if (!me.items.delete(key)) return false;
  } else {
    const stack = tradeableStacks(_inventoryOf(actorId)).get(key);
    if (!stack) {
      notify(actorId, 'You do not carry that, or you are wearing it.');
      await push(session, { inventoryFor: actorId });
      return false;
    }
    if (!me.items.has(key) && me.items.size >= MAX_ITEMS_PER_SIDE) {
      notify(actorId, `At most ${MAX_ITEMS_PER_SIDE} different items per side.`);
      return false;
    }
    if (stack.count < count) {
      notify(actorId, `You only carry ${stack.count}.`);
      return false;
    }
    me.items.set(key, { key, baseId: stack.baseId, name: itemName(stack.baseId, stack.sample), count });
  }

  changed(session);
  await push(session);
  return true;
}

async function offerGold(actorId, amount) {
  const session = _activeFor(actorId);
  if (!session) return false;
  const { me } = sidesOf(session, actorId);
  if (me.locked) {
    notify(actorId, 'Unlock your offer to change it.');
    return false;
  }
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_GOLD) {
    notify(actorId, 'Invalid amount.');
    return false;
  }
  if (amount === me.gold) return true;
  if (amount > 0) {
    const have = Number(await deps().getGold(me.characterId)) || 0;
    if (have < amount) {
      notify(actorId, `You only have ${have} gold.`);
      return false;
    }
  }
  if (!_sessions.has(session.id) || session.state !== STATES.ACTIVE) return false;
  me.gold = amount;
  changed(session);
  await push(session);
  return true;
}

/** Checks one side's offer against what they carry right now. Returns the problem, or null. */
async function _checkOffer(side) {
  if (side.items.size > 0) {
    const stacks = tradeableStacks(_inventoryOf(side.actorId));
    for (const it of side.items.values()) {
      const s = stacks.get(it.key);
      if (!s || s.count < it.count) return `${it.count}× ${deps().shownName(0, it.baseId, it.name)} is no longer in the inventory`;
    }
  }
  if (side.gold > 0) {
    const have = Number(await deps().getGold(side.characterId)) || 0;
    if (have < side.gold) return `not enough gold for ${side.gold}`;
  }
  return null;
}

async function lockOffer(actorId) {
  const session = _activeFor(actorId);
  if (!session) return false;
  const { me, other } = sidesOf(session, actorId);
  if (me.locked) return true;
  if (me.items.size === 0 && me.gold === 0 && other.items.size === 0 && other.gold === 0) {
    notify(actorId, 'There is nothing to trade yet.');
    return false;
  }
  const version = session.version;
  const problem = await _checkOffer(me);
  if (!_sessions.has(session.id) || session.state !== STATES.ACTIVE || session.version !== version) return false;
  if (problem) {
    notify(actorId, `Cannot lock: ${problem}.`);
    await push(session, { inventoryFor: actorId });
    return false;
  }
  me.locked = true;
  session.touchedAt = deps().now();
  await push(session);
  return true;
}

async function unlockOffer(actorId) {
  const session = _activeFor(actorId);
  if (!session) return false;
  const { me } = sidesOf(session, actorId);
  if (!me.locked) return true;
  me.locked = false;
  session.a.accepted = false;
  session.b.accepted = false;
  session.touchedAt = deps().now();
  await push(session);
  return true;
}

/** The final accept. Both sides locked, both accept the same version: the swap runs. */
async function confirmTrade(actorId) {
  const session = _activeFor(actorId);
  if (!session) return false;
  const { me, other } = sidesOf(session, actorId);
  if (!me.locked || !other.locked) {
    notify(actorId, 'Both offers must be locked first.');
    return false;
  }
  me.accepted = true;
  session.touchedAt = deps().now();
  if (!other.accepted) {
    await push(session);
    return true;
  }
  return commitTrade(session);
}

function cancelTrade(actorId, message = 'The trade was cancelled.') {
  const session = sessionOf(actorId);
  if (!session) return false;
  if (session.state === STATES.COMMITTING) {
    notify(actorId, 'The trade is already being closed.');
    return false;
  }
  end(session, STATES.CANCELLED, message);
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// The swap
// ─────────────────────────────────────────────────────────────────────────────

function _offers(side) {
  return [...side.items.values()].map((it) => ({ key: it.key, baseId: it.baseId, count: it.count, name: it.name }));
}

/**
 * Builds both new game inventories from what the players carry right now.
 * Synchronous on purpose: called inside the DB transaction, right before the writes.
 */
function _planSwap(session) {
  const invA = _inventoryOf(session.a.actorId);
  const invB = _inventoryOf(session.b.actorId);
  if (!invA || !invB) return { ok: false, reason: 'could not read an inventory.' };
  let a = invA;
  let b = invB;
  const offersA = _offers(session.a);
  const offersB = _offers(session.b);
  if (offersA.length) {
    const r = moveStacks(a, b, offersA);
    if (!r.ok) return { ok: false, reason: 'an offered item is no longer carried.' };
    a = r.from; b = r.to;
  }
  if (offersB.length) {
    const r = moveStacks(b, a, offersB);
    if (!r.ok) return { ok: false, reason: 'an offered item is no longer carried.' };
    b = r.from; a = r.to;
  }
  return { ok: true, before: { a: invA, b: invB }, after: { a, b } };
}

/** The commit failed after the items moved: each side gives back what it received. */
function _undoSwap(session) {
  const d = deps();
  try {
    let a = _inventoryOf(session.a.actorId);
    let b = _inventoryOf(session.b.actorId);
    const offersA = _offers(session.a);
    const offersB = _offers(session.b);
    if (offersA.length) {
      const r = moveStacks(b, a, offersA);
      if (r.ok) { b = r.from; a = r.to; }
    }
    if (offersB.length) {
      const r = moveStacks(a, b, offersB);
      if (r.ok) { a = r.from; b = r.to; }
    }
    d.setInventory(session.a.actorId, a);
    d.setInventory(session.b.actorId, b);
  } catch (err) {
    d.logger.error(`[trade] ${session.id}: could not undo the item swap:`, err.message);
  }
}

async function _logTrade(conn, session, transferId) {
  const where = (() => {
    try {
      const api = _mp();
      const loc = api ? api.get(session.a.actorId, 'locationalData') : null;
      if (!loc) return null;
      const cell = loc.cellOrWorldDesc || null;
      const pos = Array.isArray(loc.pos) ? loc.pos.map((n) => Math.round(n)).join(',') : '';
      return `${cell || '?'} ${pos}`.trim().slice(0, 128);
    } catch { return null; }
  })();
  const items = (side) => JSON.stringify(_offers(side).map(({ baseId, count, name }) => ({ baseId, count, name })));
  await conn.query(
    `INSERT INTO trade_log
      (transfer_id, char_a_id, char_b_id, items_a, items_b, gold_a, gold_b, location)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [transferId, session.a.characterId, session.b.characterId, items(session.a), items(session.b),
      session.a.gold, session.b.gold, where]
  );
}

/** Moves the part of a stack the server has on record, so its record follows the item. */
async function _moveRecord(conn, transferId, from, to, offer, d) {
  const [rows] = await conn.query(
    'SELECT count FROM character_inventory WHERE character_id = ? AND base_id = ? FOR UPDATE',
    [from.characterId, offer.baseId]
  );
  const known = rows.length ? Number(rows[0].count) || 0 : 0;
  const move = Math.min(known, offer.count);
  if (move <= 0) return;
  await d.tx.applyStackDelta(conn, 'character_inventory', from.characterId, offer.baseId, -move);
  await d.tx.applyStackDelta(conn, 'character_inventory', to.characterId, offer.baseId, move);
  const base = { baseId: offer.baseId, reason: 'trade', module: MODULE, transferId };
  await d.tx.recordInventoryLedger(conn, { ...base, characterId: from.characterId, delta: -move, counterpartyType: 'character', counterpartyRef: to.characterId });
  await d.tx.recordInventoryLedger(conn, { ...base, characterId: to.characterId, delta: move, counterpartyType: 'character', counterpartyRef: from.characterId });
}

async function _moveGold(conn, transferId, from, to, d) {
  if (!(from.gold > 0)) return;
  await d.tx.applyGoldDelta(conn, from.characterId, -from.gold);
  await d.tx.applyGoldDelta(conn, to.characterId, from.gold);
  const base = { reason: 'trade', module: MODULE, transferId };
  await d.tx.recordGoldLedger(conn, { ...base, characterId: from.characterId, delta: -from.gold, counterpartyType: 'character', counterpartyRef: to.characterId });
  await d.tx.recordGoldLedger(conn, { ...base, characterId: to.characterId, delta: from.gold, counterpartyType: 'character', counterpartyRef: from.characterId });
}

async function commitTrade(session) {
  const d = deps();
  session.state = STATES.COMMITTING;
  const fail = (reason) => {
    end(session, STATES.CANCELLED, `Trade cancelled: ${reason}`);
    return false;
  };

  for (const side of [session.a, session.b]) {
    const live = d.getCharacter(side.actorId);
    if (!live || live.characterId !== side.characterId) return fail('the other side left.');
  }
  if (!_within(session.a.actorId, session.b.actorId, KEEP_RANGE)) return fail('you are too far apart.');
  for (const [side, other] of [[session.a, session.b], [session.b, session.a]]) {
    const blocked = _policy(side, other.actorId);
    if (blocked) return fail(String(blocked).replace(/\.$/, '').toLowerCase() + '.');
  }
  for (const side of [session.a, session.b]) {
    const problem = await _checkOffer(side);
    if (problem) return fail(`${problem}.`);
  }

  const transferId = crypto.randomUUID();
  let conn;
  let swapped = false;
  try {
    conn = await d.db.getConnection();
    await conn.beginTransaction();

    // Both characters locked in id order, so two trades can never wait on each other.
    const ids = [session.a.characterId, session.b.characterId].sort((x, y) => x - y);
    await conn.query('SELECT id FROM characters WHERE id IN (?, ?) ORDER BY id FOR UPDATE', ids);

    await _moveGold(conn, transferId, session.a, session.b, d);
    await _moveGold(conn, transferId, session.b, session.a, d);
    for (const offer of _offers(session.a)) await _moveRecord(conn, transferId, session.a, session.b, offer, d);
    for (const offer of _offers(session.b)) await _moveRecord(conn, transferId, session.b, session.a, offer, d);
    await _logTrade(conn, session, transferId);

    // From here to the writes: no await, so the inventories cannot change underneath.
    const plan = _planSwap(session);
    if (!plan.ok) {
      await conn.rollback();
      return fail(plan.reason);
    }
    if (session.a.items.size || session.b.items.size) {
      d.setInventory(session.a.actorId, plan.after.a);
      try {
        d.setInventory(session.b.actorId, plan.after.b);
      } catch (err) {
        d.setInventory(session.a.actorId, plan.before.a);
        throw err;
      }
      swapped = true;
    }

    await conn.commit();
  } catch (err) {
    if (swapped) _undoSwap(session);
    try { if (conn) await conn.rollback(); } catch { /* already gone */ }
    const rule = /insufficient|not found|cap reached|does not own/i.test(err.message);
    if (!rule) d.logger.error(`[trade] ${session.id} failed:`, err.message);
    return fail(rule ? 'not enough gold or items.' : 'it could not be completed.');
  } finally {
    if (conn) conn.release();
  }

  end(session, STATES.COMPLETED, 'Deal closed.');
  d.emote(session.a.actorId, '* shakes hands, sealing the deal.');
  d.logger.log(`[trade] ${session.id} (${transferId}): char ${session.a.characterId} <-> char ${session.b.characterId} ` +
    `(${session.a.items.size} items + ${session.a.gold} gold / ${session.b.items.size} items + ${session.b.gold} gold)`);
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Watch, disconnect, shutdown
// ─────────────────────────────────────────────────────────────────────────────

/** Once a second: expired invites and trades, and players who walked away. */
function watch() {
  for (const session of [..._sessions.values()]) {
    if (session.state === STATES.COMMITTING) continue;
    if (_expired(session)) {
      end(session, STATES.EXPIRED, session.state === STATES.REQUESTED ? 'The trade offer expired.' : 'The trade expired.');
      continue;
    }
    if (session.state === STATES.ACTIVE && !_within(session.a.actorId, session.b.actorId, KEEP_RANGE)) {
      end(session, STATES.CANCELLED, 'Trade cancelled: you walked away.');
    }
  }
}

function onDisconnect(actorId) {
  const id = _byActor.get(actorId);
  if (!id) return;
  const session = _sessions.get(id);
  if (!session) {
    _byActor.delete(actorId);
    return;
  }
  if (session.state === STATES.COMMITTING) return;
  const { me, other } = sidesOf(session, actorId);
  me.gone = true;
  end(session, STATES.CANCELLED);
  notify(other.actorId, 'The other side left. Trade cancelled.');
}

function initialize() {
  if (_timer) deps().clearInterval(_timer);
  _timer = deps().setInterval(watch, WATCH_MS);
  if (!_itemIndex) _buildItemIndex();
}

function sweep() {
  if (_timer) deps().clearInterval(_timer);
  _timer = null;
  for (const session of [..._sessions.values()]) end(session, STATES.EXPIRED);
  _byActor.clear();
}

// ─────────────────────────────────────────────────────────────────────────────
// Surface
// ─────────────────────────────────────────────────────────────────────────────

function registerInteractions() {
  const interactionRegistry = require('./core/interaction-registry');
  interactionRegistry.register({
    id: 'trade.request',
    module: MODULE,
    target: interactionRegistry.TARGET_TYPES.PLAYER,
    label: 'Propose a trade',
    section: 'social',
    order: 20,
    distance: OPEN_RANGE,
    policyAction: 'trade',
    audit: interactionRegistry.AUDIT_LEVELS.TRACE,
    idempotent: false,
    canSee: async ctx => !sessionOf(ctx.actorId) && !sessionOf(ctx.target.actorId),
    execute: async ctx => {
      const ok = requestTrade(ctx.actorId, ctx.target.actorId);
      return { message: ok ? 'Trade offer sent.' : 'Could not propose a trade.' };
    }
  });
}

/** Buttons of the trade menu and the invite prompt (`trade:*`). */
async function handleUiEvent(actorId, uiEvent) {
  if (!uiEvent || typeof uiEvent.type !== 'string') return false;
  const data = uiEvent.data && typeof uiEvent.data === 'object' ? uiEvent.data : {};
  switch (uiEvent.type) {
    case 'trade:accept': return acceptTrade(actorId);
    case 'trade:decline': return declineTrade(actorId);
    case 'trade:shown': {
      const session = sessionOf(actorId);
      if (session && session.state === STATES.ACTIVE) deps().setBrowserFocus(actorId, true);
      return Boolean(session);
    }
    case 'trade:offer': return offerItem(actorId, data.key, Number(data.count));
    case 'trade:gold': return offerGold(actorId, Number(data.amount));
    case 'trade:lock': return lockOffer(actorId);
    case 'trade:unlock': return unlockOffer(actorId);
    case 'trade:confirm': return confirmTrade(actorId);
    case 'trade:refresh': {
      const session = _activeFor(actorId);
      if (!session) return false;
      await push(session, { inventoryFor: actorId });
      return true;
    }
    case 'trade:cancel':
    case 'trade:close':
      return cancelTrade(actorId);
    default:
      return false;
  }
}

function commandDefs() {
  return [
    {
      name: '/trade',
      description: '[Trade] Offer to trade with someone nearby',
      usage: '/trade <player#>',
      handler: (actorId, args) => {
        const target = Number.parseInt(String(args).trim().replace(/^0x/i, ''), 16);
        if (!Number.isSafeInteger(target)) return notify(actorId, 'Usage: /trade <player#>');
        requestTrade(actorId, target);
      }
    },
    {
      name: '/tradeaccept',
      description: '[Trade] Accept the trade offered to you',
      usage: '/tradeaccept',
      handler: (actorId) => acceptTrade(actorId)
    },
    {
      name: '/tradecancel',
      description: '[Trade] Cancel your trade',
      usage: '/tradecancel',
      handler: (actorId) => cancelTrade(actorId)
    }
  ];
}

function _reset() {
  for (const t of [..._sessions.keys()]) _sessions.delete(t);
  _byActor.clear();
  if (_timer && _deps) _deps.clearInterval(_timer);
  _timer = null;
  _deps = null;
}

module.exports = {
  STATES,
  OPEN_RANGE,
  KEEP_RANGE,
  TRADE_RANGE,
  SESSION_TTL_MS,
  INVITE_TTL_MS,
  MAX_ITEMS_PER_SIDE,
  GOLD_BASE_ID,

  configure,
  initialize,
  requestTrade,
  acceptTrade,
  declineTrade,
  offerItem,
  offerGold,
  lockOffer,
  unlockOffer,
  confirmTrade,
  cancelTrade,
  onDisconnect,
  watch,
  sweep,

  stackKey,
  tradeableStacks,
  moveStacks,

  registerInteractions,
  commandDefs,
  handleUiEvent,

  _sessions,
  _sessionOf: sessionOf,
  _reset
};
