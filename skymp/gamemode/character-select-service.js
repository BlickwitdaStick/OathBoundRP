/**
 * character-select-service.js
 *
 * The character select screen. After Connect, SkyMP spawns the account's
 * first actor; whitelist.js checks the account and, when it has characters,
 * opens this screen over the game instead of putting a character in the
 * world. The player picks a character to play, or creates one in a free slot
 * (core/character-slots.js).
 *
 * One SkyMP actor per character. An actor carries its own look, inventory,
 * equipment and position, so every character keeps its own. Playing a
 * character whose actor is not the one SkyMP spawned hands the user that
 * actor (mp.setUserActor), and the client loads into it; the other actors of
 * the account stay disabled. characters.actor_id (migration v44) remembers
 * which actor is whose:
 *   - characters made before slots existed claim the account's existing
 *     actors, oldest character first, when the screen opens;
 *   - a new character, or one with no actor left, gets a new actor at its
 *     saved position with the race menu open;
 *   - a body with no look (its race menu was never finished) gets the race
 *     menu again.
 *
 * UI events (prefix 'charselect'):
 *   charselect:play   { characterId }
 *   charselect:create { name }
 *   charselect:leave  {}
 *   charselect:shown  {}   the page drew the screen
 * Server -> page (core/browser-modal.js): 'charselect:open', 'charselect:error',
 * 'charselect:close'.
 *
 * The browser is focused once the page confirms it drew the screen
 * ('charselect:shown'), and from then on the game takes no input; not at
 * Connect, while the game is still fading in from the load. A game UI that
 * predates this screen (an older launcher install) draws nothing and never
 * sends 'charselect:shown'; after SHOWN_TIMEOUT_MS
 * the player goes into the world as before slots, on their spawned
 * character, instead of standing there unable to move.
 */
'use strict';

const characterSlots = require('./core/character-slots');
const roster = require('./core/character-roster');
const skills = require('./core/skills');

let _deps = null;
function deps() {
  if (_deps) return _deps;
  _deps = {
    db: { query: (...args) => require('./database').query(...args) },
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    pushModal: (actorId, type, data) => require('./core/browser-modal').pushModal(actorId, type, data),
    enterWorld: (...args) => require('./whitelist').enterWorld(...args),
    reviveBeforeSpawn: (...args) => require('./whitelist').reviveBeforeSpawn(...args),
    placeAtSavedLocation: (...args) => require('./whitelist').placeAtSavedLocation(...args),
    prepareTutorial: (character) => require('./tutorial-service').prepareLogin(character),
    parseRpName: (text) => require('./commands').parseRpName(text),
    positionPersistence: () => require('./core/position-persistence'),
    activeCharacter: (actorId) => require('./commands').getActiveCharacterData(actorId),
    characterState: () => require('./core/character-state'),
    unfinished: () => require('./core/unfinished-characters'),
    // What a disconnect does (core/connection-monitor.js cleanup): saves the
    // character (position, money, needs) and forgets it on this actor.
    leaveWorld: (actorId) => {
      require('./commands').removeActiveCharacter(actorId);
      require('./player-panel-service').cleanup(actorId);
    },
    notify: (actorId, text) => require('./commands').sendNotification(actorId, text),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle),
    now: () => Date.now(),
    logger: console
  };
  return _deps;
}

/** Tests swap the database, the SkyMP API and the rest here. */
function _setDeps(overrides) {
  _deps = { ...deps(), ...overrides };
}

/** lobby actorId -> { userId, accountId, profileId, lobbyActor, busy, shown, timer } */
const sessions = new Map();

/**
 * How long the page has to confirm it drew the screen. Counted from Connect,
 * and the client runs no server updates until the game has loaded: loading
 * into Bruma took 43 s, so 45 s put players with a current UI into the world
 * before their screen could arrive.
 */
const SHOWN_TIMEOUT_MS = 180000;

