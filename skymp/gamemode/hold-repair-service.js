/**
 * hold-repair-service.js — hold stockpiles and repair sites
 *
 * Stockpiles. Every hold keeps Wood and Stone, each up to the hold's cap
 * (data/hold-upkeep.json holds.<id>.cap; Solitude 5,000, Morthal 2,000). Both
 * fall every day (holds.<id>.decayPerDay, faster with no Jarl seated). Players
 * fill them with building materials, each worth points to one of the two
 * (resources: Firewood 1 Wood, Sawn Log 2 Wood, Quarried Stone 1 Stone, Iron
 * Ingot 2 Stone, ...): E on any repair site of the hold hands over everything
 * approved they carry, and whatever is in the hold's lockbox goes in at every
 * check. The hold's condition is the lower of the two as a share of the cap.
 *
 * Repair sites. A work point (a reference of the OBRepairSite activator, Core)
 * is placed in the Creation Kit. The damage pieces of the site have the work
 * point as their enable parent; the repaired pieces have it too, set to the
 * opposite state. The sites follow the stockpiles: from the cap down to
 * ruinsBelow the hold loses its sites in `stages` even steps (Solitude: one
 * step per 1,000), cosmetic tiers first; at ruinsBelow or under every site is
 * in ruin. A repaired work point is disabled, which hides it and the damage and
 * shows the repaired pieces. Each player's game switches them
 * (UPDATE_OWNER_SNIPPET) from the 'oathboundRepairSites' property, at login
 * and on every change.
 *
 * Closed holds. Staff can close a hold (Repairs tab): its sites show repaired,
 * take nothing and its stores do not fall, until staff open it again.
 * data/hold-upkeep.json holds.<id>.closed is the default until staff decide.
 *
 * Tables: repair_sites, hold_upkeep, hold_upkeep_log (migration v55);
 * hold_upkeep.closed (v58); hold_upkeep.wood_stock, stone_stock (v60).
 */
'use strict';

const path = require('path');
const fs = require('fs');

const MODULE_ID = 'hold-repairs';
const PROPERTY = 'oathboundRepairSites';
const ACTIVATION_SUBSCRIBER = 'hold-repairs';
const CONFIG_PATH = path.join(__dirname, 'data', 'hold-upkeep.json');
const PIECES_PATH = path.join(__dirname, 'data', 'repair-site-pieces.json');
const LOGIN_SWEEP_MS = 3000;
const TALLY_CHECK_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const POOLS = ['wood', 'stone'];
const POOL_NAMES = { wood: 'Wood', stone: 'Stone' };

// Each player's game: markers and damage pieces enabled for damaged sites,
// disabled for repaired ones; intact pieces (o) the other way round; the
// references in f always enabled, those in x (fire, smoke) always disabled. Applied when the list changes and again every
// 10 s (a game load or a cell reload must not bring the damage back).
const UPDATE_OWNER_SNIPPET = `
  var obV = ctx.value;
  if (!obV || !obV.sites || !ctx.sp || !ctx.sp.Game) return;
  ctx.state.obRepair = ctx.state.obRepair || { seq: null, at: 0 };
  var obSt = ctx.state.obRepair;
  var obNow = Date.now();
  if (obSt.seq === obV.seq && obNow - obSt.at < 10000) return;
  if (!ctx.sp.Game.getPlayer()) return;
  obSt.seq = obV.seq;
  obSt.at = obNow;
  var obF = obV.f || [];
  for (var obK = 0; obK < obF.length; obK++) {
    try {
      var obFr = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(obF[obK]));
      if (obFr && obFr.isDisabled()) obFr.enableNoWait(false);
    } catch (e) {}
  }
  var obX = obV.x || [];
  for (var obK2 = 0; obK2 < obX.length; obK2++) {
    try {
      var obXr = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(obX[obK2]));
      if (obXr && !obXr.isDisabled()) obXr.disableNoWait(false);
    } catch (e) {}
  }
  for (var obI = 0; obI < obV.sites.length; obI++) {
    var obSite = obV.sites[obI];
    if (obSite.w) {
      try {
        var obW = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(obSite.w));
        if (obW) {
          if (obSite.r) { if (!obW.isDisabled()) obW.disableNoWait(false); }
          else if (obW.isDisabled()) obW.enableNoWait(false);
        }
      } catch (e) {}
    }
    obSite.m = obSite.m || [];
    for (var obJ = 0; obJ < obSite.m.length; obJ++) {
      try {
        var obRef = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(obSite.m[obJ]));
        if (!obRef) continue;
        if (obSite.r) { if (!obRef.isDisabled()) obRef.disableNoWait(false); }
        else if (obRef.isDisabled()) obRef.enableNoWait(false);
      } catch (e) {}
    }
    var obO = obSite.o || [];
    for (var obJ2 = 0; obJ2 < obO.length; obJ2++) {
      try {
        var obOr = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(obO[obJ2]));
        if (!obOr) continue;
        if (!obSite.r) { if (!obOr.isDisabled()) obOr.disableNoWait(false); }
        else if (obOr.isDisabled()) obOr.enableNoWait(false);
      } catch (e) {}
    }
  }
`;

