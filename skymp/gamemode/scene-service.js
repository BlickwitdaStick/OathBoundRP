/**
 * scene-service.js — scenes set in the world (F3)
 *
 * A player stands somewhere and sets a scene: a short title and what anyone
 * there would see, hear or smell ("Blood on the snow, leading north"). The
 * title floats over that spot for everyone within MARKER_RANGE; the scenes
 * menu (ui/scenes-panel.js) reads the full text of every scene within
 * READ_RANGE. A scene lasts 1 to MAX_HOURS hours, until its author or staff
 * take it down. Each character has at most MAX_PER_CHARACTER at once.
 *
 * The markers are drawn by the client itself (createText, placed every frame
 * with worldPointToScreenPoint), from the `obScenes` property the server
 * fills with the scenes near each player.
 */

'use strict';

const PROPERTY = 'obScenes';
const TICK_MS = 2000;
const MARKER_RANGE = 2500;
const READ_RANGE = 800;
const MAX_PER_CHARACTER = 3;
const MIN_HOURS = 1;
const MAX_HOURS = 72;
const DEFAULT_HOURS = 24;
const MAX_TITLE = 60;
const MAX_BODY = 1000;
/** Marker height over the spot the author stood on. */
const MARKER_LIFT = 90;

/**
 * Runs on the client every frame. One text per scene in range, moved to the
 * spot's place on screen; hidden behind the camera, off screen, or farther
 * than the range. Texts of scenes no longer sent are destroyed.
 */
const CLIENT_SNIPPET = `
  var sp = ctx.sp;
  ctx.state.obScenes = ctx.state.obScenes || { texts: {}, res: null };
  var st = ctx.state.obScenes;
  if (!st.res) {
    try { st.res = { w: sp.Utility.getINIInt('iSize W:Display') || 1920, h: sp.Utility.getINIInt('iSize H:Display') || 1080 }; } catch (e) { st.res = { w: 1920, h: 1080 }; }
  }
  var list = (ctx.value && ctx.value.scenes) || [];
  var keep = {};
  var pl = sp.Game.getPlayer();
  var px = pl.getPositionX(), py = pl.getPositionY(), pz = pl.getPositionZ();
  for (var i = 0; i < list.length; i++) {
    var s = list[i];
    var key = String(s.id);
    keep[key] = true;
    var dx = s.x - px, dy = s.y - py, dz = s.z - pz;
    var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    var p = null;
    if (dist <= ${MARKER_RANGE}) {
      try { p = sp.worldPointToScreenPoint([s.x, s.y, s.z + ${MARKER_LIFT}])[0]; } catch (e) { p = null; }
    }
    var shown = p && p[2] > 0 && p[2] < 1 && p[0] > 0 && p[0] < 1 && p[1] > 0 && p[1] < 1;
    var t = st.texts[key];
    if (!shown) {
      if (t !== undefined) { try { sp.destroyText(t); } catch (e) {} delete st.texts[key]; }
      continue;
    }
    var x = Math.round(p[0] * st.res.w), y = Math.round((1 - p[1]) * st.res.h);
    var label = '* ' + s.title + ' *';
    if (t === undefined) {
      try {
        t = sp.createText(x, y, label, [0.95, 0.85, 0.55, 0.9]);
        sp.setTextSize(t, dist < 600 ? 0.55 : 0.45);
        st.texts[key] = t;
      } catch (e) {}
    } else {
      try { sp.setTextPos(t, x, y); sp.setTextSize(t, dist < 600 ? 0.55 : 0.45); } catch (e) {}
    }
  }
  for (var k in st.texts) {
    if (!keep[k]) { try { sp.destroyText(st.texts[k]); } catch (e) {} delete st.texts[k]; }
  }
`;

let _deps = null;
let _timer = null;
/** id -> scene row (active ones only) */
const _scenes = new Map();
/** actorId -> JSON last sent */
const _lastSent = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: { query: (...args) => require('./database').query(...args) },
    characterOf: (actorId) => require('./commands').getActiveCharacterData(actorId),
    listActive: () => require('./commands').listActiveActorIds(),
    sendModal: (actorId, type, data) => require('./core/browser-modal').pushModal(actorId, type, data),
    notify: (actorId, text) => require('./commands').sendNotification(actorId, text),
    isStaff: (actorId) => {
      try { return Boolean(require('./admin-service').hasPermission(actorId, 'kick')); } catch { return false; }
    },
    now: () => Date.now(),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

function ok(message, extra = {}) { return { ok: true, message, ...extra }; }
function no(message) { return { ok: false, message }; }

function locOf(actorId) {
  try {
    const loc = deps().mp().get(actorId, 'locationalData');
    return loc && loc.cellOrWorldDesc && Array.isArray(loc.pos) ? loc : null;
  } catch { return null; }
}

