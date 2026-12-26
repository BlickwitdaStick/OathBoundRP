'use strict';

/**
 * Borders, citizenship and roles, set by staff in game.
 *
 * Borders (`server_flags.borders`, migration v61):
 *   open    everyone travels between Skyrim and Cyrodiil;
 *   closed  a player without whitelist (citizenship) stays in Cyrodiil:
 *           anyone found outside a Beyond Skyrim: Bruma cell or world is
 *           sent back to Bruma. Staff are never held.
 * Applicants (Discord role, no whitelist yet) stay in Cyrodiil even with open
 * borders while the server whitelist is on.
 * Citizenship: /whitelist and /unwhitelist (permission manage_whitelist),
 * the same approved row in whitelist_applications the panel and Discord
 * write.
 * Roles: /setrole (permission manage_staff) gives a staff role
 * (advisor, moderator, admin = Staff / Jarls, senior, councilor, owner) or a
 * member role (tester), or takes
 * them away with "none". Rows set here are marked IN_GAME_NOTE, so the
 * Discord sync (apps/web/discordAccess.js) never removes them.
 */

const db = require('./database');
const commands = require('./commands');

const CHECK_MS = 5000;
const FLAG = 'borders';
const IN_GAME_NOTE = 'in-game';
const STAFF_ROLES = Object.freeze(['advisor', 'moderator', 'admin', 'senior', 'councilor', 'owner']);
const MEMBER_ROLES = Object.freeze(['tester']);
/** Names players type for a role, besides the role itself. */
const ROLE_ALIASES = Object.freeze({ staff: 'admin', jarl: 'admin', founder: 'owner', 'senior staff': 'senior', seniorstaff: 'senior' });
/** Cells and worlds of these plugins are Cyrodiil. */
const CYRODIIL_PLUGINS = Object.freeze(['bsheartland.esm']);
const BRUMA = Object.freeze({ cellOrWorldDesc: 'a764b:BSHeartland.esm', pos: [57592, 203505, 8193], rot: [0, 0, 0] });

let _open = true;
let _timer = null;
let _removalHooked = false;
/** actorId -> true/false: the account has an approved whitelist */
const _citizen = new Map();
/** actorId -> true/false: the account has the applicant role */
const _applicant = new Map();

function admin() { return require('./admin-service'); }
function api() { return typeof mp === 'undefined' ? null : mp; }

function isOpen() { return _open; }

function inCyrodiil(cellOrWorldDesc) {
  const plugin = String(cellOrWorldDesc || '').split(':')[1];
  return Boolean(plugin) && CYRODIIL_PLUGINS.includes(plugin.trim().toLowerCase());
}

async function loadFlag() {
  try {
    const rows = await db.query('SELECT flag_value FROM server_flags WHERE flag_key = ?', [FLAG]);
    _open = !(rows[0] && rows[0].flag_value === 'closed');
  } catch (err) {
    console.error('[borders] Could not read the borders flag (migration v61?):', err.message);
  }
}

async function isCitizen(actorId) {
  if (_citizen.has(actorId)) return _citizen.get(actorId);
  const c = commands.getActiveCharacterData(actorId);
  if (!c || !c.accountId) return true;
  const rows = await db.query("SELECT id FROM whitelist_applications WHERE account_id = ? AND status = 'approved' LIMIT 1", [c.accountId]);
  const yes = rows.length > 0;
  // Only a yes is kept: the web panel can approve someone who is online.
  if (yes) _citizen.set(actorId, true);
  return yes;
}

async function approve(accountId) {
  const wl = await db.query("SELECT id FROM whitelist_applications WHERE account_id = ? AND status = 'approved' LIMIT 1", [accountId]);
  if (wl.length) return;
  await db.query(
    "INSERT INTO whitelist_applications (account_id, status, reviewed_by, reviewer_notes, reviewed_at) VALUES (?, 'approved', 'in-game', 'Role given in game', NOW())",
    [accountId]
  );
}

