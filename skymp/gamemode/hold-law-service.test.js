'use strict';

const assert = require('node:assert/strict');
const { describe, it, beforeEach, afterEach } = require('node:test');

const parcelLocks = require('./core/parcel-locks');
const interactionRegistry = require('./core/interaction-registry');
const law = require('./hold-law-service');

const STATES = { NORMAL: 'NORMAL', RESTRAINED: 'RESTRAINED', IMPRISONED: 'IMPRISONED', SURRENDERED: 'SURRENDERED', DOWNED: 'DOWNED' };

// Characters
const JARL = 1;       // Jarl of Whiterun
const STEWARD = 2;    // Steward of Whiterun
const GUARD = 3;      // Guard of Riverwood (a town under Whiterun)
const CITIZEN = 4;    // Citizen of Whiterun
const OUTLAW = 5;     // no stone
const SOL_JARL = 6;   // Jarl of Solitude
const WIN_JARL = 7;   // Jarl of Windhelm
const NUMBERS = { 101: JARL, 102: STEWARD, 103: GUARD, 104: CITIZEN, 105: OUTLAW, 106: SOL_JARL, 107: WIN_JARL };

/** Parcels of Whiterun: #1 held by the citizen, #2 vacant, #3 a Riverwood parcel. */
let PARCEL_KEYS = [];
const PARCELS = [
  { id: 1, org_id: 'whiterun', hold_id: 'whiterun', name: 'Breezehome', owner_character_id: null },
  { id: 2, org_id: 'whiterun', hold_id: 'whiterun', name: 'Hall', owner_character_id: null },
  { id: 3, org_id: 'riverwood', hold_id: 'whiterun', name: 'Mill', owner_character_id: null }
];

function buildIndex(members) {
  return parcelLocks.buildIndex({
    parcels: PARCELS,
    keyholders: PARCEL_KEYS,
    holds: [{ id: 'whiterun', name: 'Whiterun' }],
    orgs: [
      { id: 'whiterun', name: 'Whiterun', kind: 'hold', hold_id: 'whiterun' },
      { id: 'solitude', name: 'Solitude', kind: 'hold', hold_id: 'solitude' },
      { id: 'windhelm', name: 'Windhelm', kind: 'hold', hold_id: 'windhelm' },
      { id: 'riverwood', name: 'Riverwood', kind: 'town', hold_id: 'whiterun', parent_id: 'whiterun' },
      { id: 'companions', name: 'Companions', kind: 'faction', hold_id: null }
    ],
    ranks: [
      { id: 1, org_id: 'whiterun', rank_key: 'citizen', name: 'Citizen', position: 20, is_leader: 0 },
      { id: 2, org_id: 'whiterun', rank_key: 'steward', name: 'Steward', position: 90, is_leader: 1 },
      { id: 3, org_id: 'whiterun', rank_key: 'jarl', name: 'Jarl', position: 100, is_leader: 1 },
      { id: 4, org_id: 'riverwood', rank_key: 'guard', name: 'Guard', position: 20, is_leader: 0 },
      { id: 5, org_id: 'solitude', rank_key: 'jarl', name: 'Jarl', position: 100, is_leader: 1 },
      { id: 6, org_id: 'windhelm', rank_key: 'jarl', name: 'Jarl', position: 100, is_leader: 1 },
      { id: 7, org_id: 'companions', rank_key: 'member', name: 'Member', position: 20, is_leader: 0 }
    ],
    members
  });
}

const BASE_MEMBERS = [
  { org_id: 'whiterun', character_id: JARL, rank_id: 3 },
  { org_id: 'whiterun', character_id: STEWARD, rank_id: 2 },
  { org_id: 'riverwood', character_id: GUARD, rank_id: 4 },
  { org_id: 'whiterun', character_id: CITIZEN, rank_id: 1 },
  { org_id: 'solitude', character_id: SOL_JARL, rank_id: 5 },
  { org_id: 'windhelm', character_id: WIN_JARL, rank_id: 6 }
];

