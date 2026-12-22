/**
 * woodcutting-service.js — chopping blocks and sawmills
 *
 * Chopping block. E needs a woodcutter's axe (AXES) in the inventory. The
 * player steps up to the block, chops, and plays the minigame
 * (core/woodcutting-rules.js, ui/woodcutting-panel.js). The firewood of the
 * whole turn is given at the end. One player at a block at a time.
 *
 * Sawmill (data/sawmills.json: each mill's log pile and lever). E on the log
 * pile loads a log, E on the lever saws it. When the saw has run its course a
 * pile of MILL_FIREWOOD firewood lies at the end of the mill and whoever
 * presses E on it takes it. The mill takes no new log until then.
 *
 * Both are furniture the game would run by itself (with firewood only that
 * player's game knows about), so the server always answers no to E and plays
 * the animations: the player's own through Debug.SendAnimationEvent, the
 * block's, mill's and lever's in every near player's game through the
 * 'oathboundWood' property.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const rules = require('./core/woodcutting-rules');

const MODULE_ID = 'woodcutting';
const PROPERTY = 'oathboundWood';
const SUBSCRIBER = 'woodcutting';
const MILLS_PATH = path.join(__dirname, 'data', 'sawmills.json');

const FIREWOOD = 0x0006f993;
const SKILL = 'carpenter';
const CHOP_EXP = 8;
const MILL_EXP = 80;
const MILL_FIREWOOD = 20;

const AXES = ['2f2f4:Skyrim.esm', 'ae086:Skyrim.esm', 'fbe:Oathbound_Armor.esp', 'fb8:Oathbound_Armor.esp'];
const BLOCKS = new Set(['7022e:skyrim.esm', 'a91bf:skyrim.esm', '10f575:skyrim.esm', '3828b:dragonborn.esm']);
const PILE_BASE = 'fff:Oathbound_Armor.esp';

/** Length of the mill's own animations, and of the player's part in them. */
const LOAD_MS = 15000;
const SAW_MS = 49000;
const LEVER_MS = 4500;
/** The player is moved to the furniture first; the animation follows. */
const STAND_MS = 350;
const TURN_TIMEOUT_MS = 60000;
const SHOWN_TIMEOUT_MS = 3000;
/** Nobody strikes twice this fast. */
const MIN_STRIKE_MS = 300;
const SEEN_FROM = 8000;
const PILE_REACH = 700;
const STOP_IDLE = 'IdleForceDefaultState';

/** Moves the player to the furniture and plays the objects' animations. */
const UPDATE_OWNER_SNIPPET = `
  var obW = ctx.value;
  if (!obW || !obW.items || !ctx.sp || !ctx.sp.Game) return;
  if (ctx.state.obWoodAt === undefined) ctx.state.obWoodAt = 0;
  for (var obI = 0; obI < obW.items.length; obI++) {
    var obA = obW.items[obI];
    if (obA.n <= ctx.state.obWoodAt) continue;
    ctx.state.obWoodAt = obA.n;
    try {
      var obR = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(obA.ref));
      if (!obR) continue;
      if (obA.stand) {
        var obP = ctx.sp.Game.getPlayer();
        if (!obP) continue;
        if (obP.isWeaponDrawn()) obP.sheatheWeapon();
        ctx.sp.Game.forceThirdPerson();
        if (obP.getDistance(obR) < 400) {
          obP.setPosition(obR.getPositionX(), obR.getPositionY(), obR.getPositionZ() + 2);
          obP.setAngle(0, 0, obR.getAngleZ());
        }
      } else if (obR.is3DLoaded()) {
        obR.playAnimation(obA.ev);
      }
    } catch (e) {}
  }
`;

let _deps = null;
let _mills = [];
/** ref id of a log pile or lever -> its mill */
const _millByRef = new Map();
/** actorId -> the turn at the block */
const _turns = new Map();
/** block ref id -> actorId */
const _blocks = new Map();
/** actorId -> { items, timer } not yet cleared from PROPERTY */
const _sent = new Map();
const _taking = new Set();
const _baseOf = new Map();
let _next = 0;

