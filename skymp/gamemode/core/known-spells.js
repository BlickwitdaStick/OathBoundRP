'use strict';

/**
 * Keeps the spells in a player's game the same as the ones the server has for
 * them. The server sends its list once, a second after login; a load that ends
 * later puts the save's spells back and the learned ones are gone from the
 * magic menu. Giving such a spell again did nothing: the server already had it
 * and sent no word to the game.
 *
 * The list goes out as a property and the player's game puts back what is
 * missing. Diseases and abilities are left out, those come and go by themselves.
 */

const PROPERTY = 'obKnownSpells';
/** SPIT: the kind of spell, at byte 8. Spell, power, lesser power. */
const SPIT_TYPE_OFFSET = 8;
const KINDS = new Set([0, 2, 3]);
/** A swap of one spell for another keeps the count: read the list anyway this often. */
const FULL_READ_MS = 30000;

/** A few spells per step, so a long list never costs a frame. Missing twice in a row: put back. */
const UPDATE_OWNER = `
  var v = ctx.value;
  if (!v || !v.ids || !v.ids.length || !ctx.sp || !ctx.sp.Game) return;
  var now = Date.now();
  var st = ctx.state.obKnown;
  if (!st) { st = { next: 0, at: 0, missing: {} }; ctx.state.obKnown = st; }
  if (st.sentAt !== v.at) { st.sentAt = v.at; st.next = 0; st.missing = {}; }
  if (now - st.at < 300) return;
  st.at = now;
  var player = ctx.sp.Game.getPlayer();
  if (!player) return;
  var back = 0;
  for (var i = 0; i < 25 && i < v.ids.length; i++) {
    if (st.next >= v.ids.length) st.next = 0;
    var id = v.ids[st.next++];
    try {
      var spell = ctx.sp.Spell.from(ctx.sp.Game.getFormEx(id));
      if (!spell) continue;
      if (player.hasSpell(spell)) { delete st.missing[id]; continue; }
      if (!st.missing[id]) { st.missing[id] = now; continue; }
      if (now - st.missing[id] < 2000) continue;
      delete st.missing[id];
      if (player.addSpell(spell, false)) back++;
    } catch (e) {}
  }
  if (back) ctx.sp.printConsole('[spells] put back', back, 'known spell(s) your game had lost');
`;

/** actorId -> { count, key, readAt } */
const _sent = new Map();
/** spellId -> it belongs in the magic menu */
const _kinds = new Map();

function register(api) {
  if (typeof api.makeProperty !== 'function') return;
  api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER, updateNeighbor: '' });
}

function isMenuSpell(api, spellId) {
  if (!_kinds.has(spellId)) {
    let kind = null;
    try {
      const r = api.lookupEspmRecordById(spellId);
      const spit = r.record.fields.find((f) => f.type === 'SPIT');
      kind = Buffer.from(spit.data).readUInt32LE(SPIT_TYPE_OFFSET);
    } catch { kind = null; }
    _kinds.set(spellId, KINDS.has(kind));
  }
  return _kinds.get(spellId);
}

const call = (api, actorId, fn, args) => api.callPapyrusFunction('method', 'Actor', fn, { type: 'form', desc: api.getDescFromId(actorId) }, args);

function countOf(api, actorId) { return Number(call(api, actorId, 'GetSpellCount', [])) || 0; }

/** Ids of the spells the server has for them, without diseases and abilities. */
function list(api, actorId, count = countOf(api, actorId)) {
  const ids = [];
  for (let i = 0; i < count; i++) {
    const spell = call(api, actorId, 'GetNthSpell', [i]);
    if (!spell || !spell.desc) continue;
    const id = api.getIdFromDesc(spell.desc) >>> 0;
    if (id && isMenuSpell(api, id)) ids.push(id);
  }
  return ids;
}

/**
 * Sends the list when it changed.
 * @param {boolean} [force] read and send it again now (a staff command changed it)
 */
function sync(api, actorId, { force = false, now = Date.now() } = {}) {
  const count = countOf(api, actorId);
  const last = _sent.get(actorId);
  if (!force && last && last.count === count && now - last.readAt < FULL_READ_MS) return;
  const ids = list(api, actorId, count);
  const key = ids.join(',');
  if (force || !last || last.key !== key) api.set(actorId, PROPERTY, { at: now, ids });
  _sent.set(actorId, { count, key, readAt: now });
}

function forget(actorId) { _sent.delete(actorId); }

module.exports = { PROPERTY, UPDATE_OWNER, register, list, sync, forget };