/** In-memory tables for the queries hold-law-service makes. */
function createDb() {
  const t = {
    holds: [{ id: 'whiterun', name: 'Whiterun', tax_rate: 0.05, treasury: 0 }],
    hold_laws: [], criminal_records: [], hold_banishments: [], hold_alliances: [], hold_alliance_members: [],
    hold_alliance_invites: [], hold_jails: [], prison_records: [], custody_records: [], hold_death_sentences: [],
    parcels: PARCELS.map((r) => ({ id: r.id, weekly_tax: 0, tax_owed: 0, tax_payer_id: null, tax_due_ms: null }))
  };
  let nextId = 1;
  const query = async (sql, p = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT id, tax_rate, treasury FROM holds')) return t.holds.map((r) => ({ ...r }));
    if (q.startsWith('INSERT INTO holds')) {
      const row = t.holds.find((r) => r.id === p[0]);
      if (row) row.tax_rate = p[2]; else t.holds.push({ id: p[0], name: p[1], tax_rate: p[2], treasury: 0 });
      return {};
    }
    if (q.startsWith('SELECT hold_id, laws FROM hold_laws')) return t.hold_laws;
    if (q.startsWith('INSERT INTO hold_laws')) {
      t.hold_laws = t.hold_laws.filter((r) => r.hold_id !== p[0]);
      t.hold_laws.push({ hold_id: p[0], laws: p[1] });
      return {};
    }
    if (q.startsWith('SELECT COALESCE(SUM(bounty)')) {
      return [{ total: t.criminal_records.filter((r) => r.character_id === p[0] && r.hold === p[1] && !r.resolved).reduce((a, r) => a + r.bounty, 0) }];
    }
    if (q.startsWith('SELECT hold, SUM(bounty)')) {
      const sums = new Map();
      for (const r of t.criminal_records) if (r.character_id === p[0] && !r.resolved) sums.set(r.hold, (sums.get(r.hold) || 0) + r.bounty);
      return [...sums].map(([hold, total]) => ({ hold, total }));
    }
    if (q.startsWith('INSERT INTO criminal_records')) {
      t.criminal_records.push({ character_id: p[0], crime: p[1], bounty: p[2], hold: p[3], witness: p[4], resolved: 0 });
      return {};
    }
    if (q.startsWith('UPDATE criminal_records SET resolved = 1')) {
      for (const r of t.criminal_records) if (r.character_id === p[0] && r.hold === p[1]) r.resolved = 1;
      return {};
    }
    if (q.startsWith('SELECT hold_id, character_id, banished_by, reason FROM hold_banishments')) return t.hold_banishments;
    if (q.startsWith('INSERT INTO hold_banishments')) {
      t.hold_banishments.push({ hold_id: p[0], character_id: p[1], banished_by: p[2], reason: p[3] });
      return {};
    }
    if (q.startsWith('DELETE FROM hold_banishments')) {
      t.hold_banishments = t.hold_banishments.filter((r) => !(r.hold_id === p[0] && r.character_id === p[1]));
      return {};
    }
    if (q.startsWith('SELECT id, name FROM hold_alliances')) return t.hold_alliances;
    if (q.startsWith('SELECT hold_id, alliance_id FROM hold_alliance_members')) return t.hold_alliance_members;
    if (q.startsWith('SELECT from_hold, to_hold, name FROM hold_alliance_invites')) return t.hold_alliance_invites;
    if (q.startsWith('INSERT INTO hold_alliance_invites')) {
      t.hold_alliance_invites = t.hold_alliance_invites.filter((r) => !(r.from_hold === p[0] && r.to_hold === p[1]));
      t.hold_alliance_invites.push({ from_hold: p[0], to_hold: p[1], name: p[2] });
      return {};
    }
    if (q.startsWith('DELETE FROM hold_alliance_invites WHERE from_hold = ? AND to_hold = ?')) {
      t.hold_alliance_invites = t.hold_alliance_invites.filter((r) => !(r.from_hold === p[0] && r.to_hold === p[1]));
      return {};
    }
    if (q.startsWith('DELETE FROM hold_alliance_invites WHERE to_hold = ?')) {
      t.hold_alliance_invites = t.hold_alliance_invites.filter((r) => r.to_hold !== p[0]);
      return {};
    }
    if (q.startsWith('DELETE FROM hold_alliance_invites WHERE name = ?')) {
      t.hold_alliance_invites = t.hold_alliance_invites.filter((r) => !(r.name === p[0] && [p[1], p[2]].includes(r.from_hold)));
      return {};
    }
    if (q.startsWith('INSERT INTO hold_alliances')) {
      const id = nextId++;
      t.hold_alliances.push({ id, name: p[0] });
      return { insertId: id };
    }
    if (q.startsWith('INSERT INTO hold_alliance_members')) {
      t.hold_alliance_members.push({ hold_id: p[0], alliance_id: p[1] });
      return {};
    }
    if (q.startsWith('DELETE FROM hold_alliance_members')) {
      t.hold_alliance_members = t.hold_alliance_members.filter((r) => r.hold_id !== p[0]);
      return {};
    }
    if (q.startsWith('DELETE FROM hold_alliances')) {
      t.hold_alliances = t.hold_alliances.filter((r) => r.id !== p[0]);
      t.hold_alliance_members = t.hold_alliance_members.filter((r) => r.alliance_id !== p[0]);
      return {};
    }
    if (q.startsWith('UPDATE hold_alliances SET name')) {
      t.hold_alliances.find((r) => r.id === p[1]).name = p[0];
      return {};
    }
    if (q.startsWith('SELECT * FROM hold_jails')) return t.hold_jails;
    if (q.startsWith('INSERT INTO hold_jails')) {
      t.hold_jails = t.hold_jails.filter((r) => r.hold_id !== p[0]);
      t.hold_jails.push({ hold_id: p[0], cell_desc: p[1], pos_x: p[2], pos_y: p[3], pos_z: p[4], exit_desc: null });
      return {};
    }
    if (q.startsWith('UPDATE hold_jails SET exit_desc')) {
      Object.assign(t.hold_jails.find((r) => r.hold_id === p[4]), { exit_desc: p[0], exit_x: p[1], exit_y: p[2], exit_z: p[3] });
      return {};
    }
    if (q.startsWith('DELETE FROM hold_jails')) {
      t.hold_jails = t.hold_jails.filter((r) => r.hold_id !== p[0]);
      return {};
    }
    if (q.startsWith('SELECT character_id, hold_id, cell_id, held_x')) return t.prison_records.filter((r) => r.status === 'active' && r.held_x != null);
    if (q.startsWith("UPDATE prison_records SET status = 'escaped'")) {
      for (const r of t.prison_records) if (r.character_id === p[0] && r.status === 'active') r.status = 'escaped';
      return {};
    }
    if (q.startsWith("UPDATE custody_records SET status = 'escaped'")) return {};
    if (q.startsWith('SELECT hold_id, character_id, sentenced_by, reason FROM hold_death_sentences')) return t.hold_death_sentences;
    if (q.startsWith('INSERT INTO hold_death_sentences')) {
      t.hold_death_sentences = t.hold_death_sentences.filter((r) => !(r.hold_id === p[0] && r.character_id === p[1]));
      t.hold_death_sentences.push({ hold_id: p[0], character_id: p[1], sentenced_by: p[2], reason: p[3] });
      return {};
    }
    if (q.startsWith('DELETE FROM hold_death_sentences')) {
      t.hold_death_sentences = t.hold_death_sentences.filter((r) => !(r.hold_id === p[0] && r.character_id === p[1]));
      return {};
    }
    if (q.startsWith('SELECT character_id, restrained_by_character_id FROM character_restraints')) return [];
    if (q.startsWith('SELECT id, weekly_tax, tax_owed, tax_payer_id, tax_due_ms FROM parcels')) return t.parcels.filter((r) => r.weekly_tax > 0 || r.tax_owed > 0).map((r) => ({ ...r }));
    if (q.startsWith('UPDATE parcels SET weekly_tax')) {
      Object.assign(t.parcels.find((r) => r.id === p[4]), { weekly_tax: p[0], tax_owed: p[1], tax_payer_id: p[2], tax_due_ms: p[3] });
      return {};
    }
    throw new Error(`unexpected query: ${q}`);
  };
  return { tables: t, query };
}

let db;
let notes;
let placed;
let locs;
let states;
let intervals;
let transfers;
const offline = new Set();
let members;
let timers;
let roll;
let items;
let worn;
let executed;
const CUFFS = 0x103941;
const BLOCK = 0xb10c;

/** Players online: actorId = 0x100 + characterId. */
const actorOfCharacter = (c) => 0x100 + c;
const as = (c, isStaff = false) => ({ actorId: actorOfCharacter(c), characterId: c, isStaff });
const STAFF = { actorId: 0x999, characterId: null, isStaff: true };
const lastNote = (c) => [...notes].reverse().find((n) => n.actorId === actorOfCharacter(c))?.message;