function distance(a, b) {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function rowToScene(r) {
  return {
    id: Number(r.id),
    characterId: Number(r.character_id),
    accountId: Number(r.account_id),
    authorName: String(r.author_name || ''),
    cellDesc: String(r.cell_desc),
    pos: [Number(r.pos_x), Number(r.pos_y), Number(r.pos_z)],
    title: String(r.title),
    body: String(r.body),
    createdAt: new Date(r.created_at).getTime() || deps().now(),
    expiresAt: new Date(r.expires_at).getTime()
  };
}

function isLive(scene) {
  return scene.expiresAt > deps().now();
}

/** Scenes in the same cell or worldspace within `range` of a spot, nearest first. */
function scenesNear(loc, range) {
  const out = [];
  for (const s of _scenes.values()) {
    if (!isLive(s) || s.cellDesc !== loc.cellOrWorldDesc) continue;
    const d = distance(s.pos, loc.pos);
    if (d <= range) out.push({ scene: s, distance: d });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

function cleanText(text, max) {
  return String(text || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
}

async function load() {
  const rows = await deps().db.query('SELECT * FROM world_scenes WHERE removed = 0 AND expires_at > NOW()');
  _scenes.clear();
  for (const r of rows || []) {
    const s = rowToScene(r);
    _scenes.set(s.id, s);
  }
  return _scenes.size;
}

/** Sets a scene where the player stands. */
async function createScene(actorId, { title, body, hours } = {}) {
  const d = deps();
  const ch = d.characterOf(actorId);
  if (!ch || !ch.characterId) return no('You are not playing a character.');
  const loc = locOf(actorId);
  if (!loc) return no('Could not find where you stand.');
  const t = cleanText(title, MAX_TITLE);
  const b = cleanText(body, MAX_BODY);
  if (t.length < 3) return no('Give the scene a title (3 to 60 letters).');
  if (b.length < 1) return no('Describe the scene.');
  let h = Math.floor(Number(hours));
  if (!Number.isFinite(h)) h = DEFAULT_HOURS;
  h = Math.max(MIN_HOURS, Math.min(MAX_HOURS, h));
  const mine = [..._scenes.values()].filter((s) => s.characterId === ch.characterId && isLive(s));
  if (mine.length >= MAX_PER_CHARACTER) return no(`You already have ${MAX_PER_CHARACTER} scenes out. Take one down first.`);
  const author = `${ch.firstName || ''} ${ch.lastName || ''}`.trim();
  const expiresAt = new Date(d.now() + h * 3600 * 1000);
  const result = await d.db.query(
    `INSERT INTO world_scenes (character_id, account_id, author_name, cell_desc, pos_x, pos_y, pos_z, title, body, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [ch.characterId, ch.accountId || 0, author, loc.cellOrWorldDesc, loc.pos[0], loc.pos[1], loc.pos[2], t, b, expiresAt]
  );
  const id = Number(result && result.insertId);
  if (!id) return no('The scene could not be saved.');
  _scenes.set(id, {
    id, characterId: ch.characterId, accountId: ch.accountId || 0, authorName: author,
    cellDesc: loc.cellOrWorldDesc, pos: loc.pos.slice(0, 3).map(Number), title: t, body: b,
    createdAt: d.now(), expiresAt: expiresAt.getTime()
  });
  d.logger.log(`[scenes] char=${ch.characterId} set scene ${id} "${t}" at ${loc.cellOrWorldDesc} for ${h}h`);
  pushNear(true);
  return ok(`Scene set for ${h} hour${h === 1 ? '' : 's'}.`, { id });
}

/** The author or staff take a scene down. */
async function removeScene(actorId, id) {
  const d = deps();
  const scene = _scenes.get(Number(id));
  if (!scene) return no('That scene is gone.');
  const ch = d.characterOf(actorId);
  const own = ch && ch.characterId === scene.characterId;
  if (!own && !d.isStaff(actorId)) return no('Only its author or staff can take a scene down.');
  await d.db.query('UPDATE world_scenes SET removed = 1 WHERE id = ?', [scene.id]);
  _scenes.delete(scene.id);
  d.logger.log(`[scenes] scene ${scene.id} taken down by actor ${(actorId >>> 0).toString(16)}${own ? ' (author)' : ' (staff)'}`);
  pushNear(true);
  return ok('Scene taken down.');
}

/** What the scenes menu shows. */
function menuData(actorId) {
  const d = deps();
  const ch = d.characterOf(actorId);
  const staff = d.isStaff(actorId);
  const loc = locOf(actorId);
  const near = loc ? scenesNear(loc, READ_RANGE) : [];
  const view = (s, dist) => ({
    id: s.id,
    title: s.title,
    body: s.body,
    distance: dist === null ? null : Math.round(dist),
    hoursLeft: Math.max(0, Math.ceil((s.expiresAt - d.now()) / 3600000)),
    mine: Boolean(ch && ch.characterId === s.characterId),
    canRemove: Boolean((ch && ch.characterId === s.characterId) || staff),
    ...(staff ? { author: s.authorName } : {})
  });
  const mine = ch ? [..._scenes.values()].filter((s) => s.characterId === ch.characterId && isLive(s)) : [];
  return {
    near: near.map((n) => view(n.scene, n.distance)),
    mine: mine.map((s) => view(s, loc && s.cellDesc === loc.cellOrWorldDesc ? distance(s.pos, loc.pos) : null)),
    limits: { maxPerCharacter: MAX_PER_CHARACTER, minHours: MIN_HOURS, maxHours: MAX_HOURS, defaultHours: DEFAULT_HOURS, maxTitle: MAX_TITLE, maxBody: MAX_BODY }
  };
}

function sendMenu(actorId, message) {
  deps().sendModal(actorId, 'scene:data', { ...menuData(actorId), message: message || '' });
}

/** Markers: the scenes near each player, sent only when they change. */
function pushNear(force = false) {
  const d = deps();
  const api = d.mp();
  if (!api) return;
  const active = new Set(d.listActive());
  for (const id of _lastSent.keys()) if (!active.has(id)) _lastSent.delete(id);
  for (const actorId of active) {
    const loc = locOf(actorId);
    const scenes = loc ? scenesNear(loc, MARKER_RANGE + 500).map(({ scene: s }) => ({
      id: s.id, title: s.title, x: Math.round(s.pos[0]), y: Math.round(s.pos[1]), z: Math.round(s.pos[2])
    })) : [];
    const json = JSON.stringify(scenes);
    if (!force && _lastSent.get(actorId) === json) continue;
    _lastSent.set(actorId, json);
    try { api.set(actorId, PROPERTY, { scenes }); } catch (err) { d.logger.error(`[scenes] could not send markers to ${actorId.toString(16)}:`, err.message); }
  }
}

function expire() {
  let gone = 0;
  for (const s of [..._scenes.values()]) {
    if (!isLive(s)) { _scenes.delete(s.id); gone++; }
  }
  return gone;
}

function tick() {
  const gone = expire();
  pushNear(gone > 0);
}

async function handleUiEvent(actorId, event) {
  const type = event && event.type;
  const data = (event && event.data) || {};
  try {
    switch (type) {
      case 'scene:list':
        sendMenu(actorId);
        return true;
      case 'scene:create': {
        const r = await createScene(actorId, data);
        sendMenu(actorId, r.message);
        return true;
      }
      case 'scene:remove': {
        const r = await removeScene(actorId, data.id);
        sendMenu(actorId, r.message);
        return true;
      }
      case 'scene:close':
        return true;
      default:
        return false;
    }
  } catch (err) {
    deps().logger.error(`[scenes] ${type} failed:`, err.message);
    sendMenu(actorId, 'Something went wrong. Try again.');
    return true;
  }
}

/** /scene <title> | <text> [| hours] */
function commandDefs() {
  return [
    {
      name: '/scene',
      handler: (actorId, args) => {
        const parts = String(args || '').split('|').map((p) => p.trim());
        createScene(actorId, { title: parts[0], body: parts[1], hours: parts[2] })
          .then((r) => deps().notify(actorId, r.message))
          .catch((err) => { deps().logger.error('[scenes] /scene failed:', err.message); deps().notify(actorId, 'The scene could not be saved.'); });
      },
      description: 'Set a scene where you stand (or press F3)',
      usage: '/scene <title> | <what is seen here> [| hours]'
    }
  ];
}

function makeProperty() {
  const api = deps().mp();
  if (!api || typeof api.makeProperty !== 'function') return;
  api.makeProperty(PROPERTY, {
    isVisibleByOwner: true,
    isVisibleByNeighbors: false,
    updateOwner: CLIENT_SNIPPET,
    updateNeighbor: ''
  });
}

async function initialize(overrides = {}) {
  configure(overrides);
  makeProperty();
  try {
    const n = await load();
    deps().logger.log(`[scenes] ${n} scene(s) in the world.`);
  } catch (err) {
    deps().logger.error('[scenes] could not load scenes (migration v67?):', err.message);
  }
  if (_timer) clearInterval(_timer);
  _timer = setInterval(() => { try { tick(); } catch (err) { deps().logger.error('[scenes] tick failed:', err.message); } }, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _lastSent.clear();
}

function onDisconnect(actorId) {
  _lastSent.delete(actorId >>> 0);
}

module.exports = {
  PROPERTY, MARKER_RANGE, READ_RANGE, MAX_PER_CHARACTER, MAX_HOURS, CLIENT_SNIPPET,
  configure, initialize, shutdown, load, createScene, removeScene, menuData, pushNear, tick,
  handleUiEvent, commandDefs, onDisconnect, _scenes
};
