/**
 * nametag-service.js — the names players see on each other.
 *
 * Nothing is drawn over heads. Each observer gets, every couple of seconds, the
 * label of every player near them ("Stranger", "(Jarl of Whiterun)", "(Jarl of
 * Whiterun) Ingrid", "Ingrid" — see title-service.js), and the client puts it on
 * the actor as its display name. The game then shows it the way it shows any
 * name: in the crosshair when you aim at that player. The look prompt
 * (look-keys-service.js) shows the same label when you are close enough to
 * interact.
 *
 * The client keeps the labels in `storage.oathboundNames`, keyed by the actor's
 * client form id, so the client's form view uses them too and never falls back
 * to the character's real name.
 */

const commands = require('./commands');
const identity = require('./identity-service');
const titles = require('./title-service');
const { RANGES } = require('./core/proximity-ranges');
const staffDisguise = require('./staff-disguise-service');

const PROPERTY = 'nametagTarget';
const TICK_MS = 2000;
const RANGE = RANGES.say;

let _timer = null;

/** observer actorId → last payload sent (JSON), so unchanged labels are not resent. */
const _lastSent = new Map();

/**
 * Runs on the client. Stores the labels by client form id, puts each one on its
 * actor, and hides the old on-screen tag once.
 */
const CLIENT_SNIPPET = `
  ctx.state.nametag = ctx.state.nametag || { hidden: false };
  var nt = ctx.state.nametag;
  if (!nt.hidden && ctx.sp && ctx.sp.browser && ctx.sp.browser.executeJavaScript) {
    nt.hidden = true;
    try { ctx.sp.browser.executeJavaScript('window.handleNametag && window.handleNametag({ visivel: false })'); } catch (e) {}
  }
  var names = (ctx.value && ctx.value.names) || {};
  var byLocal = {};
  for (var k in names) {
    try {
      var local = ctx.getFormIdInClientFormat(Number(k));
      if (!local) continue;
      byLocal[local] = names[k];
      var form = ctx.sp.Game.getFormEx(local);
      var ref = form && ctx.sp.ObjectReference.from(form);
      if (ref && ref.getDisplayName() !== names[k]) ref.setDisplayName(names[k], true);
    } catch (e) {}
  }
  ctx.sp.storage.oathboundNames = byLocal;
`;

function _distance(a, b) {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function _cell(loc) {
  return loc.cellOrWorldDesc || loc.cellOrWorldSpaceId || loc.cellId || loc.worldOrCell || null;
}

/**
 * Players near the observer: same cell, within range.
 * @param {number} observerActorId
 * @param {Array<{actorId:number, pos:number[], cell:any}>} candidates
 * @returns {number[]}
 */
function nearby(observerActorId, candidates) {
  const me = candidates.find(c => c.actorId === observerActorId);
  if (!me || !me.cell) return [];
  return candidates
    .filter(c => c.actorId !== observerActorId && c.cell && c.cell === me.cell && _distance(me.pos, c.pos) <= RANGE)
    .map(c => c.actorId);
}

/** { names: { [targetActorId]: label } } for one observer. */
function buildPayload(observerActorId, targetActorIds) {
  const observer = commands.getActiveCharacterData(observerActorId);
  const names = {};
  for (const id of targetActorIds) {
    const target = commands.getActiveCharacterData(id);
    if (target) names[id] = staffDisguise.nameFor(id) || titles.labelFor(observer, target);
  }
  return { names };
}

/** What one observer sees for one target; used by the look prompt. */
function labelBetween(observerActorId, targetActorId) {
  const target = commands.getActiveCharacterData(targetActorId);
  if (!target) return identity.UNKNOWN_NAME;
  return staffDisguise.nameFor(targetActorId) || titles.labelFor(commands.getActiveCharacterData(observerActorId), target);
}

function tick() {
  if (typeof mp === 'undefined') return;

  const candidates = [];
  for (const actorId of commands.listActiveActorIds()) {
    try {
      const loc = mp.get(actorId, 'locationalData');
      if (!loc || !loc.pos) continue;
      candidates.push({ actorId, pos: loc.pos, cell: _cell(loc) });
    } catch { continue; }
  }

  const present = new Set(candidates.map(c => c.actorId));
  for (const actorId of _lastSent.keys()) {
    if (!present.has(actorId)) _lastSent.delete(actorId);
  }

  for (const observer of candidates) {
    const payload = buildPayload(observer.actorId, nearby(observer.actorId, candidates));
    const json = JSON.stringify(payload);
    if (_lastSent.get(observer.actorId) === json) continue;
    _lastSent.set(observer.actorId, json);
    try {
      mp.set(observer.actorId, PROPERTY, { ...payload, sentAt: Date.now() });
    } catch (err) {
      console.error(`[nametag] Could not send names to 0x${observer.actorId.toString(16)}:`, err.message);
    }
  }
}

function initNametagService() {
  if (_timer) return;
  _timer = setInterval(() => {
    try {
      tick();
    } catch (err) {
      console.error('[nametag] Tick failed:', err.message);
    }
  }, TICK_MS);
  if (typeof _timer.unref === 'function') _timer.unref();
}

function shutdownNametagService() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _lastSent.clear();
}

module.exports = {
  PROPERTY,
  CLIENT_SNIPPET,
  TICK_MS,
  RANGE,
  nearby,
  buildPayload,
  labelBetween,
  tick,
  initNametagService,
  shutdownNametagService,
  _lastSent
};