let _deps = null;
let _config = null;
/** work point global id -> { id, desc, markers:number[], intact:number[], linked, orgId, tier, name, repaired } */
const _sites = new Map();
/** orgId -> { orgId, wood, stone, lockboxDesc, paused, closed:boolean|null, lastTallyAt:Date, lastResult, stage, fresh } */
const _holds = new Map();
let _seq = 0;
/** references every game keeps enabled (repair-site-pieces.json enable) */
let _alwaysOn = [];
/** references every game keeps disabled: the fire and smoke (repair-site-pieces.json disable) */
let _alwaysOff = [];
let _ready = false;
let _sweep = null;
let _tallyTimer = null;
let _stored = true;
/** hold_upkeep has the closed column (migration v58) */
let _closedColumn = true;
/** hold_upkeep has wood_stock and stone_stock (migration v60) */
let _stockColumns = true;
/** actorId -> characterId the list was sent for */
const _sent = new Map();
/** actorId -> orgId: the next container they press E on becomes the lockbox */
const _lockboxPick = new Map();
const _busy = new Set();

function configure(overrides = {}) {
  _deps = {
    db: require('./database'),
    commands: require('./commands'),
    holdstones: require('./holdstone-service'),
    parcelLocks: require('./core/parcel-locks'),
    activationEvents: require('./core/activation-events'),
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    findSites: (api, editorIds) => require('./core/stone-refs').findLinkedRefsOfEditorIds(api, editorIds),
    isStaff: (actorId) => {
      try { return Boolean(require('./admin-service').getRole(actorId)); } catch { return false; }
    },
    readConfig: () => JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')),
    readPieces: () => (fs.existsSync(PIECES_PATH) ? JSON.parse(fs.readFileSync(PIECES_PATH, 'utf8')) : {}),
    now: () => Date.now(),
    logger: console,
    ...overrides
  };
  _config = null;
  return _deps;
}

function deps() {
  return _deps || configure();
}

