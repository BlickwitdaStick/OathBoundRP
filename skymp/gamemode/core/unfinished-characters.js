/**
 * core/unfinished-characters.js
 *
 * A new character whose first race menu was never finished has no look and no
 * race, and cannot be played. When its player is gone (crash, game closed,
 * lost connection) it is removed, and its slot and name are free again.
 *
 * characters.look_state (migration v74) says how far a character got, so a
 * server restart does not lose it:
 *   0  never been in the race menu
 *   1  its first race menu is open, not finished yet
 *   2  finished; characters made before v74 count as finished
 *   3  being removed
 * Only state 1 is ever removed. The race menu opened again later (/racemenu)
 * leaves a finished character at 2.
 *
 * A player gone for less than GRACE_MS comes back to the race menu instead.
 * A character with a written sheet (apps/web /api/apply), or one that has
 * left the Hall of Order, is never removed either: the race menu opens again
 * at its next login (character-select-service.js).
 *
 * Without the v74 column nothing is tracked and nothing is removed.
 */
'use strict';

const purge = require('./character-purge');

const LOOK = Object.freeze({ NEW: 0, IN_MENU: 1, DONE: 2, REMOVING: 3 });
const TICK_MS = 5000;
/** How long a player may be gone before the character is removed. */
const GRACE_MS = 30 * 1000;
/** Lets the game's page finish loading before a message is shown. */
const NOTICE_DELAY_MS = 10 * 1000;

