/**
 * npc-spawn-filter.js — hostiles stay in the world, peaceful NPCs go
 *
 * Owner decision (2026-11-19): bandits, wolves, bears and every other hostile
 * creature or hostile-faction NPC should exist; every non-hostile person
 * (civilians, merchants, innkeepers, guards, everywhere) should not, because
 * players fill those roles. This overrides the "bandits out" line of
 * `docs/technical/NPC_POLICY_DECISION.md`. Operator guide:
 * `docs/technical/NPC_SPAWN_FILTER.md`.
 *
 * ─── Why this is a gamemode service and not server config ───────────────────
 *
 * SkyMP's own NPC switches (`npcEnabled`, `npcSettings`) only filter by plugin
 * and interior/exterior. They cannot tell a bandit from a farmer. SkyMP already
 * refuses to load essential, protected and unique NPCs and anyone in a town
 * crime faction (`WorldState::AttachEspmRecord`, CrimeFactionsList 0x26953), so
 * named townsfolk and guards never spawn at all. What is left — generic
 * travellers, hunters, Thalmor patrols, leveled civilians, mod-added NPCs — is
 * what this service handles. The decision itself lives in
 * `core/npc-classifier.js`.
 *
 * ─── How NPCs are found ─────────────────────────────────────────────────────
 *
 * NOT via `mp.getActorsByProfileId(0)`: SkyMP only indexes profileIds > 0
 * (`MpObjectReference::RegisterProfileId`), so that call always returns an
 * empty list. Instead, each sweep reads `mp.get(0, 'onlinePlayers')` and, for
 * each player, `mp.get(player, 'actorNeighbors')` — exactly the actors the
 * server streams to that player. An NPC that no player is near is never
 * loaded and does not need a decision yet.
 *
 * ─── What "remove" means ────────────────────────────────────────────────────
 *
 * `mp.set(actorId, 'isDisabled', true)` — the reversible `Disable()` on the
 * reference, persisted in its change form. Never `delete`. `/npcfilter restore
 * <hex id>` puts one back.
 *
 * ─── Safe radius ────────────────────────────────────────────────────────────
 *
 * A peaceful NPC is disabled only when no online player is within
 * `safeRadius` of it (other cells count as far away). Until then it stays in a
 * pending set that every sweep re-checks — even after it drops out of every
 * player's neighbour list — so it goes away as soon as people leave, and is
 * already gone the next time anyone walks in. `disableOnFirstSight` (off by
 * default) trades that for removing an NPC the moment it first streams in.
 *
 * ─── Vanilla density (core/npc-placement.js) ────────────────────────────────
 *
 * Before the hostile/peaceful decision, two placement rules take out actors a
 * fresh single-player game would not show: ones held back by a disabled
 * enable parent (quest-enabled garrisons, dragons, ambushes; SkyMP ignores
 * XESP) unless data/dungeon-spawns.json lists them as part of their dungeon
 * (tools/places/build-dungeon-spawns.js), and ones placed by town or creature mods (keepPlacedActorPlugins
 * lists the plugins whose actors stay). `honorEnableParents` and
 * `removeModPlacedActors` switch them off.
 *
 * ─── After a restart, and strays ────────────────────────────────────────────
 *
 * A disabled actor is in nobody's neighbour list, so one this filter took out
 * under older rules would never be looked at again. The actors saved in the
 * world are checked once when a player comes near, and enabled if they stay
 * now. Dead ones whose time was up during a restart come back
 * (core/npc-respawn-delay.js). A creature led or chased away from its place
 * goes back there once nobody has been near it for HOME_AFTER_MS. Tamed
 * animals are never touched.
 */

const fs = require('fs');
const path = require('path');
const classifierLib = require('./core/npc-classifier');
const rangeUtils = require('./core/range-utils');
const placementLib = require('./core/npc-placement');
const spellRecords = require('./core/spell-records');
const respawnDelay = require('./core/npc-respawn-delay');
const tamed = require('./core/tamed-animals');

const { VERDICT } = classifierLib;

const CONFIG_PATH = path.resolve(__dirname, '../config/npc-spawn-filter.json');

// World references from plugins are below this. 0xFF... ids are forms the
// server created: player characters and anything a gamemode placed. Never ours.
const FIRST_RUNTIME_FORM_ID = 0xff000000;

/**
 * Hostile factions, read from the masters on 2026-11-19 (FACT records,
 * editorId → FormID). Descs, not numeric ids: the top byte of a FormID is the
 * load-order index, so a DLC id only means something next to its plugin name.
 * Creature-only factions are left out on purpose — creatures are kept by race.
 */
