/**
 * hold-law-service.js
 *
 * A hold's law, run from its holdstone by the Jarl and Steward:
 *   - taxes (holds.tax_rate, what the regional market charges into the
 *     hold's treasury);
 *   - written laws, shown on the stone and with /laws;
 *   - bounties (criminal_records rows with the hold's id), paid at the stone,
 *     served in jail or pardoned;
 *   - banishment;
 *   - alliances between holds, under a name the Jarls choose.
 *
 * Guards are the guard ranks of a hold's stone (and of the towns and
 * thanedoms under it). On duty, governance-service gives them the guard
 * actions on players; this file says who is on duty where.
 *
 * Jails: staff stand where a hold keeps its prisoners (/holdjail). A guard escorts a detained prisoner (they are held a step
 * behind the guard, through doors too) and jails them in a cell there. Jailing
 * moves nobody: the prisoner is held where they stand, and leaving that spot
 * before the sentence ends is an escape (the sentence ends, the bounty grows).
 * When the sentence ends nobody is moved either: the guards on duty are told,
 * and a guard lets the prisoner out (Release), early too.
 *
 * Tables: hold_laws, hold_banishments, hold_alliances, hold_alliance_members,
 * hold_alliance_invites, hold_jails, prison_records.hold_id (migration v57).
 */

'use strict';

const parcelLocks = require('./core/parcel-locks');
const interactionRegistry = require('./core/interaction-registry');

const MODULE_ID = 'hold-law';

/** Rank keys that make someone a guard of their stone; leader ranks always do. */
const GUARD_RANK_KEYS = Object.freeze([
  'recruit', 'guard', 'veteran_guard', 'sergeant', 'quartermaster', 'captain', 'commander', 'housecarl', 'sworn_sword'
]);
/** Organizations whose guards keep a hold's law. */
const LAW_KINDS = Object.freeze(['hold', 'town', 'thanedom']);
/** The ranks that govern a hold (besides staff and its Advisor). */
const GOVERNING_RANKS = Object.freeze(['jarl', 'steward']);

const MAX_TAX_PERCENT = 35;
const MAX_LAWS = 15;
const MAX_LAW_LENGTH = 200;
const MAX_ALLIANCE_NAME = 48;
const MAX_BOUNTY = 100000;
const ESCAPE_BOUNTY = 500;
/** A guard must stand this close (same cell) to the jail spot to jail someone. */
const JAIL_RANGE = 1200;
/** A prisoner further than this from where they were jailed, or in another cell, has escaped. */
const ESCAPE_RANGE = 1500;
/** The escorted prisoner is put back behind the guard once they drift this far. */
const ESCORT_SLACK = 160;
const ESCORT_DISTANCE = 90;
const ESCORT_TICK_MS = 400;
const ESCAPE_TICK_MS = 5000;

let _deps = null;
let _state = emptyState();
let _escortTimer = null;
let _escapeTimer = null;
let _running = false;

function emptyState() {
  return {
    laws: new Map(),          // holdId -> [lines]
    banished: new Map(),      // holdId -> Map(characterId -> {by, reason})
    alliances: new Map(),     // allianceId -> {id, name, holds:Set}
    allianceOf: new Map(),    // holdId -> allianceId
    invites: [],              // {from, to, name}
    jails: new Map(),         // holdId -> {cellDesc, pos}
    taxes: new Map(),         // treasury id -> {rate, treasury}
    duty: new Map(),          // characterId -> {holdId, orgId}
    escorts: new Map(),       // prisoner actorId -> {officerActorId, prisonerCharacterId}
    prisoners: new Map()      // characterId -> {holdId, cellDesc, pos}
  };
}

function _mp() {
  return typeof mp === 'undefined' ? null : mp;
}