function configure(overrides = {}) {
  const { actorRef, baseRef } = require('./core/papyrus');
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    commands: require('./commands'),
    activationEvents: require('./core/activation-events'),
    pushModal: (actorId, type, data) => require('./core/browser-modal').pushModal(actorId, type, data),
    giveItem: (o) => require('./core/transaction-service').giveItem(o),
    skillLevel: (characterId) => require('./skills-service').skillLevel(characterId, SKILL),
    perkBonus: (characterId) => require('./skills-service').perkBonus(characterId, SKILL, 'gather.wood'),
    report: (a) => require('./core/skill-activity').report(a),
    isDowned: (characterId) => require('./death-service').isDowned(characterId),
    papyrus: (kind, cls, fn, self, args) => deps().mp().callPapyrusFunction(kind, cls, fn, self, args),
    ref: (id) => actorRef(id),
    base: (id) => baseRef(id),
    mills: () => JSON.parse(fs.readFileSync(MILLS_PATH, 'utf8')).mills,
    random: Math.random,
    now: Date.now,
    setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); if (h.unref) h.unref(); return h; },
    clearTimeout: (h) => clearTimeout(h),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

// ── World ───────────────────────────────────────────────────────────────────

const say = (actorId, text) => deps().commands.sendNotification(actorId, text);

function idOf(desc) {
  try { const id = deps().mp().getIdFromDesc(desc); return id ? id >>> 0 : 0; } catch { return 0; }
}

function baseDescOf(refId) {
  if (_baseOf.has(refId)) return _baseOf.get(refId);
  let desc = '';
  try { desc = String(deps().mp().get(refId, 'baseDesc') || '').replace(/^0+(?=[0-9a-f])/i, '').toLowerCase(); } catch { desc = ''; }
  // Placed refs never change; created ones reuse their ids.
  if (desc && refId < 0xff000000) _baseOf.set(refId, desc);
  return desc;
}

function locationOf(id) {
  try { const l = deps().mp().get(id, 'locationalData'); return l && Array.isArray(l.pos) ? l : null; } catch { return null; }
}

const flat = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function hasAxe(actorId) {
  let inv = null;
  try { inv = deps().mp().get(actorId, 'inventory'); } catch { return false; }
  const have = new Set(((inv && inv.entries) || []).filter((e) => Number(e.count) > 0).map((e) => e.baseId >>> 0));
  return AXES.some((d) => { const id = idOf(d); return id && have.has(id); });
}

/** Still the same person in that slot? */
const isSame = (actorId, characterId) => {
  const c = deps().commands.getActiveCharacterData(actorId);
  return Boolean(c && c.characterId === characterId);
};

function idle(actorId, event) {
  const d = deps();
  try { d.papyrus('global', 'Debug', 'SendAnimationEvent', null, [d.ref(actorId), event]); } catch { /* the player left */ }
}

/** Hands one or more actions ({ref, ev} or {ref, stand}) to one player's game. */
function show(actorId, actions) {
  const d = deps();
  const sent = _sent.get(actorId) || { items: [], timer: null };
  for (const a of actions) {
    _next = Math.max(_next + 1, d.now());
    sent.items.push({ n: _next, ...a });
  }
  if (sent.timer) d.clearTimeout(sent.timer);
  _sent.set(actorId, sent);
  try { d.mp().set(actorId, PROPERTY, { items: sent.items }); } catch { _sent.delete(actorId); return; }
  // Cleared, so a later login does not play it again.
  sent.timer = d.setTimeout(() => {
    _sent.delete(actorId);
    try { d.mp().set(actorId, PROPERTY, { items: [] }); } catch { /* the player left */ }
  }, 5000);
}

/** An object's animation in the game of everyone near it. */
function showNear(refId, event) {
  const at = locationOf(refId);
  if (!at) return;
  for (const a of deps().commands.listActiveActorIds()) {
    const l = locationOf(a);
    if (l && l.cellOrWorldDesc === at.cellOrWorldDesc && flat(l.pos, at.pos) <= SEEN_FROM) show(a, [{ ref: refId, ev: event }]);
  }
}

/** Steps the player up to the furniture and starts their animation. */
function stepUp(actorId, characterId, refId, event) {
  show(actorId, [{ ref: refId, stand: 1 }]);
  deps().setTimeout(() => { if (isSame(actorId, characterId)) idle(actorId, event); }, STAND_MS);
}

