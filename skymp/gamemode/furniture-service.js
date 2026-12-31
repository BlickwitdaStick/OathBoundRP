/**
 * furniture-service.js: lying down on beds and bedrolls, and benches with room
 * for more than one.
 *
 * Bed: the game only opens its sleep menu for a player, so the player is moved
 * onto the bed and the lying animation plays; the client reports it like any
 * other animation, so everyone near sees it. A movement key or E gets up.
 *
 * Bench: the server let one player use a piece of furniture at a time. For
 * those with several seats the seats are counted here, and the player sits
 * down on one that is free.
 *
 * Where the places are: data/furniture-spots.json
 * (tools/furniture/build-furniture-spots.js).
 */
'use strict';

const MODULE_ID = 'furniture';
const GUARD = 'furniture-taken';
const PROPERTY = 'obFurniture';
const EVENT = '_obFurniture';
const LIE = 'IdleLayDownEnterInstant';
const GET_UP = 'IdleForceDefaultState';
/** Someone this close to a place they took is still on it. */
const ON_SPOT = 75;
/** Time to walk up and sit down before the place counts as left. */
const SETTLE_MS = 7000;
/** A second press right after the first one is the same press. */
const ECHO_MS = 1000;
const CLEAR_MS = 5000;
/** In front of a seat, where the game picks that seat. */
const APPROACH = 40;

const UPDATE_OWNER_SNIPPET = `
  var v = ctx.value;
  var sp = ctx.sp;
  var st = ctx.state.obFurn;
  if (!st) st = ctx.state.obFurn = { seq: 0, job: null };
  if (v && v.seq !== st.seq) { st.seq = v.seq; st.job = { v: v, at: Date.now(), moved: 0, tries: 0 }; }
  var job = st.job;
  if (!job || !sp || !sp.Game) return;
  var now = Date.now();
  var pl = sp.Game.getPlayer();
  if (!pl) return;
  var o = job.v;
  if (o.op === 'up') {
    st.job = null;
    if (sp.storage['obLying']) { sp.storage['obLying'] = 0; sp.Debug.sendAnimationEvent(pl, '${GET_UP}'); }
    return;
  }
  if (now - job.moved < 250) return;
  if (!job.started) {
    job.started = now;
    if (o.op === 'lie') sp.Game.forceThirdPerson();
    if (pl.isWeaponDrawn()) { pl.sheatheWeapon(); job.moved = now + 900; return; }
  }
  // Moved first and turned after: a turn in the same frame cancels the move.
  if (o.pos && job.tries < 8) {
    var off = Math.sqrt(Math.pow(pl.getPositionX() - o.pos[0], 2) + Math.pow(pl.getPositionY() - o.pos[1], 2));
    var turn = Math.abs(((pl.getAngleZ() - o.rot) % 360 + 540) % 360 - 180);
    if (off >= 12) { job.tries++; job.moved = now; pl.setPosition(o.pos[0], o.pos[1], o.pos[2]); return; }
    if (turn >= 4) { job.tries++; job.moved = now; pl.setAngle(0, 0, o.rot); return; }
  }
  st.job = null;
  if (o.op === 'lie') {
    sp.Debug.sendAnimationEvent(pl, '${LIE}');
    sp.storage['obLying'] = now;
    return;
  }
  var ref = sp.ObjectReference.from(sp.Game.getFormEx(ctx.getFormIdInClientFormat(o.ref)));
  if (ref) { sp.storage['obSeat'] = { at: now, sat: false }; ref.activate(pl, true); }
`;

/** Tells the server when the player is up again. */
const SOURCE_SNIPPET = `
  var sp = ctx.sp;
  var KEYS = [17, 30, 31, 32, 57];
  var MOVES = ['Forward', 'Back', 'Strafe Left', 'Strafe Right', 'Jump', 'Sneak'];
  var next = 0;
  sp.on('buttonEvent', function (e) {
    var lying = sp.storage['obLying'];
    if (!lying || !e || !e.isDown || Date.now() - lying < 700) return;
    if (MOVES.indexOf(e.userEventName) < 0 && !(e.device === 0 && KEYS.indexOf(e.code) >= 0)) return;
    try { if (sp.Ui.isTextInputEnabled()) return; } catch (err) {}
    try { if (sp.browser && sp.browser.isFocused()) return; } catch (err) {}
    sp.storage['obLying'] = 0;
    sp.once('update', function () {
      sp.Debug.sendAnimationEvent(sp.Game.getPlayer(), '${GET_UP}');
      ctx.sendEvent({ up: true });
    });
  });
  sp.on('update', function () {
    var seat = sp.storage['obSeat'];
    if (!seat) return;
    var now = Date.now();
    if (now < next) return;
    next = now + 400;
    var on = Boolean(sp.Game.getPlayer().getFurnitureReference());
    if (on) { seat.sat = true; return; }
    if (!seat.sat && now - seat.at < 5000) return;
    sp.storage['obSeat'] = null;
    ctx.sendEvent({ up: true });
  });
`;

