'use strict';

/**
 * Parceled doors and containers in every player's game.
 *
 * - Their vanilla lock (lock level, vanilla key) is taken off, so the parcel
 *   lock decides who gets in: G or the parcel key opens them, and no lockpick
 *   or vanilla key is ever asked for. Applied when the list changes, every
 *   10 s (cell loads bring the vanilla lock back) and as soon as the crosshair
 *   lands on one.
 * - Doors never say where they go. The crosshair name of every door reads
 *   "Door"; the outside doors of a parcel read the name its owner (the primary
 *   keyholder) gave it, if any.
 *
 * - The Dark Brotherhood Sanctuary is open. Its Black Door near Falkreath is a
 *   talking door that only lets the Dark Brotherhood questline through, with
 *   the real load door behind it, initially disabled. Every game has the
 *   talking door disabled and the load door enabled, and so does the server
 *   for the load door (it keeps no talking doors), so E on the Black Door
 *   takes anyone in, and the door inside takes them back out.
 *
 * /sign <name> | /sign off: the owner names the parcel whose door they look at
 * (or the only parcel they own). The K lock menu and the F8 panel do the same.
 */

const PROPERTY = 'oathboundParcelDoors';
const MODULE_ID = 'parcel-doors';
const LOGIN_SWEEP_MS = 3000;
const PLAIN_NAME = 'Door';
// Skyrim.esm, Dark Brotherhood Sanctuary: DBBlackDoorExt2Ref, the load door
// (initially disabled), and the talking Black Door (DBBlackDoorActivator) in
// front of it.
const ALWAYS_ENABLED = Object.freeze([0x025c00]);
const ALWAYS_DISABLED = Object.freeze([0x02b83b]);

// ctx.value = { seq, u: [form ids to unlock], s: { formId: sign }, e: [to enable], d: [to disable] }
const UPDATE_OWNER_SNIPPET = `
  var pdV = ctx.value;
  if (!pdV || !pdV.u || !ctx.sp || !ctx.sp.Game) return;
  var pdSt = ctx.state.obParcelDoors = ctx.state.obParcelDoors || { seq: null, at: 0, set: null, ref: 0, door: false, want: '' };
  if (pdSt.seq !== pdV.seq) {
    pdSt.set = {};
    for (var pdI = 0; pdI < pdV.u.length; pdI++) pdSt.set[pdV.u[pdI]] = 1;
    pdSt.seq = pdV.seq;
    pdSt.at = 0;
    pdSt.ref = 0;
  }
  var pdUnlock = function (ref) {
    try { if (ref && ref.isLocked()) ref.lock(false, false); } catch (e) {}
  };
  var pdNow = Date.now();
  if (pdNow - pdSt.at >= 10000 && ctx.sp.Game.getPlayer()) {
    pdSt.at = pdNow;
    for (var pdJ = 0; pdJ < pdV.u.length; pdJ++) {
      try { pdUnlock(ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(pdV.u[pdJ]))); } catch (e) {}
    }
    var pdE = pdV.e || [];
    for (var pdK = 0; pdK < pdE.length; pdK++) {
      try {
        var pdEr = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(pdE[pdK]));
        if (pdEr && pdEr.isDisabled()) pdEr.enableNoWait(false);
      } catch (e) {}
    }
    var pdD = pdV.d || [];
    for (var pdL = 0; pdL < pdD.length; pdL++) {
      try {
        var pdDr = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(pdD[pdL]));
        if (pdDr && !pdDr.isDisabled()) pdDr.disableNoWait(false);
      } catch (e) {}
    }
  }
  var pdRef = null;
  try { pdRef = ctx.sp.Game.getCurrentCrosshairRef(); } catch (e) { pdRef = null; }
  var pdId = 0;
  try { pdId = pdRef ? (ctx.getFormIdInServerFormat(pdRef.getFormID()) || 0) : 0; } catch (e) { pdId = 0; }
  if (pdId !== pdSt.ref) {
    pdSt.ref = pdId;
    pdSt.door = false;
    if (pdRef) {
      try { pdSt.door = Boolean(ctx.sp.Door.from(pdRef.getBaseObject())); } catch (e) { pdSt.door = false; }
      if (pdSt.set[pdId]) pdUnlock(pdRef);
    }
    pdSt.want = (pdV.s && pdV.s[pdId]) || ${JSON.stringify(PLAIN_NAME)};
  }
  if (!pdSt.door) return;
  // The game writes the destination into the crosshair name whenever it
  // redraws it; put the plain name (or the sign) back.
  var pdPath = '_root.HUDMovieBaseInstance.RolloverText.text';
  try {
    if (ctx.sp.Ui.getString('HUD Menu', pdPath) !== pdSt.want) ctx.sp.Ui.setString('HUD Menu', pdPath, pdSt.want);
  } catch (e) {}
`;

