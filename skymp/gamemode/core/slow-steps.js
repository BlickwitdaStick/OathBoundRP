'use strict';

/**
 * Names whatever holds the server up. Everything runs on one thread: while one
 * timer works, nobody moves on anyone else's screen. A timer step longer than
 * SLOW_MS is logged with the file it was started from, and so is a pause no
 * timer explains (an event of the server, a script).
 */

const SLOW_MS = 100;
const PAUSE_MS = 400;
const CHECK_MS = 500;
/** The same file is named at most this often. */
const QUIET_MS = 30000;

function callerFile() {
  const line = String(new Error().stack).split('\n').slice(3).find((l) => !l.includes('slow-steps.js')) || '';
  const at = line.match(/([^\\/(]+\.js):(\d+)/);
  return at ? `${at[1]}:${at[2]}` : 'unknown';
}

function install({ root = globalThis, now = () => performance.now(), logger = console } = {}) {
  if (root.__obSlowSteps) return;
  root.__obSlowSteps = true;
  const original = root.setInterval;
  const saidAt = new Map();
  let explained = 0;

  function say(where, text) {
    const t = now();
    if (saidAt.has(where) && t - saidAt.get(where) < QUIET_MS) return;
    saidAt.set(where, t);
    logger.warn(`[lag] ${text}`);
  }

  root.setInterval = function setIntervalTimed(fn, ms, ...args) {
    if (typeof fn !== 'function') return original(fn, ms, ...args);
    const where = callerFile();
    return original(function timed(...a) {
      const start = now();
      try { return fn.apply(this, a); } finally {
        const took = now() - start;
        explained += took;
        if (took >= SLOW_MS) say(where, `${where} held the server for ${Math.round(took)} ms`);
      }
    }, ms, ...args);
  };

  let last = now();
  const timer = original(() => {
    const t = now();
    const pause = t - last - CHECK_MS - explained;
    last = t;
    explained = 0;
    if (pause >= PAUSE_MS) say('pause', `the server stood still for ${Math.round(pause)} ms outside its timers`);
  }, CHECK_MS);
  if (timer && timer.unref) timer.unref();
}

module.exports = { install, SLOW_MS };
