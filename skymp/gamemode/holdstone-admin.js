/**
 * holdstone-admin.js — the Holdstones tab of the F8 staff panel
 *
 * Every organization with its stone, where each stone stands, its rank ladder
 * (names, leader ranks, the perks each rank grants) and its members. Staff can:
 *   - place an organization's stone in front of them, go to a stone, and
 *     remove a stone placed from the panel;
 *   - rename, add and remove ranks and mark leader ranks;
 *   - set the perks a rank grants (stone_rank_perks, over data/rank-kits.json),
 *     picked from the perks the server resolved at boot;
 *   - put a character on a stone at a rank, change their rank or remove them.
 *
 * Stones placed in the Creation Kit are read from the plugins at boot
 * (holdstone-service records them in stone_placements).
 * Parcels: create one, or make them from a town's buildings
 * (building-parcels.js), name their doors, set up rooms, and turn the
 * parceling tool on for one.
 *
 * Everything goes through holdstone-service, which owns the data and the
 * rules; this file only shapes it for the panel. admin-panel-service checks
 * the staff permission before any call reaches here.
 */

'use strict';

const parcelLocks = require('./core/parcel-locks');
const rankKits = require('./core/rank-kits');
const rankCrafts = require('./core/rank-crafts');
const { normalizeDesc } = require('./core/gear-tiers');
const { createBuildingParcels } = require('./building-parcels');

const PLACE_DISTANCE = 150;
const MAX_PERKS_PER_RANK = 12;
const MAX_CRAFTS_AT_ONCE = 60;

/**
 * @param {object} deps
 * @param {object} deps.holdstones  holdstone-service
 * @param {{query: Function}} deps.db
 * @param {() => any} deps.mpApi
 * @param {() => string[]} deps.knownPerks
 * @param {(descs: string[]) => Promise<Map<string,string>>} [deps.itemNames]
 * @param {(query: string) => Promise<{results: object[], total: number}>} [deps.makeable] gear some recipe makes
 * @param {(n:number) => Promise<{id:number,name:string,number:number}|null>} [deps.characterByNumber]
 */
