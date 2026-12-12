'use strict';

/**
 * Staff teleport to named places: /goto whiterun, /sendto 12 bruma,
 * /places fort. The places are every named map marker in the server's
 * masters (data/map-markers.json, built by tools/places/build-map-markers.js):
 * cities, towns, forts, caves and ruins from Skyrim, the DLCs and Beyond
 * Skyrim: Bruma. Permission 'teleport', as for /tp.
 */

const commands = require('./commands');

const PERMISSION = 'teleport';
const LIFT = 50; // stand slightly above the marker so the body does not start in the ground
const MAX_LISTED = 8;

/**
 * Interiors with no map marker. The spot is where the cell's load door puts a
 * player (its XTEL in the plugin).
 */
const INTERIORS = [
  // The Black Door asks its riddle in a dialogue SkyMP does not run.
  { name: 'Dark Brotherhood Sanctuary Interior', world: 'ad5a1:Skyrim.esm', pos: [3203.5, -190.8, -344.0], angleZ: 182 }
];

let _places = null;

function admin() { return require('./admin-service'); }

function normalize(text) {
  return String(text || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function places() {
  if (!_places) {
    const data = require('./data/map-markers.json');
    _places = [...data.markers, ...INTERIORS].map((m) => ({ ...m, key: normalize(m.name) }));
  }
  return _places;
}

/**
 * The place a typed name means: exact name, else the only name starting with
 * it, else the only name containing it.
 * @returns {{place: object} | {matches: object[]}} matches is empty when nothing fits
 */
function findPlace(query, list = places()) {
  const q = normalize(query);
  if (!q) return { matches: [] };
  const exact = list.find((p) => p.key === q);
  if (exact) return { place: exact };
  const starts = list.filter((p) => p.key.startsWith(q));
  if (starts.length === 1) return { place: starts[0] };
  if (starts.length) return { matches: starts };
  const has = list.filter((p) => p.key.includes(q));
  if (has.length === 1) return { place: has[0] };
  return { matches: has };
}

function locationalData(place) {
  return {
    pos: [place.pos[0], place.pos[1], place.pos[2] + LIFT],
    rot: [0, 0, place.angleZ || 0],
    cellOrWorldDesc: place.world
  };
}

function names(list) {
  const shown = list.slice(0, MAX_LISTED).map((p) => p.name).join(', ');
  return list.length > MAX_LISTED ? `${shown} and ${list.length - MAX_LISTED} more` : shown;
}

/** Resolves the place or tells the staff member why not. */
function resolve(actorId, query) {
  const found = findPlace(query);
  if (found.place) return found.place;
  commands.sendNotification(actorId, found.matches.length
    ? `"${query}" could be: ${names(found.matches)}. Type more of the name.`
    : `No place called "${query}". Try /places ${String(query).split(/\s+/)[0]}.`);
  return null;
}

async function send(staffActorId, targetActorId, place) {
  mp.set(targetActorId, 'locationalData', locationalData(place));
  const me = commands.getActiveCharacterData(staffActorId);
  const target = commands.getActiveCharacterData(targetActorId);
  await admin().auditLog(me?.accountId, targetActorId === staffActorId ? null : target?.accountId ?? null, 'staff:gotoPlace',
    `role=${admin().getRole(staffActorId)} target=#${target?.charNumber ?? '?'} place=${place.name}`);
}

function allowed(actorId) {
  if (admin().hasPermission(actorId, PERMISSION)) return true;
  commands.sendNotification(actorId, 'Staff only.');
  return false;
}

function commandDefs() {
  return [
    {
      name: ['/goto'],
      description: '[Staff] Teleport to a city, town or other place on the map',
      usage: '/goto <place>',
      handler: async (actorId, args) => {
        if (!allowed(actorId)) return;
        const place = resolve(actorId, args);
        if (!place) return;
        await send(actorId, actorId, place);
        commands.sendNotification(actorId, `Teleported to ${place.name}.`);
      }
    },
    {
      name: ['/sendto'],
      description: '[Staff] Teleport a player to a place on the map',
      usage: '/sendto <player#> <place>',
      handler: async (actorId, args) => {
        if (!allowed(actorId)) return;
        const [who, ...rest] = String(args || '').trim().split(/\s+/);
        const targetActorId = Number.parseInt(String(who || '').replace(/^0x/i, ''), 16);
        if (!Number.isFinite(targetActorId) || !commands.getActiveCharacterData(targetActorId)) {
          return commands.sendNotification(actorId, 'Usage: /sendto <player#> <place>');
        }
        if (!rest.length) return commands.sendNotification(actorId, 'Usage: /sendto <player#> <place>');
        const place = resolve(actorId, rest.join(' '));
        if (!place) return;
        await send(actorId, targetActorId, place);
        commands.sendNotification(actorId, `Sent #${commands.getActiveCharacterData(targetActorId)?.charNumber ?? '?'} to ${place.name}.`);
        if (targetActorId !== actorId) commands.sendNotification(targetActorId, `A member of staff sent you to ${place.name}.`);
      }
    },
    {
      name: ['/places'],
      description: '[Staff] List the places /goto knows, or search them',
      usage: '/places [search]',
      handler: (actorId, args) => {
        if (!allowed(actorId)) return;
        const q = normalize(args);
        const list = q ? places().filter((p) => p.key.includes(q)) : places();
        if (!list.length) return commands.sendNotification(actorId, `No place matches "${args}".`);
        if (!q) {
          commands.sendNotification(actorId, `${list.length} places. Search with /places <part of a name>, e.g. /places fort.`);
          return;
        }
        for (let i = 0; i < Math.min(list.length, 40); i += 10) {
          commands.sendNotification(actorId, list.slice(i, i + 10).map((p) => p.name).join(', '));
        }
        if (list.length > 40) commands.sendNotification(actorId, `...and ${list.length - 40} more. Narrow the search.`);
      }
    }
  ];
}

module.exports = { PERMISSION, findPlace, locationalData, normalize, commandDefs, _places: places };
