/**
 * holdstone-service.js
 *
 * Holdstones, organizations with rank ladders, parcels and door/container
 * locks (migration-v33-holdstones-parcels.sql, migration-v41-stone-organizations.sql,
 * docs/gameplay/HOLDSTONES_AND_PARCELS.md).
 *
 * - Organization: a hold (Whiterun), a town (Riverwood), a faction (Imperial
 *   Legion, High Hrothgar), a thanedom or a council. Each has an ordered rank
 *   ladder and members; a character can belong to several. An organization
 *   can answer to a parent (Riverwood → Whiterun): the parent's leaders also
 *   lead it.
 * - Stone: each organization has its OWN activator in Oathbound_Holdstone.esp
 *   ("Whiterun Holdstone", "High Hrothgar Holdstone"...), listed in
 *   data/holdstones.json. Staff place it in the Creation Kit; any reference of
 *   that activator is the organization's stone. Nothing is bound in game.
 *   Pressing E on it opens the organization's menu.
 * - Parcel: a set of doors and containers controlled by an organization, with
 *   an owner and a minimum rank. Locked parcel objects open only for the
 *   owner, members of that organization at or above the minimum rank, and
 *   staff. Everyone else reads "It's locked." and the activation is blocked
 *   (`core/activation-events.js`).
 * - Parceling tool: a leader/staff picks a parcel at the stone, then presses E
 *   on doors and containers to get "Add to parcel" / "Remove from parcel" —
 *   no commands needed. Staff commands remain as a fallback.
 *
 * All permission decisions live in `core/parcel-locks.js` (pure, tested).
 * This file loads the index, writes changes, and wires the game hooks.
 *
 * Load doors: a load door is two references (one per cell). When a door is
 * added, the service tries to read the other side from the reference's XTEL
 * record field. Both sides share one lock and key and lock together, so a
 * locked door holds from inside too (a cell keeps its prisoner). A leader can
 * still make one side an exit with "Lock this side" / "Make this side an exit". Reading
 * XTEL from `mp.lookupEspmRecordById` is unverified in game — if it returns
 * nothing, staff simply add the inside door by hand with the tool.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const database = require('./database');
const parcelLocks = require('./core/parcel-locks');
const activationEvents = require('./core/activation-events');
const interactionRegistry = require('./core/interaction-registry');
const { parseFormId } = require('./core/interaction-targets');
const espm = require('./core/espm');
const rankKits = require('./core/rank-kits');
const rankCrafts = require('./core/rank-crafts');
const stoneRefs = require('./core/stone-refs');
const buildingCells = require('./core/building-cells');

const MODULE_ID = 'holdstones';
const ACTIVATION_SUBSCRIBER = 'holdstones';
const LOCKED_MESSAGE = "It's locked.";
const LOCKED_UNLOCK_MESSAGE = "It's locked. Press G to unlock it.";
/** About 5 m: stand at the door or chest you are assigning. */
const PARCEL_TOOL_RANGE = 350;
const STONE_RANGE = 350;
const NAME_MAX = 64;
const RANK_KEY_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
// Plugin names can have spaces and apostrophes ("ClefJ's Morthal.esp").
const FORM_DESC_PATTERN = /^[0-9a-f]{1,8}:[^:\s][^:]*\.(esm|esp|esl)$/i;
const STONES_FILE = path.join(__dirname, 'data', 'holdstones.json');
const KIND_LABELS = Object.freeze({ hold: 'Hold', town: 'Town', faction: 'Faction', thanedom: 'Thanedom', council: 'Council', clan: 'Clan' });

const KEY_FIRST = 0x900;
const KEY_COUNT = 0x1000 - KEY_FIRST;
const SEAL_LOCAL = 0x8f0;
const LOCK_ITEM_DESC = '3012:HearthFires.esm';
const KEY_NAME_MAX = 40;
const KEY_MENU_MS = 30000;

let _index = parcelLocks.EMPTY_INDEX;
/** actorId → { targetId, at } while the K menu of a door/container is open */
const _keyMenus = new Map();
/** actorId → { parcelId } */
const _tools = new Map();
/** actorId -> fallback timer: the menu was sent, the page has not said it is shown yet */
const _awaitingShown = new Map();
/** A game UI from an older launcher never sends 'holdstone:shown'; it gets the mouse after this. */
const SHOWN_TIMEOUT_MS = 2500;
let _deps = null;

// ─────────────────────────────────────────────────────────────────────────────
// Dependencies
// ─────────────────────────────────────────────────────────────────────────────

function _mp() {
  return typeof mp === 'undefined' ? null : mp;
}

function _defaultDeps() {
  const commands = require('./commands');
  return {
    db: database,
    commands,
    isStaff: (actorId) => {
      try { return Boolean(require('./admin-service').getRole(actorId)); } catch { return false; }
    },
    sendModal: () => {},
    // The stone menu needs the mouse: browserFocused gives the in-game browser
    // the cursor (F2/F8 do the same). Without it the menu showed with no
    // cursor until Enter opened the chat.
    setBrowserFocus: (actorId, focused) => {
      const api = _mp();
      if (!api || !actorId) return;
      try {
        if (focused) api.set(actorId, 'browserVisible', true);
        api.set(actorId, 'browserFocused', Boolean(focused));
      } catch { /* the player left */ }
    },
    openInteractionMenu: () => {},
    setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); if (h.unref) h.unref(); return h; },
    clearTimeout: (h) => clearTimeout(h),
    stoneList: () => JSON.parse(fs.readFileSync(STONES_FILE, 'utf8')),
    removeItem: (actorId, characterId, baseId, count, reason) =>
      require('./inventory-service').removeItem(actorId, characterId, baseId, count, reason, MODULE_ID),
    giveItem: (actorId, characterId, baseId, count, reason) =>
      require('./inventory-service').giveItem(actorId, characterId, baseId, count, reason, MODULE_ID),
    hasDbItem: (characterId, baseId) => require('./inventory-service').hasItem(characterId, baseId, 1),
    // A rank change changes perks and what may be made.
    onRankChanged: (characterId, actorId) => {
      try { require('./skills-service').refresh(characterId); } catch { /* skills off */ }
      try { require('./skaal-magic-service').onRankChanged(characterId); } catch { /* skaal magic off */ }
      try { if (actorId) require('./item-rules-service').recheck(actorId); } catch { /* item rules off */ }
    },
    onCraftsChanged: () => require('./item-rules-service').recheckAll(),
    logger: console
  };
}

function configure(overrides = {}) {
  _deps = { ...(_deps || _defaultDeps()), ...overrides };
  return _deps;
}

function deps() {
  return _deps || configure();
}

function getIndex() {
  return _index;
}

function _setIndexForTest(index) {
  _index = index;
}

// ─────────────────────────────────────────────────────────────────────────────
// FormDesc helpers (objects are never keyed on numeric FormIDs in the DB)
// ─────────────────────────────────────────────────────────────────────────────

function descOf(formId) {
  const api = _mp();
  if (!api || typeof api.getDescFromId !== 'function') return null;
  try {
    const desc = api.getDescFromId(formId);
    return typeof desc === 'string' && desc.includes(':') ? desc : null;
  } catch {
    return null;
  }
}

function idOfDesc(desc) {
  const api = _mp();
  if (!api || typeof api.getIdFromDesc !== 'function') return null;
  return api.getIdFromDesc(desc);
}

function normalizeDesc(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/^0x/i, '');
  if (!FORM_DESC_PATTERN.test(clean)) return null;
  const [hex, plugin] = clean.split(':');
  return `${hex.toLowerCase().replace(/^0+(?=.)/, '')}:${plugin}`;
}

/** Base record (activator, door...) of a placed reference, as a normalized FormDesc. */
function baseDescOf(formId) {
  const api = _mp();
  if (!api || typeof api.get !== 'function') return null;
  try {
    return normalizeDesc(api.get(formId, 'baseDesc'));
  } catch {
    return null;
  }
}

let _stonePluginLower = null;
/** Lowercase name of the stone plugin (from holdstones.json), cached. */
function STONE_PLUGIN_LOWER() {
  if (_stonePluginLower === null) {
    try { _stonePluginLower = String(deps().stoneList().plugin || '').toLowerCase(); } catch { _stonePluginLower = ''; }
  }
  return _stonePluginLower;
}

/** Id of the organization whose stone this placed reference is, or null. */
function orgOfStoneRef(formId) {
  const bound = _boundStones.get(Number(formId) >>> 0);
  if (bound && _index && _index.orgs.has(bound)) return bound;
  return parcelLocks.orgOfStone(_index, baseDescOf(formId));
}

/**
 * Stones placed from the staff panel → their organization. An organization
 * created in the panel has no activator of its own, so its stones are the
 * generic Holdstone (800) every client already has, tied to it here.
 */
const _boundStones = new Map();

function bindStone(formId, orgId) {
  const id = Number(formId) >>> 0;
  if (orgId) _boundStones.set(id, String(orgId));
  else _boundStones.delete(id);
}

/** Stones of organizations made in the panel, per type (GENERIC in tools/holdstone/build-plugin.js). */
const GENERIC_STONES = Object.freeze({ home: '800', faction: '8e0', clan: '8e1' });

/** FormDesc of the stone for this kind of organization, or null with no stone plugin. */
function genericStoneDesc(kind = 'hold') {
  const plugin = _stonePlugin();
  return plugin ? `${GENERIC_STONES[parcelLocks.pledgeOf(kind)]}:${plugin}` : null;
}

function _isGenericStone(base) {
  return parcelLocks.ORG_KINDS.some((kind) => String(genericStoneDesc(kind)).toLowerCase() === String(base).toLowerCase());
}

/** The stone an organization is placed with: its own, or the one of its kind. */
function stoneDescOf(org) {
  return org ? org.baseId || genericStoneDesc(org.kind) : null;
}

function _stonePlugin() {
  try { return String(deps().stoneList().plugin || ''); } catch { return ''; }
}

function keyDesc(keyIndex) {
  if (!Number.isInteger(keyIndex) || keyIndex < 0 || keyIndex >= KEY_COUNT) return null;
  const plugin = _stonePlugin();
  return plugin ? `${(KEY_FIRST + keyIndex).toString(16)}:${plugin}` : null;
}

function _inventory(formId) {
  const api = _mp();
  if (!api || typeof api.get !== 'function') return null;
  try {
    const inv = api.get(formId, 'inventory');
    return inv && Array.isArray(inv.entries) ? inv : { entries: [] };
  } catch {
    return null;
  }
}

function _setInventory(formId, inv) {
  _mp().set(formId, 'inventory', inv);
}

function carries(actorId, baseId) {
  const inv = baseId ? _inventory(actorId) : null;
  return Boolean(inv && inv.entries.some((e) => (e.baseId >>> 0) === (baseId >>> 0) && e.count > 0));
}

/** Base id of the lock a Metal Worker forges for this tier (1 Apprentice to 4 Master), or null. */
function tierLockId(tier) {
  const t = parcelLocks.LOCK_TIERS[tier];
  try { return (t && t.item && idOfDesc(t.item)) || null; } catch { return null; }
}

function lockItemId() {
  try { return idOfDesc(LOCK_ITEM_DESC) || null; } catch { return null; }
}

/** Parcel containers keep a hidden non-playable seal so SkyMP never sees them empty and never reloots them. */
function ensureSeal(formId) {
  let sealId = null;
  try { sealId = idOfDesc(`${SEAL_LOCAL.toString(16)}:${_stonePlugin()}`); } catch { sealId = null; }
  const inv = sealId ? _inventory(formId) : null;
  if (!inv || inv.entries.some((e) => (e.baseId >>> 0) === (sealId >>> 0) && e.count > 0)) return false;
  try {
    _setInventory(formId, { ...inv, entries: [...inv.entries, { baseId: sealId, count: 1 }] });
    return true;
  } catch (err) {
    deps().logger.error(`[holdstones] could not seal container ${formId.toString(16)}:`, err.message);
    return false;
  }
}

/** A parcel's container that is somebody's: its parcel is held, or it was sealed before. */
function isHeldContainer(formId) {
  const object = _index.objectsById.get(Number(formId) >>> 0);
  if (!object || object.kind !== 'container') return false;
  const parcel = _index.parcels.get(object.parcelId);
  if (parcel && parcel.keyholders.size) return true;
  try { return carries(object.formId, idOfDesc(`${SEAL_LOCAL.toString(16)}:${_stonePlugin()}`)); } catch { return false; }
}

/** The containers of a vacant building keep their usual contents until someone holds it. */
function _sealHeld(object) {
  const parcel = _index.parcels.get(object.parcelId);
  if (parcel && parcel.keyholders.size && object.formId) ensureSeal(object.formId);
}

function giveKey(actorId, keyFormId, name) {
  const inv = _inventory(actorId);
  if (!inv) return false;
  try {
    _setInventory(actorId, { ...inv, entries: [...inv.entries, { baseId: keyFormId, count: 1, name }] });
    return true;
  } catch (err) {
    deps().logger.error('[holdstones] could not give key:', err.message);
    return false;
  }
}

async function takeLockItem(actorId, characterId, id = lockItemId(), reason = 'parcel_lock') {
  if (!id || !carries(actorId, id)) return false;
  if (characterId && await deps().hasDbItem(characterId, id >>> 0)) {
    return deps().removeItem(actorId, characterId, id >>> 0, 1, reason);
  }
  const inv = _inventory(actorId);
  const entry = inv && inv.entries.find((e) => (e.baseId >>> 0) === (id >>> 0) && e.count > 0);
  if (!entry) return false;
  const entries = inv.entries.map((e) => (e === entry ? { ...e, count: e.count - 1 } : e)).filter((e) => e.count > 0);
  _setInventory(actorId, { ...inv, entries });
  return true;
}

function _cleanKeyName(name) {
  const clean = String(name || '').replace(/[\u0000-\u001f<>]/g, '').trim();
  return clean.length >= 1 && clean.length <= KEY_NAME_MAX ? clean : null;
}

/** 'door' | 'container' | null, from the base record type (DOOR / CONT). */
function detectKind(formId) {
  const api = _mp();
  if (!api || typeof api.get !== 'function') return null;
  try {
    const baseDesc = api.get(formId, 'baseDesc');
    const baseId = typeof baseDesc === 'string' ? api.getIdFromDesc(baseDesc) : null;
    const type = baseId ? espm.lookup(baseId).type : null;
    if (type === 'DOOR') return 'door';
    if (type === 'CONT') return 'container';
  } catch {
    // fall through
  }
  return null;
}

function _bytes(data) {
  if (!data) return null;
  if (Array.isArray(data) || data instanceof Uint8Array) return data;
  if (typeof data === 'string') {
    try { return Buffer.from(data, 'base64'); } catch { return null; }
  }
  if (typeof data === 'object' && Array.isArray(data.data)) return data.data;
  return null;
}

/**
 * Other side of a load door, from the reference's XTEL field (first 4 bytes =
 * destination door, plugin-local). Best effort: null when anything is unknown.
 * @returns {string|null} FormDesc
 */