let _deps = null;
let _seq = 0;
/** ref id -> [holder or undefined, by place]; holder { actorId, pos, at } */
const _held = new Map();
/** actorId -> { refId, at } */
const _using = new Map();
const _clear = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    commands: require('./commands'),
    activationEvents: require('./core/activation-events'),
    spots: require('./data/furniture-spots.json'),
    isDowned: (characterId) => require('./death-service').isDowned(characterId),
    now: Date.now,
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

function get(id, prop) { try { return deps().mp().get(id, prop); } catch { return null; } }

/** @returns {{bed: boolean, spots: number[][]}|null} */
function kindOf(refId) {
  const desc = get(refId, 'baseDesc');
  if (typeof desc !== 'string') return null;
  const key = desc.trim().toLowerCase().replace(/^(0x)?0*(?=[0-9a-f])/, '');
  const { beds, seats } = deps().spots;
  if (beds[key]) return { bed: true, spots: beds[key] };
  return seats[key] ? { bed: false, spots: seats[key] } : null;
}

/** A point of the model where the reference stands. Angles turn clockwise. */
function toWorld(place, x, y, z) {
  const a = ((Number(place.rot && place.rot[2]) || 0) * Math.PI) / 180;
  return [place.pos[0] + x * Math.cos(a) + y * Math.sin(a), place.pos[1] - x * Math.sin(a) + y * Math.cos(a), place.pos[2] + z];
}

const flat = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function posOf(actorId) {
  const l = get(actorId, 'locationalData');
  return l && Array.isArray(l.pos) ? l.pos : null;
}

function isHeld(holder) {
  if (!holder) return false;
  const d = deps();
  if (!d.commands.getActiveCharacterData(holder.actorId)) return false;
  if (d.now() - holder.at < SETTLE_MS) return true;
  const at = posOf(holder.actorId);
  return Boolean(at) && flat(at, holder.pos) < ON_SPOT;
}

function release(actorId) {
  const use = _using.get(actorId);
  _using.delete(actorId);
  const places = use && _held.get(use.refId);
  if (!places) return;
  for (let i = 0; i < places.length; i++) if (places[i] && places[i].actorId === actorId) places[i] = undefined;
  if (!places.some(Boolean)) _held.delete(use.refId);
}

/** Free places, the nearest to the player first. */
function freePlaces(actorId, refId, kind, place) {
  const here = posOf(actorId) || place.pos;
  const places = _held.get(refId) || [];
  return kind.spots
    .map((s, i) => ({ i, spot: s, pos: toWorld(place, s[0], s[1], 0) }))
    .filter((p) => !isHeld(places[p.i]))
    .sort((a, b) => flat(a.pos, here) - flat(b.pos, here));
}

function send(actorId, value) {
  const api = deps().mp();
  try { api.set(actorId, PROPERTY, { ...value, seq: ++_seq }); } catch { return; }
  clearTimeout(_clear.get(actorId));
  // Gone before a later login could play it again.
  const timer = setTimeout(() => {
    _clear.delete(actorId);
    try { api.set(actorId, PROPERTY, null); } catch { /* the player left */ }
  }, CLEAR_MS);
  if (timer.unref) timer.unref();
  _clear.set(actorId, timer);
}

/** Who may use it, and on which place; null when it is not for us. */
function look(targetId, casterId) {
  const refId = Number(targetId) >>> 0;
  const actorId = Number(casterId) >>> 0;
  if (!refId || !actorId || refId === actorId) return null;
  const c = deps().commands.getActiveCharacterData(actorId);
  if (!c || !c.characterId) return null;
  const kind = kindOf(refId);
  const place = kind && get(refId, 'locationalData');
  return place && Array.isArray(place.pos) ? { refId, actorId, kind, place, characterId: c.characterId } : null;
}