/** With the whitelist on, an applicant (Discord role) plays in Bruma only, open borders or not. */
async function isApplicant(actorId) {
  if (String(process.env.WHITELIST_REQUIRED || '').trim().toLowerCase() === 'false') return false;
  if (_applicant.has(actorId)) return _applicant.get(actorId);
  const c = commands.getActiveCharacterData(actorId);
  if (!c || !c.accountId) return false;
  const rows = await db.query("SELECT role FROM account_member_roles WHERE account_id = ? AND role = 'applicant' LIMIT 1", [c.accountId]);
  _applicant.set(actorId, rows.length > 0);
  return rows.length > 0;
}

/** The Hall of Order, where new characters are made: nobody is sent away from it. */
function inHall(cellOrWorldDesc) {
  return String(cellOrWorldDesc || '').toLowerCase() === String(require('./data/tutorial-hall.json').cell).toLowerCase();
}

/** Sends every player without citizenship found outside Cyrodiil back to Bruma. */
async function check() {
  const m = api();
  if (!m) return 0;
  let sent = 0;
  for (const actorId of commands.listActiveActorIds()) {
    try {
      if (admin().getRole(actorId)) continue;
      const loc = m.get(actorId, 'locationalData');
      if (!loc || inCyrodiil(loc.cellOrWorldDesc) || inHall(loc.cellOrWorldDesc)) continue;
      if (_open && !(await isApplicant(actorId))) continue;
      if (await isCitizen(actorId)) continue;
      m.set(actorId, 'locationalData', { ...BRUMA, pos: BRUMA.pos.slice(), rot: BRUMA.rot.slice() });
      commands.sendNotification(actorId, _open ? 'Applicants play in Bruma. Skyrim opens to you once you are whitelisted.' : 'The borders are closed. Without citizenship you stay in Cyrodiil.');
      sent++;
    } catch (err) {
      console.error(`[borders] Check failed for ${actorId.toString(16)}:`, err.message);
    }
  }
  return sent;
}

function hookRemoval() {
  if (_removalHooked || typeof commands.onCharacterRemoved !== 'function') return;
  _removalHooked = true;
  commands.onCharacterRemoved((actorId) => { _citizen.delete(actorId); _applicant.delete(actorId); });
}

async function initialize() {
  hookRemoval();
  await loadFlag();
  if (!_timer) {
    _timer = setInterval(() => { check().catch((err) => console.error('[borders] check failed:', err.message)); }, CHECK_MS);
    if (typeof _timer.unref === 'function') _timer.unref();
  }
  console.log(`[borders] Borders are ${_open ? 'open' : 'closed'}.`);
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
}

function audit(staffActorId, targetAccountId, action, details) {
  const me = commands.getActiveCharacterData(staffActorId);
  return admin().auditLog(me?.accountId ?? null, targetAccountId ?? null, action, `role=${admin().getRole(staffActorId)} ${details}`);
}

/** @returns {Promise<{ok: boolean, error?: string, open?: boolean}>} */
async function setBorders(staffActorId, open) {
  if (!admin().hasPermission(staffActorId, 'manage_borders')) return { ok: false, error: 'Permission denied: borders need admin.' };
  const me = commands.getActiveCharacterData(staffActorId);
  await db.query(
    'INSERT INTO server_flags (flag_key, flag_value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE flag_value = VALUES(flag_value), updated_by = VALUES(updated_by)',
    [FLAG, open ? 'open' : 'closed', me?.accountId ?? null]
  );
  _open = open;
  await audit(staffActorId, null, open ? 'staff:bordersOpen' : 'staff:bordersClosed', '');
  if (!open) await check();
  return { ok: true, open };
}

/** Online player by character number (the chat turns "#12" into "0x<actorId>"). */
function resolvePlayer(arg) {
  const text = String(arg || '').trim();
  if (/^0x[0-9a-f]+$/i.test(text)) {
    const id = Number.parseInt(text.slice(2), 16);
    return commands.getActiveCharacterData(id) ? id : null;
  }
  const n = require('./core/character-numbers').parseCharacterNumber(text);
  return n === null ? null : commands.getActorByCharacterNumber(n);
}