function focus(actorId, on) {
  const api = deps().mp();
  try {
    if (on) api.set(actorId, 'browserVisible', true);
    api.set(actorId, 'browserFocused', Boolean(on));
  } catch { /* the player left */ }
}

// ── Chopping block ──────────────────────────────────────────────────────────

async function startTurn(actorId, characterId, blockId) {
  const d = deps();
  const turn = { characterId, blockId, swings: null, grades: [], lastAt: 0, focused: false, timer: null, shownTimer: null };
  _turns.set(actorId, turn);
  _blocks.set(blockId, actorId);
  turn.timer = d.setTimeout(() => endTurn(actorId, turn), TURN_TIMEOUT_MS);
  let level = 0;
  try { level = await d.skillLevel(characterId); } catch { level = 0; }
  if (_turns.get(actorId) !== turn) return;
  turn.swings = rules.makeSwings(level, d.random);
  stepUp(actorId, characterId, blockId, 'IdleWoodChopStart');
  d.setTimeout(() => { if (_turns.get(actorId) === turn) showNear(blockId, 'SlaveWoodChop'); }, STAND_MS);
  focus(actorId, false);
  d.pushModal(actorId, 'woodcutting:open', { swings: turn.swings, firewood: rules.FIREWOOD });
  turn.shownTimer = d.setTimeout(() => focusTurn(actorId, turn), SHOWN_TIMEOUT_MS);
}

function focusTurn(actorId, turn) {
  if (_turns.get(actorId) !== turn || turn.focused) return;
  turn.focused = true;
  deps().clearTimeout(turn.shownTimer);
  focus(actorId, true);
}

function strike(actorId, data) {
  const turn = _turns.get(actorId);
  if (!turn || !turn.swings || !data) return;
  const now = deps().now();
  const n = turn.grades.length;
  if (Number(data.swing) !== n || n >= turn.swings.length || now - turn.lastAt < MIN_STRIKE_MS) return;
  turn.lastAt = now;
  turn.grades.push(rules.grade(turn.swings[n], data.pos));
  if (turn.grades.length === turn.swings.length) endTurn(actorId, turn);
}

async function endTurn(actorId, turn) {
  const d = deps();
  if (_turns.get(actorId) !== turn) return;
  _turns.delete(actorId);
  if (_blocks.get(turn.blockId) === actorId) _blocks.delete(turn.blockId);
  d.clearTimeout(turn.timer);
  d.clearTimeout(turn.shownTimer);
  showNear(turn.blockId, 'SlaveWoodChopIdle');
  if (!isSame(actorId, turn.characterId)) return;
  focus(actorId, false);
  idle(actorId, STOP_IDLE);
  let count = rules.firewoodFor(turn.grades);
  if (count > 0) {
    let more = 0;
    try { more = await d.perkBonus(turn.characterId); } catch { more = 0; }
    if (d.random() * 100 < more) count += 1;
  }
  const ok = count === 0 || await d.giveItem({
    actorId, characterId: turn.characterId, baseId: FIREWOOD, count, reason: 'woodcutting', module: MODULE_ID,
    idempotencyKey: `${MODULE_ID}_chop_${turn.characterId}_${d.now()}`
  });
  d.pushModal(actorId, 'woodcutting:done', { count: ok ? count : 0 });
  if (!ok) { say(actorId, 'The firewood could not be added to your inventory.'); return; }
  if (count > 0) d.report({ characterId: turn.characterId, skill: SKILL, amount: CHOP_EXP * count, source: 'woodcutting', what: `Chopped ${count} Firewood` });
}

function useBlock(actorId, characterId, blockId) {
  if (_turns.has(actorId)) return undefined;
  const by = _blocks.get(blockId);
  if (by !== undefined && _turns.has(by)) return say(actorId, 'Someone is already chopping here.');
  if (!hasAxe(actorId)) return say(actorId, "You need a woodcutter's axe.");
  startTurn(actorId, characterId, blockId).catch((err) => deps().logger.error('[woodcutting] turn failed:', err.message));
  return undefined;
}

// ── Sawmill ─────────────────────────────────────────────────────────────────

function pilePosition(mill) {
  const at = locationOf(mill.logId);
  if (!at) return null;
  const [x, y, z] = mill.pile;
  const deg = Array.isArray(at.rot) ? Number(at.rot[2]) || 0 : 0;
  const r = (deg * Math.PI) / 180;
  return {
    pos: [at.pos[0] + x * Math.cos(r) + y * Math.sin(r), at.pos[1] - x * Math.sin(r) + y * Math.cos(r), at.pos[2] + z],
    angle: deg
  };
}

