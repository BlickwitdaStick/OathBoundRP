'use strict';

/**
 * Poison on weapons. The player puts it on in the game's own menus; the
 * client (poisonService.ts) says so when the menu closes. Here the potion is
 * taken and the poison goes on the weapon in the server's inventory. The next
 * hits use it up in the server itself (WeaponPoison.cpp).
 */

const commands = require('./commands');

const MODULE_ID = 'poison';
const EVENT = '_obPoison';
const FLAG_POISON = 0x20000;
/** Two with the Concentrated Poison perk. */
const MAX_DOSES = 2;

let _deps = null;
function deps() {
  return { mp: () => (typeof mp === 'undefined' ? null : mp), commands, logger: console, ...(_deps || {}) };
}

function isPoison(id) {
  let r = null;
  try { r = deps().mp().lookupEspmRecordById(id); } catch { return false; }
  if (!r || !r.record || r.record.type !== 'ALCH') return false;
  const enit = (r.record.fields || []).find((f) => f.type === 'ENIT');
  const data = enit && Buffer.from(enit.data);
  return Boolean(data && data.length >= 8 && data.readUInt32LE(4) & FLAG_POISON);
}
function isWeapon(id) {
  try { return deps().mp().lookupEspmRecordById(id).record.type === 'WEAP'; } catch { return false; }
}

/** One of `entry` less; false when that was the last. */
function takeOne(entries, entry) {
  const at = entries.indexOf(entry);
  if (entry.count > 1) entries[at] = { ...entry, count: entry.count - 1 };
  else entries.splice(at, 1);
}

/** @returns {boolean} whether the poison is on the weapon now */
function onPoisoned(actorId, report) {
  const d = deps();
  const api = d.mp();
  const c = d.commands.getActiveCharacterData(actorId);
  if (!c || !c.characterId || !report || typeof report !== 'object') return false;
  const weaponId = Number(report.weapon) >>> 0;
  const poisonId = Number(report.poison) >>> 0;
  const inv = api.get(actorId, 'inventory');
  if (!inv || !Array.isArray(inv.entries)) return false;

  const entries = [...inv.entries];
  const potion = entries.find((e) => (e.baseId >>> 0) === poisonId && e.count > 0);
  const clean = entries.filter((e) => (e.baseId >>> 0) === weaponId && e.count > 0 && !e.poisonId);
  // The copy it was put on, when there are several.
  const weapon = clean.find((e) => Math.abs((e.health || 0) - (Number(report.health) || 0)) < 0.01) || clean[0];
  const ok = Boolean(potion && weapon && isPoison(poisonId) && isWeapon(weaponId));
  if (ok) {
    takeOne(entries, potion);
    takeOne(entries, weapon);
    const doses = Math.min(MAX_DOSES, Math.max(1, Math.floor(Number(report.doses) || 1)));
    entries.push({ ...weapon, count: 1, poisonId, poisonCount: doses });
  }
  // Refused, the player's game still gets the inventory as it is.
  api.set(actorId, 'inventory', { ...inv, entries });
  return ok;
}

function initialize(overrides) {
  _deps = overrides || null;
  const api = deps().mp();
  if (!api) return;
  api[EVENT] = (actorId, report) => {
    try { onPoisoned(Number(actorId) >>> 0, report); } catch (err) { deps().logger.error('[poison]', err.message); }
  };
}

function shutdown() {
  const api = deps().mp();
  if (api) api[EVENT] = undefined;
  _deps = null;
}

module.exports = { MODULE_ID, EVENT, initialize, shutdown, onPoisoned };