function config() {
  if (!_config) {
    let c = {};
    try { c = deps().readConfig() || {}; } catch (err) { deps().logger.error('[hold-repairs] data/hold-upkeep.json unreadable:', err.message); }
    const d = c.defaults || {};
    _config = {
      workPointEditorIds: Array.isArray(c.workPointEditorIds) && c.workPointEditorIds.length ? c.workPointEditorIds : ['OBRepairSite'],
      ruinsBelow: num(c.ruinsBelow, 1000),
      stages: Math.max(1, Math.floor(num(c.stages, 4))),
      noJarlDecay: num(c.noJarlDecay, 1.5),
      defaults: { cap: num(d.cap, 2000), decayPerDay: num(d.decayPerDay, 25) },
      resources: cleanResources(c.resources),
      holds: (c.holds && typeof c.holds === 'object') ? c.holds : {}
    };
  }
  return _config;
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Approved building materials: which store each fills, and by how much. */
function cleanResources(list) {
  return (Array.isArray(list) ? list : [])
    .filter((i) => i && typeof i.desc === 'string' && POOLS.includes(i.pool) && Number(i.points) > 0)
    .map((i) => ({ desc: i.desc, name: String(i.name || i.desc), pool: i.pool, points: Math.floor(Number(i.points)) }));
}

/** The hold's cap and daily loss. */
function holdConfig(orgId) {
  const c = config();
  const h = c.holds[orgId] || {};
  return { cap: Math.max(1, num(h.cap, c.defaults.cap)), decayPerDay: num(h.decayPerDay, c.defaults.decayPerDay) };
}

const clamp = (v) => Math.max(0, Math.min(100, Math.round(v)));
const fmt = (n) => Math.floor(Math.max(0, n)).toLocaleString('en-US');

// ─────────────────────────────────────────────────────────────────────────────
// World access
// ─────────────────────────────────────────────────────────────────────────────

function idOf(desc) {
  const api = deps().mp();
  try { const id = api && desc ? api.getIdFromDesc(desc) : 0; return id ? id >>> 0 : null; } catch { return null; }
}

function descOf(id) {
  const api = deps().mp();
  try { return api ? api.getDescFromId(id >>> 0) || null : null; } catch { return null; }
}

function inventoryOf(formId) {
  const api = deps().mp();
  try {
    const inv = api.get(formId, 'inventory');
    return inv && Array.isArray(inv.entries) ? inv : { entries: [] };
  } catch {
    return null;
  }
}

function countOf(inv, baseId) {
  if (!inv || !baseId) return 0;
  return inv.entries.filter((e) => (e.baseId >>> 0) === (baseId >>> 0)).reduce((n, e) => n + (Number(e.count) || 0), 0);
}

/** Takes up to `count` of `baseId` out of the inventory object. Returns how many were taken. */
function takeFrom(inv, baseId, count) {
  let left = count;
  for (const e of inv.entries) {
    if (left <= 0) break;
    if ((e.baseId >>> 0) !== (baseId >>> 0)) continue;
    const n = Math.min(left, Number(e.count) || 0);
    e.count -= n;
    left -= n;
  }
  inv.entries = inv.entries.filter((e) => (Number(e.count) || 0) > 0);
  return count - left;
}

/**
 * Takes approved materials out of an inventory into the hold's stores, up to
 * the room left in each. The cheapest go first, so a nearly full store takes
 * firewood before it takes an ingot. Returns what went in.
 */
function fillFrom(h, inv) {
  const cap = holdConfig(h.orgId).cap;
  const added = { wood: 0, stone: 0 };
  const taken = [];
  if (!inv) return { added, taken };
  for (const r of [...config().resources].sort((a, b) => a.points - b.points)) {
    const room = cap - h[r.pool];
    if (room <= 0) continue;
    const id = idOf(r.desc);
    if (!id) continue;
    const n = takeFrom(inv, id, Math.ceil(room / r.points));
    if (n > 0) {
      const pts = Math.min(room, n * r.points);
      h[r.pool] += pts;
      added[r.pool] += pts;
      taken.push(`${n} ${r.name}`);
    }
  }
  return { added, taken };
}

function acceptedList(pool) {
  return config().resources.filter((r) => r.pool === pool).map((r) => `${r.name} ${r.points}`).join(', ');
}

function say(actorId, text) {
  try { deps().commands.sendNotification(actorId, text); } catch { /* gone */ }
}

// ─────────────────────────────────────────────────────────────────────────────
// Holds
// ─────────────────────────────────────────────────────────────────────────────

function holdOrgs() {
  const index = deps().holdstones.getIndex();
  return [...((index && index.orgs) || new Map()).values()].filter((o) => o.kind === 'hold');
}

/** The hold a site's plugin is named for: a01:Oathbound_Solitude.esp -> solitude. */
function holdOfPlugin(desc) {
  const m = /:Oathbound_([A-Za-z]+)\.es[pml]$/i.exec(String(desc || ''));
  if (!m) return null;
  const id = m[1].toLowerCase();
  return holdOrgs().some((o) => o.id === id) ? id : null;
}

function holdName(orgId) {
  const org = holdOrgs().find((o) => o.id === orgId);
  return org ? org.name : orgId;
}

/** Stores from a share of the cap (0-100), for holds saved before v60 and for staff. */
function stockAt(orgId, percent) {
  return holdConfig(orgId).cap * Math.max(0, Math.min(100, Number(percent) || 0)) / 100;
}

function holdOf(orgId) {
  let h = _holds.get(orgId);
  if (!h) {
    const start = config().holds[orgId] && config().holds[orgId].startCondition;
    const s = stockAt(orgId, start === undefined ? 100 : start);
    h = { orgId, wood: s, stone: s, lockboxDesc: null, paused: false, closed: null, lastTallyAt: new Date(deps().now()), lastResult: null, stage: null, fresh: true };
    _holds.set(orgId, h);
  }
  return h;
}

/** Closed by staff, else by data/hold-upkeep.json. */
function isClosed(orgId) {
  if (!orgId) return false;
  const h = _holds.get(orgId);
  if (h && h.closed !== null && h.closed !== undefined) return Boolean(h.closed);
  const c = config().holds[orgId];
  return Boolean(c && c.closed);
}

/** The lower store as a share of the cap. */
function conditionOf(orgId) {
  const h = holdOf(orgId);
  return clamp(100 * Math.min(h.wood, h.stone) / holdConfig(orgId).cap);
}

/** Steps lost: 0 at the cap, `stages` at ruinsBelow or under. */
function stageOf(orgId) {
  const c = config();
  const h = holdOf(orgId);
  const { cap } = holdConfig(orgId);
  const level = Math.min(h.wood, h.stone);
  if (level <= c.ruinsBelow) return c.stages;
  const step = (cap - c.ruinsBelow) / c.stages;
  if (step <= 0) return 0;
  return Math.max(0, Math.min(c.stages, Math.floor((cap - level) / step)));
}

/** Which of the hold's sites stand repaired at its stage: the cosmetic tiers fall first. */
function settleHold(orgId) {
  const sites = [..._sites.values()].filter((s) => s.orgId === orgId)
    .sort((a, b) => a.tier - b.tier || a.desc.localeCompare(b.desc));
  const closed = isClosed(orgId);
  const broken = closed ? 0 : Math.ceil(sites.length * stageOf(orgId) / config().stages);
  const changed = [];
  sites.forEach((s, i) => {
    const repaired = i >= broken;
    if (s.repaired !== repaired) { s.repaired = repaired; changed.push(s); }
  });
  return changed;
}

/** Shown repaired: by the stores, or in a closed hold. */
function looksRepaired(s) {
  return Boolean(s.repaired) || isClosed(s.orgId);
}

async function saveHold(h) {
  h.fresh = false;
  if (!_stored) return;
  const condition = conditionOf(h.orgId);
  const closed = h.closed === null || h.closed === undefined ? null : (h.closed ? 1 : 0);
  const result = h.lastResult ? String(h.lastResult).slice(0, 255) : null;
  if (_stockColumns && _closedColumn) {
    await deps().db.query(
      `INSERT INTO hold_upkeep (org_id, hold_condition, wood_stock, stone_stock, lockbox_desc, paused, closed, last_tally_at, last_result)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE hold_condition = VALUES(hold_condition), wood_stock = VALUES(wood_stock), stone_stock = VALUES(stone_stock),
         lockbox_desc = VALUES(lockbox_desc), paused = VALUES(paused), closed = VALUES(closed), last_tally_at = VALUES(last_tally_at), last_result = VALUES(last_result)`,
      [h.orgId, condition, h.wood, h.stone, h.lockboxDesc, h.paused ? 1 : 0, closed, h.lastTallyAt, result]
    );
    return;
  }
  if (_closedColumn) {
    await deps().db.query(
      `INSERT INTO hold_upkeep (org_id, hold_condition, lockbox_desc, paused, closed, last_tally_at, last_result)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE hold_condition = VALUES(hold_condition), lockbox_desc = VALUES(lockbox_desc),
         paused = VALUES(paused), closed = VALUES(closed), last_tally_at = VALUES(last_tally_at), last_result = VALUES(last_result)`,
      [h.orgId, condition, h.lockboxDesc, h.paused ? 1 : 0, closed, h.lastTallyAt, result]
    );
    return;
  }
  await deps().db.query(
    `INSERT INTO hold_upkeep (org_id, hold_condition, lockbox_desc, paused, last_tally_at, last_result)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE hold_condition = VALUES(hold_condition), lockbox_desc = VALUES(lockbox_desc),
       paused = VALUES(paused), last_tally_at = VALUES(last_tally_at), last_result = VALUES(last_result)`,
    [h.orgId, condition, h.lockboxDesc, h.paused ? 1 : 0, h.lastTallyAt, result]
  );
}

async function logHold(orgId, before, after, detail) {
  if (!_stored) return;
  try {
    await deps().db.query('INSERT INTO hold_upkeep_log (org_id, condition_before, condition_after, detail) VALUES (?, ?, ?, ?)',
      [orgId, before, after, String(detail || '').slice(0, 500)]);
  } catch (err) { deps().logger.error('[hold-repairs] could not log:', err.message); }
}

/** "Wood 3,240/5,000 · Stone 2,100/5,000" */
function storesLine(orgId) {
  const h = holdOf(orgId);
  const { cap } = holdConfig(orgId);
  return POOLS.map((p) => `${POOL_NAMES[p]} ${fmt(h[p])}/${fmt(cap)}`).join(' · ');
}

function topSeatEmpty(orgId) {
  const index = deps().holdstones.getIndex();
  try { return Boolean(index && deps().parcelLocks.topSeatEmpty(index, orgId)); } catch { return false; }
}

function leadsHold(actorId, orgId) {
  const ch = deps().commands.getActiveCharacterData(actorId);
  if (!ch || !ch.characterId) return false;
  const rank = deps().parcelLocks.memberRank(deps().holdstones.getIndex(), orgId, ch.characterId);
  return Boolean(rank && rank.isLeader);
}

/** Holds the actor leads (Jarl, Steward or another leader rank). */
function heldBy(actorId) {
  return holdOrgs().filter((o) => leadsHold(actorId, o.id)).map((o) => o.id);
}

function onlineLeaders(orgId) {
  return deps().commands.listActiveActorIds().filter((a) => leadsHold(a, orgId));
}

/** Takes what is in the hold's lockbox into its stores. */
function drainLockbox(h) {
  const lockId = h.lockboxDesc ? idOf(h.lockboxDesc) : null;
  if (!lockId) return { added: { wood: 0, stone: 0 }, taken: [] };
  const inv = inventoryOf(lockId);
  const r = fillFrom(h, inv);
  if (r.taken.length) {
    try { deps().mp().set(lockId, 'inventory', inv); } catch (err) { deps().logger.error('[hold-repairs] lockbox write failed:', err.message); }
  }
  return r;
}

/** After the stores moved: switch the sites, tell the leaders when the hold changed step. */
async function afterStoresMoved(orgId, why) {
  const h = holdOf(orgId);
  const before = h.stage;
  const stage = stageOf(orgId);
  h.stage = stage;
  const changed = settleHold(orgId);
  for (const s of changed) await saveSite(s).catch(() => {});
  if (changed.length) broadcast();
  if (before !== null && before !== undefined && stage !== before && !isClosed(orgId)) {
    const c = config();
    const text = stage >= c.stages
      ? `${holdName(orgId)} has fallen into ruin. ${storesLine(orgId)}.`
      : stage > before
        ? `${holdName(orgId)} is falling into disrepair. ${storesLine(orgId)}.`
        : `${holdName(orgId)} is being rebuilt. ${storesLine(orgId)}.`;
    for (const a of onlineLeaders(orgId)) say(a, `[${holdName(orgId)}] ${text}`);
    deps().logger.log(`[hold-repairs] ${orgId}: step ${before} -> ${stage} (${why})`);
  }
  return changed;
}

/**
 * One check of a hold: the stores fall for the time since the last check
 * (faster with no Jarl seated), then the lockbox goes in.
 */
async function tally(orgId, { force = false } = {}) {
  const c = config();
  const h = holdOf(orgId);
  const now = deps().now();
  const was = new Date(h.lastTallyAt || now).getTime();
  h.lastTallyAt = new Date(now);
  if (!force && (h.paused || isClosed(orgId))) {
    if (h.fresh) await saveHold(h);
    return null;
  }
  const before = conditionOf(orgId);
  const { cap, decayPerDay } = holdConfig(orgId);
  const noJarl = topSeatEmpty(orgId);
  const loss = Math.max(0, now - was) / DAY_MS * decayPerDay * (noJarl ? c.noJarlDecay : 1);
  for (const p of POOLS) h[p] = Math.max(0, Math.min(cap, h[p] - loss));
  const box = drainLockbox(h);
  h.lastResult = `${storesLine(orgId)}${noJarl ? ', no Jarl seated' : ''}${box.taken.length ? `; from the lockbox: ${box.taken.join(', ')}` : ''}`;
  await saveHold(h);
  const changed = await afterStoresMoved(orgId, 'tally');
  const after = conditionOf(orgId);
  if (after !== before || box.taken.length) await logHold(orgId, before, after, h.lastResult);
  return { before, after, wood: h.wood, stone: h.stone, changed: changed.map((s) => s.desc) };
}

async function tallyDue() {
  for (const org of holdOrgs()) {
    try { await tally(org.id); } catch (err) { deps().logger.error(`[hold-repairs] tally of ${org.id} failed:`, err.message); }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Repair sites
// ─────────────────────────────────────────────────────────────────────────────

async function saveSite(s) {
  if (!_stored) return;
  await deps().db.query(
    `INSERT INTO repair_sites (site_desc, org_id, tier, name, repaired, labour, materials)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE org_id = VALUES(org_id), tier = VALUES(tier), name = VALUES(name),
       repaired = VALUES(repaired), labour = VALUES(labour), materials = VALUES(materials)`,
    [s.desc, s.orgId, s.tier, s.name, s.repaired ? 1 : 0, 0, '{}']
  );
}

function siteLabel(s) {
  return s.name || `Repair site ${s.desc}`;
}

/** Sends the site states to one player. */
function pushTo(actorId) {
  const api = deps().mp();
  if (!api || typeof api.set !== 'function') return;
  const sites = [..._sites.values()]
    .map((s) => (s.intact.length ? { w: s.id, m: s.markers, o: s.intact, r: looksRepaired(s) ? 1 : 0 } : { w: s.id, m: s.markers, r: looksRepaired(s) ? 1 : 0 }));
  try { api.set(actorId, PROPERTY, { seq: _seq, sites, f: _alwaysOn, x: _alwaysOff }); } catch { /* gone */ }
}

/**
 * Work points with no linked marker are the enable parent of their own pieces:
 * the server disables a repaired one (a synced, saved state), and each game
 * takes the pieces parented to it along.
 */
function applySelfSwitched() {
  const api = deps().mp();
  if (!api || typeof api.set !== 'function') return;
  for (const s of _sites.values()) {
    if (s.linked) continue;
    try {
      const off = looksRepaired(s);
      let now = null;
      try { now = api.get(s.id, 'isDisabled'); } catch { now = null; }
      if (Boolean(now) !== off) api.set(s.id, 'isDisabled', off);
    } catch (err) {
      deps().logger.error(`[hold-repairs] could not switch ${s.desc}: ${err.message}`);
    }
  }
}

function broadcast() {
  applySelfSwitched();
  _seq++;
  for (const a of deps().commands.listActiveActorIds()) pushTo(a);
}

function sweepLogins() {
  if (!_ready) return;
  const { commands } = deps();
  const active = new Set(commands.listActiveActorIds());
  for (const a of [..._sent.keys()]) if (!active.has(a)) _sent.delete(a);
  for (const a of active) {
    const ch = commands.getActiveCharacterData(a);
    if (!ch || !ch.characterId || _sent.get(a) === ch.characterId) continue;
    _sent.set(a, ch.characterId);
    pushTo(a);
  }
}

/** E on a work point: everything approved the player carries goes into the hold's stores. */
async function work(actorId, site) {
  const orgId = site.orgId;
  if (!orgId) return say(actorId, `${siteLabel(site)} belongs to no hold yet.`);
  if (isClosed(orgId)) return say(actorId, `${holdName(orgId)} is closed for now.`);
  const h = holdOf(orgId);
  const { cap } = holdConfig(orgId);
  if (POOLS.every((p) => h[p] >= cap)) return say(actorId, `${holdName(orgId)}'s stores are full. ${storesLine(orgId)}.`);
  const before = conditionOf(orgId);
  const inv = inventoryOf(actorId);
  const { taken } = fillFrom(h, inv);
  if (!taken.length) {
    const wants = POOLS.filter((p) => h[p] < cap).map((p) => `${POOL_NAMES[p]} (${acceptedList(p)})`).join('; ');
    return say(actorId, `${holdName(orgId)} needs building materials. ${storesLine(orgId)}. Accepted: ${wants}.`);
  }
  try { deps().mp().set(actorId, 'inventory', inv); } catch (err) { deps().logger.error('[hold-repairs] inventory write failed:', err.message); }
  await saveHold(h);
  await afterStoresMoved(orgId, 'materials');
  await logHold(orgId, before, conditionOf(orgId), `materials: ${taken.join(', ')}`);
  return say(actorId, `You hand over ${taken.join(', ')}. ${storesLine(orgId)}.`);
}

/** Synchronous activation hook: work points and lockbox picking. */
function handleActivation(targetId, casterId) {
  const target = Number(targetId) >>> 0;
  const caster = Number(casterId) >>> 0;
  if (!target || !caster || target === caster) return undefined;
  const d = deps();
  const pick = _lockboxPick.get(caster);
  if (pick) {
    if (d.holdstones.detectKind(target) !== 'container') return undefined;
    _lockboxPick.delete(caster);
    setLockbox(pick, target).then(
      (r) => say(caster, r.message),
      (err) => say(caster, `Could not set the lockbox: ${err.message}`)
    );
    return false;
  }
  const site = _sites.get(target);
  if (!site) return undefined;
  if (!d.commands.getActiveCharacterData(caster)) return undefined; // NPCs
  if (_busy.has(caster)) return false;
  _busy.add(caster);
  work(caster, site)
    .catch((err) => { d.logger.error('[hold-repairs] work failed:', err.message); say(caster, 'Could not do that. Check the server log.'); })
    .finally(() => _busy.delete(caster));
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// Staff and leaders
// ─────────────────────────────────────────────────────────────────────────────

async function setLockbox(orgId, formId) {
  const desc = descOf(formId);
  if (!desc) return { ok: false, message: 'That container cannot be used as a lockbox.' };
  const h = holdOf(orgId);
  h.lockboxDesc = desc;
  await saveHold(h);
  const c = conditionOf(orgId);
  await logHold(orgId, c, c, `lockbox set to ${desc}`);
  return { ok: true, message: `[${holdName(orgId)}] This chest is now the hold's lockbox: building materials left in it go into the stores. Lock it to the Jarl and Steward with the parceling tool.` };
}

function startLockboxPick(actorId, orgId) {
  if (!holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: `Unknown hold "${String(orgId).slice(0, 32)}".` };
  _lockboxPick.set(actorId, orgId);
  return { ok: true, message: `Press E on the chest that will be ${holdName(orgId)}'s lockbox.` };
}

function holdSummary(orgId) {
  const h = holdOf(orgId);
  const { cap, decayPerDay } = holdConfig(orgId);
  const noJarl = topSeatEmpty(orgId);
  const sites = [..._sites.values()].filter((s) => s.orgId === orgId);
  return {
    orgId,
    name: holdName(orgId),
    condition: conditionOf(orgId),
    wood: Math.floor(h.wood),
    stone: Math.floor(h.stone),
    cap,
    decayPerDay: decayPerDay * (noJarl ? config().noJarlDecay : 1),
    stores: storesLine(orgId),
    paused: h.paused,
    closed: isClosed(orgId),
    lockbox: h.lockboxDesc,
    noJarl,
    nextTallyAt: new Date(h.lastTallyAt).getTime() + TALLY_CHECK_MS,
    lastResult: h.lastResult,
    dues: POOLS.map((p) => ({ name: POOL_NAMES[p], have: Math.floor(h[p]), count: cap })),
    sites: sites.length,
    repaired: sites.filter((s) => looksRepaired(s)).length
  };
}

function siteSummary(s) {
  const api = deps().mp();
  let pos = null;
  try { const loc = api.get(s.id, 'locationalData'); pos = loc && loc.pos ? loc.pos.map((v) => Math.round(v)) : null; } catch { pos = null; }
  return {
    id: s.id,
    desc: s.desc,
    name: siteLabel(s),
    orgId: s.orgId,
    tier: s.tier,
    repaired: looksRepaired(s),
    markers: s.markers.length,
    labour: 0,
    labourNeeded: 0,
    materials: [],
    pos
  };
}

function adminSnapshot() {
  return {
    stored: _stored,
    ready: _ready,
    holds: holdOrgs().map((o) => holdSummary(o.id)),
    sites: [..._sites.values()].map(siteSummary).sort((a, b) => String(a.orgId || '~').localeCompare(String(b.orgId || '~')) || a.name.localeCompare(b.name)),
    at: deps().now()
  };
}

/** Staff: both stores to a share of the cap. */
async function setCondition(orgId, value) {
  if (!holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: 'Unknown hold.' };
  const h = holdOf(orgId);
  const before = conditionOf(orgId);
  h.wood = stockAt(orgId, value);
  h.stone = h.wood;
  await saveHold(h);
  await afterStoresMoved(orgId, 'staff');
  await logHold(orgId, before, conditionOf(orgId), 'set by staff');
  return { ok: true, message: `${holdName(orgId)}: ${storesLine(orgId)}.` };
}

async function setPaused(orgId, paused) {
  if (!holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: 'Unknown hold.' };
  const h = holdOf(orgId);
  h.paused = Boolean(paused);
  h.lastTallyAt = new Date(deps().now()); // paused time is not lost afterwards
  await saveHold(h);
  const c = conditionOf(orgId);
  await logHold(orgId, c, c, h.paused ? 'upkeep paused by staff' : 'upkeep resumed by staff');
  return { ok: true, message: `${holdName(orgId)} upkeep ${h.paused ? 'paused: its stores do not fall' : 'resumed'}.` };
}

async function setClosed(orgId, closed) {
  if (!holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: 'Unknown hold.' };
  const h = holdOf(orgId);
  const was = isClosed(orgId);
  h.closed = Boolean(closed);
  if (was && !h.closed) h.lastTallyAt = new Date(deps().now()); // closed time is not lost afterwards
  await saveHold(h);
  const c = conditionOf(orgId);
  await logHold(orgId, c, c, h.closed ? 'closed by staff' : 'opened by staff');
  if (was !== h.closed) { settleHold(orgId); broadcast(); }
  return { ok: true, message: `${holdName(orgId)} is ${h.closed ? 'closed: its repair sites and upkeep are off' : 'open'}.${_closedColumn ? '' : ' Not saved: run migration v58.'}` };
}

async function tallyNow(orgId) {
  if (!holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: 'Unknown hold.' };
  const r = await tally(orgId, { force: true });
  return { ok: true, message: `${holdName(orgId)}: ${holdOf(orgId).lastResult}.`, broken: r ? r.changed.length : 0 };
}

async function updateSite(siteId, changes) {
  const s = _sites.get(Number(siteId) >>> 0);
  if (!s) return { ok: false, message: 'Unknown repair site.' };
  if ('repaired' in changes) return { ok: false, message: 'Repair sites follow their hold\'s Wood and Stone. Set the hold\'s condition instead.' };
  const was = s.orgId;
  if ('orgId' in changes) {
    const orgId = changes.orgId ? String(changes.orgId) : null;
    if (orgId && !holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: 'Unknown hold.' };
    s.orgId = orgId;
  }
  if ('tier' in changes) {
    const t = Number(changes.tier);
    if (![1, 2, 3].includes(t)) return { ok: false, message: 'Tier is 1, 2 or 3.' };
    s.tier = t;
  }
  if ('name' in changes) s.name = String(changes.name || '').trim().slice(0, 80) || null;
  if (!s.orgId) s.repaired = false;
  const changed = new Set([s]);
  for (const o of new Set([was, s.orgId].filter(Boolean))) for (const x of settleHold(o)) changed.add(x);
  for (const x of changed) await saveSite(x);
  broadcast();
  return { ok: true, message: `${siteLabel(s)} updated.` };
}

function siteLocation(siteId) {
  const api = deps().mp();
  try { return api.get(Number(siteId) >>> 0, 'locationalData') || null; } catch { return null; }
}

// /upkeep: a hold's stores for anyone; leaders can pick the lockbox.
async function handleUpkeepCommand(actorId, args) {
  const parts = String(args || '').trim().split(/\s+/).filter(Boolean);
  const mine = heldBy(actorId);
  if (parts[0] === 'lockbox') {
    const orgId = parts[1] ? parts[1].toLowerCase() : mine[0];
    if (!orgId) return say(actorId, 'Only a hold\'s Jarl or Steward can set its lockbox.');
    if (!deps().isStaff(actorId) && !mine.includes(orgId)) return say(actorId, 'Only that hold\'s Jarl or Steward can set its lockbox.');
    return say(actorId, startLockboxPick(actorId, orgId).message);
  }
  const ids = parts[0] ? [parts[0].toLowerCase()] : (mine.length ? mine : holdOrgs().map((o) => o.id));
  for (const id of ids) {
    if (!holdOrgs().some((o) => o.id === id)) { say(actorId, `No hold "${id.slice(0, 32)}". Try /upkeep solitude.`); continue; }
    const s = holdSummary(id);
    if (s.closed) { say(actorId, `${s.name} is closed for now.`); continue; }
    let line = `${s.name}: ${s.stores}, losing ${fmt(s.decayPerDay)} of each a day${s.noJarl ? ' (no Jarl seated)' : ''}${s.paused ? ', upkeep paused' : ''}. ${s.repaired}/${s.sites} sites in repair.`;
    if (deps().isStaff(actorId) || mine.includes(id)) line += s.lockbox ? ' Building materials left in the lockbox go into the stores.' : ' No lockbox set (/upkeep lockbox).';
    say(actorId, line);
  }
}

function commandDefs() {
  const wrap = (fn) => (actorId, args) => Promise.resolve(fn(actorId, args)).catch((err) => {
    deps().logger.error('[hold-repairs] command failed:', err.message);
    say(actorId, 'Could not complete that. Check the server log.');
  });
  return [
    { name: '/upkeep', handler: wrap(handleUpkeepCommand), description: 'A hold\'s Wood and Stone (leaders: set the lockbox)', usage: '/upkeep [hold] | /upkeep lockbox' }
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
// Boot
// ─────────────────────────────────────────────────────────────────────────────

async function loadState() {
  const { db } = deps();
  try {
    let holds;
    try {
      holds = await db.query('SELECT org_id, hold_condition, wood_stock, stone_stock, lockbox_desc, paused, closed, last_tally_at, last_result FROM hold_upkeep');
    } catch (err) {
      _stockColumns = false;
      deps().logger.error('[hold-repairs] hold_upkeep has no wood_stock/stone_stock (run migration v60): the stores are kept as a share of the cap.');
      try {
        holds = await db.query('SELECT org_id, hold_condition, lockbox_desc, paused, closed, last_tally_at, last_result FROM hold_upkeep');
      } catch (err2) {
        holds = await db.query('SELECT org_id, hold_condition, lockbox_desc, paused, last_tally_at, last_result FROM hold_upkeep');
        _closedColumn = false;
        deps().logger.error('[hold-repairs] hold_upkeep has no closed column (run migration v58): closed holds follow data/hold-upkeep.json.');
      }
    }
    for (const r of holds || []) {
      const orgId = String(r.org_id);
      const fallback = stockAt(orgId, Number(r.hold_condition));
      const stock = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? fallback : Math.max(0, Math.min(holdConfig(orgId).cap, Number(v))));
      _holds.set(orgId, {
        orgId, wood: stock(r.wood_stock), stone: stock(r.stone_stock), lockboxDesc: r.lockbox_desc || null,
        paused: Boolean(r.paused), closed: r.closed === null || r.closed === undefined ? null : Boolean(r.closed),
        lastTallyAt: r.last_tally_at ? new Date(r.last_tally_at) : new Date(deps().now()), lastResult: r.last_result || null, stage: null, fresh: false
      });
    }
    return await db.query('SELECT site_desc, org_id, tier, name, repaired FROM repair_sites');
  } catch (err) {
    _stored = false;
    deps().logger.error('[hold-repairs] tables missing (run migration v55): sites and upkeep are not saved until then.', err.message);
    return [];
  }
}

async function loadSites(rows) {
  const d = deps();
  const api = d.mp();
  const byDesc = new Map((rows || []).map((r) => [String(r.site_desc), r]));
  const { bases, refs } = await d.findSites(api, config().workPointEditorIds);
  let pieces = {};
  try { pieces = d.readPieces() || {}; } catch (err) { d.logger.error('[hold-repairs] data/repair-site-pieces.json unreadable:', err.message); }
  pieces.sites = pieces.sites || {};
  const idsOf = (list) => (Array.isArray(list) ? list : []).map((x) => {
    try { return api.getIdFromDesc(String(x)) >>> 0; } catch { return 0; }
  }).filter(Boolean);
  _alwaysOn = idsOf(pieces.enable);
  _alwaysOff = idsOf(pieces.disable);
  _sites.clear();
  for (const ref of refs) {
    const desc = descOf(ref.id);
    if (!desc) continue;
    const row = byDesc.get(desc);
    const extra = pieces.sites[desc] || {};
    const site = {
      id: ref.id >>> 0,
      desc,
      linked: ref.links.length > 0,
      markers: ref.links.map((l) => l >>> 0).concat(idsOf(extra.damage)),
      intact: idsOf(extra.intact),
      orgId: (row && row.org_id) || holdOfPlugin(desc),
      tier: row ? Math.min(3, Math.max(1, Number(row.tier) || 1)) : 1,
      name: (row && row.name) || extra.name || null,
      repaired: row ? Boolean(row.repaired) : false
    };
    _sites.set(site.id, site);
    if (!row || (!row.org_id && site.orgId) || (!row.name && site.name)) await saveSite(site).catch(() => {});
  }
  d.logger.log(`[hold-repairs] ${bases.size ? '' : 'no OBRepairSite activator in the plugins; '}${_sites.size} repair site(s) found.`);
  for (const orgId of new Set([..._sites.values()].map((s) => s.orgId).filter(Boolean))) {
    holdOf(orgId).stage = stageOf(orgId);
    for (const s of settleHold(orgId)) await saveSite(s).catch(() => {});
  }
  d.logger.log(`[hold-repairs] Wood: ${acceptedList('wood')}; Stone: ${acceptedList('stone')}; ${_alwaysOff.length} fire/smoke reference(s) kept off.`);
  applySelfSwitched();
}

async function initialize(overrides = {}) {
  configure(overrides);
  const d = deps();
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
  }
  d.activationEvents.subscribe(ACTIVATION_SUBSCRIBER, handleActivation);
  const rows = await loadState();
  Promise.resolve()
    .then(() => loadSites(rows))
    .then(() => { _ready = true; _sent.clear(); })
    .then(() => tallyDue())
    .catch((err) => d.logger.error('[hold-repairs] could not read the repair sites from the plugins:', err.message));
  if (_sweep) clearInterval(_sweep);
  _sweep = setInterval(() => { try { sweepLogins(); } catch (err) { d.logger.error('[hold-repairs] login sweep failed:', err.message); } }, LOGIN_SWEEP_MS);
  if (_sweep.unref) _sweep.unref();
  if (_tallyTimer) clearInterval(_tallyTimer);
  _tallyTimer = setInterval(() => { tallyDue().catch((err) => d.logger.error('[hold-repairs] tally failed:', err.message)); }, TALLY_CHECK_MS);
  if (_tallyTimer.unref) _tallyTimer.unref();
  d.logger.log('[hold-repairs] hold stores and repair sites ready.');
}

function shutdown() {
  if (_sweep) clearInterval(_sweep);
  if (_tallyTimer) clearInterval(_tallyTimer);
  _sweep = null;
  _tallyTimer = null;
  try { deps().activationEvents.unsubscribe(ACTIVATION_SUBSCRIBER); } catch { /* older hook */ }
}

function _resetForTest() {
  shutdown();
  _sites.clear();
  _holds.clear();
  _sent.clear();
  _lockboxPick.clear();
  _alwaysOn = [];
  _alwaysOff = [];
  _busy.clear();
  _seq = 0;
  _ready = false;
  _stored = true;
  _closedColumn = true;
  _stockColumns = true;
  _deps = null;
  _config = null;
}

module.exports = {
  MODULE_ID,
  PROPERTY,
  UPDATE_OWNER_SNIPPET,
  configure,
  initialize,
  shutdown,
  loadSites,
  tally,
  tallyDue,
  work,
  handleActivation,
  sweepLogins,
  startLockboxPick,
  setLockbox,
  setCondition,
  setPaused,
  setClosed,
  isClosed,
  tallyNow,
  updateSite,
  siteLocation,
  adminSnapshot,
  holdSummary,
  stageOf,
  handleUpkeepCommand,
  commandDefs,
  _sites,
  _holds,
  _resetForTest
};