const DEFAULT_HOSTILE_FACTIONS = Object.freeze([
  '1bcc0:Skyrim.esm',      // BanditFaction (also reavers and most dungeon bandits)
  '43599:Skyrim.esm',      // ForswornFaction
  '34b74:Skyrim.esm',      // NecromancerFaction
  '26724:Skyrim.esm',      // WarlockFaction
  '27242:Skyrim.esm',      // VampireFaction
  'aa0a4:Skyrim.esm',      // SilverHandFaction
  '43597:Skyrim.esm',      // DremoraFaction
  '2b0e5:Skyrim.esm',      // DaedraFaction
  '4359e:Skyrim.esm',      // HagravenFaction
  '2430d:Skyrim.esm',      // DraugrFaction
  '2997e:Skyrim.esm',      // FalmerFaction
  '106643:Skyrim.esm',     // DragonPriestFaction
  '43594:Skyrim.esm',      // WerewolfFaction
  '3376:Dawnguard.esm',    // DLC1VampireFaction (Volkihar)
  '34fbc:Dragonborn.esm',  // DLC2CultistFaction (Miraak's cultists)
  '2929a:Dragonborn.esm',  // DLC2MoragTongFaction
  '2bc5d:Dragonborn.esm'   // DLC2MiraakFaction
]);

/**
 * Enemies whose own faction is on no list above: they stood in the way as
 * "peaceful people" and left their dungeons empty. Added 2026-12-25; the server
 * module has its own list (server-settings.json, npcHostileHumanoidsOnly), so
 * the ones it does not load are placed by dungeon-spawns-service.js.
 */
const DUNGEON_ENEMY_FACTIONS = Object.freeze([
  '43598:Skyrim.esm',     // DwarvenAutomatonFaction (Immersive Creatures' machines have a person's race)
  '2eb13:Skyrim.esm',     // VampireThrallFaction
  '72339:BSAssets.esm',   // BSKVampireThrallFaction
  '43ab7:Skyrim.esm',     // DA13AfflictedFaction (Bthardamz)
  '6f93c:BSHeartland.esm', // CYRThorinasCutters (Fort Cutpurse)
  'e3609:Skyrim.esm',     // DruadachRedoubtFaction
  'c0160:Skyrim.esm',     // dunMistwatchFaction
  '78b5e:Skyrim.esm',     // dunMistwatchFjolaFaction
  '17960:Dragonborn.esm', // DLC2ExpSpiderEnemyFaction (White Ridge Barrow)
  'a88c6:Skyrim.esm',     // DunRannveigsFastGhostFaction
  '73543:Skyrim.esm',     // dunYngvildFaction
  '135bd:Dawnguard.esm',  // DLC1RuunvaldFaction
  'e0cda:Skyrim.esm',     // WarlockAllyFaction
  'b2d37:Skyrim.esm'      // dunBlackreachFalmerServantFaction
]);

// Dungeon- and event-specific copies (dunRobbersGorgeBanditFaction,
// WE20WarlockFaction, MS02ForswornFaction...). Matched on the faction editorId.
const DEFAULT_HOSTILE_EDITOR_ID_PATTERNS = Object.freeze([
  'Bandit', 'Forsworn', 'Necromancer', 'Warlock', 'SilverHand', 'Cultist'
]);
// BanditFriendFaction, BanditAllyFaction, SilverHandFactionPacified,
// *CrimeFaction, *DialogueFaction, Services*: NOT hostile.
const DEFAULT_HOSTILE_EDITOR_ID_EXCLUSIONS = Object.freeze([
  'Friend', 'Ally', 'Pacified', 'Crime', 'Dialogue', 'Services'
]);

const DEFAULT_CONFIG = Object.freeze({
  safeRadius: 5000,
  sweepIntervalMs: 2000,
  disableOnFirstSight: false,
  removeMixedLeveledLists: false,
  hostileFactionDescs: DEFAULT_HOSTILE_FACTIONS,
  extraHostileFactionDescs: [],
  hostileFactionEditorIdPatterns: DEFAULT_HOSTILE_EDITOR_ID_PATTERNS,
  hostileFactionEditorIdExclusions: DEFAULT_HOSTILE_EDITOR_ID_EXCLUSIONS,
  honorEnableParents: true,
  removeModPlacedActors: true,
  keepPlacedActorPlugins: placementLib.DEFAULT_KEEP_PLUGINS,
  extraKeepPlacedActorPlugins: [],
  // Per-record overrides, `id:Plugin.esp` of the NPC_ base.
  alwaysKeepBaseDescs: [],
  alwaysRemoveBaseDescs: []
});

