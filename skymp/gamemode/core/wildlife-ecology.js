/**
 * core/wildlife-ecology.js — how hunted each part of the world is
 *
 * The world is cut into zones: 4 x 4 exterior cells of a worldspace, or one
 * interior cell. Each zone keeps a pressure per kind of creature:
 *
 *   prey      deer, elk, goats, hares, foxes, horkers, mammoths, mudcrabs...
 *   predator  wolves, bears, sabre cats, trolls, spiders, slaughterfish...
 *   outlaw    bandits, Forsworn, necromancers (hostile people)
 *   players   hours players spent in the zone (not kills)
 *
 * Every kill by a player adds 1 to that kind's pressure in that zone, and
 * pressure fades by half every `halfLifeHours` of real time. What it does, as a
 * multiplier on the normal respawn time of a creature that dies there:
 *
 *   - Above the kind's `sustainable` pressure, each extra kill adds `perKill`
 *     (prey 0.4 = 40 % longer), up to `maxMult`. Hunt a valley out and the
 *     deer take days to come back.
 *   - Prey hunted out: predators have nothing to eat and leave too (x1.5).
 *   - Predators culled: prey recovers faster (x0.7).
 *   - Busy places (many player hours): wildlife keeps away, up to x2.
 *   - Cleared outlaw camps stay cleared longer by the same rule as hunting.
 *
 * Pure: no game, no database. wildlife-service.js feeds it and stores it.
 */

'use strict';

const CELL = 4096;
const ZONE_CELLS = 4;
const ZONE_SIZE = CELL * ZONE_CELLS;

const KINDS = {
  prey: { sustainable: 4, perKill: 0.4, maxMult: 6, halfLifeHours: 36 },
  predator: { sustainable: 2, perKill: 0.5, maxMult: 6, halfLifeHours: 48 },
  outlaw: { sustainable: 3, perKill: 0.5, maxMult: 5, halfLifeHours: 72 }
};

const PRESENCE = { halfLifeHours: 24, fullAt: 8, maxExtra: 1 };
const PREY_DEPLETED_PREDATOR_MULT = 1.5;
const PREDATORS_CULLED_PREY_MULT = 0.7;
const MIN_MULT = 0.5;

// Race editor ids → kind. Undead, dwarven machines, dragons, atronachs and
// livestock are left out: they are not wildlife.
const LIVESTOCK = /(domestic|cow|chicken|horse|dog|husky|mudcrabpet)/i;
const PREY = /(deer|elk|goat|hare|rabbit|fox|horker|mammoth|mudcrab|skeever|boar|netch|ashhopper|vale|bristleback)/i;
const PREDATOR = /(wolf|bear|sabre|troll|spider|slaughterfish|chaurus|deathhound|werewolf|werebear|spriggan|hagraven|riekling|giant|lurker|frostbite)/i;

/** 'prey' | 'predator' | null from a creature race's editor id. */
function kindOfRace(raceEditorId) {
  const id = String(raceEditorId || '');
  if (!id || LIVESTOCK.test(id)) return null;
  if (PREDATOR.test(id)) return 'predator';
  if (PREY.test(id)) return 'prey';
  return null;
}

/**
 * The zone a point is in.
 * @param {string} where  cellOrWorldDesc
 * @param {number[]} pos
 * @param {boolean} exterior  `where` is a worldspace
 */
function zoneOf(where, pos, exterior) {
  const desc = String(where || '');
  if (!desc) return null;
  if (!exterior) return { key: `cell:${desc}`, world: null, gx: null, gy: null };
  const x = Array.isArray(pos) ? Number(pos[0]) : NaN;
  const y = Array.isArray(pos) ? Number(pos[1]) : NaN;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const gx = Math.floor(x / ZONE_SIZE);
  const gy = Math.floor(y / ZONE_SIZE);
  return { key: `${desc}@${gx},${gy}`, world: desc, gx, gy };
}

function decayed(value, at, now, halfLifeHours) {
  const v = Number(value) || 0;
  if (v <= 0) return 0;
  const hours = Math.max(0, (now - (Number(at) || now)) / 3600000);
  return v * Math.pow(0.5, hours / halfLifeHours);
}

function halfLife(kind) {
  return kind === 'players' ? PRESENCE.halfLifeHours : KINDS[kind].halfLifeHours;
}

/** A store: zone key → { key, world, gx, gy, label, pos, kinds: { kind: { value, at } } }. */
function createState() {
  return new Map();
}

function zoneEntry(state, zone, extra = {}) {
  let z = state.get(zone.key);
  if (!z) {
    z = { key: zone.key, world: zone.world, gx: zone.gx, gy: zone.gy, label: null, pos: null, kinds: {} };
    state.set(zone.key, z);
  }
  if (extra.label) z.label = String(extra.label).slice(0, 96);
  if (Array.isArray(extra.pos)) z.pos = extra.pos.map((v) => Math.round(Number(v) || 0));
  return z;
}