function findTeleportPartner(formId) {
  const api = _mp();
  if (!api || typeof api.lookupEspmRecordById !== 'function') return null;
  try {
    const r = api.lookupEspmRecordById(formId);
    const fields = r && r.record && Array.isArray(r.record.fields) ? r.record.fields : [];
    const xtel = fields.find((f) => f && f.type === 'XTEL');
    const bytes = xtel ? _bytes(xtel.data) : null;
    if (!bytes || bytes.length < 4) return null;
    let local = (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
    if (!local) return null;
    if (typeof r.toGlobalRecordId === 'function') local = r.toGlobalRecordId(local);
    const desc = descOf(local);
    return desc && desc !== descOf(formId) ? desc : null;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Stone list (data/holdstones.json) → organizations
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The stones the plugin defines, with each one's activator FormDesc.
 * Malformed entries are skipped with a log line, never half-applied.
 * @returns {{plugin:string, stones:Array<{id:string, name:string, kind:string, hold:string|null, parent:string|null, baseId:string}>}}
 */
function stoneList() {
  const d = deps();
  const raw = d.stoneList();
  const plugin = String(raw.plugin || '');
  const stones = [];
  for (const s of raw.stones || []) {
    const baseId = normalizeDesc(`${s.formId}:${plugin}`);
    if (!s || !RANK_KEY_PATTERN.test(String(s.id)) || !parcelLocks.ORG_KINDS.includes(s.kind) || !baseId) {
      d.logger.error(`[holdstones] skipping bad entry in holdstones.json: ${JSON.stringify(s)}`);
      continue;
    }
    const parent = s.parent && s.parent !== s.id ? String(s.parent) : null;
    const rankNames = {};
    if (s.rankNames && typeof s.rankNames === 'object') {
      for (const [key, name] of Object.entries(s.rankNames)) if (typeof name === 'string' && name.trim()) rankNames[key] = name.trim();
    }
    const ranks = customLadder(s);
    if (ranks === false) {
      d.logger.error(`[holdstones] ${s.id}: bad "ranks" list in holdstones.json; using the ${s.kind} ladder`);
    }
    stones.push({ id: s.id, name: String(s.name || s.id), kind: s.kind, hold: s.hold || null, parent, baseId, rankNames, ranks: ranks || null });
  }
  return { plugin, stones };
}

/**
 * A stone's own ladder from holdstones.json, lowest rank first:
 *   "ranks": ["Kin", "Hunter", "*Elder", "*Shaman"]
 * A leading * marks a leader rank. Entries can also be
 * {"key": "elder", "name": "Elder", "leader": true, "position": 30}.
 * Keys default to the name in snake_case, positions to 10, 20, 30...
 * @returns {Array<[string,string,number,boolean]>|null|false} null when none, false when malformed
 */
function customLadder(s) {
  if (s.ranks == null) return null;
  if (!Array.isArray(s.ranks) || !s.ranks.length) return false;
  const out = [];
  const keys = new Set();
  for (let i = 0; i < s.ranks.length; i++) {
    const r = s.ranks[i];
    let name; let leader = false; let key; let position = (i + 1) * 10;
    if (typeof r === 'string') {
      leader = r.trim().startsWith('*');
      name = r.trim().replace(/^\*\s*/, '');
    } else if (r && typeof r === 'object') {
      name = String(r.name || '').trim();
      leader = Boolean(r.leader);
      if (r.key) key = String(r.key);
      if (Number.isInteger(r.position)) position = r.position;
    } else return false;
    if (!name) return false;
    key = key || name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!RANK_KEY_PATTERN.test(key) || keys.has(key)) return false;
    keys.add(key);
    out.push([key, name, position, leader]);
  }
  return out;
}

/**
 * Creates/updates one organization per stone (name, kind, seat, activator)
 * and gives any organization without ranks the default ladder of its kind.
 * Runs on boot; editing holdstones.json + restart is how stones are added.
 */
async function syncOrganizations() {
  const { db } = deps();
  const { stones: listed } = stoneList();
  let deleted = new Set();
  try {
    deleted = new Set((await db.query('SELECT id FROM stone_orgs_deleted')).map((r) => String(r.id)));
  } catch { /* migration v81 not run: nothing was deleted */ }
  const stones = listed.filter((s) => !deleted.has(s.id));
  const holdRows = await db.query('SELECT id FROM holds');
  const holdIds = new Set(holdRows.map((r) => String(r.id)));
  for (const s of stones) {
    const seat = s.hold && holdIds.has(s.hold) ? s.hold : null;
    // Another organization holding this activator (renamed id) gives it up.
    await db.query('UPDATE stone_orgs SET base_id = NULL WHERE base_id = ? AND id <> ?', [s.baseId, s.id]);
    const values = [s.id, s.name, s.kind, seat, s.baseId];
    try {
      // A name staff gave in the panel outlives holdstones.json (migration v63).
      await db.query(
        `INSERT INTO stone_orgs (id, name, kind, hold_id, base_id) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name = IF(name_from_staff = 1, name, VALUES(name)), kind = VALUES(kind), hold_id = VALUES(hold_id), base_id = VALUES(base_id)`,
        values
      );
    } catch (err) {
      if (!/name_from_staff/i.test(err.message)) throw err;
      await db.query(
        `INSERT INTO stone_orgs (id, name, kind, hold_id, base_id) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name), kind = VALUES(kind), hold_id = VALUES(hold_id), base_id = VALUES(base_id)`,
        values
      );
    }
  }
  // Parents after every organization exists, so order in the file does not matter.
  const known = new Set((await db.query('SELECT id FROM stone_orgs')).map((r) => String(r.id)));
  for (const s of stones) {
    const parent = s.parent && known.has(s.parent) ? s.parent : null;
    if (s.parent && !parent && !deleted.has(s.parent)) deps().logger.error(`[holdstones] ${s.id}: parent "${s.parent}" is not an organization; ignored`);
    await db.query('UPDATE stone_orgs SET parent_id = ? WHERE id = ?', [parent, s.id]);
  }
  const orgs = await db.query('SELECT id, kind FROM stone_orgs');
  await upgradeLegacyLadders(orgs);
  const ranked = new Set((await db.query('SELECT DISTINCT org_id FROM stone_ranks')).map((r) => String(r.org_id)));
  const byId = new Map(stones.map((s) => [s.id, s]));
  for (const org of orgs) {
    if (ranked.has(String(org.id))) continue;
    const stone = byId.get(String(org.id)) || {};
    const names = stone.rankNames || {};
    const ladder = stone.ranks || parcelLocks.DEFAULT_LADDERS[org.kind] || parcelLocks.DEFAULT_LADDERS.faction;
    for (const [key, name, position, leader] of ladder) {
      await db.query(
        'INSERT IGNORE INTO stone_ranks (org_id, rank_key, name, position, is_leader) VALUES (?, ?, ?, ?, ?)',
        [org.id, key, names[key] || name, position, leader ? 1 : 0]
      );
    }
  }
  await upgradeLadders(stones, orgs);
  return stones.length;
}

/**
 * Brings every organization below parcelLocks.LADDER_VERSION up to its ladder
 * once: ranks it does not have are added where their position is free, and
 * ranks still under a default name get the stone's name for them (the Legion's
 * "Member" becomes "Legionnaire"). Members, parcels and ranks staff renamed
 * are left alone; a rank deleted afterwards is not added back.
 */
async function upgradeLadders(stones, orgs) {
  const { db, logger } = deps();
  let versions;
  try {
    versions = new Map((await db.query('SELECT id, ladder_version FROM stone_orgs')).map((r) => [String(r.id), Number(r.ladder_version) || 0]));
  } catch (err) {
    logger.error('[holdstones] ladders not upgraded (run migration v45):', err.message);
    return;
  }
  const byId = new Map(stones.map((s) => [s.id, s]));
  for (const org of orgs) {
    const id = String(org.id);
    if ((versions.get(id) || 0) >= parcelLocks.LADDER_VERSION) continue;
    const stone = byId.get(id) || {};
    const names = stone.rankNames || {};
    const defaults = parcelLocks.DEFAULT_LADDERS[org.kind] || parcelLocks.DEFAULT_LADDERS.faction;
    const ladder = stone.ranks || defaults;
    const defaultName = new Map(defaults.map(([key, name]) => [key, name]));
    const have = await db.query('SELECT rank_key, name, position FROM stone_ranks WHERE org_id = ?', [id]);
    const byKey = new Map(have.map((r) => [String(r.rank_key), r]));
    const used = new Set(have.map((r) => Number(r.position)));
    let added = 0;
    for (const [key, name, position, leader] of ladder) {
      const wanted = names[key] || name;
      const row = byKey.get(key);
      if (row) {
        const old = String(row.name);
        if (old !== wanted && (old === defaultName.get(key) || old === name)) {
          await db.query('UPDATE stone_ranks SET name = ? WHERE org_id = ? AND rank_key = ?', [wanted, id, key]);
        }
        continue;
      }
      if (used.has(position)) continue;
      await db.query(
        'INSERT IGNORE INTO stone_ranks (org_id, rank_key, name, position, is_leader) VALUES (?, ?, ?, ?, ?)',
        [id, key, wanted, position, leader ? 1 : 0]
      );
      used.add(position);
      added++;
    }
    await db.query('UPDATE stone_orgs SET ladder_version = ? WHERE id = ?', [parcelLocks.LADDER_VERSION, id]);
    if (added) logger.log(`[holdstones] ${id}: ${added} new rank(s) added to its ladder`);
  }
}

/**
 * An organization whose ladder is exactly an old default (any old kind: Riverwood
 * was a town) and that has no members yet gets the RP Design ladder of its kind.
 * A ladder anyone customized, or with members, is left alone.
 */
async function upgradeLegacyLadders(orgs) {
  const { db, logger } = deps();
  const legacy = Object.values(parcelLocks.LEGACY_LADDER_KEYS).map((keys) => keys.join(','));
  for (const org of orgs) {
    const id = String(org.id);
    const keys = (await db.query('SELECT rank_key FROM stone_ranks WHERE org_id = ? ORDER BY rank_key', [id])).map((r) => String(r.rank_key));
    if (!keys.length || !legacy.includes(keys.join(','))) continue;
    const wanted = (parcelLocks.DEFAULT_LADDERS[org.kind] || []).map((r) => r[0]).sort().join(',');
    if (keys.join(',') === wanted) continue;
    const people = await db.query('SELECT COUNT(*) AS n FROM stone_members WHERE org_id = ?', [id]);
    if (Number(people[0] && people[0].n) > 0) continue;
    await db.query('DELETE FROM stone_ranks WHERE org_id = ?', [id]);
    logger.log(`[holdstones] ${id}: moved to the ${org.kind} ladder of the RP Design`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Jarls
// ─────────────────────────────────────────────────────────────────────────────

/** The hold this character is Jarl of (a Steward ruling an empty seat counts), or null. */
function jarlHoldOf(characterId) {
  for (const m of parcelLocks.membershipsOf(_index, characterId)) {
    if (m.org.kind !== 'hold') continue;
    if (m.rank.key === 'jarl' || (m.rank.key === 'steward' && parcelLocks.topSeatEmpty(_index, m.org.id))) return m.org.id;
  }
  return null;
}

function titlesOf(characterId) {
  return parcelLocks.titlesOf(_index, characterId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Index loading
// ─────────────────────────────────────────────────────────────────────────────

/** Called with the new index after every reload (parcel-doors-service). */
const _reloadListeners = new Set();
function onReload(fn) {
  _reloadListeners.add(fn);
  return () => _reloadListeners.delete(fn);
}
/** parcels.sign_name exists (migration v59) */
let _signColumn = true;

/** parcel_objects.lock_tier exists (migration v72) */
let _tierColumn = true;

async function _objectRows(db) {
  if (_tierColumn) {
    try {
      return await db.query('SELECT object_id, parcel_id, kind, key_index, locked, lock_tier, locks, partner_object_id FROM parcel_objects');
    } catch (err) {
      if (!/lock_tier/i.test(err.message)) throw err;
      _tierColumn = false;
      deps().logger.error('[holdstones] parcel_objects has no lock_tier column (run migration v72): every lock is Novice.');
    }
  }
  return db.query('SELECT object_id, parcel_id, kind, key_index, locked, locks, partner_object_id FROM parcel_objects');
}

async function _parcelRows(db) {
  if (_signColumn) {
    try {
      return await db.query('SELECT id, org_id, hold_id, name, owner_character_id, sign_name FROM parcels');
    } catch (err) {
      if (!/sign_name/i.test(err.message)) throw err;
      _signColumn = false;
      deps().logger.error('[holdstones] parcels has no sign_name column (run migration v59): door signs are off.');
    }
  }
  return db.query('SELECT id, org_id, hold_id, name, owner_character_id FROM parcels');
}

/** Rooms, interior signs and door areas (migration v86); without it every parcel works as before. */
let _roomTables = true;

async function _addRoomData(db, parcels, objects) {
  try {
    const [rooms, roomGuests, places, signs] = await Promise.all([
      db.query('SELECT id, parcel_id, name FROM parcel_rooms'),
      db.query('SELECT room_id, character_id FROM parcel_room_guests ORDER BY added_at, character_id'),
      db.query('SELECT object_id, area, room_id FROM parcel_objects WHERE area IS NOT NULL OR room_id IS NOT NULL'),
      db.query('SELECT id, interior_sign_name FROM parcels WHERE interior_sign_name IS NOT NULL')
    ]);
    const placeOf = new Map(places.map((r) => [String(r.object_id), r]));
    const signOf = new Map(signs.map((r) => [Number(r.id), r.interior_sign_name]));
    _roomTables = true;
    return {
      rooms,
      roomGuests,
      objects: objects.map((o) => { const p = placeOf.get(String(o.object_id)); return p ? { ...o, area: p.area, room_id: p.room_id } : o; }),
      parcels: parcels.map((p) => (signOf.has(Number(p.id)) ? { ...p, interior_sign_name: signOf.get(Number(p.id)) } : p))
    };
  } catch (err) {
    if (!/doesn't exist|unknown column/i.test(err.message)) throw err;
    if (_roomTables) deps().logger.error('[holdstones] rooms and interior signs are off (run migration v86):', err.message);
    _roomTables = false;
    return { rooms: [], roomGuests: [], objects, parcels };
  }
}

/** 'WRLD' or 'CELL': what this reference stands in, or null. */
function _standsIn(formId) {
  const api = _mp();
  if (!formId || !api || typeof api.get !== 'function') return null;
  try {
    const desc = api.get(formId, 'worldOrCellDesc');
    return typeof desc === 'string' ? espm.lookup(api.getIdFromDesc(desc)).type || null : null;
  } catch {
    return null;
  }
}

/** FormDesc -> 'exterior' | 'interior' */
const _areas = new Map();

/** A door with a side in the open is a way in from outside; one between rooms or cells is an interior door. */
function doorArea(object) {
  if (_areas.has(object.objectId)) return _areas.get(object.objectId);
  let area = buildingCells.doorArea(object.objectId);
  if (!area && object.formId) {
    const here = _standsIn(object.formId);
    const partner = object.partnerObjectId || findTeleportPartner(object.formId);
    let there = null;
    try { there = partner ? _standsIn(idOfDesc(partner)) : null; } catch { there = null; }
    if (here === 'WRLD' || there === 'WRLD') area = 'exterior';
    else if (here === 'CELL' && (there === 'CELL' || !partner)) area = 'interior';
  }
  if (area) _areas.set(object.objectId, area);
  return area || null;
}

async function reload() {
  const { db } = deps();
  const [holds, orgs, ranks, members, parcels, objects, keyholders] = await Promise.all([
    db.query('SELECT id, name FROM holds ORDER BY id'),
    db.query('SELECT id, name, kind, hold_id, parent_id, base_id FROM stone_orgs'),
    db.query('SELECT id, org_id, rank_key, name, position, is_leader FROM stone_ranks'),
    db.query('SELECT org_id, character_id, rank_id FROM stone_members'),
    _parcelRows(db),
    _objectRows(db),
    // Oldest key first: with no owner named, the first keyholder owns the parcel.
    db.query('SELECT parcel_id, character_id FROM parcel_keyholders ORDER BY added_at, character_id')
  ]);
  const withRooms = await _addRoomData(db, parcels, objects);
  _index = parcelLocks.buildIndex({ holds, orgs, ranks, members, keyholders, ...withRooms }, idOfDesc, { keyDesc, doorArea });
  try {
    const bound = await db.query("SELECT form_id, org_id FROM stone_placements WHERE source = 'panel'");
    _boundStones.clear();
    for (const b of bound) bindStone(b.form_id, b.org_id);
  } catch { /* no stone_placements yet (migration v51) */ }
  for (const fn of _reloadListeners) {
    try { fn(_index); } catch (err) { deps().logger.error('[holdstones] reload listener failed:', err.message); }
  }
  try {
    const rows = await db.query('SELECT org_id, rank_key, perks FROM stone_rank_perks');
    rankKits.setPerkOverrides(rows.map((r) => {
      let perks = [];
      try { perks = JSON.parse(r.perks); } catch { perks = []; }
      return { orgId: String(r.org_id), rankKey: String(r.rank_key), perks: Array.isArray(perks) ? perks : [] };
    }));
  } catch (err) {
    if (!_warnedV51) { _warnedV51 = true; deps().logger.error('[holdstones] rank perks from the panel not loaded (run migration v51):', err.message); }
  }
  try {
    rankCrafts.setRows(await db.query('SELECT item_desc, org_id, rank_key FROM stone_rank_crafts'));
  } catch (err) {
    if (!_warnedV81) { _warnedV81 = true; deps().logger.error('[holdstones] what ranks may make was not loaded (run migration v81):', err.message); }
  }
  return _index;
}

let _warnedV51 = false;
let _warnedV81 = false;
let _lastStoneError = null;
/** Stone references already written to stone_placements this run. */
const _seenStones = new Set();

/** Records where a stone reference stands (at boot for plugin stones, on use for the rest). */
function _recordStone(formId, orgId) {
  if (_seenStones.has(formId)) return Promise.resolve(false);
  _seenStones.add(formId);
  const api = _mp();
  let loc = null;
  try { loc = api && api.get(formId, 'locationalData'); } catch { loc = null; }
  if (!loc || !Array.isArray(loc.pos) || typeof loc.cellOrWorldDesc !== 'string') {
    _seenStones.delete(formId);
    _lastStoneError = 'no position for the reference';
    return Promise.resolve(false);
  }
  const angle = Array.isArray(loc.rot) ? Number(loc.rot[2]) || 0 : 0;
  return deps().db.query(
    `INSERT INTO stone_placements (form_id, org_id, cell_desc, pos_x, pos_y, pos_z, angle_z, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'world')
     ON DUPLICATE KEY UPDATE org_id = VALUES(org_id), cell_desc = VALUES(cell_desc), pos_x = VALUES(pos_x), pos_y = VALUES(pos_y), pos_z = VALUES(pos_z)`,
    [formId >>> 0, orgId, loc.cellOrWorldDesc, loc.pos[0], loc.pos[1], loc.pos[2], angle]
  ).then(() => true, (err) => { _seenStones.delete(formId); _lastStoneError = err.message; return false; });
}

/**
 * A saved stone and the one in the world are the same within this many units.
 * The panel puts a stone 150 units in front of whoever places it, but the
 * world save keeps the spot they stood on: after a restart it is back there.
 */
const STONE_MOVED = 200;
/** Staff put a stone back by hand near where the lost one stood. */
const STONE_REPLACED = 1000;
/** A generic stone this close to an organization's parcel is that organization's. */
const STONE_PARCEL = 6000;
/** How close staff stand to the stone they claim or remove. */
const STONE_BESIDE = 400;

const _near = (a, b, max) => a.cell === b.cell && Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]) <= max;

/** Whether the saved stone still stands in the world. After a world wipe its form id is free, or something else has it. */
function _stoneStands(row) {
  const base = baseDescOf(row.id);
  if (!base || base.split(':')[1].toLowerCase() !== STONE_PLUGIN_LOWER()) return false;
  const loc = _mp().get(row.id, 'locationalData');
  return Boolean(loc) && Array.isArray(loc.pos) && _near(row, { cell: String(loc.cellOrWorldDesc), pos: loc.pos }, STONE_MOVED);
}

/** Whether it stands as another type of stone than its organization has now. */
function _isWrongStone(row) {
  const wanted = stoneDescOf(_index.orgs.get(row.orgId));
  return Boolean(wanted) && baseDescOf(row.id).toLowerCase() !== wanted.toLowerCase();
}

/** Puts a standing stone on its saved spot again. */
function _moveBack(row) {
  const api = _mp();
  if (_near(row, { cell: row.cell, pos: api.get(row.id, 'locationalData').pos }, 1)) return;
  api.callPapyrusFunction('method', 'ObjectReference', 'SetPosition', { type: 'form', desc: api.getDescFromId(row.id) }, row.pos);
}

/** Places a stone at an exact spot: SkyMP puts a new object only where an actor stands, so one stands there for a moment. */
function _placeStoneAt(row, stoneDesc) {
  const api = _mp();
  const helper = api.createActor(0, row.pos, row.angle, api.getIdFromDesc(row.cell)) >>> 0;
  if (!helper) throw new Error('no actor to place it with');
  try {
    const placed = api.callPapyrusFunction('method', 'ObjectReference', 'PlaceAtMe',
      { type: 'form', desc: api.getDescFromId(helper) },
      [{ type: 'espm', desc: api.getDescFromId(api.getIdFromDesc(stoneDesc)) }, 1, true, false]);
    if (!placed || !placed.desc) throw new Error('PlaceAtMe returned no reference');
    api.callPapyrusFunction('method', 'ObjectReference', 'SetAngle', { type: 'form', desc: placed.desc }, [0, 0, row.angle]);
    return api.getIdFromDesc(placed.desc) >>> 0;
  } finally {
    api.destroyActor(helper);
  }
}

/**
 * Stones placed by staff live in the world save, their list in the database.
 * After a world wipe this puts each lost stone back where it stood and saves
 * its new form id. A stone of another type than its organization uses now is
 * exchanged on the spot. Run at boot, before anyone can use a stone.
 * @returns {Promise<{restored:number, exchanged:number, dropped:number, failed:string[]}>}
 */
async function restoreLostStones() {
  const out = { restored: 0, exchanged: 0, dropped: 0, failed: [] };
  const api = _mp();
  if (!api || typeof api.createActor !== 'function' || typeof api.callPapyrusFunction !== 'function') return out;
  const { db } = deps();
  const rows = (await db.query("SELECT form_id, org_id, cell_desc, pos_x, pos_y, pos_z, angle_z FROM stone_placements WHERE source = 'panel'"))
    .map((r) => ({
      id: Number(r.form_id) >>> 0, orgId: String(r.org_id), cell: String(r.cell_desc),
      pos: [Number(r.pos_x), Number(r.pos_y), Number(r.pos_z)], angle: Number(r.angle_z) || 0
    }));
  const stands = rows.filter(_stoneStands);
  const wrong = new Set(stands.filter(_isWrongStone));
  const standing = stands.filter((row) => !wrong.has(row));
  for (const row of standing) _moveBack(row);
  const changes = []; // [old id, new id or null when staff already put one back]
  for (const row of rows) {
    if (standing.includes(row)) continue;
    // Nothing may treat whatever has the old id now as this stone.
    if (!wrong.has(row)) bindStone(row.id, null);
    if (standing.some((s) => s.orgId === row.orgId && _near(s, row, STONE_REPLACED))) { changes.push([row.id, null]); continue; }
    const org = _index.orgs.get(row.orgId);
    try {
      const stoneDesc = stoneDescOf(org);
      if (!stoneDesc) throw new Error('its organization has no stone');
      changes.push([row.id, _placeStoneAt(row, stoneDesc), row.orgId]);
    } catch (err) {
      out.failed.push(`${row.orgId} (${err.message})`);
    }
  }
  if (!changes.length) return out;
  // All at once: a new id can be the old id of another lost stone.
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const lost = [];
    for (const [oldId, newId] of changes) {
      const [found] = await conn.query('SELECT * FROM stone_placements WHERE form_id = ?', [oldId]);
      if (newId && found[0]) lost.push({ ...found[0], form_id: newId });
      await conn.query('DELETE FROM stone_placements WHERE form_id = ?', [oldId]);
    }
    for (const r of lost) {
      await conn.query(
        `INSERT INTO stone_placements (form_id, org_id, cell_desc, pos_x, pos_y, pos_z, angle_z, source, placed_by_account_id, placed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'panel', ?, ?)`,
        [r.form_id, r.org_id, r.cell_desc, r.pos_x, r.pos_y, r.pos_z, r.angle_z, r.placed_by_account_id, r.placed_at]
      );
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    // Not saved: take the new stones away again, the next boot tries once more.
    for (const [, newId] of changes) if (newId) api.set(newId, 'isDisabled', true);
    throw err;
  } finally {
    conn.release();
  }
  const exchanged = new Set([...wrong].map((row) => row.id));
  for (const [oldId] of changes) {
    if (!exchanged.has(oldId)) continue;
    bindStone(oldId, null);
    api.set(oldId, 'isDisabled', true);
  }
  for (const [oldId, newId, orgId] of changes) {
    if (newId) bindStone(newId, orgId);
    if (!newId) out.dropped++; else if (exchanged.has(oldId)) out.exchanged++; else out.restored++;
  }
  return out;
}

/** Every stone placed in game that is not removed: [{id, base, cell, pos, angle}]. */
function _stonesInWorld() {
  const api = _mp();
  if (!api || typeof api.getAllForms !== 'function') return [];
  const out = [];
  for (const raw of api.getAllForms(0xff)) {
    const id = Number(raw) >>> 0;
    const base = baseDescOf(id);
    if (!base || base.split(':')[1].toLowerCase() !== STONE_PLUGIN_LOWER()) continue;
    try {
      if (api.get(id, 'isDisabled')) continue;
      const loc = api.get(id, 'locationalData');
      out.push({ id, base: base.toLowerCase(), cell: String(loc.cellOrWorldDesc), pos: loc.pos, angle: Array.isArray(loc.rot) ? Number(loc.rot[2]) || 0 : 0 });
    } catch { /* not a placed object */ }
  }
  return out;
}

async function _listStone(stone, orgId) {
  const { db } = deps();
  await db.query('DELETE FROM stone_placements WHERE form_id = ?', [stone.id]);
  await db.query(
    `INSERT INTO stone_placements (form_id, org_id, cell_desc, pos_x, pos_y, pos_z, angle_z, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'panel')`,
    [stone.id, orgId, stone.cell, stone.pos[0], stone.pos[1], stone.pos[2], stone.angle]
  );
  bindStone(stone.id, orgId);
}

/**
 * Whose generic stone this is. Only organizations made in the panel use it: the
 * only one there is, or the one with a parcel door or container nearest to it.
 * Null when neither says so; staff then link it with /holdstone claim.
 */
function _ownerOfGenericStone(stone) {
  if (!_isGenericStone(stone.base)) return null;
  // The first one (800) stood for every kind before factions and clans had their own.
  const first = stone.base === String(genericStoneDesc()).toLowerCase();
  const orgs = new Set([..._index.orgs.values()]
    .filter((o) => !o.baseId && (first || genericStoneDesc(o.kind).toLowerCase() === stone.base)).map((o) => o.id));
  if (orgs.size === 1) return [...orgs][0];
  let best = null;
  let bestFar = STONE_PARCEL;
  for (const object of _index.objectsByDesc.values()) {
    const parcel = _index.parcels.get(object.parcelId);
    if (!object.formId || !parcel || !orgs.has(parcel.orgId)) continue;
    try {
      const loc = _mp().get(object.formId, 'locationalData');
      if (String(loc.cellOrWorldDesc) !== stone.cell) continue;
      const far = Math.hypot(loc.pos[0] - stone.pos[0], loc.pos[1] - stone.pos[1], loc.pos[2] - stone.pos[2]);
      if (far < bestFar) { best = parcel.orgId; bestFar = far; }
    } catch { /* the object is not in the world */ }
  }
  return best;
}

/**
 * Stones that stand in the world but are missing from the staff panel's list.
 * A second one beside a stone of the same kind is taken away, the rest go on
 * the list. Run at boot, after restoreLostStones.
 * @returns {Promise<{listed:number, doubles:number, unknown:string[]}>}
 */
async function listStrayStones() {
  const out = { listed: 0, doubles: 0, unknown: [] };
  const inList = new Set((await deps().db.query("SELECT form_id FROM stone_placements WHERE source = 'panel'")).map((r) => Number(r.form_id) >>> 0));
  const stones = _stonesInWorld();
  const kept = stones.filter((s) => inList.has(s.id));
  // The newest first: it is the one standing on the exact spot.
  for (const stone of stones.filter((s) => !inList.has(s.id)).sort((a, b) => b.id - a.id)) {
    if (kept.some((k) => k.base === stone.base && _near(k, stone, STONE_MOVED))) {
      _mp().set(stone.id, 'isDisabled', true);
      out.doubles++;
      continue;
    }
    kept.push(stone);
    const orgId = orgOfStoneRef(stone.id) || _ownerOfGenericStone(stone);
    if (orgId) {
      await _listStone(stone, orgId);
      out.listed++;
    } else {
      out.unknown.push(`0x${stone.id.toString(16)} at ${stone.pos.map(Math.round).join(', ')} in ${stone.cell}`);
    }
  }
  return out;
}

/** The stone a staff member stands at, or null. */
function _stoneBeside(actorId) {
  const loc = _mp().get(actorId, 'locationalData');
  if (!loc || !Array.isArray(loc.pos)) return null;
  const far = (s) => Math.hypot(s.pos[0] - loc.pos[0], s.pos[1] - loc.pos[1], s.pos[2] - loc.pos[2]);
  return _stonesInWorld().filter((s) => s.cell === String(loc.cellOrWorldDesc) && far(s) <= STONE_BESIDE).sort((a, b) => far(a) - far(b))[0] || null;
}

async function claimStone(actorId, word) {
  const wanted = String(word || '').trim().toLowerCase();
  const org = [..._index.orgs.values()].find((o) => o.id.toLowerCase() === wanted || o.name.toLowerCase() === wanted);
  if (!org) return _unknownOrg(word);
  const orgId = org.id;
  const stone = _stoneBeside(actorId);
  if (!stone) return { ok: false, message: 'No runestone placed by staff is beside you.' };
  await _listStone(stone, orgId);
  return { ok: true, message: `This runestone belongs to ${_orgName(orgId)} now and is in the F8 panel.` };
}

async function removeStoneBeside(actorId) {
  const stone = _stoneBeside(actorId);
  if (!stone) return { ok: false, message: 'No runestone placed by staff is beside you.' };
  _mp().set(stone.id, 'isDisabled', true);
  await deps().db.query('DELETE FROM stone_placements WHERE form_id = ?', [stone.id]);
  bindStone(stone.id, null);
  return { ok: true, message: 'Runestone removed.' };
}

/**
 * Stones are placed in game by staff (F8 panel). Any stone placed in the
 * Creation Kit (read from the Oathbound plugins) is switched off in the world
 * at boot and dropped from the staff panel's list.
 * @returns {Promise<{found:number, recorded:number, activators:number}>} recorded = switched off
 */
async function retirePluginStones() {
  const api = _mp();
  if (!api || typeof api.getIdFromDesc !== 'function') return { found: 0, recorded: 0, activators: 0 };
  const baseIds = new Set();
  for (const org of _index.orgs.values()) {
    if (!org.baseId) continue;
    try { const id = api.getIdFromDesc(org.baseId); if (id) baseIds.add(id >>> 0); } catch { /* not loaded */ }
  }
  const refs = await stoneRefs.findStoneRefs(api, baseIds);
  let n = 0;
  const missed = [];
  for (const ref of refs) {
    try {
      api.set(ref >>> 0, 'isDisabled', true);
      n++;
    } catch (err) {
      missed.push(`0x${ref.toString(16)} (${err.message})`);
    }
  }
  try {
    await deps().db.query("DELETE FROM stone_placements WHERE source = 'world'");
  } catch { /* no stone_placements yet (migration v51) */ }
  if (missed.length) deps().logger.error(`[holdstones] ${missed.length} stone(s) from the plugins not switched off: ${missed.slice(0, 10).join(', ')}`);
  return { found: refs.length, recorded: n, activators: baseIds.size };
}

// ─────────────────────────────────────────────────────────────────────────────
// Actors
// ─────────────────────────────────────────────────────────────────────────────

/** @returns {{actorId:number, characterId:number|null, isStaff:boolean}} */
function actorOf(actorId) {
  const d = deps();
  const ch = d.commands.getActiveCharacterData(actorId);
  return { actorId, characterId: ch ? ch.characterId : null, isStaff: Boolean(d.isStaff(actorId)) };
}

async function characterByNumber(number) {
  const text = String(number || '').trim();
  if (/^0x[0-9a-f]+$/i.test(text)) {
    const ch = deps().commands.getActiveCharacterData(parseInt(text, 16));
    if (!ch || !ch.characterId) return null;
    return { id: Number(ch.characterId), name: `${ch.firstName} ${ch.lastName}`.trim(), number: ch.charNumber != null ? Number(ch.charNumber) : null };
  }
  const n = Number(text.replace(/^#/, ''));
  if (!Number.isSafeInteger(n) || n < 1) return null;
  const rows = await deps().db.query(
    "SELECT id, first_name, last_name, char_number FROM characters WHERE char_number = ? AND status = 'approved'",
    [n]
  );
  return rows.length ? { id: Number(rows[0].id), name: `${rows[0].first_name} ${rows[0].last_name}`.trim(), number: n } : null;
}

async function characterNames(ids) {
  const unique = [...new Set(ids.filter((id) => Number.isSafeInteger(id)))];
  if (unique.length === 0) return new Map();
  const rows = await deps().db.query(
    `SELECT id, first_name, last_name, char_number FROM characters WHERE id IN (${unique.map(() => '?').join(',')})`,
    unique
  );
  return new Map(rows.map((r) => [Number(r.id), {
    name: `${r.first_name} ${r.last_name}`.trim(),
    number: r.char_number == null ? null : Number(r.char_number)
  }]));
}

function _notifyCharacter(characterId, message) {
  const d = deps();
  if (typeof d.commands.getActiveActorByCharacterId !== 'function') return;
  const actorId = d.commands.getActiveActorByCharacterId(characterId);
  if (actorId) d.commands.sendNotification(actorId, message);
}

// ─────────────────────────────────────────────────────────────────────────────
// Writes. Each returns { ok, message } and reloads the index on success.
// Authorization is checked by the caller (interactions / commands) against
// the same `actor` object, so both paths enforce the same rules.
// ─────────────────────────────────────────────────────────────────────────────

/** The organization whose stone reaches the Council (data/holdstones.json). */
const COUNCIL_STONE_ORG = 'high_hrothgar';

const ok = (message, extra = {}) => ({ ok: true, message, ...extra });
const no = (message) => ({ ok: false, message });

function _org(orgId) {
  return _index.orgs.get(String(orgId || '')) || null;
}

function _orgName(orgId) {
  const org = _org(orgId);
  return org ? org.name : String(orgId);
}

function _unknownOrg(orgId) {
  return no(`Unknown stone "${orgId || ''}". See /holdstone list.`);
}

function _validName(name) {
  return typeof name === 'string' && name.trim().length >= 2 && name.trim().length <= NAME_MAX;
}

async function addRank(orgId, key, position, isLeader, name) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  const rankKey = String(key || '').toLowerCase();
  if (!RANK_KEY_PATTERN.test(rankKey)) return no('Rank key must be lowercase letters, digits or _ (e.g. "captain").');
  if (!Number.isSafeInteger(position) || position < 1 || position > 1000) return no('Position must be 1-1000.');
  if (!_validName(name)) return no(`Rank name must be 2-${NAME_MAX} characters.`);
  if (parcelLocks.ranksOf(_index, orgId).some((r) => r.position === position && r.key !== rankKey)) {
    return no(`Position ${position} is already used in ${_orgName(orgId)}.`);
  }
  await deps().db.query(
    `INSERT INTO stone_ranks (org_id, rank_key, name, position, is_leader) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), position = VALUES(position), is_leader = VALUES(is_leader)`,
    [orgId, rankKey, name.trim(), position, isLeader ? 1 : 0]
  );
  await reload();
  return ok(`${_orgName(orgId)}: rank ${name.trim()} (${rankKey}) at position ${position}${isLeader ? ', leader' : ''}.`);
}

/** Staff: adds the High King of Skyrim rank to a stone, above its Jarl. */
async function addHighKingRank(orgId, name = parcelLocks.HIGH_KING_NAME) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  const elsewhere = [..._index.orgs.values()].find((o) => o.id !== orgId && parcelLocks.findRank(_index, o.id, parcelLocks.HIGH_KING_KEY));
  if (elsewhere) return no(`${elsewhere.name} already has the High King rank. Remove it there first (/holdstone delrank ${elsewhere.id} ${parcelLocks.HIGH_KING_KEY}).`);
  return addRank(orgId, parcelLocks.HIGH_KING_KEY, parcelLocks.HIGH_KING_POSITION, true, name);
}

async function removeRank(orgId, key) {
  const rank = parcelLocks.findRank(_index, orgId, key);
  if (!rank) return no(`No rank "${key}" in ${_orgName(orgId)}.`);
  // Members holding it are removed by the FK cascade; parcels fall back to owner-only.
  const freed = rankCrafts.onlyFor((r) => r.orgId === orgId && r.rankKey === rank.key).length;
  const lost = parcelLocks.membersOf(_index, orgId).filter((m) => m.rank.id === rank.id).map((m) => m.characterId);
  await deps().db.query('DELETE FROM stone_ranks WHERE id = ?', [rank.id]);
  await reload();
  _ranksChanged(lost);
  if (freed) _craftsChanged();
  return ok(`${_orgName(orgId)}: rank ${rank.name} removed.${freed ? ` ${freed} piece(s) only it could make can be made by anyone again.` : ''}`);
}

const MAX_RANKS_PER_STONE = 30;

/** A leader renames a rank below their own (staff any rank). The key stays, so members keep it. */
async function leaderRenameRank(actor, orgId, key, name) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  const rank = parcelLocks.findRank(_index, orgId, key);
  if (!rank) return no(`No rank "${key}" in ${_orgName(orgId)}.`);
  const allowed = parcelLocks.canEditRank(_index, orgId, actor, rank.position);
  if (!allowed.ok) return no(allowed.message);
  if (!_validName(name)) return no(`A rank name must be 2-${NAME_MAX} characters.`);
  const clean = name.trim();
  if (parcelLocks.ranksOf(_index, orgId).some((r) => r.key !== rank.key && r.name.toLowerCase() === clean.toLowerCase())) {
    return no(`There is already a rank called ${clean}.`);
  }
  const r = await addRank(orgId, rank.key, rank.position, rank.isLeader, clean);
  return r.ok ? ok(`${rank.name} is now called ${clean}.`) : r;
}

/** A leader adds a member rank just below `belowKey`, which must itself be below their own rank unless staff. */
async function leaderAddRank(actor, orgId, name, belowKey) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  if (!_validName(name)) return no(`A rank name must be 2-${NAME_MAX} characters.`);
  const clean = name.trim();
  const ranks = parcelLocks.ranksOf(_index, orgId);
  if (ranks.length >= MAX_RANKS_PER_STONE) return no(`A stone holds at most ${MAX_RANKS_PER_STONE} ranks.`);
  if (ranks.some((r) => r.name.toLowerCase() === clean.toLowerCase())) return no(`There is already a rank called ${clean}.`);
  const key = clean.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  if (!RANK_KEY_PATTERN.test(key)) return no('A rank name must start with a letter.');
  if (ranks.some((r) => r.key === key)) return no(`There is already a rank called ${clean}.`);
  const above = parcelLocks.findRank(_index, orgId, belowKey);
  if (!above) return no(`No rank "${belowKey}" in ${_orgName(orgId)}.`);
  const lower = ranks.filter((r) => r.position < above.position).reduce((a, r) => (!a || r.position > a.position ? r : a), null);
  const position = Math.floor(((lower ? lower.position : 0) + above.position) / 2);
  if (position < 1 || position === above.position || (lower && position === lower.position)) {
    return no(`There is no room below ${above.name}; ask staff to make space in the ladder.`);
  }
  const allowed = parcelLocks.canEditRank(_index, orgId, actor, position);
  if (!allowed.ok) return no(allowed.message);
  const r = await addRank(orgId, key, position, false, clean);
  return r.ok ? ok(`New rank ${clean}, below ${above.name}.`) : r;
}

/** A leader removes an empty rank below their own. The Jarl and Steward ranks stay. */
async function leaderRemoveRank(actor, orgId, key) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  const rank = parcelLocks.findRank(_index, orgId, key);
  if (!rank) return no(`No rank "${key}" in ${_orgName(orgId)}.`);
  const allowed = parcelLocks.canEditRank(_index, orgId, actor, rank.position);
  if (!allowed.ok) return no(allowed.message);
  if (parcelLocks.PROTECTED_RANKS.includes(rank.key)) return no(`The ${rank.name} rank cannot be removed; rename it instead.`);
  const holders = parcelLocks.membersOf(_index, orgId).filter((m) => m.rank.id === rank.id);
  if (holders.length) return no(`${holders.length} member(s) still hold ${rank.name}. Move them to another rank first.`);
  return removeRank(orgId, rank.key);
}

/** A leader lets a rank below their own lead too, or takes it back. */
async function leaderSetLeads(actor, orgId, key, leads) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  const rank = parcelLocks.findRank(_index, orgId, key);
  if (!rank) return no(`No rank "${key}" in ${_orgName(orgId)}.`);
  const allowed = parcelLocks.canEditRank(_index, orgId, actor, rank.position);
  if (!allowed.ok) return no(allowed.message);
  if (parcelLocks.PROTECTED_RANKS.includes(rank.key) && !leads) return no(`The ${rank.name} always leads.`);
  if (rank.isLeader === Boolean(leads)) return ok(`${rank.name} ${leads ? 'leads already' : 'does not lead'}.`);
  const r = await addRank(orgId, rank.key, rank.position, Boolean(leads), rank.name);
  return r.ok ? ok(leads ? `${rank.name} leads now: they make parcels and set the ranks below their own.` : `${rank.name} does not lead any more.`) : r;
}

/** A leader moves a rank one place up or down. Both ranks that trade places must be below their own. */
async function leaderMoveRank(actor, orgId, key, direction) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  const ladder = parcelLocks.ranksOf(_index, orgId).slice().sort((a, b) => a.position - b.position);
  const at = ladder.findIndex((r) => r.key === String(key || '').toLowerCase());
  if (at < 0) return no(`No rank "${key}" in ${_orgName(orgId)}.`);
  const rank = ladder[at];
  const other = ladder[at + (direction === 'up' ? 1 : -1)];
  if (!other) return no(`${rank.name} is already the ${direction === 'up' ? 'highest' : 'lowest'} rank.`);
  for (const r of [rank, other]) {
    const allowed = parcelLocks.canEditRank(_index, orgId, actor, r.position);
    if (!allowed.ok) return no(allowed.message);
    if (parcelLocks.PROTECTED_RANKS.includes(r.key) || r.key === parcelLocks.HIGH_KING_KEY) return no(`The ${r.name} rank keeps its place.`);
  }
  // One position per rank and organization: the first steps aside before they trade.
  await _inTransaction(async (q) => {
    await q('UPDATE stone_ranks SET position = ? WHERE id = ?', [-rank.id % 30000 - 1, rank.id]);
    await q('UPDATE stone_ranks SET position = ? WHERE id = ?', [rank.position, other.id]);
    await q('UPDATE stone_ranks SET position = ? WHERE id = ?', [other.position, rank.id]);
  });
  await reload();
  refreshRankEffects(orgId);
  return ok(`${rank.name} now stands ${direction === 'up' ? 'above' : 'below'} ${other.name}.`);
}

async function _inTransaction(fn) {
  const conn = await deps().db.getConnection();
  try {
    await conn.beginTransaction();
    await fn((sql, params) => conn.query(sql, params));
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * @param {{characterId:number|null, isStaff:boolean}} actor
 * @param {string} orgId
 * @param {{id:number, name:string}} target character
 * @param {string|null} rankKey null / 'none' removes the membership
 */
async function setMemberRank(actor, orgId, target, rankKey) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  const removing = rankKey == null || String(rankKey).toLowerCase() === 'none';
  const rank = removing ? null : parcelLocks.findRank(_index, orgId, rankKey);
  if (!removing && !rank) {
    const keys = parcelLocks.ranksOf(_index, orgId).map((r) => r.key).join(', ');
    return no(`No rank "${rankKey}" in ${_orgName(orgId)}. Ranks: ${keys || 'none'}.`);
  }
  const verdict = parcelLocks.canAssignRank(_index, orgId, actor, target.id, rank);
  if (!verdict.ok) return no(verdict.message);
  if (rank && rank.key === parcelLocks.HIGH_KING_KEY) {
    const sitting = parcelLocks.membersOf(_index, orgId).find((m) => m.rank && m.rank.key === parcelLocks.HIGH_KING_KEY && m.characterId !== target.id);
    if (sitting) return no(`Skyrim already has a ${rank.name}. Take the rank away from them first.`);
  }

  const { db } = deps();
  const pledge = parcelLocks.pledgeOf(_org(orgId).kind);
  const elsewhere = removing ? [] : parcelLocks.membershipsOf(_index, target.id)
    .filter((m) => m.org.id !== orgId && parcelLocks.pledgeOf(m.org.kind) === pledge);
  if (elsewhere.length && !actor.isStaff) {
    return no(`${target.name} is already sworn to ${elsewhere[0].org.name} as their ${pledge}. They must leave it before pledging to ${_orgName(orgId)}.`);
  }
  if (removing) {
    await db.query('DELETE FROM stone_members WHERE org_id = ? AND character_id = ?', [orgId, target.id]);
  } else {
    for (const m of elsewhere) {
      await db.query('DELETE FROM stone_members WHERE org_id = ? AND character_id = ?', [m.org.id, target.id]);
    }
    await db.query(
      `INSERT INTO stone_members (org_id, character_id, rank_id, pledge) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE rank_id = VALUES(rank_id), pledge = VALUES(pledge)`,
      [orgId, target.id, rank.id, pledge]
    );
  }
  await reload();
  const text = removing
    ? `${target.name} is no longer a member of ${_orgName(orgId)}.`
    : rank.key === parcelLocks.HIGH_KING_KEY
      ? `${target.name} is now ${rank.name}.`
      : `${target.name} is now ${rank.name} of ${_orgName(orgId)}.`;
  _notifyCharacter(target.id, `[${_orgName(orgId)}] ${text}`);
  try { deps().onRankChanged(target.id, deps().commands.getActiveActorByCharacterId(target.id)); } catch { /* left */ }
  return ok(text);
}

/** Re-applies perks and recipes for every online member of an organization (its ranks changed). */
function refreshRankEffects(orgId) {
  _ranksChanged(parcelLocks.membersOf(_index, orgId).map((m) => m.characterId));
}

function _ranksChanged(characterIds) {
  const d = deps();
  for (const id of characterIds) {
    let actorId = null;
    try { actorId = d.commands.getActiveActorByCharacterId(id); } catch { actorId = null; }
    if (!actorId) continue;
    try { d.onRankChanged(id, actorId); } catch { /* left */ }
  }
}

/** Lowest rank anyone may take by joining at the stone (no leader ranks), or null. */
function joinRankOf(orgId) {
  const org = _org(orgId);
  if (!org || org.kind === 'council') return null;
  return parcelLocks.ranksOf(_index, orgId)
    .filter((r) => !r.isLeader && r.key !== parcelLocks.HIGH_KING_KEY)
    .reduce((low, r) => (!low || r.position < low.position ? r : low), null);
}

/** A character joins a stone at its lowest rank (Citizen of a hold, Recruit of a faction...). */
async function joinStone(actor, orgId) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  if (!actor.characterId) return no('You need a character to join.');
  const current = parcelLocks.memberRank(_index, orgId, actor.characterId);
  if (current) return no(`You already stand as ${current.name} of ${_orgName(orgId)}.`);
  const rank = joinRankOf(orgId);
  if (!rank) return no(`${_orgName(orgId)} does not take members at the stone. Ask its leaders.`);
  const pledge = parcelLocks.pledgeOf(_org(orgId).kind);
  const elsewhere = parcelLocks.membershipsOf(_index, actor.characterId)
    .find((m) => m.org.id !== orgId && parcelLocks.pledgeOf(m.org.kind) === pledge);
  if (elsewhere) {
    return no(`You are sworn to ${elsewhere.org.name} as your ${pledge}. Leave it at its stone before joining ${_orgName(orgId)}.`);
  }
  await deps().db.query(
    `INSERT INTO stone_members (org_id, character_id, rank_id, pledge) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE rank_id = VALUES(rank_id), pledge = VALUES(pledge)`,
    [orgId, actor.characterId, rank.id, pledge]
  );
  await reload();
  try { deps().onRankChanged(actor.characterId, actor.actorId); } catch { /* left */ }
  return ok(`You are now ${rank.name} of ${_orgName(orgId)}.`);
}

/** A member gives up their pledge, e.g. to swear to another stone. */
async function leaveStone(actor, orgId) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  const rank = parcelLocks.memberRank(_index, orgId, actor.characterId);
  if (!rank) return no(`You are not pledged to ${_orgName(orgId)}.`);
  await deps().db.query('DELETE FROM stone_members WHERE org_id = ? AND character_id = ?', [orgId, actor.characterId]);
  await reload();
  try { deps().onRankChanged(actor.characterId, actor.actorId); } catch { /* left */ }
  return ok(`You are no longer pledged to ${_orgName(orgId)}. You may pledge to another stone.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Rank perks (data/rank-kits.json, core/rank-kits.js) and what a rank may make
// (stone_rank_crafts, core/rank-crafts.js)
// ─────────────────────────────────────────────────────────────────────────────

/** Perk editor ids this character's ranks give. */
function rankPerksOf(characterId) {
  return rankKits.perksFor(parcelLocks.membershipsOf(_index, characterId), (orgId) => parcelLocks.ranksOf(_index, orgId));
}

/** Rank lookups for one character. */
function wearContext(characterId) {
  return {
    rankIn: (orgId) => parcelLocks.memberRank(_index, orgId, characterId),
    findRank: (orgId, rankKey) => parcelLocks.findRank(_index, orgId, rankKey)
  };
}

/** May this character make this piece, as far as ranks go? */
function canMake(characterId, desc) {
  return rankCrafts.canMake(desc, wearContext(characterId).rankIn);
}

/** "Captain of Whiterun or Leader of the Companions": the ranks a piece is kept for. */
function makersOf(desc) {
  return rankCrafts.ranksFor(desc)
    .map((r) => ({ rank: parcelLocks.findRank(_index, r.orgId, r.rankKey), org: _orgName(r.orgId) }))
    .filter((r) => r.rank).map((r) => `${r.rank.name} of ${r.org}`).join(' or ');
}

/** What a rank may make changed: every player's benches are worked out again. */
function _craftsChanged() {
  try { deps().onCraftsChanged(); } catch { /* item rules off */ }
}

/** Staff: pieces a rank may make. A piece in the list of any rank is closed to everyone without one of them. */
async function setRankCrafts(orgId, rankKey, { add = [], remove = [] } = {}) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  const rank = parcelLocks.findRank(_index, orgId, rankKey);
  if (!rank) return no(`No rank "${rankKey}" in ${_orgName(orgId)}.`);
  const { db } = deps();
  try {
    for (const desc of add) await db.query('INSERT IGNORE INTO stone_rank_crafts (item_desc, org_id, rank_key) VALUES (?, ?, ?)', [desc, orgId, rank.key]);
    for (const desc of remove) await db.query('DELETE FROM stone_rank_crafts WHERE item_desc = ? AND org_id = ? AND rank_key = ?', [desc, orgId, rank.key]);
  } catch (err) {
    if (/stone_rank_crafts/i.test(err.message) && /exist/i.test(err.message)) return no('What ranks may make needs migration v81 on the database.');
    throw err;
  }
  await reload();
  _craftsChanged();
  const free = remove.filter((d) => !rankCrafts.ranksFor(d).length).length;
  return ok([
    add.length ? `${rank.name} of ${_orgName(orgId)} may make ${add.length} more piece(s); nobody without a rank set for them can.` : '',
    remove.length ? `${remove.length} piece(s) taken from ${rank.name}.${free ? ` ${free} of them can be made by anyone again.` : ''}` : ''
  ].filter(Boolean).join(' ') || 'Nothing to change.');
}

async function createParcel(orgId, name, keyholder = null) {
  const org = _org(orgId);
  if (!org) return _unknownOrg(orgId);
  if (!_validName(name)) return no(`Parcel name must be 2-${NAME_MAX} characters.`);
  if (parcelLocks.parcelsOf(_index, org.id).some((p) => p.name.toLowerCase() === name.trim().toLowerCase())) {
    return no(`${org.name} already has a parcel named "${name.trim()}".`);
  }
  const result = await deps().db.query(
    'INSERT INTO parcels (org_id, hold_id, name, locked) VALUES (?, ?, ?, 1)',
    [org.id, org.holdId, name.trim()]
  );
  const id = result && result.insertId;
  if (id && keyholder) {
    await deps().db.query('INSERT IGNORE INTO parcel_keyholders (parcel_id, character_id) VALUES (?, ?)', [id, keyholder.id]);
  }
  await reload();
  if (id && keyholder) _notifyCharacter(keyholder.id, `[${org.name}] You are now a keyholder of "${name.trim()}".`);
  return ok(`Parcel #${id} "${name.trim()}" created for ${org.name}${keyholder ? `, held by ${keyholder.name}` : ' (vacant)'}.`, { parcelId: id });
}

function _parcel(parcelId) {
  return _index.parcels.get(Number(parcelId)) || null;
}

async function renameParcel(parcelId, name) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  if (!_validName(name)) return no(`Parcel name must be 2-${NAME_MAX} characters.`);
  if (parcelLocks.parcelsOf(_index, parcel.orgId).some((p) => p.id !== parcel.id && p.name.toLowerCase() === name.trim().toLowerCase())) {
    return no(`${_orgName(parcel.orgId)} already has a parcel named "${name.trim()}".`);
  }
  await deps().db.query('UPDATE parcels SET name = ? WHERE id = ?', [name.trim(), parcel.id]);
  await reload();
  return ok(`Parcel #${parcel.id} renamed to "${name.trim()}".`);
}

