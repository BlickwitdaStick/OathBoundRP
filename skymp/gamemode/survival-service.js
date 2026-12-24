/**
 * survival-service.js
 *
 * Server-side survival: hunger, exhaustion and cold for every online
 * character, saved in `character_needs` (migration-v35). Rules and numbers
 * are in core/survival-needs.js.
 *
 * - Time: needs change with the server's game clock (environment-service),
 *   only while the character is online.
 * - Hunger: eating (SkyMP's onEatItem) restores it by Survival Mode's meal
 *   sizes (data/survival-data.json, read from the game's own plugins). Foods
 *   it does not list restore nothing.
 * - Exhaustion: press E on a bed or bedroll to rest; it drops while you stay
 *   next to it and stops when you walk away.
 * - Cold: from where you are on the vanilla map (Survival Mode's warm / cool /
 *   freezing regions and heights), indoors or out, and what you wear
 *   (Survival_ArmorWarm / Survival_ArmorCold), a torch, and hot meals.
 *
 * No penalties yet (owner, 2026-11-20): players see their needs with /needs
 * and get a message when one changes stage. Nothing else happens.
 *
 * Unverified in game: the shape of mp.get(actor, 'equipment') (read
 * defensively; without it, clothing simply gives no warmth) and that
 * onEatItem fires for every food a player eats.
 */

'use strict';

const needsRules = require('./core/survival-needs');
const activationEvents = require('./core/activation-events');
const { parseFormId } = require('./core/interaction-targets');

const MODULE_ID = 'survival';
const ACTIVATION_SUBSCRIBER = 'survival-rest';
const TICK_MS = 10000;
/** One tick never moves more than this many game hours (server stalls, clock jumps). */
const MAX_HOURS_PER_TICK = 1;
/** Without the environment clock: Skyrim's default timescale. */
const FALLBACK_TIMESCALE = 20;
/** Write to the database at least this often per character, even without a stage change. */
const SAVE_EVERY_MS = 60000;
/** Resting ends when you are farther than this from the bed or seat (~3 m). */
const REST_RANGE = 200;
/** One tick never counts more than this much real time (server stalls). */
const MAX_REAL_HOURS_PER_TICK = 1 / 60;
/** In an inn or temple, standing counts as rest while you move less than this between ticks. */
const STILL_RANGE = 60;
/** Location keywords (Skyrim.esm) that make a cell a place to rest. */
const SHELTER_KEYWORDS = Object.freeze({ 0x1cb87: 'inn', 0x1cd56: 'temple' });

let _deps = null;
let _data = null;
let _regions = null;
let _foods = null;            // Map<number baseId, food>
let _coldInteriors = null;    // Set<number>
let _keywords = null;         // { warm, cold } numeric ids
/** actorId → { characterId, needs, lastHours, lastAt, lastPos, resting, warmUntil, area, shelter, savedAt } */
const _online = new Map();
const _placeCache = new Map(); // cellOrWorld id → { interior }
const _armorCache = new Map(); // baseId → { type, kind, slots }
let _timer = null;

// ─────────────────────────────────────────────────────────────────────────────
// Dependencies
// ─────────────────────────────────────────────────────────────────────────────

function _defaultDeps() {
  return {
    db: require('./database'),
    commands: require('./commands'),
    mp: typeof mp === 'undefined' ? null : mp,
    data: require('./data/survival-data.json'),
    gameHours: () => {
      try {
        const env = require('./environment-service');
        const t = env.getWorldTime();
        if (t && Number.isFinite(t.gameDaysPassed)) return t.gameDaysPassed * 24;
      } catch { /* environment module off */ }
      return (Date.now() / 3600000) * FALLBACK_TIMESCALE;
    },
    isStaff: (actorId) => {
      try { return Boolean(require('./admin-service').getRole(actorId)); } catch { return false; }
    },
    now: () => Date.now(),
    logger: console
  };
}

