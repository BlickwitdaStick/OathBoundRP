/**
 * core/parcel-locks.js
 *
 * Pure part of stones and parcels: an in-memory index of organizations (each
 * with its stone), their rank ladders, memberships, parcels and parcel
 * objects, plus every permission decision made from it. No `mp`, no database
 * — the service (`holdstone-service.js`) loads rows into `buildIndex` and asks
 * questions.
 *
 * An organization can answer to a parent (Riverwood answers to Whiterun): the
 * parent's leaders also lead the child — its ranks, members and parcels — as
 * if they stood above its whole ladder. Locked doors and containers open only
 * for the parcel's keyholders, whoever carries that lock's key, and staff.
 *
 * An organization is a hold, a town, a faction, a thanedom or a council
 * (migration-v41-stone-organizations.sql). Each has its own stone activator in
 * Oathbound_Holdstone.esp; any placed reference of that activator is its
 * stone, so the index maps activator (base) FormDesc → organization. Ranks and
 * membership are per organization.
 *
 * Why an index and not a query per activation: `mp.onActivate` is synchronous
 * (see core/activation-events.js). To block a door the answer has to exist
 * before the hook returns, so it is read from memory. The service rebuilds
 * the index after every change it writes, and on boot.
 *
 * Objects are stored by FormDesc (`hex:Plugin.esm`) in the database. The
 * index also keeps them by the numeric FormID the running server uses, which
 * `resolveId` (normally `mp.getIdFromDesc`) provides at build time.
 */

'use strict';

/** Where a parcel's door is: on the way in from outside, or within the building. */
const AREAS = Object.freeze(['exterior', 'interior']);
const ORG_KINDS = Object.freeze(['hold', 'town', 'faction', 'thanedom', 'council', 'clan']);
/**
 * Tiers of the lock on a parcel's door or container. It starts at Novice; a
 * better lock, forged by a Metal Worker, is fitted on it. breakChance is per
 * swing of a warhammer or battleaxe (door-break-service.js), and the tier also
 * decides how hard it is to pick (core/lockpicking-rules.js). item: the lock to fit
 * (tools/crafting/build-armor-recipes.js puts them in Oathbound_Misc.esp).
 */
const LOCK_TIERS = Object.freeze([
  { name: 'Novice', breakChance: 0.25, item: null },
  { name: 'Apprentice', breakChance: 0.10, item: 'ffb:Oathbound_Misc.esp' },
  { name: 'Adept', breakChance: 0.07, item: 'ffc:Oathbound_Misc.esp' },
  { name: 'Expert', breakChance: 0.05, item: 'ffd:Oathbound_Misc.esp' },
  { name: 'Master', breakChance: 0.02, item: 'ffe:Oathbound_Misc.esp' }
]);

/** The tier of a parcel object's lock; anything unknown is Novice. */
function lockTierOf(object) {
  return LOCK_TIERS[object && object.lockTier] || LOCK_TIERS[0];
}

/** A character swears to one home (hold, town, thanedom), one faction (faction, council) and one clan at a time. */
const FACTION_KINDS = Object.freeze(['faction', 'council']);

function pledgeOf(kind) {
  if (kind === 'clan') return 'clan';
  return FACTION_KINDS.includes(kind) ? 'faction' : 'home';
}

/**
 * Ladder a new organization starts with, per kind (OATHBOUND RP Design,
 * "Ranks and titles"). Highest first in the comments; positions are spaced so
 * leaders can add their own ranks (Sergeant, Captain, …) in between.
 * Quartermaster is a guard position, under the Commander.
 */
