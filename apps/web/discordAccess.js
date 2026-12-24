/**
 * discordAccess.js
 *
 * Discord roles → whitelist, staff and member roles in the database. Staff
 * give these roles on Discord; this keeps `whitelist_applications`,
 * `staff_roles` and `account_member_roles` in step, so nobody has to edit
 * them by hand.
 *
 * Runs when a player signs in to the panel or the launcher, and every time the
 * launcher asks for a launch ticket (each press of Play), so a role given or
 * taken on Discord counts at the player's next Play.
 *
 * Rules:
 * - The bot answers (`apps/bot-discord/memberAccess.js`). If it cannot be
 *   reached, nothing changes: a Discord outage must not cost anyone access.
 * - Whitelist: the Discord role grants it (an approved application, marked as
 *   coming from Discord). Losing the role does not take it away; staff use the
 *   panel for that, as before.
 * - Staff: rows this sync created carry `notes = DISCORD_NOTE`. Only those are
 *   changed or removed when the Discord role changes (Founder → owner included).
 *   A role set by hand in the database is never touched, so an owner set there
 *   cannot be removed from Discord.
 * - Member roles (tester: more character slots, see
 *   skymp/gamemode/core/character-slots.js): same rule as staff, in
 *   `account_member_roles` (migration v44).
 *   An applicant may join but is not whitelisted (borders-service.js keeps
 *   them in Bruma).
 * - A rank set by hand that is lower than the Discord one is raised to it.
 * - Every change goes to `audit_logs`.
 */

const DISCORD_NOTE = 'discord-role';
/** Staff roles the game knows (skymp/gamemode/admin-service.js ROLE_PERMISSIONS). */
const STAFF_ROLES = Object.freeze(['advisor', 'moderator', 'admin', 'senior', 'councilor', 'owner']);
/** Non-staff roles (skymp/gamemode/core/character-slots.js MEMBER_ROLES). */
const MEMBER_ROLES = Object.freeze(['tester', 'applicant']);
const BOT_TIMEOUT_MS = 3000;

/**
 * Asks the bot what the member's Discord roles grant.
 * @returns {Promise<{inGuild: boolean, whitelisted: boolean, staffRole: string|null, memberRole: string|null}|null>} null when unknown
 */