function api() {
  return deps().mp();
}

function setBrowser(actorId, visible, focused) {
  const m = api();
  if (!m) return;
  try {
    m.set(actorId, 'browserVisible', visible);
    m.set(actorId, 'browserFocused', focused);
  } catch (err) {
    deps().logger.error(`[charselect] browser state for ${actorId.toString(16)}:`, err.message);
  }
}

function profileActors(profileId) {
  const m = api();
  if (!m) return [];
  try {
    return (m.getActorsByProfileId(profileId) || []).map((a) => a >>> 0);
  } catch {
    return [];
  }
}

/** Race and sex from the actor's look, when it has one. */
function lookOf(actorId) {
  const m = api();
  if (!m || !actorId) return { race: null, sex: null };
  let appearance = null;
  try { appearance = m.get(actorId, 'appearance'); } catch { appearance = null; }
  if (!appearance) return { race: null, sex: null };
  const key = skills.raceKeyFromRaceId(appearance.raceId);
  return { race: key ? skills.RACES[key].name : null, sex: appearance.isFemale ? 'F' : 'M' };
}


async function listCharacters(accountId) {
  return roster.listCharacters(deps().db, accountId);
}

/**
 * Characters made before actors were recorded take the account's actors
 * nobody owns, oldest character first. Run when the screen opens, before any new character could
 * take the actor an existing character was played on.
 */
async function claimOrphanActors(session, characters) {
  const actors = profileActors(session.profileId);
  if (!actors.length) return;
  const allRows = await deps().db.query(
    'SELECT id, actor_id FROM characters WHERE account_id = ? AND actor_id IS NOT NULL',
    [session.accountId]
  );
  const owned = new Set((allRows || []).map((r) => Number(r.actor_id) >>> 0));
  const free = actors.filter((a) => !owned.has(a));
  for (const c of characters) {
    if (c.actor_id || c.status !== 'approved' || !free.length) continue;
    // Made since: a body left by a character deleted from the database
    // already has a look, and the new character would skip the race menu.
    if (!madeBeforeActorTracking(c)) continue;
    const actorId = free.shift();
    await deps().db.query('UPDATE characters SET actor_id = ? WHERE id = ? AND actor_id IS NULL', [actorId, c.id]);
    c.actor_id = actorId;
    deps().logger.log(`[charselect] Character ${c.id} claims actor ${actorId.toString(16)}`);
  }
}

/** Character slots (30 Nov 2026) record every character's actor from then on. */
const ACTOR_TRACKING_SINCE = Date.UTC(2026, 11, 1);

function madeBeforeActorTracking(c) {
  if (!c.created_at) return true;
  const t = new Date(c.created_at).getTime();
  return !Number.isFinite(t) || t < ACTOR_TRACKING_SINCE;
}

/** Records that `actorId` is this character's actor (first login, whitelist.js). */
async function claimActor(characterId, actorId) {
  try {
    await deps().db.query('UPDATE characters SET actor_id = ? WHERE id = ? AND actor_id IS NULL', [actorId >>> 0, characterId]);
  } catch (err) {
    deps().logger.error(`[charselect] Could not record actor ${actorId.toString(16)} for character ${characterId}:`, err.message);
  }
}

async function buildView(session, characters) {
  return roster.buildView(deps().db, session.accountId, characters, {
    lookOf: (c) => lookOf(c.actor_id ? Number(c.actor_id) >>> 0 : 0),
    logger: deps().logger
  });
}

async function refresh(session, extra = {}) {
  const characters = await listCharacters(session.accountId);
  await claimOrphanActors(session, characters);
  const view = await buildView(session, characters);
  deps().pushModal(session.lobbyActor, 'charselect:open', { ...view, ...extra });
  // The mouse goes to the page only once it has drawn the screen
  // ('charselect:shown'). Focusing right at Connect landed while the game was
  // still fading in after the load: the client stops running server updates
  // while paused, so the screen never arrived and the player sat on black.
  setBrowser(session.lobbyActor, true, session.shown);
  return view;
}