const DEFAULT_LADDERS = Object.freeze({
  hold: [
    ['citizen', 'Citizen', 20, false], ['recruit', 'Recruit', 30, false], ['guard', 'Guard', 40, false],
    ['veteran_guard', 'Veteran Guard', 42, false], ['sergeant', 'Sergeant', 44, false], ['quartermaster', 'Quartermaster', 45, false],
    ['court_mage', 'Court Mage', 50, false], ['captain', 'Captain', 55, false], ['commander', 'Commander', 60, true],
    ['thane', 'Thane', 65, false], ['sworn_sword', 'Sworn-Sword', 70, false], ['housecarl', 'Housecarl', 80, false],
    ['steward', 'Steward', 90, true], ['jarl', 'Jarl', 100, true]
  ],
  town: [['resident', 'Resident', 10, false], ['guard', 'Guard', 20, false], ['reeve', 'Reeve', 30, true]],
  faction: [
    ['recruit', 'Recruit', 10, false], ['member', 'Member', 20, false], ['veteran', 'Veteran', 25, false],
    ['officer', 'Officer', 30, true], ['leader', 'Leader', 40, true]
  ],
  thanedom: [
    ['citizen', 'Citizen', 20, false], ['retainer', 'Retainer', 30, false], ['guard', 'Guard', 40, false],
    ['reeve', 'Reeve', 50, false], ['sworn_sword', 'Sworn-Sword', 70, false], ['housecarl', 'Housecarl', 80, false],
    ['thane', 'Thane', 100, true]
  ],
  council: [['councilor', 'Councilor', 10, false], ['elder', 'Elder', 20, true]],
  clan: [['kin', 'Kin', 10, false], ['sworn_kin', 'Sworn Kin', 20, false], ['elder', 'Elder', 30, true], ['chief', 'Chief', 40, true]]
});

/**
 * Bumped when the default ladders gain ranks. At boot an organization whose
 * stone_orgs.ladder_version is lower gets the ranks of its ladder it does not
 * have yet (where their position is free) and default names updated, once;
 * ranks staff delete afterwards stay deleted.
 */
const LADDER_VERSION = 2;

/**
 * The ladders this file shipped before the RP Design. An organization still on
 * one of these with no members is moved to the new ladder at boot.
 */
const LEGACY_LADDER_KEYS = Object.freeze({
  hold: ['citizen', 'guard', 'jarl', 'steward'],
  thanedom: ['housecarl', 'retainer', 'thane'],
  town: ['guard', 'reeve', 'resident']
});

/**
 * The High King (or Queen) of Skyrim: a rank staff add to the elected ruler's
 * stone, above its Jarl. One holder in all of Skyrim; the title is the rank's
 * own name, not "<rank> of <stone>".
 */
const HIGH_KING_KEY = 'high_king';
const HIGH_KING_NAME = 'High King of Skyrim';
const HIGH_KING_POSITION = 200;

/** Rank keys only the Council (staff) may grant or take away. */
const COUNCIL_ONLY_RANKS = Object.freeze(['jarl', HIGH_KING_KEY]);

/**
 * @typedef {{id:string, name:string, kind:string, holdId:string|null, parentId:string|null, baseId:string|null}} Org
 * @typedef {{id:number, orgId:string, key:string, name:string, position:number, isLeader:boolean}} Rank
 * @typedef {{id:number, orgId:string, holdId:string|null, name:string, keyholders:Set<number>, ownerCharacterId:number|null, signName:string|null, interiorSign:string|null}} Parcel
 * @typedef {{id:number, parcelId:number, name:string, guests:Set<number>}} Room
 * @typedef {{objectId:string, formId:number|null, parcelId:number, kind:'door'|'container', area:'exterior'|'interior'|null, roomId:number|null, locks:boolean, locked:boolean, lockTier:number, keyIndex:number|null, keyFormId:number|null, partnerObjectId:string|null}} ParcelObject
 */

function _int(v) {
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}

function _key(orgId, characterId) {
  return `${orgId}:${characterId}`;
}