/** Runs before everything else on E: no room, already on it, or the client's echo. */
function guard(targetId, casterId) {
  const u = look(targetId, casterId);
  if (!u) return undefined;
  const d = deps();
  if (d.isDowned(u.characterId)) return false;
  const using = _using.get(u.actorId);
  if (using && using.refId === u.refId) {
    const mine = (_held.get(u.refId) || []).find((h) => h && h.actorId === u.actorId);
    if (d.now() - using.at < ECHO_MS) return false;
    if (isHeld(mine)) {
      if (u.kind.bed) { release(u.actorId); send(u.actorId, { op: 'up' }); }
      return false;
    }
  }
  if (freePlaces(u.actorId, u.refId, u.kind, u.place).length) return undefined;
  d.commands.sendNotification(u.actorId, u.kind.bed ? 'Someone is already lying there.' : 'There is no room left to sit.');
  return false;
}

/** False: the server's own one-at-a-time use stays out of it. */
function handleActivation(targetId, casterId) {
  const u = look(targetId, casterId);
  if (!u) return undefined;
  const { actorId, refId, kind, place } = u;
  release(actorId);
  const [free] = freePlaces(actorId, refId, kind, place);
  if (!free) return false;
  const now = deps().now();
  const [x, y, z, heading] = free.spot;
  const holder = { actorId, pos: free.pos, at: now };
  const angle = (((Number(place.rot && place.rot[2]) || 0) + heading) % 360 + 360) % 360;
  if (kind.bed) {
    // The lying pose starts at the hips, the bed's place is the middle of the
    // sleeper; both have the head behind. High beds have a mattress.
    const high = z >= 30;
    const forward = (high ? 17 : 10) * (heading === 180 ? -1 : 1);
    holder.pos = toWorld(place, x, y + forward, high ? z + 5 : Math.max(2, z - 1));
    send(actorId, { op: 'lie', pos: holder.pos, rot: angle });
  } else {
    // The game takes the seat nearest to the player: they are only moved when
    // somebody sits on that one.
    const here = posOf(actorId);
    const nearest = here && kind.spots.map((s, i) => ({ i, d: flat(toWorld(place, s[0], s[1], 0), here) })).sort((a, b) => a.d - b.d)[0];
    const go = { op: 'sit', ref: refId };
    if (here && nearest.i !== free.i) {
      const front = toWorld(place, x, y + (heading === 180 ? -APPROACH : APPROACH), 0);
      go.pos = [front[0], front[1], here[2] + 2];
      go.rot = angle;
    }
    send(actorId, go);
  }
  if (!_held.has(refId)) _held.set(refId, []);
  _held.get(refId)[free.i] = holder;
  _using.set(actorId, { refId, at: now });
  return false;
}

function onReport(actorId, report) {
  if (report && report.up) release(Number(actorId) >>> 0);
}

function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
  }
  if (api && typeof api.makeEventSource === 'function') {
    api.makeEventSource(EVENT, SOURCE_SNIPPET);
    api[EVENT] = onReport;
  }
  d.activationEvents.subscribe(GUARD, guard, { first: true });
  d.activationEvents.subscribe(MODULE_ID, handleActivation);
  d.logger.log(`[furniture] ${Object.keys(d.spots.beds).length} kinds of bed to lie on, ${Object.keys(d.spots.seats).length} kinds of bench with room for more than one.`);
}

function shutdown() {
  const d = deps();
  d.activationEvents.unsubscribe(GUARD);
  d.activationEvents.unsubscribe(MODULE_ID);
  const api = d.mp();
  if (api && api[EVENT]) api[EVENT] = undefined;
  for (const t of _clear.values()) clearTimeout(t);
  for (const m of [_clear, _held, _using]) m.clear();
}

/** What E says for a bed or a bench, or null. */
function labelFor(refId) {
  const kind = kindOf(refId);
  return kind ? (kind.bed ? 'Lie down' : 'Sit') : null;
}

module.exports = {
  MODULE_ID, PROPERTY, EVENT, LIE, GET_UP, UPDATE_OWNER_SNIPPET, SOURCE_SNIPPET, ECHO_MS, SETTLE_MS,
  configure, initialize, shutdown, guard, handleActivation, onReport, labelFor, toWorld
};
