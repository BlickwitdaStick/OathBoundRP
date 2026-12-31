'use strict';

/**
 * Spell tomes and who may use them.
 *
 * - No tome comes from loot, shops or the world. When a chest or a body would
 *   have held one, it sometimes holds a Novice tome instead, and a place never
 *   gives the same tome twice (table spell_tome_finds). Tomes players put in a
 *   container stay there: the container remembers them (OWN_PROPERTY).
 * - To anyone who has not been taught magic a tome's name is Daedric letters
 *   without meaning, made up anew each time the game starts, and reading it
 *   does nothing. The letters are in the menu fonts (tools/magic/build-daedric-font.js).
 * - Shadow magic is gone from the world: its tomes teach nothing, and they and
 *   its staves are taken out of loot and from whoever carries them.
 * - Enchanting tables are closed to anyone who has not been taught Enchanting.
 * - The Archmage of Bromjunaar writes tomes of the spells they know (/scribe).
 */

const rules = require('./core/spell-tomes');

const MODULE_ID = 'spell-tomes';
const SUBSCRIBER = 'spell-tomes';
const VIEW_PROPERTY = 'obTomeView';
const OWN_PROPERTY = 'obOwnTomes';
/** What our own windows call such a tome; they do not have the letters. */
const HIDDEN_NAME = 'Tome in Daedric script';
/** Every tome shows this price then: the real one tells how strong the spell is. */
const HIDDEN_VALUE = 50;
const ENCHANTING_KEYWORD = 'WICraftingEnchanting';
/** What the data calls the school of magic nobody may have (shadow magic). */
const LOST = 'lost';
const TICK_MS = 2000;
/** The game takes the book away before the server refuses it. */
const GIVE_BACK_MS = 400;
/** Side of the square of land that counts as one place outdoors (4 cells). */
const LAND = 16384;

/**
 * The names live in the running game, whatever character plays, so the real
 * ones are kept there too. Tomes lying in the world are taken away.
 */
const viewSnippet = (tomeIds, placedIds) => `
  var tvV = ctx.value;
  if (!tvV || !ctx.sp || !ctx.sp.Game || !ctx.sp.storage) return;
  var tvNow = Date.now();
  var tvS = ctx.state.obTomes = ctx.state.obTomes || { hide: null, next: 0, sweep: 0 };
  if (tvS.hide !== tvV.hide) { tvS.hide = tvV.hide; tvS.next = 0; }
  if (tvS.next >= 0) {
    if (!tvS.ids) tvS.ids = ${JSON.stringify(tomeIds)};
    var tvReal = ctx.sp.storage['obTomes'] || {};
    var tvWord = function () {
      var w = '';
      for (var n = 4 + Math.floor(Math.random() * 6); n > 0; n--) w += String.fromCharCode(0xe041 + Math.floor(Math.random() * 26));
      return w;
    };
    for (var tvI = 0; tvI < 40 && tvS.next < tvS.ids.length; tvI++) {
      var tvId = tvS.ids[tvS.next++];
      try {
        var tvBook = ctx.sp.Game.getFormEx(tvId);
        if (!tvBook) continue;
        if (!tvReal[tvId]) {
          if (!tvV.hide) continue;
          tvReal[tvId] = { name: tvBook.getName(), value: tvBook.getGoldValue(), script: tvWord() + ' ' + tvWord() };
        }
        tvBook.setName(tvV.hide ? tvReal[tvId].script : tvReal[tvId].name);
        tvBook.setGoldValue(tvV.hide ? ${HIDDEN_VALUE} : tvReal[tvId].value);
      } catch (e) {}
    }
    ctx.sp.storage['obTomes'] = tvReal;
    if (tvS.next >= tvS.ids.length) tvS.next = -1;
  }
  if (tvNow - tvS.sweep < 1000) return;
  tvS.sweep = tvNow;
  if (!tvS.placed) tvS.placed = ${JSON.stringify(placedIds)};
  for (var tvJ = 0; tvJ < tvS.placed.length; tvJ++) {
    try {
      var tvRef = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(tvS.placed[tvJ]));
      if (tvRef && tvRef.is3DLoaded() && !tvRef.isDisabled()) tvRef.disableNoWait(false);
    } catch (e) {}
  }
`;

