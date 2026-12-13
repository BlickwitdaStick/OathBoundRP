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
 */
'use strict';

const ORIGINAL = '__obGetActorsByProfileId';
const _reported = new Set();
/** Bodies found deleted. The server prints a full error each time one is
 * looked up, so each is looked up once (deleted forms do not come back). */
const _gone = new Set();

function exists(api, id) {
  if (_gone.has(id >>> 0)) return false;
  try {
    api.get(id, 'isDisabled');
    return true;
  } catch (err) {
    const gone = /doesn't exist|does not exist/i.test(String(err && err.message));
    if (gone) _gone.add(id >>> 0);
    return !gone;
  }
}

function install(api = (typeof mp !== 'undefined' ? mp : null), logger = console) {
  if (!api || typeof api.getActorsByProfileId !== 'function') return false;
  const original = api[ORIGINAL] || api.getActorsByProfileId;
  const wrapped = function getLiveActorsByProfileId(profileId) {
    const ids = original.call(api, profileId) || [];
    if (!profileId) return ids;
    return ids.filter((id) => {
      if (exists(api, id)) return true;
      const key = `${profileId}:${id}`;
      if (!_reported.has(key)) {
        _reported.add(key);
        logger.log(`[stale-actors] profile ${profileId}: body ${(id >>> 0).toString(16)} no longer exists; left out`);
      }
      return false;
    });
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

module.exports = { install, exists };
