'use strict';

/**
 * Opens the race menu for a new character once the player is really in the
 * world. SkyMP shows it 0.3 s after the server asks, and a player switched to
 * a new body from the character select is still on the loading screen then:
 * Skyrim drops the menu, the character never gets a look, and other players
 * see nothing of it.
 *
 * The owner's game runs UPDATE_OWNER every frame: it waits until no loading
 * screen has been up for SETTLE_MS, then shows the menu once per token (the
 * token lives in sp.storage, so a relog does not show it again). The property
 * is cleared when the character's look changes, i.e. the menu was used.
 *
 * Staff can reopen it with /racemenu <player#>, and /unfinished lists the
 * characters without a look. A new character left in its first race menu is
 * removed (core/unfinished-characters.js).
 */

const commands = require('./commands');
const unfinished = require('./core/unfinished-characters');

const PROPERTY = 'obRaceMenu';
const SETTLE_MS = 3000;
/** A loading screen this soon after the menu opened closed it (a body switch): show it again. */
const DROPPED_WITHIN_MS = 20000;
const WATCH_MS = 5000;
const WATCH_LIMIT_MS = 30 * 60 * 1000;
/** Characters named in the /unfinished message; the server log has them all. */
const LIST_SHOWN = 5;

const UPDATE_OWNER = `
  var v = ctx.value;
  if (!v) return;
  // A request older than the watch window is one left on the body: ignore it.
  var vAt = Number(String(v).split(':')[1]);
  if (vAt && Date.now() - vAt > ${WATCH_LIMIT_MS}) return;
  var sp = ctx.sp;
  var busy = false, open = false;
  try {
    open = sp.Ui.isMenuOpen('RaceSex Menu');
    busy = sp.Ui.isMenuOpen('Loading Menu') || sp.Ui.isMenuOpen('Main Menu');
  } catch (e) { busy = true; }
  var t = Date.now();
  if (open) {
    sp.storage['obRaceMenuShown'] = v;
    if (sp.storage['obRaceMenuOpenFor'] !== v) { sp.storage['obRaceMenuOpenFor'] = v; sp.storage['obRaceMenuOpenAt'] = t; }
    return;
  }
  if (sp.storage['obRaceMenuShown'] === v) {
    // A load right after the menu opened (the switch to the new body) closed
    // it before the player used it: show it again once the load is over.
    if (busy && sp.storage['obRaceMenuOpenFor'] === v && t - (sp.storage['obRaceMenuOpenAt'] || 0) < ${DROPPED_WITHIN_MS}) {
      sp.storage['obRaceMenuShown'] = null;
      sp.storage['obRaceMenuOpenFor'] = 'dropped:' + v;
      ctx.state.rmAt = 0;
    }
    return;
  }
  if (busy) { ctx.state.rmAt = 0; return; }
  if (!ctx.state.rmAt) { ctx.state.rmAt = t; return; }
  if (t - ctx.state.rmAt < ${SETTLE_MS}) return;
  sp.storage['obRaceMenuShown'] = v;
  try { sp.Game.showRaceMenu(); } catch (e) {}
`;

let _made = false;
let _timer = null;
/** actorId → { look, since } */
const _pending = new Map();

function api() { return typeof mp !== 'undefined' ? mp : null; }
function admin() { return require('./admin-service'); }

function lookOf(m, actorId) {
  try { return JSON.stringify(m.get(actorId, 'appearance') || null); } catch { return 'null'; }
}

function ensureProperty(m) {
  if (_made || typeof m.makeProperty !== 'function') return;
  m.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER, updateNeighbor: '' });
  _made = true;
}

function watch() {
  const m = api();
  if (!m) return;
  const now = Date.now();
  for (const [actorId, p] of _pending) {
    let done = now - p.since > WATCH_LIMIT_MS;
    if (!done && lookOf(m, actorId) !== p.look) {
      done = true;
      // A new race or sex changes the base attributes of the skills menu.
      try { require('./skills-service').refreshRace(actorId).catch(() => {}); } catch (_) { /* skills off */ }
    }
    if (!done) continue;
    _pending.delete(actorId);
    try { m.set(actorId, PROPERTY, ''); } catch (_) { /* actor gone */ }
  }
  if (!_pending.size && _timer) { clearInterval(_timer); _timer = null; }
}