let _deps = null;
let _seq = 0;
/** { u:number[], s:Record<number,string> } sent to every player */
let _payload = { u: [], s: {} };
/** actorId -> characterId the list was sent for */
const _sent = new Map();
let _sweep = null;
let _unsubscribe = null;
let _worldDone = false;
let _activationSubscribed = false;

function configure(overrides = {}) {
  _deps = {
    commands: require('./commands'),
    holdstones: require('./holdstone-service'),
    parcelLocks: require('./core/parcel-locks'),
    lookingAt: (actorId) => {
      try { return require('./look-keys-service').lookingAt(actorId); } catch { return 0; }
    },
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    activationEvents: require('./core/activation-events'),
    isStaff: (actorId) => {
      try { return Boolean(require('./admin-service').getRole(actorId)); } catch { return false; }
    },
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() {
  return _deps || configure();
}

/** What every player's game gets from the parcel index. */
function buildPayload(index) {
  const unlock = new Set();
  const signs = {};
  if (index && index.objectsById) {
    for (const object of index.objectsById.values()) {
      if (object.formId == null) continue;
      unlock.add(object.formId >>> 0);
      const parcel = index.parcels.get(object.parcelId);
      if (object.kind === 'door' && object.locks && parcel && parcel.signName) signs[object.formId >>> 0] = parcel.signName;
    }
    // Both sides of a load door lose their vanilla lock.
    const resolve = (desc) => {
      try { return index.objectsByDesc && index.objectsByDesc.get(desc) ? index.objectsByDesc.get(desc).formId : null; } catch { return null; }
    };
    for (const object of index.objectsById.values()) {
      if (!object.partnerObjectId) continue;
      const partner = resolve(object.partnerObjectId);
      let id = partner;
      if (id == null) {
        const api = deps().mp();
        try { id = api && typeof api.getIdFromDesc === 'function' ? api.getIdFromDesc(object.partnerObjectId) : null; } catch { id = null; }
      }
      if (id) unlock.add(id >>> 0);
    }
  }
  return { u: [...unlock].sort((a, b) => a - b), s: signs };
}

function pushTo(actorId) {
  const api = deps().mp();
  if (!api || typeof api.set !== 'function') return;
  try { api.set(actorId, PROPERTY, { seq: _seq, u: _payload.u, s: _payload.s, e: ALWAYS_ENABLED, d: ALWAYS_DISABLED }); } catch { /* gone */ }
}

function refresh(index) {
  const next = buildPayload(index || deps().holdstones.getIndex());
  if (JSON.stringify(next) === JSON.stringify(_payload)) return false;
  _payload = next;
  _seq++;
  for (const a of deps().commands.listActiveActorIds()) pushTo(a);
  return true;
}

/**
 * The server's own copy of the load door: a disabled door cannot be activated
 * there. The server only has the door once its cell is loaded, so this runs
 * on every sweep until it took, and again whenever someone activates it.
 * True when every door is enabled.
 */
function applyWorldSwitches() {
  const api = deps().mp();
  if (!api || typeof api.set !== 'function') return false;
  let done = true;
  for (const id of ALWAYS_ENABLED) {
    try {
      let now = null;
      try { now = typeof api.get === 'function' ? api.get(id, 'isDisabled') : null; } catch { now = null; }
      if (now !== false) api.set(id, 'isDisabled', false);
    } catch {
      done = false;
    }
  }
  return done;
}

/** activation-events subscriber: enable the load door before the server processes the activation. */
function handleActivation(targetId) {
  if (ALWAYS_ENABLED.includes(Number(targetId) >>> 0)) _worldDone = applyWorldSwitches();
  return undefined;
}

function sweepLogins() {
  if (!_worldDone) _worldDone = applyWorldSwitches();
  const { commands } = deps();
  const active = new Set(commands.listActiveActorIds());
  for (const a of [..._sent.keys()]) if (!active.has(a)) _sent.delete(a);
  for (const a of active) {
    const ch = commands.getActiveCharacterData(a);
    if (!ch || !ch.characterId || _sent.get(a) === ch.characterId) continue;
    _sent.set(a, ch.characterId);
    pushTo(a);
  }
}

/** The parcel `/sign` acts on: the one whose door is under the crosshair, else the only one owned. */
function parcelForSign(actorId, characterId, isStaff) {
  const { holdstones, parcelLocks } = deps();
  const index = holdstones.getIndex();
  const target = deps().lookingAt(actorId);
  const object = target && index.objectsById ? index.objectsById.get(target >>> 0) : null;
  if (object) {
    const parcel = index.parcels.get(object.parcelId);
    if (!parcel) return { error: 'That door belongs to no parcel.' };
    if (!isStaff && parcelLocks.ownerOf(parcel) !== characterId) return { error: 'Only the owner can name these doors.' };
    return { parcel };
  }
  const owned = [...index.parcels.values()].filter((p) => parcelLocks.ownerOf(p) === characterId);
  if (owned.length === 1) return { parcel: owned[0] };
  if (!owned.length) return { error: 'You own no parcel. Look at a door of yours, or ask staff.' };
  return { error: `You own ${owned.length} parcels. Look at a door of the one to name.` };
}

async function handleSignCommand(actorId, args) {
  const d = deps();
  const say = (text) => d.commands.sendNotification(actorId, `[Sign] ${text}`);
  const ch = d.commands.getActiveCharacterData(actorId);
  if (!ch || !ch.characterId) return say('Play a character first.');
  const text = String(args || '').trim();
  if (!text) return say('Usage: /sign <name> to name your doors, /sign off to show none.');
  const pick = parcelForSign(actorId, ch.characterId, Boolean(d.isStaff(actorId)));
  if (pick.error) return say(pick.error);
  const result = await d.holdstones.setSign(pick.parcel.id, /^(off|none|clear)$/i.test(text) ? null : text);
  return say(result.message);
}

function commandDefs() {
  return [{
    name: '/sign',
    handler: (actorId, args) => handleSignCommand(actorId, args).catch((err) => {
      deps().logger.error('[parcel-doors] /sign failed:', err.message);
      deps().commands.sendNotification(actorId, '[Sign] Could not complete that. Check the server log.');
    }),
    description: 'Name the doors of your home or business',
    usage: '/sign <name> | /sign off'
  }];
}

function initialize(overrides = {}) {
  configure(overrides);
  const d = deps();
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
  }
  _worldDone = applyWorldSwitches();
  if (!_activationSubscribed) {
    try {
      d.activationEvents.subscribe(MODULE_ID, handleActivation);
      _activationSubscribed = true;
    } catch (err) {
      d.logger.error('[parcel-doors] could not watch activations:', err.message);
    }
  }
  if (typeof d.holdstones.onReload === 'function') _unsubscribe = d.holdstones.onReload((index) => refresh(index));
  refresh();
  if (_sweep) clearInterval(_sweep);
  _sweep = setInterval(() => { try { sweepLogins(); } catch (err) { d.logger.error('[parcel-doors] login sweep failed:', err.message); } }, LOGIN_SWEEP_MS);
  if (_sweep.unref) _sweep.unref();
  d.logger.log(`[parcel-doors] ${_payload.u.length} parceled door(s)/container(s) unlocked for keys, ${Object.keys(_payload.s).length} named door(s); door destinations hidden; the Dark Brotherhood Sanctuary door is open.`);
}

function shutdown() {
  if (_sweep) clearInterval(_sweep);
  _sweep = null;
  if (_unsubscribe) _unsubscribe();
  _unsubscribe = null;
  if (_activationSubscribed) {
    try { deps().activationEvents.unsubscribe(MODULE_ID); } catch { /* gone */ }
    _activationSubscribed = false;
  }
}

function _resetForTest() {
  shutdown();
  _deps = null;
  _seq = 0;
  _payload = { u: [], s: {} };
  _worldDone = false;
  _sent.clear();
}

module.exports = {
  MODULE_ID,
  PROPERTY,
  PLAIN_NAME,
  ALWAYS_ENABLED,
  ALWAYS_DISABLED,
  UPDATE_OWNER_SNIPPET,
  applyWorldSwitches,
  handleActivation,
  configure,
  buildPayload,
  refresh,
  sweepLogins,
  parcelForSign,
  handleSignCommand,
  commandDefs,
  initialize,
  shutdown,
  _resetForTest
};