async function setup() {
  law._resetForTest();
  interactionRegistry._reset();
  db = createDb();
  notes = [];
  placed = [];
  locs = new Map();
  states = new Map();
  intervals = [];
  transfers = [];
  members = BASE_MEMBERS.slice();
  timers = [];
  roll = 0.99;
  items = new Map();
  worn = [];
  executed = [];
  let index = buildIndex(members);
  const fakeMp = {
    get: (actorId, prop) => (prop === 'locationalData' ? locs.get(actorId) || null : null),
    set: (actorId, prop, value) => {
      if (prop === 'locationalData') {
        placed.push({ actorId, ...value });
        locs.set(actorId, { cellOrWorldDesc: value.cellOrWorldDesc, pos: value.pos.slice(), rot: value.rot });
      }
    }
  };
  law.configure({
    db,
    commands: {
      getActiveCharacterData: (actorId) => (!offline.has(actorId) && actorId >= 0x100 && actorId < 0x200 ? { characterId: actorId - 0x100 } : null),
      getActiveActorByCharacterId: (c) => actorOfCharacter(c),
      sendNotification: (actorId, message) => notes.push({ actorId, message })
    },
    holdstones: {
      getIndex: () => index,
      orgOfStoneRef: (formId) => ({ 0xa1: 'whiterun', 0xa2: 'riverwood', 0xa3: 'solitude' })[formId] || null,
      characterByNumber: async (n) => (NUMBERS[n] ? { id: NUMBERS[n], name: `Char ${NUMBERS[n]}`, number: n } : null),
      characterNames: async (ids) => new Map(ids.map((id) => [id, { name: `Char ${id}`, number: 100 + id }])),
      refreshPanel: async () => {}
    },
    economy: {
      transfer: async (req) => {
        transfers.push(req);
        return req.from.ref === OUTLAW ? { ok: false, code: 'insufficient_funds' } : { ok: true };
      }
    },
    characterState: {
      STATES,
      is: (c, list) => list.includes(states.get(c) || STATES.NORMAL),
      set: (c, s) => states.set(c, s)
    },
    isStaff: (actorId) => actorId === STAFF.actorId,
    mp: () => fakeMp,
    now: () => 1000,
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => {},
    setTimeout: (fn) => { const t = { fn, cleared: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cleared = true; },
    random: () => roll,
    inventory: {
      has: async (c, id) => (items.get(`${c}:${id}`) || 0) > 0,
      give: async (a, c, id) => { items.set(`${c}:${id}`, (items.get(`${c}:${id}`) || 0) + 1); return true; },
      take: async (a, c, id) => {
        const n = items.get(`${c}:${id}`) || 0;
        if (!n) return false;
        items.set(`${c}:${id}`, n - 1);
        return true;
      }
    },
    wearCuffs: (actorId, id, on) => worn.push({ actorId, on }),
    baseDescOf: (formId) => (formId === BLOCK ? '2e8eb:Skyrim.esm' : null),
    executeCharacter: async (actorId, characterId, details) => { executed.push({ actorId, characterId, details }); },
    broadcastNear: () => {},
    logger: { log() {}, error() {} }
  });
  await law.initialize();
  return {
    rebuild: (list) => { members = list; index = buildIndex(members); }
  };
}

describe('hold-law-service: who rules and who guards', () => {
  let ctl;
  beforeEach(async () => { ctl = await setup(); });
  afterEach(() => law._resetForTest());

  it('the Jarl, the Steward and staff govern; others do not, and only a hold stone has a law', () => {
    assert.equal(law.canGovern('whiterun', as(JARL)), true);
    assert.equal(law.canGovern('whiterun', as(STEWARD)), true);
    assert.equal(law.canGovern('whiterun', STAFF), true);
    assert.equal(law.canGovern('whiterun', as(CITIZEN)), false);
    assert.equal(law.canGovern('solitude', as(JARL)), false);
    assert.equal(law.canGovern('riverwood', STAFF), false);
  });

  it('a town guard keeps the law of the hold above the town, only while on duty', () => {
    assert.equal(law.holdOf('riverwood'), 'whiterun');
    assert.equal(law.holdOf('companions'), null);
    assert.equal(law.onDutyHold(GUARD), null);
    assert.match(law.handleDutyCommand(actorOfCharacter(GUARD), 'on').message, /on duty as Guard of Riverwood, keeping the law of Whiterun/);
    assert.equal(law.onDutyHold(GUARD), 'whiterun');
    assert.match(law.handleDutyCommand(actorOfCharacter(GUARD), '').message, /off duty/);
    assert.equal(law.onDutyHold(GUARD), null);
    assert.match(law.handleDutyCommand(actorOfCharacter(CITIZEN), 'on').message, /no guard rank/);
  });

  it('losing the guard rank ends the shift', () => {
    law.handleDutyCommand(actorOfCharacter(GUARD), 'on');
    ctl.rebuild(BASE_MEMBERS.filter((m) => m.character_id !== GUARD));
    assert.equal(law.onDutyHold(GUARD), null);
  });
});

describe('hold-law-service: taxes and laws', () => {
  beforeEach(async () => { await setup(); });
  afterEach(() => law._resetForTest());

  it('the Steward sets the market tax within 0-35%', async () => {
    assert.match((await law.setTax(as(STEWARD), 'whiterun', 12)).message, /market tax is now 12%/);
    assert.equal(db.tables.holds.find((h) => h.id === 'whiterun').tax_rate, 0.12);
    assert.match((await law.setTax(as(STEWARD), 'whiterun', 36)).message, /0-35%/);
    assert.match((await law.setTax(as(CITIZEN), 'whiterun', 5)).message, /Only the Jarl or the Steward/);
  });

  it('a hold without a holds row gets one when its tax is set', async () => {
    await law.setTax(as(SOL_JARL), 'solitude', 8);
    assert.equal(db.tables.holds.find((h) => h.id === 'solitude').tax_rate, 0.08);
  });

  it('laws are written one per line, numbering stripped, and read with /laws', async () => {
    const r = await law.setLaws(as(JARL), 'whiterun', '1. No weapons drawn in the city\n2) No skooma\n\n  Respect the Jarl  ');
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(law.lawsOf('whiterun'), ['No weapons drawn in the city', 'No skooma', 'Respect the Jarl']);
    assert.match(law.handleLawsCommand(actorOfCharacter(CITIZEN), '').message, /Laws of Whiterun: 1\. No weapons drawn in the city {2}2\. No skooma/);
    assert.match(law.handleLawsCommand(actorOfCharacter(OUTLAW), 'solitude').message, /Solitude has no written laws/);
    assert.match((await law.setLaws(as(JARL), 'whiterun', Array(16).fill('x').join('\n'))).message, /At most 15 laws/);
    assert.match((await law.setLaws(as(JARL), 'whiterun', 'a'.repeat(201))).message, /200 characters/);
  });
});

describe('hold-law-service: bounties and banishment', () => {
  beforeEach(async () => { await setup(); });
  afterEach(() => law._resetForTest());

  it('a plain guard cannot set a bounty; the Jarl on duty can', async () => {
    assert.match((await law.guardAddBounty(actorOfCharacter(GUARD), actorOfCharacter(OUTLAW), 200, 'Assault')).message, /Go on duty first/);
    law.handleDutyCommand(actorOfCharacter(GUARD), 'on');
    assert.match((await law.guardAddBounty(actorOfCharacter(GUARD), actorOfCharacter(OUTLAW), 200, 'Assault')).message, /Only the Jarl, the Steward or the Guard Commander/);
    assert.equal(await law.bountyOf('whiterun', OUTLAW), 0);
    law.handleDutyCommand(actorOfCharacter(JARL), 'on');
    const r = await law.guardAddBounty(actorOfCharacter(JARL), actorOfCharacter(OUTLAW), 200, 'Assault');
    assert.equal(r.ok, true, r.message);
    assert.equal(await law.bountyOf('whiterun', OUTLAW), 200);
    assert.match(lastNote(OUTLAW), /Whiterun put a bounty of 200 Septims on you \(Assault\)/);
  });

  it('a bounty is paid at the stone into the hold treasury, or pardoned by the Jarl', async () => {
    await law.addBounty('whiterun', CITIZEN, 150, 'Theft');
    const r = await law.payBounty(as(CITIZEN), 'whiterun');
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(transfers[0].to, { type: 'hold', ref: 'whiterun' });
    assert.equal(transfers[0].amount, 150);
    assert.equal(await law.bountyOf('whiterun', CITIZEN), 0);

    await law.addBounty('whiterun', OUTLAW, 90, 'Theft');
    assert.match((await law.payBounty(as(OUTLAW), 'whiterun')).message, /You need 90 Septims/);
    assert.equal(await law.bountyOf('whiterun', OUTLAW), 90);
    assert.match((await law.pardon(as(STEWARD), 'whiterun', 105)).message, /bounty of 90 was pardoned/);
    assert.equal(await law.bountyOf('whiterun', OUTLAW), 0);
  });

  it('a double click pays a bounty once', async () => {
    await law.addBounty('whiterun', CITIZEN, 150, 'Theft');
    const both = await Promise.all([law.payBounty(as(CITIZEN), 'whiterun'), law.payBounty(as(CITIZEN), 'whiterun')]);
    assert.deepEqual(both.map((r) => r.ok), [true, false]);
    assert.equal(transfers.length, 1);
  });

  it('the Jarl banishes and lifts it; the banished player is told', async () => {
    assert.match((await law.banish(as(JARL), 'whiterun', 105, 'Skooma dealing')).message, /banished from Whiterun/);
    assert.equal(law.isBanished('whiterun', OUTLAW), true);
    assert.match(lastNote(OUTLAW), /banished from Whiterun: Skooma dealing/);
    assert.match((await law.banish(as(JARL), 'whiterun', 101)).message, /cannot banish yourself/);
    assert.match((await law.banish(as(CITIZEN), 'whiterun', 105)).message, /Only the Jarl or the Steward/);
    assert.match((await law.unbanish(as(JARL), 'whiterun', 105)).message, /may return to Whiterun/);
    assert.equal(law.isBanished('whiterun', OUTLAW), false);
  });

  it('a guard may arrest on a bounty or banishment in their hold or an allied one', async () => {
    law.handleDutyCommand(actorOfCharacter(GUARD), 'on');
    assert.deepEqual(await law.arrestGrounds(actorOfCharacter(GUARD), OUTLAW), { banished: false, bounty: 0 });
    await law.banish(as(SOL_JARL), 'solitude', 105);
    await law.addBounty('solitude', OUTLAW, 300, 'Murder');
    assert.deepEqual(await law.arrestGrounds(actorOfCharacter(GUARD), OUTLAW), { banished: false, bounty: 0 });
    await law.proposeAlliance(as(JARL), 'whiterun', 'solitude', 'Western Pact');
    await law.answerAlliance(as(SOL_JARL), 'solitude', 'whiterun', true);
    assert.deepEqual(await law.arrestGrounds(actorOfCharacter(GUARD), OUTLAW), { banished: true, bounty: 300 });
    assert.deepEqual(await law.recordLines(OUTLAW), ['[bounty] Solitude 300g', '[banished] Solitude']);
  });
});

describe('hold-law-service: alliances', () => {
  beforeEach(async () => { await setup(); });
  afterEach(() => law._resetForTest());

  it('a named offer, accepted at the other stone, makes an alliance; a third hold joins it', async () => {
    assert.match((await law.proposeAlliance(as(JARL), 'whiterun', 'solitude', 'x')).message, /Name the alliance/);
    assert.match((await law.proposeAlliance(as(JARL), 'whiterun', 'whiterun', 'Pact')).message, /another hold/);
    assert.match((await law.proposeAlliance(as(JARL), 'whiterun', 'solitude', 'Western Pact')).message, /offered a place in the Western Pact/);
    assert.match(lastNote(SOL_JARL), /Whiterun offers Solitude a place in the Western Pact/);
    assert.match((await law.answerAlliance(as(JARL), 'whiterun', 'solitude', true)).message, /no longer open/);
    assert.match((await law.answerAlliance(as(SOL_JARL), 'solitude', 'whiterun', true)).message, /Solitude joined the Western Pact/);
    assert.deepEqual(law.alliedHolds('whiterun').sort(), ['solitude', 'whiterun']);

    // Inviting into an existing alliance keeps its name.
    await law.proposeAlliance(as(STEWARD), 'whiterun', 'windhelm', 'ignored');
    await law.answerAlliance(as(WIN_JARL), 'windhelm', 'whiterun', true);
    assert.deepEqual(law.alliedHolds('solitude').sort(), ['solitude', 'whiterun', 'windhelm']);
    assert.match((await law.proposeAlliance(as(JARL), 'whiterun', 'windhelm', 'Again')).message, /already in the Western Pact/);

    assert.match((await law.renameAlliance(as(WIN_JARL), 'windhelm', 'Northern Accord')).message, /now the Northern Accord/);
    assert.match((await law.leaveAlliance(as(WIN_JARL), 'windhelm')).message, /Windhelm left the Northern Accord/);
    assert.match((await law.leaveAlliance(as(SOL_JARL), 'solitude')).message, /Northern Accord is dissolved/);
    assert.deepEqual(law.alliedHolds('whiterun'), ['whiterun']);
    assert.equal(db.tables.hold_alliances.length, 0);
  });

  it('a declined offer is gone, and a hold in another alliance must leave it first', async () => {
    await law.proposeAlliance(as(JARL), 'whiterun', 'solitude', 'Western Pact');
    assert.match((await law.answerAlliance(as(SOL_JARL), 'solitude', 'whiterun', false)).message, /declined the Western Pact/);
    assert.equal(db.tables.hold_alliance_invites.length, 0);
    await law.proposeAlliance(as(SOL_JARL), 'solitude', 'windhelm', 'Northern Accord');
    await law.answerAlliance(as(WIN_JARL), 'windhelm', 'solitude', true);
    assert.match((await law.proposeAlliance(as(JARL), 'whiterun', 'windhelm', 'Pact')).message, /already in the Northern Accord; they must leave it first/);
  });
});

describe('hold-law-service: escort, jail and escape', () => {
  const JAIL_CELL = '580a2:Skyrim.esm';
  beforeEach(async () => {
    await setup();
    locs.set(STAFF.actorId, { cellOrWorldDesc: JAIL_CELL, pos: [0, 0, 0], rot: [0, 0, 0] });
    await law.setJailSpot(STAFF.actorId, 'whiterun', 'cell');
    law.handleDutyCommand(actorOfCharacter(GUARD), 'on');
  });
  afterEach(() => law._resetForTest());

  it('staff set the jail where they stand', () => {
    assert.deepEqual(law.jailOf('whiterun'), { cellDesc: JAIL_CELL, pos: [0, 0, 0] });
  });

  it('only a detained prisoner is escorted; they are put back behind the guard, through doors too', () => {
    const guard = actorOfCharacter(GUARD);
    const prisoner = actorOfCharacter(OUTLAW);
    assert.match(law.startEscort(guard, prisoner).message, /Detain them first/);
    states.set(OUTLAW, STATES.RESTRAINED);
    assert.equal(law.startEscort(guard, prisoner).ok, true);
    locs.set(guard, { cellOrWorldDesc: 'w', pos: [100, 100, 0], rot: [0, 0, 0] });
    locs.set(prisoner, { cellOrWorldDesc: 'w', pos: [150, 100, 0], rot: [0, 0, 0] });
    law.escortTick();
    assert.equal(placed.length, 0, 'close enough: left alone');
    locs.set(guard, { cellOrWorldDesc: JAIL_CELL, pos: [10, 10, 0], rot: [0, 0, 0] });
    law.escortTick();
    assert.equal(placed.at(-1).cellOrWorldDesc, JAIL_CELL);
    assert.deepEqual(placed.at(-1).pos.map(Math.round), [10, -80, 0], 'a step behind a guard facing north');
    assert.match(law.startEscort(guard, prisoner).message, /let go/);
    assert.equal(law.escortOf(prisoner), null);
  });

  it('an escort ends when the guard leaves the server', () => {
    const guard = actorOfCharacter(GUARD);
    const prisoner = actorOfCharacter(OUTLAW);
    states.set(OUTLAW, STATES.RESTRAINED);
    law.startEscort(guard, prisoner);
    locs.set(guard, { cellOrWorldDesc: JAIL_CELL, pos: [10, 10, 0], rot: [0, 0, 0] });
    offline.add(guard);
    try { law.escortTick(); } finally { offline.delete(guard); }
    assert.equal(placed.length, 0);
    assert.equal(law.escortOf(prisoner), null);
  });

  it('jailing needs the guard at their hold jail, moves nobody, serves the bounty; leaving the spot is an escape', async () => {
    const guard = actorOfCharacter(GUARD);
    const prisoner = actorOfCharacter(OUTLAW);
    await law.addBounty('whiterun', OUTLAW, 100, 'Theft');
    locs.set(guard, { cellOrWorldDesc: 'w', pos: [0, 0, 0], rot: [0, 0, 0] });
    assert.match(law.jailFor(guard).message, /Bring the prisoner to the Whiterun jail first/);
    locs.set(guard, { cellOrWorldDesc: JAIL_CELL, pos: [300, 0, 0], rot: [0, 0, 0] });
    const j = law.jailFor(guard);
    assert.equal(j.ok, true);
    assert.equal(j.holdId, 'whiterun');

    db.tables.prison_records.push({ character_id: OUTLAW, hold_id: 'whiterun', status: 'active' });
    states.set(OUTLAW, STATES.IMPRISONED);
    await law.prisonerJailed(OUTLAW, 'whiterun', prisoner, { cellDesc: JAIL_CELL, pos: [320, 0, 0] });
    assert.equal(await law.bountyOf('whiterun', OUTLAW), 0, 'jail time serves the bounty');
    assert.equal(placed.length, 0, 'nobody is moved');

    locs.set(prisoner, { cellOrWorldDesc: JAIL_CELL, pos: [500, 0, 0], rot: [0, 0, 0] });
    await law.escapeTick();
    assert.equal(states.get(OUTLAW), STATES.IMPRISONED);
    locs.set(prisoner, { cellOrWorldDesc: 'w', pos: [0, 0, 0], rot: [0, 0, 0] });
    await law.escapeTick();
    assert.equal(states.get(OUTLAW), STATES.NORMAL);
    assert.equal(db.tables.prison_records[0].status, 'escaped');
    assert.equal(await law.bountyOf('whiterun', OUTLAW), 0, 'escaping puts no bounty: only the Jarl, Steward or Commander do');
    assert.match(lastNote(GUARD), /A prisoner escaped the jail/);
  });

  it('a served sentence moves nobody: the guards are told, and leaving is no escape', async () => {
    await law.prisonerJailed(OUTLAW, 'whiterun', actorOfCharacter(OUTLAW), { cellDesc: JAIL_CELL, pos: [0, 0, 0] });
    law.sentenceServed(OUTLAW);
    assert.equal(placed.length, 0);
    assert.match(lastNote(GUARD), /served their sentence and waits to be let out/);
    locs.set(actorOfCharacter(OUTLAW), { cellOrWorldDesc: 'w', pos: [0, 0, 0], rot: [0, 0, 0] });
    await law.escapeTick();
    assert.equal(await law.bountyOf('whiterun', OUTLAW), 0);
  });

  it('only guards of the jail hold or an ally, or staff, let a prisoner out', async () => {
    assert.equal(law.mayReleasePrisoner(actorOfCharacter(GUARD), 'whiterun', false).ok, true);
    assert.match(law.mayReleasePrisoner(actorOfCharacter(GUARD), 'solitude', false).message, /Only the guards of Solitude/);
    assert.equal(law.mayReleasePrisoner(actorOfCharacter(CITIZEN), 'solitude', true).ok, true);
    await law.proposeAlliance(as(JARL), 'whiterun', 'solitude', 'Western Pact');
    await law.answerAlliance(as(SOL_JARL), 'solitude', 'whiterun', true);
    assert.equal(law.mayReleasePrisoner(actorOfCharacter(GUARD), 'solitude', false).ok, true);
  });

  it('after a restart the prisoner is still watched from where they were jailed', async () => {
    db.tables.prison_records.push({ character_id: OUTLAW, hold_id: 'whiterun', status: 'active', cell_id: JAIL_CELL, held_x: 0, held_y: 0, held_z: 0 });
    law.shutdown();
    await law.initialize();
    states.set(OUTLAW, STATES.IMPRISONED);
    locs.set(actorOfCharacter(OUTLAW), { cellOrWorldDesc: 'w', pos: [0, 0, 0], rot: [0, 0, 0] });
    await law.escapeTick();
    assert.equal(db.tables.prison_records.at(-1).status, 'escaped');
  });

  it('a hold with no jail set lets its guards jail anywhere', async () => {
    await law.clearJail('whiterun');
    assert.deepEqual(law.jailFor(actorOfCharacter(GUARD)), { ok: true, holdId: 'whiterun', jail: null });
  });
});

describe('hold-law-service: the stone', () => {
  beforeEach(async () => { await setup(); });
  afterEach(() => law._resetForTest());

  it('everyone sees the laws and their bounty; only the Jarl and Steward see the ruling part', async () => {
    await law.setLaws(as(JARL), 'whiterun', 'No skooma');
    await law.addBounty('whiterun', CITIZEN, 40, 'Brawl');
    const citizen = await law.payloadFor('whiterun', as(CITIZEN));
    assert.deepEqual(citizen.laws, ['No skooma']);
    assert.equal(citizen.yourBounty, 40);
    assert.equal(citizen.canGovern, false);
    assert.equal(citizen.taxPercent, undefined);

    const jarl = await law.payloadFor('whiterun', as(JARL));
    assert.equal(jarl.canGovern, true);
    assert.equal(jarl.taxPercent, 5);
    assert.deepEqual(jarl.otherHolds.map((h) => h.id), ['solitude', 'windhelm']);

    const guard = await law.payloadFor('riverwood', as(GUARD));
    assert.equal(guard.isGuard, true);
    assert.equal(guard.holdName, 'Whiterun');
    assert.equal(guard.isHoldStone, false);
  });

  it('the stone actions show to the right people and go through the same checks', async () => {
    const ctx = (c, formId, data = {}) => ({ actorId: actorOfCharacter(c), characterId: c, target: { formId }, data });
    const tax = interactionRegistry.get('holdlaw.set_tax');
    assert.equal(await tax.canSee(ctx(JARL, 0xa1)), true);
    assert.equal(await tax.canSee(ctx(CITIZEN, 0xa1)), false);
    assert.equal(await tax.canSee(ctx(JARL, 0xa2)), false, 'a town stone has no taxes');
    assert.match((await tax.execute(ctx(JARL, 0xa1, { percent: 7 }))).message, /\[Whiterun\] Whiterun's market tax is now 7%/);

    const duty = interactionRegistry.get('holdlaw.duty');
    assert.equal(await duty.canSee(ctx(GUARD, 0xa2)), true);
    assert.equal(await duty.canSee(ctx(GUARD, 0xa1)), false);
    assert.match((await duty.execute(ctx(GUARD, 0xa2))).message, /on duty/);
    assert.match((await duty.execute(ctx(GUARD, 0xa2))).message, /off duty/);

    const pay = interactionRegistry.get('holdlaw.pay_bounty');
    assert.equal(await pay.canSee(ctx(CITIZEN, 0xa1)), false);
    await law.addBounty('whiterun', CITIZEN, 10, 'Brawl');
    assert.equal(await pay.canSee(ctx(CITIZEN, 0xa1)), true);
  });
});

/** Runs the pending cuffing timers. */
async function runTimers() {
  const due = timers.splice(0);
  for (const t of due) if (!t.cleared) await t.fn();
  await new Promise((r) => setImmediate(r));
}

describe('hold-law-service: cuffs', () => {
  beforeEach(async () => { await setup(); });
  afterEach(() => law._resetForTest());

  const guard = () => actorOfCharacter(GUARD);
  const target = () => actorOfCharacter(OUTLAW);
  const standClose = () => {
    locs.set(guard(), { cellOrWorldDesc: 'w', pos: [0, 0, 0], rot: [0, 0, 0] });
    locs.set(target(), { cellOrWorldDesc: 'w', pos: [100, 0, 0], rot: [0, 0, 0] });
  };

  it('a guard needs Prisoner Cuffs and must be close', async () => {
    standClose();
    assert.match((await law.startCuffing(guard(), target(), {})).message, /need a pair of cuffs/);
    items.set(`${GUARD}:${CUFFS}`, 1);
    locs.set(target(), { cellOrWorldDesc: 'w', pos: [900, 0, 0], rot: [0, 0, 0] });
    assert.match((await law.startCuffing(guard(), target(), {})).message, /Get closer/);
  });

  it('the cuffs lock after the window if the target stays in reach; they move from the guard to the prisoner and back on release', async () => {
    standClose();
    items.set(`${GUARD}:${CUFFS}`, 1);
    let locked = 0;
    const r = await law.startCuffing(guard(), target(), { lock: async () => { locked += 1; } });
    assert.equal(r.ok, true, r.message);
    assert.ok(law.cuffingOf(target()));
    assert.match(lastNote(OUTLAW), /struggle/);
    assert.match((await law.startCuffing(actorOfCharacter(JARL), target(), {})).message, /already cuffing/);
    roll = 0.99;
    assert.match(law.struggle(target()).message, /holds tight\. 2 more tries/);
    await runTimers();
    assert.equal(locked, 1);
    assert.equal(law.isCuffed(OUTLAW), true);
    assert.equal(items.get(`${GUARD}:${CUFFS}`), 0);
    assert.equal(items.get(`${OUTLAW}:${CUFFS}`), 1);
    assert.deepEqual(worn.at(-1), { actorId: target(), on: true });

    assert.equal(await law.removeCuffs(OUTLAW, target(), guard()), true);
    assert.equal(law.isCuffed(OUTLAW), false);
    assert.equal(items.get(`${GUARD}:${CUFFS}`), 1);
    assert.equal(items.get(`${OUTLAW}:${CUFFS}`), 0);
  });

  it('running out of reach before the cuffs lock gets the target away', async () => {
    standClose();
    items.set(`${GUARD}:${CUFFS}`, 1);
    let locked = 0;
    await law.startCuffing(guard(), target(), { lock: async () => { locked += 1; } });
    locs.set(target(), { cellOrWorldDesc: 'w', pos: [800, 0, 0], rot: [0, 0, 0] });
    await runTimers();
    assert.equal(locked, 0);
    assert.equal(law.isCuffed(OUTLAW), false);
    assert.equal(items.get(`${GUARD}:${CUFFS}`), 1, 'the guard keeps the cuffs');
    assert.match(lastNote(OUTLAW), /got away/);
  });

  it('a lucky struggle breaks free, and the same guard must wait before trying again', async () => {
    standClose();
    items.set(`${GUARD}:${CUFFS}`, 1);
    await law.startCuffing(guard(), target(), { lock: async () => {} });
    roll = 0.1;
    assert.match(law.struggle(target()).message, /wrench your wrists free/);
    assert.equal(law.cuffingOf(target()), null);
    await runTimers();
    assert.equal(law.isCuffed(OUTLAW), false);
    assert.match((await law.startCuffing(guard(), target(), {})).message, /just broke free/);
    assert.match(law.struggle(target()).message, /Nobody is cuffing you/);
  });

  it('someone who surrendered is cuffed at once', async () => {
    standClose();
    items.set(`${GUARD}:${CUFFS}`, 1);
    states.set(OUTLAW, STATES.SURRENDERED);
    let locked = 0;
    await law.startCuffing(guard(), target(), { lock: async () => { locked += 1; } });
    assert.equal(locked, 1);
    assert.equal(timers.length, 0);
  });

  it('guards of a stone take one pair of cuffs there; nobody else does', async () => {
    assert.match((await law.takeCuffs(as(CITIZEN), 'whiterun')).message, /Only the guards/);
    assert.equal((await law.takeCuffs(as(GUARD), 'riverwood')).ok, true);
    assert.equal(items.get(`${GUARD}:${CUFFS}`), 1);
    assert.match((await law.takeCuffs(as(GUARD), 'riverwood')).message, /already carry/);
  });

  it('only three struggles', async () => {
    standClose();
    items.set(`${GUARD}:${CUFFS}`, 1);
    await law.startCuffing(guard(), target(), { lock: async () => {} });
    let now = 1000;
    law.configure({ now: () => now });
    for (let i = 0; i < 3; i += 1) { now += 2000; law.struggle(target()); }
    now += 2000;
    assert.match(law.struggle(target()).message, /no strength left/);
  });
});

describe('hold-law-service: death sentences and the chopping block', () => {
  beforeEach(async () => { await setup(); });
  afterEach(() => law._resetForTest());

  it('only the Jarl sentences to death (a Steward only while the seat is empty), and can lift it', async () => {
    assert.match((await law.sentenceToDeath(as(STEWARD), 'whiterun', 105, 'Murder')).message, /Only the Jarl/);
    assert.match((await law.sentenceToDeath(as(JARL), 'whiterun', 105, 'x')).message, /Give the crime/);
    const r = await law.sentenceToDeath(as(JARL), 'whiterun', 105, 'Murder of a guard');
    assert.equal(r.ok, true, r.message);
    assert.equal(law.isCondemned('whiterun', OUTLAW), true);
    assert.match(lastNote(OUTLAW), /sentenced you to death: Murder of a guard/);
    assert.equal(law.isJarlOf('whiterun', as(STEWARD)), false);
    assert.equal((await law.commuteSentence(as(JARL), 'whiterun', 105)).ok, true);
    assert.equal(law.isCondemned('whiterun', OUTLAW), false);
  });

  it('a Steward rules the seat while no Jarl holds it', async () => {
    const ctl = await setup();
    assert.equal(law.jarlHoldOf(JARL), 'whiterun');
    assert.equal(law.jarlHoldOf(STEWARD), null);
    assert.equal(law.jarlHoldOf(GUARD), null);
    ctl.rebuild(BASE_MEMBERS.filter((m) => m.character_id !== JARL));
    assert.equal(law.jarlHoldOf(STEWARD), 'whiterun');
    assert.equal((await law.sentenceToDeath(as(STEWARD), 'whiterun', 105, 'Murder')).ok, true);
  });

  it('a guard on duty puts the cuffed, condemned prisoner on the block and carries out the CK', async () => {
    const guard = actorOfCharacter(GUARD);
    const prisoner = actorOfCharacter(OUTLAW);
    law.handleDutyCommand(guard, 'on');
    locs.set(guard, { cellOrWorldDesc: 'w', pos: [0, 0, 0], rot: [0, 0, 0] });
    locs.set(BLOCK, { cellOrWorldDesc: 'w', pos: [100, 0, 0], rot: [0, 0, 90] });
    locs.set(prisoner, { cellOrWorldDesc: 'w', pos: [50, 0, 0], rot: [0, 0, 0] });

    assert.equal(law.isChoppingBlock(BLOCK), true);
    assert.match(law.placeOnBlock(guard, BLOCK).message, /Escort the condemned/);
    states.set(OUTLAW, STATES.RESTRAINED);
    law.startEscort(guard, prisoner);
    assert.match(law.placeOnBlock(guard, BLOCK).message, /must be cuffed/);

    items.set(`${GUARD}:${CUFFS}`, 1);
    law.stopEscort(prisoner);
    states.set(OUTLAW, STATES.SURRENDERED);
    await law.startCuffing(guard, prisoner, { lock: async () => states.set(OUTLAW, STATES.RESTRAINED) });
    law.startEscort(guard, prisoner);
    assert.match(law.placeOnBlock(guard, BLOCK).message, /not sentenced to death/);

    await law.sentenceToDeath(as(JARL), 'whiterun', 105, 'Treason');
    const r = law.placeOnBlock(guard, BLOCK);
    assert.equal(r.ok, true, r.message);
    assert.equal(law.escortOf(prisoner), null, 'the escort ends at the block');
    assert.match(lastNote(OUTLAW), /put on the block.*Treason/);

    const done = await law.carryOut(guard, BLOCK);
    assert.equal(done.ok, true, done.message);
    assert.equal(executed.length, 1);
    assert.equal(executed[0].characterId, OUTLAW);
    assert.match(executed[0].details, /hold=whiterun .*crime=Treason/);
    assert.equal(law.isCondemned('whiterun', OUTLAW), false);
    assert.equal(db.tables.hold_death_sentences.length, 0);
    assert.match((await law.carryOut(guard, BLOCK)).message, /Nobody is on the block/);
  });

  it('a lifted sentence stops the execution, and a prisoner can be taken off the block', async () => {
    const guard = actorOfCharacter(GUARD);
    const prisoner = actorOfCharacter(OUTLAW);
    law.handleDutyCommand(guard, 'on');
    locs.set(guard, { cellOrWorldDesc: 'w', pos: [0, 0, 0], rot: [0, 0, 0] });
    locs.set(prisoner, { cellOrWorldDesc: 'w', pos: [50, 0, 0], rot: [0, 0, 0] });
    items.set(`${GUARD}:${CUFFS}`, 1);
    states.set(OUTLAW, STATES.SURRENDERED);
    await law.startCuffing(guard, prisoner, { lock: async () => states.set(OUTLAW, STATES.RESTRAINED) });
    await law.sentenceToDeath(as(JARL), 'whiterun', 105, 'Treason');
    law.startEscort(guard, prisoner);
    assert.equal(law.placeOnBlock(guard, BLOCK).ok, true);
    assert.match(law.takeOffBlock(guard, BLOCK).message, /taken off the block/);
    assert.ok(law.escortOf(prisoner));
    assert.equal(law.placeOnBlock(guard, BLOCK).ok, true);
    await law.commuteSentence(as(JARL), 'whiterun', 105);
    assert.match((await law.carryOut(guard, BLOCK)).message, /sentence was lifted/);
    assert.equal(executed.length, 0);
  });
});

describe('hold-law-service: weekly parcel taxes', () => {
  let ctl;
  let clock;
  let gold;
  const WEEK = law.WEEK_MS;
  beforeEach(async () => {
    PARCEL_KEYS = [{ parcel_id: 1, character_id: CITIZEN }];
    ctl = await setup();
    clock = 1000;
    gold = new Map([[CITIZEN, 1000]]);
    law.configure({
      now: () => clock,
      economy: {
        getBalance: async (a) => ({ ok: true, balance: gold.get(a.ref) || 0 }),
        transfer: async (req) => {
          transfers.push(req);
          gold.set(req.from.ref, (gold.get(req.from.ref) || 0) - req.amount);
          return { ok: true };
        }
      }
    });
  });
  afterEach(() => { PARCEL_KEYS = []; law._resetForTest(); });

  it('only the Jarl, the Steward or staff set it, only on their own hold\'s parcels', async () => {
    assert.equal((await law.setParcelTax(as(CITIZEN), 'whiterun', 1, 50)).ok, false);
    assert.equal((await law.setParcelTax(as(SOL_JARL), 'whiterun', 1, 50)).ok, false);
    assert.equal((await law.setParcelTax(as(JARL), 'whiterun', 3, 50)).ok, false, 'Riverwood\'s parcel is not on the hold stone');
    assert.equal((await law.setParcelTax(as(JARL), 'whiterun', 1, 10001)).ok, false);
    assert.equal((await law.setParcelTax(as(STEWARD), 'whiterun', 1, 50)).ok, true);
    assert.match(lastNote(CITIZEN), /tax on "Breezehome" is now 50 Septims a week/);
    assert.deepEqual(law.parcelTaxOf(1), { weekly: 50, owed: 0, payer: CITIZEN, dueMs: 1000 + WEEK });
    assert.equal(db.tables.parcels[0].weekly_tax, 50);
  });

  it('is taken from the owner once a week into the hold\'s treasury', async () => {
    await law.setParcelTax(as(JARL), 'whiterun', 1, 50);
    clock += WEEK - 1;
    await law.collectParcelTaxes();
    assert.equal(transfers.length, 0, 'not before the week is up');
    clock += 1;
    await law.collectParcelTaxes();
    assert.equal(transfers.length, 1);
    assert.deepEqual(transfers[0].to, { type: 'hold', ref: 'whiterun' });
    assert.equal(transfers[0].amount, 50);
    assert.equal(gold.get(CITIZEN), 950);
    assert.equal(law.parcelTaxOf(1).dueMs, 1000 + 2 * WEEK);
    assert.match(lastNote(CITIZEN), /You paid 50 Septims of tax on "Breezehome"/);
  });

  it('what the owner cannot pay is owed, and they pay it at the stone', async () => {
    gold.set(CITIZEN, 30);
    await law.setParcelTax(as(JARL), 'whiterun', 1, 50);
    clock += WEEK;
    await law.collectParcelTaxes();
    assert.equal(law.parcelTaxOf(1).owed, 20);
    assert.match(lastNote(CITIZEN), /30 Septims paid, 20 Septims owed/);
    assert.equal(law.parcelTaxView(indexParcel(1), as(SOL_JARL)).owed, null, 'outsiders see the tax, not the debt');
    assert.equal(law.parcelTaxView(indexParcel(1), as(CITIZEN)).youOwe, true);
    assert.equal((await law.payParcelTax(as(CITIZEN), 'whiterun', 1)).ok, false, 'no gold');
    gold.set(CITIZEN, 100);
    assert.match((await law.payParcelTax(as(CITIZEN), 'whiterun', 1)).message, /paid the 20 Septims you owed/);
    assert.equal(law.parcelTaxOf(1).owed, 0);
    assert.equal((await law.payParcelTax(as(JARL), 'whiterun', 1)).ok, false, 'only the owner pays');
  });

  it('a double click pays a tax debt once', async () => {
    gold.set(CITIZEN, 30);
    await law.setParcelTax(as(JARL), 'whiterun', 1, 50);
    clock += WEEK;
    await law.collectParcelTaxes();
    gold.set(CITIZEN, 100);
    await Promise.all([law.payParcelTax(as(CITIZEN), 'whiterun', 1), law.payParcelTax(as(CITIZEN), 'whiterun', 1)]);
    assert.equal(gold.get(CITIZEN), 80);
  });

  it('a new owner starts clean; a vacant parcel pays nothing; long downtime charges at most four weeks', async () => {
    gold.set(CITIZEN, 0);
    await law.setParcelTax(as(JARL), 'whiterun', 1, 50);
    clock += 10 * WEEK;
    await law.collectParcelTaxes();
    assert.equal(law.parcelTaxOf(1).owed, 200);
    PARCEL_KEYS = [{ parcel_id: 1, character_id: STEWARD }];
    ctl.rebuild(members);
    await law.collectParcelTaxes();
    assert.deepEqual(law.parcelTaxOf(1), { weekly: 50, owed: 0, payer: STEWARD, dueMs: clock + WEEK });
    PARCEL_KEYS = [];
    ctl.rebuild(members);
    await law.collectParcelTaxes();
    assert.deepEqual(law.parcelTaxOf(1), { weekly: 50, owed: 0, payer: null, dueMs: null });
  });
});

function indexParcel(id) {
  return parcelLocks.buildIndex({ parcels: PARCELS, keyholders: PARCEL_KEYS }).parcels.get(id);
}
