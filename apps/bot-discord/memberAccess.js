/**
 * memberAccess.js
 *
 * Discord is where staff hand out the whitelist and staff roles. This module
 * turns a member's Discord role ids into what the game cares about:
 *
 *   { whitelisted: boolean,
 *     staffRole: 'owner' | 'councilor' | 'senior' | 'admin' | 'moderator' | 'advisor' | null,
 *     memberRole: 'tester' | 'applicant' | null }
 *
 * The panel (`apps/web/discordAccess.js`) asks the bot through
 * `POST /api/member-access` when a player signs in or presses Play, and writes
 * the result into `whitelist_applications`, `staff_roles` and
 * `account_member_roles`.
 *
 * An applicant is not whitelisted: they may join, and stay in Bruma.
 *
 * The roles of our own Discord are in discordRoles.js. Extra ones (bot .env):
 *   STAFF_ROLE_MAP      roleId:staffRole pairs, staffRole = owner | councilor |
 *                       senior | admin (Staff / Jarls) | moderator | advisor
 *   MEMBER_ROLE_MAP     roleId:memberRole pairs, memberRole = tester. A
 *                       councilor here (from before councilors were staff)
 *                       counts as the councilor staff role.
 *                       (more character slots; skymp/gamemode/core/character-slots.js)
 *   WHITELIST_ROLE_IDS  roles that count as whitelisted (comma-separated);
 *                       falls back to WHITELIST_ROLE_ID. Every role in
 *                       STAFF_ROLE_MAP is whitelisted too: staff can always play.
 *
 * Pure functions, so the rules are tested without Discord.
 */

/** Staff roles a Discord role may grant, weakest first. */
const GRANTABLE_STAFF_ROLES = Object.freeze(['advisor', 'moderator', 'admin', 'senior', 'councilor', 'owner']);
/** Non-staff roles a Discord role may grant, weakest first. */
const GRANTABLE_MEMBER_ROLES = Object.freeze(['applicant', 'tester']);
/** Accepted in MEMBER_ROLE_MAP for maps written before councilors became staff. */
const LEGACY_MEMBER_ROLES = Object.freeze(['applicant', 'tester', 'councilor']);

function isSnowflake(value) {
  return typeof value === 'string' && /^\d{17,20}$/.test(value);
}

/**
 * Reads `STAFF_ROLE_MAP`: comma-separated `discordRoleId:staffRole` pairs,
 * e.g. `111111111111111111:owner,222222222222222222:admin`.
 * Bad pairs are skipped and reported, never guessed.
 *
 * @returns {{ map: Map<string, string>, errors: string[] }}
 */
function parseStaffRoleMap(raw) {
  return parseRoleMap(raw, GRANTABLE_STAFF_ROLES, 'staff role');
}

/** `MEMBER_ROLE_MAP`: `discordRoleId:memberRole` pairs, memberRole = councilor | tester. */
function parseMemberRoleMap(raw) {
  return parseRoleMap(raw, LEGACY_MEMBER_ROLES, 'member role');
}

function parseRoleMap(raw, allowed, what) {
  const map = new Map();
  const errors = [];
  for (const part of String(raw || '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const [id, role] = part.split(':').map((s) => (s || '').trim());
    if (!isSnowflake(id)) { errors.push(`"${part}": not a Discord role id`); continue; }
    if (!allowed.includes(role)) {
      errors.push(`"${part}": ${what} must be ${allowed.join(', ')}`);
      continue;
    }
    map.set(id, role);
  }
  return { map, errors };
}

/** Comma-separated role ids; bad ones are reported. */
function parseRoleIdList(raw) {
  const ids = new Set();
  const errors = [];
  for (const part of String(raw || '').split(',').map((p) => p.trim()).filter(Boolean)) {
    if (isSnowflake(part)) ids.add(part);
    else errors.push(`"${part}": not a Discord role id`);
  }
  return { ids, errors };
}

/**
 * The staff role map from the environment. `STAFF_ROLE_MAP` wins; without it,
 * the existing `STAFF_ROLE_ID` (used by the voice commands) grants moderator.
 */
function staffRoleMapFromEnv(env = process.env) {
  if (env.STAFF_ROLE_MAP && env.STAFF_ROLE_MAP.trim()) return parseStaffRoleMap(env.STAFF_ROLE_MAP);
  if (isSnowflake(env.STAFF_ROLE_ID)) return { map: new Map([[env.STAFF_ROLE_ID, 'moderator']]), errors: [] };
  return { map: new Map(), errors: [] };
}

/** The member role map from the environment (MEMBER_ROLE_MAP); empty when unset. */
function memberRoleMapFromEnv(env = process.env) {
  return parseMemberRoleMap(env.MEMBER_ROLE_MAP || '');
}

/** Whitelist roles from the environment: WHITELIST_ROLE_IDS, else WHITELIST_ROLE_ID. */
function whitelistRoleIdsFromEnv(env = process.env) {
  if (env.WHITELIST_ROLE_IDS && env.WHITELIST_ROLE_IDS.trim()) return parseRoleIdList(env.WHITELIST_ROLE_IDS);
  return parseRoleIdList(env.WHITELIST_ROLE_ID || '');
}

/**
 * @param {Iterable<string>} roleIds   the member's Discord role ids
 * @param {{ whitelistRoleIds?: Iterable<string>, staffRoleMap?: Map<string, string>, memberRoleMap?: Map<string, string> }} config
 */
function accessFor(roleIds, { whitelistRoleIds = [], staffRoleMap = new Map(), memberRoleMap = new Map() } = {}) {
  const ids = new Set(roleIds || []);
  const memberMap = new Map();
  const legacyStaff = new Map();
  for (const [id, role] of memberRoleMap) (GRANTABLE_STAFF_ROLES.includes(role) ? legacyStaff : memberMap).set(id, role);
  const rank = (role) => GRANTABLE_STAFF_ROLES.indexOf(role);
  const fromStaff = strongest(ids, staffRoleMap, GRANTABLE_STAFF_ROLES);
  const fromLegacy = strongest(ids, legacyStaff, GRANTABLE_STAFF_ROLES);
  const staffRole = rank(fromLegacy) > rank(fromStaff) ? fromLegacy : fromStaff;
  const memberRole = strongest(ids, memberMap, GRANTABLE_MEMBER_ROLES);
  const whitelisted = Boolean(staffRole) || memberRole === 'tester' || [...whitelistRoleIds].some((id) => ids.has(id));
  return { whitelisted, staffRole, memberRole };
}

/** The strongest role (last in `order`) any of the member's Discord roles maps to. */
function strongest(ids, roleMap, order) {
  let best = null;
  for (const [id, role] of roleMap) {
    if (!ids.has(id)) continue;
    if (!best || order.indexOf(role) > order.indexOf(best)) best = role;
  }
  return best;
}

module.exports = {
  GRANTABLE_STAFF_ROLES,
  GRANTABLE_MEMBER_ROLES,
  parseMemberRoleMap,
  memberRoleMapFromEnv,
  isSnowflake,
  parseStaffRoleMap,
  parseRoleIdList,
  staffRoleMapFromEnv,
  whitelistRoleIdsFromEnv,
  accessFor
};
