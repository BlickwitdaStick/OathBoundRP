'use strict';

/**
 * holdstone-service: stones known by their activator (placed in the Creation
 * Kit, nothing bound in game), organizations synced from holdstones.json,
 * activation blocking, parcel assignment, ranks and the parceling tool —
 * against an in-memory fake of the v33/v41 tables and a fake `mp`.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { describe, it, beforeEach, afterEach } = require('node:test');

const service = require('./holdstone-service');
const activationEvents = require('./core/activation-events');
const interactionRegistry = require('./core/interaction-registry');
const espm = require('./core/espm');
const rankKits = require('./core/rank-kits');

// ── fake world ──────────────────────────────────────────────────────────────
const FRONT_DOOR = 0xa1;
const INSIDE_DOOR = 0xa2;
const CHEST = 0xc1;
const ROOM_DOOR = 0x71;
const ROCK = 0xe1;
const WHITERUN_STONE = 0xb1;   // a placed "Whiterun Holdstone"
const WHITERUN_STONE_2 = 0xb2; // a second Whiterun stone elsewhere
const HROTHGAR_STONE = 0xb3;   // a placed "High Hrothgar Holdstone"
const GENERIC_STONE = 0xb9;    // the old generic "Holdstone" (800)
const DOOR_BASE = 0x1000;
const CHEST_BASE = 0x2000;
const ROCK_BASE = 0x3000;
const PLUGIN = 'Oathbound_Holdstone.esp';
const BASE_DESC_OF = {
  [FRONT_DOOR]: '1000:Skyrim.esm',
  [INSIDE_DOOR]: '1000:Skyrim.esm',
  [CHEST]: '2000:Skyrim.esm',
  [ROOM_DOOR]: '1000:Skyrim.esm',
  [ROCK]: '3000:Skyrim.esm',
  [WHITERUN_STONE]: `801:${PLUGIN}`,
  [WHITERUN_STONE_2]: `801:${PLUGIN}`,
  [HROTHGAR_STONE]: `80B:${PLUGIN}`,
  [GENERIC_STONE]: `800:${PLUGIN}`
};

const STONES = {
  plugin: PLUGIN,
  stones: [
    { id: 'whiterun', name: 'Whiterun', kind: 'hold', hold: 'whiterun', formId: '801' },
    { id: 'riverwood', name: 'Riverwood', kind: 'town', hold: 'whiterun', formId: '80a', parent: 'whiterun' },
    { id: 'high_hrothgar', name: 'High Hrothgar', kind: 'faction', hold: null, formId: '80b' },
    { id: 'imperial_legion', name: 'Imperial Legion', kind: 'faction', hold: 'solitude', formId: '80c' }
  ]
};

let inventories;
let openDoors;

function installMp() {
  inventories = new Map();
  openDoors = new Set();
  global.mp = {
    getDescFromId: (id) => `${id.toString(16)}:Skyrim.esm`,
    getIdFromDesc: (desc) => parseInt(desc.split(':')[0], 16),
    get: (id, prop) => {
      if (prop === 'baseDesc') return BASE_DESC_OF[id];
      if (prop === 'inventory') return { entries: (inventories.get(id) || []).map((e) => ({ ...e })) };
      if (prop === 'isOpen') return openDoors.has(id);
      if (prop === 'locationalData') return { cellOrWorldDesc: id === INSIDE_DOOR ? 'c1:Skyrim.esm' : '3c:Skyrim.esm', pos: [0, 0, 0] };
      return undefined;
    },
    set: (id, prop, value) => {
      if (prop === 'inventory') inventories.set(id, value.entries.map((e) => ({ ...e })));
      if (prop === 'isOpen') { if (value) openDoors.add(id); else openDoors.delete(id); }
    },
    lookupEspmRecordById: (id) => {
      if (id === DOOR_BASE) return { record: { type: 'DOOR', editorId: 'HouseDoor', fields: [] } };
      if (id === CHEST_BASE) return { record: { type: 'CONT', editorId: 'Chest', fields: [] } };
      if (id === ROCK_BASE) return { record: { type: 'STAT', editorId: 'Rock', fields: [] } };
      if (id === 0xc1) return { record: { type: 'CELL', editorId: 'BreezehomeInterior', fields: [] } };
      if (id === 0x3c) return { record: { type: 'WRLD', editorId: 'Tamriel', fields: [] } };
      if (id === FRONT_DOOR) {
        return { record: { type: 'REFR', fields: [{ type: 'XTEL', data: [INSIDE_DOOR, 0, 0, 0, 0, 0, 0, 0] }] } };
      }
      return {};
    }
  };
}

// ── fake database (only the statements holdstone-service issues) ────────────
function createDb() {
  const t = {
    holds: [{ id: 'whiterun', name: 'Whiterun Hold' }, { id: 'solitude', name: 'Haafingar' }, { id: 'riften', name: 'The Rift' }],
    // As migration v41 leaves them: holds copied from v33 with their ranks.
    stone_orgs: [
      { id: 'whiterun', name: 'Whiterun Hold', kind: 'hold', hold_id: 'whiterun', base_id: null },
      { id: 'riften', name: 'The Rift', kind: 'hold', hold_id: 'riften', base_id: null }
    ],
    stone_ranks: [
      { id: 1, org_id: 'whiterun', rank_key: 'citizen', name: 'Citizen', position: 10, is_leader: 0 },
      { id: 2, org_id: 'whiterun', rank_key: 'guard', name: 'Guard', position: 20, is_leader: 0 },
      { id: 3, org_id: 'whiterun', rank_key: 'steward', name: 'Steward', position: 30, is_leader: 1 },
      { id: 4, org_id: 'whiterun', rank_key: 'jarl', name: 'Jarl', position: 40, is_leader: 1 },
      { id: 5, org_id: 'riften', rank_key: 'citizen', name: 'Citizen', position: 10, is_leader: 0 }
    ],
    stone_members: [],
    parcels: [],
    parcel_objects: [],
    parcel_keyholders: [],
    parcel_lock_keys: [],
    characters: [
      { id: 10, first_name: 'Ana', last_name: 'Stone', char_number: 1, status: 'approved' },
      { id: 20, first_name: 'Bo', last_name: 'Guard', char_number: 2, status: 'approved' },
      { id: 30, first_name: 'Cy', last_name: 'Steward', char_number: 3, status: 'approved' },
      { id: 40, first_name: 'Di', last_name: 'Jarl', char_number: 4, status: 'approved' }
    ]
  };
  let nextParcel = 1;
  let nextRank = 100;
  const sql = (s) => s.replace(/\s+/g, ' ').trim();

  async function query(raw, p = []) {
    const s = sql(raw);
    if (s === 'SELECT id FROM holds') return t.holds.map((h) => ({ id: h.id }));
    if (s.startsWith('SELECT id, name FROM holds')) return t.holds;
    if (s.startsWith('SELECT id, name, kind, hold_id, parent_id, base_id FROM stone_orgs')) return t.stone_orgs;
    if (s === 'SELECT id FROM stone_orgs') return t.stone_orgs.map((o) => ({ id: o.id }));
    if (s.startsWith('UPDATE stone_orgs SET parent_id')) {
      const row = t.stone_orgs.find((o) => o.id === p[1]);
      if (row) row.parent_id = p[0];
      return {};
    }
    if (s === 'SELECT id, ladder_version FROM stone_orgs') return t.stone_orgs.map((o) => ({ id: o.id, ladder_version: o.ladder_version || 0 }));
    if (s.startsWith('UPDATE stone_orgs SET ladder_version')) {
      const row = t.stone_orgs.find((o) => o.id === p[1]);
      if (row) row.ladder_version = p[0];
      return {};
    }
    if (s.startsWith('SELECT rank_key, name, position FROM stone_ranks WHERE org_id')) {
      return t.stone_ranks.filter((r) => r.org_id === p[0]).map(({ rank_key, name, position }) => ({ rank_key, name, position }));
    }
    if (s.startsWith('UPDATE stone_ranks SET name')) {
      const row = t.stone_ranks.find((r) => r.org_id === p[1] && r.rank_key === p[2]);
      if (row) row.name = p[0];
      return {};
    }
    if (s.startsWith('INSERT IGNORE INTO rank_kit_issues')) {
      t.rank_kit_issues = t.rank_kit_issues || [];
      if (t.rank_kit_issues.some((r) => r.org_id === p[0] && r.character_id === p[1] && r.rank_key === p[2])) return { affectedRows: 0 };
      t.rank_kit_issues.push({ org_id: p[0], character_id: p[1], rank_key: p[2], style: p[3] });
      return { affectedRows: 1 };
    }
    if (s.startsWith('DELETE FROM rank_kit_issues')) {
      t.rank_kit_issues = (t.rank_kit_issues || []).filter((r) => !(r.org_id === p[0] && r.character_id === p[1] && (p.length < 3 || r.rank_key === p[2])));
      return {};
    }
    if (s === 'SELECT id, kind FROM stone_orgs') return t.stone_orgs.map((o) => ({ id: o.id, kind: o.kind }));
    if (s === 'SELECT DISTINCT org_id FROM stone_ranks') return [...new Set(t.stone_ranks.map((r) => r.org_id))].map((org_id) => ({ org_id }));
    if (s.startsWith('SELECT id, org_id, rank_key')) return t.stone_ranks;
    if (s.startsWith('SELECT org_id, character_id, rank_id')) return t.stone_members;
    if (s === 'SELECT id, org_id, hold_id, name, owner_character_id, sign_name FROM parcels') return t.parcels;
    if (s.startsWith('SELECT object_id, parcel_id')) return t.parcel_objects;
    if (s === 'SELECT parcel_id, character_id FROM parcel_keyholders ORDER BY added_at, character_id') return t.parcel_keyholders;
    if (s.startsWith('SELECT COALESCE(MAX(key_index), -1) + 1 AS next')) {
      return [{ next: t.parcel_lock_keys.reduce((m, r) => Math.max(m, r.key_index), -1) + 1 }];
    }
    if (s.startsWith('INSERT INTO parcel_lock_keys')) {
      if (t.parcel_lock_keys.some((r) => r.key_index === p[0])) throw new Error('Duplicate entry');
      t.parcel_lock_keys.push({ key_index: p[0], object_id: p[1] });
      return {};
    }
    if (s.startsWith('INSERT IGNORE INTO parcel_keyholders')) {
      if (!t.parcel_keyholders.some((r) => r.parcel_id === p[0] && r.character_id === p[1])) t.parcel_keyholders.push({ parcel_id: p[0], character_id: p[1] });
      return {};
    }
    if (s.startsWith('DELETE FROM parcel_keyholders')) {
      t.parcel_keyholders = t.parcel_keyholders.filter((r) => !(r.parcel_id === p[0] && r.character_id === p[1]));
      return {};
    }
    if (s === 'UPDATE parcel_objects SET locked = ? WHERE parcel_id = ?') {
      for (const r of t.parcel_objects) if (r.parcel_id === p[1]) r.locked = p[0];
      return {};
    }
    if (s === 'UPDATE parcel_objects SET locked = ? WHERE object_id = ?') {
      for (const r of t.parcel_objects) if (r.object_id === p[1]) r.locked = p[0];
      return {};
    }
    if (s.startsWith('UPDATE parcel_objects SET key_index = ?')) {
      for (const r of t.parcel_objects) if (r.object_id === p[1]) { r.key_index = p[0]; if (s.includes('locked = 1')) r.locked = 1; }
      return {};
    }
    if (s.includes('FROM characters WHERE char_number')) return t.characters.filter((c) => c.char_number === p[0]);
    if (s.includes('FROM characters WHERE id IN')) return t.characters.filter((c) => p.includes(c.id));

    if (s.startsWith('UPDATE stone_orgs SET base_id = NULL')) {
      for (const o of t.stone_orgs) if (o.base_id === p[0] && o.id !== p[1]) o.base_id = null;
      return {};
    }
    if (s.startsWith('INSERT INTO stone_orgs')) {
      const row = { id: p[0], name: p[1], kind: p[2], hold_id: p[3], base_id: p[4] };
      const existing = t.stone_orgs.find((o) => o.id === p[0]);
      if (existing) Object.assign(existing, row); else t.stone_orgs.push({ ...row, parent_id: null });
      return {};
    }
    if (s.startsWith('INSERT IGNORE INTO stone_ranks')) {
      if (!t.stone_ranks.some((r) => r.org_id === p[0] && r.rank_key === p[1])) {
        t.stone_ranks.push({ id: nextRank++, org_id: p[0], rank_key: p[1], name: p[2], position: p[3], is_leader: p[4] });
      }
      return {};
    }
    if (s.startsWith('INSERT INTO stone_ranks')) {
      const existing = t.stone_ranks.find((r) => r.org_id === p[0] && r.rank_key === p[1]);
      if (existing) Object.assign(existing, { name: p[2], position: p[3], is_leader: p[4] });
      else t.stone_ranks.push({ id: nextRank++, org_id: p[0], rank_key: p[1], name: p[2], position: p[3], is_leader: p[4] });
      return {};
    }
    if (s.startsWith('SELECT rank_key FROM stone_ranks WHERE org_id')) {
      return t.stone_ranks.filter((r) => r.org_id === p[0]).map((r) => ({ rank_key: r.rank_key })).sort((x, y) => x.rank_key.localeCompare(y.rank_key));
    }
    if (s.startsWith('SELECT COUNT(*) AS n FROM stone_members WHERE org_id')) {
      return [{ n: t.stone_members.filter((m) => m.org_id === p[0]).length }];
    }
    if (s === 'DELETE FROM stone_ranks WHERE org_id = ?') {
      t.stone_ranks = t.stone_ranks.filter((r) => r.org_id !== p[0]);
      return {};
    }
    if (s.startsWith('DELETE FROM stone_ranks')) {
      t.stone_ranks = t.stone_ranks.filter((r) => r.id !== p[0]);
      t.stone_members = t.stone_members.filter((m) => m.rank_id !== p[0]);
      return {};
    }
    if (s.startsWith('DELETE FROM stone_members')) {
      t.stone_members = t.stone_members.filter((r) => !(r.org_id === p[0] && r.character_id === p[1]));
      return {};
    }
    if (s.startsWith('INSERT INTO stone_members')) {
      t.stone_members = t.stone_members.filter((r) => !(r.org_id === p[0] && r.character_id === p[1]))
        .concat({ org_id: p[0], character_id: p[1], rank_id: p[2], pledge: p[3] });
      return {};
    }
    if (s.startsWith('INSERT INTO parcels')) {
      const id = nextParcel++;
      t.parcels.push({ id, org_id: p[0], hold_id: p[1], name: p[2] });
      return { insertId: id };
    }
    const upd = s.match(/^UPDATE parcels SET (\w+) = \? WHERE id = \?$/);
    if (upd) {
      const row = t.parcels.find((r) => r.id === p[1]);
      if (row) row[upd[1]] = p[0];
      return {};
    }
    if (s.startsWith('DELETE FROM parcels')) {
      t.parcels = t.parcels.filter((r) => r.id !== p[0]);
      t.parcel_objects = t.parcel_objects.filter((r) => r.parcel_id !== p[0]);
      t.parcel_keyholders = t.parcel_keyholders.filter((r) => r.parcel_id !== p[0]);
      return {};
    }
    if (s.startsWith('INSERT INTO parcel_objects')) {
      const existing = t.parcel_objects.find((r) => r.object_id === p[0]);
      if (existing) Object.assign(existing, { kind: p[2], key_index: p[3], locks: 1, partner_object_id: p[4] || existing.partner_object_id });
      else t.parcel_objects.push({ object_id: p[0], parcel_id: p[1], kind: p[2], key_index: p[3], locked: 1, locks: 1, partner_object_id: p[4] });
      return {};
    }
    if (s.startsWith('INSERT IGNORE INTO parcel_objects')) {
      if (!t.parcel_objects.some((r) => r.object_id === p[0])) {
        t.parcel_objects.push({ object_id: p[0], parcel_id: p[1], kind: 'door', key_index: p[2], locked: 1, locks: s.includes('1, 1, ?)') ? 1 : 0, partner_object_id: p[3] });
      }
      return {};
    }
    if (s.startsWith('DELETE FROM parcel_objects')) {
      t.parcel_objects = t.parcel_objects.filter((r) => r.object_id !== p[0]);
      return {};
    }
    if (s.startsWith('UPDATE parcel_objects SET locks')) {
      const row = t.parcel_objects.find((r) => r.object_id === p[1]);
      if (row) row.locks = p[0];
      return {};
    }
    throw new Error(`fake db: unhandled SQL: ${s}`);
  }
  return { query, tables: t };
}

// ── fake players ────────────────────────────────────────────────────────────
// actorId → characterId. 0xff000001 is staff.
const PLAYERS = {
  0xff000001: { characterId: 1, firstName: 'Staff', lastName: 'Member' },
  0xff000010: { characterId: 10, firstName: 'Ana', lastName: 'Stone' },
  0xff000020: { characterId: 20, firstName: 'Bo', lastName: 'Guard' },
  0xff000030: { characterId: 30, firstName: 'Cy', lastName: 'Steward' },
  0xff000040: { characterId: 40, firstName: 'Di', lastName: 'Jarl' }
};
const STAFF = 0xff000001;
const ANA = 0xff000010;
const BO = 0xff000020;
const STAFF_ACTOR = { isStaff: true, characterId: 1 };

let db;
let notes;
let menus;
let modals;
let focus;
let timers;
let errors;

function setup() {
  installMp();
  espm._limparCache();
  service._resetForTest();
  activationEvents._resetForTest();
  interactionRegistry._reset();
  db = createDb();
  notes = [];
  menus = [];
  modals = [];
  focus = [];
  timers = [];
  errors = [];
  service.configure({
    db,
    commands: {
      getActiveCharacterData: (actorId) => PLAYERS[actorId] || null,
      getActiveActorByCharacterId: (characterId) => {
        const hit = Object.entries(PLAYERS).find(([, v]) => v.characterId === characterId);
        return hit ? Number(hit[0]) : null;
      },
      sendNotification: (actorId, message) => notes.push({ actorId, message })
    },
    isStaff: (actorId) => actorId === STAFF,
    sendModal: (actorId, type, data) => modals.push({ actorId, type, data }),
    setBrowserFocus: (actorId, focused) => focus.push({ actorId, focused }),
    openInteractionMenu: (actorId, targetId) => menus.push({ actorId, targetId }),
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    stoneList: () => STONES,
    hasDbItem: async () => false,
    removeItem: async () => false,
    logger: { log() {}, error: (...a) => errors.push(a.join(' ')) }
  });
}

async function boot() {
  setup();
  await service.syncOrganizations();
  await service.reload();
}

const desc = (id) => `${id.toString(16)}:Skyrim.esm`;
const lastNote = (actorId) => [...notes].reverse().find((n) => n.actorId === actorId)?.message;
/** Locked objects stay shut for everyone; this says whether the actor is told they may unlock it. */
const mayUnlock = (id, actorId) => service.handleActivation(id, actorId) === false && lastNote(actorId) === "It's locked. Press G to unlock it.";
const flush = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); };