function _defaultDeps() {
  const commands = require('./commands');
  return {
    db: require('./database'),
    commands,
    holdstones: require('./holdstone-service'),
    economy: require('./core/economy-service'),
    characterState: require('./core/character-state'),
    isStaff: (actorId) => {
      try { return Boolean(require('./admin-service').getRole(actorId)); } catch { return false; }
    },
    mp: _mp,
    now: () => Date.now(),
    setInterval: (fn, ms) => { const h = setInterval(fn, ms); if (h.unref) h.unref(); return h; },
    clearInterval: (h) => clearInterval(h),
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

const ok = (message, extra = {}) => ({ ok: true, message, ...extra });
const no = (message) => ({ ok: false, message });

function index() {
  return deps().holdstones.getIndex();
}

function org(orgId) {
  return index().orgs.get(String(orgId || '')) || null;
}

function orgName(orgId) {
  const o = org(orgId);
  return o ? o.name : String(orgId || '');
}

/** The hold an organization keeps the law of: itself, or the hold it answers to. */
function holdOf(orgId) {
  const o = org(orgId);
  if (!o || !LAW_KINDS.includes(o.kind)) return null;
  if (o.kind === 'hold') return o.id;
  const parent = parcelLocks.ancestorsOf(index(), o.id).find((a) => a.kind === 'hold');
  if (parent) return parent.id;
  // A town or thanedom with no parent stone: the hold stone of its seat.
  const seat = o.holdId && [...index().orgs.values()].find((x) => x.kind === 'hold' && (x.holdId || x.id) === o.holdId);
  return seat ? seat.id : null;
}

/** The `holds` row (treasury, tax) of a hold stone. */
function treasuryOf(holdId) {
  const o = org(holdId);
  return o ? (o.holdId || o.id) : null;
}

function holdList() {
  return [...index().orgs.values()].filter((o) => o.kind === 'hold').sort((a, b) => a.name.localeCompare(b.name));
}

function say(actorId, text) {
  if (actorId) deps().commands.sendNotification(actorId, text);
}

function sayCharacter(characterId, text) {
  const actorId = deps().commands.getActiveActorByCharacterId(characterId);
  if (actorId) say(actorId, text);
}

function actorOf(actorId) {
  const ch = deps().commands.getActiveCharacterData(actorId);
  return { actorId, characterId: ch ? ch.characterId : null, isStaff: Boolean(deps().isStaff(actorId)) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Who governs, who guards
// ─────────────────────────────────────────────────────────────────────────────

/** Staff, the hold's Advisor, its Jarl, or its Steward. */
function canGovern(holdId, actor) {
  if (!org(holdId) || org(holdId).kind !== 'hold') return false;
  if (actor.isStaff) return true;
  if (parcelLocks.advisesOrg(index(), holdId, actor)) return true;
  const rank = parcelLocks.effectiveRank(index(), holdId, actor.characterId);
  return Boolean(rank && GOVERNING_RANKS.includes(rank.key));
}

function governGuard(holdId, actor) {
  if (!org(holdId) || org(holdId).kind !== 'hold') return no('Only a hold stone keeps a law.');
  return canGovern(holdId, actor) ? null : no('Only the Jarl or the Steward can do that.');
}

function isGuardRank(rank) {
  return Boolean(rank && (rank.isLeader || GUARD_RANK_KEYS.includes(rank.key)));
}

/** Every organization this character guards, with the hold whose law it keeps. */
function guardPostsOf(characterId) {
  return parcelLocks.membershipsOf(index(), characterId)
    .filter((m) => LAW_KINDS.includes(m.org.kind) && isGuardRank(m.rank))
    .map((m) => ({ orgId: m.org.id, holdId: holdOf(m.org.id), rank: m.rank }))
    .filter((p) => p.holdId);
}

function onDutyHold(characterId) {
  const d = _state.duty.get(characterId);
  if (!d) return null;
  // A rank taken away ends the shift.
  if (!guardPostsOf(characterId).some((p) => p.orgId === d.orgId)) {
    _state.duty.delete(characterId);
    return null;
  }
  return d.holdId;
}

function setDuty(actor, orgId, on) {
  const posts = guardPostsOf(actor.characterId);
  const post = orgId ? posts.find((p) => p.orgId === orgId) : posts[0];
  if (!post) return no(orgId ? `You hold no guard rank at ${orgName(orgId)}.` : 'You hold no guard rank at any stone.');
  if (!on) {
    if (!_state.duty.has(actor.characterId)) return no('You are not on duty.');
    _state.duty.delete(actor.characterId);
    return ok('You are off duty.');
  }
  _state.duty.set(actor.characterId, { holdId: post.holdId, orgId: post.orgId });
  return ok(`You are on duty as ${post.rank.name} of ${orgName(post.orgId)}, keeping the law of ${orgName(post.holdId)}.`);
}

/** /duty [on|off] — the first guard post, or flips the current shift. */
function handleDutyCommand(actorId, args) {
  const actor = actorOf(actorId);
  if (!actor.characterId) return no('Character not loaded.');
  const word = String(args || '').trim().toLowerCase();
  const on = word === 'on' ? true : word === 'off' ? false : !_state.duty.has(actor.characterId);
  return setDuty(actor, null, on);
}

function hasGuardPost(characterId) {
  return guardPostsOf(characterId).length > 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Taxes
// ─────────────────────────────────────────────────────────────────────────────

async function loadTaxes() {
  const rows = await deps().db.query('SELECT id, tax_rate, treasury FROM holds');
  _state.taxes = new Map(rows.map((r) => [String(r.id), { rate: Number(r.tax_rate) || 0, treasury: Number(r.treasury) || 0 }]));
}

async function setTax(actor, holdId, percentRaw) {
  const refused = governGuard(holdId, actor);
  if (refused) return refused;
  const percent = Number(percentRaw);
  if (!Number.isFinite(percent) || percent < 0 || percent > MAX_TAX_PERCENT) return no(`The tax must be 0-${MAX_TAX_PERCENT}%.`);
  const ref = treasuryOf(holdId);
  const rate = Math.round(percent * 10) / 1000;
  await deps().db.query(
    'INSERT INTO holds (id, name, tax_rate) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE tax_rate = VALUES(tax_rate)',
    [ref, orgName(holdId), rate]
  );
  await loadTaxes();
  return ok(`${orgName(holdId)}'s market tax is now ${Math.round(rate * 1000) / 10}%.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Laws
// ─────────────────────────────────────────────────────────────────────────────

function cleanLaws(text) {
  const raw = Array.isArray(text) ? text : String(text || '').split(/\r?\n|\|/);
  return raw.map((l) => String(l || '').replace(/^\s*\d+[.)]\s*/, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
}

async function setLaws(actor, holdId, text) {
  const refused = governGuard(holdId, actor);
  if (refused) return refused;
  const laws = cleanLaws(text);
  if (laws.length > MAX_LAWS) return no(`At most ${MAX_LAWS} laws.`);
  const long = laws.find((l) => l.length > MAX_LAW_LENGTH);
  if (long) return no(`Each law must be ${MAX_LAW_LENGTH} characters or fewer.`);
  await deps().db.query(
    `INSERT INTO hold_laws (hold_id, laws, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE laws = VALUES(laws), updated_by = VALUES(updated_by)`,
    [holdId, JSON.stringify(laws), actor.characterId]
  );
  _state.laws.set(holdId, laws);
  return ok(laws.length ? `${orgName(holdId)} now has ${laws.length} law(s).` : `${orgName(holdId)}'s laws were cleared.`);
}

function lawsOf(holdId) {
  return (_state.laws.get(holdId) || []).slice();
}

/** /laws [hold] — the laws of a hold, by default the one you are sworn to or guard. */
function handleLawsCommand(actorId, args) {
  const actor = actorOf(actorId);
  const word = String(args || '').trim().toLowerCase();
  let holdId = word ? (holdList().find((h) => h.id === word || h.name.toLowerCase() === word) || {}).id : null;
  if (!holdId && actor.characterId) {
    const home = parcelLocks.membershipsOf(index(), actor.characterId).map((m) => holdOf(m.org.id)).find(Boolean);
    holdId = onDutyHold(actor.characterId) || home || null;
  }
  if (!holdId) return no(`Which hold? /laws <${holdList().map((h) => h.id).join('|')}>`);
  const laws = lawsOf(holdId);
  return ok(laws.length ? `Laws of ${orgName(holdId)}: ${laws.map((l, i) => `${i + 1}. ${l}`).join('  ')}` : `${orgName(holdId)} has no written laws.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Bounties
// ─────────────────────────────────────────────────────────────────────────────

async function bountyOf(holdId, characterId) {
  const rows = await deps().db.query(
    'SELECT COALESCE(SUM(bounty), 0) AS total FROM criminal_records WHERE character_id = ? AND hold = ? AND resolved = 0',
    [characterId, holdId]
  );
  return Number(rows[0] && rows[0].total) || 0;
}

/** Open bounties of a character, per hold. */
async function bountiesOf(characterId) {
  const rows = await deps().db.query(
    'SELECT hold, SUM(bounty) AS total FROM criminal_records WHERE character_id = ? AND resolved = 0 GROUP BY hold',
    [characterId]
  );
  return rows.map((r) => ({ holdId: String(r.hold), amount: Number(r.total) || 0 })).filter((b) => b.amount > 0);
}

async function addBounty(holdId, characterId, amount, crime, witnessCharacterId = null) {
  const n = Math.floor(Number(amount));
  if (!org(holdId)) return no('Unknown hold.');
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_BOUNTY) return no(`A bounty must be 1-${MAX_BOUNTY} Septims.`);
  const what = String(crime || 'Unspecified crime').trim().slice(0, 128) || 'Unspecified crime';
  await deps().db.query(
    'INSERT INTO criminal_records (character_id, crime, bounty, hold, witness_character_id) VALUES (?, ?, ?, ?, ?)',
    [characterId, what, n, holdId, witnessCharacterId]
  );
  const total = await bountyOf(holdId, characterId);
  sayCharacter(characterId, `${orgName(holdId)} put a bounty of ${n} Septims on you (${what}). Your bounty there is ${total}.`);
  return ok(`Bounty of ${n} added in ${orgName(holdId)}; it is now ${total}.`, { total });
}

async function clearBounty(holdId, characterId) {
  await deps().db.query('UPDATE criminal_records SET resolved = 1 WHERE character_id = ? AND hold = ? AND resolved = 0', [characterId, holdId]);
}

/** A guard on duty adds a bounty to someone in the hold they keep. */
async function guardAddBounty(officerActorId, targetActorId, amount, crime) {
  const officer = actorOf(officerActorId);
  const holdId = officer.characterId ? onDutyHold(officer.characterId) : null;
  if (!holdId) return no('Go on duty first: a bounty belongs to the hold you guard.');
  const target = actorOf(targetActorId);
  if (!target.characterId) return no('That player has no character loaded.');
  return addBounty(holdId, target.characterId, amount, crime, officer.characterId);
}

/** The player pays their own bounty at the hold's stone; the gold goes to its treasury. */
async function payBounty(actor, holdId) {
  if (!org(holdId) || org(holdId).kind !== 'hold') return no('Bounties are paid at a hold stone.');
  const owed = await bountyOf(holdId, actor.characterId);
  if (owed <= 0) return no(`You have no bounty in ${orgName(holdId)}.`);
  let result;
  try {
    result = await deps().economy.transfer({
      from: { type: 'character', ref: actor.characterId },
      to: { type: 'hold', ref: treasuryOf(holdId) },
      amount: owed,
      reason: 'bounty_paid',
      module: MODULE_ID,
      actorCharacterId: actor.characterId,
      idempotencyKey: `bounty-${holdId}-${actor.characterId}-${deps().now()}`
    });
  } catch (err) {
    deps().logger.error(`[hold-law] bounty payment failed (${holdId}, ${actor.characterId}):`, err.message);
    return no('The payment could not be made. Nothing was taken.');
  }
  if (!result || !result.ok) {
    return no(result && result.code === 'insufficient_funds' ? `You need ${owed} Septims to pay your bounty.` : 'The payment could not be made.');
  }
  await clearBounty(holdId, actor.characterId);
  return ok(`You paid your bounty of ${owed} Septims to ${orgName(holdId)}.`);
}

async function pardon(actor, holdId, number) {
  const refused = governGuard(holdId, actor);
  if (refused) return refused;
  const target = await deps().holdstones.characterByNumber(number);
  if (!target) return no(`No character with number #${number}.`);
  const owed = await bountyOf(holdId, target.id);
  if (owed <= 0) return no(`${target.name} has no bounty in ${orgName(holdId)}.`);
  await clearBounty(holdId, target.id);
  sayCharacter(target.id, `${orgName(holdId)} pardoned your bounty of ${owed} Septims.`);
  return ok(`${target.name}'s bounty of ${owed} was pardoned.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Banishment
// ─────────────────────────────────────────────────────────────────────────────

function isBanished(holdId, characterId) {
  const set = _state.banished.get(holdId);
  return Boolean(set && set.has(characterId));
}

function banishmentsOf(characterId) {
  return [..._state.banished.entries()].filter(([, m]) => m.has(characterId)).map(([holdId]) => holdId);
}

async function banish(actor, holdId, number, reason) {
  const refused = governGuard(holdId, actor);
  if (refused) return refused;
  const target = await deps().holdstones.characterByNumber(number);
  if (!target) return no(`No character with number #${number}.`);
  if (target.id === actor.characterId) return no('You cannot banish yourself.');
  if (isBanished(holdId, target.id)) return no(`${target.name} is already banished from ${orgName(holdId)}.`);
  const why = String(reason || '').trim().slice(0, 200) || null;
  await deps().db.query(
    'INSERT INTO hold_banishments (hold_id, character_id, banished_by, reason) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE banished_by = VALUES(banished_by), reason = VALUES(reason)',
    [holdId, target.id, actor.characterId, why]
  );
  if (!_state.banished.has(holdId)) _state.banished.set(holdId, new Map());
  _state.banished.get(holdId).set(target.id, { by: actor.characterId, reason: why });
  sayCharacter(target.id, `You are banished from ${orgName(holdId)}${why ? `: ${why}` : ''}. Its guards may arrest you on sight.`);
  return ok(`${target.name} is banished from ${orgName(holdId)}.`);
}

async function unbanish(actor, holdId, number) {
  const refused = governGuard(holdId, actor);
  if (refused) return refused;
  const target = await deps().holdstones.characterByNumber(number);
  if (!target) return no(`No character with number #${number}.`);
  if (!isBanished(holdId, target.id)) return no(`${target.name} is not banished from ${orgName(holdId)}.`);
  await deps().db.query('DELETE FROM hold_banishments WHERE hold_id = ? AND character_id = ?', [holdId, target.id]);
  _state.banished.get(holdId).delete(target.id);
  sayCharacter(target.id, `Your banishment from ${orgName(holdId)} was lifted.`);
  return ok(`${target.name} may return to ${orgName(holdId)}.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Alliances
// ─────────────────────────────────────────────────────────────────────────────

function allianceOfHold(holdId) {
  const id = _state.allianceOf.get(holdId);
  return id ? _state.alliances.get(id) || null : null;
}

/** The hold and every hold allied with it. */
function alliedHolds(holdId) {
  const a = allianceOfHold(holdId);
  return a ? [...a.holds] : [holdId];
}

function cleanAllianceName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim();
  return n.length >= 3 && n.length <= MAX_ALLIANCE_NAME ? n : null;
}

async function loadAlliances() {
  const db = deps().db;
  const alliances = await db.query('SELECT id, name FROM hold_alliances');
  const members = await db.query('SELECT hold_id, alliance_id FROM hold_alliance_members');
  const invites = await db.query('SELECT from_hold, to_hold, name FROM hold_alliance_invites');
  _state.alliances = new Map(alliances.map((a) => [Number(a.id), { id: Number(a.id), name: String(a.name), holds: new Set() }]));
  _state.allianceOf = new Map();
  for (const m of members) {
    const a = _state.alliances.get(Number(m.alliance_id));
    if (!a) continue;
    a.holds.add(String(m.hold_id));
    _state.allianceOf.set(String(m.hold_id), a.id);
  }
  _state.invites = invites.map((i) => ({ from: String(i.from_hold), to: String(i.to_hold), name: String(i.name) }));
}

function notifyHoldLeaders(holdId, text) {
  for (const m of parcelLocks.membersOf(index(), holdId)) {
    if (GOVERNING_RANKS.includes(m.rank.key)) sayCharacter(m.characterId, text);
  }
}

async function proposeAlliance(actor, holdId, toHoldId, name) {
  const refused = governGuard(holdId, actor);
  if (refused) return refused;
  const target = org(toHoldId);
  if (!target || target.kind !== 'hold' || target.id === holdId) return no('Pick another hold.');
  const mine = allianceOfHold(holdId);
  if (mine && mine.holds.has(target.id)) return no(`${target.name} is already in the ${mine.name}.`);
  if (allianceOfHold(target.id)) return no(`${target.name} is already in the ${allianceOfHold(target.id).name}; they must leave it first.`);
  const allianceName = mine ? mine.name : cleanAllianceName(name);
  if (!allianceName) return no(`Name the alliance (3-${MAX_ALLIANCE_NAME} characters).`);
  await deps().db.query(
    'INSERT INTO hold_alliance_invites (from_hold, to_hold, name) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)',
    [holdId, target.id, allianceName]
  );
  await loadAlliances();
  notifyHoldLeaders(target.id, `${orgName(holdId)} offers ${target.name} a place in the ${allianceName}. Answer at your holdstone.`);
  return ok(`${target.name} was offered a place in the ${allianceName}.`);
}

async function answerAlliance(actor, holdId, fromHoldId, accept) {
  const refused = governGuard(holdId, actor);
  if (refused) return refused;
  const invite = _state.invites.find((i) => i.from === fromHoldId && i.to === holdId);
  if (!invite) return no('That offer is no longer open.');
  const db = deps().db;
  await db.query('DELETE FROM hold_alliance_invites WHERE from_hold = ? AND to_hold = ?', [fromHoldId, holdId]);
  if (!accept) {
    await loadAlliances();
    notifyHoldLeaders(fromHoldId, `${orgName(holdId)} declined the ${invite.name}.`);
    return ok(`You declined the ${invite.name}.`);
  }
  if (allianceOfHold(holdId)) {
    await loadAlliances();
    return no(`${orgName(holdId)} is already in the ${allianceOfHold(holdId).name}. Leave it first.`);
  }
  let alliance = allianceOfHold(fromHoldId);
  if (!alliance) {
    const res = await db.query('INSERT INTO hold_alliances (name) VALUES (?)', [invite.name]);
    const id = Number(res && res.insertId);
    await db.query('INSERT INTO hold_alliance_members (hold_id, alliance_id) VALUES (?, ?)', [fromHoldId, id]);
    alliance = { id, name: invite.name };
  }
  await db.query('INSERT INTO hold_alliance_members (hold_id, alliance_id) VALUES (?, ?)', [holdId, alliance.id]);
  // An open offer to or from a hold now in an alliance makes no sense any more.
  await db.query('DELETE FROM hold_alliance_invites WHERE to_hold = ?', [holdId]);
  await loadAlliances();
  for (const h of allianceOfHold(holdId).holds) {
    if (h !== holdId) notifyHoldLeaders(h, `${orgName(holdId)} joined the ${alliance.name}.`);
  }
  return ok(`${orgName(holdId)} joined the ${alliance.name}.`);
}

async function leaveAlliance(actor, holdId) {
  const refused = governGuard(holdId, actor);
  if (refused) return refused;
  const alliance = allianceOfHold(holdId);
  if (!alliance) return no(`${orgName(holdId)} is in no alliance.`);
  const db = deps().db;
  await db.query('DELETE FROM hold_alliance_members WHERE hold_id = ?', [holdId]);
  const left = [...alliance.holds].filter((h) => h !== holdId);
  if (left.length < 2) {
    await db.query('DELETE FROM hold_alliances WHERE id = ?', [alliance.id]);
    await db.query('DELETE FROM hold_alliance_invites WHERE name = ? AND from_hold IN (?, ?)', [alliance.name, holdId, left[0] || holdId]);
  }
  await loadAlliances();
  for (const h of left) notifyHoldLeaders(h, left.length < 2 ? `${orgName(holdId)} left; the ${alliance.name} is dissolved.` : `${orgName(holdId)} left the ${alliance.name}.`);
  return ok(left.length < 2 ? `The ${alliance.name} is dissolved.` : `${orgName(holdId)} left the ${alliance.name}.`);
}

async function renameAlliance(actor, holdId, name) {
  const refused = governGuard(holdId, actor);
  if (refused) return refused;
  const alliance = allianceOfHold(holdId);
  if (!alliance) return no(`${orgName(holdId)} is in no alliance.`);
  const clean = cleanAllianceName(name);
  if (!clean) return no(`An alliance name must be 3-${MAX_ALLIANCE_NAME} characters.`);
  await deps().db.query('UPDATE hold_alliances SET name = ? WHERE id = ?', [clean, alliance.id]);
  const old = alliance.name;
  await loadAlliances();
  for (const h of alliance.holds) if (h !== holdId) notifyHoldLeaders(h, `The ${old} is now the ${clean}.`);
  return ok(`The ${old} is now the ${clean}.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Jails, escort, escape
// ─────────────────────────────────────────────────────────────────────────────

function locOf(actorId) {
  const api = deps().mp();
  if (!api) return null;
  try {
    const l = api.get(actorId, 'locationalData');
    return l && Array.isArray(l.pos) ? l : null;
  } catch {
    return null;
  }
}

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function jailOf(holdId) {
  return _state.jails.get(holdId) || null;
}

async function loadJails() {
  const rows = await deps().db.query('SELECT * FROM hold_jails');
  _state.jails = new Map(rows.map((r) => [String(r.hold_id), {
    cellDesc: String(r.cell_desc),
    pos: [Number(r.pos_x), Number(r.pos_y), Number(r.pos_z)]
  }]));
}

/** Staff: the jail of a hold is where they stand. */
async function setJailSpot(staffActorId, holdId, which) {
  if (!org(holdId) || org(holdId).kind !== 'hold') return no(`Unknown hold "${holdId}". Holds: ${holdList().map((h) => h.id).join(', ')}.`);
  const loc = locOf(staffActorId);
  if (!loc || !loc.cellOrWorldDesc) return no('Could not read where you stand.');
  const [x, y, z] = loc.pos;
  const db = deps().db;
  {
    await db.query(
      `INSERT INTO hold_jails (hold_id, cell_desc, pos_x, pos_y, pos_z) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE cell_desc = VALUES(cell_desc), pos_x = VALUES(pos_x), pos_y = VALUES(pos_y), pos_z = VALUES(pos_z)`,
      [holdId, loc.cellOrWorldDesc, x, y, z]
    );
  }
  await loadJails();
  return ok(`${orgName(holdId)}: prisoners are jailed here (${loc.cellOrWorldDesc}).`);
}

async function clearJail(holdId) {
  await deps().db.query('DELETE FROM hold_jails WHERE hold_id = ?', [holdId]);
  await loadJails();
  return ok(`${orgName(holdId)} has no jail set; arrests there go to the default prison.`);
}

async function handleHoldJailCommand(actorId, args) {
  if (!deps().isStaff(actorId)) return say(actorId, 'Staff only.');
  const [sub, holdId] = String(args || '').trim().toLowerCase().split(/\s+/);
  let r;
  if (sub === 'cell') r = await setJailSpot(actorId, holdId, sub);
  else if (sub === 'clear') r = await clearJail(holdId);
  else if (sub === 'list') {
    r = ok(holdList().map((h) => {
      const j = jailOf(h.id);
      return `${h.id}: ${j ? j.cellDesc : 'none'}`;
    }).join(' · '));
  } else r = ok('/holdjail cell <hold> (stand in the jail) · /holdjail clear <hold> · /holdjail list');
  say(actorId, `[Jail] ${r.message}`);
}

/** Puts an actor at a spot: the same cell snaps, another cell is a load door. */
function place(actorId, cellDesc, pos, rotZ = 0) {
  const api = deps().mp();
  if (!api) return false;
  try {
    api.set(actorId, 'locationalData', { cellOrWorldDesc: cellDesc, pos: pos.slice(), rot: [0, 0, rotZ] });
    return true;
  } catch (err) {
    deps().logger.error(`[hold-law] could not move ${actorId}:`, err.message);
    return false;
  }
}

/** Behind the guard, facing the same way. */
function behind(loc) {
  const rotZ = Array.isArray(loc.rot) ? Number(loc.rot[2]) || 0 : 0;
  const rad = (rotZ * Math.PI) / 180;
  return [loc.pos[0] - Math.sin(rad) * ESCORT_DISTANCE, loc.pos[1] - Math.cos(rad) * ESCORT_DISTANCE, loc.pos[2]];
}

function escortOf(prisonerActorId) {
  return _state.escorts.get(prisonerActorId) || null;
}

function escortingWho(officerActorId) {
  for (const [prisoner, e] of _state.escorts) if (e.officerActorId === officerActorId) return prisoner;
  return null;
}

/** The guard takes a detained prisoner by the arm. */
function startEscort(officerActorId, prisonerActorId) {
  const prisoner = actorOf(prisonerActorId);
  if (!prisoner.characterId) return no('That player has no character loaded.');
  const cs = deps().characterState;
  if (!cs.is(prisoner.characterId, [cs.STATES.RESTRAINED])) return no('Detain them first.');
  const current = escortOf(prisonerActorId);
  if (current && current.officerActorId !== officerActorId) return no('Another guard is already escorting them.');
  if (current) {
    _state.escorts.delete(prisonerActorId);
    say(prisonerActorId, 'The guard let go of your arm. You are still detained.');
    return ok('You let go of the prisoner. They stay detained.');
  }
  const already = escortingWho(officerActorId);
  if (already) return no('You are already escorting someone.');
  _state.escorts.set(prisonerActorId, { officerActorId, prisonerCharacterId: prisoner.characterId });
  ensureEscortTimer();
  say(prisonerActorId, 'A guard takes you by the arm. You are being escorted.');
  return ok('You are escorting the prisoner. Walk them to the jail, then use Jail on them.');
}

function stopEscort(prisonerActorId) {
  _state.escorts.delete(prisonerActorId);
}

function escortTick() {
  const cs = deps().characterState;
  for (const [prisonerActorId, e] of [..._state.escorts]) {
    const officerLoc = locOf(e.officerActorId);
    const prisonerLoc = locOf(prisonerActorId);
    const stillHeld = cs.is(e.prisonerCharacterId, [cs.STATES.RESTRAINED]);
    if (!officerLoc || !prisonerLoc || !stillHeld) {
      _state.escorts.delete(prisonerActorId);
      continue;
    }
    const sameCell = officerLoc.cellOrWorldDesc === prisonerLoc.cellOrWorldDesc;
    if (sameCell && dist(officerLoc.pos, prisonerLoc.pos) <= ESCORT_SLACK) continue;
    place(prisonerActorId, officerLoc.cellOrWorldDesc, behind(officerLoc), Array.isArray(officerLoc.rot) ? officerLoc.rot[2] : 0);
  }
  if (_state.escorts.size === 0 && _escortTimer) {
    deps().clearInterval(_escortTimer);
    _escortTimer = null;
  }
}

function ensureEscortTimer() {
  if (!_escortTimer) _escortTimer = deps().setInterval(escortTick, ESCORT_TICK_MS);
}

/**
 * For governance-service's Jail action: where the guard's hold keeps
 * prisoners, if the guard stands there. `null` jail = the hold has none set.
 * @returns {{ok:true, holdId:string|null, jail:object|null}|{ok:false, message:string}}
 */
function jailFor(officerActorId) {
  const officer = actorOf(officerActorId);
  const holdId = officer.characterId ? onDutyHold(officer.characterId) : null;
  const jail = holdId ? jailOf(holdId) : null;
  if (!jail) return { ok: true, holdId, jail: null };
  const loc = locOf(officerActorId);
  if (!loc || loc.cellOrWorldDesc !== jail.cellDesc || dist(loc.pos, jail.pos) > JAIL_RANGE) {
    return no(`Bring the prisoner to the ${orgName(holdId)} jail first.`);
  }
  return { ok: true, holdId, jail };
}

/** May this guard arrest the target for the hold they guard (or an ally's)? */
async function arrestGrounds(officerActorId, targetCharacterId) {
  const officer = actorOf(officerActorId);
  const holdId = officer.characterId ? onDutyHold(officer.characterId) : null;
  if (!holdId) return { banished: false, bounty: 0 };
  const holds = alliedHolds(holdId);
  let bounty = 0;
  for (const h of holds) bounty += await bountyOf(h, targetCharacterId);
  return { banished: holds.some((h) => isBanished(h, targetCharacterId)), bounty };
}

/**
 * Called once a prisoner is jailed where they stand: their bounty in that hold
 * is served, and leaving the spot is watched.
 * @param {{cellDesc:string, pos:number[]}} spot where they were jailed
 */
async function prisonerJailed(characterId, holdId, prisonerActorId, spot) {
  stopEscort(prisonerActorId);
  if (holdId) await clearBounty(holdId, characterId);
  if (!spot || !spot.cellDesc || !Array.isArray(spot.pos)) return;
  _state.prisoners.set(characterId, { holdId: holdId || null, cellDesc: spot.cellDesc, pos: spot.pos.slice() });
  ensureEscapeTimer();
}

/** A guard let the prisoner out: stop watching them. */
function prisonerReleased(characterId) {
  _state.prisoners.delete(characterId);
}

/** The sentence ran out: no longer an escape to leave, and the hold's guards are told to let them out. */
function sentenceServed(characterId) {
  const p = _state.prisoners.get(characterId);
  _state.prisoners.delete(characterId);
  if (!p || !p.holdId) return;
  for (const [guardCharacterId, d] of _state.duty) {
    if (alliedHolds(p.holdId).includes(d.holdId)) sayCharacter(guardCharacterId, `[${orgName(p.holdId)}] A prisoner served their sentence and waits to be let out of the jail.`);
  }
}

/** Guards of the jail's hold or an allied one (or staff) let a prisoner out. */
function mayReleasePrisoner(officerActorId, holdId, isStaff) {
  if (isStaff || !holdId) return ok('');
  const officer = actorOf(officerActorId);
  const duty = officer.characterId ? onDutyHold(officer.characterId) : null;
  if (duty && alliedHolds(holdId).includes(duty)) return ok('');
  return no(`Only the guards of ${orgName(holdId)} can let this prisoner out.`);
}

async function loadPrisoners() {
  const rows = await deps().db.query(
    "SELECT character_id, hold_id, cell_id, held_x, held_y, held_z FROM prison_records WHERE status = 'active' AND held_x IS NOT NULL"
  );
  _state.prisoners = new Map(rows.map((r) => [Number(r.character_id), {
    holdId: r.hold_id ? String(r.hold_id) : null,
    cellDesc: String(r.cell_id),
    pos: [Number(r.held_x), Number(r.held_y), Number(r.held_z)]
  }]));
  if (_state.prisoners.size) ensureEscapeTimer();
}

function ensureEscapeTimer() {
  if (!_escapeTimer) _escapeTimer = deps().setInterval(() => { escapeTick().catch((err) => deps().logger.error('[hold-law] escape check failed:', err.message)); }, ESCAPE_TICK_MS);
}

async function escapeTick() {
  const cs = deps().characterState;
  for (const [characterId, p] of [..._state.prisoners]) {
    const actorId = deps().commands.getActiveActorByCharacterId(characterId);
    if (!actorId) continue;
    const loc = locOf(actorId);
    if (!loc) continue;
    const inside = loc.cellOrWorldDesc === p.cellDesc && dist(loc.pos, p.pos) <= ESCAPE_RANGE;
    if (inside) continue;
    _state.prisoners.delete(characterId);
    const db = deps().db;
    await db.query("UPDATE prison_records SET status = 'escaped', released_at = NOW() WHERE character_id = ? AND status = 'active'", [characterId]);
    await db.query("UPDATE custody_records SET status = 'escaped', released_at = NOW() WHERE target_character_id = ? AND status = 'jailed'", [characterId]);
    cs.set(characterId, cs.STATES.NORMAL, {});
    if (!p.holdId) {
      say(actorId, 'You escaped from jail. The guards will be looking for you.');
      continue;
    }
    await addBounty(p.holdId, characterId, ESCAPE_BOUNTY, 'Escaped from jail');
    say(actorId, `You escaped the ${orgName(p.holdId)} jail. The guards will be looking for you.`);
    for (const [guardCharacterId, d] of _state.duty) {
      if (alliedHolds(p.holdId).includes(d.holdId)) sayCharacter(guardCharacterId, `[${orgName(p.holdId)}] A prisoner escaped the jail.`);
    }
  }
  if (_state.prisoners.size === 0 && _escapeTimer) {
    deps().clearInterval(_escapeTimer);
    _escapeTimer = null;
  }
}

/** Lines governance-service adds to a criminal record. */
async function recordLines(targetCharacterId) {
  const lines = [];
  for (const b of await bountiesOf(targetCharacterId)) lines.push(`[bounty] ${orgName(b.holdId)} ${b.amount}g`);
  for (const h of banishmentsOf(targetCharacterId)) lines.push(`[banished] ${orgName(h)}`);
  return lines;
}

// ─────────────────────────────────────────────────────────────────────────────
// The stone
// ─────────────────────────────────────────────────────────────────────────────

/** The Law part of a stone's panel payload. */
async function payloadFor(orgId, actor) {
  const o = org(orgId);
  if (!o) return null;
  const holdId = holdOf(orgId);
  const posts = actor.characterId ? guardPostsOf(actor.characterId) : [];
  const guard = posts.find((p) => p.orgId === orgId);
  const out = {
    holdId,
    holdName: holdId ? orgName(holdId) : null,
    laws: holdId ? lawsOf(holdId) : [],
    isGuard: Boolean(guard),
    onDuty: Boolean(guard && _state.duty.get(actor.characterId) && _state.duty.get(actor.characterId).orgId === orgId),
    yourBounty: holdId && actor.characterId ? await bountyOf(holdId, actor.characterId) : 0,
    youAreBanished: Boolean(holdId && isBanished(holdId, actor.characterId)),
    isHoldStone: o.kind === 'hold',
    canGovern: o.kind === 'hold' && canGovern(o.id, actor)
  };
  if (holdId) {
    const a = allianceOfHold(holdId);
    out.alliance = a ? { name: a.name, holds: [...a.holds].map(orgName).sort() } : null;
  }
  if (!out.canGovern) return out;
  const tax = _state.taxes.get(treasuryOf(o.id)) || { rate: 0, treasury: 0 };
  out.taxPercent = Math.round(tax.rate * 1000) / 10;
  out.treasury = tax.treasury;
  const banishedIds = [...(_state.banished.get(o.id) || new Map()).keys()];
  const names = await deps().holdstones.characterNames(banishedIds);
  out.banished = banishedIds.map((id) => {
    const n = names.get(id);
    return { name: n ? n.name : `character ${id}`, number: n ? n.number : null };
  });
  out.otherHolds = holdList().filter((h) => h.id !== o.id && !(out.alliance && allianceOfHold(o.id).holds.has(h.id)))
    .map((h) => ({ id: h.id, name: h.name }));
  out.invitesIn = _state.invites.filter((i) => i.to === o.id).map((i) => ({ from: i.from, fromName: orgName(i.from), name: i.name }));
  out.invitesOut = _state.invites.filter((i) => i.from === o.id).map((i) => ({ to: i.to, toName: orgName(i.to), name: i.name }));
  out.jailSet = Boolean(jailOf(o.id));
  return out;
}

function registerInteractions() {
  const R = interactionRegistry;
  const hs = () => deps().holdstones;
  R.unregisterModule(MODULE_ID);
  const stone = { module: MODULE_ID, target: R.TARGET_TYPES.OBJECT, section: 'holdstone', distance: 300 };
  const orgOf = (ctx) => hs().orgOfStoneRef(ctx.target.formId);
  const actorFrom = (ctx) => ({ actorId: ctx.actorId, characterId: ctx.characterId, isStaff: Boolean(deps().isStaff(ctx.actorId)) });
  const refresh = async (ctx, orgId) => {
    try {
      await hs().refreshPanel(ctx, orgId);
    } catch (err) {
      deps().logger.error('[hold-law] panel refresh failed:', err.message);
    }
  };
  /** A hold-stone action for its Jarl or Steward. */
  const govern = (id, label, order, schema, fn) => R.register({
    ...stone, id, label, order, schema,
    canSee: async (ctx) => {
      const orgId = orgOf(ctx);
      return Boolean(orgId) && org(orgId).kind === 'hold' && canGovern(orgId, actorFrom(ctx));
    },
    execute: async (ctx) => {
      const orgId = orgOf(ctx);
      if (!orgId) return { message: 'This is not a holdstone.' };
      const r = await fn(actorFrom(ctx), orgId, ctx.data || {});
      if (r.ok) await refresh(ctx, orgId);
      return { message: `[${orgName(orgId)}] ${r.message}` };
    }
  });

  govern('holdlaw.set_tax', 'Set the market tax', 40, {
    percent: { type: 'int', label: `Tax percent (0-${MAX_TAX_PERCENT})`, min: 0, max: MAX_TAX_PERCENT, required: true }
  }, (a, h, d) => setTax(a, h, d.percent));
  govern('holdlaw.set_laws', 'Write the laws', 41, {
    laws: { type: 'string', label: 'Laws, one per line (or separated by |)', max: MAX_LAWS * (MAX_LAW_LENGTH + 2) }
  }, (a, h, d) => setLaws(a, h, d.laws || ''));
  govern('holdlaw.banish', 'Banish someone', 42, {
    player: { type: 'int', label: 'Character number', min: 1, max: 5000, required: true },
    reason: { type: 'string', label: 'Reason', max: 200 }
  }, (a, h, d) => banish(a, h, d.player, d.reason));
  govern('holdlaw.unbanish', 'Lift a banishment', 43, {
    player: { type: 'int', label: 'Character number', min: 1, max: 5000, required: true }
  }, (a, h, d) => unbanish(a, h, d.player));
  govern('holdlaw.pardon', 'Pardon a bounty', 44, {
    player: { type: 'int', label: 'Character number', min: 1, max: 5000, required: true }
  }, (a, h, d) => pardon(a, h, d.player));
  govern('holdlaw.ally_propose', 'Offer an alliance', 45, {
    hold: { type: 'string', label: 'Hold (id)', min: 2, max: 32, required: true },
    name: { type: 'string', label: 'Alliance name', max: MAX_ALLIANCE_NAME }
  }, (a, h, d) => proposeAlliance(a, h, d.hold, d.name));
  govern('holdlaw.ally_accept', 'Accept an alliance', 46, {
    from: { type: 'string', label: 'From hold (id)', min: 2, max: 32, required: true }
  }, (a, h, d) => answerAlliance(a, h, d.from, true));
  govern('holdlaw.ally_decline', 'Decline an alliance', 47, {
    from: { type: 'string', label: 'From hold (id)', min: 2, max: 32, required: true }
  }, (a, h, d) => answerAlliance(a, h, d.from, false));
  govern('holdlaw.ally_leave', 'Leave the alliance', 48, {
    confirm: { type: 'bool', label: 'Yes, leave the alliance', default: false }
  }, (a, h, d) => (d.confirm ? leaveAlliance(a, h) : Promise.resolve(no('Tick the box to confirm.'))));
  govern('holdlaw.ally_rename', 'Rename the alliance', 49, {
    name: { type: 'string', label: 'New name', min: 3, max: MAX_ALLIANCE_NAME, required: true }
  }, (a, h, d) => renameAlliance(a, h, d.name));

  R.register({
    ...stone,
    id: 'holdlaw.duty',
    label: 'Go on or off duty',
    order: 13,
    canSee: async (ctx) => {
      const orgId = orgOf(ctx);
      return Boolean(orgId) && guardPostsOf(ctx.characterId).some((p) => p.orgId === orgId);
    },
    execute: async (ctx) => {
      const orgId = orgOf(ctx);
      if (!orgId) return { message: 'This is not a holdstone.' };
      const d = _state.duty.get(ctx.characterId);
      const r = setDuty(actorFrom(ctx), orgId, !(d && d.orgId === orgId));
      if (r.ok) await refresh(ctx, orgId);
      return { message: `[${orgName(orgId)}] ${r.message}` };
    }
  });

  R.register({
    ...stone,
    id: 'holdlaw.pay_bounty',
    label: 'Pay my bounty',
    order: 14,
    canSee: async (ctx) => {
      const orgId = orgOf(ctx);
      return Boolean(orgId) && org(orgId).kind === 'hold' && (await bountyOf(orgId, ctx.characterId)) > 0;
    },
    execute: async (ctx) => {
      const orgId = orgOf(ctx);
      if (!orgId) return { message: 'This is not a holdstone.' };
      const r = await payBounty(actorFrom(ctx), orgId);
      if (r.ok) await refresh(ctx, orgId);
      return { message: `[${orgName(orgId)}] ${r.message}` };
    }
  });
}

function commandDefs() {
  return [
    {
      name: ['/laws'],
      description: 'Read the laws of a hold',
      usage: '/laws [hold]',
      handler: (actorId, args) => say(actorId, `[Laws] ${handleLawsCommand(actorId, args).message}`)
    },
    {
      name: ['/duty'],
      description: '[Guard] Go on or off duty for the hold whose stone you guard',
      usage: '/duty [on|off]',
      handler: (actorId, args) => say(actorId, `[Duty] ${handleDutyCommand(actorId, args).message}`)
    },
    {
      name: ['/holdjail'],
      description: '[Staff] Set where a hold jails its prisoners',
      usage: '/holdjail cell|clear|list <hold>',
      handler: (actorId, args) => Promise.resolve(handleHoldJailCommand(actorId, args)).catch((err) => {
        deps().logger.error('[hold-law] /holdjail failed:', err.message);
        say(actorId, 'Could not complete that. Check the server log.');
      })
    }
  ];
}

async function loadAll() {
  const db = deps().db;
  const laws = await db.query('SELECT hold_id, laws FROM hold_laws');
  _state.laws = new Map(laws.map((r) => {
    let list = [];
    try { list = cleanLaws(JSON.parse(r.laws)); } catch { list = []; }
    return [String(r.hold_id), list];
  }));
  const banished = await db.query('SELECT hold_id, character_id, banished_by, reason FROM hold_banishments');
  _state.banished = new Map();
  for (const r of banished) {
    const h = String(r.hold_id);
    if (!_state.banished.has(h)) _state.banished.set(h, new Map());
    _state.banished.get(h).set(Number(r.character_id), { by: r.banished_by == null ? null : Number(r.banished_by), reason: r.reason || null });
  }
  await loadAlliances();
  await loadJails();
  await loadTaxes();
  await loadPrisoners();
}

async function initialize(overrides = {}) {
  if (Object.keys(overrides).length) configure(overrides);
  await loadAll();
  registerInteractions();
  _running = true;
  deps().logger.log(`[hold-law] ${_state.laws.size} hold law(s), ${_state.alliances.size} alliance(s), ${_state.jails.size} jail(s), ${_state.prisoners.size} prisoner(s) watched.`);
}

function shutdown() {
  _running = false;
  if (_escortTimer) deps().clearInterval(_escortTimer);
  if (_escapeTimer) deps().clearInterval(_escapeTimer);
  _escortTimer = null;
  _escapeTimer = null;
  interactionRegistry.unregisterModule(MODULE_ID);
}

function _resetForTest() {
  shutdown();
  _state = emptyState();
  _deps = null;
}

module.exports = {
  MODULE_ID,
  GUARD_RANK_KEYS,
  ESCAPE_BOUNTY,
  MAX_TAX_PERCENT,
  configure,
  isRunning: () => _running,
  initialize,
  shutdown,
  commandDefs,
  registerInteractions,
  holdOf,
  canGovern,
  guardPostsOf,
  hasGuardPost,
  onDutyHold,
  setDuty,
  handleDutyCommand,
  setTax,
  setLaws,
  lawsOf,
  handleLawsCommand,
  bountyOf,
  bountiesOf,
  addBounty,
  guardAddBounty,
  payBounty,
  pardon,
  isBanished,
  banish,
  unbanish,
  alliedHolds,
  proposeAlliance,
  answerAlliance,
  leaveAlliance,
  renameAlliance,
  setJailSpot,
  clearJail,
  jailOf,
  startEscort,
  stopEscort,
  escortOf,
  escortTick,
  jailFor,
  arrestGrounds,
  prisonerJailed,
  prisonerReleased,
  sentenceServed,
  mayReleasePrisoner,
  escapeTick,
  recordLines,
  payloadFor,
  treasuryOf,
  _state: () => _state,
  _resetForTest
};