/**
 * @param {object} snapshot rows as read from the database
 * @param {Array<{id:string, name:string}>} [snapshot.holds]
 * @param {Array<{id:string, name:string, kind:string, hold_id:string|null, base_id:string|null}>} [snapshot.orgs]
 * @param {Array<object>} [snapshot.ranks]
 * @param {Array<{org_id:string, character_id:number, rank_id:number}>} [snapshot.members]
 * @param {Array<object>} [snapshot.parcels]
 * @param {Array<object>} [snapshot.objects]
 * @param {(desc: string) => number|null} [resolveId] FormDesc → numeric FormID
 */
function buildIndex(snapshot = {}, resolveId = () => null, { keyDesc = () => null, doorArea = () => null } = {}) {
  const safeResolve = (desc) => {
    try {
      const id = resolveId(desc);
      return Number.isSafeInteger(id) && id > 0 ? id : null;
    } catch {
      return null;
    }
  };

  /** @type {Map<string, string>} hold id → name (locations) */
  const holds = new Map();
  for (const row of snapshot.holds || []) holds.set(String(row.id), String(row.name || row.id));

  /** @type {Map<string, Org>} */
  const orgs = new Map();
  /** @type {Map<string, string>} stone activator FormDesc (lowercase) → org id */
  const orgByBase = new Map();
  for (const row of snapshot.orgs || []) {
    const org = {
      id: String(row.id),
      name: String(row.name || row.id),
      kind: ORG_KINDS.includes(row.kind) ? row.kind : 'faction',
      holdId: row.hold_id ? String(row.hold_id) : null,
      parentId: row.parent_id ? String(row.parent_id) : null,
      baseId: row.base_id ? String(row.base_id) : null
    };
    orgs.set(org.id, org);
    if (org.baseId) orgByBase.set(org.baseId.toLowerCase(), org.id);
  }

  /** @type {Map<number, Rank>} */
  const ranks = new Map();
  /** @type {Map<string, Rank[]>} */
  const ranksByOrg = new Map();
  for (const row of snapshot.ranks || []) {
    const rank = {
      id: _int(row.id),
      orgId: String(row.org_id),
      key: String(row.rank_key),
      name: String(row.name),
      position: _int(row.position) || 0,
      isLeader: Boolean(Number(row.is_leader))
    };
    ranks.set(rank.id, rank);
    if (!ranksByOrg.has(rank.orgId)) ranksByOrg.set(rank.orgId, []);
    ranksByOrg.get(rank.orgId).push(rank);
  }
  for (const list of ranksByOrg.values()) list.sort((a, b) => a.position - b.position);

  /** @type {Map<string, number>} */
  const members = new Map();
  for (const row of snapshot.members || []) {
    members.set(_key(String(row.org_id), _int(row.character_id)), _int(row.rank_id));
  }

  /** @type {Map<number, Parcel>} */
  const parcels = new Map();
  for (const row of snapshot.parcels || []) {
    const parcel = {
      id: _int(row.id),
      orgId: String(row.org_id),
      holdId: row.hold_id ? String(row.hold_id) : null,
      name: String(row.name),
      keyholders: new Set(),
      ownerCharacterId: row.owner_character_id == null ? null : _int(row.owner_character_id),
      signName: row.sign_name ? String(row.sign_name) : null,
      interiorSign: row.interior_sign_name ? String(row.interior_sign_name) : null
    };
    parcels.set(parcel.id, parcel);
  }
  for (const row of snapshot.keyholders || []) {
    const parcel = parcels.get(_int(row.parcel_id));
    const characterId = _int(row.character_id);
    if (parcel && characterId != null) parcel.keyholders.add(characterId);
  }

  /** @type {Map<number, Room>} */
  const rooms = new Map();
  for (const row of snapshot.rooms || []) {
    if (!parcels.has(_int(row.parcel_id))) continue;
    rooms.set(_int(row.id), { id: _int(row.id), parcelId: _int(row.parcel_id), name: String(row.name), guests: new Set() });
  }
  for (const row of snapshot.roomGuests || []) {
    const room = rooms.get(_int(row.room_id));
    if (room) room.guests.add(_int(row.character_id));
  }

  /** @type {Map<string, ParcelObject>} */
  const objectsByDesc = new Map();
  /** @type {Map<number, ParcelObject>} */
  const objectsById = new Map();
  for (const row of snapshot.objects || []) {
    const object = {
      objectId: String(row.object_id),
      formId: safeResolve(String(row.object_id)),
      parcelId: _int(row.parcel_id),
      kind: row.kind === 'door' ? 'door' : 'container',
      area: null,
      roomId: null,
      locks: row.locks === undefined ? true : Boolean(Number(row.locks)),
      locked: row.locked === undefined ? true : Boolean(Number(row.locked)),
      lockTier: LOCK_TIERS[_int(row.lock_tier)] ? _int(row.lock_tier) : 0,
      keyIndex: row.key_index == null ? null : _int(row.key_index),
      keyFormId: null,
      partnerObjectId: row.partner_object_id ? String(row.partner_object_id) : null
    };
    if (object.kind === 'door') {
      object.area = AREAS.includes(row.area) ? row.area : doorArea(object) || 'exterior';
    }
    const room = rooms.get(_int(row.room_id));
    if (room && room.parcelId === object.parcelId && object.area !== 'exterior') object.roomId = room.id;
    if (object.keyIndex != null) {
      const desc = keyDesc(object.keyIndex);
      object.keyFormId = desc ? safeResolve(desc) : null;
    }
    objectsByDesc.set(object.objectId, object);
    if (object.formId) objectsById.set(object.formId, object);
  }

  return { holds, orgs, orgByBase, ranks, ranksByOrg, members, parcels, rooms, objectsByDesc, objectsById };
}