const SIGN_MAX = 48;

/**
 * The name on a parcel's exterior doors (a home or a business), or on its
 * interior ones, or null to show none. Set by its owner (the primary
 * keyholder) or staff.
 */
async function setSign(parcelId, name, { inside = false } = {}) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  if (!_signColumn) return no('Door signs need migration v59 on the database.');
  if (inside && !_roomTables) return no(NEEDS_V86);
  const clean = _cleanSign(name);
  if (clean && (clean.length < 2 || clean.length > SIGN_MAX)) return no(`A sign is 2-${SIGN_MAX} characters.`);
  await deps().db.query(`UPDATE parcels SET ${inside ? 'interior_sign_name' : 'sign_name'} = ? WHERE id = ?`, [clean || null, parcel.id]);
  await reload();
  const doors = `The ${inside ? 'interior' : 'exterior'} doors of "${parcel.name}"`;
  return ok(clean ? `${doors} now read "${clean}".` : `${doors} show no name.`);
}

const NEEDS_V86 = 'Rooms and interior signs need migration v86 on the database.';

function _cleanSign(name) {
  return name == null ? '' : String(name).replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim();
}

// ── Rooms: named parts of a parcel with their own doors, containers and guests

function _room(roomId) {
  return _index.rooms.get(Number(roomId)) || null;
}