/**
 * Opens the screen for a user whose account passed the whitelist.
 * @returns {boolean} false when it cannot run here (no SkyMP API)
 */
function open({ userId, actorId, accountId, profileId }) {
  if (!api()) return false;
  const previous = sessions.get(actorId >>> 0);
  if (previous) endSession(previous);
  const session = { userId, accountId, profileId, lobbyActor: actorId >>> 0, busy: false, shown: false, timer: null };
  sessions.set(session.lobbyActor, session);
  session.timer = deps().setTimeout(() => {
    fallbackIfNotShown(session).catch((err) => {
      deps().logger.error(`[charselect] Fallback for user ${userId} failed:`, err.message);
    });
  }, SHOWN_TIMEOUT_MS);
  refresh(session).catch((err) => {
    deps().logger.error(`[charselect] Could not open the character select for account ${accountId}:`, err.message);
    deps().pushModal(session.lobbyActor, 'charselect:error', { message: 'Could not load your characters. Reconnect and try again.' });
  });
  return true;
}

/**
 * Plays the character picked on Skyrim's main menu before Connect
 * (apps/web/gameCharacters.js), with no select screen in the game.
 * @returns {Promise<boolean>} false when it cannot be played here; the caller opens the select
 */
async function enterPicked({ userId, actorId, accountId, profileId, characterId }) {
  if (!api()) return false;
  await deps().unfinished().entering(characterId);
  const character = await roster.playableCharacter(deps().db, accountId, characterId);
  if (!character) return false;
  const previous = sessions.get(actorId >>> 0);
  if (previous) endSession(previous);
  const session = { userId, accountId, profileId, lobbyActor: actorId >>> 0, busy: true, shown: true, timer: null };
  sessions.set(session.lobbyActor, session);
  try {
    await claimOrphanActors(session, await listCharacters(accountId));
    await play(session, character.id);
  } finally {
    endSession(session);
  }
  return true;
}

function endSession(session) {
  if (session.timer) deps().clearTimeout(session.timer);
  session.timer = null;
  if (sessions.get(session.lobbyActor) === session) sessions.delete(session.lobbyActor);
}

/**
 * The page never confirmed the screen: put the player in the world on the
 * character that owns the spawned actor (else the newest one), as before
 * slots, and give the game its input back.
 */
async function fallbackIfNotShown(session) {
  session.timer = null;
  if (session.shown || session.busy || sessions.get(session.lobbyActor) !== session) return;
  const m = api();
  if (!m || m.getUserActor(session.userId) >>> 0 !== session.lobbyActor) {
    endSession(session);
    return;
  }
  const approved = (await listCharacters(session.accountId)).filter((c) => c.status === 'approved');
  const pick = approved.find((c) => c.actor_id && Number(c.actor_id) >>> 0 === session.lobbyActor) || approved[approved.length - 1];
  deps().logger.warn(`[charselect] User ${session.userId} never saw the character select (game UI out of date?); entering the world as character ${pick ? pick.id : 'none'}`);
  if (!pick) {
    deps().pushModal(session.lobbyActor, 'charselect:close', {});
    setBrowser(session.lobbyActor, true, false);
    endSession(session);
    return;
  }
  session.busy = true;
  try {
    await play(session, pick.id);
  } finally {
    session.busy = false;
  }
}

function sendError(session, message) {
  deps().pushModal(session.lobbyActor, 'charselect:error', { message });
}