function createHoldstoneAdmin(deps) {
  const { holdstones, db } = deps;
  const buildings = createBuildingParcels({ holdstones, db });
  const mpApi = deps.mpApi;

  function orgOrError(orgId) {
    const org = holdstones.getIndex().orgs.get(String(orgId || ''));
    return org ? { org } : { error: `Unknown stone "${String(orgId || '').slice(0, 32)}".` };
  }

  async function placements() {
    try {
      const rows = await db.query('SELECT form_id, org_id, cell_desc, pos_x, pos_y, pos_z, angle_z, source FROM stone_placements ORDER BY org_id, form_id');
      return rows.map((r) => ({
        formId: Number(r.form_id) >>> 0,
        formIdHex: `0x${(Number(r.form_id) >>> 0).toString(16)}`,
        orgId: String(r.org_id),
        cell: String(r.cell_desc),
        pos: [Number(r.pos_x), Number(r.pos_y), Number(r.pos_z)].map((v) => Math.round(v)),
        angle: Math.round(Number(r.angle_z) || 0),
        source: String(r.source)
      }));
    } catch {
      return null;
    }
  }

  /** The whole tab: organizations with ranks, members and placements. */
  async function snapshot() {
    const index = holdstones.getIndex();
    const placed = await placements();
    const memberIds = [];
    for (const org of index.orgs.values()) for (const m of parcelLocks.membersOf(index, org.id)) memberIds.push(m.characterId);
    for (const p of index.parcels.values()) memberIds.push(...p.keyholders);
    const names = await holdstones.characterNames(memberIds);
    let itemNames = new Map();
    try { if (deps.itemNames && rankCrafts.items().length) itemNames = await deps.itemNames(rankCrafts.items()); } catch { itemNames = new Map(); }
    const orgs = [...index.orgs.values()].sort((a, b) => a.name.localeCompare(b.name)).map((org) => ({
      id: org.id,
      name: org.name,
      kind: org.kind,
      parentId: org.parentId || null,
      stone: org.baseId || null,
      genericStone: !org.baseId,
      ranks: parcelLocks.ranksOf(index, org.id).map((r) => ({
        key: r.key, name: r.name, position: r.position, leader: Boolean(r.isLeader), perks: rankKits.rankPerks(org.id, r.key),
        crafts: rankCrafts.craftsOf(org.id, r.key).map((desc) => ({ desc, name: itemNames.get(desc) || desc })).sort((a, b) => a.name.localeCompare(b.name))
      })),
      members: parcelLocks.membersOf(index, org.id).map((m) => {
        const n = names.get(m.characterId) || {};
        return { characterId: m.characterId, name: n.name || `#${m.characterId}`, number: n.number ?? null, rankKey: m.rank.key };
      }),
      buildings: buildings.listFor(org.id),
      placements: placed ? placed.filter((p) => p.orgId === org.id) : [],
      parcels: parcelLocks.parcelsOf(index, org.id).map((p) => ({
        id: p.id,
        name: p.name,
        ...holdstones.parcelView(p.id),
        keyholders: p.keyholders.size,
        ownerId: parcelLocks.ownerOf(p),
        holders: [...p.keyholders].map((id) => ({ characterId: id, name: (names.get(id) || {}).name || `#${id}` }))
      }))
    }));
    let perks = [];
    try { perks = deps.knownPerks() || []; } catch { perks = []; }
    const holds = [...index.holds.entries()].map(([id, name]) => ({ id, name }));
    return { orgs, perks, holds, placementsReady: placed !== null, at: Date.now() };
  }

  async function place(actorId, orgId, accountId) {
    const o = orgOrError(orgId);
    if (o.error) return { ok: false, message: o.error };
    const stoneDesc = o.org.baseId || (typeof holdstones.genericStoneDesc === 'function' ? holdstones.genericStoneDesc(o.org.kind) : null);
    if (!stoneDesc) return { ok: false, message: `${o.org.name} has no stone activator and the stone plugin is not loaded.` };
    const api = mpApi();
    if (!api || typeof api.callPapyrusFunction !== 'function') return { ok: false, message: 'Placing is unavailable: this server build does not expose mp.callPapyrusFunction.' };
    const loc = api.get(actorId, 'locationalData');
    if (!loc || !Array.isArray(loc.pos)) return { ok: false, message: 'Could not read your position.' };
    const angle = Array.isArray(loc.rot) ? Number(loc.rot[2]) || 0 : 0;
    const rad = (angle * Math.PI) / 180;
    const pos = [loc.pos[0] + Math.sin(rad) * PLACE_DISTANCE, loc.pos[1] + Math.cos(rad) * PLACE_DISTANCE, loc.pos[2]];
    const facing = (angle + 180) % 360;
    let formId;
    try {
      // SkyMP moves only actors with 'locationalData'; a placed object would
      // throw. PlaceAtMe on you puts the stone in your cell, then
      // SetAngle/SetPosition move it in front of you.
      const baseId = api.getIdFromDesc(stoneDesc);
      const me = { type: 'form', desc: api.getDescFromId(actorId) };
      const base = { type: 'espm', desc: api.getDescFromId(baseId) };
      const placed = api.callPapyrusFunction('method', 'ObjectReference', 'PlaceAtMe', me, [base, 1, true, false]);
      formId = typeof placed === 'number' ? placed : (placed && placed.desc ? api.getIdFromDesc(placed.desc) : null);
      if (!Number.isInteger(formId)) throw new Error('PlaceAtMe returned no reference');
      const stone = { type: 'form', desc: api.getDescFromId(formId) };
      api.callPapyrusFunction('method', 'ObjectReference', 'SetAngle', stone, [0, 0, facing]);
      api.callPapyrusFunction('method', 'ObjectReference', 'SetPosition', stone, pos);
    } catch (err) {
      return { ok: false, message: `Placing failed: ${err.message}` };
    }
    try {
      await db.query(
        `INSERT INTO stone_placements (form_id, org_id, cell_desc, pos_x, pos_y, pos_z, angle_z, source, placed_by_account_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'panel', ?)`,
        [formId >>> 0, o.org.id, loc.cellOrWorldDesc, pos[0], pos[1], pos[2], facing, accountId || null]
      );
    } catch (err) {
      if (typeof holdstones.bindStone === 'function') holdstones.bindStone(formId, o.org.id);
      return { ok: true, message: `${o.org.name}'s stone is placed, but its position was not saved (run migration v51): ${err.message}`, formId };
    }
    if (typeof holdstones.bindStone === 'function') holdstones.bindStone(formId, o.org.id);
    return { ok: true, message: `${o.org.name}'s stone placed in front of you (${pos.map((v) => Math.round(v)).join(', ')}).`, formId };
  }

  async function findPlacement(formId) {
    const rows = await db.query('SELECT form_id, org_id, cell_desc, pos_x, pos_y, pos_z, source FROM stone_placements WHERE form_id = ?', [formId >>> 0]);
    return rows && rows[0] ? rows[0] : null;
  }

  /** Removes a stone placed from the panel (disabled in the world, forgotten here). */
  async function removePlacement(formId) {
    const row = await findPlacement(formId);
    if (!row) return { ok: false, message: 'That stone is not in the list.' };
    if (String(row.source) !== 'panel') return { ok: false, message: 'Stones placed in the Creation Kit are removed in the Creation Kit.' };
    const api = mpApi();
    try { api.set(formId >>> 0, 'isDisabled', true); } catch (err) { return { ok: false, message: `Could not remove it: ${err.message}` }; }
    await db.query('DELETE FROM stone_placements WHERE form_id = ?', [formId >>> 0]);
    if (typeof holdstones.bindStone === 'function') holdstones.bindStone(formId, null);
    return { ok: true, message: 'Stone removed.' };
  }

  /** Where to stand to reach a stone: its cell and a point just in front of it. */
  async function stoneLocation(formId) {
    const row = await findPlacement(formId);
    if (!row) return null;
    return { cellOrWorldDesc: String(row.cell_desc), pos: [Number(row.pos_x) + 80, Number(row.pos_y), Number(row.pos_z) + 10] };
  }

  async function renameRank(orgId, key, name) {
    const index = holdstones.getIndex();
    const rank = parcelLocks.findRank(index, orgId, key);
    if (!rank) return { ok: false, message: `No rank "${key}" in that stone.` };
    return holdstones.addRank(orgId, rank.key, rank.position, rank.isLeader, name);
  }

  async function setLeader(orgId, key, leader) {
    const index = holdstones.getIndex();
    const rank = parcelLocks.findRank(index, orgId, key);
    if (!rank) return { ok: false, message: `No rank "${key}" in that stone.` };
    const r = await holdstones.addRank(orgId, rank.key, rank.position, Boolean(leader), rank.name);
    if (r.ok) holdstones.refreshRankEffects(orgId);
    return r;
  }

  async function addRank(orgId, name, position, leader) {
    const clean = String(name || '').trim();
    // "High King of Skyrim" / "High Queen of Skyrim": the one ruler of Skyrim.
    if (/^high (king|queen)\b/i.test(clean) && typeof holdstones.addHighKingRank === 'function') {
      return holdstones.addHighKingRank(orgId, clean);
    }
    const key = clean.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
    if (!key || !/^[a-z]/.test(key)) return { ok: false, message: 'A rank name must start with a letter.' };
    return holdstones.addRank(orgId, key, Number(position), Boolean(leader), clean);
  }

  async function setPerks(orgId, key, perks) {
    const o = orgOrError(orgId);
    if (o.error) return { ok: false, message: o.error };
    const rank = parcelLocks.findRank(holdstones.getIndex(), orgId, key);
    if (!rank) return { ok: false, message: `No rank "${key}" in ${o.org.name}.` };
    const known = new Set(deps.knownPerks() || []);
    const list = [...new Set((Array.isArray(perks) ? perks : []).map((p) => String(p || '').trim()).filter(Boolean))];
    const unknown = list.filter((p) => !known.has(p));
    if (unknown.length) return { ok: false, message: `Not a perk this server knows: ${unknown.join(', ')}.` };
    if (list.length > MAX_PERKS_PER_RANK) return { ok: false, message: `At most ${MAX_PERKS_PER_RANK} perks per rank.` };
    await db.query(
      'INSERT INTO stone_rank_perks (org_id, rank_key, perks) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE perks = VALUES(perks)',
      [o.org.id, rank.key, JSON.stringify(list)]
    );
    await holdstones.reload();
    holdstones.refreshRankEffects(o.org.id);
    return { ok: true, message: `${o.org.name}: ${rank.name} now grants ${list.length ? list.join(', ') : 'no perks'}.` };
  }

  /** Gear to pick from for a rank: { query, results: [{desc, name, editorId, type}], total }. */
  async function findCrafts(query) {
    const q = String(query || '').trim().slice(0, 64);
    const page = q && deps.makeable ? await deps.makeable(q) : { results: [], total: 0 };
    return { query: q, ...page };
  }

  /** Adds or takes away pieces a rank may make. Only gear a recipe makes can be added. */
  async function setCrafts(orgId, rankKey, add, remove) {
    const clean = (list) => [...new Set((Array.isArray(list) ? list : []).map((d) => normalizeDesc(d)).filter(Boolean))].slice(0, MAX_CRAFTS_AT_ONCE);
    return holdstones.setRankCrafts(orgId, rankKey, { add: clean(add), remove: clean(remove) });
  }

  /** Puts a character (by #number or character id) on a stone at a rank, or 'none' to remove them. */
  async function setMember(staffActor, orgId, who, rankKey) {
    const o = orgOrError(orgId);
    if (o.error) return { ok: false, message: o.error };
    let target = null;
    if (who && Number.isSafeInteger(Number(who.characterId))) {
      const names = await holdstones.characterNames([Number(who.characterId)]);
      const n = names.get(Number(who.characterId));
      if (n) target = { id: Number(who.characterId), name: n.name };
    } else if (who && who.number !== undefined) {
      target = await holdstones.characterByNumber(String(who.number).replace(/^#/, ''));
    }
    if (!target) return { ok: false, message: 'No approved character with that number.' };
    return holdstones.setMemberRank(staffActor, o.org.id, target, rankKey || 'none');
  }

  /** Parceling tool on for a parcel: E on doors and containers adds or removes them. */
  async function setSign(parcelId, name, inside) {
    return holdstones.setSign(Number(parcelId), name, { inside: Boolean(inside) });
  }

  /** Room tool on: E on interior doors and containers puts them in the room. */
  function roomTool(actorId, roomId) {
    const room = holdstones.getIndex().rooms.get(Number(roomId));
    if (!room) return { ok: false, message: 'No such room.' };
    holdstones.startParcelTool(actorId, room.parcelId, room.id);
    return { ok: true, message: `Room tool on for "${room.name}". Close the panel and press E on interior doors and containers to put them in it.` };
  }

  async function setOwner(parcelId, characterId) {
    const id = Number(characterId);
    const names = await holdstones.characterNames([id]);
    const n = names.get(id);
    if (!n) return { ok: false, message: 'No such character.' };
    return holdstones.setOwner(Number(parcelId), { id, name: n.name });
  }

  function parcelTool(actorId, parcelId) {
    const parcel = holdstones.getIndex().parcels.get(Number(parcelId));
    if (!parcel) return { ok: false, message: `No parcel #${parcelId}.` };
    holdstones.startParcelTool(actorId, parcel.id);
    return { ok: true, message: `Parceling tool on for "${parcel.name}". Close the panel and press E on a door or container to add or remove it.` };
  }

  function stopParcelTool(actorId) {
    return holdstones.stopTool(actorId) ? { ok: true, message: 'Parceling tool off.' } : { ok: false, message: 'The parceling tool is not on.' };
  }

  return { snapshot, makeBuildings: buildings.make, roomTool, setSign, setOwner, parcelTool, stopParcelTool, place, removePlacement, stoneLocation, renameRank, setLeader, addRank, setPerks, setMember, findCrafts, setCrafts };
}

module.exports = { createHoldstoneAdmin, PLACE_DISTANCE, MAX_PERKS_PER_RANK };