function labelOf(actorId) {
  const c = commands.getActiveCharacterData(actorId);
  return `#${c?.charNumber ?? '?'} ${`${c?.firstName || ''} ${c?.lastName || ''}`.trim()}`.trim();
}

/** Grants (true) or takes away (false) citizenship. */
async function setCitizen(staffActorId, targetActorId, on) {
  if (!admin().hasPermission(staffActorId, 'manage_whitelist')) return { ok: false, error: 'Permission denied.' };
  const target = commands.getActiveCharacterData(targetActorId);
  if (!target || !target.accountId) return { ok: false, error: 'That character is not online.' };
  const me = commands.getActiveCharacterData(staffActorId);
  const reviewer = `in-game #${me?.charNumber ?? '?'}`;
  if (on) {
    const rows = await db.query("SELECT id FROM whitelist_applications WHERE account_id = ? AND status = 'approved' LIMIT 1", [target.accountId]);
    if (!rows.length) {
      await db.query(
        "INSERT INTO whitelist_applications (account_id, status, reviewed_by, reviewer_notes, reviewed_at) VALUES (?, 'approved', ?, ?, NOW())",
        [target.accountId, reviewer, 'Citizenship granted in game']
      );
    }
  } else {
    await db.query(
      "UPDATE whitelist_applications SET status = 'rejected', reviewed_by = ?, reviewer_notes = ?, reviewed_at = NOW() WHERE account_id = ? AND status = 'approved'",
      [reviewer, 'Citizenship taken away in game', target.accountId]
    );
  }
  _citizen.set(targetActorId, on);
  await audit(staffActorId, target.accountId, on ? 'whitelist:ingame_grant' : 'whitelist:ingame_revoke', `char=${target.characterId}`);
  if (targetActorId !== staffActorId) {
    commands.sendNotification(targetActorId, on ? 'You were granted citizenship: you may travel anywhere.' : 'Your citizenship was taken away.');
  }
  if (!on) await check();
  return { ok: true, on };
}

/** 0 = no role, higher = stronger (admin-service STAFF_ROLE_ORDER). */
function rankOf(role) {
  const order = admin().STAFF_ROLE_ORDER;
  const i = order.indexOf(role);
  return i < 0 ? 0 : order.length - i;
}

/**
 * Gives a staff or member role, or "none" to take both away. Only the Founder
 * may give any role: everyone else gives roles below their own, to players
 * who are below them, so nobody can hand out powers they do not have.
 */
async function setRole(staffActorId, targetActorId, role) {
  if (!admin().hasPermission(staffActorId, 'manage_staff')) return { ok: false, error: 'Permission denied.' };
  const typed = String(role || '').trim().toLowerCase();
  const wanted = ROLE_ALIASES[typed] || typed;
  if (wanted !== 'none' && !STAFF_ROLES.includes(wanted) && !MEMBER_ROLES.includes(wanted)) {
    return { ok: false, error: `Roles: ${[...STAFF_ROLES, ...MEMBER_ROLES, 'none'].join(', ')}.` };
  }
  if (targetActorId === staffActorId) return { ok: false, error: 'You cannot change your own role.' };
  const mine = admin().getRole(staffActorId);
  if (mine !== 'owner' && (rankOf(wanted) >= rankOf(mine) || rankOf(admin().getRole(targetActorId)) >= rankOf(mine))) {
    return { ok: false, error: 'You can only give roles below your own, to players below you.' };
  }
  const target = commands.getActiveCharacterData(targetActorId);
  if (!target || !target.accountId) return { ok: false, error: 'That character is not online.' };
  const acc = target.accountId;

  if (STAFF_ROLES.includes(wanted)) {
    await db.query(
      'INSERT INTO staff_roles (account_id, role, notes) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE role = VALUES(role), notes = VALUES(notes)',
      [acc, wanted, IN_GAME_NOTE]
    );
    // Councilor used to be a member role; one account holds one or the other.
    await db.query("DELETE FROM account_member_roles WHERE account_id = ? AND role = 'councilor'", [acc]);
    // Staff can always play: citizenship comes with the role.
    await approve(acc);
    _citizen.set(targetActorId, true);
  } else if (MEMBER_ROLES.includes(wanted)) {
    await db.query(
      'INSERT INTO account_member_roles (account_id, role, notes) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE role = VALUES(role), notes = VALUES(notes)',
      [acc, wanted, IN_GAME_NOTE]
    );
    await approve(acc);
    _citizen.set(targetActorId, true);
  } else {
    await db.query('DELETE FROM staff_roles WHERE account_id = ?', [acc]);
    await db.query('DELETE FROM account_member_roles WHERE account_id = ?', [acc]);
  }

  // The staff powers in memory follow at once, no relog.
  admin().removeStaffRole(targetActorId);
  await admin().registerStaffRole(targetActorId, acc);

  await audit(staffActorId, acc, 'staff:setRole', `char=${target.characterId} role=${wanted}`);
  commands.sendNotification(targetActorId, wanted === 'none' ? 'Your server role was taken away.' : `You now have the ${(admin().ROLE_NAMES || {})[wanted] || wanted} role on this server.`);
  return { ok: true, role: wanted };
}