function loadLog(actorId, characterId, mill) {
  const d = deps();
  mill.state = 'loading';
  stepUp(actorId, characterId, mill.logId, 'IdleMillLoadStart');
  d.setTimeout(() => showNear(mill.logId, 'MillLogPileLoadStart'), STAND_MS);
  d.pushModal(actorId, 'progress', { label: 'Loading a log', ms: LOAD_MS });
  d.setTimeout(() => {
    mill.state = 'loaded';
    if (!isSame(actorId, characterId)) return;
    idle(actorId, STOP_IDLE);
    say(actorId, 'The log is on the saw. Pull the lever.');
  }, LOAD_MS + STAND_MS);
}

function saw(actorId, characterId, mill) {
  const d = deps();
  mill.state = 'sawing';
  stepUp(actorId, characterId, mill.leverId, 'IdleLeverPushStart');
  d.setTimeout(() => {
    showNear(mill.leverId, 'Lever_PlayerPush');
    showNear(mill.logId, 'MillLogChuteCut');
  }, STAND_MS);
  d.setTimeout(() => { if (isSame(actorId, characterId)) idle(actorId, STOP_IDLE); }, LEVER_MS);
  d.pushModal(actorId, 'progress', { label: 'Sawing the log', ms: SAW_MS });
  d.setTimeout(() => {
    const placed = placePile(mill);
    mill.state = placed ? 'ready' : 'idle';
    if (!isSame(actorId, characterId)) return;
    if (!placed) { say(actorId, 'The firewood pile could not be placed. Check the server log.'); return; }
    say(actorId, 'The log is cut. Take the firewood from the pile at the end of the mill.');
    d.report({ characterId, skill: SKILL, amount: MILL_EXP, source: 'sawmill', what: 'Sawed a log' });
  }, SAW_MS + STAND_MS);
}

function placePile(mill) {
  const d = deps();
  try {
    const spot = pilePosition(mill);
    const baseId = idOf(PILE_BASE);
    if (!spot || !baseId) throw new Error(spot ? `${PILE_BASE} is not in the load order` : 'the mill has no position');
    const placed = d.papyrus('method', 'ObjectReference', 'PlaceAtMe', d.ref(mill.logId), [d.base(baseId), 1, true, false]);
    const id = typeof placed === 'number' ? placed >>> 0 : (placed && placed.desc ? idOf(placed.desc) : 0);
    if (!id) throw new Error('PlaceAtMe returned no reference');
    d.papyrus('method', 'ObjectReference', 'SetAngle', d.ref(id), [0, 0, spot.angle]);
    d.papyrus('method', 'ObjectReference', 'SetPosition', d.ref(id), spot.pos);
    mill.pileId = id;
    return true;
  } catch (err) {
    d.logger.error(`[woodcutting] ${mill.name}: could not place the firewood pile: ${err.message}`);
    return false;
  }
}

async function takePile(actorId, characterId, pileId) {
  const d = deps();
  if (_taking.has(pileId)) return;
  _taking.add(pileId);
  try {
    const ok = await d.giveItem({
      actorId, characterId, baseId: FIREWOOD, count: MILL_FIREWOOD, reason: 'sawmill', module: MODULE_ID,
      idempotencyKey: `${MODULE_ID}_pile_${pileId.toString(16)}_${d.now()}`
    });
    if (!ok) { say(actorId, 'The firewood could not be added to your inventory.'); return; }
    removePile(pileId);
    for (const m of _mills) if (m.pileId === pileId) { m.pileId = 0; m.state = 'idle'; }
    say(actorId, `You take ${MILL_FIREWOOD} Firewood.`);
  } finally {
    _taking.delete(pileId);
  }
}

function removePile(pileId) {
  const d = deps();
  try { d.papyrus('method', 'ObjectReference', 'Delete', d.ref(pileId), []); } catch (err) {
    d.logger.error(`[woodcutting] could not delete the pile ${pileId.toString(16)}, hiding it: ${err.message}`);
    try { d.mp().set(pileId, 'isDisabled', true); } catch { /* gone already */ }
  }
}