describe('holdstone-service: stones from holdstones.json', () => {
  beforeEach(boot);
  afterEach(() => { delete global.mp; });

  it('the shipped holdstones.json is valid: unique ids and formIds, known kinds', () => {
    const real = JSON.parse(fs.readFileSync(service.STONES_FILE, 'utf8'));
    assert.equal(real.plugin, 'Oathbound_Holdstone.esp');
    const ids = real.stones.map((s) => s.id);
    const forms = real.stones.map((s) => parseInt(s.formId, 16));
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(new Set(forms).size, forms.length);
    assert.ok(forms.every((f) => f > 0x800 && f <= 0xfff), 'own records of a light plugin, 800 is the generic stone');
    for (const s of real.stones) assert.ok(['hold', 'town', 'faction', 'thanedom', 'council'].includes(s.kind), s.id);
    for (const id of ['whiterun', 'riverwood', 'high_hrothgar', 'imperial_legion', 'solitude']) assert.ok(ids.includes(id), id);
    const byId = Object.fromEntries(real.stones.map((s) => [s.id, s]));
    assert.equal(byId.high_hrothgar.kind, 'faction');
    assert.equal(byId.imperial_legion.kind, 'faction');
    assert.equal(byId.riverwood.parent, 'whiterun');
    assert.equal(byId.riverwood.kind, 'thanedom', 'Riverwood is a thanedom under Whiterun (RP Design)');
    for (const st of real.stones) if (st.parent) assert.ok(ids.includes(st.parent), `${st.id}: parent ${st.parent} exists`);
  });

  it('boot creates one organization per stone, keeps existing ranks, seeds ladders for new ones', () => {
    const orgs = Object.fromEntries(db.tables.stone_orgs.map((o) => [o.id, o]));
    assert.equal(orgs.whiterun.base_id, `801:${PLUGIN}`);
    assert.equal(orgs.whiterun.name, 'Whiterun', 'name comes from holdstones.json');
    assert.equal(orgs.high_hrothgar.kind, 'faction');
    assert.equal(orgs.riverwood.parent_id, 'whiterun');
    assert.equal(orgs.whiterun.parent_id, null);
    assert.equal(orgs.high_hrothgar.hold_id, null);
    assert.equal(orgs.riften.base_id, null, 'a hold with no stone in the list keeps none');
    const keys = (org) => db.tables.stone_ranks.filter((r) => r.org_id === org).map((r) => r.rank_key);
    // Whiterun had the old default ladder and nobody in it: it moves to the RP Design ladder.
    assert.deepEqual(keys('whiterun'), ['citizen', 'recruit', 'guard', 'veteran_guard', 'sergeant', 'quartermaster', 'court_mage', 'captain', 'commander', 'thane', 'sworn_sword', 'housecarl', 'steward', 'jarl']);
    assert.deepEqual(keys('high_hrothgar'), ['recruit', 'member', 'veteran', 'officer', 'leader']);
    assert.deepEqual(keys('riverwood'), ['resident', 'guard', 'reeve'], 'a town gets the town ladder');
    assert.deepEqual(keys('imperial_legion'), ['recruit', 'member', 'veteran', 'officer', 'leader']);
  });

  it('booting twice changes nothing', async () => {
    const before = JSON.stringify(db.tables);
    await service.syncOrganizations();
    assert.equal(JSON.stringify(db.tables), before);
  });

  it('a seat hold that does not exist is stored as none; bad entries are skipped', async () => {
    service.configure({ stoneList: () => ({ plugin: PLUGIN, stones: [
      { id: 'thane_x', name: 'Thanedom X', kind: 'thanedom', hold: 'atlantis', formId: '80d' },
      { id: 'Bad Id', name: 'Bad', kind: 'hold', hold: null, formId: '80e' },
      { id: 'nokind', name: 'No kind', kind: 'empire', hold: null, formId: '80f' }
    ] }) });
    await service.syncOrganizations();
    const thane = db.tables.stone_orgs.find((o) => o.id === 'thane_x');
    assert.equal(thane.hold_id, null);
    assert.equal(thane.kind, 'thanedom');
    assert.ok(!db.tables.stone_orgs.some((o) => o.id === 'nokind' || o.id === 'Bad Id'));
    assert.equal(errors.length, 2);
  });
});

