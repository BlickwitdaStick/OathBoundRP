/**
 * Monitors the connection lifecycle, which the current SkyMP API only exposes through
 * polling. The whitelist check is asynchronous, so each connection has
 * its own session: an old response must never clean up a reconnection on the
 * same userId.
 */

const DEFAULT_MAX_USER_ID = 10;
const DEFAULT_MAX_PROFILE_ID = 50;
const DEFAULT_INTERVAL_MS = 2000;

/**
 * @param {number} value
 * @param {number} fallback
 * @returns {number}
 */
function positiveIntegerOr(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/**
 * @param {{
 *   mp: {isConnected: Function, getUserActor: Function, getActorsByProfileId: Function, kick: Function},
 *   whitelist: {checkWhitelist: Function},
 *   commands: {removeActiveCharacter: Function},
 *   playerPanel: {cleanup: Function},
 *   characterSelect?: {forget: Function},
 *   logger?: Pick<Console, 'log'|'warn'|'error'>,
 *   maxUserId?: number,
 *   maxProfileId?: number,
 *   intervalMs?: number
 *   now?: () => number
 * }} dependencies
 */
function createConnectionMonitor({
  mp,
  whitelist,
  commands,
  playerPanel,
  characterSelect = null,
  logger = console,
  maxUserId = DEFAULT_MAX_USER_ID,
  maxProfileId = DEFAULT_MAX_PROFILE_ID,
  intervalMs = DEFAULT_INTERVAL_MS,
  now = Date.now
}) {
  if (!mp || typeof mp.isConnected !== 'function' || typeof mp.getUserActor !== 'function' ||
    typeof mp.getActorsByProfileId !== 'function' || typeof mp.kick !== 'function') {
    throw new Error('[connection-monitor] invalid mp');
  }
  if (!whitelist || typeof whitelist.checkWhitelist !== 'function') {
    throw new Error('[connection-monitor] invalid whitelist');
  }
  if (!commands || typeof commands.removeActiveCharacter !== 'function') {
    throw new Error('[connection-monitor] invalid commands');
  }
  if (!playerPanel || typeof playerPanel.cleanup !== 'function') {
    throw new Error('[connection-monitor] invalid playerPanel');
  }

  const userLimit = positiveIntegerOr(maxUserId, DEFAULT_MAX_USER_ID);
  const profileLimit = positiveIntegerOr(maxProfileId, DEFAULT_MAX_PROFILE_ID);
  const pollingInterval = positiveIntegerOr(intervalMs, DEFAULT_INTERVAL_MS);
  /** @type {Map<number, {id: number, actorId: number|null, verificationPending: boolean, approved: boolean, rejected: boolean, cleaned: boolean, missingProfileReported: boolean}>} */
  const sessions = new Map();
  let nextSessionId = 1;
  let timer = null;
  const metrics = { connections: 0, disconnections: 0, approved: 0, rejected: 0, ticks: 0, maxTickMs: 0 };

  function findProfileId(actorId) {
    for (let profileId = 1; profileId <= profileLimit; profileId++) {
      const actors = mp.getActorsByProfileId(profileId);
      if (actors && actors.includes(actorId)) return profileId;
    }
    return null;
  }

  function isCurrent(userId, session) {
    return sessions.get(userId) === session;
  }

  function cleanup(userId, session, reason) {
    if (session.cleaned) return;
    session.cleaned = true;
    if (!session.actorId) return;

    try {
      if (characterSelect && typeof characterSelect.forget === 'function') {
        for (const id of session.actorIds || [session.actorId]) characterSelect.forget(id);
      }
      commands.removeActiveCharacter(session.actorId);
      playerPanel.cleanup(session.actorId);
    } catch (err) {
      logger.error(`[phase0] Error cleaning up ${reason} user ${userId}:`, err.message);
    }
  }

  function reject(userId, session, reason, kick) {
    if (!isCurrent(userId, session) || session.rejected) return;
    session.rejected = true;
    metrics.rejected++;
    if (kick) {
      try {
        mp.kick(userId);
      } catch (err) {
        logger.error(`[phase0] Failed to kick user ${userId}:`, err.message);
      }
    }
    cleanup(userId, session, reason);
  }

  function verify(userId, session, profileId) {
    session.verificationPending = true;
    Promise.resolve(whitelist.checkWhitelist(userId, profileId, session.actorId))
      .then(allowed => {
        if (!isCurrent(userId, session)) return;
        session.verificationPending = false;
        if (allowed) {
          session.approved = true;
          metrics.approved++;
          logger.log(`[phase0] User ${userId} successfully approved by database check.`);
          return;
        }
        logger.log(`[phase0] User ${userId} was rejected by database check.`);
        // checkWhitelist already requests the kick on known refusals. Here we only
        // guarantee the local cleanup without firing a second network action.
        reject(userId, session, 'rejected', false);
      })
      .catch(err => {
        if (!isCurrent(userId, session)) return;
        session.verificationPending = false;
        logger.error(`[phase0] Error in async checkWhitelist for user ${userId}:`, err.message);
        reject(userId, session, 'failed whitelist', true);
      });
  }

  /**
   * The character select screen hands the user another actor (one per
   * character); follow it so the disconnect cleans up the character played.
   */
  function followActor(userId, session) {
    let actorId = null;
    try { actorId = mp.getUserActor(userId); } catch { return; }
    if (!actorId || actorId === session.actorId) return;
    session.actorIds = [...new Set([...(session.actorIds || [session.actorId]), actorId])];
    session.actorId = actorId;
  }

  function processConnectedUser(userId, session) {
    if (session.approved) followActor(userId, session);
    if (session.rejected || session.approved || session.verificationPending) return;

    try {
      const actorId = mp.getUserActor(userId);
      if (!actorId) {
        // The engine may announce the connection before publishing the actor. Not marking
        // it as done lets the next pass check the same player.
        return;
      }
      session.actorId = actorId;
      const profileId = findProfileId(actorId);
      if (profileId === null) {
        if (!session.missingProfileReported) {
          session.missingProfileReported = true;
          logger.warn(`[phase0] User ${userId} actor ${actorId.toString(16)} has no associated profileId yet.`);
        }
        return;
      }

      session.missingProfileReported = false;
      logger.log(`[phase0] User ${userId} mapped to profileId: ${profileId}`);
      verify(userId, session, profileId);
    } catch (err) {
      logger.error(`[phase0] Error processing connection for user ${userId}:`, err.message);
      reject(userId, session, 'connection processing', true);
    }
  }

  /** The connection's guid, or null when SkyMP does not give one. */
  function guidOf(userId) {
    if (typeof mp.getUserGuid !== 'function') return null;
    try {
      const guid = mp.getUserGuid(userId);
      return guid === undefined || guid === null || guid === '' ? null : String(guid);
    } catch {
      return null;
    }
  }

  function endSession(userId, session) {
    // Removing it before the cleanup invalidates any whitelist promise still
    // in flight. If the userId is reused, it does not reach the new session.
    sessions.delete(userId);
    metrics.disconnections++;
    logger.log(`[phase0] Disconnection detected! User ID: ${userId}`);
    cleanup(userId, session, 'disconnected');
  }

  function tick() {
    const startedAt = now();
    try {
      for (let userId = 1; userId <= userLimit; userId++) {
        const connected = mp.isConnected(userId);
        let session = sessions.get(userId);

        if (connected) {
          const guid = guidOf(userId);
          // A player who reconnects between two passes gets the same userId
          // back: only the guid tells the new connection from the old one.
          // Kept as the old session, the new one was never checked or put in
          // the world and the player loaded into a black screen.
          if (session && guid !== null && session.guid !== null && guid !== session.guid) {
            logger.log(`[phase0] User ${userId} reconnected (new connection), checking it again.`);
            endSession(userId, session);
            session = undefined;
          }
          if (session) {
            if (session.guid === null) session.guid = guid;
            processConnectedUser(userId, session);
            continue;
          }

          const newSession = {
            id: nextSessionId++, actorId: null, guid, verificationPending: false,
            approved: false, rejected: false, cleaned: false, missingProfileReported: false
          };
          sessions.set(userId, newSession);
          metrics.connections++;
          logger.log(`[phase0] Connection detected! User ID: ${userId}, session: ${newSession.id}`);
          processConnectedUser(userId, newSession);
          continue;
        }

        if (session) endSession(userId, session);
      }
    } finally {
      metrics.ticks++;
      metrics.maxTickMs = Math.max(metrics.maxTickMs, Math.max(0, now() - startedAt));
    }
  }

  function snapshot() {
    const states = { pending: 0, approved: 0, rejected: 0 };
    for (const session of sessions.values()) {
      if (session.rejected) states.rejected++;
      else if (session.approved) states.approved++;
      else states.pending++;
    }
    return {
      active: sessions.size,
      states,
      totals: { ...metrics },
      pollingIntervalMs: pollingInterval
    };
  }

  function start() {
    if (timer) return timer;
    timer = setInterval(tick, pollingInterval);
    if (typeof timer.unref === 'function') timer.unref();
    return timer;
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { tick, start, stop, snapshot, sessions };
}

module.exports = {
  createConnectionMonitor,
  DEFAULT_INTERVAL_MS,
  DEFAULT_MAX_PROFILE_ID,
  DEFAULT_MAX_USER_ID
};
