#!/usr/bin/env node
/**
 * Adds the Hall of Order to Oathbound_Core.esp: the interior cell where new
 * characters are made and learn the server, dedicated to Jyggalag.
 *
 * A silver crystal platform from the Azura's Star pieces, floating in a grey
 * fog, walled by crystal pillars, with Jyggalag's statue (a Sovngarde watcher)
 * at the north end, his altar, eleven portals (one per place) and six stations. Players start at
 * the south end. Only Skyrim.esm forms are used.
 *
 * New records: the CELL (OBTutorialHall), its references, and activators
 * (OBTutPortal<Place>, OBTutAltar, OBTutStation*). Every record this script makes has
 * an editor id starting with OBTut (the cell OBTutorialHall), so --replace can
 * find and rebuild them with the same form ids. Without --replace it stops if
 * the cell is already there, so a hall edited in the Creation Kit is never
 * overwritten.
 *
 * Writes the plugin to skymp/data, skymp/client-mods and the Creation Kit Data
 * folder (its old copy kept there as .bak-tutorial-<stamp>), and the reference ids the
 * server needs to skymp/gamemode/data/tutorial-hall.json.
 *
 * Usage: node tools/tutorial/build-tutorial-hall.js [--replace | --portals] [--dry-run]
 *   --portals changes only the portals' model, place and size in the hall that
 *   is there. Everything else, Creation Kit edits included, stays as it is.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const REPO = path.resolve(__dirname, '..', '..');
const PLUGIN = 'Oathbound_Core.esp';
const SOURCE = path.join(REPO, 'skymp', 'data', PLUGIN);
const CK_DATA = process.env.CK_DATA || 'E:\\SkyrimRP\\Oathbound RP\\Data';
const OUTPUTS = [
  path.join(REPO, 'skymp', 'data', PLUGIN),
  path.join(REPO, 'skymp', 'client-mods', PLUGIN),
  path.join(CK_DATA, PLUGIN)
];
const HALL_JSON = path.join(REPO, 'skymp', 'gamemode', 'data', 'tutorial-hall.json');

const CELL_EDID = 'OBTutorialHall';
const CELL_NAME = 'Hall of Order';
const PREFIX = 'OBTut';
const FORM_VERSION = 44;
const COMPRESSED = 0x40000;
const PERSISTENT = 0x400;

// Skyrim.esm forms (always master 0).
const SKY = {
  floorHex: 0x56885,      // AzuraLargeFloorHex01, a pillar, top 1033 above its origin
  floorHex2: 0x56886,     // AzuraLargeFloorHex02
  floorHex4: 0x56882,     // AzuraLargeFloorHex04
  floorHex5: 0x56883,     // AzuraLargeFloorHex05
  largeCrystal: [0x55f75, 0x55f76, 0x55f77, 0x55f78, 0x55f79], // AzuraLargeCrystal03..07
  epicCrystal: [0x5689d, 0x5689e, 0x56898, 0x56899, 0x5689a, 0x5689b, 0x5689c], // AzuraEpicCrystal01..07
  cluster: [0x55f7a, 0x55f7b, 0x55f7c, 0x55f7d, 0x55f7e, 0x55f7f], // AzurasCrystalCluster01..06
  smallCrystal: 0x55f80,  // AzuraSmallCrystal01
  statue: 0x9a787,        // SovngardeStatue01, faces -Y at rotation 0
  lightWhite: 0xe2174,    // AzuraPureWhite01
  lightBlue: 0xe2172,     // AzuraBlue01
  glow: 0x2eb0e,          // FXGlowFillRoundMid
  mist: 0x7776f,          // FXMistLow01Long
  collision: 0x21,        // CollisionMarker
  coc: 0x32               // COCMarkerHeading
};
const HEX_TOP = 1033;
const MODELS = {
  // Loops for as long as it is there. Magic\SummonTargetFX.nif plays once and is gone after 3.5 s.
  portal: 'DLC01\\Effects\\FXDLC1SCTransportal.nif',
  altar: 'Dungeons\\AzurasStar\\AzuraLargeFloorHex05.nif',
  station: 'Dungeons\\AzurasStar\\AzuraLargeCrystal05.nif'
};
const BOUNDS = {
  portal: [-173, -165, -164, 173, 165, 768],
  altar: [-78, -72, -8, 78, 72, 1032],
  station: [-122, -130, 0, 122, 130, 324]
};

/** Stations: activator editor id, name on the crosshair, topic key for the server. */
const STATIONS = [
  { key: 'skills', name: 'Skills and Tiers', x: -650, y: -950 },
  { key: 'crafting', name: 'Crafting and Gear', x: 650, y: -950 },
  { key: 'looting', name: 'Looting and Theft', x: -650, y: -150 },
  { key: 'holds', name: 'Holds and Parcels', x: 650, y: -150 },
  { key: 'roleplay', name: 'Roleplay', x: -650, y: 650 },
  { key: 'voice', name: 'Voice and Keys', x: 650, y: 650 }
];