/** The character's actor, made if it has none the server still knows. */
async function actorFor(session, character) {
  const m = api();
  const known = new Set(profileActors(session.profileId));
  const current = character.actor_id ? Number(character.actor_id) >>> 0 : 0;
  if (current && known.has(current)) return { actorId: current, created: false };

  const pp = deps().positionPersistence();
  const loc = pp.loginLocation(character,
    typeof m.getDescFromId === 'function' ? (id) => m.getDescFromId(id) : null,
    pp.cellCheckerFor(m));
  if (!loc) throw new Error(`character ${character.id} has no usable saved location`);
  const cellOrWorld = m.getIdFromDesc(loc.cellOrWorldDesc);
  const actorId = m.createActor(0, loc.pos, loc.rot[2] || 0, cellOrWorld, session.profileId) >>> 0;
  if (!actorId) throw new Error('SkyMP did not create an actor');
  await deps().db.query('UPDATE characters SET actor_id = ? WHERE id = ?', [actorId, character.id]);
  deps().logger.log(`[charselect] Character ${character.id} gets new actor ${actorId.toString(16)}`);
  return { actorId, created: true };
}

/** True when the server knows this body and it has no look. */
function hasNoLook(actorId) {
  try { return api().get(actorId, 'appearance') === null; } catch { return false; }
}

async function play(session, characterId) {
  const unfinished = deps().unfinished();
  await unfinished.entering(characterId);
  const rows = await deps().db.query(
    "SELECT * FROM characters WHERE id = ? AND account_id = ? AND status = 'approved' LIMIT 1",
    [characterId, session.accountId]
  );
  let character = rows && rows[0];
  if (!character) return sendError(session, 'That character cannot be played.');
  // A new character's body is made in the Hall of Order, not on the road.
  try {
    character = await deps().prepareTutorial(character);
  } catch (err) {
    deps().logger.error(`[charselect] Could not check the Hall of Order for character ${character.id}:`, err.message);
  }

  const m = api();
  const { actorId, created } = await actorFor(session, character);
  const needsLook = created || hasNoLook(actorId);
  // Stored before the player sees the race menu, so a crash in it is known.
  if (needsLook) await unfinished.begin(character.id, actorId);
  else if (Number(character.look_state) < unfinished.LOOK.DONE) await unfinished.finish(character.id);
  // Up before the client loads it, or a body left dead shows Skyrim's black
  // death fade (the spawned actor was already handled in whitelist.js).
  if (!created && actorId !== session.lobbyActor) {
    await deps().reviveBeforeSpawn(actorId, character.id);
    // At its saved spot before the client loads it: an actor left in a cell
    // that does not exist shows only black.
    try {
      deps().placeAtSavedLocation(actorId, character);
    } catch (err) {
      deps().logger.error(`[charselect] Could not place actor ${actorId.toString(16)}:`, err.message);
    }
  }
  if (m.getUserActor(session.userId) >>> 0 !== session.lobbyActor) {
    endSession(session);
    return; // reconnected or already switched meanwhile
  }

  deps().pushModal(session.lobbyActor, 'charselect:close', {});
  setBrowser(session.lobbyActor, true, false);
  endSession(session);

  // Always: a body disabled when another character was played on this
  // account stays disabled in the world file, and a client put into a
  // disabled body gets only black, with sound and no menus.
  m.setEnabled(actorId, true);
  if (actorId !== session.lobbyActor) {
    m.setUserActor(session.userId, actorId);
  }
  if (needsLook) {
    m.setRaceMenuOpen(actorId, true);
    // SkyMP's own open lands while this player is still loading in.
    require('./race-menu-service').open(actorId);
  }
  if (actorId !== session.lobbyActor) m.setEnabled(session.lobbyActor, false);
  deps().logger.log(`[charselect] User ${session.userId} plays character ${character.id} on actor ${actorId.toString(16)}`);
  await deps().enterWorld(session.userId, actorId, character, session.accountId, session.profileId);
  unfinished.showNotice(actorId);
  scheduleOrphanCleanup(session.accountId, session.profileId, actorId);
}

/** After the switch has settled: bodies of deleted characters are removed. */
const ORPHAN_CLEANUP_DELAY_MS = 5000;

