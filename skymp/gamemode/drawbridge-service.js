/**
 * drawbridge-service.js
 *
 * The Whiterun drawbridge. Two levers (OB_WRDrawbridgeLever, Oathbound_Whiterun.esp)
 * stand on either side of the gate, each linked to the bridge in the CK. E on a
 * lever raises or lowers it for everyone: every game plays the bridge's own
 * Forward (raise) or Backward (lower) animation, and the collision box that
 * shuts the gate is enabled while it is up.
 *
 * Who works it: staff, Whiterun guards on duty and the Jarl (or the Steward
 * with no Jarl). Anyone else finds the lever won't budge.
 *
 * Players who load the bridge later get the current state from the obDrawbridges
 * property: a raised bridge is raised again when it comes into view.
 */
'use strict';

const PROPERTY = 'obDrawbridges';
const TICK_MS = 3000;
const HOLD_ID = 'whiterun';

const LEVER_BASES = Object.freeze(['15135:Oathbound_Whiterun.esp']);
// Used when a lever has no linked ref.
const DEFAULT_BRIDGE = '6a167:Skyrim.esm';
// The gate's collision box (initially disabled in Skyrim.esm), on while the bridge is up.
const COLLISION = '7dd61:Skyrim.esm';
const LEVER_COOLDOWN_MS = 6000;

const CLIENT_SNIPPET = `
  var sp = ctx.sp;
  ctx.state.obBridges = ctx.state.obBridges || {};
  var st = ctx.state.obBridges;
  var list = (ctx.value && ctx.value.bridges) || [];
  for (var i = 0; i < list.length; i++) {
    var b = list[i];
    var ref = null;
    try { ref = sp.ObjectReference.from(sp.Game.getFormEx(b.id)); } catch (e) {}
    var loaded = false;
    try { loaded = !!(ref && ref.is3DLoaded()); } catch (e) {}
    var seen = st[b.id] || { seq: -1, loaded: false };
    if (loaded) {
      var changed = seen.seq !== b.seq;
      var fresh = !seen.loaded;
      // A bridge that just came into view is only moved if it is up (the mesh rests down).
      if ((changed && !fresh) || (fresh && b.raised)) {
        try { ref.playGamebryoAnimation(b.raised ? 'Forward' : 'Backward', true, 0); } catch (e) {}
      }
    }
    st[b.id] = { seq: b.seq, loaded: loaded };
  }
`;