describe('holdstone-service: a stone placed in the Creation Kit works without binding', () => {
  beforeEach(boot);
  afterEach(() => { delete global.mp; });

  it('E on any reference of an organization activator opens its menu', () => {
    assert.equal(service.orgOfStoneRef(WHITERUN_STONE), 'whiterun');
    assert.equal(service.orgOfStoneRef(WHITERUN_STONE_2), 'whiterun', 'two stones of one organization');
    assert.equal(service.orgOfStoneRef(HROTHGAR_STONE), 'high_hrothgar', 'hex case does not matter');
    assert.equal(service.handleActivation(HROTHGAR_STONE, ANA), false);
    assert.deepEqual(menus, [{ actorId: ANA, targetId: HROTHGAR_STONE }]);
  });

  it('the generic stone belongs to no one: E says so (and tells staff why) instead of doing nothing', () => {
    assert.equal(service.handleActivation(GENERIC_STONE, ANA), false);
    assert.match(lastNote(ANA), /belongs to no one/);
    service.handleActivation(GENERIC_STONE, STAFF);
    assert.match(lastNote(STAFF), /800:Oathbound_Holdstone\.esp\) is not in data\/holdstones\.json/);
    assert.deepEqual(menus, []);
  });

  it('the generic stone and ordinary objects are not stones', () => {
    assert.equal(service.orgOfStoneRef(GENERIC_STONE), null);
    assert.equal(service.orgOfStoneRef(ROCK), null);
    assert.equal(service.handleActivation(ROCK, ANA), undefined);
    assert.deepEqual(menus, []);
  });

  it('the stone menu: everyone sees it, only leaders see leadership actions', async () => {
    service.registerInteractions();
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 10, name: 'Ana' }, 'citizen');
    const ctx = { actorId: ANA, characterId: 10, target: { formId: WHITERUN_STONE }, data: {} };
    assert.equal(await interactionRegistry.get('holdstone.view').canSee(ctx), true);
    assert.equal(await interactionRegistry.get('holdstone.create_parcel').canSee(ctx), false);
    assert.equal(await interactionRegistry.get('holdstone.view').canSee({ ...ctx, target: { formId: ROCK } }), false);

    await interactionRegistry.get('holdstone.view').execute(ctx);
    const panel = modals.at(-1);
    assert.equal(panel.type, 'holdstone:open');
    assert.equal(panel.data.orgName, 'Whiterun');
    assert.equal(panel.data.kind, 'Hold');
    assert.equal(panel.data.yourRank, 'Citizen');
    assert.equal(panel.data.canManage, false);
    assert.deepEqual(panel.data.allegiances, [{ name: 'Whiterun', kind: 'Hold', rank: 'Citizen' }]);
    // The menu gets the mouse once the page says it is shown, and gives it back when it closes.
    assert.deepEqual(focus, [{ actorId: ANA, focused: false }], 'a stale focus is dropped first');
    assert.equal(await service.handleUiEvent(ANA, { type: 'holdstone:shown' }), true);
    assert.deepEqual(focus.at(-1), { actorId: ANA, focused: true });
    assert.equal(await service.handleUiEvent(ANA, { type: 'holdstone:shown' }), true);
    assert.equal(focus.length, 2, 'a second "shown" changes nothing');
    assert.equal(await service.handleUiEvent(ANA, { type: 'holdstone:close' }), true);
    assert.deepEqual(focus.at(-1), { actorId: ANA, focused: false });
    assert.equal(await service.handleUiEvent(ANA, { type: 'holdstone:other' }), false);
  });

  it('High King of Skyrim: staff add it to one stone, only staff grant it, one holder, its own title', async () => {
    assert.equal((await service.addHighKingRank('whiterun')).ok, true);
    assert.equal((await service.addHighKingRank('solitude')).ok, false, 'one stone in Skyrim has it');
    const jarl = { characterId: 40, isStaff: false };
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 40, name: 'Di Jarl' }, 'jarl');
    assert.equal((await service.setMemberRank(jarl, 'whiterun', { id: 10, name: 'Ana' }, 'high_king')).ok, false, 'a Jarl cannot name one');
    const r = await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 10, name: 'Ana' }, 'high_king');
    assert.equal(r.ok, true);
    assert.equal(r.message, 'Ana is now High King of Skyrim.');
    assert.deepEqual(service.titlesOf(10), ['High King of Skyrim']);
    assert.equal((await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 11, name: 'Bo' }, 'high_king')).ok, false, 'one High King at a time');
  });

  it('an older game UI that never says "shown" still gets the mouse after a moment', async () => {
    service.registerInteractions();
    const ctx = { actorId: ANA, characterId: 10, target: { formId: WHITERUN_STONE }, data: {} };
    await interactionRegistry.get('holdstone.view').execute(ctx);
    assert.deepEqual(focus, [{ actorId: ANA, focused: false }]);
    timers.at(-1)();
    assert.deepEqual(focus.at(-1), { actorId: ANA, focused: true });
  });

  it('High Hrothgar: staff tie themselves to it', async () => {
    service.registerInteractions();
    await service.setMemberRank(STAFF_ACTOR, 'high_hrothgar', { id: 1, name: 'Staff Member' }, 'leader');
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 1, name: 'Staff Member' }, 'citizen');
    const ctx = { actorId: STAFF, characterId: 1, target: { formId: HROTHGAR_STONE }, data: {} };
    await interactionRegistry.get('holdstone.view').execute(ctx);
    const panel = modals.at(-1).data;
    assert.equal(panel.kind, 'Faction');
    assert.equal(panel.seat, null);
    assert.equal(panel.yourRank, 'Leader');
    assert.deepEqual(panel.allegiances.map((a) => a.name), ['High Hrothgar', 'Whiterun']);
  });
});