const SPAWN = { pos: [0, -1750, 40], angleZ: 0 };
/**
 * One portal per place, west to east on an arc around Jyggalag's dais. The
 * server opens each one only while its place is open (hold-repair closed flag).
 */
const PORTALS = [
  { hold: 'markarth', name: 'Markarth' },
  { hold: 'solitude', name: 'Solitude' },
  { hold: 'morthal', name: 'Morthal' },
  { hold: 'falkreath', name: 'Falkreath' },
  { hold: 'bruma', name: 'Bruma' },
  { hold: 'whiterun', name: 'Whiterun' },
  { hold: 'dawnstar', name: 'Dawnstar' },
  { hold: 'winterhold', name: 'Winterhold' },
  { hold: 'windhelm', name: 'Windhelm' },
  { hold: 'riften', name: 'Riften' },
  { hold: 'raven_rock', name: 'Raven Rock' }
];
const PORTAL_RING = 950;
const PORTAL_Z = 14;
const PORTAL_SCALE = 0.7;
/** The portal model's origin is this far above its foot (before scaling). */
const PORTAL_FOOT = 140;
const keyOf = (hold) => hold.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join('');

/** Where each portal stands: angles 190 to -10 degrees round the dais, facing out. */
function portalSpots() {
  return PORTALS.map((p, k) => {
    const a = rad(190 - k * (200 / (PORTALS.length - 1)));
    const o = [Math.cos(a), Math.sin(a)];
    const center = [DAIS.x + PORTAL_RING * o[0], DAIS.y + PORTAL_RING * o[1]];
    return { ...p, key: keyOf(p.hold), center, pos: [center[0], center[1], PORTAL_Z + PORTAL_FOOT * PORTAL_SCALE], rotZ: Math.atan2(o[0], o[1]) };
  });
}
const DAIS = { x: 0, y: 1600 };
const ALTAR = { x: 0, y: 820, top: 95 };
/** Half width of the walled floor (the honeycomb is sure to reach it). */
const WALL = 1150;

// ── bytes ───────────────────────────────────────────────────────────────────

const zstring = (s) => Buffer.concat([Buffer.from(s, 'latin1'), Buffer.from([0])]);
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };
const f32s = (...vals) => { const b = Buffer.alloc(vals.length * 4); vals.forEach((v, i) => b.writeFloatLE(v, i * 4)); return b; };
const i16s = (vals) => { const b = Buffer.alloc(vals.length * 2); vals.forEach((v, i) => b.writeInt16LE(Math.round(v), i * 2)); return b; };
function field(type, data) {
  const head = Buffer.alloc(6);
  head.write(type, 0, 'latin1');
  head.writeUInt16LE(data.length, 4);
  return Buffer.concat([head, data]);
}
function record(type, formId, fields, flags = 0) {
  const data = Buffer.concat(fields);
  const head = Buffer.alloc(24);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  head.writeUInt32LE(flags >>> 0, 8);
  head.writeUInt32LE(formId >>> 0, 12);
  head.writeUInt16LE(FORM_VERSION, 20);
  return Buffer.concat([head, data]);
}