const EMPTY_INDEX = buildIndex();

// ─────────────────────────────────────────────────────────────────────────────
// Queries
// ─────────────────────────────────────────────────────────────────────────────

/** @returns {Rank|null} */
function memberRank(index, orgId, characterId) {
  if (!Number.isSafeInteger(characterId)) return null;
  const rankId = index.members.get(_key(orgId, characterId));
  return rankId == null ? null : (index.ranks.get(rankId) || null);
}

/** @returns {Rank|null} */
function findRank(index, orgId, rankKey) {
  if (typeof rankKey !== 'string') return null;
  const key = rankKey.trim().toLowerCase();
  return (index.ranksByOrg.get(orgId) || []).find((r) => r.key === key) || null;
}

function ranksOf(index, orgId) {
  return index.ranksByOrg.get(orgId) || [];
}

/** Org whose stone activator is this base FormDesc (`801:Oathbound_Holdstone.esp`), or null. */
function orgOfStone(index, baseDesc) {
  return typeof baseDesc === 'string' ? (index.orgByBase.get(baseDesc.toLowerCase()) || null) : null;
}

function parcelsOf(index, orgId) {
  return [...index.parcels.values()].filter((p) => p.orgId === orgId).sort((a, b) => a.id - b.id);
}

function objectsOf(index, parcelId) {
  return [...index.objectsByDesc.values()].filter((o) => o.parcelId === parcelId);
}

function roomsOf(index, parcelId) {
  return [...(index.rooms || new Map()).values()].filter((r) => r.parcelId === parcelId).sort((a, b) => a.name.localeCompare(b.name));
}

/** Doors and containers of these objects; the two sides of a load door are one door. */
function countObjects(objects) {
  const seen = new Set();
  const count = { exterior: 0, interior: 0, containers: 0 };
  for (const o of objects) {
    if (seen.has(o.objectId)) continue;
    seen.add(o.objectId);
    if (o.partnerObjectId) seen.add(o.partnerObjectId);
    if (o.kind === 'container') count.containers++;
    else count[o.area === 'interior' ? 'interior' : 'exterior']++;
  }
  return count;
}