let _deps = null;
let _timer = null;
let _active = false;
/** tome base id -> { desc, spell, school, tier, find } */
let _tomes = new Map();
let _bySpell = new Map();
/** base ids of the staves of shadow magic */
let _lostItems = new Set();
let _pool = [];
let _placed = new Set();
/** base ids of containers whose loot can hold a tome; shops give no finds */
let _containers = new Set();
let _shops = new Set();
/** place -> Set<tome desc>; null while the table cannot be read */
let _found = null;
const _tables = new Map();
/** actorId -> { characterId, magic, enchanting } */
const _knows = new Map();
const _writing = new Set();
let _previousRead = null;
let _previousPut = null;

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: require('./database'),
    commands: require('./commands'),
    activationEvents: require('./core/activation-events'),
    holdstones: () => require('./holdstone-service'),
    parcelLocks: require('./core/parcel-locks'),
    skills: () => require('./skills-service'),
    tierOfLevel: (level) => (level >= 1 ? require('./core/skills').tierIndex(level) : -1),
    knownSpells: (actorId) => require('./core/known-spells').list(mp, actorId),
    fillChest: (refId) => require('./door-break-service').fillChest(refId),
    nameOf: (id) => require('./core/form-names').nameOf(id),
    pushModal: (actorId, type, data) => require('./core/browser-modal').pushModal(actorId, type, data),
    data: () => require('./data/spell-tomes.json'),
    archmageOrg: process.env.ARCHMAGE_ORG || '',
    random: Math.random,
    setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); if (h.unref) h.unref(); return h; },
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

const say = (actorId, text) => { try { deps().commands.sendNotification(actorId, text); } catch { /* the player left */ } };
const get = (id, key) => { try { return deps().mp().get(id, key); } catch { return undefined; } };
const idOf = (desc) => { try { return deps().mp().getIdFromDesc(desc) >>> 0; } catch { return 0; } };
const isTome = (id) => _tomes.has(id >>> 0);
const isLost = (id) => _lostItems.has(id >>> 0) || (isTome(id) && _tomes.get(id >>> 0).school === LOST);
const isNoLoot = (id) => isTome(id) || _lostItems.has(id >>> 0);

function recordOf(id) {
  try { const r = deps().mp().lookupEspmRecordById(id >>> 0); return r && r.record ? r : null; } catch { return null; }
}

// ── What the character has been taught ──────────────────────────────────────

const nothing = Object.freeze({ magic: false, enchanting: false });

function knows(actorId) {
  const c = deps().commands.getActiveCharacterData(actorId);
  const k = _knows.get(actorId);
  return c && k && k.characterId === c.characterId ? k : nothing;
}

/** The name of an item in our own windows, as this player may see it; no player: as anyone may. */
function shownName(actorId, baseId, name) {
  return isTome(baseId) && !(actorId && knows(actorId).magic) ? HIDDEN_NAME : name;
}

function takeLost(actorId) {
  const inv = get(actorId, 'inventory');
  if (!inv || !Array.isArray(inv.entries) || !inv.entries.some((e) => isLost(e.baseId))) return;
  try { deps().mp().set(actorId, 'inventory', { ...inv, entries: inv.entries.filter((e) => !isLost(e.baseId)) }); } catch { /* the player left */ }
}

