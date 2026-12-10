/**
 * hold-repair-service.js — repair sites and hold upkeep
 *
 * Repair sites. A work point (a reference of the OBRepairSite activator, Core)
 * is placed in the Creation Kit. The damage pieces of the site have the work
 * point as their enable parent; the repaired pieces have it too, set to the
 * opposite state. Damaged: the work point is enabled. Repaired: the server
 * disables it, which hides it and the damage and shows the repaired pieces.
 * Older sites link the work point (Linked Ref tab) to a marker that is the
 * enable parent instead; those still work as below. The server finds every
 * work point in the plugins at boot.
 * Players press E on the work point to hand over materials and then to work;
 * when both are done the site is repaired for everyone at once. Markers are
 * not server objects, so each player's game switches them (UPDATE_OWNER_SNIPPET),
 * from the 'oathboundRepairSites' property, at login and on every change.
 *
 * Hold upkeep. Each hold has a condition (0-100) and a lockbox: a container in
 * the keep (a parcel container locked to the Jarl and Steward). Every week the
 * upkeep (gold and materials, data/hold-upkeep.json) is taken from it. Paid in
 * full the condition rises; short, it falls, faster with no Jarl seated. Below
 * each tier's threshold, repaired sites of that tier in the hold break again
 * (a few per week). Leaders are warned before the tally when the lockbox is
 * short. Staff run it from the Repairs tab of the F8 panel.
 *
 * Closed holds. Staff can close a hold (Repairs tab): its sites show repaired
 * and cannot be worked, and its upkeep is not tallied, until staff open it
 * again. data/hold-upkeep.json holds.<id>.closed is the default until staff
 * decide.
 *
 * Tables: repair_sites, hold_upkeep, hold_upkeep_log (migration v55);
 * hold_upkeep.closed (migration v58).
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
const GOLD_DESC = 'f:Skyrim.esm';
const DAY_MS = 24 * 60 * 60 * 1000;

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
/** work point global id -> { id, desc, markers:number[], orgId, tier, name, repaired, labour, materials:{desc:count} } */
const _sites = new Map();
/** orgId -> { orgId, condition, lockboxDesc, paused, closed:boolean|null, lastTallyAt:Date|null, lastResult } */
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
/** actorId -> characterId the list was sent for */
const _sent = new Map();
/** actorId -> orgId: the next container they press E on becomes the lockbox */
const _lockboxPick = new Map();
/** actorId -> last work time (ms) */
const _lastWork = new Map();
const _busy = new Set();
/** orgId -> tally period already warned about */
const _warned = new Map();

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
    _config = {
      workPointEditorIds: Array.isArray(c.workPointEditorIds) && c.workPointEditorIds.length ? c.workPointEditorIds : ['OBRepairSite'],
      tallyEveryDays: num(c.tallyEveryDays, 7),
      warnHoursBefore: num(c.warnHoursBefore, 48),
      thresholds: { 1: num(c.thresholds && c.thresholds[1], 75), 2: num(c.thresholds && c.thresholds[2], 50), 3: num(c.thresholds && c.thresholds[3], 25) },
      maxSitesBrokenPerTally: num(c.maxSitesBrokenPerTally, 2),
      conditionPaid: num(c.conditionPaid, 5),
      conditionUnpaid: num(c.conditionUnpaid, 12),
      conditionNoJarl: num(c.conditionNoJarl, 5),
      maxDropPerTally: num(c.maxDropPerTally, 15),
      conditionPerRepair: num(c.conditionPerRepair, 3),
      upkeep: {
        gold: num(c.upkeep && c.upkeep.gold, 0),
        items: cleanItems(c.upkeep && c.upkeep.items)
      },
      holds: (c.holds && typeof c.holds === 'object') ? c.holds : {},
      repair: {
        labourPerTier: num(c.repair && c.repair.labourPerTier, 10),
        workCooldownSeconds: num(c.repair && c.repair.workCooldownSeconds, 8),
        materialsPerTier: cleanItems(c.repair && c.repair.materialsPerTier)
      }
    };
  }
  return _config;
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function cleanItems(list) {
  return (Array.isArray(list) ? list : [])
    .filter((i) => i && typeof i.desc === 'string' && Number(i.count) > 0)
    .map((i) => ({ desc: i.desc, name: String(i.name || i.desc), count: Math.floor(Number(i.count)) }));
}

