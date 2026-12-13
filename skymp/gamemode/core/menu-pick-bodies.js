/**
 * core/menu-pick-bodies.js — the body of the character picked on Skyrim's
 * main menu, known before the player connects.
 *
 * The server's login spawn asks for the account's bodies synchronously, so
 * the pick (accounts.next_character_id, written by the panel) is read from the
 * database every POLL_MS and kept here. core/stale-actor-filter.js lists that
 * body first, and the spawn loads it directly.
 */
'use strict';

const { MENU_PICK_TTL_MINUTES } = require('./character-roster');

const POLL_MS = 1500;
/** accountId (= profileId) → actorId */
let _bodies = new Map();
let _timer = null;

async function refresh(db) {
  const rows = await db.query(
    `SELECT a.id AS account_id, c.actor_id
       FROM accounts a JOIN characters c ON c.id = a.next_character_id AND c.account_id = a.id
      WHERE a.next_character_id IS NOT NULL AND c.actor_id IS NOT NULL
        AND a.next_character_at > DATE_SUB(NOW(), INTERVAL ${MENU_PICK_TTL_MINUTES} MINUTE)`
  );
  const next = new Map();
  for (const r of rows || []) {
    const actorId = Number(r.actor_id) >>> 0;
    if (actorId) next.set(Number(r.account_id), actorId);
  }
  _bodies = next;
  return next;
}

function bodyFor(profileId) {
  return _bodies.get(Number(profileId)) || null;
}

function start(db, logger = console) {
  if (_timer) return;
  let failing = false;
  const run = () => refresh(db).then(() => { failing = false; }).catch((err) => {
    if (!failing) logger.error('[menu-pick] could not read main-menu picks:', err.message);
    failing = true;
  });
  run();
  _timer = setInterval(run, POLL_MS);
  if (_timer.unref) _timer.unref();
}

function stop() {
  if (_timer) clearInterval(_timer);
  _timer = null;
}

module.exports = { POLL_MS, refresh, bodyFor, start, stop };