function _roomNamed(parcelId, name) {
  return parcelLocks.roomsOf(_index, parcelId).find((r) => r.name.toLowerCase() === name.toLowerCase()) || null;
}

async function createRoom(parcelId, name) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  if (!_roomTables) return no(NEEDS_V86);
  const clean = _cleanSign(name);
  if (clean.length < 2 || clean.length > SIGN_MAX) return no(`A room name is 2-${SIGN_MAX} characters.`);
  if (_roomNamed(parcel.id, clean)) return no(`"${parcel.name}" already has a room named "${clean}".`);
  const r = await deps().db.query('INSERT INTO parcel_rooms (parcel_id, name) VALUES (?, ?)', [parcel.id, clean]);
  await reload();
  return ok(`Room "${clean}" made in "${parcel.name}".`, { roomId: r && r.insertId });
}

async function renameRoom(roomId, name) {
  const room = _room(roomId);
  if (!room) return no('No such room.');
  const clean = _cleanSign(name);
  if (clean.length < 2 || clean.length > SIGN_MAX) return no(`A room name is 2-${SIGN_MAX} characters.`);
  const same = _roomNamed(room.parcelId, clean);
  if (same && same.id !== room.id) return no(`There is already a room named "${clean}" here.`);
  await deps().db.query('UPDATE parcel_rooms SET name = ? WHERE id = ?', [clean, room.id]);
  await reload();
  return ok(`Room "${room.name}" is now "${clean}".`);
}

/** Its doors and containers stay in the parcel. */
async function deleteRoom(roomId) {
  const room = _room(roomId);
  if (!room) return no('No such room.');
  await deps().db.query('UPDATE parcel_objects SET room_id = NULL WHERE room_id = ?', [room.id]);
  await deps().db.query('DELETE FROM parcel_rooms WHERE id = ?', [room.id]);
  await reload();
  return ok(`Room "${room.name}" removed. Its doors and containers stay in the parcel.`);
}

/** Puts an interior door (both sides) or a container in a room; null takes it out. */
async function setObjectRoom(objectDesc, roomId) {
  const object = _index.objectsByDesc.get(normalizeDesc(objectDesc));
  if (!object) return no('That is not part of any parcel.');
  if (!_roomTables) return no(NEEDS_V86);
  const room = roomId == null ? null : _room(roomId);
  if (roomId != null && (!room || room.parcelId !== object.parcelId)) return no('That room is not in this parcel.');
  if (room && object.area === 'exterior') return no('That is an exterior door. Only interior doors and containers go in a room.');
  for (const desc of _sides(object)) await deps().db.query('UPDATE parcel_objects SET room_id = ? WHERE object_id = ?', [room ? room.id : null, desc]);
  await reload();
  return ok(room ? `${object.kind === 'door' ? 'Door' : 'Container'} put in "${room.name}".` : 'Taken out of its room.');
}

/** Staff and leaders: count a door as exterior or interior when it was read wrong. */
async function setDoorArea(objectDesc, area) {
  const object = _index.objectsByDesc.get(normalizeDesc(objectDesc));
  if (!object || object.kind !== 'door') return no('That door is not part of any parcel.');
  if (!_roomTables) return no(NEEDS_V86);
  if (!parcelLocks.AREAS.includes(area)) return no('A door is exterior or interior.');
  for (const desc of _sides(object)) {
    await deps().db.query('UPDATE parcel_objects SET area = ?, room_id = IF(? = \'exterior\', NULL, room_id) WHERE object_id = ?', [area, area, desc]);
  }
  await reload();
  return ok(`This is now an ${area} door.`);
}

async function addRoomGuest(roomId, character) {
  const room = _room(roomId);
  if (!room) return no('No such room.');
  if (room.guests.has(character.id)) return no(`${character.name} already has "${room.name}".`);
  await deps().db.query('INSERT IGNORE INTO parcel_room_guests (room_id, character_id) VALUES (?, ?)', [room.id, character.id]);
  await reload();
  _notifyCharacter(character.id, `[${_index.parcels.get(room.parcelId).name}] The room "${room.name}" is yours to use.`);
  return ok(`${character.name} may now use "${room.name}".`);
}