// ── plugin tree ─────────────────────────────────────────────────────────────
// Groups are rebuilt on write (sizes recomputed); records keep their bytes.

function parse(buf, start, end) {
  const out = [];
  let p = start;
  while (p + 24 <= end) {
    const type = buf.toString('latin1', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    if (type === 'GRUP') {
      out.push({ grup: true, head: Buffer.from(buf.subarray(p, p + 24)), kids: parse(buf, p + 24, p + size) });
      p += size;
    } else {
      out.push({ grup: false, type, id: buf.readUInt32LE(p + 12), flags: buf.readUInt32LE(p + 8), raw: buf.subarray(p, p + 24 + size) });
      p += 24 + size;
    }
  }
  return out;
}
function serialize(nodes) {
  return Buffer.concat(nodes.map((n) => {
    if (!n.grup) return n.raw;
    const kids = serialize(n.kids);
    const head = Buffer.from(n.head);
    head.writeUInt32LE(24 + kids.length, 4);
    return Buffer.concat([head, kids]);
  }));
}
const groupType = (g) => g.head.readInt32LE(12);
const groupLabel = (g) => g.head.readUInt32LE(8);
const groupTag = (g) => g.head.toString('latin1', 8, 12);
function makeGroup(label, type, kids) {
  const head = Buffer.alloc(24);
  head.write('GRUP', 0, 'latin1');
  if (typeof label === 'string') head.write(label, 8, 'latin1'); else head.writeUInt32LE(label >>> 0, 8);
  head.writeInt32LE(type, 12);
  return { grup: true, head, kids };
}
function bodyOf(r) {
  const raw = r.raw.subarray(24);
  return (r.flags & COMPRESSED) ? zlib.inflateSync(raw.subarray(4)) : raw;
}
function editorIdOf(r) {
  const d = bodyOf(r);
  if (d.toString('latin1', 0, 4) !== 'EDID') return '';
  const len = d.readUInt16LE(4);
  return d.toString('latin1', 6, 6 + len).replace(/\0.*$/, '');
}
function countRecords(nodes) {
  return nodes.reduce((n, x) => n + (x.grup ? 1 + countRecords(x.kids) : 1), 0);
}

// ── layout ──────────────────────────────────────────────────────────────────

/** Deterministic 0..1 noise so a rebuild places everything the same way. */
function noise(i) {
  const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}
const rad = (deg) => deg * Math.PI / 180;

function layout() {
  const refs = [];
  const add = (key, base, pos, opts = {}) => refs.push({ key, base, pos, rot: opts.rot || [0, 0, 0], scale: opts.scale, persistent: !!opts.persistent, radius: opts.radius, prim: opts.prim });

  // Floor: a honeycomb of hex pillars, 360 x 420 apart (covers every point
  // with a hex whatever way the pieces face). Tops 0, 3 or 6 so overlapping
  // tops never flicker.
  const nave = (x, y) => Math.abs(x) <= 1100 && y >= -2350 && y <= DAIS.y;
  const apse = (x, y) => Math.hypot(x - DAIS.x, y - DAIS.y) <= 1350;
  let n = 0;
  for (let i = -4; i <= 4; i++) {
    for (let j = -6; j <= 8; j++) {
      const x = i * 360;
      const y = j * 420 + (Math.abs(i) % 2 ? 210 : 0);
      if (!nave(x, y) && !apse(x, y)) continue;
      const top = ((i * 7 + j * 13) % 3 + 3) % 3 * 3;
      add(`Floor${String(++n).padStart(3, '0')}`, SKY.floorHex, [x, y, top - HEX_TOP], { rot: [0, 0, (i + j) % 2 ? Math.PI : 0] });
    }
  }

  // Jyggalag's dais and statue.
  add('Dais1', SKY.floorHex, [DAIS.x, DAIS.y, 24 - HEX_TOP]);
  add('Dais2', SKY.floorHex2, [DAIS.x, DAIS.y + 60, 52 - HEX_TOP]);
  add('Statue', SKY.statue, [DAIS.x, DAIS.y + 80, 160], { scale: 0.5 });

  // Walls: invisible boxes just inside where the floor is sure to reach.
  const wall = (key, ax, ay, bx, by) => {
    const len = Math.hypot(bx - ax, by - ay);
    const phi = Math.atan2(by - ay, bx - ax);
    add(key, SKY.collision, [(ax + bx) / 2, (ay + by) / 2, 400], { rot: [0, 0, -phi], prim: [len / 2 + 20, 24, 400] });
  };
  wall('WallSouth', -WALL, -2150, WALL, -2150);
  wall('WallWest', -WALL, -2150, -WALL, DAIS.y);
  wall('WallEast', WALL, -2150, WALL, DAIS.y);
  const R = WALL;
  for (let k = 0; k < 12; k++) {
    const a = rad(k * 15), b = rad((k + 1) * 15);
    wall(`WallApse${k + 1}`, DAIS.x + R * Math.cos(a), DAIS.y + R * Math.sin(a), DAIS.x + R * Math.cos(b), DAIS.y + R * Math.sin(b));
  }

  // Crystal pillars along the walls.
  const pillars = [];
  for (const y of [-2150, -1550, -950, -350, 250, 850, 1450]) { pillars.push([-WALL - 40, y]); pillars.push([WALL + 40, y]); }
  for (const x of [-700, 0, 700]) pillars.push([x, -2190]);
  for (let k = 1; k < 6; k++) pillars.push([DAIS.x + (WALL + 40) * Math.cos(rad(k * 30)), DAIS.y + (WALL + 40) * Math.sin(rad(k * 30))]);
  pillars.forEach(([x, y], k) => {
    const base = SKY.largeCrystal[Math.floor(noise(k) * SKY.largeCrystal.length)];
    add(`Pillar${String(k + 1).padStart(2, '0')}`, base, [x, y, -40], { rot: [0, 0, noise(k + 50) * Math.PI * 2], scale: 0.8 + noise(k + 100) * 0.5 });
    add(`PillarRoot${String(k + 1).padStart(2, '0')}`, SKY.cluster[k % SKY.cluster.length], [x, y, -20], { rot: [0, 0, noise(k + 150) * Math.PI * 2], scale: 0.7 });
  });

  // Far off in the fog: great crystals and floating pillars.
  for (let k = 0; k < 14; k++) {
    const a = rad(k * (360 / 14) + noise(k + 200) * 12);
    const d = 3600 + noise(k + 250) * 2200;
    add(`Far${String(k + 1).padStart(2, '0')}`, SKY.epicCrystal[k % SKY.epicCrystal.length], [d * Math.cos(a), DAIS.y / 3 + d * Math.sin(a), -1600 - noise(k + 300) * 800], { rot: [0, 0, noise(k + 350) * Math.PI * 2], scale: 1 + noise(k + 400) * 0.6 });
  }
  for (let k = 0; k < 10; k++) {
    const a = rad(k * 36 + 18);
    const d = 2400 + noise(k + 450) * 1600;
    add(`Island${String(k + 1).padStart(2, '0')}`, SKY.floorHex2, [d * Math.cos(a), DAIS.y / 3 + d * Math.sin(a), -HEX_TOP - 400 + noise(k + 500) * 900], { rot: [0, 0, noise(k + 550) * Math.PI] });
  }

  // Altar and its crystal; a plinth and a glow under every portal.
  add('AltarCrystal', SKY.smallCrystal, [ALTAR.x, ALTAR.y, ALTAR.top - 4], { rot: [0, 0, 0.4] });
  for (const p of portalSpots()) {
    add(`PortalPlinth${p.key}`, SKY.floorHex4, [p.center[0], p.center[1], PORTAL_Z - HEX_TOP + 1], { rot: [0, 0, p.rotZ] });
    add(`PortalGlow${p.key}`, SKY.glow, [p.center[0], p.center[1], 180], { scale: 0.3 });
  }

  // Station glows.
  STATIONS.forEach((s, k) => add(`Glow${k + 1}`, SKY.glow, [s.x, s.y, 160], { scale: 0.45 }));

  // Low mist over the floor.
  [[-700, -1300], [700, -1300], [-700, 300], [700, 300], [0, 1500]].forEach(([x, y], k) => add(`Mist${k + 1}`, SKY.mist, [x, y, 30], { rot: [0, 0, k * 1.1] }));

  // Lights: four white over the nave, one on the statue, blue over the portals.
  [[-550, -1400], [550, -1400], [-550, 200], [550, 200]].forEach(([x, y], k) => add(`Light${k + 1}`, SKY.lightWhite, [x, y, 420], { radius: 1500 }));
  add('LightStatue', SKY.lightWhite, [DAIS.x, DAIS.y - 300, 900], { radius: 1800 });
  add('LightPortals', SKY.lightBlue, [DAIS.x, DAIS.y, 600], { radius: 1500 });

  add('Spawn', SKY.coc, SPAWN.pos, { rot: [0, 0, rad(SPAWN.angleZ)] });
  return refs;
}

// ── build ───────────────────────────────────────────────────────────────────

function build({ replace = false } = {}) {
  const buf = fs.readFileSync(SOURCE);
  if (buf.toString('latin1', 0, 4) !== 'TES4') throw new Error(`${SOURCE} is not a plugin`);
  const tes4 = { raw: buf.subarray(0, 24 + buf.readUInt32LE(4)) };
  const top = parse(buf, tes4.raw.length, buf.length);
  const before = countRecords(top);

  // Masters and the plugin's own index.
  const masters = [];
  const h = tes4.raw;
  for (let p = 24; p < h.length;) {
    const t = h.toString('latin1', p, p + 4);
    const len = h.readUInt16LE(p + 4);
    if (t === 'MAST') masters.push(h.toString('latin1', p + 6, p + 6 + len - 1));
    p += 6 + len;
  }
  if (!masters.length || masters[0].toLowerCase() !== 'skyrim.esm') throw new Error('Skyrim.esm is not the first master');
  const self = masters.length;
  const hedrAt = h.indexOf('HEDR', 24, 'latin1');
  let nextObject = h.readUInt32LE(hedrAt + 14);

  // Records from an earlier run: their form ids are kept by editor id.
  const previous = new Map();
  const sweep = (nodes) => nodes.filter((n) => {
    if (n.grup) {
      const had = n.kids.length;
      n.kids = sweep(n.kids);
      // Only groups this sweep emptied go; empty groups the plugin already had stay.
      return n.kids.length > 0 || had === 0 || groupType(n) === 0;
    }
    const edid = editorIdOf(n);
    if (edid === CELL_EDID || edid.startsWith(PREFIX)) { previous.set(edid, n.id); return false; }
    return true;
  });
  const hasHall = (nodes) => nodes.some((n) => n.grup ? hasHall(n.kids) : editorIdOf(n) === CELL_EDID);
  if (hasHall(top)) {
    if (!replace) throw new Error(`${CELL_EDID} is already in ${PLUGIN}. Run with --replace to rebuild it (Creation Kit edits to the hall are lost).`);
  }
  // The cell's children group goes too (its label is the cell id).
  let oldCell = null;
  const findCell = (nodes) => { for (const n of nodes) { if (n.grup) findCell(n.kids); else if (editorIdOf(n) === CELL_EDID) oldCell = n.id; } };
  findCell(top);
  const dropChildren = (nodes) => nodes.filter((n) => {
    if (!n.grup) return true;
    if (oldCell !== null && groupType(n) === 6 && groupLabel(n) === oldCell) return false;
    n.kids = dropChildren(n.kids);
    return true;
  });
  let tree = replace ? dropChildren(sweep(top)) : top;

  const idFor = (edid) => {
    if (previous.has(edid)) return previous.get(edid);
    const id = ((self << 24) | nextObject) >>> 0;
    nextObject += 1;
    return id;
  };
  const sky = (id) => id >>> 0;

  // Activators.
  const acti = [];
  const actiIds = {};
  const makeActi = (edid, name, model, bounds, verb) => {
    const id = idFor(edid);
    actiIds[edid] = id;
    const fields = [
      field('EDID', zstring(edid)),
      field('OBND', i16s(bounds)),
      field('FULL', zstring(name)),
      field('MODL', zstring(model))
    ];
    if (verb) fields.push(field('RNAM', zstring(verb)));
    acti.push(record('ACTI', id, fields));
    return id;
  };
  const spots = portalSpots();
  const portalBases = spots.map((p) => makeActi(`${PREFIX}Portal${p.key}`, `Portal to ${p.name}`, MODELS.portal, BOUNDS.portal, 'Travel'));
  const altarBase = makeActi(`${PREFIX}Altar`, 'Altar of Jyggalag', MODELS.altar, BOUNDS.altar, 'Read');
  const stationBases = STATIONS.map((s) => makeActi(`${PREFIX}Station${s.key[0].toUpperCase()}${s.key.slice(1)}`, s.name, MODELS.station, BOUNDS.station, 'Read'));

  // References.
  const refs = layout();
  spots.forEach((p, k) => refs.push({ key: `Portal${p.key}`, base: portalBases[k], pos: p.pos, rot: [0, 0, p.rotZ], scale: PORTAL_SCALE, persistent: true }));
  refs.push({ key: 'Altar', base: altarBase, pos: [ALTAR.x, ALTAR.y, ALTAR.top - HEX_TOP], rot: [0, 0, 0], persistent: true });
  STATIONS.forEach((s, k) => refs.push({ key: `Station${k + 1}`, base: stationBases[k], pos: [s.x, s.y, -10], rot: [0, 0, s.x < 0 ? rad(90) : rad(-90)], scale: 0.55, persistent: true }));

  const placed = refs.map((r) => {
    const edid = `${PREFIX}Ref${r.key}`;
    const id = idFor(edid);
    const fields = [field('EDID', zstring(edid)), field('NAME', u32(r.base))];
    if (r.prim) fields.push(field('XPRM', Buffer.concat([f32s(...r.prim, 0.8, 0.8, 1, 0.15), u32(1)])));
    if (r.radius) fields.push(field('XRDS', f32s(r.radius)));
    if (r.scale && r.scale !== 1) fields.push(field('XSCL', f32s(r.scale)));
    fields.push(field('DATA', f32s(...r.pos, ...r.rot)));
    return { ...r, id, edid, rec: record('REFR', id, fields, r.persistent ? PERSISTENT : 0) };
  });

  // The cell.
  const cellId = idFor(CELL_EDID);
  const xcll = Buffer.alloc(92);
  const rgb = (o, r, g, b) => { xcll[o] = r; xcll[o + 1] = g; xcll[o + 2] = b; };
  rgb(0, 72, 76, 86);            // ambient
  rgb(4, 196, 200, 214);         // directional
  rgb(8, 150, 155, 168);         // fog near colour
  xcll.writeFloatLE(1400, 12);   // fog near
  xcll.writeFloatLE(9000, 16);   // fog far
  xcll.writeInt32LE(45, 20);     // directional rotation xy
  xcll.writeInt32LE(60, 24);     // directional rotation z
  xcll.writeFloatLE(1, 28);      // directional fade
  xcll.writeFloatLE(0, 32);      // fog clip distance
  xcll.writeFloatLE(1, 36);      // fog power
  for (let k = 0; k < 6; k++) rgb(40 + k * 4, 64, 68, 78); // directional ambient, six sides
  rgb(64, 0, 0, 0);              // specular
  xcll.writeFloatLE(1, 68);      // fresnel power
  rgb(72, 176, 182, 194);        // fog far colour
  xcll.writeFloatLE(0.9, 76);    // fog max
  xcll.writeFloatLE(15000, 80);  // light fade begin
  xcll.writeFloatLE(16000, 84);  // light fade end
  xcll.writeUInt32LE(0, 88);     // inherit nothing from a template
  const cellRec = record('CELL', cellId, [
    field('EDID', zstring(CELL_EDID)),
    field('FULL', zstring(CELL_NAME)),
    field('DATA', Buffer.from([0x01, 0x00])), // interior
    field('XCLL', xcll)
  ]);
  const persistent = placed.filter((r) => r.persistent).map((r) => ({ grup: false, raw: r.rec }));
  const temporary = placed.filter((r) => !r.persistent).map((r) => ({ grup: false, raw: r.rec }));
  const children = makeGroup(cellId, 6, [makeGroup(cellId, 8, persistent), makeGroup(cellId, 9, temporary)]);

  // Interior cells: CELL > block (last digit of the object id) > sub-block
  // (the digit before it) > cell, children.
  let cellTop = tree.find((n) => n.grup && groupType(n) === 0 && groupTag(n) === 'CELL');
  if (!cellTop) { cellTop = makeGroup('CELL', 0, []); tree.push(cellTop); }
  const local = cellId & 0xffffff;
  const blockNo = local % 10;
  const subNo = Math.floor(local / 10) % 10;
  let block = cellTop.kids.find((n) => n.grup && groupType(n) === 2 && groupLabel(n) === blockNo);
  if (!block) { block = makeGroup(blockNo, 2, []); cellTop.kids.push(block); }
  let sub = block.kids.find((n) => n.grup && groupType(n) === 3 && groupLabel(n) === subNo);
  if (!sub) { sub = makeGroup(subNo, 3, []); block.kids.push(sub); }
  sub.kids.push({ grup: false, raw: cellRec }, children);

  let actiTop = tree.find((n) => n.grup && groupType(n) === 0 && groupTag(n) === 'ACTI');
  if (!actiTop) throw new Error('no ACTI group in the plugin');
  actiTop.kids.push(...acti.map((raw) => ({ grup: false, raw })));

  // Header: record count and next object id.
  const header = Buffer.from(tes4.raw);
  const count = header.readUInt32LE(hedrAt + 10) + countRecords(tree) - before;
  header.writeUInt32LE(count >>> 0, hedrAt + 10);
  header.writeUInt32LE(nextObject, hedrAt + 14);

  const out = Buffer.concat([header, serialize(tree)]);
  const desc = (id) => `${(id & 0xffffff).toString(16)}:${PLUGIN}`;
  const at = (key) => placed.find((r) => r.key === key);
  const hall = {
    '//': [
      'Built by tools/tutorial/build-tutorial-hall.js with the Hall of Order in Oathbound_Core.esp.',
      'Do not edit by hand: rebuild with that script.'
    ],
    cell: desc(cellId),
    spawn: { pos: SPAWN.pos, angleZ: SPAWN.angleZ },
    portals: spots.map((p, k) => ({ hold: p.hold, name: p.name, ref: desc(at(`Portal${p.key}`).id), base: desc(portalBases[k]), center: [Math.round(p.center[0]), Math.round(p.center[1]), PORTAL_Z], radius: 110 })),
    altar: { ref: desc(at('Altar').id), base: desc(altarBase) },
    stations: STATIONS.map((s, k) => ({ key: s.key, name: s.name, ref: desc(at(`Station${k + 1}`).id), base: desc(stationBases[k]) })),
    fallBelow: -600
  };
  return { out, hall, stats: { cell: desc(cellId), refs: placed.length, activators: acti.length, replaced: previous.size, count, nextObject: nextObject.toString(16) } };
}

/** The record with the given fields replaced (null data removes one); a field it lacks goes before DATA. */
function withFields(node, changes) {
  const body = bodyOf(node);
  const parts = [];
  const left = new Map(Object.entries(changes));
  for (let p = 0; p + 6 <= body.length;) {
    const type = body.toString('latin1', p, p + 4);
    const len = body.readUInt16LE(p + 4);
    if (type === 'XXXX') throw new Error('oversized field in ' + node.id.toString(16));
    if (type === 'DATA') {
      for (const [k, v] of left) if (k !== 'DATA' && v) { parts.push(field(k, v)); left.delete(k); }
    }
    if (left.has(type)) {
      const v = left.get(type);
      left.delete(type);
      if (v) parts.push(field(type, v));
    } else parts.push(body.subarray(p, p + 6 + len));
    p += 6 + len;
  }
  const data = Buffer.concat(parts);
  const head = Buffer.from(node.raw.subarray(0, 24));
  head.writeUInt32LE(data.length, 4);
  head.writeUInt32LE((node.flags & ~COMPRESSED) >>> 0, 8);
  return Buffer.concat([head, data]);
}

/** The plugin with only its portals' model, place and size brought up to date. */
function updatePortals(buf = fs.readFileSync(SOURCE)) {
  const start = 24 + buf.readUInt32LE(4);
  const top = parse(buf, start, buf.length);
  const hall = JSON.parse(fs.readFileSync(HALL_JSON, 'utf8'));
  const local = (desc) => parseInt(desc, 16) & 0xffffff;
  const own = [...buf.toString('latin1', 24, start).matchAll(/MAST/g)].length;
  const bases = new Set(hall.portals.map((p) => local(p.base)));
  const refs = new Map(hall.portals.map((p) => [local(p.ref), portalSpots().find((s) => s.hold === p.hold)]));
  let count = 0;
  const visit = (nodes) => nodes.forEach((n) => {
    if (n.grup) { visit(n.kids); return; }
    if ((n.id >>> 24) !== own) return;
    const id = n.id & 0xffffff;
    if (n.type === 'ACTI' && bases.has(id)) {
      n.raw = withFields(n, { OBND: i16s(BOUNDS.portal), MODL: zstring(MODELS.portal), MODT: null });
      count += 1;
    } else if (n.type === 'REFR' && refs.has(id)) {
      const s = refs.get(id);
      n.raw = withFields(n, { XSCL: f32s(PORTAL_SCALE), DATA: f32s(...s.pos, 0, 0, s.rotZ) });
      count += 1;
    }
  });
  visit(top);
  if (count !== bases.size + refs.size) throw new Error(`expected ${bases.size + refs.size} portal records, found ${count}`);
  return Buffer.concat([buf.subarray(0, start), serialize(top)]);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

module.exports = { build, updatePortals, parse, bodyOf, layout, portalSpots, STATIONS, PORTALS, CELL_EDID };

if (require.main === module) {
  const replace = process.argv.includes('--replace');
  const dry = process.argv.includes('--dry-run');
  const portalsOnly = process.argv.includes('--portals');
  const { out, hall, stats } = portalsOnly ? { out: updatePortals(), stats: { portals: PORTALS.length } } : build({ replace });
  console.log(JSON.stringify(stats));
  if (dry) process.exit(0);
  const when = stamp();
  for (const file of OUTPUTS) {
    if (!fs.existsSync(path.dirname(file))) { console.log(`skipped ${file} (no folder)`); continue; }
    // Only the Creation Kit copy keeps a backup: a stray file in client-mods would be shipped to players.
    if (file.startsWith(CK_DATA) && fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-tutorial-${when}`);
    fs.writeFileSync(file, out);
    console.log(`wrote ${file} (${out.length} bytes)`);
  }
  if (hall) {
    fs.writeFileSync(HALL_JSON, `${JSON.stringify(hall, null, 2)}\n`);
    console.log(`wrote ${HALL_JSON}`);
  }
}