function scheduleOrphanCleanup(accountId, profileId, currentActor) {
  const t = deps().setTimeout(() => {
    removeOrphanBodies(accountId, profileId, currentActor).catch((err) =>
      deps().logger.error('[charselect] Could not remove leftover bodies:', err.message));
  }, ORPHAN_CLEANUP_DELAY_MS);
  if (t && typeof t.unref === 'function') t.unref();
}

/**
 * The account's bodies no character owns any more: a character deleted from
 * the database (retired, or a row removed by hand) leaves its body, and SkyMP
 * may put the player into it at the next connect, wearing that character's
 * gear. Runs once a character is in the world, after the screen's own
 * claiming, so a body an older character still needs is already owned.
 * @returns {Promise<number[]>} the bodies removed
 */
async function removeOrphanBodies(accountId, profileId, currentActor) {
  const m = api();
  if (!m || typeof m.destroyActor !== 'function') return [];
  const actors = profileActors(profileId);
  if (actors.length < 2) return [];
  const rows = await deps().db.query(
    'SELECT actor_id FROM characters WHERE account_id = ? AND actor_id IS NOT NULL',
    [accountId]
  );
  const owned = new Set((rows || []).map((r) => Number(r.actor_id) >>> 0));
  const removed = [];
  for (const actorId of actors) {
    if (actorId === (currentActor >>> 0) || owned.has(actorId)) continue;
    try {
      m.destroyActor(actorId);
      removed.push(actorId);
    } catch (err) {
      deps().logger.error(`[charselect] Could not remove body ${actorId.toString(16)}:`, err.message);
    }
  }
  if (removed.length) deps().logger.log(`[charselect] Account ${accountId}: removed ${removed.length} body(ies) no character owns: ${removed.map((a) => a.toString(16)).join(', ')}`);
  return removed;
}

async function create(session, data) {
  const parsed = deps().parseRpName(roster.nameOfRequest(data));
  if (parsed.error) return sendError(session, parsed.error);
  const slots = await characterSlots.slotsOf(deps().db, session.accountId);
  if (slots.free <= 0) return sendError(session, `All ${slots.total} of your character slots are in use.`);
  const result = await deps().db.query(
    "INSERT INTO characters (account_id, first_name, last_name, status) VALUES (?, ?, ?, 'approved')",
    [session.accountId, parsed.name, '']
  );
  deps().logger.log(`[charselect] Account ${session.accountId} created character ${result.insertId}: ${parsed.name} (${slots.used + 1}/${slots.total})`);
  await play(session, result.insertId);
}

/**
 * Router handler for 'charselect:*'. Only the user's own spawned actor, while
 * its screen is open, may act.
 */
async function handleUiEvent(actorId, uiEvent) {
  if (!uiEvent || typeof uiEvent.type !== 'string' || !uiEvent.type.startsWith('charselect:')) return false;
  const session = sessions.get(actorId >>> 0);
  if (!session) return true;
  const m = api();
  if (!m || m.getUserActor(session.userId) >>> 0 !== session.lobbyActor) {
    endSession(session);
    return true;
  }
  if (uiEvent.type === 'charselect:shown') {
    session.shown = true;
    if (session.timer) deps().clearTimeout(session.timer);
    session.timer = null;
    setBrowser(session.lobbyActor, true, true);
    return true;
  }
  if (session.busy) return true;
  session.busy = true;
  const data = (uiEvent.data && typeof uiEvent.data === 'object') ? uiEvent.data : {};
  try {
    if (uiEvent.type === 'charselect:play') {
      const id = Number(data.characterId);
      if (Number.isSafeInteger(id) && id > 0) await play(session, id);
    } else if (uiEvent.type === 'charselect:create') {
      await create(session, data);
    } else if (uiEvent.type === 'charselect:leave') {
      endSession(session);
      m.kick(session.userId);
    }
  } catch (err) {
    deps().logger.error(`[charselect] ${uiEvent.type} for user ${session.userId} failed:`, err.message);
    sendError(session, 'Something went wrong. Try again.');
  } finally {
    session.busy = false;
  }
  return true;
}