async function fetchMemberAccess({ botUrl, secret, discordId, fetchImpl = fetch, timeoutMs = BOT_TIMEOUT_MS }) {
  if (!botUrl || !secret || !discordId) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${botUrl}/api/member-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': secret },
      body: JSON.stringify({ discord_id: String(discordId) }),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const body = await res.json();
    if (!body || typeof body.inGuild !== 'boolean') return null;
    let staffRole = STAFF_ROLES.includes(body.staffRole) ? body.staffRole : null;
    // A bot from before councilors were staff sends councilor as a member role.
    if (body.memberRole === 'councilor' && STAFF_ROLES.indexOf('councilor') > STAFF_ROLES.indexOf(staffRole)) staffRole = 'councilor';
    return {
      inGuild: body.inGuild,
      whitelisted: body.whitelisted === true || staffRole !== null,
      staffRole,
      memberRole: MEMBER_ROLES.includes(body.memberRole) ? body.memberRole : null
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Applies a member's Discord access to their account.
 *
 * @param {object} opts
 * @param {(sql: string, params?: any[]) => Promise<any[]>} opts.db  rows for SELECT
 * @param {(sql: string, params?: any[]) => Promise<any>} opts.execute  writes
 * @param {number} opts.accountId
 * @param {object|null} opts.access  output of fetchMemberAccess (null = unknown)
 * @returns {Promise<{ synced: boolean, changes: string[] }>}
 */
async function applyMemberAccess({ db, execute, accountId, access }) {
  const changes = [];
  if (!access || !Number.isInteger(Number(accountId))) return { synced: false, changes };
  const audit = (action, details) => execute(
    'INSERT INTO audit_logs (action, actor_account_id, target_account_id, details) VALUES (?, ?, ?, ?)',
    [action, null, accountId, JSON.stringify({ source: 'discord', ...details })]
  );

  if (access.whitelisted) {
    const approved = await db("SELECT id FROM whitelist_applications WHERE account_id = ? AND status = 'approved' LIMIT 1", [accountId]);
    if (!approved.length) {
      await execute(
        "INSERT INTO whitelist_applications (account_id, status, reviewed_by, reviewer_notes, reviewed_at) VALUES (?, 'approved', 'discord', ?, NOW())",
        [accountId, 'Whitelisted by Discord role']
      );
      await audit('whitelist:discord_grant', {});
      changes.push('whitelisted');
    }
  }

  const wanted = access.inGuild ? access.staffRole : null;
  const rows = await db('SELECT role, notes FROM staff_roles WHERE account_id = ? LIMIT 1', [accountId]);
  const current = rows[0] || null;
  const managed = Boolean(current && current.notes === DISCORD_NOTE);

  if (!current && wanted) {
    await execute('INSERT INTO staff_roles (account_id, role, notes) VALUES (?, ?, ?)', [accountId, wanted, DISCORD_NOTE]);
    await audit('staff:discord_grant', { role: wanted });
    changes.push(`staff:${wanted}`);
  } else if (!managed && current && STAFF_ROLES.indexOf(wanted) > STAFF_ROLES.indexOf(current.role)) {
    await execute('UPDATE staff_roles SET role = ?, notes = ? WHERE account_id = ?', [wanted, DISCORD_NOTE, accountId]);
    await audit('staff:discord_change', { from: current.role, to: wanted });
    changes.push(`staff:${current.role}->${wanted}`);
  } else if (managed && wanted && current.role !== wanted) {
    await execute('UPDATE staff_roles SET role = ? WHERE account_id = ? AND notes = ?', [wanted, accountId, DISCORD_NOTE]);
    await audit('staff:discord_change', { from: current.role, to: wanted });
    changes.push(`staff:${current.role}->${wanted}`);
  } else if (managed && !wanted) {
    await execute('DELETE FROM staff_roles WHERE account_id = ? AND notes = ?', [accountId, DISCORD_NOTE]);
    await audit('staff:discord_revoke', { role: current.role });
    changes.push('staff:removed');
  }

  // A bot that predates member roles sends no memberRole: leave them alone.
  if (Object.prototype.hasOwnProperty.call(access, 'memberRole')) {
    try {
      await syncMemberRole({ db, execute, accountId, wanted: access.inGuild ? access.memberRole : null, audit, changes });
    } catch (err) {
      // Before migration v44 the table is missing; whitelist and staff still synced.
      changes.push(`member:error(${err.message})`);
    }
  }

  return { synced: true, changes };
}

async function syncMemberRole({ db, execute, accountId, wanted, audit, changes }) {
  const rows = await db('SELECT role, notes FROM account_member_roles WHERE account_id = ? LIMIT 1', [accountId]);
  const current = rows[0] || null;
  const managed = Boolean(current && current.notes === DISCORD_NOTE);
  if (!current && wanted) {
    await execute('INSERT INTO account_member_roles (account_id, role, notes) VALUES (?, ?, ?)', [accountId, wanted, DISCORD_NOTE]);
    await audit('member:discord_grant', { role: wanted });
    changes.push(`member:${wanted}`);
  } else if (managed && wanted && current.role !== wanted) {
    await execute('UPDATE account_member_roles SET role = ? WHERE account_id = ? AND notes = ?', [wanted, accountId, DISCORD_NOTE]);
    await audit('member:discord_change', { from: current.role, to: wanted });
    changes.push(`member:${current.role}->${wanted}`);
  } else if (managed && !wanted) {
    await execute('DELETE FROM account_member_roles WHERE account_id = ? AND notes = ?', [accountId, DISCORD_NOTE]);
    await audit('member:discord_revoke', { role: current.role });
    changes.push('member:removed');
  }
}

/**
 * fetch + apply, never throws: signing in or pressing Play must not fail
 * because the sync did.
 */
async function syncDiscordAccess({ db, execute, accountId, discordId, botUrl, secret, fetchImpl, logger = console }) {
  try {
    const ask = () => fetchMemberAccess({ botUrl, secret, discordId, fetchImpl });
    const access = (await ask()) || (await ask());
    if (!access) logger.error(`[discord-access] account ${accountId}: the Discord bot gave no answer (${botUrl || 'BOT_INTERNAL_URL is not set'}), roles not read`);
    const result = await applyMemberAccess({ db, execute, accountId, access });
    if (result.changes.length) logger.log(`[discord-access] account ${accountId}: ${result.changes.join(', ')}`);
    return result;
  } catch (err) {
    logger.error('[discord-access] sync failed:', err.message);
    return { synced: false, changes: [] };
  }
}

module.exports = { DISCORD_NOTE, MEMBER_ROLES, fetchMemberAccess, applyMemberAccess, syncDiscordAccess };