function useMill(actorId, characterId, mill, isLever) {
  if (mill.state === 'loading') return say(actorId, 'A log is being loaded.');
  if (mill.state === 'sawing') return say(actorId, 'The saw is running.');
  if (mill.state === 'ready') {
    // The cut planks at the end are part of the mill itself: E on them counts too.
    const spot = pilePosition(mill);
    const me = locationOf(actorId);
    if (!isLever && spot && me && flat(me.pos, spot.pos) <= PILE_REACH) {
      return takePile(actorId, characterId, mill.pileId).catch((err) => deps().logger.error('[woodcutting] pile failed:', err.message));
    }
    return say(actorId, 'Take the firewood from the pile at the end of the mill first.');
  }
  if (isLever) return mill.state === 'loaded' ? saw(actorId, characterId, mill) : say(actorId, 'There is no log on the saw. Load one from the log pile.');
  return mill.state === 'loaded' ? say(actorId, 'The log is on the saw. Pull the lever.') : loadLog(actorId, characterId, mill);
}

// ── Hooks ───────────────────────────────────────────────────────────────────

/** Synchronous activation hook. False: the game does nothing by itself. */
function handleActivation(targetId, casterId) {
  const target = Number(targetId) >>> 0;
  const caster = Number(casterId) >>> 0;
  if (!target || !caster || target === caster) return undefined;
  const mill = _millByRef.get(target);
  const base = mill ? '' : baseDescOf(target);
  const isBlock = BLOCKS.has(base);
  const isPile = base === PILE_BASE.toLowerCase();
  if (!mill && !isBlock && !isPile) return undefined;
  const d = deps();
  const c = d.commands.getActiveCharacterData(caster);
  if (!c || !c.characterId) return undefined; // NPCs, and the lever's own link to the mill
  let downed = false;
  try { downed = d.isDowned(c.characterId); } catch { downed = false; }
  if (downed || _turns.has(caster)) return false;
  if (mill) useMill(caster, c.characterId, mill, target === mill.leverId);
  else if (isBlock) useBlock(caster, c.characterId, target);
  else takePile(caster, c.characterId, target).catch((err) => d.logger.error('[woodcutting] pile failed:', err.message));
  return false;
}

function handleUiEvent(actorId, uiEvent) {
  const turn = _turns.get(actorId);
  switch (uiEvent && uiEvent.type) {
    case 'woodcutting:shown': if (turn) focusTurn(actorId, turn); return true;
    case 'woodcutting:strike': strike(actorId, uiEvent.data); return true;
    case 'woodcutting:close': if (turn) endTurn(actorId, turn).catch((err) => deps().logger.error('[woodcutting] turn failed:', err.message)); return true;
    default: return false;
  }
}

async function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
  }
  _millByRef.clear();
  _mills = d.mills().map((m) => ({ ...m, logId: idOf(m.log), leverId: idOf(m.lever), state: 'idle', pileId: 0 })).filter((m) => m.logId && m.leverId);
  for (const m of _mills) { _millByRef.set(m.logId, m); _millByRef.set(m.leverId, m); }
  d.activationEvents.subscribe(SUBSCRIBER, handleActivation);
  if (!idOf(PILE_BASE)) d.logger.error(`[woodcutting] ${PILE_BASE} is missing: sawmills cannot leave firewood. Upload the new Oathbound_Armor.esp.`);
  d.logger.log(`[woodcutting] ${_mills.length} sawmill(s) ready.`);
}

function shutdown() {
  const d = deps();
  for (const [actorId, turn] of [..._turns]) endTurn(actorId, turn).catch(() => {});
  try { d.activationEvents.unsubscribe(SUBSCRIBER); } catch { /* never subscribed */ }
}

function _resetForTest() {
  _turns.clear(); _blocks.clear(); _sent.clear(); _taking.clear(); _baseOf.clear(); _millByRef.clear();
  _mills = []; _next = 0; _deps = null;
}

module.exports = {
  MODULE_ID, PROPERTY, UPDATE_OWNER_SNIPPET, MILL_FIREWOOD, LOAD_MS, SAW_MS, TURN_TIMEOUT_MS,
  configure, initialize, shutdown, handleActivation, handleUiEvent, pilePosition, _turns, _millsForTest: () => _mills, _resetForTest
};