describe('holdstone-service: one home and one faction at a time', () => {
  beforeEach(async () => {
    await boot();
    service.registerInteractions();
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 40, name: 'Di Jarl' }, 'jarl');
    await service.setMemberRank(STAFF_ACTOR, 'imperial_legion', { id: 30, name: 'Cy Steward' }, 'leader');
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 10, name: 'Ana Stone' }, 'citizen');
  });
  afterEach(() => { delete global.mp; });

  const pledges = (characterId) => db.tables.stone_members.filter((m) => m.character_id === characterId).map((m) => `${m.org_id}:${m.pledge}`).sort();
  const LEGATE = { characterId: 30, isStaff: false };

  it('a hold and a faction together are fine', async () => {
    const r = await service.setMemberRank(LEGATE, 'imperial_legion', { id: 10, name: 'Ana Stone' }, 'recruit');
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(pledges(10), ['imperial_legion:faction', 'whiterun:home']);
  });

  it('a second faction is refused until the first is left', async () => {
    await service.setMemberRank(STAFF_ACTOR, 'high_hrothgar', { id: 10, name: 'Ana Stone' }, 'recruit');
    const r = await service.setMemberRank(LEGATE, 'imperial_legion', { id: 10, name: 'Ana Stone' }, 'recruit');
    assert.equal(r.ok, false);
    assert.match(r.message, /already sworn to High Hrothgar as their faction/);
    await service.leaveStone({ actorId: ANA, characterId: 10, isStaff: false }, 'high_hrothgar');
    assert.equal((await service.setMemberRank(LEGATE, 'imperial_legion', { id: 10, name: 'Ana Stone' }, 'recruit')).ok, true);
  });

  it('a second home is refused too: a thanedom or town counts as a home', async () => {
    await service.setMemberRank(STAFF_ACTOR, 'riverwood', { id: 30, name: 'Cy Steward' }, 'reeve');
    const r = await service.setMemberRank({ characterId: 30, isStaff: false }, 'riverwood', { id: 10, name: 'Ana Stone' }, 'resident');
    assert.equal(r.ok, false);
    assert.match(r.message, /already sworn to Whiterun as their home/);
    assert.deepEqual(pledges(10), ['whiterun:home']);
  });

  it('a new rank at the same stone is no second pledge', async () => {
    const r = await service.setMemberRank({ characterId: 40, isStaff: false }, 'whiterun', { id: 10, name: 'Ana Stone' }, 'guard');
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(pledges(10), ['whiterun:home']);
  });

  it('staff move a player straight to another home; the faction stays', async () => {
    await service.setMemberRank(STAFF_ACTOR, 'imperial_legion', { id: 10, name: 'Ana Stone' }, 'recruit');
    await service.setMemberRank(STAFF_ACTOR, 'riverwood', { id: 10, name: 'Ana Stone' }, 'resident');
    assert.deepEqual(pledges(10), ['imperial_legion:faction', 'riverwood:home']);
  });

  it('"Leave this stone" shows only to members and needs the box ticked', async () => {
    const leave = interactionRegistry.get('holdstone.leave');
    const ana = { actorId: ANA, characterId: 10, target: { formId: WHITERUN_STONE }, data: { confirm: false } };
    assert.equal(await leave.canSee(ana), true);
    assert.equal(await leave.canSee({ ...ana, actorId: BO, characterId: 20 }), false);
    assert.match((await leave.execute(ana)).message, /Tick the box/);
    assert.deepEqual(pledges(10), ['whiterun:home']);
    assert.match((await leave.execute({ ...ana, data: { confirm: true } })).message, /no longer pledged to Whiterun/);
    assert.deepEqual(pledges(10), []);
  });

  it('the panel tells someone sworn to another home where they stand', async () => {
    await service.setMemberRank(STAFF_ACTOR, 'imperial_legion', { id: 10, name: 'Ana Stone' }, 'recruit');
    const riverwood = await service.orgPayload('riverwood', { characterId: 10, isStaff: false });
    assert.equal(riverwood.pledgedTo, 'Whiterun');
    const legion = await service.orgPayload('imperial_legion', { characterId: 10, isStaff: false });
    assert.equal(legion.yourRank, 'Recruit');
    assert.equal(legion.pledgedTo, null);
  });
});

describe('holdstone-service: Bruma and Cyrodiil stones', () => {
  it('Bruma is a hold with Cyrodiil titles; its four thanedoms answer to it; five Cyrodiil factions', () => {
    const real = JSON.parse(fs.readFileSync(service.STONES_FILE, 'utf8'));
    const byId = Object.fromEntries(real.stones.map((s) => [s.id, s]));
    assert.equal(byId.bruma.kind, 'hold');
    assert.equal(byId.bruma.rankNames.jarl, 'Count');
    for (const id of ['applewatch', 'greenwood', 'snowstone_rest', 'stoneridge_mine']) {
      assert.equal(byId[id].kind, 'thanedom', id);
      assert.equal(byId[id].parent, 'bruma', id);
    }
    for (const id of ['imperial_legion_cyrodiil', 'bruma_fighters_guild', 'bruma_synod_conclave', 'thieves_guild_cyrodiil', 'dark_brotherhood_cyrodiil']) {
      assert.equal(byId[id].kind, 'faction', id);
    }
    assert.deepEqual(byId.imperial_legion_cyrodiil.ranks, byId.imperial_legion.ranks, 'same Legion ladder');
  });
});