/** How far from its place a creature may be left standing. */
const HOME_DISTANCE = 6000;
/** Nobody near it for this long, and it goes home. */
const HOME_AFTER_MS = 5 * 60 * 1000;
/** Saved actors this close to a player are checked (two cells). */
const REVIEW_DISTANCE = 8192;
/** At most this many saved actors outside are checked per pass: each may make the server load land. */
const REVIEW_PER_SWEEP = 5;
const REVIEW_TRIES = 5;
const DUNGEON_SPAWNS_PATH = path.join(__dirname, 'data', 'dungeon-spawns.json');
/** Set on an NPC sent away by a spell (spell-powers-service.js): not ours to bring back. */
const EXILED_PROPERTY = 'private.indexed.obExiled';

const ROAD_SPAWNS_PATH = path.join(__dirname, 'data/road-spawns.json');
/** The creatures by the roads: { ref: the level that is too strong there } (tools/places/build-road-spawns.js). */
function roadSpawns() {
  try { return JSON.parse(fs.readFileSync(ROAD_SPAWNS_PATH, 'utf8')).refs || {}; } catch (err) {
    console.error(`[npc-spawn-filter] ${ROAD_SPAWNS_PATH}: ${err.message}. Strong creatures by the roads stay.`);
    return {};
  }
}

const OUT_OF_PLACE_PATH = path.join(__dirname, 'data/out-of-place-spawns.json');
/** Creatures placed by the game or a mod where they do not live: { ref: why }. Ours are moved in the hold plugins instead. */
function outOfPlaceSpawns() {
  try { return JSON.parse(fs.readFileSync(OUT_OF_PLACE_PATH, 'utf8')).refs || {}; } catch (err) {
    console.error(`[npc-spawn-filter] ${OUT_OF_PLACE_PATH}: ${err.message}. Creatures outside their hold stay.`);
    return {};
  }
}

let _dungeons = null;
/** { keep: [ref], cells: { cell: [ref] }, place: [...] } from data/dungeon-spawns.json. */
function dungeonSpawns() {
  if (_dungeons) return _dungeons;
  _dungeons = { keep: [], cells: {}, place: [] };
  try {
    _dungeons = { ..._dungeons, ...JSON.parse(fs.readFileSync(DUNGEON_SPAWNS_PATH, 'utf8')) };
  } catch (err) {
    console.error(`[npc-spawn-filter] ${DUNGEON_SPAWNS_PATH}: ${err.message}. Hidden dungeon creatures stay out.`);
  }
  return _dungeons;
}

function _stringList(value, fallback) {
  if (!Array.isArray(value)) return [...fallback];
  return value.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim());
}

function _regexList(words) {
  const escaped = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return escaped.map(w => new RegExp(w, 'i'));
}

/**
 * Optional overrides in `skymp/config/npc-spawn-filter.json` (gitignored;
 * example next to it). A missing or broken file means the defaults.
 */
function loadConfig(raw) {
  if (raw === undefined) {
    raw = {};
    if (fs.existsSync(CONFIG_PATH)) {
      try {
        raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) || {};
      } catch (err) {
        console.error(`[npc-spawn-filter] ${CONFIG_PATH} is not valid JSON (${err.message}). Using defaults.`);
        raw = {};
      }
    }
  }
  const safeRadius = Number(raw.safeRadius);
  const sweepIntervalMs = Number(raw.sweepIntervalMs);
  return {
    // Infinity would protect everyone forever, NaN would protect no one.
    safeRadius: Number.isFinite(safeRadius) && safeRadius >= 0 ? safeRadius : DEFAULT_CONFIG.safeRadius,
    sweepIntervalMs: Number.isFinite(sweepIntervalMs) && sweepIntervalMs >= 500 ? sweepIntervalMs : DEFAULT_CONFIG.sweepIntervalMs,
    disableOnFirstSight: raw.disableOnFirstSight === true,
    removeMixedLeveledLists: raw.removeMixedLeveledLists === true,
    honorEnableParents: raw.honorEnableParents !== false,
    keepHiddenRefs: _stringList(raw.keepHiddenRefs, dungeonSpawns().keep),
    removeModPlacedActors: raw.removeModPlacedActors !== false,
    keepPlacedActorPlugins: [
      ..._stringList(raw.keepPlacedActorPlugins, DEFAULT_CONFIG.keepPlacedActorPlugins),
      ..._stringList(raw.extraKeepPlacedActorPlugins, [])
    ],
    hostileFactionDescs: [
      ..._stringList(raw.hostileFactionDescs, DEFAULT_CONFIG.hostileFactionDescs),
      ...DUNGEON_ENEMY_FACTIONS,
      ..._stringList(raw.extraHostileFactionDescs, [])
    ],
    hostileFactionEditorIdPatterns: _stringList(raw.hostileFactionEditorIdPatterns, DEFAULT_CONFIG.hostileFactionEditorIdPatterns),
    hostileFactionEditorIdExclusions: _stringList(raw.hostileFactionEditorIdExclusions, DEFAULT_CONFIG.hostileFactionEditorIdExclusions),
    alwaysKeepBaseDescs: new Set(_stringList(raw.alwaysKeepBaseDescs, []).map(d => d.toLowerCase())),
    alwaysRemoveBaseDescs: new Set(_stringList(raw.alwaysRemoveBaseDescs, []).map(d => d.toLowerCase()))
  };
}

