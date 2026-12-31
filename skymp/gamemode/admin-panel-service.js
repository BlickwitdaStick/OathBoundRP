/**
 * admin-panel-service.js — the F8 staff panel (server side)
 *
 * Four tabs, all staff-only:
 *   Characters  every character (online and offline): #number, name, account,
 *               status, online flag; search; retire with a required reason.
 *   Items       search the item records of the loaded plugins; give N to
 *               yourself or to a player by #number.
 *   Creatures   search NPC/creature records; place one in front of you;
 *               remove the ones placed from this panel.
 *   Players     who is online, by #number; go to, bring here, set gold, kick,
 *               god mode, citizenship, server role; the borders switch.
 *   Holdstones  every organization: where its stones stand, place one here,
 *               rank names, leader ranks, the perks each rank grants, and who
 *               is on the stone at which rank (holdstone-admin.js).
 *
 * The panel is only a faster way to reach powers staff already have. Every
 * action is checked HERE with admin-service.hasPermission, never trusted from
 * the UI, and every action writes audit_logs (through admin-service, which
 * owns the staff actions and their audit lines; spawning lives here because
 * it needs the record index and the world API).
 *
 * Client → server: UI events with the `admin:` prefix (core/ui-event-router).
 * Server → client: the `adminPanelData` property, `{ channels, sentAt }`,
 * carrying every channel last sent (a SkyMP property only replicates its
 * latest value; see the same fix in player-panel-service.sendPanelData).
 * The page handles it in skymp/ui/admin-panel.js (`window.handleAdminPanelData`).
 *
 * F8 (rebindable, `admin.open` in core/keybinds.js) is handled by the client
 * snippet in core/player-shortcuts-service.js, which only opens the panel for
 * players the server marked as staff — non-staff pressing F8 get nothing.
 *
 * Flag: ENABLE_ADMIN_PANEL. Defaults to true when not set (see
 * applyDefaultFlag); set it to false to switch the panel off.
 */

'use strict';

const PROPERTY = 'adminPanelData';
const FLAG = 'ENABLE_ADMIN_PANEL';

const MAX_CHARACTER_ROWS = 100;
const MAX_QUERY_LENGTH = 64;
const MAX_GIVE_COUNT = 1000;
/**
 * Gives from one staff member closer together than this are dropped. A held
 * Enter/Space on the focused Give button clicks it on every key repeat (~35 a
 * second): on 2026-11-21 that gave 1460 Mysticism spell tomes in 41 seconds.
 */
const GIVE_MIN_INTERVAL_MS = 300;
const SPAWN_MIN_INTERVAL_MS = 500;
const MAX_REASON_LENGTH = 500;
const MAX_LIVE_SPAWNS = 50;
/** Creatures listed around a staff member. */
const MAX_NEAR = 15;
const UNITS_PER_METRE = 70;
/** Longer than the server takes to write a change to the world save. */
const SAVE_WAIT_MS = 5000;
/** The base of every player's body. */
const PLAYER_BASE = '7:Skyrim.esm';
/** Creatures one press of Spawn can place. */
const MAX_SPAWN_COUNT = 10;
const SPAWN_DISTANCE = 150;

/** Client snippet for the property: forward each NEW value to the page once. */
// The property keeps its last value with the character, so at login the
// client would see the last session's panel as "new" and open it. The first
// run only records what is already there; later values open the panel.
const UPDATE_OWNER_SNIPPET = `
  if (!ctx.state.adminPanelSeen) {
    ctx.state.adminPanelSeen = true;
    if (ctx.value) { ctx.state.adminPanelSentAt = ctx.value.sentAt; return; }
  }
  if (ctx.value && ctx.value.sentAt !== ctx.state.adminPanelSentAt && ctx.sp && ctx.sp.browser && ctx.sp.browser.executeJavaScript) {
    ctx.state.adminPanelSentAt = ctx.value.sentAt;
    ctx.sp.browser.executeJavaScript('window.handleAdminPanelData && window.handleAdminPanelData(' + JSON.stringify(ctx.value) + ')');
  }
`;

/**
 * A form id sent by the panel. Ids at 0x80000000 and up (light plugins in FE
 * space, spawned references in FF space) reach the server as negative
 * 32-bit numbers, so both forms are accepted and turned unsigned.
 * @returns {number} the unsigned id, or NaN when it is not one
 */
function formIdFrom(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < -0x80000000 || n > 0xffffffff) return NaN;
  return n >>> 0;
}

/** `ENABLE_ADMIN_PANEL` unset → 'true'. An explicit value is left alone. */
function applyDefaultFlag(env = process.env) {
  if (env[FLAG] === undefined || env[FLAG] === '') env[FLAG] = 'true';
  return env[FLAG];
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
}