/** Shows the race menu on `actorId`'s game as soon as it has loaded in. */
function open(actorId) {
  const m = api();
  if (!m) return false;
  try {
    ensureProperty(m);
    m.set(actorId, PROPERTY, `${(actorId >>> 0).toString(16)}:${Date.now()}`);
  } catch (err) {
    console.error(`[racemenu] Could not open the race menu for ${(actorId >>> 0).toString(16)}:`, err.message);
    return false;
  }
  unfinished.beginOnBody(actorId);
  _pending.set(actorId >>> 0, { look: lookOf(m, actorId), since: Date.now() });
  if (!_timer) {
    _timer = setInterval(watch, WATCH_MS);
    if (_timer.unref) _timer.unref();
  }
  return true;
}

function resolvePlayer(arg) {
  const text = String(arg || '').trim();
  if (/^0x[0-9a-f]+$/i.test(text)) {
    const id = Number.parseInt(text.slice(2), 16);
    return commands.getActiveCharacterData(id) ? id : null;
  }
  const n = require('./core/character-numbers').parseCharacterNumber(text);
  return n === null ? null : commands.getActorByCharacterNumber(n);
}

function commandDefs() {
  const say = (actorId, text) => commands.sendNotification(actorId, text);
  return [{
    name: ['/racemenu'],
    description: '[Staff] Reopen the race menu for an online player',
    usage: '/racemenu <player#>',
    handler: async (actorId, args) => {
      if (!admin().hasPermission(actorId, 'manage_whitelist')) return say(actorId, 'Permission denied.');
      const target = resolvePlayer(args);
      if (!target) return say(actorId, 'Usage: /racemenu <player#>. That player is not online.');
      // The server keeps a look only while it has the menu marked open.
      try { api().setRaceMenuOpen(target, true); } catch (err) { console.error('[racemenu] setRaceMenuOpen failed:', err.message); }
      say(actorId, open(target) ? 'The race menu opens for them in a few seconds.' : 'Could not open the race menu.');
    }
  }, {
    name: ['/unfinished'],
    description: '[Staff] List characters that have no look or race',
    usage: '/unfinished',
    handler: async (actorId) => {
      if (!admin().hasPermission(actorId, 'manage_whitelist')) return say(actorId, 'Permission denied.');
      let rows;
      try {
        rows = await unfinished.listWithoutLook();
      } catch (err) {
        console.error('[racemenu] /unfinished failed:', err.message);
        return say(actorId, 'Could not read the characters.');
      }
      const lines = rows.map((r) => {
        const name = `${r.first_name} ${r.last_name}`.trim();
        const menu = Number(r.look_state) === unfinished.LOOK.IN_MENU ? ', in the race menu' : '';
        return `${name} (character ${r.id}, ${r.username || `account ${r.account_id}`}${menu})`;
      });
      for (const line of lines) console.log(`[racemenu] no look: ${line}`);
      if (!lines.length) return say(actorId, 'Every character has a look.');
      say(actorId, `${lines.length} without a look, all in the server log: ${lines.slice(0, LIST_SHOWN).join('; ')}`);
    }
  }];
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  if (_staleTimer) clearInterval(_staleTimer);
  _staleTimer = null;
  unfinished.stop();
  _pending.clear();
}

/**
 * Makes the property when the gamemode loads. A property made later never
 * reaches players already online (the server has client hot-reload off), so
 * the menu did not open for them.
 */
/**
 * The property is saved with the body. One left set (the server restarted
 * before the look changed, which is what clears it) opened the race menu at
 * every login: a player in the world who is not waiting for the menu gets it
 * cleared, and the server's own race menu flag with it.
 */
function clearStale() {
  const m = api();
  if (!m || typeof commands.listActiveActorIds !== 'function') return 0;
  let cleared = 0;
  for (const actorId of commands.listActiveActorIds()) {
    const a = actorId >>> 0;
    if (_pending.has(a)) continue;
    let v = '';
    try { v = m.get(a, PROPERTY); } catch (_) { continue; }
    if (!v) continue;
    try {
      m.set(a, PROPERTY, '');
      if (typeof m.setRaceMenuOpen === 'function') m.setRaceMenuOpen(a, false);
      cleared++;
      console.log(`[racemenu] cleared a race menu left open on ${a.toString(16)}`);
    } catch (err) {
      console.error(`[racemenu] could not clear ${a.toString(16)}:`, err.message);
    }
  }
  return cleared;
}

let _staleTimer = null;

function install() {
  const m = api();
  if (m) {
    ensureProperty(m);
    unfinished.start();
  }
  if (!_staleTimer) {
    _staleTimer = setInterval(() => { try { clearStale(); } catch (_) { /* next pass */ } }, WATCH_MS);
    if (_staleTimer.unref) _staleTimer.unref();
  }
  return _made;
}

function _reset() { shutdown(); _made = false; }

module.exports = { PROPERTY, SETTLE_MS, UPDATE_OWNER, install, clearStale, open, commandDefs, shutdown, _reset };