function commandDefs() {
  const say = (actorId, text) => commands.sendNotification(actorId, text);
  return [
    {
      name: ['/borders'],
      description: '[Staff] Open or close the borders: closed keeps players without citizenship in Cyrodiil',
      usage: '/borders [open|closed]',
      handler: async (actorId, args) => {
        const arg = String(args || '').trim().toLowerCase();
        if (!arg) return say(actorId, `The borders are ${_open ? 'open' : 'closed'}. Usage: /borders open|closed`);
        if (arg !== 'open' && arg !== 'closed' && arg !== 'close') return say(actorId, 'Usage: /borders open|closed');
        const r = await setBorders(actorId, arg === 'open');
        say(actorId, r.ok ? `The borders are now ${r.open ? 'open' : 'closed'}.` : r.error);
      }
    },
    {
      name: ['/whitelist', '/citizen'],
      description: '[Staff] Grant citizenship (whitelist) to an online player',
      usage: '/whitelist <player#>',
      handler: async (actorId, args) => {
        const target = resolvePlayer(args);
        if (!target) return say(actorId, 'Usage: /whitelist <player#>. That player is not online.');
        const r = await setCitizen(actorId, target, true);
        say(actorId, r.ok ? `${labelOf(target)} is now a citizen.` : r.error);
      }
    },
    {
      name: ['/unwhitelist', '/uncitizen'],
      description: '[Staff] Take citizenship (whitelist) away from an online player',
      usage: '/unwhitelist <player#>',
      handler: async (actorId, args) => {
        const target = resolvePlayer(args);
        if (!target) return say(actorId, 'Usage: /unwhitelist <player#>. That player is not online.');
        const r = await setCitizen(actorId, target, false);
        say(actorId, r.ok ? `${labelOf(target)} is no longer a citizen.` : r.error);
      }
    },
    {
      name: ['/setrole'],
      description: '[Owner] Give an online player a server role: owner, councilor, senior, staff, moderator, advisor, tester or none',
      usage: '/setrole <player#> <role>',
      handler: async (actorId, args) => {
        const [who, role] = String(args || '').trim().split(/\s+/);
        const target = resolvePlayer(who);
        if (!target || !role) return say(actorId, 'Usage: /setrole <player#> <owner|councilor|senior|staff|moderator|advisor|tester|none>');
        const r = await setRole(actorId, target, role);
        say(actorId, r.ok ? `${labelOf(target)}: ${r.role === 'none' ? 'role taken away' : `now ${r.role}`}.` : r.error);
      }
    }
  ];
}

function _reset() {
  shutdown();
  _open = true;
  _citizen.clear();
  _applicant.clear();
  _removalHooked = false;
}

module.exports = {
  BRUMA, IN_GAME_NOTE, STAFF_ROLES, MEMBER_ROLES,
  isOpen, inCyrodiil, isCitizen, check, setBorders, setCitizen, setRole,
  commandDefs, initialize, shutdown, _reset
};
