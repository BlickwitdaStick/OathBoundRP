'use strict';

/**
 * Keeps a live server working when SkyMP reloads phase0-basic.js.
 *
 * skymp5-server watches the gamemode file and, when its contents change
 * (an upload while the server runs), calls clear(), which drops every
 * property and event source made with mp.makeProperty / mp.makeEventSource,
 * and runs the file again. Every other module is still cached and still
 * running, so the second run either starts the services twice or stops
 * partway, and the properties are not all made again. Every UI channel
 * (browserModal, browserVisible, the select screen, chat, panels) then fails
 * with "Property 'x' doesn't exist": a black screen, no chat, no menus, until
 * a restart.
 *
 * So the first run records each makeProperty / makeEventSource, and any later
 * run puts them all back and does nothing else. New code still needs a
 * restart; the log says so.
 */

const _made = [];
let _originals = null;

function isReload() {
  return _originals !== null;
}

/** First run: wrap mp.makeProperty / mp.makeEventSource to remember each call. */
function record(api) {
  if (!api || _originals) return;
  _originals = {};
  for (const fn of ['makeProperty', 'makeEventSource']) {
    if (typeof api[fn] !== 'function') continue;
    const original = api[fn].bind(api);
    _originals[fn] = original;
    api[fn] = (name, options) => {
      const result = original(name, options);
      _made.push([fn, name, options]);
      return result;
    };
  }
}

/** Later runs: make everything again on the cleared server. Returns how many were restored. */
function restore(logger = console) {
  let ok = 0;
  for (const [fn, name, options] of _made) {
    try {
      _originals[fn](name, options);
      ok++;
    } catch (err) {
      logger.error(`[reload-guard] Could not restore ${fn} '${name}':`, err.message);
    }
  }
  logger.warn(`[reload-guard] phase0-basic.js changed on disk and SkyMP reloaded it while running. Restored ${ok}/${_made.length} properties and event sources; the running code is unchanged. Restart the server to load new code.`);
  return ok;
}

function _reset() {
  _made.length = 0;
  _originals = null;
}

module.exports = { isReload, record, restore, _made, _reset };