let _deps = null;
let _timer = null;
/** bridge formId -> { raised, seq } */
const _bridges = new Map();
/** actorId -> JSON last sent */
const _lastSent = new Map();
/** lever formId -> last pull (ms) */
const _lastPull = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    characterOf: (actorId) => require('./commands').getActiveCharacterData(actorId),
    listActive: () => require('./commands').listActiveActorIds(),
    notify: (actorId, text) => require('./commands').sendNotification(actorId, text),
    isStaff: (actorId) => {
      try { return Boolean(require('./admin-service').hasPermission(actorId, 'kick')); } catch { return false; }
    },
    onDutyHold: (characterId) => {
      try { return require('./hold-law-service').onDutyHold(characterId); } catch { return null; }
    },
    isJarlOf: (holdId, actor) => {
      try { return require('./hold-law-service').isJarlOf(holdId, actor); } catch { return false; }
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

function normalizeDesc(raw) {
  if (typeof raw !== 'string' || !raw.includes(':')) return null;
  const [hex, plugin] = raw.trim().replace(/^0x/i, '').split(':');
  if (!/^[0-9a-f]+$/i.test(hex) || !plugin) return null;
  return `${hex.toLowerCase().replace(/^0+(?=.)/, '')}:${plugin}`.toLowerCase();
}

const LEVERS = new Set(LEVER_BASES.map((d) => normalizeDesc(d)));

function isLever(formId) {
  const api = deps().mp();
  if (!api) return false;
  try { return LEVERS.has(normalizeDesc(api.get(formId, 'baseDesc'))); } catch { return false; }
}

function idOf(desc) {
  const api = deps().mp();
  try { return api.getIdFromDesc(desc) >>> 0; } catch { return null; }
}

function formArg(formId) {
  return { type: 'form', desc: deps().mp().getDescFromId(formId) };
}

/** The bridge a lever is linked to in the CK. */
function bridgeOf(leverId) {
  const api = deps().mp();
  try {
    const r = api.callPapyrusFunction('method', 'ObjectReference', 'GetLinkedRef', formArg(leverId), [null]);
    if (r && typeof r === 'object' && r.desc) return idOf(r.desc);
    if (typeof r === 'number' && r) return r >>> 0;
  } catch (err) {
    deps().logger.error(`[drawbridge] linked ref of ${leverId.toString(16)}:`, err.message);
  }
  return idOf(DEFAULT_BRIDGE);
}

/** true when the box took the change (it only exists once the gate's cell is loaded). */
function setCollision(on, quiet = false) {
  const api = deps().mp();
  const id = idOf(COLLISION);
  if (!api || !id) return false;
  try {
    api.callPapyrusFunction('method', 'ObjectReference', on ? 'Enable' : 'Disable', formArg(id), [false]);
    return true;
  } catch (err) {
    if (!quiet) deps().logger.error('[drawbridge] collision:', err.message);
    return false;
  }
}

// After a restart every bridge is down, so the box is turned off as soon as it exists.
let _collisionReset = false;
function resetCollision() {
  if (_collisionReset) return;
  if (setCollision(false, true)) _collisionReset = true;
}

function mayWork(actorId, ch) {
  const d = deps();
  if (d.isStaff(actorId)) return true;
  if (!ch || !ch.characterId) return false;
  if (d.onDutyHold(ch.characterId) === HOLD_ID) return true;
  return Boolean(d.isJarlOf(HOLD_ID, { actorId, characterId: ch.characterId, isStaff: false }));
}

function stateOf(bridgeId) {
  if (!_bridges.has(bridgeId)) _bridges.set(bridgeId, { raised: false, seq: 0 });
  return _bridges.get(bridgeId);
}

/** Raise or lower the bridge behind a lever. */
function pull(leverId, actorId) {
  const d = deps();
  const ch = d.characterOf(actorId);
  if (!mayWork(actorId, ch)) {
    d.notify(actorId, "The lever won't budge. Only the Whiterun guard works the drawbridge.");
    return { ok: false };
  }
  const now = d.now();
  const bridgeId = bridgeOf(leverId);
  if (!bridgeId) return { ok: false };
  if (now - (_lastPull.get(bridgeId) || 0) < LEVER_COOLDOWN_MS) {
    d.notify(actorId, 'The chains are still moving.');
    return { ok: false };
  }
  _lastPull.set(bridgeId, now);
  const s = stateOf(bridgeId);
  s.raised = !s.raised;
  s.seq += 1;
  _collisionReset = true;
  setCollision(s.raised);
  d.logger.log(`[drawbridge] ${s.raised ? 'raised' : 'lowered'} by ${ch ? `char=${ch.characterId}` : `actor ${actorId.toString(16)}`}.`);
  d.notify(actorId, s.raised ? 'You raise the drawbridge.' : 'You lower the drawbridge.');
  push(true);
  return { ok: true, raised: s.raised };
}

function payload() {
  return { bridges: [..._bridges.entries()].map(([id, s]) => ({ id, raised: s.raised, seq: s.seq })) };
}

function push(force = false) {
  const d = deps();
  const api = d.mp();
  if (!api) return;
  const value = payload();
  const json = JSON.stringify(value);
  const active = new Set(d.listActive());
  for (const id of _lastSent.keys()) if (!active.has(id)) _lastSent.delete(id);
  for (const actorId of active) {
    if (!force && _lastSent.get(actorId) === json) continue;
    _lastSent.set(actorId, json);
    try { api.set(actorId, PROPERTY, value); } catch (err) { d.logger.error(`[drawbridge] send to ${actorId.toString(16)}:`, err.message); }
  }
}

/** activation-events subscriber: false consumes the activation. */
function handleActivation(targetId, casterId) {
  const target = Number(targetId) >>> 0;
  const caster = Number(casterId) >>> 0;
  if (!target || !caster || !isLever(target)) return undefined;
  if (!deps().characterOf(caster)) return false;
  try { pull(target, caster); } catch (err) { deps().logger.error('[drawbridge] pull failed:', err.message); }
  return false;
}

function onDisconnect(actorId) {
  _lastSent.delete(actorId);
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

function initialize(overrides = {}) {
  configure(overrides);
  makeProperty();
  _collisionReset = false;
  if (_timer) clearInterval(_timer);
  _timer = setInterval(() => { try { resetCollision(); push(); } catch (err) { deps().logger.error('[drawbridge] tick failed:', err.message); } }, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _bridges.clear();
  _lastSent.clear();
  _lastPull.clear();
}

module.exports = {
  PROPERTY,
  LEVER_BASES,
  CLIENT_SNIPPET,
  configure,
  initialize,
  shutdown,
  handleActivation,
  pull,
  payload,
  onDisconnect,
  normalizeDesc
};
