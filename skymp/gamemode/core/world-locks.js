/**
 * core/world-locks.js — the locks the plugins put on placed doors and chests
 *
 * A locked reference has an XLOC field: byte 0 is the level, bytes 4-7 the key
 * that opens it. SkyMP takes these locks off in every player's game, so the
 * server is the one that keeps them (lockpicking-service.js) or lets them be
 * broken (door-break-service.js).
 *
 * Locks that only a key opens (level 255) are left open: most of those keys
 * come from quests the server does not run.
 */
'use strict';

/** Lowest level of each tier, Novice to Master. */
const TIER_LEVELS = Object.freeze([0, 25, 50, 75, 100]);

function bytesOf(data) {
  if (!data) return null;
  if (data instanceof Uint8Array || Array.isArray(data)) return data;
  if (typeof data === 'string') { try { return Buffer.from(data, 'base64'); } catch { return null; } }
  if (typeof data === 'object' && Array.isArray(data.data)) return data.data;
  return null;
}

/**
 * What the world's locks keep shut: chests. Its doors are open to everyone: the
 * plugins lock hundreds of them, inside homes, keeps and mines, and most of
 * their keys come from quests the server does not run.
 * WORLD_LOCKS in .env: all = doors too, 0 = nothing.
 */
function lockedTypes(setting = process.env.WORLD_LOCKS) {
  if (setting === '0') return [];
  return setting === 'all' ? ['CONT', 'DOOR'] : ['CONT'];
}

function tierOfLevel(level) {
  if (level > 100) return null;
  return TIER_LEVELS.reduce((tier, from, i) => (level >= from ? i : tier), 0);
}

function lookup(api, id) {
  if (!api || typeof api.lookupEspmRecordById !== 'function') return null;
  try {
    const r = api.lookupEspmRecordById(id >>> 0);
    return r && r.record ? r : null;
  } catch { return null; }
}

/** @returns {{tier: number, keyId: number} | null} the lock of a placed reference; null when anyone can open it. */
function worldLock(api, refId) {
  const r = lookup(api, refId);
  const field = r && Array.isArray(r.record.fields) ? r.record.fields.find((f) => f && f.type === 'XLOC') : null;
  const d = field && bytesOf(field.data);
  const tier = d && d.length ? tierOfLevel(d[0]) : null;
  if (tier === null) return null;
  let keyId = d.length >= 8 ? (d[4] | (d[5] << 8) | (d[6] << 16) | (d[7] << 24)) >>> 0 : 0;
  if (keyId && typeof r.toGlobalRecordId === 'function') keyId = r.toGlobalRecordId(keyId) >>> 0;
  return { tier, keyId };
}

/** 'DOOR', 'CONT' or another base record type of a reference; '' when unknown. */
function baseTypeOf(api, refId) {
  try {
    const desc = api.get(refId, 'baseDesc');
    const r = desc ? lookup(api, api.getIdFromDesc(desc)) : null;
    return r ? String(r.record.type || '') : '';
  } catch { return ''; }
}

module.exports = { TIER_LEVELS, lockedTypes, bytesOf, tierOfLevel, worldLock, baseTypeOf };