/** Reads it again, and hides or shows the names of the tomes in their game. */
async function learn(actorId) {
  const d = deps();
  const c = d.commands.getActiveCharacterData(actorId);
  if (!c || !c.characterId) return;
  const known = _knows.get(actorId);
  if (!known || known.characterId !== c.characterId) takeLost(actorId);
  const taught = await d.skills().taughtOf(c.characterId);
  const before = _knows.get(actorId);
  _knows.set(actorId, { characterId: c.characterId, ...taught });
  if (before && before.characterId === c.characterId && before.magic === taught.magic) return;
  try { d.mp().set(actorId, VIEW_PROPERTY, { hide: !taught.magic }); } catch { /* the player left */ }
}

async function tick() {
  const d = deps();
  const online = new Set(d.commands.listActiveActorIds());
  for (const a of [..._knows.keys()]) if (!online.has(a)) _knows.delete(a);
  for (const a of online) await learn(a);
}

/** mp.onReadBook: false keeps the spell from being learned. */
function handleRead(actorId, baseId) {
  const id = baseId >>> 0;
  if (!isTome(id)) return undefined;
  const lost = isLost(id);
  if (knows(actorId).magic && !lost) return undefined;
  say(actorId, lost ? 'The ink has faded away. Nothing can be learned from these pages.' : 'The pages are written in Daedric. They mean nothing to you.');
  deps().setTimeout(() => {
    try { const api = deps().mp(); api.set(actorId, 'inventory', api.get(actorId, 'inventory')); } catch { /* the player left */ }
  }, GIVE_BACK_MS);
  return false;
}

// ── Finds ───────────────────────────────────────────────────────────────────

/** One name for a whole dungeon: its location, or the cell, or a stretch of land outdoors. */
function placeOf(refId) {
  const at = get(refId, 'locationalData');
  if (!at || !at.cellOrWorldDesc) return null;
  const cell = recordOf(idOf(at.cellOrWorldDesc));
  if (!cell || cell.record.type !== 'CELL') return `${at.cellOrWorldDesc}@${Math.floor(at.pos[0] / LAND)},${Math.floor(at.pos[1] / LAND)}`;
  const location = (cell.record.fields || []).find((f) => f.type === 'XLCN');
  if (location && location.data.length >= 4) {
    try { return deps().mp().getDescFromId(cell.toGlobalRecordId(Buffer.from(location.data).readUInt32LE(0)) >>> 0); } catch { /* use the cell */ }
  }
  return at.cellOrWorldDesc;
}

/** @returns {number} base id of the Novice tome this place gives now, or 0 */
function rollFind(refId) {
  const d = deps();
  if (!_found || d.random() >= rules.FIND_CHANCE) return 0;
  const place = placeOf(refId);
  if (!place) return 0;
  const given = _found.get(place) || new Set();
  const desc = rules.pickFind(_pool, given, d.random);
  if (!desc) return 0;
  given.add(desc);
  _found.set(place, given);
  d.db.query('INSERT IGNORE INTO spell_tome_finds (place, tome) VALUES (?, ?)', [place, desc])
    .catch((err) => d.logger.error('[spell-tomes] could not save a find:', err.message));
  d.logger.log(`[spell-tomes] ${desc} is in 0x${refId.toString(16)} (${place})`);
  return idOf(desc);
}

/** Takes the tomes of the game's loot out of a container or a body; sometimes leaves a Novice one. */
function cleanLoot(refId, shop) {
  const api = deps().mp();
  const inv = get(refId, 'inventory');
  if (!inv || !Array.isArray(inv.entries) || !inv.entries.some((e) => isNoLoot(e.baseId))) return;
  const hadTome = inv.entries.some((e) => isTome(e.baseId));
  const r = rules.strip(inv.entries, isNoLoot, get(refId, OWN_PROPERTY) || {});
  if (!r.removed) return;
  const find = shop || !hadTome ? 0 : rollFind(refId);
  if (find) {
    r.entries.push({ baseId: find, count: 1 });
    r.own[find] = (r.own[find] || 0) + 1;
  }
  api.set(refId, 'inventory', { ...inv, entries: r.entries });
  api.set(refId, OWN_PROPERTY, r.own);
}