/** Current (faded) value of one kind in a zone. */
function pressure(state, key, kind, now) {
  const z = state.get(key);
  const k = z && z.kinds[kind];
  return k ? decayed(k.value, k.at, now, halfLife(kind)) : 0;
}

function add(state, zone, kind, amount, now, extra) {
  if (!zone || !(kind in KINDS || kind === 'players')) return 0;
  const z = zoneEntry(state, zone, extra);
  const value = pressure(state, zone.key, kind, now) + amount;
  z.kinds[kind] = { value, at: now };
  return value;
}

/** A player killed a creature of `kind` in `zone`. @returns new pressure */
function recordKill(state, zone, kind, now = Date.now(), extra = {}) {
  return add(state, zone, kind, 1, now, extra);
}

/** Players spent `hours` in `zone`. */
function recordPresence(state, zone, hours, now = Date.now()) {
  return add(state, zone, 'players', Math.max(0, Number(hours) || 0), now);
}

function overSustainable(state, key, kind, now) {
  return Math.max(0, pressure(state, key, kind, now) - KINDS[kind].sustainable);
}

/** Respawn-time multiplier for a creature of `kind` that died in zone `key`. */
function respawnMultiplier(state, key, kind, now = Date.now()) {
  if (!KINDS[kind]) return 1;
  const k = KINDS[kind];
  let mult = Math.min(k.maxMult, 1 + overSustainable(state, key, kind, now) * k.perKill);
  if (kind === 'predator' && overSustainable(state, key, 'prey', now) >= KINDS.prey.sustainable) {
    mult *= PREY_DEPLETED_PREDATOR_MULT;
  }
  if (kind === 'prey' && overSustainable(state, key, 'predator', now) >= KINDS.predator.sustainable) {
    mult *= PREDATORS_CULLED_PREY_MULT;
  }
  if (kind !== 'outlaw') {
    const busy = Math.min(1, pressure(state, key, 'players', now) / PRESENCE.fullAt);
    mult *= 1 + busy * PRESENCE.maxExtra;
  }
  return Math.max(MIN_MULT, Math.round(mult * 100) / 100);
}

/** How a kind is doing in a zone, in words. */
function statusOf(state, key, kind, now) {
  const p = pressure(state, key, kind, now);
  const s = KINDS[kind].sustainable;
  if (p >= s * 2) return 'hunted out';
  if (p > s) return 'over-hunted';
  if (p >= s / 2) return 'hunted';
  return 'thriving';
}

/** Every zone with anything left in it, hottest first. Drops zones that faded out. */
function snapshot(state, now = Date.now()) {
  const zones = [];
  for (const [key, z] of state) {
    const kinds = {};
    let live = false;
    for (const kind of [...Object.keys(KINDS), 'players']) {
      const p = pressure(state, key, kind, now);
      if (p >= 0.05) live = true;
      kinds[kind] = Math.round(p * 100) / 100;
    }
    if (!live) { state.delete(key); continue; }
    const heat = Math.max(
      ...Object.keys(KINDS).map((kind) => kinds[kind] / KINDS[kind].sustainable)
    );
    zones.push({
      key, world: z.world, gx: z.gx, gy: z.gy, label: z.label, pos: z.pos, kinds,
      heat: Math.round(heat * 100) / 100,
      status: Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, statusOf(state, key, kind, now)])),
      respawn: Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, respawnMultiplier(state, key, kind, now)]))
    });
  }
  return zones.sort((a, b) => b.heat - a.heat);
}

/** Rows to store: one per zone and kind with a value worth keeping. */
function toRows(state, now = Date.now()) {
  const rows = [];
  for (const [key, z] of state) {
    for (const kind of Object.keys(z.kinds)) {
      const value = pressure(state, key, kind, now);
      if (value < 0.05) continue;
      rows.push({ zone_key: key, kind, value: Math.round(value * 1000) / 1000, at: now, world: z.world, gx: z.gx, gy: z.gy, label: z.label, pos: z.pos ? z.pos.join(',') : null });
    }
  }
  return rows;
}

function fromRows(rows) {
  const state = createState();
  for (const r of rows || []) {
    const kind = String(r.kind);
    if (!(kind in KINDS) && kind !== 'players') continue;
    const zone = { key: String(r.zone_key), world: r.world ?? null, gx: r.gx ?? null, gy: r.gy ?? null };
    const z = zoneEntry(state, zone, { label: r.label, pos: r.pos ? String(r.pos).split(',').map(Number) : null });
    z.kinds[kind] = { value: Number(r.value) || 0, at: Number(r.at) || Date.now() };
  }
  return state;
}

module.exports = {
  KINDS,
  PRESENCE,
  ZONE_SIZE,
  kindOfRace,
  zoneOf,
  createState,
  recordKill,
  recordPresence,
  pressure,
  respawnMultiplier,
  statusOf,
  snapshot,
  toRows,
  fromRows
};