describe('holdstone-service: Riverwood answers to Whiterun', () => {
  const parcelLocks = require('./core/parcel-locks');
  const JARL = { characterId: 40, isStaff: false };
  const JARL_ACTOR = 0xff000040;
  const RIVERWOOD_STONE = 0xb4;

  beforeEach(async () => {
    await boot();
    service.registerInteractions();
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 40, name: 'Di Jarl' }, 'jarl');
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 20, name: 'Bo Guard' }, 'guard');
  });
  afterEach(() => { delete global.mp; });

  it('the Jarl, not an Advisor, is the one who can summon the Council', async () => {
    assert.equal(service.jarlHoldOf(40), 'whiterun');
    assert.equal(service.jarlHoldOf(20), null);
    assert.equal(service.setAdvisor, undefined);
    assert.equal(service.advisorOrgOf, undefined);
  });

  it('the Jarl of Whiterun leads Riverwood: names its Reeve, creates and locks its parcels', async () => {
    const r = await service.setMemberRank(JARL, 'riverwood', { id: 10, name: 'Ana Stone' }, 'reeve');
    assert.equal(r.ok, true, r.message);
    const p = await service.createParcel('riverwood', 'Sleeping Giant Inn');
    assert.equal(p.ok, true);
    const idx = service.getIndex();
    assert.equal(parcelLocks.canManageOrg(idx, 'riverwood', JARL), true);
    assert.equal(parcelLocks.canLockParcel(idx, idx.parcels.get(p.parcelId), JARL), true);
  });

  it('the Reeve of Riverwood does not lead Whiterun; a Whiterun Guard does not lead Riverwood', async () => {
    await service.setMemberRank(STAFF_ACTOR, 'riverwood', { id: 10, name: 'Ana Stone' }, 'reeve');
    const idx = service.getIndex();
    assert.equal(parcelLocks.canManageOrg(idx, 'whiterun', { characterId: 10 }), false);
    assert.equal(parcelLocks.canManageOrg(idx, 'riverwood', { characterId: 20 }), false);
    const r = await service.setMemberRank({ characterId: 20 }, 'riverwood', { id: 30, name: 'Cy' }, 'resident');
    assert.equal(r.ok, false);
  });

  it('the Riverwood panel says it answers to Whiterun; the Whiterun panel lists Riverwood', async () => {
    BASE_DESC_OF[RIVERWOOD_STONE] = `80a:${PLUGIN}`;
    try {
      await interactionRegistry.get('holdstone.view').execute({ actorId: JARL_ACTOR, characterId: 40, target: { formId: RIVERWOOD_STONE }, data: {} });
      const rw = modals.at(-1).data;
      assert.equal(rw.orgName, 'Riverwood');
      assert.deepEqual(rw.answersTo, ['Whiterun']);
      assert.equal(rw.canManage, true, 'the Jarl sees leadership actions at the Riverwood stone');
      await interactionRegistry.get('holdstone.view').execute({ actorId: JARL_ACTOR, characterId: 40, target: { formId: WHITERUN_STONE }, data: {} });
      assert.deepEqual(modals.at(-1).data.vassals, ['Riverwood']);
    } finally {
      delete BASE_DESC_OF[RIVERWOOD_STONE];
    }
  });

  it('locked Riverwood doors: keyholders and keys may unlock them, the Jarl of Whiterun may not', async () => {
    const p = await service.createParcel('riverwood', 'Mill');
    await service.addObject(p.parcelId, desc(CHEST), 'container');
    assert.equal(service.handleActivation(CHEST, JARL_ACTOR), false);
    await service.addKeyholder(p.parcelId, { id: 20, name: 'Bo Guard' });
    assert.equal(mayUnlock(CHEST, BO), true);
  });

  it('the owner is a keyholder; signs are trimmed, checked and cleared', async () => {
    const p = await service.createParcel('riverwood', 'Mill');
    await service.addKeyholder(p.parcelId, { id: 20, name: 'Bo Guard' });
    assert.equal((await service.setOwner(p.parcelId, { id: 21, name: 'Nobody' })).ok, false);
    assert.equal((await service.setOwner(p.parcelId, { id: 20, name: 'Bo Guard' })).ok, true);
    assert.equal(parcelLocks.ownerOf(service.getIndex().parcels.get(p.parcelId)), 20);
    assert.equal((await service.setSign(p.parcelId, '  The   <b>Mill</b> ')).ok, true);
    assert.equal(service.getIndex().parcels.get(p.parcelId).signName, 'The bMill/b');
    assert.equal((await service.setSign(p.parcelId, 'x')).ok, false);
    await service.setSign(p.parcelId, '');
    assert.equal(service.getIndex().parcels.get(p.parcelId).signName, null);
  });

  it('a stone can rename its ladder or bring its own ranks', async () => {
    service.configure({ stoneList: () => ({ plugin: PLUGIN, stones: [
      { id: 'raven_rock', name: 'Raven Rock', kind: 'hold', hold: null, formId: '80d', rankNames: { jarl: 'Councilor', steward: 'Castellan', housecarl: 'House Guard' } },
      { id: 'guild', name: 'Guild', kind: 'faction', hold: null, formId: '80e', ranks: ['Footpad', 'Prowler', { name: 'Shadow', key: 'shadow_hand', position: 25 }, '*Guild Master'] },
      { id: 'broken', name: 'Broken', kind: 'town', hold: null, formId: '80f', ranks: ['Same', 'Same'] }
    ] }) });
    await service.syncOrganizations();
    const ranks = (org) => db.tables.stone_ranks.filter((r) => r.org_id === org).map((r) => [r.rank_key, r.name, r.position, r.is_leader]);
    const rr = Object.fromEntries(ranks('raven_rock').map((r) => [r[0], r[1]]));
    assert.equal(rr.jarl, 'Councilor');
    assert.equal(rr.steward, 'Castellan');
    assert.equal(rr.housecarl, 'House Guard');
    assert.equal(rr.guard, 'Guard', 'ranks not renamed keep the ladder name');
    assert.deepEqual(ranks('guild'), [['footpad', 'Footpad', 10, 0], ['prowler', 'Prowler', 20, 0], ['shadow_hand', 'Shadow', 25, 0], ['guild_master', 'Guild Master', 40, 1]]);
    assert.deepEqual(ranks('broken').map((r) => r[0]), ['resident', 'guard', 'reeve'], 'a bad list falls back to the kind ladder');
    assert.ok(errors.some((e) => /broken: bad "ranks"/.test(e)));
  });

  it('the real Raven Rock and Skaal stones rename the hold ladder; every village thanedom answers to its hold', () => {
    const real = JSON.parse(fs.readFileSync(require.resolve('./data/holdstones.json'), 'utf8'));
    const byId = Object.fromEntries(real.stones.map((s) => [s.id, s]));
    assert.deepEqual(byId.raven_rock.rankNames, { jarl: 'Councilor', steward: 'Castellan', housecarl: 'House Guard', recruit: 'Redoran Recruit', thane: 'Redoran Ally' });
    assert.equal(byId.skaal_village.rankNames.jarl, 'Shaman');
    for (const id of ['rorikstead', 'dragon_bridge', 'ivarstead', 'shors_stone', 'kynesgrove', 'karthwasten', 'helgen']) {
      assert.equal(byId[id].kind, 'thanedom', id);
      assert.equal(byId[id].parent, byId[id].hold, id);
    }
  });

  it('a parent that is not an organization is ignored with a log line', async () => {
    service.configure({ stoneList: () => ({ plugin: PLUGIN, stones: [{ id: 'orphan', name: 'Orphan', kind: 'town', hold: null, formId: '80d', parent: 'atlantis' }] }) });
    await service.syncOrganizations();
    assert.equal(db.tables.stone_orgs.find((o) => o.id === 'orphan').parent_id, null);
    assert.ok(errors.some((e) => /parent "atlantis"/.test(e)));
  });
});