/** mp.onPutItem: a tome a player puts away is theirs, not loot. */
function handlePut(refId, _actorId, baseId, count) {
  const id = baseId >>> 0;
  if (!isTome(id)) return;
  const own = { ...(get(refId, OWN_PROPERTY) || {}) };
  own[id] = (own[id] || 0) + (Number(count) || 1);
  try { deps().mp().set(refId, OWN_PROPERTY, own); } catch (err) { deps().logger.error('[spell-tomes] could not remember a stored tome:', err.message); }
}

function isEnchantingTable(baseId) {
  if (!_tables.has(baseId)) {
    const rec = recordOf(baseId);
    const kwda = rec && rec.record.type === 'FURN' ? (rec.record.fields || []).find((f) => f.type === 'KWDA') : null;
    let yes = false;
    if (kwda) {
      const data = Buffer.from(kwda.data);
      for (let o = 0; o + 4 <= data.length && !yes; o += 4) {
        const k = recordOf(rec.toGlobalRecordId(data.readUInt32LE(o)));
        yes = Boolean(k) && k.record.editorId === ENCHANTING_KEYWORD;
      }
    }
    _tables.set(baseId, yes);
  }
  return _tables.get(baseId);
}

/** Parceled containers are homes and shops of players: what is in them is theirs. */
function isParceled(refId) {
  const hs = deps().holdstones();
  if (typeof hs.isHeldContainer === 'function') return hs.isHeldContainer(refId);
  const index = hs.getIndex();
  return Boolean(index && index.objectsById && index.objectsById.has(refId));
}

function handleActivation(targetId, casterId) {
  const target = Number(targetId) >>> 0;
  const caster = Number(casterId) >>> 0;
  const c = deps().commands.getActiveCharacterData(caster);
  if (!c || !c.characterId || !target || target === caster) return undefined;
  if (_placed.has(target)) return false;
  const base = idOf(get(target, 'baseDesc'));
  if (!base) return undefined;
  if (isEnchantingTable(base)) {
    if (knows(caster).enchanting) return undefined;
    say(caster, 'You do not understand these runes. A Master Enchanter has to teach you.');
    return false;
  }
  try {
    if (get(target, 'type') === 'MpActor') {
      if (get(target, 'isDead') && !deps().commands.getActiveCharacterData(target) && !get(target, 'appearance')) cleanLoot(target, false);
    } else if (_containers.has(base) && !isParceled(target)) {
      const inv = get(target, 'inventory');
      if (!inv || !inv.entries || !inv.entries.length) deps().fillChest(target);
      cleanLoot(target, _shops.has(base));
    }
  } catch (err) { deps().logger.error(`[spell-tomes] could not check 0x${target.toString(16)}:`, err.message); }
  return undefined;
}

// ── Writing tomes ───────────────────────────────────────────────────────────

function archmage() {
  const d = deps();
  const index = d.holdstones().getIndex();
  return index && index.orgs ? rules.archmageRank(index.orgs.values(), (id) => d.parcelLocks.ranksOf(index, id), d.archmageOrg) : null;
}

function isArchmage(characterId) {
  const top = archmage();
  if (!top) return false;
  const rank = deps().parcelLocks.memberRank(deps().holdstones().getIndex(), top.orgId, characterId);
  return Boolean(rank) && rank.key === top.rankKey;
}

