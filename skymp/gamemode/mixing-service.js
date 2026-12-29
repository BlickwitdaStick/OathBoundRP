'use strict';

/**
 * Potions and poisons mixed at the game's own alchemy lab.
 *
 * A mix is only known to the game it was made in, so the server gives every
 * different one a blank potion of Oathbound_Misc.esp (tools/crafting/
 * build-blank-potions.js) and fills it in every game: name, worth and effects.
 * From then on it is an item like any other. `mixed_potions` (migration v82)
 * keeps what each blank one became.
 */

const rules = require('./core/mixing-rules');
const blanks = require('./core/blank-potions');

const MODULE_ID = 'mixing';
const EVENT = '_obMixing';
/** Every potion so far, sent once at login; and the ones since then. */
const PROPERTY = 'obMixedPotions';
const PROPERTY_NEW = 'obMixedPotionsNew';
const TICK_MS = 2000;
/** Potions are named after their effects: players get them once the names are read, or after this. */
const NAMES_WAIT_MS = 120000;

const VIEW_SNIPPET = `
  var mxV = ctx.value;
  if (!mxV || !mxV.list || !ctx.sp || !ctx.sp.setPotion) return;
  if (ctx.state.obMixed && ctx.state.obMixed[mxV.kind] === mxV.key) return;
  ctx.state.obMixed = ctx.state.obMixed || {};
  ctx.state.obMixed[mxV.kind] = mxV.key;
  for (var mxI = 0; mxI < mxV.list.length; mxI++) {
    var mxP = mxV.list[mxI];
    try {
      ctx.sp.setPotion(mxP[0], mxP[1], mxP[2], mxP[3].map(function (e) {
        return { effectId: e[0], magnitude: e[1], area: e[2], duration: e[3], cost: e[4] };
      }));
    } catch (e) {}
  }
`;

let _deps = null;
let _timer = null;
let _ready = false;
let _startedAt = 0;
let _keys = 0;
/** What each blank potion became: id -> { poison, gold, effects } */
const _potions = new Map();
const _byKey = new Map();
/** actorId -> { characterId, added } */
const _shown = new Map();
const _busy = new Set();
const _ingredients = new Map();
let _chain = Promise.resolve();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: require('./database'),
    commands: require('./commands'),
    names: require('./core/form-names'),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

const say = (actorId, text) => { try { deps().commands.sendNotification(actorId, text); } catch { /* the player left */ } };
const descOf = (local) => `${local.toString(16)}:${blanks.PLUGIN}`;
const nameOf = (potion) => `${potion.poison ? 'Poison' : 'Potion'} of ${deps().names.nameOf(potion.effects[0][0]) || 'Unknown Effects'}`;
const viewOf = (id) => { const p = _potions.get(id); return [id, nameOf(p), p.gold, p.effects]; };

/** [{id, magnitude, area, duration}] of an ingredient, null for anything else. */
function effectsOf(baseId) {
  if (!_ingredients.has(baseId)) {
    let out = null;
    let r = null;
    try { r = deps().mp().lookupEspmRecordById(baseId >>> 0); } catch { r = null; }
    if (r && r.record && r.record.type === 'INGR') {
      out = [];
      let id = 0;
      for (const f of r.record.fields || []) {
        const data = Buffer.from(f.data);
        if (f.type === 'EFID') id = r.toGlobalRecordId(data.readUInt32LE(0)) >>> 0;
        else if (f.type === 'EFIT') out.push({ id, magnitude: data.readFloatLE(0), area: data.readUInt32LE(4), duration: data.readUInt32LE(8) });
      }
    }
    _ingredients.set(baseId, out);
  }
  return _ingredients.get(baseId);
}

/** Tells the server module and the name lists what a blank potion is now. */
function fill(id, potion) {
  const d = deps();
  _potions.set(id, potion);
  _byKey.set(rules.keyOf(potion), id);
  d.names.setName(id, () => nameOf(potion));
  const api = d.mp();
  if (typeof api.setPotionEffects === 'function') api.setPotionEffects(id, potion.effects.map((e) => e.slice(0, 4)));
}

function send(actorId, property, kind, list) {
  try { deps().mp().set(actorId, property, { kind, key: `${Date.now()}.${++_keys}`, list }); } catch { /* the player left */ }
}

/** The blank potion for a mix: the one it has, or the next free one. 0 when it cannot be kept. */
async function take(potion) {
  const d = deps();
  const known = _byKey.get(rules.keyOf(potion));
  if (known) return known;
  const range = potion.poison ? blanks.POISONS : blanks.POTIONS;
  for (let local = range.first; local < range.first + range.count; local++) {
    const id = d.mp().getIdFromDesc(descOf(local)) >>> 0;
    if (_potions.has(id)) continue;
    await d.db.query('INSERT INTO mixed_potions (blank, poison, gold, effects) VALUES (?, ?, ?, ?)',
      [local, potion.poison ? 1 : 0, potion.gold, JSON.stringify(potion.effects.map((e) => [d.mp().getDescFromId(e[0]), ...e.slice(1)]))]);
    fill(id, potion);
    for (const [actorId, s] of _shown) {
      s.added.push(id);
      send(actorId, PROPERTY_NEW, 'new', s.added.map(viewOf));
    }
    return id;
  }
  d.logger.warn('[mixing] every blank potion is used, a mix becomes the closest one made before.');
  return rules.closest(potion, _potions) || 0;
}