function escapeLike(text) {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * @param {object} deps
 * @param {{query: Function}} deps.db
 * @param {object} deps.commands      - getActiveCharacterData, listActiveActorIds, getActorByCharacterNumber, getActiveActorByCharacterId, sendNotification, onCharacterRemoved
 * @param {object} deps.admin         - admin-service
 * @param {object} deps.characterNumbers
 * @param {object} deps.recordIndex   - core/plugin-record-index createRecordIndex()
 * @param {object} deps.espm          - core/espm (fallback record lookup)
 * @param {object} [deps.godMode]    - god-mode-service (default: required)
 * @param {object} [deps.borders]    - borders-service (default: required)
 * @param {object} [deps.wildlife]   - wildlife-service (Wildlife tab)
 * @param {() => any} [deps.mpApi]
 * @param {(fn: Function, ms: number) => any} [deps.setTimer]
 */
function createAdminPanel(deps) {
  const { db, commands, admin, characterNumbers, recordIndex, espm } = deps;
  const holdstoneAdmin = deps.holdstoneAdmin || null;
  const repairs = deps.repairs || null;
  const wildlife = deps.wildlife || null;
  const itemRules = deps.itemRules || null;
  const godMode = deps.godMode || require('./god-mode-service');
  const borders = deps.borders || require('./borders-service');
  const mpApi = deps.mpApi || (() => (typeof mp !== 'undefined' ? mp : null));
  const log = deps.log || console;

  /** actorId -> { [channel]: data } */
  const channels = new Map();
  /** formId -> { baseId, name, byActorId, at } — NPCs placed from this panel */
  const spawned = new Map();
  /** Creatures the world was saved with at boot, not looked at yet (adoptLeftovers). */
  let savedIds = [];
  let resultSeq = 0;
  let openSeq = 0;
  const now = deps.now || (() => Date.now());
  /** actorId -> time of the last give accepted from that staff member */
  const lastGiveAt = new Map();
  const lastSpawnAt = new Map();

  // ── permissions ──────────────────────────────────────────────────────────
  function isStaff(actorId) {
    return Boolean(admin.getRole(actorId));
  }

  function capabilities(actorId) {
    return {
      retire: admin.hasPermission(actorId, 'retire_character'),
      giveItem: admin.hasPermission(actorId, 'add_item'),
      spawnNpc: admin.hasPermission(actorId, 'spawn_npc'),
      teleport: admin.hasPermission(actorId, 'teleport'),
      setGold: admin.hasPermission(actorId, 'set_gold'),
      kick: admin.hasPermission(actorId, 'kick'),
      god: admin.hasPermission(actorId, 'god_mode'),
      borders: admin.hasPermission(actorId, 'manage_borders'),
      citizenship: admin.hasPermission(actorId, 'manage_whitelist'),
      roles: admin.hasPermission(actorId, 'manage_staff'),
      holdstones: Boolean(holdstoneAdmin) && admin.hasPermission(actorId, 'manage_holdstones'),
      repairs: Boolean(repairs) && admin.hasPermission(actorId, 'manage_holdstones'),
      wildlife: Boolean(wildlife) && admin.hasPermission(actorId, 'manage_wildlife'),
      itemRules: Boolean(itemRules) && admin.hasPermission(actorId, itemRules.PERMISSION)
    };
  }

  // ── transport ────────────────────────────────────────────────────────────
  function send(actorId, channel, data) {
    const mine = channels.get(actorId) || {};
    mine[channel] = data;
    channels.set(actorId, mine);
    const api = mpApi();
    if (!api) return;
    try {
      api.set(actorId, PROPERTY, JSON.parse(JSON.stringify({ channels: mine, sentAt: Date.now() + Math.random() })));
    } catch (err) {
      log.error(`[admin-panel] Failed to send '${channel}' to 0x${actorId.toString(16)}:`, err.message);
    }
  }

  function result(actorId, ok, message) {
    resultSeq += 1;
    send(actorId, 'result', { ok, message, seq: resultSeq });
    return ok;
  }

  // ── targets ──────────────────────────────────────────────────────────────
  /**
   * '#12' / '12' / 12 → online actorId, or an error message.
   * @returns {{actorId: number} | {error: string}}
   */
  function resolvePlayer(target) {
    const n = characterNumbers.parseCharacterNumber(String(target ?? ''));
    if (n === null) return { error: `"${String(target ?? '').slice(0, 12)}" is not a character number (e.g. 12 or #12).` };
    const actorId = commands.getActorByCharacterNumber(n);
    if (!actorId) return { error: `No one with number #${n} is online.` };
    return { actorId };
  }

  // ── snapshots ────────────────────────────────────────────────────────────
  function npcSpawnAvailability() {
    const api = mpApi();
    if (!api || typeof api.place !== 'function' || typeof api.set !== 'function') {
      return { available: false, reason: 'Spawning is unavailable: this server build does not expose mp.place.' };
    }
    let settings = {};
    try { settings = typeof api.getServerSettings === 'function' ? (api.getServerSettings() || {}) : {}; } catch { settings = {}; }
    // SkyMP treats a missing npcEnabled as false ("Disabling NPCs by default",
    // ScampServer.cpp), so only an explicit true counts as on.
    if (settings.npcEnabled !== true) {
      const why = settings.npcEnabled === false ? 'npcEnabled is false' : 'npcEnabled is not set, which SkyMP treats as off';
      return {
        available: false,
        reason: `NPCs are disabled on this server (${why} in server-settings.json). Creature spawning stays off until NPC support is turned on.`
      };
    }
    return { available: true, reason: null };
  }

  function metaSnapshot(actorId) {
    return {
      role: admin.getRole(actorId),
      can: capabilities(actorId),
      npcSpawn: npcSpawnAvailability(),
      index: recordIndex.status()
    };
  }

  async function playersSnapshot() {
    const rows = [];
    for (const actorId of commands.listActiveActorIds()) {
      const c = commands.getActiveCharacterData(actorId);
      if (!c) continue;
      let citizen = null;
      try { citizen = await borders.isCitizen(actorId); } catch { citizen = null; }
      rows.push({
        citizen,
        number: c.charNumber || null,
        name: `${c.firstName || ''} ${c.lastName || ''}`.trim(),
        characterId: c.characterId,
        accountId: c.accountId,
        staffRole: admin.getRole(actorId) || null,
        god: godMode.isOn(actorId)
      });
    }
    rows.sort((a, b) => (a.number || 1e9) - (b.number || 1e9));
    return { players: rows, bordersOpen: borders.isOpen(), at: Date.now() };
  }

  /**
   * Every character, online or offline, filtered by an optional query:
   * a number matches #number, character id or account id; text matches the
   * character name or the account's Discord name.
   */
  async function searchCharacters({ query, includeRetired } = {}) {
    const q = cleanText(query, MAX_QUERY_LENGTH).replace(/^#/, '');
    const where = [];
    const params = [];
    if (!includeRetired) where.push("c.status <> 'retired'");
    if (/^\d{1,9}$/.test(q)) {
      const n = Number(q);
      where.push('(c.char_number = ? OR c.id = ? OR c.account_id = ?)');
      params.push(n, n, n);
    } else if (q) {
      const like = `%${escapeLike(q)}%`;
      where.push("(CONCAT(c.first_name, ' ', c.last_name) LIKE ? OR d.username LIKE ?)");
      params.push(like, like);
    }
    const sql =
      'SELECT c.id, c.char_number, c.first_name, c.last_name, c.status, c.account_id, d.username AS account_name ' +
      'FROM characters c ' +
      'LEFT JOIN (SELECT account_id, MIN(username) AS username FROM discord_identities GROUP BY account_id) d ON d.account_id = c.account_id ' +
      (where.length ? `WHERE ${where.join(' AND ')} ` : '') +
      'ORDER BY c.char_number IS NULL, c.char_number, c.id ' +
      `LIMIT ${MAX_CHARACTER_ROWS + 1}`;
    const rows = await db.query(sql, params);
    const list = (rows || []).slice(0, MAX_CHARACTER_ROWS).map((r) => ({
      characterId: r.id,
      number: r.char_number === null || r.char_number === undefined ? null : Number(r.char_number),
      name: `${r.first_name || ''} ${r.last_name || ''}`.trim(),
      status: r.status,
      accountId: r.account_id,
      accountName: r.account_name || null,
      online: Boolean(commands.getActiveActorByCharacterId(r.id))
    }));
    return { query: q, includeRetired: Boolean(includeRetired), characters: list, more: (rows || []).length > MAX_CHARACTER_ROWS };
  }

  // ── actions ──────────────────────────────────────────────────────────────
  async function open(actorId) {
    if (!isStaff(actorId)) {
      commands.sendNotification(actorId, 'Staff only.');
      send(actorId, 'meta', { denied: true });
      const api = mpApi();
      if (api) { try { api.set(actorId, 'browserFocused', false); } catch { /* ignore */ } }
      return false;
    }
    // `openSeq` tells the page "open now" (F8 already opened it locally;
    // /adminpanel relies on this). Later meta updates keep the same value, so
    // they never reopen a panel the staff member closed.
    openSeq += 1;
    const seq = openSeq;
    send(actorId, 'meta', { ...metaSnapshot(actorId), openSeq: seq });
    send(actorId, 'players', await playersSnapshot());
    send(actorId, 'spawned', await spawnedSnapshot(actorId));
    send(actorId, 'characters', await searchCharacters({}));
    if (capabilities(actorId).holdstones) await sendHoldstones(actorId);
    if (capabilities(actorId).wildlife) sendWildlife(actorId);
    // Build the record index in the background; tell the page when it is ready.
    if (recordIndex.status().status === 'idle') {
      recordIndex.get().then(() => {
        if (channels.has(actorId)) send(actorId, 'meta', { ...metaSnapshot(actorId), openSeq: seq });
      }).catch(() => {});
    }
    return true;
  }

  function close(actorId) {
    channels.delete(actorId);
    const api = mpApi();
    if (api) {
      try { api.set(actorId, 'browserFocused', false); } catch (err) {
        log.error('[admin-panel] Failed to release browser focus:', err.message);
      }
    }
  }

  async function retire(actorId, data) {
    if (!admin.hasPermission(actorId, 'retire_character')) {
      return result(actorId, false, 'Permission denied: retiring characters needs admin.');
    }
    const reason = cleanText(data && data.reason, MAX_REASON_LENGTH);
    if (!reason) return result(actorId, false, 'A reason is required to retire a character.');
    const out = await admin.retireCharacterById(actorId, data && data.characterId, reason);
    if (!out.ok) return result(actorId, false, out.error);
    send(actorId, 'characters', await searchCharacters(data && data.list ? data.list : {}));
    return result(actorId, true, `${out.name} was retired${out.wasOnline ? ' and will be kicked' : ''}.`);
  }

  /** People of towns and roads: not in the spawn list, still found by their exact FormID. */
  async function peacefulNpcs() {
    if (!deps.peacefulBases) return undefined;
    try {
      const index = await recordIndex.get();
      return index ? await deps.peacefulBases(index.entries.filter((e) => e.type === 'NPC_').map((e) => e.id)) : undefined;
    } catch (err) {
      log.error('[admin-panel] the spawn list still has peaceful NPCs:', err.message);
      return undefined;
    }
  }

  async function searchRecords(actorId, data, kind) {
    const permission = kind === 'items' ? 'add_item' : 'spawn_npc';
    if (!admin.hasPermission(actorId, permission)) {
      return result(actorId, false, 'Permission denied.');
    }
    const query = cleanText(data && data.query, MAX_QUERY_LENGTH);
    const allTypes = kind === 'items' ? require('./core/plugin-record-index').ITEM_TYPES : require('./core/plugin-record-index').NPC_TYPES;
    const wanted = data && typeof data.type === 'string' && allTypes.includes(data.type) ? [data.type] : allTypes;
    const offset = Number.isSafeInteger(Number(data && data.offset)) && Number(data.offset) > 0 ? Number(data.offset) : 0;
    const omit = kind === 'creatures' ? await peacefulNpcs() : undefined;
    const page = await recordIndex.searchPage({ query, types: wanted, offset, omit });
    let results = page ? page.results : null;
    let note = null;
    if (results === null) {
      // No index (plugins unreadable): a hex FormID still works through espm.
      results = [];
      const st = recordIndex.status();
      note = `Search by name is unavailable (${st.error || st.status}). You can still type a FormID like 0x00012eb7.`;
      const hex = /^(0x)?([0-9a-f]{1,8})$/i.exec(query);
      if (hex) {
        const baseId = parseInt(hex[2], 16);
        const rec = espm.lookup(baseId);
        if (rec.existe && wanted.includes(rec.type)) {
          results.push({ baseId, idHex: `0x${baseId.toString(16).padStart(8, '0')}`, type: rec.type, name: rec.editorId || query, editorId: rec.editorId, plugin: null });
        }
      }
    }
    send(actorId, kind, {
      query,
      type: wanted.length === 1 ? wanted[0] : 'all',
      results,
      total: page ? page.total : results.length,
      offset: page ? page.offset : 0,
      pageSize: page ? page.limit : Math.max(results.length, 1),
      note
    });
    return true;
  }

  async function giveItem(actorId, data) {
    if (!admin.hasPermission(actorId, 'add_item')) {
      return result(actorId, false, 'Permission denied: giving items needs admin.');
    }
    const baseId = formIdFrom(data && data.baseId);
    if (!Number.isSafeInteger(baseId) || baseId <= 0 || baseId > 0xffffffff) return result(actorId, false, 'Invalid item.');
    const count = Number(data && data.count);
    if (!Number.isInteger(count) || count < 1 || count > MAX_GIVE_COUNT) {
      return result(actorId, false, `Count must be a whole number from 1 to ${MAX_GIVE_COUNT}.`);
    }
    let targetActorId = actorId;
    const target = data && data.target;
    if (target !== undefined && target !== null && target !== '' && target !== 'self') {
      const r = resolvePlayer(target);
      if (r.error) return result(actorId, false, r.error);
      targetActorId = r.actorId;
    }
    const t = now();
    const prev = lastGiveAt.get(actorId);
    if (prev !== undefined && t - prev < GIVE_MIN_INTERVAL_MS) {
      // No result banner: a repeat flood would only replace the real one.
      return false;
    }
    lastGiveAt.set(actorId, t);
    const ok = await admin.giveItemAdmin(actorId, targetActorId, baseId, count);
    const who = targetActorId === actorId ? 'you' : `#${commands.getActiveCharacterData(targetActorId)?.charNumber ?? '?'}`;
    return result(actorId, Boolean(ok), ok ? `Gave ${count} × 0x${baseId.toString(16)} to ${who}.` : 'The item was not given (see the notice).');
  }

  async function spawnNpc(actorId, data) {
    if (!admin.hasPermission(actorId, 'spawn_npc')) {
      return result(actorId, false, 'Permission denied: spawning creatures needs admin.');
    }
    const availability = npcSpawnAvailability();
    if (!availability.available) return result(actorId, false, availability.reason);
    if (spawned.size >= MAX_LIVE_SPAWNS) {
      return result(actorId, false, `There are already ${MAX_LIVE_SPAWNS} spawned creatures. Remove some first.`);
    }
    const baseId = formIdFrom(data && data.baseId);
    if (!Number.isSafeInteger(baseId) || baseId <= 0 || baseId > 0xffffffff) return result(actorId, false, 'Invalid creature.');

    // Only an NPC_ record can be placed as an actor. Confirmed by the index or
    // by the espm lookup; "cannot tell" refuses (placing a wrong record type
    // creates a stray object, not a creature).
    const indexed = await recordIndex.findById(baseId);
    const rec = indexed ? { type: indexed.type, name: indexed.name } : (() => {
      const r = espm.lookup(baseId);
      return r.existe ? { type: r.type, name: r.editorId } : null;
    })();
    if (!rec) return result(actorId, false, `0x${baseId.toString(16)} is not a record in the loaded plugins.`);
    if (rec.type !== 'NPC_') return result(actorId, false, `0x${baseId.toString(16)} is a ${rec.type}, not an NPC or creature.`);
    const wanted = data && data.count !== undefined && data.count !== null && data.count !== '' ? Number(data.count) : 1;
    if (!Number.isInteger(wanted) || wanted < 1 || wanted > MAX_SPAWN_COUNT) {
      return result(actorId, false, `Count must be 1 to ${MAX_SPAWN_COUNT}.`);
    }
    const count = Math.min(wanted, MAX_LIVE_SPAWNS - spawned.size);

    const t = now();
    const prev = lastSpawnAt.get(actorId);
    if (prev !== undefined && t - prev < SPAWN_MIN_INTERVAL_MS) return false;
    lastSpawnAt.set(actorId, t);

    const api = mpApi();
    const loc = api.get(actorId, 'locationalData');
    if (!loc || !Array.isArray(loc.pos)) return result(actorId, false, 'Could not read your position.');
    const angle = Array.isArray(loc.rot) ? Number(loc.rot[2]) || 0 : 0;
    const rad = (angle * Math.PI) / 180;
    const placedIds = [];
    let failure = null;
    for (let i = 0; i < count; i++) {
      // One in front of you; more spread in an arc, 25 degrees apart.
      const a = rad + ((i - (count - 1) / 2) * 25 * Math.PI) / 180;
      const pos = [loc.pos[0] + Math.sin(a) * SPAWN_DISTANCE, loc.pos[1] + Math.cos(a) * SPAWN_DISTANCE, loc.pos[2]];
      try {
        const placed = api.place(baseId);
        const formId = typeof placed === 'number' ? placed : (placed && placed.desc && typeof api.getIdFromDesc === 'function' ? api.getIdFromDesc(placed.desc) : null);
        if (!Number.isInteger(formId)) throw new Error('mp.place returned no form id');
        api.set(formId, 'locationalData', { pos, rot: [0, 0, (angle + 180) % 360], cellOrWorldDesc: loc.cellOrWorldDesc });
        spawned.set(formId, { baseId, name: rec.name, byActorId: actorId, at: Date.now() });
        placedIds.push(formId);
      } catch (err) {
        log.error(`[admin-panel] Spawn of 0x${baseId.toString(16)} failed:`, err.message);
        failure = err.message;
        break;
      }
    }
    if (!placedIds.length) return result(actorId, false, `Spawning failed: ${failure}`);

    const me = commands.getActiveCharacterData(actorId);
    const forms = placedIds.map((id) => `0x${id.toString(16)}`).join(',');
    await admin.auditLog(me?.accountId, null, 'staff:spawnNpc',
      `role=${admin.getRole(actorId)} baseId=0x${baseId.toString(16)} formId=${forms} count=${placedIds.length} cell=${loc.cellOrWorldDesc} pos=${loc.pos.map((v) => Math.round(v)).join(',')}`);
    log.log(`[admin-panel] ${actorId.toString(16)} (${admin.getRole(actorId)}) spawned ${placedIds.length} x 0x${baseId.toString(16)} as ${forms}`);
    send(actorId, 'spawned', await spawnedSnapshot(actorId));
    const what = rec.name || `0x${baseId.toString(16)}`;
    if (placedIds.length === 1 && count === 1) return result(actorId, true, `Spawned ${what} in front of you.`);
    const short = placedIds.length < wanted ? ` (${failure ? `failed after ${placedIds.length}: ${failure}` : `the limit is ${MAX_LIVE_SPAWNS} live`})` : '';
    return result(actorId, true, `Spawned ${placedIds.length} x ${what} in front of you${short}.`);
  }

  function getProp(id, name) {
    try { return mpApi().get(id, name); } catch { return undefined; }
  }

  /** Read once at boot, before anyone can place something new. */
  function readSaved() {
    try { savedIds = Array.from(mpApi().getAllForms(0xff) || [], (id) => id >>> 0); } catch { savedIds = []; }
  }

  /** The creature's base id, or 0 for anything else: a player's body, an object, one that is gone. */
  function creatureBase(id) {
    if (getProp(id, 'type') !== 'MpActor' || getProp(id, 'appearance') || commands.getActiveCharacterData(id)) return 0;
    const desc = getProp(id, 'baseDesc');
    if (!desc || desc === PLAYER_BASE) return 0;
    try { return mpApi().getIdFromDesc(desc) >>> 0; } catch { return 0; }
  }

  /** Summons, tamed animals, dungeon creatures and disguises are looked after by their own services. */
  function isLookedAfter(id) {
    const summon = getProp(id, 'obSummon');
    const animal = getProp(id, 'obTamed');
    return Boolean((summon && summon.owner) || (animal && animal.id) || getProp(id, 'obDungeonSpawn') || getProp(id, 'obDisguiseShell'));
  }

  async function nameOf(baseId) {
    try {
      const r = await recordIndex.findById(baseId);
      if (r && (r.name || r.editorId)) return r.name || r.editorId;
    } catch { /* the record itself, below */ }
    const r = espm.lookup(baseId);
    return (r && r.editorId) || null;
  }

  /** What was spawned from this panel before a restart is still in the world: back on the list. */
  async function adoptLeftovers() {
    const ids = savedIds;
    savedIds = [];
    for (const id of ids) {
      const baseId = spawned.has(id) ? 0 : creatureBase(id);
      if (!baseId || isLookedAfter(id)) continue;
      spawned.set(id, { baseId, name: await nameOf(baseId), byActorId: null, at: null });
    }
  }

  /** Metres from a staff member and how far above them, or null in another cell. */
  function wayTo(actorId, id) {
    const from = getProp(actorId, 'locationalData');
    const to = getProp(id, 'locationalData');
    if (!from || !to || !Array.isArray(from.pos) || !Array.isArray(to.pos) || from.cellOrWorldDesc !== to.cellOrWorldDesc) return null;
    return {
      metres: Math.round(Math.hypot(to.pos[0] - from.pos[0], to.pos[1] - from.pos[1]) / UNITS_PER_METRE),
      above: Math.round((to.pos[2] - from.pos[2]) / UNITS_PER_METRE)
    };
  }

  const byDistance = (a, b) => (a.way ? a.way.metres : Infinity) - (b.way ? b.way.metres : Infinity);

  /** The creatures spawned from this panel, and the ones the server has around this staff member. */
  async function spawnedSnapshot(actorId) {
    await adoptLeftovers();
    const list = [...spawned.entries()].map(([formId, s]) => ({
      formId, formIdHex: `0x${formId.toString(16)}`, baseIdHex: `0x${s.baseId.toString(16)}`, name: s.name || null, at: s.at, way: wayTo(actorId, formId)
    })).sort(byDistance);
    const near = [];
    for (const raw of getProp(actorId, 'actorNeighbors') || []) {
      const formId = raw >>> 0;
      const baseId = spawned.has(formId) ? 0 : creatureBase(formId);
      if (!baseId) continue;
      near.push({ formId, formIdHex: `0x${formId.toString(16)}`, baseId, way: wayTo(actorId, formId), dead: Boolean(getProp(formId, 'isDead')), world: formId < 0xff000000 });
    }
    near.sort(byDistance).splice(MAX_NEAR);
    for (const n of near) n.name = await nameOf(n.baseId);
    return { list, near };
  }

  /** A creature of the world that wandered off goes back to where it is placed. */
  async function sendHome(actorId, data) {
    if (!admin.hasPermission(actorId, 'spawn_npc')) return result(actorId, false, 'Permission denied.');
    const formId = formIdFrom(data && data.formId);
    if (!(formId > 0 && formId < 0xff000000) || !creatureBase(formId)) return result(actorId, false, 'That is not a creature of the world.');
    const home = getProp(formId, 'spawnPoint');
    if (!home || !Array.isArray(home.pos)) return result(actorId, false, 'Its place is not known.');
    const was = getProp(formId, 'locationalData');
    try { mpApi().set(formId, 'locationalData', home); } catch (err) { return result(actorId, false, `Could not move it: ${err.message}`); }
    const me = commands.getActiveCharacterData(actorId);
    await admin.auditLog(me?.accountId, null, 'staff:npcHome', `role=${admin.getRole(actorId)} formId=0x${formId.toString(16)} from=${was && Array.isArray(was.pos) ? was.pos.map((v) => Math.round(v)).join(',') : '?'}`);
    send(actorId, 'spawned', await spawnedSnapshot(actorId));
    return result(actorId, true, 'Sent back to its place.');
  }

  /**
   * destroyActor alone leaves the saved copy, and the creature is back after a
   * restart. Delete marks the copy; the body goes once that is on the disk.
   */
  function removeForGood(formId) {
    const api = mpApi();
    if (typeof api.callPapyrusFunction !== 'function') { api.destroyActor(formId); return; }
    api.callPapyrusFunction('method', 'ObjectReference', 'Delete', { type: 'form', desc: api.getDescFromId(formId) }, []);
    const timer = setTimeout(() => { try { api.destroyActor(formId); } catch { /* already gone */ } }, SAVE_WAIT_MS);
    if (timer.unref) timer.unref();
  }

  async function despawnNpc(actorId, data) {
    if (!admin.hasPermission(actorId, 'spawn_npc')) {
      return result(actorId, false, 'Permission denied.');
    }
    const formId = formIdFrom(data && data.formId);
    const entry = spawned.get(formId);
    if (!entry) return result(actorId, false, 'Only creatures spawned from this panel can be removed here.');
    try {
      removeForGood(formId);
    } catch (err) {
      return result(actorId, false, `Could not remove it: ${err.message}`);
    }
    spawned.delete(formId);
    const me = commands.getActiveCharacterData(actorId);
    await admin.auditLog(me?.accountId, null, 'staff:despawnNpc',
      `role=${admin.getRole(actorId)} baseId=0x${entry.baseId.toString(16)} formId=0x${formId.toString(16)}`);
    send(actorId, 'spawned', await spawnedSnapshot(actorId));
    return result(actorId, true, 'Removed.');
  }

  async function playerAction(actorId, type, data) {
    const r = resolvePlayer(data && data.number);
    if (r.error) return result(actorId, false, r.error);
    const target = r.actorId;
    const label = `#${commands.getActiveCharacterData(target)?.charNumber ?? '?'}`;
    let ok;
    switch (type) {
      case 'admin:players:goto':
        if (target === actorId) return result(actorId, false, 'That is you.');
        ok = await admin.teleportTo(actorId, target);
        return result(actorId, Boolean(ok), ok ? `Went to ${label}.` : 'Permission denied.');
      case 'admin:players:bring':
        if (target === actorId) return result(actorId, false, 'That is you.');
        ok = await admin.bringPlayer(actorId, target);
        return result(actorId, Boolean(ok), ok ? `Brought ${label} to you.` : 'Permission denied.');
      case 'admin:players:setgold': {
        const amount = Number(data && data.amount);
        if (!Number.isSafeInteger(amount) || amount < 0) return result(actorId, false, 'Gold must be a whole number, 0 or more.');
        ok = await admin.setGold(actorId, target, amount);
        return result(actorId, Boolean(ok), ok ? `${label} now has ${amount} gold.` : 'Gold was not changed.');
      }
      case 'admin:players:kick': {
        const reason = cleanText(data && data.reason, MAX_REASON_LENGTH);
        if (!reason) return result(actorId, false, 'A reason is required to kick.');
        if (target === actorId) return result(actorId, false, 'That is you.');
        ok = await admin.kickPlayer(actorId, target, reason);
        return result(actorId, Boolean(ok), ok ? `${label} will be kicked.` : 'Permission denied.');
      }
      case 'admin:players:citizen': {
        const r = await borders.setCitizen(actorId, target, Boolean(data && data.on));
        if (!r.ok) return result(actorId, false, r.error);
        send(actorId, 'players', await playersSnapshot());
        return result(actorId, true, `${label} ${r.on ? 'is now a citizen' : 'is no longer a citizen'}.`);
      }
      case 'admin:players:role': {
        const r = await borders.setRole(actorId, target, data && data.role);
        if (!r.ok) return result(actorId, false, r.error);
        send(actorId, 'players', await playersSnapshot());
        return result(actorId, true, `${label}: ${r.role === 'none' ? 'role taken away' : `now ${r.role}`}.`);
      }
      case 'admin:players:god': {
        const r = await godMode.setGodMode(actorId, target, undefined);
        if (!r.ok) return result(actorId, false, r.error);
        send(actorId, 'players', await playersSnapshot());
        const who = target === actorId ? 'You are' : `${label} is`;
        return result(actorId, true, `${who} ${r.on ? 'invulnerable now (god mode on)' : 'no longer invulnerable (god mode off)'}.`);
      }
      default:
        return false;
    }
  }

  // ── repairs and upkeep ─────────────────────────────────────────────────
  function sendRepairs(actorId) {
    if (!repairs) return;
    try {
      send(actorId, 'repairs', repairs.adminSnapshot());
    } catch (err) {
      log.error('[admin-panel] repairs snapshot failed:', err.message);
      send(actorId, 'repairs', { holds: [], sites: [], error: err.message, at: Date.now() });
    }
  }

  async function repairsAction(actorId, type, data) {
    if (!repairs) return result(actorId, false, 'Repairs are off on this server.');
    if (!admin.hasPermission(actorId, 'manage_holdstones')) return result(actorId, false, 'Permission denied: repairs need admin.');
    const orgId = typeof data.orgId === 'string' ? data.orgId : '';
    let r;
    switch (type) {
      case 'admin:repairs:condition':
        r = await repairs.setCondition(orgId, Number(data.value));
        break;
      case 'admin:repairs:pause':
        r = await repairs.setPaused(orgId, Boolean(data.paused));
        break;
      case 'admin:repairs:close':
        r = await repairs.setClosed(orgId, Boolean(data.closed));
        break;
      case 'admin:repairs:tally':
        r = await repairs.tallyNow(orgId);
        break;
      case 'admin:repairs:lockbox':
        r = repairs.startLockboxPick(actorId, orgId);
        break;
      case 'admin:repairs:site': {
        const changes = {};
        if ('orgId' in data) changes.orgId = data.orgId ? String(data.orgId) : null;
        if ('tier' in data) changes.tier = Number(data.tier);
        if ('name' in data) changes.name = cleanText(data.name, 80);
        if ('repaired' in data) changes.repaired = Boolean(data.repaired);
        r = await repairs.updateSite(Number(data.siteId), changes);
        break;
      }
      case 'admin:repairs:goto': {
        if (!admin.hasPermission(actorId, 'teleport')) return result(actorId, false, 'Permission denied: teleport.');
        const where = repairs.siteLocation(Number(data.siteId));
        if (!where || !where.pos) return result(actorId, false, 'That site has no position yet.');
        const api = mpApi();
        try { api.set(actorId, 'locationalData', { cellOrWorldDesc: where.cellOrWorldDesc, pos: [where.pos[0] + 120, where.pos[1], where.pos[2]], rot: [0, 0, 270] }); } catch (err) { return result(actorId, false, `Could not move you: ${err.message}`); }
        r = { ok: true, message: 'Moved you to the site.' };
        break;
      }
      default:
        return false;
    }
    result(actorId, r.ok, r.message);
    if (r.ok) sendRepairs(actorId);
    return true;
  }

  // ── holdstones ─────────────────────────────────────────────────────────
  async function sendHoldstones(actorId) {
    if (!holdstoneAdmin) return;
    try {
      send(actorId, 'holdstones', await holdstoneAdmin.snapshot());
    } catch (err) {
      log.error('[admin-panel] holdstones snapshot failed:', err.message);
      send(actorId, 'holdstones', { orgs: [], perks: [], error: err.message, at: Date.now() });
    }
  }

  async function holdstoneAction(actorId, type, data) {
    if (!holdstoneAdmin) return result(actorId, false, 'Holdstones are off on this server.');
    if (!admin.hasPermission(actorId, 'manage_holdstones')) return result(actorId, false, 'Permission denied: holdstones need admin.');
    const me = commands.getActiveCharacterData(actorId);
    const orgId = typeof data.orgId === 'string' ? data.orgId : '';
    const rankKey = typeof data.rankKey === 'string' ? data.rankKey : '';
    let r;
    switch (type) {
      case 'admin:holdstones:place':
        r = await holdstoneAdmin.place(actorId, orgId, me?.accountId);
        break;
      case 'admin:holdstones:org:create':
        r = await require('./holdstone-service').createOrganization({
          name: cleanText(data.name, 64),
          kind: typeof data.kind === 'string' ? data.kind : '',
          holdId: typeof data.holdId === 'string' ? data.holdId : null,
          parentId: typeof data.parentId === 'string' ? data.parentId : null
        });
        break;
      case 'admin:holdstones:org:rename':
        r = await require('./holdstone-service').renameOrganization(orgId, cleanText(data.name, 64));
        break;
      case 'admin:holdstones:org:delete':
        r = await require('./holdstone-service').deleteOrganization(orgId, me?.accountId);
        break;
      case 'admin:holdstones:rank:crafts':
        r = await holdstoneAdmin.setCrafts(orgId, rankKey, data.add, data.remove);
        break;
      case 'admin:holdstones:remove':
        r = await holdstoneAdmin.removePlacement(formIdFrom(data.formId));
        break;
      case 'admin:holdstones:goto': {
        if (!admin.hasPermission(actorId, 'teleport')) return result(actorId, false, 'Permission denied.');
        const where = await holdstoneAdmin.stoneLocation(formIdFrom(data.formId));
        if (!where) return result(actorId, false, 'That stone is not in the list.');
        const api = mpApi();
        try { api.set(actorId, 'locationalData', { ...where, rot: [0, 0, 270] }); } catch (err) { return result(actorId, false, `Could not move you: ${err.message}`); }
        r = { ok: true, message: 'Moved you to the stone.' };
        break;
      }
      case 'admin:holdstones:parcel:create':
        r = await require('./holdstone-service').createParcel(orgId, cleanText(data.name, 64));
        break;
      case 'admin:holdstones:parcel:tool':
        r = holdstoneAdmin.parcelTool(actorId, Number(data.parcelId));
        break;
      case 'admin:holdstones:parcel:stop':
        r = holdstoneAdmin.stopParcelTool(actorId);
        break;
      case 'admin:holdstones:parcel:sign':
        r = await holdstoneAdmin.setSign(Number(data.parcelId), data.sign ? cleanText(data.sign, 48) : null, Boolean(data.inside));
        break;
      case 'admin:holdstones:buildings:make':
        r = await holdstoneAdmin.makeBuildings(data.everywhere ? null : orgId, data.name ? cleanText(data.name, 64) : null);
        break;
      case 'admin:holdstones:room:create':
        r = await require('./holdstone-service').createRoom(Number(data.parcelId), cleanText(data.name, 48));
        break;
      case 'admin:holdstones:room:rename':
        r = await require('./holdstone-service').renameRoom(Number(data.roomId), cleanText(data.name, 48));
        break;
      case 'admin:holdstones:room:delete':
        r = await require('./holdstone-service').deleteRoom(Number(data.roomId));
        break;
      case 'admin:holdstones:room:tool':
        r = holdstoneAdmin.roomTool(actorId, Number(data.roomId));
        break;
      case 'admin:holdstones:parcel:owner':
        r = await holdstoneAdmin.setOwner(Number(data.parcelId), Number(data.characterId));
        break;
      case 'admin:holdstones:rank:rename':
        r = await holdstoneAdmin.renameRank(orgId, rankKey, cleanText(data.name, 64));
        break;
      case 'admin:holdstones:rank:leader':
        r = await holdstoneAdmin.setLeader(orgId, rankKey, Boolean(data.leader));
        break;
      case 'admin:holdstones:rank:add':
        r = await holdstoneAdmin.addRank(orgId, cleanText(data.name, 64), Number(data.position), Boolean(data.leader));
        break;
      case 'admin:holdstones:rank:remove':
        r = await require('./holdstone-service').removeRank(orgId, rankKey);
        break;
      case 'admin:holdstones:rank:perks':
        r = await holdstoneAdmin.setPerks(orgId, rankKey, Array.isArray(data.perks) ? data.perks.slice(0, 50) : []);
        break;
      case 'admin:holdstones:member:set': {
        const who = Number.isSafeInteger(Number(data.characterId)) && data.characterId !== '' && data.characterId !== null
          ? { characterId: Number(data.characterId) }
          : { number: cleanText(String(data.number ?? ''), 12) };
        r = await holdstoneAdmin.setMember({ actorId, characterId: me ? me.characterId : null, isStaff: true }, orgId, who, rankKey || 'none');
        break;
      }
      default:
        return false;
    }
    if (r && r.ok) {
      await admin.auditLog(me?.accountId, null, `staff:${type.slice(6)}`, `role=${admin.getRole(actorId)} org=${orgId} rank=${rankKey} ${String(r.message || '').slice(0, 200)}`);
    }
    await sendHoldstones(actorId);
    return result(actorId, Boolean(r && r.ok), (r && r.message) || 'Done.');
  }

  // ── wildlife ───────────────────────────────────────────────────────────
  function sendWildlife(actorId) {
    if (!wildlife) return;
    try {
      send(actorId, 'wildlife', wildlife.snapshot());
    } catch (err) {
      log.error('[admin-panel] wildlife snapshot failed:', err.message);
      send(actorId, 'wildlife', { zones: [], error: err.message, at: Date.now() });
    }
  }

  async function wildlifeAction(actorId, type, data) {
    if (!wildlife || !admin.hasPermission(actorId, 'manage_wildlife')) return result(actorId, false, 'Permission denied.');
    const key = typeof data.zoneKey === 'string' ? data.zoneKey.slice(0, 96) : '';
    let r;
    if (type === 'admin:wildlife:goto') {
      if (!admin.hasPermission(actorId, 'teleport')) return result(actorId, false, 'Permission denied.');
      const where = wildlife.zoneLocation(key);
      if (!where) return result(actorId, false, 'No known spot in that zone.');
      try { mpApi().set(actorId, 'locationalData', { ...where, rot: [0, 0, 0] }); } catch (err) { return result(actorId, false, `Could not move you: ${err.message}`); }
      r = { ok: true, message: 'Moved you to the last kill in that zone.' };
    } else if (type === 'admin:wildlife:reset') {
      r = wildlife.resetZone(key);
      if (r.ok) {
        const me = commands.getActiveCharacterData(actorId);
        await admin.auditLog(me?.accountId, null, 'staff:wildlife:reset', `role=${admin.getRole(actorId)} ${String(r.message).slice(0, 200)}`);
      }
    } else {
      return false;
    }
    sendWildlife(actorId);
    return result(actorId, Boolean(r.ok), r.message);
  }

  // ── item skills and tiers (item-rules-service.js) ────────────────────────
  /** actorId -> the search on their screen, repeated after a change */
  const rulesQuery = new Map();

  async function itemRulesAction(actorId, type, data) {
    if (!itemRules || !admin.hasPermission(actorId, itemRules.PERMISSION)) return result(actorId, false, 'Permission denied.');
    if (type === 'admin:rules:search') {
      rulesQuery.set(actorId, data);
      send(actorId, 'rules', await itemRules.snapshot(recordIndex, data));
      return true;
    }
    const me = commands.getActiveCharacterData(actorId);
    const r = await itemRules.change(recordIndex, data, me?.accountId);
    if (r.ok) await admin.auditLog(me?.accountId, null, 'staff:rules:set', `role=${admin.getRole(actorId)} item=${Number(data.baseId).toString(16)} ${r.message}`.slice(0, 240));
    send(actorId, 'rules', await itemRules.snapshot(recordIndex, rulesQuery.get(actorId) || {}));
    return result(actorId, r.ok, r.message);
  }

  // ── router ───────────────────────────────────────────────────────────────
  /**
   * UI events with the `admin:` prefix. Non-staff are refused before any
   * data is read; each action then checks its own permission.
   */
  async function handleUiEvent(actorId, uiEvent) {
    if (!uiEvent || typeof uiEvent.type !== 'string' || !uiEvent.type.startsWith('admin:')) return false;
    const data = uiEvent.data && typeof uiEvent.data === 'object' && !Array.isArray(uiEvent.data) ? uiEvent.data : {};

    if (uiEvent.type === 'admin:close') { close(actorId); return true; }
    if (uiEvent.type === 'admin:open') { await open(actorId); return true; }
    if (!isStaff(actorId)) {
      commands.sendNotification(actorId, 'Staff only.');
      return true;
    }

    switch (uiEvent.type) {
      case 'admin:refresh':
        send(actorId, 'meta', { ...metaSnapshot(actorId), openSeq: channels.get(actorId)?.meta?.openSeq ?? null });
        send(actorId, 'players', await playersSnapshot());
        send(actorId, 'spawned', await spawnedSnapshot(actorId));
        return true;
      case 'admin:characters:search':
        send(actorId, 'characters', await searchCharacters(data));
        return true;
      case 'admin:characters:retire':
        await retire(actorId, data);
        return true;
      case 'admin:items:search':
        await searchRecords(actorId, data, 'items');
        return true;
      case 'admin:items:give':
        await giveItem(actorId, data);
        return true;
      case 'admin:creatures:search':
        await searchRecords(actorId, data, 'creatures');
        return true;
      case 'admin:creatures:spawn':
        await spawnNpc(actorId, data);
        return true;
      case 'admin:creatures:despawn':
        await despawnNpc(actorId, data);
        return true;
      case 'admin:creatures:home':
        await sendHome(actorId, data);
        return true;
      case 'admin:holdstones:refresh':
        if (!holdstoneAdmin || !admin.hasPermission(actorId, 'manage_holdstones')) return result(actorId, false, 'Permission denied.');
        await sendHoldstones(actorId);
        return true;
      case 'admin:holdstones:crafts:find':
        if (!holdstoneAdmin || !admin.hasPermission(actorId, 'manage_holdstones')) return result(actorId, false, 'Permission denied.');
        send(actorId, 'holdstoneCrafts', await holdstoneAdmin.findCrafts(data.query));
        return true;
      case 'admin:holdstones:place':
      case 'admin:holdstones:org:create':
      case 'admin:holdstones:org:rename':
      case 'admin:holdstones:org:delete':
      case 'admin:holdstones:rank:crafts':
      case 'admin:holdstones:remove':
      case 'admin:holdstones:goto':
      case 'admin:holdstones:rank:rename':
      case 'admin:holdstones:rank:leader':
      case 'admin:holdstones:rank:add':
      case 'admin:holdstones:rank:remove':
      case 'admin:holdstones:rank:perks':
      case 'admin:holdstones:member:set':
      case 'admin:holdstones:parcel:create':
      case 'admin:holdstones:parcel:tool':
      case 'admin:holdstones:parcel:stop':
      case 'admin:holdstones:parcel:sign':
      case 'admin:holdstones:buildings:make':
      case 'admin:holdstones:room:create':
      case 'admin:holdstones:room:rename':
      case 'admin:holdstones:room:delete':
      case 'admin:holdstones:room:tool':
      case 'admin:holdstones:parcel:owner':
        await holdstoneAction(actorId, uiEvent.type, data);
        return true;
      case 'admin:repairs:refresh':
        if (!repairs || !admin.hasPermission(actorId, 'manage_holdstones')) return result(actorId, false, 'Permission denied.');
        sendRepairs(actorId);
        return true;
      case 'admin:repairs:condition':
      case 'admin:repairs:pause':
      case 'admin:repairs:close':
      case 'admin:repairs:tally':
      case 'admin:repairs:lockbox':
      case 'admin:repairs:site':
      case 'admin:repairs:goto':
        await repairsAction(actorId, uiEvent.type, data);
        return true;
      case 'admin:rules:search':
      case 'admin:rules:set':
        return itemRulesAction(actorId, uiEvent.type, data);
      case 'admin:wildlife:refresh':
        if (!wildlife || !admin.hasPermission(actorId, 'manage_wildlife')) return result(actorId, false, 'Permission denied.');
        sendWildlife(actorId);
        return true;
      case 'admin:wildlife:goto':
      case 'admin:wildlife:reset':
        await wildlifeAction(actorId, uiEvent.type, data);
        return true;
      case 'admin:players:refresh':
        send(actorId, 'players', await playersSnapshot());
        return true;
      case 'admin:players:goto':
      case 'admin:players:bring':
      case 'admin:players:setgold':
      case 'admin:players:kick':
      case 'admin:players:god':
      case 'admin:players:citizen':
      case 'admin:players:role':
        await playerAction(actorId, uiEvent.type, data);
        return true;
      case 'admin:borders:set': {
        const r = await borders.setBorders(actorId, Boolean(data && data.open));
        if (!r.ok) return result(actorId, false, r.error);
        send(actorId, 'players', await playersSnapshot());
        return result(actorId, true, `The borders are now ${r.open ? 'open' : 'closed'}.`);
      }
      default:
        return false;
    }
  }

  function forget(actorId) {
    channels.delete(actorId);
  }

  return {
    handleUiEvent,
    open,
    close,
    forget,
    searchCharacters,
    resolvePlayer,
    npcSpawnAvailability,
    playersSnapshot,
    readSaved,
    _channels: channels,
    _spawned: spawned
  };
}

let _instance = null;

/** The live instance, wired to the real services (lazy: they need the world). */
function getInstance() {
  if (!_instance) {
    const commands = require('./commands');
    const recordIndex = require('./core/plugin-record-index').createRecordIndex();
    _instance = createAdminPanel({
      db: require('./database'),
      commands,
      admin: require('./admin-service'),
      characterNumbers: require('./core/character-numbers'),
      recordIndex,
      peacefulBases: (ids) => require('./npc-spawn-filter').peacefulBases(ids),
      espm: require('./core/espm'),
      holdstoneAdmin: require('./holdstone-admin').createHoldstoneAdmin({
        holdstones: require('./holdstone-service'),
        db: require('./database'),
        mpApi: () => (typeof mp !== 'undefined' ? mp : null),
        knownPerks: () => require('./skills-service').knownPerkEditorIds(),
        itemNames: (descs) => require('./item-rules-service').namesOf(recordIndex, descs),
        makeable: (query) => require('./item-rules-service').makeable(recordIndex, query)
      }),
      wildlife: require('./wildlife-service'),
      itemRules: require('./item-rules-service'),
      repairs: require('./hold-repair-service')
    });
  }
  return _instance;
}

let _unsubscribe = null;

function initAdminPanelService() {
  const instance = getInstance();
  instance.readSaved();
  const commands = require('./commands');
  if (!_unsubscribe && typeof commands.onCharacterRemoved === 'function') {
    _unsubscribe = commands.onCharacterRemoved((actorId) => instance.forget(actorId));
  }
  console.log('[admin-panel] F8 admin panel ready (staff only).');
}

function shutdownAdminPanelService() {
  if (_unsubscribe) _unsubscribe();
  _unsubscribe = null;
}

function commandDefs() {
  return [
    {
      name: ['/adminpanel', '/f8'],
      description: '[Staff] Opens the admin panel (same as F8)',
      usage: '/adminpanel',
      handler: (actorId) => {
        const api = typeof mp !== 'undefined' ? mp : null;
        const admin = require('./admin-service');
        if (api && admin.getRole(actorId)) {
          try { api.set(actorId, 'browserVisible', true); api.set(actorId, 'browserFocused', true); } catch { /* ignore */ }
        }
        return getInstance().open(actorId);
      }
    }
  ];
}

module.exports = {
  PROPERTY,
  FLAG,
  UPDATE_OWNER_SNIPPET,
  MAX_GIVE_COUNT,
  MAX_LIVE_SPAWNS,
  MAX_SPAWN_COUNT,
  SPAWN_MIN_INTERVAL_MS,
  applyDefaultFlag,
  createAdminPanel,
  getInstance,
  initAdminPanelService,
  shutdownAdminPanelService,
  commandDefs,
  handleUiEvent: (actorId, uiEvent) => getInstance().handleUiEvent(actorId, uiEvent)
};