/** Every tome of a spell they know, with what it takes. */
async function writable(actorId, characterId) {
  const d = deps();
  const entries = (get(actorId, 'inventory') || {}).entries || [];
  const tierIn = {};
  const out = [];
  for (const spellId of d.knownSpells(actorId)) {
    const id = _bySpell.get(spellId >>> 0);
    const tome = id && _tomes.get(id);
    if (!tome) continue;
    if (!(tome.school in tierIn)) tierIn[tome.school] = d.tierOfLevel(await d.skills().skillLevel(characterId, tome.school));
    const cost = rules.COSTS[tome.tier].map((c) => ({ name: c.name, need: c.count, have: rules.countIn(entries, c.id) }));
    const skilled = tierIn[tome.school] >= tome.tier;
    out.push({
      id, name: String(d.nameOf(id) || 'Spell Tome').replace(/^Spell Tome:\s*/i, ''), school: tome.school, tier: tome.tier, cost,
      ok: skilled && cost.every((c) => c.have >= c.need),
      why: skilled ? '' : `Needs ${rules.TIER_NAMES[tome.tier]} ${tome.school[0].toUpperCase()}${tome.school.slice(1)}`
    });
  }
  return out.sort((a, b) => a.school.localeCompare(b.school) || a.tier - b.tier || a.name.localeCompare(b.name));
}

function focus(actorId, on) {
  const api = deps().mp();
  try {
    if (on) api.set(actorId, 'browserVisible', true);
    api.set(actorId, 'browserFocused', Boolean(on));
  } catch { /* the player left */ }
}

/** The character, if they are the Archmage; says why not otherwise. */
function writer(actorId) {
  const c = deps().commands.getActiveCharacterData(actorId);
  if (!c || !c.characterId) return null;
  if (isArchmage(c.characterId)) return c;
  say(actorId, 'Only the Archmage of Bromjunaar knows how to write spell tomes.');
  return null;
}

async function openScribe(actorId) {
  const c = writer(actorId);
  if (!c) return;
  const spells = await writable(actorId, c.characterId);
  if (!spells.length) { say(actorId, 'You know no spell you could write down.'); return; }
  deps().pushModal(actorId, 'scribe:open', { spells, tiers: rules.TIER_NAMES });
}

async function write(actorId, tomeId) {
  const d = deps();
  const c = writer(actorId);
  if (!c || _writing.has(actorId)) return;
  _writing.add(actorId);
  try {
    const id = Number(tomeId) >>> 0;
    const spell = (await writable(actorId, c.characterId)).find((s) => s.id === id);
    if (!spell) { say(actorId, 'You do not know that spell.'); return; }
    if (spell.why) { say(actorId, `${spell.why}.`); return; }
    // Nothing else runs from here to the write.
    const now = d.commands.getActiveCharacterData(actorId);
    const inv = get(actorId, 'inventory');
    const paid = now && now.characterId === c.characterId && inv ? rules.pay(inv.entries, rules.COSTS[spell.tier]) : null;
    if (!paid) { say(actorId, 'You do not have the materials.'); return; }
    const pile = paid.findIndex((e) => (e.baseId >>> 0) === id);
    if (pile >= 0) paid[pile] = { ...paid[pile], count: paid[pile].count + 1 }; else paid.push({ baseId: id, count: 1 });
    d.mp().set(actorId, 'inventory', { ...inv, entries: paid });
    d.logger.log(`[spell-tomes] character ${c.characterId} wrote ${_tomes.get(id).desc} (${spell.name})`);
    say(actorId, `You write down ${spell.name}.`);
    d.pushModal(actorId, 'scribe:update', { spells: await writable(actorId, c.characterId), tiers: rules.TIER_NAMES });
  } finally { _writing.delete(actorId); }
}

function handleUiEvent(actorId, uiEvent) {
  const fail = (err) => deps().logger.error('[spell-tomes] scribe failed:', err.message);
  switch (uiEvent && uiEvent.type) {
    case 'scribe:shown': if (writer(actorId)) focus(actorId, true); return true;
    case 'scribe:write': write(actorId, uiEvent.data && uiEvent.data.id).catch(fail); return true;
    case 'scribe:close': focus(actorId, false); return true;
    default: return false;
  }
}

