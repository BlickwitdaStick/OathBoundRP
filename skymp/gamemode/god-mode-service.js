'use strict';

/**
 * Staff god mode, held by the server.
 *
 * SkyMP works out weapon and creature damage on the server
 * (ActionListener::OnWeaponHit) and kills the actor at 0 health, so the
 * console's `tgm` only protects the local client: creatures and NPCs still
 * take the health down and the player falls. While god mode is on for an
 * actor:
 *   - a fast tick puts health, magicka and stamina back to full and clears
 *     isDead;
 *   - a hit that still reaches 0 never downs them: death-service asks
 *     `absorbDeath` first, which stands them straight back up.
 * It lasts until it is turned off or the character leaves.
 */

const commands = require('./commands');

const PERMISSION = 'god_mode';
const TICK_MS = 200;
const FULL = Object.freeze({ health: 1, magicka: 1, stamina: 1 });

/** actorId -> characterId of characters in god mode */
const _on = new Map();
let _timer = null;
let _removalHooked = false;

function admin() { return require('./admin-service'); }
function api() { return typeof mp === 'undefined' ? null : mp; }

function isOn(actorId) {
  return _on.has(actorId);
}

/** Full health, magicka and stamina; alive. Returns false when the actor is gone. */
function restore(actorId) {
  const m = api();
  if (!m) return false;
  try {
    if (m.get(actorId, 'isDead')) m.set(actorId, 'isDead', false);
    const p = m.get(actorId, 'percentages') || {};
    if (!(p.health >= 1 && p.magicka >= 1 && p.stamina >= 1)) m.set(actorId, 'percentages', { ...FULL });
    return true;
  } catch {
    return false;
  }
}

function tick() {
  for (const actorId of [..._on.keys()]) {
    if (!restore(actorId)) _on.delete(actorId);
  }
}

function startTick() {
  if (_timer) return;
  _timer = setInterval(tick, TICK_MS);
  if (typeof _timer.unref === 'function') _timer.unref();
}

function stopTickIfIdle() {
  if (_on.size || !_timer) return;
  clearInterval(_timer);
  _timer = null;
}

function hookRemoval() {
  if (_removalHooked || typeof commands.onCharacterRemoved !== 'function') return;
  _removalHooked = true;
  commands.onCharacterRemoved((actorId) => { _on.delete(actorId); stopTickIfIdle(); });
}

/**
 * Called by death-service before it downs a player. In god mode the fall is
 * undone on the spot.
 * @returns {boolean} true when the death was absorbed
 */
function absorbDeath(actorId) {
  if (!isOn(actorId)) return false;
  restore(actorId);
  return true;
}

/**
 * Turns god mode on or off for an online character.
 * @param {number} staffActorId who asks (needs the god_mode permission)
 * @param {number} targetActorId whose god mode changes
 * @param {boolean} [wanted] on/off; omitted = toggle
 * @returns {Promise<{ok: true, on: boolean} | {ok: false, error: string}>}
 */
async function setGodMode(staffActorId, targetActorId, wanted) {
  if (!admin().hasPermission(staffActorId, PERMISSION)) return { ok: false, error: 'Permission denied: god mode needs admin.' };
  const target = commands.getActiveCharacterData(targetActorId);
  if (!target) return { ok: false, error: 'That character is not online.' };
  const on = typeof wanted === 'boolean' ? wanted : !isOn(targetActorId);
  hookRemoval();
  if (on) {
    _on.set(targetActorId, target.characterId);
    restore(targetActorId);
    startTick();
  } else {
    _on.delete(targetActorId);
    stopTickIfIdle();
  }
  const me = commands.getActiveCharacterData(staffActorId);
  await admin().auditLog(me?.accountId, target.accountId ?? null, on ? 'staff:godOn' : 'staff:godOff',
    `role=${admin().getRole(staffActorId)} target=#${target.charNumber ?? '?'} char=${target.characterId}`);
  if (targetActorId !== staffActorId) {
    commands.sendNotification(targetActorId, on ? 'A member of staff made you invulnerable.' : 'You are no longer invulnerable.');
  }
  return { ok: true, on };
}

function commandDefs() {
  return [{
    name: ['/god'],
    description: '[Staff] Toggle server-side god mode (no damage from creatures, NPCs or players)',
    usage: '/god [player#]',
    handler: async (actorId, args) => {
      const arg = String(args || '').trim();
      let target = actorId;
      if (arg) {
        const n = require('./core/character-numbers').parseCharacterNumber(arg);
        const found = n === null ? null : commands.getActorByCharacterNumber(n);
        if (!found) return commands.sendNotification(actorId, `Usage: /god [player#]. No one with number ${arg} is online.`);
        target = found;
      }
      const r = await setGodMode(actorId, target, undefined);
      if (!r.ok) return commands.sendNotification(actorId, r.error);
      const who = target === actorId ? 'You are' : `#${commands.getActiveCharacterData(target)?.charNumber ?? '?'} is`;
      commands.sendNotification(actorId, `${who} ${r.on ? 'now invulnerable (god mode on)' : 'no longer invulnerable (god mode off)'}.`);
    }
  }];
}

function shutdown() {
  _on.clear();
  stopTickIfIdle();
}

module.exports = { PERMISSION, TICK_MS, isOn, restore, absorbDeath, setGodMode, commandDefs, shutdown, _tick: tick };