/** `'1bcc0:Skyrim.esm'` → global FormID, or null if that plugin is not loaded. */
function _descToId(desc) {
  try {
    const id = mp.getIdFromDesc(desc);
    return Number.isFinite(id) && id > 0 ? id >>> 0 : null;
  } catch (err) {
    return null;
  }
}

function _safeGet(formId, prop) {
  try {
    return mp.get(formId, prop);
  } catch (err) {
    return undefined;
  }
}

function _buildClassifier(config, hostileIds) {
  return classifierLib.createClassifier({
    lookup: (formId) => mp.lookupEspmRecordById(formId),
    hostileFactionIds: hostileIds,
    hostileFactionEditorIdPatterns: _regexList(config.hostileFactionEditorIdPatterns),
    hostileFactionEditorIdExclusions: _regexList(config.hostileFactionEditorIdExclusions)
  });
}

let _peaceful = null;

/**
 * The peaceful people among these NPC records (townsfolk, guards, merchants),
 * by the same rule that keeps them out of the world. Worked out once, a few at
 * a time so the server keeps running.
 * @returns {Promise<Set<number>>}
 */
function peacefulBases(ids) {
  if (_peaceful) return _peaceful;
  _peaceful = (async () => {
    const out = new Set();
    if (typeof mp === 'undefined' || typeof mp.lookupEspmRecordById !== 'function') return out;
    const config = loadConfig();
    const classifier = _buildClassifier(config, config.hostileFactionDescs.map(_descToId).filter((id) => id !== null));
    let until = Date.now() + 15;
    for (const id of ids) {
      if (classifier.classifyBase(id).verdict === VERDICT.PEACEFUL) out.add(id >>> 0);
      if (Date.now() < until) continue;
      await new Promise((resolve) => setImmediate(resolve));
      until = Date.now() + 15;
    }
    return out;
  })();
  _peaceful.catch((err) => { _peaceful = null; console.error('[npc-spawn-filter] Could not sort out the peaceful NPCs:', err.message); });
  return _peaceful;
}

/**
 * Builds a filter bound to a config. Kept as a factory so tests get a fresh
 * one with its own state, and the module-level instance is just one of them.
 */
