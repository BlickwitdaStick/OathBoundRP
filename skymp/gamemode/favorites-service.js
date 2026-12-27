'use strict';

/**
 * Favorites and their number keys, kept with the character. The game writes
 * them to its save, which players here never load. The client
 * (favoritesService.ts) puts them back and reports every change.
 */

const commands = require('./commands');

const MODULE_ID = 'favorites';
const PROPERTY = 'obFavorites';
const SAVED = 'private.obFavoritesSaved';
const EVENT = '_obFavorites';
const TICK_MS = 1000;
const MAX = 128;

const VIEW_SNIPPET = `
  var fv = ctx.value;
  if (!fv || !ctx.sp || !ctx.sp.storage || ctx.state.obFavKey === fv.key) return;
  ctx.state.obFavKey = fv.key;
  ctx.sp.storage['obFavorites'] = fv;
`;

let _deps = null;
let _timer = null;
let _keys = Date.now();
/** actorId -> { characterId, key } */
const _sent = new Map();

function deps() {
  return { mp: () => (typeof mp === 'undefined' ? null : mp), commands, logger: console, ...(_deps || {}) };
}

function savedOf(actorId) {
  const api = deps().mp();
  let saved = null;
  try { saved = api.get(actorId, SAVED); } catch { /* the player left */ }
  const list = [];
  for (const [desc, hotkey] of Array.isArray(saved) ? saved : []) {
    try { list.push({ id: api.getIdFromDesc(desc) >>> 0, hotkey }); } catch { /* its plugin is gone */ }
  }
  return list;
}

function tick() {
  const d = deps();
  const online = new Set(d.commands.listActiveActorIds());
  for (const a of [..._sent.keys()]) if (!online.has(a)) _sent.delete(a);
  for (const a of online) {
    const c = d.commands.getActiveCharacterData(a);
    if (!c || !c.characterId) continue;
    const sent = _sent.get(a);
    if (sent && sent.characterId === c.characterId) continue;
    const key = ++_keys;
    try {
      d.mp().set(a, PROPERTY, { key, list: savedOf(a) });
      _sent.set(a, { characterId: c.characterId, key });
    } catch { /* the player left */ }
  }
}

function onChanged(actorId, report) {
  const sent = _sent.get(actorId);
  // A list from before this login could be another character's.
  if (!sent || !report || report.key !== sent.key || !Array.isArray(report.list)) return false;
  const api = deps().mp();
  const list = [];
  for (const x of report.list.slice(0, MAX)) {
    const id = Number(x && x.id) >>> 0;
    const hotkey = Number.isInteger(x && x.hotkey) && x.hotkey >= 0 && x.hotkey < 8 ? x.hotkey : -1;
    if (!id || id >= 0xff000000) continue;
    try { list.push([api.getDescFromId(id), hotkey]); } catch { /* not from a plugin */ }
  }
  api.set(actorId, SAVED, list);
  return true;
}

function initialize(overrides) {
  _deps = overrides || null;
  const d = deps();
  const api = d.mp();
  if (!api) return;
  api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: VIEW_SNIPPET, updateNeighbor: '' });
  api[EVENT] = (actorId, report) => {
    try { onChanged(Number(actorId) >>> 0, report); } catch (err) { d.logger.error('[favorites]', err.message); }
  };
  _timer = setInterval(() => { try { tick(); } catch (err) { d.logger.error('[favorites]', err.message); } }, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  const api = deps().mp();
  if (api) api[EVENT] = undefined;
  _sent.clear();
  _deps = null;
}

module.exports = { MODULE_ID, PROPERTY, SAVED, EVENT, VIEW_SNIPPET, initialize, shutdown, tick, onChanged };
