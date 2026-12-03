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
 * record field. That side is stored as an exit (`locks = 0`): it is part of
 * the parcel but never blocks, so nobody gets locked inside. A leader can
 * flip any door with "Lock this side" / "Make this side an exit". Reading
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

const MODULE_ID = 'holdstones';
const ACTIVATION_SUBSCRIBER = 'holdstones';
const LOCKED_MESSAGE = "It's locked.";
/** About 5 m: stand at the door or chest you are assigning. */
const PARCEL_TOOL_RANGE = 350;
const STONE_RANGE = 350;
const NAME_MAX = 64;
const RANK_KEY_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
const FORM_DESC_PATTERN = /^[0-9a-f]{1,8}:[^\s:]+\.(esm|esp|esl)$/i;
const STONES_FILE = path.join(__dirname, 'data', 'holdstones.json');
const KIND_LABELS = Object.freeze({ hold: 'Hold', town: 'Town', faction: 'Faction', thanedom: 'Thanedom', council: 'Council' });

let _index = parcelLocks.EMPTY_INDEX;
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
    giveItem: (actorId, characterId, baseId, count, reason) =>
      require('./inventory-service').giveItem(actorId, characterId, baseId, count, reason, MODULE_ID),
    // A rank change changes perks and which uniform may be worn.
    onRankChanged: (characterId, actorId) => {
      try { require('./skills-service').refresh(characterId); } catch { /* skills off */ }
      try { if (actorId) require('./gear-gate-service').recheck(actorId); } catch { /* gate off */ }
    },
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

