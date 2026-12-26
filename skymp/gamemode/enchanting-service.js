'use strict';

/**
 * Enchanting at the game's own table.
 *
 * The client reports what a visit changed; the server checks it
 * (core/enchanting-rules.js), keeps the new item and takes the soul gem or the
 * item that was broken down. What a character learned that way is kept in
 * character_enchantments and marked as known in their game at every login: the
 * game itself forgets it.
 */

const rules = require('./core/enchanting-rules');

const MODULE_ID = 'enchanting';
const PROPERTY = 'obKnownEnchantments';
const EVENT = '_obEnchanting';
const TICK_MS = 2000;

/** The marks live in the running game, whatever character plays. */
const VIEW_SNIPPET = `
  var enV = ctx.value;
  if (!enV || !ctx.sp || !ctx.sp.Game || !ctx.sp.storage) return;
  if (ctx.state.obEnchKey === enV.key) return;
  ctx.state.obEnchKey = enV.key;
  var enOld = ctx.sp.storage['obKnownEnchantments'] || [];
  var enMark = function (id, on) {
    try { var f = ctx.sp.Game.getFormEx(id); if (f) f.setPlayerKnows(on); } catch (e) {}
  };
  for (var enI = 0; enI < enOld.length; enI++) if (enV.ids.indexOf(enOld[enI]) < 0) enMark(enOld[enI], false);
  for (var enJ = 0; enJ < enV.ids.length; enJ++) enMark(enV.ids[enJ], true);
  ctx.sp.storage['obKnownEnchantments'] = enV.ids;
`;

let _deps = null;
let _timer = null;
let _keys = 0;
/** actorId -> { characterId, known: Set<number> } */
const _known = new Map();
const _loading = new Set();
const _busy = new Set();
const _items = new Map();
const _enchantments = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: require('./database'),
    commands: require('./commands'),
    skills: () => require('./skills-service'),
    nameOf: (id) => require('./core/form-names').nameOf(id),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

const say = (actorId, text) => { try { deps().commands.sendNotification(actorId, text); } catch { /* the player left */ } };

function recordOf(id) {
  let r = null;
  try { r = deps().mp().lookupEspmRecordById(id >>> 0); } catch { return null; }
  if (!r || !r.record) return null;
  const fields = (r.record.fields || []).map((f) => ({ type: f.type, data: Buffer.from(f.data) }));
  return { type: r.record.type, fields, field: (t) => (fields.find((f) => f.type === t) || {}).data, global: (x) => r.toGlobalRecordId(x) >>> 0 };
}

function item(baseId) {
  if (!_items.has(baseId)) {
    const rec = recordOf(baseId);
    const eitm = rec && rec.field('EITM');
    const soul = rec && rec.field('SOUL');
    _items.set(baseId, rec && {
      type: rec.type,
      enchantment: eitm && eitm.length >= 4 && eitm.readUInt32LE(0) ? rec.global(eitm.readUInt32LE(0)) : 0,
      soul: soul && soul.length ? soul[0] : 0,
      name: deps().nameOf(baseId) || ''
    });
  }
  return _items.get(baseId);
}

function enchantment(id) {
  if (!_enchantments.has(id)) {
    const rec = recordOf(id);
    const enit = rec && rec.type === 'ENCH' ? rec.field('ENIT') : null;
    let out = null;
    if (enit && enit.length >= 32) {
      const effects = [];
      let effect = 0;
      for (const f of rec.fields) {
        if (f.type === 'EFID') effect = rec.global(f.data.readUInt32LE(0));
        else if (f.type === 'EFIT') effects.push({ id: effect, magnitude: f.data.readFloatLE(0), area: f.data.readUInt32LE(4), duration: f.data.readUInt32LE(8) });
      }
      const base = enit.readUInt32LE(28);
      // Cast type 0 is a constant effect: what armor has
      out = { base: base ? rec.global(base) : id, weapon: enit.readUInt32LE(8) !== 0, effects };
    }
    _enchantments.set(id, out);
  }
  return _enchantments.get(id);
}