/** The name a door shows: the parcel's sign outside; inside its room, else the interior sign. */
function signOf(index, object) {
  if (!object || object.kind !== 'door' || !object.locks) return null;
  const parcel = index.parcels.get(object.parcelId);
  if (!parcel) return null;
  if (object.area !== 'interior') return parcel.signName;
  const room = object.roomId ? index.rooms.get(object.roomId) : null;
  return room ? room.name : parcel.interiorSign;
}

function membersOf(index, orgId) {
  const out = [];
  for (const [key, rankId] of index.members) {
    const sep = key.lastIndexOf(':');
    if (key.slice(0, sep) !== orgId) continue;
    const rank = index.ranks.get(rankId);
    if (rank) out.push({ characterId: Number(key.slice(sep + 1)), rank });
  }
  return out.sort((a, b) => (b.rank.position - a.rank.position) || (a.characterId - b.characterId));
}

/** Every organization this character belongs to, with their rank. */
function membershipsOf(index, characterId) {
  const out = [];
  if (!Number.isSafeInteger(characterId)) return out;
  for (const org of index.orgs.values()) {
    const rank = memberRank(index, org.id, characterId);
    if (rank) out.push({ org, rank });
  }
  return out.sort((a, b) => a.org.name.localeCompare(b.org.name));
}

// ─────────────────────────────────────────────────────────────────────────────
// Decisions
// ─────────────────────────────────────────────────────────────────────────────

function isKeyholder(parcel, characterId) {
  return Boolean(parcel) && characterId != null && parcel.keyholders.has(characterId);
}

/**
 * The parcel's owner: the primary keyholder. The one staff named, while they
 * still hold a key; otherwise the keyholder who got theirs first (keyholders
 * are loaded oldest first). Null when the parcel is vacant.
 */
function ownerOf(parcel) {
  if (!parcel || !parcel.keyholders.size) return null;
  if (parcel.ownerCharacterId != null && parcel.keyholders.has(parcel.ownerCharacterId)) return parcel.ownerCharacterId;
  return parcel.keyholders.values().next().value;
}

/** Someone given the room this door or container is in. */
function isRoomGuest(index, object, characterId) {
  const room = object && object.roomId && index.rooms ? index.rooms.get(object.roomId) : null;
  return Boolean(room) && characterId != null && room.guests.has(characterId);
}

/** Naming the doors: the owner and staff. */
function canSignParcel(parcel, actor) {
  return Boolean(parcel) && (Boolean(actor.isStaff) || (actor.characterId != null && ownerOf(parcel) === actor.characterId));
}

/** Rooms: the owner, the leaders of its organization and staff. */
function canEditRooms(index, parcel, actor) {
  return canSignParcel(parcel, actor) || (Boolean(parcel) && canManageOrg(index, parcel.orgId, actor));
}

function _hasKey(object, actor) {
  return object.keyFormId != null && typeof actor.hasKey === 'function' && Boolean(actor.hasKey(object.keyFormId));
}

/**
 * @param {{characterId:number|null, isStaff?:boolean, hasKey?:(keyFormId:number)=>boolean}} actor
 * A locked object stays shut for everyone. Whoever may unlock it (keyholders,
 * anyone carrying its key, staff) is told so and unlocks it first.
 * @returns {{allowed:boolean, reason:'exit'|'unlocked'|'locked', canUnlock?:boolean}}
 */
function canOpenObject(index, object, actor) {
  if (!object.locks) return { allowed: true, reason: 'exit' };
  if (!object.locked) return { allowed: true, reason: 'unlocked' };
  return { allowed: false, reason: 'locked', canUnlock: canLockObject(index, object, actor) };
}

function checkActivation(index, formId, actor) {
  const object = index.objectsById.get(formId);
  if (!object) return { known: false, allowed: true, reason: 'unknown' };
  const parcel = index.parcels.get(object.parcelId);
  if (!parcel) return { known: false, allowed: true, reason: 'unknown' };
  return { known: true, object, parcel, ...canOpenObject(index, object, actor) };
}