async function onVisit(actorId, report) {
  const d = deps();
  const api = d.mp();
  const c = d.commands.getActiveCharacterData(actorId);
  if (!c || !c.characterId || _busy.has(actorId)) return;
  _busy.add(actorId);
  const inventory = () => api.get(actorId, 'inventory') || { entries: [] };
  try {
    let r = _ready ? rules.settle(inventory().entries || [], report, effectsOf) : { ok: false, why: 'mixed_potions was not read (run migration v82)' };
    if (r.ok) {
      const ids = [];
      for (const m of r.made) {
        // One at a time: two players may mix the same thing at once.
        const next = _chain.then(() => take(m.potion));
        _chain = next.catch(() => {});
        ids.push(await next);
      }
      const now = d.commands.getActiveCharacterData(actorId);
      if (!now || now.characterId !== c.characterId) return;
      // Again: the inventory may have changed meanwhile.
      r = ids.every(Boolean) ? rules.settle(inventory().entries || [], report, effectsOf) : { ok: false, why: 'no blank potion is left' };
      if (r.ok) {
        r.made.forEach((m, i) => {
          const same = r.entries.find((e) => e.baseId === ids[i] && Object.keys(e).length === 2);
          if (same) same.count += m.count; else r.entries.push({ baseId: ids[i], count: m.count });
          d.logger.log(`[mixing] character ${c.characterId} made ${m.count}x ${ids[i].toString(16)} ${nameOf(m.potion)}`);
        });
      }
    }
    // Set again even when nothing changed: it puts their game back in line.
    api.set(actorId, 'inventory', r.ok ? { ...inventory(), entries: r.entries } : inventory());
    if (!r.ok) {
      d.logger.warn(`[mixing] character ${c.characterId}: refused, ${r.why}: ${JSON.stringify(report).slice(0, 1500)}`);
      say(actorId, r.say || 'The mixture does not hold. You keep your ingredients.');
    }
  } catch (err) {
    d.logger.error('[mixing] visit failed:', err.message);
    try { api.set(actorId, 'inventory', inventory()); } catch { /* the player left */ }
    say(actorId, 'The mixture does not hold. You keep your ingredients.');
  } finally { _busy.delete(actorId); }
}

function tick() {
  const d = deps();
  if (!d.names.isReady() && Date.now() - _startedAt < NAMES_WAIT_MS) return;
  const online = new Set(d.commands.listActiveActorIds());
  for (const a of [..._shown.keys()]) if (!online.has(a)) _shown.delete(a);
  for (const a of online) {
    const c = d.commands.getActiveCharacterData(a);
    const s = _shown.get(a);
    if (!c || !c.characterId || (s && s.characterId === c.characterId)) continue;
    _shown.set(a, { characterId: c.characterId, added: [] });
    send(a, PROPERTY, 'all', [..._potions.keys()].map(viewOf));
  }
}

async function load() {
  const d = deps();
  const rows = await d.db.query('SELECT blank, poison, gold, effects FROM mixed_potions');
  for (const row of rows) {
    try {
      const effects = JSON.parse(row.effects).map((e) => [d.mp().getIdFromDesc(e[0]) >>> 0, ...e.slice(1)]);
      fill(d.mp().getIdFromDesc(descOf(row.blank)) >>> 0, { poison: Boolean(row.poison), gold: row.gold, effects });
    } catch (err) { d.logger.error(`[mixing] potion ${row.blank} was not read:`, err.message); }
  }
  _ready = true;
  if (rows.length) d.logger.log(`[mixing] ${rows.length} mixed potion(s).`);
}

async function initialize(overrides = {}) {
  const d = configure(overrides);
  _startedAt = Date.now();
  d.names.start();
  const api = d.mp();
  const view = { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: VIEW_SNIPPET, updateNeighbor: '' };
  api.makeProperty(PROPERTY, view);
  api.makeProperty(PROPERTY_NEW, view);
  api[EVENT] = (actorId, report) => onVisit(Number(actorId) >>> 0, report);
  if (typeof api.setPotionEffects !== 'function') d.logger.error('[mixing] scam_native.node is older than this gamemode: mixed potions do nothing when drunk.');
  try { await load(); } catch (err) { d.logger.error('[mixing] mixing is off until migration-v82-potions-injuries.sql is run:', err.message); }
  _timer = setInterval(() => { try { tick(); } catch (err) { d.logger.error('[mixing] tick failed:', err.message); } }, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  const api = _deps && _deps.mp();
  if (api) api[EVENT] = undefined;
  _ready = false;
  for (const m of [_potions, _byKey, _shown, _busy, _ingredients]) m.clear();
}

module.exports = { MODULE_ID, PROPERTY, PROPERTY_NEW, EVENT, VIEW_SNIPPET, configure, initialize, shutdown, tick, onVisit, effectsOf, _potions };