function createSpawnFilter(config = loadConfig(), { now = () => Date.now(), dungeonCells = dungeonSpawns().cells, roadRefs = roadSpawns(), outOfPlace = outOfPlaceSpawns() } = {}) {
  const hostileIds = [];
  const unresolvedFactions = [];
  for (const desc of config.hostileFactionDescs) {
    const id = _descToId(desc);
    if (id === null) unresolvedFactions.push(desc);
    else hostileIds.push(id);
  }

  const classifier = _buildClassifier(config, hostileIds);

  const placement = placementLib.createPlacementRules({
    lookup: (formId) => mp.lookupEspmRecordById(formId),
    pluginOf: (formId) => placementLib.pluginFromDesc(mp.getDescFromId(formId)),
    keepPlugins: config.keepPlacedActorPlugins
  });

  const byRoad = new Map(Object.entries(roadRefs).map(([desc, level]) => [_descToId(desc), level]));
  const strangers = new Map(Object.entries(outOfPlace).map(([desc, why]) => [_descToId(desc), why]));
  const records = spellRecords.createReader(() => mp);
  const keptHidden = new Set((config.keepHiddenRefs || []).map(_descToId).filter((id) => id !== null));
  /** Kept creature → when a player was last near it. */
  const lastNear = new Map();
  /** Actors saved in the world from before this start: id → position in the plugin. */
  let saved = null;
  /** Saved actor → how often checking it gave no clear answer. */
  const reviewTries = new Map();

  /** actorId → 'keep' | 'removed' | 'restored' — decided, never looked at again */
  const decided = new Map();
  /** actorId → classification, peaceful but a player is too close */
  const pending = new Map();
  const stats = { sweeps: 0, examined: 0, kept: 0, removed: 0, pendingNow: 0, unknown: 0, errors: 0 };
  let firstSweepDone = false;

  /** Why this actor gets the verdict it gets. Read-only. */
  function classifyActor(actorId) {
    const baseDesc = _safeGet(actorId, 'baseDesc') || null;
    const key = baseDesc ? String(baseDesc).toLowerCase() : null;
    if (key && config.alwaysKeepBaseDescs.has(key)) {
      return { verdict: VERDICT.HOSTILE, reason: 'alwaysKeepBaseDescs', baseDesc };
    }
    if (key && config.alwaysRemoveBaseDescs.has(key)) {
      return { verdict: VERDICT.PEACEFUL, reason: 'alwaysRemoveBaseDescs', baseDesc };
    }

    if (strangers.has(actorId >>> 0)) return { verdict: VERDICT.OUT_OF_PLACE, reason: strangers.get(actorId >>> 0), baseDesc };

    // Many places roll their creature from a list: the one that stands there counts.
    const tooStrong = byRoad.get(actorId >>> 0);
    const npc = tooStrong ? records.npc(actorId) : null;
    if (npc && npc.level >= tooStrong) return { verdict: VERDICT.NEAR_ROAD, reason: 'too strong for the road it stands by', baseDesc };

    // Placement first: a vanilla game would not show this actor at all.
    if (config.honorEnableParents || config.removeModPlacedActors) {
      const placed = placement.check(actorId);
      if (placed.gated && config.honorEnableParents && !keptHidden.has(actorId >>> 0)) {
        const g = placed.gated;
        return {
          verdict: VERDICT.QUEST_GATED,
          reason: `enable parent 0x${g.parent.toString(16)} ${g.opposite ? 'starts enabled (opposite)' : 'starts disabled'}`,
          baseDesc
        };
      }
      if (placed.modPlugin && config.removeModPlacedActors) {
        return { verdict: VERDICT.MOD_PLACED, reason: `placed by ${placed.modPlugin}`, baseDesc };
      }
    }

    // The chain the server resolved for this very actor (leveled list already
    // rolled) is exact; the base record is the fallback.
    const chain = _safeGet(actorId, 'templateChain');
    let result = Array.isArray(chain) && chain.length > 0 ? classifier.classifyChain(chain) : null;
    if (!result || result.verdict === VERDICT.UNKNOWN) {
      const baseId = baseDesc ? _descToId(baseDesc) : null;
      if (baseId !== null) result = classifier.classifyBase(baseId);
    }
    return Object.assign({ baseDesc }, result || { verdict: VERDICT.UNKNOWN, reason: 'no base record' });
  }

  function _isWorldNpc(actorId, playerSet) {
    if (!Number.isFinite(actorId) || actorId <= 0) return false;
    if (actorId >= FIRST_RUNTIME_FORM_ID) return false;
    if (playerSet.has(actorId)) return false;
    if (tamed.isTamed(actorId)) return false;
    const profileId = _safeGet(actorId, 'profileId');
    // -1 = no owner. Anything else belongs to a player account.
    return !(Number.isFinite(profileId) && profileId >= 0);
  }

  function _nearestPlayerDistance(actorId, players) {
    let best = Infinity;
    for (const p of players) {
      const d = rangeUtils.distanceBetween(actorId, p);
      if (d === null) continue;
      if (d < best) best = d;
    }
    return best;
  }

  function _disable(actorId) {
    // `isDisabled` → MpObjectReference::Disable(). Reversible. No delete.
    mp.set(actorId, 'isDisabled', true);
  }

  function _tryRemove(actorId, classification, players, firstSight) {
    const dist = _nearestPlayerDistance(actorId, players);
    // World bosses go at once, even next to a player: a dragon flies to them.
    const now = classification && classification.verdict === VERDICT.WORLD_BOSS;
    if (now || (firstSight && config.disableOnFirstSight) || dist > config.safeRadius) {
      _disable(actorId);
      decided.set(actorId, 'removed');
      pending.delete(actorId);
      stats.removed++;
      return true;
    }
    pending.set(actorId, classification);
    return false;
  }

  const worlds = new Map();
  function _isWorld(desc) {
    if (!worlds.has(desc)) {
      let world = false;
      try { world = mp.lookupEspmRecordById(mp.getIdFromDesc(desc)).record.type === 'WRLD'; } catch { world = false; }
      worlds.set(desc, world);
    }
    return worlds.get(desc);
  }

  function _positionInPlugin(actorId) {
    try {
      const r = mp.lookupEspmRecordById(actorId);
      if (!r || !r.record || r.record.type !== 'ACHR') return null;
      const f = r.record.fields.find((x) => x && x.type === 'DATA');
      const b = f ? Uint8Array.from(classifierLib._toBytes(f.data)) : null;
      if (!b || b.length < 8) return null;
      const v = new DataView(b.buffer);
      return [v.getFloat32(0, true), v.getFloat32(4, true)];
    } catch { return null; }
  }

  /** Reads which actors the world was saved with. Cheap: nothing is loaded yet. */
  function readSaved() {
    saved = new Map();
    if (typeof mp.getAllForms !== 'function') return 0;
    for (let i = 0; i < 0x200; i++) {
      if (i === 0xfe || i === 0xff) continue;
      let ids = [];
      try { ids = Array.from(mp.getAllForms(i) || []); } catch { ids = []; }
      for (const id of ids) {
        const pos = _positionInPlugin(id >>> 0);
        if (pos) saved.set(id >>> 0, pos);
      }
    }
    return saved.size;
  }

  /** A saved actor near a player: enabled again if today's rules keep it. Checked until there is a clear answer. */
  function _reviewSaved(players) {
    if (!saved) return 0;
    let back = 0;
    const due = [];
    const outside = [];
    for (const player of players) {
      const at = _safeGet(player, 'locationalData');
      if (!at || !at.cellOrWorldDesc) continue;
      if (_isWorld(at.cellOrWorldDesc)) { outside.push(at.pos); continue; }
      const inRoom = (dungeonCells[at.cellOrWorldDesc] || []).map(_descToId).filter((id) => id !== null && saved.has(id));
      due.push(...inRoom);
    }
    let budget = REVIEW_PER_SWEEP;
    if (outside.length) {
      for (const [actorId, pos] of saved) {
        if (!budget) break;
        if (!outside.some((p) => Math.abs(p[0] - pos[0]) < REVIEW_DISTANCE && Math.abs(p[1] - pos[1]) < REVIEW_DISTANCE)) continue;
        due.push(actorId);
        budget--;
      }
    }
    const positions = new Map(due.map((id) => [id, saved.get(id)]));
    for (const actorId of due) {
      const tries = (reviewTries.get(actorId) || 0) + 1;
      reviewTries.set(actorId, tries);
      const hidden = _safeGet(actorId, 'isDisabled');
      const c = hidden === true ? classifyActor(actorId) : null;
      const unclear = hidden === undefined || (c && c.verdict === VERDICT.UNKNOWN);
      if (unclear && tries < REVIEW_TRIES) continue;
      saved.delete(actorId);
      // Saved far from its place: it goes home like any other stray.
      if (hidden === false && !lastNear.has(actorId) && _safeGet(actorId, 'isDead') === false) lastNear.set(actorId, now());
      if (hidden !== true || tamed.isTamed(actorId) || _safeGet(actorId, EXILED_PROPERTY)) continue;
      if (c.verdict !== VERDICT.HOSTILE && c.verdict !== VERDICT.CREATURE) continue;
      try {
        mp.set(actorId, 'isDisabled', false);
        decided.set(actorId, 'keep');
        lastNear.set(actorId, now());
        back++;
      } catch {
        stats.errors++;
        if (tries < REVIEW_TRIES) saved.set(actorId, positions.get(actorId));
      }
    }
    return back;
  }

  /** Creatures near players that died before the restart and have waited long enough. */
  function _bringBackDue() {
    let back = 0;
    const recent = now() - config.sweepIntervalMs * 2;
    for (const [actorId, at] of lastNear) {
      if (at < recent || _safeGet(actorId, 'isDead') !== true) continue;
      try { if (respawnDelay.catchUp(actorId)) back++; } catch { stats.errors++; }
    }
    return back;
  }

  function _sendStraysHome() {
    let sent = 0;
    for (const [actorId, at] of lastNear) {
      if (now() - at < HOME_AFTER_MS) continue;
      lastNear.delete(actorId);
      if (tamed.isTamed(actorId) || _safeGet(actorId, 'isDead') !== false || _safeGet(actorId, 'isDisabled') !== false) continue;
      const home = _safeGet(actorId, 'spawnPoint');
      const here = _safeGet(actorId, 'locationalData');
      if (!home || !here || !Array.isArray(home.pos) || !Array.isArray(here.pos)) continue;
      const far = home.cellOrWorldDesc !== here.cellOrWorldDesc || Math.hypot(home.pos[0] - here.pos[0], home.pos[1] - here.pos[1]) > HOME_DISTANCE;
      if (!far) continue;
      try { mp.set(actorId, 'locationalData', home); sent++; } catch { stats.errors++; }
    }
    return sent;
  }

  /** One pass. Returns this pass's counts. */
  function sweepOnce() {
    const report = { examined: 0, kept: 0, removed: 0, pending: 0, unknown: 0 };
    if (typeof mp === 'undefined') return report;
    stats.sweeps++;

    const online = _safeGet(0, 'onlinePlayers');
    const players = Array.isArray(online) ? online.filter(Number.isFinite) : [];
    const playerSet = new Set(players);

    // 1. Peaceful NPCs that were too close last time.
    for (const [actorId, classification] of pending) {
      try {
        if (tamed.isTamed(actorId)) { pending.delete(actorId); continue; }
        if (_safeGet(actorId, 'isDisabled') === true) {
          pending.delete(actorId);
          decided.set(actorId, 'removed');
          continue;
        }
        if (_tryRemove(actorId, classification, players, false)) report.removed++;
      } catch (err) {
        // The form may be gone (server unloaded it). Forget it; it gets a
        // fresh decision if it streams in again.
        pending.delete(actorId);
        stats.errors++;
      }
    }

    // 2. Anything new near a player.
    for (const playerId of players) {
      const neighbours = _safeGet(playerId, 'actorNeighbors');
      if (!Array.isArray(neighbours)) continue;
      for (const actorId of neighbours) {
        const known = decided.get(actorId);
        if (known === 'keep' || known === 'restored') lastNear.set(actorId, now());
        if (decided.has(actorId) || pending.has(actorId)) continue;
        if (!_isWorldNpc(actorId, playerSet)) continue;
        try {
          report.examined++;
          stats.examined++;
          if (_safeGet(actorId, 'isDisabled') === true) {
            decided.set(actorId, 'removed');
            continue;
          }
          const classification = classifyActor(actorId);
          if (classification.verdict === VERDICT.UNKNOWN) {
            report.unknown++;
            stats.unknown++;
          }
          const remove = classifierLib.shouldRemoveVerdict(classification.verdict, {
            removeMixed: config.removeMixedLeveledLists
          });
          if (!remove) {
            decided.set(actorId, 'keep');
            lastNear.set(actorId, now());
            report.kept++;
            stats.kept++;
            continue;
          }
          if (_tryRemove(actorId, classification, players, firstSweepDone)) report.removed++;
        } catch (err) {
          stats.errors++;
          console.error(`[npc-spawn-filter] 0x${actorId.toString(16)}: ${err.message}`);
        }
      }
    }

    report.returned = _reviewSaved(players) + _bringBackDue();
    report.sentHome = _sendStraysHome();
    report.pending = pending.size;
    stats.pendingNow = pending.size;
    firstSweepDone = true;
    return report;
  }

  /** Staff undo for one actor. It is then never touched again this run. */
  function restore(actorId) {
    mp.set(actorId, 'isDisabled', false);
    decided.set(actorId, 'restored');
    pending.delete(actorId);
  }

  return {
    config,
    unresolvedFactions,
    hostileFactionCount: hostileIds.length,
    classifyActor,
    sweepOnce,
    readSaved,
    restore,
    stats,
    _decided: decided,
    _pending: pending
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Module lifecycle (wired in phase0-basic.js behind ENABLE_NPC_SPAWN_FILTER)
// ─────────────────────────────────────────────────────────────────────────────

let _filter = null;
let _timer = null;

function start() {
  if (typeof mp === 'undefined') return;
  if (typeof mp.lookupEspmRecordById !== 'function') {
    console.error('[npc-spawn-filter] mp.lookupEspmRecordById is missing: cannot read records. Filter stays off.');
    return;
  }
  _filter = createSpawnFilter(loadConfig());
  const savedCount = _filter.readSaved();
  if (savedCount) console.log(`[npc-spawn-filter] ${savedCount} saved NPC(s) to check when players come near.`);
  const c = _filter.config;
  console.log(
    `[npc-spawn-filter] On: ${_filter.hostileFactionCount} hostile faction(s), safeRadius=${c.safeRadius}, ` +
    `every ${c.sweepIntervalMs}ms, disableOnFirstSight=${c.disableOnFirstSight}, removeMixed=${c.removeMixedLeveledLists}, ` +
    `enableParents=${c.honorEnableParents}, modPlaced=${c.removeModPlacedActors}.`
  );
  if (_filter.unresolvedFactions.length) {
    console.warn(`[npc-spawn-filter] Faction(s) not in the load order, ignored: ${_filter.unresolvedFactions.join(', ')}`);
  }

  _timer = setInterval(() => {
    try {
      const r = _filter.sweepOnce();
      if (r.returned > 0 || r.sentHome > 0) console.log(`[npc-spawn-filter] ${r.returned} creature(s) back in the world, ${r.sentHome} stray(s) sent home.`);
      if (r.removed > 0 || r.unknown > 0) {
        console.log(
          `[npc-spawn-filter] Sweep: ${r.examined} new, ${r.kept} kept, ${r.removed} disabled, ` +
          `${r.pending} waiting for players to leave, ${r.unknown} unreadable (kept).`
        );
      }
    } catch (err) {
      console.error('[npc-spawn-filter] Sweep failed:', err.message);
    }
  }, _filter.config.sweepIntervalMs);
  if (typeof _timer.unref === 'function') _timer.unref();
}

function stop() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _filter = null;
}

/** Verdict for one actor from the running filter (null when the filter is off). */
function classifyActor(actorId) {
  return _filter ? _filter.classifyActor(actorId) : null;
}

function commandDefs() {
  return [
    {
      name: ['/npcfilter'],
      description: '[Staff] NPC spawn filter: status, why <hex id>, restore <hex id>',
      usage: '/npcfilter [why <npc hex id> | restore <npc hex id>]',
      handler: (actorId, args) => {
        const commands = require('./commands');
        const admin = require('./admin-service');
        if (!admin.hasPermission(actorId, 'run_world_probe')) {
          commands.sendNotification(actorId, 'You do not have permission to do that.');
          return;
        }
        if (!_filter) {
          commands.sendNotification(actorId, 'The NPC spawn filter is not running.');
          return;
        }
        const parts = String(args || '').trim().split(/\s+/).filter(Boolean);
        const sub = (parts[0] || '').toLowerCase();
        if (sub === 'why' || sub === 'restore') {
          const target = Number.parseInt(String(parts[1] || '').replace(/^0x/i, ''), 16);
          if (!Number.isFinite(target)) {
            commands.sendNotification(actorId, `Usage: /npcfilter ${sub} <npc hex id>`);
            return;
          }
          if (sub === 'restore') {
            try {
              _filter.restore(target);
              console.log(`[npc-spawn-filter] Restored 0x${target.toString(16)} by staff actor 0x${actorId.toString(16)}.`);
              commands.sendNotification(actorId, `NPC 0x${target.toString(16)} enabled again. The filter will leave it alone until restart.`);
            } catch (err) {
              commands.sendNotification(actorId, `Could not restore 0x${target.toString(16)}: ${err.message}`);
            }
            return;
          }
          const c = _filter.classifyActor(target);
          const state = _filter._decided.get(target) || (_filter._pending.has(target) ? 'pending' : 'not seen yet');
          commands.sendNotification(actorId, `0x${target.toString(16)} ${c.baseDesc || '(no base)'}: ${c.verdict} (${c.reason}). State: ${state}.`);
          return;
        }
        const s = _filter.stats;
        commands.sendNotification(
          actorId,
          `NPC filter: ${s.examined} examined, ${s.kept} kept, ${s.removed} disabled, ${s.pendingNow} waiting, ` +
          `${s.unknown} unreadable, ${s.errors} errors over ${s.sweeps} sweeps.`
        );
        // Diagnostics: what the server itself sees around the caller right now.
        try {
          const online = mp.get(0, 'onlinePlayers');
          const loc = mp.get(actorId, 'locationalData');
          const nb = mp.get(actorId, 'actorNeighbors');
          const list = Array.isArray(nb) ? nb : [];
          const world = list.filter((id) => id < 0xff000000);
          const pos = loc && Array.isArray(loc.pos) ? loc.pos.map((v) => Math.round(v)).join(', ') : '?';
          const sample = world.slice(0, 3).map((id) => {
            let base = '?';
            try { base = mp.get(id, 'baseDesc'); } catch { /* ignore */ }
            let disabled = '?';
            try { disabled = mp.get(id, 'isDisabled'); } catch { /* ignore */ }
            return `${id.toString(16)}(${base}${disabled === true ? ', disabled' : ''})`;
          }).join(' ');
          let selfDisabled = '?';
          try { selfDisabled = mp.get(actorId, 'isDisabled'); } catch { /* ignore */ }
          commands.sendNotification(
            actorId,
            `Server view: ${Array.isArray(online) ? online.length : '?'} online; you are 0x${actorId.toString(16)} ` +
            `in ${loc ? loc.cellOrWorldDesc : '?'} at ${pos}${selfDisabled === true ? ' (DISABLED)' : ''}; ` +
            `${list.length} neighbours, ${world.length} world NPCs ${sample}`
          );
        } catch (err) {
          commands.sendNotification(actorId, `Server view unavailable: ${err.message}`);
        }
      }
    }
  ];
}

module.exports = {
  DEFAULT_HOSTILE_FACTIONS,
  DEFAULT_CONFIG,
  DUNGEON_ENEMY_FACTIONS,
  loadConfig,
  createSpawnFilter,
  dungeonSpawns,
  start,
  stop,
  classifyActor,
  peacefulBases,
  commandDefs
};