function show(actorId, known) {
  try { deps().mp().set(actorId, PROPERTY, { key: ++_keys, ids: [...known] }); } catch { /* the player left */ }
}

async function load(actorId, characterId) {
  const d = deps();
  _loading.add(actorId);
  try {
    let rows = [];
    try {
      rows = await d.db.query('SELECT enchantment FROM character_enchantments WHERE character_id = ?', [characterId]);
    } catch (err) {
      d.logger.error('[enchanting] what was learned is not kept until migration-v79-enchanting.sql is run:', err.message);
    }
    const known = new Set();
    for (const r of rows) {
      try { const id = d.mp().getIdFromDesc(r.enchantment) >>> 0; if (enchantment(id)) known.add(id); } catch { /* its plugin is gone */ }
    }
    const now = d.commands.getActiveCharacterData(actorId);
    if (!now || now.characterId !== characterId) return;
    _known.set(actorId, { characterId, known });
    show(actorId, known);
  } finally { _loading.delete(actorId); }
}

async function tick() {
  const d = deps();
  const online = new Set(d.commands.listActiveActorIds());
  for (const a of [..._known.keys()]) if (!online.has(a)) _known.delete(a);
  for (const a of online) {
    const c = d.commands.getActiveCharacterData(a);
    if (!c || !c.characterId || _loading.has(a)) continue;
    const k = _known.get(a);
    if (!k || k.characterId !== c.characterId) await load(a, c.characterId);
  }
}

async function keep(characterId, ids) {
  const d = deps();
  for (const id of ids) {
    await d.db.query('INSERT IGNORE INTO character_enchantments (character_id, enchantment) VALUES (?, ?)', [characterId, d.mp().getDescFromId(id)]);
  }
}

async function onVisit(actorId, report) {
  const d = deps();
  const api = d.mp();
  const c = d.commands.getActiveCharacterData(actorId);
  if (!c || !c.characterId || _busy.has(actorId)) return;
  _busy.add(actorId);
  try {
    const taught = await d.skills().taughtOf(c.characterId);
    const now = d.commands.getActiveCharacterData(actorId);
    if (!now || now.characterId !== c.characterId) return;

    const k = _known.get(actorId);
    const inv = api.get(actorId, 'inventory') || { entries: [] };
    const r = !taught.enchanting ? { ok: false, why: 'not taught' }
      : !k || k.characterId !== c.characterId ? { ok: false, why: 'not loaded yet' }
        : rules.settle(inv.entries || [], report, { item, enchantment, known: k.known });
    // Set again even when nothing changed: it puts their game back in line.
    api.set(actorId, 'inventory', r.ok ? { ...inv, entries: r.entries } : inv);
    if (!r.ok) {
      d.logger.warn(`[enchanting] character ${c.characterId}: refused, ${r.why}: ${JSON.stringify(report).slice(0, 1500)}`);
      say(actorId, 'The enchantment does not hold.');
      show(actorId, k ? k.known : new Set());
      return;
    }
    for (const m of r.made) d.logger.log(`[enchanting] character ${c.characterId} made ${m.baseId.toString(16)} ${m.enchantment} charge ${m.maxCharge}`);
    if (r.learned.length) {
      for (const id of r.learned) k.known.add(id);
      show(actorId, k.known);
      await keep(c.characterId, r.learned);
    }
  } catch (err) {
    d.logger.error('[enchanting] visit failed:', err.message);
  } finally { _busy.delete(actorId); }
}

async function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: VIEW_SNIPPET, updateNeighbor: '' });
  api[EVENT] = (actorId, report) => { onVisit(Number(actorId) >>> 0, report); };
  _timer = setInterval(() => tick().catch((err) => d.logger.error('[enchanting] tick failed:', err.message)), TICK_MS);
  if (_timer.unref) _timer.unref();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  const api = _deps && _deps.mp();
  if (api) api[EVENT] = undefined;
  _known.clear(); _loading.clear(); _busy.clear(); _items.clear(); _enchantments.clear();
}

module.exports = { MODULE_ID, PROPERTY, EVENT, VIEW_SNIPPET, configure, initialize, shutdown, tick, onVisit, item, enchantment };