let _deps = null;
function deps() {
  if (_deps) return _deps;
  _deps = {
    db: { query: (...args) => require('../database').query(...args) },
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    notify: (actorId, text) => require('../commands').sendNotification(actorId, text),
    /** Forgets a character still held as online on a body nobody plays. */
    forgetOnline: (characterId) => {
      const commands = require('../commands');
      const actorId = commands.getActiveActorByCharacterId(characterId);
      if (actorId) commands.removeActiveCharacter(actorId);
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    now: () => Date.now(),
    logger: console
  };
  return _deps;
}

/** Tests swap the database, the SkyMP API and the rest here. */
function _setDeps(overrides) {
  _deps = { ...deps(), ...overrides };
}

/** characterId -> { actorId, baseline, goneSince, done, removing, removal } */
const _tracked = new Map();
let _timer = null;
let _loaded = false;
let _ticking = false;
let _loadFailed = false;

function isGone(err) {
  return /doesn't exist|does not exist/i.test(String(err && err.message));
}

/** The body's look as text; null when it has none, undefined when it cannot be read. */
function lookOf(actorId) {
  const m = deps().mp();
  if (!m) return undefined;
  if (!actorId) return null;
  try {
    const look = m.get(actorId, 'appearance');
    if (look === undefined) return undefined;
    return look === null ? null : JSON.stringify(look);
  } catch (err) {
    return isGone(err) ? null : undefined;
  }
}

/** True only when it is certain that nobody plays the body. */
function isOffline(actorId) {
  const m = deps().mp();
  if (!m) return false;
  if (!actorId) return true;
  try {
    return m.get(actorId, 'isOnline') === false;
  } catch (err) {
    return isGone(err);
  }
}

function track(characterId, entry) {
  _tracked.set(characterId, { actorId: 0, baseline: null, goneSince: null, done: false, removing: false, removal: null, ...entry });
}

/**
 * The character's race menu is about to open on `actorId`.
 * @returns {Promise<boolean>} true when it is its first one
 */
async function begin(characterId, actorId) {
  const id = Number(characterId);
  const body = actorId >>> 0;
  // A body left by a deleted character can already have a look.
  const baseline = lookOf(body) || null;
  try {
    const rows = await deps().db.query('SELECT look_state FROM characters WHERE id = ? LIMIT 1', [id]);
    const state = rows && rows[0] && rows[0].look_state != null ? Number(rows[0].look_state) : LOOK.DONE;
    if (state !== LOOK.NEW && state !== LOOK.IN_MENU) return false;
    if (state === LOOK.NEW) {
      await deps().db.query('UPDATE characters SET look_state = 1 WHERE id = ? AND look_state = 0', [id]);
    }
    const known = _tracked.get(id);
    if (known && known.actorId === body) known.goneSince = null;
    else track(id, { actorId: body, baseline });
    return true;
  } catch (err) {
    deps().logger.error(`[unfinished] Could not record the race menu of character ${id} (migration v74 run?):`, err.message);
    return false;
  }
}

/** Same, for a caller that only knows the body (race-menu-service.js). */
async function beginOnBody(actorId) {
  try {
    const rows = await deps().db.query('SELECT id FROM characters WHERE actor_id = ? LIMIT 1', [actorId >>> 0]);
    return rows && rows[0] ? await begin(rows[0].id, actorId) : false;
  } catch (err) {
    deps().logger.error(`[unfinished] Could not find the character on ${(actorId >>> 0).toString(16)}:`, err.message);
    return false;
  }
}

/**
 * The character has its look. Stored at once; a failed write is tried again
 * every tick, and the character is not removed meanwhile.
 */
async function finish(characterId) {
  const id = Number(characterId);
  const entry = _tracked.get(id);
  if (entry) entry.done = true;
  try {
    await deps().db.query('UPDATE characters SET look_state = 2 WHERE id = ? AND look_state IN (0, 1)', [id]);
    if (entry && _tracked.get(id) === entry) _tracked.delete(id);
    return true;
  } catch (err) {
    deps().logger.error(`[unfinished] Could not record that character ${id} is finished:`, err.message);
    return false;
  }
}

/** The server accepted a look from the race menu (mp.onUpdateAppearanceAttempt). */
async function onLookAccepted(actorId) {
  const body = actorId >>> 0;
  for (const [id, entry] of _tracked) {
    if (entry.actorId !== body) continue;
    await finish(id);
    showNotice(body);
  }
}

/**
 * The player is entering the world as this character. Waits out a removal
 * that has started; one that has not starts counting again.
 */
async function entering(characterId) {
  const entry = _tracked.get(Number(characterId));
  if (!entry) return;
  entry.goneSince = deps().now();
  if (entry.removal) await entry.removal;
}

async function remove(id, entry) {
  const { db, logger } = deps();
  if (!entry.removing) {
    const claimed = await db.query(
      `UPDATE characters SET look_state = 3, status = 'retired'
        WHERE id = ? AND look_state = 1 AND status = 'approved' AND tutorial_done = 0
          AND (biography IS NULL OR biography = '')`,
      [id]
    );
    if (!claimed || !claimed.affectedRows) {
      logger.log(`[unfinished] Character ${id} is kept: finished, already played, or it has a written sheet`);
      _tracked.delete(id);
      return false;
    }
    entry.removing = true;
  }
  const rows = await db.query('SELECT account_id, first_name, last_name FROM characters WHERE id = ? LIMIT 1', [id]);
  const row = rows && rows[0];
  if (row) {
    const name = `${row.first_name} ${row.last_name}`.trim();
    await db.query('UPDATE accounts SET login_notice = ? WHERE id = ?', [
      `${name} was removed: the game closed before their look was finished. The slot and the name are free again.`,
      row.account_id
    ]);
    try { deps().forgetOnline(id); } catch (err) { logger.error(`[unfinished] character ${id}:`, err.message); }
    await purge.deleteCharacterRow(db, id);
    const bodyRemoved = isOffline(entry.actorId) && purge.removeBody(deps().mp(), entry.actorId);
    logger.log(`[unfinished] Character ${id} (${name}, account ${row.account_id}) removed: its player left before finishing the race menu (body ${entry.actorId.toString(16)} ${bodyRemoved ? 'removed' : 'left'})`);
  }
  _tracked.delete(id);
  return true;
}

/** After a restart: the characters whose race menu was open when it stopped. */
async function load() {
  const rows = await deps().db.query('SELECT id, actor_id, look_state FROM characters WHERE look_state IN (1, 3)');
  for (const r of rows || []) {
    const id = Number(r.id);
    if (!_tracked.has(id)) track(id, { actorId: Number(r.actor_id) >>> 0, removing: Number(r.look_state) === LOOK.REMOVING });
  }
  _loaded = true;
}

async function tick() {
  if (_ticking || !deps().mp()) return;
  _ticking = true;
  try {
    if (!_loaded) await load();
    for (const [id, entry] of [..._tracked]) {
      if (entry.removing) {
        entry.removal = remove(id, entry);
      } else {
        const look = lookOf(entry.actorId);
        if (entry.done || (look && look !== entry.baseline)) { await finish(id); continue; }
        if (look === undefined || !isOffline(entry.actorId)) { entry.goneSince = null; continue; }
        if (entry.goneSince === null) entry.goneSince = deps().now();
        if (deps().now() - entry.goneSince < GRACE_MS) continue;
        entry.removal = remove(id, entry);
      }
      try {
        await entry.removal;
      } catch (err) {
        deps().logger.error(`[unfinished] Could not remove character ${id}, trying again:`, err.message);
      } finally {
        entry.removal = null;
      }
    }
  } catch (err) {
    if (!_loadFailed) deps().logger.error('[unfinished] Unfinished characters are not removed (migration v74 run?):', err.message);
    _loadFailed = true;
  } finally {
    _ticking = false;
  }
}

/** Tells the player on this body why a character of theirs is gone, once. */
function showNotice(actorId) {
  const body = actorId >>> 0;
  const t = deps().setTimeout(async () => {
    try {
      const rows = await deps().db.query(
        `SELECT a.id, a.login_notice, c.look_state FROM characters c JOIN accounts a ON a.id = c.account_id
          WHERE c.actor_id = ? AND a.login_notice IS NOT NULL LIMIT 1`,
        [body]
      );
      const row = rows && rows[0];
      // In the race menu nobody would see it: it is shown once that is done.
      if (!row || Number(row.look_state) === LOOK.IN_MENU || isOffline(body)) return;
      deps().notify(body, row.login_notice);
      await deps().db.query('UPDATE accounts SET login_notice = NULL WHERE id = ?', [row.id]);
    } catch (err) {
      deps().logger.error('[unfinished] Could not show a notice:', err.message);
    }
  }, NOTICE_DELAY_MS);
  if (t && typeof t.unref === 'function') t.unref();
}

/**
 * Characters that have a body but no look: stuck in the world without a race.
 * Changes nothing.
 */
async function listWithoutLook() {
  const rows = await deps().db.query(
    `SELECT c.id, c.first_name, c.last_name, c.account_id, c.actor_id, c.created_at, c.look_state, d.username
       FROM characters c LEFT JOIN discord_identities d ON d.account_id = c.account_id
      WHERE c.status = 'approved' AND c.actor_id IS NOT NULL ORDER BY c.id`
  );
  const m = deps().mp();
  return (rows || []).filter((r) => {
    try { return m.get(Number(r.actor_id) >>> 0, 'appearance') === null; } catch { return false; }
  });
}

function start() {
  const m = deps().mp();
  if (!m || _timer) return;
  m.onUpdateAppearanceAttempt = (actorId, _appearance, isAllowed) => {
    if (isAllowed) onLookAccepted(actorId).catch((err) => deps().logger.error('[unfinished]', err.message));
    return true;
  };
  _timer = setInterval(tick, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function stop() {
  if (_timer) clearInterval(_timer);
  _timer = null;
}

function _reset() {
  stop();
  _tracked.clear();
  _loaded = false;
  _loadFailed = false;
  _ticking = false;
}

module.exports = {
  LOOK, TICK_MS, GRACE_MS, NOTICE_DELAY_MS,
  begin, beginOnBody, finish, onLookAccepted, entering, showNotice, listWithoutLook,
  start, stop, tick, _setDeps, _reset, _tracked
};