describe('holdstone-service: parcel assignment', () => {
  beforeEach(boot);
  afterEach(() => { delete global.mp; });

  it('creates a parcel and adds a door; the teleport partner shares its lock', async () => {
    const created = await service.createParcel('whiterun', 'Barracks');
    assert.equal(created.ok, true);
    assert.match(created.message, /vacant/);
    assert.equal(db.tables.parcels[0].hold_id, 'whiterun', 'located in the organization seat');
    assert.equal(service.findTeleportPartner(FRONT_DOOR), desc(INSIDE_DOOR));

    const added = await service.addObject(created.parcelId, desc(FRONT_DOOR), 'door', { partnerDesc: desc(INSIDE_DOOR) });
    assert.equal(added.ok, true, added.message);
    assert.match(added.message, /other side/);
    assert.deepEqual(db.tables.parcel_objects.map((r) => [r.object_id, r.locks, r.key_index]), [[desc(FRONT_DOOR), 1, 0], [desc(INSIDE_DOOR), 1, 0]], 'both sides share one lock and both lock');
    assert.equal(service.getIndex().objectsById.get(FRONT_DOOR).parcelId, created.parcelId);
  });

  it('added from inside the house, both sides of the door lock', async () => {
    const created = await service.createParcel('whiterun', 'Breezehome');
    const added = await service.addObject(created.parcelId, desc(INSIDE_DOOR), 'door', { partnerDesc: desc(FRONT_DOOR) });
    assert.equal(added.ok, true, added.message);
    assert.match(added.message, /both sides/);
    const locks = Object.fromEntries(db.tables.parcel_objects.map((r) => [r.object_id, r.locks]));
    assert.deepEqual(locks, { [desc(FRONT_DOOR)]: 1, [desc(INSIDE_DOOR)]: 1 });
  });

  it('a council parcel has no hold; the Legion and the city can both name one "Barracks"', async () => {
    const hall = await service.createParcel('high_hrothgar', 'Council Hall');
    assert.equal(hall.ok, true);
    assert.equal(db.tables.parcels.at(-1).hold_id, null);
    assert.equal((await service.createParcel('whiterun', 'Barracks')).ok, true);
    assert.equal((await service.createParcel('imperial_legion', 'Barracks')).ok, true);
  });

  it('refuses an object that already belongs to another parcel', async () => {
    const a = await service.createParcel('whiterun', 'House A');
    const b = await service.createParcel('imperial_legion', 'House B');
    assert.equal((await service.addObject(a.parcelId, desc(CHEST), 'container')).ok, true);
    const clash = await service.addObject(b.parcelId, desc(CHEST), 'container');
    assert.equal(clash.ok, false);
    assert.match(clash.message, /already belongs to parcel #/);
  });

  it('rejects bad input: unknown kind, malformed FormDesc, duplicate names, unknown stone', async () => {
    const p = await service.createParcel('whiterun', 'Mill');
    assert.equal((await service.addObject(p.parcelId, desc(ROCK), 'statue')).ok, false);
    assert.equal((await service.addObject(p.parcelId, '12345', 'door')).ok, false);
    assert.equal((await service.createParcel('whiterun', 'mill')).ok, false);
    assert.match((await service.createParcel('nowhere', 'Mill')).message, /Unknown stone/);
    assert.equal(service.normalizeDesc('0x000A1:Skyrim.esm'), 'a1:Skyrim.esm');
    assert.equal(service.normalizeDesc("0x0081F:ClefJ's Morthal.esp"), "81f:ClefJ's Morthal.esp");
    assert.equal(service.normalizeDesc('81f: Skyrim.esm'), null);
  });

  it('removing an object unlocks it; deleting a parcel unlocks all of it', async () => {
    const p = await service.createParcel('whiterun', 'Shed');
    await service.addObject(p.parcelId, desc(CHEST), 'container');
    assert.equal(service.handleActivation(CHEST, ANA), false);
    assert.equal((await service.removeObject(desc(CHEST))).ok, true);
    assert.equal(service.handleActivation(CHEST, ANA), undefined);

    await service.addObject(p.parcelId, desc(CHEST), 'container');
    await service.deleteParcel(p.parcelId);
    assert.equal(service.handleActivation(CHEST, ANA), undefined);
  });

  it('detects doors and containers from the base record', () => {
    assert.equal(service.detectKind(FRONT_DOOR), 'door');
    assert.equal(service.detectKind(CHEST), 'container');
    assert.equal(service.detectKind(ROCK), null);
  });
});

describe('holdstone-service: keys and locks (Candlehearth)', () => {
  const ANA_ACTOR = { actorId: ANA, characterId: 10, isStaff: false };
  const BO_ACTOR = { actorId: BO, characterId: 20, isStaff: false };
  const keyOf = (formId) => service.getIndex().objectsById.get(formId).keyFormId;
  const carried = (actorId) => inventories.get(actorId) || [];
  let hall;

  beforeEach(async () => {
    await boot();
    hall = (await service.createParcel('whiterun', 'Candlehearth Hall', { id: 10, name: 'Ana Stone' })).parcelId;
    await service.addObject(hall, desc(FRONT_DOOR), 'door', { partnerDesc: desc(INSIDE_DOOR) });
    await service.addObject(hall, desc(ROOM_DOOR), 'door');
    await service.addObject(hall, desc(CHEST), 'container');
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 40, name: 'Di Jarl' }, 'jarl');
  });
  afterEach(() => { delete global.mp; });

  it('every door and container gets its own lock and key', () => {
    const keys = [keyOf(FRONT_DOOR), keyOf(ROOM_DOOR), keyOf(CHEST)];
    assert.equal(new Set(keys).size, 3);
    assert.deepEqual(keys, [0x900, 0x901, 0x902]);
    assert.equal(keyOf(INSIDE_DOOR), keyOf(FRONT_DOOR), 'the inside of the front door shares its lock');
  });

  it('a stranger, and even the Jarl, get "It\'s locked."; the keyholder and staff are told to unlock it first', () => {
    activationEvents.subscribe('holdstones', service.handleActivation);
    assert.equal(global.mp.onActivate(ROOM_DOOR, BO), false);
    assert.equal(lastNote(BO), "It's locked.");
    assert.equal(service.handleActivation(ROOM_DOOR, 0xff000040), false, 'the Jarl');
    for (const id of [FRONT_DOOR, ROOM_DOOR, CHEST]) {
      assert.equal(service.handleActivation(id, ANA), false);
      assert.equal(lastNote(ANA), "It's locked. Press G to unlock it.");
      assert.equal(service.handleActivation(id, STAFF), false);
    }
  });

  it('a cut key carries the name the keyholder gave it and opens only its own lock', async () => {
    const cut1 = await service.cutKey(ANA_ACTOR, desc(ROOM_DOOR), 'Room 1');
    assert.equal(cut1.ok, true, cut1.message);
    const key = carried(ANA).find((e) => e.baseId === keyOf(ROOM_DOOR));
    assert.deepEqual(key, { baseId: 0x901, count: 1, name: 'Room 1' });
    inventories.set(BO, [key]);
    assert.equal(mayUnlock(ROOM_DOOR, BO), true, 'Room 1 unlocks room 1');
    assert.equal(mayUnlock(CHEST, BO), false, 'not storage');
    assert.equal(mayUnlock(FRONT_DOOR, BO), false, 'not the front door');
  });

  it('two keys with the same name do not open each other\'s locks', async () => {
    await service.cutKey(ANA_ACTOR, desc(CHEST), 'Room 1');
    const chestKey = carried(ANA).find((e) => e.baseId === keyOf(CHEST));
    inventories.set(BO, [chestKey]);
    assert.equal(chestKey.name, 'Room 1');
    assert.equal(mayUnlock(ROOM_DOOR, BO), false);
    assert.equal(mayUnlock(CHEST, BO), true);
  });

  it('only keyholders and staff cut keys; a key needs a name', async () => {
    assert.equal((await service.cutKey(BO_ACTOR, desc(ROOM_DOOR), 'Copy')).ok, false);
    inventories.set(BO, [{ baseId: keyOf(ROOM_DOOR), count: 1, name: 'Room 1' }]);
    assert.equal((await service.cutKey(BO_ACTOR, desc(ROOM_DOOR), 'Copy')).ok, false, 'a renter cannot copy their key');
    assert.equal((await service.cutKey(ANA_ACTOR, desc(ROOM_DOOR), '   ')).ok, false);
    assert.equal((await service.cutKey({ actorId: STAFF, characterId: 1, isStaff: true }, desc(ROOM_DOOR), 'Spare')).ok, true);
  });

  it('fitting a new lock takes a Lock, kills every old key and hands over the new one', async () => {
    await service.cutKey(ANA_ACTOR, desc(ROOM_DOOR), 'Room 1');
    inventories.set(BO, [carried(ANA).find((e) => e.baseId === keyOf(ROOM_DOOR))]);
    assert.equal(mayUnlock(ROOM_DOOR, BO), true);

    assert.match((await service.fitLock(ANA_ACTOR, desc(ROOM_DOOR), 'Room 1 (new)')).message, /You need a Lock/);
    inventories.set(ANA, [...carried(ANA), { baseId: 0x3012, count: 2 }]);
    const fitted = await service.fitLock(ANA_ACTOR, desc(ROOM_DOOR), 'Room 1 (new)');
    assert.equal(fitted.ok, true, fitted.message);
    assert.equal(keyOf(ROOM_DOOR), 0x903, 'a fresh key, never a reused one');
    assert.equal(carried(ANA).find((e) => e.baseId === 0x3012).count, 1, 'one Lock used');
    assert.deepEqual(carried(ANA).find((e) => e.baseId === 0x903), { baseId: 0x903, count: 1, name: 'Room 1 (new)' });
    assert.equal(mayUnlock(ROOM_DOOR, BO), false, 'the old key is useless');
    assert.equal(keyOf(CHEST), 0x902, 'other locks are untouched');
  });

  it('a renter with a key can fit no lock', async () => {
    inventories.set(BO, [{ baseId: keyOf(ROOM_DOOR), count: 1 }, { baseId: 0x3012, count: 1 }]);
    assert.equal((await service.fitLock(BO_ACTOR, desc(ROOM_DOOR), 'Mine now')).ok, false);
  });

  it('each lock locks and unlocks on its own; "Lock all" covers the parcel', async () => {
    await service.setObjectLocked(desc(ROOM_DOOR), false);
    assert.equal(service.handleActivation(ROOM_DOOR, BO), undefined);
    assert.equal(service.handleActivation(CHEST, BO), false);
    await service.setObjectLocked(desc(FRONT_DOOR), false);
    assert.equal(service.handleActivation(INSIDE_DOOR, BO), undefined);
    await service.setParcelLocked(hall, true);
    assert.equal(service.handleActivation(ROOM_DOOR, BO), false);
  });

  it('locking a door that stands open shuts it', async () => {
    await service.setObjectLocked(desc(ROOM_DOOR), false);
    openDoors.add(ROOM_DOOR);
    await service.setObjectLocked(desc(ROOM_DOOR), true);
    assert.equal(openDoors.has(ROOM_DOOR), false);
    openDoors.add(ROOM_DOOR);
    assert.equal(service.handleActivation(ROOM_DOOR, BO), false);
    assert.equal(openDoors.has(ROOM_DOOR), false, 'pressing a locked open door shuts it too');
  });

  it('a locked door holds from inside too; a side made an exit never blocks', async () => {
    assert.equal(service.handleActivation(INSIDE_DOOR, BO), false, 'no walking out of a locked cell');
    await service.setObjectLocks(desc(INSIDE_DOOR), false);
    assert.equal(service.handleActivation(INSIDE_DOOR, BO), undefined);
  });

  it('never blocks unknown objects or NPC casters', () => {
    assert.equal(service.handleActivation(ROCK, BO), undefined);
    assert.equal(service.handleActivation(FRONT_DOOR, 0xff0000aa), undefined, 'NPC / no character');
  });

  it('a parceled container holds a hidden seal so it never empties and never refills', () => {
    const seal = (id) => (inventories.get(id) || []).filter((e) => e.baseId === 0x8f0);
    assert.deepEqual(seal(CHEST), [{ baseId: 0x8f0, count: 1 }]);
    inventories.set(CHEST, []);
    service.handleActivation(CHEST, ANA);
    assert.deepEqual(seal(CHEST), [{ baseId: 0x8f0, count: 1 }], 'put back when opened');
    service.handleActivation(CHEST, ANA);
    assert.equal(seal(CHEST).length, 1, 'never twice');
    assert.deepEqual(seal(ROOM_DOOR), [], 'doors get none');
  });

  it('keyholders: leaders add and remove them; the stone shows Owned or Vacant', async () => {
    service.registerInteractions();
    const empty = (await service.createParcel('whiterun', 'Empty house')).parcelId;
    await service.addKeyholder(hall, { id: 20, name: 'Bo Guard' });
    assert.match(lastNote(BO), /keyholder of "Candlehearth Hall"/);
    assert.equal(mayUnlock(CHEST, BO), true);
    await service.removeKeyholder(hall, { id: 20, name: 'Bo Guard' });
    assert.equal(mayUnlock(CHEST, BO), false);

    const payload = await service.orgPayload('whiterun', { characterId: 10, isStaff: false });
    const byId = Object.fromEntries(payload.parcels.map((p) => [p.id, p]));
    assert.equal(byId[hall].status, 'Owned');
    assert.deepEqual(byId[hall].keyholders.map((k) => k.name), ['Ana Stone #1']);
    assert.equal(byId[hall].mine, true);
    assert.equal(byId[empty].status, 'Vacant');
    assert.equal(byId[hall].doors, 3);
    assert.equal(byId[hall].containers, 1);

    const addAction = interactionRegistry.get('holdstone.add_keyholder');
    assert.equal(await addAction.canSee({ actorId: ANA, characterId: 10, target: { formId: WHITERUN_STONE }, data: {} }), false, 'keyholders do not add keyholders');
    assert.equal(await addAction.canSee({ actorId: 0xff000040, characterId: 40, target: { formId: WHITERUN_STONE }, data: {} }), true, 'the Jarl does');
    const res = await addAction.execute({ actorId: 0xff000040, characterId: 40, target: { formId: WHITERUN_STONE }, data: { parcelId: empty, player: 2 } });
    assert.match(res.message, /Bo Guard is now a keyholder of "Empty house"/);
  });

  it('K at a door opens its lock menu; the menu shows nothing to anyone else', async () => {
    service.registerInteractions();
    const cutKeyAction = interactionRegistry.get('parcel.cut_key');
    const ctx = { actorId: ANA, characterId: 10, target: { formId: ROOM_DOOR }, data: { name: 'Room 1' } };
    assert.equal(await cutKeyAction.canSee(ctx), false, 'not on the plain E prompt');
    service.openKeyMenu(ANA, ROOM_DOOR);
    assert.deepEqual(menus.at(-1), { actorId: ANA, targetId: ROOM_DOOR });
    assert.equal(await cutKeyAction.canSee(ctx), true);
    assert.equal(await interactionRegistry.get('parcel.fit_lock').canSee(ctx), false, 'no Lock carried');
    assert.match((await cutKeyAction.execute(ctx)).message, /You cut a key: "Room 1"/);
    service.openKeyMenu(BO, ROOM_DOOR);
    assert.equal(await cutKeyAction.canSee({ ...ctx, actorId: BO, characterId: 20 }), false);
  });

  it('objects from before keys get their own lock at boot; both sides of a door share one', async () => {
    db.tables.parcel_objects.push(
      { object_id: 'f1:Skyrim.esm', parcel_id: hall, kind: 'door', key_index: null, locked: 1, locks: 1, partner_object_id: 'f2:Skyrim.esm' },
      { object_id: 'f2:Skyrim.esm', parcel_id: hall, kind: 'door', key_index: null, locked: 1, locks: 0, partner_object_id: 'f1:Skyrim.esm' }
    );
    await service.reload();
    assert.equal(await service.ensureLocks() > 0, true);
    const rows = db.tables.parcel_objects.filter((r) => r.object_id.startsWith('f'));
    assert.equal(rows[0].key_index, 3);
    assert.equal(rows[1].key_index, 3);
  });
});