const clamp = (v) => Math.max(0, Math.min(100, Math.round(v)));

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

function holdOf(orgId) {
  let h = _holds.get(orgId);
  if (!h) {
    const start = config().holds[orgId] && config().holds[orgId].startCondition;
    h = { orgId, condition: clamp(start === undefined ? 100 : start), lockboxDesc: null, paused: false, closed: null, lastTallyAt: new Date(deps().now()), lastResult: null, fresh: true };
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

/** Shown repaired: repaired, or in a closed hold. */
function looksRepaired(s) {
  return Boolean(s.repaired) || isClosed(s.orgId);
}

async function saveHold(h) {
  h.fresh = false;
  if (!_stored) return;
  if (_closedColumn) {
    await deps().db.query(
      `INSERT INTO hold_upkeep (org_id, hold_condition, lockbox_desc, paused, closed, last_tally_at, last_result)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE hold_condition = VALUES(hold_condition), lockbox_desc = VALUES(lockbox_desc),
         paused = VALUES(paused), closed = VALUES(closed), last_tally_at = VALUES(last_tally_at), last_result = VALUES(last_result)`,
      [h.orgId, h.condition, h.lockboxDesc, h.paused ? 1 : 0, h.closed === null || h.closed === undefined ? null : (h.closed ? 1 : 0), h.lastTallyAt, h.lastResult ? String(h.lastResult).slice(0, 255) : null]
    );
    return;
  }
  await deps().db.query(
    `INSERT INTO hold_upkeep (org_id, hold_condition, lockbox_desc, paused, last_tally_at, last_result)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE hold_condition = VALUES(hold_condition), lockbox_desc = VALUES(lockbox_desc),
       paused = VALUES(paused), last_tally_at = VALUES(last_tally_at), last_result = VALUES(last_result)`,
    [h.orgId, h.condition, h.lockboxDesc, h.paused ? 1 : 0, h.lastTallyAt, h.lastResult ? String(h.lastResult).slice(0, 255) : null]
  );
}

async function logHold(orgId, before, after, detail) {
  if (!_stored) return;
  try {
    await deps().db.query('INSERT INTO hold_upkeep_log (org_id, condition_before, condition_after, detail) VALUES (?, ?, ?, ?)',
      [orgId, before, after, String(detail || '').slice(0, 500)]);
  } catch (err) { deps().logger.error('[hold-repairs] could not log:', err.message); }
}

function dues() {
  const c = config();
  const lines = c.upkeep.items.map((i) => ({ ...i }));
  if (c.upkeep.gold > 0) lines.unshift({ desc: GOLD_DESC, name: 'Gold', count: c.upkeep.gold });
  return lines;
}

function nextTallyAt(h) {
  return (h.lastTallyAt ? new Date(h.lastTallyAt).getTime() : deps().now()) + config().tallyEveryDays * DAY_MS;
}

/** What the lockbox holds against each line of the upkeep. */
function lockboxReport(h) {
  const id = h.lockboxDesc ? idOf(h.lockboxDesc) : null;
  const inv = id ? inventoryOf(id) : null;
  return dues().map((l) => ({ ...l, have: inv ? countOf(inv, idOf(l.desc)) : 0 }));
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

/**
 * The weekly tally of one hold: takes the upkeep from its lockbox, moves the
 * condition, and breaks repaired sites of the tiers it fell below.
 */
async function tally(orgId, { force = false } = {}) {
  const c = config();
  const h = holdOf(orgId);
  const now = deps().now();
  if (!force && (h.paused || isClosed(orgId) || now < nextTallyAt(h))) return null;
  const before = h.condition;
  const lockId = h.lockboxDesc ? idOf(h.lockboxDesc) : null;
  const inv = lockId ? inventoryOf(lockId) : null;
  const lines = dues();
  let fraction = 1;
  const paid = [];
  if (lines.length) {
    let sum = 0;
    for (const l of lines) {
      const baseId = idOf(l.desc);
      const taken = inv && baseId ? takeFrom(inv, baseId, l.count) : 0;
      sum += Math.min(1, taken / l.count);
      paid.push(`${l.name} ${taken}/${l.count}`);
    }
    fraction = sum / lines.length;
    if (inv && lockId) {
      try { deps().mp().set(lockId, 'inventory', inv); } catch (err) { deps().logger.error('[hold-repairs] lockbox write failed:', err.message); }
    }
  }
  let delta = fraction >= 1 ? c.conditionPaid : -Math.round(c.conditionUnpaid * (1 - fraction));
  const noJarl = topSeatEmpty(orgId);
  if (noJarl) delta -= c.conditionNoJarl;
  delta = Math.max(-c.maxDropPerTally, delta);
  h.condition = clamp(h.condition + delta);
  h.lastTallyAt = new Date(now);

  const broken = breakSites(orgId, h.condition);
  const settled = settleSites(orgId);
  h.lastResult = `${Math.round(fraction * 100)}% paid${noJarl ? ', no Jarl seated' : ''}${lockId ? '' : ', no lockbox'}`
    + `: condition ${before} -> ${h.condition}${broken.length ? `, ${broken.length} site(s) fell into disrepair` : ''}`;
  await saveHold(h);
  for (const s of broken.concat(settled)) await saveSite(s);
  await logHold(orgId, before, h.condition, `${h.lastResult} [${paid.join(', ')}]`);
  if (broken.length || settled.length) broadcast();
  for (const a of onlineLeaders(orgId)) say(a, `[${holdName(orgId)}] Upkeep tallied: ${h.lastResult}.`);
  deps().logger.log(`[hold-repairs] ${orgId}: ${h.lastResult}`);
  return { before, after: h.condition, fraction, broken: broken.map((s) => s.desc) };
}

/** Sites of the tiers whose threshold the condition is at or above count as in repair. */
function settleSites(orgId) {
  const c = config();
  const h = holdOf(orgId);
  const out = [];
  for (const s of _sites.values()) {
    if (s.orgId !== orgId || s.repaired) continue;
    if (h.condition >= c.thresholds[s.tier]) {
      s.repaired = true;
      s.labour = 0;
      s.materials = {};
      out.push(s);
    }
  }
  return out;
}

/** Repaired sites of the tiers whose threshold the condition is below, cosmetic tiers first. */
function breakSites(orgId, condition) {
  const c = config();
  const out = [];
  const tiers = [1, 2, 3].filter((t) => condition < c.thresholds[t]);
  for (const t of tiers) {
    for (const s of _sites.values()) {
      if (out.length >= c.maxSitesBrokenPerTally) return out;
      if (s.orgId === orgId && s.tier === t && s.repaired) {
        s.repaired = false;
        s.labour = 0;
        s.materials = {};
        out.push(s);
      }
    }
  }
  return out;
}

async function tallyDue() {
  for (const org of holdOrgs()) {
    const h = holdOf(org.id);
    if (h.fresh) await saveHold(h).catch(() => {});
    try { await tally(org.id); } catch (err) { deps().logger.error(`[hold-repairs] tally of ${org.id} failed:`, err.message); }
    warnIfShort(org.id);
  }
}

/** Leaders online hear about it once per period when the tally is near and the lockbox is short. */
function warnIfShort(orgId) {
  const h = holdOf(orgId);
  if (h.paused || isClosed(orgId)) return;
  const due = nextTallyAt(h);
  const left = due - deps().now();
  if (left > config().warnHoursBefore * 3600 * 1000) return;
  if (_warned.get(orgId) === due) return;
  const short = lockboxReport(h).filter((l) => l.have < l.count);
  if (!short.length && h.lockboxDesc) return;
  const leaders = onlineLeaders(orgId);
  if (!leaders.length) return;
  _warned.set(orgId, due);
  const hours = Math.max(1, Math.round(left / 3600000));
  const what = h.lockboxDesc ? short.map((l) => `${l.name} ${l.have}/${l.count}`).join(', ') : 'no lockbox is set';
  for (const a of leaders) say(a, `[${holdName(orgId)}] The upkeep is due in ${hours}h and the lockbox is short: ${what}. Unpaid upkeep lets the hold fall into disrepair.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Repair sites
// ─────────────────────────────────────────────────────────────────────────────

function requirementOf(site) {
  const c = config().repair;
  return {
    labour: c.labourPerTier * site.tier,
    materials: c.materialsPerTier.map((m) => ({ ...m, count: m.count * site.tier }))
  };
}

async function saveSite(s) {
  if (!_stored) return;
  await deps().db.query(
    `INSERT INTO repair_sites (site_desc, org_id, tier, name, repaired, labour, materials)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE org_id = VALUES(org_id), tier = VALUES(tier), name = VALUES(name),
       repaired = VALUES(repaired), labour = VALUES(labour), materials = VALUES(materials)`,
    [s.desc, s.orgId, s.tier, s.name, s.repaired ? 1 : 0, s.labour, JSON.stringify(s.materials || {})]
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

/** One press of E on a work point: hand over materials, else work, else say what is missing. */
async function work(actorId, site) {
  const req = requirementOf(site);
  const name = siteLabel(site);
  if (isClosed(site.orgId)) return say(actorId, `${holdName(site.orgId)} is closed for now.`);
  if (site.repaired) return say(actorId, `${name} is in good repair.`);
  const missing = req.materials.map((m) => ({ ...m, left: m.count - (site.materials[m.desc] || 0) })).filter((m) => m.left > 0);
  if (missing.length) {
    const inv = inventoryOf(actorId);
    const handed = [];
    for (const m of missing) {
      const baseId = idOf(m.desc);
      const n = inv && baseId ? takeFrom(inv, baseId, m.left) : 0;
      if (n > 0) {
        site.materials[m.desc] = (site.materials[m.desc] || 0) + n;
        m.left -= n;
        handed.push(`${n} ${m.name}`);
      }
    }
    if (handed.length) {
      try { deps().mp().set(actorId, 'inventory', inv); } catch (err) { deps().logger.error('[hold-repairs] inventory write failed:', err.message); }
      await saveSite(site);
      const still = missing.filter((m) => m.left > 0);
      return say(actorId, `You hand over ${handed.join(', ')}. ${still.length ? `Still needed: ${still.map((m) => `${m.left} ${m.name}`).join(', ')}.` : 'All the materials are here; the work can begin.'}`);
    }
    return say(actorId, `${name} needs materials before work can begin: ${missing.map((m) => `${m.left} ${m.name}`).join(', ')}.`);
  }
  const now = deps().now();
  const wait = config().repair.workCooldownSeconds * 1000 - (now - (_lastWork.get(actorId) || 0));
  if (wait > 0) return say(actorId, `You are still catching your breath (${Math.ceil(wait / 1000)}s).`);
  _lastWork.set(actorId, now);
  site.labour += 1;
  if (site.labour < req.labour) {
    await saveSite(site);
    return say(actorId, `You work on ${name} (${site.labour}/${req.labour}).`);
  }
  site.repaired = true;
  site.labour = 0;
  site.materials = {};
  await saveSite(site);
  if (site.orgId) {
    const h = holdOf(site.orgId);
    const before = h.condition;
    h.condition = clamp(h.condition + config().conditionPerRepair);
    await saveHold(h);
    await logHold(site.orgId, before, h.condition, `${name} repaired`);
  }
  broadcast();
  deps().logger.log(`[hold-repairs] ${site.desc} repaired`);
  return say(actorId, `${name} is repaired. Well done.`);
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
  await logHold(orgId, h.condition, h.condition, `lockbox set to ${desc}`);
  return { ok: true, message: `[${holdName(orgId)}] This chest is now the hold's upkeep lockbox. Lock it to the Jarl and Steward with the parceling tool.` };
}

function startLockboxPick(actorId, orgId) {
  if (!holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: `Unknown hold "${String(orgId).slice(0, 32)}".` };
  _lockboxPick.set(actorId, orgId);
  return { ok: true, message: `Press E on the chest that will be ${holdName(orgId)}'s upkeep lockbox.` };
}

function holdSummary(orgId) {
  const h = holdOf(orgId);
  const due = nextTallyAt(h);
  return {
    orgId,
    name: holdName(orgId),
    condition: h.condition,
    paused: h.paused,
    closed: isClosed(orgId),
    lockbox: h.lockboxDesc,
    noJarl: topSeatEmpty(orgId),
    nextTallyAt: due,
    lastResult: h.lastResult,
    dues: lockboxReport(h),
    sites: [..._sites.values()].filter((s) => s.orgId === orgId).length,
    repaired: [..._sites.values()].filter((s) => s.orgId === orgId && s.repaired).length
  };
}

function siteSummary(s) {
  const req = requirementOf(s);
  const api = deps().mp();
  let pos = null;
  try { const loc = api.get(s.id, 'locationalData'); pos = loc && loc.pos ? loc.pos.map((v) => Math.round(v)) : null; } catch { pos = null; }
  return {
    id: s.id,
    desc: s.desc,
    name: siteLabel(s),
    orgId: s.orgId,
    tier: s.tier,
    repaired: s.repaired,
    markers: s.markers.length,
    labour: s.labour,
    labourNeeded: req.labour,
    materials: req.materials.map((m) => ({ name: m.name, have: Math.min(m.count, s.materials[m.desc] || 0), need: m.count })),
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

async function setCondition(orgId, value) {
  if (!holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: 'Unknown hold.' };
  const h = holdOf(orgId);
  const before = h.condition;
  h.condition = clamp(Number(value));
  await saveHold(h);
  await logHold(orgId, before, h.condition, 'set by staff');
  const changed = (h.condition < before ? breakSites(orgId, h.condition) : []).concat(settleSites(orgId));
  for (const s of changed) await saveSite(s).catch(() => {});
  if (changed.length) broadcast();
  return { ok: true, message: `${holdName(orgId)} condition ${before} -> ${h.condition}.` };
}

async function setPaused(orgId, paused) {
  if (!holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: 'Unknown hold.' };
  const h = holdOf(orgId);
  h.paused = Boolean(paused);
  if (!h.paused) h.lastTallyAt = new Date(deps().now()); // a paused week is not owed afterwards
  await saveHold(h);
  await logHold(orgId, h.condition, h.condition, h.paused ? 'upkeep paused by staff' : 'upkeep resumed by staff');
  return { ok: true, message: `${holdName(orgId)} upkeep ${h.paused ? 'paused' : 'resumed'}.` };
}

async function setClosed(orgId, closed) {
  if (!holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: 'Unknown hold.' };
  const h = holdOf(orgId);
  const was = isClosed(orgId);
  h.closed = Boolean(closed);
  if (was && !h.closed) h.lastTallyAt = new Date(deps().now()); // closed weeks are not owed afterwards
  await saveHold(h);
  await logHold(orgId, h.condition, h.condition, h.closed ? 'closed by staff' : 'opened by staff');
  if (was !== h.closed) broadcast();
  return { ok: true, message: `${holdName(orgId)} is ${h.closed ? 'closed: its repair sites and upkeep are off' : 'open'}.${_closedColumn ? '' : ' Not saved: run migration v58.'}` };
}

async function tallyNow(orgId) {
  if (!holdOrgs().some((o) => o.id === orgId)) return { ok: false, message: 'Unknown hold.' };
  const r = await tally(orgId, { force: true });
  return { ok: true, message: `${holdName(orgId)}: ${holdOf(orgId).lastResult}.`, broken: r ? r.broken.length : 0 };
}

async function updateSite(siteId, changes) {
  const s = _sites.get(Number(siteId) >>> 0);
  if (!s) return { ok: false, message: 'Unknown repair site.' };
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
  let switched = false;
  if ('repaired' in changes && Boolean(changes.repaired) !== s.repaired) {
    s.repaired = Boolean(changes.repaired);
    s.labour = 0;
    s.materials = {};
    switched = true;
  }
  await saveSite(s);
  if (switched) broadcast();
  return { ok: true, message: `${siteLabel(s)} updated.` };
}

function siteLocation(siteId) {
  const api = deps().mp();
  try { return api.get(Number(siteId) >>> 0, 'locationalData') || null; } catch { return null; }
}

// /upkeep: a hold's condition for anyone; leaders also see the lockbox and can pick it.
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
    const days = Math.max(0, Math.ceil((s.nextTallyAt - deps().now()) / DAY_MS));
    if (s.closed) { say(actorId, `${s.name} is closed for now.`); continue; }
    let line = `${s.name}: condition ${s.condition}/100, ${s.repaired}/${s.sites} sites in repair${s.noJarl ? ', no Jarl seated' : ''}${s.paused ? ', upkeep paused' : ''}.`;
    if (deps().isStaff(actorId) || mine.includes(id)) {
      line += ` Upkeep in ${days} day(s): ${s.lockbox ? s.dues.map((l) => `${l.name} ${l.have}/${l.count}`).join(', ') : 'no lockbox set (/upkeep lockbox)'}.`;
    }
    say(actorId, line);
  }
}

function commandDefs() {
  const wrap = (fn) => (actorId, args) => Promise.resolve(fn(actorId, args)).catch((err) => {
    deps().logger.error('[hold-repairs] command failed:', err.message);
    say(actorId, 'Could not complete that. Check the server log.');
  });
  return [
    { name: '/upkeep', handler: wrap(handleUpkeepCommand), description: 'A hold\'s condition and upkeep (leaders: set the lockbox)', usage: '/upkeep [hold] | /upkeep lockbox' }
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
      holds = await db.query('SELECT org_id, hold_condition, lockbox_desc, paused, closed, last_tally_at, last_result FROM hold_upkeep');
    } catch (err) {
      holds = await db.query('SELECT org_id, hold_condition, lockbox_desc, paused, last_tally_at, last_result FROM hold_upkeep');
      _closedColumn = false;
      deps().logger.error('[hold-repairs] hold_upkeep has no closed column (run migration v58): closed holds follow data/hold-upkeep.json.');
    }
    for (const r of holds || []) {
      _holds.set(String(r.org_id), {
        orgId: String(r.org_id), condition: clamp(Number(r.hold_condition)), lockboxDesc: r.lockbox_desc || null,
        paused: Boolean(r.paused), closed: r.closed === null || r.closed === undefined ? null : Boolean(r.closed), lastTallyAt: r.last_tally_at ? new Date(r.last_tally_at) : new Date(deps().now()), lastResult: r.last_result || null, fresh: false
      });
    }
    return await db.query('SELECT site_desc, org_id, tier, name, repaired, labour, materials FROM repair_sites');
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
    let materials = {};
    try { materials = row && row.materials ? JSON.parse(row.materials) || {} : {}; } catch { materials = {}; }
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
      repaired: row ? Boolean(row.repaired) : false,
      labour: row ? Number(row.labour) || 0 : 0,
      materials
    };
    _sites.set(site.id, site);
    if (!row || (!row.org_id && site.orgId) || (!row.name && site.name)) await saveSite(site).catch(() => {});
  }
  d.logger.log(`[hold-repairs] ${bases.size ? '' : 'no OBRepairSite activator in the plugins; '}${_sites.size} repair site(s) found.`);
  const settled = [];
  for (const orgId of new Set([..._sites.values()].map((s) => s.orgId).filter(Boolean))) settled.push(...settleSites(orgId));
  for (const s of settled) await saveSite(s).catch(() => {});
  d.logger.log(`[hold-repairs] repairs take ${config().repair.materialsPerTier.map((m) => `${m.count} ${m.name}`).join(', ')} per tier; ${_alwaysOff.length} fire/smoke reference(s) kept off.`);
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
    .catch((err) => d.logger.error('[hold-repairs] could not read the repair sites from the plugins:', err.message));
  if (_sweep) clearInterval(_sweep);
  _sweep = setInterval(() => { try { sweepLogins(); } catch (err) { d.logger.error('[hold-repairs] login sweep failed:', err.message); } }, LOGIN_SWEEP_MS);
  if (_sweep.unref) _sweep.unref();
  if (_tallyTimer) clearInterval(_tallyTimer);
  _tallyTimer = setInterval(() => { tallyDue().catch((err) => d.logger.error('[hold-repairs] tally failed:', err.message)); }, TALLY_CHECK_MS);
  if (_tallyTimer.unref) _tallyTimer.unref();
  d.logger.log('[hold-repairs] repair sites and hold upkeep ready.');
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
  _lastWork.clear();
  _alwaysOn = [];
  _alwaysOff = [];
  _busy.clear();
  _warned.clear();
  _seq = 0;
  _ready = false;
  _stored = true;
  _closedColumn = true;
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
  warnIfShort,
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
  handleUpkeepCommand,
  commandDefs,
  _sites,
  _holds,
  _resetForTest
};
