/**
 * gameCharacters.js — the character select on Skyrim's main menu.
 *
 * The in-game page (skymp/ui/main-menu-select.js) runs before Connect, when
 * the game server has no actor for the player yet, so it cannot use the game's
 * own channel. It calls these routes instead with the game session the
 * launcher gave it (the same token SkyMP resolves at
 * /api/servers/:masterKey/sessions/:session):
 *
 *   POST /api/game/characters         { session }                       -> the select's view
 *   POST /api/game/characters/pick    { session, characterId }          -> { ok }
 *   POST /api/game/characters/create  { session, firstName, lastName }  -> { ok, characterId }
 *
 * A pick (or a new character, which is picked at once) is played by the next
 * Connect (skymp/gamemode/whitelist.js). The rules live in
 * skymp/gamemode/core/character-roster.js, shared with the game server.
 *
 * Mounted at /api/game (server.js). The page is a file:// page (Origin "null"), so these routes answer any
 * origin and use no cookies: the session in the body is the credential. The
 * body is sent as text/plain so the request needs no preflight.
 */
'use strict';

const path = require('path');
const express = require('express');
const cors = require('cors');

const roster = require(path.resolve(__dirname, '../../skymp/gamemode/core/character-roster'));

const SESSION_MIN_LENGTH = 32;

/**
 * @param {{
 *   db: (sql: string, params?: unknown[]) => Promise<any>,
 *   hashTicket: (token: string) => string,
 *   isRateLimited?: (key: string, max: number, windowMs: number) => boolean,
 *   logger?: Pick<Console, 'error'|'log'>
 * }} deps
 */
function createGameCharactersRouter({ db, hashTicket, isRateLimited = () => false, logger = console }) {
  const router = express.Router();
  const query = { query: (sql, params) => db(sql, params) };

  router.use(cors({ origin: '*', methods: ['POST', 'OPTIONS'], credentials: false }));
  router.use(express.text({ type: '*/*', limit: '16kb' }));

  function bodyOf(req) {
    if (req.body && typeof req.body === 'object') return req.body;
    if (typeof req.body !== 'string' || !req.body) return {};
    try {
      const parsed = JSON.parse(req.body);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  /** The account the game session belongs to, or null. */
  async function accountOf(session) {
    const raw = typeof session === 'string' && session.startsWith('ticket:') ? session.slice('ticket:'.length) : session;
    if (typeof raw !== 'string' || raw.length < SESSION_MIN_LENGTH) return null;
    const rows = await db(
      `SELECT account_id FROM game_sessions
        WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > NOW() LIMIT 1`,
      [hashTicket(raw)]
    );
    return rows && rows[0] ? Number(rows[0].account_id) : null;
  }

  function route(handler) {
    return async (req, res) => {
      const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
      if (isRateLimited(`game-characters:${ip}`, 60, 60 * 1000)) {
        return res.status(429).json({ error: 'Too many requests. Wait a moment.' });
      }
      try {
        const body = bodyOf(req);
        const accountId = await accountOf(body.session);
        if (!accountId) return res.status(401).json({ error: 'Your login expired. Close the game and press Play in the launcher again.' });
        await handler(accountId, body, res);
      } catch (err) {
        logger.error('[game-characters]', err);
        res.status(500).json({ error: 'Something went wrong. Try again.' });
      }
    };
  }

  router.post('/characters', route(async (accountId, body, res) => {
    const characters = await roster.listCharacters(query, accountId);
    res.json(await roster.buildView(query, accountId, characters, { logger }));
  }));

  router.post('/characters/pick', route(async (accountId, body, res) => {
    if (!await roster.setMenuPick(query, accountId, body.characterId)) {
      return res.status(400).json({ error: 'That character cannot be played.' });
    }
    res.json({ ok: true });
  }));

  router.post('/characters/create', route(async (accountId, body, res) => {
    const made = await roster.createCharacter(query, accountId, body.firstName, body.lastName);
    if (made.error) return res.status(400).json({ error: made.error });
    await roster.setMenuPick(query, accountId, made.id);
    logger.log(`[game-characters] Account ${accountId} created character ${made.id}: ${made.first} ${made.last} (${made.used}/${made.total})`);
    res.json({ ok: true, characterId: made.id });
  }));

  return router;
}

module.exports = { createGameCharactersRouter };