const LOGOUT_BLOCKED = {
  DOWNED: 'while downed', DEAD: 'while dead', RESTRAINED: 'while restrained', SURRENDERED: 'after surrendering',
  IMPRISONED: 'while imprisoned', IN_TRADE: 'in the middle of a trade', IN_CRAFT: 'while crafting', IN_DIALOG: 'in a conversation', BUSY: 'while busy'
};
/** One /logout per account every 5 minutes. */
const LOGOUT_COOLDOWN_MS = 5 * 60 * 1000;
/** accountId -> when it last logged out */
const lastLogout = new Map();

function waitText(ms) {
  const total = Math.ceil(ms / 1000);
  const min = Math.floor(total / 60);
  const sec = total % 60;
  if (!min) return `${sec}s`;
  return sec ? `${min}m ${sec}s` : `${min}m`;
}

/** Highest SkyMP user id scanned to find who plays an actor. */
const MAX_USER_ID = 200;

function userOfActor(actorId) {
  const m = api();
  for (let userId = 0; userId <= MAX_USER_ID; userId++) {
    try {
      if (m.isConnected(userId) && m.getUserActor(userId) >>> 0 === actorId) return userId;
    } catch { /* not connected */ }
  }
  return null;
}

/**
 * /logout: leave the world as a disconnect would and open the character
 * select on the body just left, without closing the game. Picking the same
 * character puts it back where it stood; another one hands the user its actor
 * and the old body is disabled (play()).
 * @returns {{ok: boolean, message: string}}
 */
function logout(actorId) {
  const a = actorId >>> 0;
  const m = api();
  const ch = deps().activeCharacter(a);
  if (!m || !ch) return { ok: false, message: 'You are not playing a character.' };
  if (sessions.has(a)) return { ok: false, message: 'The character select is already open.' };
  const state = deps().characterState().get(ch.characterId);
  if (state && LOGOUT_BLOCKED[state]) return { ok: false, message: `You cannot log out ${LOGOUT_BLOCKED[state]}.` };
  const last = lastLogout.get(ch.accountId);
  const left = last === undefined ? 0 : LOGOUT_COOLDOWN_MS - (deps().now() - last);
  if (left > 0) return { ok: false, message: `You can log out again in ${waitText(left)}.` };
  const userId = userOfActor(a);
  if (userId === null) return { ok: false, message: 'Could not find your connection. Reconnect to switch characters.' };
  deps().logger.log(`[charselect] User ${userId} logs out of character ${ch.characterId} (actor ${a.toString(16)})`);
  lastLogout.set(ch.accountId, deps().now());
  deps().leaveWorld(a);
  open({ userId, actorId: a, accountId: ch.accountId, profileId: ch.profileId });
  return { ok: true, message: 'Logged out.' };
}

function handleLogoutCommand(actorId) {
  let r;
  try {
    r = logout(actorId);
  } catch (err) {
    deps().logger.error('[charselect] /logout failed:', err.message);
    r = { ok: false, message: 'Could not log out. Try again.' };
  }
  if (!r.ok) deps().notify(actorId, r.message);
}

/** Drops a user's open screen (disconnect). */
function forget(actorId) {
  const session = sessions.get(actorId >>> 0);
  if (session) endSession(session);
}

module.exports = {
  removeOrphanBodies,
  ORPHAN_CLEANUP_DELAY_MS,
  open,
  logout,
  handleLogoutCommand,
  enterPicked,
  claimActor,
  handleUiEvent,
  forget,
  refresh,
  SHOWN_TIMEOUT_MS,
  LOGOUT_COOLDOWN_MS,
  _setDeps,
  _lastLogout: lastLogout,
  _sessions: sessions
};