async function removeRoomGuest(roomId, character) {
  const room = _room(roomId);
  if (!room) return no('No such room.');
  if (!room.guests.has(character.id)) return no(`${character.name} does not have "${room.name}".`);
  await deps().db.query('DELETE FROM parcel_room_guests WHERE room_id = ? AND character_id = ?', [room.id, character.id]);
  await reload();
  _notifyCharacter(character.id, `[${_index.parcels.get(room.parcelId).name}] You no longer have the room "${room.name}".`);
  return ok(`${character.name} no longer has "${room.name}".`);
}

/** Staff: which keyholder owns the parcel (sets its sign). */
async function setOwner(parcelId, character) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  if (!parcel.keyholders.has(character.id)) return no(`${character.name} does not hold a key to "${parcel.name}". Give them one first.`);
  await deps().db.query('UPDATE parcels SET owner_character_id = ? WHERE id = ?', [character.id, parcel.id]);
  await reload();
  return ok(`${character.name} owns "${parcel.name}".`);
}

async function addKeyholder(parcelId, character) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  if (parcel.keyholders.has(character.id)) return no(`${character.name} already holds "${parcel.name}".`);
  await deps().db.query('INSERT IGNORE INTO parcel_keyholders (parcel_id, character_id) VALUES (?, ?)', [parcel.id, character.id]);
  await reload();
  for (const o of parcelLocks.objectsOf(_index, parcel.id)) if (o.kind === 'container') _sealHeld(o);
  _notifyCharacter(character.id, `[${_orgName(parcel.orgId)}] You are now a keyholder of "${parcel.name}".`);
  return ok(`${character.name} is now a keyholder of "${parcel.name}".`);
}

async function removeKeyholder(parcelId, character) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  if (!parcel.keyholders.has(character.id)) return no(`${character.name} does not hold "${parcel.name}".`);
  await deps().db.query('DELETE FROM parcel_keyholders WHERE parcel_id = ? AND character_id = ?', [parcel.id, character.id]);
  await reload();
  _notifyCharacter(character.id, `[${_orgName(parcel.orgId)}] You no longer hold "${parcel.name}".`);
  return ok(`${character.name} no longer holds "${parcel.name}"${_index.parcels.get(parcel.id).keyholders.size ? '' : '; it is vacant'}.`);
}

/**
 * A locked door swings shut: locking a door that stood open used to leave it
 * open, so anyone walked through.
 */
function _closeDoor(desc) {
  const object = _index.objectsByDesc.get(desc);
  if (!object || object.kind !== 'door' || !object.locks || !object.locked) return false;
  const api = _mp();
  const formId = idOfDesc(desc);
  if (!api || typeof api.set !== 'function' || !formId) return false;
  try {
    if (typeof api.get === 'function' && api.get(formId, 'isOpen') === false) return false;
    api.set(formId, 'isOpen', false);
    return true;
  } catch (err) {
    deps().logger.error(`[holdstones] could not close door ${desc}:`, err.message);
    return false;
  }
}

async function setParcelLocked(parcelId, locked) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  await deps().db.query('UPDATE parcel_objects SET locked = ? WHERE parcel_id = ?', [locked ? 1 : 0, parcel.id]);
  await reload();
  if (locked) for (const o of parcelLocks.objectsOf(_index, parcel.id)) _closeDoor(o.objectId);
  return ok(`Every lock of "${parcel.name}" is ${locked ? 'locked' : 'unlocked'}.`);
}

function _sides(object) {
  const sides = [object.objectId];
  const partner = object.partnerObjectId ? _index.objectsByDesc.get(object.partnerObjectId) : null;
  if (partner && partner.parcelId === object.parcelId) sides.push(partner.objectId);
  return sides;
}

async function setObjectLocked(objectDesc, locked) {
  const object = _index.objectsByDesc.get(normalizeDesc(objectDesc));
  if (!object) return no('That is not part of any parcel.');
  for (const desc of _sides(object)) {
    await deps().db.query('UPDATE parcel_objects SET locked = ? WHERE object_id = ?', [locked ? 1 : 0, desc]);
  }
  await reload();
  if (locked) for (const desc of _sides(object)) _closeDoor(desc);
  return ok(locked ? 'Locked.' : 'Unlocked.');
}

async function allocateKey(objectDesc) {
  const { db } = deps();
  for (let attempt = 0; attempt < 5; attempt++) {
    const rows = await db.query('SELECT COALESCE(MAX(key_index), -1) + 1 AS next FROM parcel_lock_keys');
    const next = Number(rows[0] && rows[0].next);
    if (!Number.isInteger(next) || next >= KEY_COUNT) return null;
    try {
      await db.query('INSERT INTO parcel_lock_keys (key_index, object_id) VALUES (?, ?)', [next, objectDesc]);
      return next;
    } catch (err) {
      if (!/duplicate/i.test(err.message)) throw err;
    }
  }
  return null;
}

async function _fitNewLock(object) {
  const keyIndex = await allocateKey(object.objectId);
  if (keyIndex == null) return null;
  for (const desc of _sides(object)) {
    await deps().db.query('UPDATE parcel_objects SET key_index = ?, locked = 1 WHERE object_id = ?', [keyIndex, desc]);
  }
  await reload();
  for (const desc of _sides(object)) _closeDoor(desc);
  return _index.objectsByDesc.get(object.objectId);
}

/** Both sides of a load door share one key. A lock without one gets it when the first is cut. */
async function ensureLocks() {
  let fitted = 0;
  for (const object of _index.objectsByDesc.values()) {
    if (object.locks || object.keyIndex != null || !object.partnerObjectId) continue;
    const partner = _index.objectsByDesc.get(object.partnerObjectId);
    if (partner && partner.keyIndex != null) {
      await deps().db.query('UPDATE parcel_objects SET key_index = ? WHERE object_id = ?', [partner.keyIndex, object.objectId]);
      fitted++;
    }
  }
  if (fitted) await reload();
  for (const object of _index.objectsByDesc.values()) {
    if (object.kind === 'container') _sealHeld(object);
  }
  return fitted;
}

async function cutKey(actor, objectDesc, name) {
  let object = _index.objectsByDesc.get(normalizeDesc(objectDesc));
  if (!object || !object.locks) return no('There is no lock here.');
  if (!parcelLocks.canKeyObject(_index, object, actor)) return no('Only its keyholders can cut keys for this lock.');
  const keyName = _cleanKeyName(name);
  if (!keyName) return no(`Name the key (1-${KEY_NAME_MAX} characters).`);
  if (object.keyIndex == null) {
    const keyIndex = await allocateKey(object.objectId);
    if (keyIndex == null) return no('No keys are left; tell the staff.');
    for (const desc of _sides(object)) await deps().db.query('UPDATE parcel_objects SET key_index = ? WHERE object_id = ?', [keyIndex, desc]);
    await reload();
    object = _index.objectsByDesc.get(object.objectId);
  }
  if (!object.keyFormId) return no('This lock has no key yet. Fit a lock first.');
  if (!giveKey(actor.actorId, object.keyFormId, keyName)) return no('The key could not be cut. Try again.');
  return ok(`You cut a key: "${keyName}".`);
}

async function fitLock(actor, objectDesc, name) {
  const object = _index.objectsByDesc.get(normalizeDesc(objectDesc));
  if (!object || !object.locks) return no('There is nothing to fit a lock on here.');
  if (!parcelLocks.canKeyObject(_index, object, actor)) return no('Only its keyholders can change this lock.');
  const keyName = _cleanKeyName(name) || _index.parcels.get(object.parcelId).name.slice(0, KEY_NAME_MAX);
  if (!carries(actor.actorId, lockItemId())) return no('You need a Lock. A blacksmith can forge one.');
  if (!await takeLockItem(actor.actorId, actor.characterId)) return no('The lock could not be taken from your pack.');
  const fitted = await _fitNewLock(object);
  if (!fitted || !fitted.keyFormId) return no('No new lock could be fitted; tell the staff.');
  giveKey(actor.actorId, fitted.keyFormId, keyName);
  return ok(`New lock fitted. Every old key to it is useless now. You keep the new key: "${keyName}".`);
}

/** May this door or container take a lock of `tier`? */
function canUpgradeLock(object, actor, tier) {
  return Boolean(object) && tier > object.lockTier && parcelLocks.canKeyObject(_index, object, actor);
}

/** Fits a better lock on a container or a door, both sides of it. The keys already cut still work. */
async function upgradeLock(actor, objectDesc, tier) {
  const object = _index.objectsByDesc.get(normalizeDesc(objectDesc));
  const next = parcelLocks.LOCK_TIERS[tier];
  if (!object || !object.locks || !next || !next.item) return no('There is no lock to upgrade here.');
  if (!parcelLocks.canKeyObject(_index, object, actor)) return no('Only its keyholders can change this lock.');
  if (tier <= object.lockTier) return no(`This ${object.kind} already has ${_aLock(object.lockTier)}.`);
  if (!_tierColumn) return no('Locks cannot be upgraded yet; tell the staff (migration v72).');
  const itemId = tierLockId(tier);
  if (!itemId || !carries(actor.actorId, itemId)) return no(`You need ${_aLock(tier)}. A Metal Worker can forge one.`);
  if (!await takeLockItem(actor.actorId, actor.characterId, itemId)) return no('The lock could not be taken from your pack.');
  try {
    const sides = _sides(object);
    await deps().db.query(`UPDATE parcel_objects SET lock_tier = ? WHERE object_id IN (${sides.map(() => '?').join(', ')})`, [tier, ...sides]);
  } catch (err) {
    deps().logger.error(`[holdstones] could not upgrade the lock of ${object.objectId}:`, err.message);
    await deps().giveItem(actor.actorId, actor.characterId, itemId >>> 0, 1, 'parcel_lock_refund');
    return no('The lock could not be fitted. You keep it.');
  }
  await reload();
  return ok(`${next.name} Lock fitted. Your keys still work.`);
}

function _aLock(tier) {
  const { name } = parcelLocks.LOCK_TIERS[tier];
  return `${/^[AE]/.test(name) ? 'an' : 'a'} ${name} Lock`;
}

async function deleteParcel(parcelId) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  await deps().db.query('DELETE FROM parcels WHERE id = ?', [parcel.id]);
  await reload();
  return ok(`Parcel #${parcel.id} "${parcel.name}" deleted; its doors and containers are no longer locked.`);
}

/**
 * Assign a door/container to a parcel. A door's teleport partner, when it can
 * be read and is not already assigned, joins the parcel with the same lock:
 * both sides lock and unlock together.
 */
async function addObject(parcelId, objectDesc, kind, { partnerDesc = null } = {}) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  const desc = normalizeDesc(objectDesc);
  if (!desc) return no('That object has no FormDesc (hex:Plugin.esm).');
  if (kind !== 'door' && kind !== 'container') return no('Only doors and containers can be part of a parcel.');
  const existing = _index.objectsByDesc.get(desc);
  if (existing && existing.parcelId !== parcel.id) {
    const other = _index.parcels.get(existing.parcelId);
    return no(`That ${kind} already belongs to parcel #${existing.parcelId}${other ? ` "${other.name}"` : ''}. Remove it there first.`);
  }
  const partner = kind === 'door' ? normalizeDesc(partnerDesc) : null;
  const { db } = deps();
  const keyIndex = existing && existing.keyIndex != null ? existing.keyIndex : await allocateKey(desc);
  if (keyIndex == null) return no('No keys are left in Oathbound_Holdstone.esp; tell the staff.');
  await db.query(
    `INSERT INTO parcel_objects (object_id, parcel_id, kind, key_index, locked, locks, partner_object_id) VALUES (?, ?, ?, ?, 1, 1, ?)
     ON DUPLICATE KEY UPDATE kind = VALUES(kind), locks = 1, key_index = VALUES(key_index), partner_object_id = COALESCE(VALUES(partner_object_id), partner_object_id)`,
    [desc, parcel.id, kind, keyIndex, partner]
  );
  let partnerNote = '';
  if (partner && !_index.objectsByDesc.has(partner)) {
    await db.query(
      'INSERT IGNORE INTO parcel_objects (object_id, parcel_id, kind, key_index, locked, locks, partner_object_id) VALUES (?, ?, \'door\', ?, 1, 1, ?)',
      [partner, parcel.id, keyIndex, desc]
    );
    partnerNote = ' The other side of this door shares the lock: it locks from both sides.';
  }
  await reload();
  if (kind === 'container') {
    const formId = idOfDesc(desc);
    if (formId) ensureSeal(formId);
  }
  return ok(`${kind === 'door' ? 'Door' : 'Container'} added to parcel "${parcel.name}" with its own lock.${partnerNote}`);
}

async function removeObject(objectDesc) {
  const desc = normalizeDesc(objectDesc);
  const existing = desc ? _index.objectsByDesc.get(desc) : null;
  if (!existing) return no('That object is not part of any parcel.');
  const parcel = _index.parcels.get(existing.parcelId);
  await deps().db.query('DELETE FROM parcel_objects WHERE object_id = ?', [desc]);
  await reload();
  return ok(`Removed from parcel${parcel ? ` "${parcel.name}"` : ''}.`);
}

async function setObjectLocks(objectDesc, locks) {
  const desc = normalizeDesc(objectDesc);
  const existing = desc ? _index.objectsByDesc.get(desc) : null;
  if (!existing) return no('That object is not part of any parcel.');
  await deps().db.query('UPDATE parcel_objects SET locks = ? WHERE object_id = ?', [locks ? 1 : 0, desc]);
  await reload();
  return ok(locks ? 'This side now locks.' : 'This side is now an exit: it never locks.');
}

// ─────────────────────────────────────────────────────────────────────────────
// Parceling tool (in memory, per actor)
// ─────────────────────────────────────────────────────────────────────────────

function startParcelTool(actorId, parcelId, roomId = null) {
  _tools.set(actorId, { parcelId: Number(parcelId), roomId: roomId == null ? null : Number(roomId) });
}

function stopTool(actorId) {
  return _tools.delete(actorId);
}

function toolOf(actorId) {
  return _tools.get(actorId) || null;
}

/** K on a parcel door/container: its lock menu (cut a key, fit a lock). */
function openKeyMenu(actorId, targetId) {
  _keyMenus.set(actorId, { targetId, at: Date.now() });
  try { deps().openInteractionMenu(actorId, targetId); } catch (err) { deps().logger.error('[holdstones] key menu failed:', err.message); }
}

function _keyMenuOpen(actorId, targetId) {
  const m = _keyMenus.get(actorId);
  return Boolean(m && m.targetId === targetId && Date.now() - m.at < KEY_MENU_MS);
}

