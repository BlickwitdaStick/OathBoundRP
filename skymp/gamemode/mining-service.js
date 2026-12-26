/**
 * mining-service.js — ore veins
 *
 * E on any vein of the game or a mod (core/ore-veins.js reads them from the
 * plugins, nothing is listed by hand) needs a pickaxe in the inventory and the
 * Prospecting tier of its ore (core/skills.js ORE_TIERS). The player steps up
 * to the rock, swings, and plays the minigame (core/mining-rules.js,
 * ui/mining-panel.js). The ore of the whole turn is given at the end. One
 * player at a vein at a time.
 *
 * A vein runs out and is full again mining.refillHours after the last ore was
 * taken from it. What is left is in the table ore_veins, so it is the same for
 * everyone and after a restart; the ore leaves the vein and enters the
 * inventory in one transaction.
 *
 * The game's own vein script would hand out ore by itself, on E and on a hit
 * with a pickaxe, so the server keeps both from it.
 */
'use strict';

const rules = require('./core/mining-rules');
const veins = require('./core/ore-veins');

const MODULE_ID = 'mining';
const PROPERTY = 'oathboundMining';
const SUBSCRIBER = 'mining';
const SKILL = 'prospector';
const HIT_EVENT = 'onPapyrusEvent:OnHit';

/** EXP for each piece, by the tier of the ore. */
const PIECE_EXP = Object.freeze({ Novice: 8, Apprentice: 10, Adept: 12, Expert: 14, Master: 16 });

const PICKAXE = 'e3c16:Skyrim.esm';
/** Where the miner stands and what the rock is: the markers veins are linked to. */
const MARKERS = new Map([
  ['e2bc7:skyrim.esm', 'IdlePickaxeEnter'], ['bd15c:skyrim.esm', 'IdlePickaxeEnter'],
  ['613a6:skyrim.esm', 'IdlePickaxeFloorEnter'], ['bd15d:skyrim.esm', 'IdlePickaxeFloorEnter'],
  ['613a7:skyrim.esm', 'IdlePickaxeTableEnter'], ['f9af8:skyrim.esm', 'IdlePickaxeTableEnter'], ['3c71a:dragonborn.esm', 'IdlePickaxeTableEnter'],
  ['3a493:dragonborn.esm', 'IdleDLC2PickaxeEnter'], ['3a491:dragonborn.esm', 'IdleDLC2PickaxeFloorEnter'], ['3a492:dragonborn.esm', 'IdleDLC2PickaxeTableEnter']
]);
const DEFAULT_SWING = 'IdlePickaxeFloorEnter';
const STOP_IDLE = 'IdleForceDefaultState';

/** The player is moved to the rock first; the animation follows. */
const STAND_MS = 350;
const TURN_TIMEOUT_MS = 60000;
const SHOWN_TIMEOUT_MS = 3000;
/** Nobody strikes twice this fast. */
const MIN_STRIKE_MS = 300;
/** Further from the vein than this, the turn is over. */
const REACH = 600;
const SEEN_FROM = 8000;

/** Moves the player to the rock; shows a vein worked out or whole. */
const UPDATE_OWNER_SNIPPET = `
  var obM = ctx.value;
  if (!obM || !obM.items || !ctx.sp || !ctx.sp.Game) return;
  if (ctx.state.obMiningAt === undefined) ctx.state.obMiningAt = 0;
  for (var obI = 0; obI < obM.items.length; obI++) {
    var obA = obM.items[obI];
    if (obA.n <= ctx.state.obMiningAt) continue;
    ctx.state.obMiningAt = obA.n;
    try {
      var obR = ctx.sp.ObjectReference.from(ctx.sp.Game.getFormEx(obA.ref));
      if (obA.stand) {
        var obP = ctx.sp.Game.getPlayer();
        if (!obP) continue;
        if (obP.isWeaponDrawn()) obP.sheatheWeapon();
        ctx.sp.Game.forceThirdPerson();
        if (obR && obA.move && obP.getDistance(obR) < 400) {
          obP.setPosition(obR.getPositionX(), obR.getPositionY(), obR.getPositionZ() + 2);
          obP.setAngle(0, 0, obR.getAngleZ());
        }
      } else if (obR && obR.is3DLoaded()) {
        if (obA.empty) obR.damageObject(60); else obR.clearDestruction();
      }
    } catch (e) {}
  }
`;

