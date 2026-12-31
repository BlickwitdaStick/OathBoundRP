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
 *
 * Shadow magic is taken from everyone who has it, on the server and in their
 * game, and so are the settings spells some mods hand to every player. The game also learns which school some spells belong to, where their
 * mod filed them wrong. Both lists: tools/magic/build-spell-tomes.js.
 */

const PROPERTY = 'obKnownSpells';
/** SPIT: the kind of spell, at byte 8. Spell, power, lesser power. */
const SPIT_TYPE_OFFSET = 8;
const KINDS = new Set([0, 2, 3]);
/** A swap of one spell for another keeps the count: read the list anyway this often. */
const FULL_READ_MS = 5 * 60000;

/** A few spells per step, so a long list never costs a frame. Missing twice in a row: put back. */
const UPDATE_OWNER = `
  var v = ctx.value;
  if (!v || !v.ids || !ctx.sp || !ctx.sp.Game) return;
  var now = Date.now();
  var st = ctx.state.obKnown;
  if (!st) { st = { next: 0, at: 0, missing: {} }; ctx.state.obKnown = st; }
  if (st.sentAt !== v.at) { st.sentAt = v.at; st.next = 0; st.missing = {}; st.sweep = 0; }
  if (now - st.at < 300) return;
  st.at = now;
  var player = ctx.sp.Game.getPlayer();
  if (!player) return;
  if (v.schools && !st.filed) {
    st.filed = true;
    for (var s = 0; s < v.schools.length; s++) {
      try {
        var effect = ctx.sp.MagicEffect.from(ctx.sp.Game.getFormEx(v.schools[s][0]));
        if (effect) effect.setAssociatedSkill(v.schools[s][1]);
      } catch (e) {}
    }
  }
  if (v.lost && now >= (st.sweep || 0)) {
    st.sweep = now + 10000;
    for (var l = 0; l < v.lost.length; l++) {
      try {
        var gone = ctx.sp.Spell.from(ctx.sp.Game.getFormEx(v.lost[l]));
        if (gone && player.hasSpell(gone)) { player.dispelSpell(gone); player.removeSpell(gone); }
      } catch (e) {}
    }
  }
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

/** Settings menus of mods, not magic: Cathedral Weathers' Meditation, Immersive Armors' Configure Auxiliary Armors. */
const SETTINGS_SPELLS = Object.freeze(['d65:Cathedral Weathers.esp', '1a47c:Hothtrooper44_ArmorCompilation.esp']);

/** { lost: Set of spell ids, schools: [effect id, school][] } */
let _rules = null;

function rules(api) {
  if (_rules) return _rules;
  const data = require('../data/spell-tomes.json');
  const id = (desc) => { try { return api.getIdFromDesc(desc) >>> 0; } catch { return 0; } };
  const lost = new Set([...(data.lost || []), ...SETTINGS_SPELLS].map(id).filter(Boolean));
  const schools = Object.entries(data.schools || {}).map(([desc, school]) => [id(desc), school]).filter(([e]) => e);
  _rules = { lost, schools };
  return _rules;
}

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

/**
 * Walks their spells once: { ids, had }, the ones for the magic menu (no
 * diseases or abilities) and the shadow magic they still have. Every step asks
 * the server, so nothing walks them twice.
 */
function read(api, actorId, count) {
  const { lost } = rules(api);
  const ids = [];
  const had = [];
  for (let i = 0; i < count; i++) {
    const spell = call(api, actorId, 'GetNthSpell', [i]);
    if (!spell || !spell.desc) continue;
    const id = api.getIdFromDesc(spell.desc) >>> 0;
    if (lost.has(id)) had.push(spell);
    else if (id && isMenuSpell(api, id)) ids.push(id);
  }
  return { ids, had };
}

function list(api, actorId) { return read(api, actorId, countOf(api, actorId)).ids; }

/**
 * Sends the list when it changed.
 * @param {boolean} [force] read and send it again now (a staff command changed it)
 */
function sync(api, actorId, { force = false, now = Date.now() } = {}) {
  const count = countOf(api, actorId);
  const last = _sent.get(actorId);
  if (!force && last && last.count === count && now - last.readAt < FULL_READ_MS) return;
  const { ids, had } = read(api, actorId, count);
  for (const spell of had) call(api, actorId, 'RemoveSpell', [spell]);
  const key = ids.join(',');
  if (force || !last || last.key !== key) api.set(actorId, PROPERTY, { at: now, ids, lost: [...rules(api).lost], schools: rules(api).schools });
  _sent.set(actorId, { count: count - had.length, key, readAt: now });
}

function forget(actorId) { _sent.delete(actorId); }

module.exports = { PROPERTY, SETTINGS_SPELLS, UPDATE_OWNER, register, list, sync, forget };
