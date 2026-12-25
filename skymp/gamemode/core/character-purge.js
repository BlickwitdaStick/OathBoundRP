/**
 * core/character-purge.js — a retired character is gone: database and world.
 *
 * Staff retiring a character (F8 Retire, /permakill, /purgeretired) deletes
 * it instead of leaving a `status = 'retired'` row behind:
 *
 * 1. Rows that would block the delete (foreign keys to `characters` with
 *    ON DELETE RESTRICT: market and treasury records, contracts, debts,
 *    public work) are unlinked when the column allows NULL, deleted when it
 *    does not. The list is read from the database, so a table added later is
 *    covered without touching this file.
 * 2. The account's main-menu pick is cleared when it was this character, and
 *    the `characters` row is deleted. Everything else tied to it (inventory,
 *    skills, ranks, keys, …) goes with it through ON DELETE CASCADE, or loses
 *    the link through ON DELETE SET NULL.
 * 3. The character's body is removed from the world (`mp.destroyActor`), so
 *    no copy of it is left standing anywhere.
 *
 * The player is kicked before the body goes (admin-service does that), so
 * they land back on the character select.
 */
'use strict';

/** Foreign keys to characters(id) that refuse a delete, with whether the column takes NULL. */
async function blockingReferences(db) {
  const rows = await db.query(
    `SELECT k.TABLE_NAME AS tableName, k.COLUMN_NAME AS columnName, c.IS_NULLABLE AS nullable
       FROM information_schema.KEY_COLUMN_USAGE k
       JOIN information_schema.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       JOIN information_schema.COLUMNS c
         ON c.TABLE_SCHEMA = k.TABLE_SCHEMA AND c.TABLE_NAME = k.TABLE_NAME AND c.COLUMN_NAME = k.COLUMN_NAME
      WHERE k.TABLE_SCHEMA = DATABASE()
        AND k.REFERENCED_TABLE_NAME = 'characters'
        AND k.REFERENCED_COLUMN_NAME = 'id'
        AND r.DELETE_RULE IN ('RESTRICT', 'NO ACTION')`
  );
  const safe = /^[A-Za-z0-9_]+$/;
  return (rows || [])
    .filter((r) => safe.test(r.tableName) && safe.test(r.columnName))
    .map((r) => ({ table: r.tableName, column: r.columnName, nullable: String(r.nullable).toUpperCase() === 'YES' }));
}

/**
 * Deletes one character from the database. Returns its actor id (the body to
 * remove), or null when there was no such character.
 *
 * @param {{query: Function}} db
 * @param {number} characterId
 * @returns {Promise<{deleted: boolean, actorId: number|null, unlinked: string[]}>}
 */
async function deleteCharacterRow(db, characterId) {
  const rows = await db.query('SELECT id, actor_id FROM characters WHERE id = ? LIMIT 1', [characterId]);
  const row = rows && rows[0];
  if (!row) return { deleted: false, actorId: null, unlinked: [] };

  const unlinked = [];
  for (const ref of await blockingReferences(db)) {
    const sql = ref.nullable
      ? `UPDATE \`${ref.table}\` SET \`${ref.column}\` = NULL WHERE \`${ref.column}\` = ?`
      : `DELETE FROM \`${ref.table}\` WHERE \`${ref.column}\` = ?`;
    const res = await db.query(sql, [characterId]);
    if (res && res.affectedRows) unlinked.push(`${ref.table}.${ref.column}:${res.affectedRows}`);
  }

  // The main-menu pick has no foreign key.
  await db.query('UPDATE accounts SET next_character_id = NULL, next_character_at = NULL WHERE next_character_id = ?', [characterId]);

  const res = await db.query('DELETE FROM characters WHERE id = ?', [characterId]);
  const actorId = Number(row.actor_id);
  return {
    deleted: !res || res.affectedRows !== 0,
    actorId: Number.isFinite(actorId) && actorId > 0 ? actorId >>> 0 : null,
    unlinked
  };
}

/**
 * Removes a body from the world. Never one a player is using right now.
 * @returns {boolean} true when it was removed
 */
function removeBody(mpApi, actorId, activeActorIds = []) {
  if (!actorId || !mpApi || typeof mpApi.destroyActor !== 'function') return false;
  if (activeActorIds.includes(actorId)) return false;
  try {
    mpApi.destroyActor(actorId);
    return true;
  } catch (err) {
    console.error(`[character-purge] could not remove body 0x${actorId.toString(16)}:`, err.message);
    return false;
  }
}

module.exports = { blockingReferences, deleteCharacterRow, removeBody };
