'use strict';

/**
 * building-parcels.js
 *
 * Makes parcels out of the buildings of a city or town, one per named interior
 * cell (core/building-cells.js), from the F8 Runestones tab. Each parcel is
 * named after its cell and gets its exterior doors, interior doors and
 * containers. What is locked in the plugins stays locked, at the same tier;
 * the rest stays open. New parcels are vacant.
 */

const buildingCells = require('./core/building-cells');
const parcelLocks = require('./core/parcel-locks');

const ROWS_AT_ONCE = 200;

function createBuildingParcels({ holdstones, db, logger = console, cells = buildingCells }) {
  /** The FormDesc the running server uses, or null when its plugin is not loaded. */
  const _here = new Map();
  function here(desc) {
    if (!desc) return null;
    if (_here.has(desc)) return _here.get(desc);
    let found = null;
    try {
      const id = holdstones.idOfDesc(desc);
      found = id ? holdstones.descOf(id) : null;
    } catch { found = null; }
    _here.set(desc, found);
    return found;
  }

  function objectsOf(building) {
    const rows = [];
    for (const [outside, inside, tier] of [...building.exterior, ...building.interior]) {
      const a = here(outside);
      const b = here(inside);
      if (a) rows.push({ desc: a, kind: 'door', partner: b, tier });
      if (b) rows.push({ desc: b, kind: 'door', partner: a, tier });
    }
    for (const [ref, tier] of building.containers) {
      const desc = here(ref);
      if (desc) rows.push({ desc, kind: 'container', partner: null, tier });
    }
    return rows;
  }

  /**
   * Where a building stands: the parcel it belongs to already (the one with
   * its front door, else one of this place with its name) and what is missing.
   */
  function look(building) {
    const index = holdstones.getIndex();
    const objects = objectsOf(building);
    const front = building.exterior.map((d) => index.objectsByDesc.get(here(d[0])) || index.objectsByDesc.get(here(d[1]))).find(Boolean);
    const parcel = front ? index.parcels.get(front.parcelId)
      : parcelLocks.parcelsOf(index, building.org).find((p) => p.name.toLowerCase() === building.name.toLowerCase()) || null;
    const missing = objects.filter((o) => !index.objectsByDesc.has(o.desc));
    return { objects, parcel, missing };
  }

  /** The buildings of a place still to do, for the panel. */
  function listFor(orgId) {
    const out = [];
    for (const building of cells.of(orgId)) {
      const { objects, parcel, missing } = look(building);
      if (!objects.length || !missing.length || (parcel && parcel.orgId !== orgId)) continue;
      out.push({
        name: building.name,
        exteriorDoors: building.exterior.length,
        interiorDoors: building.interior.length,
        containers: building.containers.length,
        parcel: parcel ? parcel.name : null
      });
    }
    return out;
  }

  let _busy = false;

  /**
   * @param {string|null} orgId null = every city and town
   * @param {string|null} name one building; null = every one that is no parcel yet
   */
  async function make(orgId, name = null) {
    if (_busy) return { ok: false, message: 'Still making parcels, wait a moment.' };
    const orgs = holdstones.getIndex().orgs;
    if (orgId && !orgs.has(orgId)) return { ok: false, message: 'Pick a place first.' };
    const wanted = (orgId ? cells.of(orgId) : cells.all())
      .filter((b) => orgs.has(b.org) && (name === null || b.name === name));
    _busy = true;
    try {
      const rows = [];
      const taken = new Set();
      let made = 0;
      let filled = 0;
      for (const building of wanted) {
        const { objects, parcel, missing } = look(building);
        if (!objects.length || !missing.length) continue;
        if (parcel && (name === null || parcel.orgId !== building.org)) continue;
        let parcelId = parcel ? parcel.id : null;
        if (parcel) filled++;
        else {
          const org = orgs.get(building.org);
          const r = await db.query('INSERT INTO parcels (org_id, hold_id, name, locked) VALUES (?, ?, ?, 1)', [org.id, org.holdId, building.name]);
          parcelId = r.insertId;
          made++;
        }
        for (const o of missing) {
          if (taken.has(o.desc)) continue;
          taken.add(o.desc);
          rows.push([o.desc, parcelId, o.kind, o.tier >= 0 ? 1 : 0, Math.max(0, o.tier), 1, o.partner]);
        }
      }
      for (let i = 0; i < rows.length; i += ROWS_AT_ONCE) {
        const part = rows.slice(i, i + ROWS_AT_ONCE);
        await db.query(
          `INSERT IGNORE INTO parcel_objects (object_id, parcel_id, kind, locked, lock_tier, locks, partner_object_id) VALUES ${part.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
          part.flat()
        );
      }
      if (!made && !filled) return { ok: false, message: name ? `"${name}" has nothing left to add.` : 'Every building here is a parcel already.' };
      const where = orgId ? orgs.get(orgId).name : 'every city and town';
      logger.log(`[building-parcels] ${made} parcel(s) made, ${filled} filled in, ${rows.length} object(s), ${where}`);
      return {
        ok: true,
        message: filled ? `"${name}": ${rows.length} missing door sides and containers added.`
          : name ? `Parcel "${name}" made.` : `${made} parcels made in ${where}. All are vacant; what was locked is still locked.`
      };
    } finally {
      try { await holdstones.reload(); } finally { _busy = false; }
    }
  }

  return { listFor, make };
}

module.exports = { createBuildingParcels };