/** Keyholders, the guests of its room, staff and anyone carrying this lock's key may lock or unlock it. */
function canLockObject(index, object, actor) {
  if (!object || !object.locks) return false;
  if (actor.isStaff) return true;
  if (isKeyholder(index.parcels.get(object.parcelId), actor.characterId)) return true;
  if (isRoomGuest(index, object, actor.characterId)) return true;
  return _hasKey(object, actor);
}

/** Cutting keys and fitting locks: keyholders and staff. */
function canKeyObject(index, object, actor) {
  if (!object || !object.locks) return false;
  return Boolean(actor.isStaff) || isKeyholder(index.parcels.get(object.parcelId), actor.characterId);
}

/** Parents of an organization, nearest first (Riverwood → [Whiterun]). Cycles stop. */
function ancestorsOf(index, orgId) {
  const out = [];
  const seen = new Set([orgId]);
  const orgs = index.orgs || new Map();
  let org = orgs.get(orgId);
  while (org && org.parentId && !seen.has(org.parentId)) {
    seen.add(org.parentId);
    const parent = orgs.get(org.parentId);
    if (!parent) break;
    out.push(parent);
    org = parent;
  }
  return out;
}

/** Organizations that answer directly to this one. */
function childrenOf(index, orgId) {
  return [...(index.orgs || new Map()).values()].filter((o) => o.parentId === orgId).sort((a, b) => a.name.localeCompare(b.name));
}

/** Leader of a parent (or grandparent…) organization: leads this one too. */
function leadsFromParent(index, orgId, actor) {
  return ancestorsOf(index, orgId).some((parent) => {
    const rank = memberRank(index, parent.id, actor.characterId);
    return Boolean(rank && rank.isLeader);
  });
}

/** Nobody holds the organization's top leader rank (the Jarl died or was removed). */
function topSeatEmpty(index, orgId) {
  const ranks = (index.ranksByOrg && index.ranksByOrg.get(orgId)) || [];
  const top = ranks.reduce((a, r) => (!a || r.position > a.position ? r : a), null);
  if (!top) return false;
  for (const [key, rankId] of index.members) {
    if (key.startsWith(`${orgId}:`) && rankId === top.id) return false;
  }
  return true;
}

/**
 * The rank an actor's authority is judged by: their own, or, for a Steward
 * when the seat above is empty, the top rank (the Steward rules until a new
 * Jarl is named).
 */
function effectiveRank(index, orgId, characterId) {
  const mine = memberRank(index, orgId, characterId);
  if (!mine || !mine.isLeader || mine.key !== 'steward' || !topSeatEmpty(index, orgId)) return mine;
  const ranks = (index.ranksByOrg && index.ranksByOrg.get(orgId)) || [];
  const top = ranks.reduce((a, r) => (!a || r.position > a.position ? r : a), null);
  return top ? { ...mine, position: top.position } : mine;
}

/** Leader of the organization (a member whose rank is a leader rank), leader of a parent, or staff. */
function canManageOrg(index, orgId, actor) {
  if (actor.isStaff) return true;
  const rank = memberRank(index, orgId, actor.characterId);
  if (rank && rank.isLeader) return true;
  return leadsFromParent(index, orgId, actor);
}

/** Lock or unlock every lock of a parcel: keyholders, its leaders, staff. */
function canLockParcel(index, parcel, actor) {
  if (isKeyholder(parcel, actor.characterId)) return true;
  return canManageOrg(index, parcel.orgId, actor);
}

/**
 * May `actor` move `targetCharacterId` to `newRank` (null = remove)?
 * Staff: always. Leaders of a parent organization: any rank, anyone but
 * themselves. Leaders: only below their own rank, and only for members
 * currently below them — a Steward cannot crown a Jarl or demote one.
 *
 * @returns {{ok:true}|{ok:false, message:string}}
 */
