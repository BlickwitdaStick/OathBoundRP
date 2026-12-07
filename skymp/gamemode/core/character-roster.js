/**
 * core/character-roster.js
 *
 * An account's characters as the character select shows them, the rule for a
 * new character, and the pick made on Skyrim's main menu. Used by the game
 * server (character-select-service.js, whitelist.js) and by the panel
 * (apps/web/gameCharacters.js), which serves the main-menu select before
 * Connect.
 *
 * `db` is anything with `query(sql, params) -> rows` (or the insert result).
 * Nothing here needs SkyMP.
 */
'use strict';

const characterSlots = require('./character-slots');
const placeNames = require('./place-names');
const skills = require('./skills');

/** Statuses the select lists (and slots count). */
const LIST_STATUSES = characterSlots.COUNTED_STATUSES;

/** Last name of a character created on first login while the whitelist is off (whitelist.js). */
const UNNAMED_LAST_NAME = 'Unnamed';
const NAME_PART = /^[A-Za-z][A-Za-z'-]{0,31}$/;

/** A pick made on the main menu is used by a Connect within this long. */
const MENU_PICK_TTL_MINUTES = 15;

/**
 * Checks a character name typed by a player: two parts (first, last), letters
 * with ' or -, each starting with a letter. Returns { first, last } or { error }.
 */
function parseRpName(words) {
  if (words.length !== 2) return { error: 'Give a first and a last name, e.g. /rpname Hrolf Stone-Fist.' };
  const [a, b] = words;
  if (!NAME_PART.test(a) || !NAME_PART.test(b)) return { error: 'Names use letters, \' and - only (up to 32 each).' };
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  if (cap(b) === UNNAMED_LAST_NAME) return { error: 'Pick a real last name.' };
  return { first: cap(a), last: cap(b) };
}

async function listCharacters(db, accountId) {
  return (await db.query(
    `SELECT * FROM characters WHERE account_id = ? AND status IN (${LIST_STATUSES.map(() => '?').join(', ')}) ORDER BY id`,
    [accountId, ...LIST_STATUSES]
  )) || [];
}

/** characterId -> character level (from its skills). */
async function levelsOf(db, characterIds, logger = console) {
  const out = new Map();
  if (!characterIds.length) return out;
  try {
    const rows = await db.query(
      `SELECT character_id, skill_code, slot, exp, legendary FROM character_skills WHERE character_id IN (${characterIds.map(() => '?').join(', ')})`,
      characterIds
    );
    const byChar = new Map();
    for (const r of rows || []) {
      if (!byChar.has(r.character_id)) byChar.set(r.character_id, []);
      byChar.get(r.character_id).push(skills.levelOfRow(r));
    }
    for (const id of characterIds) out.set(id, skills.characterLevel(byChar.get(id) || []));
  } catch (err) {
    logger.error('[charselect] character levels:', err.message);
  }
  return out;
}

/**
 * What the select screen draws.
 * @param {(c: object) => {race: string|null, sex: string|null}} [lookOf]
 */
async function buildView(db, accountId, characters, { lookOf = () => ({ race: null, sex: null }), logger = console } = {}) {
  const slots = await characterSlots.slotsOf(db, accountId);
  const levels = await levelsOf(db, characters.map((c) => c.id), logger);
  return {
    used: slots.used,
    total: slots.total,
    canCreate: slots.free > 0,
    characters: characters.map((c) => ({
      id: c.id,
      name: `${c.first_name} ${c.last_name}`.trim(),
      level: levels.get(c.id) || 1,
      place: placeNames.placeOf(c),
      pending: c.status !== 'approved',
      ...lookOf(c)
    }))
  };
}

/**
 * A new approved character on a free slot.
 * @returns {Promise<{error: string} | {id: number, first: string, last: string, used: number, total: number}>}
 */
async function createCharacter(db, accountId, firstName, lastName) {
  const parsed = parseRpName([String(firstName || '').trim(), String(lastName || '').trim()]);
  if (parsed.error) return { error: parsed.error };
  const slots = await characterSlots.slotsOf(db, accountId);
  if (slots.free <= 0) return { error: `All ${slots.total} of your character slots are in use.` };
  const result = await db.query(
    "INSERT INTO characters (account_id, first_name, last_name, status) VALUES (?, ?, ?, 'approved')",
    [accountId, parsed.first, parsed.last]
  );
  return { id: result.insertId, first: parsed.first, last: parsed.last, used: slots.used + 1, total: slots.total };
}

/** The account's approved character, or null. */
async function playableCharacter(db, accountId, characterId) {
  const rows = await db.query(
    "SELECT * FROM characters WHERE id = ? AND account_id = ? AND status = 'approved' LIMIT 1",
    [characterId, accountId]
  );
  return (rows && rows[0]) || null;
}

/**
 * Records the character picked on the main menu; the next Connect plays it.
 * @returns {Promise<boolean>} false when it is not one of the account's playable characters
 */
async function setMenuPick(db, accountId, characterId) {
  const id = Number(characterId);
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  if (!await playableCharacter(db, accountId, id)) return false;
  await db.query('UPDATE accounts SET next_character_id = ?, next_character_at = NOW() WHERE id = ?', [id, accountId]);
  return true;
}

/**
 * The character picked on the main menu, while recent. Kept until it expires,
 * not used once: a client that drops during the load and reconnects comes back
 * to the same character instead of the select screen. A new pick replaces it.
 * @returns {Promise<number|null>}
 */
async function recentMenuPick(db, accountId) {
  const rows = await db.query(
    `SELECT next_character_id FROM accounts
      WHERE id = ? AND next_character_id IS NOT NULL
        AND next_character_at > DATE_SUB(NOW(), INTERVAL ${MENU_PICK_TTL_MINUTES} MINUTE)`,
    [accountId]
  );
  const id = rows && rows[0] ? Number(rows[0].next_character_id) : null;
  return id && Number.isSafeInteger(id) ? id : null;
}

module.exports = {
  LIST_STATUSES,
  UNNAMED_LAST_NAME,
  MENU_PICK_TTL_MINUTES,
  parseRpName,
  listCharacters,
  levelsOf,
  buildView,
  createCharacter,
  playableCharacter,
  setMenuPick,
  recentMenuPick
};
