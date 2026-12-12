/**
 * core/character-slots.js
 *
 * How many characters an account may hold. The one place the limits live:
 * the character select screen (character-select-service.js) reads them, and
 * the server refuses a new character past them.
 *
 *   Founder (staff role owner)        5
 *   Councilor, Senior Staff           4
 *   Staff / Jarls (staff role admin)  3
 *   Moderator, Advisor, tester        2
 *   Everyone else                     1
 *
 * Staff ranks come from `staff_roles`; tester from `account_member_roles`
 * (migration v44; councilors moved to staff_roles in v62). Both are kept in step with
 * Discord roles by the panel (apps/web/discordAccess.js). An account with
 * several roles gets the largest limit.
 *
 * Counted: approved and pending characters. Retired and rejected ones free
 * their slot.
 */
'use strict';

const DEFAULT_SLOTS = 1;

/** Slots per role. Keys are `staff_roles.role` and `account_member_roles.role` values. */
const SLOT_LIMITS = Object.freeze({
  owner: 5,
  councilor: 4,
  senior: 4,
  admin: 3,
  moderator: 2,
  advisor: 2,
  tester: 2
});

/** Roles an account can hold outside `staff_roles`. */
const MEMBER_ROLES = Object.freeze(['tester']);

/** Character statuses that take a slot. */
const COUNTED_STATUSES = Object.freeze(['approved', 'pending']);

/**
 * @param {{staffRole?: string|null, memberRole?: string|null}} roles
 * @returns {number}
 */
function slotLimitFor({ staffRole = null, memberRole = null } = {}) {
  let limit = DEFAULT_SLOTS;
  for (const role of [staffRole, memberRole]) {
    const n = role ? SLOT_LIMITS[String(role).toLowerCase()] : undefined;
    if (Number.isInteger(n) && n > limit) limit = n;
  }
  return limit;
}

/**
 * Reads an account's roles. A failed read counts as no role: the player keeps
 * the default slot rather than being locked out.
 * @param {{query: Function}} db
 * @param {number} accountId
 * @returns {Promise<{staffRole: string|null, memberRole: string|null}>}
 */
async function loadAccountRoles(db, accountId) {
  const out = { staffRole: null, memberRole: null };
  try {
    const rows = await db.query('SELECT role FROM staff_roles WHERE account_id = ? LIMIT 1', [accountId]);
    if (rows && rows[0] && rows[0].role) out.staffRole = String(rows[0].role);
  } catch (err) {
    console.error(`[character-slots] staff role of account ${accountId}:`, err.message);
  }
  try {
    const rows = await db.query('SELECT role FROM account_member_roles WHERE account_id = ? LIMIT 1', [accountId]);
    if (rows && rows[0] && MEMBER_ROLES.includes(rows[0].role)) out.memberRole = String(rows[0].role);
  } catch (err) {
    console.error(`[character-slots] member role of account ${accountId} (run migration v44):`, err.message);
  }
  return out;
}

/**
 * @param {{query: Function}} db
 * @param {number} accountId
 * @returns {Promise<number>} characters taking a slot
 */
async function countUsedSlots(db, accountId) {
  const rows = await db.query(
    `SELECT COUNT(*) AS n FROM characters WHERE account_id = ? AND status IN (${COUNTED_STATUSES.map(() => '?').join(', ')})`,
    [accountId, ...COUNTED_STATUSES]
  );
  return Number(rows && rows[0] && rows[0].n) || 0;
}

/**
 * @returns {Promise<{used: number, total: number, free: number, roles: {staffRole: string|null, memberRole: string|null}}>}
 */
async function slotsOf(db, accountId) {
  const roles = await loadAccountRoles(db, accountId);
  const total = slotLimitFor(roles);
  const used = await countUsedSlots(db, accountId);
  return { used, total, free: Math.max(0, total - used), roles };
}

module.exports = {
  DEFAULT_SLOTS,
  SLOT_LIMITS,
  MEMBER_ROLES,
  COUNTED_STATUSES,
  slotLimitFor,
  loadAccountRoles,
  countUsedSlots,
  slotsOf
};