let _deps = null;
/** actorId -> the turn at the rock */
const _turns = new Map();
/** vein ref id -> actorId */
const _busy = new Map();
/** actorId -> { items, timer } not yet cleared from PROPERTY */
const _sent = new Map();
const _baseOf = new Map();
/** base id -> what core/ore-veins.js read, or null */
const _veinOf = new Map();
let _next = 0;
let _hitBefore = null;
let _hitHook = null;

function configure(overrides = {}) {
  const { actorRef } = require('./core/papyrus');
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: require('./database'),
    tx: () => require('./core/transaction-service').tx,
    commands: require('./commands'),
    activationEvents: require('./core/activation-events'),
    pushModal: (actorId, type, data) => require('./core/browser-modal').pushModal(actorId, type, data),
    skillLevel: (characterId) => require('./skills-service').skillLevel(characterId, SKILL),
    perkBonus: (characterId) => require('./skills-service').perkBonus(characterId, SKILL, 'gather.ore'),
    canMine: (ore, level) => require('./core/skills').canMine(ore, level),
    report: (a) => require('./core/skill-activity').report(a),
    nameOf: (id) => require('./core/form-names').nameOf(id),
    editorIdOf: (id) => require('./core/espm').lookup(id).editorId,
    isDowned: (characterId) => require('./death-service').isDowned(characterId),
    ebonyEnabled: () => veins.ebonyEnabled(),
    refillMs: () => require('./core/server-options').get('mining.refillHours') * 3600000,
    papyrus: (kind, cls, fn, self, args) => deps().mp().callPapyrusFunction(kind, cls, fn, self, args),
    ref: (id) => actorRef(id),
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
const failed = (err) => deps().logger.error('[mining] turn failed:', err.message);

function idOf(desc) {
  try { const id = deps().mp().getIdFromDesc(desc); return id ? id >>> 0 : 0; } catch { return 0; }
}

function baseDescOf(refId) {
  if (_baseOf.has(refId)) return _baseOf.get(refId);
  let desc = '';
  try { desc = String(deps().mp().get(refId, 'baseDesc') || ''); } catch { desc = ''; }
  // Placed refs never change; created ones reuse their ids.
  if (desc && refId < 0xff000000) _baseOf.set(refId, desc);
  return desc;
}

const lookup = (id) => deps().mp().lookupEspmRecordById(id);

/** The vein a reference is, or null. */
function veinAt(refId) {
  const baseId = idOf(baseDescOf(refId));
  if (!baseId) return null;
  if (!_veinOf.has(baseId)) {
    let vein = null;
    try { vein = veins.readVein(baseId, lookup); } catch (err) { deps().logger.error(`[mining] could not read ${baseId.toString(16)}: ${err.message}`); }
    _veinOf.set(baseId, vein);
  }
  return _veinOf.get(baseId);
}

const markerIdle = (refId) => MARKERS.get(baseDescOf(refId).replace(/^0+(?=[0-9a-f])/i, '').toLowerCase());

function locationOf(id) {
  try { const l = deps().mp().get(id, 'locationalData'); return l && Array.isArray(l.pos) ? l : null; } catch { return null; }
}

function near(a, b, reach) {
  const x = locationOf(a);
  const y = locationOf(b);
  return Boolean(x && y && x.cellOrWorldDesc === y.cellOrWorldDesc && Math.hypot(...x.pos.map((v, i) => v - y.pos[i])) <= reach);
}

/** The plugin's own tool list; where the plain pickaxe is on it, any pickaxe does. */
function hasTool(actorId, vein) {
  let inv = null;
  try { inv = deps().mp().get(actorId, 'inventory'); } catch { return false; }
  const have = ((inv && inv.entries) || []).filter((e) => Number(e.count) > 0).map((e) => e.baseId >>> 0);
  if (have.some((id) => vein.tools.includes(id))) return true;
  if (vein.tools.length && !vein.tools.includes(idOf(PICKAXE))) return false;
  return have.some((id) => /pickaxe/i.test(deps().editorIdOf(id) || ''));
}

/** Still the same person in that slot? */
const isSame = (actorId, characterId) => {
  const c = deps().commands.getActiveCharacterData(actorId);
  return Boolean(c && c.characterId === characterId);
};

function isDowned(characterId) {
  try { return Boolean(deps().isDowned(characterId)); } catch { return false; }
}

function idle(actorId, event) {
  const d = deps();
  try { d.papyrus('global', 'Debug', 'SendAnimationEvent', null, [d.ref(actorId), event]); } catch { /* the player left */ }
}

function show(actorId, action) {
  const d = deps();
  const sent = _sent.get(actorId) || { items: [], timer: null };
  _next = Math.max(_next + 1, d.now());
  sent.items.push({ n: _next, ...action });
  if (sent.timer) d.clearTimeout(sent.timer);
  _sent.set(actorId, sent);
  try { d.mp().set(actorId, PROPERTY, { items: sent.items }); } catch { _sent.delete(actorId); return; }
  // Cleared, so a later login does not play it again.
  sent.timer = d.setTimeout(() => {
    _sent.delete(actorId);
    try { d.mp().set(actorId, PROPERTY, { items: [] }); } catch { /* the player left */ }
  }, 5000);
}

function showNear(veinId, empty) {
  for (const a of deps().commands.listActiveActorIds()) if (near(a, veinId, SEEN_FROM)) show(a, { ref: veinId, empty });
}

function focus(actorId, on) {
  const api = deps().mp();
  try {
    if (on) api.set(actorId, 'browserVisible', true);
    api.set(actorId, 'browserFocused', Boolean(on));
  } catch { /* the player left */ }
}

// ── What a vein still holds ─────────────────────────────────────────────────

const descOf = (veinId) => String(deps().mp().getDescFromId(veinId)).toLowerCase();
const leftOf = (row, holds, now) => (!row || now >= Number(row.refill_at) ? holds : Math.min(holds, Number(row.ore_left)));

async function oreLeft(veinId, holds) {
  const rows = await deps().db.query('SELECT ore_left, refill_at FROM ore_veins WHERE form_desc = ?', [descOf(veinId)]);
  return leftOf(rows[0], holds, deps().now());
}

/**
 * Up to `want` pieces out of the vein and into the character's inventory, or
 * neither. `extra` pieces come on top and do not count against the vein.
 * @returns {Promise<{pieces: number, count: number, left: number}>}
 */
async function takeOre({ actorId, characterId, veinId, holds, want, extra, itemId, each }) {
  const d = deps();
  const tx = d.tx();
  const desc = descOf(veinId);
  const now = d.now();
  const conn = await d.db.getConnection();
  let out;
  try {
    await conn.beginTransaction();
    await conn.query('INSERT IGNORE INTO ore_veins (form_desc, ore_left, refill_at) VALUES (?, ?, 0)', [desc, holds]);
    const [rows] = await conn.query('SELECT ore_left, refill_at FROM ore_veins WHERE form_desc = ? FOR UPDATE', [desc]);
    const had = leftOf(rows[0], holds, now);
    const taken = Math.min(want, had);
    if (taken <= 0) {
      await conn.rollback();
      return { pieces: 0, count: 0, left: had };
    }
    await conn.query('UPDATE ore_veins SET ore_left = ?, refill_at = ? WHERE form_desc = ?', [had - taken, now + d.refillMs(), desc]);
    out = { pieces: taken + extra, count: (taken + extra) * each, left: had - taken };
    await tx.applyInventoryDelta(conn, characterId, itemId, out.count);
    await tx.recordInventoryLedger(conn, {
      characterId, baseId: itemId, delta: out.count, reason: 'mining', module: MODULE_ID,
      idempotencyKey: `mining_${characterId}_${veinId.toString(16)}_${now}`
    });
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
  await tx.deliverToCharacter(actorId, characterId, itemId, out.count);
  return out;
}

// ── A turn at the rock ──────────────────────────────────────────────────────

const nameOfVein = (vein) => (vein.oreId ? deps().nameOf(vein.oreId) || 'ore' : 'a geode');

function drop(actorId, turn) {
  const d = deps();
  if (_turns.get(actorId) === turn) _turns.delete(actorId);
  if (_busy.get(turn.veinId) === actorId) _busy.delete(turn.veinId);
  d.clearTimeout(turn.timer);
  d.clearTimeout(turn.shownTimer);
}

async function startTurn(actorId, characterId, veinId, vein) {
  const d = deps();
  const turn = { characterId, veinId, vein, holds: rules.veinHolds(vein.total), level: 0, exp: PIECE_EXP.Novice, swings: null, grades: [], lastAt: 0, focused: false, timer: null, shownTimer: null };
  _turns.set(actorId, turn);
  _busy.set(veinId, actorId);
  try {
    turn.level = await d.skillLevel(characterId);
    const gate = d.canMine(vein.key, turn.level);
    if (!gate.ok) {
      drop(actorId, turn);
      return say(actorId, `You need ${gate.required} Prospecting to mine ${nameOfVein(vein)}.`);
    }
    turn.exp = PIECE_EXP[gate.required] || PIECE_EXP.Novice;
    if (await oreLeft(veinId, turn.holds) <= 0) {
      drop(actorId, turn);
      show(actorId, { ref: veinId, empty: true });
      return say(actorId, 'This vein is worked out. Come back later.');
    }
  } catch (err) {
    drop(actorId, turn);
    say(actorId, 'You cannot mine here right now.');
    throw err;
  }
  if (_turns.get(actorId) !== turn) return undefined;
  if (!isSame(actorId, characterId)) { drop(actorId, turn); return undefined; }
  turn.timer = d.setTimeout(() => { endTurn(actorId, turn).catch(failed); }, TURN_TIMEOUT_MS);
  turn.swings = rules.makeSwings(turn.level, d.random);
  showNear(veinId, false);
  const marker = veins.readMarker(veinId, lookup);
  const swing = marker ? markerIdle(marker) : null;
  show(actorId, { ref: swing ? marker : veinId, stand: 1, move: Boolean(swing) });
  d.setTimeout(() => { if (_turns.get(actorId) === turn && isSame(actorId, characterId)) idle(actorId, swing || DEFAULT_SWING); }, STAND_MS);
  focus(actorId, false);
  d.pushModal(actorId, 'mining:open', { swings: turn.swings, title: vein.oreId ? `Mining ${nameOfVein(vein)}` : 'Mining' });
  turn.shownTimer = d.setTimeout(() => focusTurn(actorId, turn), SHOWN_TIMEOUT_MS);
  return undefined;
}

function focusTurn(actorId, turn) {
  if (_turns.get(actorId) !== turn || !turn.swings || turn.focused) return;
  turn.focused = true;
  deps().clearTimeout(turn.shownTimer);
  focus(actorId, true);
}

function strike(actorId, data) {
  const turn = _turns.get(actorId);
  if (!turn || !turn.swings || !data) return undefined;
  if (!near(actorId, turn.veinId, REACH) || isDowned(turn.characterId)) return endTurn(actorId, turn);
  const now = deps().now();
  const n = turn.grades.length;
  if (Number(data.swing) !== n || n >= turn.swings.length || now - turn.lastAt < MIN_STRIKE_MS) return undefined;
  turn.lastAt = now;
  turn.grades.push(rules.grade(turn.swings[n], data.pos));
  return turn.grades.length === turn.swings.length ? endTurn(actorId, turn) : undefined;
}

/** What breaks loose: the vein's ore, or a gem of its list for a geode. */
function itemOf(turn) {
  const d = deps();
  if (turn.vein.oreId) return { id: turn.vein.oreId, each: turn.vein.each };
  const gem = turn.vein.gemsId ? rules.pickGem(veins.readList(turn.vein.gemsId, lookup), turn.level, d.random) : null;
  return gem ? { id: gem.id, each: Math.max(1, gem.count) } : null;
}

async function endTurn(actorId, turn) {
  const d = deps();
  if (_turns.get(actorId) !== turn) return;
  // The vein stays taken until its ore is out.
  _turns.delete(actorId);
  d.clearTimeout(turn.timer);
  d.clearTimeout(turn.shownTimer);
  try {
    if (!turn.swings || !isSame(actorId, turn.characterId)) return;
    focus(actorId, false);
    idle(actorId, STOP_IDLE);
    const want = isDowned(turn.characterId) ? 0 : rules.piecesFor(turn.grades);
    const item = want > 0 ? itemOf(turn) : null;
    let got = { pieces: 0, count: 0, left: 1 };
    if (item) {
      let more = 0;
      try { more = await d.perkBonus(turn.characterId); } catch { more = 0; }
      try {
        got = await takeOre({
          actorId, characterId: turn.characterId, veinId: turn.veinId, holds: turn.holds, want,
          extra: d.random() * 100 < more ? 1 : 0, itemId: item.id, each: item.each
        });
      } catch (err) {
        d.logger.error('[mining] the ore was not given:', err.message);
        d.pushModal(actorId, 'mining:done', { count: 0 });
        say(actorId, 'The ore could not be added to your inventory.');
        return;
      }
    }
    const name = item ? d.nameOf(item.id) || 'ore' : 'ore';
    d.pushModal(actorId, 'mining:done', { count: got.count, name });
    if (got.pieces > 0) d.report({ characterId: turn.characterId, skill: SKILL, amount: turn.exp * got.pieces, source: 'mining', what: `Mined ${got.count} ${name}` });
    if (got.left <= 0) {
      showNear(turn.veinId, true);
      say(actorId, 'The vein is worked out.');
    }
  } finally {
    if (_busy.get(turn.veinId) === actorId) _busy.delete(turn.veinId);
  }
}

function useVein(actorId, characterId, veinId, vein) {
  if (vein.key === 'ebony' && !deps().ebonyEnabled()) return say(actorId, 'Ebony cannot be mined for now. This vein gives nothing.');
  const by = _busy.get(veinId);
  if (by !== undefined) {
    const other = _turns.get(by);
    // Someone who left in the middle does not keep the vein.
    if (!other || isSame(by, other.characterId)) return say(actorId, 'Someone is already mining here.');
    drop(by, other);
  }
  if (!hasTool(actorId, vein)) {
    const plain = !vein.tools.length || vein.tools.includes(idOf(PICKAXE));
    return say(actorId, plain ? 'You need a pickaxe.' : `You need the right tool: ${deps().nameOf(vein.tools[vein.tools.length - 1]) || 'a special pickaxe'}.`);
  }
  startTurn(actorId, characterId, veinId, vein).catch(failed);
  return undefined;
}

// ── Hooks ───────────────────────────────────────────────────────────────────

/** Synchronous activation hook. False: the game does nothing by itself. */
function handleActivation(targetId, casterId) {
  const target = Number(targetId) >>> 0;
  const caster = Number(casterId) >>> 0;
  if (!target || !caster || target === caster) return undefined;
  const vein = veinAt(target);
  const isMarker = !vein && Boolean(markerIdle(target));
  if (!vein && !isMarker) return undefined;
  const c = deps().commands.getActiveCharacterData(caster);
  if (!c || !c.characterId) return undefined; // NPC miners
  const mine = _turns.get(caster);
  if (mine && mine.characterId !== c.characterId) drop(caster, mine);
  if (_turns.has(caster) || isDowned(c.characterId)) return false;
  if (isMarker) say(caster, 'Use the ore vein itself.');
  else useVein(caster, c.characterId, target, vein);
  return false;
}

/** The vein's own script gives ore for hits with a pickaxe; not here. */
function handleHit(targetId) {
  const target = Number(targetId) >>> 0;
  return target && target < 0xff000000 && veinAt(target) ? false : undefined;
}

function handleUiEvent(actorId, uiEvent) {
  const turn = _turns.get(actorId);
  switch (uiEvent && uiEvent.type) {
    case 'mining:shown': if (turn) focusTurn(actorId, turn); return true;
    case 'mining:strike': Promise.resolve(strike(actorId, uiEvent.data)).catch(failed); return true;
    case 'mining:close': if (turn && turn.swings) endTurn(actorId, turn).catch(failed); return true;
    default: return false;
  }
}

async function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
  }
  d.activationEvents.subscribe(SUBSCRIBER, handleActivation);
  if (api) {
    _hitBefore = typeof api[HIT_EVENT] === 'function' ? api[HIT_EVENT] : null;
    _hitHook = (id, ...rest) => (handleHit(id) === false ? false : _hitBefore ? _hitBefore(id, ...rest) : undefined);
    api[HIT_EVENT] = _hitHook;
  }
  try { await d.db.query('SELECT 1 FROM ore_veins LIMIT 1'); } catch (err) {
    d.logger.error(`[mining] the table ore_veins cannot be read, nobody can mine. Run migration v76. (${err.message})`);
  }
  d.logger.log(`[mining] ore veins ready, ebony ${d.ebonyEnabled() ? 'can' : 'cannot'} be mined.`);
}

function shutdown() {
  const d = deps();
  const api = d.mp();
  for (const [actorId, turn] of [..._turns]) endTurn(actorId, turn).catch(() => {});
  if (api && _hitHook && api[HIT_EVENT] === _hitHook) api[HIT_EVENT] = _hitBefore || undefined;
  try { d.activationEvents.unsubscribe(SUBSCRIBER); } catch { /* never subscribed */ }
}

function _resetForTest() {
  _turns.clear(); _busy.clear(); _sent.clear(); _baseOf.clear(); _veinOf.clear();
  _next = 0; _hitBefore = null; _hitHook = null; _deps = null;
}

module.exports = {
  MODULE_ID, PROPERTY, UPDATE_OWNER_SNIPPET, HIT_EVENT, TURN_TIMEOUT_MS, STAND_MS, PIECE_EXP,
  configure, initialize, shutdown, handleActivation, handleHit, handleUiEvent, veinAt, oreLeft, takeOre, _turns, _busy, _resetForTest
};
