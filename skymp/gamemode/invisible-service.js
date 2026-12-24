
/**
 * invisible-service.js
 *
 * Staff-only character model invisibility toggle.
 *
 * Commands:
 *   /staffinvis
 *   /sinvis
 *
 * Only changes the character model's alpha.
 * Does not modify names, player lists, or map markers.
 */

const commands = require('./commands');
const admin = require('./admin-service');
const { actorRef } = require('./core/papyrus');

let instance = null;

class InvisibleService {
  constructor() {
    this.invisibleActors = new Set();

    // Prevent stale invisibility state if SkyMP reuses an actor ID.
    this.unsubscribeCharacterRemoved = commands.onCharacterRemoved(
      (actorId) => {
        this.invisibleActors.delete(actorId);
      }
    );

    console.log('[staffinvis] Service initialized.');
  }

  /**
   * Toggle the calling staff member's character model.
   */
  async setInvisible(actorId) {
    // Staff permission check.
    if (!admin.hasPermission(actorId, 'staffinvis')) {
      commands.sendNotification(
        actorId,
        '[Staff] You do not have permission to use invisibility.'
      );
      return false;
    }

    if (typeof mp === 'undefined') {
      commands.sendNotification(
        actorId,
        '[Staff] Game API is unavailable.'
      );
      return false;
    }

    const character = commands.getActiveCharacterData(actorId);

    if (!character) {
      commands.sendNotification(
        actorId,
        '[Staff] Your character is not loaded.'
      );
      return false;
    }

    const becomingInvisible = !this.invisibleActors.has(actorId);
    const alpha = becomingInvisible ? 0.0 : 1.0;

    try {
      // Change only the actor model's visibility.
      mp.callPapyrusFunction(
        'method',
        'Actor',
        'SetAlpha',
        actorRef(actorId),
        [alpha, false]
      );

      if (becomingInvisible) {
        this.invisibleActors.add(actorId);
      } else {
        this.invisibleActors.delete(actorId);
      }

      const state = becomingInvisible ? 'enabled' : 'disabled';

      await admin.auditLog(
        character.accountId,
        null,
        'staff:invisible',
        `role=${admin.getRole(actorId)} state=${state} actorId=0x${actorId.toString(16)}`
      );

      commands.sendNotification(
        actorId,
        becomingInvisible
          ? '[Staff] Invisibility enabled.'
          : '[Staff] Invisibility disabled.'
      );

      console.log(
        `[staff-invisible] Actor 0x${actorId.toString(16)} ${state}.`
      );

      return true;

    } catch (err) {
      console.error(
        '[staff-invisible] Failed to change visibility:',
        err
      );

      commands.sendNotification(
        actorId,
        '[Staff] Could not change your visibility. Check the server log.'
      );

      return false;
    }
  }

  /**
   * Check this service's current visibility state.
   */
  isInvisible(actorId) {
    return this.invisibleActors.has(actorId);
  }

  /**
   * Clean up service state.
   */
  shutdown() {
    if (this.unsubscribeCharacterRemoved) {
      this.unsubscribeCharacterRemoved();
      this.unsubscribeCharacterRemoved = null;
    }

    this.invisibleActors.clear();

    console.log('[staff-invisible] Service shut down.');
  }
}

function getInstance() {
  if (!instance) {
    instance = new InvisibleService();
  }

  return instance;
}

module.exports = {
  getInstance
};