describe('holdstone-service: ranks', () => {
  beforeEach(async () => {
    await boot();
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 30, name: 'Cy Steward' }, 'steward');
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 40, name: 'Di Jarl' }, 'jarl');
  });
  afterEach(() => { delete global.mp; });

  it('a steward sets a guard, and the player is told', async () => {
    const r = await service.setMemberRank({ characterId: 30, isStaff: false }, 'whiterun', { id: 20, name: 'Bo Guard' }, 'guard');
    assert.equal(r.ok, true, r.message);
    assert.match(lastNote(BO), /now Guard of Whiterun/);
  });

  it('a steward cannot crown a jarl or demote one, nor rank anyone in another organization', async () => {
    const steward = { characterId: 30, isStaff: false };
    assert.equal((await service.setMemberRank(steward, 'whiterun', { id: 20, name: 'Bo' }, 'jarl')).ok, false);
    assert.equal((await service.setMemberRank(steward, 'whiterun', { id: 40, name: 'Di' }, 'none')).ok, false);
    assert.equal((await service.setMemberRank(steward, 'imperial_legion', { id: 20, name: 'Bo' }, 'recruit')).ok, false);
  });

  it('unknown rank keys are refused with the list of ranks', async () => {
    const r = await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 20, name: 'Bo' }, 'emperor');
    assert.equal(r.ok, false);
    assert.match(r.message, /citizen, recruit, guard, .*steward, jarl/);
  });

  it('staff edit a ladder: add a rank, remove one', async () => {
    assert.equal((await service.addRank('high_hrothgar', 'greybeard', 50, true, 'Greybeard')).ok, true);
    assert.equal(service.getIndex().ranksByOrg.get('high_hrothgar').at(-1).key, 'greybeard');
    assert.equal((await service.removeRank('high_hrothgar', 'greybeard')).ok, true);
    assert.equal((await service.addRank('high_hrothgar', 'x', 10, false, 'Clash')).ok, false, 'position taken');
  });

  it('character numbers resolve from the database', async () => {
    assert.deepEqual(await service.characterByNumber(2), { id: 20, name: 'Bo Guard', number: 2 });
    assert.equal(await service.characterByNumber(99), null);
  });
});

describe('holdstone-service: ladder upgrade', () => {
  beforeEach(boot);
  afterEach(() => { delete global.mp; });

  it('an organization below the ladder version gets the ranks it lacks once; renamed ranks stay', async () => {
    db.tables.stone_members.push({ org_id: 'whiterun', character_id: 20, rank_id: db.tables.stone_ranks.find((r) => r.org_id === 'whiterun' && r.rank_key === 'guard').id });
    db.tables.stone_ranks = db.tables.stone_ranks.filter((r) => !(r.org_id === 'whiterun' && ['recruit', 'sergeant'].includes(r.rank_key)));
    db.tables.stone_ranks.find((r) => r.org_id === 'whiterun' && r.rank_key === 'guard').name = 'Shield';
    for (const o of db.tables.stone_orgs) o.ladder_version = 0;
    service.configure({ stoneList: () => ({ plugin: PLUGIN, stones: [
      { ...STONES.stones[0], rankNames: { captain: 'Captain of the Gate', sergeant: 'Gate Sergeant' } },
      ...STONES.stones.slice(1)
    ] }) });
    await service.syncOrganizations();
    const rank = (key) => db.tables.stone_ranks.find((r) => r.org_id === 'whiterun' && r.rank_key === key);
    assert.ok(rank('recruit'), 'missing rank added');
    assert.equal(rank('sergeant').name, 'Gate Sergeant');
    assert.equal(rank('guard').name, 'Shield', 'a name staff chose is kept');
    assert.equal(rank('captain').name, 'Captain of the Gate', 'a default name takes the stone name');
    assert.equal(db.tables.stone_members.length, 1, 'members untouched');
    assert.ok(db.tables.stone_orgs.every((o) => o.ladder_version === 2));

    db.tables.stone_ranks = db.tables.stone_ranks.filter((r) => r !== rank('recruit'));
    await service.syncOrganizations();
    assert.equal(rank('recruit'), undefined, 'a rank deleted after the upgrade is not added back');
  });

  it('without migration v45 the boot logs it and goes on', async () => {
    const query = db.query;
    db.query = async (s, p) => { if (/ladder_version/.test(s)) throw new Error("Unknown column 'ladder_version'"); return query(s, p); };
    service.configure({ db });
    await service.syncOrganizations();
    assert.ok(errors.some((e) => /migration v45/.test(e)));
  });
});

