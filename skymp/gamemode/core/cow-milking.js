/**
 * core/cow-milking.js — when each cow was last milked
 *
 * One milking per cow per hour of real time, in the table cow_milkings, so it
 * is the same for everyone and after a restart. The claim is one statement of
 * the database: two players at the same cow cannot both get it.
 */
'use strict';

const MILK_EVERY_MS = 60 * 60 * 1000;

function createMilking({ db, now = Date.now }) {
  const rowOf = async (cow) => (await db.query('SELECT milked_at, milked_by FROM cow_milkings WHERE cow = ?', [cow]))[0] || null;

  /** Milliseconds until the cow has milk again, 0 when it has. */
  async function waitFor(cow) {
    const row = await rowOf(cow);
    return row ? Math.max(0, Number(row.milked_at) + MILK_EVERY_MS - now()) : 0;
  }

  /** Takes this hour's milk. Returns { ok, undo } or { ok: false, wait }. */
  async function claim(cow, characterId) {
    const before = await rowOf(cow);
    const at = now();
    const made = before ? null : await db.query('INSERT IGNORE INTO cow_milkings (cow, milked_at, milked_by) VALUES (?, ?, ?)', [cow, at, characterId]);
    let ok = Boolean(made && made.affectedRows > 0);
    if (!ok) {
      const res = await db.query('UPDATE cow_milkings SET milked_at = ?, milked_by = ? WHERE cow = ? AND milked_at <= ?', [at, characterId, cow, at - MILK_EVERY_MS]);
      ok = res.affectedRows > 0;
    }
    if (!ok) return { ok: false, wait: await waitFor(cow) };
    return {
      ok: true,
      undo: () => (before
        ? db.query('UPDATE cow_milkings SET milked_at = ?, milked_by = ? WHERE cow = ? AND milked_at = ?', [before.milked_at, before.milked_by, cow, at])
        : db.query('DELETE FROM cow_milkings WHERE cow = ? AND milked_at = ?', [cow, at]))
    };
  }

  /** A wild cow was tamed: its hour goes on under its new key. */
  const carry = (from, to) => db.query(
    'INSERT INTO cow_milkings (cow, milked_at, milked_by) SELECT ?, c.milked_at, c.milked_by FROM cow_milkings c WHERE c.cow = ? ON DUPLICATE KEY UPDATE milked_at = GREATEST(cow_milkings.milked_at, VALUES(milked_at))',
    [to, from]
  );

  const prune = () => db.query('DELETE FROM cow_milkings WHERE milked_at < ?', [now() - 24 * MILK_EVERY_MS]);

  return { waitFor, claim, carry, prune };
}

module.exports = { MILK_EVERY_MS, createMilking };