function configure(overrides = {}) {
  _deps = { ...(_deps || _defaultDeps()), ...overrides };
  _data = null;
  return _deps;
}

function deps() {
  return _deps || configure();
}

function _num(v) {
  const n = typeof v === 'string' ? Number.parseInt(v, v.startsWith('0x') ? 16 : 10) : Number(v);
  return Number.isFinite(n) ? n >>> 0 : null;
}

/** Turns data/survival-data.json into lookups. Light-plugin foods are FormDescs resolved here. */
function loadData() {
  if (_data) return;
  const d = deps();
  _data = d.data;
  _regions = needsRules.prepareRegions(_data.regions);
  _foods = new Map();
  for (const [key, food] of Object.entries(_data.foods || {})) {
    let id = null;
    if (key.includes(':')) {
      try { id = d.mp && typeof d.mp.getIdFromDesc === 'function' ? d.mp.getIdFromDesc(key) : null; } catch { id = null; }
    } else {
      id = _num(key);
    }
    if (Number.isInteger(id)) _foods.set(id >>> 0, food);
  }
  _coldInteriors = new Set((_data.coldInteriorCells || []).map(_num));
  const k = _data.keywords || {};
  _keywords = { warm: _num(k.armorWarm), cold: _num(k.armorCold) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Reading the world
// ─────────────────────────────────────────────────────────────────────────────

function _lookup(id) {
  const api = deps().mp;
  if (!api || typeof api.lookupEspmRecordById !== 'function') return null;
  try {
    const r = api.lookupEspmRecordById(id);
    return r && r.record ? r : null;
  } catch {
    return null;
  }
}

function _bytes(data) {
  if (!data) return null;
  if (Array.isArray(data) || data instanceof Uint8Array) return Uint8Array.from(data);
  if (typeof data === 'string') { try { return Uint8Array.from(Buffer.from(data, 'base64')); } catch { return null; } }
  if (typeof data === 'object' && Array.isArray(data.data)) return Uint8Array.from(data.data);
  return null;
}

/** Keyword ids (global) of a base record, from its KWDA field. */
function _keywordsOf(lookup) {
  const fields = Array.isArray(lookup.record.fields) ? lookup.record.fields : [];
  const kwda = fields.find((f) => f && f.type === 'KWDA');
  const bytes = kwda ? _bytes(kwda.data) : null;
  const out = new Set();
  if (!bytes) return out;
  for (let i = 0; i + 4 <= bytes.length; i += 4) {
    let id = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0;
    if (typeof lookup.toGlobalRecordId === 'function') id = lookup.toGlobalRecordId(id) >>> 0;
    out.add(id);
  }
  return out;
}

/** { interior, coldInterior, worldspace, pos } for an actor, or null. */
function placeOf(actorId) {
  const api = deps().mp;
  let loc;
  try { loc = api.get(actorId, 'locationalData'); } catch { loc = null; }
  if (!loc || !Array.isArray(loc.pos) || typeof loc.cellOrWorldDesc !== 'string') return null;
  let id;
  try { id = api.getIdFromDesc(loc.cellOrWorldDesc) >>> 0; } catch { return null; }
  if (!_placeCache.has(id)) {
    const r = _lookup(id);
    const interior = r ? r.record.type === 'CELL' : false;
    _placeCache.set(id, { interior, shelter: interior ? _shelterOf(r) : null });
  }
  const { interior, shelter } = _placeCache.get(id);
  return { interior, shelter, coldInterior: interior && _coldInteriors.has(id), worldspace: id, pos: loc.pos };
}

/** 'inn' or 'temple' when the cell's location has that keyword, else null. */
function _shelterOf(cell) {
  const fields = Array.isArray(cell.record.fields) ? cell.record.fields : [];
  const xlcn = fields.find((f) => f && f.type === 'XLCN');
  const bytes = xlcn ? _bytes(xlcn.data) : null;
  if (!bytes || bytes.length < 4) return null;
  let locId = (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
  try { if (typeof cell.toGlobalRecordId === 'function') locId = cell.toGlobalRecordId(locId) >>> 0; } catch { return null; }
  const loc = _lookup(locId);
  if (!loc || loc.record.type !== 'LCTN') return null;
  for (const kw of _keywordsOf(loc)) {
    if (SHELTER_KEYWORDS[kw]) return SHELTER_KEYWORDS[kw];
  }
  return null;
}

/** Body parts of a biped slot mask (BOD2/BODT) that keep you warm. */
function _warmSlots(mask) {
  const out = [];
  if (mask & 0x4) out.push('body');
  if (mask & 0x3) out.push('head');
  if (mask & 0x8) out.push('hands');
  if (mask & 0x80) out.push('feet');
  if (mask & 0x10000) out.push('cloak');
  return out;
}

/** Fur and wool from mods that carry no Survival Mode keyword. */
const WARM_NAME = /fur(?!n)|wool|pelt|bear|wolf|skaal|winter/i;

function _armorInfo(baseId) {
  if (_armorCache.has(baseId)) return _armorCache.get(baseId);
  const r = _lookup(baseId);
  let info = { type: r ? r.record.type : null, kind: null, slots: [] };
  if (r && r.record.type === 'ARMO') {
    const kw = _keywordsOf(r);
    const fields = Array.isArray(r.record.fields) ? r.record.fields : [];
    const bod = fields.find((f) => f && (f.type === 'BOD2' || f.type === 'BODT'));
    const b = bod ? _bytes(bod.data) : null;
    const mask = b && b.length >= 4 ? (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0 : 0;
    const warmName = WARM_NAME.test(String(r.record.editorId || ''));
    info = {
      type: 'ARMO',
      kind: kw.has(_keywords.warm) ? 'warm' : kw.has(_keywords.cold) ? 'cold' : warmName ? 'warm' : 'normal',
      slots: _warmSlots(mask)
    };
  }
  _armorCache.set(baseId, info);
  return info;
}

/** Worn armor pieces and whether a torch is held, from SkyMP's equipment property. */
function wornOf(actorId) {
  const api = deps().mp;
  let eq;
  try { eq = api.get(actorId, 'equipment'); } catch { eq = null; }
  const entries = eq && eq.inv && Array.isArray(eq.inv.entries) ? eq.inv.entries : [];
  const pieces = [];
  let torch = false;
  for (const e of entries) {
    if (!e || !(e.worn || e.wornLeft) || !Number.isInteger(e.baseId)) continue;
    const info = _armorInfo(e.baseId >>> 0);
    if (info.type === 'ARMO') pieces.push({ kind: info.kind, slots: info.slots });
    else if (info.type === 'LIGH') torch = true;
  }
  return { pieces, torch };
}

function _distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// ─────────────────────────────────────────────────────────────────────────────
// Persistence
// ─────────────────────────────────────────────────────────────────────────────

async function _load(characterId) {
  const rows = await deps().db.query('SELECT hunger, thirst, exhaustion, cold FROM character_needs WHERE character_id = ?', [characterId]);
  if (!rows.length) return { hunger: 0, thirst: 0, exhaustion: 0, cold: 0 };
  return { hunger: Number(rows[0].hunger) || 0, thirst: Number(rows[0].thirst) || 0, exhaustion: Number(rows[0].exhaustion) || 0, cold: Number(rows[0].cold) || 0 };
}

async function _save(s) {
  const { hunger, exhaustion, cold } = s.needs;
  const thirst = Number(s.needs.thirst) || 0;
  await deps().db.query(
    `INSERT INTO character_needs (character_id, hunger, thirst, exhaustion, cold) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE hunger = VALUES(hunger), thirst = VALUES(thirst), exhaustion = VALUES(exhaustion), cold = VALUES(cold)`,
    [s.characterId, hunger, thirst, exhaustion, cold]
  );
  s.savedAt = deps().now();
}

// ─────────────────────────────────────────────────────────────────────────────
// Messages
// ─────────────────────────────────────────────────────────────────────────────

function _notify(actorId, text) {
  try { deps().commands.sendNotification(actorId, text); } catch { /* player gone */ }
}

/** Tells the player about every need whose stage changed. @returns {boolean} any changed */
function _announce(actorId, before, after) {
  let changed = false;
  for (const need of ['hunger', 'thirst', 'exhaustion', 'cold']) {
    const a = needsRules.stageOf(need, Number(before[need]) || 0);
    const b = needsRules.stageOf(need, Number(after[need]) || 0);
    if (a !== b) {
      changed = true;
      _notify(actorId, needsRules.describe(need, after[need]).message);
    }
  }
  return changed;
}

// ─────────────────────────────────────────────────────────────────────────────
// HUD — three Nordic-style meters next to the health/magicka/stamina bars
// (skymp/ui/index.html, window.handleSurvivalHud). Sent only when something
// the player would see changed (1 % steps, stage, area, resting).
// ─────────────────────────────────────────────────────────────────────────────

const HUD_PROPERTY = 'survivalHud';

const HUD_UPDATE_OWNER = `
  ctx.state.survivalHudKey = ctx.state.survivalHudKey || null;
  if (ctx.value && ctx.value.key !== ctx.state.survivalHudKey && ctx.sp && ctx.sp.browser && ctx.sp.browser.executeJavaScript) {
    ctx.state.survivalHudKey = ctx.value.key;
    ctx.sp.browser.executeJavaScript('window.handleSurvivalHud && window.handleSurvivalHud(' + JSON.stringify(ctx.value) + ')');
  }
`;

function hudPayload(s) {
  const needs = {};
  for (const need of ['hunger', 'thirst', 'exhaustion', 'cold']) {
    const value = Number(s.needs[need]) || 0;
    const d = needsRules.describe(need, value);
    // Full meter = fine, empty = at the worst stage, like the game's own bars.
    const fill = Math.max(0, Math.min(100, Math.round(100 - (100 * value) / needsRules.NEEDS[need].max)));
    needs[need] = { fill, stage: d.stage, name: d.name };
  }
  const area = needsRules.AREAS[s.area] ? needsRules.AREAS[s.area].label : null;
  const payload = { needs, area, resting: Boolean(s.resting || s.restingNow) };
  return { ...payload, key: JSON.stringify(payload) };
}

function _publishHud(actorId, s) {
  const api = deps().mp;
  if (!api || !s) return;
  _publishSmi(actorId, s);
  const payload = hudPayload(s);
  if (s.hudKey === payload.key) return;
  s.hudKey = payload.key;
  try { api.set(actorId, HUD_PROPERTY, payload); } catch { /* player gone */ }
}

// ─────────────────────────────────────────────────────────────────────────────
// Survival Mode Improved — the server's needs drive the game's own Survival
// Mode on the player's client. SMI keeps each need in a global and re-reads it
// every second, so writing the server's value there gives the vanilla stages,
// penalties, sounds and messages without a second tracker. SMI's own hunger and
// exhaustion rates are zeroed; cold drifts on its own between writes, so the
// values are written again every second.
// Globals: ccQDRSSE001-SurvivalMode.esl (SMI's FormLoader.h).
// ─────────────────────────────────────────────────────────────────────────────

const SMI_PROPERTY = 'survivalModeNeeds';

/**
 * Server value -> the game's scale. Survival Mode Improved has its own stage
 * thresholds and maximum for each need (hunger 40..360 of 468, exhaustion
 * 80..480 of 578, cold 25..700 of 900), so the raw server value put the game
 * stages far ahead of the HUD. Each server stage is mapped onto the matching
 * game stage, linearly inside it. ES5: it runs in the player's game too.
 * @param {number} v server value
 * @param {number[]} from server [stage1..stage5, max]
 * @param {number[]} to game [stage1..stage5, max]
 */
function toGameScale(v, from, to) {
  if (!(v > 0)) return 0;
  var a = [0].concat(from);
  var b = [0].concat(to);
  for (var i = 1; i < a.length; i++) {
    if (v <= a[i]) return Math.round(b[i - 1] + ((v - a[i - 1]) / (a[i] - a[i - 1] || 1)) * (b[i] - b[i - 1]));
  }
  return b[b.length - 1];
}

/**
 * Exhaustion's in-game penalty stops at stage 3 (Tired: stamina and magicka
 * regen -50%). Weary and Debilitated still show on the HUD; in Survival Mode
 * they take regen to -75% and -100%, which left players unable to sprint or
 * jump (owner, 2026-12-09). Its max-magicka penalty is off too.
 */
const EXHAUSTION_GAME_STAGE_CAP = 3;

// Game globals. ccQDRSSE001-SurvivalMode.esl: values 81A/816/81B, max
// 80C/84A/84B, hunger stages 806,802-805 (SMI overrides them).
// SurvivalModeImproved.esp: exhaustion stages A17-A1B, cold stages D20-D24,
// SMI_ExhaustionAVPenDisabled F2B.
const SMI_UPDATE_OWNER = `
  if (!ctx.value || !ctx.sp || !ctx.sp.Game || !ctx.sp.GlobalVariable) return;
  var now = Date.now();
  if (ctx.state.smiKey === ctx.value.key && now - (ctx.state.smiAt || 0) < 1000) return;
  ctx.state.smiKey = ctx.value.key;
  ctx.state.smiAt = now;
  var cc = 'ccQDRSSE001-SurvivalMode.esl';
  var smi = 'SurvivalModeImproved.esp';
  var g = function (id, file) { var f = ctx.sp.Game.getFormFromFile(id, file || cc); return f ? ctx.sp.GlobalVariable.from(f) : null; };
  var put = function (id, v, file) { var x = g(id, file); if (x) x.setValue(v); };
  var num = function (id, file) { var x = g(id, file); return x ? x.getValue() : 0; };
  var toGameScale = ${toGameScaleSource()};
  var game = function (stageIds, file, maxId) {
    var out = [];
    for (var i = 0; i < stageIds.length; i++) out.push(num(stageIds[i], file));
    out.push(num(maxId));
    for (var j = 0; j < out.length; j++) if (!(out[j] > 0) || (j && out[j] < out[j - 1])) return null;
    return out;
  };
  var scaled = function (v, server, gameScale, cap) {
    if (!gameScale || !server) return v;
    var x = toGameScale(v, server, gameScale);
    if (cap > 0 && cap < 5) x = Math.min(x, gameScale[cap] - 1);
    return Math.min(x, gameScale[gameScale.length - 1]);
  };
  var sc = ctx.value.scales || {};
  var gs0 = ctx.state.smiGame;
  if (!gs0 || !gs0.hunger || !gs0.exhaustion || !gs0.cold) {
    ctx.state.smiGame = {
      hunger: game([0x806, 0x802, 0x803, 0x804, 0x805], cc, 0x80C),
      exhaustion: game([0xA17, 0xA18, 0xA19, 0xA1A, 0xA1B], smi, 0x84A),
      cold: game([0xD20, 0xD21, 0xD22, 0xD23, 0xD24], smi, 0x84B)
    };
  }
  var gs = ctx.state.smiGame;
  put(0x828, 1);
  put(0x829, 0);
  put(0x824, 0);
  put(0xF2B, 1, smi);
  put(0x81A, scaled(ctx.value.hunger, sc.hunger, gs.hunger, 0));
  put(0x816, scaled(ctx.value.exhaustion, sc.exhaustion, gs.exhaustion, ctx.value.exhaustionCap));
  put(0x81B, scaled(ctx.value.cold, sc.cold, gs.cold, 0));
`;

function toGameScaleSource() {
  return toGameScale.toString();
}

const SERVER_SCALES = Object.fromEntries(['hunger', 'exhaustion', 'cold'].map((need) =>
  [need, [...needsRules.NEEDS[need].stages, needsRules.NEEDS[need].max]]));

function smiPayload(s) {
  const v = (need) => Math.max(0, Math.round(Number(s.needs[need]) || 0));
  const payload = { hunger: v('hunger'), exhaustion: v('exhaustion'), cold: v('cold') };
  return { ...payload, scales: SERVER_SCALES, exhaustionCap: EXHAUSTION_GAME_STAGE_CAP, key: `${payload.hunger}/${payload.exhaustion}/${payload.cold}` };
}

function _publishSmi(actorId, s) {
  const api = deps().mp;
  if (!api || !s) return;
  const payload = smiPayload(s);
  if (s.smiKey === payload.key) return;
  s.smiKey = payload.key;
  try { api.set(actorId, SMI_PROPERTY, payload); } catch { /* player gone */ }
}

function summary(s) {
  const line = (need, label) => {
    const d = needsRules.describe(need, Number(s.needs[need]) || 0);
    return `${label}: ${d.name} (${Math.round(Number(s.needs[need]) || 0)}/${needsRules.NEEDS[need].max})`;
  };
  const where = needsRules.AREAS[s.area] ? needsRules.AREAS[s.area].label : 'somewhere';
  const warmth = Number.isFinite(s.warmth) ? ` · Clothing warmth: ${s.warmth} (100 keeps out nearly all of the cold)` : '';
  const rest = s.resting || s.restingNow ? ' · resting' : '';
  return `${line('hunger', 'Hunger')} · ${line('thirst', 'Thirst')} · ${line('exhaustion', 'Exhaustion')} · ${line('cold', 'Cold')}${warmth} · You are in ${where}${rest}.`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Lifecycle per character
// ─────────────────────────────────────────────────────────────────────────────

async function onLogin(actorId, characterId) {
  loadData();
  const needs = await _load(characterId);
  _online.set(actorId, {
    characterId, needs, lastHours: deps().gameHours(), lastAt: deps().now(), lastPos: null,
    resting: null, warmUntil: 0, area: 'temperate', shelter: null, savedAt: deps().now()
  });
  _publishHud(actorId, _online.get(actorId));
}

async function onDisconnect(actorId) {
  const s = _online.get(actorId);
  _online.delete(actorId);
  if (s) {
    try { await _save(s); } catch (err) { deps().logger.error(`[survival] save at logout failed for ${s.characterId}: ${err.message}`); }
  }
}

/** Advances one character to the current game time. */
async function update(actorId) {
  const s = _online.get(actorId);
  if (!s) return null;
  const nowHours = deps().gameHours();
  const hours = Math.min(MAX_HOURS_PER_TICK, Math.max(0, nowHours - s.lastHours));
  s.lastHours = nowHours;
  const now = deps().now();
  const realHours = Math.min(MAX_REAL_HOURS_PER_TICK, Math.max(0, (now - (Number.isFinite(s.lastAt) ? s.lastAt : now)) / 3600000));
  s.lastAt = now;

  const place = placeOf(actorId);
  if (place) s.area = needsRules.areaAt(_regions, place);
  s.shelter = place ? place.shelter || null : null;
  if (s.resting && place && _distance(place.pos, s.resting.pos) > REST_RANGE) {
    s.resting = null;
    _notify(actorId, 'You get up.');
  }
  const still = Boolean(place && s.lastPos && _distance(place.pos, s.lastPos) <= STILL_RANGE);
  s.lastPos = place ? place.pos : null;
  const resting = s.resting || (s.shelter && still) ? { mult: s.shelter ? needsRules.SHELTER_REST_MULT : 1 } : null;
  const worn = wornOf(actorId);
  const warmth = needsRules.warmthOf(worn.pieces, { torch: worn.torch, hotMeal: nowHours < s.warmUntil });

  s.warmth = warmth;

  const before = s.needs;
  s.restingNow = Boolean(resting);
  s.needs = needsRules.advance(before, hours, { area: s.area, warmth, realHours, resting });
  const stageChanged = _announce(actorId, before, s.needs);
  if (resting && s.needs.exhaustion <= 0 && before.exhaustion > 0) _notify(actorId, 'You are fully rested.');
  if (stageChanged || deps().now() - s.savedAt >= SAVE_EVERY_MS) await _save(s);
  _publishHud(actorId, s);
  return s;
}

async function tick() {
  for (const actorId of [..._online.keys()]) {
    try { await update(actorId); } catch (err) { deps().logger.error(`[survival] update failed for ${actorId.toString(16)}: ${err.message}`); }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Game events
// ─────────────────────────────────────────────────────────────────────────────

/** mp.onEatItem(actorId, baseId) */
function handleEat(actorId, baseId) {
  const s = _online.get(actorId);
  if (!s) return;
  loadData();
  const result = needsRules.eat(s.needs, _foods.get(baseId >>> 0) || null);
  if (!result) return;
  const before = s.needs;
  s.needs = result.needs;
  if (result.warmthHours > 0) {
    s.warmUntil = deps().gameHours() + result.warmthHours;
    _notify(actorId, 'The hot meal warms you.');
  }
  _publishHud(actorId, s);
  if (_announce(actorId, before, s.needs)) {
    _save(s).catch((err) => deps().logger.error(`[survival] save after eating failed: ${err.message}`));
  }
}

/** Bed, bedroll or seat? From the base record: a FURN whose editor id names one. */
function restKind(targetId) {
  const api = deps().mp;
  let baseDesc;
  try { baseDesc = api.get(targetId, 'baseDesc'); } catch { baseDesc = null; }
  if (typeof baseDesc !== 'string') return null;
  let baseId;
  try { baseId = api.getIdFromDesc(baseDesc); } catch { return null; }
  const r = _lookup(baseId);
  if (!r || r.record.type !== 'FURN') return null;
  const editorId = String(r.record.editorId || '');
  if (/bedroll/i.test(editorId)) return 'bedroll';
  if (/bed/i.test(editorId)) return 'bed';
  if (/chair|bench|stool|throne|seat|sit/i.test(editorId)) return 'seat';
  return null;
}

/** activation-events subscriber: starts resting on a bed or a seat. Never blocks the activation. */
function handleActivation(targetId, casterId) {
  const target = parseFormId(targetId);
  const caster = parseFormId(casterId);
  const s = caster === null ? null : _online.get(caster);
  if (!s || target === null) return undefined;
  const kind = restKind(target);
  if (!kind) return undefined;
  const place = placeOf(caster);
  if (!place) return undefined;
  s.resting = { pos: place.pos, kind };
  const where = place.shelter ? ` The ${place.shelter} lets you rest twice as fast.` : '';
  _notify(caster, (kind === 'seat'
    ? 'You sit down to rest. Walk away to get up.'
    : 'You lie down to rest. Walk away to get up.') + where);
  return undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────────────────────────────────────

async function handleNeedsCommand(actorId) {
  const s = await update(actorId);
  _notify(actorId, s ? `[Needs] ${summary(s)}` : '[Needs] Not available right now.');
}

/** /setneed <player#> <hunger|thirst|exhaustion|cold> <value> */
async function handleSetNeedCommand(actorId, args) {
  if (!deps().isStaff(actorId)) return _notify(actorId, 'Staff only.');
  const [target, need, raw] = String(args || '').trim().split(/\s+/);
  const targetId = /^0x[0-9a-f]+$/i.test(target || '') ? Number.parseInt(target.slice(2), 16) : null;
  const s = targetId === null ? null : _online.get(targetId);
  if (!s) return _notify(actorId, 'Usage: /setneed <player#> <hunger|thirst|exhaustion|cold> <value> (player online)');
  if (!needsRules.NEEDS[need]) return _notify(actorId, 'Need must be hunger, thirst, exhaustion or cold.');
  const value = Number(raw);
  const max = needsRules.NEEDS[need].max;
  if (!Number.isFinite(value) || value < 0 || value > max) return _notify(actorId, `Value must be 0-${max}.`);
  const before = s.needs;
  s.needs = { ...before, [need]: value };
  _announce(targetId, before, s.needs);
  _publishHud(targetId, s);
  await _save(s);
  _notify(actorId, `[Needs] ${need} set to ${value}: ${needsRules.describe(need, value).name}.`);
}

function commandDefs() {
  const wrap = (fn) => (actorId, args) => fn(actorId, args).catch((err) => {
    deps().logger.error('[survival] command failed:', err.message);
    _notify(actorId, 'Could not complete that. Check the server log.');
  });
  return [
    { name: '/needs', handler: wrap(handleNeedsCommand), description: 'Show your hunger, thirst, exhaustion and cold', usage: '/needs' },
    { name: '/setneed', handler: wrap(handleSetNeedCommand), description: '[Staff] Set a player\'s hunger, exhaustion or cold', usage: '/setneed <player#> <hunger|thirst|exhaustion|cold> <value>' }
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
// Module lifecycle
// ─────────────────────────────────────────────────────────────────────────────

async function initialize(overrides = {}) {
  configure(overrides);
  loadData();
  const d = deps();
  if (d.mp && typeof d.mp.makeProperty === 'function') {
    d.mp.makeProperty(HUD_PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: HUD_UPDATE_OWNER, updateNeighbor: '' });
    d.mp.makeProperty(SMI_PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: SMI_UPDATE_OWNER, updateNeighbor: '' });
  }
  activationEvents.subscribe(ACTIVATION_SUBSCRIBER, handleActivation);
  if (d.mp) {
    if (typeof d.mp.onEatItem === 'function') {
      d.logger.warn('[survival] mp.onEatItem already had a handler; survival chains after it.');
      const previous = d.mp.onEatItem;
      d.mp.onEatItem = (...a) => { const r = previous(...a); handleEat(a[0], a[1]); return r; };
    } else {
      d.mp.onEatItem = (actorId, baseId) => { handleEat(actorId, baseId); };
    }
  }
  if (!_timer) {
    _timer = setInterval(() => { tick().catch((err) => d.logger.error('[survival] tick failed:', err.message)); }, TICK_MS);
    if (typeof _timer.unref === 'function') _timer.unref();
  }
  d.logger.log(`[survival] ${_regions.length} map areas, ${_foods.size} foods, ${_coldInteriors.size} cold interiors loaded. No penalties.`);
}

function shutdown() {
  activationEvents.unsubscribe(ACTIVATION_SUBSCRIBER);
  if (_timer) clearInterval(_timer);
  _timer = null;
}

function isOnline(actorId) {
  return _online.has(actorId);
}

function healthCheck() {
  return Boolean(_regions);
}

function _resetForTest() {
  _online.clear();
  _placeCache.clear();
  _armorCache.clear();
  _data = null;
  _deps = null;
  if (_timer) clearInterval(_timer);
  _timer = null;
}

module.exports = {
  toGameScale,
  EXHAUSTION_GAME_STAGE_CAP,
  MODULE_ID,
  configure,
  initialize,
  shutdown,
  healthCheck,
  commandDefs,
  onLogin,
  onDisconnect,
  update,
  tick,
  handleEat,
  handleActivation,
  restKind,
  placeOf,
  wornOf,
  summary,
  hudPayload,
  HUD_PROPERTY,
  HUD_UPDATE_OWNER,
  smiPayload,
  SMI_PROPERTY,
  SMI_UPDATE_OWNER,
  isOnline,
  _resetForTest
};