describe('holdstone-service: rank kits and perks', () => {
  let given;
  let changed;
  beforeEach(async () => {
    await boot();
    given = [];
    changed = [];
    service.configure({
      giveItem: async (actorId, characterId, baseId, count, reason) => { given.push({ actorId, characterId, baseId, reason }); return true; },
      onRankChanged: (characterId, actorId) => changed.push([characterId, actorId])
    });
    rankKits.setData({
      stones: { whiterun: {
        signature: { from: 'guard', perks: ['BlockRunner'] },
        ranks: {
          guard: { track: 'military', perks: ['ShieldWall20'], kits: { light: ['10:Skyrim.esm', '11:Skyrim.esm'], heavy: ['20:Skyrim.esm'] } },
          recruit: { track: 'military', perks: ['ShieldWall00'], kits: { light: ['30:Skyrim.esm'] } }
        }
      } },
      uniforms: {}
    });
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 20, name: 'Bo Guard' }, 'guard');
  });
  afterEach(() => { delete global.mp; rankKits.load(); });
  beforeEach(() => service.registerInteractions());

  const bo = { actorId: BO, characterId: 20, isStaff: false };

  it('a rank change re-pushes perks and the gear check for the player', () => {
    assert.deepEqual(changed.at(-1), [20, BO]);
  });

  it('a guard draws the light or the heavy kit, once', async () => {
    const r = await service.drawKit(bo, 'whiterun', 'light');
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(given.map((g) => g.baseId), [0x10, 0x11]);
    assert.match(given[0].reason, /rank_kit:whiterun:guard:light/);
    const again = await service.drawKit(bo, 'whiterun', 'heavy');
    assert.equal(again.ok, false);
    assert.match(again.message, /already drew/);
    assert.equal(given.length, 2);
  });

  it('a style the rank lacks, or no rank, is refused', async () => {
    const r = await service.drawKit(bo, 'whiterun', 'clothes');
    assert.equal(r.ok, false);
    assert.match(r.message, /light armor or heavy armor/);
    assert.equal((await service.drawKit({ actorId: ANA, characterId: 10 }, 'whiterun', 'light')).ok, false);
  });

  it('one kit per rank, ever: not after a demotion and promotion back, nor after leaving', async () => {
    assert.equal((await service.drawKit(bo, 'whiterun', 'light')).ok, true);
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 20, name: 'Bo Guard' }, 'recruit');
    assert.equal((await service.drawKit(bo, 'whiterun', 'light')).ok, true, 'the recruit kit is a different rank');
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 20, name: 'Bo Guard' }, 'none');
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 20, name: 'Bo Guard' }, 'guard');
    const again = await service.drawKit(bo, 'whiterun', 'heavy');
    assert.equal(again.ok, false);
    assert.match(again.message, /given once/);
    assert.deepEqual(given.map((g) => g.baseId), [0x10, 0x11, 0x30]);
    assert.equal(interactionRegistry.get('holdstone.reissue_kit'), undefined, 'no leader re-issue');
  });

  it('rank perks: the track below and the signature', () => {
    assert.deepEqual(service.rankPerksOf(20).sort(), ['BlockRunner', 'ShieldWall00', 'ShieldWall20']);
    assert.deepEqual(service.rankPerksOf(10), []);
  });
});

describe('holdstone-service: parceling tool and commands', () => {
  beforeEach(boot);
  afterEach(() => { delete global.mp; });

  it('with the tool on, E on a door opens the parcel menu instead of the door', async () => {
    const p = await service.createParcel('whiterun', 'Hall');
    service.startParcelTool(STAFF, p.parcelId);
    assert.equal(service.handleActivation(FRONT_DOOR, STAFF), false);
    assert.deepEqual(menus, [{ actorId: STAFF, targetId: FRONT_DOOR }]);
    service.stopTool(STAFF);
    assert.equal(service.handleActivation(FRONT_DOOR, STAFF), undefined);
  });

  it('staff commands refuse non-staff; /holdstone list shows every organization', async () => {
    await service.handleParcelCommand(ANA, 'create whiterun Sneaky');
    assert.match(lastNote(ANA), /Staff only/);
    assert.equal(db.tables.parcels.length, 0);
    await service.handleHoldstoneCommand(STAFF, 'list');
    assert.match(lastNote(STAFF), /high_hrothgar \(Faction\)/);
    assert.match(lastNote(STAFF), /riverwood \(Town\)/);
    assert.match(lastNote(STAFF), /riften \(Hold, no stone\)/);
  });

  it('/holdrank works with any stone key', async () => {
    await service.handleHoldRankCommand(STAFF, `imperial_legion 0x${BO.toString(16)} officer`);
    assert.match(lastNote(STAFF), /Bo Guard is now Officer of Imperial Legion/);
    await flush();
  });

  it('interactions: the add/remove actions follow the tool and never treat a stone as a door', async () => {
    service.registerInteractions();
    const p = await service.createParcel('whiterun', 'Hall');
    const add = interactionRegistry.get('parcel.add_object');
    const remove = interactionRegistry.get('parcel.remove_object');
    const ctx = { actorId: STAFF, characterId: 1, target: { formId: CHEST }, data: {} };

    assert.equal(await add.canSee(ctx), false, 'tool off');
    service.startParcelTool(STAFF, p.parcelId);
    assert.equal(await add.canSee(ctx), true);
    assert.equal(await add.canSee({ ...ctx, target: { formId: WHITERUN_STONE } }), false);
    assert.equal(await remove.canSee(ctx), false);

    const res = await add.execute(ctx);
    assert.match(res.message, /Container added/);
    assert.equal(await add.canSee(ctx), false, 'already in this parcel');
    assert.equal(await remove.canSee(ctx), true);

    const notDoor = await add.execute({ ...ctx, target: { formId: ROCK } });
    assert.match(notDoor.message, /Only doors and containers/);
  });
});

describe('holdstone-service: leaders edit their own rank ladder', () => {
  const JARL = { characterId: 40, isStaff: false };
  const STEWARD = { characterId: 41, isStaff: false };
  const rankOf = (key) => service.getIndex().ranksByOrg.get('whiterun').find((r) => r.key === key);

  beforeEach(async () => {
    await boot();
    service.registerInteractions();
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 40, name: 'Di Jarl' }, 'jarl');
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 41, name: 'Ed Steward' }, 'steward');
    await service.setMemberRank(STAFF_ACTOR, 'whiterun', { id: 10, name: 'Ana Stone' }, 'citizen');
  });
  afterEach(() => { delete global.mp; });

  it('a Jarl renames ranks below them, members keep the rank', async () => {
    const r = await service.leaderRenameRank(JARL, 'whiterun', 'citizen', 'Freeholder');
    assert.equal(r.ok, true, r.message);
    assert.equal(rankOf('citizen').name, 'Freeholder');
    assert.equal(service.getIndex().members.get('whiterun:10'), rankOf('citizen').id);
    assert.equal((await service.leaderRenameRank(JARL, 'whiterun', 'steward', 'Seneschal')).ok, true);
  });

  it('a Steward cannot touch the Jarl or their own rank, nor a citizen with a name already used', async () => {
    assert.match((await service.leaderRenameRank(STEWARD, 'whiterun', 'jarl', 'King')).message, /only change ranks below Steward/);
    assert.match((await service.leaderRenameRank(STEWARD, 'whiterun', 'steward', 'Boss')).message, /only change ranks below Steward/);
    assert.match((await service.leaderRenameRank(STEWARD, 'whiterun', 'citizen', 'Guard')).message, /already a rank called Guard/);
    assert.equal((await service.leaderRenameRank(STEWARD, 'whiterun', 'citizen', 'Townsfolk')).ok, true);
    assert.match((await service.leaderRenameRank({ characterId: 10, isStaff: false }, 'whiterun', 'recruit', 'X Y')).message, /Only the leaders/);
  });

  it('a new rank goes between the chosen rank and the one below it', async () => {
    const r = await service.leaderAddRank(STEWARD, 'whiterun', 'Hold Herald', 'housecarl');
    assert.equal(r.ok, true, r.message);
    const herald = rankOf('hold_herald');
    assert.ok(herald.position < rankOf('housecarl').position && herald.position > rankOf('sworn_sword').position);
    assert.equal(herald.isLeader, false);
    assert.match((await service.leaderAddRank(STEWARD, 'whiterun', 'Regent', 'jarl')).message, /only change ranks below Steward/);
    assert.match((await service.leaderAddRank(STEWARD, 'whiterun', 'hold herald', 'citizen')).message, /already a rank called/);
    assert.equal((await service.leaderAddRank(JARL, 'whiterun', 'Peasant', 'citizen')).ok, true);
    assert.ok(rankOf('peasant').position < rankOf('citizen').position);
  });

  it('only empty ranks are removed, and never the Jarl or Steward', async () => {
    assert.match((await service.leaderRemoveRank(JARL, 'whiterun', 'citizen')).message, /1 member\(s\) still hold Citizen/);
    assert.match((await service.leaderRemoveRank(JARL, 'whiterun', 'steward')).message, /cannot be removed; rename it instead/);
    const r = await service.leaderRemoveRank(JARL, 'whiterun', 'court_mage');
    assert.equal(r.ok, true, r.message);
    assert.equal(rankOf('court_mage'), undefined);
  });

  it('the stone menu offers the rank actions to leaders only, through the same checks', async () => {
    const ctx = { actorId: ANA, characterId: 10, target: { formId: WHITERUN_STONE }, data: { rank: 'recruit', name: 'Levy' } };
    assert.equal(await interactionRegistry.get('holdstone.rename_rank').canSee(ctx), false);
    assert.match((await interactionRegistry.get('holdstone.rename_rank').execute(ctx)).message, /Only its leaders/);
    const staff = { ...ctx, actorId: STAFF, characterId: 99 };
    assert.match((await interactionRegistry.get('holdstone.rename_rank').execute(staff)).message, /Recruit is now called Levy/);
    assert.match((await interactionRegistry.get('holdstone.add_rank').execute({ ...staff, data: { name: 'Serf', below: 'citizen' } })).message, /New rank Serf/);
    assert.match((await interactionRegistry.get('holdstone.remove_rank').execute({ ...staff, data: { rank: 'serf' } })).message, /removed/);
  });
});