function canAssignRank(index, orgId, actor, targetCharacterId, newRank) {
  if (actor.isStaff) return { ok: true };
  // The Jarl's seat is the Council's to fill or empty; nobody else touches it.
  const theirsNow = memberRank(index, orgId, targetCharacterId);
  const councilOnly = (r) => Boolean(r && COUNCIL_ONLY_RANKS.includes(r.key));
  if (councilOnly(newRank) || councilOnly(theirsNow)) {
    return { ok: false, message: `Naming or removing a ${(newRank && councilOnly(newRank) ? newRank : theirsNow).name} needs the Council's approval.` };
  }
  // A parent's leader stands above the child's whole ladder (the Jarl of
  // Whiterun can name Riverwood's Reeve), but still not over their own rank.
  if (leadsFromParent(index, orgId, actor)) {
    if (targetCharacterId === actor.characterId) return { ok: false, message: 'You cannot change your own rank.' };
    return { ok: true };
  }
  const mine = effectiveRank(index, orgId, actor.characterId);
  if (!mine || !mine.isLeader) return { ok: false, message: 'Only the leaders here can set ranks.' };
  if (targetCharacterId === actor.characterId) return { ok: false, message: 'You cannot change your own rank.' };
  const theirs = memberRank(index, orgId, targetCharacterId);
  if (theirs && theirs.position >= mine.position) {
    return { ok: false, message: `${theirs.name} is not below your rank; only staff or a higher rank can change it.` };
  }
  if (newRank && newRank.position >= mine.position) {
    return { ok: false, message: `You can only grant ranks below ${mine.name}.` };
  }
  return { ok: true };
}

/** Rank keys the server relies on (the Jarl seat, the Steward who stands in for it): renamed, never removed by players. */
const PROTECTED_RANKS = Object.freeze(['jarl', 'steward']);

/**
 * May `actor` rename, add or remove a rank at `position` on this stone's ladder?
 * Staff and a parent's leaders: any rank. Leaders: only ranks
 * below their own, so a Steward cannot rename the Jarl.
 *
 * @returns {{ok:true}|{ok:false, message:string}}
 */
function canEditRank(index, orgId, actor, position) {
  if (actor.isStaff || leadsFromParent(index, orgId, actor)) return { ok: true };
  const mine = effectiveRank(index, orgId, actor.characterId);
  if (!mine || !mine.isLeader) return { ok: false, message: 'Only the leaders here can change the ranks.' };
  if (!(position < mine.position)) return { ok: false, message: `You can only change ranks below ${mine.name}.` };
  return { ok: true };
}

/**
 * Every title a character holds, e.g. ["Jarl of Whiterun",
 * "Citizen of Riverwood"]: "<rank> of <organization>".
 */
function titlesOf(index, characterId) {
  const out = [];
  for (const m of membershipsOf(index, characterId)) {
    out.push(m.rank.key === HIGH_KING_KEY ? m.rank.name : `${m.rank.name} of ${m.org.name}`);
  }
  return out;
}

module.exports = {
  LOCK_TIERS,
  lockTierOf,
  ORG_KINDS,
  AREAS,
  pledgeOf,
  LEGACY_LADDER_KEYS,
  COUNCIL_ONLY_RANKS,
  HIGH_KING_KEY,
  HIGH_KING_NAME,
  HIGH_KING_POSITION,
  topSeatEmpty,
  effectiveRank,
  titlesOf,
  DEFAULT_LADDERS,
  LADDER_VERSION,
  EMPTY_INDEX,
  buildIndex,
  memberRank,
  findRank,
  ranksOf,
  orgOfStone,
  parcelsOf,
  objectsOf,
  roomsOf,
  countObjects,
  signOf,
  isRoomGuest,
  canSignParcel,
  canEditRooms,
  membersOf,
  membershipsOf,
  ancestorsOf,
  childrenOf,
  leadsFromParent,
  isKeyholder,
  ownerOf,
  canOpenObject,
  canLockObject,
  canKeyObject,
  checkActivation,
  canManageOrg,
  canLockParcel,
  canAssignRank,
  canEditRank,
  PROTECTED_RANKS
};
