'use strict';

/**
 * Weapon hits for whoever asks. The server has one `mp.onWeaponHit`, which
 * gear-care-service owns; it passes every hit on here.
 */

const _subscribers = new Map();

/** @param {(targetId: number, aggressorId: number, source: number, blocked: boolean, power: boolean) => void} fn */
function subscribe(name, fn) { _subscribers.set(name, fn); }
function unsubscribe(name) { return _subscribers.delete(name); }

function emit(...hit) {
  for (const [name, fn] of _subscribers) {
    try { fn(...hit); } catch (err) { console.error(`[weapon-hit-events] ${name}:`, err.message); }
  }
}

module.exports = { subscribe, unsubscribe, emit };
