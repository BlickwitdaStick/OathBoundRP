/**
 * core/stale-actor-filter.js — bodies that were deleted stay listed under
 * their account.
 *
 * After destroyActor (character wipe, retire, orphan cleanup) the server still
 * returns the deleted body from mp.getActorsByProfileId. Its own login spawn
 * (skymp5-server systems/spawn.ts) takes the first id of that list and enables
 * it: on a deleted body that throws, the player gets no body, and the client
 * gives up after 15 s with "technical difficulties". The death-service health
 * poll threw on the same ids every 2 s.
 *
 * The gamemode's `mp` is the same object the server's systems use, so this
 * wraps getActorsByProfileId once to leave out ids whose form is gone. A
 * profile with no live body left gets a new one, as a first login does.
 * Profile 0 (every NPC) is not filtered.
 *
 * The login spawn also loads that first body before the gamemode switches the
 * player to the character picked on the main menu: the game was pulled to
 * another body in the middle of a load and closed. A body set with
 * setPreferred (core/menu-pick-bodies.js) is listed first, so the spawn loads
 * the picked character's body and no switch is needed.
 */
'use strict';

const ORIGINAL = '__obGetActorsByProfileId';
const _reported = new Set();
/** Bodies found deleted → when. The server prints a full error each time
 * one is looked up, so the answer is kept for a while; not for ever: the
 * server gives a deleted body's id to the next body it creates. */
const _gone = new Map();
const GONE_TTL_MS = 30 * 1000;
/** profileId → the body to list first, or null. */
let _preferred = () => null;

function setPreferred(fn) {
  _preferred = typeof fn === 'function' ? fn : () => null;
}

/** id → isDisabled from the last lookup. */
const _disabled = new Map();

function exists(api, id) {
  const at = _gone.get(id >>> 0);
  if (at !== undefined && Date.now() - at < GONE_TTL_MS) return false;
  _gone.delete(id >>> 0);
  try {
    _disabled.set(id >>> 0, api.get(id, 'isDisabled') === true);
    return true;
  } catch (err) {
    const gone = /doesn't exist|does not exist/i.test(String(err && err.message));
    if (gone) _gone.set(id >>> 0, Date.now());
    return !gone;
  }
}

function install(api = (typeof mp !== 'undefined' ? mp : null), logger = console) {
  if (!api || typeof api.getActorsByProfileId !== 'function') return false;
  const original = api[ORIGINAL] || api.getActorsByProfileId;
  const wrapped = function getLiveActorsByProfileId(profileId) {
    const ids = original.call(api, profileId) || [];
    if (!profileId) return ids;
    const live = ids.filter((id) => {
      if (exists(api, id)) return true;
      const key = `${profileId}:${id}`;
      if (!_reported.has(key)) {
        _reported.add(key);
        logger.log(`[stale-actors] profile ${profileId}: body ${(id >>> 0).toString(16)} no longer exists; left out`);
      }
      return false;
    });
    let first = null;
    try { first = _preferred(profileId); } catch (_) { first = null; }
    // The picked body first; with no pick known yet (the panel's pick is
    // read every POLL_MS), a body still enabled: only the character played
    // last keeps one, the others are disabled when the player switches.
    const rank = (id) => {
      if (first != null && (id >>> 0) === (first >>> 0)) return 0;
      return _disabled.get(id >>> 0) === false ? 1 : 2;
    };
    return live
      .map((id, i) => ({ id, i, r: rank(id) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((e) => e.id);
  };
  // The server's method is read-only: plain assignment throws. Never let
  // that stop the gamemode from loading.
  try {
    Object.defineProperty(api, ORIGINAL, { value: original, configurable: true, writable: true });
    Object.defineProperty(api, 'getActorsByProfileId', { value: wrapped, configurable: true, writable: true });
    const ok = api.getActorsByProfileId === wrapped;
    logger.log(ok ? "[stale-actors] deleted bodies are left out of account actor lists" : "[stale-actors] could not wrap getActorsByProfileId; deleted bodies stay listed");
    return ok;
  } catch (err) {
    logger.log(`[stale-actors] could not wrap getActorsByProfileId (${err.message}); deleted bodies stay listed`);
    return false;
  }
}

module.exports = { install, exists, setPreferred };
