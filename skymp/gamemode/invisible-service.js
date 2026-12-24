'use strict';

/**
 * Staff invisibility: /staffinvis (or /sinvis) hides your body from everyone,
 * the same command shows it again. It uses the hide flag of
 * staff-disguise-service, so every game nearby hides you, not only your own.
 *
 * Only the body goes: your name, the player list and map markers stay. It ends
 * when you leave. Every use is audited (staff:invisible).
 */

const commands = require('./commands');
const disguise = require('./staff-disguise-service');

const PERMISSION = 'staffinvis';

function admin() { return require('./admin-service'); }

/** @returns {Promise<{ok: true, on: boolean} | {ok: false, error: string}>} */
async function toggle(actorId) {
  if (!admin().hasPermission(actorId, PERMISSION)) return { ok: false, error: '[Staff] You do not have permission to use invisibility.' };
  const me = commands.getActiveCharacterData(actorId);
  if (!me) return { ok: false, error: '[Staff] Your character is not loaded.' };
  const on = !disguise.isHidden(actorId);
  disguise.setHidden(actorId, on);
  await admin().auditLog(me.accountId, null, 'staff:invisible',
    `role=${admin().getRole(actorId)} state=${on ? 'enabled' : 'disabled'} char=${me.characterId}`);
  return { ok: true, on };
}

function commandDefs() {
  return [{
    name: ['/staffinvis', '/sinvis'],
    description: '[Staff] Hide or show your body',
    usage: '/staffinvis',
    handler: async (actorId) => {
      try {
        const r = await toggle(actorId);
        commands.sendNotification(actorId, r.ok ? `[Staff] Invisibility ${r.on ? 'enabled' : 'disabled'}.` : r.error);
      } catch (err) {
        console.error('[staffinvis] Failed:', err.message);
        commands.sendNotification(actorId, '[Staff] Could not change your visibility. Check the server log.');
      }
    }
  }];
}

module.exports = { PERMISSION, toggle, commandDefs };