// ─────────────────────────────────────────────────────────────────────────────
// Activation — `mp.onActivate` via core/activation-events.js
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Synchronous. Returns `false` to block the vanilla activation.
 * - a stone (any reference of an organization's activator): opens its menu;
 * - parceling tool on: doors/containers open the parcel menu instead;
 * - otherwise: block locked parcel objects for unauthorized characters.
 * Non-player casters (NPCs) and objects outside parcels are never blocked.
 */
function doorIsBroken(formId) {
  try { return require('./door-break-service').isBroken(formId); } catch { return false; }
}

function handleActivation(targetId, casterId) {
  const target = parseFormId(targetId);
  const caster = parseFormId(casterId);
  if (target === null || caster === null || target === caster) return undefined;
  const d = deps();
  const ch = d.commands.getActiveCharacterData(caster);
  if (!ch) return undefined;
  const openMenu = () => {
    try { d.openInteractionMenu(caster, target); } catch (err) { d.logger.error('[holdstones] menu failed:', err.message); }
    return false;
  };

  const stoneOrg = orgOfStoneRef(target);
  if (stoneOrg) {
    _recordStone(target, stoneOrg);
    return openMenu();
  }

  // A stone from Oathbound_Holdstone.esp that no organization owns: the old
  // generic stone (800), or an activator missing from holdstones.json.
  const base = baseDescOf(target);
  if (base && base.toLowerCase().endsWith(`:${STONE_PLUGIN_LOWER()}`)) {
    d.logger.log(`[holdstones] E on a stone whose activator ${base} belongs to no organization (data/holdstones.json)`);
    d.commands.sendNotification(caster, d.isStaff(caster)
      ? (_isGenericStone(base)
        ? '[Runestone] This stone is not linked to an organization. Type /holdstone claim and its name, or /holdstone remove.'
        : `[Runestone] This stone's activator (${base}) is not in data/holdstones.json.`)
      : 'This runestone is silent. It belongs to no one.');
    return false;
  }

  const tool = _tools.get(caster);
  if (tool && tool.parcelId && !d.commands.getActiveCharacterData(target)) return openMenu();

  const actor = { ...actorOf(caster), hasKey: (keyFormId) => carries(caster, keyFormId) };
  const verdict = parcelLocks.checkActivation(_index, target, actor);
  if (verdict.known && verdict.object.kind === 'container') _sealHeld(verdict.object);
  if (!verdict.known || verdict.allowed) return undefined;
  // Broken open, or picked a moment ago (door-break-service.js).
  if (doorIsBroken(target)) return undefined;
  _closeDoor(verdict.object.objectId);
  const tierNote = verdict.canUnlock ? ` (${parcelLocks.lockTierOf(verdict.object).name} Lock)` : '';
  d.commands.sendNotification(caster, (verdict.canUnlock ? LOCKED_UNLOCK_MESSAGE : LOCKED_MESSAGE) + tierNote);
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// Stone panel payload
// ─────────────────────────────────────────────────────────────────────────────

/** A hold's Wood and Stone for its stone (leaders also see the lockbox). hold-repair-service owns it. */
function upkeepLine(org, leader) {
  if (!org || org.kind !== 'hold') return null;
  try {
    const repairs = require('./hold-repair-service');
    const s = repairs.holdSummary(org.id);
    if (s.closed) return 'Closed for now';
    let line = `${s.stores} · losing ${Math.floor(s.decayPerDay)} a day${s.sites ? ` · ${s.repaired}/${s.sites} sites in repair` : ''}`;
    if (leader) line += s.paused ? ' · upkeep paused' : (s.lockbox ? '' : ' · no lockbox (/upkeep lockbox)');
    return line;
  } catch {
    return null;
  }
}

/** A parcel's exterior doors, interior doors, containers, signs and rooms, for the stone and the F8 panel. */
function parcelView(parcelId, guest = (id) => ({ characterId: id })) {
  const parcel = _index.parcels.get(parcelId);
  const objects = parcelLocks.objectsOf(_index, parcelId);
  const count = parcelLocks.countObjects(objects);
  return {
    exteriorDoors: count.exterior,
    interiorDoors: count.interior,
    containers: count.containers,
    sign: parcel.signName,
    interiorSign: parcel.interiorSign,
    rooms: parcelLocks.roomsOf(_index, parcelId).map((r) => {
      const inside = parcelLocks.countObjects(objects.filter((o) => o.roomId === r.id));
      return { id: r.id, name: r.name, doors: inside.interior, containers: inside.containers, guests: [...r.guests].map(guest) };
    })
  };
}

async function orgPayload(orgId, actor, targetId = null) {
  const org = _org(orgId);
  const members = parcelLocks.membersOf(_index, orgId);
  const parcels = parcelLocks.parcelsOf(_index, orgId);
  const names = await characterNames([
    ...members.map((m) => m.characterId),
    ...parcels.flatMap((p) => [...p.keyholders, ...parcelLocks.roomsOf(_index, p.id).flatMap((r) => [...r.guests])])
  ]);
  const mine = parcelLocks.memberRank(_index, orgId, actor.characterId);
  const canManage = parcelLocks.canManageOrg(_index, orgId, actor);
  const label = (id) => {
    const n = names.get(id);
    return n ? `${n.name}${n.number ? ` #${n.number}` : ''}` : `character ${id}`;
  };
  return {
    orgId,
    orgName: org ? org.name : orgId,
    kind: org ? KIND_LABELS[org.kind] || org.kind : '',
    seat: org && org.holdId ? (_index.holds.get(org.holdId) || org.holdId) : null,
    answersTo: org ? parcelLocks.ancestorsOf(_index, org.id).map((o) => o.name) : [],
    vassals: parcelLocks.childrenOf(_index, orgId).map((o) => o.name),
    targetId,
    yourRank: mine ? mine.name : null,
    joinRank: !mine && joinRankOf(orgId) ? joinRankOf(orgId).name : null,
    pledgedTo: (parcelLocks.membershipsOf(_index, actor.characterId).find((m) => org && m.org.id !== org.id && parcelLocks.pledgeOf(m.org.kind) === parcelLocks.pledgeOf(org.kind)) || { org: {} }).org.name || null,
    canManage,
    upkeep: upkeepLine(org, canManage),
    isStaff: actor.isStaff,
    titles: parcelLocks.titlesOf(_index, actor.characterId),
    allegiances: parcelLocks.membershipsOf(_index, actor.characterId)
      .map((m) => ({ name: m.org.name, kind: KIND_LABELS[m.org.kind] || m.org.kind, rank: m.rank.name })),
    ranks: parcelLocks.ranksOf(_index, orgId).map((r) => ({
      key: r.key, name: r.name, position: r.position, isLeader: r.isLeader,
      canEdit: canManage && parcelLocks.canEditRank(_index, orgId, actor, r.position).ok,
      makes: rankCrafts.craftsOf(orgId, r.key).length
    })),
    members: members.map((m) => ({
      name: label(m.characterId), number: (names.get(m.characterId) || {}).number || null, rank: m.rank.name, rankKey: m.rank.key,
      canSet: canManage && parcelLocks.canAssignRank(_index, orgId, actor, m.characterId, null).ok
    })),
    parcels: parcels.map((p) => {
      const objects = parcelLocks.objectsOf(_index, p.id).filter((o) => o.locks);
      return {
        id: p.id,
        name: p.name,
        status: p.keyholders.size ? 'Owned' : 'Vacant',
        keyholders: [...p.keyholders].map((id) => ({ name: label(id), number: (names.get(id) || {}).number || null })),
        mine: p.keyholders.has(actor.characterId),
        locked: objects.length > 0 && objects.every((o) => o.locked),
        ...parcelView(p.id, (id) => ({ name: label(id), number: (names.get(id) || {}).number || null })),
        canSign: parcelLocks.canSignParcel(p, actor),
        canRooms: parcelLocks.canEditRooms(_index, p, actor),
        tax: _parcelTax(p, actor)
      };
    }),
    law: await _lawPayload(orgId, actor)
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Interaction Framework
// ─────────────────────────────────────────────────────────────────────────────

/** The parcel's weekly tax when hold-law-service runs (hold parcels only). */
function _parcelTax(parcel, actor) {
  try {
    const law = require('./hold-law-service');
    return law.isRunning() ? law.parcelTaxView(parcel, actor) : null;
  } catch {
    return null;
  }
}

function _orgOfTarget(ctx) {
  return orgOfStoneRef(ctx.target.formId);
}

/** The hold's law (taxes, laws, bounties, alliances) when hold-law-service runs. */
async function _lawPayload(orgId, actor) {
  try {
    const law = require('./hold-law-service');
    return law.isRunning() ? await law.payloadFor(orgId, actor) : null;
  } catch (err) {
    deps().logger.error('[holdstones] law section failed:', err.message);
    return null;
  }
}

function _ctxActor(ctx) {
  return { actorId: ctx.actorId, characterId: ctx.characterId, isStaff: Boolean(deps().isStaff(ctx.actorId)) };
}

function _parcelOfOrg(ctx, orgId) {
  const parcel = _parcel(ctx.data.parcelId);
  return parcel && parcel.orgId === orgId ? parcel : null;
}

async function _refreshPanel(ctx, orgId) {
  deps().sendModal(ctx.actorId, 'holdstone:update', await orgPayload(orgId, _ctxActor(ctx), ctx.target.formId));
}

function registerInteractions() {
  const R = interactionRegistry;
  const stone = {
    module: MODULE_ID,
    target: R.TARGET_TYPES.OBJECT,
    section: 'holdstone',
    distance: STONE_RANGE
  };
  const isStone = async (ctx) => Boolean(_orgOfTarget(ctx));
  const isManager = async (ctx) => {
    const orgId = _orgOfTarget(ctx);
    return Boolean(orgId) && parcelLocks.canManageOrg(_index, orgId, _ctxActor(ctx));
  };
  /** Runs `fn(ctx, orgId, parcel?)` after re-checking leadership at execute time. */
  const managed = (needsParcel, fn) => async (ctx) => {
    const orgId = _orgOfTarget(ctx);
    if (!orgId) return { message: 'This is not a runestone.' };
    const tag = `[${_orgName(orgId)}]`;
    if (!parcelLocks.canManageOrg(_index, orgId, _ctxActor(ctx))) {
      return { message: `${tag} Only its leaders can do that.` };
    }
    let parcel = null;
    if (needsParcel) {
      parcel = _parcelOfOrg(ctx, orgId);
      if (!parcel) return { message: `${tag} No parcel #${ctx.data.parcelId} here.` };
    }
    const result = await fn(ctx, orgId, parcel);
    if (result.ok) await _refreshPanel(ctx, orgId);
    return { message: `${tag} ${result.message}` };
  };

  R.register({
    ...stone,
    id: 'holdstone.view',
    label: 'Open the stone',
    order: 10,
    audit: R.AUDIT_LEVELS.TRACE,
    canSee: isStone,
    execute: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      if (!orgId) return { message: 'This is not a runestone.' };
      _openPanel(ctx.actorId, await orgPayload(orgId, _ctxActor(ctx), ctx.target.formId));
      return { message: null };
    }
  });

  // The Council's ancient magic is tied to the stones: a Jarl (or staff,
  // to test) calls it from the High Hrothgar stone (council-service.js).
  R.register({
    ...stone,
    id: 'council.summon',
    label: 'Summon the Council',
    order: 15,
    canSee: async (ctx) => _orgOfTarget(ctx) === COUNCIL_STONE_ORG &&
      (Boolean(jarlHoldOf(ctx.characterId)) || Boolean(deps().isStaff(ctx.actorId))),
    schema: {
      reason: { type: 'string', label: 'Why do you summon the Council?', min: 3, max: 200, required: true }
    },
    execute: async (ctx) => {
      if (_orgOfTarget(ctx) !== COUNCIL_STONE_ORG) return { message: 'Only the High Hrothgar stone reaches the Council.' };
      const result = await require('./council-service').summon({
        actorId: ctx.actorId,
        characterId: ctx.characterId,
        holdId: jarlHoldOf(ctx.characterId),
        reason: ctx.data.reason
      });
      return { message: `[Council] ${result.message}` };
    }
  });

  R.register({
    ...stone,
    id: 'holdstone.set_rank',
    menu: false,
    label: 'Set a rank',
    order: 20,
    canSee: isManager,
    schema: {
      player: { type: 'int', label: 'Character number', min: 1, max: 5000, required: true },
      rank: { type: 'string', label: 'Rank key (or none)', min: 2, max: 32, required: true }
    },
    execute: managed(false, async (ctx, orgId) => {
      const target = await characterByNumber(ctx.data.player);
      if (!target) return no(`No character with number #${ctx.data.player}.`);
      return setMemberRank(_ctxActor(ctx), orgId, target, ctx.data.rank);
    })
  });

  R.register({
    ...stone,
    id: 'holdstone.rename_rank',
    menu: false,
    label: 'Rename a rank',
    order: 21,
    canSee: isManager,
    schema: {
      rank: { type: 'string', label: 'Rank key', min: 2, max: 32, required: true },
      name: { type: 'string', label: 'New name', min: 2, max: NAME_MAX, required: true }
    },
    execute: managed(false, (ctx, orgId) => leaderRenameRank(_ctxActor(ctx), orgId, ctx.data.rank, ctx.data.name))
  });

  R.register({
    ...stone,
    id: 'holdstone.add_rank',
    menu: false,
    label: 'Add a rank',
    order: 22,
    canSee: isManager,
    schema: {
      name: { type: 'string', label: 'Rank name', min: 2, max: NAME_MAX, required: true },
      below: { type: 'string', label: 'Below rank (key)', min: 2, max: 32, required: true }
    },
    execute: managed(false, (ctx, orgId) => leaderAddRank(_ctxActor(ctx), orgId, ctx.data.name, ctx.data.below))
  });

  R.register({
    ...stone,
    id: 'holdstone.remove_rank',
    menu: false,
    label: 'Remove a rank',
    order: 23,
    canSee: isManager,
    schema: {
      rank: { type: 'string', label: 'Rank key', min: 2, max: 32, required: true }
    },
    execute: managed(false, (ctx, orgId) => leaderRemoveRank(_ctxActor(ctx), orgId, ctx.data.rank))
  });

  R.register({
    ...stone,
    id: 'holdstone.rank_leads',
    menu: false,
    label: 'Let a rank lead',
    order: 24,
    canSee: isManager,
    schema: {
      rank: { type: 'string', label: 'Rank key', min: 2, max: 32, required: true },
      leads: { type: 'bool', label: 'Leads', default: true }
    },
    execute: managed(false, (ctx, orgId) => leaderSetLeads(_ctxActor(ctx), orgId, ctx.data.rank, ctx.data.leads))
  });

  R.register({
    ...stone,
    id: 'holdstone.move_rank',
    menu: false,
    label: 'Move a rank',
    order: 25,
    canSee: isManager,
    schema: {
      rank: { type: 'string', label: 'Rank key', min: 2, max: 32, required: true },
      direction: { type: 'enum', label: 'Up or down', values: ['up', 'down'], default: 'up', required: true }
    },
    execute: managed(false, (ctx, orgId) => leaderMoveRank(_ctxActor(ctx), orgId, ctx.data.rank, ctx.data.direction))
  });

  R.register({
    ...stone,
    id: 'holdstone.join',
    menu: false,
    label: 'Join this Runestone',
    order: 94,
    canSee: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      return Boolean(orgId) && !parcelLocks.memberRank(_index, orgId, ctx.characterId) && Boolean(joinRankOf(orgId));
    },
    execute: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      if (!orgId) return { message: 'This is not a runestone.' };
      const result = await joinStone(_ctxActor(ctx), orgId);
      if (result.ok) await _refreshPanel(ctx, orgId);
      return { message: `[${_orgName(orgId)}] ${result.message}` };
    }
  });

  R.register({
    ...stone,
    id: 'holdstone.leave',
    menu: false,
    label: 'Leave this stone',
    order: 95,
    canSee: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      return Boolean(orgId) && Boolean(parcelLocks.memberRank(_index, orgId, ctx.characterId));
    },
    schema: {
      confirm: { type: 'bool', label: 'Yes, give up my pledge and rank', default: false }
    },
    execute: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      if (!orgId) return { message: 'This is not a runestone.' };
      if (!ctx.data.confirm) return { message: `[${_orgName(orgId)}] Tick the box to confirm you are leaving.` };
      const result = await leaveStone(_ctxActor(ctx), orgId);
      if (result.ok) await _refreshPanel(ctx, orgId);
      return { message: `[${_orgName(orgId)}] ${result.message}` };
    }
  });

  R.register({
    ...stone,
    id: 'holdstone.create_parcel',
    menu: false,
    label: 'Create a parcel',
    order: 30,
    canSee: isManager,
    schema: {
      name: { type: 'string', label: 'Parcel name', min: 2, max: NAME_MAX, required: true },
      keyholder: { type: 'int', label: 'Keyholder number (0 = vacant)', min: 0, max: 5000, default: 0 }
    },
    execute: managed(false, async (ctx, orgId) => {
      let keyholder = null;
      if (ctx.data.keyholder) {
        keyholder = await characterByNumber(ctx.data.keyholder);
        if (!keyholder) return no(`No character with number #${ctx.data.keyholder}.`);
      }
      return createParcel(orgId, ctx.data.name, keyholder);
    })
  });

  R.register({
    ...stone,
    id: 'holdstone.rename_parcel',
    label: 'Rename a parcel',
    order: 40,
    canSee: isManager,
    schema: {
      parcelId: { type: 'int', label: 'Parcel number', min: 1, required: true },
      name: { type: 'string', label: 'New name', min: 2, max: NAME_MAX, required: true }
    },
    execute: managed(true, (ctx, orgId, parcel) => renameParcel(parcel.id, ctx.data.name))
  });

  const keyholderAction = (id, label, order, fn) => R.register({
    ...stone,
    menu: false,
    id,
    label,
    order,
    canSee: isManager,
    schema: {
      parcelId: { type: 'int', label: 'Parcel number', min: 1, required: true },
      player: { type: 'int', label: 'Character number', min: 1, max: 5000, required: true }
    },
    execute: managed(true, async (ctx, orgId, parcel) => {
      const character = await characterByNumber(ctx.data.player);
      if (!character) return no(`No character with number #${ctx.data.player}.`);
      return fn(parcel.id, character);
    })
  });
  keyholderAction('holdstone.add_keyholder', 'Add a keyholder', 50, addKeyholder);
  keyholderAction('holdstone.remove_keyholder', 'Remove a keyholder', 55, removeKeyholder);

  R.register({
    ...stone,
    id: 'holdstone.delete_parcel',
    label: 'Delete a parcel',
    order: 85,
    canSee: isManager,
    schema: {
      parcelId: { type: 'int', label: 'Parcel number', min: 1, required: true }
    },
    execute: managed(true, (ctx, orgId, parcel) => deleteParcel(parcel.id))
  });

  R.register({
    ...stone,
    id: 'holdstone.lock_parcel',
    menu: false,
    label: 'Lock or unlock a parcel',
    order: 70,
    // Owners lock/unlock their own parcels from the stone too.
    canSee: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      if (!orgId) return false;
      const actor = _ctxActor(ctx);
      return parcelLocks.parcelsOf(_index, orgId).some((p) => parcelLocks.canLockParcel(_index, p, actor));
    },
    schema: {
      parcelId: { type: 'int', label: 'Parcel number', min: 1, required: true },
      locked: { type: 'bool', label: 'Locked', default: true }
    },
    execute: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      const parcel = orgId ? _parcelOfOrg(ctx, orgId) : null;
      if (!parcel) return { message: `No parcel #${ctx.data.parcelId} here.` };
      const tag = `[${_orgName(orgId)}]`;
      if (!parcelLocks.canLockParcel(_index, parcel, _ctxActor(ctx))) {
        return { message: `${tag} Only its keyholders or the leaders can lock this parcel.` };
      }
      const result = await setParcelLocked(parcel.id, ctx.data.locked);
      if (result.ok) await _refreshPanel(ctx, orgId);
      return { message: `${tag} ${result.message}` };
    }
  });

  /** Signs and rooms from the stone: checked per parcel, so an owner who leads nothing can use them too. */
  const parcelAction = (id, label, order, schema, may, denied, fn) => R.register({
    ...stone,
    menu: false,
    id,
    label,
    order,
    canSee: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      return Boolean(orgId) && parcelLocks.parcelsOf(_index, orgId).some((p) => may(p, _ctxActor(ctx)));
    },
    schema: { parcelId: { type: 'int', label: 'Parcel number', min: 1, required: true }, ...schema },
    execute: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      const parcel = orgId ? _parcelOfOrg(ctx, orgId) : null;
      if (!parcel) return { message: `No parcel #${ctx.data.parcelId} here.` };
      const tag = `[${_orgName(orgId)}]`;
      if (!may(parcel, _ctxActor(ctx))) return { message: `${tag} ${denied}` };
      const room = ctx.data.roomId ? _room(ctx.data.roomId) : null;
      if (schema.roomId && (!room || room.parcelId !== parcel.id)) return { message: `${tag} That room is not in this parcel.` };
      const result = await fn(ctx, parcel, room);
      if (result.ok) await _refreshPanel(ctx, orgId);
      return { message: `${tag} ${result.message}` };
    }
  });
  const mayRoom = (p, actor) => parcelLocks.canEditRooms(_index, p, actor);
  const ROOM_DENIED = 'Only the owner and the leaders can change its rooms.';
  const roomId = { roomId: { type: 'int', label: 'Room', min: 1, required: true } };
  const roomName = { name: { type: 'string', label: 'Room name', min: 2, max: SIGN_MAX, required: true } };
  const guestNumber = { player: { type: 'int', label: 'Character number', min: 1, max: 5000, required: true } };
  const withGuest = (fn) => async (ctx, parcel, room) => {
    const character = await characterByNumber(ctx.data.player);
    return character ? fn(room.id, character) : no(`No character with number #${ctx.data.player}.`);
  };
  parcelAction('holdstone.parcel_sign', 'Name the doors', 71, {
    name: { type: 'string', label: 'Name on the doors (empty: none)', max: SIGN_MAX, default: '' },
    inside: { type: 'bool', label: 'Interior doors', default: false }
  }, (p, actor) => parcelLocks.canSignParcel(p, actor), 'Only the owner can name these doors.', (ctx, parcel) => setSign(parcel.id, ctx.data.name, { inside: Boolean(ctx.data.inside) }));
  parcelAction('holdstone.room_create', 'Make a room', 72, roomName, mayRoom, ROOM_DENIED, (ctx, parcel) => createRoom(parcel.id, ctx.data.name));
  parcelAction('holdstone.room_rename', 'Rename a room', 73, { ...roomId, ...roomName }, mayRoom, ROOM_DENIED, (ctx, parcel, room) => renameRoom(room.id, ctx.data.name));
  parcelAction('holdstone.room_delete', 'Remove a room', 74, roomId, mayRoom, ROOM_DENIED, (ctx, parcel, room) => deleteRoom(room.id));
  parcelAction('holdstone.room_guest_add', 'Give a room to someone', 75, { ...roomId, ...guestNumber }, mayRoom, ROOM_DENIED, withGuest(addRoomGuest));
  parcelAction('holdstone.room_guest_remove', 'Take a room back', 76, { ...roomId, ...guestNumber }, mayRoom, ROOM_DENIED, withGuest(removeRoomGuest));
  parcelAction('holdstone.room_tool', 'Pick a room\'s doors', 77, roomId, mayRoom, ROOM_DENIED, async (ctx, parcel, room) => {
    startParcelTool(ctx.actorId, parcel.id, room.id);
    return ok(`Room tool on for "${room.name}". Press E on interior doors and containers of "${parcel.name}" to put them in it, then choose "Stop parceling tool".`);
  });

  R.register({
    ...stone,
    id: 'holdstone.parcel_tool',
    menu: false,
    label: 'Parceling tool',
    order: 80,
    canSee: isManager,
    schema: {
      parcelId: { type: 'int', label: 'Parcel number', min: 1, required: true }
    },
    execute: managed(true, async (ctx, orgId, parcel) => {
      startParcelTool(ctx.actorId, parcel.id);
      return ok(`Parceling tool on for "${parcel.name}". Press E on a door or container to add or remove it. ` +
        'Choose "Stop parceling tool" (or /parcel tool off) when done.');
    })
  });

  // ── Parceling tool actions on doors and containers ─────────────────────────
  const tool = {
    module: MODULE_ID,
    target: R.TARGET_TYPES.OBJECT,
    section: 'parcel',
    distance: PARCEL_TOOL_RANGE,
    audit: R.AUDIT_LEVELS.ADMIN
  };
  const toolParcel = (ctx) => {
    const t = _tools.get(ctx.actorId);
    const parcel = t && t.parcelId ? _parcel(t.parcelId) : null;
    if (!parcel) return null;
    return parcelLocks.canManageOrg(_index, parcel.orgId, _ctxActor(ctx)) ? parcel : null;
  };
  const objectHere = (ctx) => {
    const desc = descOf(ctx.target.formId);
    return desc ? _index.objectsByDesc.get(desc) || null : null;
  };
  /** The room the tool is set to, for whoever may change this parcel's rooms. */
  const toolRoom = (ctx) => {
    const t = _tools.get(ctx.actorId);
    const room = t && t.roomId ? _room(t.roomId) : null;
    return room && parcelLocks.canEditRooms(_index, _index.parcels.get(room.parcelId), _ctxActor(ctx)) ? room : null;
  };
  const toolSees = (fn) => async (ctx) => Boolean(toolParcel(ctx)) && !_orgOfTarget(ctx) && fn(ctx);

  R.register({
    ...tool,
    id: 'parcel.add_object',
    label: 'Add to parcel…',
    order: 10,
    canSee: toolSees((ctx) => {
      const o = objectHere(ctx);
      return !o || o.parcelId !== toolParcel(ctx).id;
    }),
    execute: async (ctx) => {
      const parcel = toolParcel(ctx);
      if (!parcel) return { message: '[Parcel] Your parceling tool is off.' };
      const kind = detectKind(ctx.target.formId);
      if (!kind) return { message: '[Parcel] Only doors and containers can be part of a parcel.' };
      const desc = descOf(ctx.target.formId);
      const partnerDesc = kind === 'door' ? findTeleportPartner(ctx.target.formId) : null;
      const result = await addObject(parcel.id, desc, kind, { partnerDesc });
      const room = result.ok ? toolRoom(ctx) : null;
      if (room) return { message: `[Parcel] ${result.message} ${(await setObjectRoom(desc, room.id)).message}` };
      return { message: `[Parcel] ${result.message}` };
    }
  });

  R.register({
    ...tool,
    id: 'parcel.room_add',
    label: 'Put in the room',
    order: 5,
    canSee: async (ctx) => {
      const room = toolRoom(ctx);
      const o = room ? objectHere(ctx) : null;
      return Boolean(o && o.parcelId === room.parcelId && o.roomId !== room.id && o.area !== 'exterior');
    },
    execute: async (ctx) => {
      const room = toolRoom(ctx);
      const o = objectHere(ctx);
      if (!room || !o) return { message: '[Room] Your room tool is off.' };
      return { message: `[Room] ${(await setObjectRoom(o.objectId, room.id)).message}` };
    }
  });

  R.register({
    ...tool,
    id: 'parcel.room_remove',
    label: 'Take out of the room',
    order: 6,
    canSee: async (ctx) => {
      const room = toolRoom(ctx);
      const o = room ? objectHere(ctx) : null;
      return Boolean(o && o.roomId === room.id);
    },
    execute: async (ctx) => {
      const room = toolRoom(ctx);
      const o = objectHere(ctx);
      if (!room || !o || o.roomId !== room.id) return { message: '[Room] That is not in this room.' };
      return { message: `[Room] ${(await setObjectRoom(o.objectId, null)).message}` };
    }
  });

  for (const area of parcelLocks.AREAS) {
    R.register({
      ...tool,
      id: `parcel.count_${area}`,
      label: `Count as an ${area} door`,
      order: 35,
      canSee: toolSees((ctx) => {
        const o = objectHere(ctx);
        return Boolean(o && o.kind === 'door' && o.area !== area && o.parcelId === toolParcel(ctx).id);
      }),
      execute: async (ctx) => {
        const parcel = toolParcel(ctx);
        const o = objectHere(ctx);
        if (!parcel || !o || o.parcelId !== parcel.id) return { message: '[Parcel] That door is not part of this parcel.' };
        return { message: `[Parcel] ${(await setDoorArea(o.objectId, area)).message}` };
      }
    });
  }

  R.register({
    ...tool,
    id: 'parcel.remove_object',
    label: 'Remove from parcel',
    order: 20,
    canSee: toolSees((ctx) => Boolean(objectHere(ctx))),
    execute: async (ctx) => {
      const object = objectHere(ctx);
      const parcel = object ? _parcel(object.parcelId) : null;
      if (!object || !parcel) return { message: '[Parcel] That object is not part of any parcel.' };
      if (!parcelLocks.canManageOrg(_index, parcel.orgId, _ctxActor(ctx))) {
        return { message: '[Parcel] Only the leaders of its organization can change this parcel.' };
      }
      const result = await removeObject(object.objectId);
      return { message: `[Parcel] ${result.message}` };
    }
  });

  R.register({
    ...tool,
    id: 'parcel.toggle_side',
    label: 'Lock this side / make it an exit',
    order: 30,
    canSee: toolSees((ctx) => {
      const o = objectHere(ctx);
      return Boolean(o && o.kind === 'door');
    }),
    execute: async (ctx) => {
      const object = objectHere(ctx);
      const parcel = object ? _parcel(object.parcelId) : null;
      if (!object || !parcel) return { message: '[Parcel] That door is not part of any parcel.' };
      if (!parcelLocks.canManageOrg(_index, parcel.orgId, _ctxActor(ctx))) {
        return { message: '[Parcel] Only the leaders of its organization can change this parcel.' };
      }
      const result = await setObjectLocks(object.objectId, !object.locks);
      return { message: `[Parcel] ${result.message}` };
    }
  });

  const lockMenu = {
    module: MODULE_ID,
    target: R.TARGET_TYPES.OBJECT,
    section: 'lock',
    distance: PARCEL_TOOL_RANGE
  };
  const lockHere = (ctx) => {
    const o = objectHere(ctx);
    return o && o.locks ? o : null;
  };
  const lockActor = (ctx) => ({ ..._ctxActor(ctx), hasKey: (keyFormId) => carries(ctx.actorId, keyFormId) });

  R.register({
    ...lockMenu,
    id: 'parcel.cut_key',
    label: 'Cut a key',
    order: 10,
    canSee: async (ctx) => _keyMenuOpen(ctx.actorId, ctx.target.formId) && parcelLocks.canKeyObject(_index, lockHere(ctx), _ctxActor(ctx)),
    schema: {
      name: { type: 'string', label: 'Name the key', min: 1, max: KEY_NAME_MAX, required: true }
    },
    execute: async (ctx) => {
      const o = lockHere(ctx);
      const result = await cutKey(_ctxActor(ctx), o ? o.objectId : null, ctx.data.name);
      return { message: `[Lock] ${result.message}` };
    }
  });

  R.register({
    ...lockMenu,
    id: 'parcel.fit_lock',
    label: 'Fit a new lock',
    order: 20,
    canSee: async (ctx) => _keyMenuOpen(ctx.actorId, ctx.target.formId) &&
      parcelLocks.canKeyObject(_index, lockHere(ctx), _ctxActor(ctx)) && carries(ctx.actorId, lockItemId()),
    schema: {
      name: { type: 'string', label: 'Name the new key', max: KEY_NAME_MAX, default: '' }
    },
    execute: async (ctx) => {
      const o = lockHere(ctx);
      const result = await fitLock(_ctxActor(ctx), o ? o.objectId : null, ctx.data.name);
      return { message: `[Lock] ${result.message}` };
    }
  });

  parcelLocks.LOCK_TIERS.forEach((t, tier) => {
    if (!t.item) return;
    R.register({
      ...lockMenu,
      id: `parcel.upgrade_lock_${t.name.toLowerCase()}`,
      label: `Upgrade to ${_aLock(tier)}`,
      order: 20 + tier,
      canSee: async (ctx) => _keyMenuOpen(ctx.actorId, ctx.target.formId) &&
        canUpgradeLock(lockHere(ctx), _ctxActor(ctx), tier) && carries(ctx.actorId, tierLockId(tier)),
      execute: async (ctx) => {
        const o = lockHere(ctx);
        const result = await upgradeLock(_ctxActor(ctx), o ? o.objectId : null, tier);
        return { message: `[Lock] ${result.message}` };
      }
    });
  });

  const signer = (ctx) => {
    const o = objectHere(ctx);
    const parcel = o ? _index.parcels.get(o.parcelId) : null;
    return parcel && parcelLocks.canSignParcel(parcel, _ctxActor(ctx)) ? parcel : null;
  };
  const insideDoor = (ctx) => { const o = objectHere(ctx); return Boolean(o && o.area === 'interior'); };

  R.register({
    ...lockMenu,
    id: 'parcel.sign',
    label: 'Name the exterior doors',
    order: 25,
    canSee: async (ctx) => _keyMenuOpen(ctx.actorId, ctx.target.formId) && !insideDoor(ctx) && Boolean(_signColumn && signer(ctx)),
    schema: {
      name: { type: 'string', label: 'Name on the doors (empty: none)', max: SIGN_MAX, default: '' }
    },
    execute: async (ctx) => {
      const parcel = signer(ctx);
      if (!parcel) return { message: '[Sign] Only the owner can name these doors.' };
      const result = await setSign(parcel.id, ctx.data.name);
      return { message: `[Sign] ${result.message}` };
    }
  });

  R.register({
    ...lockMenu,
    id: 'parcel.sign_inside',
    label: 'Name the interior doors',
    order: 25,
    canSee: async (ctx) => _keyMenuOpen(ctx.actorId, ctx.target.formId) && _roomTables && insideDoor(ctx) && Boolean(signer(ctx)),
    schema: {
      name: { type: 'string', label: 'Name on doors outside any room (empty: none)', max: SIGN_MAX, default: '' }
    },
    execute: async (ctx) => {
      const parcel = signer(ctx);
      if (!parcel) return { message: '[Sign] Only the owner can name these doors.' };
      const result = await setSign(parcel.id, ctx.data.name, { inside: true });
      return { message: `[Sign] ${result.message}` };
    }
  });

  const roomable = (ctx) => {
    const o = objectHere(ctx);
    if (!o || o.area === 'exterior') return null;
    return parcelLocks.canEditRooms(_index, _index.parcels.get(o.parcelId), _ctxActor(ctx)) ? o : null;
  };

  R.register({
    ...lockMenu,
    id: 'parcel.room',
    label: 'Set its room',
    order: 26,
    canSee: async (ctx) => _keyMenuOpen(ctx.actorId, ctx.target.formId) && _roomTables && Boolean(roomable(ctx)),
    schema: {
      name: { type: 'string', label: 'Room name, new or existing (empty: none)', max: SIGN_MAX, default: '' }
    },
    execute: async (ctx) => {
      const o = roomable(ctx);
      if (!o) return { message: `[Room] ${ROOM_DENIED}` };
      const name = _cleanSign(ctx.data.name);
      if (!name) return { message: `[Room] ${(await setObjectRoom(o.objectId, null)).message}` };
      if (!_roomNamed(o.parcelId, name)) {
        const made = await createRoom(o.parcelId, name);
        if (!made.ok) return { message: `[Room] ${made.message}` };
      }
      return { message: `[Room] ${(await setObjectRoom(o.objectId, _roomNamed(o.parcelId, name).id)).message}` };
    }
  });

  R.register({
    ...lockMenu,
    id: 'parcel.room_guest',
    label: 'Give this room to someone',
    order: 27,
    canSee: async (ctx) => {
      const o = roomable(ctx);
      return _keyMenuOpen(ctx.actorId, ctx.target.formId) && Boolean(o && o.roomId);
    },
    schema: guestNumber,
    execute: async (ctx) => {
      const o = roomable(ctx);
      if (!o || !o.roomId) return { message: `[Room] ${ROOM_DENIED}` };
      const character = await characterByNumber(ctx.data.player);
      if (!character) return { message: `[Room] No character with number #${ctx.data.player}.` };
      return { message: `[Room] ${(await addRoomGuest(o.roomId, character)).message}` };
    }
  });

  R.register({
    ...lockMenu,
    id: 'parcel.toggle_lock',
    label: 'Lock or unlock',
    order: 30,
    audit: R.AUDIT_LEVELS.TRACE,
    canSee: async (ctx) => _keyMenuOpen(ctx.actorId, ctx.target.formId) && parcelLocks.canLockObject(_index, lockHere(ctx), lockActor(ctx)),
    execute: async (ctx) => {
      const o = lockHere(ctx);
      if (!o || !parcelLocks.canLockObject(_index, o, lockActor(ctx))) return { message: '[Lock] You have no key to this lock.' };
      const result = await setObjectLocked(o.objectId, !o.locked);
      return { message: `[Lock] ${result.message}` };
    }
  });

  R.register({
    ...tool,
    id: 'parcel.stop_tool',
    label: 'Stop parceling tool',
    order: 90,
    audit: R.AUDIT_LEVELS.TRACE,
    canSee: async (ctx) => _tools.has(ctx.actorId),
    execute: async (ctx) => {
      stopTool(ctx.actorId);
      return { message: '[Parcel] Parceling tool off. Doors and containers open normally again.' };
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// UI events (stone panel buttons)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The panel itself only sends `interaction:execute` for its buttons (same
 * pipeline as the menu). `holdstone:close` is accepted so the CEF has a
 * route; nothing else is trusted from it.
 */
async function handleUiEvent(actorId, uiEvent) {
  if (!uiEvent || typeof uiEvent.type !== 'string' || !uiEvent.type.startsWith('holdstone:')) return false;
  if (uiEvent.type === 'holdstone:shown') {
    if (_awaitingShown.has(actorId)) _focusPanel(actorId);
    return true;
  }
  if (uiEvent.type !== 'holdstone:close') return false;
  _stopAwaiting(actorId);
  deps().setBrowserFocus(actorId, false);
  return true;
}

function _stopAwaiting(actorId) {
  const timer = _awaitingShown.get(actorId);
  if (timer !== undefined) deps().clearTimeout(timer);
  _awaitingShown.delete(actorId);
}

/**
 * The menu takes the mouse once the page says it drew it ('holdstone:shown'),
 * like the character select. Focus is dropped first: the client applies
 * browserFocused only when the value changes, so a "true" left over from an
 * earlier menu meant this one opened with no cursor.
 */
function _openPanel(actorId, payload) {
  _stopAwaiting(actorId);
  deps().setBrowserFocus(actorId, false);
  deps().sendModal(actorId, 'holdstone:open', payload);
  _awaitingShown.set(actorId, deps().setTimeout(() => {
    if (_awaitingShown.has(actorId)) _focusPanel(actorId);
  }, SHOWN_TIMEOUT_MS));
}

function _focusPanel(actorId) {
  _stopAwaiting(actorId);
  deps().setBrowserFocus(actorId, true);
}

// ─────────────────────────────────────────────────────────────────────────────
// Staff commands (fallback)
// ─────────────────────────────────────────────────────────────────────────────

function _staffGuard(actorId) {
  const d = deps();
  if (d.isStaff(actorId)) return true;
  d.commands.sendNotification(actorId, 'Staff only. Leaders manage their organization at its stone.');
  return false;
}

function _say(actorId, text) {
  deps().commands.sendNotification(actorId, text);
}

function _reply(actorId, prefix) {
  return (r) => _say(actorId, `[${prefix}] ${r.message}`);
}

function _actorIdFromArg(word) {
  if (!/^0x[0-9a-f]+$/i.test(word || '')) return null;
  return Number.parseInt(word.slice(2), 16);
}

function _characterFromActorArg(word) {
  const actorId = _actorIdFromArg(word);
  const ch = actorId ? deps().commands.getActiveCharacterData(actorId) : null;
  return ch ? { id: ch.characterId, name: `${ch.firstName} ${ch.lastName}`.trim() } : null;
}

const HOLDSTONE_HELP =
  '/holdstone list · /holdstone ranks <stone> · /holdstone addrank <stone> <key> <position> <leader|member> <name> · ' +
  '/holdstone delrank <stone> <key> · /holdstone highking <stone> [name] · /holdstone claim <stone> · /holdstone remove (the stone beside you) · /holdrank <stone> <player#> <rank|none>. ' +
  'Staff place stones from the F8 panel; stones placed in the Creation Kit are switched off at boot.';

const PARCEL_HELP =
  '/parcel list <stone> · /parcel create <stone> <name> · /parcel rename <id> <name> · ' +
  '/parcel lock <id> · /parcel unlock <id> · /parcel delete <id> · /parcel info <id> · ' +
  '/parcel add <id> <formDesc> <door|container> · /parcel remove <formDesc> · /parcel tool <id|off> · ' +
  '/keyholder <id> <player#> · /unkeyholder <id> <player#>';

async function handleHoldstoneCommand(actorId, args) {
  if (!_staffGuard(actorId)) return;
  const [sub, ...rest] = String(args || '').trim().split(/\s+/);
  const reply = _reply(actorId, 'Runestone');
  switch ((sub || '').toLowerCase()) {
    case 'list': {
      const lines = [..._index.orgs.values()].sort((a, b) => a.id.localeCompare(b.id)).map((org) =>
        `${org.id} (${KIND_LABELS[org.kind] || org.kind}${org.baseId ? '' : ', no stone'}): ` +
        `${parcelLocks.membersOf(_index, org.id).length} members, ${parcelLocks.parcelsOf(_index, org.id).length} parcels`);
      _say(actorId, `[Runestone] ${lines.join(' · ') || 'No organizations.'}`);
      return;
    }
    case 'ranks': {
      if (!_org(rest[0])) return reply(_unknownOrg(rest[0]));
      const ranks = parcelLocks.ranksOf(_index, rest[0]);
      return _say(actorId, `[Runestone] ${_orgName(rest[0])}: ${ranks.map((r) => `${r.position} ${r.key} (${r.name}${r.isLeader ? ', leader' : ''})`).join(' < ') || 'no ranks'}`);
    }
    case 'addrank':
      return reply(await addRank(rest[0], rest[1], Number(rest[2]), rest[3] === 'leader', rest.slice(4).join(' ')));
    case 'delrank':
      return reply(await removeRank(rest[0], rest[1]));
    case 'highking':
      return reply(await addHighKingRank(rest[0], rest.slice(1).join(' ') || undefined));
    case 'claim':
      return reply(await claimStone(actorId, rest.join(' ')));
    case 'remove':
      return reply(await removeStoneBeside(actorId));
    default:
      return _say(actorId, HOLDSTONE_HELP);
  }
}

async function handleHoldRankCommand(actorId, args) {
  if (!_staffGuard(actorId)) return;
  const [orgId, actorWord, rankKey] = String(args || '').trim().split(/\s+/);
  const target = _characterFromActorArg(actorWord);
  if (!target) return _say(actorId, 'Usage: /holdrank <stone> <player#> <rank|none>');
  const r = await setMemberRank(actorOf(actorId), orgId, target, rankKey || 'none');
  _say(actorId, `[${_orgName(orgId)}] ${r.message}`);
}

function keyholderCommand(fn, usage) {
  return async (actorId, args) => {
    if (!_staffGuard(actorId)) return;
    const [parcelId, actorWord] = String(args || '').trim().split(/\s+/);
    const character = _characterFromActorArg(actorWord);
    if (!character) return _say(actorId, `Usage: ${usage}`);
    _reply(actorId, 'Parcel')(await fn(Number(parcelId), character));
  };
}

async function handleParcelCommand(actorId, args) {
  const [sub, ...rest] = String(args || '').trim().split(/\s+/);
  const reply = _reply(actorId, 'Parcel');
  const lower = (sub || '').toLowerCase();
  if (lower === 'tool' && (rest[0] || '').toLowerCase() === 'off') {
    stopTool(actorId);
    return _say(actorId, '[Parcel] Parceling tool off.');
  }
  if (!_staffGuard(actorId)) return;
  const id = Number(rest[0]);
  switch (lower) {
    case 'list': {
      if (!_org(rest[0])) return reply(_unknownOrg(rest[0]));
      const parcels = parcelLocks.parcelsOf(_index, rest[0]);
      return _say(actorId, `[Parcel] ${_orgName(rest[0])}: ${parcels.map((p) => `#${p.id} ${p.name} (${p.keyholders.size ? 'owned' : 'vacant'})`).join(' · ') || 'no parcels'}`);
    }
    case 'info': {
      const p = _parcel(id);
      if (!p) return _say(actorId, `[Parcel] No parcel #${rest[0]}.`);
      const objects = parcelLocks.objectsOf(_index, p.id);
      return _say(actorId, `[Parcel] #${p.id} ${p.name} (${p.orgId}) keyholders=${[...p.keyholders].join(',') || 'none'} · ` +
        `${objects.map((o) => `${o.kind}${o.locks ? '' : '(exit)'} ${o.objectId} key=${o.keyIndex ?? '-'} ${o.locked ? 'locked' : 'open'}${o.locks ? ` ${parcelLocks.lockTierOf(o).name}` : ''}`).join(', ') || 'no objects'}`);
    }
    case 'create':
      return reply(await createParcel(rest[0], rest.slice(1).join(' ')));
    case 'rename':
      return reply(await renameParcel(id, rest.slice(1).join(' ')));
    case 'lock':
    case 'unlock':
      return reply(await setParcelLocked(id, lower === 'lock'));
    case 'delete':
      return reply(await deleteParcel(id));
    case 'add':
      return reply(await addObject(id, rest[1], (rest[2] || '').toLowerCase()));
    case 'remove':
      return reply(await removeObject(rest[0]));
    case 'tool': {
      const p = _parcel(id);
      if (!p) return _say(actorId, `[Parcel] No parcel #${rest[0]}.`);
      startParcelTool(actorId, p.id);
      return _say(actorId, `[Parcel] Parceling tool on for "${p.name}". Press E on doors and containers; /parcel tool off when done.`);
    }
    default:
      return _say(actorId, PARCEL_HELP);
  }
}

async function handleTitlesCommand(actorId, args) {
  const arg = String(args || '').trim().replace(/^#/, '');
  let characterId = null;
  let name = 'You';
  if (arg) {
    if (!deps().isStaff(actorId)) return _say(actorId, 'Only staff can see other people\'s titles here.');
    const c = await characterByNumber(arg);
    if (!c) return _say(actorId, `No character #${arg}.`);
    characterId = c.id;
    name = c.name;
  } else {
    const me = deps().commands.getActiveCharacterData(actorId);
    characterId = me ? me.characterId : null;
  }
  const titles = characterId ? titlesOf(characterId) : [];
  _say(actorId, titles.length ? `${name}: ${titles.join(' · ')}` : `${name} hold no titles yet.`);
}

function commandDefs() {
  const wrap = (fn) => (actorId, args) => fn(actorId, args).catch((err) => {
    deps().logger.error('[holdstones] command failed:', err.message);
    _say(actorId, 'Could not complete that. Check the server log.');
  });
  return [
    { name: '/holdstone', hidden: true, handler: wrap(handleHoldstoneCommand), description: '[Staff] List stones and edit their rank ladders', usage: '/holdstone [list|ranks|addrank|delrank]' },
    { name: '/runestone', hidden: true, handler: wrap(handleHoldstoneCommand), description: '[Staff] List stones and edit their rank ladders', usage: '/runestone [list|ranks|addrank|delrank]' },
    { name: '/holdrank', hidden: true, handler: wrap(handleHoldRankCommand), description: '[Staff] Set a player\'s rank at a stone', usage: '/holdrank <stone> <player#> <rank|none>' },
    { name: '/parcel', handler: wrap(handleParcelCommand), description: '[Staff] Manage parcels (doors and containers that lock)', usage: '/parcel [list|create|info|rename|lock|unlock|delete|add|remove|tool]' },
    { name: '/keyholder', handler: wrap(keyholderCommand(addKeyholder, '/keyholder <parcelId> <player#>')), description: '[Staff] Make a player a keyholder of a parcel', usage: '/keyholder <parcelId> <player#>' },
    { name: '/unkeyholder', handler: wrap(keyholderCommand(removeKeyholder, '/unkeyholder <parcelId> <player#>')), description: '[Staff] Take a parcel from a keyholder', usage: '/unkeyholder <parcelId> <player#>' },
    { name: '/titles', handler: wrap(handleTitlesCommand), description: 'Your titles (staff: anyone\'s)', usage: '/titles [player#]' }
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
// Lifecycle
// ─────────────────────────────────────────────────────────────────────────────

async function initialize(overrides = {}) {
  configure(overrides);
  const d = deps();
  rankKits.load();
  try {
    await syncOrganizations();
  } catch (err) {
    d.logger.error('[holdstones] could not sync data/holdstones.json:', err.message);
  }
  await reload();
  try {
    await ensureLocks();
  } catch (err) {
    d.logger.error('[holdstones] could not fit locks (run migration v48):', err.message);
  }
  try {
    const r = await restoreLostStones();
    if (r.exchanged) d.logger.log(`[holdstones] ${r.exchanged} stone(s) exchanged for the stone of their type.`);
    if (r.restored || r.dropped) d.logger.log(`[holdstones] ${r.restored} stone(s) missing from the world put back, ${r.dropped} already replaced by staff.`);
    if (r.failed.length) d.logger.error(`[holdstones] ${r.failed.length} missing stone(s) not put back: ${r.failed.join(', ')}`);
  } catch (err) {
    d.logger.error('[holdstones] could not put missing stones back:', err.message);
  }
  try {
    const r = await listStrayStones();
    if (r.listed || r.doubles) d.logger.log(`[holdstones] ${r.listed} stone(s) missing from the staff panel listed again, ${r.doubles} double(s) taken away.`);
    if (r.unknown.length) d.logger.log(`[holdstones] ${r.unknown.length} stone(s) belong to no one, stand at one and use /holdstone claim <stone> or /holdstone remove: ${r.unknown.join(' · ')}`);
  } catch (err) {
    d.logger.error('[holdstones] could not check the stones in the world:', err.message);
  }
  registerInteractions();
  activationEvents.subscribe(ACTIVATION_SUBSCRIBER, handleActivation);
  if (typeof d.commands.onCharacterRemoved === 'function') d.commands.onCharacterRemoved(stopTool);
  const stones = [..._index.orgs.values()].filter((o) => o.baseId).length;
  retirePluginStones()
    .then((r) => d.logger.log(`[holdstones] stones placed in the Creation Kit: ${r.found} found in the plugins (${r.activators} activators), ${r.recorded} switched off.`))
    .catch((err) => d.logger.error('[holdstones] could not read stones from the plugins:', err.message));
  d.logger.log(`[holdstones] ${_index.orgs.size} organizations (${stones} with a stone), ${_index.parcels.size} parcels, ${_index.objectsByDesc.size} locked objects loaded.`);
}

function shutdown() {
  activationEvents.unsubscribe(ACTIVATION_SUBSCRIBER);
  interactionRegistry.unregisterModule(MODULE_ID);
  _tools.clear();
}

function _resetForTest() {
  _index = parcelLocks.EMPTY_INDEX;
  _tools.clear();
  _keyMenus.clear();
  for (const actorId of [..._awaitingShown.keys()]) _stopAwaiting(actorId);
  _deps = null;
  _stonePluginLower = null;
  _seenStones.clear();
  _boundStones.clear();
  _reloadListeners.clear();
  _signColumn = true;
  _tierColumn = true;
  _roomTables = true;
  _areas.clear();
}

/**
 * A new organization from the staff panel: no restart, no plugin change. It
 * gets the default ladder of its kind and uses the stone of its kind.
 * @returns {Promise<{ok:boolean, message:string, id?:string}>}
 */
async function createOrganization({ name, kind, holdId, parentId } = {}) {
  const { db } = deps();
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 64);
  if (clean.length < 2) return { ok: false, message: 'Give the organization a name.' };
  if (!parcelLocks.ORG_KINDS.includes(kind)) return { ok: false, message: 'Pick what kind of organization it is.' };
  if (!_index) await reload();
  if ([..._index.orgs.values()].some((o) => o.name.toLowerCase() === clean.toLowerCase())) {
    return { ok: false, message: `There is already an organization named ${clean}.` };
  }
  const hold = holdId && _index.holds.has(String(holdId)) ? String(holdId) : null;
  const parent = parentId && _index.orgs.has(String(parentId)) ? String(parentId) : null;
  const stem = clean.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^([0-9])/, 'o_$1').slice(0, 28) || 'org';
  let id = stem;
  // The name of a deleted built-in place brings that place back.
  try { await db.query('DELETE FROM stone_orgs_deleted WHERE id = ?', [stem]); } catch { /* migration v81 not run */ }
  for (let n = 2; _index.orgs.has(id); n++) id = `${stem}_${n}`;
  if (!RANK_KEY_PATTERN.test(id)) return { ok: false, message: 'That name cannot be used.' };
  try {
    await db.query(
      'INSERT INTO stone_orgs (id, name, kind, hold_id, parent_id, base_id) VALUES (?, ?, ?, ?, ?, NULL)',
      [id, clean, kind, hold, parent]
    );
  } catch (err) {
    if (kind !== 'clan' || !/truncated|'kind'/i.test(err.message)) throw err;
    return { ok: false, message: 'Clans need migration v87 on the database.' };
  }
  try { await db.query('UPDATE stone_orgs SET name_from_staff = 1 WHERE id = ?', [id]); } catch { /* migration v63 not run */ }
  const ladder = parcelLocks.DEFAULT_LADDERS[kind] || parcelLocks.DEFAULT_LADDERS.faction;
  for (const [key, rankName, position, leader] of ladder) {
    await db.query(
      'INSERT IGNORE INTO stone_ranks (org_id, rank_key, name, position, is_leader) VALUES (?, ?, ?, ?, ?)',
      [id, key, rankName, position, leader ? 1 : 0]
    );
  }
  try { await db.query('UPDATE stone_orgs SET ladder_version = ? WHERE id = ?', [parcelLocks.LADDER_VERSION, id]); } catch { /* migration v45 not run */ }
  await reload();
  deps().logger.log(`[holdstones] organization ${id} (${clean}, ${kind}) created from the staff panel`);
  return { ok: true, id, message: `${clean} created. Place its stone from here.` };
}

/**
 * Deletes an organization from the staff panel with everything it holds: its
 * stones in the world, ranks, members, parcels with their locks, and what its
 * ranks may make. The nine-hold law, borders and the Council hang on their own
 * organizations, so those stay.
 */
async function deleteOrganization(orgId, accountId = null) {
  if (!_index) await reload();
  const org = _org(String(orgId || ''));
  if (!org) return { ok: false, message: 'Unknown organization.' };
  if (_index.holds.has(org.id)) return { ok: false, message: `${org.name} is a hold: its law, taxes and borders need it. Rename it or remove its stone instead.` };
  if (org.id === COUNCIL_STONE_ORG) return { ok: false, message: `The Council is summoned from ${org.name}, so it cannot be deleted. Remove its stone instead.` };
  const { db, logger } = deps();
  const members = parcelLocks.membersOf(_index, org.id).map((m) => m.characterId);
  const parcels = parcelLocks.parcelsOf(_index, org.id).map((p) => p.id);
  const freed = rankCrafts.onlyFor((r) => r.orgId === org.id).length;
  const stones = (await db.query('SELECT form_id FROM stone_placements WHERE org_id = ?', [org.id])).map((r) => Number(r.form_id) >>> 0);
  const builtIn = Boolean(org.baseId);
  try {
    await _inTransaction(async (q) => {
      // Ranks, members, parcels, stone positions and crafts go with the row.
      if (builtIn) await q('INSERT IGNORE INTO stone_orgs_deleted (id, deleted_by) VALUES (?, ?)', [org.id, accountId]);
      await q('UPDATE repair_sites SET org_id = NULL WHERE org_id = ?', [org.id]);
      await q('DELETE FROM hold_upkeep_log WHERE org_id = ?', [org.id]);
      await q('DELETE FROM hold_upkeep WHERE org_id = ?', [org.id]);
      await q('DELETE FROM stone_orgs WHERE id = ?', [org.id]);
    });
  } catch (err) {
    logger.error(`[holdstones] could not delete ${org.id}:`, err.message);
    return { ok: false, message: /stone_orgs_deleted/i.test(err.message) ? 'Deleting this one needs migration v81 on the database.' : 'Could not delete it. Nothing was changed.' };
  }
  let left = 0;
  for (const id of stones) {
    bindStone(id, null);
    try { _mp().set(id, 'isDisabled', true); } catch { left++; }
  }
  await reload();
  _ranksChanged(members);
  if (freed) _craftsChanged();
  logger.log(`[holdstones] organization ${org.id} (${org.name}) deleted from the staff panel: ${members.length} members, ${parcels.length} parcels, ${stones.length} stones`);
  return {
    ok: true,
    message: `${org.name} is deleted with ${members.length} member(s), ${parcels.length} parcel(s) and ${stones.length} stone(s).` +
      (left ? ` ${left} stone(s) were not in the world.` : '') +
      (freed ? ` ${freed} piece(s) only its ranks could make can be made by anyone again.` : '')
  };
}

/** Renames an organization; the name outlives holdstones.json and restarts (migration v63). */
async function renameOrganization(orgId, name) {
  const { db } = deps();
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 64);
  if (clean.length < 2) return { ok: false, message: 'Give it a name.' };
  if (!_index) await reload();
  const org = _index.orgs.get(String(orgId || ''));
  if (!org) return { ok: false, message: 'Unknown organization.' };
  if ([..._index.orgs.values()].some((o) => o.id !== org.id && o.name.toLowerCase() === clean.toLowerCase())) {
    return { ok: false, message: `There is already an organization named ${clean}.` };
  }
  let kept = true;
  try {
    await db.query('UPDATE stone_orgs SET name = ?, name_from_staff = 1 WHERE id = ?', [clean, org.id]);
  } catch (err) {
    if (!/name_from_staff/i.test(err.message)) throw err;
    await db.query('UPDATE stone_orgs SET name = ? WHERE id = ?', [clean, org.id]);
    kept = false;
  }
  await reload();
  return { ok: true, message: kept ? `${org.name} is now ${clean}.` : `${org.name} is now ${clean} until the next restart (run migration v63 to keep it).` };
}

module.exports = {
  MODULE_ID,
  createOrganization,
  renameOrganization,
  bindStone,
  restoreLostStones,
  listStrayStones,
  claimStone,
  removeStoneBeside,
  genericStoneDesc,
  refreshPanel: (ctx, orgId) => _refreshPanel(ctx, orgId),
  MAX_RANKS_PER_STONE,
  leaderRenameRank,
  leaderAddRank,
  leaderRemoveRank,
  LOCKED_MESSAGE,
  STONES_FILE,
  configure,
  getIndex,
  reload,
  stoneList,
  syncOrganizations,
  normalizeDesc,
  baseDescOf,
  orgOfStoneRef,
  jarlHoldOf,
  titlesOf,
  upgradeLegacyLadders,
  upgradeLadders,
  rankPerksOf,
  wearContext,
  canMake,
  makersOf,
  setRankCrafts,
  leaderSetLeads,
  leaderMoveRank,
  deleteOrganization,
  COUNCIL_STONE_ORG,
  detectKind,
  findTeleportPartner,
  characterByNumber,
  characterNames,
  addRank,
  addHighKingRank,
  removeRank,
  setMemberRank,
  refreshRankEffects,
  leaveStone,
  joinStone,
  createParcel,
  renameParcel,
  addKeyholder,
  removeKeyholder,
  setSign,
  isHeldContainer,
  createRoom,
  renameRoom,
  deleteRoom,
  setObjectRoom,
  setDoorArea,
  addRoomGuest,
  removeRoomGuest,
  parcelView,
  descOf,
  idOfDesc,
  setOwner,
  onReload,
  SIGN_MAX,
  setParcelLocked,
  setObjectLocked,
  takeLockItem,
  allocateKey,
  ensureLocks,
  ensureSeal,
  cutKey,
  fitLock,
  upgradeLock,
  tierLockId,
  keyDesc,
  lockItemId,
  openKeyMenu,
  carries,
  LOCK_ITEM_DESC,
  KEY_COUNT,
  deleteParcel,
  addObject,
  removeObject,
  setObjectLocks,
  startParcelTool,
  stopTool,
  toolOf,
  handleActivation,
  orgPayload,
  registerInteractions,
  handleUiEvent,
  handleHoldstoneCommand,
  handleParcelCommand,
  handleHoldRankCommand,
  commandDefs,
  initialize,
  shutdown,
  _setIndexForTest,
  _resetForTest
};