/** Organization whose stone this placed reference is, or null. */
function orgOfStoneRef(formId) {
  return parcelLocks.orgOfStone(_index, baseDescOf(formId));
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
  const { stones } = stoneList();
  const holdRows = await db.query('SELECT id FROM holds');
  const holdIds = new Set(holdRows.map((r) => String(r.id)));
  for (const s of stones) {
    const seat = s.hold && holdIds.has(s.hold) ? s.hold : null;
    // Another organization holding this activator (renamed id) gives it up.
    await db.query('UPDATE stone_orgs SET base_id = NULL WHERE base_id = ? AND id <> ?', [s.baseId, s.id]);
    await db.query(
      `INSERT INTO stone_orgs (id, name, kind, hold_id, base_id) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), kind = VALUES(kind), hold_id = VALUES(hold_id), base_id = VALUES(base_id)`,
      [s.id, s.name, s.kind, seat, s.baseId]
    );
  }
  // Parents after every organization exists, so order in the file does not matter.
  const known = new Set((await db.query('SELECT id FROM stone_orgs')).map((r) => String(r.id)));
  for (const s of stones) {
    const parent = s.parent && known.has(s.parent) ? s.parent : null;
    if (s.parent && !parent) deps().logger.error(`[holdstones] ${s.id}: parent "${s.parent}" is not an organization; ignored`);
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
// Advisors (staff-granted title; OATHBOUND RP Design)
// ─────────────────────────────────────────────────────────────────────────────

/** Makes a character the Advisor of an organization (or removes their title with orgId null). */
async function setAdvisor(staffAccountId, character, orgId) {
  const { db } = deps();
  if (!character) return no('No such character.');
  if (orgId == null) {
    await db.query('DELETE FROM advisors WHERE character_id = ?', [character.id]);
    await reload();
    return ok(`${character.name} is no longer an Advisor.`);
  }
  const org = _org(orgId);
  if (!org) return no(`Unknown stone "${orgId}".`);
  const previous = await db.query('SELECT character_id FROM advisors WHERE org_id = ?', [org.id]);
  await db.query('DELETE FROM advisors WHERE org_id = ? OR character_id = ?', [org.id, character.id]);
  await db.query('INSERT INTO advisors (character_id, org_id, granted_by_account_id) VALUES (?, ?, ?)', [character.id, org.id, staffAccountId || null]);
  await reload();
  const replaced = previous.length && Number(previous[0].character_id) !== character.id ? ' (replacing the previous Advisor)' : '';
  return ok(`${character.name} is now Advisor of ${org.name}${replaced}.`);
}

/** The organization a character advises, or null. */
function advisorOrgOf(characterId) {
  return (_index.advisors && _index.advisors.get(characterId)) || null;
}

function titlesOf(characterId) {
  return parcelLocks.titlesOf(_index, characterId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Index loading
// ─────────────────────────────────────────────────────────────────────────────

async function reload() {
  const { db } = deps();
  const [holds, orgs, ranks, members, parcels, objects] = await Promise.all([
    db.query('SELECT id, name FROM holds ORDER BY id'),
    db.query('SELECT id, name, kind, hold_id, parent_id, base_id FROM stone_orgs'),
    db.query('SELECT id, org_id, rank_key, name, position, is_leader FROM stone_ranks'),
    db.query('SELECT org_id, character_id, rank_id FROM stone_members'),
    db.query('SELECT id, org_id, hold_id, name, owner_character_id, min_rank_id, locked FROM parcels'),
    db.query('SELECT object_id, parcel_id, kind, locks, partner_object_id FROM parcel_objects')
  ]);
  let advisors = [];
  try {
    advisors = await db.query('SELECT character_id, org_id FROM advisors');
  } catch (err) {
    deps().logger.error('[holdstones] advisors not loaded (run migration v42):', err.message);
  }
  _index = parcelLocks.buildIndex({ holds, orgs, ranks, members, parcels, objects, advisors }, idOfDesc);
  return _index;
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
  const n = Number(number);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  const rows = await deps().db.query(
    "SELECT id, first_name, last_name, char_number FROM characters WHERE char_number = ? AND status = 'approved'",
    [n]
  );
  return rows.length ? { id: Number(rows[0].id), name: `${rows[0].first_name} ${rows[0].last_name}`, number: n } : null;
}

async function characterNames(ids) {
  const unique = [...new Set(ids.filter((id) => Number.isSafeInteger(id)))];
  if (unique.length === 0) return new Map();
  const rows = await deps().db.query(
    `SELECT id, first_name, last_name, char_number FROM characters WHERE id IN (${unique.map(() => '?').join(',')})`,
    unique
  );
  return new Map(rows.map((r) => [Number(r.id), {
    name: `${r.first_name} ${r.last_name}`,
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

async function removeRank(orgId, key) {
  const rank = parcelLocks.findRank(_index, orgId, key);
  if (!rank) return no(`No rank "${key}" in ${_orgName(orgId)}.`);
  // Members holding it are removed by the FK cascade; parcels fall back to owner-only.
  await deps().db.query('DELETE FROM stone_ranks WHERE id = ?', [rank.id]);
  await reload();
  return ok(`${_orgName(orgId)}: rank ${rank.name} removed.`);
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

  const { db } = deps();
  if (removing) {
    await db.query('DELETE FROM stone_members WHERE org_id = ? AND character_id = ?', [orgId, target.id]);
  } else {
    await db.query(
      `INSERT INTO stone_members (org_id, character_id, rank_id) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE rank_id = VALUES(rank_id)`,
      [orgId, target.id, rank.id]
    );
  }
  await reload();
  const text = removing
    ? `${target.name} is no longer a member of ${_orgName(orgId)}.`
    : `${target.name} is now ${rank.name} of ${_orgName(orgId)}.`;
  _notifyCharacter(target.id, `[${_orgName(orgId)}] ${text}`);
  try { deps().onRankChanged(target.id, deps().commands.getActiveActorByCharacterId(target.id)); } catch { /* left */ }
  return ok(text);
}

// ─────────────────────────────────────────────────────────────────────────────
// Rank kits, uniforms and rank perks (data/rank-kits.json, core/rank-kits.js)
// ─────────────────────────────────────────────────────────────────────────────

/** Perk editor ids this character's ranks give. */
function rankPerksOf(characterId) {
  return rankKits.perksFor(parcelLocks.membershipsOf(_index, characterId), (orgId) => parcelLocks.ranksOf(_index, orgId));
}

/** Rank lookups for the uniform gate and the tier bypass. */
function wearContext(characterId) {
  return {
    rankIn: (orgId) => parcelLocks.memberRank(_index, orgId, characterId),
    findRank: (orgId, rankKey) => parcelLocks.findRank(_index, orgId, rankKey)
  };
}

/** May this character wear this piece? (uniform gate) */
function canWearUniform(characterId, desc) {
  const ctx = wearContext(characterId);
  const verdict = rankKits.canWear(desc, ctx.rankIn, ctx.findRank);
  if (verdict.ok) return verdict;
  return { ok: false, orgNames: verdict.orgIds.map(_orgName) };
}

/** Is this piece part of a kit of this character's rank (or a lower one)? */
function isIssuedTo(characterId, desc) {
  const ctx = wearContext(characterId);
  return rankKits.issuedTo(desc, ctx.rankIn, ctx.findRank);
}

function _styleList(orgId, rankKey) {
  return rankKits.stylesOf(orgId, rankKey).map((s) => rankKits.STYLE_LABELS[s]).join(' or ');
}

/**
 * The member draws their rank's kit in one style. Each character gets each
 * rank's kit once, ever: the rank_kit_issues row stays through demotions and
 * leaving, so drawing again or being promoted back gives nothing.
 * @param {{actorId:number, characterId:number}} actor
 */
async function drawKit(actor, orgId, style) {
  if (!_org(orgId)) return _unknownOrg(orgId);
  const rank = parcelLocks.memberRank(_index, orgId, actor.characterId);
  if (!rank) return no(`You hold no rank in ${_orgName(orgId)}.`);
  const styles = rankKits.stylesOf(orgId, rank.key);
  if (!styles.length) return no(`The rank of ${rank.name} has no kit.`);
  if (!styles.includes(style)) return no(`The ${rank.name} kit comes as ${_styleList(orgId, rank.key)}.`);
  const items = [];
  for (const desc of rankKits.kitsOf(orgId, rank.key)[style]) {
    const id = idOfDesc(desc);
    if (id) items.push(id); else deps().logger.error(`[holdstones] kit item ${desc} is not in the load order`);
  }
  if (!items.length) return no('This kit is not available on this server.');
  const { db } = deps();
  const res = await db.query(
    'INSERT IGNORE INTO rank_kit_issues (org_id, character_id, rank_key, style) VALUES (?, ?, ?, ?)',
    [orgId, actor.characterId, rank.key, style]
  );
  if (!res || !res.affectedRows) {
    return no(`You already drew your ${rank.name} kit. Each rank's kit is given once.`);
  }
  let given = 0;
  for (const id of items) {
    try {
      if (await deps().giveItem(actor.actorId, actor.characterId, id >>> 0, 1, `rank_kit:${orgId}:${rank.key}:${style}`)) given++;
    } catch (err) {
      deps().logger.error(`[holdstones] could not give kit item ${(id >>> 0).toString(16)}:`, err.message);
    }
  }
  if (!given) {
    await db.query('DELETE FROM rank_kit_issues WHERE org_id = ? AND character_id = ? AND rank_key = ?', [orgId, actor.characterId, rank.key]);
    return no('The kit could not be handed out. Try again.');
  }
  return ok(`You receive the ${rank.name} kit (${rankKits.STYLE_LABELS[style]}, ${given} pieces).`);
}

async function createParcel(orgId, name, minRankKey = null) {
  const org = _org(orgId);
  if (!org) return _unknownOrg(orgId);
  if (!_validName(name)) return no(`Parcel name must be 2-${NAME_MAX} characters.`);
  let minRank = null;
  if (minRankKey && String(minRankKey).toLowerCase() !== 'none') {
    minRank = parcelLocks.findRank(_index, org.id, minRankKey);
    if (!minRank) return no(`No rank "${minRankKey}" in ${org.name}.`);
  }
  if (parcelLocks.parcelsOf(_index, org.id).some((p) => p.name.toLowerCase() === name.trim().toLowerCase())) {
    return no(`${org.name} already has a parcel named "${name.trim()}".`);
  }
  const result = await deps().db.query(
    'INSERT INTO parcels (org_id, hold_id, name, min_rank_id, locked) VALUES (?, ?, ?, ?, 1)',
    [org.id, org.holdId, name.trim(), minRank ? minRank.id : null]
  );
  await reload();
  const id = result && result.insertId;
  return ok(`Parcel #${id} "${name.trim()}" created for ${org.name}${minRank ? ` (${minRank.name} and above)` : ' (owner and staff only)'}.`, { parcelId: id });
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

/** @param {{id:number, name:string}|null} owner null = no owner */
async function transferParcel(parcelId, owner) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  await deps().db.query('UPDATE parcels SET owner_character_id = ? WHERE id = ?', [owner ? owner.id : null, parcel.id]);
  await reload();
  if (owner) _notifyCharacter(owner.id, `[${_orgName(parcel.orgId)}] You now own parcel "${parcel.name}".`);
  return ok(owner ? `Parcel "${parcel.name}" now belongs to ${owner.name}.` : `Parcel "${parcel.name}" has no owner now.`);
}

async function setParcelMinRank(parcelId, rankKey) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  let rank = null;
  if (rankKey && String(rankKey).toLowerCase() !== 'none') {
    rank = parcelLocks.findRank(_index, parcel.orgId, rankKey);
    if (!rank) return no(`No rank "${rankKey}" in ${_orgName(parcel.orgId)}.`);
  }
  await deps().db.query('UPDATE parcels SET min_rank_id = ? WHERE id = ?', [rank ? rank.id : null, parcel.id]);
  await reload();
  return ok(rank
    ? `Parcel "${parcel.name}" opens for ${rank.name} and above.`
    : `Parcel "${parcel.name}" opens for its owner and staff only.`);
}

async function setParcelLocked(parcelId, locked) {
  const parcel = _parcel(parcelId);
  if (!parcel) return no(`No parcel #${parcelId}.`);
  await deps().db.query('UPDATE parcels SET locked = ? WHERE id = ?', [locked ? 1 : 0, parcel.id]);
  await reload();
  return ok(`Parcel "${parcel.name}" is ${locked ? 'locked' : 'unlocked (open to everyone)'}.`);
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
 * be read and is not already assigned, joins the parcel as an exit.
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
  await db.query(
    `INSERT INTO parcel_objects (object_id, parcel_id, kind, locks, partner_object_id) VALUES (?, ?, ?, 1, ?)
     ON DUPLICATE KEY UPDATE kind = VALUES(kind), locks = 1, partner_object_id = COALESCE(VALUES(partner_object_id), partner_object_id)`,
    [desc, parcel.id, kind, partner]
  );
  let partnerNote = '';
  if (partner && !_index.objectsByDesc.has(partner)) {
    await db.query(
      'INSERT IGNORE INTO parcel_objects (object_id, parcel_id, kind, locks, partner_object_id) VALUES (?, ?, \'door\', 0, ?)',
      [partner, parcel.id, desc]
    );
    partnerNote = ' The other side of this door was added as an exit (never locked).';
  }
  await reload();
  return ok(`${kind === 'door' ? 'Door' : 'Container'} added to parcel "${parcel.name}".${partnerNote}`);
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

function startParcelTool(actorId, parcelId) {
  _tools.set(actorId, { parcelId: Number(parcelId) });
}

function stopTool(actorId) {
  return _tools.delete(actorId);
}

function toolOf(actorId) {
  return _tools.get(actorId) || null;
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

  if (orgOfStoneRef(target)) return openMenu();

  // A stone from Oathbound_Holdstone.esp that no organization owns: the old
  // generic stone (800), or an activator missing from holdstones.json.
  const base = baseDescOf(target);
  if (base && base.toLowerCase().endsWith(`:${STONE_PLUGIN_LOWER()}`)) {
    d.logger.log(`[holdstones] E on a stone whose activator ${base} belongs to no organization (data/holdstones.json)`);
    d.commands.sendNotification(caster, d.isStaff(caster)
      ? `[Holdstone] This stone's activator (${base}) is not in data/holdstones.json.`
      : 'This holdstone is silent. It belongs to no one.');
    return false;
  }

  const tool = _tools.get(caster);
  if (tool && tool.parcelId && !d.commands.getActiveCharacterData(target)) return openMenu();

  const verdict = parcelLocks.checkActivation(_index, target, actorOf(caster));
  if (!verdict.known || verdict.allowed) return undefined;
  d.commands.sendNotification(caster, LOCKED_MESSAGE);
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// Stone panel payload
// ─────────────────────────────────────────────────────────────────────────────

async function orgPayload(orgId, actor, targetId = null) {
  const org = _org(orgId);
  const members = parcelLocks.membersOf(_index, orgId);
  const parcels = parcelLocks.parcelsOf(_index, orgId);
  const names = await characterNames([
    ...members.map((m) => m.characterId),
    ...parcels.map((p) => p.ownerCharacterId)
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
    canManage,
    isStaff: actor.isStaff,
    titles: parcelLocks.titlesOf(_index, actor.characterId),
    allegiances: parcelLocks.membershipsOf(_index, actor.characterId)
      .map((m) => ({ name: m.org.name, kind: KIND_LABELS[m.org.kind] || m.org.kind, rank: m.rank.name })),
    ranks: parcelLocks.ranksOf(_index, orgId).map((r) => ({ key: r.key, name: r.name, position: r.position, isLeader: r.isLeader })),
    members: members.map((m) => ({ name: label(m.characterId), number: (names.get(m.characterId) || {}).number || null, rank: m.rank.name, rankKey: m.rank.key })),
    parcels: parcels.map((p) => {
      const min = p.minRankId != null ? _index.ranks.get(p.minRankId) : null;
      const objects = parcelLocks.objectsOf(_index, p.id);
      return {
        id: p.id,
        name: p.name,
        owner: p.ownerCharacterId != null ? label(p.ownerCharacterId) : null,
        mine: p.ownerCharacterId != null && p.ownerCharacterId === actor.characterId,
        minRank: min ? min.name : null,
        locked: p.locked,
        doors: objects.filter((o) => o.kind === 'door').length,
        containers: objects.filter((o) => o.kind === 'container').length
      };
    })
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Interaction Framework
// ─────────────────────────────────────────────────────────────────────────────

function _orgOfTarget(ctx) {
  return orgOfStoneRef(ctx.target.formId);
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
    if (!orgId) return { message: 'This is not a holdstone.' };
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
      if (!orgId) return { message: 'This is not a holdstone.' };
      _openPanel(ctx.actorId, await orgPayload(orgId, _ctxActor(ctx), ctx.target.formId));
      return { message: null };
    }
  });

  // The Council's ancient magic is tied to the stones: an Advisor (or staff,
  // to test) calls it from the High Hrothgar stone (council-service.js).
  R.register({
    ...stone,
    id: 'council.summon',
    label: 'Summon the Council',
    order: 15,
    canSee: async (ctx) => _orgOfTarget(ctx) === COUNCIL_STONE_ORG &&
      (Boolean(advisorOrgOf(ctx.characterId)) || Boolean(deps().isStaff(ctx.actorId))),
    schema: {
      reason: { type: 'string', label: 'Why do you summon the Council?', min: 3, max: 200, required: true }
    },
    execute: async (ctx) => {
      if (_orgOfTarget(ctx) !== COUNCIL_STONE_ORG) return { message: 'Only the High Hrothgar stone reaches the Council.' };
      const result = await require('./council-service').summon({
        actorId: ctx.actorId,
        characterId: ctx.characterId,
        advisedOrgId: advisorOrgOf(ctx.characterId),
        reason: ctx.data.reason
      });
      return { message: `[Council] ${result.message}` };
    }
  });

  R.register({
    ...stone,
    id: 'holdstone.set_rank',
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
    id: 'holdstone.draw_kit',
    label: "Draw my rank's kit",
    order: 12,
    canSee: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      const rank = orgId ? parcelLocks.memberRank(_index, orgId, ctx.characterId) : null;
      return Boolean(rank) && rankKits.stylesOf(orgId, rank.key).length > 0;
    },
    schema: {
      style: { type: 'enum', label: 'Light armor, heavy armor or clothes', values: [...rankKits.STYLES], default: 'light', required: true }
    },
    execute: async (ctx) => {
      const orgId = _orgOfTarget(ctx);
      if (!orgId) return { message: 'This is not a holdstone.' };
      const result = await drawKit(_ctxActor(ctx), orgId, ctx.data.style);
      return { message: `[${_orgName(orgId)}] ${result.message}` };
    }
  });

  R.register({
    ...stone,
    id: 'holdstone.create_parcel',
    label: 'Create a parcel',
    order: 30,
    canSee: isManager,
    schema: {
      name: { type: 'string', label: 'Parcel name', min: 2, max: NAME_MAX, required: true },
      minRank: { type: 'string', label: 'Minimum rank key (or none)', max: 32, default: 'none' }
    },
    execute: managed(false, (ctx, orgId) => createParcel(orgId, ctx.data.name, ctx.data.minRank))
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

  R.register({
    ...stone,
    id: 'holdstone.transfer_parcel',
    label: 'Transfer a parcel',
    order: 50,
    canSee: isManager,
    schema: {
      parcelId: { type: 'int', label: 'Parcel number', min: 1, required: true },
      owner: { type: 'int', label: 'New owner number (0 = none)', min: 0, max: 5000, required: true }
    },
    execute: managed(true, async (ctx, orgId, parcel) => {
      if (ctx.data.owner === 0) return transferParcel(parcel.id, null);
      const owner = await characterByNumber(ctx.data.owner);
      if (!owner) return no(`No character with number #${ctx.data.owner}.`);
      return transferParcel(parcel.id, owner);
    })
  });

  R.register({
    ...stone,
    id: 'holdstone.parcel_rank',
    label: 'Set parcel minimum rank',
    order: 60,
    canSee: isManager,
    schema: {
      parcelId: { type: 'int', label: 'Parcel number', min: 1, required: true },
      rank: { type: 'string', label: 'Minimum rank key (or none)', min: 2, max: 32, required: true }
    },
    execute: managed(true, (ctx, orgId, parcel) => setParcelMinRank(parcel.id, ctx.data.rank))
  });

  R.register({
    ...stone,
    id: 'holdstone.lock_parcel',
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
        return { message: `${tag} Only the owner or the leaders can lock this parcel.` };
      }
      const result = await setParcelLocked(parcel.id, ctx.data.locked);
      if (result.ok) await _refreshPanel(ctx, orgId);
      return { message: `${tag} ${result.message}` };
    }
  });

  R.register({
    ...stone,
    id: 'holdstone.parcel_tool',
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
      return { message: `[Parcel] ${result.message}` };
    }
  });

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
  return ch ? { id: ch.characterId, name: `${ch.firstName} ${ch.lastName}` } : null;
}

const HOLDSTONE_HELP =
  '/holdstone list · /holdstone ranks <stone> · /holdstone addrank <stone> <key> <position> <leader|member> <name> · ' +
  '/holdstone delrank <stone> <key> · /holdrank <stone> <player#> <rank|none>. ' +
  'Stones are placed in the Creation Kit; new ones are added in gamemode/data/holdstones.json.';

const PARCEL_HELP =
  '/parcel list <stone> · /parcel create <stone> <name> · /parcel rename <id> <name> · /parcel rank <id> <rank|none> · ' +
  '/parcel lock <id> · /parcel unlock <id> · /parcel disown <id> · /parcel delete <id> · /parcel info <id> · ' +
  '/parcel add <id> <formDesc> <door|container> · /parcel remove <formDesc> · /parcel tool <id|off> · /parcelowner <id> <player#>';

async function handleHoldstoneCommand(actorId, args) {
  if (!_staffGuard(actorId)) return;
  const [sub, ...rest] = String(args || '').trim().split(/\s+/);
  const reply = _reply(actorId, 'Holdstone');
  switch ((sub || '').toLowerCase()) {
    case 'list': {
      const lines = [..._index.orgs.values()].sort((a, b) => a.id.localeCompare(b.id)).map((org) =>
        `${org.id} (${KIND_LABELS[org.kind] || org.kind}${org.baseId ? '' : ', no stone'}): ` +
        `${parcelLocks.membersOf(_index, org.id).length} members, ${parcelLocks.parcelsOf(_index, org.id).length} parcels`);
      _say(actorId, `[Holdstone] ${lines.join(' · ') || 'No organizations.'}`);
      return;
    }
    case 'ranks': {
      if (!_org(rest[0])) return reply(_unknownOrg(rest[0]));
      const ranks = parcelLocks.ranksOf(_index, rest[0]);
      return _say(actorId, `[Holdstone] ${_orgName(rest[0])}: ${ranks.map((r) => `${r.position} ${r.key} (${r.name}${r.isLeader ? ', leader' : ''})`).join(' < ') || 'no ranks'}`);
    }
    case 'addrank':
      return reply(await addRank(rest[0], rest[1], Number(rest[2]), rest[3] === 'leader', rest.slice(4).join(' ')));
    case 'delrank':
      return reply(await removeRank(rest[0], rest[1]));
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

async function handleParcelOwnerCommand(actorId, args) {
  if (!_staffGuard(actorId)) return;
  const [parcelId, actorWord] = String(args || '').trim().split(/\s+/);
  const owner = _characterFromActorArg(actorWord);
  if (!owner) return _say(actorId, 'Usage: /parcelowner <parcelId> <player#>');
  _reply(actorId, 'Parcel')(await transferParcel(Number(parcelId), owner));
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
      return _say(actorId, `[Parcel] ${_orgName(rest[0])}: ${parcels.map((p) => `#${p.id} ${p.name}${p.locked ? '' : ' (unlocked)'}`).join(' · ') || 'no parcels'}`);
    }
    case 'info': {
      const p = _parcel(id);
      if (!p) return _say(actorId, `[Parcel] No parcel #${rest[0]}.`);
      const min = p.minRankId != null ? _index.ranks.get(p.minRankId) : null;
      const objects = parcelLocks.objectsOf(_index, p.id);
      return _say(actorId, `[Parcel] #${p.id} ${p.name} (${p.orgId}) owner=${p.ownerCharacterId ?? 'none'} ` +
        `min=${min ? min.key : 'owner only'} ${p.locked ? 'locked' : 'unlocked'} · ` +
        `${objects.map((o) => `${o.kind}${o.locks ? '' : '(exit)'} ${o.objectId}`).join(', ') || 'no objects'}`);
    }
    case 'create':
      return reply(await createParcel(rest[0], rest.slice(1).join(' ')));
    case 'rename':
      return reply(await renameParcel(id, rest.slice(1).join(' ')));
    case 'rank':
      return reply(await setParcelMinRank(id, rest[1]));
    case 'lock':
    case 'unlock':
      return reply(await setParcelLocked(id, lower === 'lock'));
    case 'disown':
      return reply(await transferParcel(id, null));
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

async function handleAdvisorCommand(actorId, args) {
  if (!_staffGuard(actorId)) return;
  const [num, stone] = String(args || '').trim().split(/\s+/);
  const character = await characterByNumber(String(num || '').replace(/^#/, ''));
  if (!character || !stone) return _say(actorId, 'Usage: /advisor <player#> <stone|none> (stones: /holdstone list)');
  const staffChar = deps().commands.getActiveCharacterData(actorId);
  const result = await setAdvisor(staffChar ? staffChar.accountId : null, character, stone.toLowerCase() === 'none' ? null : stone.toLowerCase());
  _say(actorId, `[Council] ${result.message}`);
  if (result.ok) {
    const target = deps().commands.getActiveActorByCharacterId ? deps().commands.getActiveActorByCharacterId(character.id) : null;
    if (target) _say(target, stone.toLowerCase() === 'none' ? '[Council] You are no longer an Advisor.' : `[Council] The Council names you ${titlesOf(character.id)[0]}.`);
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
    { name: '/holdstone', handler: wrap(handleHoldstoneCommand), description: '[Staff] List stones and edit their rank ladders', usage: '/holdstone [list|ranks|addrank|delrank]' },
    { name: '/holdrank', handler: wrap(handleHoldRankCommand), description: '[Staff] Set a player\'s rank at a stone', usage: '/holdrank <stone> <player#> <rank|none>' },
    { name: '/parcel', handler: wrap(handleParcelCommand), description: '[Staff] Manage parcels (doors and containers that lock)', usage: '/parcel [list|create|info|rename|rank|lock|unlock|disown|delete|add|remove|tool]' },
    { name: '/parcelowner', handler: wrap(handleParcelOwnerCommand), description: '[Staff] Give a parcel to a player', usage: '/parcelowner <parcelId> <player#>' },
    { name: '/advisor', handler: wrap(handleAdvisorCommand), description: '[Staff] Make a player the Advisor of a hold, or remove the title', usage: '/advisor <player#> <stone|none>' },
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
  registerInteractions();
  activationEvents.subscribe(ACTIVATION_SUBSCRIBER, handleActivation);
  if (typeof d.commands.onCharacterRemoved === 'function') d.commands.onCharacterRemoved(stopTool);
  const stones = [..._index.orgs.values()].filter((o) => o.baseId).length;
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
  for (const actorId of [..._awaitingShown.keys()]) _stopAwaiting(actorId);
  _deps = null;
  _stonePluginLower = null;
}

module.exports = {
  MODULE_ID,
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
  setAdvisor,
  advisorOrgOf,
  titlesOf,
  upgradeLegacyLadders,
  upgradeLadders,
  rankPerksOf,
  wearContext,
  canWearUniform,
  isIssuedTo,
  drawKit,
  COUNCIL_STONE_ORG,
  detectKind,
  findTeleportPartner,
  characterByNumber,
  addRank,
  removeRank,
  setMemberRank,
  createParcel,
  renameParcel,
  transferParcel,
  setParcelMinRank,
  setParcelLocked,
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
  handleParcelOwnerCommand,
  commandDefs,
  initialize,
  shutdown,
  _setIndexForTest,
  _resetForTest
};