function commandDefs() {
  return [{
    name: '/scribe',
    handler: (actorId) => openScribe(actorId).catch((err) => deps().logger.error('[spell-tomes] /scribe failed:', err.message)),
    description: 'As the Archmage of Bromjunaar, write a tome of a spell you know',
    usage: '/scribe'
  }];
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

function readData() {
  const data = deps().data();
  _tomes = new Map();
  _bySpell = new Map();
  _pool = [];
  for (const [desc, t] of Object.entries(data.tomes)) {
    const id = idOf(desc);
    if (!id) continue;
    _tomes.set(id, { desc, school: t.school, tier: rules.tierOfMinSkill(t.min) });
    if (t.find) _pool.push(desc);
    // The Skaal keep their spells; the other school-less ones are tricks of their mods.
    if (t.school && t.school !== 'shamanism' && t.school !== LOST && !_bySpell.has(idOf(t.spell))) _bySpell.set(idOf(t.spell), id);
  }
  _lostItems = new Set((data.lostItems || []).map(idOf).filter(Boolean));
  _placed = new Set(data.placed.map(idOf).filter(Boolean));
  _shops = new Set(data.shops.map(idOf).filter(Boolean));
  _containers = new Set([...data.containers.map(idOf).filter(Boolean), ..._shops]);
}

async function readFinds() {
  const d = deps();
  try {
    const rows = await d.db.query('SELECT place, tome FROM spell_tome_finds');
    const found = new Map();
    for (const r of rows) {
      if (!found.has(r.place)) found.set(r.place, new Set());
      found.get(r.place).add(r.tome);
    }
    _found = found;
  } catch (err) {
    _found = null;
    d.logger.error('[spell-tomes] No tome is found until migration-v73-tomes-enchanting.sql is run:', err.message);
  }
}

async function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  readData();
  api.makeProperty(VIEW_PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: viewSnippet([..._tomes.keys()], [..._placed]), updateNeighbor: '' });
  api.makeProperty(OWN_PROPERTY, { isVisibleByOwner: false, isVisibleByNeighbors: false, updateOwner: '', updateNeighbor: '' });
  await readFinds();
  _previousRead = api.onReadBook;
  api.onReadBook = (...a) => {
    const before = _previousRead ? _previousRead(...a) : undefined;
    return handleRead(a[0], a[1]) === false ? false : before;
  };
  _previousPut = api.onPutItem;
  api.onPutItem = (...a) => {
    const before = _previousPut ? _previousPut(...a) : undefined;
    if (before !== false) handlePut(...a);
    return before;
  };
  d.activationEvents.subscribe(SUBSCRIBER, handleActivation);
  _timer = setInterval(() => tick().catch((err) => d.logger.error('[spell-tomes] tick failed:', err.message)), TICK_MS);
  if (_timer.unref) _timer.unref();
  _active = true;
  const top = archmage();
  d.logger.log(`[spell-tomes] ${_tomes.size} tomes out of loot, ${_pool.length} Novice ones can be found; ${top ? `the ${top.rankName} of ${top.orgName} writes tomes` : 'nobody can write tomes: no organization is named after Bromjunaar (or set ARCHMAGE_ORG)'}.`);
}

function shutdown() {
  if (!_active) return;
  const d = deps();
  clearInterval(_timer);
  _timer = null;
  try { d.activationEvents.unsubscribe(SUBSCRIBER); } catch { /* never subscribed */ }
  const api = d.mp();
  if (api) { api.onReadBook = _previousRead || undefined; api.onPutItem = _previousPut || undefined; }
  _active = false;
}

function _resetForTest() {
  shutdown();
  _deps = null; _found = null;
  _tables.clear(); _knows.clear(); _writing.clear();
}

/** As if they had just logged in. */
function _forgetForTest(actorId) { _knows.delete(actorId); }

module.exports = {
  MODULE_ID, VIEW_PROPERTY, OWN_PROPERTY, HIDDEN_NAME, viewSnippet,
  configure, initialize, shutdown, tick, learn, shownName, placeOf, handleRead, handlePut, handleActivation, isArchmage, openScribe, write, handleUiEvent, commandDefs, _resetForTest, _forgetForTest
};
